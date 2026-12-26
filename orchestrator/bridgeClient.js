// Talks to the body over bridge-mod/PROTOCOL.md. Knows nothing about tasks: it only makes delivery reliable.
// - No answer: resend the same actionId / sayId. The body never runs one twice.
// - Lost event stream: reconnect with Last-Event-ID, then ask the body about every action still waiting.
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { makeError } from './errors.js'
import { newId } from './tracer.js'

const TERMINAL = new Set(['done', 'failed', 'cancelled'])

export class BridgeClient extends EventEmitter {
  #agent = new http.Agent({ keepAlive: true })
  #pending = new Map() // actionId -> { resolve, cmd, checkedAt }
  #lastId = null
  #boot = null
  #lastSeq = 0
  #stream = null
  #running = false
  #sayChain = Promise.resolve()
  connected = false

  constructor({ host, port, token, timeoutMs = 3000, retryDelaysMs = [200, 500, 1000, 2000], stallMs = 25000, reconnectMs = [300, 5000], checkMs = 10000 }) {
    super()
    Object.assign(this, { host, port, token, timeoutMs, retryDelaysMs, stallMs, reconnectMs, checkMs })
  }

  // ---- requests ----
  #once(method, path, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body)
      const req = http.request({
        host: this.host, port: this.port, method, path, agent: this.#agent,
        headers: { Authorization: `Bearer ${this.token}`, ...(payload && { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) }) },
      }, res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('error', reject)
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') })
          } catch (e) {
            reject(e)
          }
        })
      })
      const timer = setTimeout(() => req.destroy(new Error(`no answer within ${this.timeoutMs} ms`)), this.timeoutMs)
      req.on('close', () => clearTimeout(timer))
      req.on('error', reject)
      req.end(payload)
    })
  }

  /** Every request in the protocol is safe to repeat, so anything without a clear answer is simply sent again. */
  async request(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      let failure
      try {
        const r = await this.#once(method, path, body)
        if (r.status === 401) return { status: 401, body: { ok: false, err: makeError('BODY_OFFLINE', undefined, 'BRIDGE_TOKEN does not match') } }
        if (r.status < 500 || r.body?.err?.code === 'NOT_IN_WORLD') return r
        failure = r.body?.err?.msg ?? `HTTP ${r.status}`
      } catch (e) {
        failure = e.message
      }
      if (attempt >= this.retryDelaysMs.length) return { status: 0, body: { ok: false, err: makeError('BODY_OFFLINE', undefined, failure) } }
      this.emit('resend', { method, path, attempt: attempt + 1, failure })
      await sleep(this.retryDelaysMs[attempt])
    }
  }

  async state() {
    const r = await this.request('GET', '/state')
    return r.body?.ok ? r.body : null
  }

  isPending(actionId) {
    return this.#pending.has(actionId)
  }

  /** MCA villagers near her: { mca, villagers } */
  async villagers() {
    const r = await this.request('GET', '/villagers')
    return r.body?.ok ? r.body : null
  }

  /** The block at a position, or null while the body cannot tell. */
  async block(pos) {
    const r = await this.request('GET', `/block?pos=${pos.map(Math.floor).join(',')}`)
    return r.status === 200 ? r.body.name ?? null : null
  }

  /** A question about the world, such as '/village': the body's answer, or { ok: false, err }. */
  async look(path) {
    const { body } = await this.request('GET', path)
    if (body?.err?.code !== 'NOT_FOUND') return body
    return { ok: false, err: makeError('BODY_OFFLINE', undefined, 'her game client still runs an older version; the player has to restart it') }
  }

  async setReflex(changes) {
    return (await this.request('POST', '/reflex/cfg', changes)).body
  }

  /** Cancelling something the body has not confirmed yet waits for that answer, so that the cancel cannot overtake it. */
  async cancel(actionId) {
    const p = this.#pending.get(actionId)
    if (p && !p.accepted) {
      p.cancelWanted = true
      return
    }
    await this.request('POST', `/actions/${encodeURIComponent(actionId)}/cancel`, {})
  }

  /** Ends whatever she does, also a fight that the body began on its own and that has no id here. */
  async cancelCurrent() {
    await this.request('POST', '/actions/current/cancel', {})
  }

  /** Speaks in order. Long text is split, and line breaks and command prefixes are removed. */
  say(text) {
    const clean = String(text).replace(/\s+/g, ' ').trim().replace(/^[/#\s]+/, '')
    const parts = []
    for (let chars = [...clean]; chars.length && parts.length < 3; chars = chars.slice(parts.at(-1).length)) {
      let part = chars.slice(0, 200)
      // Surrogate pairs count twice against the body's 256 limit
      while (part.join('').length > 250) part.pop()
      parts.push(part)
    }
    const job = this.#sayChain.then(async () => {
      let ok = true
      for (const p of parts) ok = (await this.request('POST', '/say', { text: p.join('').replace(/^[/#\s]+/, ''), sayId: newId('s') })).body?.ok === true && ok
      return ok
    })
    this.#sayChain = job.catch(() => {})
    return job
  }

  /**
   * Runs one action to its end. Resolves to { ok, actionId, cmd, verified, evidence, delta, sec, err } and never rejects.
   * `onStart(actionId)` gets the id before anything is sent, so that the caller can cancel at any time.
   */
  async run(cmd, args = {}, { timeoutSec, preempt = false, onStart } = {}) {
    const actionId = newId('a')
    onStart?.(actionId)
    const outcome = new Promise(resolve => this.#pending.set(actionId, { resolve, cmd, checkedAt: Date.now() }))
    const r = await this.request('POST', '/actions', { actionId, cmd, args: timeoutSec ? { ...args, timeoutSec } : args, preempt })
    const p = this.#pending.get(actionId)
    if (p) p.accepted = true
    if (p?.cancelWanted && r.body?.ok) await this.cancel(actionId)
    if (!r.body?.ok) this.#settle(actionId, { ok: false, err: r.body?.err ?? makeError('BODY_OFFLINE') })
    else if (TERMINAL.has(r.body.status)) await this.#check(actionId)
    return outcome
  }

  #settle(actionId, data) {
    const p = this.#pending.get(actionId)
    if (!p) return
    this.#pending.delete(actionId)
    // The body finished but the world does not show it: that is a failure, whatever the event was called
    if (data.ok && data.verified === false) data = { ...data, ok: false, err: makeError('VERIFY_MISMATCH', data.evidence) }
    p.resolve({ actionId, cmd: p.cmd, ...data })
  }

  /** Asks the body directly about an action whose event may have been lost. */
  async #check(actionId) {
    const r = await this.request('GET', `/actions/${encodeURIComponent(actionId)}`)
    if (r.status === 404) return this.#settle(actionId, { ok: false, err: makeError('CMD_TIMEOUT', { reason: 'the body no longer knows this action' }) })
    const { status, result } = r.body ?? {}
    if (!TERMINAL.has(status)) return
    if (status === 'done') return this.#settle(actionId, { ...result, ok: true })
    this.#settle(actionId, { ...result, ok: false, err: result?.err ?? makeError(status === 'cancelled' ? 'CANCELLED' : 'CMD_TIMEOUT') })
  }

  // ---- event stream ----
  start() {
    if (this.#running) return
    this.#running = true
    this.#loop()
    this.watchdog = setInterval(() => {
      const now = Date.now()
      for (const [id, p] of this.#pending) {
        if (now - p.checkedAt < this.checkMs) continue
        p.checkedAt = now
        this.#check(id)
      }
    }, Math.min(this.checkMs, 1000))
    this.watchdog.unref()
  }

  stop() {
    this.#running = false
    clearInterval(this.watchdog)
    this.#stream?.destroy()
    this.#agent.destroy()
  }

  async #loop() {
    let delay = this.reconnectMs[0]
    while (this.#running) {
      const opened = await this.#listen()
      if (this.connected) {
        this.connected = false
        this.emit('disconnected')
      }
      if (!this.#running) return
      delay = opened ? this.reconnectMs[0] : Math.min(delay * 2, this.reconnectMs[1])
      await sleep(delay, undefined, { ref: false })
    }
  }

  /** One connection. Resolves to whether it was accepted, once it has ended. */
  #listen() {
    return new Promise(resolve => {
      let opened = false, stall
      const req = http.request({
        host: this.host, port: this.port, path: '/events/stream',
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'text/event-stream', ...(this.#lastId && { 'Last-Event-ID': this.#lastId }) },
      }, res => {
        if (res.statusCode !== 200) {
          this.emit('refused', res.statusCode)
          res.resume()
          req.destroy()
          return
        }
        opened = true
        this.connected = true
        this.emit('connected')
        for (const id of this.#pending.keys()) this.#check(id)
        res.setEncoding('utf8')
        let buffer = ''
        res.on('data', chunk => {
          alive()
          const blocks = (buffer + chunk).replaceAll('\r\n', '\n').split('\n\n')
          buffer = blocks.pop()
          blocks.forEach(b => this.#block(b))
        })
        res.on('error', () => {})
        res.on('close', () => req.destroy())
      })
      const alive = () => {
        clearTimeout(stall)
        stall = setTimeout(() => req.destroy(), this.stallMs)
      }
      alive()
      this.#stream = req
      req.on('error', () => {})
      req.on('close', () => {
        clearTimeout(stall)
        resolve(opened)
      })
      req.end()
    })
  }

  #block(block) {
    let id = null
    const data = []
    for (const line of block.split('\n')) {
      if (line.startsWith('id:')) id = line.slice(3).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (!data.length) return
    let event
    try {
      event = JSON.parse(data.join('\n'))
    } catch {
      return
    }
    if (id) {
      const dot = id.lastIndexOf('.'), boot = id.slice(0, dot), seq = Number(id.slice(dot + 1))
      if (boot === this.#boot && seq <= this.#lastSeq) return // replayed twice
      this.#boot = boot
      this.#lastSeq = seq
      this.#lastId = id
    }
    const d = event.data ?? {}
    if (event.type === 'action_done') this.#settle(d.actionId, { ...d, ok: true })
    if (event.type === 'action_fail') this.#settle(d.actionId, { ...d, ok: false })
    this.emit('event', event)
  }
}
