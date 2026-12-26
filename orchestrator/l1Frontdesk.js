// The front desk: turns one sentence into a route and at most three checked calls. It never touches the body.
import { checkCall } from './capabilities/index.js'
import { countOf, findCount, findItems, gatherTarget, itemLabel } from './items.js'
import { isPerson, mayBeFight, namedMob } from './mobs.js'
import { buildSystem, buildUser, l1Schema } from './promptBuilder.js'

const ROUTES = new Set(['direct', 'query', 'clarify', 'planner', 'chat'])
// A good answer takes 20 to 60 tokens. Cutting off a runaway one early leaves time for a second try.
const MAX_TOKENS = 110
// The model forgot to close the sentence and wrote the rest of the JSON into it
const BROKEN = /queryKey|calls|route|[{}[\]]/
const short = (s, max = 120) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').replace(/[\s'"`,]+$/, '').trim().slice(0, max) : '')

/** The model likes to add steps, such as mining the ore before smelting it. Without a word for it, the step goes. */
const CHEST = /箱|倉庫|桶|裡面|chest/i
const ASKED = { gather: /砍|挖|採|采|伐|找|弄|收集|蒐集|撿|回來|gather|mine/, give_item: /給|分|丟|拿|來|要|我/ }
function onlyWhatWasAsked(calls, text, inv) {
  const [only] = calls
  if (calls.length === 1) {
    // "Share your torches": nothing to take out of a chest when none was mentioned and she carries them
    if (only.cmd === 'take' && !CHEST.test(text) && /給|分|丟/.test(text) && countOf(inv, only.args.item)) return [{ cmd: 'give_item', args: { item: only.args.item, ...(only.args.count && { count: only.args.count }) } }]
    if (only.cmd === 'follow' && /待著|(不要|別)(亂跑|亂動|動)|stay (here|there|put)/i.test(text)) return [{ cmd: 'stop', args: {} }]
    if (only.cmd === 'follow' && /一起打|打怪|保護|攻擊|fight|protect|attack/i.test(text)) return [{ cmd: 'guard', args: only.args }]
  }
  const kept = calls.filter(c => {
    if (c.cmd === 'take') {
      // Not when the same thing is being put away, and not when no chest was mentioned and she carries it already
      if (calls.some(o => o.cmd === 'store' && o.args.item === c.args.item)) return false
      return CHEST.test(text) || !countOf(inv, c.args.item)
    }
    return !ASKED[c.cmd] || ASKED[c.cmd].test(text)
  })
  return kept.length ? kept : calls
}

/** "帶我回家" means going to a place she knows, not only walking up to the player. */
function goWhereNamed(calls, text, waypoints) {
  const name = waypoints.find(w => new RegExp(`(回|去|到|往).{0,2}${w.replace(/[^\w\u4e00-\u9fff]/g, '.')}`).test(text))
  if (!name || !calls.every(c => ['come', 'follow', 'go_waypoint'].includes(c.cmd))) return calls
  return [{ cmd: 'go_waypoint', args: { name } }]
}

/** "把它收起來": the model guesses an item, but nobody named one. */
function guessedItem(calls, text, chat) {
  if (!/它|他|牠|那個|這個|那些|這些|那種|東西/.test(text) || findItems(text).some(f => f.item !== 'chest')) return false
  const named = new Set(chat.slice(-4).flatMap(c => findItems(c.text)).map(f => f.item))
  return calls.some(c => c.args.item && c.args.item !== 'chest' && !named.has(c.args.item))
}

export class FrontDesk {
  constructor({ llm, caps }) {
    Object.assign(this, { llm, caps, system: buildSystem(caps), schema: l1Schema(caps) })
  }

  warmUp() {
    return this.llm.warmUp(this.system, this.schema)
  }

  /** Returns { route, ack, queryKey, calls, problems, ms }. Throws LlmError when the model cannot be used. */
  async decide({ text, sender, speaker, memory, state, task, players = [sender] }) {
    const user = buildUser({ text, sender, speaker, memory, state, task, system: this.system })
    const ask = temperature => this.llm.chatJson({ system: this.system, user, schema: this.schema, temperature, maxTokens: MAX_TOKENS })
    // Now and then the small model produces broken JSON. A second try with more variation is enough.
    const started = performance.now()
    let retried
    let r = await ask(0.1).catch(e => {
      if (!/not JSON/.test(e.message)) throw e
      retried = e.message
    })
    if (r && BROKEN.test(r.data.ack)) retried = r.data.ack
    if (retried) r = await ask(0.5)
    const { data, tokensIn, tokensOut } = r
    const ms = Math.round(performance.now() - started)
    return { ...this.check(data, { text, sender, speaker, memory, players, state }), ms, tokensIn, tokensOut, retried }
  }

  /** The model proposes, this decides. Anything that is not on the list or does not add up becomes a question. */
  check(raw, { text, sender, speaker, memory, players = [sender], state }) {
    const out = { route: ROUTES.has(raw.route) ? raw.route : 'clarify', ack: BROKEN.test(raw.ack) ? '' : short(raw.ack), queryKey: short(raw.queryKey, 60) || null, calls: [], problems: [] }
    if (out.route !== 'direct') return out
    const boxes = [speaker?.lookBlock, ...(speaker?.nearContainers ?? [])].filter(Boolean).map(b => b.pos.join())
    const chestKnown = pos => boxes.includes(pos.join()) || Boolean(memory.chestAt(pos))
    for (const written of (Array.isArray(raw.calls) ? raw.calls : []).slice(0, 3)) {
      const c = typeof written === 'string' ? this.#parse(written, players) : written
      this.#fillGaps(c, text, speaker)
      if (c?.cmd === 'gather' && /planks$/.test(c.args?.item)) c.args.item = 'log' // "chop some wood"
      const r = checkCall(this.caps, c, { speaker: sender, players, chestKnown, lenient: true })
      if (r.ok) out.calls.push(r.call)
      else {
        out.problems.push(r.msg)
        // A half understood order is worse than a question
        return { ...out, route: 'clarify', calls: [], ack: r.ask ?? '我不太確定你要我做什麼，可以再說一次嗎？' }
      }
    }
    const place = out.calls.find(c => c.cmd === 'go_waypoint' && !memory.findWaypoint(c.args.name))
    if (place) { // the model likes to put anything it sees there, such as the block the player looks at
      out.problems.push(`no such place: ${place.args.name}`)
      return { ...out, route: 'clarify', calls: [], ack: text.includes(place.args.name) ? `我還沒記過「${place.args.name}」在哪裡` : '我不太確定你要我做什麼，可以再說一次嗎？' }
    }
    const not = out.calls.find(c => c.cmd === 'gather' && !gatherTarget(c.args.item))
    if (not) {
      out.problems.push(`cannot be mined: ${not.args.item}`)
      return { ...out, route: 'clarify', calls: [], ack: `我不會去採${itemLabel(not.args.item)}` }
    }
    if (!out.calls.length) {
      out.problems.push('direct without calls')
      return { ...out, route: 'clarify', ack: '你要我做什麼呢？' }
    }
    if (out.calls.some(c => c.cmd === 'attack') && !mayBeFight(text)) {
      out.problems.push('nobody asked for a fight')
      return { ...out, route: 'clarify', calls: [], ack: '我不太確定你要我做什麼，可以再說一次嗎？' }
    }
    if (guessedItem(out.calls, text, memory.chat)) {
      out.problems.push('guessed an item')
      return { ...out, route: 'clarify', calls: [], ack: '你是指哪一個呢？' }
    }
    out.calls = goWhereNamed(onlyWhatWasAsked(out.calls, text, state?.inv), text, Object.keys(memory.world.waypoints))
    for (const c of out.calls) if (this.caps.get(c.cmd).args.player) c.args.player ??= sender
    this.#useSpokenNumber(out.calls, text)
    return out
  }

  /** "give_item torch 8 Steve" -> { cmd, args }. The order of the words does not matter. */
  #parse(line, players) {
    const [cmd, ...words] = line.trim().split(/\s+/)
    const spec = this.caps.get(cmd)?.args ?? {}
    const args = {}
    const rest = words.filter(w => {
      if (spec.count && args.count === undefined && /^\d+$/.test(w)) args.count = Number(w)
      else if (spec.player && players.includes(w)) args.player = w
      else return true
      return false
    })
    if (spec.weapon && /^(bow|melee)$/.test(rest.at(-1))) args.weapon = rest.pop()
    if (rest.length && spec.target) args.target = rest.join(' ')
    else if (rest.length && spec.item) args.item = rest[0]
    else if (rest.length && spec.name) args.name = rest.join(' ')
    return { cmd, args }
  }

  /** Things the model leaves out although the sentence and the snapshot make them clear. */
  #fillGaps(c, text, speaker) {
    const spec = this.caps.get(c?.cmd)?.args
    if (c?.cmd === 'attack' && c.args && /弓|箭|bow|arrow|shoot/i.test(text)) c.args.weapon = 'bow'
    if (c?.cmd === 'attack' && c.args && namedMob(text) && !isPerson(namedMob(text))) c.args.target = namedMob(text) // the word beats the model
    if (!spec || typeof c.args !== 'object' || !c.args) return
    if (spec.item?.required && !c.args.item && !c.args.only) {
      const named = [...new Set(findItems(text).map(f => f.item))].filter(i => i !== 'chest')
      if (named.length === 1) c.args.item = named[0]
    }
    if (spec.pos?.type === 'chest' && /這個?箱|旁邊|眼前|這裡面/.test(text)) {
      const box = [speaker?.lookBlock, ...(speaker?.nearContainers ?? [])].find(b => b && /chest|barrel|shulker/.test(b.name))
      if (box) c.args.pos = box.pos
    }
  }

  /** The number the player said beats the number the model wrote, when there is only one thing it can refer to. */
  #useSpokenNumber(calls, text) {
    const n = findCount(text)
    const counted = calls.filter(c => this.caps.get(c.cmd).args.count)
    if (!counted.length || new Set(counted.map(c => c.args.item)).size > 1) return
    // "旁邊箱子 10 個火把": the chest is where, not what
    const things = findItems(text).filter(f => f.item !== 'chest' || counted[0].args.item === 'chest')
    if (n && things.length <= 1) for (const c of counted) c.args.count = Math.min(n, this.caps.get(c.cmd).args.count.max)
    // No number was said: let the skill decide, instead of a number the model made up
    if (n === null && !/\d|[一二兩三四五六七八九十百]/.test(text)) for (const c of counted) if (c.args.count > 1) delete c.args.count
  }
}
