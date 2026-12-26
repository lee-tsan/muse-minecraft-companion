// In-game tests of chests, crafting, smelting, handing over items and sleeping. Needs `gradlew runServer`,
// `gradlew runDahye` and `gradlew runTester`. Amounts are checked on the server, not only in the bridge's own report.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()
const tester = new Bridge(path.join(path.dirname(fileURLToPath(import.meta.url)), '../run/tester/bridge.env'))

// A flat stone field in the air
const X = 2000, Y = 150, Z = 2300
let n = 0
const newId = () => `c_${Date.now()}_${n++}`
const show = r => JSON.stringify(r.data ?? r)

/** Runs one action to its end. A request that is refused at once looks like a failed action. */
async function run(cmd, args, sec = 40) {
  const a = await dahye.post('/actions', { actionId: newId(), cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done' && r.data.verified, `${cmd}: ${show(r)}`)
  await clean(cmd)
  return r.data
}
async function fails(code, cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.data.err?.code === code, `${cmd} should end with ${code}: ${show(r)}`)
  await clean(cmd)
  return r.data
}
/** No menu stays open, and the server holds nothing on the cursor: what the client shows is what the server has. */
async function clean(after) {
  await sleep(150)
  const s = await dahye.get('/state')
  check(s.screen === null || s.screen === 'PauseScreen' || s.sleeping && s.screen === 'InBedChatScreen', `${after} left ${s.screen} open`)
  for (const [item, count] of Object.entries(s.inv)) check(await has('Dahye', item) === count, `${after}: the server has another amount of ${item} than ${count}`)
}

/** What the server says a player has. */
async function has(player, item) {
  return Number(/Found (\d+)/.exec(await rcon.run(`clear ${player} minecraft:${item} 0`))?.[1] ?? 0)
}
async function chestHas(x, y, z, item) {
  const data = await rcon.run(`data get block ${x} ${y} ${z} Items`)
  return [...data.matchAll(/\{[^{}]*\}/g)].filter(m => m[0].includes(`"minecraft:${item}"`)).reduce((sum, m) => sum + Number(/count: (\d+)/.exec(m[0])[1]), 0)
}
const give = async (...items) => {
  for (const i of items) await rcon.run(`give Dahye minecraft:${i}`)
  await sleep(400)
}
const block = async (dx, dy, dz, what) => {
  await rcon.run(`setblock ${X + dx} ${Y + dy} ${Z + dz} minecraft:${what}`)
  await sleep(150) // until the client knows it too
}
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]

await runCases({
  async 'store and take 10 times'() {
    await block(5, 0, 0, 'chest')
    await give('iron_ingot 50', 'cobblestone 64', 'cobblestone 30')
    const sec = []
    for (let i = 1; i <= 10; i++) {
      const put = 5 * i - 2 // below and above half a stack
      const s = await done('store', { pos: at(5, 0, 0), items: ['iron_ingot'], count: put })
      check(s.evidence.stored === put && s.evidence.container.items.iron_ingot === put && s.delta.inv.iron_ingot === -put, JSON.stringify(s))
      check(await chestHas(...at(5, 0, 0), 'iron_ingot') === put, 'the server has another amount in the chest')
      const t = await done('take', { pos: at(5, 0, 0), items: ['iron_ingot'], count: put })
      check(t.evidence.gained === put && !t.evidence.container.items.iron_ingot && t.delta.inv.iron_ingot === put, JSON.stringify(t))
      sec.push(s.sec, t.sec)
      if (i % 3 === 0) await done('goto', { pos: at(-3, 0, i % 2 ? 4 : -4) }) // come back from elsewhere
    }
    check(await has('Dahye', 'iron_ingot') === 50, 'ingots were lost')
    return `20 transfers, longest ${Math.max(...sec)} s`
  },
  async 'mixed stacks and less than asked'() {
    await block(5, 0, 0, 'barrel')
    await rcon.run(`item replace block ${X + 5} ${Y} ${Z} container.3 with minecraft:oak_log 40`, `item replace block ${X + 5} ${Y} ${Z} container.9 with minecraft:birch_log 20`)
    const a = await done('take', { pos: at(5, 0, 0), items: ['oak_log', 'birch_log'], count: 45 })
    check(a.evidence.gained === 45 && Object.values(a.evidence.container.items).reduce((x, y) => x + y) === 15, JSON.stringify(a))
    const b = await done('take', { pos: at(5, 0, 0), items: ['oak_log', 'birch_log'], count: 64 })
    check(b.evidence.gained === 15 && !Object.keys(b.evidence.container.items).length, JSON.stringify(b))
    const c = await fails('MISSING_MATERIAL', 'take', { pos: at(5, 0, 0), items: ['oak_log'], count: 3 })
    check(c.err.evidence.need[0].count === 3 && c.err.evidence.container, JSON.stringify(c))
  },
  async 'both halves of a double chest are one'() {
    await block(5, 0, 0, 'chest[facing=west]') // becomes the other half by itself
    await block(5, 0, 1, 'chest[facing=west,type=left]')
    await give('cobblestone 10')
    const a = await done('store', { pos: at(5, 0, 0), items: ['cobblestone'], count: 4 })
    const b = await done('store', { pos: at(5, 0, 1), items: ['cobblestone'], count: 6 })
    check(a.evidence.container.pos.join() === b.evidence.container.pos.join() && b.evidence.container.items.cobblestone === 10, JSON.stringify([a, b]))
  },
  async 'full, blocked and missing chests'() {
    await block(5, 0, 0, 'chest')
    for (let i = 0; i < 27; i++) await rcon.run(`item replace block ${X + 5} ${Y} ${Z} container.${i} with minecraft:${i ? 'dirt 64' : 'cobblestone 60'}`)
    await give('cobblestone 10')
    const f = await fails('CHEST_FULL', 'store', { pos: at(5, 0, 0), items: ['cobblestone'], count: 10 })
    check(f.err.evidence.stored === 4 && f.delta.inv.cobblestone === -4 && f.err.evidence.container.full, JSON.stringify(f))
    for (let i = 0; i < 36; i++) await rcon.run(`item replace entity Dahye ${i < 9 ? 'hotbar.' + i : 'inventory.' + (i - 9)} with minecraft:stick 64`)
    await sleep(400)
    const g = await fails('INV_FULL', 'take', { pos: at(5, 0, 0), items: ['dirt'], count: 10 })
    check(g.err.evidence.gained === 0 && g.err.evidence.container.items.dirt === 26 * 64, JSON.stringify(g))
    await block(5, 1, 0, 'stone')
    await fails('CHEST_BLOCKED', 'take', { pos: at(5, 0, 0), items: ['dirt'], count: 10 })
    await fails('NO_CHEST', 'take', { pos: at(6, 0, 3), items: ['dirt'], count: 10 })
    await fails('BAD_ARGS', 'take', { pos: at(5, 0, 0), items: ['no_such_item'], count: 1 })
  },
  async 'walks around a wall instead of reaching through it'() {
    await rcon.run(`fill ${X + 2} ${Y} ${Z - 4} ${X + 2} ${Y + 3} ${Z + 4} minecraft:stone`)
    await block(3, 0, 0, 'chest')
    await give('dirt 5')
    const r = await done('store', { pos: at(3, 0, 0), items: ['dirt'], count: 5 })
    check(r.delta.pos[0] > X + 2, 'it reached through the wall from ' + r.delta.pos)
    return `${r.sec} s`
  },
  async 'cancel and danger with an open chest lose nothing'() {
    await block(5, 0, 0, 'chest')
    await give('iron_ingot 40', 'iron_sword')
    for (let i = 0; i < 8; i++) {
      const id = newId()
      await dahye.post('/actions', { actionId: id, cmd: i % 2 ? 'take' : 'store', args: { pos: at(5, 0, 0), items: ['iron_ingot'], count: 33 } })
      await sleep(80 + 60 * i)
      await dahye.post('/actions/current/cancel').catch(() => {})
      await sleep(400)
      const held = await has('Dahye', 'iron_ingot') + await chestHas(...at(5, 0, 0), 'iron_ingot')
      check(held === 40, `${held} of 40 ingots after cancel ${i}`)
    }
    await clean('cancel')
    await rcon.run('difficulty easy', `summon minecraft:zombie ${X + 9} ${Y} ${Z} {IsBaby:0b,equipment:{head:{id:"minecraft:leather_helmet"}}}`)
    for (let i = 0; i < 4; i++) await done('take', { pos: at(5, 0, 0), items: ['iron_ingot'], count: 40 }).catch(e => { if (!/MISSING_MATERIAL/.test(e.message)) throw e }).then(() => done('store', { pos: at(5, 0, 0), items: ['iron_ingot'], count: 40 }))
    const danger = dahye.events.filter(e => e.type === 'danger' && e.data.phase === 'start').length
    const held = await has('Dahye', 'iron_ingot') + await chestHas(...at(5, 0, 0), 'iron_ingot')
    check(held === 40 && danger > 0, `${held} of 40 ingots, ${danger} dangers`)
    return `${danger} dangers`
  },
  async 'crafts in the inventory'() {
    await give('oak_log 3', 'birch_log 2')
    const a = await done('craft', { item: 'oak_planks', count: 10 })
    check(a.evidence.gained === 12 && a.delta.inv.oak_log === -3, JSON.stringify(a))
    await done('craft', { item: 'birch_planks', count: 8 })
    const b = await done('craft', { item: 'stick', count: 5 })
    check(b.evidence.gained === 8, JSON.stringify(b))
    await give('coal 30')
    const c = await fails('MISSING_MATERIAL', 'craft', { item: 'torch', count: 64 })
    check(c.err.evidence.need[0].item === 'stick' && c.err.evidence.need[0].count === 8, JSON.stringify(c))
    const d = await done('craft', { item: 'torch', count: 32 })
    check(d.delta.inv.torch === 32 && d.delta.inv.coal === -8 && d.delta.inv.stick === -8, JSON.stringify(d))
    return `${a.sec} s, ${b.sec} s, ${d.sec} s`
  },
  async 'crafts planks from 1, 2, 3 and 4 logs'() {
    await give('oak_log 10')
    for (let i = 1; i <= 4; i++) {
      const r = await done('craft', { item: 'oak_planks', count: 4 * i })
      check(r.evidence.gained === 4 * i && r.delta.inv.oak_log === -i && r.sec < 1, JSON.stringify(r))
    }
  },
  async 'crafts at a table it finds, or makes one'() {
    await give('oak_planks 3', 'birch_planks 8', 'stick 4', 'iron_ingot 3')
    const a = await done('craft', { item: 'chest', count: 1 }) // mixed planks, and 3 left for nothing
      .then(() => null, e => e.message)
    check(a?.includes('crafting_table'), 'it should miss a table: ' + a)
    await give('oak_planks 9')
    const b = await done('craft', { item: 'chest', count: 1 })
    check(b.evidence.gained === 1 && !b.delta.inv.crafting_table, JSON.stringify(b))
    const c = await done('craft', { item: 'iron_pickaxe', count: 1 })
    check(c.delta.inv.iron_ingot === -3 && c.delta.inv.stick === -2, JSON.stringify(c))
    await fails('BAD_ARGS', 'craft', { item: 'bedrock', count: 1 })
    return `${b.sec} s with making a table, ${c.sec} s at the table`
  },
  async 'crafts many stacks'() {
    await block(4, 0, 2, 'crafting_table')
    await give('iron_block 20')
    const a = await done('craft', { item: 'iron_ingot', count: 180 })
    check(a.evidence.gained === 180, JSON.stringify(a))
    const b = await done('craft', { item: 'iron_block', count: 20 })
    check(b.delta.inv.iron_ingot === -180, JSON.stringify(b))
    await give('milk_bucket', 'milk_bucket', 'milk_bucket', 'sugar 2', 'egg', 'wheat 3')
    const c = await done('craft', { item: 'cake', count: 1 })
    check(c.delta.inv.bucket === 3, 'the buckets are gone: ' + JSON.stringify(c))
    return `${a.sec} s, ${b.sec} s`
  },
  async 'smelts, skips a used furnace and goes on after a cancel'() {
    await block(3, 0, 2, 'furnace')
    await rcon.run(`item replace block ${X + 3} ${Y} ${Z + 2} container.0 with minecraft:potato 3`)
    await give('raw_iron 4', 'coal 3', 'cobblestone 8', 'crafting_table')
    const id = newId()
    await dahye.post('/actions', { actionId: id, cmd: 'smelt', args: { item: 'raw_iron', count: 4 } })
    await sleep(17000)
    await dahye.post('/actions/current/cancel')
    await clean('cancel')
    const r = await done('smelt', { item: 'raw_iron', count: 4 }, 60)
    check(r.evidence.gained === 4 && r.delta.inv.iron_ingot === 4, JSON.stringify(r))
    check(await has('Dahye', 'raw_iron') === 0 && await has('Dahye', 'coal') === 2, 'wrong amount of iron or coal used')
    check((await rcon.run(`data get block ${X + 3} ${Y} ${Z + 2} Items`)).includes('count: 3'), 'it touched the potatoes')
    await fails('MISSING_MATERIAL', 'smelt', { item: 'raw_iron', count: 2 })
    return `${r.sec} s after the cancel`
  },
  async 'makes a table and a furnace to smelt with'() {
    await give('oak_planks 4', 'cobblestone 8', 'beef 1', 'coal 1')
    const r = await done('smelt', { item: 'beef', count: 1 }, 40)
    check(r.delta.inv.cooked_beef === 1 && r.delta.inv.cobblestone === -8 && !(await has('Dahye', 'furnace')), JSON.stringify(r))
    return `${r.sec} s`
  },
  async 'gives 10 torches to a player'() {
    await give('torch 25')
    const r = await done('give_item', { player: 'Tester', item: 'torch', count: 10 })
    check(r.evidence.given === 10 && await has('Tester', 'torch') === 10, `${await has('Tester', 'torch')} arrived: ${JSON.stringify(r)}`)
    await fails('MISSING_MATERIAL', 'give_item', { player: 'Tester', item: 'torch', count: 16 })
    await fails('PLAYER_OUT_OF_RANGE', 'give_item', { player: 'Nobody', item: 'torch', count: 1 })
    return `${r.sec} s, pickedUp ${r.evidence.pickedUp}`
  },
  // Only proves something when Dahye joined the server before Tester: then the server lets her pick things up first
  async 'gives to a player right next to her'() {
    const sec = []
    for (const [dx, dz] of [[1.4, 0], [0, 1.4], [-1, -1]]) {
      await rcon.run('clear Dahye', 'clear Tester', `tp Dahye ${X} ${Y} ${Z}`, `tp Tester ${X + dx} ${Y} ${Z + dz}`)
      await give('cobblestone 10')
      const r = await done('give_item', { player: 'Tester', item: 'cobblestone', count: 10 })
      check(r.evidence.pickedUp && await has('Tester', 'cobblestone') === 10, `${await has('Tester', 'cobblestone')} arrived: ${JSON.stringify(r)}`)
      sec.push(r.sec)
    }
    return sec.join(', ') + ' s'
  },
  async 'sleeps at night only'() {
    await block(5, 0, 3, 'red_bed[facing=east,part=foot]')
    await block(6, 0, 3, 'red_bed[facing=east,part=head]')
    await fails('NOT_NIGHT', 'sleep', {})
    await rcon.run('time set 14000')
    await sleep(1500)
    const r = await done('sleep', {}).catch(async e => { throw new Error(e.message) })
    check((await dahye.get('/state')).sleeping, 'not asleep')
    check((await rcon.run('data get entity Dahye SleepingX')).includes('entity data'), 'the server says it is awake')
    await done('goto', { pos: at(-4, 0, 0) }) // gets up by itself
    check(!(await dahye.get('/state')).sleeping, 'still asleep')
    await rcon.run(`setblock ${X + 5} ${Y} ${Z + 3} minecraft:air`, `setblock ${X + 6} ${Y} ${Z + 3} minecraft:air`)
    await sleep(300)
    await fails('NO_BED', 'sleep', {})
    return `${r.sec} s`
  },
  async 'eats, equips, places, digs and reads blocks'() {
    await give('bread 2', 'iron_chestplate', 'stone_pickaxe', 'cobblestone 5', 'shield')
    await dahye.post('/reflex/cfg', { autoEat: false })
    await rcon.run('difficulty easy', 'effect give Dahye minecraft:hunger 6 255 true')
    await sleep(6200)
    await rcon.run('effect clear Dahye')
    const before = (await dahye.get('/state')).food
    check(before < 20, 'the test did not make it hungry')
    const e = await done('eat', {})
    check((await dahye.get('/state')).food > before, `food ${before}: ${JSON.stringify(e)}`)
    check((await done('equip', { item: 'iron_chestplate' })).evidence.slot === 'chest', 'chestplate')
    check((await done('equip', { item: 'shield' })).evidence.slot === 'offhand', 'shield')
    await done('equip', { item: 'stone_pickaxe' })
    check((await dahye.get('/state')).held === 'stone_pickaxe', 'pickaxe')
    await done('place_block', { item: 'cobblestone', pos: at(6, 0, 2) })
    await done('place_block', { item: 'cobblestone', pos: at(6, 1, 2) })
    check((await dahye.get(`/block?pos=${at(6, 1, 2)}`)).name === 'cobblestone', 'GET /block')
    check((await rcon.run(`execute if block ${at(6, 1, 2).join(' ')} minecraft:cobblestone`)).includes('passed'), 'not on the server')
    const d = await done('dig_block', { pos: at(6, 1, 2) })
    check(d.evidence.block === 'cobblestone' && (await dahye.get(`/block?pos=${at(6, 1, 2)}`)).name === 'air', JSON.stringify(d))
    await block(6, 0, -3, 'farmland[moisture=7]')
    await give('wheat_seeds 2')
    await done('use_item', { item: 'wheat_seeds', pos: at(6, 0, -3) })
    await sleep(200)
    check((await dahye.get(`/block?pos=${at(6, 1, -3)}`)).name === 'wheat', 'seeds')
    check((await dahye.get('/block?pos=90000,64,90000')).status === 404 && (await dahye.get('/block?pos=1,2')).status === 400, 'bad /block')
    check((await dahye.get('/state')).day === true, 'day')
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doDaylightCycle false', 'gamerule playersSleepingPercentage 100', 'time set day', 'weather clear',
    'gamemode survival Dahye', 'gamemode survival Tester', `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X - 8} ${Y + 1} ${Z}`,
    'effect give Dahye minecraft:levitation 1 0 true', 'effect give Tester minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  await dahye.post('/reflex/cfg', { autoEat: true })
  while (!(await rcon.run(`fill ${X - 25} ${Y - 1} ${Z - 25} ${X + 25} ${Y - 1} ${Z + 25} minecraft:stone`,
    `execute if block ${X + 25} ${Y - 1} ${Z + 25} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(`fill ${X - 25} ${Y} ${Z - 25} ${X + 25} ${Y + 5} ${Z + 25} minecraft:air`, 'clear Dahye', 'clear Tester', 'kill @e[type=!player]')
  await rcon.run(`tp Dahye ${X} ${Y} ${Z}`, `tp Tester ${X - 8} ${Y} ${Z}`, 'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true')
  await sleep(1000)
  dahye.events.length = 0
})
