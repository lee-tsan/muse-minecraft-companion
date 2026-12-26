// In-game tests with MCA Reborn villagers. Needs `gradlew runServer` and `gradlew runDahye`, both with that mod.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

// A flat stone field in the air
const X = 2000, Y = 150, Z = 2500
let n = 0
const show = r => JSON.stringify(r.data ?? r)
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]

/** Runs one action to its end. A request that is refused at once looks like a failed action. */
async function run(cmd, args, sec = 40) {
  const a = await dahye.post('/actions', { actionId: `v_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done' && r.data.verified, `${cmd}: ${show(r)}`)
  return r.data
}
async function fails(code, cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.data.err?.code === code, `${cmd} should end with ${code}: ${show(r)}`)
  return r.data.err
}
const screen = async () => (await dahye.get('/state')).screen
const has = async item => Number(/Found (\d+)/.exec(await rcon.run(`clear Dahye minecraft:${item} 0`))?.[1] ?? 0)
const nbt = (name, key) => rcon.run(`data get entity @e[tag=vt_${name},limit=1] ${key}`)

async function villager(name, dx, dz, more = '') {
  await rcon.run(`summon mca:female_villager ${X + dx} ${Y} ${Z + dz} {CustomName:'"${name}"',Tags:["vt","vt_${name}"],AgeState:5,Gender:2${more}}`)
  for (let i = 0; i < 40; i++) {
    const v = (await dahye.get('/villagers')).villagers.find(v => v.name === name)
    if (v) return v
    await sleep(100)
  }
  throw new Error(name + ' does not show up: ' + JSON.stringify(await dahye.get('/villagers')))
}
/** Talks until the main question is there. A villager sometimes greets first, or ends the conversation at once. */
async function talkToMain(name) {
  let d
  for (let i = 0; i < 12; i++) {
    d = d?.evidence.dialogue && d.evidence.dialogue.question !== 'main'
      ? await done('villager_answer', { answer: d.evidence.dialogue.answers[0].id })
      : await done('villager_talk', { villager: name })
    if (d.evidence.dialogue?.question === 'main') return d
  }
  throw new Error('never got to the main question: ' + JSON.stringify(d))
}

await runCases({
  async 'lists villagers'() {
    const v = await villager('Amy', 6, 0)
    check((await nbt('Amy', 'UUID')).includes('[I;') && v.hearts === 0 && v.age === 'adult' && v.gender === 'female' && v.move === 'move'
      && v.job === 'none' && v.dist > 4 && v.text.personality && v.text.mood && v.profession, JSON.stringify(v))
    return `${v.personality} ${v.text.personality}, ${v.mood} ${v.text.mood}, ${v.profession} ${v.text.profession}`
  },
  async 'talks and answers'() {
    await villager('Amy', 8, 3)
    const d = await talkToMain('Amy')
    const { answers } = d.evidence.dialogue
    check(answers.some(a => a.id === 'chat') && answers.every(a => a.text && !a.text.startsWith('dialogue.')), show(d))
    check(await screen() === 'InteractScreen', 'the conversation should stay open')
    const again = await done('villager_talk', { villager: 'Amy' })
    check(again.evidence.dialogue.question === 'main', show(again))
    const bad = await fails('BAD_ARGS', 'villager_answer', { answer: 'nonsense' })
    check(bad.evidence.dialogue.answers.length === answers.length, JSON.stringify(bad))
    const joke = await done('villager_answer', { answer: 'joke' })
    check(joke.evidence.dialogue || joke.evidence.said.length, show(joke))
    await done('goto', { pos: at(-3, 0, 0) })
    check(await screen() !== 'InteractScreen', 'another action should close the conversation')
    await fails('NO_DIALOGUE', 'villager_answer', { answer: 'chat' })
    const heard = dahye.events.filter(e => e.type === 'villager_say').at(-1)?.data
    return `${d.sec} s; ${answers.map(a => a.text).join('/')}; heard ${JSON.stringify(heard?.text)}`
  },
  async 'earns hearts by talking'() {
    await villager('Amy', 3, 0)
    let sum = 0, talks = 0
    while (talks++ < 8 && sum === 0) {
      await talkToMain('Amy')
      let d = await done('villager_answer', { answer: 'chat' })
      sum += d.evidence.heartsDelta
      for (let i = 0; i < 5 && d.evidence.dialogue && d.evidence.dialogue.question !== 'main'; i++) {
        d = await done('villager_answer', { answer: d.evidence.dialogue.answers[0].id })
        sum += d.evidence.heartsDelta
      }
    }
    const v = (await dahye.get('/villagers')).villagers[0]
    const server = [...(await nbt('Amy', 'Memories')).matchAll(/hearts: (-?\d+)/g)].map(m => Number(m[1]))
    check(server.includes(v.hearts) && sum !== 0, `hearts ${v.hearts}, on the server ${server}, sum ${sum}`)
    return `${talks} talks, ${v.hearts} hearts`
  },
  async 'follow, stay and move'() {
    await villager('Amy', 5, 2)
    const f = await done('villager_command', { villager: 'Amy', command: 'follow' })
    check(f.evidence.checked && f.evidence.villager.move === 'follow' && await screen() !== 'InteractScreen', show(f))
    await done('goto', { pos: at(-10, 0, 0) })
    await sleep(3000)
    const near = (await dahye.get('/villagers')).villagers[0]
    check(near.dist < 6, 'she does not follow: ' + JSON.stringify(near))
    const s = await done('villager_command', { villager: 'Amy', command: 'stay' })
    check(s.evidence.villager.move === 'stay', show(s))
    await done('villager_command', { villager: 'Amy', command: 'stay' }) // already there
    const m = await done('villager_command', { villager: 'Amy', command: 'move' })
    check(m.evidence.villager.move === 'move', show(m))
    return `${f.sec}, ${s.sec}, ${m.sec} s; follows at ${near.dist}`
  },
  async 'only gives orders that are offered'() {
    await villager('Amy', 3, 0)
    const e = await fails('VILLAGER_REFUSED', 'villager_command', { villager: 'Amy', command: 'harvesting' })
    check(!e.evidence.villager.commands.includes('harvesting') && e.evidence.villager.commands.includes('follow'), JSON.stringify(e))
    check(await screen() !== 'InteractScreen', 'the screen is still open')
    await fails('BAD_ARGS', 'villager_command', { villager: 'Amy', command: 'infected' })
    await fails('NEEDS_CONFIRMATION', 'villager_command', { villager: 'Amy', command: 'execute' })
    const h = await done('villager_command', { villager: 'Amy', command: 'gohome' })
    check(h.evidence.checked === false, show(h))
    return `${e.evidence.villager.commands.join(' ')}; gohome: ${h.evidence.said}`
  },
  async 'gives work to a mercenary'() {
    await villager('Bob', 3, 0, ',VillagerData:{type:"minecraft:plains",profession:"mca:mercenary",level:1},DespawnDelay:72000')
    await rcon.run('give Dahye minecraft:iron_axe 1')
    await sleep(400)
    const none = await run('villager_command', { villager: 'Bob', command: 'chopping' }) // may start and give up at once
    await done('villager_command', { villager: 'Bob', command: 'stopworking' })
    await done('villager_gift', { villager: 'Bob', item: 'iron_axe' })
    const w = await done('villager_command', { villager: 'Bob', command: 'chopping' })
    check(w.evidence.checked && w.evidence.villager.job === 'chop', show(w))
    const s = await done('villager_command', { villager: 'Bob', command: 'stopworking' })
    check(s.evidence.villager.job === 'none', show(s))
    check(w.evidence.said.length === 1, 'did not hear the villager: ' + show(w))
    return `without an axe: ${none.data.err?.evidence.said ?? none.data.evidence.said}; with one: ${w.sec} s, said ${w.evidence.said}`
  },
  async 'gives presents'() {
    await villager('Amy', 5, -3)
    await rcon.run('give Dahye minecraft:bread 5', 'give Dahye minecraft:dirt 3')
    await sleep(400)
    const g = await done('villager_gift', { villager: 'Amy', item: 'bread', count: 2 })
    check(g.evidence.given === 2 && g.delta.inv.bread === -2 && await has('bread') === 3, show(g))
    const d = await fails('VILLAGER_REFUSED', 'villager_gift', { villager: 'Amy', item: 'dirt' })
    check(d.evidence.given === 0 && await has('dirt') === 3, JSON.stringify(d))
    await fails('MISSING_MATERIAL', 'villager_gift', { villager: 'Amy', item: 'diamond' })
    await rcon.run('give Dahye mca:engagement_ring 1')
    await sleep(400)
    await fails('NEEDS_CONFIRMATION', 'villager_gift', { villager: 'Amy', item: 'mca:engagement_ring' })
    const r = await fails('VILLAGER_REFUSED', 'villager_gift', { villager: 'Amy', item: 'mca:engagement_ring', confirmed: true })
    return `${g.sec} s, ${g.evidence.heartsDelta} hearts, said ${g.evidence.said}; dirt: ${d.evidence.said}; ring: ${r.evidence.said}`
  },
  async 'a good present earns hearts'() {
    await villager('Amy', 3, 0)
    await rcon.run('give Dahye minecraft:diamond 1')
    await sleep(400)
    const g = await done('villager_gift', { villager: 'Amy', item: 'diamond' })
    check(g.evidence.heartsDelta > 0 && g.evidence.villager.hearts === g.evidence.heartsDelta, show(g))
    return `${g.evidence.heartsDelta} hearts, said ${g.evidence.said}`
  },
  async 'adopts a child only with a yes'() {
    await villager('Kid', 3, 0, ',Age:-10000')
    await rcon.run('data merge entity @e[tag=vt_Kid,limit=1] {AgeState:3}')
    await sleep(500)
    const m = await talkToMain('Kid')
    check(m.evidence.dialogue.answers.some(a => a.id === 'adopt') && !m.evidence.villager.commands.includes('harvesting'), show(m))
    const q = await done('villager_answer', { answer: 'adopt' })
    check(q.evidence.dialogue.question === 'adopt', show(q))
    const no = await fails('NEEDS_CONFIRMATION', 'villager_answer', { answer: 'confirm' })
    check(await screen() === 'InteractScreen', 'being asked first should not end the conversation')
    const y = await done('villager_answer', { answer: 'confirm', confirmed: true })
    check(y.evidence.said.length === 1, show(y))
    const after = await talkToMain('Kid')
    const { relation, commands } = after.evidence.villager
    check([relation.father, relation.mother].includes('Dahye') && commands.includes('harvesting'), show(after))
    return `${m.evidence.villager.age}; ${no.msg}; said ${y.evidence.said}; ${JSON.stringify(relation)}`
  },
  async 'finds the right villager'() {
    await fails('NO_VILLAGER', 'villager_talk', { villager: 'Nobody' })
    await villager('Amy', 3, 0)
    await rcon.run(`summon mca:female_villager ${X - 3} ${Y} ${Z} {CustomName:'"Amy"',Tags:["vt"],AgeState:5}`)
    await sleep(600)
    const e = await fails('VILLAGER_AMBIGUOUS', 'villager_talk', { villager: 'amy' })
    check(e.evidence.villagers.length === 2, JSON.stringify(e))
    const id = e.evidence.villagers[1].id
    const t = await done('villager_talk', { villager: id })
    check(t.evidence.villager.id === id, show(t))
  },
  async 'does not reach through walls'() {
    await villager('Amy', 6, 0)
    await rcon.run(`tp @e[tag=vt] ${X + 6} ${Y} ${Z}`, `fill ${X + 5} ${Y} ${Z - 1} ${X + 7} ${Y + 3} ${Z + 1} stone hollow`,
      `fill ${X + 6} ${Y} ${Z} ${X + 6} ${Y + 2} ${Z} air`)
    await sleep(300)
    const e = await fails('NAV_NO_PATH', 'villager_talk', { villager: 'Amy' }, 60)
    return e.msg
  },
  async 'registers a building'() {
    const box = (a, b, block) => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} minecraft:${block}`
    await rcon.run(box([4, 0, 4], [10, 4, 10], 'oak_planks'), box([5, 0, 5], [9, 3, 9], 'air'))
    const stand = async (...p) => { await rcon.run('tp Dahye ' + at(...p).map((v, i) => i === 1 ? v : v + 0.5).join(' ')); await sleep(600) }
    try {
      await stand(7, 0, 7)
      await rcon.run(`setblock ${at(7, 0, 4).join(' ')} minecraft:oak_door[half=lower,facing=south]`, `setblock ${at(7, 1, 4).join(' ')} minecraft:oak_door[half=upper,facing=south]`,
        `setblock ${at(5, 0, 8).join(' ')} minecraft:red_bed[part=foot,facing=south]`, `setblock ${at(5, 0, 9).join(' ')} minecraft:red_bed[part=head,facing=south]`)
      const first = (await done('register_building', {})).evidence
      check(first.result === 'success' && !first.already && first.building.size >= 25 && first.village.buildings >= 1, JSON.stringify(first))
      check(await screen() === null, 'the blueprint is still open')
      const { village } = await dahye.get('/village')
      const listed = village.buildings.find(b => b.id === first.building.id)
      check(listed?.type === first.building.type && listed.from[1] === Y && typeof village.autoScan === 'boolean' && await screen() === null, JSON.stringify(village))
      await stand(8, 0, 8)
      const again = (await done('register_building', {})).evidence
      check(again.already && again.village.buildings === first.village.buildings, JSON.stringify(again))
      await stand(0, 0, 0)
      const outside = await fails('BUILDING_REFUSED', 'register_building', {})
      return `${first.building.type} ${first.building.text}, size ${first.building.size}; again: ${again.result}; outside: ${outside.evidence.result}`
    } finally {
      await rcon.run(box([4, 0, 4], [10, 4, 10], 'air'))
      await stand(7, 0, 7)
      // MCA 7.7.36 keeps a building that is gone
      const { village } = await dahye.get('/village')
      if (village?.population === 0) await rcon.run(`execute as Dahye at Dahye run mca-admin removeVillageWithId ${village.id}`)
    }
  },
  async 'cancel closes the screen'() {
    await villager('Amy', 7, 0)
    await dahye.post('/actions', { actionId: 'v_cancel_' + Date.now(), cmd: 'villager_command', args: { villager: 'Amy', command: 'follow' } })
    for (let i = 0; i < 100 && await screen() !== 'InteractScreen'; i++) await sleep(20)
    check(await screen() === 'InteractScreen', 'the screen never opened')
    await dahye.post('/actions/current/cancel')
    await sleep(200)
    check(await screen() !== 'InteractScreen', 'the screen is still open')
    await done('villager_command', { villager: 'Amy', command: 'follow' })
  },
  async 'danger closes the conversation'() {
    await villager('Amy', 3, 0)
    await talkToMain('Amy')
    await rcon.run('difficulty easy', `summon minecraft:zombie ${at(-7, 0, 0).join(' ')} {Tags:["vt"],ArmorItems:[{},{},{},{id:"minecraft:iron_helmet",count:1}]}`)
    try {
      await dahye.waitFor('danger', e => e.type === 'danger' && e.data.kind === 'hostile' && e.data.phase === 'start' && Date.now() - e.at < 5000, 8000)
      await sleep(200)
      check(await screen() !== 'InteractScreen', 'she still talks')
    } finally {
      await rcon.run('kill @e[type=minecraft:zombie]', 'difficulty peaceful')
    }
  }
}, async () => {
  await dahye.post('/actions/current/cancel').catch(() => {})
  await rcon.run('kill @e[tag=vt]', 'time set day', 'gamerule doDaylightCycle false', 'gamerule doMobSpawning false', 'difficulty peaceful',
    `execute in minecraft:overworld run tp Dahye ${X} ${Y + 1} ${Z} 0 0`)
  await sleep(300)
  await rcon.run(`fill ${X - 16} ${Y - 1} ${Z - 12} ${X + 16} ${Y - 1} ${Z + 12} stone`, `fill ${X - 16} ${Y} ${Z - 12} ${X + 16} ${Y + 4} ${Z + 12} air`,
    `fill ${X - 16} ${Y} ${Z - 12} ${X + 16} ${Y + 1} ${Z + 12} glass outline`.replace(' outline', ''),
    `fill ${X - 15} ${Y} ${Z - 11} ${X + 15} ${Y + 1} ${Z + 11} air`, `tp Dahye ${X} ${Y} ${Z} 0 0`, 'clear Dahye', 'effect give Dahye minecraft:saturation 1 5 true',
    'kill @e[type=minecraft:item,distance=..64]')
  await sleep(500)
})
