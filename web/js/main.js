/*
 * dope/main.js -- glue: DOPE.MOD through libopenmpt and Web Audio, and the pictures at 320x200
 * on the canvas.
 *
 * The page plays the demo in order.  Part 1 is the original's own picture and palette, transcoded
 * from DOPE.EXE (web/js/part1.js) and driven by the song clock, so the first 38 s are the 1995
 * thing; then the page hands over to the ports of parts 2..7
 * (web/js/ports/, run in a worker by emuworker.js).  `?vm=1` plays part 1 on its own.
 *
 * Transport: one song clock (the number of audio frames rendered) drives every picture, so pause
 * freezes both and seek moves both.  The canvas is 320x200 but shown 4:3, the shape a VGA monitor
 * gave mode 13h.
 */


import { findBlocks } from "./rnc.js";
import { EmuParts } from "./emuparts.js";
import { Part1, W, H, counterAt, END_COUNTER, PART1_SECONDS } from "./part1.js";

const $ = (id) => document.getElementById(id);
const canvas = $("screen");
const status = $("status");
const playBtn = $("play");
const seekBar = $("seek");
const timeLabel = $("time");
const aspectBtn = $("aspect");

const params = new URLSearchParams(location.search);
const originalMode = params.has("vm") || params.get("part") === "1"; // part 1 only
const stillSeconds = params.has("t") ? Math.max(0, Number(params.get("t")) || 0) : null;

const pctx = canvas.getContext("2d");
pctx.imageSmoothingEnabled = false;

let songInfo = null; // what libopenmpt says about DOPE.MOD: channels, patterns, orders
let epoch = 0; // counts seeks; positions the audio thread sent before the latest one are stale
let posTime = 0; // the audio clock when framesDone was reported
let bytes = null;
let audio = null;
let node = null;
let sr = 44100;
let duration = originalMode ? PART1_SECONDS : 460; // replaced by the part lengths once DOPE.EXE is read
let emu = null; // parts 2..7 and the times of all parts
let part1Start = 0; // the module plays for a moment before part 1 is loaded
let started = false;
let clockOn = false; // the clock only runs once DOPE.EXE, the module and the audio are ready
let paused = false;
let framesDone = 0; // song clock, in output frames
let wallT = 0; // silent fallback clock
let wallMark = 0;
let part = null;
let partImage = null;
let playing = null;
let lastRaf = 0;
const perf = {}; // timings for tools/perf.mjs: name -> {n, sum, max, over}
function perfNote(name, ms) {
  const p = perf[name] || (perf[name] = { n: 0, sum: 0, max: 0, over: 0 });
  p.n++; p.sum += ms; if (ms > p.max) p.max = ms; if (ms > (name === "raf" ? 25 : 20)) p.over++;
}
let lastLevel = 0; // peak of the last audio block, for the browser check

/* ------------------------------------------------------------------ aspect */

// mode 13h is 320x200 shown on a 4:3 tube: pixels are 1.2 times taller than wide
let squarePixels = false;
function applyAspect() {
  canvas.style.aspectRatio = squarePixels ? "16 / 10" : "4 / 3";
  aspectBtn.textContent = squarePixels ? "aspect: 16:10 (raw)" : "aspect: 4:3 (CRT)";
}
aspectBtn.addEventListener("click", () => { squarePixels = !squarePixels; applyAspect(); });
applyAspect();

/* ------------------------------------------------------------------ CRT scanlines */

// CSS overlay, one dark band per source row.  The band period must be a whole number k of device
// pixels (no moire), so with CRT on the stage height is snapped to k*H device pixels.  Display only.
const stage = $("stage"), crtBox = $("crtbox"), crtLabel = $("crtl"), crtEl = $("crt");
let crtWanted = false;
try { crtWanted = localStorage.getItem("crt") === "1"; } catch (e) {}
crtBox.checked = crtWanted;
function layoutCrt() {
  const dpr = window.devicePixelRatio || 1;
  const ratio = squarePixels ? 1.6 : 4 / 3;
  const availCss = Math.min(window.innerHeight - 170, stage.parentElement.clientWidth / ratio);
  const k = Math.floor(availCss * dpr / H);
  const ok = k >= 2;
  crtBox.disabled = !ok;
  crtLabel.classList.toggle("off", !ok);
  crtLabel.title = ok ? "CRT scanlines (C)" : "window too small for CRT scanlines";
  const on = crtWanted && ok;
  stage.classList.toggle("crt", on);
  stage.style.width = on ? `${k * H * ratio / dpr}px` : "";
  stage.style.height = on ? `${k * H / dpr}px` : "";
  crtEl.style.setProperty("--p", `${k / dpr}px`);
}
function setCrt(v) {
  crtWanted = v; crtBox.checked = v;
  try { localStorage.setItem("crt", v ? "1" : "0"); } catch (e) {}
  layoutCrt();
}
crtBox.addEventListener("change", () => setCrt(crtBox.checked));
document.addEventListener("keydown", (e) => { if ((e.key === "c" || e.key === "C") && !e.ctrlKey && !e.metaKey && !e.altKey && !crtBox.disabled) setCrt(!crtWanted); });
window.addEventListener("resize", layoutCrt); // also fires on fullscreen and dpr changes
document.addEventListener("fullscreenchange", layoutCrt);
const dprWatch = () => matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", () => { layoutCrt(); dprWatch(); }, { once: true });
dprWatch();
aspectBtn.addEventListener("click", layoutCrt);
layoutCrt();

window.addEventListener("error", (e) => { status.textContent = `JS error: ${e.message}`; });

/* ------------------------------------------------------------------ clock */

function now() {
  if (!clockOn) return wallT; // still loading: the song has not started
  if (!node) return wallT + (paused || !started ? 0 : performance.now() / 1000 - wallMark);
  // the audio thread reports every 2048 frames: extrapolate between reports
  const extra = paused ? 0 : Math.min(4096 / sr, Math.max(0, audio.currentTime - posTime));
  return framesDone / sr + extra;
}

// The browser moves audio.currentTime in steps longer than a tick, which would show one picture twice and
// skip the next.  The pictures follow the computer's clock instead, pulled gently towards the song's.
let smoothT = 0, smoothWall = 0;
function pictureTime() {
  const t = now(), w = performance.now() / 1000, guess = smoothT + w - smoothWall;
  smoothT = paused || Math.abs(t - guess) > 0.1 ? t : guess + (t - guess) * 0.05;
  smoothWall = w;
  return smoothT;
}

function seekTo(seconds) {
  seconds = Math.max(0, Math.min(duration - 0.05, seconds));
  if (emu) emu.markSeek();
  epoch++;
  if (node) node.port.postMessage({ cmd: "seek", seconds, epoch });
  framesDone = Math.round(seconds * sr);
  wallT = seconds;
  wallMark = performance.now() / 1000;
  if (audio) posTime = audio.currentTime;
  drawAt(seconds);
  updateTransport(seconds);
}

function setPaused(p) {
  if (!started) return;
  if (p === paused) return;
  const t = now();
  paused = p;
  if (!node) { wallT = t; wallMark = performance.now() / 1000; }
  playBtn.textContent = paused ? "▶ play" : "❚❚ pause";
  if (node) { node.port.postMessage({ cmd: "pause", on: paused }); if (paused) lastLevel = 0; }
  if (audio && !paused) { audio.resume().catch(() => {}); posTime = audio.currentTime; }
}

function updateTransport(t) {
  if (!seekBar.matches(":active")) seekBar.value = String(Math.round((t / duration) * 1000));
  const f = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, "0")}`;
  timeLabel.textContent = `${f(t)} / ${f(duration)}`;
}

/* ------------------------------------------------------------------- audio */

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`cannot load ${url} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

// The song is rendered by libopenmpt in an AudioWorklet (js/audioworklet.js), on the audio thread, so
// nothing the page draws can make it stutter.  The song clock is the number of frames it reports having
// rendered; between reports (every 2048 frames) it is extrapolated from the audio clock.
async function startAudio() {
  audio = new AudioContext();
  audio.resume().catch(() => {});
  sr = audio.sampleRate;
  await audio.audioWorklet.addModule(new URL("./audioworklet.js", import.meta.url));
  node = new AudioWorkletNode(audio, "dope-song", { numberOfInputs: 0, outputChannelCount: [2] });
  const ready = new Promise((resolve) => {
    node.port.onmessage = (e) => {
      const d = e.data;
      if (d.type === "ready") resolve(d);
      else if (d.type === "pos" && d.epoch === epoch) {
        framesDone = d.frames;
        posTime = d.time;
        lastLevel = paused ? 0 : d.peak;
      }
    };
  });
  const copy = bytes.slice();
  node.port.postMessage({ cmd: "load", bytes: copy }, [copy.buffer]);
  songInfo = await ready;
  node.connect(audio.destination);
}

async function start() {
  if (started) return;
  started = true;
  status.textContent = "loading DOPE.MOD...";
  bytes = await fetchBytes("../DOPE.MOD");

  status.textContent = "reading DOPE.EXE...";
  try {
    const blocks = findBlocks(await fetchBytes("../DOPE.EXE")).map((b) => b.data);
    part = new Part1(blocks[1]);
    if (!originalMode) {
      emu = await EmuParts.load(blocks);
      part1Start = emu.part1[0];
      duration = emu.end;
    }
  } catch (err) {
    console.warn("DOPE.EXE parts unavailable:", err);
  }
  try {
    await startAudio();
    status.textContent = `DOPE.MOD - ${songInfo.channels} channels, ${songInfo.patterns} patterns, ${songInfo.orders} orders (libopenmpt)`;
  } catch (err) {
    node = null; // blocked autoplay or no AudioWorklet: the pictures keep running silently
    console.warn("audio unavailable:", err);
    status.textContent = "DOPE.MOD (audio unavailable)";
  }
  wallMark = performance.now() / 1000;
  clockOn = true;
  playBtn.disabled = false;
  playBtn.textContent = "❚❚ pause";
  requestAnimationFrame(frame);
}

/* ----------------------------------------------------------------- drawing */

function frame() {
  const t = pictureTime();
  perfNote("raf", performance.now() - lastRaf); lastRaf = performance.now();
  if (t >= duration - 0.05) { seekTo(0); } else { drawAt(t); updateTransport(t); }
  requestAnimationFrame(frame);
}

// The demo in order: part 1's own frames, then the ports.  Between two parts the last picture stays.
function drawAt(t) {
  const counter = counterAt(t - part1Start);
  if (part && (emu ? t < emu.starts[0] : counter < END_COUNTER)) {
    playing = "part1";
    partImage = partImage || pctx.createImageData(W, H);
    if (t < part1Start) for (let i = 0; i < partImage.data.length; i += 4) partImage.data.set([0, 0, 0, 255], i); // the original is still in text mode
    else part.rgba(counter, partImage.data);
    pctx.putImageData(partImage, 0, 0);
    status.textContent =
      `original part 1 -- counter ${counter} / ${END_COUNTER}` +
      `  scroll ${4 * (counter >> 4)}  pan ${part.panPixels(counter)}`;
    return;
  }
  if (!emu) return;
  const k = emu.draw(t, pctx, !paused);
  const s = emu.stats;
  status.textContent = `part ${k + 2} (block ${emu.parts[k].block}) ` + `ported to JavaScript (${emu.parts[k].port}.js) -- ` +
    (emu.seeking ? "seeking..." : `${s.fps.toFixed(0)} pictures/s, tick ${emu.frame ? emu.frame.tick : 0} of ${emu.parts[k].ticks}`);
}

/* ---------------------------------------------------------------- controls */

const run = (fn) => fn().catch((err) => { status.textContent = `error: ${err.message}`; console.error(err); });

canvas.addEventListener("click", () => { if (!started) run(start); else setPaused(!paused); });
playBtn.addEventListener("click", () => { if (!started) run(start); else setPaused(!paused); });
seekBar.addEventListener("input", () => { if (started) seekTo((seekBar.value / 1000) * duration); });
document.addEventListener("keydown", (e) => {
  if (!started || e.target === seekBar && e.key.startsWith("Arrow")) return;
  const key = { " ": () => setPaused(!paused), ArrowLeft: () => seekTo(now() - 5), ArrowRight: () => seekTo(now() + 5),
    Home: () => seekTo(0), j: () => seekTo(now() - 10), l: () => seekTo(now() + 10), k: () => setPaused(!paused) }[e.key];
  if (key) { e.preventDefault(); key(); }
});

/* --------------------------------------------------------------- test hook */

// tests/test_browser.mjs drives the page through this object: it reads the
// song clock, the visible picture and the audio level, and moves the transport
// the way the buttons and keys do.  The demo itself never looks at it.
function canvasDigest() {
  const d = pctx.getImageData(0, 0, W, H).data;
  let h = 0x811c9dc5;
  for (let i = 0; i < d.length; i++) {
    h ^= d[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function canvasInk() { // non-black pixels, to tell a picture from a blank card
  const d = pctx.getImageData(0, 0, W, H).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] || d[i + 1] || d[i + 2]) n++;
  return n;
}

window.__dope = {
  get started() { return started; },
  get paused() { return paused; },
  get t() { return now(); },
  get duration() { return duration; },
  get status() { return status.textContent; },
  get audioState() { return audio ? audio.state : null; },
  get audioLevel() { return lastLevel; },
  get frames() { return framesDone; },
  get perf() { return perf; },
  get workerStats() { return emu ? emu.stats : null; },
  resetPerf() { for (const k of Object.keys(perf)) delete perf[k]; },
  get aspect() { return getComputedStyle(canvas).aspectRatio; },
  get digest() { return canvasDigest(); },
  get ink() { return canvasInk(); },
  play: () => (started ? setPaused(false) : run(start)),
  pause: () => setPaused(true),
  seek: (seconds) => seekTo(seconds),
};

// draw an attract frame straight away so the page is never blank
updateTransport(0);

if (stillSeconds !== null) {
  // ?t=N pins the picture at N seconds: one frame, no audio (headless checks)
  run(async () => {
    const blocks = findBlocks(await fetchBytes("../DOPE.EXE")).map((b) => b.data);
    part = new Part1(blocks[1]);
    if (!originalMode) { emu = await EmuParts.load(blocks); part1Start = emu.part1[0]; }
    drawAt(stillSeconds);
    // a part answers a moment later (the worker has to move its clock): keep asking
    if (emu) setInterval(() => drawAt(stillSeconds), 250);
  });
} else if (params.has("autostart")) {
  run(start);
} else if (location.protocol === "file:") {
  status.textContent = "serve this folder over http (python3 -m http.server) and reload";
} else {
  status.textContent = originalMode ? "click to play the original part 1 (pixel exact)" : "click to start";
}
