/*
 * Do the parts start on the same row of the music as in the original?   node tests/test_starts.mjs [44100]
 *
 * Reference: tests/data/dosbox_starts.json (tools/startrows.py), three runs in DOSBox-X: the row the
 * original's music driver was on when each part started.  The page's side is web/js/timeline.js; its
 * times are checked against libopenmpt by playing the module there and asking for the row.
 *
 * The emulated machine did not always make a picture per tick, and then the script's steps run over, so
 * its parts are longer than the script.  That share is printed, not hidden: the page plays the lengths of
 * the script, as a machine does that keeps up.
 */
import { readFileSync } from 'node:fs';
import { Song } from '../web/js/openmpt.js';
import { TICK_HZ } from '../web/js/ports/image.js';
import { songTime, timeline } from '../web/js/timeline.js';

const table = JSON.parse(readFileSync('web/data/parts.json', 'utf8'));
const runs = JSON.parse(readFileSync('tests/data/dosbox_starts.json', 'utf8'));
const line = timeline(table);
let passed = 0, failed = 0;
const ok = (name, cond) => { if (cond) passed++; else failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); };

// ---- the original's clock at a row (`left` = ticks the row still has): ticks of 22.4 ms, then of 20.48 ms
const musicAt = ({ order, row, left }) => { const n = order * 64 + row; return n < 192 ? (n * 9 + 9 - left) * 0.0224 : 1728 * 0.0224 + ((n - 192) * 3 + 3 - left) * 0.02048; };
// ---- and back: the row the original plays at a time
const rowAt = (s) => { const n = s < 1728 * 0.0224 ? Math.floor(s / 0.0224 / 9) : 192 + Math.floor((s - 1728 * 0.0224) / 0.02048 / 3); return [n >> 6, n & 63]; };

// ---- libopenmpt is on that row at the page's start times
const song = await Song.load(new Uint8Array(readFileSync('DOPE.MOD')));
const rate = Number(process.argv[2] || 48000), slack = rate === 48000 ? 0.012 : 0.1; // (libopenmpt's tempo depends a little on the rate)
const a = new Float32Array(64), b = new Float32Array(64), began = [];
for (let n = 0, last = ''; n / rate < line.end; n += 64) {
  song.render(a, b, 64, rate);
  const o = song.lib._openmpt_module_get_current_order(song.ptr), r = song.lib._openmpt_module_get_current_row(song.ptr);
  if (o + ',' + r !== last) { last = o + ',' + r; began.push([n / rate, o, r]); }
}
const pageStarts = [line.part1[0], ...line.starts];
for (const [k, t] of pageStarts.entries()) {
  const [o, r] = rowAt(line.original[k]), near = began.filter(([, x, y]) => x === o && y === r)[0];
  const next = began[began.indexOf(near) + 1];
  ok(`part ${k + 1} starts at ${t.toFixed(3)} s; order ${o} row ${r}, which libopenmpt plays from ${near[0].toFixed(3)} to ${next[0].toFixed(3)} s`, t > near[0] - slack && t < next[0] + slack);
}
ok('songTime() at the change of tempo', Math.abs(songTime(1728 * 0.0224) - began.find(([, o]) => o === 3)[0]) < slack);

// ---- the starts, run by run
const FADE = { 5: 65, 6: 37 }; // retraces parts 5 and 6 still wait for after they gave the timer back
const scriptLength = (n) => (n === 1 ? table.part1Ticks : table.parts[n - 2].ticks) / TICK_HZ;
const pauses = {};
for (const { run, extraFreezes, parts } of runs) {
  console.log(`\n${run}: music at the part's start in the original, in the page; difference; of it since the part before`);
  let before = null, lastDiff = 0;
  for (const p of parts) {
    if (before && p.order === 44 && p.row === 0) { console.log(`   part ${p.block}: the emulator's music had stopped at order 44 row 0; the part started all the same`); continue; }
    const at = musicAt(p) - p.interrupts / TICK_HZ, want = line.original[p.block - 1], diff = at - want;
    let note = '';
    if (before && before.block === p.block - 1) {
      // the host's clock ran on while the machine stood still for a snapshot; the music did not
      const froze = p.wallStart - before.wallStart - (musicAt(p) - musicAt(before)), held = before.wallEnd - before.wallStart - froze * extraFreezes / (extraFreezes + 1);
      const pause = musicAt(p) - musicAt(before) - held - (FADE[before.block] || 0) / TICK_HZ;
      const over = at - before.at - scriptLength(before.block) - pause;
      (pauses[p.block] ||= []).push(pause);
      note = `  part ${before.block} ran ${over.toFixed(2)} s over its script, pause ${pause.toFixed(2)} s (page ${table.parts[p.block - 2].pause})`;
      ok(`part ${before.block} not shorter than its script (0.15 s for the reading of the clocks)`, over > -0.15);
      if (before.block === 1) ok('part 2 starts within 0.1 s of the page, counted from part 1', Math.abs(diff - lastDiff) < 0.1);
    }
    console.log(`   part ${p.block}: ${at.toFixed(3)}  ${want.toFixed(3)}  ${diff >= 0 ? '+' : ''}${diff.toFixed(3)}  ${(diff - lastDiff).toFixed(3)}${note}`);
    before = { ...p, at };
    lastDiff = diff;
  }
}
console.log('\npause before each part, seconds: every run, then the page\'s');
for (const [n, list] of Object.entries(pauses)) {
  const mean = list.reduce((x, y) => x + y) / list.length, page = table.parts[n - 2].pause;
  ok(`part ${n}: ${list.map((x) => x.toFixed(2)).join(' ')}; page ${page}`, Math.abs(mean - page) < 0.02);
}
console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
