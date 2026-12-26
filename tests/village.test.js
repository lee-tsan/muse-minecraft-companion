// Asking adventurers to stay: beds, wool and wood first, then small gifts, then the question.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ActionError } from '../orchestrator/errors.js'
import { GiftBook, GiftRules } from '../orchestrator/gifts.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { runSkill } from '../orchestrator/skills/index.js'
import { bedNeeds, bedPlan, bedSpots, plainGifts } from '../orchestrator/village.js'

test('adventurers and beds, in words', () => {
  for (const s of ['邀請冒險者', '去邀請冒險者加入村子', '有冒險者就嘗試邀請他加入村子', '邀請那位冒險者留在村子']) assert.deepEqual(matchRule(s), { rule: 'invite' }, s)
  for (const [s, mode] of Object.entries({ '看到冒險者先問我': 'ask', '邀請冒險者前先問我': 'ask', '不要自動邀請冒險者': 'off', '自動邀請冒險者': 'auto', '看到冒險者就直接邀請': 'auto' })) assert.deepEqual(matchRule(s), { rule: 'invite_mode', mode }, s)
  for (const s of ['村子還缺幾張床', '村子的床夠不夠', '看看村子有幾張床']) assert.deepEqual(matchRule(s), { rule: 'village_beds', count: 0 }, s)
  assert.deepEqual(matchRule('村子補 2 張床'), { rule: 'village_beds', count: 2 })
  assert.deepEqual(matchRule('在村子擺床'), { rule: 'village_beds', count: 1 })
  for (const s of ['冒險者是什麼', '找一個村莊', '去床上睡覺', '回村子']) assert.doesNotMatch(String(matchRule(s)?.rule), /^(invite|village_beds)/, s)
})

test('what the beds cost: wool of one colour, and wood', () => {
  assert.deepEqual(bedNeeds(1, {}), { wool: 3, log: 1 })
  assert.deepEqual(bedNeeds(2, { white_wool: 2, red_wool: 2, oak_planks: 6 }), { wool: 4, log: 0 })
  assert.deepEqual(bedNeeds(2, { white_wool: 3 }, { blue_bed: 1, oak_log: 1 }), { wool: 0, log: 0 })
  assert.deepEqual(bedPlan(2, { white_wool: 3 }, { blue_bed: 1 }).beds, [{ item: 'blue_bed', count: 1, ready: true }, { item: 'white_bed', count: 1, ready: false }])
})

test('only plain things are given away, and her own food stays', () => {
  assert.deepEqual(plainGifts({ bread: 12, cooked_beef: 5, golden_apple: 9, diamond: 3, poppy: 2, wheat: 4, white_wool: 6, iron_sword: 1, cake: 1, 'mca:engagement_ring': 1, ender_pearl: 4, enchanted_golden_apple: 1 }), { bread: 4, poppy: 2, wheat: 4 })
})

const LEGEND = { '#': 'stone', '.': 'air', D: 'oak_door[facing=north]', T: 'crafting_table', c: 'chest[facing=south,type=single]' }
/** A house with its floor at 63 and its roof at 67. */
function house(plan, open = false) {
  const w = plan[0].length, l = plan.length, put = new Map()
  const at = ([x, y, z]) => put.get([x, y, z].join()) ?? (y < 64 ? 'stone' : x < 0 || z < 0 || x >= w || z >= l || y > 67 ? 'air' : y === 67 ? (open ? 'air' : 'stone')
    : plan[z][x] === '#' || y === 64 || (plan[z][x] === 'D' && y === 65) ? LEGEND[plan[z][x]] : 'air')
  const look = path => {
    const q = new URL(path, 'http://x').searchParams, [from, to] = ['from', 'to'].map(k => q.get(k).split(',').map(Number)), size = to.map((v, i) => v - from[i] + 1), palette = [], data = []
    for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) for (let x = from[0]; x <= to[0]; x++) {
      const n = at([x, y, z])
      if (!palette.includes(n)) palette.push(n)
      data.push(palette.indexOf(n))
    }
    return { ok: true, from, size, palette, data }
  }
  const box = { min: [0, 64, 0], max: [w - 1, 67, l - 1] }
  return { at, put, look, box, blocks: () => look(`/blocks?from=-1,63,-1&to=${w},68,${l}`) }
}
const HOME = ['########', '#..c...#', '#......#', '#T.....#', '#......#', '###D####']
const TOWARD = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] }

test('beds go against a wall, never in front of the door, the table or a chest', () => {
  const h = house(HOME), spots = bedSpots(h.blocks(), h.box, 9)
  assert.ok(spots.length >= 2, `${spots.length}`)
  const used = new Set()
  for (const { pos: [x, y, z], facing } of spots) {
    const [dx, dz] = TOWARD[facing]
    for (const p of [[x, y, z], [x + dx, y, z + dz]]) {
      assert.equal(h.at(p), 'air')
      assert.ok(!used.has(p.join()), 'two beds in one place')
      used.add(p.join())
    }
    assert.equal(h.at([x + 2 * dx, y, z + 2 * dz]), 'stone')
  }
  for (const p of ['3,64,4', '3,64,2', '2,64,3', '1,64,2', '1,64,4']) assert.ok(!used.has(p), p)
  assert.deepEqual(bedSpots(house(HOME, true).blocks(), h.box, 9), [], 'no roof')
  const tiny = house(['###', '#.#', '#.#', '###'])
  assert.deepEqual(bedSpots(tiny.blocks(), tiny.box, 1), [])
})

/** One adventurer in a village with that house. */
function world({ inv = {}, population = 4, maxPopulation = 5, answer = 'success', sheep = 9, hearts = 0, plan = HOME, rules = true, first = [] } = {}) {
  const h = house(plan)
  const w = { inv: { ...inv }, pos: [4, 64, 2], said: [], log: [], h }
  const v = w.v = { id: 'a1', name: 'Ayla', profession: 'adventurer', personality: 'odd', age: 'adult', hearts, pos: [5, 64, 3] }
  w.village = { population, maxPopulation, buildings: [{ type: 'inn', from: [40, 64, 40], to: [50, 68, 50] }, { type: 'house', from: h.box.min, to: h.box.max }] }
  w.villagers = [v]
  const add = (id, n) => { w.inv[id] = (w.inv[id] ?? 0) + n; assert.ok(w.inv[id] >= 0, `${id} below 0`) }
  const refuse = code => { throw new ActionError({ code, action: 'ask_player', evidence: {} }) }
  const memory = w.memory = { world: {}, chests: () => [], chestAt: () => null, save() {} }
  const types = { types: [{ name: 'food', items: { 'minecraft:bread': 30, 'minecraft:poppy': 24 }, conditions: [], fail: 0 }], tags: {} }
  w.c = {
    progress: {}, memory, gifts: rules ? new GiftBook({ rules: new GiftRules(types), memory }) : null, workCheckMs: 2, pickUpMs: 1, saveProgress() {}, tell: s => w.said.push(s), budget: () => undefined, findVillager: async () => null,
    ctx: { check() {}, bridge: { protocol: 7, villagers: async () => ({ mca: true, villagers: w.villagers.map(x => ({ ...x })) }), look: async p => (p === '/village' ? { ok: true, village: w.village && { ...w.village } } : h.look(p)) } },
    state: async () => ({ pos: w.pos, dim: 'overworld', inv: { ...w.inv } }),
    async act(cmd, a) {
      w.log.push(cmd)
      switch (cmd) {
        case 'goto': w.pos = a.pos; return { evidence: {} }
        case 'gather': add('oak_log', a.count); return { evidence: {}, delta: {} }
        case 'shear': {
          if (!w.inv.shears) refuse('MISSING_TOOL')
          assert.equal(a.range, 32)
          if (sheep <= 0) refuse('NO_TARGET')
          const n = Math.min(sheep, a.count)
          sheep -= n
          add('white_wool', n)
          return { evidence: { sheared: n } }
        }
        case 'craft': {
          const need = { oak_planks: [4, { oak_log: 1 }], crafting_table: [1, { oak_planks: 4 }], white_bed: [1, { white_wool: 3, oak_planks: 3 }] }[a.item], n = Math.ceil(a.count / need[0])
          for (const [id, k] of Object.entries(need[1])) add(id, -k * n)
          add(a.item, n * need[0])
          return { evidence: {} }
        }
        case 'place_block':
          add(a.item, -1)
          assert.ok(a.state.facing)
          h.put.set(a.pos.join(), a.item)
          h.put.set([a.pos[0] + TOWARD[a.state.facing][0], a.pos[1], a.pos[2] + TOWARD[a.state.facing][1]].join(), a.item)
          w.village.maxPopulation++
          return { evidence: {} }
        case 'villager_gift':
          add(a.item, -a.count)
          v.hearts += 9
          return { evidence: { given: 1, villager: { ...v } } }
        case 'villager_talk': if (first.length) return { evidence: { villager: { ...v }, dialogue: first[0] } }
          return { evidence: { villager: { ...v }, dialogue: { question: 'main', answers: [{ id: 'chat' }, { id: 'stay' }] } } }
        case 'villager_answer':
          if (first.length) {
            assert.deepEqual([first[0].question, a.answer], ['greet', 'short'])
            first.shift()
            return { evidence: { villager: { ...v }, dialogue: first[0] ?? null } }
          }
          assert.equal(a.answer, 'stay')
          w.heartsWhenAsked = v.hearts
          assert.ok(w.village.population < w.village.maxPopulation, 'asked without a free bed')
          if (answer === 'success') v.profession = 'none'
          if (answer === 'cut') { v.profession = 'none'; throw new Error('stopped') }
          return { evidence: { dialogue: { question: `stay.${answer}`, answers: [] } } }
        default: throw new Error(cmd)
      }
    },
  }
  return w
}
const invite = w => runSkill(w.c, { cmd: 'invite_adventurer', args: {} })
const code = p => p.then(() => 'done', e => e.err?.code ?? e.message)

test('with a free bed: gifts first, then the question', async () => {
  const w = world({ inv: { bread: 12, poppy: 3 } })
  const r = await invite(w)
  assert.deepEqual([r.name, r.beds, w.v.profession], ['Ayla', 0, 'none'])
  assert.ok(r.gifts >= 2 && w.heartsWhenAsked === 9 * r.gifts, JSON.stringify(r))
  assert.ok(w.inv.bread >= 8)
  assert.equal(w.log.at(-1), 'villager_answer')
})

test('without a bed she says what is missing, shears, chops, puts it up and only then asks', async () => {
  const w = world({ inv: { shears: 1 }, population: 5 })
  const r = await invite(w)
  assert.deepEqual([r.beds, w.village.maxPopulation], [1, 6])
  assert.match(w.said.join(), /補 1 張床，還缺 3 個羊毛、1 個原木/)
  assert.ok(w.log.indexOf('shear') < w.log.indexOf('place_block') && w.log.indexOf('place_block') < w.log.indexOf('villager_answer'))
  assert.ok(!w.log.includes('attack'))
})

test('a village with more people than beds gets as many as it takes', async () => {
  const w = world({ inv: { white_wool: 9, oak_planks: 20, crafting_table: 1 }, population: 6 })
  assert.equal((await invite(w)).beds, 2)
})

test('what goes wrong is told, and nobody is asked for nothing', async () => {
  const noSheep = world({ inv: { shears: 1 }, population: 5, sheep: 0 })
  assert.equal(await code(invite(noSheep)), 'NO_WOOL')
  const noRoom = world({ population: 5, plan: ['###', '#.#', '###'] })
  assert.equal(await code(invite(noRoom)), 'NO_BED_ROOM')
  const nobody = world()
  nobody.villagers = []
  assert.equal(await code(invite(nobody)), 'NO_ADVENTURER')
  assert.ok(nobody.log.includes('goto'), 'she looked in the inn')
  const nowhere = world()
  nowhere.village = null
  assert.equal(await code(invite(nowhere)), 'NO_VILLAGE')
  for (const w of [noSheep, noRoom, nobody, nowhere]) assert.ok(!w.log.includes('villager_answer'))
})

test('a no is final: the same one is not asked again', async () => {
  const w = world({ answer: 'fail', rules: false })
  assert.equal(await code(invite(w)), 'ADVENTURER_NO')
  w.c.progress = {}
  assert.equal(await code(invite(w)), 'NO_ADVENTURER')
  assert.equal(w.log.filter(x => x === 'villager_answer').length, 1)
})

test('cut off right after the question she sees that it worked', async () => {
  const w = world({ answer: 'cut' })
  assert.equal(await code(invite(w)), 'stopped')
  assert.equal((await invite(w)).name, 'Ayla')
  assert.equal(w.log.filter(x => x === 'villager_answer').length, 1)
})

const GREET = { question: 'greet', answers: [{ id: 'short' }, { id: 'kind' }, { id: 'shake_hand' }] }
test('a hello is answered before the question', async () => {
  for (const n of [1, 2]) {
    const w = world({ first: Array(n).fill(GREET) })
    assert.equal(await code(invite(w)), 'done')
    assert.equal(w.v.profession, 'none')
  }
})

test('never got to ask: she says so, answers nothing she does not know, and may ask again', async () => {
  const w = world({ first: [{ question: 'marry_me', answers: [{ id: 'yes' }, { id: 'short' }] }] })
  assert.equal(await code(invite(w)), 'ADVENTURER_BUSY')
  assert.ok(!w.log.includes('villager_answer'))
  assert.equal(w.memory.world.adventurers.a1.asked, undefined)
})
