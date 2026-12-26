// In-game tests of gathering without harm to buildings. Needs `gradlew runServer` and `gradlew runDahye`.
// Use a copy of the world: it changes rules and terrain.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 6000, Y = 100, Z = 6000, R = 24
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block, how = '') => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block} ${how}`.trim()
const set = (p, block) => `setblock ${at(...p).join(' ')} ${block}`
const is = async (p, block) => (await rcon.run(`execute if block ${at(...p).join(' ')} minecraft:${block}`)).includes('passed')

/** An oak with real leaves on dirt. */
const tree = (dx, dz, h = 4) => [set([dx, -1, dz], 'dirt'), fill([dx, 0, dz], [dx, h - 1, dz], 'oak_log'),
  fill([dx - 2, h - 2, dz - 2], [dx + 2, h, dz + 2], 'oak_leaves[persistent=false]', 'replace air')]
/** A hut of planks with log corners, the way houses are often built. */
const hut = (x0, z0) => [fill([x0, 0, z0], [x0 + 4, 3, z0 + 4], 'oak_planks', 'hollow'),
  ...[[0, 0], [4, 0], [0, 4], [4, 4]].map(([a, b]) => fill([x0 + a, 0, z0 + b], [x0 + a, 3, z0 + b], 'oak_log'))]

async function gather(args, sec = 120) {
  const a = await dahye.post('/actions', { actionId: `g_${Date.now()}_${n++}`, cmd: 'gather', args })
  check(a.ok, JSON.stringify(a))
  const r = await dahye.waitFor('result', e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
  return { type: r.type, ...r.data }
}
const hutStands = async (x0, z0) => {
  for (const [a, b] of [[0, 0], [4, 0], [0, 4], [4, 4]]) for (let y = 0; y <= 3; y++) check(await is([x0 + a, y, z0 + b], 'oak_log'), `hut corner ${a},${y},${b} is gone`)
}

await runCases({
  async 'cuts trees but leaves the log corners of a hut'() {
    // the hut is nearer, and one tree grows right next to it
    await rcon.run(...hut(3, -2), ...tree(10, 0), ...tree(-8, 5), ...tree(1, 8))
    await sleep(1000)
    const r = await gather({ blocks: ['oak_log'], count: 12 })
    check(r.type === 'action_done' && r.evidence.gained >= 12, JSON.stringify(r).slice(0, 500))
    await hutStands(3, -2)
    check(r.evidence.leftBuilt >= 4, 'did not notice the hut: ' + JSON.stringify(r.evidence))
    return `${r.sec} s, ${JSON.stringify(r.evidence)}`
  },
  async 'keeps out of protected places'() {
    await rcon.run(...tree(4, 0), ...tree(-4, 0), ...tree(0, 12))
    await sleep(1000)
    const r = await gather({ blocks: ['oak_log'], count: 4, avoid: [{ min: at(-6, -1, -3), max: at(6, 6, 3) }] })
    check(r.type === 'action_done', JSON.stringify(r).slice(0, 500))
    for (const dx of [4, -4]) for (let y = 0; y < 4; y++) check(await is([dx, y, 0], 'oak_log'), `cut the protected tree at ${dx}`)
    return `${r.sec} s`
  },
  async 'leaves stone that is part of a wall'() {
    // a stone wall with a glass window and a door, beside plain stone ground to take from
    await rcon.run(fill([4, 0, -3], [4, 3, 3], 'stone'), set([4, 1, 0], 'glass'), set([4, 1, 1], 'glass'), set([4, 0, -2], 'oak_door[half=lower]'), set([4, 1, -2], 'oak_door[half=upper]'),
      fill([-12, -1, -12], [-4, -1, -4], 'stone'), 'give Dahye minecraft:stone_pickaxe')
    await sleep(1000)
    const r = await gather({ blocks: ['stone'], item: 'cobblestone', count: 6 })
    check(r.type === 'action_done', JSON.stringify(r).slice(0, 500))
    for (const p of [[4, 0, 0], [4, 2, 0], [4, 0, 1], [4, 2, 1], [4, 1, -1], [4, 2, -2], [4, 1, 2], [4, 0, -1]]) check(await is(p, 'stone'), `took wall stone at ${p}`)
    return `${r.sec} s, ${JSON.stringify(r.evidence)}`
  },
  async 'goes on with the next tree when one cannot be reached'() {
    // the nearest tree stands in a box of bedrock
    await rcon.run(...tree(4, 0), fill([1, -1, -3], [7, 6, 3], 'bedrock', 'outline'), ...tree(-10, 0), ...tree(-10, 8))
    await sleep(1000)
    const r = await gather({ blocks: ['oak_log'], count: 6 }, 180)
    check(r.type === 'action_done', JSON.stringify(r).slice(0, 600))
    check(r.evidence.skipped?.length > 0, 'nothing skipped: ' + JSON.stringify(r.evidence))
    return `${r.sec} s, ${JSON.stringify(r.evidence)}`
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule doTileDrops true', 'time set day',
    'gamemode survival Dahye', `execute in overworld run tp Dahye ${X + 30} ${Y + 1} ${Z}`, 'effect clear Dahye', 'effect give Dahye minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  while (!(await rcon.run(fill([-R, -3, -R], [R, -3, R], 'stone'), `execute if block ${at(R, -3, R).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-R, -2, -R], [R, -1, R], 'stone'), fill([-R, 0, -R], [R, 12, R], 'air'), 'kill @e[type=item]', 'clear Dahye', 'give Dahye minecraft:iron_axe',
    'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true', `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
  await sleep(800)
  dahye.events.length = 0
})
