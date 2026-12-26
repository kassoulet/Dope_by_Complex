/*
 * One picture per timer tick: the ports as the page drives them (advanceTo), at the original's own rate.
 *
 *   node tests/test_rate.mjs original [block...]   against the original's code in the interpreter, whole parts:
 *        one interrupt per pass of its main loop, which is what a machine that keeps up does.  Compared
 *        after every tick: the 64000 pixels on the card and the 768 DAC values, byte for byte.
 *        The length of the run must be the part's `ticks` in web/data/parts.json, too.
 *   node tests/test_rate.mjs jumps [block...]      the page's configuration against itself: jumps to 60 ticks
 *        per part, and runs with skipped and repeated pictures, must give what playing every tick gives.
 */
import { newPart, screenOf, specOf, blocks, table } from '../tools/oracle.mjs';
import { PortRunner } from '../web/js/ports/index.js';
import { STARTS } from '../web/js/ports/part2.js';

const mode = process.argv[2], only = process.argv.slice(3).map(Number);
const CS = 0xf8b0;
// where the main loop is after its polygons and after its compose (block offset - 0x100)
const SITES = { 2: [0x3740, 0x3743], 3: [0x2bc6, 0x2bc9], 5: [0x2b88, 0x2b8b], 6: [0x2e6e, 0x2e71], 7: [0x316c, 0x316f] };
const differ = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };
let failed = 0;

function runner(n, spec) {
  const scr = screenOf(specOf(n));
  return new PortRunner(blocks()[n], spec, scr);
}

function againstOriginal(n) {
  const r = newPart(n), m = r.m, c = m.cpu, mem = c.mem;
  const spec = specOf(n), port = runner(n, spec);
  const here = (ip) => c.sreg[1] === 0xf8b && c.ip === ip;
  const tick = () => { r.deliverTick(); while (m.ret) c.step(); };
  let count = 0, bad = 0, first = '';
  const compare = () => {
    port.advanceTo(port.tick + 1);
    const { pixels, pal } = port.view();
    const dp = differ(pixels, m.vga.pixels.subarray(0, 64000)), dd = differ(pal, m.vga.pal.subarray(0, 768));
    count++;
    if (dp || dd) { bad++; first ||= `first at tick ${port.tick}: ${dp} pixels, ${dd} DAC values`; }
  };
  const t0 = Date.now();
  if (n === 4) {
    const sites = new Set();
    for (let o = 0x1d00; o < 0x1f90; o++) if (mem[CS + o] === 0xe8 && ((o + 3 + (mem[CS + o + 1] | (mem[CS + o + 2] << 8))) & 0xffff) === 0x1b91) sites.add(o + 3);
    let ticked = false;
    while (!c.halted && !m.exited && !port.exited) {
      if (c.sreg[1] === 0xf8b && sites.has(c.ip) && (c.read32(0x20) >>> 16) === 0xf8b) { if (ticked) compare(); tick(); ticked = true; }
      c.step();
    }
    if (!port.exited) compare(); // the last act: the back layer straight to the screen
  } else {
    const [drawn, done] = SITES[n];
    let ticked = false;
    while (!c.halted && !m.exited && !port.exited && !port.port.ending) {
      if (here(drawn) && !ticked && (c.read32(0x20) >>> 16) === 0xf8b) { tick(); ticked = true; }
      else if (here(done) && ticked) { const step = port.port.step; compareLoop(step); ticked = false; }
      c.step();
    }
  }
  function compareLoop() {
    // the script's last act belongs to the tick after the picture: take the port's picture before it
    const p = port.port, finish = p.finish;
    p.finish = () => {};
    const step = p.step;
    compare();
    p.finish = finish;
    if (p.step >= p.cfg.script.length) { void step; p.finish(); if (p.done) port.exited = true; }
  }
  // the lengths of web/data/parts.json: what the original's script took here, and the port with its closing fade
  const loop = port.tick;
  port.advanceTo(1e9);
  const long = port.tick !== spec.ticks || count > loop;
  if (long) first ||= `length ${port.tick}, parts.json ${spec.ticks}`;
  if (bad || long) failed++;
  console.log(`${bad || long ? 'FAIL' : 'ok  '} block ${n}, ${spec.ticks} ticks: ${count - bad} of ${count} pictures identical, one per tick, against the original${first && '; ' + first} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
}

const hash = ({ pixels, pal }) => { let h = 0x811c9dc5; for (let i = 0; i < 64000; i++) h = Math.imul(h ^ pixels[i], 0x01000193); for (let i = 0; i < 768; i++) h = Math.imul(h ^ pal[i], 0x01000193); return h >>> 0; };

function jumps(n) {
  const spec = specOf(n), end = spec.ticks, played = [], ms = [];
  const all = runner(n, spec);
  for (let t = 1; t <= end; t++) {
    const s = performance.now();
    all.advanceTo(t);
    ms.push(performance.now() - s);
    played.push(all.exited && all.tick < t ? played.at(-1) : hash(all.view()));
  }
  ms.sort((a, b) => a - b);
  let bad = 0, count = 0, slow = 0, first = '';
  const check = (r, t, what) => { count++; if (r.exited ? played[t - 1] !== hash(r.view()) : r.tick !== t || !r.fresh || played[t - 1] !== hash(r.view())) { bad++; first ||= `first: ${what} at ${t}`; } };
  // fresh runs, each straight to its tick: spread over the part, then the last ticks and the first
  const targets = [1, 2, 3, end - 40, end - 2, end - 1, end];
  for (let i = 0; i < 53; i++) targets.push(1 + Math.floor((i + 0.5) / 53 * end));
  if (n === 2) for (const [, sure] of STARTS) if (sure) targets.push(sure); // where a later start is first used
  for (const t of targets) { const s = performance.now(), r = runner(n, spec); r.advanceTo(t); slow = Math.max(slow, performance.now() - s); check(r, t, 'jump'); }
  // the same in slices, the way the worker does it, with the clock moving on meanwhile
  for (const t of targets.slice(20, 28)) { const r = runner(n, spec); let goal = t; while (r.tick < goal) { r.advanceTo(goal, performance.now() + 5); if (goal < t + 9) goal++; } check(r, r.tick, 'sliced jump'); }
  // uneven steps: pictures skipped and repeated
  const u = runner(n, spec), steps = [1, 3, 0, 2, 7, 1, 0, 0, 4, 1, 30];
  for (let i = 0, t = 0; t < end; i++) { t = Math.min(end, t + steps[i % steps.length]); if (!t) continue; u.advanceTo(t); u.view(); check(u, t, 'uneven run'); }
  if (!all.exited || all.tick !== end) { bad++; first ||= `the part ends at ${all.tick}, not ${end}`; }
  if (bad) failed++;
  console.log(`${bad ? 'FAIL' : 'ok  '} block ${n}: ${count - bad} of ${count} pictures after jumps and uneven steps are those of the played run${first && '; ' + first}`);
  console.log(`       ${end} pictures at ${(ms.reduce((a, b) => a + b) / ms.length).toFixed(2)} ms mean, ${ms[Math.floor(ms.length * 0.99)].toFixed(1)} ms 99th percentile; slowest jump ${slow.toFixed(0)} ms`);
}

for (const p of table().parts) if (!only.length || only.includes(p.block)) (mode === 'original' ? againstOriginal : jumps)(p.block);
process.exit(failed ? 1 : 0);
