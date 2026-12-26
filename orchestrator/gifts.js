// Gift advice for MCA villagers. What a villager likes comes from MCA's own gift files (data/mca/gifts in its jar);
// how a player stands with each villager, and what each one was given lately, the server tells over RCON.
// Only `data get` is ever sent: nothing in the world is changed from here.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { readZip } from './catalog.js'

const short = id => String(id ?? '').replace(/^minecraft:/, '')
const bare = id => String(id ?? '').replace(/^\w+:/, '').toLowerCase()
const MAX_LOG = 20
// MCA's own easter egg: a netherite hoe is worth 100000 (+33000 hearts in one go). Advice leaves such values out
export const JOKE = 500
// Values from MCA's config/mca.json (the defaults of 7.7.36); hearts per point and how much a repeat is worth
export const TUNING = { satisfactionFactor: 0.33, desaturationFactor: 0.5, desaturationExponent: 0.85, queueLength: 16 }

// Vanilla item tags the gift files use: their contents, by the shape of the id
const FLOWERS = new Set(['dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'wither_rose', 'torchflower', 'sunflower', 'lilac', 'rose_bush', 'peony', 'pitcher_plant', 'pink_petals', 'flowering_azalea', 'flowering_azalea_leaves', 'mangrove_propagule', 'cherry_leaves', 'spore_blossom'])
const VANILLA_TAGS = {
  flowers: id => FLOWERS.has(id),
  logs: id => /_(log|wood|stem|hyphae)$/.test(id),
  crimson_stems: id => /crimson_(stem|hyphae)$/.test(id),
  warped_stems: id => /warped_(stem|hyphae)$/.test(id),
  planks: id => id.endsWith('_planks'),
  wool: id => id.endsWith('_wool'),
  carpets: id => id.endsWith('_carpet') && id !== 'moss_carpet',
  fishes: id => ['cod', 'salmon', 'tropical_fish', 'pufferfish', 'cooked_cod', 'cooked_salmon'].includes(id),
  arrows: id => ['arrow', 'tipped_arrow', 'spectral_arrow'].includes(id),
  creeper_drop_music_discs: id => id.startsWith('music_disc_') && !['music_disc_pigstep', 'music_disc_otherside', 'music_disc_relic', 'music_disc_5'].includes(id),
}

/** Reads MCA's gift files and item tags. jars: files, the first one that has data/mca/gifts is used. */
export function loadGiftTypes(jars) {
  for (const file of jars) {
    let zip
    try {
      zip = readZip(readFileSync(file), n => /^data\/mca\/(gifts\/|tags\/item\/).+\.json$/.test(n))
    } catch {
      continue
    }
    const types = [], tags = {}
    for (const [name, text] of zip) {
      try {
        const j = JSON.parse(text)
        const m = /^data\/mca\/tags\/item\/(.+)\.json$/.exec(name)
        if (m) tags[`mca:${m[1]}`] = (j.values ?? []).map(v => (typeof v === 'string' ? v : v?.id)).filter(Boolean)
        else types.push({ name: path.basename(name, '.json'), items: j.items ?? {}, conditions: j.conditions ?? [], fail: j.thresholds?.fail ?? 0 })
      } catch {
        // a broken file is left out
      }
    }
    if (types.length) return { types, tags }
  }
  return { types: [], tags: {} }
}

export class GiftRules {
  constructor({ types, tags }) {
    Object.assign(this, { types, tags })
  }

  inTag(tag, id, depth = 0) {
    const name = tag.replace(/^#/, '')
    if (this.tags[name]) return depth < 4 && this.tags[name].some(v => (v.startsWith('#') ? this.inTag(v, id, depth + 1) : short(v) === id))
    return name.startsWith('minecraft:') ? Boolean(VANILLA_TAGS[name.slice(10)]?.(id)) : false
  }

  /** The base value of an item in one gift type, or undefined when that type is not about this item. */
  baseIn(type, id) {
    const direct = type.items[`minecraft:${id}`] ?? type.items[id]
    if (direct !== undefined) return direct
    const tag = Object.keys(type.items).find(k => k.startsWith('#') && this.inTag(k, id))
    return tag && type.items[tag]
  }

  /** How a villager ({ profession, personality, age, traits: [] }) takes one item: { score, type } or null when nobody wants it. */
  score(item, v) {
    const id = short(item)
    const hits = []
    for (const type of this.types) {
      const base = this.baseIn(type, id)
      if (base === undefined) continue
      let score = base
      for (const c of type.conditions) {
        const keys = Object.keys(c).filter(k => k !== 'satisfaction_boost')
        if (keys.length && keys.every(k => matches(k, c[k], v))) score += c.satisfaction_boost ?? 0
      }
      hits.push({ score, type: type.name, fail: score <= type.fail })
    }
    if (!hits.length) return null
    // As MCA does: a type that makes the gift fail wins, otherwise the best one
    const fails = hits.filter(h => h.fail)
    return (fails.length ? fails : hits).sort((a, b) => b.score - a.score)[0]
  }

  /** Every item MCA has an opinion about (tags left out) */
  get items() {
    return [...new Set(this.types.flatMap(t => Object.keys(t.items).filter(k => !k.startsWith('#')).map(short)))]
  }
}

function matches(key, want, v) {
  switch (key) {
    case 'profession': return bare(want) === bare(v.profession)
    case 'personality': return bare(want) === bare(v.personality)
    case 'trait': return (v.traits ?? []).map(bare).includes(bare(want))
    case 'age_group': return (bare(want) === 'child') === (v.age && v.age !== 'adult')
    default: return false // conditions this advice does not know never count
  }
}

/** About how many hearts a gift of this score brings when the villager got the same item `times` times lately. */
export function heartsFor(score, times = 0, t = TUNING) {
  const left = Math.max(0, 1 - t.desaturationFactor * times ** t.desaturationExponent)
  return Math.floor(score * t.satisfactionFactor * left)
}

/** "[I; a, b, c, d]" -> the usual UUID text */
export function uuidOf(intArray) {
  const n = /\[I;\s*(-?\d+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\]/.exec(intArray ?? '')
  if (!n) return null
  const hex = n.slice(1).map(x => (Number(x) >>> 0).toString(16).padStart(8, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const value = line => (/has the following entity data: (.*)$/s.exec(line ?? '') ?? [])[1]
const list = text => [...String(text ?? '').matchAll(/"([^"]+)"/g)].map(m => short(m[1]))

/** What was added at the end of a queue that may also have lost items at its front. */
export function added(before = [], after = []) {
  for (let k = 0; k <= before.length; k++) {
    const rest = before.slice(k)
    if (rest.every((x, i) => after[i] === x)) return after.slice(rest.length)
  }
  return after
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NAME_RE = /^\w{1,16}$/

/**
 * Keeps track of gifts and hearts. ask(commands) -> answers (RCON). memory.world.gifts holds, per villager uuid:
 * { name, queue, hearts: { player: n }, log: [{ at, by, item, delta }] }
 */
export class GiftBook {
  constructor({ rules, ask, memory, now = Date.now }) {
    Object.assign(this, { rules, ask, memory, now })
    memory.world.gifts ??= {}
  }

  get ready() {
    return Boolean(this.ask && this.rules?.types.length)
  }

  async #uuid(player) {
    const [a] = await this.ask([`data get entity ${player} UUID`])
    return uuidOf(value(a))
  }

  /**
   * Reads, for the villagers the body sees, the player's hearts and the latest gifts, notes what changed since last time,
   * and returns [{ id, name, profession, personality, age, hearts, home, queue, traits }].
   */
  async read(player, villagers) {
    if (!this.ready || !NAME_RE.test(player ?? '')) return null
    const pu = await this.#uuid(player)
    if (!pu) return null
    const vs = villagers.filter(v => UUID_RE.test(v.id ?? ''))
    const cmds = vs.flatMap(v => [`data get entity ${v.id} Memories."${pu}".hearts`, `data get entity ${v.id} GiftSaturationQueue`, `data get entity ${v.id} HomeVillage`, `data get entity ${v.id} Traits`])
    const answers = cmds.length ? await this.ask(cmds) : []
    const book = this.memory.world.gifts
    const out = vs.map((v, i) => {
      const [h, q, home, traits] = answers.slice(i * 4, i * 4 + 4)
      const row = {
        id: v.id, name: v.name, profession: v.profession, personality: v.personality, age: v.age, mood: v.mood, text: v.text,
        hearts: Number(value(h) ?? 0) || 0, queue: list(value(q)), home: Number(value(home) ?? -1), traits: Object.keys(parseCompound(value(traits))),
      }
      const rec = book[v.id] ??= { name: v.name, queue: null, hearts: {}, log: [] }
      rec.name = v.name
      if (rec.queue) {
        const before = rec.hearts[player]
        const delta = before === undefined ? null : row.hearts - before
        const fresh = added(rec.queue, row.queue)
        // The newest gifts with a change of the player's hearts were most likely the player's own
        for (const [k, item] of fresh.entries()) rec.log.push({ at: this.now(), by: delta ? player : null, item, ...(k === fresh.length - 1 && delta && { delta }) })
        rec.log = rec.log.slice(-MAX_LOG)
      }
      rec.queue = row.queue
      rec.hearts[player] = row.hearts
      return row
    })
    this.memory.save('world')
    return out
  }

  /** The best gifts for one villager out of `have` (item -> count, or null for anything), with the hearts they would bring. */
  best(row, have = null, limit = 3) {
    const items = have ? Object.keys(have).filter(i => have[i] > 0) : this.rules.items
    return items.map(item => {
      const s = this.rules.score(item, row)
      if (!s || s.fail || s.score > JOKE) return null
      const times = row.queue.filter(q => q === item).length
      return { item, hearts: heartsFor(s.score, times), ...(times && { lately: times }), ...(have && { have: have[item] }) }
    }).filter(g => g && g.hearts > 0).sort((a, b) => b.hearts - a.hearts).slice(0, limit)
  }

  /** What a player carries: item -> count, read slot by slot because a whole inventory may not fit in one RCON answer. */
  async inventory(player) {
    if (!this.ask || !NAME_RE.test(player ?? '')) return {}
    const cmds = Array.from({ length: 41 }, (_, i) => [`data get entity ${player} Inventory[${i}].id`, `data get entity ${player} Inventory[${i}].count`]).flat()
    const a = await this.ask(cmds)
    const inv = {}
    for (let i = 0; i < 41; i++) {
      const id = list(value(a[i * 2]))[0]
      if (id) inv[id] = (inv[id] ?? 0) + (Number(value(a[i * 2 + 1])) || 1)
    }
    return inv
  }

  log(id) {
    return this.memory.world.gifts[id]?.log ?? []
  }
}

export const giftQuestion = flat => !/給你|送你|你要/.test(flat) && /送禮建議|禮物建議|(該|要|可以)送(誰|什麼|啥)|送(誰|什麼|啥)(好|比較好|給|禮)|拉好感|好感(度)?(多少|怎樣|如何|怎麼樣|狀況|列表|排行|夠了嗎|夠不夠|有多少)|^(村民|大家|我)?(的)?好感(度)?$|giftadvice|whatshouldigive/.test(flat.replaceAll('甚麼', '什麼'))

/**
 * The village summary and the best few gifts, as one chat line.
 * rows: from read(); bestOf(row) -> [{ item, hearts, have? }]; label(item) -> name.
 */
export function adviceText(rows, bestOf, label) {
  if (!rows.length) return '附近沒看到村民，帶我到村子裡再問一次'
  const homes = {}
  for (const r of rows) if (r.home >= 0) homes[r.home] = (homes[r.home] ?? 0) + 1
  const [home, residents = 0] = Object.entries(homes).sort((a, b) => b[1] - a[1])[0] ?? []
  const village = home === undefined ? rows : rows.filter(r => String(r.home) === home)
  const total = village.reduce((n, r) => n + Math.max(0, r.hearts), 0)
  const head = home === undefined
    ? `附近 ${rows.length} 位村民，你的好感合計 ${total}（負的不算）`
    : `這個村子我看到 ${residents} 位居民（當首都要 15 位），你的好感合計 ${total}／2500（負的不算）`
  const picks = rows.map(r => ({ r, g: bestOf(r) })).filter(p => p.g.length)
    .sort((a, b) => b.g[0].hearts - a.g[0].hearts || a.r.hearts - b.r.hearts).slice(0, 3)
  if (!picks.length) return `${head}。你身上的東西他們都不太想要`
  const tips = picks.map(({ r, g }) => `${r.name}${r.text?.profession ? `（${r.text.profession}）` : ''}現在 ${r.hearts}，送${label(g[0].item)}約 +${g[0].hearts}${g[0].have === undefined ? '（你身上沒有）' : ''}`)
  return `${head}。可以先送：${tips.join('；')}。同一樣東西一直送會越來越沒效，換著送比較好`
}

/** The keys of an SNBT compound such as {color_blind: 1b, tough: 1b} */
function parseCompound(text) {
  const keys = {}
  for (const m of String(text ?? '').matchAll(/["']?([\w:.-]+)["']?\s*:/g)) keys[m[1]] = true
  return keys
}
