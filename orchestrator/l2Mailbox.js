// The L2 mailbox: jobs that need real thinking wait here until a backend picks them up.
// It is the only part that may be reached from outside (through a TLS tunnel), so it exposes nothing but jobs.
//
// Losing an answer on the way is normal on that link (Phase 0: 1 of 30), so every request can be repeated:
//   claim   with the same claim_id  -> the same job and lease again, not a second job
//   result  with the same request_id -> "accepted" again, and the job is not run twice
import { createHash, timingSafeEqual } from 'node:crypto'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { newId } from './tracer.js'

const MAX_BODY = 256 * 1024
const KEEP_FINISHED = 100
const MAX_REJECTED = 3
const PRESENT_MS = 60000
export const JOB_TYPES = ['talk', 'plan_action', 'secretary_qa', 'memory_compact']

const digest = s => createHash('sha256').update(String(s)).digest()

class Bucket {
  constructor(perMinute, now) {
    Object.assign(this, { perMinute, now, tokens: perMinute, at: now() })
  }

  take() {
    const t = this.now()
    this.tokens = Math.min(this.perMinute, this.tokens + (t - this.at) / 60000 * this.perMinute)
    this.at = t
    if (this.tokens < 1) return false
    this.tokens--
    return true
  }
}

/**
 * Events: 'progress' (job) after progressSec, 'result' (job, value), 'expired' (job), 'rejected' (job, errors)
 * validate(job, result) -> { ok, value, errors }
 */
export class L2Mailbox extends EventEmitter {
  #jobs = new Map() // request_id -> record
  #claims = new Map() // claim_id -> request_id
  #lastPollAt = -Infinity
  /** Set by a worker in this process, which never polls. */
  local = false
  /** An AppLink: serves /app/... for an assistant that starts the calls itself. */
  app = null

  constructor({ token, validate, progressSec = 45, timeoutSec = 90, leaseSec = 95, compactTimeoutSec = 900, ratePerMinute = 120, now = Date.now }) {
    super()
    Object.assign(this, { validate, progressSec, timeoutSec, leaseSec, compactTimeoutSec, now })
    this.auth = token ? digest(`Bearer ${token}`) : null
    this.limit = new Bucket(ratePerMinute, now)
    this.badLimit = new Bucket(30, now)
  }

  // ---- for the brain ----
  /** Is anyone there to do the thinking? Muse polls every 5 s or so. */
  present() {
    return this.local || this.now() - this.#lastPollAt < PRESENT_MS
  }

  /** Adds a job. `private` data stays here and is never sent out. Posting the same request_id again changes nothing. */
  post(job, local = {}) {
    const id = job.request_id ?? newId('req')
    if (this.#jobs.has(id)) return this.#jobs.get(id).job
    const timeoutSec = job.job_type === 'memory_compact' ? this.compactTimeoutSec : this.timeoutSec
    const createdAt = this.now()
    const record = { job: { ...job, request_id: id, created_at: createdAt, deadline_at: createdAt + timeoutSec * 1000 }, local, status: 'pending', lease: null, rejected: 0, timers: [] }
    this.#jobs.set(id, record)
    if (job.job_type !== 'memory_compact') record.timers.push(setTimeout(() => this.#open(record) && this.emit('progress', record.job, local), this.progressSec * 1000))
    record.timers.push(setTimeout(() => this.#open(record) && this.#finish(record, 'expired'), timeoutSec * 1000))
    record.timers.forEach(t => t.unref?.())
    this.#forget()
    this.emit('posted', record.job)
    return record.job
  }

  /** The player changed their mind: a late answer must not do anything. */
  withdraw(filter) {
    for (const r of this.#jobs.values()) if (this.#open(r) && filter(r.job, r.local)) this.#finish(r, 'withdrawn')
  }

  openJobs(type) {
    return [...this.#jobs.values()].filter(r => this.#open(r) && (!type || r.job.job_type === type)).map(r => r.job)
  }

  #open(r) {
    return r.status === 'pending' || r.status === 'leased'
  }

  #finish(r, status) {
    r.status = status
    r.timers.forEach(clearTimeout)
    if (status === 'expired') this.emit('expired', r.job, r.local)
  }

  #forget() {
    const closed = [...this.#jobs].filter(([, r]) => !this.#open(r))
    for (const [id, r] of closed.slice(0, Math.max(0, closed.length - KEEP_FINISHED))) {
      this.#jobs.delete(id)
      this.#claims.delete(r.lease?.claim_id)
    }
  }

  // ---- for a backend (over HTTP or in this process) ----
  /** Returns { request_id, lease_id, lease_expires_at, job } or null when there is nothing to do. */
  claim({ claimId, jobTypes } = {}) {
    const now = this.now()
    this.#lastPollAt = now
    const give = r => ({ request_id: r.job.request_id, lease_id: r.lease.id, lease_expires_at: r.lease.expiresAt, job: r.job })
    const before = claimId && this.#jobs.get(this.#claims.get(claimId))
    if (before?.status === 'leased' && before.lease.claim_id === claimId && before.lease.expiresAt > now) return give(before)
    for (const r of this.#jobs.values()) if (r.status === 'leased' && r.lease.expiresAt <= now) r.status = 'pending'
    // What a player is waiting for comes before the cleanup of memories
    const waiting = [...this.#jobs.values()].filter(r => r.status === 'pending' && (!jobTypes || jobTypes.includes(r.job.job_type)))
      .sort((a, b) => (a.job.job_type === 'memory_compact') - (b.job.job_type === 'memory_compact') || a.job.created_at - b.job.created_at)
    const r = waiting[0]
    if (!r) return null
    r.status = 'leased'
    r.lease = { id: newId('lease'), claim_id: claimId ?? null, expiresAt: now + this.leaseSec * 1000 }
    if (claimId) this.#claims.set(claimId, r.job.request_id)
    return give(r)
  }

  /** Returns { status, body } as HTTP would. */
  submit(requestId, { lease_id: leaseId, request_id: bodyId, result } = {}) {
    const no = (status, code, extra) => ({ status, body: { ok: false, err: { code, ...extra } } })
    const r = this.#jobs.get(requestId)
    if (!r) return no(404, 'UNKNOWN_JOB')
    if (bodyId !== requestId) return no(400, 'REQUEST_ID_MISMATCH')
    // A lease that ran out still counts as long as nobody else took the job
    if (!r.lease || r.lease.id !== leaseId) return no(409, 'LEASE_LOST')
    if (r.status === 'done') return { status: 200, body: { ok: true, accepted: true, duplicate: true } }
    if (!this.#open(r)) return no(410, r.status === 'expired' ? 'JOB_EXPIRED' : 'JOB_CLOSED')
    let checked
    try {
      checked = this.validate(r.job, result, r.local)
    } catch (e) {
      checked = { ok: false, errors: [`unreadable result: ${e.message}`] }
    }
    if (!checked.ok) {
      r.rejected++
      this.emit('rejected', r.job, checked.errors)
      const retryable = r.rejected < MAX_REJECTED
      if (!retryable) this.#finish(r, 'expired')
      return no(422, 'INVALID_RESULT', { retryable, errors: checked.errors.slice(0, 20) })
    }
    this.#finish(r, 'done')
    // Answer first. What the result sets off must not delay or break the confirmation.
    setImmediate(() => this.emit('result', r.job, checked.value, r.local))
    return { status: 200, body: { ok: true, accepted: true } }
  }

  // ---- HTTP ----
  async listen({ host = '127.0.0.1', port }) {
    if (!this.auth) throw new Error('the mailbox needs a token')
    this.server = http.createServer((req, res) => this.#handle(req, res))
    Object.assign(this.server, { requestTimeout: 15000, headersTimeout: 10000, maxConnections: 50 })
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(port, host, resolve)
    })
    return this.server.address().port
  }

  async close() {
    for (const r of this.#jobs.values()) r.timers.forEach(clearTimeout)
    if (!this.server) return
    this.server.closeAllConnections()
    await new Promise(resolve => this.server.close(resolve))
  }

  #handle(req, res) {
    const reply = (status, body, headers = {}) => {
      if (res.headersSent) return
      res.writeHead(status, { ...(body && { 'Content-Type': 'application/json; charset=utf-8' }), 'Cache-Control': 'no-store', ...headers })
      res.end(body && JSON.stringify(body))
    }
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), this.auth)) {
      req.resume()
      return this.badLimit.take() ? reply(401, { ok: false }) : reply(429, { ok: false }, { 'Retry-After': '60' })
    }
    if (!this.limit.take()) {
      req.resume()
      return reply(429, { ok: false, err: { code: 'RATE_LIMITED' } }, { 'Retry-After': '5' })
    }
    const chunks = []
    let size = 0
    req.on('error', () => {})
    req.on('data', c => {
      size += c.length
      if (size <= MAX_BODY) chunks.push(c)
      else {
        reply(413, { ok: false, err: { code: 'TOO_LARGE' } }, { Connection: 'close' })
        req.destroy()
      }
    })
    req.on('end', () => {
      if (size > MAX_BODY) return
      let body = {}
      try {
        if (size) body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!body || typeof body !== 'object') throw new Error('not an object')
      } catch {
        return reply(400, { ok: false, err: { code: 'BAD_JSON', retryable: true } })
      }
      const url = new URL(req.url, 'http://mailbox')
      const route = `${req.method} ${url.pathname}`
      if (route === 'GET /l2/jobs/pending' || route === 'POST /l2/jobs/claim') {
        const types = body.job_types ?? url.searchParams.get('job_types')?.split(',')
        const job = this.claim({ claimId: body.claim_id ?? url.searchParams.get('claim_id') ?? undefined, jobTypes: Array.isArray(types) ? types : undefined })
        return job ? reply(200, job) : reply(204)
      }
      if (this.app && url.pathname.startsWith('/app/')) {
        return this.app.handle(route, body, url.searchParams).then(r => {
          this.emit('app_call', { route, status: r.status, ...(r.status >= 400 && { err: r.body.err }) })
          reply(r.status, r.body)
        }, e => {
          this.emit('app_error', e)
          reply(500, { ok: false, err: { code: 'INTERNAL' } })
        })
      }
      const m = route.match(/^POST \/l2\/jobs\/([\w-]+)\/result$/)
      if (!m) return reply(404, { ok: false })
      const r = this.submit(m[1], body)
      reply(r.status, r.body)
    })
  }
}
