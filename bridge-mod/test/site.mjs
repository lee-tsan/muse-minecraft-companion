// In-game tests of work on uneven ground: village paths, fences, beds, digging, and the questions about whole areas.
// Needs `gradlew runServer` and `gradlew runDahye`.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 2000, Y = 150, Z = 3000
let n = 0
const show = r => JSON.stringify(r.data ?? r)
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const set = (p, block) => `setblock ${at(...p).join(' ')} minecraft:${block}`
const fill = (a, b, block) => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} minecraft:${block}`
const is = async (p, block) => (await rcon.run(`execute if block ${at(...p).join(' ')} minecraft:${block}`)).includes('passed')
const stand = async (x, y, z) => { await rcon.run(`tp Dahye ${X + x + 0.5} ${Y + y} ${Z + z + 0.5}`); await sleep(500) }
const give = async (...items) => { await rcon.run(...items.map(i => 'give Dahye minecraft:' + i)); await sleep(400) }

async function run(cmd, args, sec = 40) {
  const a = await dahye.post('/actions', { actionId: `s_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done' && r.data.verified, `${cmd} ${JSON.stringify(args)}: ${show(r)}`)
  return r.data
}
async function fails(code, cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.data.err?.code === code, `${cmd} should end with ${code}: ${show(r)}`)
  return r.data.err
}

await runCases({
  async 'walks and places on a village path'() {
    await rcon.run(fill([-6, -1, -6], [12, -1, 12], 'dirt_path'))
    await stand(0, 0, 0)
    check((await dahye.get('/state')).pos[1] === Y, 'she thinks that she stands in the path')
    await done('goto', { pos: at(4, 0, 4), range: 0 })
    await give('oak_fence 12', 'oak_fence_gate 1', 'crafting_table 1')
    const sec = []
    for (const [dx, dz] of [[4, 3], [5, 3], [3, 3], [2, 3], [2, 4], [2, 5]]) sec.push((await done('place_block', { item: 'oak_fence', pos: at(dx, 0, dz) })).sec)
    await done('place_block', { item: 'oak_fence_gate', pos: at(2, 0, 6) })
    // Next to a closed gate, which a plain click would open
    await done('place_block', { item: 'oak_fence', pos: at(2, 0, 7) })
    check(await is([2, 0, 6], 'oak_fence_gate[open=false]'), 'she opened the gate')
    return `${Math.max(...sec)} s at most`
  },
  async 'digs up a path and the ground'() {
    await rcon.run(fill([-6, -1, -6], [6, -1, 6], 'dirt_path'), fill([-6, -2, -6], [6, -2, 6], 'dirt'))
    await give('iron_shovel')
    const sec = []
    for (const p of [[2, -1, 0], [2, -2, 0], [3, -1, 1], [0, -1, 0]]) {
      const r = await done('dig_block', { pos: at(...p) })
      check(await is(p, 'air'), 'still there: ' + p)
      sec.push(r.sec + (r.evidence.gained.dirt ? '' : ' left ' + r.evidence.onGround.length))
    }
    // Behind a wall it has to tunnel
    await rcon.run(fill([5, 0, -3], [9, 4, 3], 'dirt'))
    await done('dig_block', { pos: at(7, 1, 0) })
    return sec.join(', ') + ' s'
  },
  async 'beds fit where there is room, or say why not'() {
    // A room of 2 x 3
    await rcon.run(fill([2, 0, 2], [5, 2, 6], 'oak_planks'), fill([3, 0, 3], [4, 2, 5], 'air'), 'give Dahye minecraft:white_bed 4')
    await stand(4, 0, 5)
    await done('place_block', { item: 'white_bed', pos: at(3, 0, 4), state: { facing: 'north' } })
    check(await is([3, 0, 3], 'white_bed[part=head]'), 'the head is not in the north')
    // The only free direction is north, whatever way she looks
    await done('place_block', { item: 'white_bed', pos: at(4, 0, 4) })
    check(await is([4, 0, 3], 'white_bed[part=head,facing=north]'), 'the second bed lies wrong')
    const no = await fails('NAV_NO_PATH', 'place_block', { item: 'white_bed', pos: at(3, 0, 5), state: { facing: 'west' } })
    const west = no.evidence.bed.find(b => b.facing === 'west')
    check(west.free === false && west.block === 'oak_planks' && no.evidence.spots.length, JSON.stringify(no))
    return JSON.stringify(no.evidence.spots.slice(0, 3))
  },
  async 'says why it cannot place'() {
    await give('stone 4')
    await rcon.run(set([2, -1, 2], 'dirt_path'), 'give Dahye mca:upright_headstone')
    await sleep(400)
    const grave = await fails('NAV_NO_PATH', 'place_block', { item: 'mca:upright_headstone', pos: at(2, 0, 2) })
    check(grave.evidence.cannotStandOn === 'dirt_path', JSON.stringify(grave))
    await done('place_block', { item: 'mca:upright_headstone', pos: at(2, 0, 3) })
    const air = await fails('NAV_NO_PATH', 'place_block', { item: 'stone', pos: at(3, 3, 3) })
    check(Object.keys(air.evidence.against).length === 0, JSON.stringify(air))
    // High up at the side of a tower: only with something to climb on
    await rcon.run(fill([6, 0, 6], [6, 7, 6], 'stone_bricks'))
    await sleep(500)
    const high = await fails('NAV_NO_PATH', 'place_block', { item: 'stone', pos: at(5, 7, 6) })
    check(high.evidence.against.east === 'stone_bricks' && high.evidence.spots[0].why, JSON.stringify(high))
    await give('dirt 32')
    const r = await done('place_block', { item: 'stone', pos: at(5, 7, 6), climb: true })
    return `${high.evidence.spots[0].why}; climbed in ${r.sec} s`
  },
  async 'gets out of a gravestone'() {
    const sec = []
    for (const [facing, ox, oz, y] of [['north', 0.86, 0.86, 0.2], ['east', 0.86, 0.86, 0.2], ['north', 0.5, 0.5, 1.1], ['west', 0.2, 0.5, 1.1]]) {
      await rcon.run(`setblock ${at(0, 0, 0).join(' ')} mca:upright_headstone[facing=${facing}]`, `tp Dahye ${X + ox} ${Y + y} ${Z + oz}`)
      await sleep(500)
      sec.push((await done('goto', { pos: at(5, 0, 3) })).sec)
    }
    // It walks around a row of them, not into it
    await rcon.run(`fill ${at(2, 0, -2).join(' ')} ${at(2, 0, 2).join(' ')} mca:upright_headstone[facing=east]`, `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
    await sleep(500)
    const around = (await done('goto', { pos: at(5, 0, 0) })).sec
    check(around < 4, 'it took ' + around + ' s to go around')
    return sec.join(', ') + ' s, around ' + around + ' s'
  },
  async 'sleeps through the night'() {
    await rcon.run(set([3, 0, 3], 'red_bed[part=foot,facing=south]'), set([3, 0, 4], 'red_bed[part=head,facing=south]'), 'time set 13000', 'gamerule doDaylightCycle true')
    await sleep(1500) // the time is sent once a second
    try {
      const r = await done('sleep', {})
      check(r.evidence.nightSkipped !== r.evidence.stillInBed, show(r))
      return JSON.stringify(r.evidence) + ` ${r.sec} s`
    } finally {
      await dahye.post('/actions', { actionId: 'up' + Date.now(), cmd: 'goto', args: { pos: at(0, 0, 0) } })
      await rcon.run('time set day')
      await sleep(500)
    }
  },
  async 'reads whole areas'() {
    await rcon.run(set([3, 0, 2], 'oak_stairs[facing=west,half=top]'), fill([5, 0, 5], [5, 3, 5], 'oak_log'), set([5, 4, 5], 'oak_leaves[persistent=true]'))
    await sleep(500)
    const q = (a, b) => `from=${a.join()}&to=${b.join()}`
    const t = Date.now()
    const big = await dahye.get('/blocks?' + q(at(-16, -8, -16), at(15, 23, 15)))
    const ms = Date.now() - t
    check(big.data?.length === 32768 && big.size.join() === '32,32,32', show(big).slice(0, 300))
    const cell = (r, dx, dy, dz) => r.palette[r.data[((Y + dy - r.from[1]) * r.size[2] + (Z + dz - r.from[2])) * r.size[0] + X + dx - r.from[0]]]
    check(cell(big, 3, 0, 2) === 'oak_stairs' && cell(big, 3, -1, 2) === 'stone' && cell(big, 3, 1, 2) === 'air', cell(big, 3, 0, 2))
    const one = await dahye.get('/blocks?' + q(at(3, 0, 2), at(3, 0, 2)) + '&states=1')
    check(one.palette[0].includes('facing=west') && one.palette[0].includes('half=top'), JSON.stringify(one))
    check((await dahye.get('/blocks?' + q(at(0, 0, 0), at(40, 40, 40)))).err?.code === 'BAD_ARGS', 'too much was accepted')
    const s = await dahye.get(`/surface?from=${X + 4},${Z + 5}&to=${X + 5},${Z + 5}`)
    check(s.top.join() === `${Y - 1},${Y + 4}` && s.ground.join() === `${Y - 1},${Y - 1}` && s.palette[s.topBlock[1]] === 'oak_leaves', JSON.stringify(s))
    return `32768 blocks in ${ms} ms`
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doDaylightCycle false', 'gamerule doTileDrops true', 'time set day', 'gamemode survival Dahye',
    `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, 'effect give Dahye minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  while (!(await rcon.run(fill([-16, -3, -16], [20, -1, 20], 'stone'), `execute if block ${at(20, -1, 20).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-16, 0, -16], [20, 11, 20], 'air'), 'clear Dahye', 'kill @e[type=item]', 'effect give Dahye minecraft:instant_health', `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
  await sleep(700)
  dahye.events.length = 0
})