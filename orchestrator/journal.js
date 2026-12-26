// What she did and lived through, one line each, written by the code and not by a model: nothing in it is made up.
//   journal.jsonl  { at, world, kind: 'done'|'failed'|'stopped'|'event', text, pos?, dim?, for? }
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { terms } from './memory.js'

const KEEP = 3000 // lines, about a month of playing
const DAY_MS = 24 * 3600 * 1000
const startOfDay = t => new Date(t).setHours(0, 0, 0, 0)
const two = n => String(n).padStart(2, '0')

export class Journal {
  constructor({ dir, worldId = null, now = Date.now }) {
    Object.assign(this, { file: path.join(dir, 'journal.jsonl'), worldId, now })
    const lines = existsSync(this.file) ? readFileSync(this.file, 'utf8').split('\n').filter(Boolean) : []
    const all = lines.flatMap(l => {
      try {
        return [JSON.parse(l)]
      } catch {
        return [] // cut off by a crash
      }
    })
    if (all.length > KEEP * 1.2) {
      all.splice(0, all.length - KEEP)
      writeFileSync(`${this.file}.tmp`, all.map(e => `${JSON.stringify(e)}\n`).join(''))
      renameSync(`${this.file}.tmp`, this.file)
    }
    this.entries = all.filter(e => e.world === worldId)
  }

  add(kind, text, { pos, dim, player } = {}) {
    if (!text) return
    const e = { at: this.now(), world: this.worldId, kind, text: String(text).replace(/\s+/g, ' ').slice(0, 200), ...(pos && { pos: pos.map(Math.floor) }), ...(dim && { dim }), ...(player && { for: player }) }
    this.entries.push(e)
    if (this.entries.length > KEEP) this.entries.shift()
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      appendFileSync(this.file, `${JSON.stringify(e)}\n`)
    } catch (err) {
      console.error('the journal could not be written:', err.message)
    }
  }

  recent(n = 5) {
    return this.entries.slice(-n)
  }

  /** "昨天我們做了什麼", "上次那個村莊": the entries a question is about, oldest first. */
  about(question, n = 10) {
    const today = startOfDay(this.now())
    const [from, to] = /前天/.test(question) ? [today - 2 * DAY_MS, today - DAY_MS] : /昨天|昨晚/.test(question) ? [today - DAY_MS, today]
      : /今天|今晚/.test(question) ? [today, Infinity] : /剛剛|剛才/.test(question) ? [this.now() - 3600 * 1000, Infinity] : [0, Infinity]
    const inTime = this.entries.filter(e => e.at >= from && e.at < to)
    const words = terms(question)
    const scored = inTime.map((e, i) => ({ e, i, score: [...terms(e.text)].filter(w => words.has(w)).length }))
    const hits = scored.filter(s => s.score > 0).sort((a, b) => b.score - a.score || b.i - a.i).slice(0, n).sort((a, b) => a.i - b.i).map(s => s.e)
    return hits.length ? hits : inTime.slice(-n)
  }

  /** "12/26 20:40 挖煤，完成（在 10, 64, 5）" */
  line(e) {
    const d = new Date(e.at)
    const day = startOfDay(e.at) === startOfDay(this.now()) ? '今天' : startOfDay(e.at) === startOfDay(startOfDay(this.now()) - 1) ? '昨天' : `${d.getMonth() + 1}/${d.getDate()}`
    return `${day} ${two(d.getHours())}:${two(d.getMinutes())} ${e.text}${e.pos ? `（在 ${e.pos.join(', ')}）` : ''}`
  }
}
