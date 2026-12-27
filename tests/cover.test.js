// Endermen from under a low roof: where it can stand, and that nothing of it stays behind.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COVER_NEEDS, coverSpot, nookSpot } from '../orchestrator/cover.js'
import { ActionError, Interrupted, explain } from '../orchestrator/errors.js'
import { reportCall, runSkill } from '../orchestrator/skills/index.js'

const key = p => p.join()
/** ground at y 63 with a pit and a wall; what is put there lies in `put` */
function land({ solid = p => p[1] < 64, put = new Map() } = {}) {
  const name = p => put.get(key(p)) ?? (solid(p) ? 'warped_nylium' : 'air')
  const look = path => {
    const [, from, to] = path.match(/from=([-\d,]+)&to=([-\d,]+)/).map(x => x.split(',').map(Number))
    const size = to.map((v, i) => v - from[i] + 1), palette = [], data = []
    for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) for (let x = from[0]; x <= to[0]; x++) {
      const n = name([x, y, z])
      if (!palette.includes(n)) palette.push(n)
      data.push(palette.indexOf(n))
    }
    return { ok: true, from, size, palette, data }
  }
  return { put, name, look }
}
const view = l => l.look('/blocks?from=-28,60,-28&to=28,68,28')

test('the roof: three by three, two high, and every block has one to hold on to', () => {
  const l = land({ solid: p => p[1] < 64 && !(Math.abs(p[0]) < 4 && Math.abs(p[2]) < 4) || p[0] === 9 && p[1] < 70 })
  const { center, post, roof } = coverSpot(view(l), [-6, 64, 0])
  const place = [...post, ...roof]
  assert.equal(place.length + 1, COVER_NEEDS)
  assert.deepEqual(roof.at(-1), [center[0], center[1] + 2, center[2]])
  for (const p of place) {
    assert.equal(l.name(p), 'air')
    assert.ok([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(d => l.name(p.map((v, i) => v + d[i])) !== 'air'), key(p))
    l.put.set(key(p), 'cobblestone')
  }
  for (const [x, z] of [[-1, -1], [0, 0], [1, 1], [0, 1]]) assert.equal(l.name([center[0] + x, center[1] + 2, center[2] + z]), 'cobblestone')
  assert.deepEqual([0, 1].map(y => l.name([center[0], center[1] + y, center[2]])), ['air', 'air'])
  for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) assert.equal(l.name([center[0] + x, 63, center[2] + z]), 'warped_nylium')
  assert.equal(coverSpot(view(land({ solid: p => p[1] < 64 && (p[0] + p[2]) % 2 === 0 })), [0, 64, 0]), null)
})

function hunter({ dim = 'overworld', stopAt = null, forest = true, solid } = {}) {
  const l = land({ solid })
  const w = { l, pos: [0, 64, 0], dim, inv: { cobblestone: 20, iron_pickaxe: 1 }, fights: [], trips: [], waypoints: {}, mobs: 4, said: [], hp: 20 }
  const refuse = code => { throw new ActionError({ code, action: 'ask_player', evidence: {} }) }
  w.c = {
    progress: {}, ctx: { bridge: { protocol: 8, look: async path => (path.startsWith('/entities') ? { ok: true, entities: w.seen ?? [] } : l.look(path)) }, check() {} }, pickUpMs: 1,
    memory: { world: { waypoints: w.waypoints }, setWaypoint: (n, pos, d) => { w.waypoints[n] = { pos, dim: d } } },
    saveProgress() {}, tell: s => w.said.push(s), budget: () => undefined,
    state: async () => ({ pos: w.pos, dim: w.dim, hp: w.hp, food: 20, inv: { ...w.inv } }),
    async act(cmd, a) {
      if (cmd === 'goto') {
        if (a.dim) { w.trips.push(a.dim); w.dim = a.dim }
        if (a.pos) w.pos = a.pos
      } else if (cmd === 'explore' && !forest) refuse(w.explored = 'NAV_STUCK')
      else if (cmd === 'explore') return { evidence: { pos: [100, 64, 100] } }
      else if (cmd === 'place_block') {
        if (stopAt === l.put.size) { stopAt = null; refuse('CANCELLED') }
        const has = (x, y, z) => l.name([a.pos[0] + x, a.pos[1] + y, a.pos[2] + z]) !== 'air'
        // Only the top of the block below to click on: she has to look down on it
        if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => has(x, 0, z)) && !(has(0, -1, 0) && w.pos[1] + 1.62 > a.pos[1])) refuse('NAV_NO_PATH')
        assert.ok(w.inv[a.item]-- > 0)
        l.put.set(key(a.pos), a.item)
      } else if (cmd === 'gather') {
        assert.equal(w.dim, 'the_nether')
        w.inv[a.item] = (w.inv[a.item] ?? 0) + a.count
      } else if (cmd === 'dig_block') {
        if (!w.inv.iron_pickaxe) refuse('MISSING_TOOL')
        w.inv[l.put.get(key(a.pos))]++
        l.put.delete(key(a.pos))
      } else if (cmd === 'attack') {
        assert.deepEqual([a.hold, l.name([w.pos[0], w.pos[1] + 2, w.pos[2]])], [true, w.inv.netherrack == null ? 'cobblestone' : 'netherrack'])
        if (!w.mobs) refuse('NO_TARGET')
        w.mobs--
        w.fights.push(a)
        w.ground = (w.ground ?? 0) + 1
        return { evidence: { type: 'enderman', killed: 1, hits: 5, pos: w.pos, moved: 0 } } // as the body tells it
      } else if (cmd === 'pickup') {
        if (!w.ground) refuse('NO_TARGET')
        w.inv.ender_pearl = (w.inv.ender_pearl ?? 0) + w.ground
        w.ground = 0
      }
      return { evidence: {} }
    },
  }
  return w
}
const hunt = (w, count) => runSkill(w.c, { cmd: 'hunt_item', args: { item: 'ender_pearl', count, nether: true } })

test('to the warped forest, under the roof, back again, and the roof is gone', async () => {
  const w = hunter()
  assert.equal((await hunt(w, 3)).gained, 3)
  assert.deepEqual(w.trips, ['the_nether', 'overworld'])
  assert.deepEqual([w.l.put.size, w.inv.cobblestone, w.pos], [0, 20, [0, 64, 0]])
  assert.deepEqual(w.waypoints['扭曲森林'], { pos: [100, 64, 100], dim: 'the_nether' })
})

test('too few of them: she moves on, and takes the roof down everywhere', async () => {
  const w = hunter({ dim: 'the_nether', stopAt: 5 })
  const e = await hunt(w, 9).then(() => null, x => x)
  assert.deepEqual([e.err.code, e.err.evidence.gained, w.l.put.size, w.inv.cobblestone], ['HUNT_SHORT', 4, 0, 20])
})

test('no warped forest found: she comes back and says so', async () => {
  const w = hunter({ forest: false })
  const e = await hunt(w, 3).then(() => null, x => x)
  assert.deepEqual([e.err.code, w.dim, w.pos], ['NO_FOREST', 'overworld', [0, 64, 0]])
  assert.match(explain(e.err), /找不到能走到扭曲森林的路.*已經回來了.*記住這裡是扭曲森林/)
})

test('a place the player marked near the forest: she walks there first and looks from there', async () => {
  const w = hunter()
  w.waypoints.家 = { pos: [5, 64, 5], dim: 'overworld', at: 9 }
  w.waypoints.緋紅森林 = { pos: [9, 64, 9], dim: 'the_nether', at: 5 }
  w.waypoints.藍色森林 = { pos: [70, 64, 70], dim: 'the_nether', at: 1 }
  const seen = []
  const act = w.c.act
  w.c.act = async (cmd, a, o) => {
    if (cmd === 'explore') seen.push(w.pos)
    return act(cmd, a, o)
  }
  assert.equal((await hunt(w, 2)).gained, 2)
  assert.deepEqual([seen, Object.keys(w.waypoints)], [[[70, 64, 70]], ['家', '緋紅森林', '藍色森林']])
})

test('only ground she can walk to, away from lava: not the roof of a tunnel, not a ledge', () => {
  // A tunnel with a floor at 63 and a roof at 67 that is wide and flat on top; it opens onto good ground at x 15
  const tunnel = p => p[0] < 15 ? p[1] === 63 || p[1] === 67 || Math.abs(p[2]) > 1 && p[1] < 68 : p[1] < 64
  const { center } = coverSpot(view(land({ solid: tunnel })), [0, 64, 0])
  assert.ok(center[0] >= 15 && center[1] === 64, key(center))
  const ledge = land({ solid: p => p[1] === 63 && Math.abs(p[2]) < 3 })
  assert.equal(coverSpot(view(ledge), [0, 64, 0]), null)
  const shore = land()
  for (let z = -28; z <= 28; z++) shore.put.set(key([4, 63, z]), 'lava')
  const spot = coverSpot(view(shore), [0, 64, 0])
  assert.ok(spot.center[0] < 0, key(spot.center))
  assert.notDeepEqual(coverSpot(view(land()), [0, 64, 0], { not: [[0, 64, 0]] }).center, [0, 64, 0])
  const { center: safe } = coverSpot(view(land()), [0, 64, 0], { away: [[0, 64, 5], [-20, 64, 0]] })
  assert.ok(Math.hypot(safe[0], safe[2] - 5) >= 16 && Math.hypot(safe[0] + 20, safe[2]) >= 16, key(safe))
})

test('no place for a roof: she builds no bridge, uses no stone and comes back', async () => {
  const w = hunter({ solid: p => p[1] === 63 && (Math.abs(p[2]) < 2 || p[0] < 50) })
  const e = await hunt(w, 3).then(() => null, x => x)
  assert.deepEqual([e.err.code, w.dim, w.inv.cobblestone, w.fights.length], ['HUNT_SHORT', 'overworld', 20, 0])
  assert.match(explain(e.err), /沒有平坦又離岩漿夠遠的地方/)
})

test('stones used up on the way: she digs what is there', async () => {
  const w = hunter()
  const act = w.c.act
  w.c.act = async (cmd, a, o) => {
    if (cmd === 'explore') w.inv.cobblestone = 3
    return act(cmd, a, o)
  }
  assert.equal((await hunt(w, 2)).gained, 2)
  assert.deepEqual([w.inv.netherrack, w.inv.cobblestone, w.l.put.size], [12, 3, 0])
})

test('stones that cannot be taken back are told, not forgotten', async () => {
  const w = hunter()
  const act = w.c.act
  w.c.act = async (cmd, a, o) => {
    if (cmd === 'attack' && w.mobs === 3) w.inv.iron_pickaxe = 0 // it broke
    return act(cmd, a, o)
  }
  const ev = await hunt(w, 2)
  assert.equal(ev.left.length, w.l.put.size)
  assert.match(reportCall({ cmd: 'hunt_item' }, ev), /有 11 塊搭頂的石頭沒拆掉/)
})

for (const at of ['place_block', 'attack']) test(`stopped during ${at}: she goes on with the same roof, takes nothing of it away and fetches no stones`, async () => {
  const w = hunter()
  const act = w.c.act, log = []
  let n = 0
  w.c.act = async (cmd, a, o) => {
    if (cmd === at && ++n === (at === 'attack' ? 2 : 7)) throw new Interrupted('stop')
    log.push(cmd)
    return act(cmd, a, o)
  }
  await assert.rejects(hunt(w, 3), Interrupted)
  const { center } = w.c.progress.spot, before = w.l.put.size
  assert.ok(before >= 6)
  w.inv.cobblestone = Math.min(w.inv.cobblestone, 9)
  log.length = 0
  const stones = w.inv.cobblestone + before
  assert.equal((await hunt(w, 3)).gained, 3)
  const first = log.indexOf('attack')
  assert.ok(!log.includes('gather') && !log.includes('explore'), log.join())
  assert.ok(log.slice(0, first).filter(x => x === 'dig_block').length <= 1) // only the one she stood on
  assert.ok(center)
  assert.deepEqual([w.l.put.size, w.inv.cobblestone], [0, stones])
})

test('stuck at the portal: a few steps away, then again', async () => {
  const w = hunter()
  w.c.stuckMs = 20
  const act = w.c.act, away = []
  let hangs = 2
  w.c.act = async (cmd, a, o) => {
    if (cmd === 'goto' && a.dim === 'overworld' && hangs-- > 0) {
      const s = await w.c.state()
      assert.equal(o.stopWhen(s), null)
      await new Promise(resolve => setTimeout(resolve, 30))
      const why = o.stopWhen({ ...s, pos: [s.pos[0], s.pos[1] + 0.4, s.pos[2]] }) // hopping on the spot
      assert.equal(why, 'stuck')
      away.push(s.pos)
      throw new ActionError({ code: 'PULLED_BACK', action: 'ask_player', evidence: { why } })
    }
    return act(cmd, a, o)
  }
  assert.equal((await hunt(w, 1)).gained, 1)
  assert.equal(w.dim, 'overworld')
  assert.notDeepEqual(away[0], away[1])
})

test('not in a low room that none of them can get into', () => {
  // The room of the portal: 9 by 9 and high, but the only way out is two blocks high; the hall begins at x 12
  const solid = p => {
    const [x, y, z] = p
    if (y < 64) return true
    if (Math.abs(x) <= 4 && Math.abs(z) <= 4) return y > 67
    if (x > 4 && x < 12 && Math.abs(z) <= 1) return y > 65
    return x < 12
  }
  const l = land({ solid })
  for (const away of [[], [[26, 64, 20]]]) assert.ok(coverSpot(view(l), [0, 64, 0], { away }).center[0] > 12)
  // The tunnel itself: two blocks in from its mouth
  assert.deepEqual(nookSpot(view(l), [0, 64, 0], { away: [[26, 64, 20]] }), [10, 64, 0])
  assert.equal(nookSpot(view(l), [0, 64, 0], { not: [[10, 64, 0]] }), null)
  assert.equal(nookSpot(view(land()), [0, 64, 0]), null)
})

test('waiting for one that never comes ends, and she tries elsewhere', async () => {
  const w = hunter()
  const act = w.c.act, at = []
  w.c.calmMs = 20
  w.seen = [{ type: 'enderman', angry: true, pos: [130, 64, 100], dist: 30 }]
  w.c.act = async (cmd, a, o) => {
    if (cmd === 'attack' && at.push(w.pos) === 1) throw new ActionError({ code: 'CMD_TIMEOUT', action: 'retry', evidence: {} })
    if (cmd === 'attack') w.seen = []
    return act(cmd, a, o)
  }
  assert.equal((await hunt(w, 1)).gained, 1)
  assert.ok(at.length === 2 && key(at[0]) !== key(at[1]), JSON.stringify(at))
})

test('an angry one far off keeps her under the roof, one on another floor does not, and no pearl stays behind', async () => {
  const w = hunter()
  const act = w.c.act, log = []
  w.c.calmMs = 200
  const mob = (y, d) => [{ type: 'enderman', angry: true, pos: [100 + d, y, 100], dist: d }]
  w.c.act = async (cmd, a, o) => {
    if (cmd === 'explore') w.seen = mob(77, 5) // on the roof of the hall
    log.push(cmd)
    if (cmd === 'attack') {
      const n = log.filter(x => x === 'attack').length
      if (n === 2) {
        setTimeout(() => { w.seen = [] }, 60)
        throw new ActionError({ code: 'NO_TARGET', action: 'ask_player', evidence: {} })
      }
      w.seen = mob(64, 55)
    }
    if (cmd === 'pickup') assert.deepEqual(w.seen, [])
    return act(cmd, a, o)
  }
  const t = Date.now()
  assert.equal((await hunt(w, 1)).gained, 1)
  assert.ok(Date.now() - t < 1500)
  assert.deepEqual(log.filter(x => /attack|pickup/.test(x)), ['attack', 'attack', 'pickup'])
})

test('a low tunnel into the hall: she fights from there first, builds only when none comes any more', async () => {
  const solid = p => p[1] < 64 || (p[0] < 112 ? !(Math.abs(p[0] - 100) <= 4 && Math.abs(p[2] - 100) <= 4 && p[1] < 68) && !(p[0] > 104 && Math.abs(p[2] - 100) <= 1 && p[1] < 66) : false)
  const w = hunter({ solid })
  const act = w.c.act, from = []
  w.c.act = async (cmd, a, o) => {
    if (cmd === 'attack') {
      from.push([w.pos[0], w.l.put.size])
      if (from.length === 1) { w.ground = 1; return { evidence: { killed: 1 } } }
      if (from.length === 2) throw new ActionError({ code: 'NO_TARGET', action: 'ask_player', evidence: {} })
    }
    return act(cmd, a, o)
  }
  assert.equal((await hunt(w, 3)).gained, 3)
  assert.deepEqual(from.slice(0, 2), [[110, 0], [110, 0]])
  assert.ok(from[2][0] > 112 && from[2][1] === 11, JSON.stringify(from))
  assert.equal(w.l.put.size, 0)
})

test('an angry one beside her roof: she fights on, and neither picks up nor takes it down before it is gone', async () => {
  const w = hunter()
  const act = w.c.act, log = []
  const beside = [{ type: 'enderman', angry: true, pos: [102, 64, 100], dist: 1.7 }]
  w.c.calmMs = 5000
  w.c.act = async (cmd, a, o) => {
    log.push(cmd)
    const n = log.filter(x => x === 'attack').length
    if (cmd === 'attack' && n === 2) { w.seen = beside; throw new ActionError({ code: 'CMD_TIMEOUT', action: 'retry', evidence: {} }) }
    if (cmd === 'attack' && n === 3) w.seen = []
    if (cmd === 'pickup' && n === 3 && !log.slice(0, -1).includes('turned')) { log.push('turned'); w.seen = beside } // another one, while she picks up the last pearl
    else if (/pickup|dig_block/.test(cmd) && n) assert.ok(!w.seen?.length, log.join())
    if (cmd === 'attack' && n === 4) w.seen = []
    return act(cmd, a, o)
  }
  const t = Date.now()
  assert.equal((await hunt(w, 2)).gained, 3)
  assert.ok(Date.now() - t < 2500) // no waiting next to it
  assert.equal(log.filter(x => x === 'attack').length, 4)
  assert.equal(w.l.put.size, 0)
})

test('one that stays angry and never comes does not hold her for good', async () => {
  const w = hunter()
  const act = w.c.act
  let n = 0
  w.c.calmMs = 20
  w.c.act = async (cmd, a, o) => {
    if (cmd === 'explore') w.seen = [{ type: 'enderman', angry: true, pos: [100, 69, 103], dist: 6 }]
    if (cmd === 'attack' && ++n) throw new ActionError({ code: 'CMD_TIMEOUT', action: 'retry', evidence: {} })
    return act(cmd, a, o)
  }
  const e = await hunt(w, 1).then(() => null, x => x)
  assert.equal(e.err.code, 'HUNT_SHORT')
  assert.ok(n >= 4 && n <= 12, String(n))
  assert.equal(w.l.put.size, 0)
})

test('hurt under her roof with nothing to eat: she waits there as long as before, and does not take it down at once', async () => {
  const w = hunter()
  w.c.restMs = 1200
  const { act, state } = w.c
  w.c.state = async () => ({ ...await state(), food: 8 })
  let hurtAt = null, downAt = null
  w.c.act = async (cmd, a) => {
    if (cmd === 'eat') throw new ActionError({ code: 'MISSING_MATERIAL', action: 'prereq', evidence: {} })
    if (cmd === 'dig_block' && hurtAt) downAt ??= Date.now()
    const r = await act(cmd, a)
    if (cmd === 'attack' && w.fights.length === 1) { // one pearl of three
      w.hp = 6
      w.mobs = 0
      hurtAt = Date.now()
    }
    return r
  }
  w.mobs = 1
  const e = await hunt(w, 3).then(() => null, x => x)
  assert.equal(e.err.code, 'TOO_WEAK')
  assert.ok(downAt - hurtAt >= w.c.restMs, `${downAt - hurtAt}`)
  assert.equal(w.l.put.size, 0)
})
