// In-game tests of batch 3: bone meal, enchanting, a totem in the off hand and potions when they help.
// Needs `gradlew runServer` and `gradlew runDahye`. Use a copy of the world.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 13000, Y = 150, Z = 13000
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const xyz = (dx, dy, dz) => at(dx, dy, dz).join(' ')
const fill = (a, b, block) => `fill ${xyz(...a)} ${xyz(...b)} ${block}`
const state = () => dahye.get('/state')

async function run(cmd, args, sec = 60) {
  const a = await dahye.post('/actions', { actionId: `x_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done', `${cmd} ${JSON.stringify(args)}: ${JSON.stringify(r.data)}`)
  return r.data
}
const err = r => r.data.err ?? r.data
const is = async (d, block) => (await rcon.run(`execute if block ${xyz(...d)} ${block}`)).includes('passed')
const has = async nbt => (await rcon.run(`execute if entity @a[name=Dahye,nbt=${nbt}]`)).includes('passed')
async function until(what, test, sec) {
  for (let t = Date.now(); Date.now() - t < sec * 1000; await sleep(250)) {
    if (await test()) return (Date.now() - t) / 1000
  }
  throw new Error(`${what} not within ${sec} s`)
}
const potion = (kind, name, n = 1) => `give Dahye minecraft:${kind}[potion_contents={potion:"minecraft:${name}"}] ${n}`

await runCases({
  async 'grows wheat with bone meal'() {
    await rcon.run(fill([2, -1, -1], [4, -1, 1], 'farmland[moisture=7]'), `setblock ${xyz(3, -1, 0)} water`, fill([2, 0, -1], [4, 0, 1], 'wheat[age=0]'),
      `setblock ${xyz(3, 0, 0)} air`, 'give Dahye minecraft:bone_meal 64')
    await sleep(800)
    const r = await done('bone_meal', { from: at(2, -1, -1), to: at(4, 1, 1) }, 90)
    let ripe = 0
    for (let dx = 2; dx <= 4; dx++) for (let dz = -1; dz <= 1; dz++) if (await is([dx, 0, dz], 'wheat[age=7]')) ripe++
    check(ripe === 8 && r.evidence.grown === 8 && r.evidence.used > 0 && r.evidence.used < 64, JSON.stringify(r.evidence))
    return `${r.sec} s, ${r.evidence.used} bone meal for 8 wheat`
  },
  async 'grows a sapling into a tree'() {
    await rcon.run(`setblock ${xyz(4, 0, 0)} oak_sapling`, 'give Dahye minecraft:bone_meal 32')
    await sleep(800)
    const r = await done('bone_meal', {}, 90)
    check(await is([4, 0, 0], '#minecraft:logs') && r.evidence.grown === 1, JSON.stringify(r.evidence))
    return `${r.sec} s, ${r.evidence.used} bone meal`
  },
  async 'says so with no bone meal, and with nothing to grow'() {
    await rcon.run(`setblock ${xyz(4, 0, 0)} oak_sapling`)
    await sleep(800)
    const a = await run('bone_meal', {}, 10)
    check(err(a).code === 'MISSING_MATERIAL', JSON.stringify(a.data))
    await rcon.run(`setblock ${xyz(4, 0, 0)} air`, 'give Dahye minecraft:bone_meal 4')
    await sleep(500)
    const b = await run('bone_meal', {}, 10)
    check(err(b).code === 'NO_TARGET', JSON.stringify(b.data))
  },
  async 'enchants a pickaxe at a table with bookshelves'() {
    await rcon.run(`setblock ${xyz(4, 0, 0)} enchanting_table`, fill([2, 0, -2], [6, 1, -2], 'bookshelf'), fill([2, 0, 2], [6, 1, 2], 'bookshelf'),
      fill([6, 0, -1], [6, 1, 1], 'bookshelf'), 'give Dahye minecraft:iron_pickaxe', 'give Dahye minecraft:lapis_lazuli 5', 'xp set Dahye 40 levels')
    await sleep(800)
    const r = await done('enchant', { item: 'iron_pickaxe' }, 60)
    const e = r.evidence
    const s = await state()
    check(Object.keys(e.enchantments).length > 0 && e.offers[2] === 30 && e.cost === 30 && e.levelsLeft === 37 && s.inv.lapis_lazuli === 2 && s.inv.iron_pickaxe === 1,
      JSON.stringify([e, s.inv]))
    return `${r.sec} s, ${JSON.stringify(e.enchantments)} for ${e.cost}`
  },
  async 'says so without enough levels'() {
    await rcon.run(`setblock ${xyz(4, 0, 0)} enchanting_table`, fill([2, 0, -2], [6, 1, -2], 'bookshelf'), fill([2, 0, 2], [6, 1, 2], 'bookshelf'),
      fill([6, 0, -1], [6, 1, 1], 'bookshelf'), 'give Dahye minecraft:iron_sword', 'give Dahye minecraft:lapis_lazuli 3', 'xp set Dahye 2 levels')
    await sleep(800)
    const r = await run('enchant', { item: 'iron_sword', option: 3 }, 30)
    const s = await state()
    check(err(r).code === 'NOT_ENOUGH_XP' && err(r).evidence.need === 30 && s.inv.iron_sword === 1 && s.inv.lapis_lazuli === 3, JSON.stringify([r.data, s.inv]))
  },
  async 'holds a totem when death is near, and lives'() {
    await rcon.run('give Dahye minecraft:totem_of_undying', 'give Dahye minecraft:shield')
    await sleep(800)
    check(!(await has('{Inventory:[{Slot:-106b,id:"minecraft:totem_of_undying"}]}')), 'a totem in the off hand while all is well')
    await rcon.run('damage Dahye 14 minecraft:generic')
    const sec = await until('a totem in the off hand', () => has('{Inventory:[{Slot:-106b,id:"minecraft:totem_of_undying"}]}'), 5)
    await rcon.run('damage Dahye 40 minecraft:generic')
    await sleep(1000)
    const s = await state()
    check(s.hp > 0 && !dahye.events.some(e => e.data?.event === 'respawn' || e.data?.event === 'death'), JSON.stringify(s))
    return `in hand after ${sec.toFixed(1)} s, alive with ${s.hp} hp`
  },
  async 'drinks a potion of healing when health is low'() {
    await rcon.run(potion('potion', 'healing', 2), 'give Dahye minecraft:bread 8')
    await sleep(800)
    await rcon.run('damage Dahye 16 minecraft:generic')
    const sec = await until('the potion drunk', async () => (await state()).inv.glass_bottle === 1, 8) // drinking takes longer than healing with a full stomach
    const s = await state()
    check(s.inv.potion === 1 && s.hp >= 9, JSON.stringify([s.hp, s.inv]))
    return `${sec.toFixed(1)} s`
  },
  async 'throws a splash potion of healing first'() {
    await rcon.run(potion('potion', 'healing'), potion('splash_potion', 'healing'))
    await sleep(800)
    await rcon.run('damage Dahye 16 minecraft:generic')
    const sec = await until('a potion used', async () => { const i = (await state()).inv; return !i.splash_potion || i.potion !== 1 }, 8)
    await sleep(500)
    const s = await state()
    check(!s.inv.splash_potion && s.inv.potion === 1 && !s.inv.glass_bottle, JSON.stringify(s.inv))
    return `${sec.toFixed(1)} s`
  },
  async 'drinks fire resistance when burning'() {
    await rcon.run(potion('potion', 'fire_resistance'), fill([-1, -1, -1], [1, -1, 1], 'netherrack'), fill([-1, 0, -1], [1, 0, 1], 'fire'))
    const sec = await until('fire resistance', () => has('{active_effects:[{id:"minecraft:fire_resistance"}]}'), 8)
    return `${sec.toFixed(1)} s`
  },
  async 'drinks water breathing when the air runs out'() {
    await rcon.run(potion('potion', 'water_breathing'), fill([-2, -1, -2], [2, 3, 2], 'barrier'), fill([-1, 0, -1], [1, 2, 1], 'water'), `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
    const sec = await until('water breathing', () => has('{active_effects:[{id:"minecraft:water_breathing"}]}'), 25)
    const s = await state()
    return `${sec.toFixed(1)} s, ${s.hp} hp`
  },
  async 'leaves potions alone when nothing is wrong'() {
    await rcon.run(potion('potion', 'healing'), potion('potion', 'fire_resistance'), 'give Dahye minecraft:totem_of_undying')
    await rcon.run('damage Dahye 4 minecraft:generic')
    await sleep(4000)
    const s = await state()
    check(s.inv.potion === 2 && s.inv.totem_of_undying === 1, JSON.stringify(s.inv))
  }
}, async () => {
  await dahye.post('/actions/current/cancel')
  await rcon.run(`forceload add ${X - 24} ${Z - 24} ${X + 24} ${Z + 24}`, 'difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'time set day',
    'gamemode survival Dahye', 'clear Dahye', 'xp set Dahye 0 levels', 'effect clear Dahye', 'effect give Dahye minecraft:saturation 1 20 true', 'effect give Dahye minecraft:instant_health 1 5 true',
    `kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..40]`,
    fill([-16, -2, -16], [16, -2, 16], 'stone'), fill([-16, -1, -16], [16, -1, 16], 'grass_block'), fill([-16, 0, -16], [16, 8, 16], 'air'), `kill @e[type=item]`,
    `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
  await sleep(1200)
  dahye.events.length = 0
})
