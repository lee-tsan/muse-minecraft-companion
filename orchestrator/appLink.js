// For an assistant the player talks to outside the game (Muse through a custom connector): it looks, orders and stops.
// Nothing here waits for a job. Every call is started by the assistant, and orders can be repeated safely.
import path from 'node:path'
import { Catalog, findJars } from './catalog.js'
import { readDesign, writeSchematic } from './design.js'
import { appGuide, appTemplate, snapshot } from './l2Jobs.js'
import { explain } from './errors.js'
import { validatePlan } from './planRunner.js'

const ORDER_LIFETIME_MS = 5 * 60000
const MAX_SCAN = 4096, MAX_LAYERS = 32768, MAX_SURFACE = 4096
const SIGNS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#+=*%&@!$~^:;<>/|'
const LOG_STAGES = new Set(['villager_say', 'chat', 'say', 'answered', 'l1', 'plan_step', 'retry', 'task_end', 'task_failed', 'danger', 'system', 'bridge_disconnected', 'locate_failed', 'l2_result', 'l2_rejected'])
const KEEP_ORDERS = 20
/** What a permission lets her do alone: no single blocks dug out and no buckets or flint */
export const ALONE = ['harvest', 'plant', 'gather', 'come', 'give_item', 'goto', 'take', 'store', 'obtain', 'craft', 'smelt', 'build_schematic', 'place_block', 'eat', 'go_waypoint']

const no = (status, code, message, extra) => ({ status, body: { ok: false, err: { code, message, ...extra } } })

/** One order. It is written to world.json with everything else, so that it can still be looked up after a restart. */
class Order {
  constructor(o) {
    Object.assign(this, { state: null, task: null, err: null, autonomous: false }, o) // state: waiting_for_yes|declined|refused|lost_in_restart|null
  }

  get saved() {
    return this.task?.saved ?? this.old
  }

  get status() {
    const s = this.state ?? this.task?.status ?? this.was ?? 'queued'
    return s === 'done' && this.saved?.failed?.length ? 'partly_done' : s
  }

  toJSON() {
    const { id, plan, err, autonomous, status, saved } = this
    return { id, plan, err, autonomous, status, saved: saved && { done: saved.done, skipped: saved.skipped, failed: saved.failed, record: saved.record } }
  }
}
const isAir = name => /(^|_)air$/.test(name)
const chunks = (list, n) => Array.from({ length: list.length / n }, (_, i) => list.slice(i * n, (i + 1) * n))

/** Block numbers as rows of characters, west to east. "." is air and "?" is not loaded. */
function drawn(names, data, width) {
  let n = 0
  const signs = names.map(name => (isAir(name) ? '.' : name === 'unloaded' ? '?' : SIGNS[n++] ?? String.fromCodePoint(0x4e00 + n)))
  return { palette: Object.fromEntries(names.map((name, i) => [signs[i], name])), rows: chunks(data.map(k => signs[k]), width).map(r => r.join('')) }
}

const OPEN = new Set(['queued', 'running', 'paused', 'suspended', 'waiting_for_yes'])

export class AppLink {
  #orders = new Map() // request_id -> Order

  /** brain: see Brain.appSide() */
  constructor({ brain, caps, tracer, schematicsDir, catalog = new Catalog(() => findJars(schematicsDir)), now = Date.now }) {
    Object.assign(this, { brain, caps, tracer, schematicsDir, catalog, now })
    const aside = brain.arbiter.suspended
    for (const { id, plan, err, autonomous, status, saved } of brain.memory.world.orders ?? []) {
      const o = new Order({ id, plan, err, autonomous, old: saved, was: status === 'partly_done' ? 'done' : status })
      if (OPEN.has(status) && aside?.traceId === id) Object.assign(aside, { order: Object.assign(o, { task: aside }) })
      else if (OPEN.has(status)) o.state = 'lost_in_restart'
      this.#orders.set(id, o)
    }
    this.#keep()
  }

  #keep() {
    for (const old of [...this.#orders.keys()].slice(0, -KEEP_ORDERS)) this.#orders.delete(old)
    this.brain.memory.world.orders = [...this.#orders.values()]
    this.brain.memory.save('world')
  }

  async handle(route, body, query = new URLSearchParams()) {
    switch (route) {
      case 'GET /app/log': return { status: 200, body: this.#log(query) }
      case 'GET /app/blocks': return this.#blocks(query)
      case 'GET /app/surface': return this.#surface(query)
      case 'GET /app/village': return this.#village()
      case 'GET /app/entities': return this.#entities(query)
      case 'GET /app/villagers': return this.#villagers()
      case 'GET /app/gifts': return this.#gifts(query)
      case 'GET /app/items': return this.#items(query)
      case 'POST /app/resume': return this.#resume(body)
      case 'GET /app/guide': return { status: 200, body: { guide: appGuide(this.caps), order_template: appTemplate() } }
      case 'GET /app/state': return { status: 200, body: await this.#state() }
      case 'POST /app/order': return this.#order(body)
      case 'POST /app/say': return this.#say(body)
      case 'POST /app/stop': return this.#stop(body)
      case 'POST /app/protect': return this.#protect(body)
      case 'POST /app/design': return this.#design(body)
      default: return { status: 404, body: { ok: false } }
    }
  }

  async #state() {
    const { memory, arbiter } = this.brain
    const player = this.brain.owner
    const [state, at] = await Promise.all([this.brain.bridge.state(), player && this.brain.locate(player)])
    return {
      in_game: Boolean(state?.inWorld), for_player: player, player_at: at ? { pos: at.pos.map(Math.floor), ...(at.dim && { dim: at.dim }), ...(at.guess && { last_seen_there: true }) } : null, ...snapshot({ memory, state, now: this.now() }),
      doing_now: arbiter.doing,
      waiting: arbiter.queue.map(t => t.title), put_aside: arbiter.suspended?.title ?? null, ...(this.#orders.has(arbiter.suspended?.traceId) && { put_aside_request_id: arbiter.suspended.traceId }),
      chat_box: this.brain.chatBox.map(l => ({ sec_ago: Math.round((this.now() - l.at) / 1000), from: l.from, text: l.text })),
      permission: this.#permission(),
      designs: Object.entries(memory.designs).slice(-10).map(([file, d]) => ({ file, size: d.size, materials: d.materials })),
      protected_areas: memory.protectedAreas.map(({ name, min, max, dim }) => ({ name, min, max, ...(dim && { dim }) })), orders: [...this.#orders.keys()].slice(-5).map(id => this.#report(id)),
    }
  }

  #report(id) {
    const o = this.#orders.get(id)
    const { status, saved } = o
    return {
      request_id: id, goal: o.plan.goal, status, steps_done: saved?.done ?? [], steps_total: o.plan.steps.length,
      ...(['queued', 'running', 'paused'].includes(status) && o.task?.step && { step_now: o.task.step.id }),
      ...(saved?.failed?.length && { failed_steps: saved.failed }),
      ...(saved?.skipped?.length && { skipped: saved.skipped }),
      ...(o.err && { failed_at: o.task?.step?.id ?? null, err: { code: o.err.code, text: explain(o.err), evidence: o.err.evidence } }),
      ...(saved?.record && { steps: o.plan.steps.filter(s => saved.record[s.id]).map(s => ({ id: s.id, cmd: s.cmd, args: s.args, ...saved.record[s.id] })) }),
    }
  }

  /** The newest lines of what she heard, said, tried and ran into. since_sec: only the last so many seconds. */
  #log(q) {
    const since = this.now() - Number(q.get('since_sec') || 600) * 1000
    const lines = (this.tracer?.recent ?? []).filter(e => e.ts >= since && LOG_STAGES.has(e.stage))
    const limit = Math.min(Number(q.get('limit') || 80), 200)
    return { lines: lines.slice(-limit).map(({ ts, traceId, ...rest }) => ({ sec_ago: Math.round((this.now() - ts) / 1000), ...(traceId && { id: traceId }), ...rest })), more_before: lines.length > limit }
  }

  /** Creatures and players around her, nearest first. refuse: why attack would say no */
  async #entities(q) {
    const range = Math.min(Math.max(Number(q.get('range')) || 48, 1), 160)
    const r = await this.brain.bridge.look(`/entities?range=${range}`)
    return r?.ok ? { status: 200, body: { entities: r.entities } } : this.#failed(r)
  }

  async #villagers() {
    const r = await this.brain.lookForVillagers()
    const said = this.brain.villagerLines.map(l => ({ sec_ago: Math.round((this.now() - l.at) / 1000), from: l.from, text: l.text }))
    return { status: 200, body: { mca: Boolean(r?.mca), villagers: r?.villagers ?? [], said } }
  }

  /** A player's hearts with each villager she sees, what each was given lately and what would please them most. */
  async #gifts(q) {
    const g = this.brain.gifts
    const player = q.get('player') || this.brain.owner
    if (!g?.ready) return no(409, 'NO_GIFT_DATA', 'hearts can only be read on the player\'s own server, with MCA installed')
    const seen = await this.brain.lookForVillagers()
    const rows = await g.read(player, seen?.villagers ?? [])
    if (!rows) return no(409, 'PLAYER_UNKNOWN', `cannot read ${player}: not online, or not a player name`)
    const have = await g.inventory(player)
    return {
      status: 200,
      body: {
        player, note: 'hearts are the player\'s own. A capital needs 15 residents of one village (home) and 2500 hearts summed over them, negatives as 0. The same item given again soon is worth less: queue is what each villager got lately, newest last. hearts in best_* are estimates. Left out on purpose: MCA\'s easter egg, a netherite hoe gives about +33000 hearts at once; mention it only if the player asks.',
        villagers: rows.map(r => ({
          id: r.id, name: r.name, home: r.home, hearts: r.hearts, profession: r.text?.profession ?? r.profession, personality: r.text?.personality ?? r.personality, traits: r.traits, mood: r.text?.mood ?? r.mood,
          lately: r.queue, best_from_inventory: g.best(r, have, 3), best_overall: g.best(r, null, 5), log: g.log(r.id).slice(-8),
        })),
      },
    }
  }

  #items(q) {
    const words = q.get('q')?.trim()
    if (!words) return no(400, 'BAD_QUERY', 'give q=part of a name, for example q=headstone')
    return { status: 200, body: { items: this.catalog.search(words) } }
  }

  #resume({ request_id }) {
    const { arbiter } = this.brain
    const task = arbiter.suspended
    if (task?.kind !== 'plan') return no(409, 'NOTHING_PUT_ASIDE', 'there is no plan to go on with')
    if (request_id && request_id !== task.traceId) return no(409, 'OTHER_PLAN', `the plan that was put aside is ${task.traceId}`)
    if (arbiter.offline) return no(409, 'NOT_IN_GAME', 'she is not in the game right now')
    if (task.order?.autonomous && !this.#permission()) return no(409, 'NO_PERMISSION', 'the player has not given a permission, or it has ended')
    this.brain.resumePlan()
    return { status: 200, body: { ok: true, resumed: task.title, ...(this.#orders.has(task.traceId) && { order: this.#report(task.traceId) }) } }
  }

  /** The body could not answer. */
  #failed({ err } = {}) {
    return no(err?.code === 'BAD_ARGS' ? 400 : 409, err?.code ?? 'BODY_OFFLINE', err?.msg ?? 'her game did not answer')
  }

  /** The two corners from the query, lowest first, with `n` numbers each. Null when they are not usable. */
  #box(q, n) {
    const [from, to] = ['from', 'to'].map(k => q.get(k)?.split(',').map(Number))
    if (![from, to].every(p => p?.length === n && p.every(Number.isFinite))) return null
    const lo = from.map((v, i) => Math.floor(Math.min(v, to[i]))), hi = from.map((v, i) => Math.floor(Math.max(v, to[i])))
    return { lo, hi, size: hi.map((v, i) => v - lo[i] + 1), query: `from=${lo}&to=${hi}` }
  }

  /** Every block in a box: a list without air, or with format=layers drawn like a design. */
  async #blocks(q) {
    const box = this.#box(q, 3), layers = q.get('format') === 'layers', most = layers ? MAX_LAYERS : MAX_SCAN
    if (!box) return no(400, 'BAD_BOX', 'give from=x,y,z and to=x,y,z')
    const { lo, hi, size: [w, h, l] } = box
    if (w * h * l > most) return no(400, 'BOX_TOO_BIG', layers ? `at most ${most} blocks` : `at most ${most} blocks, for example 16 x 16 x 16; with format=layers at most ${MAX_LAYERS}`)
    const r = await this.brain.bridge.look(`/blocks?${box.query}${q.get('states') === '1' ? '&states=1' : ''}`)
    if (!r?.ok) return this.#failed(r)
    if (layers) {
      const { palette, rows } = drawn(r.palette, r.data, w)
      return { status: 200, body: { from: lo, to: hi, palette, layers: Array.from({ length: h }, (_, y) => ({ y: lo[1] + y, rows: rows.slice(y * l, (y + 1) * l) })) } }
    }
    const blocks = {}
    let unloaded = 0
    r.data.forEach((k, i) => {
      const name = r.palette[k]
      if (name === 'unloaded') return unloaded++
      if (isAir(name)) return
      ;(blocks[name] ??= []).push([lo[0] + i % w, lo[1] + Math.floor(i / (w * l)), lo[2] + Math.floor(i / w) % l])
    })
    return { status: 200, body: { from: lo, to: hi, blocks, ...(unloaded && { not_loaded: unloaded }) } }
  }

  /** Heights: `top` is the highest block, `ground` leaves out trees and grass. */
  async #surface(q) {
    const box = this.#box(q, 2)
    if (!box) return no(400, 'BAD_BOX', 'give from=x,z and to=x,z')
    const [w, l] = box.size
    if (w * l > MAX_SURFACE) return no(400, 'BOX_TOO_BIG', `at most ${MAX_SURFACE} columns, for example 64 x 64`)
    const r = await this.brain.bridge.look(`/surface?${box.query}`)
    if (!r?.ok) return this.#failed(r)
    const ground = drawn(r.palette, r.groundBlock, w), top = drawn(r.palette, r.topBlock, w)
    return { status: 200, body: { from: box.lo, to: box.hi, palette: ground.palette, ground: chunks(r.ground, w), ground_block: ground.rows, top: chunks(r.top, w), top_block: top.rows } }
  }

  async #village() {
    const r = await this.brain.bridge.look('/village')
    return r?.ok ? { status: 200, body: { village: r.village ?? null } } : this.#failed(r)
  }

  async #order(body) {
    const id = body.request_id
    if (typeof id !== 'string' || !/^[\p{L}\p{M}\p{N}_-]{1,64}$/u.test(id)) return no(400, 'BAD_REQUEST_ID', 'request_id must be 1 to 64 letters, digits, _ or -, without spaces')
    const requester = this.brain.owner
    if (!requester) return no(409, 'NO_PLAYER', 'nobody has talked to her in the game yet, so she does not know whom this is for')
    const raw = { ...body.plan, schema_version: '1.0', request_id: id, expires_at: this.now() + ORDER_LIFETIME_MS }
    const r = validatePlan(raw, { caps: this.caps, requestId: id, now: this.now(), requester, players: [...new Set([requester, ...this.brain.players])] })
    if (r.ok) {
      const guard = this.brain.arbiter.guard
      const dim = (await this.brain.bridge.state())?.dim
      r.plan.steps.forEach((s, i) => {
        if (!guard?.touches(s.cmd, s.args)) return
        const p = s.args.pos ?? s.args.origin
        const a = p && guard.areaAt(p, dim)
        if (a) r.errors.push(`steps[${i}]: ${p.join(',')} is in the protected area "${a.name}"`)
      })
      r.plan.steps.forEach((s, i) => {
        const like = s.args.item && this.catalog.wrong(s.args.item)
        if (like) r.errors.push(`steps[${i}]: there is no item "${s.args.item}"${like.length ? `, similar: ${like.join(', ')}` : ''}; look it up with GET /app/items?q=`)
      })
      r.ok = !r.errors.length
    }
    if (r.ok && body.autonomous) {
      const p = this.brain.permit
      if (!p || p.until <= this.now()) r.errors.push('autonomous: the player has not given a permission, or it has ended')
      r.plan.steps.forEach((s, i) => !ALONE.includes(s.cmd) && r.errors.push(`steps[${i}]: ${s.cmd} is not allowed without asking; allowed: ${ALONE.join(', ')}`))
      if (r.plan.ask_first) r.errors.push('autonomous: ask_first must be false')
      r.ok = !r.errors.length
    }
    if (this.#orders.has(id)) return { status: 200, body: { ok: true, duplicate: true, order: this.#report(id) } }
    if (r.ok && body.check_only) return { status: 200, body: { ok: true, valid: true, started: false } }
    if (!r.ok) return no(422, 'INVALID_PLAN', 'nothing was started; fix the plan and send it again', { errors: r.errors.slice(0, 20) })
    // From here to the entry in the list nothing may wait, or the same order sent twice could run twice
    if (this.brain.arbiter.offline) return no(409, 'NOT_IN_GAME', 'she is not in the game right now')
    const order = new Order({ id, plan: r.plan, autonomous: Boolean(body.autonomous) })
    this.#orders.set(id, order)
    this.#keep()
    this.brain.startPlan(r.plan, { requester, traceId: id, preempt: body.when !== 'later', order })
    if (order.state === 'refused') return no(409, 'QUEUE_FULL', 'she has too much to do already')
    return { status: 200, body: { ok: true, order: this.#report(id) } }
  }

  async #say({ text }) {
    const line = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''
    if (!line || line.length > 200 || line.startsWith('/')) return no(400, 'BAD_TEXT', 'text must be one line of 1 to 200 characters and must not start with /')
    await this.brain.say(line, this.brain.owner)
    return { status: 200, body: { ok: true } }
  }

  #permission() {
    const p = this.brain.permit
    if (!p || p.until <= this.now()) return null
    return { by: p.by, minutes_left: Math.ceil((p.until - this.now()) / 60000), allowed: ALONE }
  }

  /** Turns a drawn building into a schematic file in Dahye's game folder. */
  async #design({ name, palette, layers }) {
    if (typeof name !== 'string' || !/^[\w-]{1,40}$/.test(name)) return no(400, 'BAD_NAME', 'name: 1 to 40 letters, digits, _ or -')
    const d = readDesign({ palette, layers })
    if (!d.ok) return no(422, 'INVALID_DESIGN', 'nothing was saved; fix it and send it again', { errors: d.errors })
    const file = `${name}.schem`
    writeSchematic(path.join(this.schematicsDir, file), d)
    this.brain.memory.saveDesign(file, { size: d.size, materials: d.materials, extras: d.extras })
    const inv = (await this.brain.bridge.state())?.inv ?? {}
    const missing = Object.fromEntries(Object.entries(d.materials).map(([k, n]) => [k, n - (inv[k] ?? 0)]).filter(([, n]) => n > 0))
    return { status: 200, body: { ok: true, file, size: d.size, materials: d.materials, missing_from_her_bag: missing } }
  }

  /** Adds a protected area. Only a player in the game can take one away again. */
  async #protect({ name, from, to }) {
    const ok = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)
    if (typeof name !== 'string' || !/^.{1,30}$/.test(name) || !ok(from) || !ok(to)) return no(400, 'BAD_AREA', 'give name (1 to 30 characters), from=[x,y,z] and to=[x,y,z]')
    if (from.some((v, i) => Math.abs(v - to[i]) > 256)) return no(400, 'AREA_TOO_BIG', 'at most 256 blocks along each side')
    const dim = (await this.brain.bridge.state())?.dim
    if (!this.brain.memory.protect(name, from, to, dim)) return no(409, 'AREAS_FULL', 'there are 20 protected areas already')
    return { status: 200, body: { ok: true, protected_areas: this.brain.memory.protectedAreas.map(({ name, min, max }) => ({ name, min, max })) } }
  }

  #stop({ mode = 'stop' }) {
    if (!['stop', 'cancel'].includes(mode)) return no(400, 'BAD_MODE', 'mode is stop (can be resumed) or cancel')
    const had = this.brain.stopAll(mode)
    return { status: 200, body: { ok: true, stopped: had?.title ?? null } }
  }
}
