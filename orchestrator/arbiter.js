// Decides what the body does. One thing at a time, highest priority first:
//   P0 recovery (death, disconnect)  P1-P3 reflexes (run by the body, reported as `danger`)  P4 user tasks  P5 follow
// The body pauses and resumes its own action during a reflex, so here a danger only holds back new actions.
import { EventEmitter } from 'node:events'
import { ActionError, Interrupted, fail } from './errors.js'

const WATCH_MS = 250
const DOUBT_MS = 250
import { newId } from './tracer.js'

export const PRIORITY = { SYSTEM_RECOVERY: 0, SURVIVAL_RESCUE: 1, COMBAT_FLEE: 2, AUTO_EAT: 3, USER_TASK: 4, FOLLOW_IDLE: 5 }
// low_hp is left out: it can last for minutes, and "come here" must still work then
const DANGER_PRIORITY = { water: 1, lava: 1, creeper: 2, hostile: 2, reaper: 2 }
const MAX_QUEUE = 5

/**
 * A task is { title, requester, kind: 'calls'|'plan', run(ctx) }. run() may be called again after a suspension,
 * so it must keep its progress on the task object.
 */
export class Arbiter extends EventEmitter {
  #dangers = new Map()
  #calm = [] // resolvers waiting for all dangers to end
  #interrupt = null // AbortController of the current task
  #baseRun = null // { stop() } while the body follows someone
  #baseFailures = 0
  #pumping = false
  current = null
  queue = []
  suspended = null
  base = null // { player, args, title }
  offline = true
  /** A Guard for protected areas, or null */
  guard = null
  /** Grows on every stop or cancel, so that answers thought up before it can be thrown away. */
  epoch = 0

  constructor({ bridge, trace = () => {}, dangerHoldMs = 30000, baseRetryMs = 2000 }) {
    super()
    Object.assign(this, { bridge, trace, dangerHoldMs, baseRetryMs })
  }

  get inDanger() {
    return this.#dangers.size > 0
  }

  get priority() {
    if (this.offline) return PRIORITY.SYSTEM_RECOVERY
    if (this.inDanger) return Math.min(...this.#dangers.values())
    return this.current ? PRIORITY.USER_TASK : PRIORITY.FOLLOW_IDLE
  }

  // ---- what the player wants ----
  /** preempt: start now and put the current task aside. Otherwise wait in line. Returns false if the line is full. */
  submit(task, { preempt = true } = {}) {
    task.id ??= newId('t')
    task.status = 'queued'
    if (!preempt && this.queue.length >= MAX_QUEUE) return false
    if (preempt) this.queue.unshift(task)
    else this.queue.push(task)
    if (preempt && this.current) this.#stopCurrent('suspend')
    this.#pump()
    return true
  }

  /** "Cancel": forget everything. */
  cancelAll() {
    this.epoch++
    const had = this.current ?? this.suspended
    this.queue = []
    this.#drop('cancelled')
    this.setBase(null)
    this.#stopCurrent('cancel')
    return had
  }

  /** "Stop": stand still now, but remember the task in case the player says "go on". */
  halt() {
    this.epoch++
    const had = this.current
    this.queue = []
    this.setBase(null)
    if (had) had.asked = true // the player stopped it, so do not ask about it
    this.#stopCurrent('suspend')
    return had
  }

  resume() {
    const task = this.suspended
    if (!task) return null
    this.suspended = null
    this.emit('suspended', null)
    task.asked = false
    this.submit(task)
    return task
  }

  dropSuspended() {
    this.#drop('cancelled')
  }

  /** What she does when nothing else is to be done: follow the player and attack what they attack, unless args.guard is false. */
  setBase(player, args = {}) {
    this.base = player ? { player, args, title: `跟隨 ${player}` } : null
    this.#baseFailures = 0
    this.#baseRun?.stop()
    this.#pump()
  }

  /** What she is doing, in words, or null. */
  get doing() {
    return this.current?.title ?? this.base?.title ?? null
  }

  // ---- what the body reports ----
  danger({ kind, phase }) {
    const p = DANGER_PRIORITY[kind]
    if (p === undefined) return
    if (phase === 'end') this.#dangers.delete(kind)
    else this.#dangers.set(kind, p)
    if (this.current) this.current.status = this.inDanger ? 'paused' : 'running'
    if (!this.inDanger) this.#calmDown()
  }

  /** The body says that no reflex is running, so an "over" event must have been missed. */
  clearDangers() {
    if (this.inDanger) this.#calmDown()
  }

  #calmDown() {
    this.#dangers.clear()
    if (this.current) this.current.status = 'running'
    this.#calm.splice(0).forEach(resolve => resolve())
    this.#pump()
  }

  /** P0. Death loses the inventory, so nothing is kept. After a disconnect one task is kept to ask about. */
  recover(reason) {
    this.offline = true
    this.epoch++
    const task = this.current ?? this.suspended
    this.queue = []
    this.base = null
    this.#baseRun?.stop()
    if (reason === 'death') this.#drop('cancelled')
    this.#stopCurrent(reason === 'death' ? 'reset' : 'suspend')
    this.#calmDown()
    return task
  }

  /** The body is in the world and ready. */
  ready() {
    this.offline = false
    this.#pump()
  }

  // ---- machinery ----
  #drop(status) {
    if (!this.suspended) return
    this.suspended.status = status
    this.suspended = null
    this.emit('suspended', null)
  }

  #stopCurrent(reason) {
    // A cancel outranks an earlier suspend, but not the other way round
    if (this.current && (!this.current.stopping || reason !== 'suspend')) this.current.stopping = reason
    this.#interrupt?.abort()
  }

  #pump() {
    if (this.#pumping || this.offline) return
    if (this.current) return
    if (this.queue.length) {
      this.#pumping = true
      const task = this.queue.shift()
      this.#run(task).catch(e => this.trace('arbiter_bug', { error: e.stack })).finally(() => {
        this.#pumping = false
        this.#pump()
      })
      return
    }
    if (this.suspended && !this.suspended.asked) {
      this.suspended.asked = true
      this.emit('ask_resume', this.suspended)
    }
    if (this.base && !this.#baseRun && (!this.inDanger || this.base.args.guard !== false)) this.#follow(this.base)
  }

  async #run(task) {
    this.current = task
    task.stopping = null
    task.status = this.inDanger ? 'paused' : 'running'
    this.#interrupt = new AbortController()
    const ctx = new TaskContext(this, task, this.#interrupt.signal)
    const startedAt = Date.now()
    let outcome
    try {
      await this.#baseRun?.stop()
      this.emit('start', task)
      outcome = { status: 'done', result: await task.run(ctx) }
    } catch (e) {
      if (e instanceof Interrupted) outcome = { status: { suspend: 'suspended', cancel: 'cancelled', reset: 'cancelled' }[task.stopping ?? 'cancel'] }
      else if (e instanceof ActionError) outcome = { status: 'failed', err: e.err, error: e }
      else outcome = { status: 'failed', err: { code: 'BAD_ARGS', action: 'abort', msg: String(e?.message ?? e) }, error: e }
    }
    outcome.sec = (Date.now() - startedAt) / 1000
    task.status = outcome.status
    this.current = null
    this.#interrupt = null
    if (outcome.status === 'suspended') this.#suspend(task)
    this.trace('task_end', { task: task.id, title: task.title, status: task.status, sec: outcome.sec, err: outcome.err })
    this.emit('end', task, outcome)
  }

  /** Only one task is kept. A plan is worth more than a short errand, otherwise the newest one wins. */
  #suspend(task) {
    if (this.suspended?.kind === 'plan' && task.kind !== 'plan') {
      task.status = 'cancelled'
      return
    }
    this.suspended = task
    this.emit('suspended', task)
  }

  #follow(base) {
    let id, stopped = false
    const done = (async () => {
      const r = await this.bridge.run('follow', { ...base.args, player: base.player, ...(this.guard && !this.guard.mayBreakOut('follow') && { breakOut: false }) }, { preempt: true, onStart: i => { id = i } })
      this.#baseRun = null
      if (stopped || this.base !== base) return
      if (r.err?.code === 'NOT_IN_WORLD' || (r.err?.action === 'retry' && ++this.#baseFailures < 3)) {
        await new Promise(resolve => setTimeout(resolve, this.baseRetryMs))
        return
      }
      this.base = null
      this.emit('base_lost', base.player, r.err, base)
    })().finally(() => this.#pump())
    const run = {
      stop: async () => {
        if (!stopped) {
          stopped = true
          await this.bridge.cancel(id)
        }
        await Promise.race([done, new Promise(resolve => setTimeout(resolve, 3000))])
        if (this.#baseRun === run) this.#baseRun = null
      },
    }
    this.#baseRun = run
  }

  /** Waits until the body is not busy staying alive. Gives up waiting after a while: an `end` event can get lost. */
  async untilCalm(signal) {
    if (!this.inDanger) return
    let timer
    await Promise.race([
      new Promise(resolve => this.#calm.push(resolve)),
      new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })),
      new Promise(() => { timer = setTimeout(() => this.#calmDown(), this.dangerHoldMs) }),
    ])
    clearTimeout(timer)
  }
}

/** What a running task may use. Every wait in here ends at once when the task is stopped. */
export class TaskContext {
  constructor(arbiter, task, signal) {
    Object.assign(this, { arbiter, task, signal, bridge: arbiter.bridge })
  }

  check() {
    if (this.signal.aborted) throw new Interrupted(this.task.stopping)
  }

  /** Limits the seconds that act() may use in total. Time spent in danger is free. */
  budget(sec) {
    return { leftMs: sec * 1000 }
  }

  /** Runs one body action. Throws ActionError when it fails and Interrupted when the task was stopped meanwhile. */
  /** stallMs: stop and fail with STALLED when she neither moved nor used anything for that long. */
  /** brave: do not wait until the monsters are gone, because they are what this is about. */
  /** stopWhen: asked with the state a few times a second; what it answers ends the action, which then fails with PULLED_BACK and that as `why`. */
  async act(cmd, args, { timeoutSec, budget, stallMs, brave, stopWhen } = {}) {
    if (!brave) await this.arbiter.untilCalm(this.signal)
    this.check()
    const guard = this.arbiter.guard?.areas().length && this.arbiter.guard.touches(cmd, args) ? this.arbiter.guard : null // no watching without areas
    if (guard) {
      const said = guard.check(cmd, args, await this.bridge.state())
      if (said?.err) throw said.err
      if (said?.leave) {
        // Standing in a protected area: step out first, without digging
        const out = await this.bridge.run('goto', { pos: said.leave, range: 2 }, {})
        this.check()
        if (!out.ok) throw new ActionError(out.err, out)
      }
    }
    const avoid = this.arbiter.guard?.avoid(cmd)
    if (avoid) args = { ...args, avoid }
    const near = /^(goto|come|give_item)$/.test(cmd) && this.arbiter.guard?.areas().length && !this.arbiter.guard.mayBreakOut(cmd, await this.bridge.state())
    if (near) args = { ...args, breakOut: false }
    else if (cmd === 'give_item' && args.breakOut === undefined) args = { ...args, breakOut: true } // the body would not dig for it unless asked
    let id, timedOut = false
    const stop = () => id && this.bridge.cancel(id)
    this.signal.addEventListener('abort', stop, { once: true })
    const tick = 100
    const timer = budget && setInterval(() => {
      if (!this.arbiter.inDanger) budget.leftMs -= tick
      if (budget.leftMs > 0 || timedOut) return
      timedOut = true
      stop()
    }, tick)
    timer?.unref() // must not keep a stopped program alive
    let tooClose = null
    const watch = guard && setInterval(async () => {
      if (tooClose) return
      const s = await this.bridge.state().catch(() => null)
      const a = guard.tooClose(s, cmd)
      if (a && !tooClose) {
        tooClose = guard.where(a, s.pos)
        stop()
      }
    }, WATCH_MS)
    watch?.unref()
    let stalled = false, was = '', since = Date.now()
    const stall = stallMs && setInterval(async () => {
      const s = await this.bridge.state().catch(() => null)
      const now = s && !s.reflex && !this.arbiter.inDanger ? JSON.stringify([s.pos, s.inv]) : null
      if (now === null || now !== was) {
        was = now ?? ''
        since = Date.now()
      } else if (Date.now() - since >= stallMs && !stalled) {
        stalled = true
        stop()
      }
    }, Math.min(1000, stallMs / 4))
    stall?.unref()
    let why = null, hp, asking = false
    const doubt = stopWhen && setInterval(async () => {
      if (why) return stop() // it may not have had an id yet
      if (asking) return
      asking = true
      try {
        const s = await this.bridge.state()
        why = (s && await stopWhen(s)) || null
        hp = s?.hp
        if (why) stop()
      } catch { /* asked again in a moment */ } finally {
        asking = false
      }
    }, DOUBT_MS)
    doubt?.unref()
    let r
    try {
      if (budget && budget.leftMs <= 0) throw fail('CMD_TIMEOUT', { cmd })
      r = await this.bridge.run(cmd, args, { timeoutSec, onStart: i => { id = i } })
      if (r.err?.code === 'BUSY' && !this.signal.aborted) {
        // The body is still on something this brain no longer tracks, for example from before a restart
        r = await this.bridge.run(cmd, args, { timeoutSec, preempt: true, onStart: i => { id = i } })
      }
    } finally {
      clearInterval(timer)
      clearInterval(watch)
      clearInterval(stall)
      clearInterval(doubt)
      this.signal.removeEventListener('abort', stop)
    }
    this.arbiter.emit('action', r, { cmd, args, ...(why && { why: { why, hp } }) })
    if (tooClose) throw new ActionError(fail('PROTECTED_AREA', { ...tooClose, stopped: true }).err, r)
    if (r.ok) return r
    if (stalled && !this.signal.aborted) throw new ActionError(fail('STALLED', { cmd, ...(r.err?.evidence?.progress && { progress: r.err.evidence.progress }) }).err, r)
    if (why && !this.signal.aborted) throw new ActionError(fail('PULLED_BACK', { cmd, why }).err, r)
    if (this.signal.aborted) {
      const e = new Interrupted(this.task.stopping)
      e.delta = r.delta
      throw e
    }
    throw new ActionError(timedOut ? { ...fail('CMD_TIMEOUT', { cmd }).err } : r.err, r)
  }
}
