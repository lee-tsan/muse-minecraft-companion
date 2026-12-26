// In-game tests of the bridge API. Needs `gradlew runServer`, `gradlew runDahye` and `gradlew runTester`
// (a second player whose own bridge, on another port, makes it talk and walk).
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()
const tester = new Bridge(path.join(path.dirname(fileURLToPath(import.meta.url)), '../run/tester/bridge.env'))

// A flat stone field in the air
const X = 2000, Y = 150, Z = 2000
let n = 0
const newId = () => `t_${Date.now()}_${n++}`
const act = (cmd, args, more) => dahye.post('/actions', { actionId: newId(), cmd, args, ...more })
const result = (id, sec) => dahye.waitFor('result of ' + id, e => e.type.startsWith('action_') && e.data.actionId === id, sec * 1000)

const run = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'run')

/** Writes a Sponge v2 schematic. `block` gives the block of a cell, without `minecraft:`. */
function writeSchematic(file, w, h, l, block) {
  const palette = []
  const cells = []
  for (let y = 0; y < h; y++) for (let z = 0; z < l; z++) for (let x = 0; x < w; x++) {
    const name = 'minecraft:' + (block(x, y, z) ?? 'air')
    if (!palette.includes(name)) palette.push(name)
    cells.push(palette.indexOf(name))
  }
  const num = (size, v) => { const b = Buffer.alloc(size); b.writeIntBE(v, 0, size); return b }
  const tag = (type, name, body) => Buffer.concat([num(1, type), num(2, name.length), Buffer.from(name), body])
  const end = num(1, 0)
  const blocks = Buffer.from(cells)
  const nbt = tag(10, 'Schematic', Buffer.concat([
    tag(3, 'Version', num(4, 2)), tag(3, 'DataVersion', num(4, 3955)),
    tag(2, 'Width', num(2, w)), tag(2, 'Height', num(2, h)), tag(2, 'Length', num(2, l)), tag(3, 'PaletteMax', num(4, palette.length)),
    tag(10, 'Palette', Buffer.concat([...palette.map((name, i) => tag(3, name, num(4, i))), end])),
    tag(7, 'BlockData', Buffer.concat([num(4, blocks.length), blocks])), end]))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, zlib.gzipSync(nbt))
}

await runCases({
  async 'builds a schematic, or says what is missing'() {
    writeSchematic(path.join(run, 'schematics/bridge-test.schem'), 3, 2, 3, (x, y) => ['cobblestone', 'oak_planks'][y])
    await rcon.run('give Dahye minecraft:cobblestone 9', 'give Dahye minecraft:oak_planks 4')
    await sleep(500)
    const args = { file: 'bridge-test.schem', origin: [X + 4, Y, Z + 6] }
    const first = await result((await act('build_schematic', args)).actionId, 45)
    check(first.data.err?.code === 'MISSING_MATERIAL' && first.data.err.evidence.need.find(n => n.item === 'oak_planks')?.count === 5, JSON.stringify(first.data))
    await rcon.run('give Dahye minecraft:oak_planks 5')
    await sleep(500)
    const r = await result((await act('build_schematic', args)).actionId, 45)
    check(r.type === 'action_done' && r.data.evidence.total === 18, JSON.stringify(r.data))
    return `${first.data.sec} s + ${r.data.sec} s`
  },
  async 'places blocks in a direction'() {
    await rcon.run('give Dahye minecraft:oak_stairs 8', 'give Dahye minecraft:oak_log 4', 'give Dahye minecraft:oak_slab 4', 'give Dahye minecraft:furnace 2')
    await sleep(500)
    const wanted = [
      ...['north', 'south', 'east', 'west'].map(facing => ['oak_stairs', { facing, half: 'bottom' }]),
      ['oak_log', { axis: 'y' }], ['furnace', { facing: 'west' }], ['furnace', { facing: 'north' }]]
    let i = 0, sec = 0
    for (const [item, state] of wanted) {
      const pos = [X + 3 + 2 * i++, Y, Z + 3]
      const r = await result((await act('place_block', { item, pos, state })).actionId, 30)
      check(r.type === 'action_done', `${item} ${JSON.stringify(state)}: ${JSON.stringify(r.data)}`)
      const s = Object.entries(state).map(([k, v]) => `${k}=${v}`).join()
      check((await rcon.run(`execute if block ${pos.join(' ')} minecraft:${item}[${s}]`)).includes('passed'), `${item} is not ${s}`)
      sec = Math.max(sec, r.data.sec)
    }
    // These need the side of a block
    await rcon.run(`setblock ${X} ${Y} ${Z + 7} minecraft:stone`, `setblock ${X} ${Y + 1} ${Z + 7} minecraft:stone`)
    await sleep(400)
    for (const [item, state, pos] of [['oak_log', { axis: 'x' }, [X + 1, Y, Z + 7]], ['oak_slab', { type: 'top' }, [X - 1, Y + 1, Z + 7]],
      ['oak_stairs', { facing: 'north', half: 'top' }, [X, Y + 1, Z + 6]]]) {
      const r = await result((await act('place_block', { item, pos, state })).actionId, 30)
      const s = Object.entries(state).map(([k, v]) => `${k}=${v}`).join()
      check(r.type === 'action_done' && (await rcon.run(`execute if block ${pos.join(' ')} minecraft:${item}[${s}]`)).includes('passed'), `${item} ${s}: ${JSON.stringify(r.data)}`)
    }
    for (const state of [{ facing: 'up' }, { shape: 'straight' }, {}, 'north']) {
      const r = await act('place_block', { item: 'oak_stairs', pos: [X + 3, Y, Z + 9], state })
      check(r.err?.code === 'BAD_ARGS', `${JSON.stringify(state)}: ${JSON.stringify(r)}`)
    }
    return `at most ${sec} s each`
  },
  async 'builds a house with a roof of stairs'() {
    const house = (x, y, z) => {
      const end = x === 0 || x === 6
      if (y === 0) return 'cobblestone'
      if (y < 4) return x === 3 && z === 0 && y < 3 ? null : end || z === 0 || z === 6 ? 'oak_planks' : null
      const i = y - 4
      if (i === 3) return z === 3 ? 'oak_planks' : null
      if (z === i || z === 6 - i) return `oak_stairs[facing=${z === i ? 'south' : 'north'},half=bottom,shape=straight,waterlogged=false]`
      return end && z > i && z < 6 - i ? 'oak_planks' : null
    }
    writeSchematic(path.join(run, 'schematics/bridge-house.schem'), 7, 8, 7, house)
    const box = `${X} ${Y} ${Z + 1} ${X + 16} ${Y + 14} ${Z + 17}`
    await rcon.run(`fill ${box} minecraft:air`, 'give Dahye minecraft:cobblestone 64', 'give Dahye minecraft:oak_planks 128',
      'give Dahye minecraft:oak_stairs 42', 'give Dahye minecraft:dirt 64', 'give Dahye minecraft:iron_axe', 'give Dahye minecraft:iron_shovel')
    await sleep(500)
    try {
      const r = await result((await act('build_schematic', { file: 'bridge-house.schem', origin: [X + 5, Y, Z + 5] })).actionId, 420)
      check(r.type === 'action_done' && r.data.evidence.byHand === 42, JSON.stringify(r.data))
      let stairs = 0
      for (let i = 0; i < 3; i++) for (const [z, facing] of [[i, 'south'], [6 - i, 'north']]) {
        for (let x = 0; x < 7; x++) {
          stairs += (await rcon.run(`execute if block ${X + 5 + x} ${Y + 4 + i} ${Z + 5 + z} minecraft:oak_stairs[facing=${facing},half=bottom]`)).includes('passed')
        }
      }
      check(stairs === 42, `${stairs} of 42 stairs are right`)
      const left = /(\d+)/.exec(await rcon.run(`fill ${box} minecraft:air replace minecraft:dirt`))?.[1] ?? 0
      return `${r.data.sec} s, ${left} blocks of scaffolding left`
    } finally {
      await rcon.run(`fill ${box} minecraft:air`)
    }
  },
  async 'delay from the server to the event'() {
    const marks = []
    for (let i = 0; i < 10; i++) {
      const text = `ping ${Date.now()}`
      await tester.post('/say', { text })
      const e = await dahye.waitFor('chat', e => e.type === 'chat' && e.data.text === text, 3000)
      marks.push([text, e.at])
      await sleep(1100) // the server kicks players who talk too fast
    }
    const lines = fs.readFileSync(path.join(run, 'server/logs/latest.log'), 'utf8').split('\n')
    const ms = marks.map(([text, at]) => {
      const [, h, m, s, f] = /(\d\d):(\d\d):(\d\d)\.(\d{3})\]/.exec(lines.find(l => l.includes(text)))
      return at - new Date(at).setHours(h, m, s, f)
    }).sort((a, b) => a - b)
    check(ms.at(-1) < 100, 'too slow: ' + ms)
    return `median ${ms[5]} ms, longest ${ms.at(-1)} ms`
  },
  async 'chat event with the speaker snapshot'() {
    await rcon.run(`tp Tester ${X + 4} ${Y} ${Z} 0 0`, `setblock ${X + 4} ${Y + 1} ${Z + 4} minecraft:furnace`,
      `setblock ${X + 5} ${Y} ${Z} minecraft:chest`, 'item replace entity Tester weapon.mainhand with minecraft:iron_pickaxe')
    await sleep(1000)
    const t = Date.now()
    await tester.post('/say', { text: '多慧，幫我拿我旁邊箱子裡的火把' })
    const e = await dahye.waitFor('chat', e => e.type === 'chat', 3000)
    const { sender, text, addressed, speaker: s } = e.data
    check(sender === 'Tester' && addressed && text === '多慧，幫我拿我旁邊箱子裡的火把', JSON.stringify(e.data))
    check(s.held === 'iron_pickaxe' && s.lookBlock?.name === 'furnace' && s.nearContainers[0]?.name === 'chest', JSON.stringify(s))
    return `${e.at - t} ms from saying it to the event, including both clients and the server`
  },
  async 'own chat is not reported and commands are refused'() {
    const sayId = newId()
    check((await dahye.post('/say', { text: '好，我知道了', sayId })).ok, 'say failed')
    check((await dahye.post('/say', { text: '好，我知道了', sayId })).duplicate, 'sayId was not recognised')
    check((await dahye.post('/say', { text: '/kill' })).err?.code === 'BAD_ARGS', '/ accepted')
    check((await dahye.post('/say', { text: ' #goto 0 0' })).err?.code === 'BAD_ARGS', '# accepted')
    await sleep(500)
    check(!dahye.events.some(e => e.type === 'chat'), 'own chat came back')
  },
  async 'resending an action does not run it twice'() {
    const req = { actionId: newId(), cmd: 'goto', args: { pos: [X + 10, Y, Z] } }
    const [a, b] = [await dahye.post('/actions', req), await dahye.post('/actions', req)]
    check(a.ok && !a.duplicate && b.duplicate && b.status === 'running', JSON.stringify([a, b]))
    const r = await result(req.actionId, 20)
    check(r.type === 'action_done' && r.data.verified, JSON.stringify(r.data))
    const c = await dahye.post('/actions', req)
    check(c.duplicate && c.status === 'done' && c.result.ok, JSON.stringify(c))
    return `${r.data.sec} s`
  },
  async 'events missed while disconnected are replayed'() {
    const first = new Bridge()
    const stop = await first.listen()
    await dahye.post('/reflex/cfg', { fleeHp: 6 })
    await sleep(300)
    const last = first.events.findLast(e => e.id)
    await stop()
    await dahye.post('/reflex/cfg', { fleeHp: 5 })
    await dahye.post('/reflex/cfg', { fleeHp: 6 })
    const second = new Bridge()
    const stop2 = await second.listen(last.id)
    await sleep(500)
    await stop2()
    const seqs = second.events.filter(e => e.id).map(e => e.seq)
    check(seqs.length === 2 && seqs[0] === last.seq + 1, JSON.stringify([last.seq, seqs]))
  },
  async 'bad requests'() {
    check((await act('teleport', {})).err.code === 'UNKNOWN_CMD', 'unknown cmd')
    check((await act('goto', { pos: [1, 2] })).err.code === 'BAD_ARGS', 'pos')
    check((await act('gather', { blocks: 'no_such_block' })).err.code === 'BAD_ARGS', 'block')
    check((await act('gather', { blocks: 'diamond_ore' })).err.code === 'MISSING_TOOL', 'tool')
    check((await act('come', { player: 'Nobody' })).err.code === 'PLAYER_OUT_OF_RANGE', 'player')
    check((await act('build_schematic', { file: '../x.schem' })).err.code === 'BAD_ARGS', 'file')
    check((await dahye.post('/reflex/cfg', { fleeHp: 99 })).err.code === 'BAD_ARGS', 'cfg range')
    check((await dahye.get('/nothing')).status === 404, '404')
  },
  async 'busy, preempt and cancel'() {
    const far = await act('goto', { pos: [X + 60, Y, Z] })
    await sleep(1500)
    const busy = await act('come', { player: 'Tester' })
    check(busy.status === 409 && busy.err.evidence.actionId === far.actionId, JSON.stringify(busy))
    const bad = await act('goto', {}, { preempt: true })
    check(bad.err && (await dahye.get('/state')).action === far.actionId, 'a bad preempt stopped the running action')
    const t = Date.now()
    const come = await act('come', { player: 'Tester' }, { preempt: true })
    check((await result(far.actionId, 2)).data.err.code === 'NAV_GOAL_PREEMPTED', 'no preempt event')
    const r = await result(come.actionId, 20)
    check(r.type === 'action_done', JSON.stringify(r.data))
    const again = await act('goto', { pos: [X + 60, Y, Z] })
    await sleep(1500)
    await dahye.post('/actions/current/cancel')
    check((await result(again.actionId, 2)).data.err.code === 'CANCELLED', 'no cancel event')
    await sleep(700)
    const a = (await dahye.get('/state')).pos
    await sleep(700)
    const b = (await dahye.get('/state')).pos
    check(a.join() === b.join(), `still moving after cancel: ${a} ${b}`)
    return `switched and arrived ${((r.at - t) / 1000).toFixed(1)} s after the preempt`
  },
  async 'follow keeps up with the player'() {
    const f = await act('follow', { player: 'Tester' })
    await tester.post('/actions', { actionId: newId(), cmd: 'goto', args: { pos: [X + 30, Y, Z + 20] } })
    await sleep(9000)
    const [a, b] = [(await dahye.get('/state')).pos, (await tester.get('/state')).pos]
    await dahye.post('/actions/' + f.actionId + '/cancel')
    const d = Math.hypot(a[0] - b[0], a[2] - b[2])
    check(b[0] >= X + 28 && d <= 5, `Tester at ${b}, Dahye at ${a}`)
    return `${d.toFixed(1)} blocks away at the end`
  },
  async 'moving does not break a wall, and reports no path'() {
    await rcon.run(`fill ${X + 20} ${Y} ${Z - 5} ${X + 26} ${Y + 3} ${Z + 1} minecraft:oak_planks hollow`)
    const a = await act('goto', { pos: [X + 23, Y + 1, Z - 2], range: 0 })
    const r = await result(a.actionId, 60)
    check(r.data.err?.code === 'NAV_NO_PATH', JSON.stringify(r.data))
    return `${r.data.sec} s`
  },
  async 'comes down from a roof'() {
    await rcon.run(`fill ${X + 6} ${Y} ${Z + 5} ${X + 9} ${Y + 3} ${Z + 8} oak_planks`, `tp Dahye ${X + 7} ${Y + 4} ${Z + 6}`)
    await sleep(500)
    const r = await result((await act('goto', { pos: [X, Y, Z] })).actionId, 30)
    const { hp } = await dahye.get('/state')
    await rcon.run(`fill ${X + 6} ${Y} ${Z + 5} ${X + 9} ${Y + 3} ${Z + 8} air`)
    check(r.type === 'action_done', JSON.stringify(r.data))
    return `${r.data.sec} s, ${hp} HP`
  },
  async 'gather 16 oak logs'() {
    for (const [dx, dz] of [[6, 6], [10, -6], [14, 5], [-8, 4], [-6, -8]]) {
      await rcon.run(`setblock ${X + dx} ${Y - 1} ${Z + dz} minecraft:dirt`, `fill ${X + dx} ${Y} ${Z + dz} ${X + dx} ${Y + 3} ${Z + dz} minecraft:oak_log`,
        `fill ${X + dx - 2} ${Y + 2} ${Z + dz - 2} ${X + dx + 2} ${Y + 4} ${Z + dz + 2} minecraft:oak_leaves[persistent=false] replace air`) // a tree, not a post
    }
    await rcon.run('give Dahye minecraft:iron_axe')
    await sleep(500)
    const a = await act('gather', { blocks: ['oak_log'], count: 16 })
    const r = await result(a.actionId, 100)
    check(r.type === 'action_done' && r.data.evidence.gained >= 16 && r.data.delta.inv.oak_log >= 16, JSON.stringify(r.data))
    return `${r.data.sec} s, ${JSON.stringify(r.data.evidence)}`
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doDaylightCycle false', 'gamerule doTileDrops true', 'time set day', 'gamemode survival Dahye', 'gamemode survival Tester',
    `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X + 4} ${Y + 1} ${Z}`,
    'effect give Dahye minecraft:levitation 1 0 true', 'effect give Tester minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  await tester.post('/actions/current/cancel').catch(() => {})
  // the chunks need a moment to load after the teleport
  while (!(await rcon.run(`fill ${X - 20} ${Y - 1} ${Z - 25} ${X + 70} ${Y - 1} ${Z + 25} minecraft:stone`,
    `execute if block ${X + 70} ${Y - 1} ${Z + 25} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(
    `fill ${X - 20} ${Y} ${Z - 25} ${X + 70} ${Y + 5} ${Z + 25} minecraft:air`, 'clear Dahye', 'kill @e[type=item]')
  await rcon.run(`tp Dahye ${X} ${Y} ${Z}`, `tp Tester ${X + 4} ${Y} ${Z}`)
  await sleep(1000)
  dahye.events.length = 0
})
