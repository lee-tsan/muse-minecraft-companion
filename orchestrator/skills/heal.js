// Before she goes out to a fight: is she fit for it? If not she eats and waits, and when that does not help she stays.
import { ActionError, fail } from '../errors.js'
import { isMonster } from '../mobs.js'

export const BLOW = 2 // health
const FIT = 18 // of 20 health, for those that have killed her in iron armour
export const FIT_ANY = 14 // for any other monster
const HEALS = 18 // food: below this no health comes back by itself
const REST_SEC = 90
const REACH = 6 // blocks: from further away it is an archer, and going for one while weak has killed her

/**
 * Eats and waits until she is fit for a fight. Fails when that does not happen: another fight would kill her.
 * patient: waits the whole time even without food, for a place that is safer than the way out of it.
 */
export async function rest(c, { item, got = () => 0, killed, fit = FIT, patient = false, attacked = async () => null }) {
  const until = Date.now() + (c.restMs ?? REST_SEC * 1000)
  for (let ate = false, told = false, hungry = 0; ;) {
    const now = await c.state()
    if (!(now?.hp < fit) || await attacked(now)) return
    if (Date.now() > until || hungry > 1) throw fail('TOO_WEAK', { item, gained: await got(), killed, hp: Math.round(now.hp) })
    if (!ate && now.food < 20) {
      ate = true
      const code = await c.act('eat', {}).then(() => null, e => {
        if (!(e instanceof ActionError)) throw e
        return e.err.code
      })
      // Nothing to eat and too hungry to heal: waiting is no use
      if (!patient && code === 'MISSING_MATERIAL' && now.food < HEALS) hungry++
      else hungry = 0
    } else {
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, c.restMs ?? 1000)))
      ate = now.food >= HEALS // hungry again: healing takes food
      c.ctx.check()
    }
    if (!told && !hungry) {
      c.tell('我先補一下血再打')
      told = true
    }
  }
}

/** For `attacked`: true once a blow lands and one of the kind she is after is near. Anything else is for her reflexes. */
export function struck(c, foe) {
  let last = null
  return async ({ hp }) => {
    const hit = last !== null && hp < last - BLOW
    last = hp
    if (!hit) return false
    const r = await c.ctx.bridge.look(`/entities?range=${REACH}`)
    return !!r?.ok && r.entities.some(e => (foe === 'hostile' ? isMonster(e.type) : e.type === foe) && e.dist <= REACH)
  }
}
