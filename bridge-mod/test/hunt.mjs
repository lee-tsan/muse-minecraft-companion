// In-game tests of attacking, archery, guarding a player and getting out of closed places.
// Needs `gradlew runServer`, `gradlew runDahye` and `gradlew runTester`. The boss cases only run when named.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 2000, Y = 150, Z = 3500, R = 24
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const set = (p, block) => `setblock ${at(...p).join(' ')} ${block}`
const fill = (a, b, block) => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block}`
const is = async (p, block) => (await rcon.run(`execute if block ${at(...p).join(' ')} ${block}`)).includes('passed')
const summon = (type, dx, dy, dz, nbt = '') => `summon ${type} ${X + dx + 0.5} ${Y + dy} ${Z + dz + 0.5} {Tags:["prey"]${nbt && ',' + nbt}}`
const bow = ['give Dahye minecraft:bow', 'give Dahye minecraft:arrow 64']
const strong = hp => `attributes:[{id:"minecraft:generic.max_health",base:${hp}}],Health:${hp}f`

async function start(cmd, args) {
  const a = await dahye.post('/actions', { actionId: `h_${Date.now()}_${n++}`, cmd, args })
  return a
}
async function run(cmd, args, sec = 60) {
  const a = await start(cmd, args)
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done', `${cmd} ${JSON.stringify(args)}: ${JSON.stringify(r.data)}`)
  return r.data
}
async function refused(code, args) {
  const r = await run('attack', args)
  check(r.data.err?.code === code, `${JSON.stringify(args)} should end with ${code}: ${JSON.stringify(r.data)}`)
  return r.data.err.evidence
}
const accuracy = e => `${e.arrowsHit} of ${e.shots} arrows`

await runCases({
  async 'kills cows with a sword and picks up the drops'() {
    await rcon.run('give Dahye minecraft:iron_sword', summon('cow', 6, 0, 0), summon('cow', 8, 0, 6), summon('cow', -7, 0, 3), summon('cow', 3, 0, 3, 'Age:-20000'))
    await sleep(800)
    const r = await done('attack', { target: 'cow', count: 2 })
    check(r.evidence.killed === 2 && r.evidence.type === 'cow' && r.evidence.gained.beef >= 2, JSON.stringify(r))
    check((await rcon.run('execute if entity @e[tag=prey,type=cow]')).includes('2'), 'not two cows left')
    return `${r.sec} s ${JSON.stringify(r.evidence.gained)}`
  },
  async 'refuses players, villagers, pets and named animals'() {
    await rcon.run('difficulty easy', summon('cow', 5, 0, 0, `CustomName:'"Bessie"'`), summon('wolf', 0, 0, 6, 'Owner:[I;1,2,3,4]'),
      summon('villager', -5, 0, 0, 'NoAI:1b'), summon('zombie', 14, 0, 14, 'NoAI:1b,Silent:1b,ArmorItems:[{},{},{},{id:"minecraft:iron_helmet"}]'))
    await sleep(800)
    const why = []
    for (const target of ['cow', 'wolf', 'villager', 'player']) why.push((await refused('TARGET_REFUSED', { target })).reason)
    check(why.join() === 'named,pet,villager,player', why.join())
    const none = await refused('NO_TARGET', { target: 'pig' })
    check(none.nearby.some(e => e.type === 'cow' && e.count === 1), JSON.stringify(none))
    check((await refused('MISSING_MATERIAL', { target: 'zombie', weapon: 'bow' })).need[0].item === 'bow', 'bow')
    await rcon.run('give Dahye minecraft:bow')
    await sleep(400)
    check((await refused('MISSING_MATERIAL', { target: 'zombie', weapon: 'bow' })).need[0].item === 'arrow', 'arrow')
    check((await run('attack', { target: 'dog' })).data.err.code === 'BAD_ARGS', 'unknown kind')
    const list = (await dahye.get('/entities?range=30')).entities
    check(list.find(e => e.type === 'cow').refuse === 'named' && list.find(e => e.type === 'zombie').refuse === null, JSON.stringify(list))
    // MCA turns the villager into one of its own
    const v = list.find(e => e.refuse === 'villager')
    const r = await done('attack', { target: v.uuid, confirmed: true })
    check(r.evidence.killed === 1, JSON.stringify(r))
    const h = await done('attack', { target: 'hostile' })
    check(h.evidence.type === 'zombie', JSON.stringify(h))
    return v.type
  },
  async 'attacks the one the player looks at'() {
    await rcon.run(`tp Tester ${X + 0.5} ${Y} ${Z - 5.5} facing ${X + 8.5} ${Y - 0.9} ${Z + 0.5}`, 'give Dahye minecraft:iron_sword',
      summon('cow', 1, 0, -3, 'NoAI:1b'), summon('cow', 8, 0, 0, 'NoAI:1b,Tags:["prey","meant"]').replace('Tags:["prey"],', ''))
    await sleep(1200)
    const r = await done('attack', { player: 'Tester' })
    check(r.evidence.killed === 1 && !(await rcon.run('execute if entity @e[tag=meant]')).includes('passed'), JSON.stringify(r))
    await rcon.run(`tp Tester ${X + 0.5} ${Y} ${Z - 5.5} 180 -60`)
    await sleep(500)
    await refused('NO_TARGET', { player: 'Tester' })
  },
  async 'shoots targets that stand still'() {
    await rcon.run(...bow)
    const out = []
    for (const [dx, dy] of [[8, 0], [16, 3], [23, 0], [23, 8]]) {
      await rcon.run(`tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`, dy ? fill([dx - 1, dy - 1, -1], [dx + 1, dy - 1, 1], 'stone') : 'time set day', summon('cow', dx, dy, 0, `NoAI:1b,${strong(40)}`))
      await sleep(700)
      const r = await done('attack', { target: 'cow', weapon: 'bow' })
      out.push(`${dx}/${dy}: ${accuracy(r.evidence)}`)
      check(r.evidence.weapons.join() === 'bow' && r.evidence.arrowsHit >= r.evidence.shots * 0.75, out.at(-1) + JSON.stringify(r))
    }
    return out.join('; ')
  },
  async 'shoots a target that crosses her view'() {
    // A cow in a minecart that goes to and fro, 8 blocks per second at most
    await rcon.run(...bow, fill([14, -1, -20], [14, -1, 20], 'redstone_block'), fill([14, 0, -20], [14, 0, 20], 'powered_rail[shape=north_south,powered=true]'),
      set([14, 0, -21], 'stone'), set([14, 0, 21], 'stone'),
      `summon minecart ${X + 14.5} ${Y + 0.1} ${Z - 18.5} {Tags:["prey"],Motion:[0d,0d,0.4d],Invulnerable:1b,Passengers:[{id:"minecraft:cow",Tags:["prey"],${strong(90)}}]}`)
    await sleep(1500)
    const r = await done('attack', { target: 'cow', weapon: 'bow' }, 120)
    check(r.evidence.arrowsHit >= r.evidence.shots * 0.4, accuracy(r.evidence) + JSON.stringify(r))
    return accuracy(r.evidence) + `, ${r.sec} s`
  },
  async 'shoots animals that run around'() {
    await rcon.run(...bow, ...[[12, -8], [14, 6], [-12, 8], [-14, -6]].map(([dx, dz]) => summon('cow', dx, 0, dz, strong(30))))
    await sleep(1000)
    const r = await done('attack', { target: 'cow', count: 4, weapon: 'bow' }, 200)
    check(r.evidence.killed === 4, JSON.stringify(r))
    return accuracy(r.evidence) + `, ${r.sec} s`
  },
  async 'does not shoot past a villager'() {
    await rcon.run(...bow, summon('cow', 16, 0, 0, `NoAI:1b`), summon('villager', 8, 0, 0, 'NoAI:1b'))
    await sleep(1000)
    const r = await done('attack', { target: 'cow', weapon: 'bow' }, 90)
    const v = (await dahye.get('/entities?range=40')).entities.find(e => e.refuse === 'villager')
    check(v?.hp === 20, 'the villager was hit: ' + JSON.stringify(v))
    return `${accuracy(r.evidence)}, ${r.sec} s`
  },
  async 'guards a player like a dog'() {
    await rcon.run('give Dahye minecraft:iron_sword', `tp Tester ${X + 4} ${Y} ${Z}`, summon('pig', 9, 0, 4), summon('cow', 10, 0, -4, strong(20)), summon('sheep', 12, 0, 0),
      summon('villager', 7, 0, 8, 'NoAI:1b'), 'difficulty normal')
    await sleep(800)
    const g = await start('follow', { player: 'Tester' }) // the same as guard
    check(g.ok, JSON.stringify(g))
    const hit = type => rcon.run(`damage @e[tag=prey,type=${type},limit=1] 1 minecraft:player_attack by Tester`)
    const gone = async (type, sec) => {
      const end = Date.now() + sec * 1000
      while ((await rcon.run(`execute if entity @e[tag=prey,type=${type}]`)).includes('passed')) { check(Date.now() < end, `the ${type} lives: ${JSON.stringify(await dahye.get('/actions/current'))}`); await sleep(100) }
    }
    await sleep(1500)
    let t = Date.now()
    await hit('cow'); await gone('cow', 20)
    const sec = (Date.now() - t) / 1000
    // It comes back and follows
    await rcon.run(`tp Tester ${X - 14} ${Y} ${Z - 8}`)
    await sleep(6000)
    const pos = (await dahye.get('/state')).pos
    check(Math.hypot(pos[0] - X + 14, pos[2] - Z + 8) < 6, 'she does not follow: ' + pos)
    // What hurts the player
    await rcon.run(summon('zombie', -12, 0, -12, 'ArmorItems:[{},{},{},{id:"minecraft:iron_helmet"}]'))
    await sleep(300)
    await rcon.run('damage Tester 1 minecraft:mob_attack by @e[tag=prey,type=zombie,limit=1]')
    await gone('zombie', 20)
    // Never a villager
    await rcon.run('damage @e[tag=prey,type=!pig,type=!sheep,type=!item,limit=1] 1 minecraft:player_attack by Tester')
    await sleep(3000)
    const p = await dahye.get('/actions/current')
    check(p.progress.target === null && p.progress.killed >= 1, JSON.stringify(p))
    // Stops at once
    await hit('pig'); await sleep(300)
    await dahye.post('/actions/current/cancel')
    await sleep(500)
    const hp = await rcon.run('data get entity @e[tag=prey,type=pig,limit=1] Health')
    await sleep(3000)
    check(hp.includes('entity data') && hp === await rcon.run('data get entity @e[tag=prey,type=pig,limit=1] Health'), 'she went on: ' + hp)
    return `the cow died after ${sec} s`
  },
  async 'leaves a fence through a closed gate'() {
    await rcon.run(fill([-3, 0, -3], [3, 0, 3], 'oak_fence'), fill([-2, 0, -2], [2, 0, 2], 'air'), set([3, 0, 0], 'oak_fence_gate[facing=east]'))
    await sleep(500)
    const r = await done('goto', { pos: at(8, 0, 0) })
    check(!r.brokeOut, JSON.stringify(r))
    return r.sec + ' s'
  },
  async 'climbs over a gravestone and the fence'() {
    // Like in the player's graveyard: the stone stands right behind the gate
    await rcon.run(fill([-2, 0, -2], [2, 0, 2], 'oak_fence'), fill([-1, 0, -1], [1, 0, 1], 'air'), set([2, 0, 0], 'oak_fence_gate[facing=west,open=true]'),
      ...[-1, 0, 1].map(dx => set([dx, 0, 0], 'mca:upright_headstone[facing=south]')), `tp Dahye ${X + 1.5} ${Y} ${Z + 1.5}`)
    await sleep(700)
    const r = await done('goto', { pos: at(9, 0, 4) })
    check(!r.brokeOut && await is([1, 0, 0], 'mca:upright_headstone') && await is([2, 0, 1], 'oak_fence'), JSON.stringify(r))
    return r.sec + ' s'
  },
  async 'breaks out of a closed fence and mends it'() {
    await rcon.run(fill([-3, 0, -3], [3, 0, 3], 'oak_fence'), fill([-2, 0, -2], [2, 0, 2], 'air'))
    await sleep(500)
    const no = await run('goto', { pos: at(9, 0, 0), breakOut: false })
    check(no.data.err?.code === 'NAV_NO_PATH' && no.data.err.evidence.shutIn, JSON.stringify(no.data))
    const r = await done('goto', { pos: at(9, 0, 0) })
    check(r.brokeOut?.[0].broken.length === 1 && !r.brokeOut[0].notRestored.length, JSON.stringify(r))
    const b = r.brokeOut[0].broken[0]
    check((await rcon.run(`execute if block ${b.pos.join(' ')} minecraft:oak_fence`)).includes('passed'), 'the fence has a hole')
    // The same while following
    await rcon.run(`tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`, `tp Tester ${X + 12} ${Y} ${Z + 8}`)
    await sleep(800)
    await start('follow', { player: 'Tester' })
    const end = Date.now() + 30000
    for (;;) {
      const p = (await dahye.get('/state')).pos
      if (Math.hypot(p[0] - X - 12, p[2] - Z - 8) < 5) break
      check(Date.now() < end, 'still at ' + p)
      await sleep(200)
    }
    return `${r.sec} s; following ${((Date.now() - end) / 1000 + 30).toFixed(1)} s`
  },
  async 'digs out of a pit and a stone room'() {
    await rcon.run(fill([-3, 0, -3], [3, 3, 3], 'dirt'), fill([0, 0, 0], [0, 3, 0], 'air'))
    await sleep(500)
    const pit = await done('goto', { pos: at(9, 0, 0) }, 90)
    await rcon.run(fill([-3, 0, -3], [3, 3, 3], 'stone hollow'), fill([-3, 0, -3], [3, 0, 3], 'stone outline'), fill([-2, 0, -2], [2, 2, 2], 'air'), set([2, 0, 0], 'chest'),
      `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`, 'give Dahye minecraft:iron_pickaxe')
    await sleep(700)
    const room = await done('goto', { pos: at(9, 0, 0) }, 90)
    check(await is([2, 0, 0], 'chest'), 'the chest is gone')
    return `${pit.sec} s ${JSON.stringify(pit.brokeOut)}; ${room.sec} s ${JSON.stringify(room.brokeOut)}`
  },
  async 'BOSS wither'() {
    await arm()
    await rcon.run('difficulty easy', 'gamerule mobGriefing false', summon('wither', 16, 6, 0))
    await sleep(1500)
    return boss({ target: 'wither', weapon: 'bow' })
  },
  async 'BOSS reaper'() {
    await arm()
    await rcon.run('difficulty easy', summon('mca:grim_reaper', 12, 2, 0))
    await sleep(1000)
    return boss({ target: 'mca:grim_reaper', weapon: 'bow' })
  },
  async 'BOSS reaper by herself'() {
    // The whole fight, in plain diamond gear, without any command
    await plain()
    await rcon.run('difficulty normal', summon('mca:grim_reaper', 14, 4, 0))
    const t = Date.now()
    let low = 20
    for (;;) {
      const s = await dahye.get('/state')
      low = Math.min(low, s.hp)
      const sec = Math.round((Date.now() - t) / 1000)
      check(!dahye.events.some(e => e.type === 'system' && e.data.event === 'death'), `she died after ${sec} s: ${await reaperHealth()}`)
      if (!(await reaperHealth())) return `${sec} s, lowest health ${low}, ${s.inv.cooked_beef} of 64 steaks left`
      check(sec < 480, 'not over: ' + await reaperHealth())
      await sleep(500)
    }
  },
  async 'BOSS reaper and a stop'() {
    await plain()
    await rcon.run('difficulty normal', summon('mca:grim_reaper', 12, 2, 0))
    await dahye.waitFor('the fight', e => e.type === 'danger' && e.data.kind === 'reaper' && e.data.phase === 'start', 5000)
    await sleep(1500)
    await dahye.post('/actions/current/cancel')
    for (let i = 0; i < 20; i++) {
      await sleep(200)
      check((await dahye.get('/state')).reflex !== 'reaper', 'she goes on')
    }
  },
  async 'BOSS reaper on command'() {
    await plain()
    await rcon.run('difficulty normal', summon('mca:grim_reaper', 12, 2, 0, 'Health:30f'))
    await sleep(500)
    const r = await done('attack', { target: 'mca:grim_reaper' }, 300) // it rests four times, even with little health
    check(r.evidence.killed === 1, JSON.stringify(r))
    return r.sec + ' s'
  },
  async 'BOSS reaper keeps to the bow'() {
    await plain()
    await rcon.run('give Dahye minecraft:bow', 'give Dahye minecraft:arrow 64', 'difficulty normal', summon('mca:grim_reaper', 14, 3, 0))
    await sleep(500)
    const a = await start('attack', { target: 'mca:grim_reaper', weapon: 'bow' })
    await sleep(15000)
    const p = (await dahye.get('/actions/' + a.actionId)).progress
    check(p.weapons.join() === 'bow' && p.shots > 3, JSON.stringify(p))
    return p.shots + ' shots'
  },
  async 'BOSS reaper and a creeper'() {
    await plain()
    await rcon.run('difficulty normal', 'gamerule mobGriefing false', summon('mca:grim_reaper', 12, 2, 0), summon('creeper', -9, 0, 0))
    const end = Date.now() + 40000
    while ((await rcon.run('execute if entity @e[tag=prey,type=creeper]')).includes('passed')) {
      check(Date.now() < end, 'the creeper lives')
      await sleep(200)
    }
    const s = await dahye.get('/state')
    check(s.hp > 5, 'health ' + s.hp)
    return 'health ' + s.hp
  },
  async 'BOSS dragon'() {
    await arm()
    await rcon.run('difficulty easy', 'execute in minecraft:the_end run forceload add -80 -80 80 80', 'execute in minecraft:the_end run tp Dahye 30.5 100 0.5')
    await rcon.run('effect give Dahye minecraft:slow_falling 15 0 true')
    await sleep(9000)
    try {
      return await boss({ target: 'ender_dragon', weapon: 'bow' })
    } finally {
      await rcon.run('execute in minecraft:the_end run forceload remove all')
    }
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doDaylightCycle false', 'gamerule doMobSpawning false', 'gamerule doTileDrops true', 'gamerule naturalRegeneration true', 'gamerule doMobLoot true', 'time set day', 'gamemode survival Dahye', 'gamemode survival Tester',
    `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X - 20} ${Y + 1} ${Z - 20}`,
    'effect clear Dahye', 'effect clear Tester', 'effect give Dahye minecraft:levitation 1 0 true', 'effect give Tester minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  while (!(await rcon.run(fill([-R, -3, -R], [R, -1, R], 'stone'), `execute if block ${at(R, -1, R).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-R, 0, -R], [R, 8, R], 'air'), ...[[-R, -R, R, -R], [-R, R, R, R], [-R, -R, -R, R], [R, -R, R, R]].map(([a, b, c, d]) => fill([a, 0, b], [c, 1, d], 'stone')),
    'kill @e[type=!player]', 'kill @e[type=item]', 'clear Dahye', 'clear Tester', 'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Tester minecraft:instant_health 1 5 true',
    'effect give Dahye minecraft:saturation 1 20 true', `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`, `tp Tester ${X - 20} ${Y} ${Z - 20}`)
  await sleep(1000)
  dahye.events.length = 0
})

async function reaperHealth() { // a declaration, because the cases run before this line
  return /entity data: ([\d.]+)/.exec(await rcon.run('data get entity @e[type=mca:grim_reaper,limit=1] Health'))?.[1]
}

async function plain() {
  await rcon.run('give Dahye minecraft:diamond_sword', 'give Dahye minecraft:cooked_beef 64', 'time set midnight', ...['helmet', 'chestplate', 'leggings', 'boots'].map(a => `give Dahye minecraft:diamond_${a}`))
  await sleep(7000)
}

async function arm() {
  await rcon.run('give Dahye minecraft:bow[enchantments={levels:{"minecraft:power":5}}]', 'give Dahye minecraft:arrow 256', 'give Dahye minecraft:netherite_sword', 'give Dahye minecraft:cooked_beef 64',
    ...['helmet', 'chestplate', 'leggings', 'boots'].map(a => `give Dahye minecraft:netherite_${a}[enchantments={levels:{"minecraft:protection":4}}]`))
  await sleep(6000)
}

/** Watches the fight and tells how the arrows did. */
async function boss(args) {
  const a = await start('attack', args)
  check(a.ok, JSON.stringify(a))
  const deaths = () => dahye.events.filter(e => e.type === 'system' && e.data.event === 'death').length
  const end = Date.now() + 400000
  let last = ''
  while (Date.now() < end) {
    const s = await dahye.get('/actions/' + a.actionId)
    if (s.result) return `${s.status} ${JSON.stringify(s.result.evidence ?? s.result.err)}, ${s.result.sec} s, ${deaths()} deaths`
    const now = JSON.stringify(s.progress)
    if (now !== last && process.env.VERBOSE) console.log(((Date.now() - end + 400000) / 1000).toFixed(0), (await dahye.get('/state')).hp, s.pausedBy, now)
    last = now
    await sleep(3000)
  }
  throw new Error('not over after 400 s: ' + last)
}
