// In-game tests of going through nether and end portals, alone and after a player, and of building a nether portal.
// Needs `gradlew runServer`, `gradlew runDahye` and `gradlew runTester`. Use a copy of the world: it makes portals in it.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
const tester = new Bridge(path.join(path.dirname(fileURLToPath(import.meta.url)), '../run/tester/bridge.env'))
await dahye.listen()

const X = 4000, Y = 150, Z = 4000, R = 16
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block) => `execute in overworld run fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block}`
const state = () => dahye.get('/state')

async function run(cmd, args, sec = 60) {
  const a = await dahye.post('/actions', { actionId: `p_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done', `${cmd} ${JSON.stringify(args)}: ${JSON.stringify(r.data)}`)
  return r.data
}
async function until(what, sec, test) {
  const end = Date.now() + sec * 1000
  for (;;) {
    const s = await test()
    if (s) return s
    check(Date.now() < end, what)
    await sleep(300)
  }
}

/** A lit nether portal 6 blocks east of the start, facing her: obsidian frame 4 wide, 5 high. */
const netherPortal = () => [fill([6, 0, -1], [6, 4, 2], 'obsidian'), fill([6, 1, 0], [6, 3, 1], 'minecraft:nether_portal[axis=z]')]
/** An end portal 3 by 3, 6 blocks east, in a ring of frames. */
const endPortal = () => [fill([5, 0, -2], [9, 0, 2], 'minecraft:end_portal_frame[eye=true]'), fill([6, 0, -1], [8, 0, 1], 'minecraft:end_portal')]

async function followThrough(guard) {
  await rcon.run(...netherPortal())
  await sleep(1000)
  const a = await dahye.post('/actions', { actionId: `p_${Date.now()}_${n++}`, cmd: 'follow', args: { player: 'Tester', guard } })
  check(a.ok, JSON.stringify(a))
  await sleep(1500)
  await rcon.run(`execute in overworld run tp Tester ${X + 6.5} ${Y + 1} ${Z + 0.5}`)
  await until('Tester never went', 15, async () => (await tester.get('/state')).dim === 'the_nether')
  const s = await until('she did not follow', 30, async () => { const s = await state(); return s.dim === 'the_nether' && s })
  const t = await tester.get('/state')
  // back: the player steps out of the portal he came in by, and in again
  await sleep(2000)
  await rcon.run(`execute in the_nether run tp Tester ${t.pos[0] + 0.5} ${t.pos[1] + 6} ${t.pos[2] + 0.5}`)
  await sleep(1500)
  await rcon.run(`execute in the_nether run tp Tester ${t.pos[0] + 0.5} ${t.pos[1]} ${t.pos[2] + 0.5}`)
  await until('Tester never came back', 15, async () => (await tester.get('/state')).dim === 'overworld')
  const b = await until('she did not follow back', 30, async () => { const s = await state(); return s.dim === 'overworld' && s })
  await dahye.post('/actions/current/cancel')
  return `followed in, at ${s.pos}; and back, at ${b.pos}`
}

/** Both in the End by the fountain; the player jumps into the exit portal. With far, the player's spawn point is a long way off. */
async function followOutOfEnd(far) {
  await rcon.run(`spawnpoint Dahye ${X} ${Y + 1} ${Z}`, far ? `spawnpoint Tester ${X + 300} ${Y + 1} ${Z}` : `spawnpoint Tester ${X + 2} ${Y + 1} ${Z}`,
    'execute in the_end run tp Tester 0.5 90 6.5', 'execute in the_end run tp Dahye 0.5 90 8.5',
    'effect give Tester minecraft:slow_falling 10 0 true', 'effect give Dahye minecraft:slow_falling 10 0 true')
  await until('never landed', 20, async () => { const [a, b] = [await state(), await tester.get('/state')]; return a.dim === 'the_end' && a.pos[1] < 80 && b.pos[1] < 80 })
  await sleep(2000)
  dahye.events.length = 0
  const a = await dahye.post('/actions', { actionId: `p_${Date.now()}_${n++}`, cmd: 'follow', args: { player: 'Tester', guard: far } })
  check(a.ok, JSON.stringify(a))
  await sleep(2000)
  const t0 = Date.now()
  await rcon.run('execute in the_end run tp Tester 2.5 75 0.5') // jumps into the fountain
  await until('Tester never left', 15, async () => (await tester.get('/state')).dim === 'overworld')
  const s = await until('she did not follow', 25, async () => { const s = await state(); return s.dim === 'overworld' && s })
  const sec = (Date.now() - t0) / 1000
  if (!far) {
    await sleep(3000)
    const [d, t] = [await state(), await tester.get('/state')]
    const dist = Math.hypot(d.pos[0] - t.pos[0], d.pos[2] - t.pos[2])
    await dahye.post('/actions/current/cancel')
    check(dist < 6, `out after ${sec.toFixed(1)} s, but ${dist.toFixed(1)} from the player`)
    return `out after ${sec.toFixed(1)} s, ${dist.toFixed(1)} from the player`
  }
  const r = await until('she did not say she lost them', 20, async () => dahye.events.find(e => e.type === 'action_fail'))
  check(r.data.err.code === 'PLAYER_OUT_OF_RANGE' && r.data.err.evidence.afterEndExit, JSON.stringify(r.data))
  return `out after ${sec.toFixed(1)} s, said so ${((r.ts ?? Date.now()) - t0) / 1000 | 0} s after the player left`
}

await runCases({
  async 'goes to the nether through a portal and back'() {
    await rcon.run(...netherPortal())
    await sleep(1000)
    const there = await done('goto', { dim: 'the_nether' }, 90)
    const s = await state()
    check(s.dim === 'the_nether' && there.evidence.dim === 'the_nether', JSON.stringify([s.dim, there]))
    check(dahye.events.some(e => e.type === 'system' && e.data.event === 'dimension' && e.data.dim === 'the_nether'), 'no dimension event')
    const back = await done('goto', { dim: 'overworld' }, 90)
    const b = await state()
    const d = Math.hypot(b.pos[0] - X - 6, b.pos[2] - Z)
    check(b.dim === 'overworld' && d < 8, `back in ${b.dim} at ${b.pos}, ${d.toFixed(1)} from the portal ${JSON.stringify(back)}`)
    return `${there.sec} s there, ${back.sec} s back`
  },
  async 'goes to a place in the nether'() {
    await rcon.run(...netherPortal())
    await sleep(1000)
    const there = await done('goto', { dim: 'the_nether' }, 90)
    const p = there.evidence.pos
    const target = [p[0] + 4, p[1], p[2]]
    await rcon.run(`execute in the_nether run fill ${p[0] + 2} ${p[1] - 1} ${p[2] - 1} ${p[0] + 5} ${p[1] - 1} ${p[2] + 1} obsidian`,
      `execute in the_nether run fill ${p[0] + 2} ${p[1]} ${p[2] - 1} ${p[0] + 5} ${p[1] + 2} ${p[2] + 1} air`)
    await done('goto', { dim: 'overworld' }, 90)
    const r = await done('goto', { dim: 'the_nether', pos: target, range: 1 }, 120)
    check(r.evidence.dim === 'the_nether' && r.evidence.dist <= 1.5, JSON.stringify(r))
    return `${r.sec} s`
  },
  async 'goes to the end and leaves through the exit portal'() {
    await rcon.run(...endPortal())
    await sleep(1000)
    const there = await done('goto', { dim: 'the_end' }, 60)
    check((await state()).dim === 'the_end', 'not in the end')
    // the platform floats away from the island: start the way home next to the fountain
    await rcon.run('execute in the_end run tp Dahye 0 90 6', 'effect give Dahye minecraft:slow_falling 10 0 true')
    await until('never landed', 15, async () => (await state()).pos[1] < 80 && (await state()).inWorld && (await sleep(1500), true))
    const back = await done('goto', { dim: 'overworld' }, 120)
    check((await state()).dim === 'overworld', 'still not home ' + JSON.stringify(back))
    return `${there.sec} s there, ${back.sec} s back`
  },
  async 'follows the player into the nether and back'() {
    return followThrough(false)
  },
  async 'guards the player into the nether and back'() {
    return followThrough(true)
  },
  async 'follows the player into the end and out through the exit portal'() {
    return followOutOfEnd(false)
  },
  async 'guards the player out of the end, though they come out far apart'() {
    return followOutOfEnd(true)
  },
  async 'says so when there is no portal'() {
    await rcon.run('give Dahye minecraft:obsidian 3')
    await sleep(300)
    const r = await run('goto', { dim: 'the_nether' }, 20)
    check(r.data.err?.code === 'NO_PORTAL' && r.data.err?.evidence?.canBuild === false && r.data.err?.evidence?.obsidian === 3, JSON.stringify(r.data))
  },
  async 'builds a portal only when told the player agreed'() {
    await rcon.run('give Dahye minecraft:obsidian 14', 'give Dahye minecraft:flint_and_steel')
    await sleep(300)
    const no = await run('build_portal', {}, 10)
    check(no.data.err?.code === 'NEEDS_CONFIRMATION', JSON.stringify(no.data))
    const r = await done('build_portal', { confirmed: true }, 60)
    const lit = (await rcon.run(`execute in overworld if block ${r.evidence.pos.join(' ')} minecraft:nether_portal`)).includes('passed')
    const left = (await state()).inv.obsidian ?? 0
    check(lit && left === 0, `lit ${lit}, obsidian left ${left}, ${JSON.stringify(r)}`)
    const there = await done('goto', { dim: 'the_nether' }, 60)
    return `${r.sec} s to build, then through it in ${there.sec} s`
  }
}, async () => {
  await dahye.post('/actions/current/cancel')
  await rcon.run('difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule keepInventory true', 'time set day',
    'gamemode survival Dahye', 'gamemode survival Tester', `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X - 4} ${Y + 1} ${Z + 3}`)
  await until('not home', 20, async () => (await state()).dim === 'overworld' && (await tester.get('/state')).dim === 'overworld')
  while (!(await rcon.run(fill([-R, -3, -R], [R, -1, R], 'stone'), `execute in overworld if block ${at(R, -1, R).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-R, 0, -R], [R, 8, R], 'air'), 'kill @e[type=item]', 'clear Dahye', 'clear Tester', 'effect clear Dahye', 'effect clear Tester',
    'give Dahye minecraft:cobblestone 16', 'give Dahye minecraft:iron_pickaxe', 'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:fire_resistance 600 0 true', 'effect give Tester minecraft:fire_resistance 600 0 true',
    'effect give Tester minecraft:resistance 600 4 true', 'effect give Dahye minecraft:resistance 600 2 true',
    `execute in overworld run tp Dahye ${X + 0.5} ${Y} ${Z + 0.5} -90 0`, `execute in overworld run tp Tester ${X - 3.5} ${Y} ${Z + 3.5}`)
  await sleep(1500)
  dahye.events.length = 0
})
