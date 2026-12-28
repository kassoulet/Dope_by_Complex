/*
 * dope/emuworker.js -- parts 2..7 of the demo, run as their JavaScript ports (web/js/ports/).
 *
 * The page's clock (the audio) says which tick of which part is due; this worker moves the port's
 * own clock to that tick and sends the picture.  A port has no instructions to run, only ticks to
 * advance, so playing and seeking are the same thing.  It sends one picture per tick (70.086 a second,
 * the original's rate), never the same tick twice, up to LEAD ticks before it is due, and sleeps in
 * between; the page shows each when its tick comes.  A page that cannot take them holds on to their
 * buffers; when all are out, the worker goes on without sending.
 *
 * messages in:   {cmd:'init', blocks, parts}
 *                {cmd:'recycle', buf}                        a frame's RGBA buffer, to be reused
 *                {cmd:'play', id, part, offset, tick, running}   (re)start a part at `offset` ticks
 *                {cmd:'clock', part, tick, running}          the player's clock, in ticks of this part
 * messages out:  {type:'ready'} {type:'frame', id, part, tick, rgba, stats}
 */
import { PortRunner } from './ports/index.js';
import { TICK_HZ } from './ports/image.js';

const SLICE = 20; // ms of work between two looks at the messages: a long jump must not deafen the worker
const LEAD = 2; // ticks a picture is made before it is due: a late wake-up does not make it late on the screen
const SPARE = 6; // ms before the next picture is due in which no chore runs
const MAX_OUT = 6; // pictures sent and not yet given back

let blocks = [];
let parts = [];
let runner = null;
let partIdx = -1;
let next = null; // {id, part, offset}: the restart asked for, not yet done
let playId = -1; // which restart the pictures belong to
let target = 0; // ticks of the current part, as of `targetWall`
let targetWall = 0;
let running = false;
let seekTo = 0;
let sentTick = -1;
let out = 0;
let lastSum = -1;
let fps = 0;
let fpsCount = 0;
let fpsAt = 0;
const timings = {}; // name -> {n, sum, max, over}: advance / render / part start, in ms
function note(name, ms) {
  const p = timings[name] || (timings[name] = { n: 0, sum: 0, max: 0, over: 0 });
  p.n++; p.sum += ms; if (ms > p.max) p.max = ms; if (ms > 8) p.over++;
}

function dueTick() {
  return target + (running ? (performance.now() - targetWall) / 1000 * TICK_HZ : 0);
}

const saved = []; // per part: what its runs keep for later jumps (part 2's screens)
const makeRunner = (k) => new PortRunner(blocks[k], parts[k], parts[k].screen ? endScreen(k - 1) : null, saved[k] ||= new Map());

// The screen a part leaves for the next: part k is run to its end (a port only moves its clock,
// about 0.7 s for the whole chain) and its picture and palette are taken.  The parts that continue
// on the previous screen (4, 5, 6) start from it, so the cut between two parts is the one the viewer
// was just looking at.
const ends = [];
function endScreen(k) {
  if (!ends[k]) {
    const r = makeRunner(k);
    r.advanceTo(1e9);
    ends[k] = r.snapshot();
  }
  return ends[k];
}

// While part 1 plays (the page draws it itself) there is time to get ready for a jump: the end screens,
// then part 2 played once for the screens it saves.  In slices; while a part is playing only in the time left before its next picture.
const chores = [];
let choreTimer = 0;
const choreLater = (ms) => { if (!choreTimer) choreTimer = setTimeout(() => { choreTimer = 0; chore(); }, ms); };
function chore() {
  if (next || (runner && (running || runner.tick < seekTo))) return; // pump comes back to it
  choreSlice(SLICE);
  if (chores.length) choreLater(4);
}
function choreSlice(ms) {
  const c = chores[0];
  if (c.end && ends[c.part]) { chores.shift(); return; } // a jump has needed it already
  c.run ||= makeRunner(c.part);
  c.run.advanceTo(1e9, performance.now() + ms);
  if (c.run.exited) { if (c.end) ends[c.part] ||= c.run.snapshot(); chores.shift(); }
}

function startPart({ id, part: k, offset }) {
  const s0 = performance.now();
  playId = id;
  partIdx = k;
  runner = makeRunner(k);
  seekTo = offset;
  sentTick = -1;
  note('start part', performance.now() - s0);
}

const lut = new Uint8Array(256 * 3); // palette entry -> 8 bit component
// RGBA buffers (320 x 200 x 4) go to the page and come back to be reused: no garbage per frame
const pool = [];
const takeBuf = () => pool.pop() || new Uint8ClampedArray(320 * 200 * 4);

let timer = 0; // one pending wake-up at most
function wakeIn(ms) { if (!timer) timer = setTimeout(pump, ms); }

function send() {
  const r0 = performance.now();
  const { pixels, pal } = runner.view();
  // the card's 6 bit palette to 8 bit RGBA here, off the page's thread
  const rgba = takeBuf();
  for (let i = 0; i < 768; i++) { const v = pal[i] & 63; lut[i] = (v << 2) | (v >> 4); }
  for (let i = 0, j = 0; i < 64000; i++, j += 4) {
    const c = pixels[i] * 3;
    rgba[j] = lut[c]; rgba[j + 1] = lut[c + 1]; rgba[j + 2] = lut[c + 2]; rgba[j + 3] = 255;
  }
  const now = performance.now();
  note('render', now - r0);
  // distinct pictures per second: what the port really draws
  let sum = 0;
  for (let i = 0; i < 64000; i += 7) sum = (sum * 31 + pixels[i]) | 0;
  if (sum !== lastSum) { fpsCount++; lastSum = sum; }
  if (now - fpsAt > 1000) { fps = fpsCount * 1000 / (now - fpsAt); fpsCount = 0; fpsAt = now; }
  sentTick = runner.tick;
  out++;
  postMessage({ type: 'frame', id: playId, part: partIdx, tick: runner.tick, rgba, stats: { fps, exited: runner.exited, timings, heap: performance.memory ? performance.memory.usedJSHeapSize : 0 } }, [rgba.buffer]);
}

function pump() {
  timer = 0;
  if (next) { const n = next; next = null; startPart(n); }
  if (!runner) return;
  const due = Math.max(seekTo, Math.floor(dueTick())), ahead = running && out < MAX_OUT ? due + LEAD : due;
  // late: straight to the tick that is due.  Else one tick further, so that every one gets its picture.
  const goal = runner.tick < due ? due : Math.min(ahead, runner.tick + 1);
  const a0 = performance.now();
  runner.advanceTo(goal, a0 + SLICE);
  note('advance', performance.now() - a0);
  if (runner.tick >= seekTo && runner.fresh && runner.tick !== sentTick && out < MAX_OUT) send();
  if (runner.exited) return;
  if (runner.tick < ahead) wakeIn(0); // more to do, after the messages
  else if (running) {
    const wait = () => (runner.tick + 1 - LEAD - dueTick()) / TICK_HZ * 1000;
    if (chores.length && wait() > SPARE) choreSlice(wait() - SPARE);
    wakeIn(Math.max(1, Math.ceil(wait())));
  }
  else if (chores.length) choreLater(4);
}

onmessage = (e) => {
  const d = e.data;
  if (d.cmd === 'init') {
    blocks = d.blocks; parts = d.parts;
    postMessage({ type: 'ready' });
    for (let k = 0; k + 1 < parts.length; k++) if (parts[k + 1].screen) chores.push({ part: k, end: true });
    chores.push({ part: 0 });
    choreLater(1500);
  } else if (d.cmd === 'play') {
    next = { id: d.id, part: d.part, offset: d.offset };
    target = d.tick; targetWall = performance.now(); running = d.running;
    clearTimeout(timer); timer = 0;
    wakeIn(0); // not here: of several jumps waiting in the queue only the last is worth doing
  } else if (d.cmd === 'recycle') {
    out--;
    pool.push(new Uint8ClampedArray(d.buf));
    wakeIn(0);
  } else if (d.cmd === 'clock') {
    if (d.part !== (next ? next.part : partIdx)) return;
    target = d.tick; targetWall = performance.now(); running = d.running;
    wakeIn(0);
  }
};
