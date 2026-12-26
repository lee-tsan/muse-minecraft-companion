// A roof two blocks above the ground, three by three, on one post. An enderman is almost three blocks tall and does not
// get under it: standing in the middle she is out of its reach, and it is within hers.
import { AIR, SIDES, roomOf } from './room.js'
import { dist } from './memory.js'

/** What it is made of. Endermen carry none of these away. */
export const COVER_BLOCKS = ['cobblestone', 'cobbled_deepslate', 'netherrack', 'blackstone', 'stone', 'andesite', 'diorite', 'granite', 'tuff', 'basalt', 'deepslate', 'end_stone']
export const COVER_NEEDS = 11 // the post two, the roof nine
const AROUND = [-1, 0, 1].flatMap(x => [-1, 0, 1].map(z => [x, z]))
const OPEN = 2 // blocks beyond the roof that should be ground they can stand on

/**
 * The nearest place for one: { center, place }, place in the order in which each block has another one to hold on to.
 * blocks: the answer of /blocks. Null when the ground is too uneven everywhere.
 */
export function coverSpot(blocks, at) {
  const { name, up, stand, floor, cells } = roomOf(blocks)
  const all = []
  cells((n, p) => {
    if (AIR.test(n) && AROUND.every(([x, z]) => {
      const q = [p[0] + x, p[1], p[2] + z]
      return [q, up(q), up(q, 2)].every(b => AIR.test(name(b))) && floor(up(q, -1))
    })) all.push(p)
  })
  const open = p => {
    let n = 0
    for (let x = -1 - OPEN; x <= 1 + OPEN; x++) for (let z = -1 - OPEN; z <= 1 + OPEN; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) > 1 && [0, 1, -1].some(y => stand([p[0] + x, p[1] + y, p[2] + z]))) n++
    }
    return n
  }
  const [best] = all.map(p => ({ p, score: open(p) - dist(p, at) })).sort((a, b) => b.score - a.score)
  if (!best) return null
  const center = best.p
  const corner = [center[0] - 1, center[1], center[2] - 1]
  const roof = [up(corner, 2)]
  const within = q => Math.abs(q[0] - center[0]) <= 1 && Math.abs(q[2] - center[2]) <= 1
  for (const p of roof) for (const [, x, z] of SIDES) {
    const q = [p[0] + x, p[1], p[2] + z]
    if (within(q) && !roof.some(r => dist(r, q) === 0)) roof.push(q)
  }
  return { center, place: [corner, up(corner), ...roof] }
}
