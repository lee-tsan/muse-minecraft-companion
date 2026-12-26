// What players call things in Traditional Chinese, and what to mine, craft or smelt to get them.

const WOODS = { oak: '橡木', birch: '白樺木', spruce: '杉木', jungle: '叢林木', acacia: '相思木', dark_oak: '黑橡木', cherry: '櫻花木', mangrove: '紅樹林木' }

const WOOD_ALIASES = { birch: ['樺木', '白樺'], spruce: ['雲杉木', '雲杉'], acacia: ['金合歡木', '合歡木', '金合歡'], dark_oak: ['深色橡木'], mangrove: ['紅樹木'], cherry: ['櫻木'] }

// id: [label, ...other names]
const NAMES = {
  torch: ['火把', '火炬'], stick: ['木棍', '棍子', '木棒'], coal: ['煤炭', '煤'], charcoal: ['木炭'],
  iron_ingot: ['鐵錠'], raw_iron: ['粗鐵', '生鐵', '鐵原礦'], iron_ore: ['鐵礦石'], deepslate_iron_ore: ['深板岩鐵礦'], iron_nugget: ['鐵粒'], iron_block: ['鐵磚', '鐵方塊'],
  gold_ingot: ['金錠', '黃金'], raw_gold: ['粗金', '金原礦'], gold_ore: ['金礦石'], gold_nugget: ['金粒'],
  copper_ingot: ['銅錠'], raw_copper: ['粗銅', '銅原礦'], copper_ore: ['銅礦石'],
  diamond: ['鑽石', '鑽'], diamond_ore: ['鑽石礦'], emerald: ['綠寶石'], redstone: ['紅石粉', '紅石'], lapis_lazuli: ['青金石'], quartz: ['石英'], obsidian: ['黑曜石'],
  netherite_ingot: ['獄髓錠', '下界合金錠'], ancient_debris: ['遠古遺骸'],
  cobblestone: ['鵝卵石', '圓石'], stone: ['石頭'], deepslate: ['深板岩'], cobbled_deepslate: ['深板岩圓石'], andesite: ['安山岩'], diorite: ['閃長岩'], granite: ['花崗岩'],
  dirt: ['泥土', '土'], sand: ['沙子', '沙'], gravel: ['礫石', '沙礫'], clay_ball: ['黏土球', '黏土'], glass: ['玻璃'], flint: ['燧石'], netherrack: ['地獄石', '獄石'],
  crafting_table: ['工作台', '工作檯', '合成台'], furnace: ['熔爐', '爐子'], chest: ['箱子'], barrel: ['木桶'], ladder: ['梯子'], white_bed: ['床'], bucket: ['鐵桶', '桶子'],
  water_bucket: ['水桶'], lava_bucket: ['岩漿桶', '熔岩桶'], shield: ['盾牌', '盾'], bow: ['弓'], arrow: ['箭矢', '箭'], shears: ['剪刀'], fishing_rod: ['釣竿'], flint_and_steel: ['打火石'],
  bread: ['麵包'], apple: ['蘋果'], golden_apple: ['金蘋果'], carrot: ['胡蘿蔔', '紅蘿蔔'], potato: ['馬鈴薯'], baked_potato: ['烤馬鈴薯'], wheat: ['小麥'], wheat_seeds: ['小麥種子', '種子'],
  beef: ['生牛肉'], cooked_beef: ['牛排', '熟牛肉'], porkchop: ['生豬肉'], cooked_porkchop: ['熟豬肉', '豬排'], chicken: ['生雞肉'], cooked_chicken: ['熟雞肉', '烤雞'],
  mutton: ['生羊肉'], cooked_mutton: ['熟羊肉'], cod: ['生鱈魚'], cooked_cod: ['熟鱈魚'], salmon: ['生鮭魚', '鮭魚'], cooked_salmon: ['熟鮭魚'], tropical_fish: ['熱帶魚'], pufferfish: ['河豚'], nautilus_shell: ['鸚鵡螺殼'], lily_pad: ['睡蓮'], name_tag: ['命名牌'], egg: ['雞蛋', '蛋'], sugar_cane: ['甘蔗'], sugar: ['糖'], melon_slice: ['西瓜片', '西瓜'], sweet_berries: ['甜莓'],
  string: ['線'], leather: ['皮革'], feather: ['羽毛'], bone: ['骨頭'], bone_meal: ['骨粉'], gunpowder: ['火藥'], rotten_flesh: ['腐肉'], spider_eye: ['蜘蛛眼'], ender_pearl: ['終界珍珠'],
  blaze_rod: ['烈焰棒'], slime_ball: ['史萊姆球'], white_wool: ['羊毛'], paper: ['紙'], book: ['書'], rail: ['鐵軌'], tnt: ['炸藥'], saddle: ['鞍'],
  elytra: ['鞘翅', '翅膀'], firework_rocket: ['煙火', '煙火火箭', '火箭'],
  enchanting_table: ['附魔台'], bookshelf: ['書架'], totem_of_undying: ['不死圖騰', '圖騰'], crossbow: ['弩'], trident: ['三叉戟'], enchanted_book: ['附魔書'],
}
for (const [wood, label] of Object.entries(WOODS)) {
  const names = [label, ...(WOOD_ALIASES[wood] ?? [])]
  NAMES[`${wood}_log`] = names.flatMap(n => [`${n}原木`, n])
  NAMES[`${wood}_planks`] = names.flatMap(n => (n.endsWith('木') ? [`${n}材`, `${n}板`] : [`${n}木材`, `${n}木板`]))
}
NAMES.oak_boat = ['船', '橡木船', '木船']

const MATERIALS = { wooden: ['木', '木頭'], stone: ['石', '石頭'], iron: ['鐵'], golden: ['金', '黃金'], diamond: ['鑽石', '鑽'], netherite: ['獄髓'] }
const TOOLS = { sword: ['劍'], pickaxe: ['鎬', '鎬子', '稿子', '十字鎬'], axe: ['斧', '斧頭'], shovel: ['鏟', '鏟子'], hoe: ['鋤', '鋤頭'] }
const ARMOR = { helmet: ['頭盔'], chestplate: ['胸甲'], leggings: ['護腿', '褲子'], boots: ['靴子', '鞋子'] }
function combos(materials, kinds) {
  for (const [m, mNames] of Object.entries(materials)) {
    for (const [k, kNames] of Object.entries(kinds)) NAMES[`${m}_${k}`] = mNames.flatMap(a => kNames.map(b => a + b))
  }
}
combos(MATERIALS, TOOLS)
const { wooden: _w, stone: _s, ...armorMaterials } = MATERIALS
combos({ leather: ['皮革', '皮'], ...armorMaterials }, ARMOR)

export const FOODS = ['bread', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton', 'cooked_cod', 'baked_potato', 'golden_apple', 'apple', 'carrot', 'melon_slice', 'sweet_berries', 'beef', 'porkchop', 'chicken', 'mutton', 'cod', 'potato']

// Loose words that stand for several items. The first id is what to fetch when one item is needed.
export const GROUPS = {
  log: { label: '木頭', words: ['木頭', '原木', '木材'], ids: Object.keys(WOODS).map(w => `${w}_log`) },
  planks: { label: '木板', words: ['木板'], ids: Object.keys(WOODS).map(w => `${w}_planks`) },
  iron: { label: '鐵', words: ['鐵'], ids: ['iron_ingot', 'raw_iron', 'iron_ore', 'deepslate_iron_ore', 'iron_block', 'iron_nugget'] },
  gold: { label: '金', words: ['金子'], ids: ['gold_ingot', 'raw_gold', 'gold_ore', 'gold_nugget'] },
  copper: { label: '銅', words: ['銅'], ids: ['copper_ingot', 'raw_copper', 'copper_ore'] },
  food: { label: '食物', words: ['食物', '吃的', '東西吃', '糧食'], ids: FOODS },
}

// Other spellings a model may produce
const ID_ALIASES = { wood: 'log', logs: 'log', ...Object.fromEntries(Object.keys(WOODS).map(w => [w, `${w}_log`])), plank: 'planks', cobble: 'cobblestone', torches: 'torch', bed: 'white_bed', iron_ores: 'iron_ore', lapis: 'lapis_lazuli', steak: 'cooked_beef', wool: 'white_wool', coal_ore: 'coal' }

const WORDS = new Map() // word -> id or group key
for (const [id, names] of Object.entries(NAMES)) for (const n of names) WORDS.set(n, id)
for (const [key, g] of Object.entries(GROUPS)) for (const w of g.words) WORDS.set(w, key)
WORDS.set('鐵礦', 'iron').set('金礦', 'gold').set('銅礦', 'copper').set('煤礦', 'coal')
const WORDS_BY_LENGTH = [...WORDS.keys()].sort((a, b) => b.length - a.length)

/** All item ids that `item` (an id or a group key) covers. */
export const idsOf = item => GROUPS[item]?.ids ?? [item]

export const itemLabel = item => GROUPS[item]?.label ?? NAMES[item]?.[0] ?? String(item ?? '').replaceAll('_', ' ')

/** "oak_log", "minecraft:oak_log", "火把" or "木頭" -> an id or a group key. Null when nothing matches. */
export function resolveItem(name) {
  if (typeof name !== 'string') return null
  const s = name.trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_')
  if (!s || s in {}) return null // "constructor" is no item
  if (WORDS.has(s)) return WORDS.get(s)
  if (ID_ALIASES[s]) return ID_ALIASES[s]
  if (/^[a-z0-9_]+(:[a-z0-9_/]+)?$/.test(s)) return s
  return findItems(s)[0]?.item ?? null
}

/** An English word as a player types it, "woods" or "oak logs". Unlike resolveItem() it does not accept words that are no item here. */
export function englishItem(words) {
  const s = words.trim().toLowerCase().replace(/\s+/g, '_')
  for (const w of [s, s.replace(/s$/, ''), s.replace(/es$/, '')]) {
    if (Object.hasOwn(ID_ALIASES, w)) return ID_ALIASES[w]
    if ([NAMES, GROUPS, RECIPES].some(o => Object.hasOwn(o, w))) return w
  }
  return null
}

/** Item words in a sentence, longest match first, in the order they appear. */
export function findItems(text, { minLength = 1 } = {}) {
  const found = []
  let rest = text
  for (const w of WORDS_BY_LENGTH) {
    if (w.length < minLength) break
    for (let i = rest.indexOf(w); i >= 0; i = rest.indexOf(w)) {
      found.push({ word: w, item: WORDS.get(w), index: i })
      rest = rest.slice(0, i) + '\0'.repeat(w.length) + rest.slice(i + w.length)
    }
  }
  return found.sort((a, b) => a.index - b.index)
}

/** How many of an item or group there are in an {id: count} map. */
export const countOf = (inv, item) => idsOf(item).reduce((n, id) => n + (inv?.[id] ?? 0), 0)

// ---- gathering ----
const ore = name => [`${name}_ore`, `deepslate_${name}_ore`]
const GATHER = {
  log: { blocks: GROUPS.log.ids }, cobblestone: { blocks: ['stone', 'cobblestone'], item: 'cobblestone' },
  coal: { blocks: ore('coal'), item: 'coal' }, raw_iron: { blocks: ore('iron'), item: 'raw_iron' }, raw_gold: { blocks: ore('gold'), item: 'raw_gold' },
  raw_copper: { blocks: ore('copper'), item: 'raw_copper' }, diamond: { blocks: ore('diamond'), item: 'diamond' }, emerald: { blocks: ore('emerald'), item: 'emerald' },
  redstone: { blocks: ore('redstone'), item: 'redstone' }, lapis_lazuli: { blocks: ore('lapis'), item: 'lapis_lazuli' }, quartz: { blocks: ['nether_quartz_ore'], item: 'quartz' },
  dirt: { blocks: ['dirt', 'grass_block'], item: 'dirt' }, clay_ball: { blocks: ['clay'], item: 'clay_ball' }, cobbled_deepslate: { blocks: ['deepslate'], item: 'cobbled_deepslate' },
}
const GATHER_AS = { clay: 'clay_ball', stone: 'cobblestone', deepslate: 'cobbled_deepslate', iron: 'raw_iron', iron_ingot: 'raw_iron', iron_ore: 'raw_iron', deepslate_iron_ore: 'raw_iron', gold: 'raw_gold', gold_ingot: 'raw_gold', gold_ore: 'raw_gold', copper: 'raw_copper', copper_ingot: 'raw_copper', copper_ore: 'raw_copper', diamond_ore: 'diamond', planks: 'log' }
// Blocks that drop themselves and make sense to dig on request
const PLAIN_BLOCKS = new Set([...GROUPS.log.ids, 'sand', 'gravel', 'obsidian', 'andesite', 'diorite', 'granite', 'netherrack', 'ancient_debris'])

/** Lies around nearly everywhere, so she fetches it without asking. */
export const isEasy = item => item === 'log' || GROUPS.log.ids.includes(item) || ['cobblestone', 'dirt', 'sand', 'gravel'].includes(item)

/** The weakest pickaxe that gets this, or null when a pickaxe is not the point. */
export function pickaxeFor(item) {
  const id = GATHER_AS[item] ?? item
  if (['cobblestone', 'coal', 'andesite', 'diorite', 'granite', 'cobbled_deepslate', 'netherrack', 'quartz'].includes(id)) return 'wooden_pickaxe'
  if (['raw_iron', 'raw_copper', 'lapis_lazuli'].includes(id)) return 'stone_pickaxe'
  if (['raw_gold', 'diamond', 'emerald', 'redstone'].includes(id)) return 'iron_pickaxe'
  return null
}

/** "birch_planks" -> "木板": which kind of wood does not matter to the player. */
export const looseLabel = item => itemLabel(['log', 'planks'].find(g => GROUPS[g].ids.includes(item)) ?? item)

/** What to mine for an item: { blocks, item?, counts } or null if it cannot be mined. */
export function gatherTarget(item) {
  const id = GATHER_AS[item] ?? item
  const t = GATHER[id] ?? (PLAIN_BLOCKS.has(id) ? { blocks: [id], item: id } : null)
  return t && { ...t, counts: t.item ? [t.item] : t.blocks, label: itemLabel(id) }
}

// ---- crafting: output id -> { makes, needs } ----
const RECIPES = {
  stick: [4, { planks: 2 }], torch: [4, { coal: 1, stick: 1 }], crafting_table: [1, { planks: 4 }], furnace: [1, { cobblestone: 8 }], chest: [1, { planks: 8 }], ladder: [3, { stick: 7 }],
  bread: [1, { wheat: 3 }], bucket: [1, { iron_ingot: 3 }], shield: [1, { planks: 6, iron_ingot: 1 }], bow: [1, { stick: 3, string: 3 }], arrow: [4, { flint: 1, stick: 1, feather: 1 }],
  shears: [1, { iron_ingot: 2 }], white_bed: [1, { white_wool: 3, planks: 3 }], flint_and_steel: [1, { iron_ingot: 1, flint: 1 }], fishing_rod: [1, { stick: 3, string: 2 }], iron_block: [1, { iron_ingot: 9 }],
  rail: [16, { iron_ingot: 6, stick: 1 }], paper: [3, { sugar_cane: 3 }], book: [1, { paper: 3, leather: 1 }], golden_apple: [1, { gold_ingot: 8, apple: 1 }], bone_meal: [3, { bone: 1 }], sugar: [1, { sugar_cane: 1 }],
  tnt: [1, { gunpowder: 5, sand: 4 }],
}
for (const w of Object.keys(WOODS)) {
  const p = `${w}_planks`
  RECIPES[p] = [4, { [`${w}_log`]: 1 }]
  Object.assign(RECIPES, {
    [`${w}_stairs`]: [4, { [p]: 6 }], [`${w}_slab`]: [6, { [p]: 3 }], [`${w}_fence`]: [3, { [p]: 4, stick: 2 }], [`${w}_fence_gate`]: [1, { [p]: 2, stick: 4 }], [`${w}_door`]: [3, { [p]: 6 }],
    [`${w}_trapdoor`]: [2, { [p]: 6 }], [`${w}_button`]: [1, { [p]: 1 }], [`${w}_pressure_plate`]: [1, { [p]: 2 }], [`${w}_sign`]: [3, { [p]: 6, stick: 1 }],
  })
}
for (const s of ['cobblestone', 'stone', 'stone_brick']) {
  const m = s === 'stone_brick' ? 'stone_bricks' : s
  Object.assign(RECIPES, { [`${s}_stairs`]: [4, { [m]: 6 }], [`${s}_slab`]: [6, { [m]: 3 }], ...(s !== 'stone' && { [`${s}_wall`]: [6, { [m]: 6 }] }) })
}
Object.assign(RECIPES, {
  stone_bricks: [4, { stone: 4 }], glass_pane: [16, { glass: 6 }], iron_bars: [16, { iron_ingot: 6 }], iron_door: [3, { iron_ingot: 6 }], iron_nugget: [9, { iron_ingot: 1 }], lantern: [1, { iron_nugget: 8, torch: 1 }],
  bookshelf: [1, { planks: 6, book: 3 }], cauldron: [1, { iron_ingot: 7 }], anvil: [1, { iron_block: 3, iron_ingot: 4 }], jukebox: [1, { planks: 8, diamond: 1 }], note_block: [1, { planks: 8, redstone: 1 }],
  brewing_stand: [1, { blaze_rod: 1, cobblestone: 3 }], smithing_table: [1, { iron_ingot: 2, planks: 4 }], loom: [1, { string: 2, planks: 2 }], cartography_table: [1, { paper: 2, planks: 4 }],
  fletching_table: [1, { flint: 2, planks: 4 }], stonecutter: [1, { iron_ingot: 1, stone: 3 }], flower_pot: [1, { brick: 3 }],
})
const TOOL_COST = { sword: [2, 1], pickaxe: [3, 2], axe: [3, 2], shovel: [1, 2], hoe: [2, 2] }
const TOOL_MATERIAL = { wooden: 'planks', stone: 'cobblestone', iron: 'iron_ingot', golden: 'gold_ingot', diamond: 'diamond' }
for (const [m, mat] of Object.entries(TOOL_MATERIAL)) for (const [t, [n, s]] of Object.entries(TOOL_COST)) RECIPES[`${m}_${t}`] = [1, { [mat]: n, stick: s }]
for (const [m, mat] of Object.entries({ leather: 'leather', iron: 'iron_ingot', golden: 'gold_ingot', diamond: 'diamond' })) {
  for (const [a, n] of Object.entries({ helmet: 5, chestplate: 8, leggings: 7, boots: 4 })) RECIPES[`${m}_${a}`] = [1, { [mat]: n }]
}

export function recipeOf(id) {
  const r = RECIPES[id]
  return r ? { makes: r[0], needs: r[1] } : null
}

/**
 * Works out how to end up with `count` of `item` from the inventory, nearby chests and at most `depth` nested crafts.
 * Returns { steps: [{op:'take'|'craft', item, count}], missing: [{item, count}] }.
 */
export function planObtain(item, count, inventory, chestStock = {}, depth = 2) {
  const inv = { ...inventory }, stock = { ...chestStock }
  const steps = [], missing = {}
  const useFrom = (pool, id, n) => {
    const used = Math.min(pool[id] ?? 0, n)
    pool[id] = (pool[id] ?? 0) - used
    return used
  }
  const need = (want, n, level) => {
    for (const id of idsOf(want)) n -= useFrom(inv, id, n)
    for (const id of idsOf(want)) {
      const got = n > 0 ? useFrom(stock, id, n) : 0
      if (got) steps.push({ op: 'take', item: id, count: got })
      n -= got
    }
    if (n <= 0) return
    const options = idsOf(want).filter(id => recipeOf(id))
    // For a group such as planks, use up every kind that is at hand: one birch log and one oak log make 8 planks
    if (options.length > 1 && level <= depth) {
      for (const id of options) {
        const { makes, needs } = recipeOf(id)
        const times = Math.min(Math.ceil(n / makes), ...Object.entries(needs).map(([k, per]) => Math.floor((countOf(inv, k) + countOf(stock, k)) / per)))
        if (times <= 0) continue
        for (const [k, per] of Object.entries(needs)) need(k, per * times, level + 1)
        steps.push({ op: 'craft', item: id, count: makes * times })
        const used = Math.min(n, makes * times)
        inv[id] = (inv[id] ?? 0) + makes * times - used
        n -= used
        if (n <= 0) return
      }
    }
    const id = options.length === 1 ? options[0] : undefined
    if (id === undefined || level > depth) {
      const raw = options.length ? Object.keys(recipeOf(options[0]).needs).some(k => GROUPS.log.ids.includes(k)) : false
      const key = raw ? 'log' : want // "missing 1 log" helps more than "missing oak planks"
      missing[key] = (missing[key] ?? 0) + (raw ? Math.ceil(n / 4) : n)
      return
    }
    const { makes, needs } = recipeOf(id)
    const times = Math.ceil(n / makes)
    for (const [k, per] of Object.entries(needs)) need(k, per * times, level + 1)
    steps.push({ op: 'craft', item: id, count: makes * times })
    inv[id] = (inv[id] ?? 0) + makes * times - n
  }
  need(item, count, 0)
  return { steps, missing: Object.entries(missing).map(([k, n]) => ({ item: k, count: n })) }
}

// ---- smelting: input id -> output id ----
export const SMELT = {
  raw_iron: 'iron_ingot', iron_ore: 'iron_ingot', deepslate_iron_ore: 'iron_ingot', raw_gold: 'gold_ingot', gold_ore: 'gold_ingot', raw_copper: 'copper_ingot', copper_ore: 'copper_ingot',
  sand: 'glass', cobblestone: 'stone', stone: 'smooth_stone', beef: 'cooked_beef', porkchop: 'cooked_porkchop', chicken: 'cooked_chicken', mutton: 'cooked_mutton', cod: 'cooked_cod', potato: 'baked_potato',
  ...Object.fromEntries(GROUPS.log.ids.map(id => [id, 'charcoal'])), clay_ball: 'brick', ancient_debris: 'netherite_scrap',
}

/** Accepts the raw item or the finished one, and picks the input that is in the inventory. */
export function smeltInputs(item) {
  const asInput = idsOf(item).filter(id => SMELT[id])
  if (asInput.length) return asInput
  return Object.keys(SMELT).filter(k => SMELT[k] === item)
}

// Never put away by "store everything"
export const isKept = id => /_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(id)
  || FOODS.includes(id) || ['torch', 'shield', 'bow', 'arrow', 'water_bucket', 'white_bed', 'elytra', 'totem_of_undying'].includes(id)

const DIGITS = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
/** The first number in a sentence: "16", "十六", "兩" (before a measure word), "一組" = 64. Null when there is none. */
export function findCount(text) {
  const m = text.match(/(\d+|[零一二兩三四五六七八九十百]+)\s*(組|個|塊|顆|根|把|支|片|條|張|份|桶|隻|件|棵)?/)
  if (!m) return null
  let n
  if (/^\d/.test(m[1])) n = Number(m[1])
  else {
    if (!m[2]) return null // "一下", "一起": not a count
    n = 0
    let digit = 0
    for (const c of m[1]) {
      if (c === '百') { n += (digit || 1) * 100; digit = 0 } else if (c === '十') { n += (digit || 1) * 10; digit = 0 } else digit = DIGITS[c]
    }
    n += digit
  }
  return m[2] === '組' ? n * 64 : n
}
