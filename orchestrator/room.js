// Reads a piece of the world as a room: where she can walk, where something can stand.
export const AIR = /^(cave_|void_)?air$/
const THIN = /_carpet$|^(moss_carpet|rail|powered_rail|detector_rail|activator_rail|light)$|torch$|_(button|pressure_plate|sign|banner)$/ // she walks through
const NO_FLOOR = /^(water|lava|unloaded|farmland|dirt_path|composter|hopper|cauldron|anvil|ladder|scaffolding|campfire|soul_campfire|magma_block|cactus|lectern|bell|chain|lantern|soul_lantern|barrel|short_grass|tall_grass|fern|large_fern|vine|snow|ender_chest|beacon|grindstone|stonecutter|brewing_stand|enchanting_table|end_rod)$|(chest|table|furnace|smoker|slab|stairs|fence|fence_gate|wall|door|trapdoor|bed|leaves|pane|bars|_box|sapling|seeds|flower_pot|anvil|_head|_skull|candle|tulip|bush|crop|stem)$/
/** What needs the space in front of it, or leads somewhere */
export const KEEP_CLEAR = /door$|_gate$|ladder$|_bed$|stairs$|^(crafting_table|scaffolding|lever|bell|lectern|loom|grindstone|stonecutter)$|furnace$|smoker$|anvil$|_table$|_button$|_pressure_plate$|rail$/
export const NO_BACK = /door$|_gate$|pane$|glass$|bars$|_bed$|sign$|torch$|ladder$/
export const SIDES = [['north', 0, -1], ['south', 0, 1], ['west', -1, 0], ['east', 1, 0]]
export const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' }

/** blocks: the answer of /blocks with states. */
export function roomOf(blocks) {
  const [w, h, l] = blocks.size
  const names = blocks.palette.map(p => p.match(/^[^[]+/)[0])
  const facings = blocks.palette.map(p => p.match(/facing=(\w+)/)?.[1])
  const added = new Map() // key of a chest that is to be put there -> facing
  const index = ([x, y, z]) => {
    const [i, j, k] = [x - blocks.from[0], y - blocks.from[1], z - blocks.from[2]]
    return i < 0 || j < 0 || k < 0 || i >= w || j >= h || k >= l ? -1 : (j * l + k) * w + i
  }
  const name = p => (added.has(p.join()) ? 'chest' : index(p) < 0 ? 'unloaded' : names[blocks.data[index(p)]])
  const chestFacing = p => added.get(p.join()) ?? (/^(trapped_)?chest$/.test(name(p)) ? facings[blocks.data[index(p)]] : undefined)
  const up = ([x, y, z], n = 1) => [x, y + n, z]
  const next = ([x, y, z], [, dx, dz]) => [x + dx, y, z + dz]
  const free = p => AIR.test(name(p)) || THIN.test(name(p))
  const floor = p => !free(p) && !NO_FLOOR.test(name(p))
  const stand = p => free(p) && free(up(p)) && !free(up(p, -1)) && !/^(water|lava|unloaded|barrel)$|(chest|_bed)$/.test(name(up(p, -1)))

  /** Every spot she can walk to, without climbing over chests. */
  const walkable = from => {
    const seen = new Set([from.join()]), todo = [from]
    while (todo.length) {
      const p = todo.pop()
      for (const s of SIDES) for (const n of [0, 1, -1]) {
        const q = up(next(p, s), n)
        if (seen.has(q.join()) || !stand(q) || (n > 0 && !free(up(p, 2))) || (n < 0 && !free(up(q, 2)))) continue
        seen.add(q.join())
        todo.push(q)
      }
    }
    return seen
  }
  /** fn(name, pos) for every block */
  const cells = fn => blocks.data.forEach((n, i) => fn(names[n], [i % w, Math.floor(i / (w * l)), Math.floor(i / w) % l].map((v, j) => v + blocks.from[j])))
  return { added, name, chestFacing, up, next, free, floor, stand, walkable, cells }
}
