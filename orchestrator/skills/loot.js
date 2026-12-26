// Hunting for what a creature drops. The number in the bag counts, not the number of kills, and when there is no such
// creature around she walks a ring around the spot she started from until one turns up.
import { ActionError, fail } from '../errors.js'
import { countOf } from '../items.js'
import { dist } from '../memory.js'
import { DROPS } from '../loot.js'

const RING = 56
const CORNERS = 8
const EMPTY_LEGS = 12 // corners in a row without a creature
const MAX_LEGS = 40
const MAX_KILLS = 80
const LEG_SEC = 90
const FIGHT_SEC = 600
// These hit hard: three blows in two seconds have killed her in iron armour. Whether the others nearby join in is not
// known for sure (/entities does not say who is angry), so staying out of crowds is a precaution
const CROWD = 12 // blocks: these could join in
const MOST_AT_ONCE = 2
const FIT = 16 // of 20 health, before the next fight
const REST_SEC = 90
const ALWAYS_ALONE = new Set(['enderman', 'blaze'])
const PUMPKIN = 'carved_pumpkin' // with this on her head endermen do not mind being looked at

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
    const careful = ALWAYS_ALONE.has(target)

    /** The one with the fewest others around it, the nearest of those. False when all of them stand in crowds, undefined when none is there. */
    const pick = async () => {
      const r = await c.ctx.bridge.look?.('/entities?range=160')
      if (!r?.ok) return target
      const all = r.entities.filter(e => e.type === target && !e.refuse)
      if (!all.length) return undefined
      if (all.some(e => !e.pos || !e.uuid)) return target
      const [best] = all.map(e => ({ e, crowd: all.filter(o => o !== e && dist(o.pos, e.pos) <= CROWD).length })).sort((a, b) => a.crowd - b.crowd || a.e.dist - b.e.dist)
      return best.crowd < MOST_AT_ONCE ? best.e.uuid : false
    }

    /** Eats and waits until she is fit for a fight. Fails when that does not happen: another fight would kill her. */
    const rest = async () => {
      const until = Date.now() + (c.restMs ?? REST_SEC * 1000)
      for (let ate = false, told = false; ;) {
        const now = await c.state()
        if (!(now?.hp < FIT)) return
        if (!told) c.tell('我先補一下血再打')
        told = true
        if (Date.now() > until) throw fail('TOO_WEAK', { item, gained: await got(), hp: Math.round(now.hp) })
        if (!ate && now.food < 20) {
          ate = true
          await c.act('eat', {}).catch(e => { if (!(e instanceof ActionError)) throw e })
        } else {
          await new Promise(resolve => setTimeout(resolve, Math.min(1000, c.restMs ?? 1000)))
          ate = now.food >= 18 // hungry again: healing takes food
          c.ctx.check()
        }
      }
    }

    const wear = async id => c.act('equip', { item: id }).catch(e => { if (!(e instanceof ActionError)) throw e })
    if (target === 'enderman' && s?.inv?.[PUMPKIN] && !p.helmet) {
      p.helmet = s.armor?.find(id => /_helmet$/.test(id)) ?? 'none'
      c.saveProgress()
      await wear(PUMPKIN)
    }

    const got = async () => Math.max(0, countOf((await c.state())?.inv, item) - p.had)

    let have
    while ((have = await got()) < count && p.killed < MAX_KILLS) {
      try {
        let one = target
        if (careful) {
          await rest()
          one = await pick()
          p.crowd = one === false
          if (!one) throw fail('NO_TARGET', { target })
        }
        // Arrows never hit an enderman
        const { evidence } = await c.act('attack', { target: one, count: 1, ...(target === 'enderman' && { weapon: 'melee' }) }, { timeoutSec: FIGHT_SEC, brave: true })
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
    if (p.helmet && p.helmet !== 'none') await wear(p.helmet)
    if (have < count) throw fail('HUNT_SHORT', { item, target, gained: have, count, killed: p.killed, ...(p.crowd && { crowd: true }) })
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
