// The store room: marking it, sorting it by kind, and carrying other chests over there.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities } from '../orchestrator/capabilities/index.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { Memory } from '../orchestrator/memory.js'
import { assign, chestsIn, kindOf, slotsOf, stackOf, storeBox } from '../orchestrator/storage.js'
import { reportCall } from '../orchestrator/skills/index.js'
import { Tracer } from '../orchestrator/tracer.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until } from './helpers.js'

async function setup(t, protocol = 7) {
  const body = await new FakeBody({ protocol, stepMs: 1 }).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20], reconnectMs: [10, 50], checkMs: 100 })
  const caps = loadCapabilities('vanilla')
  const llm = { chatJson: async () => ({ data: { route: 'chat', ack: '嗯嗯', calls: [] }, ms: 0 }) }
  const traces = []
  const tracer = new Tracer(null)
  tracer.log = (id, stage, data) => traces.push({ stage, ...data })
  const memory = new Memory({ dir: tempDir(t), botId: 'dahye', worldId: 'w', bodyPack: 'vanilla' })
  const arbiter = new Arbiter({ bridge, baseRetryMs: 10 })
  const mailbox = new L2Mailbox({ token: 'mailbox-token-for-tests', validate: () => ({ ok: true }) })
  const brain = new Brain({ cfg: { wakeNames: ['多慧'], botId: 'dahye', worldId: 'w', owner: 'Player1' }, bridge, arbiter, memory, desk: new FrontDesk({ llm, caps: caps.l1 }), mailbox, caps, tracer, retryDelayMs: 5 })
  t.after(async () => {
    memory.flush()
    bridge.stop()
    await mailbox.close()
    await body.close()
    assert.deepEqual(traces.filter(x => x.stage === 'bug').map(x => x.error), [])
  })
  body.world.bagSlots = 36
  body.world.blocks = p => {
    const c = body.world.chests[p.join()]
    return c ? `${c.name}[facing=north,type=single]` : p[1] < 64 ? 'stone' : 'air'
  }
  bridge.start()
  await until(() => !arbiter.offline && bridge.protocol === protocol)
  const heard = re => until(() => body.said.find(s => re.test(s)), 8000, `someone to say ${re}; said: ${body.said.join(' | ')}`)
  const chest = (pos, items) => body.addChest(pos, items, { slots: 27 })
  const total = () => {
    const all = { ...body.world.inv }
    for (const c of Object.values(body.world.chests)) for (const [id, n] of Object.entries(c.items)) all[id] = (all[id] ?? 0) + n
    return Object.fromEntries(Object.entries(all).filter(([, n]) => n).sort())
  }
  /** The store room is around 100, 64, 100 and the player stands at 0, 64, 0 */
  const mark = () => memory.setDepot({ min: [92, 61, 92], max: [108, 69, 108], pos: [100, 64, 100], dim: 'overworld' })
  body.world.players.Player1 = [0, 64, 0]
  return { body, memory, heard, chest, total, mark }
}

test('the store room in words', () => {
  for (const s of ['這裡是倉庫', '把這裡標記成倉庫', '記住這裡是倉庫', '這裡就是我們的倉庫了', '這個房間當作倉庫', '把這裡設為倉庫', '標記這裡為倉庫']) assert.deepEqual(matchRule(s), { rule: 'store_mark', size: null }, s)
  assert.deepEqual(matchRule('這裡是倉庫 8 格'), { rule: 'store_mark', size: 8 })
  for (const s of ['取消倉庫標記', '這裡不是倉庫了']) assert.deepEqual(matchRule(s), { rule: 'store_forget' }, s)
  for (const s of ['整理分類一下倉庫', '整理倉庫', '把倉庫整理一下', '倉庫分類好', '去整理倉庫的箱子', '把倉庫裡的東西分類一下']) assert.deepEqual(matchRule(s), { rule: 'store_sort' }, s)
  for (const s of ['把這些箱子的物品移動到倉庫分類好', '把這些箱子裡的東西都搬到倉庫', '這幾個箱子的東西放到倉庫', '把旁邊的箱子搬去倉庫整理好']) assert.deepEqual(matchRule(s), { rule: 'store_move', one: false }, s)
  assert.deepEqual(matchRule('把這個箱子的東西搬到倉庫'), { rule: 'store_move', one: true })
  // Not about these
  for (const s of ['倉庫還有多少鐵', '去倉庫拿 10 個火把', '這裡是哪裡', '把箱子放在倉庫旁邊', '把這些東西放到倉庫']) assert.doesNotMatch(String(matchRule(s, { waypoints: ['倉庫'] })?.rule), /^store_/, s)
  assert.deepEqual(matchRule('把這些箱子整理好'), { rule: 'sort' })
})

test('what belongs together', () => {
  const kinds = { iron_ingot: 'ore', raw_gold: 'ore', diamond_block: 'ore', cooked_beef: 'food', carrot: 'food', wheat_seeds: 'farm', oak_log: 'wood', oak_planks: 'wood', oak_door: 'wood', cobblestone: 'stone', stone_bricks: 'stone', sandstone: 'stone', redstone: 'redstone', stone_button: 'redstone', iron_pickaxe: 'gear', stone_sword: 'gear', bone: 'drops', ender_pearl: 'drops', white_wool: 'deco', red_bed: 'deco', potion: 'magic', 'mca:rose_gold_ore': 'other', heart_of_the_sea: 'other' }
  for (const [id, kind] of Object.entries(kinds)) assert.equal(kindOf(id), kind, id)
  assert.deepEqual(['iron_sword', 'ender_pearl', 'dirt', 'white_bed', 'water_bucket', 'bucket'].map(stackOf), [1, 16, 64, 1, 1, 16])
})

test('each kind gets chests of its own, and a second look changes nothing', () => {
  const ids = ['iron_ingot', 'coal', 'cobblestone', 'dirt', 'oak_log', 'oak_planks', 'bread', 'bone', 'white_wool', 'redstone', 'wheat', 'iron_sword', 'potion', 'string', 'glass']
  let seed = 7, moves = 0
  const rnd = n => (seed = (seed * 48271) % 2147483647) % n
  for (let run = 0; run < 300; run++) {
    const chests = Array.from({ length: 1 + rnd(12) }, () => {
      const items = {}
      for (let i = rnd(9); i > 0; i--) {
        const id = ids[rnd(ids.length)]
        const more = { ...items, [id]: (items[id] ?? 0) + 1 + rnd(stackOf(id) === 1 ? 3 : 300) }
        if (slotsOf(more) <= 27) Object.assign(items, more)
      }
      return { slots: 27, items }
    })
    const plan = assign(chests)
    const total = {}
    for (const c of chests) for (const [id, n] of Object.entries(c.items)) total[id] = (total[id] ?? 0) + n
    assert.equal(plan.short, 0, `run ${run}: everything fitted before, so it fits after`)
    const load = chests.map(() => 0), sorted = chests.map(() => ({ slots: 27, items: {} }))
    for (const [id, n] of Object.entries(total)) {
      let left = Math.ceil(n / stackOf(id))
      assert.ok(plan.homes.get(id).length, id)
      for (const h of plan.homes.get(id)) {
        const k = Math.min(left, 27 - load[h])
        load[h] += k
        if (k) sorted[h].items[id] = Math.min(n, k * stackOf(id))
        left -= k
      }
      assert.equal(left, 0, `run ${run}: ${id} has room`)
    }
    const again = assign(sorted)
    again.homes.forEach((list, id) => sorted.forEach((c, i) => c.items[id] && !list.includes(i) && moves++))
    // A chest for each kind when there are enough
    const kinds = new Set(Object.keys(total).map(kindOf))
    if (chests.length >= 3 * kinds.size) assert.ok(plan.kinds.every(k => k.length <= 1), `run ${run}: ${JSON.stringify(plan.kinds)}`)
  }
  assert.equal(moves, 0)
  assert.ok(assign([{ slots: 27, items: { dirt: 27 * 64 } }], { bread: 64 }).short > 0)
})

test('large chests count once, whichever half is seen', async () => {
  const at = { '0,64,0': 'chest[facing=north,type=left]', '1,64,0': 'chest[facing=north,type=right]', '4,64,0': 'barrel[facing=up,open=false]', '6,64,2': 'chest[facing=east,type=left]', '3,64,3': 'ender_chest[facing=north]' }
  const look = async path => {
    const [lo, hi] = path.match(/from=([^&]+)&to=([^&]+)/).slice(1).map(s => s.split(',').map(Number))
    const size = hi.map((v, i) => v - lo[i] + 1), palette = [], data = []
    for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) for (let x = lo[0]; x <= hi[0]; x++) {
      const b = at[[x, y, z].join()] ?? (x === 7 ? 'unloaded' : 'air')
      if (!palette.includes(b)) palette.push(b)
      data.push(palette.indexOf(b))
    }
    return { ok: true, from: lo, size, palette, data }
  }
  const r = await chestsIn({ look }, { min: [0, 64, 0], max: [7, 64, 3] })
  assert.deepEqual(r.chests.map(c => [c.pos.join(), c.slots]), [['0,64,0', 54], ['4,64,0', 27], ['6,64,2', 54]])
  assert.equal(r.unloaded, 4)
})

test('the box of the store room: the building, or the room around the player', () => {
  assert.deepEqual(storeBox([5, 64, 5], null, [[0, 63, 0], [10, 68, 10]]), { min: [0, 63, 0], max: [10, 68, 10] })
  assert.deepEqual(storeBox([5, 64, 5], null, [[5, 64, 7], [9, 64, 7]]).min, [-3, 61, -3]) // only a row of chests
  assert.deepEqual(storeBox([5, 64, 5], 4, [[0, 63, 0], [10, 68, 10]]).max, [9, 69, 9])
})

test('marking it, asking for it, and taking the mark off again', async t => {
  const { body, memory, heard, chest } = await setup(t)
  chest([2, 64, 0], {})
  chest([-2, 64, 3], {})
  body.chat('Player1', '多慧，把這些箱子搬到倉庫')
  await heard(/還不知道倉庫在哪/)
  body.chat('Player1', '多慧，這裡是倉庫')
  await heard(/^好，記住倉庫了，範圍是 -8, -8 到 8, 8，裡面有 2 個箱子/)
  assert.deepEqual([memory.depot.pos, memory.findWaypoint('倉庫').pos], [[0, 64, 0], [0, 64, 0]])
  body.chat('Player1', '多慧，把這些箱子搬到倉庫')
  await heard(/本來就在倉庫裡/)
  body.chat('Player1', '多慧，取消倉庫標記')
  await heard(/標記取消了/)
  assert.equal(memory.depot, null)
  assert.equal(body.started.length, 0)
})

test('sorting: every kind in one place, nothing lost, her own things stay with her', async t => {
  const { body, memory, heard, chest, total, mark } = await setup(t)
  mark()
  chest([100, 64, 95], { cobblestone: 640, iron_ingot: 30, bread: 12, iron_sword: 1 })
  chest([102, 64, 95], { cobblestone: 64, iron_ingot: 90, oak_log: 20, torch: 40 })
  chest([104, 64, 95], { bread: 40, coal: 64, oak_log: 100, red_shulker_box: 1 })
  chest([106, 64, 95], { dirt: 300, bone: 5 })
  chest([108, 64, 95], {})
  chest([100, 64, 97], {})
  chest([102, 64, 97], {})
  body.world.inv = { torch: 10, iron_sword: 1, bread: 3 }
  const before = total()
  body.chat('Player1', '多慧，整理分類一下倉庫')
  await heard(/^倉庫整理好了，7 個箱子之間搬了 \d+ 個東西。.*鐵劍我沒動/)
  assert.deepEqual(total(), before)
  assert.deepEqual(body.world.inv, { torch: 10, iron_sword: 1, bread: 3 })
  const chests = [...new Set(Object.values(body.world.chests))]
  for (const id of ['cobblestone', 'iron_ingot', 'bread', 'oak_log', 'torch', 'dirt', 'coal']) assert.equal(chests.filter(c => c.items[id]).length, 1, id)
  const where = id => chests.find(c => c.items[id])
  assert.equal(where('coal'), where('iron_ingot'))
  assert.equal(where('dirt'), where('cobblestone'))
  assert.notEqual(where('bread'), where('oak_log'))
  assert.ok(memory.chests().length >= 7)
  body.said.length = 0
  const n = body.started.filter(a => a.cmd === 'store').length
  body.chat('Player1', '多慧，整理倉庫')
  await heard(/^倉庫本來就分類好了/)
  assert.equal(body.started.filter(a => a.cmd === 'store').length, n)
})

test('sorting chests that are nearly full', async t => {
  const { body, heard, chest, total, mark } = await setup(t)
  mark()
  const full = (a, b) => ({ [a]: 13 * 64, [b]: 13 * 64 })
  chest([100, 64, 95], full('cobblestone', 'oak_log'))
  chest([102, 64, 95], full('oak_log', 'iron_ingot'))
  chest([104, 64, 95], full('iron_ingot', 'cobblestone'))
  const before = total()
  body.chat('Player1', '多慧，整理倉庫')
  await heard(/^倉庫整理好了/)
  assert.deepEqual(total(), before)
  assert.deepEqual(body.world.inv, {})
  for (const c of Object.values(body.world.chests)) assert.equal(Object.keys(c.items).length, 1, JSON.stringify(c.items))
})

test('moving: she names the chests first, and goes only after a yes', async t => {
  const { body, heard, chest, total, mark } = await setup(t)
  mark()
  chest([2, 64, 0], { iron_ingot: 70, bread: 5 })
  chest([-2, 64, 3], Object.fromEntries(['cobblestone', 'dirt', 'oak_log'].map(id => [id, 9 * 64])))
  chest([0, 64, 5], Object.fromEntries(['andesite', 'diorite', 'granite'].map(id => [id, 8 * 64])))
  chest([20, 64, 0], { diamond: 3 }) // too far to be meant
  for (const x of [98, 100, 102, 104]) chest([x, 64, 95], x === 98 ? { gold_ingot: 5 } : {})
  body.world.inv = { bread: 2 }
  const before = total()
  body.chat('Player1', '多慧，把這些箱子的物品移動到倉庫分類好')
  await heard(/^你說的是這 3 個箱子嗎？2, 64, 0；-2, 64, 3；0, 64, 5。/)
  assert.equal(body.started.length, 0)
  body.chat('Player1', '不要')
  await heard(/^好，不搬/)
  body.said.length = 0
  body.chat('Player1', '多慧，把這些箱子的物品移動到倉庫分類好')
  await heard(/^你說的是這 3 個箱子嗎/)
  body.chat('Player1', '好')
  await heard(/^搬好了，\d+ 個東西放進倉庫了/)
  assert.deepEqual(total(), before)
  assert.deepEqual(body.world.inv, { bread: 2 })
  for (const p of ['2,64,0', '-2,64,3', '0,64,5']) assert.deepEqual(body.world.chests[p].items, {}, p)
  assert.deepEqual(body.world.chests['20,64,0'].items, { diamond: 3 })
  assert.deepEqual(body.world.chests['98,64,95'].items, { gold_ingot: 5, iron_ingot: 70 })
})

for (const stop of [false, true]) test(`moving into an untidy store room: what was there is sorted as well${stop ? ', also after a stop' : ''}`, async t => {
  const { body, heard, chest, total, mark } = await setup(t)
  mark()
  chest([2, 64, 0], { raw_iron: 20, bread: 5 })
  chest([98, 64, 95], { diamond: 3, oak_log: 40, bread: 9 })
  chest([100, 64, 95], { gold_ingot: 12, bread: 30, cobblestone: 64 })
  chest([102, 64, 95], { coal: 50, oak_log: 10 })
  chest([104, 64, 95], { cobblestone: 128, iron_ingot: 5 })
  const before = total()
  if (stop) body.stepMs = 15
  body.chat('Player1', '多慧，把這些箱子搬到倉庫')
  await heard(/^你說的是/)
  body.chat('Player1', '好')
  if (stop) {
    // Her bag holds logs only while she sorts what was in the store room
    await until(() => body.world.inv.oak_log)
    body.chat('Player1', '停')
    await heard(/停下來了/)
    body.chat('Player1', '多慧，繼續')
  }
  const said = await heard(/^搬好了，25 個東西放進倉庫了，倉庫裡原本的也一起分類好了/)
  assert.deepEqual(total(), before)
  assert.deepEqual(body.world.inv, {})
  const chests = Object.entries(body.world.chests)
  const where = id => {
    const at = chests.filter(([, c]) => c.items[id]).map(([k]) => k)
    assert.equal(at.length, 1, id)
    return at[0]
  }
  for (const id of ['diamond', 'gold_ingot', 'coal', 'iron_ingot']) assert.equal(where(id), where('raw_iron'), id)
  assert.match(said, new RegExp(`礦物[^；]*在 ${where('coal').replaceAll(',', ', ')}`))
  assert.notEqual(where('bread'), where('oak_log'))
})

test('moving one chest: the one the player looks at', async t => {
  const { body, heard, chest, mark } = await setup(t)
  mark()
  chest([2, 64, 0], { bread: 5 })
  chest([4, 64, 0], { coal: 5 })
  chest([100, 64, 95], {})
  body.chat('Player1', '多慧，把這個箱子搬到倉庫', { lookBlock: null })
  await heard(/^你要搬哪一個？/)
  body.chat('Player1', '多慧，把這個箱子搬到倉庫', { lookBlock: { name: 'chest', pos: [4, 64, 0] } })
  await heard(/^你說的是這 1 個箱子嗎？4, 64, 0。/)
  body.chat('Player1', '好')
  await heard(/^搬好了，5 個/)
  assert.deepEqual([body.world.chests['2,64,0'].items, body.world.chests['100,64,95'].items], [{ bread: 5 }, { coal: 5 }])
})

test('a full store room: the rest goes back, and she says that chests are missing', async t => {
  const { body, heard, chest, total, mark } = await setup(t)
  mark()
  chest([2, 64, 0], { dirt: 10 * 64, bread: 64 })
  chest([100, 64, 95], { cobblestone: 24 * 64 })
  const before = total()
  body.chat('Player1', '多慧，把這些箱子搬到倉庫')
  await heard(/^你說的是這 1 個箱子嗎/)
  body.chat('Player1', '好')
  await heard(/箱子不夠放，要再多幾個箱子，放不下的我放回原來的箱子了/)
  assert.deepEqual(total(), before)
  assert.deepEqual(body.world.inv, {})
  assert.equal(slotsOf(body.world.chests['100,64,95'].items), 27)
})

test('stopped halfway and told to go on: what she carries still gets there', async t => {
  const { body, heard, chest, total, mark } = await setup(t)
  mark()
  chest([2, 64, 0], { dirt: 640 })
  chest([100, 64, 95], {})
  const before = total()
  body.stepMs = 15
  body.chat('Player1', '多慧，把這些箱子搬到倉庫')
  await heard(/^你說的是/)
  body.chat('Player1', '好')
  await until(() => body.world.inv.dirt)
  body.chat('Player1', '停')
  await heard(/停下來了/)
  body.chat('Player1', '多慧，繼續')
  await heard(/^搬好了/)
  assert.deepEqual(total(), before)
  assert.deepEqual(body.world.chests['100,64,95'].items, { dirt: 640 })
  assert.deepEqual(body.world.inv, {})
})

test('a chest that cannot be opened is left out, and one she cannot go on with is told', async t => {
  const { body, heard, chest, mark } = await setup(t)
  mark()
  chest([100, 64, 95], { dirt: 5, bread: 5 })
  chest([102, 64, 95], { dirt: 50 })
  chest([104, 64, 95], {})
  body.failNext.push({ cmd: 'take', err: { code: 'CHEST_BLOCKED', action: 'ask_player' } })
  body.chat('Player1', '多慧，整理倉庫')
  await heard(/有 1 個箱子打不開或走不到/)
  assert.deepEqual(body.world.inv, {})
})

test('expanding: only inside the marked room, and building outward waits for a yes', async t => {
  const { body, memory, heard, mark } = await setup(t)
  body.chat('Player1', '多慧，擴建倉庫')
  await heard(/倉庫/)
  assert.equal(body.world.placed, undefined)
  mark()
  body.world.pos = [100, 64, 100]
  body.world.inv = { chest: 3 }
  const put = () => (body.world.placed ?? [])
  const wall = p => p[0] === 92 || p[0] === 108 || p[2] === 92 || p[2] === 108
  body.world.blocks = p => {
    const c = put().find(x => x.pos.join() === p.join())
    return c ? `chest[facing=${c.state.facing},type=single]` : p[1] < 64 || wall(p) ? 'stone' : 'air'
  }
  body.chat('Player1', '多慧，倉庫再放兩個箱子')
  await heard(/倉庫多了 2 個箱子/)
  assert.equal(put().length, 2)
  assert.equal(body.world.inv.chest, 1)
  body.chat('Player1', '多慧，往外擴建倉庫')
  await heard(/加蓋一間.*可以嗎/)
  body.chat('Player1', '不要')
  await heard(/不加蓋/)
  body.chat('Player1', '多慧，往外擴建倉庫')
  await until(() => body.said.filter(s => /可以嗎/.test(s)).length === 2)
  assert.ok(!body.said.some(s => /規劃/.test(s)))
  body.chat('Player1', '好')
  await heard(/規劃/) // handed to the planner, which is not there in this test
  body.world.players.Player1 = [115, 64, 100]
  body.world.blocks = p => (p[1] < 64 ? 'grass_block' : 'air')
  body.chat('Player1', '多慧，這裡也是倉庫')
  await until(() => memory.depot.also)
  assert.deepEqual([memory.depot.min[0], memory.depot.max[0], memory.depot.pos[0], memory.depot.also], [92, 123, 100, [[115, 64, 100]]])
})

test('where things are: every kind is told with all its chests, those in one chest together', () => {
  assert.equal(reportCall({ cmd: 'sort_store' }, { chests: 6, moved: 9, places: { 礦物: [[1, 64, 1]], 食物: [[3, 64, 1], [1, 64, 1]], 木材: [[1, 64, 1]], 裝飾: [[5, 64, 1], [6, 64, 1], [7, 64, 1], [8, 64, 1]] } }),
    '倉庫整理好了，6 個箱子之間搬了 9 個東西。礦物、木材在 1, 64, 1；食物在 3, 64, 1 和 1, 64, 1；裝飾在 5, 64, 1 和 6, 64, 1 和 7, 64, 1 等 4 箱')
})

test('she names only chests where the thing really is, and says nothing about what she left behind', async t => {
  const { body, heard, chest, mark } = await setup(t)
  mark()
  body.world.inv = { iron_sword: 1 }
  chest([2, 64, 0], { iron_sword: 1, dirt: 30 * 64 - 6 * 64, coal: 5 })
  for (const x of [98, 100, 102]) chest([x, 64, 95], {})
  body.chat('Player1', '多慧，把這些箱子搬到倉庫')
  await heard(/^你說的是/)
  body.chat('Player1', '好')
  const said = await heard(/^搬好了/)
  assert.match(said, /鐵劍我沒動/)
  assert.doesNotMatch(said, /工具裝備/)
  assert.match(said, /礦物在/)
})

test('"停" while she waits for an answer takes the question back', async t => {
  const { body, heard, chest, mark } = await setup(t)
  mark()
  chest([2, 64, 0], { bread: 5 })
  chest([100, 64, 95], {})
  body.chat('Player1', '多慧，把這些箱子搬到倉庫')
  await heard(/^你說的是/)
  body.chat('Player1', '停')
  await heard(/^好，我不動/)
  body.chat('Player1', '多慧，繼續')
  await heard(/^現在沒有做到一半的事/)
  assert.equal(body.started.length, 0)
})

test('pearls with a body that can hold its place: she asks before she goes to the Nether', async t => {
  const { body, heard } = await setup(t, 8)
  Object.assign(body.world.inv, { diamond_sword: 1, iron_helmet: 1, iron_chestplate: 1, iron_leggings: 1, iron_boots: 1, bread: 5 })
  body.chat('Player1', '多慧，去打五個珍珠')
  await heard(/^我會走傳送門去地獄的扭曲森林.*可以嗎？說「好」我就去/)
  body.chat('Player1', '不要')
  await heard(/先不去/)
  assert.equal(body.started.length, 0)
})
