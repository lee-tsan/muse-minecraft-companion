// In-game test of her as a bodyguard: she follows a player over rough ground and deals with what attacks the player.
// Needs `gradlew runServer`, `runDahye` and `runTester`. Use a copy of the world: it changes rules and terrain.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
const tester = new Bridge(path.join(path.dirname(fileURLToPath(import.meta.url)), '../run/tester/bridge.env'))
await dahye.listen()

const X = 9000, Y = 100, Z = 9000, L = 60, W = 8
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block, how = '') => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block} ${how}`.trim()
const near = async () => { const [a, b] = [await dahye.get('/state'), await tester.get('/state')]; return Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]) }

/** The Tester walks the course while she follows; returns how far behind she was at worst and at the end. */
async function walk(midway) {
  const f = await dahye.post('/actions', { actionId: `g_${Date.now()}`, cmd: 'follow', args: { player: 'Tester' } })
  check(f.ok, JSON.stringify(f))
  await sleep(1500)
  const w = await tester.post('/actions', { actionId: `w_${Date.now()}`, cmd: 'goto', args: { pos: at(L - 4, 0, 0), range: 1 } })
  check(w.ok, JSON.stringify(w))
  let worst = 0, t = Date.now(), done = false, mid = false
  while (Date.now() - t < 90000) {
    const s = await tester.get('/state')
    if (!mid && s.pos[0] >= X + L / 2) {
      mid = true
      await midway?.()
    }
    worst = Math.max(worst, await near())
    if (tester.events?.length === undefined && !s.action) { done = true; break }
    if (!s.action) { done = true; break }
    await sleep(500)
  }
  check(done, 'the player did not arrive')
  const tt = (Date.now() - t) / 1000
  await sleep(6000)
  const end = await near()
  const hp = (await dahye.get('/state')).hp
  await dahye.post('/actions/current/cancel')
  return { worst: Math.round(worst), end: Math.round(end), walk: tt, hp }
}

await runCases({
  async 'keeps up over a stream, a ditch and a wall'() {
    const r = await walk()
    check(r.end <= 6, JSON.stringify(r))
    return JSON.stringify(r)
  },
  async 'deals with a zombie that goes for the player on the way'() {
    await rcon.run('difficulty normal')
    const r = await walk(async () => {
      const s = await tester.get('/state')
      await rcon.run(`summon zombie ${s.pos[0] + 3} ${Y} ${s.pos[2] + 1} {Tags:["prey"],PersistenceRequired:1b}`)
    })
    const left = await rcon.run('execute if entity @e[tag=prey]')
    check(!left.includes('passed') && r.end <= 8, JSON.stringify(r) + ' ' + left)
    return JSON.stringify(r)
  },
  async 'does not jump off a cliff after a mob that fell down it'() {
    // an opening in the side wall, the player near it, a zombie between them and the edge
    await rcon.run(fill([16, -1, W + 1], [24, 1, W + 1], 'air'), `tp Tester ${X + 20.5} ${Y} ${Z + W - 2.5}`, 'difficulty normal')
    await sleep(500)
    const f = await dahye.post('/actions', { actionId: `c_${Date.now()}`, cmd: 'follow', args: { player: 'Tester' } })
    check(f.ok, JSON.stringify(f))
    await sleep(2500)
    await rcon.run(`summon zombie ${X + 18.5} ${Y} ${Z + W + 0.5} {Tags:["prey"],PersistenceRequired:1b}`)
    let fighting = false
    for (let i = 0; i < 40 && !fighting; i++) {
      await sleep(250)
      fighting = dahye.events.some(e => e.type === 'reflex' || e.data?.kind === 'hostile' || e.data?.state === 'start') || (await dahye.get('/state')).action?.progress?.target != null
      const z = await rcon.run('execute as @e[tag=prey] if entity @s[distance=..3] run say near')
      fighting ||= /near/.test(z)
      const d = await rcon.run(`execute as Dahye at @s if entity @e[tag=prey,distance=..3]`)
      fighting ||= d.includes('passed')
    }
    // the zombie goes over the edge
    await rcon.run(`tp @e[tag=prey] ${X + 18.5} ${Y - 24} ${Z + W + 3.5}`)
    let lowest = Infinity
    for (let i = 0; i < 16; i++) {
      await sleep(500)
      lowest = Math.min(lowest, (await dahye.get('/state')).pos[1])
    }
    const d = await near()
    await dahye.post('/actions/current/cancel')
    check(lowest >= Y - 1 && d < 8, `lowest y ${lowest}, ${d.toFixed(1)} from the player, engaged ${fighting}`)
    return `stayed up, ${d.toFixed(1)} from the player (engaged ${fighting})`
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule naturalRegeneration true', 'time set day',
    'gamemode survival Dahye', 'gamemode survival Tester', `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X + 2} ${Y + 1} ${Z}`,
    'effect clear Dahye', 'effect clear Tester')
  await dahye.post('/actions/current/cancel')
  await tester.post('/actions/current/cancel')
  while (!(await rcon.run(fill([-4, -3, -W], [L, -3, W], 'stone'), `execute if block ${at(L, -3, W).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-4, -2, -W], [L, -1, W], 'grass_block'), fill([-4, 0, -W], [L, 8, W], 'air'), 'kill @e[type=!player]', `fill ${X + 10} ${Y - 25} ${Z + W - 2} ${X + 30} ${Y - 18} ${Z + W + 10} air`, `fill ${X + 10} ${Y - 26} ${Z + W - 2} ${X + 30} ${Y - 26} ${Z + W + 10} water`,
    // a stream that flows across the way
    fill([14, -1, -W], [16, -1, W], 'water'), fill([14, -1, -W], [16, -1, -W], 'stone'), `setblock ${at(15, 0, -W + 1).join(' ')} water`,
    // a ditch two deep and a wall to climb round
    fill([28, -2, -W], [29, -1, W], 'air'), fill([42, 0, -W], [42, 2, W - 2], 'cobblestone'),
    // walls along both sides: the course is in the air, and a mob knocked off it would fall out of the test
    fill([-4, -1, -W - 1], [L, 1, -W - 1], 'cobblestone_wall'), fill([-4, -1, W + 1], [L, 1, W + 1], 'cobblestone_wall'),
    'clear Dahye', 'item replace entity Dahye weapon.mainhand with minecraft:iron_sword', 'effect give Dahye minecraft:instant_health 1 5 true',
    'effect give Tester minecraft:instant_health 1 5 true', 'effect give Tester minecraft:resistance 60 3 true',
    `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`, `tp Tester ${X + 2.5} ${Y} ${Z + 0.5}`)
  await sleep(1500)
  dahye.events.length = 0
})
