// Hunting for what a creature drops. The number in the bag counts, not the number of kills, and when there is no such
// creature around she walks a ring around the spot she started from until one turns up.
import { ActionError, fail } from '../errors.js'
import { countOf } from '../items.js'
import { dist } from '../memory.js'
import { CLEAR, COVER_BLOCKS, COVER_NEEDS, coverSpot, nookSpot, reachFrom } from '../cover.js'
import { DROPS } from '../loot.js'

const RING = 56
const CORNERS = 8
const EMPTY_LEGS = 12 // corners in a row without a creature
const MAX_LEGS = 40
const MAX_KILLS = 80
const LEG_SEC = 90
const FIGHT_SEC = 600
// These hit hard: three blows in two seconds have killed her in iron armour. Whether the others nearby join in is not
// known for sure (/entities does not say who is angry), but a sword also hits those beside its target, and that is how
// she died: she took on one that stood alone, it teleported, and she followed it back to the others
const CROWD = 12 // blocks: these could join in
const TOO_NEAR = 8 // blocks: she lets go of one that gets this near to another
// Against a single one she does not turn round, however badly hurt: it teleports after her and hits her in the back, and
// she has died that way with four health of it to go
const CLOSE = 6 // blocks: this one can be what hits her
const BLOW = 2 // health
const FIT = 18 // of 20 health, before the next fight
const REST_SEC = 90
const ALWAYS_ALONE = new Set(['enderman', 'blaze'])
const PUMPKIN = 'carved_pumpkin' // with this on her head endermen do not mind being looked at

const nothingHere = e => e instanceof ActionError && /^(NO_TARGET|NAV_|TIMEOUT|CMD_TIMEOUT)/.test(e.err.code)

/** From protocol 8 on the body can fight without leaving its place, tells who is angry, and finds a warped forest. */
const holds = c => (c.ctx.bridge?.protocol ?? 1) >= 8
const FOREST = '扭曲森林'
const NAMED = /^(?!.*(緋紅|紅色|crimson)).*(扭曲|森林|終界使者|小黑|warped)/i
const SPOTS = 8 // places where she puts up a cover before she gives up
const STUCK_MS = 25000
const LOOK = 28
const BELOW = 4
const HOLD_SEC = 30
const ONE_SEC = 90 // for one of them: an angry one that cannot get to her keeps the body waiting for good
const CALM_SEC = 45 // they forget after 20 to 40 seconds
const GATE = 40
const BESIDE = 5 // she can hit it, or in a moment
const AROUND = 16 // so near, an angry one has her as soon as she steps out
const ROUNDS = 3 // of fighting on against one that stays angry and does not come
const FLOOR = 6 // blocks up or down: more than that and it stands on another floor
const level = (e, pos) => !e.pos || !pos || Math.abs(e.pos[1] - pos[1]) <= FLOOR
const FURTHER = 16 // blocks: less is not worth looking again

/** Eats and waits until she is fit for a fight. Fails when that does not happen: another fight would kill her. */
async function rest(c, { item, got, attacked = async () => null }) {
  const until = Date.now() + (c.restMs ?? REST_SEC * 1000)
  for (let ate = false, told = false; ;) {
    const now = await c.state()
    if (!(now?.hp < FIT) || await attacked(now)) return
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

export function lootSkills({ walk, pickUp, obtain, travel }) {
  return {
    async hunt_item(c, { item, count = 1, nether }) {
      const target = DROPS[item]
      if (!target) throw fail('NO_DROP', { item })
      if (target === 'enderman' && holds(c)) return fromCover(c, { item, target, count, nether })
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

      /** The nearest one that stands alone. False when there are only groups, undefined when none is there. */
      const pick = async () => {
        const r = await c.ctx.bridge.look?.('/entities?range=160')
        if (!r?.ok) return target
        const all = r.entities.filter(e => e.type === target && !e.refuse)
        if (!all.length) return undefined
        if (all.some(e => !e.pos || !e.uuid)) return target
        return all.filter(e => !all.some(o => o !== e && dist(o.pos, e.pos) <= CROWD)).sort((a, b) => a.dist - b.dist)[0]?.uuid ?? false
      }

      /** Whether to let go of this one, asked during the fight. */
      const letGo = uuid => async () => {
        const r = await c.ctx.bridge.look('/entities?range=48')
        const all = r?.ok ? r.entities.filter(e => e.type === target && e.pos) : []
        const it = all.find(e => e.uuid === uuid)
        return it && all.some(o => o !== it && dist(o.pos, it.pos) <= TOO_NEAR) ? 'crowd' : null
      }

      /** Set to the one that is hitting her while she rests or walks away. It has to be fought, whatever stands around it. */
      let onHer = null
      const underAttack = () => {
        let last = null
        return async ({ hp }) => {
          const hit = last !== null && hp < last - BLOW
          last = hp
          if (!hit) return null
          const r = await c.ctx.bridge.look('/entities?range=16')
          const it = r?.ok && r.entities.filter(e => e.type === target && e.uuid && e.dist <= CLOSE).sort((a, b) => a.dist - b.dist)[0]
          if (it) onHer = it.uuid
          return it ? 'attacked' : null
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
        let from = null
        try {
          let one = target
          if (careful) {
            if (!onHer) await rest(c, { item, got, attacked: underAttack() })
            one = onHer ?? await pick()
            p.crowd = one === false
            if (!one) throw fail('NO_TARGET', { target })
            from = (await c.state())?.pos?.map(Math.floor)
          }
          // Arrows never hit an enderman
          const { evidence } = await c.act('attack', { target: one, count: 1, ...(target === 'enderman' && { weapon: 'melee' }) }, { timeoutSec: FIGHT_SEC, brave: true, ...(one !== target && one !== onHer && { stopWhen: letGo(one) }) })
          onHer = null
          p.killed++
          p.empty = 0
          c.saveProgress()
          await pickUp(c, evidence?.onGround)
          continue
        } catch (e) {
          onHer = null
          if (e instanceof ActionError && e.err.code === 'PULLED_BACK') {
            // Back to where she stood: if it comes after her, it is alone there
            p.crowd = true
            p.empty++
            c.saveProgress()
            if (from) await tryWalk(from, 2, 30, true)
            if (p.empty < EMPTY_LEGS) continue
          } else if (!nothingHere(e)) throw e
        }
        if (!p.start || p.empty >= EMPTY_LEGS || p.legs >= MAX_LEGS) break
        const words = p.crowd ? '牠們都擠在一起，我在周圍找落單的' : '附近沒看到，我在周圍繞一繞找'
        if (p.told !== words) c.tell(words)
        p.told = words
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
      async function tryWalk(pos, range, timeoutSec = LEG_SEC, brave = false) {
        try {
          await walk(c, { pos, range }, { timeoutSec, budget: undefined, ...(brave && { brave, stopWhen: underAttack() }) })
        } catch (e) {
          if (!nothingHere(e) && !(onHer && e instanceof ActionError)) throw e
        }
      }
    },
  }

  /** Pearls the player's way: in the warped forest, from under a roof that endermen are too tall for. */
  async function fromCover(c, a) {
    try {
      return await underRoof(c, a)
    } catch (e) {
      if (!(e instanceof ActionError) || e.err.action === 'retry') throw e
      // Whatever went wrong, she does not stay in the Nether, and nothing she built does
      try {
        await takeDown(c)
        await goBack(c)
        if (e.err.evidence) e.err.evidence.back = true
      } catch (e2) {
        if (!(e2 instanceof ActionError)) throw e2
      }
      throw e
    }
  }

  /** Through a portal. She can get stuck against its frame when she comes from the side: then a few steps away and again. */
  async function cross(c, a) {
    for (let tries = 0; ; tries++) {
      let still = null
      const stuck = ({ pos, dim }) => {
        if (!still || still.dim !== dim || Math.hypot(pos[0] - still.pos[0], pos[2] - still.pos[2]) > 1.5) still = { pos, dim, at: Date.now() }
        return Date.now() - still.at > (c.stuckMs ?? STUCK_MS) ? 'stuck' : null
      }
      try {
        return await c.act('goto', a, { budget: undefined, stopWhen: stuck })
      } catch (e) {
        if (!(e instanceof ActionError) || e.err.code !== 'PULLED_BACK' || tries >= 3) throw e
        const { at, blocks } = await around(c)
        const steps = (reachFrom(blocks, at) ?? []).filter(p => dist(p, at) >= 3 && dist(p, at) <= 7)
        const pos = steps[Math.floor(steps.length * (tries + 0.5) / 4)]
        if (pos) await c.act('goto', { pos, range: 0 }, { timeoutSec: 20 }).catch(e2 => { if (!nothingHere(e2)) throw e2 })
      }
    }
  }

  async function goBack(c) {
    const { start, dim } = c.progress
    const s = await c.state()
    if (start && s?.pos && (s.dim !== dim || dist(s.pos, start) > 4)) await (dim && s.dim !== dim ? cross : travel)(c, { pos: start, range: 4, ...(dim && { dim }) })
  }

  async function underRoof(c, { item, target, count, nether }) {
    const p = c.progress
    const s = await c.state()
    p.had ??= countOf(s?.inv, item)
    p.start ??= s?.pos?.map(Math.floor)
    p.dim ??= s?.dim
    p.killed ??= 0
    p.spots ??= 0
    p.placed ??= []
    c.saveProgress()
    const got = async () => Math.max(0, countOf((await c.state())?.inv, item) - p.had)
    const angry = async (anywhere = false, within = Infinity) => {
      // An angry one was with her from 58 blocks away within five seconds
      const [r, now] = [await c.ctx.bridge.look('/entities?range=64'), await c.state()]
      return !!r?.ok && r.entities.some(e => e.type === target && e.angry && (e.dist ?? 0) <= within && (anywhere || level(e, now?.pos)))
    }
    // Waiting goes on only while none is close: standing idle next to one, she walks out to it in the end
    const settle = (anywhere, sec) => calm(c, async () => await angry(anywhere) && !await angry(false, BESIDE), sec)
    let rounds = 0
    const besieged = async () => {
      await settle(false)
      return await angry(false, AROUND) && rounds++ < ROUNDS
    }

    // After a stop she goes on under the roof that is there: its stones are not in her bag, and out in the open she would die
    const there = p.spot && p.spot.dim === s?.dim
    if (!there) p.spot = null
    if (!there && await got() < count) {
      // Without one she could not take the roof down again
      if (!Object.keys(s?.inv ?? {}).some(id => /_pickaxe$/.test(id) && s.inv[id] > 0)) await obtain(c, { item: 'stone_pickaxe', count: 1 })
      if (!blockOf(await c.state())) await obtain(c, { item: 'cobblestone', count: COVER_NEEDS })
      if (nether) await toForest(c)
    }
    let have
    while ((have = await got()) < count && p.spots < SPOTS && p.killed < MAX_KILLS) {
      if (!p.spot && await angry()) { // before the roof is up it would have her
        const s = await c.state()
        if (p.gate && p.gate.dim === s?.dim && dist(s.pos, p.gate.pos) <= GATE) await c.act('goto', { pos: p.gate.pos, range: 2 }, { timeoutSec: LEG_SEC, brave: true }).catch(e => { if (!nothingHere(e)) throw e })
        await calm(c, angry)
      }
      const nook = p.spot ? null : await findNook(c, target, await angry())
      const center = nook ?? await putUp(c, target)
      if (center) {
        p.stood = true
        await c.act('goto', { pos: center, range: 0 })
        await rest(c, { item, got })
        for (let done = false; ;) {
          try {
            await c.act('attack', { target, count: 1, weapon: 'melee', hold: true, waitSec: HOLD_SEC }, { timeoutSec: ONE_SEC, brave: true })
            p.killed++
            p.drops = true
            rounds = 0
            c.saveProgress()
            if (await angry()) continue // out there it would have her
            await settle(true, 10) // one on another floor may still come down
            if (await angry()) continue
          } catch (e) {
            if (!nothingHere(e)) throw e
            if (await besieged()) continue // under the roof they do not get her
            done = true
          }
          // While she holds her place the body leaves the drops where they fall
          if (p.drops) await collect(c, center)
          if (await got() >= count || p.killed >= MAX_KILLS) done = true
          if (done && !(await angry(false, AROUND) && rounds++ < ROUNDS)) break // one may have turned on her while she picked up
          done = false
          await c.act('goto', { pos: center, range: 0 })
          await rest(c, { item, got })
        }
        await takeDown(c)
        if (await got() >= count) continue
      }
      p.spots++
      c.saveProgress()
      if (p.spots >= SPOTS) break
      if (nook) continue // the roof next, from here
      if (!await moveOn(c, target)) break
    }
    await takeDown(c)
    await goBack(c)
    if (have < count) throw fail('HUNT_SHORT', { item, target, gained: have, count, killed: p.killed, ...(nether && { nether }), ...(!p.stood && { noSpot: true }), ...(p.left?.length && { left: p.left }) })
    return { item, target, gained: have, killed: p.killed, ...(p.left?.length && { left: p.left }) }
  }

  async function collect(c, pos) {
    await c.act('pickup', { pos, range: 6 }).catch(e => { if (!nothingHere(e)) throw e })
    c.progress.drops = false
    c.saveProgress()
  }

  /** Waits until none of them is after her any more. */
  async function calm(c, angry, sec = CALM_SEC) {
    const until = Date.now() + Math.min(c.calmMs ?? Infinity, sec * 1000)
    while (Date.now() < until && await angry()) {
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, (c.calmMs ?? 4000) / 4)))
      c.ctx.check()
    }
  }

  function blockOf(s) {
    return COVER_BLOCKS.find(id => (s?.inv?.[id] ?? 0) >= COVER_NEEDS)
  }

  /**
   * Looking for the forest from far away does not work: without a way there the body gives up. From a place that the
   * player marked, or where she found it before, it is only a few steps.
   */
  async function toForest(c) {
    const p = c.progress
    const known = Object.entries(c.memory.world?.waypoints ?? {}).filter(([name, w]) => w.dim === 'the_nether' && NAMED.test(name))
      .sort(([, x], [, y]) => (y.at ?? 0) - (x.at ?? 0))[0]?.[1]
    const lost = e => {
      if (!(e instanceof ActionError) || !/^(NO_TARGET|NAV_|STALLED|TIMEOUT|CMD_TIMEOUT)/.test(e.err.code)) throw e
      throw new ActionError(fail('NO_FOREST', { why: e.err.code, known: !!known }).err, e)
    }
    const here = await c.state()
    if (here?.dim !== 'the_nether') {
      await travel(c, { dim: 'the_nether' })
      const now = await c.state()
      p.gate = now?.pos && { pos: now.pos.map(Math.floor), dim: now.dim }
      c.saveProgress()
    }
    if (known) await travel(c, { pos: known.pos, range: 8 }).catch(lost)
    else c.tell(`到地獄了，我找一下${FOREST}`)
    const { evidence } = await c.act('explore', { find: 'warped_forest', radius: 128 }, { budget: undefined }).catch(lost)
    const pos = evidence?.pos?.map(Math.floor)
    if (!pos) return
    await travel(c, { pos, range: 1 }).catch(lost) // all the way: the last steps can lie in a tunnel
    if (!known) c.memory.setWaypoint?.(FOREST, pos, 'the_nether')
  }

  /** The ground around her, and where the ones she sees are, the nearest first. */
  async function around(c, target) {
    const at = (await c.state()).pos.map(Math.floor)
    const r = await c.ctx.bridge.look(`/blocks?from=${at.map((v, i) => v - (i === 1 ? BELOW : LOOK))}&to=${at.map((v, i) => v + (i === 1 ? BELOW : LOOK))}&states=1`)
    if (!r?.ok) throw fail('BODY_OFFLINE')
    const seen = await c.ctx.bridge.look('/entities?range=64')
    const mobs = (seen?.ok ? seen.entities : []).filter(e => e.type === target && e.pos && level(e, at)).sort((a, b) => a.dist - b.dist).map(e => e.pos)
    return { at, blocks: r, mobs }
  }

  /** Where she has not been yet, only over ground she can walk on: in the Nether a bridge leads out over lava. False when there is nothing left. */
  async function moveOn(c, target) {
    const { at, blocks, mobs } = await around(c, target)
    const [near] = mobs
    const been = c.progress.been ?? []
    const room = p => Math.min(...been.map(q => dist(p, q)), dist(p, at))
    const far = (reachFrom(blocks, at) ?? []).filter(p => room(p) >= FURTHER && !mobs.some(q => dist(p, q) < CLEAR))
    if (!far.length) return false
    const [pos] = near ? far.sort((a, b) => dist(a, near) - dist(b, near)) : far.sort((a, b) => room(b) - room(a))
    try {
      const { placed = [] } = await c.act('goto', { pos, range: 1 }, { timeoutSec: LEG_SEC })
      c.progress.placed.unshift(...placed.map(x => x.pos)) // what the body put under her feet goes with the roof
    } catch (e) {
      if (!nothingHere(e)) throw e
    }
    return true
  }

  /** A low tunnel in reach, each one once. With an angry one outside also a second time: walking past it is worse. */
  async function findNook(c, target, again) {
    const p = c.progress
    const { at, blocks, mobs } = await around(c, target)
    const pos = nookSpot(blocks, at, { not: again ? [] : p.nooks ?? [], away: mobs })
    if (pos) p.nooks = [...(p.nooks ?? []), pos]
    return pos
  }

  /** Returns where to stand, or null when there is no even ground here. */
  async function putUp(c, target) {
    const p = c.progress
    if (p.spot) { // from before a stop: finished, or gone on with
      if (await build(c, p.spot)) return p.spot.center
      await takeDown(c)
    }
    if (!blockOf(await c.state())) { // used up on the way
      if ((await c.state())?.dim === 'the_nether') await c.act('gather', { blocks: ['netherrack'], item: 'netherrack', count: COVER_NEEDS })
      else await obtain(c, { item: 'cobblestone', count: COVER_NEEDS })
    }
    const { at, blocks, mobs } = await around(c, target)
    p.been = [...(p.been ?? []), at]
    const spot = coverSpot(blocks, at, { not: p.bad ?? [], away: mobs })
    if (!spot) return null
    p.spot = { ...spot, dim: (await c.state())?.dim }
    c.saveProgress()
    if (await build(c, p.spot)) return spot.center
    p.bad = [...(p.bad ?? []), spot.center]
    await takeDown(c)
    return null
  }

  async function standing(c, pos) {
    const r = await c.ctx.bridge.look(`/blocks?from=${pos}&to=${pos}&states=1`)
    return COVER_BLOCKS.includes(r?.palette?.[r.data?.[0] ?? 0]?.match(/^[^[]+/)?.[0])
  }

  /** Puts up what is missing of it. False when that does not work here. */
  async function build(c, { center, post, roof, beside }) {
    const p = c.progress
    const todo = []
    for (const pos of [...post, ...roof]) if (!await standing(c, pos)) todo.push(pos)
    const step = todo.some(pos => dist(pos, roof[0]) === 0)
    const { inv = {} } = (await c.state()) ?? {}
    const item = COVER_BLOCKS.filter(id => inv[id] >= todo.length + (step ? 1 : 0)).sort((a, b) => inv[b] - inv[a])[0]
    if (todo.length && !item) return false
    const put = async pos => {
      if (!p.placed.some(q => dist(q, pos) === 0)) p.placed.push(pos) // first, so that a stop in between does not leave it standing
      c.saveProgress()
      if (!await standing(c, pos)) await c.act('place_block', { item, pos })
    }
    try {
      for (const pos of todo.filter(q => post.some(x => dist(x, q) === 0))) await put(pos)
      if (step) {
        await put(center)
        await c.act('goto', { pos: [center[0], center[1] + 1, center[2]], range: 0 })
        await put(roof[0])
        await c.act('goto', { pos: beside, range: 0 })
      }
      for (const pos of todo.filter(q => roof.slice(1).some(x => dist(x, q) === 0))) await put(pos)
      if (!await takeBack(c, center)) return false
      p.placed = p.placed.filter(q => dist(q, center) > 0)
      c.saveProgress()
      return true
    } catch (e) {
      if (!(e instanceof ActionError)) throw e
      return false
    }
  }

  /** Digs up one block she put there. False when it is still standing. */
  async function takeBack(c, pos) {
    if (!await standing(c, pos)) return true
    try {
      const { evidence } = await c.act('dig_block', { pos })
      await pickUp(c, evidence?.onGround)
      return true
    } catch (e) {
      if (!(e instanceof ActionError)) throw e
      return false
    }
  }

  /** Takes back what she put there, the last one first. What she cannot get at is told in the end. */
  async function takeDown(c) {
    const p = c.progress
    while (p.placed.length) {
      const pos = p.placed.at(-1)
      if (!await takeBack(c, pos)) p.left = [...(p.left ?? []), pos]
      p.placed.pop()
      c.saveProgress()
    }
    p.spot = null
    c.saveProgress()
  }
}
