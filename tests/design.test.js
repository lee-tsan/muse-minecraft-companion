import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import zlib from 'node:zlib'
import { readDesign, writeSchematic } from '../orchestrator/design.js'
import { tempDir } from './helpers.js'

const hut = {
  palette: { '.': 'air', C: 'cobblestone', D: 'oak_door[facing=south,half=lower]', d: 'oak_door[facing=south,half=upper]', P: 'oak_planks' },
  layers: [['CCC', 'CCC', 'CCC'], ['CCC', 'C.C', 'CDC'], ['CCC', 'C.C', 'CdC'], ['PPP', 'PPP', 'PPP']],
}

test('a drawn hut: size, materials without the upper half of the door, and a schematic file', t => {
  const d = readDesign(hut)
  assert.equal(d.ok, true, JSON.stringify(d.errors))
  assert.deepEqual(d.size, [3, 4, 3])
  assert.deepEqual(d.extras, [{ item: 'oak_door', at: [1, 1, 2], facing: 'south' }])
  assert.deepEqual(d.materials, { cobblestone: 9 + 7 + 7, oak_door: 1, oak_planks: 9 })
  const file = path.join(tempDir(t), 'hut.schem')
  writeSchematic(file, d)
  const nbt = zlib.gunzipSync(readFileSync(file)).toString('latin1')
  for (const s of ['Schematic', 'Palette', 'BlockData', 'minecraft:cobblestone', 'minecraft:air']) assert.ok(nbt.includes(s), s)
  assert.ok(!nbt.includes('oak_door'), 'the door is placed by hand')
})

test('says what is wrong with a design', () => {
  const bad = readDesign({ palette: { C: 'cobblestone', X: 'rm -rf' }, layers: [['CC', 'C'], ['CZ', 'CC']] })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some(e => /X/.test(e)))
  const rows = readDesign({ palette: { C: 'cobblestone' }, layers: [['CC', 'C']] })
  assert.ok(rows.errors.some(e => /2 characters/.test(e)))
  assert.equal(readDesign({ palette: { C: 'stone' }, layers: Array(33).fill(['C']) }).ok, false)
})
