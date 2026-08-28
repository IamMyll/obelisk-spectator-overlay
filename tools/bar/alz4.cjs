// `alz4` container decoding for AoM Retold BAR entries.
//
// Texture entries are stored uncompressed, which is why the first version of
// these tools got away with a plain byte copy. The gameplay XML entries are
// not: they are a 16-byte `alz4` header followed by one raw LZ4 block. The
// BAR table's first size is the DECOMPRESSED length and the second is what is
// actually stored, so reading the first from disk over-reads into the next
// entry and hands back a container plus garbage.

/**
 * Decode one raw LZ4 block. `destSize` is the exact expected output length —
 * the format carries no end marker, so the caller's size is the authority.
 */
function lz4Block(src, destSize) {
  const dst = Buffer.alloc(destSize)
  let s = 0
  let d = 0
  while (s < src.length && d < destSize) {
    const token = src[s++]
    let literals = token >> 4
    if (literals === 15) {
      let b
      do {
        b = src[s++]
        literals += b
      } while (b === 255)
    }
    src.copy(dst, d, s, s + literals)
    s += literals
    d += literals
    // A block ends on a literal run: the last sequence has no match part.
    if (s >= src.length) break
    const offset = src[s] | (src[s + 1] << 8)
    s += 2
    let matchLen = token & 0x0f
    if (matchLen === 15) {
      let b
      do {
        b = src[s++]
        matchLen += b
      } while (b === 255)
    }
    matchLen += 4 // minimum match length is 4
    // Byte-by-byte on purpose: LZ4 matches may overlap the output cursor
    // (offset < matchLen is how it encodes runs), so copyWithin is wrong here.
    let m = d - offset
    for (let i = 0; i < matchLen; i++) dst[d++] = dst[m++]
  }
  return dst.subarray(0, d)
}

const MAGIC = 'alz4'

function isAlz4(buf) {
  return buf.length >= 16 && buf.toString('latin1', 0, 4) === MAGIC
}

/** Decompress an alz4 container; returns non-alz4 input unchanged. */
function decode(buf) {
  if (!isAlz4(buf)) return buf
  const uncompressed = buf.readUInt32LE(4)
  const compressed = buf.readUInt32LE(8)
  const out = lz4Block(buf.subarray(16, 16 + compressed), uncompressed)
  if (out.length !== uncompressed) {
    throw new Error(`alz4: produced ${out.length} bytes, header claims ${uncompressed}`)
  }
  return out
}

module.exports = { decode, isAlz4, lz4Block }
