// In-game tests of batch 2: saplings after chopping, animals, fishing, standing guard, picking things up, exploring.
// Needs `gradlew runServer` and `gradlew runDahye` (and runTester for the player cases). Use a copy of the world.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 12000, Y = 150, Z = 12000
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const xyz = (dx, dy, dz) => at(dx, dy, dz).join(' ')
const fill = (a, b, block) => `fill ${xyz(...a)} ${xyz(...b)} ${block}`
const state = () => dahye.get('/state')

async function run(cmd, args, sec = 60) {
  const a = await dahye.post('/actions', { actionId: `l_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done', `${cmd} ${JSON.stringify(args)}: ${JSON.stringify(r.data)}`)
  return r.data
}
const err = r => r.data.err ?? r.data
async function count(selector) {
  const r = await rcon.run(`execute if entity ${selector}`)
  return Number(r.match(/count: (\d+)/)?.[1] ?? 0)
}
const pen = () => rcon.run(fill([-8, 0, -8], [8, 0, 8], 'oak_fence'), fill([-7, 0, -7], [7, 0, 7], 'air'))

await runCases({
  async 'plants saplings where she cut trees'() {
    for (const [dx, dz] of [[4, 0], [-4, 3]]) {
      await rcon.run(fill([dx, 0, dz], [dx, 4, dz], 'oak_log'), fill([dx - 2, 3, dz - 2], [dx + 2, 5, dz + 2], 'oak_leaves'), fill([dx, 0, dz], [dx, 4, dz], 'oak_log'))
    }
    await rcon.run('give Dahye minecraft:iron_axe', 'give Dahye minecraft:oak_sapling 1')
    await sleep(800)
    const r = await done('gather', { blocks: ['oak_log'], count: 10 }, 120)
    const s = [await rcon.run(`execute if block ${xyz(4, 0, 0)} minecraft:oak_sapling`), await rcon.run(`execute if block ${xyz(-4, 0, 3)} minecraft:oak_sapling`)]
    const planted = s.filter(x => x.includes('passed')).length
    check(planted === 1 && r.evidence.replanted === 1 && r.evidence.notReplanted?.[0]?.why === 'no_sapling', JSON.stringify([s, r.evidence]))
    return `${r.sec} s, replanted 1 with the one sapling she had`
  },
  async 'picks up fallen saplings and plants them'() {
    await rcon.run(fill([4, 0, 0], [4, 4, 0], 'birch_log'), fill([2, 3, -2], [6, 5, 2], 'birch_leaves'), fill([4, 0, 0], [4, 4, 0], 'birch_log'), 'give Dahye minecraft:iron_axe')
    await rcon.run(`summon item ${X + 5.5} ${Y} ${Z + 2.5} {Item:{id:"minecraft:birch_sapling",count:2}}`)
    await sleep(800)
    const r = await done('gather', { blocks: ['birch_log'], count: 5 }, 120)
    const s = await rcon.run(`execute if block ${xyz(4, 0, 0)} minecraft:birch_sapling`)
    check(s.includes('passed') && r.evidence.replanted === 1, JSON.stringify(r.evidence))
    return `${r.sec} s`
  },
  async 'no saplings when told not to'() {
    await rcon.run(fill([4, 0, 0], [4, 4, 0], 'oak_log'), fill([2, 3, -2], [6, 5, 2], 'oak_leaves'), fill([4, 0, 0], [4, 4, 0], 'oak_log'), 'give Dahye minecraft:iron_axe', 'give Dahye minecraft:oak_sapling 4')
    await sleep(800)
    const r = await done('gather', { blocks: ['oak_log'], count: 5, replant: false }, 120)
    const s = await rcon.run(`execute if block ${xyz(4, 0, 0)} minecraft:air`)
    check(s.includes('passed') && r.evidence.replanted === undefined, JSON.stringify(r.evidence))
  },
  async 'breeds two pairs of cows'() {
    await pen()
    for (let i = 0; i < 5; i++) await rcon.run(`summon cow ${X + 3 + i % 3} ${Y} ${Z - 3 + i}`)
    await rcon.run('give Dahye minecraft:wheat 8')
    await sleep(800)
    const r = await done('breed', { animal: 'cow', pairs: 2 }, 120)
    const babies = await count(`@e[type=cow,distance=..20,nbt={Age:-24000}]`) + await count(`@e[type=cow,x=${X},y=${Y},z=${Z},distance=..20,nbt=!{Age:0}]`)
    const s = await state()
    check(r.evidence.fed === 4 && r.evidence.babies === 2 && s.inv.wheat === 4, JSON.stringify([r.evidence, s.inv]))
    return `${r.sec} s, ${r.evidence.babies} calves`
  },
  async 'says so when nothing would eat'() {
    await pen()
    for (let i = 0; i < 2; i++) await rcon.run(`summon cow ${X + 3} ${Y} ${Z + i}`)
    await rcon.run('give Dahye minecraft:carrot 8')
    await sleep(800)
    const r = await run('breed', { animal: 'cow' }, 10)
    check(err(r).code === 'MISSING_MATERIAL', JSON.stringify(r.data))
  },
  async 'shears the sheep and picks up the wool'() {
    await pen()
    for (let i = 0; i < 3; i++) await rcon.run(`summon sheep ${X + 4} ${Y} ${Z - 2 + 2 * i} {Color:${i}b}`)
    await rcon.run(`summon sheep ${X - 4} ${Y} ${Z} {Sheared:1b}`, 'give Dahye minecraft:shears')
    await sleep(800)
    const r = await done('shear', {}, 120)
    const s = await state()
    const wool = Object.entries(s.inv).filter(([k]) => k.endsWith('_wool')).reduce((a, [, v]) => a + v, 0)
    check(r.evidence.sheared === 3 && wool >= 3, JSON.stringify([r.evidence, s.inv]))
    return `${r.sec} s, ${wool} wool`
  },
  async 'catches three fish'() {
    await rcon.run(fill([2, -4, -6], [14, -1, 6], 'water'), 'give Dahye minecraft:fishing_rod')
    await sleep(800)
    const r = await done('fish', { count: 3 }, 400)
    const got = Object.values(r.evidence.caught).reduce((a, b) => a + b, 0)
    check(got >= 3, JSON.stringify(r.evidence))
    return `${r.sec} s, ${r.evidence.casts} casts, ${JSON.stringify(r.evidence.caught)}`
  },
  async 'says so with no rod'() {
    const r = await run('fish', {}, 10)
    check(err(r).code === 'MISSING_TOOL', JSON.stringify(r.data))
  },
  async 'stands guard and fights what comes close'() {
    await rcon.run('difficulty easy', 'time set midnight', 'give Dahye minecraft:iron_sword', 'item replace entity Dahye armor.chest with minecraft:iron_chestplate')
    await sleep(500)
    const a = await dahye.post('/actions', { actionId: `g_${Date.now()}`, cmd: 'stand_guard', args: { range: 12, sec: 25 } })
    await sleep(1500)
    for (const dz of [-3, 3]) await rcon.run(`summon zombie ${X + 9} ${Y} ${Z + dz}`)
    await rcon.run(`summon zombie ${X - 22} ${Y} ${Z} {NoAI:1b}`) // outside the watched ground
    const r = await dahye.waitFor('guard over', e => e.type.startsWith('action_') && e.data.actionId === a.actionId, 40000)
    const s = await state()
    const left = await count(`@e[type=zombie,x=${X},y=${Y},z=${Z},distance=..30]`)
    const back = Math.hypot(s.pos[0] - X, s.pos[2] - Z)
    check(r.type === 'action_done' && r.data.evidence.killed === 2 && left === 1 && back < 2, JSON.stringify([r.data, left, s.pos]))
    return `killed ${r.data.evidence.killed}, back ${back.toFixed(1)} from the spot`
  },
  async 'picks up what a player dropped when dying'() {
    await rcon.run('gamerule keepInventory false', 'clear Tester', 'give Tester minecraft:diamond 5', 'give Tester minecraft:iron_ingot 12', 'give Tester minecraft:bread 3',
      'gamemode survival Tester', `tp Tester ${X + 7.5} ${Y} ${Z + 4.5}`)
    try {
      await sleep(1500)
      await rcon.run('kill Tester')
      const d = await dahye.waitFor('death seen', e => e.type === 'system' && e.data.event === 'player_death' && e.data.player === 'Tester', 5000)
      const r = await done('pickup', { player: 'Tester' }, 60)
      check(r.evidence.gained.diamond === 5 && r.evidence.gained.iron_ingot === 12 && r.evidence.left === 0, JSON.stringify([d.data, r.evidence]))
      return `death at ${d.data.pos}, ${r.sec} s, ${JSON.stringify(r.evidence.gained)}`
    } finally {
      await rcon.run('gamerule keepInventory true', 'gamemode creative Tester')
    }
  },
  async 'says so when nothing lies there'() {
    const r = await run('pickup', { pos: at(6, 0, 6) }, 20)
    check(err(r).code === 'NO_TARGET', JSON.stringify(r.data))
  },
  async 'finds trial chambers further off'() {
    // a walkway east, with a bell beyond what she sees at the start
    await rcon.run(`forceload add ${X} ${Z - 8} ${X + 140} ${Z + 8}`, fill([25, -1, -2], [140, -1, 2], 'stone'), fill([25, 0, -2], [140, 4, 2], 'air'), `setblock ${xyz(130, 0, 2)} trial_spawner`)
    try {
      await sleep(1500)
      const r = await done('explore', { find: 'trial_chambers', radius: 200 }, 120)
      check(r.evidence.found === 'trial_chambers' && Math.abs(r.evidence.pos[0] - (X + 130)) <= 2 && r.evidence.waypoints >= 1, JSON.stringify(r.evidence))
      return `seen from ${r.evidence.distance} blocks after ${r.sec} s`
    } finally {
      await rcon.run(`forceload remove ${X} ${Z - 8} ${X + 140} ${Z + 8}`, fill([25, -1, -2], [140, 4, 2], 'air'))
    }
  },
  async 'leaves out a known place, and says so when there is none'() {
    await rcon.run(`setblock ${xyz(10, 0, 10)} trial_spawner`)
    await sleep(800)
    const r = await run('explore', { find: 'trial_chambers', radius: 32, exclude: [at(10, 0, 10)] }, 60)
    check(err(r).code === 'NO_TARGET', JSON.stringify(r.data))
  },
  async 'milks a cow'() {
    await pen()
    await rcon.run(`summon cow ${X + 4} ${Y} ${Z}`, `summon cow ${X - 4} ${Y} ${Z} {Age:-24000}`, 'give Dahye minecraft:bucket 2')
    await sleep(800)
    const r = await done('milk', { count: 2 }, 60)
    const s = await state()
    check(r.evidence.milked === 2 && s.inv.milk_bucket === 2 && !s.inv.bucket, JSON.stringify([r.evidence, s.inv]))
    return `${r.sec} s`
  }
}, async () => {
  await dahye.post('/actions/current/cancel')
  await rcon.run(`forceload add ${X - 48} ${Z - 48} ${X + 48} ${Z + 48}`, 'difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'time set day',
    'gamemode survival Dahye', 'clear Dahye', 'effect clear Dahye', 'effect give Dahye minecraft:saturation 1 20 true', 'effect give Dahye minecraft:instant_health 1 5 true',
    `kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..60]`,
    fill([-24, -2, -24], [24, -2, 24], 'stone'), fill([-24, -1, -24], [24, -1, 24], 'grass_block'), fill([-24, 0, -24], [24, 10, 24], 'air'), `kill @e[type=item]`, `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
  await sleep(1000)
  dahye.events.length = 0
})
