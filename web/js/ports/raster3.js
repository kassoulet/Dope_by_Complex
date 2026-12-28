/*
 * dope/ports/raster3.js -- the triangle rasteriser of the shared 3D engine,
 * ported from block 3 (0x2311 and the two scanline loops 0x20f0 / 0x21e0).
 *
 * What it draws: a triangle whose three corners carry two attributes each,
 * both interpolated linearly across the triangle, each as two 16 bit lanes
 * packed in one 32 bit number:
 *
 *   T  (the normal's x,y)          -> a 7 bit position in a 128 x 128 map `fs`;
 *                                     the byte found there picks a row of `ds`
 *   U  (the rotated normal's x,y)  -> the position inside that row
 *
 * pixel = ds[ row(fs[T]) + U ]: two table lookups per pixel and nothing else
 * but adding the two gradients.  That is the "phong" look: the colour depends
 * on the interpolated direction of the surface, not on a flat shade.  (Parts
 * 5, 6 and 7 keep this machinery and change the tables.)
 *
 * The original packs everything to keep the inner loop short, and this port
 * is a faithful transcription where exactness depends on it:
 *
 *  - a screen point is (x << 16) | y; an edge position is a screen address
 *    (x + 320 y) with 16 fractional bits.  The two edges are kept in two
 *    registers *crossed*: one holds the left edge's address and the right
 *    edge's fraction, the other the opposite, so that a single
 *    `add ebp / adc edx / adc ebp` chain steps both edges by their slopes;
 *  - edge slopes are (packed difference) / (row count): the low half of the
 *    packed point is y, so every slope carries one extra unit in its low bit;
 *  - the per polygon gradients are patched into the immediates of the inner
 *    loop in the original; here they are entries of the `state` array, and
 *    `save` writes that to `cs` at the original's addresses, so a test can
 *    compare the whole state with the original's;
 *  - two copies of the scanline loop: 0x20f0 for polygons wholly on the screen
 *    (the right side), 0x21e0 which clips each row to its 320 bytes.
 *
 * Comments name original addresses (block offsets; the code itself shows them
 * minus 0x100).
 */

const s16 = (v) => (v << 16) >> 16;
const u16 = (v) => v & 0xffff;
const idiv = (n, d) => (n / d) | 0; // truncates toward zero, as idiv does (and 0 for a division by 0, which the original never gets to)

/** where the original keeps the polygon routine's variables (offsets in its cs) */
/** and block 7's: the same code assembled a few bytes earlier, so every address moved */
export const V7 = {
  accT: 0x1fc8, accU: 0x1fcc, rows: 0x1fd0, gradT: 0x2068, gradU: 0x2071, rowU: 0x2086, rowT: 0x2090,
  patchL: 0x2097, patchR: 0x209e, patchL2: 0x21c2, patchR2: 0x21c9,
  p0: 0x27c8, p1: 0x27cc, p2: 0x27d0, s01: 0x27d4, s02: 0x27d8, s12: 0x27dc, edgeL: 0x27e0, edgeR: 0x27e4,
  dy01: 0x27e8, dy02: 0x27ea, dy12: 0x27ec, u0: 0x27ee, u1: 0x27f2, u2: 0x27f6, t0: 0x27fa, t1: 0x27fe, t2: 0x2802,
  flat: 0x2806, clip: 0x2808, rowBase: 0x280a, texAcc: 0x2810, texGrad: 0x286a, texRow: 0x2896,
  tpatchL: 0x289d, tpatchR: 0x28a4, tpatchL2: 0x2975, tpatchR2: 0x297c, tpatchAcc: 0x296e,
};

/** block 5's */
export const V5 = {
  accT: 0x1b1c, accU: 0x1b20, rows: 0x1b24, gradT: 0x1bb8, gradU: 0x1bc1, rowU: 0x1bd6, rowT: 0x1be0,
  patchL: 0x1be7, patchR: 0x1bee, patchL2: 0x1d12, patchR2: 0x1d19,
  p0: 0x2318, p1: 0x231c, p2: 0x2320, s01: 0x2324, s02: 0x2328, s12: 0x232c, edgeL: 0x2330, edgeR: 0x2334,
  dy01: 0x2338, dy02: 0x233a, dy12: 0x233c, u0: 0x233e, u1: 0x2342, u2: 0x2346, t0: 0x234a, t1: 0x234e, t2: 0x2352,
  flat: 0x2356, clip: 0x2358, rowBase: 0x235a, texAcc: 0x2360, texGrad: 0x23ba, texRow: 0x23e6,
  tpatchL: 0x23ed, tpatchR: 0x23f4, tpatchL2: 0x24c5, tpatchR2: 0x24cc, tpatchAcc: 0x24be,
};

/** block 6's: block 5's code assembled 0x27c bytes later, and 4 more for what sits after the polygon routine */
export const V6 = Object.fromEntries(Object.entries({
  accT: 0x1b1c, accU: 0x1b20, rows: 0x1b24, gradT: 0x1bb8, gradU: 0x1bc1, rowU: 0x1bd6, rowT: 0x1be0,
  patchL: 0x1be7, patchR: 0x1bee, patchL2: 0x1d12, patchR2: 0x1d19,
  p0: 0x2318, p1: 0x231c, p2: 0x2320, s01: 0x2324, s02: 0x2328, s12: 0x232c, edgeL: 0x2330, edgeR: 0x2334,
  dy01: 0x2338, dy02: 0x233a, dy12: 0x233c, u0: 0x233e, u1: 0x2342, u2: 0x2346, t0: 0x234a, t1: 0x234e, t2: 0x2352,
  flat: 0x2356, clip: 0x2358, rowBase: 0x235a, texAcc: 0x2360, texGrad: 0x23ba, texRow: 0x23e6,
  tpatchL: 0x23ed, tpatchR: 0x23f4, tpatchL2: 0x24c5, tpatchR2: 0x24cc, tpatchAcc: 0x24be,
}).map(([k, v]) => [k, v + (/^(gradT|gradU|rowU|rowT|patch|tpatch|texGrad|texRow)/.test(k) ? 0x280 : 0x27c)]));

/** block 2's: block 5's polygon code, 0xb30 bytes earlier (and its variables with it) */
export const V2 = Object.fromEntries(Object.entries(V5).map(([k, v]) => [k, v + 0xb30]));

export const V3 = {
  accT: 0x1fe4, accU: 0x1fe8, rows: 0x1fec, // the two accumulators, scanlines left
  gradT: 0x2078, gradU: 0x2081, // per pixel gradients: a dword each, lanes lo, hi
  rowU: 0x2096, rowT: 0x20a0, // per scanline slopes
  patchL: 0x20a7, patchR: 0x20ae, // edge slopes patched into the unclipped loop
  patchL2: 0x21d2, patchR2: 0x21d9, // ... and into the clipped one
  p0: 0x27d0, p1: 0x27d4, p2: 0x27d8, // the corners, sorted by y
  s01: 0x27dc, s02: 0x27e0, s12: 0x27e4, // edge slopes
  edgeL: 0x27e8, edgeR: 0x27ec, // edge positions
  dy01: 0x27f0, dy02: 0x27f2, dy12: 0x27f4, // row counts
  u0: 0x27f6, u1: 0x27fa, u2: 0x27fe, // the corners' U attribute
  t0: 0x2802, t1: 0x2806, t2: 0x280a, // ... and T attribute
  flat: 0x280e, clip: 0x2810, rowBase: 0x2812,
};

// The polygon routine's variables, as indices into `state`: 32 bit ones first, then the 16 bit ones
const NAMES = ['accT', 'accU', 'gradT', 'gradU', 'rowU', 'rowT', 'patchL', 'patchR', 'patchL2', 'patchR2', 'p0', 'p1', 'p2', 's01', 's02', 's12',
  'edgeL', 'edgeR', 'u0', 'u1', 'u2', 't0', 't1', 't2', 'texAcc', 'texGrad', 'texRow', 'tpatchL', 'tpatchR', 'tpatchL2', 'tpatchR2', 'tpatchAcc',
  'rows', 'dy01', 'dy02', 'dy12', 'flat', 'clip', 'rowBase'];
const WORDS = NAMES.indexOf('rows');
const [ACCT, ACCU, GRADT, GRADU, ROWU, ROWT, PATCHL, PATCHR, PATCHL2, PATCHR2, P0, P1, P2, S01, S02, S12,
  EDGEL, EDGER, U0, U1, U2, T0, T1, T2, TEXACC, TEXGRAD, TEXROW, TPATCHL, TPATCHR, TPATCHL2, TPATCHR2, TPATCHACC,
  ROWS, DY01, DY02, DY12, FLAT, CLIP, ROWBASE] = NAMES.map((_, i) => i);

const pack = (hi, lo) => (hi << 16) | (lo & 0xffff);
/** `sub ax,..; cwd; idiv bx` on both 16 bit lanes of a packed pair: (a - b) / dy, the low 16 bits of each quotient */
const slopes = (a, b, dy) => pack(idiv(s16((a >>> 16) - (b >>> 16)), dy), idiv(s16(a - b), dy));
/**
 * 0x24ef: the gradient along a row, one lane: the value the long edge has level with corner 1, minus corner 1's,
 * over the width `wide` (a0, a1, a2: the lane at the three corners).
 */
const across = (a0, a1, a2, dy01, dy02, wide) => idiv(s16(idiv(Math.imul(s16(a0 - a2), dy01), dy02) - a0 + a1) << 16, wide);

export class Rasteriser {
  /**
   * @param cs   Uint8Array(0x3000): the original's variables, by address (`save` and `load`)
   * @param gs   the engine's arrays (engine3d.js), at an even place of their buffer that is a multiple of 4
   * @param OFF  their offsets
   * @param fb   the frame buffer (320 x 200 and the slack the unclipped loop may write)
   * @param rows Uint16Array(256): the map byte -> row offset in `ds` (the words at cs:0..0x1ff)
   */
  constructor({ cs, gs, OFF, fb, rows, V = V3, tShift = 8 }) {
    Object.assign(this, { cs, OFF, fb, rows, V, tShift });
    this.g32 = new Int32Array(gs.buffer, gs.byteOffset, gs.length >> 2);
    this.syAt = OFF.sy >> 2; this.envAt = OFF.env >> 2; this.texAt = OFF.tex >> 2;
    this.state = new Int32Array(NAMES.length);
    this.load();
  }

  /** the variables from the original's places in `cs` ... */
  load() {
    const c = this.cs;
    for (let i = 0; i < NAMES.length; i++) {
      const o = this.V[NAMES[i]];
      if (o !== undefined) this.state[i] = i < WORDS ? c[o] | (c[o + 1] << 8) | (c[o + 2] << 16) | (c[o + 3] << 24) : c[o] | (c[o + 1] << 8);
    }
  }

  /** ... and back to them (once a picture, for the tests: nothing in a port reads them there) */
  save() {
    const c = this.cs;
    for (let i = 0; i < NAMES.length; i++) {
      const o = this.V[NAMES[i]], v = this.state[i];
      if (o === undefined) continue;
      c[o] = v; c[o + 1] = v >> 8;
      if (i < WORDS) { c[o + 2] = v >> 16; c[o + 3] = v >> 24; }
    }
  }

  /**
   * 0x2311 -- one triangle.  si, di, bp are the vertices' slots (4 * index).
   * `ds` is the lookup segment (a Uint8Array of 64 KB), `fs` the 128 x 128 map.
   */
  polygon(si, di, bp, ds, fs) {
    const S = this.state, g = this.g32, syAt = this.syAt;
    si >>= 2; di >>= 2; bp >>= 2;
    let a = g[syAt + si], b = g[syAt + di], c = g[syAt + bp], t = 0;
    // all three corners off to the right?  cmp / sbb, with the original's reuse of edx: dx counts down once per corner that is
    let dx = 0x1400000 < (a >>> 0) ? 0xffff : 0;
    if (((0x1400000 | dx) >>> 0) < (b >>> 0)) dx = u16(dx - 1);
    if (((0x1400000 | dx) >>> 0) < (c >>> 0)) dx = u16(dx - 1);
    if (dx === 0xfffd) return;
    S[CLIP] = dx;
    // order the corners by y
    if (s16(a) >= s16(b)) { t = a; a = b; b = t; t = si; si = di; di = t; }
    if (s16(b) >= s16(c)) { t = b; b = c; c = t; t = di; di = bp; bp = t; }
    if (s16(a) >= s16(b)) { t = a; a = b; b = t; t = si; si = di; di = t; }
    if (s16(a) > 0xc9) return; // starts below the screen
    if (s16(c) < 1) return; // ends above it
    if (s16(a) === s16(b) && a >= b) { t = a; a = b; b = t; t = si; si = di; di = t; } // flat top: the left corner first
    const u0 = g[this.envAt + si], u1 = g[this.envAt + di], u2 = g[this.envAt + bp];
    const t0 = g[this.texAt + si], t1 = g[this.texAt + di], t2 = g[this.texAt + bp];
    S[P0] = a; S[P1] = b; S[P2] = c;
    S[U0] = u0; S[U1] = u1; S[U2] = u2; S[ACCU] = u0;
    S[T0] = t0; S[T1] = t1; S[T2] = t2; S[ACCT] = t0;
    if (!fs) { this.texturePolygon(ds); return; } // no lookup map: a plain texture
    // the three edge slopes
    const dy01 = u16(b - a), dy02 = u16(c - a), dy12 = u16(c - b);
    S[FLAT] = dy01 !== 0 ? 0 : 1;
    S[DY01] = dy01;
    if (dy01 !== 0) S[S01] = idiv((b - a) | 0, dy01);
    S[DY02] = dy02;
    if (dy02 === 0) return;
    S[S02] = idiv((c - a) | 0, dy02);
    S[DY12] = dy12;
    if (dy12 !== 0) S[S12] = idiv((c - b) | 0, dy12);
    let edgeL = a, edgeR = (a + 0x7fff) | 0;
    S[EDGEL] = edgeL; S[EDGER] = edgeR;
    let left = S[S01], right = S[S02];
    // 0x24a1 / 0x24b3 / the first case: the width of the triangle and the per row slopes of the attributes
    let wide = (left - right) | 0;
    if (wide === 0 || dy01 === 0) {
      wide = (b - a) | 0;
      if (wide === 0) return; // (the row slopes keep their old values)
    } else {
      wide = Math.imul(wide, dy01);
      if (left < right) { S[ROWU] = slopes(u1, u0, s16(dy01)); S[ROWT] = slopes(t1, t0, s16(dy01)); }
      else { S[ROWU] = slopes(u2, u0, s16(dy02)); S[ROWT] = slopes(t2, t0, s16(dy02)); }
    }
    const n1 = s16(dy01), n2 = s16(dy02);
    S[GRADU] = pack(across(u0 >>> 16, u1 >>> 16, u2 >>> 16, n1, n2, wide), across(u0, u1, u2, n1, n2, wide));
    S[GRADT] = pack(across(t0 >>> 16, t1 >>> 16, t2 >>> 16, n1, n2, wide), across(t0, t1, t2, n1, n2, wide));
    if (s16(b) <= 1 || dy01 === 0) {
      // 0x2589: the middle corner is at the top of the screen, or the triangle has a flat top:
      // skip down to it without drawing, then go on with the lower part
      right = (Math.imul(right, dy01) + edgeL) | 0;
      S[ACCU] = u0 + Math.imul(dy01, S[ROWU]);
      S[ACCT] = t0 + Math.imul(dy01, S[ROWT]);
      left = b;
      if (right >= left) { t = right; right = left; left = t; }
      let y = s16(a);
      if (y < 1) y = 1;
      const add = Math.imul(y, 5) << 22; // y * 320 into the address field
      S[EDGEL] = right + add;
      S[EDGER] = left + 0x7fff + add;
    } else {
      // 0x25f1: the upper triangle, clipped at the top, drawn
      if (left >= right) { t = left; left = right; right = t; }
      let top = u16(a), bottom = u16(b);
      if (s16(b) > 0xc9) { bottom = 0xc9; S[P1] = pack(b >> 16, 0xc9); }
      if (s16(a) < 1) {
        const n = u16(1 - a);
        S[ACCU] = u0 + Math.imul(n, S[ROWU]);
        S[ACCT] = t0 + Math.imul(n, S[ROWT]);
        edgeL = (edgeL + Math.imul(n, left)) | 0;
        edgeR = (edgeR + Math.imul(n, right)) | 0;
        S[EDGEL] = edgeL; S[EDGER] = edgeR;
        top = 1; S[P0] = pack(a >> 16, 1);
      }
      const count = u16(bottom - top);
      if (count === 0) return;
      const base = u16(Math.imul(top, 5) << 6);
      S[ROWBASE] = base;
      S[EDGEL] = edgeL + (base << 16);
      S[EDGER] = edgeR + (base << 16);
      this.scanlines(count, left, right, ds, fs);
    }
    // 0x267b: the lower triangle
    if (dy12 === 0) return;
    S[ROWU] = slopes(u2, S[ACCU], s16(dy12));
    S[ROWT] = slopes(t2, S[ACCT], s16(dy12));
    left = S[S02];
    right = S[S12];
    if (left <= right) { t = left; left = right; right = t; }
    let top = u16(S[P1]), bottom = u16(c);
    if (bottom > 0xc9) { bottom = 0xc9; S[P2] = pack(c >> 16, 0xc9); } // an unsigned compare
    if (s16(top) < 1) {
      const n = u16(1 - top);
      S[ACCU] += Math.imul(n, S[ROWU]);
      S[ACCT] += Math.imul(n, S[ROWT]);
      S[EDGEL] += Math.imul(n, left);
      S[EDGER] += Math.imul(n, right);
      top = 1; S[P1] = pack(S[P1] >> 16, 1);
    }
    const count = u16(bottom - top);
    if (count === 0) return;
    S[ROWBASE] = Math.imul(top, 5) << 6 & 0xffff;
    this.scanlines(count, left, right, ds, fs);
  }

  /**
   * 0x20f0 / 0x21e0 -- `count` scanlines.  esi and edi are the two edge slopes
   * (before the original's bias and rotation, which happen here too).
   */
  scanlines(count, esi, edi, ds, fs) {
    const S = this.state, fb = this.fb, rows = this.rows, tS = this.tShift;
    esi = (esi + 0x1400000) | 0; // 320 added to the address field: one row down per step
    edi = (edi + 0x1400000) | 0;
    // xchg si,di / rol 16 on both: each register now holds one edge's address (low) and the other's fraction (high)
    let t = pack(edi, esi >>> 16); edi = pack(esi, edi >>> 16); esi = t;
    const clipped = S[CLIP] !== 0;
    S[clipped ? PATCHL2 : PATCHL] = esi;
    S[clipped ? PATCHR2 : PATCHR] = edi;
    let ebp = S[EDGEL], edx = S[EDGER];
    t = pack(edx, ebp >>> 16); edx = pack(ebp, edx >>> 16); ebp = t;
    let row = clipped ? S[ROWBASE] : 0; // the row's first address (clipped loop only)
    const gradT = S[GRADT], gradU = S[GRADU], rowT = S[ROWT], rowU = S[ROWU];
    // T's two lanes to a place in the map: mov bl,ch / shld ebx,ecx,tS / and bx,0x7f7f (with tS = 10 the low 6 bits of ch land in bits 10..15)
    const up = tS - 8, upMask = (0xff << tS) & 0x7f7f, down = 32 - tS;
    let accT = S[ACCT], accU = S[ACCU];
    for (let left = count; left > 0; left--) {
      let ecx = accT, eax = accU;
      let di = ebp & 0xffff;
      let n = 0; // pixels to draw
      if (!clipped) {
        n = u16(di - edx); // sub bp,dx
        n = n & 0x8000 ? 0x10000 - n : 0; // jns: nothing; else count up to 0
      } else {
        const e = di - row, end = u16(row + 0x140); // sub edi,ebx (32 bit)
        if (e < 0) { // borrow: the left edge is before this row's start; step the attributes to column 0
          ecx = (ecx - Math.imul(e, gradT)) | 0;
          eax = (eax - Math.imul(e, gradU)) | 0;
          di = row;
        }
        if (e < 0 || di < end) { // else the left edge is past the row's end
          let bp = edx & 0xffff; // clamp the right edge into this row
          if (bp < row) bp = row;
          if (bp >= end) bp = end;
          n = u16(bp - di);
          if (n & 0x8000) n = 0;
        }
      }
      for (; n > 0; n--) {
        const a = fs[((ecx << up) & upMask) | ((ecx >>> down) & 0x7f7f)];
        fb[di] = ds[((eax & 0xff00) + (eax >>> 24) + rows[a]) & 0xffff]; // shld ebx,edx,8 / mov bh,dh
        ecx = (ecx + gradT) | 0;
        eax = (eax + gradU) | 0;
        di = (di + 1) & 0xffff;
      }
      // the next row: add ebp,imm / adc edx,imm / adc ebp,0
      accU = (accU + rowU) | 0;
      accT = (accT + rowT) | 0;
      ebp = (ebp + esi) | 0;
      const carry = (ebp >>> 0) < (esi >>> 0) ? 1 : 0;
      const sum = (edx + edi) | 0;
      let carry2 = (sum >>> 0) < (edi >>> 0) ? 1 : 0;
      edx = (sum + carry) | 0;
      if (carry === 1 && edx === 0) carry2 = 1;
      ebp = (ebp + carry2) | 0;
      if (clipped) row = u16(row + 0x140);
    }
    S[ROWS] = 0;
    S[ACCU] = accU; S[ACCT] = accT;
    S[EDGEL] = pack(ebp, edx >>> 16); S[EDGER] = pack(edx, ebp >>> 16);
  }

  // ---- the plain texture mapper (taken when a polygon has no lookup map) ------
  // Same triangle set-up, one attribute (the rotated normal's x,y, used as a
  // position in a 256 x 256 texture), the second lane pair's work left out.
  // Quirk kept from the original: the inner loops count pixels in `al` only
  // (a run of 256 or more draws its count mod 256, and 0 draws 256).

  texturePolygon(tex) {
    const S = this.state;
    const a = S[P0], b = S[P1], c = S[P2], u0 = S[U0], u1 = S[U1], u2 = S[U2];
    const dy01 = u16(b - a), dy02 = u16(c - a), dy12 = u16(c - b);
    let ecx = u0, t = 0;
    S[FLAT] = dy01 !== 0 ? 0 : 1;
    S[DY01] = dy01;
    if (dy01 !== 0) S[S01] = idiv((b - a) | 0, dy01);
    S[DY02] = dy02;
    if (dy02 === 0) return;
    S[S02] = idiv((c - a) | 0, dy02);
    S[DY12] = dy12;
    if (dy12 !== 0) S[S12] = idiv((c - b) | 0, dy12);
    let edgeL = a, edgeR = (a + 0x8000) | 0;
    S[EDGEL] = edgeL; S[EDGER] = edgeR;
    let left = S[S01], right = S[S02];
    let wide = (left - right) | 0;
    if (wide === 0 || dy01 === 0) {
      wide = (b - a) | 0;
      if (wide === 0) return;
    } else {
      wide = Math.imul(wide, dy01);
      S[TEXROW] = left < right ? slopes(u1, u0, s16(dy01)) : slopes(u2, u0, s16(dy02));
    }
    // the gradient along a row, minus one in each lane (dec ax)
    const n1 = s16(dy01), n2 = s16(dy02);
    S[TEXGRAD] = pack(across(u0 >>> 16, u1 >>> 16, u2 >>> 16, n1, n2, wide) - 1, across(u0, u1, u2, n1, n2, wide) - 1);
    if (s16(b) <= 1 || dy01 === 0) {
      right = (Math.imul(right, dy01) + edgeL) | 0;
      ecx = (ecx + Math.imul(dy01, S[TEXROW])) | 0;
      left = b;
      if (right >= left) { t = right; right = left; left = t; }
      let y = s16(a);
      if (y < 1) y = 1;
      const add = Math.imul(y, 5) << 22;
      S[EDGEL] = right + add;
      S[EDGER] = left + 0x7fff + add;
    } else {
      if (left >= right) { t = left; left = right; right = t; }
      let top = u16(a), bottom = u16(b);
      if (s16(b) > 0xc9) { bottom = 0xc9; S[P1] = pack(b >> 16, 0xc9); }
      if (s16(a) < 1) {
        const n = u16(1 - a);
        ecx = (ecx + pack(Math.imul(n, S[TEXROW] >>> 16), Math.imul(n, S[TEXROW]))) | 0;
        edgeL = (edgeL + Math.imul(n, left)) | 0;
        edgeR = (edgeR + Math.imul(n, right)) | 0;
        S[EDGEL] = edgeL; S[EDGER] = edgeR;
        top = 1; S[P0] = pack(a >> 16, 1);
      }
      const count = u16(bottom - top);
      if (count === 0) return;
      const base = u16(Math.imul(top, 5) << 6);
      S[ROWBASE] = base;
      S[EDGEL] = edgeL + (base << 16);
      S[EDGER] = edgeR + (base << 16);
      ecx = this.scanlinesTex(count, left, right, ecx, tex);
    }
    // the lower triangle
    if (dy12 === 0) return;
    S[U0] = ecx;
    S[TEXROW] = slopes(u2, ecx, s16(dy12));
    left = S[S02];
    right = S[S12];
    if (left <= right) { t = left; left = right; right = t; }
    let top = u16(S[P1]), bottom = u16(c);
    if (bottom > 0xc9) { bottom = 0xc9; S[P2] = pack(c >> 16, 0xc9); }
    if (s16(top) < 1) {
      const n = u16(1 - top);
      ecx = (ecx + pack(Math.imul(n, S[TEXROW] >>> 16), Math.imul(n, S[TEXROW]))) | 0;
      S[EDGEL] += Math.imul(n, left);
      S[EDGER] += Math.imul(n, right);
      top = 1; S[P1] = pack(S[P1] >> 16, 1);
    }
    const count = u16(bottom - top);
    if (count === 0) return;
    S[ROWBASE] = u16(Math.imul(top, 5) << 6);
    this.scanlinesTex(count, left, right, ecx, tex);
  }

  /** the two scanline loops of the texture mapper; returns the attribute accumulator after the last row */
  scanlinesTex(count, esi, edi, ecx, tex) {
    const S = this.state, fb = this.fb;
    esi = (esi + 0x1400000) | 0;
    edi = (edi + 0x1400000) | 0;
    let t = pack(edi, esi >>> 16); edi = pack(esi, edi >>> 16); esi = t; // xchg si,di / rol 16
    const clipped = S[CLIP] !== 0;
    S[clipped ? TPATCHL2 : TPATCHL] = esi;
    S[clipped ? TPATCHR2 : TPATCHR] = edi;
    if (clipped) S[TPATCHACC] = S[TEXROW];
    let ebp = S[EDGEL], edx = S[EDGER];
    t = pack(edx, ebp >>> 16); edx = pack(ebp, edx >>> 16); ebp = t;
    const grad = S[TEXGRAD], texRow = S[TEXROW];
    let acc = ecx;
    let dx = S[ROWBASE]; // the clipped loop's row start
    for (let left = count; left > 0; left--) {
      let di = ebp & 0xffff, n = 0;
      ecx = acc;
      if (!clipped) n = u16(edx - ebp);
      else {
        let ax = edx & 0xffff, skip = false;
        const e = di - dx;
        if (e < 0) { // the left edge starts before the row
          ecx = (ecx - Math.imul(e, grad)) | 0;
          di = dx;
        } else {
          dx = u16(dx + 0x140);
          if (di >= dx) skip = true; else dx = u16(dx - 0x140);
        }
        if (!skip) {
          if (ax < dx) ax = dx;
          dx = u16(dx + 0x140);
          if (ax >= dx) ax = u16(dx - 1);
          n = u16(ax - di);
        }
      }
      if (n !== 0 && !(n & 0x8000)) {
        for (let k = n & 0xff || 256; k > 0; k--) {
          fb[di] = tex[(ecx & 0xff00) | (ecx >>> 24)];
          di = (di + 1) & 0xffff;
          ecx = (ecx + grad) | 0;
        }
      }
      // the next row, as in `scanlines`
      acc = (acc + texRow) | 0;
      ebp = (ebp + esi) | 0;
      const carry = (ebp >>> 0) < (esi >>> 0) ? 1 : 0;
      const sum = (edx + edi) | 0;
      let carry2 = (sum >>> 0) < (edi >>> 0) ? 1 : 0;
      edx = (sum + carry) | 0;
      if (carry === 1 && edx === 0) carry2 = 1;
      ebp = (ebp + carry2) | 0;
    }
    S[ROWS] = 0;
    S[TEXACC] = acc;
    S[EDGEL] = pack(ebp, edx >>> 16); S[EDGER] = pack(edx, ebp >>> 16);
    return acc;
  }
}
