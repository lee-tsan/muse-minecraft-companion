// In-game tests of torches, tunnels, clearing a box and sorting chests.
// Needs `gradlew runServer` and `gradlew runDahye`. Use a copy of the world: it changes terrain.
import { Rcon, Bridge, runCases, check, sleep } from './harness.mjs'

const rcon = await Rcon.connect()
const dahye = new Bridge()
await dahye.listen()

const X = 11000, Y = 150, Z = 11000
let n = 0
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const fill = (a, b, block) => `fill ${at(...a).join(' ')} ${at(...b).join(' ')} ${block}`
const state = () => dahye.get('/state')

async function run(cmd, args, sec = 60) {
  const a = await dahye.post('/actions', { actionId: `c_${Date.now()}_${n++}`, cmd, args })
  if (!a.ok) return { type: 'refused', data: a }
  return dahye.waitFor('result of ' + cmd, e => e.type.startsWith('action_') && e.data.actionId === a.actionId, sec * 1000)
}
async function done(cmd, args, sec) {
  const r = await run(cmd, args, sec)
  check(r.type === 'action_done', `${cmd} ${JSON.stringify(args)}: ${JSON.stringify(r.data)}`)
  return r.data
}
const err = r => r.data.err ?? r.data
async function blocks(a, b) {
  const [x1, y1, z1] = at(...a), [x2, y2, z2] = at(...b)
  const r = await dahye.get(`/blocks?from=${x1},${y1},${z1}&to=${x2},${y2},${z2}`)
  const count = {}
  for (const i of r.data) count[r.palette[i]] = (count[r.palette[i]] ?? 0) + 1
  return count
}
async function chest(dx, dy, dz) {
  const r = await rcon.run(`data get block ${at(dx, dy, dz).join(' ')} Items`)
  const items = {}
  for (const m of r.matchAll(/id: "minecraft:([a-z_]+)"[^}]*?count: (\d+)|count: (\d+)[^}]*?id: "minecraft:([a-z_]+)"/g)) {
    const id = m[1] ?? m[4], c = Number(m[2] ?? m[3])
    items[id] = (items[id] ?? 0) + c
  }
  return items
}

/** A stone block 40 long with her at its west face, inside a sealed room so that no sky light gets in. */
async function rock() {
  await rcon.run(fill([-2, -1, -4], [42, 6, 4], 'stone'), fill([-2, 0, -1], [0, 2, 1], 'air'), `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5} -90 0`)
  await sleep(1500)
}

await runCases({
  async 'puts torches down along a dark corridor'() {
    // a sealed stone corridor 30 long
    await rcon.run(fill([-2, -1, -2], [34, 3, 2], 'stone'), fill([-1, 0, 0], [32, 1, 0], 'air'), `tp Dahye ${X - 0.5} ${Y} ${Z + 0.5} -90 0`, 'give Dahye minecraft:torch 16')
    await sleep(1500)
    await done('goto', { pos: at(31, 0, 0) }, 60)
    await sleep(800)
    const b = await blocks([-1, 0, 0], [32, 1, 0])
    const torches = (b.torch ?? 0) + (b.wall_torch ?? 0)
    check(torches >= 2 && torches <= 6, JSON.stringify(b))
    return `${torches} torches over 32 blocks`
  },
  async 'no torches out in the open'() {
    await rcon.run(fill([-2, -1, -2], [34, 6, 2], 'air'), fill([-2, -1, -2], [34, -1, 2], 'stone'), 'time set midnight', `tp Dahye ${X - 0.5} ${Y} ${Z + 0.5} -90 0`, 'give Dahye minecraft:torch 16')
    await sleep(1500)
    await done('goto', { pos: at(31, 0, 0) }, 60)
    await rcon.run('time set day')
    const b = await blocks([-2, 0, -2], [34, 1, 2])
    check(!b.torch && !b.wall_torch, JSON.stringify(b))
  },
  async 'digs a tunnel and lights it'() {
    await rock()
    await rcon.run('give Dahye minecraft:iron_pickaxe', 'give Dahye minecraft:torch 16')
    await sleep(500)
    const r = await done('tunnel', { dir: 'east', length: 20, height: 2 }, 180)
    const b = await blocks([1, 0, 0], [20, 1, 0])
    const torches = (b.torch ?? 0) + (b.wall_torch ?? 0)
    check(!b.stone && r.evidence.left === 0 && torches >= 1 && r.evidence.gained.cobblestone >= r.evidence.removed - 2, JSON.stringify([b, r.evidence]))
    return `${r.sec} s for ${r.evidence.removed} blocks, ${torches} torches, gained ${JSON.stringify(r.evidence.gained)}`
  },
  async 'digs a wider tunnel'() {
    await rock()
    await rcon.run('give Dahye minecraft:iron_pickaxe', 'give Dahye minecraft:torch 16')
    await sleep(500)
    const r = await done('tunnel', { dir: 'east', length: 10, width: 3, height: 3 }, 240)
    const b = await blocks([1, 0, -1], [10, 2, 1])
    check(!b.stone, JSON.stringify(b))
    return `${r.sec} s for ${r.evidence.removed} blocks`
  },
  async 'clears a mound'() {
    await rcon.run(fill([-2, -1, -6], [12, -1, 6], 'grass_block'), fill([-2, 0, -6], [12, 6, 6], 'air'), fill([4, 0, -2], [8, 2, 2], 'dirt'), fill([5, 0, -1], [7, 1, 1], 'stone'),
      `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`, 'give Dahye minecraft:iron_pickaxe', 'give Dahye minecraft:iron_shovel')
    await sleep(1500)
    const r = await done('clear_area', { from: at(4, 0, -2), to: at(8, 2, 2) }, 240)
    const b = await blocks([4, 0, -2], [8, 2, 2])
    check(Object.keys(b).every(k => k === 'air' || k === 'cave_air'), JSON.stringify(b))
    return `${r.sec} s for ${r.evidence.removed} blocks`
  },
  async 'asks before clearing what somebody built'() {
    await rcon.run(fill([-2, -1, -6], [12, -1, 6], 'grass_block'), fill([-2, 0, -6], [12, 6, 6], 'air'), fill([4, 0, -2], [8, 2, 2], 'dirt'), `setblock ${at(6, 1, 0).join(' ')} oak_planks`,
      `setblock ${at(6, 0, 0).join(' ')} chest`, `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
    await sleep(1500)
    const r = await run('clear_area', { from: at(4, 0, -2), to: at(8, 2, 2) }, 10)
    const e = err(r)
    check(e.code === 'NEEDS_CONFIRMATION' && e.evidence.built.oak_planks === 1 && e.evidence.containers.length === 1, JSON.stringify(r.data))
  },
  async 'refuses to clear into a protected area'() {
    const r = await run('clear_area', { from: at(4, 0, -2), to: at(8, 2, 2), avoid: [{ min: at(8, 0, 0), max: at(12, 4, 4) }], confirmed: true }, 10)
    check(err(r).code === 'PROTECTED', JSON.stringify(r.data))
  },
  async 'sorts three chests'() {
    await rcon.run(fill([-2, -1, -6], [12, -1, 6], 'grass_block'), fill([-2, 0, -6], [12, 6, 6], 'air'),
      `setblock ${at(3, 0, 2).join(' ')} chest{Items:[{Slot:0b,id:"minecraft:cobblestone",count:64},{Slot:1b,id:"minecraft:wheat",count:10},{Slot:2b,id:"minecraft:iron_ingot",count:3}]}`,
      `setblock ${at(5, 0, 2).join(' ')} chest{Items:[{Slot:0b,id:"minecraft:wheat",count:30},{Slot:1b,id:"minecraft:cobblestone",count:5}]}`,
      `setblock ${at(7, 0, 2).join(' ')} barrel{Items:[{Slot:0b,id:"minecraft:iron_ingot",count:20},{Slot:1b,id:"minecraft:wheat",count:2},{Slot:2b,id:"minecraft:bread",count:4}]}`,
      `tp Dahye ${X + 5.5} ${Y} ${Z + 0.5}`, 'give Dahye minecraft:cobblestone 7')
    await sleep(1500)
    const r = await done('sort_chests', { range: 6 }, 300)
    const [a, b, c] = [await chest(3, 0, 2), await chest(5, 0, 2), await chest(7, 0, 2)]
    const s = await state()
    check(a.cobblestone === 69 && !a.wheat && !a.iron_ingot && b.wheat === 42 && !b.cobblestone && c.iron_ingot === 23 && c.bread === 4 && !c.wheat
      && s.inv.cobblestone === 7, JSON.stringify([a, b, c, s.inv, r.evidence]))
    return `${r.sec} s, moved ${JSON.stringify(r.evidence.moved)}`
  }
}, async () => {
  await dahye.post('/actions/current/cancel')
  await rcon.run(`forceload add ${X - 8} ${Z - 8} ${X + 48} ${Z + 8}`, 'difficulty peaceful', 'gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'time set day',
    'gamemode survival Dahye', 'clear Dahye', 'effect clear Dahye', 'effect give Dahye minecraft:saturation 1 20 true', 'effect give Dahye minecraft:instant_health 1 5 true',
    fill([-4, -2, -8], [44, -2, 8], 'stone'), fill([-4, -1, -8], [44, -1, 8], 'grass_block'), fill([-4, 0, -8], [44, 8, 8], 'air'), 'kill @e[type=item]', `tp Dahye ${X + 0.5} ${Y} ${Z + 0.5}`)
  await sleep(1000)
  dahye.events.length = 0
})
