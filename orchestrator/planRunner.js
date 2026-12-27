// Checks and runs a multi-step plan from L2. A plan is data: commands come from a list and conditions from a switch.
// Nothing in it is ever evaluated as code.
import { checkCall } from './capabilities/index.js'
import { ActionError, ERROR_CODES, Interrupted, explain, fail } from './errors.js'
import { countOf, resolveItem } from './items.js'
import { dist } from './memory.js'
import { SkillContext, describeCall, runSkill } from './skills/index.js'

const MAX_STEPS = 20
const ON_FAIL = new Set(['retry', 'ask_player', 'prereq', 'abort', 'skip', 'continue'])
const SAME_CODE_LIMIT = 3

const isPos = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)
const num = v => Number.isFinite(v) && v >= 0
const item = v => typeof v === 'string' && resolveItem(v) !== null

/** The allowed conditions: which fields each one needs. */
export const CONDITIONS = {
  inv_gte: { item, n: num },
  inv_delta_gte: { item, n: num },
  chest_count_gte: { pos: isPos, item, n: num },
  stored_gte: { item, n: num },
  block_at: { pos: isPos, name: v => typeof v === 'string' },
  dist_lte: { target: isPos, d: num },
  is_sleeping: {},
  time_is_day: {},
}

function checkCondition(c, where, errors) {
  const spec = typeof c?.type === 'string' && Object.hasOwn(CONDITIONS, c.type) ? CONDITIONS[c.type] : null
  if (!spec) return errors.push(`${where}: unknown type ${JSON.stringify(c?.type)}, use one of ${Object.keys(CONDITIONS).join(', ')}`)
  for (const [k, ok] of Object.entries(spec)) if (!ok(c[k])) errors.push(`${where} (${c.type}): bad or missing "${k}"`)
}

/**
 * Returns { ok, errors, plan }. The plan that comes back has normalised args and only known fields.
 * Every problem is listed at once, so that L2 can repair the plan in one go.
 */
export function validatePlan(raw, { caps, requestId, now = Date.now(), requester, players = [requester] }) {
  const errors = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['the plan must be an object'] }
  if (raw.schema_version !== '1.0') errors.push('schema_version must be "1.0"')
  if (requestId && raw.request_id !== requestId) errors.push(`request_id must be ${requestId}`)
  if (!Number.isFinite(raw.expires_at)) errors.push('expires_at must be a time in ms')
  else if (raw.expires_at <= now) errors.push('the plan has expired')
  if (typeof raw.goal !== 'string' || !raw.goal.trim()) errors.push('goal is required')
  const list = Array.isArray(raw.steps) ? raw.steps : []
  if (!list.length || list.length > MAX_STEPS) errors.push(`steps must have 1 to ${MAX_STEPS} entries`)
  const ids = new Set()
  const steps = list.slice(0, MAX_STEPS).map((s, i) => {
    const at = `steps[${i}]`
    if (typeof s?.id !== 'string' || ids.has(s.id)) errors.push(`${at}: id must be a unique text`)
    const depends = s?.depends_on ?? []
    if (!Array.isArray(depends) || depends.some(d => !ids.has(d))) errors.push(`${at}: depends_on may only name earlier steps`)
    ids.add(s?.id)
    const r = checkCall(caps, { cmd: s?.cmd, args: s?.args }, { speaker: requester, players })
    if (!r.ok) errors.push(`${at}: ${r.msg}`)
    const pre = s?.preconditions ?? []
    if (!Array.isArray(pre)) errors.push(`${at}: preconditions must be a list`)
    else pre.forEach((c, j) => checkCondition(c, `${at}.preconditions[${j}]`, errors))
    if (s?.verify) checkCondition(s.verify, `${at}.verify`, errors)
    const timeout = s?.timeout_sec ?? 120, retries = s?.max_retries ?? 2
    if (!(timeout >= 1 && timeout <= 3600)) errors.push(`${at}: timeout_sec must be 1 to 3600`)
    if (!(Number.isInteger(retries) && retries >= 0 && retries <= 3)) errors.push(`${at}: max_retries must be 0 to 3`)
    const onFail = { default: s?.on_fail?.default ?? 'ask_player', by_code: s?.on_fail?.by_code ?? {} }
    for (const v of [onFail.default, ...Object.values(onFail.by_code)]) if (!ON_FAIL.has(v)) errors.push(`${at}: on_fail value ${JSON.stringify(v)} is not one of ${[...ON_FAIL].join(', ')}`)
    for (const k of Object.keys(onFail.by_code)) if (!ERROR_CODES.includes(k)) errors.push(`${at}: unknown error code ${k}`)
    return { id: s?.id, depends_on: depends, cmd: r.call?.cmd, args: r.call?.args, preconditions: pre, verify: s?.verify ?? null, timeout_sec: timeout, max_retries: retries, on_fail: onFail }
  })
  if (errors.length) return { ok: false, errors }
  const text = (v, max = 240) => (typeof v === 'string' ? v.slice(0, max) : '')
  return {
    ok: true, errors,
    plan: {
      schema_version: '1.0', request_id: raw.request_id, priority: raw.priority === 'high' ? 'high' : 'normal', expires_at: raw.expires_at, goal: text(raw.goal),
      ask_first: raw.ask_first === true, ask_first_reason: text(raw.ask_first_reason), say_before: text(raw.say_before), steps,
      report_ok: text(raw.report_ok), report_partial: text(raw.report_partial), report_fail: text(raw.report_fail),
      risks: Array.isArray(raw.risks) ? raw.risks.map(r => text(r, 80)).slice(0, 5) : [],
    },
  }
}

/**
 * True, false, or null when the facts are not known. Null never counts as success.
 * facts: { state, memory, baseInv, since, block(pos) }
 */
export async function evaluate(c, { state, memory, baseInv = {}, since = 0, block }) {
  const inv = state?.inv
  const id = c.item && resolveItem(c.item)
  switch (c.type) {
    case 'inv_gte': return inv ? countOf(inv, id) >= c.n : null
    case 'inv_delta_gte': return inv ? countOf(inv, id) - countOf(baseInv, id) >= c.n : null
    case 'chest_count_gte': {
      const chest = memory.chestAt(c.pos.map(Math.floor))
      return !chest || chest.stale || chest.at < since ? null : countOf(chest.items, id) >= c.n
    }
    case 'stored_gte': return memory.chests().length ? memory.stored(id) >= c.n : null
    case 'block_at': {
      const name = await block?.(c.pos)
      return name ? name === c.name.replace(/^minecraft:/, '') : null
    }
    case 'dist_lte': return state?.pos ? dist(state.pos, c.target) <= c.d : null
    case 'is_sleeping': return typeof state?.sleeping === 'boolean' ? state.sleeping : null
    case 'time_is_day': return typeof state?.day === 'boolean' ? state.day : null
    default: return null
  }
}

/**
 * A plan as an arbiter task. `saved` is what is written to world.json: enough to go on after a suspension or a restart.
 *   deps: { memory, say, trace, block, now, retryDelayMs }
 */
export class PlanTask {
  kind = 'plan'

  constructor(saved, deps) {
    this.saved = { done: [], skipped: [], failed: [], progress: {}, base: {}, started: false, replans: 0, ...saved }
    Object.assign(this, { deps, title: saved.plan.goal, requester: saved.requester, traceId: saved.traceId })
  }

  get plan() {
    return this.saved.plan
  }

  save() {
    this.deps.memory.setPlan('activePlan', this.saved)
  }

  async run(ctx) {
    const { plan, saved } = this
    const { say, memory, now = Date.now } = this.deps
    if (!saved.started) {
      if (plan.expires_at <= now()) throw fail('PRECONDITION_FAILED', { reason: 'the plan expired before it started' })
      saved.started = true
      if (plan.say_before && !plan.ask_first) say(plan.say_before)
    }
    this.save()
    for (const step of plan.steps) {
      if (saved.done.includes(step.id) || saved.skipped.includes(step.id) || saved.failed.some(f => f.id === step.id)) continue
      if (step.depends_on.some(d => saved.skipped.includes(d))) {
        saved.skipped.push(step.id)
        continue
      }
      ctx.check()
      this.step = step
      await this.#step(ctx, step)
      this.save()
    }
    memory.setPlan('activePlan', null)
    return { skipped: saved.skipped }
  }

  async #facts(c, step) {
    return { state: await c.state(), memory: this.deps.memory, baseInv: this.saved.base[step.id]?.inv, since: this.saved.base[step.id]?.at, block: this.deps.block }
  }

  async #step(ctx, step) {
    const { saved, deps } = this
    const progress = (saved.progress[step.id] ??= {})
    const now = deps.now ?? Date.now
    const rec = (saved.record ??= {})[step.id] ??= { started_at: now(), tries: [] }
    const finish = async (result, extra = {}) => {
      const s = await ctx.bridge.state().catch(() => null)
      Object.assign(rec, { result, sec: Math.round((now() - rec.started_at) / 100) / 10, end_pos: s?.pos?.map(Math.floor) ?? null, ...extra })
    }
    const c = new SkillContext(ctx, { memory: deps.memory, requester: this.requester, speaker: null, progress, saveProgress: () => this.save(), tell: deps.say, locate: deps.locate, lifeOk: this.saved.plan.life_ok, dialogue: deps.dialogue, findVillager: deps.findVillager, gifts: deps.gifts, readDesign: deps.readDesign, workCheckMs: deps.workCheckMs, stallMs: deps.stallMs, budget: ctx.budget(step.timeout_sec) })
    const seen = {}
    for (let attempt = 0; ; attempt++) {
      try {
        const state = await c.state()
        if (!state?.inWorld) throw fail('NOT_IN_WORLD')
        // Kept from the first try, so that "gained 10" also counts what was gained before an interruption
        saved.base[step.id] ??= { inv: state.inv, at: now() }
        rec.start_pos ??= state.pos?.map(Math.floor) ?? null
        if (attempt) rec.tries.push({ at_sec: Math.round((now() - rec.started_at) / 100) / 10 })
        else if (!rec.tries.length) rec.tries.push({ at_sec: 0 })
        for (const p of step.preconditions) {
          if ((await evaluate(p, { ...(await this.#facts(c, step)), since: 0 })) !== true) throw fail('PRECONDITION_FAILED', { condition: p })
        }
        const evidence = await runSkill(c, step, { retries: 0 })
        if (step.verify && (await evaluate(step.verify, await this.#facts(c, step))) !== true) {
          // What was counted does not match the world: count again from the beginning of the step
          for (const k of Object.keys(progress)) delete progress[k]
          throw fail('VERIFY_MISMATCH', { condition: step.verify })
        }
        saved.done.push(step.id)
        await finish('done', { evidence })
        deps.trace?.('plan_step', { step: step.id, cmd: step.cmd, ok: true, evidence, sec: rec.sec })
        return
      } catch (e) {
        if (e instanceof Interrupted || !(e instanceof ActionError)) throw e
        const { err } = e
        seen[err.code] = (seen[err.code] ?? 0) + 1
        Object.assign(rec.tries.at(-1) ?? (rec.tries[0] = {}), { err: { code: err.code, msg: err.msg, evidence: err.evidence } })
        const wish = step.on_fail.by_code[err.code] ?? (err.action === 'retry' ? 'retry' : step.on_fail.default)
        deps.trace?.('plan_step', { step: step.id, cmd: step.cmd, ok: false, attempt, err, next: wish })
        if (wish === 'retry' && attempt < step.max_retries && seen[err.code] < SAME_CODE_LIMIT) {
          await new Promise(resolve => setTimeout(resolve, deps.retryDelayMs ?? 1000))
          ctx.check()
          continue
        }
        const last = wish === 'retry' ? step.on_fail.default : wish
        const player = await deps.locate?.(this.requester).catch(() => null)
        const whereThen = player && { player_at: { pos: player.pos.map(Math.floor), ...(player.dim && { dim: player.dim }), ...(player.guess && { last_seen_there: true }) } }
        if (last === 'skip' || last === 'continue') {
          saved.failed.push({ id: step.id, cmd: step.cmd, code: err.code })
          if (last === 'skip') saved.skipped.push(step.id) // so that what depends on it is skipped too
          await finish('failed', whereThen)
          return
        }
        await finish('failed', whereThen)
        // Tried often enough: 'prereq' hands it back to L2, everything else goes to the player
        throw new ActionError({ ...err, action: last === 'prereq' ? 'prereq' : last === 'abort' ? 'abort' : 'ask_player' }, e)
      }
    }
  }

  /** The sentence for the player when the plan has ended. */
  report(err) {
    const { plan, saved } = this
    const fill = t => t
      .replaceAll('{{stuck_step}}', this.step ? `「${describeCall(this.step)}」` : '開始前')
      .replaceAll('{{err_code}}', explain(err)).replace(/\{\{\w+\}\}/g, '')
    const missed = new Set([...saved.skipped, ...saved.failed.map(f => f.id)]).size
    if (!err) return missed ? `做到最後了，不過有 ${missed} 步沒做成` : plan.report_ok || `「${plan.goal}」做好了！`
    if (saved.done.length) return fill(plan.report_partial || '做到一半，卡在 {{stuck_step}}：{{err_code}}')
    return fill(plan.report_fail || '沒做成，卡在 {{stuck_step}}：{{err_code}}')
  }
}
