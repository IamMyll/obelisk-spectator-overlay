// Shared reader for AoM Retold BAR (ESPN v6) archives.
//
// The entry table sits at the end of the file, addressed by a u64 at 0x120.
// Each record carries the DECOMPRESSED size first and the STORED size second;
// read the stored bytes and hand them to alz4.decode, which passes plain
// entries through untouched.
const fs = require('fs')
const { decode } = require('./alz4.cjs')

/** Entry table of `file`: `{ root, entries: [{ offset, size, storedSize, flags, name }] }`. */
function readTable(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const head = Buffer.alloc(0x130)
    fs.readSync(fd, head, 0, 0x130, 0)
    if (head.toString('ascii', 0, 4) !== 'ESPN') throw new Error(`not a BAR archive: ${file}`)
    const tableOffset = Number(head.readBigUInt64LE(0x120))
    const stat = fs.fstatSync(fd)
    const buf = Buffer.alloc(stat.size - tableOffset)
    fs.readSync(fd, buf, 0, buf.length, tableOffset)

    let p = 0
    const rootLen = buf.readUInt32LE(p)
    p += 4
    const root = buf.toString('utf16le', p, p + rootLen * 2)
    p += rootLen * 2
    const count = buf.readUInt32LE(p)
    p += 4

    const entries = []
    for (let i = 0; i < count; i++) {
      const offset = Number(buf.readBigUInt64LE(p))
      p += 8
      const size = buf.readUInt32LE(p)
      p += 4
      const storedSize = buf.readUInt32LE(p)
      p += 8 // storedSize, then a third size that repeats it
      const nameLen = buf.readUInt32LE(p)
      p += 4
      const name = buf.toString('utf16le', p, p + nameLen * 2)
      p += nameLen * 2
      const flags = buf.readUInt32LE(p)
      p += 4
      entries.push({ offset, size, storedSize, flags, name })
    }
    return { root, entries }
  } finally {
    fs.closeSync(fd)
  }
}

/** Read one entry's bytes, decompressed. */
function readEntry(file, entry) {
  const fd = fs.openSync(file, 'r')
  try {
    const raw = Buffer.alloc(entry.storedSize)
    fs.readSync(fd, raw, 0, entry.storedSize, entry.offset)
    return decode(raw)
  } finally {
    fs.closeSync(fd)
  }
}

/** Find one entry by name regex; throws when it is missing or ambiguous. */
function findEntry(file, pattern) {
  const { entries } = readTable(file)
  const hits = entries.filter((e) => pattern.test(e.name))
  if (hits.length === 0) throw new Error(`no entry matching ${pattern} in ${file}`)
  if (hits.length > 1) throw new Error(`${hits.length} entries match ${pattern}: ${hits.map((h) => h.name).join(', ')}`)
  return hits[0]
}

module.exports = { readTable, readEntry, findEntry }
