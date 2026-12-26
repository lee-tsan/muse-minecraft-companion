import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { GiftBook, GiftRules, added, adviceText, giftQuestion, heartsFor, loadGiftTypes, uuidOf } from '../orchestrator/gifts.js'

// A few gift types written like MCA's own files
const TYPES = {
  types: [
    { name: 'rich_ores', fail: 0, items: { 'minecraft:iron_ingot': 15, 'minecraft:gold_ingot': 25 }, conditions: [{ personality: 'Greedy', satisfaction_boost: 15 }] },
    { name: 'hoes', fail: 0, items: { 'minecraft:iron_hoe': 20 }, conditions: [{ profession: 'minecraft:farmer', satisfaction_boost: 20 }] },
    { name: 'flowers', fail: 0, items: { '#minecraft:flowers': 5 }, conditions: [{ age_group: 'child', satisfaction_boost: 10 }] },
    { name: 'confectionaries', fail: 0, items: { 'minecraft:cake': 20 }, conditions: [] },
    { name: 'gluten', fail: 0, items: { '#mca:gluten': 1 }, conditions: [{ trait: 'coeliac_disease', satisfaction_boost: -30 }] },
  ],
  tags: { 'mca:gluten': ['minecraft:cake', 'minecraft:bread'] },
}
const rules = new GiftRules(TYPES)

test('a gift is scored as MCA does: base, boosts that apply, and a type that makes it fail wins', () => {
  assert.equal(rules.score('iron_ingot', { personality: 'crabby' }).score, 15)
  assert.equal(rules.score('iron_ingot', { personality: 'greedy' }).score, 30)
  assert.equal(rules.score('iron_hoe', { profession: 'farmer' }).score, 40)
  assert.equal(rules.score('poppy', { age: 'child' }).score, 15)
  assert.equal(rules.score('poppy', { age: 'adult' }).score, 5)
  assert.equal(rules.score('cake', { traits: [] }).score, 20)
  assert.equal(rules.score('cake', { traits: ['coeliac_disease'] }).fail, true)
  assert.equal(rules.score('dirt', {}), null)
})

test('hearts: about a third of the score, and much less for an item given lately', () => {
  assert.equal(heartsFor(25), 8) // seen in the game: gold ingot +8
  assert.equal(heartsFor(5), 1) // poppy +1, iron ingot +4
  assert.ok(heartsFor(15, 1) < heartsFor(15))
  assert.equal(heartsFor(15, 3), 0)
})

test('uuids, queues and the question', () => {
  assert.equal(uuidOf('[I; 305419896, -1698898192, 1122867, -16777216]'), '12345678-9abc-def0-0011-2233ff000000')
  assert.deepEqual(added(['a', 'b'], ['a', 'b', 'c']), ['c'])
  assert.deepEqual(added(['a', 'b', 'c'], ['b', 'c', 'd', 'e']), ['d', 'e'])
  assert.deepEqual(added([], ['x']), ['x'])
  assert.deepEqual(added(['a'], ['a']), [])
  for (const s of ['送禮建議', '該送誰什麼', '我該送什麼給村民', '好感多少', '村民好感', '要怎麼拉好感', '好感度'].map(s => s.replace(/\s/g, ''))) assert.ok(giftQuestion(s), s)
  for (const s of ['給我一顆蛋糕', '好', '送他回家', '要送什麼給你']) assert.ok(!giftQuestion(s), s)
})

const PU = '12345678-9abc-def0-0011-2233ff000000'
function fakeServer(world) {
  return async cmds => cmds.map(c => {
    if (/^data get entity Player1 UUID$/.test(c)) return 'Player1 has the following entity data: [I; 305419896, -1698898192, 1122867, -16777216]'
    const inv = /^data get entity Player1 Inventory\[(\d+)\]\.(id|count)$/.exec(c)
    if (inv) {
      const slot = world.inv[Number(inv[1])]
      return slot ? `Player1 has the following entity data: ${inv[2] === 'id' ? `"minecraft:${slot[0]}"` : slot[1]}` : 'Found no elements matching Inventory'
    }
    const m = /^data get entity (\S+) (.+)$/.exec(c)
    const v = world.villagers[m[1]]
    if (!v) return 'No entity was found'
    if (m[2] === `Memories."${PU}".hearts`) return v.hearts === undefined ? 'Found no elements matching' : `${v.name} has the following entity data: ${v.hearts}`
    if (m[2] === 'GiftSaturationQueue') return `${v.name} has the following entity data: [${v.queue.map(q => `"minecraft:${q}"`).join(', ')}]`
    if (m[2] === 'HomeVillage') return `${v.name} has the following entity data: ${v.home}`
    if (m[2] === 'Traits') return `${v.name} has the following entity data: {${(v.traits ?? []).map(t => `${t}: 1b`).join(', ')}}`
    return 'Found no elements'
  })
}

test('the book reads hearts and gifts, and notes what the player gave since last time', async () => {
  const A = '11111111-2222-3333-4444-555555555555', B = '66666666-7777-8888-9999-000000000000'
  const world = {
    inv: [['iron_ingot', 3], ['dirt', 64], ['poppy', 2]],
    villagers: { [A]: { name: 'Ilse', hearts: 12, queue: ['poppy'], home: 4 }, [B]: { name: 'Roland', hearts: -5, queue: [], home: 4, traits: ['coeliac_disease'] } },
  }
  const memory = { world: {}, save() {} }
  let t = 1000
  const book = new GiftBook({ rules, ask: fakeServer(world), memory, now: () => t })
  const seen = [{ id: A, name: 'Ilse', profession: 'farmer', age: 'adult', text: { profession: '農夫' } }, { id: B, name: 'Roland', profession: 'none', age: 'adult' }]
  const rows = await book.read('Player1', seen)
  assert.deepEqual(rows.map(r => [r.name, r.hearts, r.home]), [['Ilse', 12, 4], ['Roland', -5, 4]])
  assert.deepEqual(rows[1].traits, ['coeliac_disease'])
  const have = await book.inventory('Player1')
  assert.deepEqual(have, { iron_ingot: 3, dirt: 64, poppy: 2 })
  assert.deepEqual(book.best(rows[0], have).map(g => g.item), ['iron_ingot']) // she got a poppy lately: another is worth nothing
  assert.equal(book.best(rows[0], null)[0].item, 'iron_hoe') // a farmer likes a hoe best
  // The player gives Ilse an iron ingot
  world.villagers[A].queue.push('iron_ingot')
  world.villagers[A].hearts = 17
  t = 2000
  await book.read('Player1', seen)
  assert.deepEqual(book.log(A), [{ at: 2000, by: 'Player1', item: 'iron_ingot', delta: 5 }])
  const text = adviceText(await book.read('Player1', seen), r => book.best(r, have, 1), i => i)
  assert.match(text, /2 位居民（當首都要 15 位），你的好感合計 17／2500/)
  assert.match(text, /Ilse（農夫）現在 17，送/)
})

test('the real gift files of MCA are read from its jar', { skip: !existsSync('bridge-mod/run/mods/mca-neoforge-7.7.36-beta.3+1.21.1.jar') }, () => {
  const r = new GiftRules(loadGiftTypes(['bridge-mod/run/mods/mca-neoforge-7.7.36-beta.3+1.21.1.jar']))
  assert.ok(r.types.length > 40)
  assert.equal(r.score('gold_ingot', { personality: 'introverted' }).score, 25)
  assert.equal(r.score('iron_hoe', { profession: 'farmer' }).score, 40)
  assert.equal(r.score('poppy', { age: 'adult' }).score, 5)
  assert.equal(r.score('dirt', {}), null)
  assert.equal(r.score('netherite_hoe', {}).score, 100000) // MCA's easter egg, left out of advice
  const book = new GiftBook({ rules: r, ask: async () => [], memory: { world: {}, save() {} } })
  assert.ok(!book.best({ profession: 'farmer', queue: [] }, null, 50).some(g => g.item === 'netherite_hoe'))
})
