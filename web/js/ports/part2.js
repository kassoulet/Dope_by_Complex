/*
 * dope/ports/part2.js -- part 2 of DOPE ("credits"), ported from block 2.
 *
 * The same 3D engine as parts 3, 5, 6 and 7 (the oldest copy of it: block 5's
 * code assembled 0xb30 bytes earlier, a sort that starts at bit 18, the
 * phong lookup with `shld 9`), drawing a few soft shapes.  What makes
 * part 2 different is the way the picture reaches the screen:
 *
 *  - the polygons are drawn into the BAND buffer (seg 0x4527), a 320 x 200
 *    byte picture that holds, in rows around 0x6e00, a strip of credits (40
 *    rows, one of four, `[0x1904]` says which);
 *  - the compose (0x3780) then builds the screen in a second buffer (0x5517):
 *    for every pixel, `out = shade[(old << 8) | band]` where `old` is what
 *    that same pixel of the second buffer held the frame before.  The table
 *    (0x1a98) is `0x80 | (0x1a0*old + 0x60*band) / 2 / 256`: a recursive
 *    mix of the new shape with the last picture, i.e. trails and glow.
 *    The old buffer keeps its high bit set, which the table ignores;
 *  - the label is pasted in the second buffer, which is then copied to the
 *    screen; the band buffer is cleared (or filled with the next picture,
 *    `[0x1947]`) for the next frame.
 *
 * The timer interrupt also fades the palette in from black while
 * `[0x193f]` is 1 (0x2680), rewriting all 768 DAC values through a 64 entry
 * ramp every tick; the script ends by setting the whole palette to white.
 */
import { Part3, A3 } from './part3.js';
import { OFF2 } from './engine3d.js';
import { V2 } from './raster3.js';
import { seg, RELOC } from './part4.js';
import script from './data/part2script.js';

const A2 = {
  ...A3, labPos: 0x1955, labVel: 0x1957, spin: 0x1963, tickFlag: 0x1924, ticks: 0x1928, frames: 0x192c,
  base: 0x1931, count: 0x1933, cull: 0x1935, selA: 0x194f, selB: 0x194d,
  fadeOn: 0x193f, fadePos: 0x1941, mode: 0x1904, picture: 0x1947, bandAt: 0x3626, pal: 0x1f10, ramp: 0x2510, gradient: 0x1965,
};
const u16 = (v) => v & 0xffff;

/**
 * Where a jump may start.  The glow is a feedback loop, so a picture depends on all the pictures before
 * it; but the loop forgets.  [from, sure, guess]: a run started at tick `from` with the screen of `guess` (Part2.guess)
 * has the same picture, byte for byte, as the uninterrupted run from tick `sure` on.  Found by trying a start every
 * 20 ticks (every 4 from 1540 to 2100) with each guess; checked by tests/test_rate.mjs and tests/test_jumps.mjs.
 */
export const STARTS = [
  [0, 0, 0], [140, 599, 2], [160, 629, 2], [200, 766, 2], [260, 767, 2], [340, 851, 2], [360, 995, 2], [720, 1067, 2], [1000, 1305, 0],
  [1020, 1589, 2], [1040, 1771, 2], [1380, 2184, 2], [1400, 2198, 2], [1556, 2267, 2], [2044, 2687, 2], [2340, 2864, 2], [2360, 2942, 2], [2380, 2980, 2],
  [2680, 3008, 2], [2920, 3144, 1], [3120, 3419, 2], [3220, 3708, 0], [3300, 3790, 0], [3360, 3897, 2], [3380, 3909, 0], [3440, 3981, 0], [3720, 4030, 1],
  [4140, 4306, 1], [4480, 4704, 1], [4720, 5080, 1], [5140, 5318, 1], [5620, 5734, 1], [5700, 6135, 1], [5780, 6150, 1], [5900, 6194, 1], [5920, 6202, 1],
  [5940, 6208, 1], [5960, 6243, 1], [6040, 6260, 1], [6060, 6674, 2], [6260, 6734, 2], [6340, 6748, 0], [6460, 6749, 1], [6480, 6751, 1], [6500, 6780, 2],
  [6540, 6793, 1], [6600, 6826, 1], [6700, 6893, 0], [6780, 6974, 2], [6820, 7034, 1], [6900, 7086, 2], [6940, 7190, 1], [6980, 7228, 2], [7000, 7257, 2],
];
export const SAVE_EVERY = 70; // ticks between the screens kept for later jumps

export class Part2 extends Part3 {
  constructor(image, opts = {}) {
    super(image, opts);
    this.band = image.subarray(seg(0x4527), seg(0x4527) + 0x10000);
    this.screen = image.subarray(seg(0x5517), seg(0x5517) + 0x10000);
    this.band32 = new Int32Array(this.band.buffer, this.band.byteOffset, 16000);
    this.screen32 = new Int32Array(this.screen.buffer, this.screen.byteOffset, 16000);
    this.cleared = false;
    this.shade = image.subarray(seg(0x3527), seg(0x3527) + 0x10000);
    this.cs.set(image.subarray(seg(0x6507) + 0x10, seg(0x6507) + 0x10 + 720), A2.pal);
    this.cs.set(image.subarray(seg(0x2bd2) + 0x2da, seg(0x2bd2) + 0x2da + 48), A2.pal + 720);
    this.shadeTable();
    this.setW(A2.gradient, 0x18); // 0x38ec
    this.gradientMap();
    this.saved = opts.saved || new Map(); // tick -> screen buffer, from any run of this part: a jump starts at the nearest one
    this.toGuess = false;
    this.from = -1; // the first tick of the unbroken run of pictures this run is making
  }

  /** The pictures feed back, so once a run has started every tick is drawn.  A new run starts as late as it can. */
  mustDraw(last) {
    if (this.from < 0) {
      this.from = 0;
      for (const [from, sure] of STARTS) if (sure <= last) this.from = from;
      for (const at of this.saved.keys()) if (at < last && at > this.from) this.from = at;
    }
    return this.total === 0 || this.total >= this.from - 1; // the pass before leaves the band buffer as it should be
  }

  pass(draw) {
    if (this.total === this.from && this.from > 0) {
      const s = this.saved.get(this.from);
      if (s) this.screen.set(s); else this.toGuess = true; // needs the band of this pass: see compose
    }
    super.pass(draw);
    const t = this.total;
    // from `sure` on the screen is the real one, and so are all after it
    if (t % SAVE_EVERY === 0 && !this.saved.has(t) && t > this.from && this.real()) this.saved.set(t, this.screen.slice(0, 64000));
  }

  /** Is the screen buffer the uninterrupted run's? */
  real() {
    const s = STARTS.find(([from]) => from === this.from);
    return !s || this.total >= s[1];
  }

  /** 0x1a98 -- the compose table: out = 0x80 | ((0x1a0 * old + 0x60 * band) >> 1 + carry) >> 8, for old 0..63, band 0..127, three mirrors */
  shadeTable() {
    const t = this.shade;
    for (let hi = 0x3f; hi >= 0; hi--) {
      for (let lo = 0x7f; lo >= 0; lo--) {
        let ax = (hi * 0x1a0 + lo * 0x60) & 0xffff;
        ax = (ax >> 1) + (ax & 1);
        const v = ((ax & 0xffff) >> 8) | 0x80;
        const bx = (hi << 8) | lo;
        t[(bx + 0x80) & 0xffff] = v;
        t[(bx - 0x8000) & 0xffff] = v;
        t[(bx - 0x7f80) & 0xffff] = v;
      }
    }
  }

  /** 0x1a67 -- the 128 x 128 map the phong polygons read, rows 0x100 apart: (slope * x + (0x100 - slope) * y) >> 8 */
  gradientMap() {
    const map = this.image.subarray(seg(0x3527), seg(0x3527) + 0x10000), s = this.w(A2.gradient);
    this.slope = s;
    let dx = 0, di = 0;
    for (let y = 0; y < 0x80; y++) {
      let cx = 0;
      for (let x = 0; x < 0x80; x++) { map[di++] = ((cx + dx) >> 8) & 0xff; cx = u16(cx + s); }
      dx = u16(dx + 0x100 - s);
      di += 0x80;
    }
  }

  tick() {
    super.tick();
    const A = this.A;
    if (this.ending) return;
    if (this.w(A.fadeOn) === 1) {
      let at = this.w(A.fadePos);
      const from = at;
      if (at >= 0x3f00) { this.setW(A.fadeOn, 0); this.setW(A.fadePos, 0x3e7f); }
      this.setW(A.fadePos, this.w(A.fadePos) + 0xff);
      const r = new Uint8Array(64);
      for (let i = 0, ax = from; i < 64; i++) { r[i] = ax >> 8; if (ax <= 0x3f00) ax = u16(ax + 0x100); } // 0x2650 (part 4's divides its step by 16, this one does not)
      this.cs.set(r, A.ramp);
      for (let i = 0; i < 768; i++) this.dac[i] = this.cs[A.ramp + this.cs[A.pal + i]];
    }
  }

  /** the script's extra operations */
  op(name) {
    if (name === 'map') this.gradientMap();
    else if (name === 'clearshade') { // 0x3b5d: three table cells and the upper half of the segment
      const t = this.shade;
      t[0x80] = 0; t[0x8000] = 0; t[0x8080] = 0;
      t.fill(0, 0x8000, 0x10000);
      this.cleared = true;
    }
  }

  nextStep() {
    this.step++;
    const steps = this.cfg.script;
    if (this.step >= steps.length) { this.finish(); return; }
    for (const [kind, a, size, v] of steps[this.step].ops) {
      if (kind === 'set') (size === 4 ? this.setD(a, v) : this.setW(a, v));
      else if (kind === 'dec') this.setW(a, this.w(a) - 1);
      else if (kind === 'inc') this.setW(a, this.w(a) + 1);
      else this.op(a);
    }
    this.setD(this.A.ticks, 0);
    this.setD(this.A.frames, 0);
  }

  scriptCheck() {
    if (this.done || this.ending) return;
    this.setD(this.A.frames, this.d(this.A.frames) + 1);
    const t = this.cfg.script[this.step].ticks;
    if (t !== null && this.d(this.A.ticks) >= t) this.nextStep();
  }

  /**
   * The recursive mix, out = shade[(old << 8) | band] for the 64000 pixels.  Both kinds of cells the picture lives on
   * hold a straight formula (shadeTable, gradientMap), so four pixels at a time are computed instead of looked up:
   *  - old 0x80..0xbf: 0x80 | (13 * (old & 63) + 3 * (band & 127)) >> 4, whatever the band's high bit;
   *  - once the script has cleared those (`clearshade`), old and band below 0x80: (slope * band + (0x100 - slope) * old) >> 8.
   * Four pixels with one outside them go through the table, and black stays black where nothing is drawn.
   */
  glow() {
    const t = this.shade, scr = this.screen, band = this.band, s32 = this.screen32, b32 = this.band32, imul = Math.imul;
    // the formula's two factors and its shift; which high bits must be there, among which
    const cleared = this.cleared, fOld = cleared ? 0x100 - this.slope : 13, fBand = cleared ? this.slope : 3, down = cleared ? 8 : 4;
    const olds = cleared ? 0x80808080 | 0 : 0xc0c0c0c0 | 0, bands = cleared ? 0x80808080 | 0 : 0, high = cleared ? 0 : 0x80808080 | 0;
    const black = t[0] === 0;
    for (let i = 0; i < 16000; i++) {
      const s = s32[i], b = b32[i];
      if (black && (s | b) === 0) continue;
      if (((s & olds) ^ high | (b & bands)) === 0) {
        const even = (imul(fOld, s & 0x007f007f) + imul(fBand, b & 0x007f007f)) >>> down;
        const odd = (imul(fOld, (s >>> 8) & 0x007f007f) + imul(fBand, (b >>> 8) & 0x007f007f)) >>> down;
        s32[i] = (even & 0x007f007f) | ((odd & 0x007f007f) << 8) | high;
      } else {
        for (let k = 4 * i; k < 4 * i + 4; k++) scr[k] = t[(scr[k] << 8) | band[k]];
      }
    }
  }

  /**
   * A screen to start a jump with, made from the band of its first picture: as if that picture had stood still for
   * long.  0: black.  1: where the glow of a still band comes to rest from above, which is the band's own values.
   * 2: from below, by letting it glow 24 times from black.
   */
  guess(kind) {
    const scr = this.screen, band = this.band;
    if (kind === 1) for (let i = 0; i < 64000; i++) scr[i] = this.cleared ? band[i] & 127 : 0x80 | Math.min(63, band[i] & 127);
    else scr.fill(0, 0, 64000);
    if (kind >= 2) for (let k = 0; k < 24; k++) this.glow();
  }

  /** 0x370c.. -- the band, the recursive shade, the label, the screen, the next band */
  compose() {
    this.setD(this.A.tickFlag, 0);
    this.credits();
    if (this.toGuess) { this.toGuess = false; this.guess(STARTS.find(([from]) => from === this.from)[2]); }
    this.glow();
    this.label();
    this.vram.set(this.screen.subarray(0x140, 0x140 + 64000));
    // the next band: black, or the next picture
    const band = this.band, img = this.image;
    if (this.w(this.A.picture) === 1) band.set(img.subarray(seg(0xec3), seg(0xec3) + 64320), 0x140);
    else band.fill(0, 0x140, 0x140 + 64320);
    return this.vram;
  }

  /** the strip of credits into the band */
  credits() {
    const band = this.band, img = this.image, mode = this.sw(this.A.mode), at = this.w(this.A.bandAt);
    if (mode === -2) return;
    const from = u16(Math.imul(mode, 0x2800) + 0xdb0a), src = seg(0x451), n = 0x2800;
    if (at + n <= 0x10000 && from + n <= 0x10000) {
      if (mode === -1 || mode === 0) band.fill(mode === 0 ? 0x80 : 0, at, at + n);
      else band.set(img.subarray(src + from, src + from + n), at);
    } else { // a strip that wraps round its segment
      for (let k = 0; k < n; k++) band[u16(at + k)] = mode === -1 ? 0 : mode === 0 ? 0x80 : img[src + u16(from + k)];
    }
  }

  /** the label, pasted into the screen buffer */
  label() {
    const scr = this.screen, img = this.image, slide = this.sw(this.A.labPos);
    if (slide < 0) return;
    let di = 0xb40, ax = slide;
    if (ax > 0x46) { di += ax; ax = 0x46; di -= ax; }
    const dx = 0x46 - ax;
    let si = 0x30a + dx;
    const lab = seg(0x2bd2);
    for (let r = 0; r < 44; r++) { for (let k = 0; k < ax; k++) scr[u16(di + k)] = img[lab + si + k]; si += ax + dx; di += 0x140; }
  }

  draw3d() {
    const n = this.objects();
    this.sortFaces(n);
    this.polygons();
  }

  finish() {
    this.ending = true;
    this.dac.fill(63); // 0x44f8: the last act is a white screen
    this.done = true;
  }
}

Part2.CFG = {
  script, gsSeg: 0x2ccd, fbSeg: 0x4527, A: A2, L: OFF2, V: V2, background: 0x4527, label: 0x2bd2, csSize: 0x3800, tShift: 9, texData: true, roundMatrix: true, rowsAt: 0,
  dac: [[0x6507, 0x10, 720, 0], [0x2bd2, 0x2da, 48, 720]],
};
void RELOC;
