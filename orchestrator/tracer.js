// One JSON line per decision, so that "why did she do that" can be answered later.
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import path from 'node:path'

const MAX_BYTES = 20 * 1024 * 1024
const KEEP_RECENT = 400
let counter = 0
export const newId = prefix => `${prefix}_${Date.now().toString(36)}_${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`

export class Tracer {
  #chain = Promise.resolve()

  constructor(file, { echo = false } = {}) {
    this.file = file
    this.echo = echo
    /** The newest lines, as objects */
    this.recent = []
  }

  log(traceId, stage, data = {}) {
    const entry = { ts: Date.now(), traceId, stage, ...data }
    const line = JSON.stringify(entry)
    this.recent.push(entry)
    if (this.recent.length > KEEP_RECENT) this.recent.splice(0, this.recent.length - KEEP_RECENT)
    if (this.echo) console.log(line.length > 400 ? `${line.slice(0, 400)}…` : line)
    if (!this.file) return
    this.#chain = this.#chain.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true })
      const size = await stat(this.file).then(s => s.size, () => 0)
      if (size > MAX_BYTES) await rename(this.file, `${this.file}.1`)
      await appendFile(this.file, `${line}\n`)
    }).catch(e => console.error('trace log failed:', e.message))
  }

  flush() {
    return this.#chain
  }
}
