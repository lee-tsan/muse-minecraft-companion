// In-game tests of getting down from high places, up from deep ones, and of eating bad food when nothing else is left.
// Needs `gradlew runServer`, `gradlew runDahye` and `gradlew runTester`. Use a copy of the world: it changes rules and terrain.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 2000, Y = 150, Z = 3500, R = 24
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block) => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block}`
const set = (p, block) => `setblock ${at(...p).join(' ')} ${block}`
const is = async (p, block) => (await rcon.run(`execute if block ${at(...p).join(' ')} ${block}`)).includes('passed')
const put = (dx, dy, dz) => `tp Dahye ${X + dx + 0.5} ${Y + dy} ${Z + dz + 0.5}`

async function run(cmd, args, sec = 60) {
  const a = await dahye.post('/actions', { actionId: `n_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done', `${cmd} ${JSON.stringify(args)}: ${JSON.stringify(r.data)}`)
  return r.data
}
async function noPath(args, sec) {
  const r = await run('goto', args, sec)
  check(r.data.err?.code === 'NAV_NO_PATH', 'should find no path: ' + JSON.stringify(r.data))
}
const state = () => dahye.get('/state')
/** A rock with a shaft of one block in the middle. */
const rock = depth => [fill([-10, 0, -10], [10, depth - 1, 10], 'stone'), fill([0, 0, 0], [0, depth - 1, 0], 'air')]

/** A ditch three deep across the whole way, with a pickaxe and blocks at hand to tempt her. */
async function ditch(wide, blocks = 32) {
  await rcon.run(fill([4, -3, -R], [3 + wide, -1, R], 'air'), fill([4, -4, -R], [3 + wide, -4, R], 'stone'), 'give Dahye minecraft:iron_pickaxe', ...(blocks ? [`give Dahye minecraft:cobblestone ${blocks}`] : []))
  const t0 = Date.now()
  const r = await done('goto', { pos: at(10, 0, 0) }, 40)
  const s = await state()
  const kept = await is([3, -1, 0], 'stone') && await is([4 + wide, -1, 0], 'stone') && await is([4, -4, 0], 'stone')
  check(!r.dug && (s.inv.cobblestone ?? 0) === blocks && kept && s.pos[1] === Y, `${JSON.stringify(r)}, cobblestone ${s.inv.cobblestone}, edges kept ${kept}, y ${s.pos[1]}`)
  return `${((Date.now() - t0) / 1000).toFixed(1)} s`
}
async function hunger(to) {
  while ((await state()).food > to) {
    await rcon.run('effect give Dahye minecraft:hunger 1 255 true')
    await sleep(150)
  }
  await rcon.run('effect clear Dahye')
}

await runCases({
  // The player, 12/24: she sometimes digs a trench where a jump would do
  async 'jumps a ditch one block wide'() {
    return ditch(1)
  },
  async 'jumps a ditch two blocks wide'() {
    return ditch(2)
  },
  async 'jumps a ditch three blocks wide'() {
    return ditch(3)
  },
  async 'jumps a ditch with nothing to place'() {
    return ditch(2, 0)
  },
  async 'jumps up a step on the way instead of digging through it'() {
    await rcon.run(fill([3, 0, -R], [5, 0, R], 'stone'), fill([6, 0, -R], [7, 1, R], 'stone'), 'give Dahye minecraft:iron_pickaxe', 'give Dahye minecraft:cobblestone 32')
    const r = await done('goto', { pos: at(12, 0, 0) }, 40)
    const whole = await rcon.run(`execute if blocks ${at(3, 0, -R).join(' ')} ${at(7, 1, R).join(' ')} ${at(3, 0, -R).join(' ')} masked`)
    const left = (await state()).inv.cobblestone
    check(!r.dug && left === 32, `${JSON.stringify(r)}, cobblestone ${left}`)
    return `${r.sec} s`
  },
  async 'jumps down 9 blocks when there is no other way'() {
    await rcon.run(fill([-1, 0, -1], [1, 8, 1], 'stone'), put(0, 9, 0))
    await sleep(700)
    const r = await done('goto', { pos: at(8, 0, 0) })
    const hp = (await state()).hp
    check(!r.dug && !r.brokeOut && hp >= 12 && hp < 20, `health ${hp} ${JSON.stringify(r)}`)
    return `${r.sec} s, health ${hp}`
  },
  async 'does not jump when that is too dangerous'() {
    await rcon.run(fill([-1, 0, -1], [1, 8, 1], 'stone'), put(0, 9, 0))
    await sleep(700)
    await rcon.run('damage Dahye 10')
    await sleep(300)
    await noPath({ pos: at(8, 0, 0), breakOut: false })
    const s = await state()
    check(s.pos[1] === Y + 9 && s.hp >= 9, JSON.stringify([s.pos, s.hp]))
  },
  async 'walks around when there are stairs'() {
    await rcon.run(fill([-1, 0, -1], [1, 8, 1], 'stone'), ...Array.from({ length: 9 }, (_, i) => fill([2 + i, 0, 0], [2 + i, 8 - i - 1 < 0 ? 0 : 8 - i - 1, 0], i < 8 ? 'stone' : 'air')), put(0, 9, 0))
    await sleep(700)
    const r = await done('goto', { pos: at(-6, 0, 0) })
    const hp = (await state()).hp
    check(hp >= 16, 'health ' + hp) // a drop of 5 is all right, but not of 9
    return `${r.sec} s, health ${hp}`
  },
  async 'lands in water from 17 blocks and takes it along'() {
    await rcon.run(fill([-1, 0, -1], [1, 16, 1], 'stone'), put(0, 17, 0), 'give Dahye minecraft:stick 1', 'item replace entity Dahye inventory.5 with minecraft:water_bucket')
    await sleep(700)
    const r = await done('goto', { pos: at(8, 0, 0) })
    await sleep(500)
    const s = await state()
    const wet = !(await rcon.run(fill([-4, 0, -4], [8, 1, 4], 'air replace minecraft:water'))).includes('No blocks')
    check(s.hp === 20 && s.inv.water_bucket === 1 && !wet, `health ${s.hp}, water left ${wet}, ${JSON.stringify(s.inv)}`)
    return r.sec + ' s'
  },
  async 'gets out of a deep shaft with deepslate'() {
    await rcon.run(...rock(12), put(0, 0, 0), 'give Dahye minecraft:cobbled_deepslate 32', 'give Dahye minecraft:iron_pickaxe')
    await sleep(700)
    await noPath({ pos: at(4, 12, 4), breakOut: false }) // a protected place
    const r = await done('goto', { pos: at(4, 12, 4) }, 120)
    check(r.dug && (await state()).pos[1] >= Y + 11, JSON.stringify(r)) // range 1 includes the stair below
    return r.sec + ' s'
  },
  async 'gets out of a deep shaft with bare hands'() {
    await rcon.run(fill([-10, 0, -10], [10, 7, 10], 'dirt'), fill([0, 0, 0], [0, 7, 0], 'air'), put(0, 0, 0))
    await sleep(700)
    const r = await done('goto', { pos: at(4, 8, 4) }, 120)
    return r.sec + ' s'
  },
  async 'digs stairs when she has nothing to stack'() {
    await rcon.run(...rock(12), put(0, 0, 0), 'give Dahye minecraft:iron_pickaxe', 'gamerule doTileDrops false')
    await sleep(700)
    const r = await done('goto', { pos: at(4, 12, 4) }, 150)
    check(r.dug && (await state()).pos[1] === Y + 12, JSON.stringify(r))
    return r.sec + ' s'
  },
  async 'digs stairs in stone without any tool'() {
    await rcon.run(...rock(5), put(0, 0, 0))
    await sleep(700)
    const r = await done('goto', { pos: at(4, 5, 4) }, 300)
    return r.sec + ' s'
  },
  async 'digs stairs to somebody on the surface'() {
    await rcon.run(...rock(12), fill([0, 3, 0], [0, 11, 0], 'stone'), put(0, 0, 0), 'give Dahye minecraft:iron_pickaxe', 'gamerule doTileDrops false', `tp Tester ${X + 6} ${Y + 12} ${Z + 6}`)
    await sleep(1000)
    const r = await done('come', { player: 'Tester' }, 150)
    return r.sec + ' s'
  },
  async 'follows out of a deep shaft'() {
    await rcon.run(...rock(12), put(0, 0, 0), 'give Dahye minecraft:cobblestone 32', 'give Dahye minecraft:iron_pickaxe', `tp Tester ${X + 6} ${Y + 12} ${Z + 6}`)
    await sleep(1000)
    const t = Date.now()
    await dahye.post('/actions', { actionId: `n_${Date.now()}`, cmd: 'follow', args: { player: 'Tester' } })
    for (;;) {
      const p = (await state()).pos
      if (p[1] >= Y + 11 && Math.hypot(p[0] - X - 6, p[2] - Z - 6) < 5) break
      check(Date.now() - t < 90000, 'still at ' + p)
      await sleep(250)
    }
    return `${((Date.now() - t) / 1000).toFixed(1)} s`
  },
  async 'comes back up from her own mine'() {
    await rcon.run(fill([-10, 0, -10], [10, 9, 10], 'stone'), set([0, 1, 0], 'diamond_ore'), put(0, 10, 0), 'give Dahye minecraft:iron_pickaxe')
    await sleep(1000)
    const g = await done('gather', { blocks: ['diamond_ore'], count: 1, item: 'diamond' }, 120)
    const deep = (await state()).pos
    const r = await done('goto', { pos: at(3, 10, 3) }, 120)
    return `mined in ${g.sec} s, came back from ${deep[1] - Y - 10} in ${r.sec} s`
  },
  async 'brings something up from a deep shaft'() {
    await rcon.run(...rock(9), put(0, 0, 0), 'give Dahye minecraft:cobblestone 32', 'give Dahye minecraft:diamond 2', `tp Tester ${X + 5} ${Y + 9} ${Z + 5}`)
    await sleep(1000)
    const no = await run('give_item', { player: 'Tester', item: 'diamond', count: 2 })
    check(no.data.err?.code === 'NAV_NO_PATH' && (await state()).inv.diamond === 2, JSON.stringify(no.data))
    const r = await done('give_item', { player: 'Tester', item: 'diamond', count: 2, breakOut: true }, 120)
    check(r.evidence.pickedUp, JSON.stringify(r))
    return r.sec + ' s'
  },
  async 'digs only through natural ground'() {
    await rcon.run(fill([-10, 0, -10], [10, 11, 10], 'oak_planks'), fill([0, 0, 0], [0, 11, 0], 'air'), put(0, 0, 0), 'give Dahye minecraft:cobblestone 32', 'give Dahye minecraft:iron_axe')
    await sleep(700)
    const r = await done('goto', { pos: at(4, 12, 4) }, 120)
    const holes = await rcon.run(fill([-10, 0, -10], [10, 11, 10], 'glass replace minecraft:air'))
    check(holes.includes('No blocks') || Number(/\d+/.exec(holes)?.[0]) <= 1, 'broke the planks: ' + holes)
    return `${r.sec} s, ${r.brokeOut ? 'broke out' : 'stacked blocks'}`
  },
  async 'eats rotten flesh only when hurt or starving'() {
    await rcon.run('give Dahye minecraft:rotten_flesh 16')
    await hunger(14)
    await sleep(4000)
    check((await state()).inv.rotten_flesh === 16, 'ate it without need')
    await rcon.run('damage Dahye 9')
    const end = Date.now() + 25000
    for (;;) {
      const s = await state()
      if (s.food >= 18) return `${16 - s.inv.rotten_flesh} pieces, food ${s.food}, health ${s.hp}`
      check(Date.now() < end, 'still hungry: ' + JSON.stringify([s.food, s.hp, s.inv]))
      await sleep(300)
    }
  },
  async 'prefers real food'() {
    await rcon.run('give Dahye minecraft:rotten_flesh 16', 'give Dahye minecraft:bread 5')
    await hunger(12)
    await rcon.run('damage Dahye 9')
    await sleep(6000)
    const s = await state()
    check(s.inv.rotten_flesh === 16 && s.inv.bread < 5, JSON.stringify(s.inv))
  }
}, async () => {
  await rcon.run('difficulty normal', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule keepInventory true', 'gamerule naturalRegeneration false', 'gamerule doTileDrops true', 'time set day',
    'gamemode survival Dahye', 'gamemode survival Tester', `execute in overworld run tp Dahye ${X + 20} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X - 20} ${Y + 1} ${Z - 20}`,
    'effect clear Dahye', 'effect clear Tester', 'effect give Dahye minecraft:levitation 1 0 true', 'effect give Tester minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  while (!(await rcon.run(fill([-R, -3, -R], [R, -1, R], 'stone'), `execute if block ${at(R, -1, R).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-R, 0, -R], [R, 12, R], 'air'), fill([-R, 13, -R], [R, 22, R], 'air'), 'kill @e[type=!player]', 'kill @e[type=item]', 'clear Dahye', 'clear Tester',
    'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true', `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`, `tp Tester ${X - 20} ${Y} ${Z - 20}`)
  await sleep(800)
  dahye.events.length = 0
})
