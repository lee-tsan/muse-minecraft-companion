import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { Catalog } from '../orchestrator/catalog.js'
import { readDesign, writeSchematic } from '../orchestrator/design.js'
import { planObtain } from '../orchestrator/items.js'

/** A small zip file. */
function zip(files) {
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

const dir = mkdtempSync(path.join(tmpdir(), 'dahye-catalog-'))

test('items and recipes come from the jars, in both languages, and near misses are suggested', () => {
  const file = path.join(dir, 'mca.jar')
  writeFileSync(file, zip({
    'assets/mca/models/item/cross_headstone.json': {}, 'assets/mca/models/item/template.json': {},
    'assets/mca/lang/zh_tw.json': { 'block.mca.cross_headstone': '十字墓碑' }, 'assets/mca/lang/en_us.json': { 'block.mca.cross_headstone': 'Cross Headstone' },
    'data/mca/recipe/cross_headstone.json': { type: 'minecraft:crafting_shaped', pattern: [' #', '#I#', ' #'], key: { '#': { item: 'minecraft:cobblestone' }, I: { tag: 'c:bones' } }, result: { id: 'mca:cross_headstone', count: 1 } },
    'assets/minecraft/models/item/stone.json': {}, 'assets/minecraft/lang/en_us.json': { 'block.minecraft.stone': 'Stone' },
  }))
  const errors = []
  const c = new Catalog([file, path.join(dir, 'missing.jar')], { onError: f => errors.push(path.basename(f)) })
  const hit = [{ item: 'mca:cross_headstone', names: ['十字墓碑', 'Cross Headstone'], recipes: [{ how: 'craft', makes: 1, needs: { cobblestone: 4, '#c:bones': 1 } }] }]
  assert.deepEqual(c.search('headstone'), hit)
  assert.deepEqual(c.search('墓碑'), hit)
  assert.deepEqual(errors, ['missing.jar'])
  assert.deepEqual(c.wrong('cross_headstone'), ['mca:cross_headstone'])
  for (const fine of ['stone', 'log', 'mca:cross_headstone', 'other:thing']) assert.equal(c.wrong(fine), null)
})

/** The blocks of a schematic that writeSchematic() made: [[x, y, z, id]] */
function readSchematic(file) {
  const b = zlib.gunzipSync(readFileSync(file))
  const side = name => b.readInt16BE(b.indexOf(name) + name.length)
  const w = side('Width'), l = side('Length')
  const ids = []
  let i = b.indexOf('\0\x07Palette') + 9
  while (b[i] === 3) {
    const n = b.readUInt16BE(i + 1)
    ids[b.readInt32BE(i + 3 + n)] = b.toString('utf8', i + 3, i + 3 + n).replace(/^minecraft:/, '').replace(/\[.*$/, '')
    i += 7 + n
  }
  const out = []
  let n = 0, shift = 0, k = 0
  for (const byte of b.subarray(b.indexOf('BlockData') + 13, -1)) {
    n |= (byte & 0x7f) << shift
    if (byte & 0x80) {
      shift += 7
      continue
    }
    out.push([k % w, Math.floor(k / (w * l)), Math.floor(k / w) % l, ids[n]])
    k++
    n = shift = 0
  }
  return out
}

test('a schematic can be read back, also with more than 127 kinds of blocks', () => {
  const file = path.join(dir, 'a.schem')
  const blocks = Array.from({ length: 200 }, (_, i) => [i % 10, Math.floor(i / 100), Math.floor(i / 10) % 10, `b${i}[facing=east]`])
  writeSchematic(file, { size: [10, 2, 10], blocks })
  assert.deepEqual(readSchematic(file), blocks.map(([x, y, z], i) => [x, y, z, `b${i}`]))
  const d = readDesign({ palette: { S: 'stone', '.': 'air' }, layers: [['S.', '.S', 'SS']] })
  writeSchematic(file, d)
  assert.deepEqual(readSchematic(file).map(b => b[3]), ['stone', 'air', 'air', 'stone', 'stone', 'stone'])
})

test('stairs, fences and doors are made on the way, down to the logs', () => {
  const { steps, missing } = planObtain('oak_stairs', 36, { oak_planks: 134 })
  assert.deepEqual([steps, missing], [[{ op: 'craft', item: 'oak_stairs', count: 36 }], []])
  assert.deepEqual(planObtain('oak_fence', 3, { oak_log: 2 }).missing, [])
  assert.deepEqual(planObtain('oak_door', 1, {}).missing, [{ item: 'oak_log', count: 2 }])
})
