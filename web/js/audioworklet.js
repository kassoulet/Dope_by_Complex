/*
 * dope/audioworklet.js -- DOPE.MOD in libopenmpt, rendered on the audio thread.
 *
 * messages in:   {cmd:'load', bytes}          -> {type:'ready', channels, patterns, orders, duration}
 *                {cmd:'seek', seconds, at}    the song is at `seconds` when the audio clock is at `at`, to the
 *                                             sample (the message takes a moment: the time since is added)
 *                {cmd:'pause', on}            silence, and the song does not move
 * messages out:  {type:'pos', frames, time, peak}  every 2048 frames: how many frames the song has
 *                rendered, the audio clock's time for that place, and the peak of the last block
 */
import { Song } from "./openmpt.js";

class DopeSong extends AudioWorkletProcessor {
  constructor() {
    super();
    this.song = null;
    this.paused = false;
    this.frames = 0;
    this.since = 0;
    this.peak = 0;
    this.jump = null;
    this.port.onmessage = async (e) => {
      const d = e.data;
      if (d.cmd === "load") {
        this.song = await Song.load(d.bytes);
        const s = this.song;
        this.port.postMessage({ type: "ready", channels: s.channels, patterns: s.patterns, orders: s.orders, duration: s.duration });
      } else if (d.cmd === "seek" && this.song) {
        this.jump = d;
      } else if (d.cmd === "pause") this.paused = d.on;
    };
  }

  process(inputs, outputs) {
    if (!this.song || this.paused) return true; // the output stays silent
    const l = outputs[0][0], r = outputs[0][1], n = l.length;
    if (this.jump) {
      const seconds = this.jump.seconds + Math.max(0, currentTime - this.jump.at);
      this.jump = null;
      this.song.seekExact(seconds, sampleRate);
      this.frames = Math.round(seconds * sampleRate);
      this.since = 0;
    }
    this.song.render(l, r, n, sampleRate);
    for (let i = 0; i < n; i++) { const a = l[i] < 0 ? -l[i] : l[i]; if (a > this.peak) this.peak = a; }
    this.frames += n;
    this.since += n;
    if (this.since >= 2048) {
      this.port.postMessage({ type: "pos", frames: this.frames, time: currentTime + n / sampleRate, peak: this.peak });
      this.since = 0;
      this.peak = 0;
    }
    return true;
  }
}
registerProcessor("dope-song", DopeSong);
