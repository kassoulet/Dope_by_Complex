// musiclib.mjs - does the music play where the picture is?  Measured on the samples the player's worklet
// really puts out: they are recorded inside the page with the audio clock's time, found again in an
// uninterrupted rendering of the module (the player's own worklet run in node), and compared with the
// picture's time at every refresh of the same stretch.  Headless snap Firefox over WebDriver BiDi, muted.
import { spawn } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http';

const NEAR = 8;                                                  // ms: at most 5 on a quiet machine; with other programs at work single runs reached 7.7
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- the module without a jump, left + right
export async function chiptuneRender(web, worklet, config) {
  let Processor;
  globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {} }; } };
  globalThis.registerProcessor = (_n, c) => { Processor = c; };
  globalThis.sampleRate = 48000; globalThis.currentTime = 0;
  await import('file://' + path.join(web, worklet)); await sleep(200);
  return (file, rate, secs) => {
    globalThis.sampleRate = rate;
    const m = new Processor(), send = (cmd, val) => m.handleMessage_({ data: { cmd, val } });
    send('config', { repeatCount: 0, stereoSeparation: 100, interpolationFilter: 0, ...config }); send('play', fs.readFileSync(path.join(web, file)));
    const l = new Float32Array(128), r = new Float32Array(128), out = new Float32Array(Math.ceil(secs * rate / 128) * 128);
    for (let at = 0; at < out.length; at += 128) { l.fill(0); r.fill(0); m.process([], [[l, r]], {}); for (let i = 0; i < 128; i++) out[at + i] = l[i] + r[i]; }
    return out;
  };
}
// which time of `whole` the samples start at: best normalised correlation within `reach` s of `about`
function timeOf(heard, whole, rate, about, reach = 0.4) {
  const n = heard.length, base = Math.round(about * rate), R = Math.round(reach * rate);
  const like = (lag, step) => { let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < n; i += step) { const x = heard[i], y = whole[base + lag + i] || 0; xy += x * y; xx += x * x; yy += y * y; }
    return xy / Math.sqrt(xx * yy + 1e-20); };
  let best = [-2, 0];
  for (let lag = -R; lag <= R; lag += 2) { const c = like(lag, 8); if (c > best[0]) best = [c, lag]; }
  const near = best[1]; best = [-2, 0];
  for (let lag = near - 24; lag <= near + 24; lag++) { const c = like(lag, 1); if (c > best[0]) best = [c, lag]; }
  return { time: (base + best[1]) / rate, like: best[0] };
}

const HOOK = `() => { const Real = window.AudioWorkletNode; if (!Real) return;
  const code = 'registerProcessor("recorder", class extends AudioWorkletProcessor { constructor() { super();'
    + ' this.port.onmessage = (m) => { this.want = m.data; this.got = []; }; }'
    + ' process(i) { if (this.got) { if (!this.got.length) this.from = currentTime;'
    + ' const a = i[0][0], b = i[0][1] || a; this.got.push(...(a ? a.map((x, j) => x + b[j]) : new Float32Array(128)));'
    + ' if (this.got.length >= this.want) { this.port.postMessage({ from: this.from, got: this.got }); this.got = null; } }'
    + ' return true; } })';
  window.AudioWorkletNode = class extends Real { constructor(ac, name, o) { super(ac, name, o);
    if (name === 'recorder') return; window.__audio = ac;
    ac.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))).then(() => {
      const r = new Real(ac, 'recorder', { numberOfOutputs: 0 }); this.connect(r); window.__recorder = r; }); } }; }`;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp' };

// p: { web, root (served, default web), page, render, modules: [{ file, from, secs }] (picture times), ready, play, pause, jump: t => js, playing: js,
//      time: js, canvas: css, busy, settled: js (still jumping / picture drawn), jumps: [s], long: s (20 s of playing from there), end: { near, is: js, hold: true = Play does not start again } or none }
export async function musicTest(p) {
  const root = p.root || p.web, opt = n => process.argv.find(a => a.startsWith('--' + n));
  const server = http.createServer((q, r) => { let u = decodeURIComponent(q.url.split('?')[0]); if (u.endsWith('/')) u += 'index.html';
    const f = path.join(root, u); if (!f.startsWith(root) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = process.argv.slice(2).find(a => a.startsWith('http')) || `http://127.0.0.1:${server.address().port}/${p.page || ''}`;
  const free = n => new Promise(r => { const s = http.createServer().once('error', () => r(false)).listen(n, '127.0.0.1', () => s.close(() => r(true))); });
  let port; do port = 9300 + Math.floor(Math.random() * 500); while (!await free(port));
  const prof = fs.mkdtempSync(path.join(os.homedir(), 'snap/firefox/common/musictest-'));
  fs.writeFileSync(path.join(prof, 'user.js'), 'user_pref("browser.shell.checkDefaultBrowser", false);\nuser_pref("media.autoplay.default", 0);\n'
    + 'user_pref("media.volume_scale", "0.0");\nuser_pref("media.autoplay.blocking_policy", 0);\nuser_pref("media.autoplay.block-webaudio", false);\n');
  const ff = spawn('firefox', ['--headless', '--no-remote', '--profile', prof, `--remote-debugging-port=${port}`, '--width=1100', '--height=900'], { stdio: 'ignore' });
  let ws, fails = 0; const check = (ok, m) => { console.log((ok ? 'ok   ' : 'FAIL ') + m); if (!ok) fails++; };
  try {
    for (let i = 0; i < 100 && !ws; i++) { await sleep(300); try { const w = new WebSocket(`ws://127.0.0.1:${port}/session`); await new Promise((a, b) => { w.onopen = a; w.onerror = b; }); ws = w; } catch {} }
    if (!ws) throw new Error('no connection to Firefox');
    let id = 0; const pend = new Map(), logs = [];
    ws.onmessage = m => { const d = JSON.parse(m.data); if (pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } else if (d.method === 'log.entryAdded' && d.params.level === 'error') logs.push(d.params.text); };
    const send = (method, params = {}) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    await send('session.new', { capabilities: {} }); await send('session.subscribe', { events: ['log.entryAdded'] });
    await send('script.addPreloadScript', { functionDeclaration: HOOK });
    const context = (await send('browsingContext.getTree')).result.contexts[0].context;
    const ev = async e => { const r = await send('script.evaluate', { expression: `(async () => JSON.stringify(await (${e})) ?? "null")()`, target: { context }, awaitPromise: true, resultOwnership: 'none', userActivation: true });
      if (r.error || r.result.type === 'exception') throw new Error(e.slice(0, 60) + ': ' + (r.message || r.result.exceptionDetails.text)); return JSON.parse(r.result.result.value); };
    const until = async (e, s = 60) => { for (let i = 0; i < s * 5; i++) { if (await ev(e)) return true; await sleep(200); } throw new Error('never: ' + e); };
    await send('browsingContext.navigate', { context, url, wait: 'complete' }); await until(p.ready);
    const PIC = `(() => { const c = document.querySelector('${p.canvas}'), d = new Uint32Array(c.getContext('2d').getImageData(0, 0, c.width, c.height).data.buffer); let h = c.height; for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 0x01000193) + (h >>> 15) | 0; return h; })()`;

    const jump = async (t, ms) => { await ev(`(${p.jump(t)}, 0)`); if (p.busy) await until(`!(${p.busy})`); await sleep(ms); };
    const whole = [];
    const measure = async (secs = 0.7) => {
      const r = await ev(`(async () => { const rows = []; let on = true;
        const sound = new Promise(r => { __recorder.port.onmessage = m => { on = false; r(m.data); }; }); __recorder.port.postMessage(Math.round(${secs} * __audio.sampleRate));
        (function look() { rows.push([__audio.currentTime, ${p.time}]); if (on) requestAnimationFrame(look); })();
        const { from, got } = await sound, b = new Uint8Array(new Float32Array(got).buffer); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
        return { rate: __audio.sampleRate, from, sound: btoa(s), rows: rows.slice(1) }; })()`);
      const b = Buffer.from(r.sound, 'base64'), heard = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
      const k = Math.max(0, p.modules.findLastIndex(m => r.rows[0][1] >= m.from)), m = p.modules[k];
      whole[k] ??= p.render(m.file, r.rate, m.secs);
      const picture = r.rows.reduce((a, [t, pos]) => a + pos - m.from - t, 0) / r.rows.length, f = timeOf(heard, whole[k], r.rate, picture + r.from);
      return { off: (f.time - r.from - picture) * 1000, like: f.like };
    };
    const say = m => `${m.off.toFixed(1)} ms (likeness ${m.like.toFixed(2)})`, good = m => Math.abs(m.off) < NEAR && m.like > 0.35;   // less where long notes begun before a jump are missing after it

    if (opt('pictures')) {                                       // a fingerprint of the paused picture at every jump time, to compare two versions
      if (p.beforePictures) { await ev(`(${p.beforePictures}, 0)`); await sleep(2500); }
      for (const t of p.jumps) { await ev(`(${p.jump(t)}, 0)`); let h, same = 0;
        for (let i = 0; i < 200 && same < 6; i++) { await sleep(150); const n = await ev(PIC); same = n === h && (!p.settled || await ev(p.settled)) ? same + 1 : 0; h = n; }
        console.log(`picture ${t} ${h}`); }
      return;
    }
    await ev(`(${p.play}, 0)`); await until(`!!window.__recorder && (${p.time}) > 0.2`); await sleep(300);
    let m = await measure(); check(good(m), `music minus picture, played from the start: ${say(m)}`);
    const all = [], bad = [];
    for (const t of p.jumps) { await jump(t, 400); m = await measure(); all.push(m.off); if (!good(m)) bad.push(t); console.log(`       jump to ${t} s: ${say(m)}`); }
    check(!bad.length, `after ${all.length} jumps: ${Math.min(...all).toFixed(1)} to ${Math.max(...all).toFixed(1)} ms${bad.length ? ', too far at ' + bad.join(', ') : ''}`);
    await ev(`(${p.pause}, 0)`); await sleep(700); const still = await ev(p.time); await sleep(300);
    check(await ev(p.time) === still, 'the picture stands still in the pause'); await ev(`(${p.play}, 0)`); await sleep(400);
    m = await measure(); check(good(m), `after a pause: ${say(m)}`);
    if (opt('short')) { check(!logs.length, 'no page errors ' + logs.join(' | ')); return; }
    await jump(p.long, 400);
    const run = await ev(`new Promise(done => { const from = performance.now(), dt = []; let last = ${p.time}, at = 0, back = 0, far = 0, same = 0, news = 0, n = 0, pic = 0;
      requestAnimationFrame(function look(now) { const t = ${p.time}; if (at) { const e = t - last - (now - at) / 1000; if (t < last) back++; if (now - at < 40) far = Math.max(far, Math.abs(e)); }
        last = t; at = now; n++; if (now - from < 8000) { const h = ${PIC}; if (h !== pic) news++; pic = h; } if (now - from < 19500) requestAnimationFrame(look); else done({ back, far, news: news / 8, n: n / 19.5 }); }); })`);
    m = await measure(); check(good(m), `after 20 s of playing (over ${p.long + 20} s): ${say(m)}`);
    check(run.back === 0 && run.far < 0.03, `the picture's time in those 20 s: ${run.back} steps back, never more than ${(run.far * 1000).toFixed(1)} ms off an even step; ${run.news.toFixed(1)} new pictures/s of ${run.n.toFixed(1)} refreshes/s`);
    if (p.end) {
      await jump(p.end.near, 5000); const h = await ev(PIC); await sleep(500);
      check(await ev(p.end.is) && h === await ev(PIC), `the end: stopped at ${(await ev(p.time)).toFixed(2)} s, last picture held`);
      if (!p.end.hold) { if (await ev(p.playing)) await ev(`(${p.pause}, 0)`); await ev(`(${p.play}, 0)`); await sleep(900); m = await measure(); const t = await ev(p.time);
      check(good(m) && t < 6, `played again from the end: at ${t.toFixed(1)} s, ${say(m)}`); }
    }
    check(!logs.length, 'no page errors ' + logs.join(' | '));
  } catch (e) { check(false, String(e)); } finally {
    try { ws?.close(); } catch {} ff.kill(); await Promise.race([new Promise(r => ff.once('exit', r)), sleep(5000)]); if (ff.exitCode === null && !ff.signalCode) ff.kill('SIGKILL');
    await sleep(300); try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {} server.close();
    if (!opt('pictures')) console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
  }
  process.exit(fails ? 1 : 0);
}
