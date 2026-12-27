// playclock.js - the time of the picture, tied to the clock the sound is played by.
//
// While the sound runs the picture follows AudioContext.currentTime, so the two cannot drift apart, and
// the module is started at the picture's time to the sample (setPosAt in vendor/chiptune3.worklet.js).
// Without sound (blocked, no device) the page's own clock takes over.  Seconds everywhere.
//
// Firefox moves currentTime in steps of 512 or 1024 samples (10.7 or 21.3 ms at 48 kHz), longer than a
// picture lasts.  This clock goes by performance.now() and is pulled gently towards the audio clock.

const PULL = 3;                    // per second: a third of a second to close most of a distance
const MOST = 0.1;                  // of a distance, however long ago the last reading was: a single one may be a step old
const FAR = 0.1;                   // more is not a step but a clock that was late, stopped or moved
const APART = 0.03;                // the module is moved again when it is further than this from the picture

class SmoothClock {
  restart() { this.time = null; this.n = 1; }
  at(audio, now) {
    if (this.time == null) { this.now = now; this.n = 1; return this.time = audio; }
    const passed = Math.max(0, now - this.now), next = this.time + passed, off = audio - next;
    this.now = now;
    if (passed >= 0.004) this.n++;
    if (off > FAR) { this.time = audio; this.n = 1; }       // behind: catch up at once
    else if (off > -FAR) this.time = Math.max(this.time, next + off * this.gain(passed));
    // else too far ahead: wait for the audio clock, never run backwards
    return this.time;
  }
  // the worklet is busy for a moment with a jump and the audio clock falls back by that much: close in quickly again
  hurry() { this.n = Math.min(this.n, 12); }
  // How much of the distance to go.  At first the mean of the readings so far, as one alone may be a step old, and
  // for two seconds a quicker pull, because a new context's clock settles late.
  gain(passed) {
    if (passed < 0.004) return PULL * passed;
    return Math.max(Math.min(MOST, PULL * passed), 1 / this.n, this.n < 120 ? MOST : 0);
  }
}

export class PlayClock {
  // moduleTime: the module's position at a time of the picture (a player with one module needs none)
  constructor(moduleTime = t => t) {
    this.moduleTime = moduleTime; this.smooth = new SmoothClock();
    this.pos = this.from = 0; this.playing = false; this.ac = this.cp = null; this.t = 0; this.byAudio = false; this.sent = 0;
  }
  // the player's AudioContext and ChiptuneJsPlayer, once the module is loaded
  attach(ac, cp) {
    this.ac = ac; this.cp = cp;
    // sound that starts late, or again after an interruption, starts where the picture is by then
    ac.addEventListener('statechange', () => { if (this.playing && ac.state === 'running') this.send(); });
    cp.onProgress(m => {
      if (!this.playing || performance.now() - this.sent < 300) return;
      this.read();
      if (this.byAudio && Math.abs(m.pos - this.moduleTime(this.pos + m.at - this.t)) > APART) this.send();
    });
  }
  // The sound is on its way: give it a moment, so that the first picture and the first note start together.
  // A new context says "running" before its clock moves evenly, and the worklet stops the clock while it reads
  // the module, so the readings count from a little later.
  async wake() {
    const until = performance.now() + 1500, wait = ms => new Promise(r => setTimeout(r, ms));
    await Promise.race([this.ac.resume().catch(() => {}), wait(500)]);
    while (this.ac.state === 'running' && !(this.cp.duration && this.ac.currentTime > 0.05) && performance.now() < until) await wait(10);
    await wait(50);
    this.smooth.restart();
    for (let i = 0; i < 16 && this.ac.state === 'running'; i++) { this.read(); await wait(10); }
  }
  // the picture's time now
  read() {
    const now = performance.now() / 1000, byAudio = !!this.ac && this.ac.state === 'running';
    if (!byAudio) this.smooth.restart();
    const t = byAudio ? this.smooth.at(this.ac.currentTime, now) : now;
    if (this.playing && byAudio === this.byAudio) this.pos += Math.max(0, t - this.t);   // never mixes the two clocks in one step
    this.t = t; this.byAudio = byAudio;
    return this.pos;
  }
  // the picture's time at a refresh, from the refresh's own time (requestAnimationFrame's argument, ms):
  // steadier than the moment the page gets to run
  atRefresh(ms) { const pos = this.read(); return this.playing ? Math.max(this.from, pos - Math.max(0, performance.now() - ms) / 1000) : pos; }
  // the module goes where the picture is.  The message arrives some blocks later, so it says which time of
  // the audio clock the position belongs to and the worklet adds what has passed since.
  send() {
    if (!this.cp) return;
    this.read(); this.sent = performance.now();
    this.smooth.hurry();
    this.cp.setPosAt(this.moduleTime(this.pos), this.byAudio ? this.t : this.ac.currentTime);
  }
  seek(pos) { this.read(); this.pos = this.from = pos; if (this.playing) this.send(); }     // paused: start() sends it
  start() { this.from = this.read(); this.playing = true; this.send(); if (this.cp) this.cp.unpause(); }
  stop() { this.read(); this.playing = false; if (this.cp) this.cp.pause(); }
}
