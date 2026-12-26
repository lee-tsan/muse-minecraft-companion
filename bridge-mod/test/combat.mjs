// In-game fighting, fleeing, eating and armor tests. Start `gradlew runServer` and `gradlew runDahye` first.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 3000, Y = 150, Z = 3000
const alive = async type => (await rcon.run(`execute if entity @e[type=${type},x=${X},y=${Y},z=${Z},distance=..40]`)).includes('passed')
const summon = (type, dx, dz, nbt = '') => rcon.run(`summon ${type} ${X + dx} ${Y} ${Z + dz} {PersistenceRequired:1b${nbt}}`)

async function watch(ms, done) {
  const low = { hp: 20 }
  const end = Date.now() + ms
  let s
  while (Date.now() < end) {
    s = await dahye.get('/state')
    low.hp = Math.min(low.hp, s.hp)
    if (await done(s)) return { ...low, s, done: true }
    await sleep(100)
  }
  return { ...low, s, done: false }
}
const kinds = () => dahye.events.filter(e => e.type === 'danger').map(e => `${e.data.kind}:${e.data.phase}`).join(' ')
const note = r => `lowest hp ${r.hp}; ${kinds()}`

/** A lit creeper at the open end of a dead-end passage she stands in: no running away. */
async function litCreeper(shield) {
  await rcon.run(`fill ${X - 4} ${Y} ${Z - 1} ${X + 1} ${Y + 2} ${Z - 1} minecraft:stone`, `fill ${X - 4} ${Y} ${Z + 1} ${X + 1} ${Y + 2} ${Z + 1} minecraft:stone`,
    `fill ${X - 4} ${Y} ${Z} ${X - 4} ${Y + 2} ${Z} minecraft:stone`, `fill ${X - 4} ${Y + 2} ${Z - 1} ${X + 1} ${Y + 2} ${Z + 1} minecraft:stone`,
    'give Dahye minecraft:iron_sword', ...(shield ? ['give Dahye minecraft:shield'] : []), `tp Dahye ${X - 2.5} ${Y} ${Z + 0.5} 90 0`)
  await sleep(800)
  await rcon.run(`summon creeper ${X + 1.5} ${Y} ${Z + 0.5} {PersistenceRequired:1b,ignited:1b}`)
  const r = await watch(5000, async () => !(await alive('creeper')))
  await sleep(500)
  const s = await dahye.get('/state')
  const lost = 20 - Math.min(r.hp, s.hp)
  const shielded = dahye.events.some(e => e.type === 'danger' && /shield/.test(e.data.detail)) || /shield/.test(s.reflexDetail ?? '')
  if (shield) check(r.done && lost <= 3 && shielded, `lost ${lost}, creeper gone ${r.done}, shield ${shielded}, ${kinds()}`)
  return `lost ${lost.toFixed(1)} health${shield ? ', shield up' : ''}`
}/** At 5 health with cobblestone and bread, these come for her: she walls herself in, heals and takes it all back. */
async function shelterFrom(mobs, sec = 90) {
  await rcon.run('gamerule naturalRegeneration true', 'give Dahye minecraft:iron_sword', 'give Dahye minecraft:iron_pickaxe', 'give Dahye minecraft:cobblestone 20',
    'give Dahye minecraft:bread 16', 'effect give Dahye minecraft:hunger 3 255 true')
  await sleep(3500)
  await rcon.run('damage Dahye 15 minecraft:generic')
  for (const [type, dx, dz, nbt] of mobs) await summon(type, dx, dz, nbt)
  // walled in, healed in there, took it down, and is out (fighting again is fine)
  let walled = false, top = 0, down = false, calm = 0
  const r = await watch(sec * 1000, s => {
    const d = s.reflexDetail ?? ''
    if (d.startsWith('walled in')) { walled = true; top = Math.max(top, s.hp) }
    down ||= d.startsWith('taking the shelter down')
    calm = s.reflex == null ? calm + 1 : 0 // calm for a moment: anything left behind would have her going back for it
    return walled && down && calm >= 3
  })
  const died = dahye.events.some(e => e.type === 'system' && e.data.event === 'death')
  const area = await dahye.get(`/blocks?from=${r.s.pos[0] - 6},${Y},${r.s.pos[2] - 6}&to=${r.s.pos[0] + 6},${Y + 3},${r.s.pos[2] + 6}`)
  const cobble = area.data.filter(i => area.palette[i] === 'cobblestone').length
  check(!died && r.done && top >= 17, `died ${died}, walled ${walled}, out ${down}, hp ${r.s.hp}, best inside ${top}, ${kinds()}`)
  check(cobble === 0, `${cobble} cobblestone left around her`)
  return `healed to ${top} inside, ${r.s.inv.cobblestone} of 20 cobblestone back`
}/**
 * She runs from a skeleton 14 blocks away (fleeHp raised to 12, so she starts at 11 health and two hits do not end it),
 * without food. With walls she can hide behind them. Returns the health she lost in 20 seconds.
 */
async function skeletonRun(walls) {
  if (walls) await rcon.run(...[[-6, -8], [-6, 6], [4, -12], [8, 8]].map(([dx, dz]) => `fill ${X + dx} ${Y} ${Z + dz} ${X + dx} ${Y + 2} ${Z + dz + 3} minecraft:stone`))
  await dahye.post('/reflex/cfg', { fleeHp: 12 })
  try {
    await rcon.run('item replace entity Dahye armor.chest with minecraft:iron_chestplate', 'damage Dahye 9 minecraft:generic')
    await summon('skeleton', 14, 0, ',HandItems:[{id:"minecraft:bow",count:1}]') // with NBT, summon gives no bow
    const r = await watch(20000, s => s.hp <= 0 || !s.inWorld)
    const died = dahye.events.some(e => e.type === 'system' && e.data.event === 'death')
    const lost = died ? 11 : 11 - r.s.hp
    if (walls) check(!died, `hp ${r.s.hp}, died, ${kinds()}`)
    return `lost ${lost.toFixed(1)} of 11 health in 20 s${died ? ', died' : ''}`
  } finally {
    await dahye.post('/reflex/cfg', { fleeHp: 6 })
  }
}
await runCases({
  async 'creeper is beaten without an explosion'() {
    await rcon.run('give Dahye minecraft:iron_sword')
    await summon('creeper', 7, 0)
    const r = await watch(45000, async () => !(await alive('creeper')))
    // an explosion would leave a hole in the floor
    const hole = !(await rcon.run(`execute store result score hole dahye run fill ${X - 24} ${Y - 1} ${Z - 24} ${X + 24} ${Y - 1} ${Z + 24} minecraft:stone replace minecraft:air`, 'scoreboard players get hole dahye')).includes(' has 0 ')
    check(r.done && !hole && r.hp === 20, `alive=${!r.done} hole=${hole} ${note(r)}`)
    return note(r)
  },
  async 'zombie interrupts a walk, then the walk finishes'() {
    await rcon.run('give Dahye minecraft:iron_sword')
    await summon('zombie', 9, 1)
    const id = 'c_' + Date.now()
    await dahye.post('/actions', { actionId: id, cmd: 'goto', args: { pos: [X + 20, Y, Z] } })
    const r = await watch(40000, () => dahye.events.some(e => e.data.actionId === id))
    const end = dahye.events.find(e => e.data.actionId === id)
    check(end?.type === 'action_done' && !(await alive('zombie')), JSON.stringify(end?.data) + note(r))
    check(dahye.events.some(e => e.data.kind === 'hostile' && e.data.pausedActionId === id), 'the walk was not paused')
    return `${end.data.sec} s, ${note(r)}`
  },
  async 'gives up on a mob she cannot hurt'() {
    // As on 2026-12-22: a spider in the leaves above her held up a walk for ten minutes
    await rcon.run('give Dahye minecraft:iron_sword')
    await summon('spider', 2, 0, ',NoAI:1b,Invulnerable:1b')
    await sleep(500)
    const id = 'u_' + Date.now()
    const t = Date.now()
    await dahye.post('/actions', { actionId: id, cmd: 'goto', args: { pos: [X + 20, Y, Z + 10] } })
    const end = await dahye.waitFor('the walk', e => e.data.actionId === id && e.type.startsWith('action_'), 60000)
    check(end.type === 'action_done' && kinds().includes('hostile:start'), JSON.stringify(end.data) + ' ' + kinds())
    return `done after ${((Date.now() - t) / 1000).toFixed(1)} s; ${kinds()}`
  },
  async 'fights back when that mob hurts her after all'() {
    await rcon.run('give Dahye minecraft:iron_sword')
    await summon('zombie', 2, 0, ',NoAI:1b,Invulnerable:1b')
    await sleep(18000) // she gives up on it
    await rcon.run(`data merge entity @e[type=zombie,limit=1] {Invulnerable:0b}`, `damage Dahye 2 minecraft:mob_attack by @e[type=zombie,limit=1]`)
    const r = await watch(20000, async () => !(await alive('zombie')))
    check(r.done, 'the zombie is still alive: ' + kinds())
    return kinds()
  },
  async 'mob behind a wall does not interrupt'() {
    await rcon.run(`fill ${X + 4} ${Y} ${Z - 2} ${X + 8} ${Y + 3} ${Z + 2} minecraft:stone hollow`, `fill ${X + 5} ${Y} ${Z - 1} ${X + 7} ${Y} ${Z + 1} minecraft:air`)
    await sleep(500) // or the mob reaches the client before its walls do
    await summon('zombie', 6, 0)
    await sleep(4000)
    check(!kinds(), 'reacted: ' + JSON.stringify(dahye.events))
  },
  async 'skeleton and two zombies at once'() {
    await rcon.run('give Dahye minecraft:iron_sword', 'give Dahye minecraft:iron_chestplate', 'give Dahye minecraft:iron_leggings')
    await sleep(4500) // puts the armor on
    await summon('skeleton', 12, 0, ',HandItems:[{id:"minecraft:bow",count:1},{}]')
    await summon('zombie', 6, 6)
    await summon('zombie', 6, -6)
    const r = await watch(45000, async () => !(await alive('zombie')) && !(await alive('skeleton')))
    check(r.done && !dahye.events.some(e => e.data.event === 'death'), `not all beaten, ${note(r)}`)
    return note(r)
  },
  async 'two creepers at once'() {
    await rcon.run('give Dahye minecraft:iron_sword')
    await summon('creeper', 7, 3)
    await summon('creeper', -7, 3)
    const r = await watch(50000, async () => !(await alive('creeper')))
    check(r.done && r.hp === 20, `not beaten cleanly, ${note(r)}`)
    return note(r)
  },
  async 'runs away when health is low'() {
    await rcon.run('damage Dahye 15 minecraft:generic')
    await summon('zombie', 6, 0)
    await sleep(6000)
    const s = await dahye.get('/state')
    const z = await rcon.run('execute as @e[type=zombie,limit=1] run data get entity @s Pos')
    const p = [...z.matchAll(/(-?[\d.]+)d/g)].map(m => Number(m[1]))
    const d = Math.hypot(p[0] - s.pos[0], p[2] - s.pos[2])
    check(s.hp >= 5 && d > 8 && kinds().includes('low_hp:start'), `hp ${s.hp}, zombie ${d.toFixed(1)} blocks away, ${kinds()}`)
    return `hp ${s.hp}, zombie ${d.toFixed(1)} blocks away`
  },
  async 'runs from a crowd before her health is low'() {
    await rcon.run('give Dahye minecraft:iron_sword', 'damage Dahye 11 minecraft:generic')
    for (const dz of [-1, 0, 1]) await summon('zombie', 7, dz)
    await sleep(12000)
    const s = await dahye.get('/state')
    const died = dahye.events.some(e => e.type === 'system' && e.data.event === 'death')
    check(!died && s.hp >= 5 && (kinds().includes('low_hp:start') || s.reflex === 'low_hp'), `hp ${s.hp}, died ${died}, ${kinds()}`) // still running from the last case's zombie
    return `hp ${s.hp}`
  },
  async 'does not turn back on a crowd too soon'() {
    await rcon.run('give Dahye minecraft:iron_sword', 'give Dahye minecraft:cooked_beef 16', 'effect give Dahye minecraft:hunger 2 255 true', 'damage Dahye 11 minecraft:generic')
    for (const dz of [-1, 0, 1]) await summon('zombie', 7, dz)
    let turned = null
    const r = await watch(25000, s => {
      const ran = dahye.events.findIndex(e => e.type === 'danger' && e.data.kind === 'low_hp' && e.data.phase === 'start')
      const fight = ran < 0 ? null : dahye.events.slice(ran).find(e => e.type === 'danger' && e.data.kind === 'hostile' && e.data.phase === 'start')
      if (fight && turned == null) turned = fight.data.hp
      return false
    })
    check(turned == null || turned >= 13.5, `turned back at ${turned} health, ${kinds()}`)
    return turned == null ? `kept running, hp ${r.s.hp}` : `turned back at ${turned}`
  },
  async 'eats a golden apple while running'() {
    await rcon.run('give Dahye minecraft:golden_apple 2', 'damage Dahye 15 minecraft:generic')
    await summon('zombie', 7, 0)
    const r = await watch(15000, s => s.inv.golden_apple === 1 && s.hp >= 9)
    check(r.done && (kinds().includes('low_hp:start') || r.s.reflex === 'low_hp'), `${JSON.stringify(r.s.inv)} hp ${r.s.hp}, ${kinds()}`)
    return `hp ${r.s.hp}, golden apples left ${r.s.inv.golden_apple ?? 0}`
  },
  async 'takes cover from a skeleton while running'() {
    return skeletonRun(true)
  },
  async 'control: a skeleton with nothing to hide behind'() {
    return skeletonRun(false)
  },
  async 'walls herself in from a crowd, heals, and takes the walls back'() {
    // a wall of somebody else's on her west side must stay
    await rcon.run(`fill ${X - 1} ${Y} ${Z - 1} ${X - 1} ${Y + 1} ${Z + 1} minecraft:cobblestone`, 'gamerule naturalRegeneration true',
      'give Dahye minecraft:iron_sword', 'give Dahye minecraft:iron_pickaxe', 'give Dahye minecraft:cobblestone 20', 'give Dahye minecraft:bread 16',
      'effect give Dahye minecraft:hunger 3 255 true')
    await sleep(3500) // the saturation from the setup would heal her at once
    await rcon.run('damage Dahye 15 minecraft:generic')
    for (const dz of [-2, 0, 2]) await summon('zombie', 7, dz)
    // walled in, healed, took it down, and calm again: anything left behind would have her going back for it
    let walled = false, top = 0, down = false, calm = 0
    const r = await watch(180000, s => { // three of them can take her through two rounds
      const d = s.reflexDetail ?? ''
      if (d.startsWith('walled in')) { walled = true; top = Math.max(top, s.hp) }
      down ||= d.startsWith('taking the shelter down')
      calm = s.reflex == null ? calm + 1 : 0
      return walled && down && calm >= 3
    })
    const own = await rcon.run(`execute if block ${X - 1} ${Y + 1} ${Z} minecraft:cobblestone`)
    const area = await dahye.get(`/blocks?from=${X - 6},${Y},${Z - 6}&to=${X + 6},${Y + 3},${Z + 6}`)
    const cobble = area.data.filter(i => area.palette[i] === 'cobblestone').length
    const died = dahye.events.some(e => e.type === 'system' && e.data.event === 'death')
    check(!died && r.done && top >= 17, `died ${died}, walled ${walled}, out ${down}, hp ${r.s.hp}, best inside ${top}, ${kinds()}`)
    check(own.includes('passed') && cobble === 6, `the old wall is not whole, or blocks were left: ${cobble} cobblestone around (6 are the old wall)`)
    return `healed to ${top} inside, ${r.s.inv.cobblestone} of 20 cobblestone back, ${(r.s.inv.bread ?? 0)} bread left`
  },
  async 'walls herself in from a skeleton'() {
    return shelterFrom([['skeleton', 14, 0, ',HandItems:[{id:"minecraft:bow",count:1}]']])
  },
  async 'walls herself in with a creeper about'() {
    return shelterFrom([['zombie', 7, 0, ''], ['creeper', 11, 3, '']], 180) // she waits for the creeper to wander off
  },
  async 'raises a shield against a lit creeper when she cannot run'() {
    return litCreeper(true)
  },
  async 'control: the same creeper without a shield'() {
    return litCreeper(false)
  },
  async 'with a shield she still steps back from a creeper in the open'() {
    await rcon.run('give Dahye minecraft:iron_sword', 'give Dahye minecraft:shield')
    await summon('creeper', 7, 0)
    const r = await watch(20000, async () => !(await alive('creeper')))
    const shielded = dahye.events.some(e => e.type === 'danger' && /shield/.test(e.data.detail))
    check(r.done && r.hp >= 17 && !shielded, `lowest hp ${r.hp}, shield ${shielded}, ${kinds()}`)
    return note(r)
  },
  async 'eats when hungry and wears the better armor'() {
    await rcon.run('give Dahye minecraft:rotten_flesh 4', 'give Dahye minecraft:cooked_beef 8', 'give Dahye minecraft:leather_chestplate', 'give Dahye minecraft:iron_helmet')
    await sleep(2500)
    await rcon.run('give Dahye minecraft:iron_chestplate', 'effect give Dahye minecraft:hunger 4 255 true')
    const r = await watch(20000, s => s.armor.includes('iron_chestplate') && s.armor.includes('iron_helmet') && s.inv.cooked_beef < 8)
    check(r.done && r.s.inv.rotten_flesh === 4, JSON.stringify(r.s))
    await sleep(2000)
    const s = await dahye.get('/state')
    check(s.reflex === null, 'still busy: ' + s.reflex)
    return `food ${s.food}, armor ${s.armor}, beef left ${s.inv.cooked_beef}`
  }
}, async () => {
  await rcon.run('difficulty normal', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'gamerule naturalRegeneration false', 'gamerule mobGriefing true', 'time set midnight',
    'scoreboard objectives add hole dummy', 'scoreboard objectives add dahye dummy', 'gamemode creative Tester',
    'kill @e[type=!player]', 'gamemode survival Dahye', `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X} ${Y + 1} ${Z - 60}`,
    'effect clear Dahye', 'effect give Dahye minecraft:levitation 1 0 true')
  for (let i = 0; i < 50 && !(await dahye.get('/state')).inWorld; i++) await sleep(200) // back from a death in the last case
  await rcon.run(`spawnpoint Dahye ${X} ${Y} ${Z}`)
  await dahye.post('/actions/current/cancel')
  await dahye.post('/reflex/cfg', { autoEat: true })
  while (!(await rcon.run(`fill ${X - 24} ${Y - 1} ${Z - 24} ${X + 24} ${Y - 1} ${Z + 24} minecraft:stone`,
    `execute if block ${X + 24} ${Y - 1} ${Z + 24} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(`fill ${X - 24} ${Y} ${Z - 24} ${X + 24} ${Y + 5} ${Z + 24} minecraft:air`,
    ...[[-24, -24, 24, -24], [-24, 24, 24, 24], [-24, -24, -24, 24], [24, -24, 24, 24]].map(([a, b, c, d]) => `fill ${X + a} ${Y} ${Z + b} ${X + c} ${Y + 2} ${Z + d} minecraft:stone`),
    'kill @e[type=!player]', 'clear Dahye', `tp Dahye ${X} ${Y} ${Z}`,
    'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true')
  await sleep(1500)
  dahye.events.length = 0
})
