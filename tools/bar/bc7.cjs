// BC7 block decoder (DXGI_FORMAT_BC7_UNORM / _SRGB), for dds2png.cjs.
//
// Retold stores a few HUD icons as BC7 (the top menu buttons, the minimap
// collapse/expand arrows) where the rest of the UI cache is BC1/BC3. The
// format packs 16 texels into 128 bits under one of eight modes, each with
// its own layout of partition, rotation, endpoints, per-endpoint parity bits
// and index widths — this is a straight transcription of the layout tables
// in the Direct3D 11.3 functional spec (§19.5), with no encoder-side
// cleverness: every block decodes bit-exactly the way the GPU would.
//
// decodeBc7Block(buf, off) → Buffer of 64 bytes: 16 RGBA texels, row-major.
'use strict';

/** Per-mode layout: subsets, partition bits, rotation bits, index-selection
 *  bit, colour bits, alpha bits, per-endpoint p-bits, shared p-bits, index
 *  bits, secondary index bits. */
const MODES = [
  { ns: 3, pb: 4, rb: 0, isb: 0, cb: 4, ab: 0, epb: 1, spb: 0, ib: 3, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 6, ab: 0, epb: 0, spb: 1, ib: 3, ib2: 0 },
  { ns: 3, pb: 6, rb: 0, isb: 0, cb: 5, ab: 0, epb: 0, spb: 0, ib: 2, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 7, ab: 0, epb: 1, spb: 0, ib: 2, ib2: 0 },
  { ns: 1, pb: 0, rb: 2, isb: 1, cb: 5, ab: 6, epb: 0, spb: 0, ib: 2, ib2: 3 },
  { ns: 1, pb: 0, rb: 2, isb: 0, cb: 7, ab: 8, epb: 0, spb: 0, ib: 2, ib2: 2 },
  { ns: 1, pb: 0, rb: 0, isb: 0, cb: 7, ab: 7, epb: 1, spb: 0, ib: 4, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 5, ab: 5, epb: 1, spb: 0, ib: 2, ib2: 0 }
];

// Which subset each of the 16 texels belongs to, for the 64 two-subset and
// 64 three-subset partition shapes.
const PARTITIONS_2 = [
  [0,0,1,1,0,0,1,1,0,0,1,1,0,0,1,1],[0,0,0,1,0,0,0,1,0,0,0,1,0,0,0,1],
  [0,1,1,1,0,1,1,1,0,1,1,1,0,1,1,1],[0,0,0,1,0,0,1,1,0,0,1,1,0,1,1,1],
  [0,0,0,0,0,0,0,1,0,0,0,1,0,0,1,1],[0,0,1,1,0,1,1,1,0,1,1,1,1,1,1,1],
  [0,0,0,1,0,0,1,1,0,1,1,1,1,1,1,1],[0,0,0,0,0,0,0,1,0,0,1,1,0,1,1,1],
  [0,0,0,0,0,0,0,0,0,0,0,1,0,0,1,1],[0,0,1,1,0,1,1,1,1,1,1,1,1,1,1,1],
  [0,0,0,0,0,0,0,1,0,1,1,1,1,1,1,1],[0,0,0,0,0,0,0,0,0,0,0,1,0,1,1,1],
  [0,0,0,1,0,1,1,1,1,1,1,1,1,1,1,1],[0,0,0,0,0,0,0,0,1,1,1,1,1,1,1,1],
  [0,0,0,0,1,1,1,1,1,1,1,1,1,1,1,1],[0,0,0,0,0,0,0,0,0,0,0,0,1,1,1,1],
  [0,0,0,0,1,0,0,0,1,1,1,0,1,1,1,1],[0,1,1,1,0,0,0,1,0,0,0,0,0,0,0,0],
  [0,0,0,0,0,0,0,0,1,0,0,0,1,1,1,0],[0,1,1,1,0,0,1,1,0,0,0,1,0,0,0,0],
  [0,0,1,1,0,0,0,1,0,0,0,0,0,0,0,0],[0,0,0,0,1,0,0,0,1,1,0,0,1,1,1,0],
  [0,0,0,0,0,0,0,0,1,0,0,0,1,1,0,0],[0,1,1,1,0,0,1,1,0,0,1,1,0,0,0,1],
  [0,0,1,1,0,0,0,1,0,0,0,1,0,0,0,0],[0,0,0,0,1,0,0,0,1,0,0,0,1,1,0,0],
  [0,1,1,0,0,1,1,0,0,1,1,0,0,1,1,0],[0,0,1,1,0,1,1,0,0,1,1,0,1,1,0,0],
  [0,0,0,1,0,1,1,1,1,1,1,0,1,0,0,0],[0,0,0,0,1,1,1,1,1,1,1,1,0,0,0,0],
  [0,1,1,1,0,0,0,1,1,0,0,0,1,1,1,0],[0,0,1,1,1,0,0,1,1,0,0,1,1,1,0,0],
  [0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1],[0,0,0,0,1,1,1,1,0,0,0,0,1,1,1,1],
  [0,1,0,1,1,0,1,0,0,1,0,1,1,0,1,0],[0,0,1,1,0,0,1,1,1,1,0,0,1,1,0,0],
  [0,0,1,1,1,1,0,0,0,0,1,1,1,1,0,0],[0,1,0,1,0,1,0,1,1,0,1,0,1,0,1,0],
  [0,1,1,0,1,0,0,1,0,1,1,0,1,0,0,1],[0,1,0,1,1,0,1,0,1,0,1,0,0,1,0,1],
  [0,1,1,1,0,0,1,1,1,1,0,0,1,1,1,0],[0,0,0,1,0,0,1,1,1,1,0,0,1,0,0,0],
  [0,0,1,1,0,0,1,0,0,1,0,0,1,1,0,0],[0,0,1,1,1,0,1,1,1,1,0,1,1,1,0,0],
  [0,1,1,0,1,0,0,1,1,0,0,1,0,1,1,0],[0,0,1,1,1,1,0,0,1,1,0,0,0,0,1,1],
  [0,1,1,0,0,1,1,0,1,0,0,1,1,0,0,1],[0,0,0,0,0,1,1,0,0,1,1,0,0,0,0,0],
  [0,1,0,0,1,1,1,0,0,1,0,0,0,0,0,0],[0,0,1,0,0,1,1,1,0,0,1,0,0,0,0,0],
  [0,0,0,0,0,0,1,0,0,1,1,1,0,0,1,0],[0,0,0,0,0,1,0,0,1,1,1,0,0,1,0,0],
  [0,1,1,0,1,1,0,0,1,0,0,1,0,0,1,1],[0,0,1,1,0,1,1,0,1,1,0,0,1,0,0,1],
  [0,1,1,0,0,0,1,1,1,0,0,1,1,1,0,0],[0,0,1,1,1,0,0,1,1,1,0,0,0,1,1,0],
  [0,1,1,0,1,1,0,0,1,1,0,0,1,0,0,1],[0,1,1,0,0,0,1,1,0,0,1,1,1,0,0,1],
  [0,1,1,1,1,1,1,0,1,0,0,0,0,0,0,1],[0,0,0,1,1,0,0,0,1,1,1,0,0,1,1,1],
  [0,0,0,0,1,1,1,1,0,0,1,1,0,0,1,1],[0,0,1,1,0,0,1,1,1,1,1,1,0,0,0,0],
  [0,0,1,0,0,0,1,0,1,1,1,0,1,1,1,0],[0,1,0,0,0,1,0,0,0,1,1,1,0,1,1,1]
];
const PARTITIONS_3 = [
  [0,0,1,1,0,0,1,1,0,2,2,1,2,2,2,2],[0,0,0,1,0,0,1,1,2,2,1,1,2,2,2,1],
  [0,0,0,0,2,0,0,1,2,2,1,1,2,2,1,1],[0,2,2,2,0,0,2,2,0,0,1,1,0,1,1,1],
  [0,0,0,0,0,0,0,0,1,1,2,2,1,1,2,2],[0,0,1,1,0,0,1,1,0,0,2,2,0,0,2,2],
  [0,0,2,2,0,0,2,2,1,1,1,1,1,1,1,1],[0,0,1,1,0,0,1,1,2,2,1,1,2,2,1,1],
  [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2],[0,0,0,0,1,1,1,1,1,1,1,1,2,2,2,2],
  [0,0,0,0,1,1,1,1,2,2,2,2,2,2,2,2],[0,0,1,2,0,0,1,2,0,0,1,2,0,0,1,2],
  [0,1,1,2,0,1,1,2,0,1,1,2,0,1,1,2],[0,1,2,2,0,1,2,2,0,1,2,2,0,1,2,2],
  [0,0,1,1,0,1,1,2,1,1,2,2,1,2,2,2],[0,0,1,1,2,0,0,1,2,2,0,0,2,2,2,0],
  [0,0,0,1,0,0,1,1,0,1,1,2,1,1,2,2],[0,1,1,1,0,0,1,1,2,0,0,1,2,2,0,0],
  [0,0,0,0,1,1,2,2,1,1,2,2,1,1,2,2],[0,0,2,2,0,0,2,2,0,0,2,2,1,1,1,1],
  [0,1,1,1,0,1,1,1,0,2,2,2,0,2,2,2],[0,0,0,1,0,0,0,1,2,2,2,1,2,2,2,1],
  [0,0,0,0,0,0,1,1,0,1,2,2,0,1,2,2],[0,0,0,0,1,1,0,0,2,2,1,0,2,2,1,0],
  [0,1,2,2,0,1,2,2,0,0,1,1,0,0,0,0],[0,0,1,2,0,0,1,2,1,1,2,2,2,2,2,2],
  [0,1,1,0,1,2,2,1,1,2,2,1,0,1,1,0],[0,0,0,0,0,1,1,0,1,2,2,1,1,2,2,1],
  [0,0,2,2,1,1,0,2,1,1,0,2,0,0,2,2],[0,1,1,0,0,1,1,0,2,0,0,2,2,2,2,2],
  [0,0,1,1,0,1,2,2,0,1,2,2,0,0,1,1],[0,0,0,0,2,0,0,0,2,2,1,1,2,2,2,1],
  [0,0,0,0,0,0,0,2,1,1,2,2,1,2,2,2],[0,2,2,2,0,0,2,2,0,0,1,2,0,0,1,1],
  [0,0,1,1,0,0,1,2,0,0,2,2,0,2,2,2],[0,1,2,0,0,1,2,0,0,1,2,0,0,1,2,0],
  [0,0,0,0,1,1,1,1,2,2,2,2,0,0,0,0],[0,1,2,0,1,2,0,1,2,0,1,2,0,1,2,0],
  [0,1,2,0,2,0,1,2,1,2,0,1,0,1,2,0],[0,0,1,1,2,2,0,0,1,1,2,2,0,0,1,1],
  [0,0,1,1,1,1,2,2,2,2,0,0,0,0,1,1],[0,1,0,1,0,1,0,1,2,2,2,2,2,2,2,2],
  [0,0,0,0,0,0,0,0,2,1,2,1,2,1,2,1],[0,0,2,2,1,1,2,2,0,0,2,2,1,1,2,2],
  [0,0,2,2,0,0,1,1,0,0,2,2,0,0,1,1],[0,2,2,0,1,2,2,1,0,2,2,0,1,2,2,1],
  [0,1,0,1,2,2,2,2,2,2,2,2,0,1,0,1],[0,0,0,0,2,1,2,1,2,1,2,1,2,1,2,1],
  [0,1,0,1,0,1,0,1,0,1,0,1,2,2,2,2],[0,2,2,2,0,1,1,1,0,2,2,2,0,1,1,1],
  [0,0,0,2,1,1,1,2,0,0,0,2,1,1,1,2],[0,0,0,0,2,1,1,2,2,1,1,2,2,1,1,2],
  [0,2,2,2,0,1,1,1,0,1,1,1,0,2,2,2],[0,0,0,2,1,1,1,2,1,1,1,2,0,0,0,2],
  [0,1,1,0,0,1,1,0,0,1,1,0,2,2,2,2],[0,0,0,0,0,0,0,0,2,1,1,2,2,1,1,2],
  [0,1,1,0,0,1,1,0,2,2,2,2,2,2,2,2],[0,0,2,2,0,0,1,1,0,0,1,1,0,0,2,2],
  [0,0,2,2,1,1,2,2,1,1,2,2,0,0,2,2],[0,0,0,0,0,0,0,0,0,0,0,0,2,1,1,2],
  [0,0,0,2,0,0,0,1,0,0,0,2,0,0,0,1],[0,2,2,2,1,2,2,2,0,2,2,2,1,2,2,2],
  [0,1,0,1,2,2,2,2,2,2,2,2,2,2,2,2],[0,1,1,1,2,0,1,1,2,2,0,1,2,2,2,0]
];

// The "anchor" texel of each subset carries one index bit fewer (its top
// bit is implied zero). Subset 0's anchor is always texel 0; the others
// depend on the partition shape.
const ANCHOR_2 = [
  15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,15,
  15, 2, 8, 2, 2, 8, 8,15, 2, 8, 2, 2, 8, 8, 2, 2,
  15,15, 6, 8, 2, 8,15,15, 2, 8, 2, 2, 2,15,15, 6,
   6, 2, 6, 8,15,15, 2, 2,15,15,15,15,15, 2, 2,15
];
const ANCHOR_3_SECOND = [
   3, 3,15,15, 8, 3,15,15, 8, 8, 6, 6, 6, 5, 3, 3,
   3, 3, 8,15, 3, 3, 6,10, 5, 8, 8, 6, 8, 5,15,15,
   8,15, 3, 5, 6,10, 8,15,15, 3,15, 5,15,15,15,15,
   3,15, 5, 5, 5, 8, 5,10, 5,10, 8,13,15,12, 3, 3
];
const ANCHOR_3_THIRD = [
  15, 8, 8, 3,15,15, 3, 8,15,15,15,15,15,15,15, 8,
  15, 8,15, 3,15, 8,15, 8, 3,15, 6,10,15,15,10, 8,
  15, 3,15,10,10, 8, 9,10, 6,15, 8,15, 3, 6, 6, 8,
  15, 3,15,15,15,15,15,15,15,15,15,15, 3,15,15, 8
];

const WEIGHTS = {
  2: [0, 21, 43, 64],
  3: [0, 9, 18, 27, 37, 46, 55, 64],
  4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64]
};

/** LSB-first bit cursor over the 128-bit block. */
function reader(buf, off) {
  let pos = 0;
  return (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const bit = (buf[off + ((pos + i) >> 3)] >> ((pos + i) & 7)) & 1;
      v |= bit << i;
    }
    pos += n;
    return v;
  };
}

/** A quantised endpoint channel (with its p-bit already appended) widened
 *  to 8 bits by bit replication, as the spec's unquantize step does. */
function expand(v, bits) {
  v <<= 8 - bits;
  return v | (v >> bits);
}

function lerp(a, b, w) {
  return (a * (64 - w) + b * w + 32) >> 6;
}

function anchorOf(subset, ns, partition) {
  if (subset === 0) return 0;
  if (ns === 2) return ANCHOR_2[partition];
  return subset === 1 ? ANCHOR_3_SECOND[partition] : ANCHOR_3_THIRD[partition];
}

function decodeBc7Block(buf, off) {
  const out = Buffer.alloc(64);
  const read = reader(buf, off);

  // The mode is the position of the first set bit.
  let mode = 0;
  while (mode < 8 && read(1) === 0) mode++;
  if (mode === 8) return out; // reserved: transparent black

  const m = MODES[mode];
  const partition = m.pb ? read(m.pb) : 0;
  const rotation = m.rb ? read(m.rb) : 0;
  const indexSel = m.isb ? read(m.isb) : 0;

  // Endpoints: channel-major, then subset, then endpoint (low, high).
  const nEp = m.ns * 2;
  const ep = Array.from({ length: nEp }, () => [0, 0, 0, 255]);
  for (let c = 0; c < 3; c++) for (let e = 0; e < nEp; e++) ep[e][c] = read(m.cb);
  if (m.ab) for (let e = 0; e < nEp; e++) ep[e][3] = read(m.ab);

  // Parity bits widen every channel by one bit.
  let cbits = m.cb;
  let abits = m.ab;
  if (m.epb) {
    for (let e = 0; e < nEp; e++) {
      const p = read(1);
      for (let c = 0; c < 3; c++) ep[e][c] = (ep[e][c] << 1) | p;
      if (m.ab) ep[e][3] = (ep[e][3] << 1) | p;
    }
    cbits++;
    if (m.ab) abits++;
  } else if (m.spb) {
    for (let s = 0; s < m.ns; s++) {
      const p = read(1);
      for (const e of [s * 2, s * 2 + 1]) {
        for (let c = 0; c < 3; c++) ep[e][c] = (ep[e][c] << 1) | p;
        if (m.ab) ep[e][3] = (ep[e][3] << 1) | p;
      }
    }
    cbits++;
    if (m.ab) abits++;
  }
  for (let e = 0; e < nEp; e++) {
    for (let c = 0; c < 3; c++) ep[e][c] = expand(ep[e][c], cbits);
    if (m.ab) ep[e][3] = expand(ep[e][3], abits);
  }

  // Indices: the primary set, then the secondary set (modes 4 and 5).
  const subsetOf = m.ns === 1 ? null : m.ns === 2 ? PARTITIONS_2[partition] : PARTITIONS_3[partition];
  const idx = new Array(16);
  const idx2 = new Array(16);
  for (let i = 0; i < 16; i++) {
    const s = subsetOf ? subsetOf[i] : 0;
    idx[i] = read(m.ib - (anchorOf(s, m.ns, partition) === i ? 1 : 0));
  }
  if (m.ib2) {
    for (let i = 0; i < 16; i++) {
      idx2[i] = read(m.ib2 - (i === 0 ? 1 : 0));
    }
  }

  for (let i = 0; i < 16; i++) {
    const s = subsetOf ? subsetOf[i] : 0;
    const lo = ep[s * 2];
    const hi = ep[s * 2 + 1];
    // Mode 4 can swap which index set drives colour versus alpha.
    let cw, aw;
    if (m.ib2) {
      const wPrimary = WEIGHTS[m.ib][idx[i]];
      const wSecondary = WEIGHTS[m.ib2][idx2[i]];
      cw = indexSel ? wSecondary : wPrimary;
      aw = indexSel ? wPrimary : wSecondary;
    } else {
      cw = aw = WEIGHTS[m.ib][idx[i]];
    }
    const px = [lerp(lo[0], hi[0], cw), lerp(lo[1], hi[1], cw), lerp(lo[2], hi[2], cw), lerp(lo[3], hi[3], aw)];
    // Rotation swaps alpha with one colour channel (modes 4 and 5).
    if (rotation) {
      const c = rotation - 1;
      const t = px[c];
      px[c] = px[3];
      px[3] = t;
    }
    out[i * 4] = px[0];
    out[i * 4 + 1] = px[1];
    out[i * 4 + 2] = px[2];
    out[i * 4 + 3] = px[3];
  }
  return out;
}

module.exports = { decodeBc7Block };
