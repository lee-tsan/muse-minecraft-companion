import zlib from 'node:zlib'

/** A small zip file. */
export function zip(files) {
  const parts = [], list = []
  let at = 0
  for (const [name, value] of Object.entries(files)) {
    const data = zlib.deflateRawSync(JSON.stringify(value)), n = Buffer.from(name)
    const local = Buffer.alloc(30), dir = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(n.length, 26)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(8, 10)
    dir.writeUInt32LE(data.length, 20)
    dir.writeUInt16LE(n.length, 28)
    dir.writeUInt32LE(at, 42)
    parts.push(local, n, data)
    list.push(dir, n)
    at += 30 + n.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, ...list, end])
}
