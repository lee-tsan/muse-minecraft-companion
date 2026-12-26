// Hunting for what a creature drops. The number in the bag counts, not the number of kills, and when there is no such
// creature around she walks a ring around the spot she started from until one turns up.
import { ActionError, fail } from '../errors.js'
import { countOf } from '../items.js'
import { DROPS } from '../loot.js'

const RING = 56
const CORNERS = 8
const EMPTY_LEGS = 12 // corners in a row without a creature
const MAX_LEGS = 40
const MAX_KILLS = 80
const LEG_SEC = 90
const FIGHT_SEC = 600

const nothingHere = e => e instanceof ActionError && /^(NO_TARGET|NAV_|TIMEOUT)/.test(e.err.code)

export const lootSkills = ({ walk, pickUp }) => ({
  async hunt_item(c, { item, count = 1 }) {
    const target = DROPS[item]
    if (!target) throw fail('NO_DROP', { item })
    const p = c.progress
    const s = await c.state()
    p.had ??= countOf(s?.inv, item)
    p.start ??= s?.pos?.map(Math.floor)
    p.dim ??= s?.dim
    p.killed ??= 0
    p.legs ??= 0
    p.empty ??= 0
    c.saveProgress()
    const got = async () => Math.max(0, countOf((await c.state())?.inv, item) - p.had)

    let have
    while ((have = await got()) < count && p.killed < MAX_KILLS) {
      try {
        // Arrows never hit an enderman
        const { evidence } = await c.act('attack', { target, count: 1, ...(target === 'enderman' && { weapon: 'melee' }) }, { timeoutSec: FIGHT_SEC, brave: true })
        p.killed++
        p.empty = 0
        c.saveProgress()
        await pickUp(c, evidence?.onGround)
        continue
      } catch (e) {
        if (!nothingHere(e)) throw e
      }
      if (!p.start || p.empty >= EMPTY_LEGS || p.legs >= MAX_LEGS) break
      if (!p.told) c.tell('附近沒看到，我在周圍繞一繞找')
      p.told = true
      const angle = 2 * Math.PI * (p.legs++ % CORNERS) / CORNERS
      p.empty++
      c.saveProgress()
      const y = Math.floor((await c.state())?.pos?.[1] ?? p.start[1])
      await tryWalk([Math.round(p.start[0] + RING * Math.cos(angle)), y, Math.round(p.start[2] + RING * Math.sin(angle))], 16)
    }
    if (p.start && (p.legs || p.killed)) {
      const now = await c.state()
      if (now?.pos && now.dim === p.dim && Math.hypot(now.pos[0] - p.start[0], now.pos[2] - p.start[2]) > 24) await tryWalk(p.start, 4, 300)
    }
    if (have < count) throw fail('HUNT_SHORT', { item, target, gained: have, count, killed: p.killed })
    return { item, target, gained: have, killed: p.killed }

    /** A corner in a lake or inside a hill is no reason to stop looking. */
    async function tryWalk(pos, range, timeoutSec = LEG_SEC) {
      try {
        await walk(c, { pos, range }, { timeoutSec, budget: undefined })
      } catch (e) {
        if (!nothingHere(e)) throw e
      }
    }
  },
})
