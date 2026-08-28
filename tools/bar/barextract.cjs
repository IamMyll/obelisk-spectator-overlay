// Extract named entries from an AoM Retold BAR (ESPN v6) archive.
// Usage: node barextract.cjs <file.bar> <outDir> <nameRegex>
//
// Compressed (`alz4`) entries are decompressed on the way out — see
// barread.cjs for why reading the table's FIRST size is wrong for those.
const fs = require('fs')
const path = require('path')
const { readTable, readEntry } = require('./barread.cjs')

const [file, outDir, pattern] = process.argv.slice(2)
const filter = new RegExp(pattern, 'i')

const { entries } = readTable(file)
for (const entry of entries) {
  if (!filter.test(entry.name)) continue
  const data = readEntry(file, entry)
  const out = path.join(outDir, path.basename(entry.name.replace(/\\/g, '/')))
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(out, data)
  const note = data.length === entry.storedSize ? 'stored' : `decompressed from ${entry.storedSize}`
  console.log(`extracted ${entry.name} -> ${out} (${data.length} bytes, ${note})`)
}
