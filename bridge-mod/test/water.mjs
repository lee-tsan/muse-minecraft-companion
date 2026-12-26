// In-game water and lava rescue tests. Start `gradlew runServer` and `gradlew runDahye` first.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

// A stone tank in the air: water from y=110 up to y=129, rim to stand on at y=130
const X = 1000, Z = 1000
async function tank(top = 129) {
  await rcon.run(
    `execute in overworld run tp Dahye ${X + 12} 140 ${Z + 12}`,
    `effect give Dahye minecraft:slow_falling 6 0 true`)
  await sleep(4000) // the air refills here
  await rcon.run(
    `fill ${X} 104 ${Z} ${X + 24} 119 ${Z + 24} minecraft:stone`,
    `fill ${X} 120 ${Z} ${X + 24} 135 ${Z + 24} minecraft:air`,
    `fill ${X} 120 ${Z} ${X + 24} ${top} ${Z + 24} minecraft:stone`,
    `fill ${X + 4} 110 ${Z + 4} ${X + 20} 129 ${Z + 20} minecraft:water`,
    `fill ${X + 4} 130 ${Z + 4} ${X + 20} 135 ${Z + 20} minecraft:air`)
}

/** The teleport itself sometimes costs one point of health, so heal before the rescue begins. */
async function afterTeleport() {
  await sleep(400)
  await rcon.run('effect give Dahye minecraft:instant_health 1 5 true')
  await sleep(150)
}

/** Samples the state until done() or the time is up. Returns the lowest health and air seen. */
async function watch(ms, done) {
  const low = { hp: 20, air: 20 }
  const end = Date.now() + ms
  let s
  while (Date.now() < end) {
    s = await dahye.get('/state')
    low.hp = Math.min(low.hp, s.hp ?? 0); low.air = Math.min(low.air, s.air ?? 0)
    if (done?.(s)) return { ...low, s, done: true }
    await sleep(100)
  }
  return { ...low, s, done: false }
}

const ashore = s => !s.inWater && s.reflex === null
const note = r => `lowest hp ${r.hp}, lowest air ${r.air}, ended at ${r.s.pos}`
  + (r.hp < 20 ? ` ${JSON.stringify(dahye.events.filter(e => e.type !== 'system').map(e => [e.at % 1e5, e.data.hp, e.data.kind, e.data.phase, e.data.detail]))}` : '')

await runCases({
  async 'idle at the bottom of 20 blocks of water'() {
    await tank()
    await rcon.run(`tp Dahye ${X + 12} 110 ${Z + 12}`)
    await afterTeleport()
    const r = await watch(45000, ashore)
    check(r.done && r.hp === 20, 'not safely ashore: ' + note(r))
    check(dahye.events.some(e => e.type === 'danger' && e.data.kind === 'water' && e.data.phase === 'start'), 'no danger event')
    return note(r)
  },
  async 'control: without the rescue an idle client drowns'() {
    await tank()
    await dahye.post('/reflex/cfg', { rescue: false, autoRespawn: true })
    await rcon.run(`tp Dahye ${X + 12} 110 ${Z + 12}`)
    const r = await watch(22000, s => s.hp < 18)
    await dahye.post('/reflex/cfg', { rescue: true })
    check(r.done, 'expected drowning damage: ' + note(r))
    return note(r)
  },
  async 'under a ceiling with the opening to the side'() {
    await tank()
    await rcon.run(`fill ${X + 4} 116 ${Z + 4} ${X + 17} 117 ${Z + 20} minecraft:stone`, `tp Dahye ${X + 8} 110 ${Z + 12}`)
    await afterTeleport()
    const r = await watch(45000, ashore)
    check(r.done && r.hp === 20, 'not safely ashore: ' + note(r))
    return note(r)
  },
  async 'walls too high to climb: stays afloat'() {
    await tank(133)
    await rcon.run(`tp Dahye ${X + 12} 120 ${Z + 12}`)
    await afterTeleport()
    const r = await watch(25000) // sinking would use up 15 s of air
    check(r.hp === 20 && r.s.air >= 15, 'did not stay afloat: ' + note(r))
    return note(r)
  },
  async 'task is paused for air and then finishes'() {
    await tank()
    await rcon.run(`tp Dahye ${X + 12} 110 ${Z + 12}`)
    const id = 'water_' + Date.now()
    const sent = await dahye.post('/actions', { actionId: id, cmd: 'goto', args: { pos: [X + 2, 130, Z + 2], range: 1 } })
    check(sent.ok, JSON.stringify(sent))
    const r = await watch(60000, () => dahye.events.some(e => e.data.actionId === id))
    const end = dahye.events.find(e => e.data.actionId === id)
    check(end?.type === 'action_done' && r.hp === 20, `${JSON.stringify(end?.data)} ${note(r)}`)
    return note(r)
  },
  async 'task without a path from under water starts again on land'() {
    await tank()
    // a lid that Baritone cannot dig through: no path until the rescue has found the way out
    await rcon.run(`fill ${X + 4} 116 ${Z + 4} ${X + 17} 117 ${Z + 20} minecraft:stone`, `tp Dahye ${X + 8} 110 ${Z + 12}`)
    await afterTeleport()
    const id = 'lid_' + Date.now()
    await dahye.post('/actions', { actionId: id, cmd: 'goto', args: { pos: [X + 2, 130, Z + 2] } })
    const r = await watch(60000, () => dahye.events.some(e => e.data.actionId === id))
    const end = dahye.events.find(e => e.data.actionId === id)
    check(end?.type === 'action_done' && r.hp === 20, `${JSON.stringify(end?.data)} ${note(r)}`)
    return `${end.data.sec} s, ${note(r)}`
  },
  // How Dahye drowned in Phase 0: the task ends in the water, then nothing holds it up
  async 'goto that ends in deep water'() {
    await tank()
    await rcon.run(`tp Dahye ${X + 2} 130 ${Z + 12}`)
    await afterTeleport()
    const id = 'ends_' + Date.now()
    await dahye.post('/actions', { actionId: id, cmd: 'goto', args: { pos: [X + 12, 129, Z + 12], range: 1 } })
    const end = await dahye.waitFor('result', e => e.data.actionId === id && e.type.startsWith('action_'), 30000)
    check(end.type === 'action_done', JSON.stringify(end.data))
    const r = await watch(30000, ashore)
    check(r.done && r.hp === 20, 'not safely ashore: ' + note(r))
    return note(r)
  },
  async 'task that keeps going under gives up after three rescues'() {
    await tank()
    const id = 'hazard_' + Date.now()
    await rcon.run(`tp Dahye ${X + 12} 110 ${Z + 12}`)
    await dahye.post('/actions', { actionId: id, cmd: 'goto', args: { pos: [X + 2, 130, Z + 2] } })
    let sent = 0
    const r = await watch(60000, () => {
      // whenever the task may go on, put it back under water
      const ends = dahye.events.filter(e => e.type === 'danger' && e.data.phase === 'end').length
      if (ends > sent) { sent = ends; rcon.run(`tp Dahye ${X + 12} 110 ${Z + 12}`) }
      return dahye.events.some(e => e.type === 'action_fail' || e.type === 'action_done')
    })
    const end = dahye.events.find(e => e.type === 'action_fail')
    check(end?.data.err.code === 'WATER_HAZARD' && r.hp === 20, JSON.stringify(end?.data) + note(r))
    return note(r)
  },
  async 'lava: gets out and puts the fire out'() {
    await tank()
    await rcon.run(`tp Dahye ${X + 2} 130 ${Z + 12}`, 'effect give Dahye minecraft:resistance 20 1 true',
      `fill ${X + 1} 129 ${Z + 8} ${X + 2} 129 ${Z + 9} minecraft:lava`)
    await sleep(500)
    await rcon.run(`tp Dahye ${X + 2} 129 ${Z + 9}`)
    await afterTeleport()
    const r = await watch(30000, ashore)
    check(r.done && r.hp > 0 && dahye.events.some(e => e.data.kind === 'lava'), 'not safe: ' + note(r))
    return note(r)
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doDaylightCycle false', 'time set day', 'gamemode survival Dahye', 'effect clear Dahye')
  // natural regeneration would hide damage
  await rcon.run('gamerule naturalRegeneration false', 'effect give Dahye minecraft:instant_health 1 5 true')
  // start every case with full air and health
  await rcon.run('effect give Dahye minecraft:water_breathing 1 0 true')
  for (let i = 0; i < 100; i++) {
    const s = await dahye.get('/state')
    if (s.hp === 20 && (s.air === 20 || s.inWater)) break
    await sleep(100)
  }
  dahye.events.length = 0
})
