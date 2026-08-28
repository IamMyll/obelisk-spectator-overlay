// List entries of an AoM Retold BAR (ESPN v6) archive.
// Usage: node barlist.js <file.bar> [filterRegex]
const fs = require('fs');

const file = process.argv[2];
const filter = process.argv[3] ? new RegExp(process.argv[3], 'i') : null;

const fd = fs.openSync(file, 'r');
const head = Buffer.alloc(0x130);
fs.readSync(fd, head, 0, 0x130, 0);
if (head.toString('ascii', 0, 4) !== 'ESPN') throw new Error('not a BAR');
const tableOffset = Number(head.readBigUInt64LE(0x120));
const stat = fs.fstatSync(fd);
const tableBuf = Buffer.alloc(stat.size - tableOffset);
fs.readSync(fd, tableBuf, 0, tableBuf.length, tableOffset);

let p = 0;
const rootLen = tableBuf.readUInt32LE(p); p += 4;
const root = tableBuf.toString('utf16le', p, p + rootLen * 2); p += rootLen * 2;
const count = tableBuf.readUInt32LE(p); p += 4;
console.error(`root=${root} count=${count}`);

for (let i = 0; i < count; i++) {
  const offset = Number(tableBuf.readBigUInt64LE(p)); p += 8;
  const size1 = tableBuf.readUInt32LE(p); p += 4;
  const size2 = tableBuf.readUInt32LE(p); p += 4;
  const size3 = tableBuf.readUInt32LE(p); p += 4;
  const nameLen = tableBuf.readUInt32LE(p); p += 4;
  const name = tableBuf.toString('utf16le', p, p + nameLen * 2); p += nameLen * 2;
  const flags = tableBuf.readUInt32LE(p); p += 4;
  if (!filter || filter.test(name)) {
    console.log(`${offset}\t${size1}\t${size2}\t${size3}\t${flags}\t${name}`);
  }
}
fs.closeSync(fd);
