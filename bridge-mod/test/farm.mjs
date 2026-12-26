// In-game tests of harvest and plant. Needs `gradlew runServer` and `gradlew runDahye`.
// Use a copy of the world: it changes rules and terrain.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 7000, Y = 100, Z = 7000, R = 20
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block, how = '') => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block} ${how}`.trim()
const set = (p, block) => `setblock ${at(...p).join(' ')} ${block}`
const is = async (p, block) => (await rcon.run(`execute if block ${at(...p).join(' ')} ${block}`)).includes('passed')

async function order(cmd, args, sec = 180) {
  const a = await dahye.post('/actions', { actionId: `f_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', ...a }
  const r = await dahye.waitFor('result', e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
  return { type: r.type, ...r.data }
}
const ok = r => check(r.type === 'action_done', JSON.stringify(r).slice(0, 600))

/** A 7 x 7 field around a water block: ripe wheat, and a row of young wheat at dz 3. */
const field = () => [fill([-3, -1, -3], [3, -1, 3], 'farmland[moisture=7]'), set([0, -1, 0], 'water'),
  fill([-3, 0, -3], [3, 0, 2], 'wheat[age=7]'), fill([-3, 0, 3], [3, 0, 3], 'wheat[age=3]'), set([0, 0, 0], 'air')]

await runCases({
  async 'harvests ripe wheat, sows it again and leaves the young'() {
    await rcon.run(...field())
    await sleep(800)
    const r = await order('harvest', { crop: 'wheat', from: at(-3, -1, -3), to: at(3, 1, 3) }) // the field only: cells of the tills case have come back at times
    ok(r)
    const e = r.evidence
    check(e.harvested.wheat === 41 && e.replanted === 41 && e.young === 7, JSON.stringify(e))
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
      if (dx === 0 && dz === 0) continue
      check(await is([dx, -1, dz], 'farmland'), `farmland trampled at ${dx},${dz}`)
      check(await is([dx, 0, dz], dz === 3 ? 'wheat[age=3]' : 'wheat[age=0]'), `wrong wheat at ${dx},${dz}`)
    }
    return `${r.sec} s, ${JSON.stringify(e).slice(0, 200)}`
  },
  async 'keeps the bottom of sugar cane'() {
    await rcon.run(fill([2, -1, -2], [2, -1, 2], 'water'), ...[-2, 0, 2].flatMap(dz => [set([3, -1, dz], 'sand'), fill([3, 0, dz], [3, 2, dz], 'sugar_cane')]))
    await sleep(800)
    const r = await order('harvest', { crop: ['sugar_cane'] })
    ok(r)
    for (const dz of [-2, 0, 2]) check(await is([3, 0, dz], 'sugar_cane') && await is([3, 1, dz], 'air'), `cane at ${dz}`)
    check(r.evidence.harvested.sugar_cane === 6 && r.evidence.gained.sugar_cane === 6, JSON.stringify(r.evidence))
    return `${r.sec} s`
  },
  async 'takes melons from stems only, and picks berries'() {
    await rcon.run(set([3, -1, 0], 'farmland'), set([4, 0, 0], 'melon'), set([3, 0, 0], 'attached_melon_stem[facing=east]'), set([-4, 0, 3], 'melon'), // the fruit first, or the stem lets go
      set([-3, -1, -3], 'grass_block'), set([-3, 0, -3], 'sweet_berry_bush[age=3]'))
    await sleep(800)
    const r = await order('harvest', {})
    ok(r)
    check(await is([4, 0, 0], 'air'), 'left the melon on the stem')
    check(await is([-4, 0, 3], 'melon'), 'broke the melon that nobody grew')
    check(await is([-3, 0, -3], 'sweet_berry_bush[age=1]'), 'berries not picked, or the bush is gone')
    check(r.evidence.gained.melon_slice >= 3 && r.evidence.gained.sweet_berries >= 2, JSON.stringify(r.evidence))
    return `${r.sec} s, ${JSON.stringify(r.evidence)}`
  },
  async 'says when nothing is ripe, and stays out of protected places'() {
    await rcon.run(...field())
    await sleep(800)
    const none = await order('harvest', { crop: 'wheat', avoid: [{ min: at(-3, -1, -3), max: at(3, 1, 2) }] })
    check(none.type === 'refused' && none.err?.code === 'NO_TARGET' && none.err.evidence.young === 7, JSON.stringify(none))
    check(await is([1, 0, 1], 'wheat[age=7]'), 'harvested in the protected place')
    return JSON.stringify(none.err.evidence)
  },
  async 'tills and sows'() {
    await rcon.run(fill([-6, -1, -1], [-2, -1, 1], 'grass_block'), set([-4, -1, 0], 'water'), 'give Dahye minecraft:iron_hoe', 'give Dahye minecraft:wheat_seeds 20')
    await sleep(800)
    const r = await order('plant', { item: 'wheat_seeds', from: at(-6, -1, -1), to: at(-2, -1, 1) })
    ok(r)
    check(r.evidence.planted === 14 && r.evidence.tilled === 14, JSON.stringify(r.evidence))
    for (let dx = -6; dx <= -2; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (dx === -4 && dz === 0) continue
      check(await is([dx, 0, dz], 'wheat'), `nothing planted at ${dx},${dz}`)
    }
    return `${r.sec} s`
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule randomTickSpeed 0', 'gamerule doTileDrops true', 'time set day',
    'gamemode survival Dahye', `execute in overworld run tp Dahye ${X + 30} ${Y + 1} ${Z}`, 'effect clear Dahye', 'effect give Dahye minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  while (!(await rcon.run(fill([-R, -3, -R], [R, -3, R], 'stone'), `execute if block ${at(R, -3, R).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-R, -2, -R], [R, -1, R], 'stone'), fill([-R, 0, -R], [R, 8, R], 'air'), 'kill @e[type=item]', 'clear Dahye',
    'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true', `tp Dahye ${X - 7 + 0.5} ${Y} ${Z + 0.5}`)
  await sleep(800)
  dahye.events.length = 0
})
