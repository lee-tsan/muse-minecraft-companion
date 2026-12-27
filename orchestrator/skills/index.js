import { cropLabel } from '../crops.js'
// The skills behind the capability names. Each one turns a short order into body actions and reports real evidence.
//
// A skill gets (c, args). `c` is a SkillContext: c.act(), c.state(), c.memory, c.requester, c.speaker and
// c.progress, a small JSON object that survives a retry, a suspension and a restart, so that nothing is done twice.
import { ActionError, DIM_LABEL, Interrupted, fail } from '../errors.js'
import { SMELT, countOf, gatherTarget, idsOf, isEasy, isKept, itemLabel, looseLabel, pickaxeFor, planObtain, smeltInputs } from '../items.js'
import { dist } from '../memory.js'
import { WORK, lifeChange } from '../villagers.js'
import { isMonster, mobLabel } from '../mobs.js'
import { FOOD, STRUCTURE_LABEL } from '../life.js'
import { enchantText } from '../gear.js'
import { storageSkills } from './storage.js'
import { lootSkills } from './loot.js'
import { FIT_ANY, rest, struck } from './heal.js'
import { villageSkills } from './village.js'
import { shutGates } from './gates.js'

const OBTAIN_SEC = 25
const OBTAIN_RANGE = 16
const STACK = 64
const OBTAIN_ROUNDS = 8
const IN_SIGHT = 24
const MAX_TRIPS = 6
const TRIP_SEC = 900
const SPILL_RANGE = 16
const HARVEST_RANGE = 24
const HARVEST_SEC = 1200
const WALKS = new Set(['goto', 'come', 'give_item', 'follow', 'guard', 'build_portal', 'fly'])
const FIGHT_SEC = 600
const PORTAL_DRIFT = 8

/**
 * Repeats fn(left) until `total` is reached, counting what really changed in the inventory, even when an action fails
 * or is interrupted halfway. `sign` is +1 for getting items and -1 for handing them over.
 */
async function counted(c, name, total, ids, sign, fn) {
  const left = () => total - (c.progress[name] ?? 0)
  const add = delta => {
    const n = ids.reduce((sum, id) => sum + sign * (delta?.inv?.[id] ?? 0), 0)
    c.progress[name] = (c.progress[name] ?? 0) + Math.max(0, n)
    c.saveProgress()
  }
  if (left() <= 0) return total
  try {
    const r = await fn(left())
    add(r.delta)
    return c.progress[name]
  } catch (e) {
    if (e instanceof ActionError || e instanceof Interrupted) add(e.delta)
    throw e
  }
}

const isContainer = name => /chest|barrel|shulker_box/.test(name ?? '')

/** Containers to try: the one that was named, the one the player looks at, known ones, then those next to the player. */
function containers(c, { pos, wanted, spill = false }) {
  // A full chest that was named: the known ones next to it, as in a store room
  if (pos) return spill ? [pos, ...c.memory.chests(pos).filter(x => dist(x.pos, pos) > 0 && dist(x.pos, pos) <= SPILL_RANGE && (!wanted || wanted(x))).map(x => x.pos)] : [pos]
  const list = []
  const add = p => {
    p = c.memory.chestAt(p)?.pos ?? p
    if (!list.some(q => dist(p, q) === 0)) list.push(p)
  }
  const { lookBlock, nearContainers = [] } = c.speaker ?? {}
  const known = c.memory.chests(c.here).filter(x => !wanted || wanted(x))
  const maybe = p => {
    const k = c.memory.chestAt(p)
    return !k || !wanted || wanted(k) // never opened: worth a look
  }
  if (lookBlock && isContainer(lookBlock.name) && maybe(lookBlock.pos)) add(lookBlock.pos)
  known.forEach(x => add(x.pos))
  nearContainers.filter(n => isContainer(n.name) && maybe(n.pos)).forEach(n => add(n.pos))
  return list
}

/** Tries containers until fn() says it is enough. Two halves that turn out to be one large chest are opened once. */
async function eachChest(c, list, enough, codes, fn) {
  const seen = new Set()
  let last
  for (const pos of list) {
    if (enough()) break
    const real = () => (c.memory.chestAt(pos)?.pos ?? pos).join()
    if (seen.has(real())) continue
    try {
      await fn(pos)
    } catch (e) {
      if (!codes.includes(e.err?.code)) throw e
      last = e
    }
    seen.add(real())
  }
  return last
}

async function useChest(c, cmd, args, opts) {
  try {
    const r = await c.act(cmd, args, opts)
    if (r.evidence?.container) c.memory.updateChest(r.evidence.container, args.pos)
    return r
  } catch (e) {
    if (e.err?.evidence?.container) c.memory.updateChest(e.err.evidence.container, args.pos)
    if (e.err?.code === 'NO_CHEST') c.memory.forgetChest(args.pos)
    throw e
  }
}

/** The body uses a crafting table nearby or makes one from planks. When there are no planks either, they are made first. */
async function craft(c, args, opts) {
  try {
    return await c.act('craft', args, opts)
  } catch (e) {
    if (!lacks(e, 'crafting_table')) throw e
    await skills.obtain(c, { item: 'crafting_table', count: 1 })
    return c.act('craft', args, opts)
  }
}

const lacks = (e, item) => e.err?.code === 'MISSING_MATERIAL' && e.err.evidence?.need?.[0]?.item === item

/** Mines something. Without the right pickaxe she makes one first. */
async function mine(c, item, n) {
  const t = gatherTarget(item)
  // From protocol 6 on the body plants a sapling where each tree stood, unless the player said not to
  const noReplant = life(c) && c.memory?.world?.noReplant
  const go = async () => {
    const r = await c.act('gather', { blocks: t.blocks, count: n, ...(t.item && { item: t.item }), ...(noReplant && { replant: false }) })
    if (r.evidence?.replanted) c.progress.replanted = (c.progress.replanted ?? 0) + r.evidence.replanted
    return r
  }
  try {
    return await go()
  } catch (e) {
    const tool = pickaxeFor(item)
    if (e.err?.code !== 'MISSING_TOOL' || !tool) throw e
    c.tell(`要先有${itemLabel(tool)}，我做一把`)
    await skills.obtain(c, { item: tool, count: 1 })
    return go()
  }
}

/** Takes and crafts what planObtain() worked out. False when things have changed and it has to be worked out again. */
async function prepare(c, steps, near) {
  const budget = c.budget(OBTAIN_SEC)
  for (const step of steps) {
    if (step.op === 'craft') {
      try {
        await c.act('craft', { item: step.item, count: step.count }, { budget })
      } catch (e) {
        if (e.err?.code === 'NAV_NO_PATH' && c.progress.start && !c.progress.climbed) {
          // At the bottom of her own mine there is no room for a table: back to where she started
          c.progress.climbed = true
          await c.act('goto', { pos: c.progress.start, range: 2, dig: true })
          return false
        }
        if (!lacks(e, 'crafting_table')) throw e
        await skills.obtain(c, { item: 'crafting_table', count: 1 })
        return false
      }
      continue
    }
    let left = step.count
    for (const x of near) {
      const n = Math.min(left, c.memory.chestAt(x.pos)?.items[step.item] ?? 0)
      if (n <= 0) continue
      const r = await useChest(c, 'take', { pos: x.pos, items: [step.item], count: n }, { budget })
      left -= r.delta?.inv?.[step.item] ?? n
    }
    if (left > 0) throw fail('MISSING_MATERIAL', { need: [{ item: step.item, count: left }] })
  }
  return true
}

const HOP = 80
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])

/** From protocol 4 on, the body flies with an elytra, and goto takes boats unless told `boat: false`. */
const flies = c => (c.ctx.bridge?.protocol ?? 1) >= 4
const FLY_FAR = 150
const ROCKETS = 2

/** Far away, in a world with a sky, with an elytra and rockets: flying beats walking. */
async function worthFlying(c, to) {
  if (!flies(c) || !to) return false
  const s = await c.state()
  if (!s?.pos || s.dim === 'the_nether' || flat(s.pos, to) < FLY_FAR) return false
  const wings = (s.inv?.elytra ?? 0) > 0 || JSON.stringify(s.armor ?? []).includes('elytra')
  return wings && (s.inv?.firework_rocket ?? 0) >= ROCKETS
}

/** fly, with what went wrong in words a player can act on. */
async function fly(c, a) {
  if (!flies(c)) throw fail('FLY_UNSUPPORTED')
  try {
    return await c.act('fly', { pos: a.pos, ...(a.range && { range: a.range }) }, { budget: undefined })
  } catch (e) {
    if (e.err?.code === 'MISSING_MATERIAL') throw new ActionError({ ...e.err, ...fail('NO_WINGS', e.err.evidence).err }, e)
    if (e.err?.code === 'BLOCKED') throw new ActionError({ ...e.err, ...fail('FLY_BLOCKED', e.err.evidence).err }, e)
    throw e
  }
}

/** goto, and when there is no way to a place far off, in stretches of `HOP` blocks. Far off, she flies when she can. */
async function walk(c, a, opts) {
  if (await worthFlying(c, a.pos)) {
    c.tell('有點遠，我用鞘翅飛過去')
    try {
      return await fly(c, { pos: a.pos, range: Math.max(a.range ?? 1, 3) })
    } catch (e) {
      if (!(e instanceof ActionError)) throw e // walking is the way left
    }
  }
  try {
    return await c.act('goto', a, opts)
  } catch (e) {
    const s = await c.state()
    if (e.err?.code !== 'NAV_NO_PATH' || !s?.pos) throw e
    const giveUp = (err, pos, hops) => new ActionError({ ...err, evidence: { ...err.evidence, target: a.pos, dist_left: Math.round(dist(pos, a.pos)), hops } }, e)
    let pos = s.pos, hops = 0
    if (flat(pos, a.pos) <= HOP) throw giveUp(e.err, pos, 0)
    while (flat(pos, a.pos) > HOP) {
      const part = HOP / flat(pos, a.pos)
      try {
        await c.act('goto', { pos: pos.map((v, i) => Math.floor(v + (a.pos[i] - v) * part)), range: 15 }, opts)
      } catch (e2) {
        throw e2 instanceof ActionError ? giveUp(e2.err, (await c.state())?.pos ?? pos, hops) : e2
      }
      hops++
      const now = (await c.state())?.pos ?? pos
      if (flat(now, a.pos) > flat(pos, a.pos) - HOP / 4) throw giveUp(e.err, now, hops)
      pos = now
    }
    return c.act('goto', a, opts)
  }
}

/** Runs fn(), which needs that villager in sight. When they are not, she first goes to where they were seen last. */
async function nearVillager(c, who, fn) {
  const before = await c.findVillager(who) // they may be out of sight by the time she gets there
  try {
    return await fn()
  } catch (e) {
    if (e.err?.code !== 'NO_VILLAGER') throw e
    const v = await c.findVillager(who) ?? before
    const more = err => new ActionError({ ...err, evidence: { ...err.evidence, villager: v?.name ?? who, last_seen: v ? { pos: v.pos.map(Math.floor), sec_ago: v.sec_ago } : null } }, e)
    if (!v) throw more(e.err)
    try {
      await walk(c, { pos: v.pos.map(Math.floor), range: 4 })
      return await fn()
    } catch (e2) {
      throw e2 instanceof ActionError && /^(NO_VILLAGER|NAV_)/.test(e2.err.code) ? more(e2.err) : e2
    }
  }
}

/**
 * Runs fn(), which needs the player in sight. When they are too far away, she first goes to where they are, or to where
 * she saw them last. They may walk on meanwhile, so this is repeated.
 */
async function nearPlayer(c, player, fn) {
  for (let trip = 0; ; trip++) {
    try {
      return await fn()
    } catch (e) {
      const noWay = e.err?.code === 'NAV_NO_PATH'
      if (!noWay && (e.err?.code !== 'PLAYER_OUT_OF_RANGE' || trip >= MAX_TRIPS)) throw e
      const s = await c.state()
      const at = await c.locate(player)
      if (noWay) { // for example on top of a tree
        const near = at && !at.guess && s?.pos && Math.hypot(at.pos[0] - s.pos[0], at.pos[2] - s.pos[2]) <= IN_SIGHT
        throw near ? new ActionError({ ...e.err, evidence: { ...e.err.evidence, near: true } }, e) : e
      }
      if (!at || !s?.pos) throw new ActionError({ ...e.err, evidence: { ...e.err.evidence, player, where: 'unknown: not in the game, or out of sight for too long' } }, e)
      if (at.dim && s.dim && at.dim !== s.dim) {
        if (!portals(c) || trip >= 2) throw fail('PLAYER_OUT_OF_RANGE', { dim: at.dim })
        c.tell(`你在${DIM_LABEL[at.dim] ?? '別的世界'}，我過去找你`)
        await c.act('goto', { dim: at.dim, pos: at.pos.map(Math.floor), range: IN_SIGHT }, { budget: undefined })
        continue
      }
      const far = Math.hypot(at.pos[0] - s.pos[0], at.pos[2] - s.pos[2])
      if (at.guess && (trip || far <= IN_SIGHT)) throw e // looked there already
      if (!trip) c.tell(at.guess ? '我看不到你，先去剛剛看到你的地方找' : `你離我 ${Math.round(far)} 格，我走過去`)
      await walk(c, { pos: at.pos.map(Math.floor), range: at.guess ? 3 : IN_SIGHT }, { timeoutSec: TRIP_SEC, budget: undefined })
    }
  }
}

const resolveKind = target => (/^\d+$|^[0-9a-f]{8}-/i.test(target) ? null : target)

const skills = {
  /** Following means joining in as well: what the player attacks, she attacks. guard: false is only walking along. */
  async follow(c, { player, ...args }) {
    c.setBase(player, args)
    return { player }
  },

  guard: (c, a) => skills.follow(c, a),

  /** named: the player said the name of this villager in the game. name: what to call the target. */
  async attack(c, { count: want = 1, name, named, ...a }) {
    const ok = named || c.lifeOk?.targets?.includes(a.target)
    const gained = {}
    let type
    // The target can be an id or a uuid, and without one it is what the player looks at
    const near = a.target && !resolveKind(a.target) ? await c.ctx.bridge.look?.('/entities?range=64') : null
    const foe = a.target ? resolveKind(a.target) ?? near?.entities?.find(e => [e.uuid, String(e.id)].includes(String(a.target)))?.type : c.speaker?.lookEntity?.type
    // One at a time, so that a retry does not kill too many
    while ((c.progress.killed ?? 0) < want) {
      if (!named && isMonster(foe)) await rest(c, { fit: FIT_ANY, killed: c.progress.killed ?? 0, attacked: struck(c, foe) })
      const { evidence } = await c.act('attack', { ...a, count: 1, ...(ok && { confirmed: true }) }, { timeoutSec: FIGHT_SEC, brave: true }).catch(e => {
        if (e.err?.code !== 'NO_TARGET') throw e
        throw new ActionError({ ...e.err, evidence: { ...e.err.evidence, target: name ?? a.target, killed: c.progress.killed ?? 0 } }, e)
      })
      c.progress.killed = (c.progress.killed ?? 0) + 1
      c.saveProgress()
      type = evidence?.type
      const more = await pickUp(c, evidence?.onGround)
      for (const got of [evidence?.gained ?? {}, more.picked_up]) for (const [id, n] of Object.entries(got)) gained[id] = (gained[id] ?? 0) + n
    }
    return { killed: c.progress.killed, target: type ?? a.target ?? null, ...(name && { label: name }), gained }
  },

  async come(c, a) {
    return (await nearPlayer(c, a.player, () => c.act('come', { player: a.player }))).evidence
  },

  async go_waypoint(c, a) {
    const w = c.memory.findWaypoint(a.name)
    if (!w) throw fail('UNKNOWN_WAYPOINT', { name: a.name })
    const dim = (await c.state())?.dim
    if (w.dim && dim && w.dim !== dim) return skills.goto(c, { dim: w.dim, pos: w.pos, range: 2 })
    return (await walk(c, { pos: w.pos, range: 2 })).evidence
  },

  async set_waypoint(c, a) {
    const pos = c.speaker?.pos ?? c.here
    if (!pos) throw fail('PLAYER_OUT_OF_RANGE')
    if (!c.memory.setWaypoint(a.name, pos, (await c.state())?.dim)) throw fail('WAYPOINTS_FULL')
    return { name: a.name, pos }
  },

  async give_item(c, a) {
    const inv = (await c.state())?.inv ?? {}
    const given = c.progress.given ?? 0
    const have = countOf(inv, a.item)
    if (!have && !given) throw fail('MISSING_MATERIAL', { need: [{ item: a.item, count: a.count ?? 1 }] })
    const total = Math.min(a.count ?? STACK, have + given)
    for (const id of idsOf(a.item)) {
      const left = total - (c.progress.given ?? 0)
      if (left <= 0 || !inv[id]) continue
      // Count per item, so that "give me wood" may mix oak and birch
      const before = c.progress.given ?? 0
      await counted(c, 'given', before + Math.min(left, inv[id]), [id], -1, async n => {
        const r = await nearPlayer(c, a.player, () => c.act('give_item', { player: a.player, item: id, count: n }))
        if (r.evidence?.pickedUp === false) c.progress.onGround = true
        return r
      })
    }
    return { item: a.item, given: c.progress.given, short: a.count ? Math.max(0, a.count - c.progress.given) : 0, ...(c.progress.onGround && { onGround: true }) }
  },

  async take(c, a) {
    const total = a.count ?? STACK
    const ids = idsOf(a.item)
    const tryList = containers(c, { pos: a.pos, wanted: x => countOf(x.items, a.item) > 0 })
    if (!tryList.length) throw fail(c.memory.chests().length ? 'MISSING_MATERIAL' : 'NO_CHEST', { need: [{ item: a.item, count: total }] })
    const last = await eachChest(c, tryList, () => (c.progress.taken ?? 0) >= total, ['MISSING_MATERIAL', 'CHEST_BLOCKED', 'NO_CHEST'],
      pos => counted(c, 'taken', total, ids, 1, n => useChest(c, 'take', { pos, items: ids, count: n })))
    const taken = c.progress.taken ?? 0
    if (!taken) throw last ?? fail('MISSING_MATERIAL', { need: [{ item: a.item, count: total }] })
    // Asking for an exact number and getting less is a failure. "Take some torches" is not.
    if (a.count && taken < a.count) throw fail('MISSING_MATERIAL', { need: [{ item: a.item, count: a.count - taken }], taken })
    return { item: a.item, gained: taken }
  },

  async store(c, a) {
    const inv = (await c.state())?.inv ?? {}
    const ids = a.item ? idsOf(a.item).filter(id => inv[id]) : Object.keys(inv).filter(id => !isKept(id))
    const have = ids.reduce((n, id) => n + inv[id], 0)
    const stored = c.progress.stored ?? 0
    if (!have && !stored) {
      if (!a.item) return { stored: 0 }
      throw fail('MISSING_MATERIAL', { need: [{ item: a.item, count: a.count ?? 1 }] })
    }
    const total = Math.min(a.count ?? Infinity, have + stored)
    const tryList = containers(c, { pos: a.pos, wanted: x => !x.full, spill: true })
    if (!tryList.length) throw fail('NO_CHEST')
    const last = await eachChest(c, tryList, () => (c.progress.stored ?? 0) >= total, ['CHEST_FULL', 'CHEST_BLOCKED', 'NO_CHEST'],
      pos => counted(c, 'stored', total, ids, -1, async n => {
        const r = await useChest(c, 'store', { pos, items: ids, count: n })
        const at = r.evidence?.container?.pos ?? pos
        if (!(c.progress.into ??= []).some(p => dist(p, at) === 0)) c.progress.into.push(at)
        return r
      }))
    if ((c.progress.stored ?? 0) < total) throw last ?? fail('CHEST_FULL')
    return { item: a.item, stored: c.progress.stored, ...(c.progress.into?.length > 1 && { into: c.progress.into }) }
  },

  async harvest(c, a) {
    // Called from far away: the field is where the player is
    const at = c.speaker?.pos
    const here = (await c.state())?.pos
    if (at && here && !a.from && dist(at, here) > (a.range ?? HARVEST_RANGE) / 2) await walk(c, { pos: at.map(Math.floor), range: 4 }, { timeoutSec: TRIP_SEC, budget: undefined })
    const { evidence } = await c.act('harvest', { range: HARVEST_RANGE, ...a }, { timeoutSec: HARVEST_SEC }).catch(e => {
      if (e.err?.code !== 'NO_TARGET') throw e
      throw new ActionError({ ...e.err, evidence: { ...e.err.evidence, crop: a.crop ?? null } }, e)
    })
    return { ...evidence, crop: a.crop ?? null }
  },

  async plant(c, a) {
    return (await c.act('plant', a, { timeoutSec: HARVEST_SEC })).evidence
  },

  async gather(c, a) {
    const t = gatherTarget(a.item)
    if (!t) throw fail('BAD_ARGS', { item: a.item }, 'cannot be mined; craft it, smelt it or take it from a chest')
    const total = a.count ?? 16
    await counted(c, 'gained', total, t.counts, 1, n => mine(c, a.item, n))
    return { item: t.item ?? a.item, label: t.label, gained: c.progress.gained, ...(c.progress.replanted && { replanted: c.progress.replanted }) }
  },

  /**
   * Ends with `count` in the inventory. Wood, stone and dirt are fetched on the way. Anything else that is missing is
   * reported. Every round starts from what is really there, so it also goes on correctly after an interruption.
   */
  async obtain(c, a) {
    const count = a.count ?? 1
    for (let round = 0; round < OBTAIN_ROUNDS; round++) {
      const s = await c.state()
      if (!s) throw fail('NOT_IN_WORLD')
      c.progress.start ??= s.pos
      const near = c.memory.chests(s.pos).filter(x => !x.stale && dist(x.pos, s.pos) <= OBTAIN_RANGE)
      const stock = {}
      for (const x of near) for (const [id, n] of Object.entries(x.items)) stock[id] = (stock[id] ?? 0) + n
      const { steps, missing } = planObtain(a.item, count, s.inv, stock)
      if (missing.length) {
        if (!missing.every(m => isEasy(m.item))) throw fail('MISSING_MATERIAL', { item: a.item, need: missing })
        for (const m of missing) {
          const n = m.count + (m.item === 'log' && !s.inv.crafting_table ? 1 : 0) // a crafting table takes one more
          c.tell(`${looseLabel(m.item)}不夠，我先去弄 ${n} 個`)
          await mine(c, m.item, n)
        }
        continue
      }
      if (!await prepare(c, steps, near)) continue
      const have = countOf((await c.state())?.inv, a.item)
      if (have < count) throw fail('VERIFY_MISMATCH', { item: a.item, have, want: count })
      return { item: a.item, have }
    }
    throw fail('CMD_TIMEOUT', { item: a.item })
  },

  async smelt(c, a) {
    const inputs = smeltInputs(a.item)
    if (!inputs.length) throw fail('BAD_ARGS', { item: a.item }, 'cannot be smelted')
    const inv = (await c.state())?.inv ?? {}
    if (!c.progress.total) {
      const input = inputs.find(id => inv[id])
      const have = inv[input] ?? 0
      if (have < (a.count ?? 1)) throw fail('MISSING_MATERIAL', { need: [{ item: input ?? inputs[0], count: (a.count ?? 1) - have }] })
      Object.assign(c.progress, { input, total: a.count ?? have })
    }
    // When it goes on after an interruption, the rest may be in the furnace and not in the bag. The body finds it there.
    const { input, total } = c.progress
    const out = SMELT[input]
    await counted(c, 'smelted', total, [out], 1, async n => {
      const go = () => c.act('smelt', { item: input, count: n })
      try {
        return await go()
      } catch (e) {
        if (!lacks(e, 'furnace')) throw e
        await skills.obtain(c, { item: 'furnace', count: 1 })
        return go()
      }
    })
    return { item: out, gained: c.progress.smelted }
  },

  async sleep(c) {
    const already_day = (await c.state())?.day === true
    return { ...(await c.act('sleep', {})).evidence, ...(already_day && { already_day }) }
  },

  async craft(c, a) {
    await counted(c, 'made', a.count ?? 1, [a.item], 1, n => craft(c, { item: a.item, count: n })) // a retry makes only what is missing
    return { item: a.item, gained: c.progress.made }
  },

  async eat(c, a) {
    return (await c.act('eat', a)).evidence
  },

  /** Doors, beds and torches of a drawn building are not in the schematic: she puts them in afterwards. */
  async build_schematic(c, a) {
    const extras = c.memory.designs[a.file]?.extras ?? []
    if (!c.progress.origin) {
      c.progress.origin = a.origin ?? (await c.state()).pos.map(Math.floor)
      c.saveProgress()
    }
    const origin = c.progress.origin
    // Building again would clear the door out of its hole
    if (!c.progress.built) {
      c.progress.built = await build(c, { ...a, origin })
      c.saveProgress()
    }
    for (let i = c.progress.placed ?? 0; i < extras.length; i++) {
      const { item, at, facing, face } = extras[i]
      const turn = !/torch$/.test(item) && { facing, ...(face && { state: { face } }) } // the side of a torch cannot be chosen
      await skills.place_block(c, { item, pos: at.map((v, j) => v + origin[j]), ...turn })
      c.progress.placed = i + 1
      c.saveProgress()
    }
    return { ...c.progress.built, ...(extras.length && { by_hand: extras.length }) }
  },
}
const SCAFFOLD = /^(dirt|cobblestone|netherrack|stone)$/
/**
 * Baritone can stop for good, for example when she stands in the very cell that she has to fill. Then she steps off to
 * another corner outside the building and goes on. Building again only fills what is missing.
 */
async function build(c, a) {
  const [w, , l] = c.memory.designs[a.file]?.size ?? [1, 1, 1]
  const [x, y, z] = a.origin
  const corners = [[x - 2, y, z - 2], [x + w + 1, y, z + l + 1], [x + w + 1, y, z - 2], [x - 2, y, z + l + 1]]
  const used = Object.keys(c.memory.designs[a.file]?.materials ?? {}).filter(i => !SCAFFOLD.test(i))
  let bag = '', same = 0
  for (let n = 0; ; n++) {
    try {
      return (await c.act('build_schematic', a, { stallMs: c.stallMs })).evidence
    } catch (e) {
      if (e.err?.code !== 'STALLED') throw e
      const s = await c.state()
      // Scaffolding uses up dirt and stone without getting the building any further
      const now = JSON.stringify(used.length ? used.map(i => s?.inv?.[i] ?? 0) : s?.inv)
      same = now === bag ? same + 1 : 0
      bag = now
      if (same >= corners.length || n >= 15) {
        const left = Object.fromEntries(used.map(i => [i, s?.inv?.[i] ?? 0]).filter(([, k]) => k))
        throw fail('STALLED', { ...e.err.evidence, pos: s?.pos, tries: n + 1, still_in_bag: left })
      }
      try {
        await c.act('goto', { pos: corners[n % corners.length], range: 2 })
      } catch (e2) {
        if (!/^NAV_/.test(e2.err?.code ?? '')) throw e2 // no way to that corner: try from here, then the next one
      }
    }
  }
}

// Primitives for L2 go straight to the body
for (const cmd of ['equip', 'use_item']) {
  skills[cmd] = async (c, a) => (await c.act(cmd, a)).evidence
}
skills.goto = async (c, { boat, ...a }) => {
  if (boat !== undefined && flies(c)) a.boat = boat // an older body does not know it
  if (!a.dim) {
    if (!a.pos) throw fail('BAD_ARGS', null, 'goto needs pos or dim')
    return (await walk(c, a)).evidence
  }
  const s = await c.state()
  if (s?.dim === a.dim) {
    if (!a.pos) return { dim: a.dim, already: true }
    return (await walk(c, { pos: a.pos, ...(a.range && { range: a.range }) })).evidence
  }
  if (!portals(c)) throw fail('PORTALS_UNSUPPORTED', { dim: a.dim })
  // The body finds the portals itself and takes as long as that needs
  return (await c.act('goto', a, { budget: undefined })).evidence
}

/** From protocol 3 on, goto takes dim and the body goes through portals. */
const portals = c => (c.ctx.bridge?.protocol ?? 1) >= 3

skills.fly = async (c, a) => (await fly(c, a)).evidence

/** From protocol 5 on, the body digs tunnels, clears ground and sorts chests. */
const chores = c => (c.ctx.bridge?.protocol ?? 1) >= 5
const CHORE_SEC = 1800
async function dig(c, cmd, a) {
  if (!chores(c)) throw fail('CHORES_UNSUPPORTED')
  try {
    return (await c.act(cmd, a, { timeoutSec: CHORE_SEC })).evidence
  } catch (e) {
    const code = { BLOCKED: 'DIG_BLOCKED', BAD_ARGS: cmd === 'tunnel' ? 'TUNNEL_UNLOADED' : 'CLEAR_TOO_BIG' }[e.err?.code]
    if (code) throw new ActionError({ ...e.err, ...fail(code, e.err.evidence).err }, e)
    throw e
  }
}
skills.tunnel = (c, a) => dig(c, 'tunnel', a)
skills.clear_area = (c, a) => dig(c, 'clear_area', a)
skills.sort_chests = async (c, a) => {
  if (!chores(c)) throw fail('CHORES_UNSUPPORTED')
  try {
    const { evidence } = await c.act('sort_chests', a, { timeoutSec: CHORE_SEC })
    const at = a.pos ?? (await c.state())?.pos
    if (at) c.memory?.staleChests(at, a.range ?? 8)
    return evidence
  } catch (e) {
    if (e.err?.code === 'NO_CHEST') throw new ActionError({ ...e.err, ...fail('FEW_CHESTS', e.err.evidence).err }, e)
    throw e
  }
}

Object.assign(skills, storageSkills({ useChest, walk, obtain: (c, a) => skills.obtain(c, a), place: (c, a) => skills.place_block(c, a) }))
Object.assign(skills, lootSkills({ walk, pickUp, obtain: (c, a) => skills.obtain(c, a), travel: (c, a) => skills.goto(c, a) }))

/** From protocol 6 on: animals, fishing, standing guard, picking things up and looking for structures. */
const life = c => (c.ctx.bridge?.protocol ?? 1) >= 6
const recode = (e, code, evidence = e.err?.evidence) => new ActionError({ ...e.err, ...fail(code, evidence).err }, e)
/** Runs `act`; when it fails with one of `codes`, puts that right with `fix` and tries once more. */
async function lacking(act, codes, fix) {
  try {
    return (await act()).evidence
  } catch (e) {
    if (!codes.includes(e.err?.code)) throw e
    await fix(e)
    return (await act()).evidence
  }
}
const PENS = new Set(['breed', 'shear', 'milk'])
function lifeSkill(cmd, run) {
  skills[cmd] = async (c, a) => {
    if (!life(c)) throw fail('LIFE_UNSUPPORTED')
    return PENS.has(cmd) ? shutGates(c, () => run(c, a)) : run(c, a)
  }
}
lifeSkill('breed', async (c, a) => {
  const animal = a.animal.replace(/^minecraft:/, '')
  const need = 2 * (a.pairs ?? 1)
  try {
    return await lacking(() => c.act('breed', a), ['MISSING_MATERIAL'], async e => {
      // What it eats may be in a chest she knows
      const food = FOOD[animal] ?? []
      const stored = item => c.memory.chests().filter(x => !x.stale).reduce((s, x) => s + countOf(x.items, item), 0)
      const item = food.find(f => stored(f) > 0)
      if (!item) throw recode(e, 'NO_FOOD', { animal, food })
      c.tell(`我身上沒有${mobLabel(animal)}吃的，先去箱子拿${itemLabel(item)}`)
      await skills.take(c, { item, count: Math.min(need, stored(item)) })
    })
  } catch (e) {
    if (e.err?.code === 'NO_TARGET') throw recode(e, 'FEW_ANIMALS', { ...e.err.evidence, animal, range: a.range ?? 16 })
    throw e
  }
})
lifeSkill('shear', async (c, a) => {
  try {
    return await lacking(() => c.act('shear', a), ['MISSING_TOOL'], async () => {
      c.tell('我沒有剪刀，先做一把')
      await skills.obtain(c, { item: 'shears', count: 1 })
    })
  } catch (e) {
    if (e.err?.code === 'NO_TARGET') throw recode(e, 'NO_SHEEP')
    throw e
  }
})
lifeSkill('milk', async (c, a) => {
  try {
    return await lacking(() => c.act('milk', a), ['MISSING_MATERIAL'], async () => {
      c.tell('我的空桶不夠，先做')
      await skills.obtain(c, { item: 'bucket', count: a.count ?? 1 })
    })
  } catch (e) {
    if (e.err?.code === 'NO_TARGET') throw recode(e, 'NO_MILK_ANIMAL', { ...e.err.evidence, animal: a.animal ?? null })
    throw e
  }
})
lifeSkill('fish', async (c, a) => {
  try {
    return await lacking(() => c.act('fish', a), ['MISSING_TOOL'], async () => {
      c.tell('我沒有釣竿，先做一根')
      await skills.obtain(c, { item: 'fishing_rod', count: 1 })
    })
  } catch (e) {
    const code = { NO_TARGET: 'NO_WATER', BLOCKED: 'FISH_BLOCKED' }[e.err?.code]
    throw code ? recode(e, code) : e
  }
})
// Monsters are what standing guard is about, so it does not wait for them to go away
lifeSkill('stand_guard', async (c, a) => (await c.act('stand_guard', a, { brave: true })).evidence)
lifeSkill('pickup', async (c, a) => {
  try {
    return (await c.act('pickup', a)).evidence
  } catch (e) {
    if (e.err?.code === 'NO_TARGET') throw recode(e, 'NOTHING_THERE')
    throw e
  }
})
lifeSkill('explore', async (c, a) => {
  const label = STRUCTURE_LABEL[a.find]
  try {
    const { evidence } = await c.act('explore', a)
    const dim = (await c.state())?.dim
    if (c.memory?.world && evidence?.pos) {
      c.memory.world.found = [...(c.memory.world.found ?? []), { find: a.find, pos: evidence.pos.map(Math.floor), dim, at: Date.now() }].slice(-50)
      c.memory.save?.('world')
    }
    return { ...evidence, find: a.find, label }
  } catch (e) {
    if (e.err?.code === 'NO_TARGET') throw recode(e, 'NOT_FOUND', { ...e.err.evidence, label })
    throw e
  }
})

/** From protocol 7 on: bone meal and enchanting. */
const gear = c => (c.ctx.bridge?.protocol ?? 1) >= 7
const stored = (c, item) => (c.memory?.chests?.() ?? []).filter(x => !x.stale).reduce((n, x) => n + countOf(x.items, item), 0)
function gearSkill(cmd, run) {
  skills[cmd] = async (c, a) => {
    if (!gear(c)) throw fail('GEAR_UNSUPPORTED')
    return run(c, a)
  }
}
gearSkill('bone_meal', async (c, a) => {
  try {
    return await lacking(() => c.act('bone_meal', a), ['MISSING_MATERIAL'], async e => {
      const want = Math.min(a.count ?? 32, 64)
      const inChests = stored(c, 'bone_meal')
      if (inChests > 0) {
        c.tell('我身上沒有骨粉，先去箱子拿')
        return skills.take(c, { item: 'bone_meal', count: Math.min(want, inChests) })
      }
      const bones = countOf((await c.state())?.inv, 'bone') + stored(c, 'bone')
      if (!bones) throw recode(e, 'NO_BONE_MEAL')
      c.tell('我身上沒有骨粉，先用骨頭做')
      await skills.obtain(c, { item: 'bone_meal', count: Math.min(want, bones * 3) })
    })
  } catch (e) {
    if (e.err?.code === 'NO_TARGET') throw recode(e, 'NOTHING_TO_GROW')
    throw e
  }
})
gearSkill('enchant', async (c, a) => {
  try {
    return await lacking(() => c.act('enchant', a), ['MISSING_MATERIAL'], async e => {
      const need = e.err?.evidence?.need ?? []
      const lapis = need.find(x => x.item === 'lapis_lazuli')
      if (need.some(x => x.item === 'enchanting_table')) throw recode(e, 'NO_ENCHANT_TABLE')
      if (!lapis) throw recode(e, 'NOT_CARRIED', { item: a.item })
      const inChests = stored(c, 'lapis_lazuli')
      if (!inChests) throw recode(e, 'NO_LAPIS', { need: lapis.count })
      c.tell('我身上沒有青金石，先去箱子拿')
      await skills.take(c, { item: 'lapis_lazuli', count: Math.min(inChests, 9) })
    })
  } catch (e) {
    if (e.err?.code === 'BAD_ARGS') throw recode(e, 'ALREADY_ENCHANTED', { item: a.item })
    throw e
  }
})
/** Only the brain adds this, right after the player said yes in the game to a portal right here. */
skills.build_portal = async c => {
  const here = (await c.state())?.pos
  // Pushed away meanwhile, for example by a fight: that is not the place the player agreed to
  if (!c.portalOk?.pos || !here || dist(here, c.portalOk.pos) > PORTAL_DRIFT) throw fail('NEEDS_CONFIRMATION', { why: 'portal' })
  return (await c.act('build_portal', { confirmed: true })).evidence
}
/** Walks after what fell down: { picked_up, left_on_ground } */
async function pickUp(c, onGround = []) {
  const picked_up = {}, left_on_ground = {}
  if (!onGround.length) return { picked_up, left_on_ground }
  const before = (await c.state())?.inv ?? {}
  try {
    for (const { pos } of onGround.slice(0, 3)) await c.act('goto', { pos, range: 1 })
    await new Promise(resolve => setTimeout(resolve, c.pickUpMs))
  } catch (e) {
    if (!(e instanceof ActionError)) throw e
  }
  const now = (await c.state())?.inv ?? {}
  for (const id of new Set(onGround.map(d => d.item))) {
    const fell = onGround.filter(d => d.item === id).reduce((n, d) => n + d.count, 0)
    const got = Math.min(fell, Math.max(0, (now[id] ?? 0) - (before[id] ?? 0)))
    if (got) picked_up[id] = (picked_up[id] ?? 0) + got
    if (got < fell) left_on_ground[id] = fell - got
  }
  return { picked_up, left_on_ground }
}
/** The body waits for what falls down but does not walk after it. */
skills.dig_block = async (c, a) => {
  const { gained = {}, onGround, ...rest } = (await c.act('dig_block', a)).evidence ?? {}
  const { picked_up, left_on_ground } = await pickUp(c, onGround)
  for (const [id, n] of Object.entries(gained)) picked_up[id] = (picked_up[id] ?? 0) + n
  return { ...rest, picked_up, ...(Object.keys(left_on_ground).length && { left_on_ground }) }
}
skills.place_block = async (c, { facing, state, ...a }) => {
  const want = { ...state, ...(facing && { facing }) }
  return (await c.act('place_block', { ...a, ...(Object.keys(want).length && { state: want }) })).evidence
}
skills.register_building = async c => (await c.act('register_building', {})).evidence

// Villagers. `confirmed` is added only after the player said yes in the game to exactly this plan.
// A yes to one villager's question does not count for another question.
const confirmed = (c, cmd, args) => {
  if (!c.lifeOk) return {}
  const now = c.dialogue(), asked = c.lifeOk.dialogue
  if (cmd === 'villager_answer' && (now?.id !== asked?.id || now?.question !== asked?.question)) return {}
  return lifeChange({ cmd, args }, { dialogue: now }) ? { confirmed: true } : {}
}
skills.villager_answer = async (c, a) => (await c.act('villager_answer', { ...a, ...confirmed(c, 'villager_answer', a) })).evidence
skills.villager_talk = async (c, a) => (await nearVillager(c, a.villager, () => c.act('villager_talk', a))).evidence
skills.villager_command = async (c, a) => {
  const { evidence } = await nearVillager(c, a.villager, () => c.act('villager_command', { ...a, ...confirmed(c, 'villager_command', a) }))
  if (!WORK.has(a.command)) return evidence
  // Without the right tool they agree and give up a moment later
  await new Promise(resolve => setTimeout(resolve, c.workCheckMs))
  c.ctx.check()
  const id = evidence?.villager?.id
  const v = (await c.ctx.bridge.villagers())?.villagers.find(x => (id ? x.id === id : x.name === a.villager))
  if (v?.job === 'none') throw fail('VILLAGER_REFUSED', { villager: v.name, command: a.command, gave_up: true })
  return { ...evidence, job: v?.job ?? null }
}
skills.villager_gift = async (c, a) => {
  let evidence
  await counted(c, 'given', a.count ?? 1, [a.item], -1, async n => { // a retry gives only what is left
    const r = await nearVillager(c, a.villager, () => c.act('villager_gift', { ...a, count: n, ...confirmed(c, 'villager_gift', a) }))
    evidence = r.evidence
    return r
  })
  const after = evidence?.villager?.hearts, change = evidence?.heartsDelta
  return { ...evidence, accepted: true, given: c.progress.given, ...(Number.isFinite(after) && Number.isFinite(change) && { hearts_before: after - change, hearts_after: after }) }
}

Object.assign(skills, villageSkills({
  walk, obtain: (c, a) => skills.obtain(c, a), shear: (c, a) => skills.shear(c, a), place: (c, a) => skills.place_block(c, a), talk: (c, a) => skills.villager_talk(c, a),
  // Not villager_gift: that one counts what one order gave in all
  gift: async (c, a) => (await nearVillager(c, a.villager, () => c.act('villager_gift', a))).evidence,
}))

export const hasSkill = cmd => Object.hasOwn(skills, cmd)

/** What a skill sees: the running task's tools plus the world. One per call, because `progress` belongs to the call. */
export class SkillContext {
  constructor(ctx, { memory, requester, speaker, here, progress, saveProgress = () => {}, tell = () => {}, locate = async () => null, lifeOk = null, portalOk = false, dialogue = () => null, findVillager = async () => null, workCheckMs = 6000, stallMs = 45000, pickUpMs = 800, gifts = null, budget }) {
    Object.assign(this, { lifeOk, portalOk, dialogue, findVillager, workCheckMs, stallMs, pickUpMs, gifts, ctx, memory, requester, speaker, here, progress, saveProgress, tell, locate, stepBudget: budget })
  }

  async act(cmd, args, opts = {}) {
    // Finding a way out may take the body minutes of digging, with limits of its own
    // The player said not to take a boat: that holds for every walk
    const noBoat = a => (a.boat === undefined && this.memory?.world?.noBoat && (this.ctx.bridge?.protocol ?? 1) >= 4 ? { ...a, boat: false } : a)
    const run = (what, a) => this.ctx.act(what, what === 'goto' ? noBoat(a) : a, { budget: WALKS.has(what) ? undefined : this.stepBudget, ...opts })
    try {
      const r = await run(cmd, args)
      if (r.evidence?.brokeOut?.some(b => b.notRestored?.length || b.notRestored > 0)) this.tell('我剛剛被關住，挖開了幾格才出來，有的沒辦法放回去')
      return r
    } catch (e) {
      // Shut in: walking gets her out, and then the same thing works
      if (e.err?.code !== 'NAV_NO_PATH' || !e.err.evidence?.shutIn || !args.pos || /^(goto|come)$/.test(cmd)) throw e
      try {
        await run('goto', { pos: args.pos, range: 3 })
      } catch (e2) {
        throw e2 instanceof ActionError ? e : e2
      }
      return run(cmd, args)
    }
  }

  budget(sec) {
    const b = this.ctx.budget(sec)
    if (this.stepBudget) b.leftMs = Math.min(b.leftMs, this.stepBudget.leftMs)
    return b
  }

  setBase(player, args) {
    this.ctx.arbiter.setBase(player, args)
  }

  async state() {
    const s = await this.ctx.bridge.state()
    this.ctx.check()
    if (s?.pos) this.here = s.pos
    return s
  }
}

/** Runs a skill and repeats it while the failure is a passing one, at most `retries` times. */
export async function runSkill(c, { cmd, args }, { retries = 2, delayMs = 500, onRetry } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await skills[cmd](c, args)
    } catch (e) {
      if (!(e instanceof ActionError) || e.err.action !== 'retry' || attempt >= retries) throw e
      onRetry?.(e.err, attempt + 1)
      await new Promise(resolve => setTimeout(resolve, delayMs))
      c.ctx.check()
    }
  }
}

const LABEL = { follow: '跟隨', guard: '護衛', attack: '打', hunt_item: '打', expand_store: '在倉庫加箱子', add_beds: '在村子擺床', invite_adventurer: '邀請冒險者', come: '過去找你', go_waypoint: '去', set_waypoint: '記地點', give_item: '拿給你', harvest: '收成', plant: '種', store: '放進箱子', take: '從箱子拿', gather: '採', obtain: '準備', smelt: '燒', sleep: '睡覺', eat: '吃東西', goto: '走過去', craft: '合成', equip: '換裝備', use_item: '使用', dig_block: '挖方塊', place_block: '放方塊', build_schematic: '照圖蓋', villager_talk: '跟村民聊天', villager_answer: '回答村民', villager_command: '請村民做事', villager_gift: '送村民', register_building: '登記房子', build_portal: '蓋地獄門', fly: '飛過去', tunnel: '挖隧道', clear_area: '清空那塊地', sort_chests: '整理箱子', sort_store: '整理倉庫', move_to_store: '把箱子搬到倉庫', breed: '餵動物', shear: '剪羊毛', milk: '擠奶', fish: '釣魚', stand_guard: '站崗', pickup: '撿東西', explore: '找地方', bone_meal: '用骨粉催熟', enchant: '附魔' }

/** "從箱子拿 火把 10 個", for talking to the player. */
export function describeCall({ cmd, args = {} }) {
  if (cmd === 'goto' && args.dim) return `去${DIM_LABEL[args.dim]}`
  const what = args.name ?? (args.target && mobLabel(args.target)) ?? (args.item ? itemLabel(args.item) : args.file) ?? ''
  return `${LABEL[cmd] ?? cmd}${what && ` ${what}`}${args.count ? ` ${args.count} ${args.target ? '隻' : '個'}` : ''}`
}

const sum = bag => Object.values(bag ?? {}).reduce((s, x) => s + x, 0)
/** "生鱈魚 3 個、鮭魚 1 個 等 5 樣": the biggest first. */
const things = (bag, top = 4) => {
  const all = Object.entries(bag ?? {}).filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1])
  return all.slice(0, top).map(([k, x]) => `${itemLabel(k)} ${x} 個`).join('、') + (all.length > top ? ` 等 ${all.length} 樣` : '')
}

/** Where each kind of thing is now, and what did not work out. */
function reportStore(cmd, ev) {
  if (ev?.empty) return '那些箱子是空的，沒有東西要搬'
  const by = new Map() // kinds that share a chest are told together
  for (const [k, list] of Object.entries(ev?.places ?? {})) {
    const at = list.slice(0, 3).map(p => p.join(', ')).join(' 和 ') + (list.length > 3 ? ` 等 ${list.length} 箱` : '')
    by.set(at, [...(by.get(at) ?? []), k])
  }
  const where = [...by].map(([p, kinds]) => `${kinds.join('、')}在 ${p}`).join('；')
  const did = cmd === 'sort_store'
    ? ev?.moved ? `倉庫整理好了，${ev.chests} 個箱子之間搬了 ${ev.moved} 個東西` : '倉庫本來就分類好了'
    : `搬好了，${ev?.moved ?? 0} 個東西放進倉庫了${ev?.tidied && !ev.stay ? '，倉庫裡原本的也一起分類好了' : ''}`
  const trouble = [
    (ev?.full || ev?.short) && '倉庫的箱子不夠放，要再多幾個箱子',
    ev?.full && '放不下的我放回原來的箱子了',
    ev?.stay && `有 ${ev.stay} 樣還沒歸位`,
    sum(ev?.left) && `我身上還有 ${things(ev.left)}放不下`,
    ev?.kept?.length && `${ev.kept.slice(0, 3).map(itemLabel).join('、')}我沒動，怕跟我自己的弄混`,
    ev?.skipped?.length && `有 ${ev.skipped.length} 個箱子打不開或走不到`,
  ].filter(Boolean)
  return `${did}${where ? `。${where}` : ''}${trouble.length ? `。不過${trouble.join('，')}` : ''}`
}

/** What to say when a short errand is done. Null when there is nothing worth saying. */
export function reportCall({ cmd }, ev) {
  const what = ev?.label ?? (ev?.item ? itemLabel(ev.item) : '')
  switch (cmd) {
    case 'gather': return `好了，${what}採到 ${ev.gained} 個${ev.replanted ? `，補種了 ${ev.replanted} 棵樹苗` : ''}`
    case 'smelt': return `燒好了，有 ${ev.gained} 個${what}`
    case 'obtain': return `${what}準備好了，身上有 ${ev.have} 個`
    case 'take': return `拿到 ${ev.gained} 個${what}了`
    case 'store': return ev.stored ? `放好了，一共 ${ev.stored} 個` : '身上沒有要放的東西'
    case 'give_item': {
      const ground = ev.onGround ? '東西在你旁邊的地上，記得撿' : null
      return ev.short ? `我只有 ${ev.given} 個${what}，都給你了${ground ? `，${ground}` : ''}` : ground
    }
    case 'attack': return `打倒${ev.killed > 1 ? ` ${ev.killed} 隻` : ''}${ev.label ?? (ev.target ? mobLabel(ev.target) : '那隻')}了`
    case 'hunt_item': return `打到 ${ev.gained} 個${itemLabel(ev.item)}了，一共打倒 ${ev.killed} 隻${mobLabel(ev.target)}${ev.left?.length ? `。有 ${ev.left.length} 塊搭頂的石頭沒拆掉，在 ${ev.left[0].join(', ')} 旁邊` : ''}`
    case 'harvest': {
      const n = Object.values(ev?.harvested ?? {}).reduce((s, x) => s + x, 0)
      const kinds = Object.entries(ev?.harvested ?? {}).map(([k, x]) => `${cropLabel(k)} ${x} 株`).join('、')
      return n ? `收好了，收了${kinds}${ev.replanted ? `，補種了 ${ev.replanted} 株` : ''}${ev.notReplanted?.length ? `，有 ${ev.notReplanted.length} 格沒種回去` : ''}` : '田裡沒有熟的作物'
    }
    case 'plant': return ev?.planted ? `種好了，種了 ${ev.planted} 格` : null
    case 'goto': return ev?.already ? `我已經在${DIM_LABEL[ev.dim]}了` : ev?.through?.length ? `到${DIM_LABEL[ev.dim] ?? '那邊'}了` : null
    case 'build_portal': return '門蓋好了'
    case 'fly': return ev?.flight ? `到了，用了 ${ev.flight.rockets} 支煙火` : null
    case 'tunnel':
    case 'clear_area': {
      const got = Object.entries(ev?.gained ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, x]) => `${itemLabel(k)} ${x} 個`).join('、')
      return `${cmd === 'tunnel' ? '隧道挖好了' : '清好了'}，一共挖掉 ${ev?.removed ?? 0} 格${got ? `，撿到${got}` : ''}`
    }
    case 'sort_chests': {
      const moved = Object.values(ev?.moved ?? {}).reduce((s, x) => s + x, 0)
      return `${moved ? `整理好了，${ev.chests} 個箱子之間搬了 ${moved} 個東西` : `${ev?.chests ?? 0} 個箱子本來就整理好了`}${ev?.skipped?.length ? `；有些沒動：${ev.skipped.slice(0, 2).join('、')}` : ''}`
    }
    case 'expand_store': return `倉庫多了 ${ev.placed} 個箱子${ev.placed < ev.count ? `，再多就會擋路了。還要更多的話，說「往外擴建倉庫」` : ''}。要我重新分類的話，說「整理倉庫」`
    case 'add_beds': return `擺好 ${ev.placed} 張床了${ev.short ? `，還有 ${ev.short} 張找不到地方放` : ''}`
    case 'invite_adventurer': return `${ev.name}答應留在村子了！${ev.beds ? `我多擺了 ${ev.beds} 張床，` : ''}${ev.gifts ? `送了 ${ev.gifts} 份小禮物` : ''}`.replace(/，$/, '')
    case 'sort_store':
    case 'move_to_store': return reportStore(cmd, ev)
    case 'breed': {
      const who = mobLabel(ev?.animal)
      const busy = (ev?.skipped ?? []).filter(s => s.why === 'not_ready').length
      return `餵好了，餵了 ${ev?.fed ?? 0} 隻${who}${ev?.babies ? `，生了 ${ev.babies} 隻小${who}` : '，小的還沒生出來'}${busy ? `，有 ${busy} 隻剛生過還不肯吃` : ''}`
    }
    case 'shear': return `剪好了，剪了 ${ev?.sheared ?? 0} 隻羊${sum(ev?.gained) ? `，撿到羊毛 ${sum(ev.gained)} 個` : ''}`
    case 'milk': return `擠好了，裝了 ${ev?.milked ?? 0} 桶${ev?.animal === 'goat' ? '山羊' : ''}奶`
    case 'fish': return `釣好了，釣到${things(ev?.caught) || '東西'}，一共拋了 ${ev?.casts ?? 0} 次竿`
    case 'stand_guard': return `站崗結束了，${ev?.killed ? `打倒了 ${ev.killed} 隻怪物` : '沒有怪物過來'}`
    case 'pickup': {
      const got = things(ev?.gained)
      return `${got ? `撿好了，撿到${got}` : '那裡沒撿到東西'}${ev?.left ? `，還有 ${ev.left} 個撿不到` : ''}${ev?.bagFull ? '，我的背包滿了' : ''}`
    }
    case 'explore': return ev?.pos ? `找到${ev.label ?? '那個地方'}了，在 ${ev.pos.map(Math.floor).join(', ')}${ev.fromStart != null ? `，離出發的地方 ${Math.round(ev.fromStart)} 格` : ''}` : null
    case 'bone_meal': {
      const stuck = ev?.notGrown?.length
      return `催好了，用了 ${ev?.used ?? 0} 個骨粉，長好 ${ev?.grown ?? 0} 格${stuck ? `，有 ${stuck} 格還沒長好` : ''}${ev?.left != null ? `，骨粉還剩 ${ev.left} 個` : ''}`
    }
    case 'enchant': {
      const got = enchantText(ev?.enchantments)
      // cost is what the offer asks for; she pays only its place on the table, 1 to 3 levels
      const paid = (ev?.offers ?? []).indexOf(ev?.cost) + 1
      return `附魔好了，${ev?.item === 'book' ? '那本書' : itemLabel(ev?.item)}得到${got || '一個附魔'}，${paid ? `這項要 ${ev.cost} 級，扣了 ${paid} 級` : `用掉 ${ev?.cost ?? 0} 級`}，我還剩 ${ev?.levelsLeft ?? 0} 級`
    }
    case 'set_waypoint': return null
    case 'sleep': return ev?.stillInBed ? '我躺好了，大家都睡了才會天亮' : null
    default: return null
  }
}
