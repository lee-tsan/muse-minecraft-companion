// A pretend body that speaks bridge-mod/PROTOCOL.md v1 over real HTTP and SSE, with a tiny world behind it.
// It can also misbehave on purpose: lose answers, cut the event stream, or restart.
import http from 'node:http'
import { SMELT, recipeOf, countOf, idsOf } from '../orchestrator/items.js'
import { slotsOf, stackOf } from '../orchestrator/storage.js'

const err = (code, action = 'abort', evidence) => ({ code, action, retryable: action === 'retry', msg: code, evidence })
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const DROPS = { stone: 'cobblestone', iron_ore: 'raw_iron', deepslate_iron_ore: 'raw_iron', coal_ore: 'coal', deepslate_coal_ore: 'coal', diamond_ore: 'diamond' }

export class FakeBody {
  /** Tunnels and clearing: built blocks need a yes first, and some blocks do not give. */
  static dig(w, a, n) {
    if (w.built && !a.confirmed) return { err: err('NEEDS_CONFIRMATION', 'ask_player', { built: w.built, containers: [[3, 64, 4]] }) }
    if (w.hard) return { err: err('BLOCKED', 'ask_player', { stuckOn: ['3, 60, 4 obsidian'] }) }
    if (n < 2) return undefined
    return { evidence: { from: a.from ?? [0, 64, 0], to: a.to ?? [0, 65, 16], removed: 32, left: 0, gained: { cobblestone: 30, dirt: 2 } } }
  }

  constructor({ token = 'fake-body-token-123456', stepMs = 5, unsupported = [], autoWorld = true, protocol = 1 } = {}) {
    Object.assign(this, { token, stepMs, protocol, unsupported: new Set(unsupported) })
    this.inWorld = autoWorld
    this.world = { pos: [0, 64, 0], dim: 'overworld', hp: 20, food: 20, air: 20, day: true, inv: {}, chests: {}, furnace: {}, players: { Player1: [5, 64, 5] }, sleeping: false }
    this.actions = new Map()
    this.current = null
    this.said = []
    this.sayIds = new Set()
    this.reflexCfg = { engageRange: 10, creeperRange: 8 }
    this.reflex = null
    this.requests = []
    this.started = [] // every action that really ran, in order
    this.failNext = [] // [{cmd, err}]
    this.failAfter = [] // the same, but the work has been done
    this.loseAnswers = 0 // handle this many POSTs but cut the connection instead of answering
    this.#newBoot()
  }

  #newBoot() {
    this.boot = `b${Math.random().toString(36).slice(2, 8)}`
    this.seq = 0
    this.recent = []
    this.streams ??= new Set()
  }

  async listen() {
    this.server = http.createServer((req, res) => this.#handle(req, res))
    await new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve))
    this.port = this.server.address().port
    return this
  }

  async close() {
    this.cutStreams()
    if (this.current) clearTimeout(this.current.timer)
    this.server.closeAllConnections()
    await new Promise(resolve => this.server.close(resolve))
  }

  // ---- things that happen in the world ----
  chat(sender, text, speaker) {
    const pos = seen(this.world, sender) ? this.world.players[sender] : undefined
    const auto = pos ? { pos, dist: distance(pos, this.world.pos), held: null, lookBlock: null, nearContainers: [] } : null
    this.publish('chat', { sender, text, addressed: text.includes('多慧'), speaker: speaker === undefined ? auto : speaker && { ...auto, ...speaker } }, 'high')
  }

  /** `half` is the other half of a large chest. It is always reported as `pos`. */
  addChest(pos, items, { name = 'chest', size = 1728, half, slots } = {}) {
    this.world.chests[pos.join()] = { pos, name, items: { ...items }, size, slots }
    if (half) this.world.chests[half.join()] = this.world.chests[pos.join()]
  }

  danger(kind, phase, detail = null) {
    const a = this.current
    this.reflex = phase === 'start' ? kind : null
    if (a) {
      a.status = phase === 'start' ? 'paused' : 'running'
      if (phase === 'start') clearTimeout(a.timer)
      else this.#step(a)
    }
    this.publish('danger', { kind, phase, hp: this.world.hp, air: this.world.air, pos: this.world.pos, pausedActionId: a?.actionId ?? null, detail }, 'high')
  }

  die() {
    if (this.current) this.#finish(this.current, err('NOT_IN_WORLD', 'retry'))
    this.world.inv = {}
    this.publish('system', { event: 'death' })
    this.publish('system', { event: 'respawn' })
  }

  /** Another player died where she saw it; the things fall out there. */
  playerDeath(player, pos, items = { diamond_sword: 1, iron_ingot: 12 }, dim = 'overworld') {
    this.world.ground = { pos, items }
    this.publish('system', { event: 'player_death', player, pos, dim: `minecraft:${dim}` })
  }

  /** A reflex used a totem or a potion. */
  remedy(used, hp = 6) {
    this.publish('system', { event: 'remedy', used, hp })
  }

  leave(reason = 'kicked') {
    this.inWorld = false
    if (this.current) this.#finish(this.current, err('NOT_IN_WORLD', 'retry'))
    this.publish('system', { event: 'left', reason })
  }

  join() {
    this.inWorld = true
    this.publish('system', { event: 'joined' })
  }

  /** The game was closed and opened again: new boot, no memory of earlier actions. */
  restart() {
    if (this.current) clearTimeout(this.current.timer)
    this.current = null
    this.actions.clear()
    this.#newBoot()
    this.cutStreams()
  }

  cutStreams() {
    for (const s of this.streams) s.destroy()
    this.streams.clear()
  }

  publish(type, data, sev = 'low') {
    const e = { id: `${this.boot}.${++this.seq}`, seq: this.seq, type, text: JSON.stringify({ seq: this.seq, ts: Date.now(), type, sev, data }) }
    this.recent.push(e)
    if (this.recent.length > 512) this.recent.shift()
    for (const s of this.streams) this.#send(s, e)
  }

  #send(res, e) {
    res.write(`id: ${e.id}\nevent: ${e.type}\ndata: ${e.text}\n\n`)
  }

  // ---- HTTP ----
  #handle(req, res) {
    const reply = (status, body) => {
      if (req.method === 'POST' && this.loseAnswers > 0) {
        this.loseAnswers--
        res.destroy()
        return
      }
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    const refuse = (status, code, action, evidence) => reply(status, { ok: false, err: err(code, action, evidence) })
    if (req.headers.authorization !== `Bearer ${this.token}`) return refuse(401, 'UNAUTHORIZED')
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      const p = new URL(req.url, 'http://x').pathname.split('/').slice(1)
      this.requests.push({ method: req.method, path: req.url, body })
      if (p[0] === 'events') return this.#stream(req, res)
      if (p[0] === 'state') return reply(200, this.state())
      if (p[0] === 'villagers') return reply(200, { ok: true, mca: true, villagers: this.world.villagers ?? [] })
      if (p[0] === 'entities') return reply(200, { ok: true, entities: this.world.mobs ?? [] })
      if (p[0] === 'village' && this.world.village) return reply(200, { ok: true, village: this.world.village })
      if (p[0] === 'blocks' || p[0] === 'surface') {
        const q = new URL(req.url, 'http://x').searchParams, [lo, hi] = ['from', 'to'].map(k => q.get(k).split(',').map(Number))
        const size = hi.map((v, i) => v - lo[i] + 1), palette = [], of = name => (palette.includes(name) ? palette.indexOf(name) : palette.push(name) - 1)
        const at = pos => this.world.blocks?.(pos) ?? 'unloaded'
        if (p[0] === 'blocks') {
          const [w, h, l] = size
          const data = Array.from({ length: w * h * l }, (_, i) => of(at([lo[0] + i % w, lo[1] + Math.floor(i / (w * l)), lo[2] + Math.floor(i / w) % l])))
          return reply(200, { ok: true, from: lo, size, order: 'yzx', palette, data })
        }
        const top = Array.from({ length: size[0] * size[1] }, (_, i) => {
          const pos = [lo[0] + i % size[0], 70, lo[1] + Math.floor(i / size[0])]
          while (at(pos) === 'air') pos[1]--
          return pos
        })
        const names = top.map(pos => of(at(pos)))
        return reply(200, { ok: true, from: lo, size, order: 'zx', palette, top: top.map(t => t[1]), topBlock: names, ground: top.map(t => t[1]), groundBlock: names })
      }
      if (p[0] === 'block') {
        const pos = new URL(req.url, 'http://x').searchParams.get('pos').split(',').map(Number)
        const name = this.world.blocks?.(pos)
        return name ? reply(200, { ok: true, name }) : refuse(404, 'NOT_FOUND')
      }
      if (p[0] === 'reflex') {
        if (req.method === 'POST') Object.assign(this.reflexCfg, body)
        return reply(200, { ok: true, cfg: this.reflexCfg })
      }
      if (p[0] === 'say') {
        if (!body.text || body.text.length > 256 || /^[/#]/.test(body.text)) return refuse(400, 'BAD_ARGS')
        if (!this.inWorld) return refuse(503, 'NOT_IN_WORLD', 'retry')
        if (!this.sayIds.has(body.sayId)) this.said.push(body.text)
        this.sayIds.add(body.sayId)
        return reply(200, { ok: true })
      }
      if (p[0] === 'actions' && p.length === 1) return this.#submit(body, reply, refuse)
      if (p[0] === 'actions') {
        const a = p[1] === 'current' ? this.current : this.actions.get(p[1])
        if (!a) return refuse(404, 'NOT_FOUND')
        if (p[2] === 'cancel' && ['running', 'paused'].includes(a.status)) this.#finish(a, err('CANCELLED', 'abort', a.cmd === 'build_schematic' ? { progress: { total: 9, wrong: 1, byHand: 0, where: [{ pos: [11, 65, 11], want: 'oak_stairs[facing=east]', there: 'air' }] } } : undefined), 'cancelled')
        return reply(200, { ok: true, actionId: a.actionId, cmd: a.cmd, status: a.status, pausedBy: null, result: a.result ?? null })
      }
      refuse(404, 'NOT_FOUND')
    })
  }

  #stream(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(`event: system\ndata: ${JSON.stringify({ seq: 0, ts: Date.now(), type: 'system', sev: 'low', data: { event: 'hello', boot: this.boot, protocol: this.protocol } })}\n\n`)
    const last = req.headers['last-event-id']
    if (last) {
      const [boot, seq] = last.split('.')
      this.recent.filter(e => boot !== this.boot || e.seq > Number(seq)).forEach(e => this.#send(res, e))
    }
    this.streams.add(res)
    res.on('close', () => this.streams.delete(res))
    res.on('error', () => {})
  }

  state() {
    if (!this.inWorld) return { ok: true, inWorld: false }
    const { pos, dim, hp, food, air, day, inv, sleeping } = this.world
    const a = this.current
    return { ok: true, inWorld: this.inWorld, pos, dim, hp, food, air, day, inv: { ...inv }, sleeping, held: null, armor: [], inWater: false, threats: [], action: a?.actionId ?? null, reflex: this.reflex }
  }

  // ---- actions ----
  #submit({ actionId, cmd, args = {}, preempt }, reply, refuse) {
    const old = this.actions.get(actionId)
    if (old) return reply(200, { ok: true, actionId, status: old.status, duplicate: true })
    if (!this.inWorld) return refuse(503, 'NOT_IN_WORLD', 'retry')
    if (this.unsupported.has(cmd) || !WORK[cmd]) return refuse(400, 'UNKNOWN_CMD')
    if (this.current && !preempt) return refuse(409, 'BUSY', 'retry', { actionId: this.current.actionId })
    const no = REFUSE[cmd]?.(this.world, args) // what cannot work is refused at once, without an event
    if (no) return reply(400, { ok: false, err: no.err })
    if (this.current) {
      this.#finish(this.current, err('NAV_GOAL_PREEMPTED'))
    }
    const a = { actionId, cmd, args, status: 'running', before: { ...this.world.inv }, startedAt: Date.now(), n: 0 }
    this.actions.set(actionId, a)
    this.current = a
    this.started.push({ cmd, args })
    reply(200, { ok: true, actionId, status: 'running' })
    this.#step(a)
  }

  #step(a) {
    clearTimeout(a.timer)
    a.timer = setTimeout(() => {
      const i = this.failNext.findIndex(f => f.cmd === a.cmd)
      if (i >= 0) return this.#finish(a, this.failNext.splice(i, 1)[0].err)
      const r = WORK[a.cmd](this.world, a.args, a.n++, this)
      if (r === undefined) return this.#step(a)
      const j = this.failAfter.findIndex(f => f.cmd === a.cmd)
      this.#finish(a, j >= 0 ? this.failAfter.splice(j, 1)[0].err : r.err, undefined, r)
    }, this.stepMs)
  }

  #finish(a, error, status, r = {}) {
    clearTimeout(a.timer)
    a.status = status ?? (error ? 'failed' : 'done')
    if (this.current === a) this.current = null
    const inv = {}
    for (const id of new Set([...Object.keys(a.before), ...Object.keys(this.world.inv)])) {
      const d = (this.world.inv[id] ?? 0) - (a.before[id] ?? 0)
      if (d) inv[id] = d
    }
    const common = { actionId: a.actionId, cmd: a.cmd, sec: (Date.now() - a.startedAt) / 1000, delta: { inv, pos: this.world.pos } }
    a.result = error ? { ...common, err: error } : { ...common, verified: r.verified ?? true, evidence: r.evidence ?? {} }
    this.publish(error ? 'action_fail' : 'action_done', a.result)
  }
}

// ---- what each command does. Returns undefined while it is still busy ----
const add = (bag, id, n) => {
  bag[id] = (bag[id] ?? 0) + n
  if (!bag[id]) delete bag[id]
}
const view = c => ({ pos: c.pos, name: c.name, items: { ...c.items }, full: countAll(c.items) >= c.size })
/** How many more of this go into so many slots */
const fits = (bag, id, slots) => {
  const rest = (bag[id] ?? 0) % stackOf(id)
  return Math.max(0, (slots - slotsOf(bag)) * stackOf(id) + (rest ? stackOf(id) - rest : 0))
}
const countAll = items => Object.values(items).reduce((a, b) => a + b, 0)
const missing = (item, count) => ({ err: err('MISSING_MATERIAL', 'prereq', { need: [{ item, count }] }) })

const seen = (w, name) => w.players[name] && (!w.sight || Math.hypot(...w.players[name].map((v, i) => v - w.pos[i])) <= w.sight)
const noPlayer = (w, a) => (seen(w, a.player) ? undefined : { err: err('PLAYER_OUT_OF_RANGE', 'ask_player') })

const REFUSE = {
  come: noPlayer,
  follow: noPlayer,
  give_item: (w, a) => noPlayer(w, a) ?? ((w.inv[a.item] ?? 0) < (a.count ?? 1) ? missing(a.item, a.count ?? 1) : undefined),
  craft(w, a) {
    const { makes, needs } = recipeOf(a.item)
    const times = Math.ceil((a.count ?? 1) / makes)
    for (const [id, k] of Object.entries(needs)) if (countOf(w.inv, id) < k * times) return missing(id, k * times)
    const big = Object.values(needs).reduce((x, y) => x + y, 0) > 4
    if (big && !w.table && !w.inv.crafting_table && countOf(w.inv, 'planks') < 4) return missing('crafting_table', 1)
  },
  smelt: (w, a) => ((w.inv[a.item] ?? 0) + (w.furnace[a.item] ?? 0) < (a.count ?? 1) ? missing(a.item, a.count ?? 1) : undefined),
  sleep: w => (w.day ? { err: err('NOT_NIGHT', 'ask_player') } : undefined),
}

const guest = (w, who) => w.villagers?.find(v => v.profession === 'adventurer' && (v.id === who || v.name === who))
/** world.stayAnswer: what an adventurer says, 'success' unless told otherwise */
function stay(w) {
  const how = w.village && w.village.population >= w.village.maxPopulation ? 'no_space' : w.stayAnswer ?? 'success'
  if (how === 'success') w.talking.profession = 'none'
  return { evidence: { villager: { ...w.talking }, dialogue: { question: `stay.${how}`, answers: [] } } }
}

const WORK = {
  goto(w, a, n) {
    // world.noPortal: the evidence of NO_PORTAL, until a portal is built
    if (a.dim && a.dim !== w.dim && w.noPortal) return { err: err('NO_PORTAL', 'ask_player', { dim: w.dim, to: a.dim, ...w.noPortal }) }
    if (n < 3) return undefined
    if (a.dim && a.dim !== w.dim) {
      const from = w.dim
      w.dim = a.dim
      w.pos = a.pos ?? [8, 70, 8]
      return { evidence: { dist: 0, dim: a.dim, through: [from, a.dim] } }
    }
    w.pos = a.pos
    if (w.dropped) add(w.inv, w.dropped, 1)
    w.dropped = null
    return { evidence: { dist: 0 } }
  },
  fly(w, a, n) {
    const rockets = w.inv.firework_rocket ?? 0
    if (!w.inv.elytra || rockets < 2) return { err: err('MISSING_MATERIAL', 'prereq', { need: [...(w.inv.elytra ? [] : [{ item: 'elytra', count: 1 }]), ...(rockets < 2 ? [{ item: 'firework_rocket', count: 2 - rockets }] : [])] }) }
    if (w.roofed) return { err: err('BLOCKED', 'ask_player', { above: 5 }) }
    if (n < 3) return undefined
    w.pos = a.pos
    w.inv.firework_rocket = rockets - 1
    return { evidence: { dist: 1, flight: { rockets: 1, sec: 12, lowestHp: 20, chest: null } } }
  },
  build_portal(w, a, n) {
    if (!a.confirmed) return { err: err('NEEDS_CONFIRMATION', 'ask_player') }
    if (n < 3) return undefined
    w.noPortal = null
    w.portals = [...(w.portals ?? []), w.pos]
    return { evidence: { pos: w.pos, axis: 'x' } }
  },
  come(w, a, n) {
    const p = w.players[a.player]
    if (n < 3) return undefined
    w.pos = p
    return { evidence: { dist: 1 } }
  },
  follow(w, a) {
    if (w.endExit) return { err: err('PLAYER_OUT_OF_RANGE', 'ask_player', { afterEndExit: true, dim: w.dim ?? 'overworld', pos: [0, 64, 0] }) }
    return w.players[a.player] ? undefined : { err: err('PLAYER_OUT_OF_RANGE', 'ask_player') }
  },
  tunnel(w, a, n) {
    if (w.unloaded) return { err: err('BAD_ARGS', 'abort', {}) }
    return FakeBody.dig(w, a, n)
  },
  clear_area(w, a, n) {
    if (a.from.reduce((v, x, i) => v * (Math.abs(a.to[i] - x) + 1), 1) > 16384) return { err: err('BAD_ARGS', 'abort', { max: 16384 }) }
    return FakeBody.dig(w, a, n)
  },
  // world.animals: { cow: 4 }, world.wool, world.water, world.ground: { pos, items }, world.structures: [{ find, pos }]
  breed(w, a) {
    const animal = a.animal.replace(/^minecraft:/, '')
    if ((w.animals?.[animal] ?? 0) < 2) return { err: err('NO_TARGET', 'ask_player', { animal }) }
    const food = { cow: 'wheat', sheep: 'wheat', pig: 'carrot', chicken: 'wheat_seeds' }[animal] ?? 'wheat'
    const need = 2 * (a.pairs ?? 1)
    if ((w.inv[food] ?? 0) < 1) return { err: err('MISSING_MATERIAL', 'prereq', { animal }) }
    const fed = Math.min(need, w.inv[food], w.animals[animal])
    add(w.inv, food, -fed)
    w.animals[animal] += Math.floor(fed / 2)
    return { evidence: { animal, fed, babies: Math.floor(fed / 2), gained: {}, skipped: [] } }
  },
  shear(w, a) {
    if (!w.inv.shears) return { err: err('MISSING_TOOL', 'prereq', { tool: 'shears' }) }
    if (!w.wool) return { err: err('NO_TARGET', 'ask_player') }
    const sheared = Math.min(w.wool, a.count ?? 64)
    w.wool -= sheared
    add(w.inv, 'white_wool', sheared * 2)
    return { evidence: { animal: 'sheep', sheared, gained: { white_wool: sheared * 2 } } }
  },
  milk(w, a) {
    const count = a.count ?? 1
    if (!w.animals?.cow && !w.animals?.goat) return { err: err('NO_TARGET', 'ask_player') }
    if ((w.inv.bucket ?? 0) < count) return { err: err('MISSING_MATERIAL', 'prereq', { need: [{ item: 'bucket', count: count - (w.inv.bucket ?? 0) }] }) }
    add(w.inv, 'bucket', -count)
    add(w.inv, 'milk_bucket', count)
    return { evidence: { animal: a.animal ?? 'cow', milked: count, gained: { milk_bucket: count } } }
  },
  fish(w, a, n) {
    if (!w.inv.fishing_rod) return { err: err('MISSING_TOOL', 'prereq', { tool: 'fishing_rod' }) }
    if (!w.water) return { err: err('NO_TARGET', 'ask_player') }
    if (w.water === 'shore') return { err: err('BLOCKED', 'ask_player') }
    if (n < 2) return undefined
    const count = a.count ?? 1
    add(w.inv, 'cod', count)
    return { evidence: { caught: { cod: count }, casts: count + 1, water: [3, 62, 3] } }
  },
  stand_guard(w, a, n) {
    if (!a.sec) return undefined // until it is cancelled
    if (n < 3) return undefined
    return { evidence: { pos: a.pos ?? w.pos, killed: 2, weapons: ['melee'] } }
  },
  pickup(w, a) {
    const g = w.ground
    if (!g || (a.pos && distance(a.pos, g.pos) > (a.range ?? 8))) return { err: err('NO_TARGET', 'ask_player', {}) }
    for (const [k, x] of Object.entries(g.items)) add(w.inv, k, x)
    w.ground = null
    return { evidence: { pos: g.pos, gained: g.items, left: 0 } }
  },
  explore(w, a, n) {
    const far = (w.structures ?? []).filter(s => s.find === a.find && !(a.exclude ?? []).some(p => distance(p, s.pos) < 96))
    if (n < 2) return undefined
    if (!far.length) return { err: err('NO_TARGET', 'ask_player', { find: a.find, waypoints: 12, farthest: a.radius ?? 256, skipped: 0 }) }
    w.pos = far[0].pos
    return { evidence: { found: a.find, pos: far[0].pos, distance: 10, fromStart: 180, signs: { bell: 1 }, waypoints: 5 } }
  },
  // world.young: how many crops bone meal would grow; world.table, world.xp, world.enchanted: [item]
  bone_meal(w, a) {
    if (!w.inv.bone_meal) return { err: err('MISSING_MATERIAL', 'prereq', { need: [{ item: 'bone_meal', count: 1 }] }) }
    if (!w.young) return { err: err('NO_TARGET', 'ask_player') }
    const used = Math.min(w.inv.bone_meal, a.count ?? 64, w.young * 2)
    add(w.inv, 'bone_meal', -used)
    const grown = Math.floor(used / 2)
    w.young -= grown
    w.lastMeal = a
    return { evidence: { used, grown, left: w.inv.bone_meal ?? 0, notGrown: [] } }
  },
  enchant(w, a) {
    if (!w.inv[a.item]) return { err: err('MISSING_MATERIAL', 'prereq', { need: [{ item: a.item, count: 1 }] }) }
    if ((w.enchanted ?? []).includes(a.item)) return { err: err('BAD_ARGS', 'abort', {}) }
    if (!w.inv.lapis_lazuli) return { err: err('MISSING_MATERIAL', 'prereq', { need: [{ item: 'lapis_lazuli', count: a.option ?? 1 }] }) }
    if (!w.enchantingTable) return { err: err('MISSING_MATERIAL', 'prereq', { need: [{ item: 'enchanting_table', count: 1 }] }) }
    const option = a.option ?? Math.min(3, w.xp ?? 0, w.inv.lapis_lazuli)
    const need = [5, 17, 30][option - 1]
    if ((w.xp ?? 0) < need) return { err: err('NOT_ENOUGH_XP', 'prereq', { levels: w.xp ?? 0, need, option }) }
    add(w.inv, 'lapis_lazuli', -option)
    w.xp -= option
    w.enchanted = [...(w.enchanted ?? []), a.item]
    return { evidence: { item: a.item, enchantments: { efficiency: option, unbreaking: 1 }, cost: need, levelsLeft: w.xp, offers: [5, 17, 30], table: [3, 64, 3] } }
  },
  sort_chests(w) {
    if ((w.containers ?? 0) < 2) return { err: err('NO_CHEST', 'ask_player') }
    return { evidence: { chests: w.containers, moved: { cobblestone: 64, oak_log: 12 }, skipped: [] } }
  },
  attack(w, a, n) {
    if (w.villagers?.some(v => v.id === a.target) && !a.confirmed) return { err: err('TARGET_REFUSED', 'ask_player', { reason: 'villager' }) }
    const i = (w.mobs ?? []).findIndex(m => (a.target ? m.type === a.target || m.uuid === a.target : m.looked))
    if (i < 0) return { err: err('NO_TARGET', 'ask_player', { nearby: [] }) }
    if (n < 3) return undefined
    const [m] = w.mobs.splice(i, 1)
    for (const [k, x] of Object.entries(m.drops ?? {})) add(w.inv, k, x)
    return { evidence: { type: m.type, killed: 1, gained: m.drops ?? {}, onGround: [], weapons: [a.weapon ?? 'melee'] } }
  },
  harvest(w, a) {
    const ripe = (w.crops ?? []).filter(c => !a.crop || c.crop === a.crop)
    const young = ripe.filter(c => !c.ripe).length
    const done = ripe.filter(c => c.ripe)
    if (!done.length) return { err: err('NO_TARGET', 'ask_player', { young, nearest: ripe[0]?.pos ?? null }) }
    const harvested = {}
    for (const c of done) {
      harvested[c.crop] = (harvested[c.crop] ?? 0) + 1
      add(w.inv, c.crop === 'wheat' ? 'wheat' : c.crop, 1)
      if (a.replant === false) w.crops.splice(w.crops.indexOf(c), 1)
      else c.ripe = false
    }
    return { evidence: { harvested, gained: { ...harvested }, replanted: a.replant === false ? 0 : done.length, young, notReplanted: [] } }
  },
  gather(w, a, n) {
    if (n >= a.count) return { evidence: { gained: a.count, ...(/log/.test(a.blocks[0]) && a.replant !== false && { replanted: 1, notReplanted: [] }) } }
    add(w.inv, a.item ?? DROPS[a.blocks[0]] ?? a.blocks[0], 1)
    return undefined
  },
  build_schematic(w) {
    const stuck = w.stuckAt && w.stuckAt.join() === w.pos.join()
    return w.stuckForever || stuck ? undefined : {}
  },
  villager_answer: (w, a) => (a.answer === 'stay' ? stay(w) : a.answer === 'confirm' && !a.confirmed ? { err: err('NEEDS_CONFIRMATION', 'ask_player') } : { evidence: { villager: { id: 'u1', name: 'Torben' }, dialogue: w.nextQuestion && { question: w.nextQuestion, answers: [] } } }),
  villager_talk: (w, a) => (guest(w, a.villager) ? { evidence: { villager: { ...(w.talking = guest(w, a.villager)) }, dialogue: { question: 'main', answers: [{ id: 'chat', text: '聊天' }, { id: 'stay', text: '請對方留下' }] } } } : { evidence: { villager: { id: 'u1', name: 'Torben' }, dialogue: { question: 'main', answers: [{ id: 'chat', text: '聊天' }] } } }),
  villager_command: (w, a) => (a.command === 'execute' && !a.confirmed ? { err: err('NEEDS_CONFIRMATION', 'ask_player') } : { evidence: { command: a.command, checked: true } }),
  villager_gift(w, a) {
    if (/ring/.test(a.item) && !a.confirmed) return { err: err('NEEDS_CONFIRMATION', 'ask_player') }
    if ((w.inv[a.item] ?? 0) < a.count) return missing(a.item, a.count)
    add(w.inv, a.item, -a.count)
    const v = guest(w, a.villager)
    if (v) v.hearts = (v.hearts ?? 0) + 5
    return { evidence: { given: a.count, heartsDelta: 5, ...(v && { villager: { ...v } }) } }
  },
  dig_block(w, a) {
    w.dropped = 'white_bed'
    return { evidence: { block: 'white_bed', pos: a.pos, gained: {}, onGround: [{ item: 'white_bed', count: 1, pos: [a.pos[0] + 1, a.pos[1], a.pos[2]] }] } }
  },
  register_building: w => (w.building ? { evidence: { result: 'success', already: false, building: w.building } } : { err: err('BUILDING_REFUSED', 'ask_player', { result: 'no_door' }) }),
  place_block(w, a) {
    if (!w.inv[a.item]) return missing(a.item, 1)
    add(w.inv, a.item, -1)
    ;(w.placed ??= []).push(a)
    return { evidence: { block: a.item, pos: a.pos } }
  },
  take(w, a, n) {
    const c = w.chests[a.pos.join()]
    if (!c) return { err: err('NO_CHEST', 'ask_player') }
    if (n < 2) return undefined
    const wanted = a.count ?? Infinity
    let left = wanted
    let full = false
    for (const id of a.items) {
      const want = Math.min(left, c.items[id] ?? 0)
      const k = Math.min(want, w.bagSlots ? fits(w.inv, id, w.bagSlots) : Infinity) // world.bagSlots: the size of her bag
      full ||= k < want
      if (!k) continue
      add(c.items, id, -k)
      add(w.inv, id, k)
      left -= k
    }
    w.pos = c.pos
    if (full) return { err: err('INV_FULL', 'prereq', { container: view(c) }) }
    if (left === wanted) return { err: err('MISSING_MATERIAL', 'prereq', { need: [{ item: a.items[0], count: a.count ?? 1 }], container: view(c) }) }
    return { evidence: { gained: a.items.reduce((n, id) => n + (w.inv[id] ?? 0), 0), container: view(c) } }
  },
  store(w, a, n) {
    const c = w.chests[a.pos.join()]
    if (!c) return { err: err('NO_CHEST', 'ask_player') }
    if (n < 2) return undefined
    let left = Math.min(a.count, c.size - countAll(c.items)), full = false
    const room = left
    for (const id of a.items) {
      const want = Math.min(left, w.inv[id] ?? 0)
      const k = Math.min(want, c.slots ? fits(c.items, id, c.slots) : Infinity)
      full ||= k < want
      if (!k) continue
      add(w.inv, id, -k)
      add(c.items, id, k)
      left -= k
    }
    w.pos = c.pos
    return room < a.count || full ? { err: err('CHEST_FULL', 'ask_player', { container: view(c) }) } : { evidence: { stored: room - left, container: view(c) } }
  },
  give_item(w, a) {
    add(w.inv, a.item, -a.count)
    return { evidence: { given: a.count, pickedUp: !w.hands } }
  },
  craft(w, a) {
    const { makes, needs } = recipeOf(a.item)
    const times = Math.ceil(a.count / makes)
    if (Object.values(needs).reduce((x, y) => x + y, 0) > 4 && !w.table) {
      if (w.inv.crafting_table) add(w.inv, 'crafting_table', -1)
      else for (let i = 0; i < 4; i++) add(w.inv, idsOf('planks').find(id => w.inv[id]), -1)
      w.table = true
    }
    for (const [group, k] of Object.entries(needs)) {
      let left = k * times
      for (const id of idsOf(group)) {
        const used = Math.min(left, w.inv[id] ?? 0)
        if (used) add(w.inv, id, -used)
        left -= used
      }
    }
    add(w.inv, a.item, makes * times)
    return { evidence: { gained: makes * times } }
  },
  smelt(w, a, n) {
    if (n === 0) { // everything goes in at once, and stays there when she is called away
      const put = Math.max(0, a.count - (w.furnace[a.item] ?? 0))
      add(w.furnace, a.item, put)
      add(w.inv, a.item, -put)
    }
    if (n >= a.count) return { evidence: { item: SMELT[a.item], gained: a.count } }
    add(w.furnace, a.item, -1)
    add(w.inv, SMELT[a.item], 1)
    return undefined
  },
  sleep(w) {
    w.sleeping = true
    return {}
  },
  eat: () => ({}),
  equip: () => ({}),
}
