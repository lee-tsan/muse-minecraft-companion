// Sorting the store room by kind, and carrying what is in other chests over there. She uses her own bag to carry, and
// writes down in c.progress.carry what in it belongs to the store room, so that her own things stay with her.
import { ActionError, Interrupted, fail } from '../errors.js'
import { dist } from '../memory.js'
import { assign, chestsIn, fitsLook, inStore, kindLabel, kindOf, slotsOf, spotsFor, stackOf } from '../storage.js'

const BAG = 36
const FAR = 24
const MAX_ROUNDS = 300
const NEW_CHESTS = 4
/** What makes her leave one chest out and go on with the others */
const LEAVE_OUT = ['CHEST_BLOCKED', 'NO_CHEST', 'NAV_NO_PATH', 'NAV_STUCK']
const at = p => p.join(', ')
const sum = bag => Object.values(bag).reduce((s, n) => s + n, 0)
const isBox = id => /shulker_box$/.test(id) // what is inside cannot be seen

/** useChest, walk, obtain and place come from skills/index.js */
export function storageSkills({ useChest, walk, obtain, place }) {
  /** One chest, opened as often as needed. Knows what is in it, and is left out once it cannot be used. */
  class Chest {
    items = null
    constructor(c, { pos, slots, name }) {
      Object.assign(this, { c, pos, slots, name })
    }

    async #use(cmd, args) {
      const { c } = this
      const carry = (c.progress.carry ??= {})
      const note = (delta, container) => {
        if (container) this.items = { ...container.items }
        for (const [id, n] of Object.entries(delta?.inv ?? {})) if (args.items.includes(id)) carry[id] = Math.max(0, (carry[id] ?? 0) + n)
        for (const id of Object.keys(carry)) if (!carry[id]) delete carry[id]
        c.saveProgress()
      }
      try {
        const r = await useChest(c, cmd, { pos: this.pos, ...args }, { budget: undefined })
        note(r.delta, r.evidence?.container)
      } catch (e) {
        if (e instanceof ActionError || e instanceof Interrupted) note(e.delta, e.err?.evidence?.container)
        if (!(e instanceof ActionError)) throw e
        if (['MISSING_MATERIAL', 'INV_FULL', 'CHEST_FULL'].includes(e.err.code)) return e.err.code
        if (!LEAVE_OUT.includes(e.err.code)) throw e
        this.out = e.err.code
        return e.err.code
      }
    }

    /** Opens it without taking anything: asking for what no chest holds tells what is in it. */
    async look() {
      await this.#use('take', { items: ['barrier'], count: 1 })
      this.items ??= {}
    }

    take(items, count) {
      return this.#use('take', { items, count })
    }

    store(items, count) {
      return this.#use('store', { items, count })
    }
  }

  /** How much of her own she carries, without what belongs to the store room. */
  async function own(c) {
    const inv = { ...((await c.state())?.inv ?? {}) }
    for (const [id, n] of Object.entries(c.progress.carry ?? {})) inv[id] = Math.max(0, (inv[id] ?? 0) - n)
    return inv
  }

  /** Things that would be mixed up with her own, such as her sword and one out of a chest, stay where they are. */
  const movable = (id, mine) => !isBox(id) && !(stackOf(id) === 1 && mine[id] > 0)

  async function goNear(c, pos) {
    const s = await c.state()
    if (!s?.pos || dist(s.pos, pos) > FAR) await walk(c, { pos, range: 4 }, { budget: undefined })
  }

  /** Takes these out of the chest, at most `slots` slots full. Returns whether anything came along. */
  async function collect(c, chest, ids, slots) {
    const before = sum(c.progress.carry ?? {})
    const whole = []
    let left = slots
    for (const id of ids) {
      const n = Math.ceil(chest.items[id] / stackOf(id))
      if (n > left) continue
      whole.push(id)
      left -= n
    }
    if (whole.length) await chest.take(whole, whole.reduce((s, id) => s + chest.items[id], 0))
    else if (slots > 0 && ids.length) await chest.take([ids[0]], Math.min(chest.items[ids[0]], slots * stackOf(ids[0])))
    return sum(c.progress.carry ?? {}) > before
  }

  /** Puts what she carries for the store room where it belongs. With `anywhere`, into whatever has room. */
  async function putAway(c, chests, homes, mine, anywhere = false) {
    const carry = (c.progress.carry ??= {})
    const before = sum(carry)
    chests = chests.filter(x => !x.out)
    const full = new Set()
    const drop = async (chest, ids) => (await dropInto(c, chest, ids, mine)) && full.add(chest)
    for (const chest of chests) {
      const here = Object.keys(carry).filter(id => anywhere || homes.get(id)?.some(h => h === chest))
      if (!here.length) continue
      // The first of several homes is the best one: the others only get what did not fit
      const first = here.filter(id => anywhere || homes.get(id).filter(h => !h.out)[0] === chest)
      if (first.length) await drop(chest, first)
      if (anywhere && !sum(carry)) return before
    }
    if (!anywhere) for (const chest of chests.filter(x => !full.has(x))) {
      const rest = Object.keys(carry).filter(id => homes.get(id)?.includes(chest))
      if (rest.length) await drop(chest, rest)
    }
    return before - sum(carry)
  }

  /** Returns true when it is full now. */
  async function dropInto(c, chest, ids, mine) {
    const { carry } = c.progress
    // Counted together only when none of it is her own: the body cannot tell her torches from those
    const together = ids.filter(id => !mine[id])
    let full = false
    if (together.length) full = 'CHEST_FULL' === await chest.store(together, together.reduce((s, id) => s + carry[id], 0))
    for (const id of ids.filter(id => mine[id] && carry[id])) {
      if (chest.out) break
      if (await chest.store([id], carry[id]) === 'CHEST_FULL') full = true
    }
    return full
  }

  async function openStore(c) {
    const store = c.memory.depot
    if (!store) throw fail('NO_STORE')
    const s = await c.state()
    if (store.dim && s?.dim && s.dim !== store.dim) throw fail('WRONG_DIM', { label: '倉庫', need: store.dim })
    return store
  }

  async function lookThrough(c, store) {
    await goNear(c, store.pos)
    const found = await chestsIn(c.ctx.bridge, store)
    if (!found) throw fail('BODY_OFFLINE')
    if (!found.chests.length) throw fail('STORE_EMPTY')
    const chests = found.chests.map(x => new Chest(c, x))
    for (const x of chests) await x.look()
    return chests
  }

  /** What is told in the end: where each kind is, what she could not do. */
  function result(c, chests, plan, more) {
    const left = { ...c.progress.carry }
    const places = {}
    // What really lies there, not what was planned: something may have stayed behind, or gone where there was room
    const amount = {}
    for (const x of plan.chests) for (const [id, n] of Object.entries(x.items)) {
      if (n > 0 && !isBox(id)) (amount[kindOf(id)] ??= new Map()).set(x, (amount[kindOf(id)].get(x) ?? 0) + n)
    }
    for (const [k, by] of Object.entries(amount)) places[kindLabel(k)] = [...by].sort((a, b) => b[1] - a[1]).map(([x]) => x.pos)
    return {
      chests: chests.length, places, moved: c.progress.moved ?? 0,
      skipped: chests.filter(x => x.out).map(x => `${at(x.pos)} ${x.out}`),
      ...(plan.short && { short: plan.short }), ...(sum(left) && { left }), ...more,
    }
  }

  function planFor(chests, extra) {
    const usable = chests.filter(x => !x.out)
    if (!usable.length) throw fail('CHEST_BLOCKED')
    const plan = assign(usable.map(x => ({ slots: x.slots, items: x.items })), extra)
    return { ...plan, chests: usable, homes: new Map([...plan.homes].map(([id, list]) => [id, list.map(i => usable[i])])) }
  }

  const counter = key => (c, n) => {
    c.progress[key] = (c.progress[key] ?? 0) + n
    c.saveProgress()
  }
  const moved = counter('moved')
  const tidied = counter('tidied')

  /** Carries things from chest to chest until each is where the plan wants it. count is told how many found their place. */
  async function tidy(c, plan, count) {
    const wrong = (chest, mine) => Object.keys(chest.items).filter(id => chest.items[id] > 0 && movable(id, mine) && !plan.homes.get(id)?.includes(chest))
    let last = false
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const mine = await own(c)
      const used = slotsOf(mine)
      let free = BAG - used - slotsOf(c.progress.carry ?? {}) - 1
      // Half of the bag from the untidiest chest, the rest from where that goes: this makes room there
      const queue = plan.chests.filter(x => !x.out && wrong(x, mine).length).sort((a, b) => wrong(b, mine).length - wrong(a, mine).length)
      let took = false, first = true
      for (const x of [...queue]) {
        if (free < 1) break
        const next = first ? x : queue.find(q => !q.seen && Object.keys(c.progress.carry ?? {}).some(id => plan.homes.get(id)?.includes(q))) ?? queue.find(q => !q.seen)
        if (!next) break
        next.seen = true
        if (await collect(c, next, wrong(next, mine), first ? Math.max(1, Math.ceil(free / 2)) : free)) took = true
        first = false
        free = BAG - used - slotsOf(c.progress.carry ?? {}) - 1
      }
      for (const x of queue) delete x.seen
      const put = await putAway(c, plan.chests, plan.homes, mine)
      count(c, put)
      if (!took && !put) break
      if (put) last = false
      else if (last) break // twice nothing found its place
      else last = true
    }
    await putAway(c, plan.chests, plan.homes, await own(c), true)
    const mine = await own(c)
    const stay = plan.chests.reduce((s, x) => s + (x.out ? 0 : wrong(x, mine).length), 0)
    return { ...(stay && { stay }), kept: [...new Set(plan.chests.flatMap(x => Object.keys(x.items).filter(id => !isBox(id) && !movable(id, mine))))] }
  }

  return {
    /** Every kind of thing in chests of its own, all over the store room. */
    async sort_store(c) {
      const store = await openStore(c)
      const chests = await lookThrough(c, store)
      const plan = planFor(chests, c.progress.carry)
      return result(c, chests, plan, await tidy(c, plan, moved))
    },

    /** Puts more chests into the store room, only where there is room for them now. Nothing is dug, nothing is built. */
    async expand_store(c, { count = NEW_CHESTS }) {
      const store = await openStore(c)
      const p = c.progress
      p.placed ??= []
      await goNear(c, store.pos)
      const look = async n => {
        const wide = { min: store.min.map(v => v - 1), max: store.max.map(v => v + 1) }
        const { min, max } = fitsLook(wide) ? wide : store
        const r = await c.ctx.bridge.look(`/blocks?from=${min}&to=${max}&states=1`)
        if (!r?.ok) throw fail('BODY_OFFLINE')
        // An annex has a door of its own: nothing leads there from the first room
        const spots = []
        for (const start of [store.pos, ...(store.also ?? [])]) spots.push(...spotsFor(r, store, start, n - spots.length))
        return spots
      }
      // A chest that was put down just before an interruption is not in the list yet
      const isThere = async ({ pos }) => /^chest/.test((await c.ctx.bridge.look(`/blocks?from=${pos}&to=${pos}&states=1`))?.palette?.[0] ?? '')
      if (p.next && await isThere(p.next)) p.placed.push(p.next.pos)
      p.next = null
      c.saveProgress()
      const left = () => count - p.placed.length
      const room = left() > 0 ? await look(left()) : []
      if (!room.length && !p.placed.length) throw fail('STORE_NO_ROOM')
      if (room.length) {
        await obtain(c, { item: 'chest', count: room.length })
        await goNear(c, store.pos)
      }
      const bad = new Set()
      for (const spot of room) {
        p.next = spot
        c.saveProgress()
        try {
          await place(c, { item: 'chest', ...spot })
          p.placed.push(spot.pos)
        } catch (e) {
          if (!(e instanceof ActionError) || !/^(NAV_|BAD_ARGS|VERIFY_MISMATCH|BLOCKED|OUT_OF_REACH)/.test(e.err.code)) throw e
          bad.add(at(spot.pos))
        }
        p.next = null
        c.saveProgress()
      }
      if (!p.placed.length) throw fail('STORE_NO_ROOM', { skipped: [...bad] })
      const all = await chestsIn(c.ctx.bridge, store)
      return { placed: p.placed.length, count, at: p.placed, slots: all?.chests.reduce((s, x) => s + x.slots, 0) ?? null, ...(bad.size && { skipped: [...bad] }) }
    },

    /**
     * Empties the chests in `from` into the store room, then sorts what was in there already as well, so that each kind
     * is where she says it is. What does not fit goes back where it came from.
     */
    async move_to_store(c, { from }) {
      const store = await openStore(c)
      const p = c.progress
      const finish = async (chests, plan, more = {}) => {
        const { stay, kept } = await tidy(c, plan, tidied)
        return result(c, chests, plan, { from: from.length, ...more, ...(stay && { stay }), kept: [...new Set([...(more.kept ?? []), ...kept])], ...(p.tidied && { tidied: p.tidied }) })
      }
      if (p.tidying) { // stopped while sorting: the other chests are done
        const chests = await lookThrough(c, store)
        return finish(chests, planFor(chests, p.carry), p.tidying)
      }
      const sources = from.filter(p => !inStore(p, store)).map(pos => new Chest(c, { pos, slots: 27 }))
      if (!sources.length) throw fail('NO_CHEST')
      await goNear(c, sources[0].pos)
      for (const x of sources) await x.look()
      const open = sources.filter(x => !x.out)
      if (!open.length) throw fail('CHEST_BLOCKED')
      const take = mine => open.filter(x => !x.out).map(x => [x, Object.keys(x.items).filter(id => x.items[id] > 0 && movable(id, mine))]).filter(([, ids]) => ids.length)
      const coming = { ...c.progress.carry }
      for (const x of open) for (const [id, n] of Object.entries(x.items)) if (!isBox(id)) coming[id] = (coming[id] ?? 0) + n
      if (!sum(coming)) return { from: from.length, moved: c.progress.moved ?? 0, empty: !c.progress.moved, skipped: sources.filter(x => x.out).map(x => `${at(x.pos)} ${x.out}`) }
      let chests, plan, full = false
      for (let trip = 0; trip < MAX_ROUNDS; trip++) {
        const mine = await own(c)
        let took = false
        if (!sum(c.progress.carry ?? {}) || trip) {
          const list = take(mine)
          if (list.length) await goNear(c, list[0][0].pos)
          for (const [x, ids] of list) {
            const free = BAG - slotsOf(mine) - slotsOf(c.progress.carry ?? {}) - 1
            if (free < 1) break
            if (await collect(c, x, ids, free)) took = true
          }
        }
        if (!sum(c.progress.carry ?? {})) {
          if (!took && take(mine).length && !(c.progress.moved > 0)) throw fail('INV_FULL')
          break
        }
        if (!chests) {
          chests = await lookThrough(c, store)
          plan = planFor(chests, coming)
        } else await goNear(c, store.pos)
        let put = await putAway(c, plan.chests, plan.homes, mine)
        if (sum(c.progress.carry)) put += await putAway(c, plan.chests, plan.homes, mine, true)
        moved(c, put)
        if (sum(c.progress.carry)) {
          full = true
          await goNear(c, open[0].pos)
          await putAway(c, open, plan.homes, mine, true)
          break
        }
      }
      const mine = await own(c)
      const kept = [...new Set(open.flatMap(x => Object.keys(x.items).filter(id => !movable(id, mine))))]
      if (!chests) return { from: from.length, moved: 0, kept }
      p.tidying = { kept, ...(full && { full }) }
      c.saveProgress()
      await goNear(c, store.pos)
      const r = await finish(chests, plan, p.tidying)
      return { ...r, skipped: [...sources, ...chests].filter(x => x.out).map(x => `${at(x.pos)} ${x.out}`) }
    },
  }
}
