// In-game tests of flying with an elytra and firework rockets.
// Needs `gradlew runServer`, `gradlew runDahye` and `gradlew runTester`. Use a copy of the world: it changes terrain.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
const tester = new Bridge(path.join(path.dirname(fileURLToPath(import.meta.url)), '../run/tester/bridge.env'))
await dahye.listen()
await tester.listen()

const X = 6000, Y = 200, Z = 6000, FAR = 240
let n = 0
const state = () => dahye.get('/state')

async function run(who, cmd, args, sec = 60) {
  const a = await who.post('/actions', { actionId: `f_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return who.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
const pad = (x, z, y = Y - 1) => `fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y} ${z + 3} smooth_stone`
const kit = who => [`clear ${who}`, `give ${who} minecraft:elytra`, `give ${who} minecraft:firework_rocket 32`, `item replace entity ${who} armor.chest with minecraft:iron_chestplate`]

await runCases({
  async 'flies to a place and lands without getting hurt'() {
    await rcon.run(...kit('Dahye'))
    await sleep(500)
    const r = await run(dahye, 'fly', { pos: [X + FAR, Y, Z + 40] }, 180)
    check(r.type === 'action_done', JSON.stringify(r.data))
    const s = await state()
    const f = r.data.evidence.flight
    check(f.lowestHp >= 19 && f.chest === 'iron_chestplate' && s.hp >= 19, JSON.stringify(r.data))
    return `${f.sec} s for ${Math.round(Math.hypot(FAR, 40))} blocks, ${f.rockets} rockets, lowest hp ${f.lowestHp}, at ${r.data.evidence.pos}`
  },
  async 'takes off from low ground under trees'() {
    // a platform 20 blocks lower with leaves around but open sky above her
    await rcon.run(`fill ${X - 6} ${Y - 21} ${Z - 6} ${X + 6} ${Y - 21} ${Z + 6} grass_block`, `fill ${X - 6} ${Y - 20} ${Z - 6} ${X + 6} ${Y - 14} ${Z + 6} oak_leaves[persistent=true] hollow`,
      `fill ${X - 1} ${Y - 14} ${Z - 1} ${X + 1} ${Y - 14} ${Z + 1} air`, `fill ${X - 5} ${Y - 20} ${Z - 5} ${X + 5} ${Y - 15} ${Z + 5} air`, ...kit('Dahye'), `tp Dahye ${X + 0.5} ${Y - 20} ${Z + 0.5}`)
    await sleep(1000)
    const r = await run(dahye, 'fly', { pos: [X + FAR, Y, Z] }, 180)
    check(r.type === 'action_done' || r.data.err?.code === 'BLOCKED', JSON.stringify(r.data))
    return r.type === 'action_done' ? `${r.data.evidence.flight.sec} s` : `said so: ${r.data.err.msg}`
  },
  async 'says so with no rockets'() {
    await rcon.run('clear Dahye', 'give Dahye minecraft:elytra')
    await sleep(300)
    const r = await run(dahye, 'fly', { pos: [X + FAR, Y, Z] }, 10)
    const err = r.data.err ?? r.data
    check(err.code === 'MISSING_MATERIAL' && JSON.stringify(err.evidence).includes('firework_rocket'), JSON.stringify(r.data))
  },
  async 'flies after a player who flies off, and lands with them'() {
    await rcon.run(...kit('Dahye'), ...kit('Tester'))
    await sleep(500)
    await run(dahye, 'follow', { player: 'Tester' }, 2).catch(() => {})
    const t0 = Date.now()
    const tr = run(tester, 'fly', { pos: [X + FAR, Y, Z - 40] }, 180)
    let s, flew = false
    for (let i = 0; i < 300; i++) {
      await sleep(500)
      s = await state()
      flew ||= s.pose === 'fall_flying' || s.fallFlying || s.pos[1] > Y + 10
      if (flew && s.pos[0] > X + FAR - 12 && Math.abs(s.pos[1] - Y) < 2) break
    }
    const t = await tr
    await sleep(4000)
    s = await state()
    await dahye.post('/actions/current/cancel')
    const d = Math.hypot(s.pos[0] - (X + FAR), s.pos[2] - (Z - 40))
    check(t.type === 'action_done' && flew && d < 12 && s.hp >= 19, `tester ${t.type}, flew ${flew}, ${d.toFixed(1)} away, hp ${s.hp}, at ${s.pos}`)
    return `${((Date.now() - t0) / 1000).toFixed(1)} s, ${d.toFixed(1)} blocks from where they landed`
  }
}, async () => {
  await dahye.post('/actions/current/cancel')
  await tester.post('/actions/current/cancel')
  await rcon.run('difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule keepInventory true', 'time set day',
    `forceload add ${X - 8} ${Z - 8} ${X + 8} ${Z + 8}`, `forceload add ${X + FAR - 4} ${Z - 44} ${X + FAR + 4} ${Z + 44}`,
    'gamemode survival Dahye', 'gamemode survival Tester', 'effect clear Dahye', 'effect clear Tester', pad(X, Z), pad(X + FAR, Z + 40), pad(X + FAR, Z), pad(X + FAR, Z - 40),
    `fill ${X - 6} ${Y} ${Z - 6} ${X + 6} ${Y + 12} ${Z + 6} air`, `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5} -90 0`, `tp Tester ${X - 1.5} ${Y} ${Z + 2.5} -90 0`,
    'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Tester minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true')
  await sleep(1500)
  dahye.events.length = 0
})
