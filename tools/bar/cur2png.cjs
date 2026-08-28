#!/usr/bin/env node
'use strict'
/**
 * Windows .cur (and .ico) → PNG.
 *
 * The overlay uses the game's own `cur_standard.cur` two ways: as a CSS
 * `cursor:` value, where Chromium decodes the .cur itself, and as a DRAWN
 * sprite in the OBS browser source (see StreamCursor.tsx), where it has to
 * be an ordinary raster an <img> will take. This produces the second from
 * the first, so both are demonstrably the same art rather than two
 * hand-matched files.
 *
 * Only the shape Retold's cursors actually use is handled: an uncompressed
 * 32-bit BGRA directory entry. Entries whose alpha channel is entirely zero
 * (older 1-bit-transparency cursors) fall back to the AND mask that follows
 * the color data.
 *
 *   node tools/bar/cur2png.cjs <in.cur> <out.png> [--index=N]
 */
const fs = require('node:fs')
const { encodePng } = require('./dds2png.cjs')

function decodeCur(buf, index = 0) {
  if (buf.readUInt16LE(0) !== 0) throw new Error('not an ICO/CUR file')
  const type = buf.readUInt16LE(2)
  if (type !== 1 && type !== 2) throw new Error(`unknown image type ${type}`)
  const count = buf.readUInt16LE(4)
  if (index >= count) throw new Error(`only ${count} entries, asked for ${index}`)

  const dir = 6 + index * 16
  // 0 in the directory means 256; the BITMAPINFOHEADER is authoritative anyway.
  const offset = buf.readUInt32LE(dir + 12)

  const headerSize = buf.readUInt32LE(offset)
  if (headerSize !== 40) throw new Error(`unsupported header size ${headerSize} (PNG-compressed entry?)`)
  const width = buf.readInt32LE(offset + 4)
  // Height covers the color data AND the mask stacked below it.
  const height = buf.readInt32LE(offset + 8) / 2
  const bpp = buf.readUInt16LE(offset + 14)
  if (bpp !== 32) throw new Error(`only 32bpp entries are supported, got ${bpp}`)

  const pixels = offset + headerSize
  const rgba = Buffer.alloc(width * height * 4)
  let opaque = false
  for (let y = 0; y < height; y++) {
    // DIB rows run bottom-up.
    const src = pixels + (height - 1 - y) * width * 4
    for (let x = 0; x < width; x++) {
      const s = src + x * 4
      const d = (y * width + x) * 4
      rgba[d] = buf[s + 2]
      rgba[d + 1] = buf[s + 1]
      rgba[d + 2] = buf[s]
      rgba[d + 3] = buf[s + 3]
      if (buf[s + 3] !== 0) opaque = true
    }
  }

  if (!opaque) {
    // No alpha channel: the 1-bit AND mask decides, and a SET bit means
    // transparent. Rows are padded to 4 bytes.
    const mask = pixels + width * height * 4
    const stride = Math.ceil(width / 32) * 4
    for (let y = 0; y < height; y++) {
      const row = mask + (height - 1 - y) * stride
      for (let x = 0; x < width; x++) {
        const bit = (buf[row + (x >> 3)] >> (7 - (x & 7))) & 1
        rgba[(y * width + x) * 4 + 3] = bit ? 0 : 255
      }
    }
  }

  return { width, height, rgba }
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const flags = args.filter((a) => a.startsWith('--'))
  const [input, output] = args.filter((a) => !a.startsWith('--'))
  if (!input || !output) {
    console.error('usage: node tools/bar/cur2png.cjs <in.cur> <out.png> [--index=N]')
    process.exit(1)
  }
  const indexFlag = flags.find((f) => f.startsWith('--index='))
  const index = indexFlag ? Number(indexFlag.slice('--index='.length)) : 0
  const { width, height, rgba } = decodeCur(fs.readFileSync(input), index)
  fs.writeFileSync(output, encodePng(width, height, rgba))
  console.log(`${input} -> ${output} (${width}x${height})`)
}

module.exports = { decodeCur }
