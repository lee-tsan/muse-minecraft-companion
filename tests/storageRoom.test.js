// More chests for the store room: where they can stand, and the way there.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchRule } from '../orchestrator/l0Rules.js'
import { bothBoxes, spotsFor } from '../orchestrator/storage.js'
import { ActionError } from '../orchestrator/errors.js'
import { reportCall, runSkill } from '../orchestrator/skills/index.js'

test('making the store room larger, in words', () => {
  for (const s of ['擴建倉庫', '去把倉庫擴建一下', '倉庫擴建一下，箱子不夠', '把倉庫擴建一下箱子不夠', '在倉庫多放一些箱子']) assert.deepEqual(matchRule(s), { rule: 'store_expand', count: null }, s)
  assert.deepEqual(matchRule('在倉庫再放五個箱子'), { rule: 'store_expand', count: 5 })
  assert.deepEqual(matchRule('倉庫加 12 個箱子'), { rule: 'store_expand', count: 12 })
  for (const s of ['往外擴建倉庫', '把倉庫往外擴建', '倉庫蓋大一點']) assert.deepEqual(matchRule(s), { rule: 'store_bigger' }, s)
  assert.deepEqual(matchRule('這裡也是倉庫'), { rule: 'store_mark', size: null, more: true })
  for (const s of ['不要擴建倉庫', '擴建村子', '倉庫有幾個箱子']) assert.ok(!/^store_(expand|bigger)/.test(matchRule(s)?.rule), s)
})

test('two rooms as one store room, unless they are too far apart', () => {
  assert.deepEqual(bothBoxes({ min: [0, 60, 0], max: [5, 65, 5] }, { min: [6, 61, 0], max: [9, 66, 4] }), { min: [0, 60, 0], max: [9, 66, 5] })
  assert.equal(bothBoxes({ min: [0, 60, 0], max: [5, 65, 5] }, { min: [90, 61, 90], max: [99, 66, 94] }), null)
})

/** Floor at 63. '#' wall, '.' air, 'D' door, 'n' 's' 'e' 'w' a chest facing that way, 'T' crafting table. */
const LEGEND = { '#': 'stone', '.': 'air', D: 'oak_door[facing=north]', T: 'crafting_table', n: 'chest[facing=north,type=single]', s: 'chest[facing=south,type=single]', e: 'chest[facing=east,type=single]', w: 'chest[facing=west,type=single]' }
function room(plan, { height = 3 } = {}) {
  const w = plan[0].length, l = plan.length
  const put = new Map()
  const at = ([x, y, z]) => {
    if (put.has([x, y, z].join())) return `chest[facing=${put.get([x, y, z].join())},type=single]`
    if (x < 0 || z < 0 || x >= w || z >= l) return y < 64 ? 'stone' : 'air'
    if (y < 64 || y >= 64 + height) return 'stone'
    const c = plan[z][x]
    return c === '#' || (y === 65 && c === 'D') || y === 64 ? LEGEND[c] : 'air'
  }
  const look = path => {
    const q = new URL(path, 'http://x').searchParams, [from, to] = ['from', 'to'].map(k => q.get(k).split(',').map(Number))
    const size = [to[0] - from[0] + 1, to[1] - from[1] + 1, to[2] - from[2] + 1], palette = [], data = []
    for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) for (let x = from[0]; x <= to[0]; x++) {
      const n = at([x, y, z])
      if (!palette.includes(n)) palette.push(n)
      data.push(palette.indexOf(n))
    }
    return { ok: true, from, size, palette, data }
  }
  const store = { min: [0, 64, 0], max: [w - 1, 63 + height, l - 1], dim: 'overworld' }
  const blocks = () => look(`/blocks?from=-1,63,-1&to=${w},${64 + height},${l}`)
  return { at, put, look, store, blocks }
}
const FACE = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] }

test('chests go against the walls, with their front open, and away from the door', () => {
  const r = room(['#######', '#.....#', '#.....#', '#.....#', '###D###'])
  const spots = spotsFor(r.blocks(), r.store, [3, 64, 2], 40)
  assert.ok(spots.length >= 6, `${spots.length}`)
  for (const { pos: [x, y, z], facing } of spots) {
    const [dx, dz] = FACE[facing]
    assert.equal(r.at([x, y, z]), 'air')
    assert.equal(r.at([x - dx, y, z - dz]), 'stone')
    assert.ok(!spots.some(s => s.pos.join() === [x + dx, y, z + dz].join()), 'the front is open')
    assert.notDeepEqual([x, z], [3, 3], 'in front of the door')
    assert.ok(y <= 65, 'a chest right under the ceiling does not open')
  }
  assert.equal(new Set(spots.map(s => s.pos.join())).size, spots.length)
})

test('a new chest joins the row that is there, and the crafting table stays free', () => {
  const r = room(['########', '#s.....#', '#......#', '#....T.#', '########'])
  assert.deepEqual(spotsFor(r.blocks(), r.store, [3, 64, 2], 1), [{ pos: [2, 64, 1], facing: 'south' }])
  for (const { pos: [x, , z] } of spotsFor(r.blocks(), r.store, [3, 64, 2], 40)) assert.ok(Math.abs(x - 5) + Math.abs(z - 3) > 1, `${x}, ${z}`)
})

test('a passage is never closed', () => {
  const r = room(['#########', '#...#...#', '#.......#', '#...#...#', '#########'])
  const spots = spotsFor(r.blocks(), r.store, [2, 64, 2], 40)
  const taken = new Set(spots.map(s => s.pos.join()))
  assert.ok(!taken.has('4,64,2'))
  assert.ok(spots.some(s => s.pos[0] > 4), 'the other side is used as well')
})

test('no room, no chests, and nothing outside in the open', () => {
  const small = room(['###', '#.#', '###'])
  assert.deepEqual(spotsFor(small.blocks(), small.store, [1, 64, 1], 4), [])
  const open = room(['.....', '.....', '.....'], { height: 5 })
  assert.deepEqual(spotsFor(open.blocks(), open.store, [2, 64, 1], 4), [])
})

function worker(r, { inv = {}, placeFails = () => null } = {}) {
  const w = { inv: { ...inv }, pos: [3, 64, 2], placed: [], log: [] }
  w.c = {
    progress: {}, memory: { depot: { ...r.store, pos: [3, 64, 2] }, chests: () => [], chestAt: () => null }, ctx: { bridge: { protocol: 7, look: async p => r.look(p) }, check() {} },
    pickUpMs: 1, saveProgress() {}, tell: s => w.log.push(s), budget: () => undefined,
    state: async () => ({ pos: w.pos, dim: 'overworld', inv: { ...w.inv } }),
    async act(cmd, a) {
      if (cmd === 'gather') { w.log.push(`gather ${a.count}`); w.inv.oak_log = (w.inv.oak_log ?? 0) + a.count; w.pos = [90, 64, 90]; return { evidence: {}, delta: {} } }
      if (cmd === 'goto') { w.pos = a.pos; return { evidence: {} } }
      if (cmd === 'craft') {
        const need = { oak_planks: ['oak_log', 4, 1], chest: ['oak_planks', 1, 8], crafting_table: ['oak_planks', 1, 4] }[a.item], n = Math.ceil(a.count / need[1])
        assert.ok(w.inv[need[0]] >= n * need[2], `${a.item} from ${JSON.stringify(w.inv)}`)
        w.inv[need[0]] -= n * need[2]
        w.inv[a.item] = (w.inv[a.item] ?? 0) + n * need[1]
        return { evidence: {} }
      }
      assert.equal(cmd, 'place_block')
      const code = placeFails(a, w)
      if (code === 'stop') throw new Error('stopped')
      if (code) throw new ActionError({ code, action: 'ask_player', evidence: {} })
      w.inv.chest--
      r.put.set(a.pos.join(), a.state.facing)
      w.placed.push(a.pos.join())
      return { evidence: { pos: a.pos } }
    },
  }
  return w
}
const PLAN = ['#######', '#.....#', '#.....#', '#.....#', '###D###']

test('without wood she fetches it first, then puts the chests down', async () => {
  const r = room(PLAN), w = worker(r)
  const ev = await runSkill(w.c, { cmd: 'expand_store', args: {} })
  assert.deepEqual([ev.placed, w.placed.length, w.inv.chest], [4, 4, 0])
  assert.equal(ev.slots, 4 * 27)
  assert.ok(w.log.some(s => /^gather/.test(s)))
  assert.match(reportCall({ cmd: 'expand_store' }, ev), /多了 4 個箱子/)
})

test('a spot she cannot use is left out, and a full room is told', async () => {
  const w = worker(room(PLAN), { inv: { chest: 9 }, placeFails: (a, x) => x.placed.length === 1 && !x.once && (x.once = 'NAV_NO_PATH') })
  const ev = await runSkill(w.c, { cmd: 'expand_store', args: { count: 3 } })
  assert.deepEqual([ev.placed, ev.skipped.length], [2, 1])
  await assert.rejects(runSkill(worker(room(['###', '#.#', '###']), { inv: { chest: 9 } }).c, { cmd: 'expand_store', args: {} }), e => e.err.code === 'STORE_NO_ROOM')
})

test('after a stop she puts down only what is missing', async () => {
  const r = room(PLAN), w = worker(r, { inv: { chest: 9 }, placeFails: (a, x) => x.placed.length === 2 && !x.stopped && (x.stopped = 'stop') })
  await assert.rejects(runSkill(w.c, { cmd: 'expand_store', args: {} }), /stopped/)
  const ev = await runSkill(w.c, { cmd: 'expand_store', args: {} })
  assert.deepEqual([ev.placed, w.placed.length, w.inv.chest], [4, 4, 5])
})

test('in 60 random rooms every place stays within reach on foot, without climbing over a chest', () => {
  for (let k = 0; k < 60; k++) {
    const w = 6 + k % 9, l = 6 + k % 7
    const plan = Array.from({ length: l }, (_, z) => Array.from({ length: w }, (_, x) => (!x || !z || x === w - 1 || z === l - 1 || (Math.random() < 0.12 && !(x === 2 && z === 2)) ? '#' : '.')).join(''))
    const r = room(plan), spots = spotsFor(r.blocks(), r.store, [2, 64, 2], 24)
    const taken = new Set(spots.filter(s => s.pos[1] === 64).map(s => `${s.pos[0]},${s.pos[2]}`))
    const walk = blocked => {
      const seen = new Set(['2,2']), todo = [[2, 2]]
      for (let p; (p = todo.pop());) for (const [dx, dz] of Object.values(FACE)) {
        const [x, z] = [p[0] + dx, p[1] + dz], key = `${x},${z}`
        if (!seen.has(key) && plan[z][x] === '.' && !blocked.has(key)) { seen.add(key); todo.push([x, z]) }
      }
      return seen
    }
    const now = walk(taken)
    for (const key of walk(new Set())) assert.ok(now.has(key) || taken.has(key), `${key} is cut off in\n${plan.join('\n')}`)
    for (const { pos: [x, , z], facing } of spots) assert.ok(now.has(`${x + FACE[facing][0]},${z + FACE[facing][1]}`), `the front of ${x}, ${z} in\n${plan.join('\n')}`)
  }
})
