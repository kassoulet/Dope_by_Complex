/*
 * The real page in headless, muted Firefox (WebDriver BiDi; snap Firefox wants its profile under ~/snap/firefox/common).
 *
 *   node tests/test_firefox.mjs [--port 9333] [--url https://.../web/] [--secs 3] [--hz 144]   (--hz: a screen of another refresh rate)
 *
 * In every part: the screen's refresh rate, how many different pictures a second reach the canvas and how many
 * the worker makes (the original makes 70.086, one per tick); then pause while playing and jumps (paused and
 * playing), where the canvas must be, byte for byte, the picture the port makes in node for the tick shown.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, loadavg } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBlocks } from '../web/js/rnc.js';
import { PortRunner } from '../web/js/ports/index.js';
import { TICK_HZ } from '../web/js/ports/image.js';
import { Part1 } from '../web/js/part1.js';
import { timeline } from '../web/js/timeline.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i < 0 ? dflt : process.argv[i + 1]; };
const PORT = Number(arg('--port', 9333)), SECS = Number(arg('--secs', 3)), HZ = Number(arg('--hz', 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- what the ports make in node
const exe = new Uint8Array(readFileSync(join(ROOT, 'DOPE.EXE')));
const blocks = findBlocks(exe).map((b) => b.data);
const table = JSON.parse(readFileSync(join(ROOT, 'web/data/parts.json'), 'utf8')), { parts } = table;
const { starts, ends: partEnds, part1, end: demoEnd } = timeline(table);
const picture1 = new Part1(blocks[1]);
const ends = [], saved = new Map();
const make = (k) => new PortRunner(blocks[parts[k].block], parts[k], parts[k].screen ? endScreen(k - 1) : null, k ? undefined : saved);
function endScreen(k) { if (!ends[k]) { const r = make(k); r.advanceTo(1e9); ends[k] = r.snapshot(); } return ends[k]; }
const fnv = (d) => { let h = 0x811c9dc5; for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 0x01000193) >>> 0; return h.toString(16).padStart(8, '0'); };
function digestAt(k, tick) {
  const r = make(k);
  r.advanceTo(tick);
  const { pixels, pal } = r.view(), rgba = new Uint8Array(256000);
  for (let i = 0; i < 64000; i++) {
    for (let c = 0; c < 3; c++) { const v = pal[pixels[i] * 3 + c]; rgba[4 * i + c] = (v << 2) | (v >> 4); }
    rgba[4 * i + 3] = 255;
  }
  return fnv(rgba);
}

// ---- the page
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };
let server = null, url = arg('--url', '');
if (!url) {
  server = createServer((q, a) => {
    let f = join(ROOT, normalize(decodeURIComponent(q.url.split('?')[0])));
    if (f.endsWith('/')) f += 'index.html';
    if (!existsSync(f)) { a.writeHead(404); a.end(); return; }
    a.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
    createReadStream(f).pipe(a);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/web/`;
}
const profile = join(homedir(), `snap/firefox/common/dope-test-${PORT}`);
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
writeFileSync(profile + '/user.js', [['media.volume_scale', '0.0'], ['media.autoplay.default', 0], ['media.autoplay.blocking_policy', 0], ['browser.shell.checkDefaultBrowser', false], ['datareporting.policy.dataSubmissionEnabled', false], ...(HZ ? [['layout.frame_rate', HZ]] : [])]
  .map(([k, v]) => `user_pref("${k}", ${JSON.stringify(v)});\n`).join(''));
const ff = spawn('firefox', ['--headless', '--no-remote', '--profile', profile, `--remote-debugging-port=${PORT}`, '--width=1100', '--height=900'], { stdio: 'ignore', detached: true });
async function quit(code) {
  try { process.kill(-ff.pid, 'SIGTERM'); } catch { /* gone */ }
  await sleep(1500);
  try { process.kill(-ff.pid, 'SIGKILL'); } catch { /* gone */ }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  if (server) server.close();
  process.exit(code);
}
let ws = null;
for (let i = 0; i < 100 && !ws; i++) {
  await sleep(300);
  try { const s = new WebSocket(`ws://127.0.0.1:${PORT}/session`); await new Promise((a, b) => { s.onopen = a; s.onerror = b; }); ws = s; } catch { /* not up yet */ }
}
if (!ws) { console.log('FAIL no Firefox'); await quit(1); }
let id = 0;
const waiting = new Map(), errors = [];
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  else if (m.method === 'log.entryAdded' && m.params.level === 'error') errors.push(m.params.text);
};
const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });

let passed = 0, failed = 0;
const ok = (name, cond, detail = '') => { if (cond) passed++; else failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : '  ' + detail}`); };
try {
  await send('session.new', { capabilities: {} });
  await send('session.subscribe', { events: ['log.entryAdded'] });
  const context = (await send('browsingContext.getTree')).result.contexts[0].context;
  const run = async (code) => {
    const m = await send('script.evaluate', { expression: `(async()=>JSON.stringify(await (${code})))()`, target: { context }, awaitPromise: true, userActivation: true });
    if (m.type === 'error' || m.result.type === 'exception') throw new Error(m.message || m.result.exceptionDetails.text);
    const v = m.result.result.value;
    return v === undefined ? v : JSON.parse(v);
  };
  await send('browsingContext.navigate', { context, url: url + '?autostart=1', wait: 'complete' });
  const until = async (code, what, ms = 40000) => { const t0 = Date.now(); for (;;) { const v = await run(code); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout: ' + what); await sleep(50); } };
  await until('window.__dope && __dope.started && __dope.t > 0.5', 'the demo to start');
  // jump and wait until the picture of the new place is on the canvas
  const expectTick = (sec) => { const k = starts.findLastIndex((s) => sec >= s); return k < 0 ? 0 : Math.min(parts[k].ticks, Math.floor((sec - starts[k]) * TICK_HZ)) - 1; };
  const jump = async (sec) => {
    const t0 = Date.now();
    await run(`(__dope.seek(${sec}), 1)`);
    await sleep(60);
    await until(`(() => { const s = __dope.status, m = /tick (\\d+) of/.exec(s); const k = ${starts.findLastIndex((s) => sec >= s)}; return k < 0 ? /part 1 --/.test(s) : s.startsWith('part ' + (k + 2) + ' ') && !/seeking/.test(s) && m && +m[1] >= ${expectTick(sec)}; })()`, `the picture at ${sec} s`);
    return Date.now() - t0;
  };
  // paused: the canvas against node, at the tick the page says it shows
  const compare = async (name) => {
    await sleep(400);
    const s = await run('({ status: __dope.status, digest: __dope.digest })');
    const c = /counter (\d+)/.exec(s.status), m = /^part (\d) .*tick (\d+) of/.exec(s.status);
    const want = c ? fnv(picture1.rgba(Number(c[1]), new Uint8Array(256000))) : m ? digestAt(m[1] - 2, Number(m[2])) : 'no tick in the status';
    ok(`${name}: ${c ? 'counter ' + c[1] : 'part ' + (m && m[1]) + ' tick ' + (m && m[2])}, canvas = node, byte for byte`, s.digest === want, `${s.digest} ${want} ${s.status}`);
  };
  console.log(`load ${loadavg()[0].toFixed(1)}`);
  // the page has just loaded, nothing is prepared: the worst jump, near the end of part 2, where every picture depends on those before
  await run('(__dope.pause(), 1)');
  const fresh = await jump(partEnds[0] - 1);
  await compare(`first jump on a fresh page, to the end of part 2 (${fresh} ms)`);
  await run('(__dope.play(), 1)');
  const places = [[-1, 8], ...parts.map((p, k) => [k, 20])];
  places.splice(4, 0, [2, 60]); // part 4 twice: fire, terrain
  for (const [k, into] of places) {
    const took = await jump((k < 0 ? 0 : starts[k]) + into);
    await sleep(1500);
    const r = await run(`(async () => { let last = '', n = 0, f = 0, w = 0; const a = performance.now(); while (performance.now() - a < ${SECS * 1000}) { await new Promise(requestAnimationFrame); f++; const d = __dope.digest; if (d !== last) n++; last = d; } const s = (performance.now() - a) / 1000; return { refresh: f / s, pictures: n / s, worker: __dope.workerStats ? __dope.workerStats.fps : 0, tm: __dope.workerStats && __dope.workerStats.timings }; })()`);
    const tm = r.tm || {}, mean = (p) => (p ? (p.sum / p.n).toFixed(1) : '-');
    console.log(`     part ${k + 2}: screen ${r.refresh.toFixed(1)}/s, new pictures on the canvas ${r.pictures.toFixed(1)}/s, made by the worker ${k < 0 ? '- (drawn by the page)' : r.worker.toFixed(1) + '/s'}; jump ${took} ms; worker so far: advance ${mean(tm.advance)}, convert ${mean(tm.render)} ms`);
    ok(`part ${k + 2}: moves`, r.pictures > 10, JSON.stringify(r));
    await run('(__dope.pause(), 1)');
    await compare('paused while playing');
    const a = await run('__dope.digest'); await sleep(300);
    ok('   the picture stands still', a === await run('__dope.digest'));
    await run('(__dope.play(), 1)');
  }
  await run('(__dope.pause(), 1)');
  for (const [k, into] of [[0, 3], [0, 50.5], [0, 110], [0, 77], [1, 40], [2, 10], [2, 70.3], [2, 95], [3, 50], [4, 57.8], [5, 12], [5, 33], [-1, 20]]) {
    const took = await jump((k < 0 ? 0 : starts[k]) + into);
    await compare(`jump (${took} ms)`);
  }
  // the pauses between the parts: the last picture stays
  ok(`the demo lasts ${demoEnd.toFixed(3)} s`, Math.abs(await run('__dope.duration') - demoEnd) < 1e-6);
  const gaps = [[part1[1], starts[0]], ...starts.slice(1).map((s, k) => [partEnds[k], s])];
  for (const [i, [a, b]] of gaps.entries()) {
    const took = await jump((a + b) / 2);
    await compare(`the pause before part ${i + 2} (${took} ms)`);
    const s = await run('__dope.status'), last = i ? `tick ${parts[i - 1].ticks} of` : 'counter 5376 ';
    ok(`   it shows the last picture of part ${i + 1}`, s.includes(last), s);
  }
  await run('(__dope.seek(0.1), 1)'); await sleep(200);
  ok('before part 1: black', await run('__dope.ink') === 0);
  // playing through a pause: the last picture arrives, then the next part
  await jump(starts[1] - 1);
  await run('(__dope.play(), 1)');
  const seen = await run(`(async () => { const s = new Set(), a = performance.now(); while (performance.now() - a < 2000) { await new Promise(requestAnimationFrame); const m = /^part (\\d) .*tick (\\d+) of/.exec(__dope.status); if (m) s.add(m[1] + ':' + m[2]); } return [...s]; })()`);
  ok('playing from part 2 into part 3: the last picture and then the next part', seen.includes('2:' + parts[0].ticks) && seen.some((x) => x.startsWith('3:')), seen.slice(-5).join(' '));
  await run('(__dope.pause(), 1)');
  // a drag of the seek bar: many jumps at once, the last one counts
  await run(`(() => { for (let i = 0; i < 60; i++) __dope.seek(${starts[0] + 40} + i); return 1; })()`);
  await sleep(200);
  await until(`!/seeking/.test(__dope.status)`, 'the drag to settle');
  await compare('60 jumps in a row');
  ok('at the last one', Math.abs(Number(/tick (\d+)/.exec(await run('__dope.status'))[1]) - 99 * TICK_HZ) < 3);
  ok('no errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { failed++; console.log('FAIL', e.message, errors.slice(0, 3).join(' | ')); }
console.log(`load ${loadavg()[0].toFixed(1)}; ${passed}/${passed + failed} passed`);
await quit(failed ? 1 : 0);
