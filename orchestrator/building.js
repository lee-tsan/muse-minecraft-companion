// Finds the building a player stands in, so that "protect this house" needs no coordinates.
const SIDE = 16, DOWN = 4, UP = 19
const BUILT = /planks|_stairs|_slab|glass|_door|_trapdoor|brick|cobblestone|_wool|_carpet|_fence|_wall$|stripped_|_wood$|_log$|concrete|terracotta|_bed$|chest|barrel|furnace|smoker|lantern|_table|bookshelf|smooth_|polished_/
/** Part of the house when it touches the house, but what comes after it (a tree, a yard, the neighbours) is not. */
const EDGE = /_log$|_wood$|_fence|_wall$/

/** bridge: BridgeClient. Returns [min, max] of the building at `pos`, or null when there is none. */
export async function buildingAround(bridge, [px, py, pz]) {
  const from = [px - SIDE, py - DOWN, pz - SIDE]
  const r = await bridge.look(`/blocks?from=${from}&to=${[px + SIDE, py + UP, pz + SIDE]}`)
  if (!r?.ok) return null
  const [w, h, l] = r.size
  const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= w || y >= h || z >= l ? '' : r.palette[r.data[(y * l + z) * w + x]])
  /** Lies on the ground with nothing over it: a road or a step, which leads on to other houses. */
  const road = (x, y, z) => {
    const below = at(x, y - 1, z)
    if (!below || /(^|_)air$/.test(below) || BUILT.test(below)) return false
    for (let up = y + 1; up < h; up++) if (BUILT.test(at(x, up, z))) return false
    return true
  }
  // The nearest thing that was built, within reach of the player
  let start = null, best = 5
  for (let y = 0; y < h; y++) for (let z = 0; z < l; z++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x - SIDE, y - DOWN, z - SIDE)
    if (d < best && BUILT.test(at(x, y, z)) && !EDGE.test(at(x, y, z)) && !road(x, y, z)) [start, best] = [[x, y, z], d]
  }
  if (!start) return null
  const seen = new Set([start.join()]), todo = [start], min = [...start], max = [...start]
  while (todo.length) {
    const [x, y, z] = todo.pop()
    ;[x, y, z].forEach((v, i) => {
      min[i] = Math.min(min[i], v)
      max[i] = Math.max(max[i], v)
    })
    if (EDGE.test(at(x, y, z))) continue
    // Only side by side: roofs of neighbouring houses often touch at a corner
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const n = [x + dx, y + dy, z + dz], key = n.join()
      if (seen.has(key) || !BUILT.test(at(...n)) || road(...n)) continue
      seen.add(key)
      todo.push(n)
    }
  }
  return [min.map((v, i) => v + from[i]), max.map((v, i) => v + from[i])]
}
