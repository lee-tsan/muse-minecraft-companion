import assert from 'node:assert/strict'
import { readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { compactJob, validateResult } from '../orchestrator/l2Jobs.js'
import { Memory } from '../orchestrator/memory.js'
import { Secretary } from '../orchestrator/secretary.js'
import { tempDir } from './helpers.js'

const make = (dir, opts = {}) => new Memory({ dir, botId: 'dahye', worldId: 'w1', bodyPack: 'vanilla', ...opts })

test('survives a restart', t => {
  const dir = tempDir(t)
  const a = make(dir)
  a.setWaypoint('家', [1.7, 64, -2.2], 'overworld')
  a.updateChest({ pos: [1, 2, 3], items: { torch: 5 } })
  a.addFact({ text: 'A 不喜歡魚' })
  a.flush()
  const b = make(dir)
  assert.deepEqual(b.findWaypoint('家').pos, [1, 64, -3])
  assert.equal(b.stored('torch'), 5)
  assert.equal(b.facts.entries[0].text, 'A 不喜歡魚')
})

test('each world keeps its own places, facts are shared', t => {
  const dir = tempDir(t)
  const a = make(dir)
  a.setWaypoint('家', [1, 64, 1])
  a.flush()
  const b = make(dir, { worldId: 'w2' })
  assert.equal(b.findWaypoint('家'), null)
  b.setWaypoint('海邊', [9, 64, 9])
  b.flush()
  const c = make(dir)
  assert.deepEqual(Object.keys(c.world.waypoints), ['家'])
  assert.equal(c.world.worldId, 'w1')
})

test('a damaged file is set aside, not overwritten', t => {
  const dir = tempDir(t)
  writeFileSync(path.join(dir, 'memory.json'), '{"version": 3, "entr')
  const m = make(dir)
  assert.deepEqual(m.facts.entries, [])
  assert.ok(readdirSync(dir).some(f => f.startsWith('memory.json.corrupt-')))
})

test('keeps to its limits', t => {
  let now = 0
  const m = make(tempDir(t), { max: 3, now: () => ++now })
  for (let i = 0; i < 12; i++) {
    m.addChat('A', `${i}`)
    m.addResult(`${i}`)
  }
  assert.deepEqual([m.chat.length, m.results.length], [8, 3])
  for (let i = 0; i < 30; i++) assert.equal(m.setWaypoint(`p${i}`, [i, 0, 0]), true)
  assert.equal(m.setWaypoint('p30', [0, 0, 0]), false)
  assert.equal(m.setWaypoint('p3', [5, 5, 5]), true)
  m.addFact({ text: '重要', pinned: true })
  for (const t of ['一', '二', '三']) m.addFact({ text: t })
  assert.deepEqual(m.facts.entries.map(e => e.text), ['重要', '二', '三'])
})

test('old chest contents are marked', t => {
  let now = 0
  const m = make(tempDir(t), { now: () => now })
  m.updateChest({ pos: [0, 0, 0], items: { torch: 1 } })
  now = 8 * 24 * 3600 * 1000
  assert.equal(m.chests()[0].stale, true)
})

test('recalls what fits the sentence or the place', t => {
  const m = make(tempDir(t))
  m.addFact({ text: 'A 說：不要動農場的小麥' })
  m.addFact({ text: 'A 喜歡用火把把路照亮' })
  m.addFact({ text: '這裡有苦力怕洞', pos: [100, 40, 100] })
  assert.deepEqual(m.recall('去收小麥').map(e => e.text), ['A 說：不要動農場的小麥'])
  assert.deepEqual(m.recall('你好', [105, 40, 100]).map(e => e.text), ['這裡有苦力怕洞'])
  assert.deepEqual(m.recall('你好'), [])
})

test('a slow cleanup cannot undo what was learned meanwhile', t => {
  const m = make(tempDir(t))
  m.addFact({ text: '舊一' })
  m.addFact({ text: '舊二' })
  m.addFact({ text: '釘住', pinned: true })
  m.addFact({ text: '改過', key: 'k' })
  m.addChat('A', '聊天')
  const job = compactJob({ requestId: 'r', botId: 'dahye', worldId: 'w1', memory: m })
  const [one, two, pin, edited] = job.entries
  m.addFact({ text: '改成新的', key: 'k' })
  m.addFact({ text: '剛學到' })
  const result = { base_version: job.base_version, removeIds: [two.id, pin.id, edited.id], upsertEntries: [{ id: one.id, text: '一和二合併' }, { text: '新整理' }] }
  const r = validateResult(job, result, {})
  assert.equal(r.ok, true)
  assert.deepEqual(m.applyCompact(r.value), { removed: 1, upserted: 2, skipped: 2 })
  assert.deepEqual(m.facts.entries.map(e => e.text), ['一和二合併', '釘住', '改成新的', '剛學到', '新整理'])
  assert.deepEqual(m.digest.lines, [])
})

test('refuses cleanups that make no sense', t => {
  const m = make(tempDir(t))
  for (let i = 0; i < 10; i++) m.addFact({ text: `事實 ${i}` })
  const job = compactJob({ requestId: 'r', botId: 'dahye', worldId: 'w1', memory: m })
  const bad = r => assert.equal(validateResult(job, { base_version: job.base_version, removeIds: [], upsertEntries: [], ...r }, {}).ok, false)
  bad({ base_version: 1 })
  bad({ removeIds: ['nope'] })
  bad({ removeIds: job.entries.slice(0, 9).map(e => e.id) })
  bad({ upsertEntries: [{ text: '' }] })
  bad({ upsertEntries: 'x' })
})

test('the secretary answers from the books', async t => {
  let now = 0
  const memory = make(tempDir(t), { now: () => now })
  const state = { pos: [1.5, 64, 2], hp: 20, food: 18, day: true, inv: { iron_ingot: 12, stick: 3 } }
  const arbiter = { current: null, base: null, suspended: null, inDanger: false }
  const s = new Secretary({ memory, arbiter, now: () => now, bridge: { state: async () => state } })
  const ask = async text => s.answer(s.quick(text), { text })
  assert.equal(await ask('倉庫還剩多少鐵？'), '我身上有 鐵錠 12，倉庫的箱子我還沒看過')
  memory.updateChest({ pos: [1, 2, 3], items: { iron_ingot: 40, raw_iron: 7, torch: 2 } })
  now = 3 * 60000
  assert.equal(await ask('倉庫還剩多少鐵？'), '箱子裡有 鐵錠 40、粗鐵 7（3 分鐘前看的），我身上有 鐵錠 12')
  assert.equal(await ask('還有多少鑽石'), '沒有鑽石了，箱子裡和我身上都沒有')
  assert.equal(await ask('你在哪'), '我在 1, 64, 2')
  assert.equal(await ask('你現在在幹嘛'), '我沒在忙，你說')
  memory.setWaypoint('礦坑', [9, 9, 9])
  assert.equal(await ask('礦坑在哪'), '礦坑在 9, 9, 9')
  assert.equal(s.quick('你身上有幾個鐵錠？'), 'stock:iron_ingot')
  for (const text of ['你剩多少時間可以玩', '還有什麼要做', '海邊在哪']) assert.equal(s.quick(text), null, text)
})
