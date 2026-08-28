#!/usr/bin/env node
// Minimal DDS -> PNG converter for Retold's UI textures, so icon extraction
// needs no external tool. Supports BC1, BC3 and BC7 (see bc7.cjs) — every
// format seen in UITextureCache.bar. PNG is written with node's zlib; no
// dependencies.
//
// Usage: node dds2png.cjs <in.dds|dir> <outDir> [--linearize[=strength]]
//
// --linearize applies the sRGB→linear transfer to the color channels. Use it
// for icons that should LOOK like they do in the game: Retold samples its UI
// textures through an sRGB view and presents without re-encoding, so on
// screen the stored bytes appear darkened/saturated. A browser shows the raw
// bytes as-is — noticeably paler ("washed out") than the same icon in-game —
// unless the transform is baked in here.
//
// `strength` (0..1, default 0.5) blends between the raw bytes (0) and the
// full transfer (1). The full transform proved too deep against the
// overlay's dark panels — 0.5 was tuned by eye against in-game screenshots.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { decodeBc7Block } = require('./bc7.cjs');

function srgbToLinearTable(strength) {
  return Array.from({ length: 256 }, (_, i) => {
    const c = i / 255;
    const lin = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    return Math.round((c + (lin - c) * strength) * 255);
  });
}

function decodeDds(buf) {
  if (buf.readUInt32LE(0) !== 0x20534444) throw new Error('not a DDS file');
  const height = buf.readUInt32LE(12);
  const width = buf.readUInt32LE(16);
  const pfFlags = buf.readUInt32LE(80);
  const fourcc = buf.toString('ascii', 84, 88);
  let dataOff = 4 + 124;
  let format;
  if (fourcc === 'DX10') {
    const dxgi = buf.readUInt32LE(128);
    dataOff += 20;
    if (dxgi === 71 || dxgi === 72) format = 'BC1';
    else if (dxgi === 77 || dxgi === 78) format = 'BC3';
    else if (dxgi === 28 || dxgi === 29) format = 'RGBA8';
    else if (dxgi === 87 || dxgi === 91) format = 'BGRA8';
    else if (dxgi === 98 || dxgi === 99) format = 'BC7';
    else throw new Error(`unsupported DXGI format ${dxgi} (only BC1/BC3/BC7/RGBA8)`);
  } else if (fourcc === 'DXT1') format = 'BC1';
  else if (fourcc === 'DXT5') format = 'BC3';
  else if (pfFlags & 0x40) {
    // Legacy uncompressed RGB(A): channel order from the masks.
    format = buf.readUInt32LE(92) === 0xff ? 'RGBA8' : 'BGRA8';
  } else throw new Error(`unsupported fourcc ${JSON.stringify(fourcc)}`);

  // Uncompressed: one memcpy per row (tight pitch; texconv writes no padding
  // at these sizes), swizzling BGRA where needed.
  if (format === 'RGBA8' || format === 'BGRA8') {
    const rgba = Buffer.alloc(width * height * 4);
    buf.copy(rgba, 0, dataOff, dataOff + rgba.length);
    if (format === 'BGRA8') {
      for (let i = 0; i < rgba.length; i += 4) {
        const t = rgba[i];
        rgba[i] = rgba[i + 2];
        rgba[i + 2] = t;
      }
    }
    return { width, height, rgba };
  }

  const rgba = Buffer.alloc(width * height * 4);
  const bw = Math.ceil(width / 4);
  const bh = Math.ceil(height / 4);
  const blockSize = format === 'BC1' ? 8 : 16;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const off = dataOff + (by * bw + bx) * blockSize;
      const px = decodeBlock(buf, off, format); // 16 RGBA texels
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
          const ox = bx * 4 + x;
          const oy = by * 4 + y;
          if (ox >= width || oy >= height) continue;
          px.copy(rgba, (oy * width + ox) * 4, (y * 4 + x) * 4, (y * 4 + x) * 4 + 4);
        }
      }
    }
  }
  return { width, height, rgba };
}

function decodeBlock(buf, off, format) {
  if (format === 'BC7') return decodeBc7Block(buf, off);
  const out = Buffer.alloc(64);
  let alpha = null;
  if (format === 'BC3') {
    alpha = decodeBc3Alpha(buf, off);
    off += 8;
  }
  // Color half (identical in BC1/BC3): two RGB565 endpoints + 2-bit indices.
  const c0 = buf.readUInt16LE(off);
  const c1 = buf.readUInt16LE(off + 2);
  const bits = buf.readUInt32LE(off + 4);
  const pal = colorPalette(c0, c1, format === 'BC1');
  for (let i = 0; i < 16; i++) {
    const p = pal[(bits >>> (i * 2)) & 3];
    out[i * 4] = p[0];
    out[i * 4 + 1] = p[1];
    out[i * 4 + 2] = p[2];
    out[i * 4 + 3] = alpha ? alpha[i] : p[3];
  }
  return out;
}

function rgb565(c) {
  return [((c >> 11) & 31) * 255 / 31 + 0.5 | 0, ((c >> 5) & 63) * 255 / 63 + 0.5 | 0, (c & 31) * 255 / 31 + 0.5 | 0];
}

function colorPalette(c0, c1, bc1) {
  const p0 = rgb565(c0);
  const p1 = rgb565(c1);
  const pal = [[...p0, 255], [...p1, 255]];
  if (!bc1 || c0 > c1) {
    pal.push([(2 * p0[0] + p1[0]) / 3 + 0.5 | 0, (2 * p0[1] + p1[1]) / 3 + 0.5 | 0, (2 * p0[2] + p1[2]) / 3 + 0.5 | 0, 255]);
    pal.push([(p0[0] + 2 * p1[0]) / 3 + 0.5 | 0, (p0[1] + 2 * p1[1]) / 3 + 0.5 | 0, (p0[2] + 2 * p1[2]) / 3 + 0.5 | 0, 255]);
  } else {
    // BC1 punch-through mode: midpoint + transparent black.
    pal.push([(p0[0] + p1[0]) / 2 + 0.5 | 0, (p0[1] + p1[1]) / 2 + 0.5 | 0, (p0[2] + p1[2]) / 2 + 0.5 | 0, 255]);
    pal.push([0, 0, 0, 0]);
  }
  return pal;
}

function decodeBc3Alpha(buf, off) {
  const a0 = buf[off];
  const a1 = buf[off + 1];
  const pal = [a0, a1];
  if (a0 > a1) for (let i = 1; i <= 6; i++) pal.push(((7 - i) * a0 + i * a1) / 7 + 0.5 | 0);
  else {
    for (let i = 1; i <= 4; i++) pal.push(((5 - i) * a0 + i * a1) / 5 + 0.5 | 0);
    pal.push(0, 255);
  }
  // 16 3-bit indices packed little-endian across 6 bytes.
  let bits = 0n;
  for (let i = 5; i >= 0; i--) bits = (bits << 8n) | BigInt(buf[off + 2 + i]);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = pal[Number((bits >> BigInt(i * 3)) & 7n)];
  return out;
}

function encodePng(width, height, rgba) {
  const crcTable = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  // Raw scanlines, filter byte 0 per row.
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

module.exports = { decodeDds, encodePng, srgbToLinearTable };

// CLI below; the decoder above is reusable as a module.
if (require.main === module) {
const [, , input, outDir] = process.argv;
  const linArg = process.argv.find((a) => a.startsWith('--linearize'));
  const strength = linArg ? Number(linArg.split('=')[1] ?? 0.5) : 0;
  if (!input || !outDir || Number.isNaN(strength) || strength < 0 || strength > 1) {
    console.error('usage: node dds2png.cjs <in.dds|dir> <outDir> [--linearize[=strength 0..1]]');
    process.exit(2);
  }
  const linearize = strength > 0;
  const lut = srgbToLinearTable(strength);
  fs.mkdirSync(outDir, { recursive: true });
  const files = fs.statSync(input).isDirectory()
    ? fs.readdirSync(input).filter((f) => f.toLowerCase().endsWith('.dds')).map((f) => path.join(input, f))
    : [input];
  for (const f of files) {
    try {
      const { width, height, rgba } = decodeDds(fs.readFileSync(f));
      if (linearize) {
        for (let i = 0; i < rgba.length; i += 4) {
          rgba[i] = lut[rgba[i]];
          rgba[i + 1] = lut[rgba[i + 1]];
          rgba[i + 2] = lut[rgba[i + 2]];
        }
      }
      const out = path.join(outDir, path.basename(f).replace(/\.dds$/i, '.png'));
      fs.writeFileSync(out, encodePng(width, height, rgba));
      console.log(`${f} -> ${out} (${width}x${height}${linearize ? `, linearized ${strength}` : ''})`);
    } catch (err) {
      console.error(`${f}: ${err.message}`);
    }
  }
  
}
