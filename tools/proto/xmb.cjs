// Reader for Ensemble XMB — the binary XML the game ships its gameplay data
// as (`*.xml.XMB` inside Data.bar).
//
// Layout, worked out against `gameplay\proto.xml.XMB` on build 100.19.x:
//
//   "X1" u32 dataLength "XR" u32 version(4) u32 unknown(8)
//   u32 elementNameCount, then each: u32 charCount + UTF-16LE chars
//   u32 attributeNameCount, then each: u32 charCount + UTF-16LE chars
//   root node
//
// and every node is:
//
//   "XN" u32 byteLength
//   u32 charCount + UTF-16LE text value
//   u32 elementNameId
//   u32 sourceLine
//   u32 attributeCount, then each: u32 attributeNameId, u32 charCount + chars
//   u32 childCount, then that many nodes
//
// The text value preceding the name id is the part worth remembering — it
// reads as a plausible name id otherwise, and the parse then runs off the end.

/** Parse an XMB buffer into `{ tag, value, attrs, kids }` nodes. */
function parseXmb(buf) {
  let p = 0
  const u32 = () => {
    const v = buf.readUInt32LE(p)
    p += 4
    return v
  }
  const magic = (n) => {
    const s = buf.subarray(p, p + n).toString('latin1')
    p += n
    return s
  }
  const str = () => {
    const chars = u32()
    const s = buf.toString('utf16le', p, p + chars * 2)
    p += chars * 2
    return s
  }

  if (magic(2) !== 'X1') throw new Error('not an XMB file (no X1 magic)')
  u32() // total data length
  if (magic(2) !== 'XR') throw new Error('not an XMB file (no XR magic)')
  const version = u32()
  u32() // unknown, 8 on every file seen

  const elementNames = []
  const elementCount = u32()
  for (let i = 0; i < elementCount; i++) elementNames.push(str())
  const attrNames = []
  const attrCount = u32()
  for (let i = 0; i < attrCount; i++) attrNames.push(str())

  function node() {
    const m = magic(2)
    if (m !== 'XN') throw new Error(`expected a node at 0x${(p - 2).toString(16)}, found ${JSON.stringify(m)}`)
    u32() // node byte length — the parse is sequential, so this is unused
    const value = str()
    const tag = elementNames[u32()]
    u32() // source line in the original XML
    const attrs = {}
    const nAttrs = u32()
    for (let i = 0; i < nAttrs; i++) {
      const name = attrNames[u32()]
      attrs[name ?? '?'] = str()
    }
    const kids = []
    const nKids = u32()
    for (let i = 0; i < nKids; i++) kids.push(node())
    return { tag, value, attrs, kids }
  }

  return { version, elementNames, attrNames, root: node() }
}

module.exports = { parseXmb }
