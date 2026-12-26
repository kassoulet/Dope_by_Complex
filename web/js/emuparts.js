/*
 * dope/emuparts.js -- parts 2..7 on the page: the timeline, the worker, the canvas.
 *
 * The part table (web/data/parts.json) carries what was measured about each
 * block: the words the loader relocates, its entry points, how many timer
 * interrupts its script lasts (`ticks`) and the loader's pause before it.
 * timeline.js makes the start times of them.
 */
import { TICK_HZ } from "./ports/image.js";
import { timeline } from "./timeline.js";

export class EmuParts {
  /** @param blocks the unpacked RNC blocks of DOPE.EXE (0..7) */
  static async load(blocks, base = "data/") {
    const table = await (await fetch(base + "parts.json")).json();
    return new EmuParts(blocks, table);
  }

  constructor(blocks, table) {
    this.parts = table.parts;
    Object.assign(this, timeline(table)); // part1, starts, ends, end
    this.worker = new Worker(new URL("./emuworker.js", import.meta.url), { type: "module" });
    this.frame = null; // the picture on the canvas
    this.queue = []; // pictures the worker made ahead, oldest first
    this.id = 0; // counts restarts: pictures of an earlier one are stale
    this.stats = { fps: 0 };
    this.seeking = false;
    this.cur = -1;
    this.lastT = -1;
    this.forceRestart = true;
    this.image = null;
    this.worker.onmessage = (e) => {
      const d = e.data;
      if (d.type !== "frame") return;
      if (d.id !== this.id) { this.recycle(d); return; }
      this.queue.push(d); this.stats = d.stats; this.seeking = false;
    };
    this.worker.postMessage({
      cmd: "init",
      blocks: this.parts.map((p) => blocks[p.block].slice()),
      parts: this.parts,
    });
  }

  /** Give a frame's buffer back to the worker for the next picture. */
  recycle(f) {
    const buf = f.rgba.buffer;
    f.rgba = null;
    this.worker.postMessage({ cmd: "recycle", buf }, [buf]);
  }

  /** Index of the part that is on screen at `t` seconds (>= starts[0]); in a pause, the one before it. */
  partAt(t) {
    let k = 0;
    while (k + 1 < this.starts.length && t >= this.starts[k + 1]) k++;
    return k;
  }

  /** The player jumped: restart the part and fast forward. */
  markSeek() { this.forceRestart = true; }

  /** Tell the worker where the clock is, and paint the picture of the tick that is due (or the last before it). */
  draw(t, ctx, running) {
    const k = this.partAt(t);
    const tick = Math.min((t - this.starts[k]) * TICK_HZ, this.parts[k].ticks); // after its end a part's last picture stays
    if (k !== this.cur || this.forceRestart || Math.abs(t - this.lastT) > 1.5) {
      this.cur = k;
      this.forceRestart = false;
      while (this.queue.length) this.recycle(this.queue.shift());
      this.seeking = true;
      this.worker.postMessage({ cmd: "play", id: ++this.id, part: k, offset: Math.floor(tick), tick, running });
    } else {
      this.worker.postMessage({ cmd: "clock", part: k, tick, running });
    }
    this.lastT = t;
    let f = null;
    while (this.queue.length && this.queue[0].tick <= tick) { if (f) this.recycle(f); f = this.queue.shift(); }
    if (f) {
      this.frame = f;
      ctx.putImageData(new ImageData(f.rgba, 320, 200), 0, 0);
      this.recycle(f);
    }
    return k;
  }
}
