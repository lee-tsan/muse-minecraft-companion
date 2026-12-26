// A roof two blocks above the ground, three by three, on one post. An enderman is almost three blocks tall and does not
// get under it: standing in the middle she is out of its reach, and it is within hers.
import { AIR, SIDES, roomOf } from './room.js'
import { dist } from './memory.js'

/** What it is made of. Endermen carry none of these away. */
export const COVER_BLOCKS = ['cobblestone', 'cobbled_deepslate', 'netherrack', 'blackstone', 'stone', 'andesite', 'diorite', 'granite', 'tuff', 'basalt', 'deepslate', 'end_stone']
export const COVER_NEEDS = 12 // the post two, the roof nine, and one to stand on for a while
const AROUND = [-1, 0, 1].flatMap(x => [-1, 0, 1].map(z => [x, z]))
const OPEN = 2 // blocks beyond the roof that should be ground they can stand on
const ENOUGH = 28 // of the 40 spots around it
const NOOK = 40 // blocks to walk to a tunnel
const SQUARE = [-2, -1, 0, 1, 2].flatMap(x => [-2, -1, 0, 1, 2].map(z => [x, z]))
const TALL = 200 // spots three blocks high in one piece: in less than that none of them gets to her
const LAVA = 4 // blocks to keep away from it: a blow can push her out
export const CLEAR = 16 // blocks from any of them while she builds: until the roof is up they can get at her
const APART = 12 // from places that did not work

/** All spots she can walk to from there without digging or bridging. Null when she is not standing on anything. */
export function reachFrom(blocks, at) {
  const { up, next, stand, walkable } = roomOf(blocks)
  const from = [at, up(at), up(at, -1), ...SIDES.map(s => next(at, s))].find(stand)
  return from ? [...walkable(from)].map(k => k.split(',').map(Number)) : null
}

/** Tells of a spot whether endermen get there: ground three blocks high, a large piece of it, the one they stand on if any is seen. */
function whereTheyCome(blocks, reach, away) {
  const { up, stand, name } = roomOf(blocks)
  // Which ground three blocks high hangs together, and on which of it they stand
  const tall = p => stand(p) && AIR.test(name(up(p, 2)))
  const piece = new Map() // key -> { size, theirs }
  const pieceOf = p => {
    if (piece.has(p.join())) return piece.get(p.join())
    if (!tall(p)) return null
    const one = { size: 0, theirs: false }
    const todo = [p]
    piece.set(p.join(), one)
    while (todo.length) {
      const q = todo.pop()
      one.size++
      for (const [, x, z] of SIDES) for (const y of [0, 1, -1]) {
        const n = [q[0] + x, q[1] + y, q[2] + z]
        if (piece.has(n.join()) || !tall(n)) continue
        piece.set(n.join(), one)
        todo.push(n)
      }
    }
    return one
  }
  for (const q of away) for (const y of [0, 1, -1]) {
    const one = pieceOf([Math.floor(q[0]), Math.floor(q[1]) + y, Math.floor(q[2])])
    if (one) one.theirs = true
  }
  for (const p of reach) pieceOf(p)
  const known = [...piece.values()].some(x => x.theirs)
  return p => { const one = pieceOf(p); return one && one.size >= TALL && (!known || one.theirs) }
}

/**
 * A tunnel two blocks high does the same as a roof: the nearest spot in one from which she can hit what stands at its
 * mouth, and is not hit herself. Null when there is none.
 */
export function nookSpot(blocks, at, { not = [], away = [] } = {}) {
  const { name, up, stand } = roomOf(blocks)
  const reach = reachFrom(blocks, at)
  if (!reach) return null
  const comes = whereTheyCome(blocks, reach, away)
  const low = p => !(stand(p) && AIR.test(name(up(p, 2))))
  const ring = (p, d) => SQUARE.filter(([x, z]) => Math.max(Math.abs(x), Math.abs(z)) === d).map(([x, z]) => [p[0] + x, p[1], p[2] + z])
  return reach.filter(p => dist(p, at) <= NOOK && !not.some(q => dist(p, q) < 6)).sort((a, b) => dist(a, at) - dist(b, at))
    .find(p => low(p) && ring(p, 1).every(low) && ring(p, 2).some(q => comes(q) && ring(p, 1).some(m => stand(m) && dist(m, q) === 1))) ?? null
}

/**
 * The nearest place for one: { center, post, roof, beside }, in the order in which each block has another one to hold on
 * to. The first block of the roof goes on top of the post, which she only sees from a block higher: standing on one in
 * the middle. The rest can be done from the ground, the one over the middle last. beside: where to step down to.
 * blocks: the answer of /blocks. at: where she stands; only what she can walk to from there counts. not: places that did not
 * work. away: where endermen stand. Null when there is no even ground without lava around.
 */
export function coverSpot(blocks, at, { not = [], away = [] } = {}) {
  const { name, up, stand, floor, cells } = roomOf(blocks)
  const reach = reachFrom(blocks, at)
  if (!reach) return null
  const lava = []
  cells((n, p) => { if (n === 'lava') lava.push(p) })
  const open = p => {
    let n = 0
    for (let x = -1 - OPEN; x <= 1 + OPEN; x++) for (let z = -1 - OPEN; z <= 1 + OPEN; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) > 1 && [0, 1, -1].some(y => stand([p[0] + x, p[1] + y, p[2] + z]))) n++
    }
    return n
  }
  const comes = whereTheyCome(blocks, reach, away)
  const best = reach.filter(p => comes(p)).filter(p => !not.some(q => dist(p, q) < APART))
    .filter(p => !away.some(q => dist(p, q) < CLEAR))
    .sort((a, b) => dist(a, at) - dist(b, at))
    .find(p => AROUND.every(([x, z]) => {
      const q = [p[0] + x, p[1], p[2] + z]
      return [q, up(q), up(q, 2)].every(b => AIR.test(name(b))) && floor(up(q, -1))
    }) && open(p) >= ENOUGH && !lava.some(l => Math.max(Math.abs(l[0] - p[0]), Math.abs(l[2] - p[2])) <= LAVA && l[1] <= p[1] + 3))
  if (!best) return null
  const center = best
  const corner = [center[0] - 1, center[1], center[2] - 1]
  const roof = [up(corner, 2)]
  const within = q => Math.abs(q[0] - center[0]) <= 1 && Math.abs(q[2] - center[2]) <= 1
  for (const p of roof) for (const [, x, z] of SIDES) {
    const q = [p[0] + x, p[1], p[2] + z]
    if (within(q) && !roof.some(r => dist(r, q) === 0)) roof.push(q)
  }
  const middle = q => q[0] === center[0] && q[2] === center[2]
  return { center, post: [corner, up(corner)], roof: [...roof.filter(q => !middle(q)), up(center, 2)], beside: [center[0] + 1, center[1], center[2]] }
}
