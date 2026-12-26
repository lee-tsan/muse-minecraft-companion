// The store room: which part of the world it is, what the player says about it, which chests stand in it, and which
// kind of thing goes into which chest. Nothing here touches the body; that is skills/storage.js.
import { FOODS, findCount } from './items.js'
import { dist } from './memory.js'

export const NEAR = 8 // "these chests": this close to the player
const ROOM = { side: 8, down: 3, up: 5 } // the store room when no building can be made out around the player

// ---- what the player says ----
const ASK = '(?:請|麻煩|幫我|幫忙|你|去|來|快|先)*'
const HERE = '(?:這裡|這邊|這附近|這間|這棟|這個(?:地方|房間|房子|地下室)|我(?:所)?在的(?:地方|房間))'
const AS = '(?:就)?(?:標記|設定|設|當|標|記|變|算)?(?:是|成|為|作|做)'
const MARK = [
  new RegExp(`^${ASK}(?:記住|記得|記一下|記下來)?(?:把)?${HERE}${AS}(?:我們的|我的)?倉庫(?:(\\d{1,2})格)?(?:了|喔|哦|吧)?$`),
  new RegExp(`^${ASK}標記${HERE}${AS}?倉庫(?:(\\d{1,2})格)?$`),
]
const ALSO = new RegExp(`^${ASK}(?:把)?${HERE}也(?:要)?${AS}(?:我們的|我的)?倉庫(?:的一部分)?(?:了|喔|哦|吧)?$`)
const STORE = '(?:我們的|我的|這個)?倉庫'
const N = '(?:\\d{1,2}|[一二兩三四五六七八九十]+)'
const BIGGER = new RegExp(`^${ASK}(?:把)?${STORE}(?:再)?(?:往外|向外|往外面)(?:擴建|擴大|加蓋|蓋大)(?:一下|一點|一間)?$|^${ASK}(?:往外|向外|往外面)(?:擴建|擴大|加蓋|蓋大)(?:一下)?${STORE}(?:一下)?$|^${ASK}(?:把)?${STORE}(?:再)?(?:蓋大|加蓋)(?:一下|一點|一間)?$`)
const EXPAND = [
  new RegExp(`^${ASK}(?:把)?${STORE}(?:再)?(?:擴建|擴充|擴大)(?:一下|一點)?(?:[,，、]?(?:因為)?(?:箱子|空間|位置)(?:都)?(?:不夠|不太夠|滿)(?:了|放|用)*)?$`),
  new RegExp(`^${ASK}(?:擴建|擴充|擴大)(?:一下)?${STORE}(?:一下)?(?:[,，、]?(?:因為)?(?:箱子|空間|位置)(?:都)?(?:不夠|不太夠|滿)(?:了|放|用)*)?$`),
  new RegExp(`^${ASK}(?:在)?${STORE}(?:裡面|裡)?(?:再)?(?:多)?(?:加|放|擺|增加|做)(?:多)?(?:(${N})個|一些|幾個|點)?(?:大)?箱子$`),
]
const FORGET = new RegExp(`^${ASK}(?:取消|刪掉|忘記|忘掉)(?:這個|這裡的)?倉庫(?:的)?(?:標記|範圍|位置)?$|^${HERE}(?:已經)?不是倉庫(?:了)?$`)
const TIDY = '(?:整理|分類|歸類|收拾)'
const SORT = [
  new RegExp(`^${ASK}(?:把)?倉庫(?:裡面|裡)?(?:的)?(?:箱子|東西|物品)?(?:都|全部)?${TIDY}(?:並|和|跟|加|再)?${TIDY}?(?:一下|好)?$`),
  new RegExp(`^${ASK}${TIDY}(?:並|和|跟|加|再)?${TIDY}?(?:一下|好)?倉庫(?:裡面|裡)?(?:的)?(?:箱子|東西|物品)?(?:一下)?$`),
]
const BOX = '(?:大)?(?:箱子|木桶|箱|桶)'
const MOVE = new RegExp(`^${ASK}(?:把)?(這些|這幾個|那些|那幾個|附近的?|這裡的?|這邊的?|旁邊的?|這個|那個|這)(?:所有的?)?${BOX}(?:裡面|裡|內)?(?:的)?(?:所有的?|全部的?)?(?:物品|東西|內容物)?(?:都|全部|通通)?`
  + `(?:移動|搬移|搬運|搬|移|放|收|送|拿|運)(?:到|進去|進|去|回)(?:我們的|我的)?倉庫(?:裡面|裡|去)?(?:並|再|然後|並且)?(?:幫我)?(?:${TIDY}|放)*(?:一下|好)?$`)

/** flat: the sentence without spaces and punctuation. Null when it is not about the store room. */
export function storageOrder(flat) {
  const mark = MARK.map(re => flat.match(re)).find(Boolean)
  if (mark) return { rule: 'store_mark', size: Number(mark[1] ?? 0) || null }
  if (ALSO.test(flat)) return { rule: 'store_mark', size: null, more: true }
  if (BIGGER.test(flat)) return { rule: 'store_bigger' }
  const expand = EXPAND.map(re => flat.match(re)).find(Boolean)
  if (expand) return { rule: 'store_expand', count: expand[1] ? findCount(`${expand[1]}個`) : null }
  if (FORGET.test(flat)) return { rule: 'store_forget' }
  if (SORT.some(re => re.test(flat))) return { rule: 'store_sort' }
  const move = flat.match(MOVE)
  return move ? { rule: 'store_move', one: /^(這個|那個|這)$/.test(move[1]) } : null
}

// ---- where the chests are ----
const inside = (p, { min, max }) => p.every((v, i) => v >= min[i] && v <= max[i])
export const inStore = (pos, store) => inside(pos, store)
const CLOCKWISE = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] } // [dx, dz] to the right of each direction

/** The chests, barrels in a box, a large chest once, as the body reports it: { chests: [{ pos, half?, name, slots }], unloaded }. Null when the body cannot look. */
export async function chestsIn(bridge, { min, max }) {
  const r = await bridge.look(`/blocks?from=${min}&to=${max}&states=1`)
  if (!r?.ok) return null
  const [w, , l] = r.size
  const chests = []
  let unloaded = 0
  r.data.forEach((n, i) => {
    const [, name, states = ''] = r.palette[n].match(/^([^[]+)(?:\[(.*)\])?$/)
    if (name === 'unloaded') unloaded++
    if (!/^(chest|trapped_chest|barrel)$/.test(name)) return
    const pos = [i % w, Math.floor(i / (w * l)), Math.floor(i / w) % l].map((v, j) => v + r.from[j])
    const { type = 'single', facing } = Object.fromEntries(states.split(',').map(s => s.split('=')))
    const turn = name !== 'barrel' && type !== 'single' && CLOCKWISE[facing]
    if (!turn) return chests.push({ pos, name, slots: 27 })
    const side = type === 'left' ? 1 : -1
    const half = [pos[0] + side * turn[0], pos[1], pos[2] + side * turn[1]]
    // Seen from its other half as well, unless that one lies outside the box
    const [first, second] = [pos, half].sort((a, b) => a[0] - b[0] || a[2] - b[2])
    if (!chests.some(c => dist(c.pos, first) === 0)) chests.push({ pos: first, half: second, name, slots: 54 })
  })
  return { chests, unloaded }
}

export const boxAround = (pos, side, down = 4, up = 4) => ({ min: [pos[0] - side, pos[1] - down, pos[2] - side].map(Math.floor), max: [pos[0] + side, pos[1] + up, pos[2] + side].map(Math.floor) })

/** The box of the store room the player stands in. building: [min, max] of the house around them, or null. */
export function storeBox(at, size, building) {
  const [min, max] = building ?? []
  const room = min && inside(at.map(Math.floor), { min, max }) && max[0] - min[0] >= 3 && max[2] - min[2] >= 3 && max[1] - min[1] >= 2
  return !size && room ? { min, max } : boxAround(at, size ? Math.min(size, 16) : ROOM.side, ROOM.down, ROOM.up)
}

const MOST_BLOCKS = 32768
export const fitsLook = ({ min, max }) => max.reduce((n, v, i) => n * (v - min[i] + 1), 1) <= MOST_BLOCKS
/** Both boxes in one. Null when that is more than the body can look at in one go. */
export function bothBoxes(a, b) {
  const min = a.min.map((v, i) => Math.min(v, b.min[i])), max = a.max.map((v, i) => Math.max(v, b.max[i]))
  return fitsLook({ min, max }) ? { min, max } : null
}

// ---- where another chest can stand ----
const AIR = /^(cave_|void_)?air$/
const THIN = /_carpet$|^(moss_carpet|rail|powered_rail|detector_rail|activator_rail|light)$|torch$|_(button|pressure_plate|sign|banner)$/ // she walks through
const NO_FLOOR = /^(water|lava|unloaded|farmland|dirt_path|composter|hopper|cauldron|anvil|ladder|scaffolding|campfire|soul_campfire|magma_block|cactus|lectern|bell|chain|lantern|soul_lantern|barrel|short_grass|tall_grass|fern|large_fern|vine|snow|ender_chest|beacon|grindstone|stonecutter|brewing_stand|enchanting_table|end_rod)$|(chest|table|furnace|smoker|slab|stairs|fence|fence_gate|wall|door|trapdoor|bed|leaves|pane|bars|_box|sapling|seeds|flower_pot|anvil|_head|_skull|candle|tulip|bush|crop|stem)$/
/** What needs the space in front of it, or leads somewhere */
const KEEP_CLEAR = /door$|_gate$|ladder$|_bed$|stairs$|^(crafting_table|scaffolding|lever|bell|lectern|loom|grindstone|stonecutter)$|furnace$|smoker$|anvil$|_table$|_button$|_pressure_plate$|rail$/
const NO_BACK = /door$|_gate$|pane$|glass$|bars$|_bed$|sign$|torch$|ladder$/
const SIDES = [['north', 0, -1], ['south', 0, 1], ['west', -1, 0], ['east', 1, 0]]
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' }
const TALL = 3

/**
 * Up to `count` places for new chests: [{ pos, facing }]. blocks: the answer of /blocks with states, a little more than
 * the store room, so that floor and walls are in it. start: where the player stood when they marked the store room. A chest goes on the floor in front of a wall, next to one that faces the
 * same way when there is one, and on top of other chests after that. Every spot that could be walked to before, and the
 * front of every chest, must stay within reach.
 */
export function spotsFor(blocks, store, start, count) {
  const [w, h, l] = blocks.size
  const names = blocks.palette.map(p => p.match(/^[^[]+/)[0])
  const facings = blocks.palette.map(p => p.match(/facing=(\w+)/)?.[1])
  const added = new Map() // key -> facing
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
  const stand = p => free(p) && free(up(p)) && !free(up(p, -1)) && !/^(water|lava|unloaded|barrel)$|chest$/.test(name(up(p, -1)))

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
  const at = start.map(Math.floor)
  const from = [at, up(at), up(at, -1), ...SIDES.map(s => next(at, s))].find(stand)
  if (!from) return []
  let reach = walkable(from)
  const front = (p, facing) => next(p, SIDES.find(([d]) => d === facing))
  /** Higher up in a stack, the player stands at the foot of it. */
  const served = (p, facing, set) => Array.from({ length: TALL }, (_, n) => up(front(p, facing), -n)).some(q => set.has(q.join()))
  const chests = []
  blocks.data.forEach((n, i) => {
    if (!/^(trapped_)?chest$/.test(names[n])) return
    const p = [i % w, Math.floor(i / (w * l)), Math.floor(i / w) % l].map((v, j) => v + blocks.from[j])
    if (facings[n] && served(p, facings[n], reach)) chests.push([p, facings[n]])
  })

  const spots = []
  while (spots.length < count) {
    const all = []
    for (const key of reach) {
      const p = key.split(',').map(Number)
      if (key === from.join() || !inside(p, store) || !AIR.test(name(p)) || !AIR.test(name(up(p))) || !floor(up(p, -1))) continue
      if (SIDES.some(s => KEEP_CLEAR.test(name(next(p, s))) || KEEP_CLEAR.test(name(up(next(p, s)))))) continue
      for (const s of SIDES) {
        const [facing] = s
        const back = next(p, SIDES.find(([d]) => d === OPPOSITE[facing]))
        if (!reach.has(next(p, s).join()) || free(back) || NO_BACK.test(name(back)) || /^(water|lava|unloaded)$/.test(name(back)) || chestFacing(back)) continue
        const row = SIDES.filter(q => q !== s && q[0] !== OPPOSITE[facing] && chestFacing(next(p, q)) === facing).length
        // The side of another chest's front would be shut in a corner
        if (SIDES.some(q => { const f = chestFacing(next(p, q)); return f && front(next(p, q), f).join() === p.join() })) continue
        all.push({ pos: p, facing, score: 10 + row * 5 })
      }
    }
    for (const [p, facing] of [...chests, ...spots.map(s => [s.pos, s.facing])]) {
      const q = up(p)
      let foot = p
      while (chestFacing(foot)) foot = up(foot, -1)
      if (q[1] - foot[1] > TALL || !AIR.test(name(q)) || !AIR.test(name(up(q)))) continue
      // The body does not click on a chest to put one down, so there has to be a wall behind it
      if (!inside(q, store) || !floor(front(q, OPPOSITE[facing]))) continue
      if (!AIR.test(name(front(q, facing))) || !served(q, facing, reach)) continue
      all.push({ pos: q, facing, score: 1 })
    }
    all.sort((a, b) => b.score - a.score || dist(a.pos, at) - dist(b.pos, at))
    const good = all.find(({ pos, facing }) => {
      const key = pos.join()
      added.set(key, facing)
      const now = walkable(from)
      const ok = [...reach].every(k => k === key || now.has(k)) && [...chests, ...spots.map(s => [s.pos, s.facing]), [pos, facing]].every(([p, f]) => served(p, f, now))
      if (ok) reach = now
      else added.delete(key)
      return ok
    })
    if (!good) break
    spots.push({ pos: good.pos, facing: good.facing })
  }
  return spots
}

// ---- what belongs together ----
const KINDS = [
  ['gear', '工具裝備', /_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots|horse_armor)$|^(bow|crossbow|trident|mace|shield|(spectral_|tipped_)?arrow|elytra|fishing_rod|shears|flint_and_steel|bucket|(water|lava)_bucket|totem_of_undying|saddle|compass|recovery_compass|clock|spyglass|map|filled_map|lead|name_tag|firework_rocket|brush|turtle_helmet|wolf_armor)$/],
  ['magic', '藥水和附魔', /potion$|^(enchanted_book|experience_bottle|glass_bottle|brewing_stand|enchanting_table|dragon_breath|blaze_powder|fermented_spider_eye|glistering_melon_slice|magma_cream|ghast_tear)$/],
  ['food', '食物', /^cooked_|_(stew|soup)$|^(bread|cookie|cake|pumpkin_pie|rabbit|tropical_fish|pufferfish|salmon|golden_carrot|enchanted_golden_apple|glow_berries|honey_bottle|milk_bucket|dried_kelp|beetroot|poisonous_potato|chorus_fruit)$/],
  ['farm', '農作物', /_(seeds|sapling|pods|propagule)$|^(wheat|sugar_cane|sugar|bone_meal|pumpkin|carved_pumpkin|melon|cocoa_beans|kelp|cactus|bamboo|nether_wart|hay_block|egg|pitcher_pod|composter|honeycomb|mangrove_propagule)$/],
  ['redstone', '紅石', /^(redstone|redstone_torch|redstone_block|redstone_lamp|repeater|comparator|(sticky_)?piston|observer|hopper|dropper|dispenser|lever|daylight_detector|tripwire_hook|target|note_block|tnt|crafter)$|_(button|pressure_plate)$|rail$|minecart$/],
  ['ore', '礦物', /_(ore|ingot|nugget|scrap|shard)$|^raw_|^(coal|charcoal|diamond|emerald|lapis_lazuli|quartz|flint|ancient_debris|obsidian|crying_obsidian)$|^(iron|gold|copper|diamond|emerald|lapis|coal|netherite|amethyst)_block$/],
  ['drops', '怪物掉落物', /^(bone|string|gunpowder|rotten_flesh|spider_eye|ender_pearl|ender_eye|blaze_rod|breeze_rod|slime_ball|feather|leather|rabbit_hide|rabbit_foot|ink_sac|glow_ink_sac|phantom_membrane|shulker_shell|nether_star|nautilus_shell|scute|turtle_scute|armadillo_scute|prismarine_crystals)$/],
  ['deco', '裝飾', /_(wool|carpet|bed|dye|banner|candle|tulip|glass|glass_pane|terracotta|concrete|concrete_powder|coral|coral_fan|coral_block)$|^(torch|soul_torch|lantern|soul_lantern|glass|glass_pane|candle|painting|item_frame|glow_item_frame|flower_pot|armor_stand|dandelion|poppy|cornflower|allium|azure_bluet|blue_orchid|oxeye_daisy|lily_of_the_valley|sunflower|lilac|rose_bush|peony|bookshelf|book|paper|sea_lantern|glowstone|end_rod|lily_pad|vine|terracotta)$/],
  ['wood', '木材', /(^|_)(log|wood|planks|stem|hyphae|leaves|boat|raft|sign)$|^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|crimson|warped)_|^(stick|ladder|chest|trapped_chest|barrel|crafting_table|bowl|scaffolding)$/],
  ['stone', '石頭和泥土', /stone|deepslate|andesite|diorite|granite|tuff|basalt|brick|netherrack|prismarine|purpur|calcite|(^|_)(dirt|sand|gravel|clay|mud|podzol|mycelium|nylium)$|^(grass_block|clay_ball|ice|packed_ice|blue_ice|snow_block|snowball|soul_soil|furnace|end_rod|dripstone_block|moss_block|farmland)$/],
]
const OTHER = 'other'
const LABELS = { ...Object.fromEntries(KINDS.map(([k, label]) => [k, label])), [OTHER]: '其他' }
export const kindLabel = kind => LABELS[kind]
export function kindOf(id) {
  if (/^(?!minecraft:)\w+:/.test(id)) return OTHER // from another mod
  if (FOODS.includes(id)) return 'food'
  return KINDS.find(([, , re]) => re.test(id))?.[0] ?? OTHER
}

const ONE = /_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots|horse_armor|bed|boat|raft|stew|soup|minecart|shulker_box|bucket)$|potion$|^(bow|crossbow|trident|mace|shield|elytra|fishing_rod|shears|flint_and_steel|totem_of_undying|saddle|spyglass|enchanted_book|cake|minecart|shulker_box|brush|wolf_armor|music_disc_\w+|goat_horn|writable_book)$/
const SIXTEEN = /_(sign|banner)$|^(ender_pearl|egg|snowball|bucket|honey_bottle|armor_stand|written_book)$/
export const stackOf = id => (/^(?!minecraft:)\w+:/.test(id) || ONE.test(id) ? 1 : SIXTEEN.test(id) ? 16 : 64)
export const slotsOf = items => Object.entries(items).reduce((s, [id, n]) => s + Math.ceil(n / stackOf(id)), 0)

/**
 * Which chests each item belongs in. chests: [{ slots, items }], extra: what is still to come in.
 * A kind keeps the chests that already hold most of it. When there are more kinds than chests, the small ones share.
 * Returns { homes: Map(id -> indexes, the best first), kinds: [the kinds in each chest], short: slots that are missing }.
 */
export function assign(chests, extra = {}) {
  const total = { ...extra }
  for (const c of chests) for (const [id, n] of Object.entries(c.items)) total[id] = (total[id] ?? 0) + n
  const groups = {}
  for (const id of Object.keys(total).filter(id => total[id] > 0)) (groups[kindOf(id)] ??= []).push(id)
  const need = id => Math.ceil(total[id] / stackOf(id))
  const all = Object.entries(groups).map(([kind, ids]) => ({ kind, ids, need: ids.reduce((s, id) => s + need(id), 0) })).sort((a, b) => b.need - a.need || (a.kind < b.kind ? -1 : 1))
  const room = chests.map(c => c.slots)
  const kinds = chests.map(() => [])
  const homes = new Map()
  let short = 0
  all.forEach(({ kind, ids, need: wanted }, k) => {
    const has = chests.map(c => slotsOf(Object.fromEntries(Object.entries(c.items).filter(([id]) => kindOf(id) === kind))))
    const others = chests.map((c, i) => slotsOf(c.items) - has[i]) // rather not a chest that another kind lives in
    const by = list => list.sort((a, b) => has[b] - has[a] || others[a] - others[b] || room[b] - room[a] || a - b)
    const empty = by(chests.map((_, i) => i).filter(i => !kinds[i].length))
    const mine = []
    let got = 0
    // Leave a chest for each kind that is still to come, as long as there are that many
    const spare = Math.max(1, empty.length - (all.length - k - 1))
    for (const i of empty.slice(0, spare)) {
      if (got >= wanted) break
      mine.push(i)
      got += room[i]
    }
    if (got < wanted) for (const i of by(chests.map((_, j) => j).filter(j => !mine.includes(j) && room[j] > 0 && kinds[j].length))) {
      if (got >= wanted) break
      mine.push(i)
      got += room[i]
    }
    // Still not enough: a chest kept for a later kind
    for (const i of empty.slice(spare)) {
      if (got >= wanted) break
      mine.push(i)
      got += room[i]
    }
    for (const i of mine) kinds[i].push(kind)
    for (const id of ids.sort((a, b) => need(b) - need(a) || (a < b ? -1 : 1))) {
      let left = need(id)
      const list = []
      const order = [...mine].sort((a, b) => (room[b] >= left) - (room[a] >= left) || (chests[b].items[id] ?? 0) - (chests[a].items[id] ?? 0) || mine.indexOf(a) - mine.indexOf(b))
      for (const i of order) {
        if (left <= 0) break
        const n = Math.min(left, room[i])
        if (n <= 0) continue
        room[i] -= n
        left -= n
        list.push(i)
      }
      short += left
      homes.set(id, list.length ? list : mine.slice(0, 1))
    }
  })
  return { homes, kinds, short }
}
