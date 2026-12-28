/*
 * Random jumps through the page's own worker (web/js/emuworker.js, run here in node) against the uninterrupted run.
 *
 *   node tests/test_jumps.mjs [jumps, 240] [seed]
 *
 * Every picture the worker sends (RGBA, 320 x 200) must be the one the uninterrupted run has at that tick.  The jumps go
 * to random ticks of random parts (half of them into part 2, whose pictures depend on those before); a third are sent
 * elsewhere before they have arrived, some of these several times; a third go on playing for a moment.  The worker is
 * started afresh four times, so that jumps with nothing prepared are among them.
 */
import { blocks, table } from '../tools/oracle.mjs';
import { PortRunner } from '../web/js/ports/index.js';
import { TICK_HZ } from '../web/js/ports/image.js';

const JUMPS = Number(process.argv[2] || 240), FRESH = 4;
let seed = Number(process.argv[3] || 1);
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { parts } = table(), data = parts.map((p) => blocks()[p.block]);

const words = new Uint32Array(64000);
const sum = () => { let h = 0x811c9dc5; for (let i = 0; i < 64000; i++) h = Math.imul(h ^ words[i], 0x01000193) ^ (h >>> 15); return h >>> 0; };
const played = []; // part -> tick -> digest of the picture
let left = null;
for (const [k, p] of parts.entries()) {
  const r = new PortRunner(data[k], p, p.screen ? left : null), d = played[k] = new Uint32Array(p.ticks + 1);
  for (let t = 0; t <= p.ticks; t++) {
    r.advanceTo(t);
    const { pixels, pal } = r.view();
    for (let i = 0; i < 64000; i++) { const c = pixels[i] * 3, v = (n) => { const x = pal[c + n] & 63; return (x << 2) | (x >> 4); }; words[i] = v(0) | (v(1) << 8) | (v(2) << 16) | 0xff000000; }
    d[t] = sum();
  }
  left = r.snapshot();
}

let id = 0, sent = [], handler = null;
globalThis.onmessage = null;
globalThis.postMessage = (m) => { if (m.type === 'frame') sent.push(m); };
let bad = 0, checked = 0, arrived = 0, redirected = 0, slowest = 0, first = [];
const tell = (d) => handler({ data: d });
/** look at the pictures that have come: right ones?  Returns the last tick of the present jump. */
function look() {
  let last = -1;
  for (const f of sent.splice(0)) {
    words.set(new Uint32Array(f.rgba.buffer));
    checked++;
    if (sum() !== played[f.part][f.tick]) { if (!bad++) console.log(`     first wrong picture: part ${f.part + 2} tick ${f.tick}, jump ${id}`); }
    if (f.id === id) last = f.tick;
    tell({ cmd: 'recycle', buf: f.rgba.buffer });
  }
  return last;
}
for (let n = 0; n < JUMPS; n++) {
  if (n % Math.ceil(JUMPS / FRESH) === 0) {
    if (handler) { tell({ cmd: 'clock', part, tick: 0, running: false }); await sleep(50); look(); }
    await import(`../web/js/emuworker.js?${n}`);
    handler = globalThis.onmessage;
    tell({ cmd: 'init', blocks: data.map((b) => b.slice()), parts });
  }
  const fresh = n % Math.ceil(JUMPS / FRESH) === 0, running = n % 3 === 0;
  var part, tick;
  const go = () => {
    part = fresh || rnd(2) ? 0 : rnd(parts.length); tick = rnd(parts[part].ticks + 1);
    tell({ cmd: 'play', id: ++id, part, offset: tick, tick, running });
  };
  go();
  if (n % 3 === 1) for (let k = 1 + rnd(3); k > 0; k--) { await sleep(rnd(60)); redirected++; look(); go(); }
  const t0 = performance.now();
  let at = -1;
  while (at < 0 && performance.now() - t0 < 20000) { await sleep(1); at = look(); }
  const ms = performance.now() - t0;
  if (at < 0 || at < tick) { bad++; console.log(`     jump ${id} to part ${part + 2} tick ${tick}: ${at < 0 ? 'no picture' : 'came at ' + at}`); } else arrived++;
  if (fresh) first.push(Math.round(ms)); else slowest = Math.max(slowest, ms);
  if (running) for (let k = 0; k < 10; k++) { await sleep(20); look(); }
}
tell({ cmd: 'clock', part, tick: 0, running: false });
console.log(`${bad ? 'FAIL' : 'ok  '} ${arrived} of ${JUMPS} jumps arrived, ${redirected} sent elsewhere on the way; ${checked - bad} of ${checked} pictures are those of the uninterrupted run`);
console.log(`     first jumps of a fresh worker ${first.join(', ')} ms, slowest other ${slowest.toFixed(0)} ms (node, ${TICK_HZ} ticks/s)`);
process.exit(bad ? 1 : 0);
