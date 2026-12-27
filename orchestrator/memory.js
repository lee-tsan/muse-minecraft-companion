// External memory as plain JSON files in data/<botId>/. Models come and go, these files stay.
//   working     the last 8 lines of chat and 3 task results (RAM only)
//   world.json  waypoints, chest contents, unfinished plans. One world at a time, others are parked next to it
//   memory.json facts, with a version number so that a slow cleanup by L2 cannot overwrite newer facts
//   digest.json chat lines that the next cleanup may turn into facts
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { countOf, findItems } from './items.js'
import { newId } from './tracer.js'

const CHEST_TTL_MS = 7 * 24 * 3600 * 1000
const MAX_WAYPOINTS = 30
const MAX_AREAS = 20
const MAX_DIGEST = 60
const MAX_CHESTS = 200

export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const key = pos => pos.join(',')

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback
  try {
    return { ...fallback, ...JSON.parse(readFileSync(file, 'utf8')) }
  } catch (e) {
    renameSync(file, `${file}.corrupt-${Date.now()}`)
    console.error(`${path.basename(file)} was unreadable and has been set aside:`, e.message)
    return fallback
  }
}

function writeJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2))
  renameSync(`${file}.tmp`, file)
}

export class Memory {
  #dirty = new Set()
  #timer = null
  chat = []
  results = []

  constructor({ dir, botId, worldId, bodyPack, max = 100, now = Date.now }) {
    Object.assign(this, { dir, max, now })
    const id = { botId, worldId, bodyPack }
    const empty = { ...id, waypoints: {}, chests: {}, lastSeen: {}, protected: [], designs: {}, activePlan: null, suspendedPlan: null, orders: [] }
    const parked = w => path.join(dir, `world.${w.worldId}.${w.bodyPack}.json`.replace(/[^\w.-]/g, '_'))
    let world = readJson(this.#file('world'), empty)
    if (world.worldId !== worldId || world.bodyPack !== bodyPack) {
      writeJson(parked(world), world)
      world = { ...readJson(parked(id), empty), ...id }
      writeJson(this.#file('world'), world)
    }
    this.world = world
    this.facts = readJson(this.#file('memory'), { version: 0, entries: [] })
    this.digest = readJson(this.#file('digest'), { lines: [], compactedAt: 0 })
  }

  #file(name) {
    return path.join(this.dir, `${name}.json`)
  }

  save(name) {
    this.#dirty.add(name)
    this.#timer ??= setTimeout(() => this.flush(), 200)
  }

  flush() {
    clearTimeout(this.#timer)
    this.#timer = null
    const data = { world: this.world, memory: this.facts, digest: this.digest }
    for (const name of this.#dirty) writeJson(this.#file(name), data[name])
    this.#dirty.clear()
  }

  // ---- working memory ----
  addChat(who, text) {
    this.chat.push({ who, text })
    if (this.chat.length > 8) this.chat.shift()
    this.digest.lines.push({ ts: this.now(), who, text })
    if (this.digest.lines.length > MAX_DIGEST) this.digest.lines.shift()
    this.save('digest')
  }

  addResult(text) {
    this.results.push(text)
    if (this.results.length > 3) this.results.shift()
  }

  // ---- world ----
  setWaypoint(name, pos, dim) {
    if (!this.world.waypoints[name] && Object.keys(this.world.waypoints).length >= MAX_WAYPOINTS) return false
    this.world.waypoints[name] = { pos: pos.map(Math.floor), dim, at: this.now() }
    this.save('world')
    return true
  }

  // ---- buildings drawn by L2 ----
  get designs() {
    return (this.world.designs ??= {})
  }

  saveDesign(file, info) {
    const all = this.designs
    all[file] = { ...info, at: this.now() }
    for (const [k] of Object.entries(all).sort((a, b) => a[1].at - b[1].at).slice(0, -50)) delete all[k]
    this.save('world')
  }

  // ---- protected areas ----
  get protectedAreas() {
    return (this.world.protected ??= [])
  }

  /** from and to are two corners. Returns false when the list is full. The same name replaces the old box. */
  protect(name, from, to, dim) {
    const list = this.protectedAreas.filter(a => a.name !== name)
    if (list.length >= MAX_AREAS) return false
    list.push({ name, min: from.map((v, i) => Math.floor(Math.min(v, to[i]))), max: from.map((v, i) => Math.floor(Math.max(v, to[i]))), ...(dim && { dim }), at: this.now() })
    this.world.protected = list
    this.save('world')
    return true
  }

  unprotect(test) {
    const before = this.protectedAreas.length
    this.world.protected = this.protectedAreas.filter(a => !test(a))
    this.save('world')
    return before - this.world.protected.length
  }

  /** Exact name first, then the only name that contains the other. */
  findWaypoint(name) {
    const all = this.world.waypoints
    if (all[name]) return { name, ...all[name] }
    const near = Object.keys(all).filter(n => name && (n.includes(name) || name.includes(n)))
    return near.length === 1 ? { name: near[0], ...all[near[0]] } : null
  }

  /**
   * `asked` is where she clicked. A large chest always reports the position of the same half, so the other half is
   * noted as `half`. Otherwise its contents would be counted twice.
   */
  updateChest({ pos, name = 'chest', items = {}, full = false }, asked = pos) {
    const all0 = this.world.chests
    const other = key(asked) === key(pos) ? all0[key(pos)]?.half : asked
    for (const c of Object.values(all0)) if (c.half && key(c.half) === key(pos)) delete c.half // it was split up
    if (other) delete all0[key(other)]
    all0[key(pos)] = { pos, name, items, full, at: this.now(), ...(other && { half: other }) }
    const all = Object.entries(this.world.chests)
    if (all.length > MAX_CHESTS) delete this.world.chests[all.sort((a, b) => a[1].at - b[1].at)[0][0]]
    this.save('world')
  }

  forgetChest(pos) {
    delete this.world.chests[key(pos)]
    for (const c of Object.values(this.world.chests)) if (c.half && key(c.half) === key(pos)) delete c.half
    this.save('world')
  }

  /** After sorting, what she knew about these chests is out of date. */
  staleChests(from, range) {
    for (const c of Object.values(this.world.chests)) if (dist(c.pos, from) <= range + 4) c.at = 0
    this.save('world')
  }

  chestAt(pos) {
    const c = this.world.chests[key(pos)] ?? Object.values(this.world.chests).find(x => x.half && key(x.half) === key(pos))
    return c && { ...c, stale: this.now() - c.at > CHEST_TTL_MS }
  }

  /** Known chests, nearest first when a position is given. */
  chests(from) {
    const all = Object.values(this.world.chests).map(c => ({ ...c, stale: this.now() - c.at > CHEST_TTL_MS }))
    return from ? all.sort((a, b) => dist(a.pos, from) - dist(b.pos, from)) : all
  }

  stored(item) {
    return this.chests().reduce((n, c) => n + countOf(c.items, item), 0)
  }

  sawPlayer(name, pos) {
    this.world.lastSeen[name] = { pos, at: this.now() }
    this.save('world')
  }

  setPlan(slot, saved) {
    this.world[slot] = saved
    this.save('world')
  }

  // ---- the store room ----
  /** { min, max, pos, dim }, pos is where the player stood. Null when none was named. */
  get depot() {
    return this.world.depot ?? null
  }

  setDepot(depot) {
    this.world.depot = depot && { ...depot, at: this.now() }
    this.save('world')
  }

  // ---- facts ----
  addFact({ text, key: k, pos, tags = [], pinned = false }) {
    const at = this.now(), v = ++this.facts.version
    const old = this.facts.entries.find(e => (k ? e.key === k : e.text === text))
    if (old) Object.assign(old, { text, pos: pos ?? old.pos, tags, pinned: pinned || old.pinned, updatedAt: at, v })
    else this.facts.entries.push({ id: newId('m'), key: k ?? null, text, pos: pos ?? null, tags, pinned, hits: 0, createdAt: at, updatedAt: at, v })
    this.#evict()
    this.save('memory')
  }

  #evict() {
    const { entries } = this.facts
    while (entries.length > this.max) {
      const loose = entries.filter(e => !e.pinned)
      const worst = (loose.length ? loose : [...entries]).sort((a, b) => a.hits - b.hits || a.updatedAt - b.updatedAt)[0]
      entries.splice(entries.indexOf(worst), 1)
    }
  }

  /** The few facts that fit what is being talked about, or that happened nearby. */
  recall(text, pos, limit = 5) {
    const words = terms(text)
    const scored = this.facts.entries.map(e => {
      let score = [...terms(`${e.text} ${e.tags.join(' ')}`)].filter(w => words.has(w)).length
      if (pos && e.pos && dist(pos, e.pos) <= 32) score += 1
      if (score && e.pinned) score += 1
      return { e, score }
    }).filter(s => s.score > 0).sort((a, b) => b.score - a.score || b.e.updatedAt - a.e.updatedAt).slice(0, limit)
    for (const { e } of scored) e.hits++
    if (scored.length) this.save('memory')
    return scored.map(s => s.e)
  }

  compactJob() {
    return {
      base_version: this.facts.version, max_entries: this.max, recent_chat: this.digest.lines,
      entries: this.facts.entries.map(({ id, key: k, text, tags, pinned, hits, updatedAt }) => ({ id, key: k, text, tags, pinned, hits, updatedAt })),
    }
  }

  /** Applies { base_version, removeIds, upsertEntries }. Anything that changed here after base_version stays as it is. */
  applyCompact({ base_version: base, removeIds = [], upsertEntries = [] }, digestUpTo = this.now()) {
    const done = { removed: 0, upserted: 0, skipped: 0 }
    const touched = e => e.v > base
    const v = this.facts.version + 1
    for (const id of removeIds) {
      const i = this.facts.entries.findIndex(e => e.id === id)
      if (i < 0) continue
      if (touched(this.facts.entries[i]) || this.facts.entries[i].pinned) done.skipped++
      else {
        this.facts.entries.splice(i, 1)
        done.removed++
      }
    }
    for (const u of upsertEntries) {
      const old = this.facts.entries.find(e => (u.id && e.id === u.id) || (u.key && e.key === u.key))
      if (old && touched(old)) {
        done.skipped++
        continue
      }
      const at = this.now()
      if (old) Object.assign(old, { text: u.text, key: u.key ?? old.key, tags: u.tags ?? old.tags, updatedAt: at, v })
      else this.facts.entries.push({ id: newId('m'), key: u.key ?? null, text: u.text, pos: null, tags: u.tags ?? [], pinned: false, hits: 0, createdAt: at, updatedAt: at, v })
      done.upserted++
    }
    this.facts.version = v
    this.#evict()
    this.digest = { lines: this.digest.lines.filter(l => l.ts > digestUpTo), compactedAt: this.now() }
    this.save('memory')
    this.save('digest')
    return done
  }
}

/** Search terms: item words, latin words, and pairs of Chinese characters. */
function terms(text) {
  const out = new Set(findItems(text).map(i => i.item))
  for (const w of text.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? []) out.add(w)
  for (const run of text.match(/[\u4e00-\u9fff]+/g) ?? []) for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2))
  for (const common of ['多慧', '我們', '什麼', '可以', '一下', '這個', '那個', '記得', '記住']) out.delete(common)
  return out
}
