// MCA villages: what the player says about adventurers and beds, where a bed fits, what beds cost, which gifts are plain
// enough to hand out without asking. Nothing here touches the body; that is skills/village.js.
import { idsOf, planObtain } from './items.js'
import { AIR, NO_BACK, OPPOSITE, SIDES, roomOf } from './room.js'
import { kindOf, stackOf } from './storage.js'

// ---- what the player says ----
const ASK = '(?:請|麻煩|幫我|幫忙|你|去|來|快|先|再)*'
const GUEST = '(?:那個|那位|這個|這位|附近的?|村子裡的?|旅館裡?的?)?冒險者'
const STAY = '(?:加入|住進|留在|住在|搬進|搬來|來|留下|住下)(?:來)?(?:我們的?|這個?)?(?:村子|村莊|村)?(?:裡)?(?:住)?'
const INVITE = [
  new RegExp(`^${ASK}(?:試著|嘗試|試試看?)?(?:邀請|邀|招募|拉|叫|請)${GUEST}(?:${STAY})?(?:看看|吧)?$`),
  new RegExp(`^${ASK}(?:有|看到|遇到)${GUEST}(?:的話)?(?:就)?(?:試著|嘗試|試試看?)?(?:邀請|邀|招募|拉|叫|請)(?:他|她|他們)?(?:${STAY})?(?:看看|吧)?$`),
]
const MODE = [
  ['ask', /^(?:以後)?(?:看到|遇到|有)?冒險者(?:來)?(?:的話|時|的時候)?(?:要)?先(?:問|告訴|跟)我(?:一聲|說|講)?(?:再(?:去)?(?:邀請|邀))?$|^(?:以後)?邀請冒險者(?:之)?前(?:要)?先問我$/],
  ['off', /^(?:以後)?(?:不要|別|不用)(?:再)?(?:自己|自動|主動)?(?:去)?邀請?冒險者(?:了)?$/],
  ['auto', /^(?:以後)?(?:看到|遇到|有)?冒險者(?:來)?(?:的話|時|的時候)?(?:就)?(?:直接|自己|自動|主動)(?:去)?邀請?(?:他|她)?(?:就好)?$|^(?:以後)?(?:自動|主動|自己|直接)(?:去)?邀請?冒險者$/],
]
const V = '(?:村子|村莊|村)(?:裡)?'
const BEDS_ASK = new RegExp(`^${ASK}(?:看看|看一下|評估|檢查|算一下|算算)?(?:我們的?)?${V}(?:的)?(?:還)?(?:缺|少|有)?(?:的)?(?:幾張|多少)?床(?:位)?(?:還)?(?:夠不夠|夠嗎|不夠嗎|缺幾張|少幾張|有幾張)?(?:嗎|呢)?$`)
const BEDS_ADD = new RegExp(`^${ASK}(?:在|幫)?(?:我們的?)?${V}(?:再|多)*(?:擺|放|加|補|增加)(?:多)?(?:(\\d{1,2}|[一二兩三四五六七八九十]+)張|一些|幾張)?床$`)

/** Null when it is not about adventurers or the beds of the village. */
export function villageOrder(flat, count = () => null) {
  const mode = MODE.find(([, re]) => re.test(flat))
  if (mode) return { rule: 'invite_mode', mode: mode[0] }
  if (INVITE.some(re => re.test(flat))) return { rule: 'invite' }
  const add = flat.match(BEDS_ADD)
  if (add) return { rule: 'village_beds', count: add[1] ? count(`${add[1]}張`) : 1 }
  return BEDS_ASK.test(flat) && /幾|多少|夠|缺|少|評估|看|檢查|算/.test(flat) ? { rule: 'village_beds', count: 0 } : null
}

// ---- who ----
export const isAdventurer = v => /(^|:)adventurer$/.test(v?.profession ?? '')
/** How many more people the village can take. Null when nothing is known. */
export const spaceIn = village => (village ? village.maxPopulation - village.population : null)

// ---- beds ----
export const COLOURS = ['white', 'light_gray', 'gray', 'black', 'brown', 'red', 'orange', 'yellow', 'lime', 'green', 'cyan', 'light_blue', 'blue', 'purple', 'magenta', 'pink']
export const WOOL_PER_BED = 3
const bag = (inv, stock) => id => (inv?.[id] ?? 0) + (stock?.[id] ?? 0)

/** Which beds to make: [{ item, count, ready }], and how much wool is short. All wool of one bed has the same colour. */
export function bedPlan(count, inv, stock = {}) {
  const have = bag(inv, stock)
  const beds = []
  let left = count
  const add = (item, n, ready) => {
    if (n > 0) beds.push({ item, count: n, ready })
    left -= Math.max(0, n)
  }
  for (const c of COLOURS) add(`${c}_bed`, Math.min(left, have(`${c}_bed`)), true)
  for (const c of COLOURS) add(`${c}_bed`, Math.min(left, Math.floor(have(`${c}_wool`) / WOOL_PER_BED)), false)
  const start = Math.max(0, ...COLOURS.map(c => have(`${c}_wool`) % WOOL_PER_BED))
  return { beds, left, wool: left ? left * WOOL_PER_BED - start : 0 }
}

/** What is still missing for that many beds: { wool, log }. */
export function bedNeeds(count, inv, stock = {}) {
  const { beds, left, wool } = bedPlan(count, inv, stock)
  const make = left + beds.filter(b => !b.ready).reduce((n, b) => n + b.count, 0)
  if (!make) return { wool, log: 0 }
  const log = planObtain('planks', make * 3, inv, stock).missing.reduce((n, m) => n + (idsOf('log').includes(m.item) || m.item === 'log' ? m.count : Math.ceil(m.count / 4)), 0)
  return { wool, log }
}

/** Houses first; an inn or an infirmary does not count, and a store room, a shop or a mod's own building is left alone. */
const HOMES = ['house', 'big_house', 'building']
export const homesOf = village => (village?.buildings ?? []).filter(b => HOMES.includes(b.type)).sort((a, b) => HOMES.indexOf(a.type) - HOMES.indexOf(b.type))

/**
 * Up to `count` places for beds inside one building: [{ pos, facing }], pos is the foot and facing leads to the head.
 * The head goes against a wall. Doors, chests, tables and every spot that could be walked to stay within reach.
 */
export function bedSpots(blocks, { min, max }, count) {
  const { added, name, chestFacing, up, next, floor, walkable, cells } = roomOf(blocks)
  const inside = p => p.every((v, i) => v >= min[i] && v <= max[i])
  const roofed = p => {
    for (let y = p[1] + 2; y <= max[1] + 1; y++) if (!AIR.test(name([p[0], y, p[2]]))) return true
    return false
  }
  const clear = p => AIR.test(name(p)) && AIR.test(name(up(p))) && floor(up(p, -1)) && inside(p) && roofed(p)
  const busy = /door$|_gate$|ladder$|stairs$|^(crafting_table|scaffolding|lever|bell|lectern|loom|grindstone|stonecutter)$|furnace$|smoker$|anvil$|_table$|_button$|_pressure_plate$/
  const besideBusy = p => SIDES.some(s => busy.test(name(next(p, s)))) || SIDES.some(s => { const q = next(p, s), f = chestFacing(q); return f && next(q, SIDES.find(([d]) => d === f) ?? ['', 0, 0]).join() === p.join() })
  const spots = [], seen = new Set()
  const rooms = []
  cells((n, p) => {
    if (seen.has(p.join()) || !clear(p)) return
    const room = walkable(p)
    room.forEach(k => seen.add(k))
    rooms.push(room)
  })
  for (let room of rooms.sort((a, b) => b.size - a.size)) {
    const tried = new Set()
    for (const key of [...room]) {
      if (spots.length >= count) return spots
      const q = key.split(',').map(Number) // the head
      if (!room.has(key) || !clear(q) || besideBusy(q)) continue
      for (const s of SIDES) {
        const back = next(q, s), pos = next(q, SIDES.find(([d]) => d === OPPOSITE[s[0]]))
        const foot = pos.join()
        if (tried.has(`${key} ${foot}`) || !room.has(foot) || !clear(pos) || besideBusy(pos) || !floor(back) || NO_BACK.test(name(back))) continue
        tried.add(`${key} ${foot}`)
        added.set(key, 'none').set(foot, 'none')
        const rest = [...room].filter(k => k !== key && k !== foot)
        const now = rest.length ? walkable(rest[0].split(',').map(Number)) : new Set()
        if (rest.length >= 2 && rest.every(k => now.has(k)) && SIDES.some(d => now.has(next(pos, d).join()))) {
          spots.push({ pos, facing: s[0] })
          room = new Set(rest)
          break
        }
        added.delete(key)
        added.delete(foot)
      }
    }
  }
  return spots
}

// ---- gifts ----
export const ENOUGH_HEARTS = 50 // from here on more gifts change little: about 86 of 100 say yes
const PRECIOUS = /gold|diamond|emerald|netherite|iron|enchant|totem|_bed$|_wool$|cake$|bouquet|_ring$|lantern|bookshelf|glow|sea_|armor_stand|frame|painting|honey/
const KEEP_FOOD = 8

/** What she may give away from her own bag without asking: common food, crops and flowers. What she lives on stays. */
export function plainGifts(inv) {
  const out = {}
  for (const [id, n] of Object.entries(inv ?? {})) {
    if (!['food', 'farm', 'deco'].includes(kindOf(id)) || PRECIOUS.test(id) || stackOf(id) === 1) continue
    const left = n - (kindOf(id) === 'food' ? KEEP_FOOD : 0)
    if (left > 0) out[id] = left
  }
  return out
}
