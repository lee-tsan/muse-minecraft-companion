// In-game tests of water in the way: streams in caves, flooded passages, diving. Needs `gradlew runServer` and `gradlew runDahye`.
// Use a copy of the world: it changes rules and terrain.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 4000, Y = 120, Z = 4000, R = 24
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block) => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block}`
const set = (p, block) => `setblock ${at(...p).join(' ')} ${block}`
const put = (dx, dy, dz) => `tp Dahye ${X + dx + 0.5} ${Y + dy} ${Z + dz + 0.5}`
const state = () => dahye.get('/state')

async function walk(args, sec = 60) {
  const a = await dahye.post('/actions', { actionId: `w_${Date.now()}_${n++}`, cmd: 'goto', args })
  check(a.ok, JSON.stringify(a))
  let low = { hp: 20, air: 20 }
  const end = Date.now() + sec * 1000
  for (;;) {
    const s = await state()
    low = { hp: Math.min(low.hp, s.hp), air: Math.min(low.air, s.air ?? 20) }
    const r = dahye.events.find(e => e.type.startsWith('action_') && e.data.actionId === a.actionId)
    if (r) return { ...r.data, type: r.type, low, at: s.pos }
    check(Date.now() < end, `not there after ${sec} s, at ${s.pos}`)
    await sleep(200)
  }
}
const arrived = r => check(r.type === 'action_done', JSON.stringify(r).slice(0, 400))
const say = r => `${r.sec} s, lowest hp ${r.low.hp}, lowest air ${r.low.air}`

/** Rock with a tunnel 1 wide and 2 high along x, from dx -10 to 10. */
const tunnel = () => [fill([-12, -1, -3], [12, 3, 3], 'stone'), fill([-10, 0, 0], [10, 1, 0], 'air')]

await runCases({
  async 'walks through a stream that crosses a cave tunnel'() {
    // water runs out of the wall and across the floor, as in the player's caves
    await rcon.run(...tunnel(), fill([0, 0, 1], [0, 0, 2], 'air'), set([0, 0, 2], 'water'), fill([0, -1, -1], [0, -1, -2], 'air'), put(-9, 0, 0))
    await sleep(2500) // let it flow
    const r = await walk({ pos: at(9, 0, 0) })
    arrived(r)
    return say(r)
  },
  async 'walks through flowing water from a spring in the floor'() {
    await rcon.run(...tunnel(), set([0, 0, 0], 'water'), put(-9, 0, 0))
    await sleep(2500)
    const r = await walk({ pos: at(9, 0, 0) })
    arrived(r)
    return say(r)
  },
  async 'wades through a brook outdoors'() {
    // a brook 3 wide that runs down a slope between two walls, the only way across
    await rcon.run(fill([-12, -1, -12], [12, -1, 12], 'stone'), fill([-12, 0, -2], [12, 3, -2], 'stone'), fill([-12, 0, 2], [12, 3, 2], 'stone'),
      fill([-12, 0, -1], [-12, 3, 1], 'stone'), fill([12, 0, -1], [12, 3, 1], 'stone'), fill([-1, -1, -12], [1, -1, 12], 'stone'),
      ...[-1, 0, 1].map(dx => set([dx, 0, -11], 'water')), fill([-1, 0, -2], [1, 1, -2], 'air'), fill([-1, 0, 2], [1, 1, 2], 'air'), put(-10, 0, 0))
    await sleep(4000)
    const r = await walk({ pos: at(10, 0, 0) })
    arrived(r)
    return say(r)
  },
  async 'dives through a flooded passage'() {
    // two rooms; the only way between them goes 3 blocks under water below a wall
    await rcon.run(fill([-8, -5, -3], [8, 4, 3], 'stone'), fill([-7, 0, -2], [-2, 3, 2], 'air'), fill([2, 0, -2], [7, 3, 2], 'air'),
      fill([-3, -4, 0], [3, -1, 0], 'water'), fill([-3, -4, 0], [-3, -1, 0], 'water'), fill([3, -4, 0], [3, -1, 0], 'water'), fill([-2, 0, 0], [2, 3, 0], 'stone'), put(-6, 0, 0))
    await sleep(1500)
    const r = await walk({ pos: at(6, 0, 0) })
    arrived(r)
    check(r.low.hp === 20, 'hurt: ' + say(r))
    return say(r)
  },
  async 'fetches from the bottom of a pool and comes back up'() {
    await rcon.run(fill([-6, -9, -6], [6, -1, 6], 'stone'), fill([-4, -8, -4], [4, -1, 4], 'water'), put(-5, 0, -5))
    await sleep(1500)
    const down = await walk({ pos: at(0, -8, 0), range: 1 })
    arrived(down)
    const up = await walk({ pos: at(-5, 0, -5) })
    arrived(up)
    check(down.low.hp === 20 && up.low.hp === 20, 'hurt: ' + say(down) + '; ' + say(up))
    return `down ${say(down)}; up ${say(up)}`
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule naturalRegeneration true', 'gamerule doTileDrops true', 'time set day',
    'gamemode survival Dahye', `execute in overworld run tp Dahye ${X + 30} ${Y + 1} ${Z}`, 'effect clear Dahye', 'effect give Dahye minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  while (!(await rcon.run(fill([-R, -10, -R], [R, -10, R], 'stone'), `execute if block ${at(R, -10, R).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-R, -9, -R], [R, -1, R], 'stone'), fill([-R, 0, -R], [R, 10, R], 'air'), 'kill @e[type=item]', 'clear Dahye', 'give Dahye minecraft:iron_pickaxe',
    'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true', `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
  await sleep(800)
  dahye.events.length = 0
})
