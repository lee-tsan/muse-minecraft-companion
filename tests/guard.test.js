import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Guard } from '../orchestrator/guard.js'
import { matchRule } from '../orchestrator/l0Rules.js'

const home = { name: '家', min: [0, 60, 0], max: [10, 80, 10], dim: 'overworld' }
const g = new Guard(() => [home])
const at = pos => ({ pos, dim: 'overworld' })

test('blocks changes inside and next to an area, and nothing else', () => {
  assert.equal(g.check('dig_block', { pos: [5, 64, 5] }, at([40, 64, 40])).err.err.code, 'PROTECTED_AREA')
  assert.equal(g.check('dig_block', { pos: [12, 64, 5] }, at([40, 64, 40])), null) // outside the box itself
  assert.equal(g.check('come', { player: 'P' }, at([5, 64, 5])), null)
  assert.equal(g.check('chest', {}, at([5, 64, 5])), null)
  assert.deepEqual(g.check('gather', { blocks: ['oak_log'] }, at([5, 64, 3])).leave, [5, 64, -10])
  assert.ok(g.check('goto', { pos: [5, 64, 5], dig: true }, at([40, 64, 40])).err)
  assert.equal(g.check('gather', {}, { pos: [5, 64, 5], dim: 'the_nether' }), null)
  assert.ok(g.tooClose(at([14, 64, 5])))
  // A table or a furnace is fine next to the house, only not inside
  assert.equal(g.check('craft', { item: 'stick' }, at([14, 64, 5])), null)
  assert.ok(g.check('craft', { item: 'stick' }, at([5, 64, 5])).leave)
  assert.equal(g.tooClose(at([14, 64, 5]), 'smelt'), null)
  // A body that keeps out of the boxes itself is only told where they are
  const g2 = new Guard(() => [home])
  g2.bodyAvoids = true
  assert.equal(g2.check('harvest', {}, at([5, 64, 5])), null)
  assert.equal(g2.tooClose(at([5, 64, 5]), 'gather'), null)
  assert.ok(g2.tooClose(at([5, 64, 5]), 'dig_block'))
  assert.deepEqual(g2.avoid('gather'), [{ min: home.min, max: home.max }])
  const e = g.check('dig_block', { pos: [5, 64, 5] }, at([40, 64, 40])).err.err.evidence
  assert.deepEqual([e.area, e.dist], ['家', 0])
  assert.deepEqual(g.where(home, [13, 64, 5]), { area: '家', pos: [13, 64, 5], dist: 3, away: [21, 64, 5], toward: '東' })
  assert.equal(g.tooClose(at([19.5, 64, 5])), null)
})

test('the phrases', () => {
  assert.deepEqual(matchRule('這裡是保護區'), { rule: 'protect', size: null })
  assert.deepEqual(matchRule('保護這裡 30 格'), { rule: 'protect', size: 30 })
  assert.equal(matchRule('取消這裡的保護區').rule, 'unprotect')
  assert.deepEqual(matchRule('保護區有哪些'), { rule: 'protected_list' })
  assert.deepEqual(matchRule('保護我'), { rule: 'guard' }) // the player, not a place
})
