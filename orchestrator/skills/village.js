// Asking an adventurer to stay in the village: a bed first, then plain gifts, then the question. A refused adventurer never
// says yes to the same person again, so the question comes last, and it is asked only once.
import { ActionError, fail } from '../errors.js'
import { dist } from '../memory.js'
import { ENOUGH_HEARTS, bedNeeds, bedPlan, bedSpots, homesOf, isAdventurer, plainGifts, spaceIn } from '../village.js'

const NEAR = 16
const MAX_GIFTS = 8
const HURRY_MS = 30 * 60000 // they stay about 40 minutes, and may have been here before she saw them
const KEEP = 60 // notes about adventurers
const SHEAR_ROUNDS = 6

/** obtain, shear, place, gift, talk, walk come from skills/index.js */
export function villageSkills({ obtain, shear, place, gift, talk, walk }) {
  const look = async (c, path) => {
    const r = await c.ctx.bridge.look(path)
    if (!r?.ok) throw r?.err ? new ActionError(r.err) : fail('BODY_OFFLINE')
    return r
  }
  const village = async c => (await look(c, '/village')).village ?? null
  const seen = async c => {
    const r = await c.ctx.bridge.villagers()
    if (r && !r.mca) throw fail('NO_MCA')
    return r?.villagers ?? []
  }

  /** What she wrote down about an adventurer: { name, at: first seen, asked } */
  function note(c, v, more = {}) {
    const all = (c.memory.world.adventurers ??= {})
    all[v.id] = { name: v.name, at: Date.now(), ...all[v.id], ...more }
    const old = Object.keys(all).sort((a, b) => all[b].at - all[a].at).slice(KEEP)
    for (const id of old) delete all[id]
    c.memory.save?.('world')
    return all[v.id]
  }

  const stock = (c, at) => {
    const all = {}
    for (const x of c.memory.chests(at).filter(x => !x.stale && dist(x.pos, at) <= NEAR)) for (const [id, n] of Object.entries(x.items)) all[id] = (all[id] ?? 0) + n
    return all
  }

  /** The box of a building and a little around it: floor, walls and roof. */
  const around = ({ from, to }) => {
    const min = from.map((v, i) => Math.min(v, to[i])), max = from.map((v, i) => Math.max(v, to[i]))
    return { min, max, path: `/blocks?from=${min.map(v => v - 1)}&to=${max.map(v => v + 1)}&states=1` }
  }

  async function findSpots(c, v, count) {
    const spots = []
    for (const b of homesOf(v)) {
      if (spots.length >= count) break
      const { min, max, path } = around(b)
      const depot = c.memory.depot
      if (depot && min.every((x, i) => x <= depot.max[i] && max[i] >= depot.min[i])) continue // the store room is no bedroom
      const r = await c.ctx.bridge.look(path)
      if (r?.ok) spots.push(...bedSpots(r, { min, max }, count - spots.length))
    }
    return spots
  }

  /** Gets beds into her bag: from wool at hand, else by shearing. */
  async function getBeds(c, count) {
    for (let round = 0; ; round++) {
      const s = await c.state()
      const { beds, left } = bedPlan(count, s?.inv, stock(c, s.pos))
      if (!left) {
        for (const b of beds) await obtain(c, b)
        return beds.flatMap(b => Array(b.count).fill(b.item))
      }
      const { wool } = bedNeeds(count, s?.inv, stock(c, s.pos))
      if (round >= SHEAR_ROUNDS) throw fail('NO_WOOL', { wool })
      try {
        await shear(c, { count: Math.min(8, Math.max(1, Math.ceil(wool / 2))), range: 32 })
      } catch (e) {
        if (e.err?.code !== 'NO_SHEEP') throw e
        throw fail('NO_WOOL', { wool })
      }
    }
  }

  async function addBeds(c, count) {
    const p = c.progress
    p.beds ??= 0
    const v = await village(c)
    if (!v) throw fail('NO_VILLAGE')
    const want = count - p.beds
    if (want <= 0) return { placed: p.beds }
    const s = await c.state()
    p.home ??= s.pos.map(Math.floor)
    const spots = await findSpots(c, v, want + 2) // two to spare, in case one cannot be reached
    if (!spots.length) throw fail('NO_BED_ROOM', { count: want })
    const n = Math.min(want, spots.length)
    const need = bedNeeds(n, s.inv, stock(c, s.pos))
    const lack = [need.wool && `${need.wool} 個羊毛`, need.log && `${need.log} 個原木`].filter(Boolean)
    c.tell(`村子要補 ${n} 張床${lack.length ? `，還缺 ${lack.join('、')}，我先去弄` : '，材料夠，我現在擺'}`)
    const beds = await getBeds(c, n)
    let done = 0
    for (const spot of spots) {
      if (done >= n) break
      const now = await c.state()
      if (dist(now.pos, spot.pos) > 24) await walk(c, { pos: spot.pos, range: 4 }, { budget: undefined })
      try {
        await place(c, { item: beds[done], ...spot })
        done++
        p.beds++
        c.saveProgress()
      } catch (e) {
        if (!(e instanceof ActionError) || !/^(NAV_|BAD_ARGS|VERIFY_MISMATCH|BLOCKED|OUT_OF_REACH)/.test(e.err.code)) throw e
      }
    }
    if (!p.beds) throw fail('NO_BED_ROOM', { count })
    return { placed: p.beds, ...(p.beds < count && { short: count - p.beds }) }
  }

  async function offerGifts(c, v, first) {
    const p = c.progress
    p.gifts ??= []
    const rules = c.gifts
    let hearts = v.hearts ?? 0
    while (rules?.rules?.types?.length && hearts < ENOUGH_HEARTS && p.gifts.length < MAX_GIFTS && Date.now() - first < HURRY_MS) {
      const inv = plainGifts((await c.state())?.inv)
      const [best] = rules.best({ ...v, traits: [], queue: p.gifts }, inv, 1)
      if (!best) break
      p.gifts.push(best.item)
      c.saveProgress()
      try {
        const r = await gift(c, { villager: v.id, item: best.item, count: 1 })
        const now = r?.villager?.hearts
        if (!(now > hearts)) break // it does not help any more
        hearts = now
      } catch (e) {
        if (e.err?.code !== 'VILLAGER_REFUSED') throw e
        break
      }
    }
    return hearts
  }

  /**
   * Talks until the question can be asked. They say hello first now and then, and want an answer to that; anything else
   * they bring up is left alone, because an answer can be a promise.
   */
  async function openMenu(c, v) {
    let d = null
    for (let i = 0; i < 6; i++) {
      const has = id => d?.answers?.some(a => a.id === id)
      if (has('stay')) return
      const hello = d?.question === 'greet' && ['short', 'kind'].find(has)
      d = (hello ? (await c.act('villager_answer', { answer: hello })).evidence : await talk(c, { villager: v.id }))?.dialogue
    }
    if (!d?.answers?.some(a => a.id === 'stay')) throw fail('ADVENTURER_BUSY', { name: v.name, question: d?.question ?? null })
  }

  return {
    async add_beds(c, { count = 1 }) {
      return addBeds(c, count)
    },

    async invite_adventurer(c) {
      const p = c.progress
      const notes = () => c.memory.world.adventurers ?? {}
      const stays = (v, hearts) => {
        note(c, v, { stays: true })
        return { name: v.name, hearts, gifts: p.gifts?.length ?? 0, beds: p.beds ?? 0 }
      }
      if (p.asked) { // cut off right after the question: did it work?
        const now = (await seen(c)).find(x => x.id === p.id)
        if (now && !isAdventurer(now)) return stays(now, now.hearts)
      }
      const pick = list => list.filter(isAdventurer).find(v => (p.id ? v.id === p.id : !notes()[v.id]?.asked))
      let all = await seen(c)
      let v = pick(all)
      if (!v && !p.id) {
        const inn = (await village(c))?.buildings.find(b => b.type === 'inn')
        if (inn) {
          await walk(c, { pos: inn.from.map((x, i) => Math.floor((x + inn.to[i]) / 2)), range: 6 }, { budget: undefined })
          all = await seen(c)
          v = pick(all)
        }
      }
      if (!v) throw fail(p.id ? 'ADVENTURER_LEFT' : 'NO_ADVENTURER', { name: p.name, asked: all.filter(isAdventurer).map(x => x.name) })
      p.id = v.id
      p.name = v.name
      c.saveProgress()
      const { at: first } = note(c, v)
      const s = await c.state()
      if (dist(s.pos, v.pos) > NEAR) await walk(c, { pos: v.pos.map(Math.floor), range: 6 }, { budget: undefined })

      const home = await village(c)
      if (!home) throw fail('NO_VILLAGE')
      const full = async () => { const x = await village(c); return x ? spaceIn(x) <= 0 : true }
      if (spaceIn(home) <= 0) {
        p.missing ??= 1 - spaceIn(home) // a village may have more people than beds
        const { short } = await addBeds(c, p.missing)
        if (short) throw fail('NO_BED_ROOM', { count: short, placed: p.beds })
        for (let i = 0; await full(); i++) {
          if (i >= 5) throw fail('BEDS_NOT_COUNTED')
          await new Promise(resolve => setTimeout(resolve, c.workCheckMs / 2))
          c.ctx.check()
        }
      }
      v = (await seen(c)).find(x => x.id === p.id) ?? { ...v, gone: true }
      if (v.gone) {
        await walk(c, { pos: v.pos.map(Math.floor), range: 6 }, { budget: undefined })
        v = (await seen(c)).find(x => x.id === p.id)
        if (!v) throw fail('ADVENTURER_LEFT', { name: p.name })
      }
      const hearts = await offerGifts(c, v, first)
      await openMenu(c, v)
      note(c, v, { asked: Date.now() })
      p.asked = true
      c.saveProgress()
      const r = await c.act('villager_answer', { answer: 'stay' })
      const question = r.evidence?.dialogue?.question ?? ''
      if (question === 'stay.no_space') {
        note(c, v, { asked: undefined }) // this one did not count as asking
        p.asked = false
        throw fail('BEDS_NOT_COUNTED')
      }
      const now = (await seen(c)).find(x => x.id === v.id)
      const yes = question === 'stay.success' || (question !== 'stay.fail' && question !== 'stay.repeat' && now && !isAdventurer(now))
      if (!yes) throw fail('ADVENTURER_NO', { name: v.name, hearts })
      return stays(v, hearts)
    },
  }
}
