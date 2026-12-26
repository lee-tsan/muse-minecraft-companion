// Drives the local test server (RCON) and Dahye's bridge API for the in-game tests. Needs no packages.
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function readProps(file) {
  return Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/)
    .filter(l => /^[^#=]+=/.test(l))
    .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).replace(/\s+#.*$/, '').trim()]))
}

export const sleep = ms => new Promise(r => setTimeout(r, ms))

export class Rcon {
  #sock; #buf = Buffer.alloc(0); #waiting = []
  static async connect() {
    const p = readProps(path.join(root, 'bridge-mod/run/server/server.properties'))
    const r = new Rcon()
    r.#sock = net.connect(Number(p['rcon.port']), '127.0.0.1')
    r.#sock.on('data', d => r.#onData(d))
    await new Promise((ok, bad) => r.#sock.once('connect', ok).once('error', bad))
    await r.#send(3, p['rcon.password'])
    return r
  }
  #onData(d) {
    this.#buf = Buffer.concat([this.#buf, d])
    while (this.#buf.length >= 4 && this.#buf.length >= 4 + this.#buf.readInt32LE(0)) {
      const len = this.#buf.readInt32LE(0)
      const id = this.#buf.readInt32LE(4)
      const body = this.#buf.toString('utf8', 12, 4 + len - 2)
      this.#buf = this.#buf.subarray(4 + len)
      const w = this.#waiting.shift()
      if (id === -1) w.bad(new Error('RCON login refused')); else w.ok(body)
    }
  }
  #send(type, body) {
    const b = Buffer.from(body, 'utf8')
    const out = Buffer.alloc(14 + b.length)
    out.writeInt32LE(10 + b.length, 0); out.writeInt32LE(7, 4); out.writeInt32LE(type, 8); b.copy(out, 12)
    return new Promise((ok, bad) => { this.#waiting.push({ ok, bad }); this.#sock.write(out) })
  }
  async run(...commands) {
    let last
    for (const c of commands) last = await this.#send(2, c)
    return last
  }
  close() { this.#sock.destroy() }
}

export class Bridge {
  events = []
  constructor(envFile = path.join(root, '.env')) {
    const env = readProps(envFile)
    this.base = `http://127.0.0.1:${env.BRIDGE_PORT ?? 3001}`
    this.headers = { Authorization: `Bearer ${env.BRIDGE_TOKEN}` }
  }
  async call(method, url, body) {
    const r = await fetch(this.base + url, { method, headers: this.headers, body: body && JSON.stringify(body) })
    return { status: r.status, ...(await r.json()) }
  }
  get(url) { return this.call('GET', url) }
  post(url, body) { return this.call('POST', url, body) }
  async listen(lastEventId) {
    const ac = new AbortController()
    const headers = { ...this.headers, ...(lastEventId && { 'Last-Event-ID': lastEventId }) }
    const r = await fetch(this.base + '/events/stream', { headers, signal: ac.signal })
    let text = ''
    const reading = (async () => {
      for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
        text += chunk
        let i
        while ((i = text.indexOf('\n\n')) >= 0) {
          const frame = text.slice(0, i); text = text.slice(i + 2)
          const data = /^data: (.*)$/m.exec(frame)?.[1]
          if (data) this.events.push({ id: /^id: (.*)$/m.exec(frame)?.[1], at: Date.now(), ...JSON.parse(data) })
        }
      }
    })().catch(() => {})
    return async () => { ac.abort(); await reading }
  }
  async waitFor(what, pred, ms) {
    const end = Date.now() + ms
    for (;;) {
      const hit = this.events.find(pred)
      if (hit) return hit
      if (Date.now() > end) throw new Error(`no ${what} within ${ms / 1000} s; last events: ${JSON.stringify(this.events.slice(-6).map(e => [e.type, e.data]))}`)
      await sleep(50)
    }
  }
}

/** Runs the cases whose name contains one of the command line arguments, or all of them. */
export async function runCases(cases, before) {
  const want = process.argv.slice(2)
  let failed = 0
  for (const [name, fn] of Object.entries(cases)) {
    if (want.length && !want.some(w => name.includes(w))) continue
    const t = Date.now()
    try {
      await before?.()
      const note = await fn()
      console.log(`PASS ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)${note ? ' ' + note : ''}`)
    } catch (e) {
      failed++
      console.log(`FAIL ${name} (${((Date.now() - t) / 1000).toFixed(1)} s) ${e.message}`)
    }
  }
  process.exit(failed ? 1 : 0)
}

export function check(cond, msg) { if (!cond) throw new Error(msg) }
