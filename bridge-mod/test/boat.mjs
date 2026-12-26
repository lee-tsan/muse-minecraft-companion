// In-game tests of crossing water by boat and of flying with an elytra and rockets.
// Needs `gradlew runServer`, `gradlew runDahye` and `gradlew runTester`. Use a copy of the world: it changes terrain.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
const tester = new Bridge(path.join(path.dirname(fileURLToPath(import.meta.url)), '../run/tester/bridge.env'))
await dahye.listen()

const X = 5000, Y = 150, Z = 5000
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block) => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block}`
const state = () => dahye.get('/state')

async function run(cmd, args, sec = 60, who = dahye) {
  const a = await who.post('/actions', { actionId: `b_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return who.waitFor ? who.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000) : a
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done', `${cmd} ${JSON.stringify(args)}: ${JSON.stringify(r.data)}`)
  return r.data
}

/** A lake 40 wide between two shores, walled at both ends so that walking round is a long way. */
async function lake(wide = 40) {
  await rcon.run(fill([-8, -4, -24], [wide + 14, -2, 24], 'stone'), fill([-8, -1, -24], [wide + 14, -1, 24], 'grass_block'),
    fill([4, -1, -24], [4 + wide, -1, 24], 'water'), fill([-8, 0, -24], [wide + 14, 6, 24], 'air'))
  await sleep(1500)
}

await runCases({
  async 'crosses a lake by boat and takes the boat along'() {
    await lake()
    await rcon.run('give Dahye minecraft:oak_boat')
    await sleep(500)
    const t0 = Date.now()
    const r = await done('goto', { pos: at(54, 0, 0) }, 120)
    const s = await state()
    check(r.evidence.boat && (s.inv.oak_boat ?? 0) === 1 && !s.inWater, `${JSON.stringify(r)}, boats ${s.inv.oak_boat}`)
    return `${((Date.now() - t0) / 1000).toFixed(1)} s, landed at ${r.evidence.boat.to}`
  },
  async 'control: the same lake swimming'() {
    await lake()
    await rcon.run('give Dahye minecraft:oak_boat')
    await sleep(500)
    const t0 = Date.now()
    const r = await done('goto', { pos: at(54, 0, 0), boat: false }, 180)
    check(!r.evidence.boat, JSON.stringify(r))
    return `${((Date.now() - t0) / 1000).toFixed(1)} s`
  },
  async 'uses a boat that is already on the water'() {
    await lake()
    await rcon.run(`summon minecraft:boat ${X + 5.5} ${Y - 0.5} ${Z + 0.5}`)
    await sleep(1000)
    const r = await done('goto', { pos: at(54, 0, 0) }, 120)
    check(r.evidence.boat, JSON.stringify(r))
    return `landed at ${r.evidence.boat.to}`
  },
  async 'gets into the player boat and out again when following'() {
    await lake()
    await rcon.run(`summon minecraft:boat ${X + 5.5} ${Y - 0.5} ${Z + 3.5}`, `tp Tester ${X + 5.5} ${Y} ${Z + 3.5}`)
    await sleep(500)
    await rcon.run('ride Tester mount @e[type=minecraft:boat,limit=1,sort=nearest]')
    await run('follow', { player: 'Tester' }, 3).catch(() => {})
    let riding = ''
    for (let i = 0; i < 30 && !/UUID|\[I;/.test(riding); i++) {
      await sleep(300)
      riding = await rcon.run('execute as Dahye on vehicle on passengers if entity @s[name=Tester] run data get entity @s UUID')
    }
    check(/\[I;/.test(riding), `not in the boat with Tester: ${riding}`)
    await rcon.run('ride Tester dismount', `tp Tester ${X + 1.5} ${Y} ${Z + 4.5}`)
    await sleep(3000)
    const still = await rcon.run('execute as Dahye on vehicle run data get entity @s UUID')
    check(!/\[I;/.test(still), `still in the boat: ${still}`)
    await dahye.post('/actions/current/cancel')
  },
  async 'takes her boat after a player who rows away, and lands with them'() {
    await lake()
    await rcon.run('give Dahye minecraft:oak_boat', `summon minecraft:boat ${X + 30.5} ${Y - 0.5} ${Z + 0.5}`, `tp Tester ${X + 30.5} ${Y} ${Z + 0.5}`)
    await sleep(500)
    await rcon.run('ride Tester mount @e[type=minecraft:boat,limit=1,sort=nearest]')
    const t0 = Date.now()
    await run('follow', { player: 'Tester' }, 3).catch(() => {})
    let s, near = 0
    for (let i = 0; i < 80; i++) {
      await sleep(500)
      s = await state()
      if (s.pos[0] > X + 20 && /\[I;/.test(await rcon.run('execute as Dahye on vehicle run data get entity @s UUID'))) { near = (Date.now() - t0) / 1000; break }
    }
    check(near, `did not row after them: at ${s.pos}`)
    await rcon.run('ride Tester dismount', `tp Tester ${X + 50.5} ${Y} ${Z + 0.5}`)
    for (let i = 0; i < 80 && ((s = await state()).pos[0] < X + 45 || !s.inv.oak_boat); i++) await sleep(500)
    await dahye.post('/actions/current/cancel')
    s = await state()
    check(s.pos[0] >= X + 45 && (s.inv.oak_boat ?? 0) === 1, `at ${s.pos}, boats ${s.inv.oak_boat} ${JSON.stringify(dahye.events.filter(e => e.type.startsWith('action_')).map(e => e.data.err ?? e.type))}`)
    return `on the water after them in ${near.toFixed(1)} s; ashore with the boat at ${s.pos}`
  },  async 'walks over a pond without bothering with the boat'() {
    await lake(6)
    await rcon.run('give Dahye minecraft:oak_boat')
    await sleep(500)
    const r = await done('goto', { pos: at(20, 0, 0) }, 60)
    check(!r.evidence.boat, JSON.stringify(r))
  }
}, async () => {
  await dahye.post('/actions/current/cancel')
  await rcon.run('difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule keepInventory true', 'time set day',
    'gamemode survival Dahye', 'gamemode survival Tester', fill([-10, -4, -26], [70, -2, 26], 'stone'), fill([-10, -1, -26], [70, -1, 26], 'grass_block'),
    `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X - 6} ${Y + 1} ${Z + 6}`,
    'kill @e[type=minecraft:boat]', 'kill @e[type=item]', 'clear Dahye', 'clear Tester', 'effect clear Dahye',
    'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true')
  await sleep(500)
  await rcon.run(fill([-10, -4, -26], [70, -2, 26], 'stone'), fill([-10, -1, -26], [70, -1, 26], 'grass_block'), fill([-10, 0, -26], [70, 8, 26], 'air'),
    `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5} -90 0`, `tp Tester ${X - 5.5} ${Y} ${Z + 6.5}`)
  await sleep(1200)
  dahye.events.length = 0
})
