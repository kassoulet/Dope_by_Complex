/*
 * dope/ports/engine3d.js -- the 3D engine shared by parts 2, 3, 5, 6 and 7 of
 * DOPE, ported from the machine code of block 3.
 *
 * It is a classic small software pipeline, all fixed point, all integer:
 *
 *   rotationMatrix   three angles -> a 3x3 matrix (15 bit)
 *   transformObject  every vertex: rotate, translate, project to the screen;
 *                    the vertex NORMAL is rotated too and kept as an
 *                    environment-map coordinate (this is "phong" here)
 *   buildFaces       cull back faces, give every visible face a depth key
 *   radixSort        sort the faces by that key, 11 passes of a two ended
 *                    partition
 *   (rasteriser)     draw the sorted triangles back to front
 *
 * The data live in one 64 KB segment (`gs` in the original) at fixed
 * offsets; the port keeps that layout so a test can compare the whole segment
 * with the original's byte for byte.  Offsets, from the original:
 *
 *   0x0000  face list: dword (depth << 16) | slot, ends with 0xffffffff
 *   0x0fa0  scratch for the radix sort (1000 entries: the part's hard limit)
 *   0x1f40  per vertex dword: the normal's x,y (15 bit) -- texture coordinate
 *   0x2ee0  per vertex dword: rotated normal x,y + 0x4000 each
 *   0x3e80  per vertex: y word, x word (screen, 320 x 200)
 *   0x4e20  per vertex: z word (depth, 0x4000 + ...)
 *   0x5dc0  per face word: vertex 0 (offset in dwords * 4), 0x6590: vertex 1,
 *   0x6d60: vertex 2; their low two bits carry the face's texture selectors
 *
 * Functions are named after the block 3 offset they come from.
 */

/** the 12 bit angle -> byte offset the original uses: even, masked to 0xffe */
const idx = (a) => (a & 0xffe) >> 1;

/**
 * 0x1ef6 -- the rotation matrix from three angles.  `sin` is the 2048 entry
 * table (cs:0x410, 15 bit, period 2048: the original builds it from a quarter
 * of a sine, see buildSine); cosine is the same table a quarter period later
 * (cs:0x810).  Writes 9 dwords, in the order the original stores them at
 * cs:0x1dcc..0x1dec, and returns the 6 intermediates (0x1db4..0x1dc8) too.
 */
export function rotationMatrix(sin, a0, a1, a2, rounded = false) {
  if (rounded) return rotationMatrixRounded(sin, a0, a1, a2);
  const S = (a) => sin[idx(a)], C = (a) => sin[idx(a) + 0x200];
  const sa = S(a0), ca = C(a0), sb = S(a1), cb = C(a1), sc = S(a2), cc = C(a2);
  const m = new Int32Array(9);
  const imul = Math.imul;
  m[0] = (imul(cb, cc) - imul(imul(sb, sa) >> 15, sc)) >> 15; // 0x1dcc
  m[1] = imul(ca, sc) >> 15; // 0x1dd0
  m[2] = (imul(sb, cc) + imul(imul(cb, sa) >> 15, sc)) >> 15; // 0x1dd4
  m[3] = -(imul(cb, sc) + imul(imul(sb, sa) >> 15, cc)) >> 15; // 0x1dd8
  m[4] = imul(ca, cc) >> 15; // 0x1ddc
  m[5] = -(imul(sb, sc) - imul(imul(cb, sa) >> 15, cc)) >> 15; // 0x1de0
  m[6] = imul(-sb, ca) >> 15; // 0x1de4
  m[7] = -sa; // 0x1de8
  m[8] = imul(cb, ca) >> 15; // 0x1dec
  return m;
}

/**
 * Block 2's copy of the matrix routine is the older one: every `sar 15` is
 * followed by `adc 0`, which rounds to nearest (except the inner product of
 * the fourth entry, which the author forgot).
 */
function rotationMatrixRounded(sin, a0, a1, a2) {
  const S = (a) => sin[idx(a)], C = (a) => sin[idx(a) + 0x200];
  const sa = S(a0), ca = C(a0), sb = S(a1), cb = C(a1), sc = S(a2), cc = C(a2);
  const imul = Math.imul, r = (v) => (v >> 15) + ((v >> 14) & 1);
  const m = new Int32Array(9);
  m[0] = r((imul(cb, cc) - imul(r(imul(sb, sa)), sc)) | 0);
  m[1] = r(imul(ca, sc));
  m[2] = r((imul(sb, cc) + imul(r(imul(cb, sa)), sc)) | 0);
  m[3] = r(-(imul(cb, sc) + imul(imul(sb, sa) >> 15, cc)) | 0);
  m[4] = r(imul(ca, cc));
  m[5] = r(-(imul(sb, sc) - imul(r(imul(cb, sa)), cc)) | 0);
  m[6] = r(imul(-sb, ca));
  m[7] = -sa;
  m[8] = r(imul(cb, ca));
  return m;
}

/**
 * 0x1fa8-style sine table: the block holds one quarter period (512 words) at
 * `quarter`; the table is that, then the quarter mirrored backwards, then both
 * negated, then the first quarter again (so an index may run past the end).
 * Result: Int16Array(0xa00 words), word k at byte 2k from the table start.
 */
export function buildSine(quarter) {
  const t = new Int16Array(0xa00);
  t.set(quarter.subarray(0, 0x200), 0);
  for (let k = 0; k < 0x200; k++) t[0x3ff - k] = t[k]; // lodsw / stosw / sub di,4
  for (let k = 0; k < 0x400; k++) t[0x400 + k] = -t[k]; // lodsw / neg / stosw
  t.copyWithin(0x800, 0, 0x200); // rep movsw
  return t;
}

// ---------------------------------------------------------------------------
// the segment the engine's arrays live in

export const OFF = {
  list: 0x0000, scratch: 0x0fa0, tex: 0x1f40, env: 0x2ee0, sy: 0x3e80, sx: 0x3e82, sz: 0x4e20,
  f0: 0x5dc0, f1: 0x6590, f2: 0x6d60,
};
/** The same engine in block 7: other limits (2,000 faces), other offsets, same code. */
/** block 5's */
export const OFF5 = {
  list: 0x0000, scratch: 0x1450, tex: 0x28a0, env: 0x3840, sy: 0x47e0, sx: 0x47e2, sz: 0x5780,
  f0: 0x6720, f1: 0x7148, f2: 0x7b70,
};
/** block 6's: its face list lives at 0x3200 and the sort starts one bit lower */
export const OFF6 = {
  list: 0x3200, scratch: 0x41a0, tex: 0x0000, env: 0x0c80, sy: 0x1900, sx: 0x1902, sz: 0x2580,
  f0: 0x5140, f1: 0x5910, f2: 0x60e0, bit0: 20,
};
/** block 2's: block 5's layout, a sort that starts at bit 18 (14 passes) */
export const OFF2 = { ...OFF5, bit0: 18 };
export const OFF7 = {
  list: 0x0000, scratch: 0x1f40, tex: 0x3e80, env: 0x55f0, sy: 0x6d60, sx: 0x6d62, sz: 0x84d0,
  f0: 0x9c40, f1: 0xabe0, f2: 0xbb80,
};
export const MAX_FACES = 1000;
export const MAX_VERTS = 1000;

/** the engine's segment and the objects' as words and dwords (what the original does with gs: and fs:), without a new view per call */
const viewsOf = new WeakMap();
function views(a) {
  let v = viewsOf.get(a);
  if (!v) viewsOf.set(a, v = { i32: new Int32Array(a.buffer, a.byteOffset, a.length >> 2), u16: new Uint16Array(a.buffer, a.byteOffset, a.length >> 1), i16: new Int16Array(a.buffer, a.byteOffset, a.length >> 1) });
  return v;
}
const rd16 = (a, o) => a[o] | (a[o + 1] << 8);
/** `n` signed words of an object's segment from byte `at` on: a view, or a copy when the place is odd */
const words = (a, at, n) => ((a.byteOffset + at) & 1 ? new Int16Array(a.slice(at, at + 2 * n).buffer) : new Int16Array(a.buffer, a.byteOffset + at, n));

/**
 * trunc(a * b / d) for 32 bit a, b, d, exactly (the original's imul / idiv ebp pair).  Below 2^52 the product is exact
 * and the quotient's rounding error is smaller than its distance to the next integer, so cutting it is right.
 */
export function mulDiv(a, b, d) {
  const p = a * b;
  if (p < 2 ** 52 && p > -(2 ** 52)) return (p / d) | 0;
  return Number(BigInt(a) * BigInt(b) / BigInt(d)) | 0;
}

/** shl 1, then sar ax,1 on the low word */
const half = (x) => (x << 17) >> 17;

/**
 * 0x1dd0 with 0x1cb0 -- transform, light and project every vertex of an
 * object into the shared arrays.
 *
 * `geo` is the object's own segment: word 0 the vertex count, 4 the offset of
 * the vertex positions (3 words each), 8 the offset of the vertex normals (3
 * words each).  `o` is the object as the frame routine prepared it:
 *   base       index of its first vertex in the shared arrays (cs:0x19a2)
 *   offset     the vertex centre offset, 3 dwords  (cs:0x196c, 0x1970, 0x1974)
 *   pos        the object position, 3 dwords       (cs:0x1982, 0x1986, 0x198a)
 *   focal      the projection scale                (cs:0x198e)
 *
 * Per vertex it stores: the normal's x and y, halved and kept to 15 bit (a
 * texture coordinate, `tex`); the rotated normal's x and y, each shifted to
 * the top of a word and centred on 0x4000 (`env`: the coordinates the phong
 * lookup uses); the depth word `z`; and the screen position, a perspective
 * divide per axis, 8 columns and 5/32 rows per unit, so the picture is
 * 3/4 as tall as it is wide in these units: a 4:3 screen on 320 x 200 pixels
 * (the `adc ax,0xa0` / `adc ax,0x64` add the centre and round at once).
 */
export function transformObject(gs, geo, M, o, L = OFF) {
  const nv = rd16(geo, 0);
  if (nv === 0) return;
  const pos = words(geo, rd16(geo, 4), 3 * nv), nrm = words(geo, rd16(geo, 8), 3 * nv);
  const own = o.texData ? words(geo, rd16(geo, 0xa), 2 * nv) : null;
  const { i32, i16 } = views(gs);
  const cx0 = o.offset[0], cy0 = o.offset[1], cz0 = o.offset[2], focal = o.focal, addOffset = !!o.addOffset, negEnv = !!o.negEnv;
  const px0 = o.pos[0] << 8, py0 = o.pos[1] << 8, pz0 = o.pos[2] << 8;
  const m0 = M[0], m1 = M[1], m2 = M[2], m3 = M[3], m4 = M[4], m5 = M[5], m6 = M[6], m7 = M[7], m8 = M[8];
  const envAt = (L.env >> 2) + o.base, texAt = (L.tex >> 2) + o.base, szAt = (L.sz >> 1) + 2 * o.base, sxAt = (L.sx >> 1) + 2 * o.base, syAt = (L.sy >> 1) + 2 * o.base;
  const imul = Math.imul;
  for (let v = 0, k = 0; v < nv; v++, k += 3) {
    // the normal (0x1cb0)
    const nx = nrm[k], ny = nrm[k + 1], nz = nrm[k + 2];
    // block 5: the object brings its own texture place; else x and y, each shl 1, then sar ax,1 on the low word
    const tex = own ? (own[2 * v + 1] << 16) | (own[2 * v] & 0xffff) : (half(ny) << 16) | (half(nx) & 0xffff);
    const ex = (imul(nx, m0) + imul(ny, m1) + imul(nz, m2)) | 0;
    const ey = (imul(nx, m3) + imul(ny, m4) + imul(nz, m5)) | 0;
    let env = (ex & 0xffff0000) | (ey >>> 16);
    if (negEnv) env = -env | 0; // block 6 mirrors the lookup: neg edx
    // the position
    const px = pos[k] + cx0, py = pos[k + 1] + cy0, pz = pos[k + 2] + cz0;
    let X = (imul(m0, px) + imul(m1, py) + imul(m2, pz)) | 0;
    let Y = (imul(m3, px) + imul(m4, py) + imul(m5, pz)) | 0;
    let Z = (imul(m6, px) + imul(m7, py) + imul(m8, pz)) | 0;
    if (addOffset) { X = (X + cx0) | 0; Y = (Y + cy0) | 0; Z = (Z + cz0) | 0; } // block 5 translates twice
    i32[envAt + v] = env + 0x40004000;
    i32[texAt + v] = tex;
    i16[szAt + 2 * v] = (imul(Z >> 16, focal) >> 14) + 0x4000;
    const depth = (Z - pz0) | 0;
    // x: (X * focal / depth) >> 3, plus the bit shifted out (adc), plus the centre 0xa0
    let q = mulDiv((X + px0) | 0, focal, depth);
    i16[sxAt + 2 * v] = (q >> 3) + ((q >> 2) & 1) + 0xa0;
    // y: (3 * (Y * focal / depth)) >> 5, rounded the same way, centre 0x64
    q = mulDiv((Y + py0) | 0, focal, depth);
    q = (q + q * 2) | 0;
    i16[syAt + 2 * v] = (q >> 5) + ((q >> 4) & 1) + 0x64;
  }
}

/**
 * 0x2987 -- the faces of one object: keep the ones that face the viewer, give
 * each a depth key, and append them to the face list.
 *
 * `geo` word 2 is the face count, word 6 the offset of the faces: 8 bytes each,
 * an attribute word and three vertex offsets (index * 4).  A face is visible
 * when the 16 bit cross product of two screen space edges has the right sign
 * (`o.cull` flips which: the object's own faces point inwards or outwards).
 * The list entry is (sum of the three depth words) << 16 | its slot number.
 * The low two bits of vertices 1 and 2 are free (offsets are multiples of 4)
 * and carry two 2 bit selectors made from the attribute bytes plus the object's
 * own phase (`o.selA`, `o.selB`): which of four textures the triangle uses.
 *
 * `o` in: base (vertex index of the object's first vertex), count (faces so far),
 * cull, selA, selB.  `o.count` and `o.base` are advanced.
 */
export function buildFaces(gs, geo, o, L = OFF) {
  const nf = rd16(geo, 2);
  if (nf === 0) return;
  const faces = words(geo, rd16(geo, 6), 4 * nf);
  const { i32, u16, i16 } = views(gs);
  const dx = o.base << 2, cull0 = o.cull === 0, selA = o.selA, selB = o.selB;
  const sx = L.sx >> 1, sy = L.sy >> 1, sz = L.sz >> 1, f0 = L.f0 >> 1, f1 = L.f1 >> 1, f2 = L.f2 >> 1, list = L.list >> 2;
  let n = o.count;
  for (let i = 0; i < 4 * nf; i += 4) {
    const attr = faces[i], v0 = (faces[i + 1] + dx) & 0xffff, v1 = (faces[i + 2] + dx) & 0xffff, v2 = (faces[i + 3] + dx) & 0xffff;
    const p0 = v0 >> 1, p1 = v1 >> 1, p2 = v2 >> 1, x0 = i16[sx + p0], y0 = i16[sy + p0];
    // the cross product, kept to 16 bits: imul cx,dx (only the low words of the factors matter to it)
    const cross = Math.imul(i16[sx + p1] - x0, i16[sy + p2] - y0) - Math.imul(i16[sx + p2] - x0, i16[sy + p1] - y0);
    if (((cross & 0x8000) !== 0) === cull0) continue;
    const z = u16[sz + p0] + u16[sz + p1] + u16[sz + p2];
    u16[f0 + n] = v0;
    u16[f1 + n] = v1 | (((attr >> 8) + selB) & 3);
    u16[f2 + n] = v2 | ((attr + selA) & 3);
    i32[list + n] = (z << 16) | n;
    n++;
  }
  o.count = n;
  o.base = (o.base + rd16(geo, 0)) & 0xffff;
}

/**
 * 0x2b95 -- sort the face list by its depth key: an LSD radix sort on bits
 * 21..31 of each entry (the top 11 bits of the depth word), one pass per bit.
 * A pass walks the list once and puts the entries whose bit is clear at the
 * front of a scratch area growing up and the others at its end growing down,
 * then copies the first group back and the second after it, in the order they
 * arrived: a stable partition with no counters, ended by a negative low word.
 * (The scratch area starts 1000 entries in: the engine's hard limit.)
 */
export function radixSort(gs, count, L = OFF) {
  const { i32, u16 } = views(gs);
  const low = L.scratch >> 2, base = (L.list || 0) >> 2, end = low + count; // [0x1978]: where the "bit set" side starts
  for (let k = L.bit0 || 21; k < 32; k++) {
    let di = low, bx = end, si = base, e = 0;
    while (((e = i32[si]) & 0x8000) === 0) { // the terminator: the low word is negative
      si++;
      if (((e >>> k) & 1) === 0) i32[di++] = e; else i32[bx--] = e;
    }
    u16[2 * di] = 0xffff; // mov word [di],0xffff
    si = base;
    for (let s = low; ((e = i32[s]) & 0x8000) === 0; s++) i32[si++] = e; // the low side
    for (let b = end; ((e = i32[b]) & 0x8000) === 0; b--) i32[si++] = e; // the high side, in arrival order
    u16[2 * si] = 0xffff;
  }
}
