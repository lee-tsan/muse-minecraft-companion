// In-game tests of what she reports (deaths, worn tools, explosions) and of closed doors. Needs `gradlew runServer` and `gradlew runDahye`.
// Use a copy of the world: it changes rules and terrain.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 8000, Y = 100, Z = 8000, R = 16
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block, how = '') => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block} ${how}`.trim()
const set = (p, block) => `setblock ${at(...p).join(' ')} ${block}`
const system = (event, sec = 10) => dahye.waitFor(event, e => e.type === 'system' && e.data.event === event, sec * 1000).then(e => e.data)

await runCases({
  async 'tells how she died, where she is back and that nothing is lost'() {
    await rcon.run('gamerule keepInventory true', 'give Dahye minecraft:bread 3', 'damage Dahye 100 minecraft:fall')
    const death = await system('death')
    check(death.cause && !/^Dahye (died|死亡)/.test(death.cause), 'cause: ' + JSON.stringify(death)) // the death screen tells, here 以為能安然無恙的著地
    const back = await system('respawn', 15)
    check(back.pos && back.diedAt && Object.keys(back.lost).length === 0, JSON.stringify(back))
    return `${death.cause}; ${JSON.stringify(back)}`
  },
  async 'warns about a worn-out tool'() {
    await rcon.run('give Dahye minecraft:iron_pickaxe[damage=240]')
    const low = await system('tool_low', 5)
    check(low.item === 'iron_pickaxe' && low.left === 10, JSON.stringify(low))
    const s = await dahye.get('/state')
    check(s.durability.some(d => d.item === 'iron_pickaxe' && d.left === 10 && d.of === 250), JSON.stringify(s.durability))
    return JSON.stringify(low)
  },
  async 'reports an explosion she hears'() {
    await rcon.run(`summon tnt ${X + 10} ${Y} ${Z + 10} {fuse:1}`)
    const boom = await system('explosion', 5)
    check(Math.abs(boom.pos[0] - (X + 10)) <= 1 && boom.dist > 10 && boom.dist < 18, JSON.stringify(boom))
    return JSON.stringify(boom)
  },
  async 'walks into a house through a closed door'() {
    await rcon.run(fill([4, -1, -3], [10, 4, 3], 'oak_planks', 'hollow'), set([4, 0, 0], 'oak_door[half=lower,facing=west,open=false]'), set([4, 1, 0], 'oak_door[half=upper,facing=west,open=false]'))
    await sleep(800)
    const a = await dahye.post('/actions', { actionId: `d_${Date.now()}`, cmd: 'goto', args: { pos: at(8, 0, 0), range: 0 } })
    const r = await dahye.waitFor('result', e => e.type.startsWith('action_') && e.data.actionId === a.actionId, 60000)
    check(r.type === 'action_done', JSON.stringify(r.data).slice(0, 400))
    return `${r.data.sec} s`
  }
}, async () => {
  await rcon.run('difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'time set day', 'gamemode survival Dahye',
    `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, 'effect clear Dahye', 'effect give Dahye minecraft:levitation 1 0 true')
  await dahye.post('/actions/current/cancel')
  while (!(await rcon.run(fill([-R, -3, -R], [R, -3, R], 'stone'), `execute if block ${at(R, -3, R).join(' ')} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(fill([-R, -2, -R], [R, -1, R], 'stone'), fill([-R, 0, -R], [R, 8, R], 'air'), 'kill @e[type=item]', 'clear Dahye',
    'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true', `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`, `spawnpoint Dahye ${X} ${Y} ${Z}`)
  await sleep(800)
  dahye.events.length = 0
})
