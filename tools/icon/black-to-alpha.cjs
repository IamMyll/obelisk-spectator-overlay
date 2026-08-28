// Replace an image's black surround with transparency.
//
//   node tools/icon/black-to-alpha.cjs <in.png> <out.png> [threshold]
//
// Written for the overlay's default tournament logo, which is the app icon:
// artwork on a black field, which reads as a black BOX once it sits on the
// overlay's translucent panel. Cutting it out by brightness alone would eat
// the subject too — the obelisk itself is dark metal — so the near-black
// region is flooded inward FROM THE BORDER instead, and anything the flood
// cannot reach (the subject, and any dark pocket enclosed by it) is left
// exactly as it was.
//
// Alpha fades in with brightness across the flooded region rather than
// switching at the threshold, so the glow keeps its soft edge instead of
// ending on a visible ring. Those pixels are also unpremultiplied: a glow
// over black is ADDED light, so its true colour is what it would be at full
// opacity, which keeps the halo from going muddy over a light background.
//
// The default threshold (56) was picked by eye on the obelisk icon: high
// enough to clear the dark halo, low enough that the statue's shadowed
// edges stay opaque.
const fs = require('fs')
const zlib = require('node:zlib')
const { encodePng } = require('../bar/dds2png.cjs')

/** 8-bit RGB/RGBA, non-interlaced — what any exporter writes. */
function decodePng(buf) {
  let off = 8
  let w = 0
  let h = 0
  let ct = 0
  const idat = []
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString('ascii', off + 4, off + 8)
    const data = buf.subarray(off + 8, off + 8 + len)
    if (type === 'IHDR') {
      w = data.readUInt32BE(0)
      h = data.readUInt32BE(4)
      ct = data[9]
      if (data[8] !== 8 || (ct !== 2 && ct !== 6) || data[12] !== 0) {
        throw new Error(`unsupported png: depth ${data[8]}, colour type ${ct}, interlace ${data[12]}`)
      }
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    off += 12 + len
  }
  const bpp = ct === 6 ? 4 : 3
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = w * bpp
  const out = Buffer.alloc(w * h * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride))
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      let v = line[x]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      line[x] = v & 255
    }
    for (let x = 0; x < w; x++) {
      out[(y * w + x) * 4 + 0] = line[x * bpp + 0]
      out[(y * w + x) * 4 + 1] = line[x * bpp + 1]
      out[(y * w + x) * 4 + 2] = line[x * bpp + 2]
      out[(y * w + x) * 4 + 3] = bpp === 4 ? line[x * bpp + 3] : 255
    }
    prev = line
  }
  return { width: w, height: h, rgba: out }
}

function blackToAlpha(img, threshold) {
  const { width: w, height: h, rgba } = img
  const bright = (i) => Math.max(rgba[i], rgba[i + 1], rgba[i + 2])
  const flooded = new Uint8Array(w * h)
  const stack = []
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return
    const p = y * w + x
    if (flooded[p] || bright(p * 4) >= threshold) return
    flooded[p] = 1
    stack.push(p)
  }
  for (let x = 0; x < w; x++) {
    push(x, 0)
    push(x, h - 1)
  }
  for (let y = 0; y < h; y++) {
    push(0, y)
    push(w - 1, y)
  }
  while (stack.length) {
    const p = stack.pop()
    push((p % w) - 1, (p / w) | 0)
    push((p % w) + 1, (p / w) | 0)
    push(p % w, ((p / w) | 0) - 1)
    push(p % w, ((p / w) | 0) + 1)
  }

  let clear = 0
  for (let p = 0; p < w * h; p++) {
    if (!flooded[p]) continue
    const i = p * 4
    const a = Math.round((bright(i) / threshold) * 255)
    rgba[i + 3] = a
    if (a === 0) {
      clear++
      continue
    }
    const k = 255 / a
    rgba[i] = Math.min(255, Math.round(rgba[i] * k))
    rgba[i + 1] = Math.min(255, Math.round(rgba[i + 1] * k))
    rgba[i + 2] = Math.min(255, Math.round(rgba[i + 2] * k))
  }
  return { touched: flooded.reduce((n, v) => n + v, 0), clear }
}

module.exports = { decodePng, blackToAlpha }

if (require.main === module) {
  const [, , input, output, thresholdArg] = process.argv
  const threshold = Number(thresholdArg ?? 56)
  if (!input || !output || !Number.isFinite(threshold) || threshold <= 0 || threshold > 255) {
    console.error('usage: node tools/icon/black-to-alpha.cjs <in.png> <out.png> [threshold 1..255]')
    process.exit(2)
  }
  const img = decodePng(fs.readFileSync(input))
  const { touched, clear } = blackToAlpha(img, threshold)
  fs.writeFileSync(output, encodePng(img.width, img.height, img.rgba))
  console.log(
    `${output}: ${img.width}x${img.height}, surround ${touched}px (${clear} fully transparent) at threshold ${threshold}`
  )
}
