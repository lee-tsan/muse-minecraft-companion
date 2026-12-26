// Where is a player who is too far away to be seen? On the player's own server the server itself can be asked (RCON).
// It only ever reads (positions, and villager data for gift advice). RCON is not encrypted, so it must be a server on this computer.
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'

const ANSWER_MS = 1500

/** Port and password from the server's own server.properties, so that the password is kept in one place only. */
export function rconSettings(file) {
  if (!file || !existsSync(file)) return null
  const p = Object.fromEntries(readFileSync(file, 'utf8').split(/\r?\n/).filter(l => /^[^#=]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]))
  return p['enable-rcon'] === 'true' && p['rcon.password'] ? { port: Number(p['rcon.port'] || 25575), password: p['rcon.password'] } : null
}

const packet = (id, type, body) => {
  const b = Buffer.from(body, 'utf8')
  const out = Buffer.alloc(14 + b.length)
  out.writeInt32LE(10 + b.length, 0)
  out.writeInt32LE(id, 4)
  out.writeInt32LE(type, 8)
  b.copy(out, 12)
  return out
}

/** Sends the commands one after the other over a fresh connection and returns the answers. */
export function ask({ port, password }, commands, { timeoutMs = ANSWER_MS } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1')
    const answers = []
    let buf = Buffer.alloc(0)
    const end = (fn, value) => {
      clearTimeout(timer)
      sock.destroy()
      fn(value)
    }
    const timer = setTimeout(() => end(reject, new Error('no answer from the server')), timeoutMs)
    sock.on('error', e => end(reject, e))
    sock.on('connect', () => sock.write(packet(1, 3, password)))
    sock.on('data', d => {
      buf = Buffer.concat([buf, d])
      while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
        const len = buf.readInt32LE(0)
        const id = buf.readInt32LE(4)
        const type = buf.readInt32LE(8)
        const body = buf.toString('utf8', 12, 4 + len - 2)
        buf = buf.subarray(4 + len)
        if (id === -1) return end(reject, new Error('RCON login refused'))
        if (type === 0 && id === 2) answers.push(body)
        if (answers.length === commands.length) return end(resolve, answers)
        if (type === 2 || id === 2) sock.write(packet(2, 2, commands[answers.length]))
      }
    })
  })
}

/** Returns locate(player) -> { pos, dim } or null. */
export function rconLocator(settings, { trace = () => {} } = {}) {
  return async player => {
    if (!settings || !/^\w{1,16}$/.test(player ?? '')) return null
    try {
      const [pos, dim] = await ask(settings, [`data get entity ${player} Pos`, `data get entity ${player} Dimension`])
      const nums = /\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/.exec(pos)?.slice(1).map(Number)
      return nums ? { pos: nums, dim: /"(?:minecraft:)?([^"]+)"/.exec(dim)?.[1] ?? null } : null
    } catch (e) {
      trace('locate_failed', { error: e.message })
      return null
    }
  }
}
