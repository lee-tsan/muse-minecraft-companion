// Connects the parts: what is heard goes through rules, the books, then the model, and becomes speech, tasks or L2 jobs.
import { checkCall } from './capabilities/index.js'
import { DIM_LABEL, explain, needText } from './errors.js'
import { DIR_LABEL, clearAround, facingOf } from './chores.js'
import { STRUCTURE_DIM, STRUCTURE_LABEL, splitReplant } from './life.js'
import { KIND_LABEL, bestOfKind, ofKind, remedyText } from './gear.js'
import { dist } from './memory.js'
import { SMELT, countOf, gatherTarget, isEasy, itemLabel, planObtain, recipeOf } from './items.js'
import { gameQuestion } from './knowledge.js'
import { decidePack } from './pack.js'
import { Guard, MARGIN } from './guard.js'
import { isPerson, mayBeFight, mobLabel } from './mobs.js'
import { cropLabel } from './crops.js'
import { adviceText } from './gifts.js'
import { lifeChange } from './villagers.js'
import { Addressing, matchRule } from './l0Rules.js'
import { compactJob, planJob, questionJob, talkJob } from './l2Jobs.js'
import { LlmError } from './llmClient.js'
import { PlanTask } from './planRunner.js'
import { Secretary } from './secretary.js'
import { buildingAround } from './building.js'
import { SkillContext, describeCall, reportCall, runSkill } from './skills/index.js'
import { newId } from './tracer.js'
import { Voice } from './voice.js'

const STALE_CHAT_MS = 20000
const COMPACT_EVERY_MS = 30 * 60000
const IDLE_MS = 10 * 60000
const ALONE_WINDOW_MS = 90000 // with one player around, what is typed is most likely for her
const THINKING = ['等等喔', '我想想', '嗯，我想一下'] // she never mentions who does the thinking
const LAST_SEEN_MS = 10 * 60000
const PROTECT_RADIUS = 16
const VILLAGER_LINES = 15
const MAX_PERMIT_MIN = 120
const CHAT_BOX_LINES = 30
const GIFT_WATCH_MS = 2 * 60000
const COMPACT_MIN_LINES = 10
const SOLO_CMDS = ['come', 'follow', 'guard'] // answered at once, in fixed words
const DIARY = /(剛剛|剛才|今天|今晚|昨天|昨晚|前天|之前|上次).{0,8}(做|幹|忙|去|發生)|(做過|幹過|發生過|去過)(什麼|哪)|還記得/
const AROUND = /(附近|旁邊|周圍|四周|身邊)(現在)?(都|還)?(有|是)(什麼|哪些|誰|怪|人|動物)(東西|物|人|嗎|呢|啊)*[?？]?$/
// Said about oneself, or asking for her opinion: nothing to do, only to talk about
const FEELING = /^(我|今天|現在|真的|覺得|有點|好像)*(好|很|超|有點)(累|無聊|開心|高興|難過|煩|睏|想睡|可怕|孤單)(喔|哦|啊|了|耶|呀|唷|~|！|!|。)*$/
const OPINION = /你(也)?(覺得|認為|喜歡|討厭|會不會覺得|最喜歡)/
// "Do you remember what I said": about the talk, not about her state
const SAID = /記得.{0,10}(說|講|告訴|提)|(剛剛|剛才|之前|上次).{0,6}(說|講|告訴你|提到)(了|過|我)?.{0,4}(什麼|啥|怎麼)/
const ADVICE = /怎麼辦|(我|我們|接下來|現在).{0,6}(該|要|可以)(先)?(做|幹|玩|弄)(什麼|啥|嘛)|(蓋|住|放)在哪(裡|邊)?(比較)?(好|呢|嗎)?[?？]?$|(什麼|有沒有)建議|你建議/
// A greeting needs no model: said at once, and not the same one twice in a row
const GREETINGS = ['嗨！', '嗨嗨，你來啦', '哈囉～', '你好呀', '嘿，今天要做什麼？', '來了來了，嗨！']
const WELCOMES = ['不客氣', '小事啦', '不會，應該的', '嘿嘿，不客氣', '別客氣，有事再叫我']
const MAX_FREE = 60 // longer lines are lists: they are read out as they are
const THOUGHT_MS = 5 * 60000
const LATER = /(等一下|待會|等等|忙完|做完|弄完|結束)(再|之後|以後|後)|之後再|順便再/

/** One to three calls from the front desk, as an arbiter task. Keeps its place, so it can be resumed. */
class CallsTask {
  kind = 'calls'

  /** portalOk: { pos } where the player agreed to a nether portal */
  constructor({ calls, requester, speaker, goalText, traceId, portalOk = null }, { memory, trace, tell, locate, retryDelayMs }) {
    Object.assign(this, { calls, requester, speaker, goalText, traceId, portalOk, memory, trace, tell, locate, retryDelayMs })
    this.title = calls.map(describeCall).join('，再')
    this.index = 0
    this.progress = calls.map(() => ({}))
    this.evidence = []
  }

  async run(ctx) {
    for (; this.index < this.calls.length; this.index++) {
      const call = this.calls[this.index]
      const c = new SkillContext(ctx, { memory: this.memory, requester: this.requester, speaker: this.speaker, progress: this.progress[this.index], tell: this.tell, locate: this.locate, portalOk: this.portalOk })
      await c.state()
      this.evidence[this.index] = await runSkill(c, call, { delayMs: this.retryDelayMs, onRetry: (err, n) => this.trace('retry', { cmd: call.cmd, code: err.code, msg: err.msg, n }) })
    }
  }
}

export class Brain {
  #thinking = Promise.resolve()
  #question = null // { player, until, yes(), no() }
  #players = new Set()
  #quick = new Map() // player -> were they talking to the quick name last?
  #thinkingLine = 0
  #permitTimer = null
  /** { by, until } while the player lets the assistant in the app act without asking */
  permit = null
  #lastSpeaker = null
  /** The whole chat box, also what was not meant for her: only for the assistant in the app. */
  chatBox = []
  /** What MCA villagers said to her, the newest lines */
  villagerLines = []
  /** id -> name, for questions to the player */
  villagerNames = new Map()
  #villagersSeen = new Map() // id -> { id, name, pos, at }
  /** The dialogue that is open with a villager: { id, name, question }, or null */
  dialogue = null
  #lastHeard
  #lastSorry = -Infinity
  #lines = [] // said soon, while the model looks for better words: { text, to, out }
  #deciding = 0
  #lastPick = null
  /** What she thought at the last look around: { at, text } */
  thought = null
  #spokeUpAt = -Infinity
  #toldEvents = -Infinity

  // serverAsk(commands) -> answers: RCON on the server this computer runs, read-only. Null without one.
  constructor({ cfg, bridge, arbiter, memory, desk, mailbox, caps, tracer, reflexCfg = {}, locator = async () => null, gifts = null, serverAsk = null, now = Date.now, retryDelayMs = 500, canCompact = true, stuckFightMs = 90000, journal = null, awareness = null, voiceLlm = null, judgeLlm = null, knowledge = null }) {
    this.stuckFightMs = stuckFightMs
    Object.assign(this, { cfg, bridge, arbiter, memory, desk, mailbox, caps, tracer, reflexCfg, locator, gifts, serverAsk, now, retryDelayMs, canCompact, journal, awareness, judgeLlm, knowledge })
    this.voice = voiceLlm && new Voice({ llm: voiceLlm, timeoutMs: cfg.voiceTimeoutMs, context: about => this.situation(about), trace: (stage, data) => this.trace(null, stage, data) })
    this.addressing = new Addressing({ wakeNames: [...cfg.wakeNames, ...(cfg.quickNames ?? [])], now })
    this.quickName = new Addressing({ wakeNames: cfg.quickNames ?? [], now })
    this.secretary = new Secretary({ memory, bridge, arbiter, now })
    arbiter.on('action', (r, { cmd }) => {
      const { dialogue, villager } = r.evidence ?? {}
      this.dialogue = /^villager_(talk|answer)$/.test(cmd) && r.ok && dialogue ? { id: villager?.id, name: villager?.name, question: dialogue.question } : null // any other action closes it
    })
    arbiter.guard = new Guard(() => memory.protectedAreas, file => memory.designs[file]?.size)
    this.#lastHeard = now()
    this.#wire()
    this.#restorePlan()
  }

  get players() {
    return [...this.#players]
  }

  /** Whom orders from outside the game are for: the configured player, or whoever talked to her last. */
  get owner() {
    const seen = Object.entries(this.memory.world.lastSeen).sort((a, b) => b[1].at - a[1].at)[0]?.[0]
    return this.cfg.owner || this.#lastSpeaker || seen || null
  }

  #wire() {
    const { bridge, arbiter, mailbox, memory } = this
    const safely = (name, fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch(e => this.trace(null, 'bug', { where: name, error: e.stack }))
    bridge.on('event', safely('event', e => this.#onEvent(e)))
    bridge.on('resend', r => this.trace(null, 'resend', r))
    bridge.on('refused', status => this.trace(null, 'bridge_refused', { status }))
    bridge.on('disconnected', () => this.trace(null, 'bridge_disconnected'))
    arbiter.on('end', safely('task_end', (task, o) => this.#onTaskEnd(task, o)))
    arbiter.on('ask_resume', task => this.#askResume(task))
    arbiter.on('base_lost', safely('base_lost', async (player, err, base) => {
      if (err?.code === 'CANCELLED') return
      if (err?.code === 'PLAYER_OUT_OF_RANGE' && err.evidence?.afterEndExit) return this.#afterEndExit(player, base, err.evidence)
      // Too far away to follow: catch up, and then follow again
      if (err?.code === 'PLAYER_OUT_OF_RANGE' && !arbiter.current && await this.locator(player)) return this.#doCalls([{ cmd: 'come', args: { player } }, { cmd: 'follow', args: { ...base.args, player } }], { sender: player, text: '' })
      return this.say(`${explain(err)}，我先停在這裡`, player)
    }))
    arbiter.on('suspended', task => memory.setPlan('suspendedPlan', task?.kind === 'plan' ? task.saved : null))
    mailbox.on('progress', (job, local) => this.say('還在想，再等我一下喔', local.requester))
    mailbox.on('expired', (job, local) => local.requester && this.say('我想太久了還是沒想好，這次先算了，要再試就跟我說', local.requester))
    mailbox.on('rejected', (job, errors) => this.trace(null, 'l2_rejected', { request_id: job.request_id, errors }))
    mailbox.on('result', safely('l2_result', (job, value, local) => this.#onL2Result(job, value, local)))
  }

  trace(traceId, stage, data) {
    this.tracer.log(traceId, stage, data)
  }

  #attend(player) {
    this.addressing.touch(player, this.#players.size > 1 ? undefined : ALONE_WINDOW_MS)
  }

  #sawChat(from, text) {
    this.chatBox = [...this.chatBox, { at: this.now(), from, text }].slice(-CHAT_BOX_LINES)
  }

  /** Everything the model may know when it talks: what is around her, what she did, what she remembers. */
  situation(about = '') {
    const now = this.now()
    // A calm thought from before must not colour the talk when somebody is about to die
    const calm = !this.awareness?.last?.players.some(p => p.hp != null && p.hp <= 6)
    return {
      now: this.awareness?.describe() ?? '', happened: this.awareness?.happened() ?? [],
      deeds: (this.journal?.recent(6) ?? []).map(e => this.journal.line(e)),
      facts: about ? this.memory.recall(about, this.awareness?.last?.state.pos, 3).map(e => e.text) : [],
      chat: this.memory.chat, doing: this.arbiter.doing, thought: calm && this.thought && now - this.thought.at < THOUGHT_MS ? this.thought.text : null,
    }
  }

  #diary(kind, text, player) {
    const s = this.awareness?.last?.state
    this.journal?.add(kind, text, { pos: s?.pos, dim: s?.dim, player })
  }

  /**
   * Says it in her own words. The model only finds the words: `text` is what is meant, and what is said when the model
   * is away, slow or changes the meaning. Lines keep their order.
   */
  sayFreely(text, to, heard = '') {
    if (!text) return
    if (!this.voice || text.length > MAX_FREE || this.arbiter.inDanger) return this.say(text, to)
    const line = { text, to }
    this.#lines.push(line)
    this.voice.phrase({ line: text, heard }).catch(e => {
      this.trace(null, 'voice_error', { error: e.message })
      return text
    }).then(out => {
      line.out = out
      while (this.#lines[0]?.out) {
        const l = this.#lines.shift()
        this.#speak(l.out, l.to)
      }
    })
  }

  /** Says exactly this, now. What was still waiting for better words goes first, as it is. */
  say(text, to) {
    if (!text) return
    for (const l of this.#lines.splice(0)) this.#speak(l.out ?? l.text, l.to)
    return this.#speak(text, to)
  }

  #speak(text, to) {
    this.#sawChat('多慧', text)
    this.memory.addChat('多慧', text)
    if (to) this.#attend(to)
    this.trace(null, 'say', { text, to })
    return this.bridge.say(text)
  }

  // ---- events from the body ----
  async #onEvent(e) {
    const d = e.data ?? {}
    if (e.type === 'chat') return this.#onChat(e)
    if (e.type === 'villager_say') {
      this.trace(null, 'villager_say', d)
      this.villagerLines = [...this.villagerLines, { at: this.now(), from: d.name, text: d.text }].slice(-VILLAGER_LINES)
      return
    }
    if (e.type === 'danger') {
      this.trace(null, 'danger', d)
      this.#watchFight(d)
      this.#watchHp(d)
      return this.arbiter.danger(d)
    }
    if (e.type !== 'system') return
    this.trace(null, 'system', d)
    if (d.event === 'hello') {
      // From protocol 2 on, the body itself keeps out of the boxes it is given
      if (this.arbiter.guard) this.arbiter.guard.bodyAvoids = (d.protocol ?? 1) >= 2
      // From 3 on, goto takes dim and the body goes through portals
      this.bridge.protocol = d.protocol ?? 1
      return this.#sync()
    }
    if (d.event === 'joined') return this.#sync()
    if (d.event === 'tool_low') return this.#toolLow(d)
    if (d.event === 'player_death') {
      this.#diary('event', `${d.player ?? '有人'} 死掉了`)
      return this.#playerDied(d)
    }
    if (d.event === 'remedy') return this.#remedy(d)
    if (d.event === 'left') {
      this.#dropPlans()
      this.arbiter.recover('left')
    }
    if (d.event === 'death') {
      this.#dropPlans()
      this.journal?.add('event', `我死掉了${d.cause ? `：${d.cause}` : ''}`, { pos: d.pos, dim: d.dim })
      const task = this.arbiter.recover('death')
      this.memory.setPlan('activePlan', null)
      this.afterDeath = task?.title ?? null
    }
    if (d.event === 'respawn') {
      this.arbiter.ready()
      this.say(this.afterDeath ? `我剛剛死掉了，「${this.afterDeath}」先取消，要重來再跟我說` : '我剛剛死掉了，現在復活了')
      this.afterDeath = null
    }
  }

  #deaths = new Map() // player -> { pos, dim, at }, the deaths she saw
  #keepInv = { value: null, at: -Infinity }

  /** Whether the server keeps a dead player's things on them. Null when it cannot be asked. Asked at most once a minute. */
  async #keepInventory() {
    if (!this.serverAsk) return null
    if (this.now() - this.#keepInv.at < 60000) return this.#keepInv.value
    const [answer] = await this.serverAsk(['gamerule keepInventory']).catch(() => [])
    const value = /\btrue\b/.test(answer ?? '') ? true : /\bfalse\b/.test(answer ?? '') ? false : null
    this.#keepInv = { value, at: this.now() }
    return value
  }

  /** Where a player last died, as the server remembers it, for a death she did not see. */
  async #lastDeath(player) {
    if (!this.serverAsk || !/^\w{1,16}$/.test(player)) return null
    const [answer] = await this.serverAsk([`data get entity ${player} LastDeathLocation`]).catch(() => [])
    const m = answer?.match(/dimension: "minecraft:(\w+)".*?pos: \[I; (-?\d+), (-?\d+), (-?\d+)\]/)
    return m ? { dim: m[1], pos: m.slice(2, 5).map(Number) } : null
  }

  /** She saw a player die: when the things fall out, she offers to pick them up before they vanish. */
  async #playerDied({ player, pos, dim }) {
    if (!player || !pos) return
    dim = dim?.replace(/^minecraft:/, '') // the body writes "minecraft:overworld"
    this.#deaths.set(player, { pos: pos.map(Math.floor), dim, at: this.now() })
    if (await this.#keepInventory() === true || this.#question) return
    const at = pos.map(Math.floor)
    this.#ask(player, `你死掉了，東西掉在 ${at.join(', ')} 附近。要我去幫你撿回來嗎？掉在地上 5 分鐘就會消失`, {
      yes: async () => {
        this.say('好，我去撿', player)
        this.#doCalls(await this.#pickupCalls(at, dim), { sender: player, text: '' })
      },
      no: () => this.say('好', player),
    })
  }

  /** A reflex used a totem or a potion: she says so, once a minute for each kind. */
  #remedyToldAt = {}
  #remedy(d) {
    const text = remedyText(d)
    const t = this.now()
    if (!text || t - (this.#remedyToldAt[d.used] ?? -Infinity) < 60000) return
    this.#remedyToldAt[d.used] = t
    this.say(text, this.arbiter.current?.requester ?? this.arbiter.base?.player ?? (this.cfg.owner || null))
  }

  /** To where a player died, through a portal when it was in another dimension, and pick everything up. */  async #pickupCalls(pos, dim) {
    const here = (await this.bridge.state())?.dim
    return [...(dim && here && dim !== here ? [{ cmd: 'goto', args: { dim, pos, range: 4 } }] : []), { cmd: 'pickup', args: { pos, range: 8 } }]
  }

  /**
   * A tool, weapon or piece of armour is about to break (the body says so once per item). She tells the player she is
   * with, and offers to make a new one when the bag and the chests nearby have what it takes, or says what is missing.
   */
  async #toolLow({ item, left }) {
    if (!item) return
    const to = this.arbiter.current?.requester ?? this.arbiter.base?.player ?? (this.cfg.owner || null)
    const warn = `我的${itemLabel(item)}快壞了${left != null ? `，只剩 ${left} 次` : ''}`
    const s = await this.bridge.state()
    const worn = JSON.stringify(s?.armor ?? []).includes(item)
    const have = countOf(s?.inv, item) + (worn ? 1 : 0)
    if (have >= 2) return this.say(`${warn}，不過我身上還有一個新的`, to)
    if (!recipeOf(item)) return this.say(`${warn}，這個我做不出來，要修的話得靠你`, to)
    const stock = {}
    for (const c of this.memory.chests(s?.pos)) if (!c.stale) for (const [id, n] of Object.entries(c.items)) stock[id] = (stock[id] ?? 0) + n
    const { missing } = planObtain(item, countOf(s?.inv, item) + 1, s?.inv ?? {}, stock)
    const hard = missing.filter(m => !isEasy(m.item))
    if (hard.length) return this.say(`${warn}，要做新的還缺${needText(hard)}`, to)
    const asking = this.#question && this.#question.until > this.now()
    if (asking || !to) return this.say(`${warn}，材料夠，要我做新的就說「做一個${itemLabel(item)}」`, to)
    this.#ask(to, `${warn}，材料夠，要我現在做一個新的嗎？`, {
      yes: () => {
        this.say('好，我做一個新的', to)
        this.#doCalls([{ cmd: 'obtain', args: { item, count: countOf(s?.inv, item) + 1 } }], { sender: to, speaker: null, text: `做一個${itemLabel(item)}`, traceId: newId('t') })
      },
      no: () => this.say('好，那先用著', to),
    })
  }

  /** A fight that goes on and on is mostly one she cannot reach, such as a spider in a tree: she says so, because her walk waits for it. */
  #watchFight(d) {
    clearTimeout(this.fightTimer)
    if (d.phase === 'end') return
    const mob = /^fighting (\S+)/.exec(d.detail ?? '')?.[1]
    if (!mob) return
    this.fightTimer = setTimeout(async () => {
      const s = await this.bridge.state()
      if (!s?.reflex || s.reflex === 'eat') return
      const at = s.threats?.find(t => t.name === mob)?.pos
      const to = this.arbiter.current?.requester ?? this.arbiter.base?.player
      this.say(`我一直打不到那隻${mobLabel(mob)}${at ? `（在 ${at.join(', ')}）` : ''}，所以還走不了，可以幫我打掉牠嗎？`, to)
    }, this.stuckFightMs)
    this.fightTimer.unref?.()
  }

  /** When she runs off to heal, the player hears why she left the fight or the work, at most once a minute. */
  #watchHp(d) {
    if (d.kind !== 'low_hp' || d.phase === 'end') return
    const t = this.now()
    if (t - (this.hpToldAt ?? -Infinity) < 60000) return
    this.hpToldAt = t
    const mob = /(?:from|away from) (\S+)$/.exec(d.detail ?? '')?.[1]
    const to = this.arbiter.current?.requester ?? this.arbiter.base?.player
    this.say(/^walling in|^walled in/.test(d.detail ?? '')
      ? '我快沒血了，先用方塊把自己圍起來吃點東西，好了再出來'
      : `我快沒血了，先躲開${mob ? `那隻${mobLabel(mob)}` : '一下'}吃點東西，好了再回來`, to)
  }

  /** After every (re)connect: set the reflexes, and compare what the body is doing with what is planned here. */
  async #sync() {
    const p = this.bridge.protocol ?? 1
    const reflex = { ...this.reflexCfg, ...(p >= 5 && this.memory.world.torches), ...(p >= 7 && this.memory.world.remedies) }
    if (Object.keys(reflex).length) {
      const r = await this.bridge.setReflex(reflex)
      if (r?.err) this.trace(null, 'reflex_refused', r.err)
    }
    const s = await this.bridge.state()
    if (!s) return
    if (!s.reflex || s.reflex === 'eat') this.arbiter.clearDangers() // eating is a reflex, but not a danger
    if (!s.inWorld) {
      if (!this.arbiter.offline) this.arbiter.recover('left')
      return
    }
    const running = s.action // an id or null
    if (running && !this.bridge.isPending(running)) await this.bridge.cancel(running) // left over from an earlier brain
    if (this.arbiter.offline) this.arbiter.ready()
  }

  // ---- hearing ----
  async #onChat(e) {
    const { sender, text = '', addressed, speaker } = e.data
    if (!sender || this.now() - e.ts > STALE_CHAT_MS) return
    this.#players.add(sender)
    this.#sawChat(sender, text)
    if (speaker?.pos) this.memory.sawPlayer(sender, speaker.pos)
    let said = this.addressing.strip(text)
    const pending = this.#question?.player === sender && this.#question.until > this.now()
    const about = { pending, waypoints: Object.keys(this.memory.world.waypoints) }
    let rule = matchRule(said, about)
    const forHer = this.addressing.isFor(sender, text, { flagged: addressed, otherPlayers: this.players })
      || (['stop', 'peace'].includes(rule?.rule) && (this.arbiter.inDanger || [this.arbiter.current?.requester, this.arbiter.base?.player].includes(sender))) // shouting "stop" needs no name
    if (!forHer) return
    const traceId = newId('c')
    const heardAt = performance.now()
    this.#lastHeard = this.now()
    this.#lastSpeaker = sender
    this.#attend(sender)
    this.memory.addChat(sender, said || text)
    const ctx = { sender, text: said, speaker, traceId }
    this.trace(traceId, 'chat', { sender, text, speaker })
    const done = via => this.trace(traceId, 'answered', { via, ms: Math.round(performance.now() - heardAt) })
    // "砍樹別種回去": holds from now on; what else was said is done as usual
    const replant = splitReplant(said)
    if (replant) {
      this.memory.world.noReplant = !replant.ok
      this.memory.save('world')
      this.say(replant.ok ? (this.bridge.protocol ?? 1) >= 6 ? '好，之後砍完樹我會把樹苗種回去' : '我砍樹還不會種回去，要等我的身體更新' : '好，之後砍樹我不種樹苗回去', sender)
      if (!replant.rest) return done('rule:replant')
      said = ctx.text = replant.rest
      rule = matchRule(said, about)
    }
    // "打 Torben": only now is it worth asking the body who is around
    if (!rule && mayBeFight(said)) {
      await this.lookForVillagers().catch(() => null)
      rule = matchRule(said, { ...about, people: [...new Set(this.villagerNames.values())] })
    }
    if (rule) {
      await this.#onRule(rule, ctx)
      return done(`rule:${rule.rule}`)
    }
    const quick = this.secretary.quick(said)
    const answer = quick && await this.secretary.answer(quick, ctx)
    if (answer) {
      await this.sayFreely(answer, sender, said)
      return done(`books:${quick}`)
    }
    if (this.journal && DIARY.test(said) && /[?？嗎嘛呢]|什麼|哪|記得/.test(said)) {
      await this.#tellDiary(ctx)
      return done('diary')
    }
    if (this.awareness && AROUND.test(said)) {
      await this.lookAround()
      if (this.awareness.last) {
        const at = this.awareness.last.state.pos
        const chests = this.memory.chests(at).filter(c => at && Math.hypot(...c.pos.map((v, i) => v - at[i])) <= 16).length
        await this.say(this.awareness.tell(sender, chests), sender)
        return done('around')
      }
    }
    if (this.voice && SAID.test(said)) {
      await this.#recallTalk(ctx)
      return done('talk')
    }
    // Muse knows the game itself, when it is there
    if (this.voice && this.knowledge && !this.mailbox.present() && gameQuestion(said) && await this.#explainGame(ctx)) return done('knowledge')
    // Muse gives better advice, when it is there
    if (this.voice && !this.mailbox.present() && ADVICE.test(said) && /你覺得|怎麼辦|該|建議|我們|我家/.test(said) && !/^(你|多慧)?(在|要)/.test(said)) {
      await this.#chat(ctx, '我也說不準，你先挑一個，我陪你', true)
      return done('advice')
    }
    if (this.voice && (FEELING.test(said) || (!this.mailbox.present() && OPINION.test(said) && !/幫|去|給我|做/.test(said)))) {
      await this.#chat(ctx, '嗯嗯，我在聽')
      return done('talk')
    }
    // "多慧" asks Muse, "DH" the local model. Without a name it stays with whoever was spoken to last.
    if (this.cfg.quickNames?.length) {
      if (this.quickName.named(text)) this.#quick.set(sender, true)
      else if (this.addressing.named(text)) this.#quick.set(sender, false)
      if (this.#quick.get(sender) === false) {
        if (this.mailbox.present()) {
          this.say(THINKING[this.#thinkingLine++ % THINKING.length], sender)
          const { epoch } = this.arbiter
          const state = await this.bridge.state()
          if (epoch !== this.arbiter.epoch) return
          this.mailbox.post(talkJob({ ...this.#jobBase(), text: said, requester: sender, speaker, caps: this.caps.l2, state, doing: this.arbiter.doing }),
            { requester: sender, traceId, text: said, preempt: !LATER.test(said) })
          return done('muse')
        }
        this.trace(traceId, 'l2_away')
      }
    }
    // One thought at a time. A stop in the meantime makes it worthless.
    const { epoch } = this.arbiter
    this.#thinking = this.#thinking.then(() => this.#think(ctx, epoch)).then(() => done('model'))
      .catch(err => this.trace(traceId, 'bug', { where: 'think', error: err.stack }))
  }

  async #onRule({ rule, text, name, nums, toMe, size, minutes, item, count, building, target, that, weapon, person, crop, dim, fly, ok, boat, dir, length, width, height, from, to, torch, outside, animal, pairs, sec, range, mine, here, find, again, radius, kind, option, theirs, autoPotion, autoTotem }, ctx) {
    const { sender } = ctx
    const { arbiter } = this
    // "…，不要坐船" holds for every walk from now on
    if (rule === 'boat') boat = ok
    if (boat !== undefined) {
      this.memory.world.noBoat = !boat
      this.memory.save('world')
    }
    const canFly = () => (this.bridge.protocol ?? 1) >= 4
    const canChores = () => (this.bridge.protocol ?? 1) >= 5
    const canLife = () => (this.bridge.protocol ?? 1) >= 6
    const canGear = () => (this.bridge.protocol ?? 1) >= 7
    const later = what => this.say(`${what}我還不會，要等我的身體更新`, sender)
    const calls = async (cmd, args, ack) => {
      if (await this.#outOfSight([{ cmd, args }], ctx)) return
      if (SOLO_CMDS.includes(cmd)) this.say(ack, sender)
      else this.sayFreely(ack, sender, ctx.text)
      this.#doCalls([{ cmd, args }], ctx)
    }
    switch (rule) {
      case 'called': return this.say('在，怎麼了？', sender)
      case 'hello': return this.say(this.#greeting(ctx.text), sender)
      case 'thanks': return this.say(this.#oneOf(WELCOMES), sender)
      case 'bye':
        await this.say('掰掰，下次見！')
        return this.addressing.close(sender)
      case 'stop': {
        this.#lines = []
        this.endPermit()
        this.#dropPlans()
        const had = arbiter.halt()
        await this.bridge.cancelCurrent()
        return this.say(had ? '好，停下來了。要接著做就說「繼續」' : '好，我不動', sender)
      }
      case 'peace': { // stops the fight, but not the walking along
        const { base } = arbiter
        if (base?.player !== sender) return this.#onRule({ rule: 'stop' }, ctx)
        if (arbiter.current?.calls?.some(c => c.cmd === 'attack')) arbiter.halt()
        await this.bridge.cancelCurrent()
        arbiter.setBase(sender, { guard: false })
        return this.say('好，不打了，我還是跟著你', sender)
      }
      case 'cancel':
        this.#lines = []
        this.endPermit()
        this.#dropPlans()
        this.#question = null
        {
          const had = arbiter.cancelAll()
          await this.bridge.cancelCurrent()
          return this.say(had ? '好，不做了' : '好', sender)
        }
      case 'unfollow':
        arbiter.setBase(null)
        return this.say('好，我留在這裡', sender)
      case 'resume': {
        this.#question = null
        const task = arbiter.resume()
        return this.say(task ? `好，繼續「${task.title}」` : '現在沒有做到一半的事喔', sender)
      }
      case 'yes':
      case 'no': {
        const q = this.#question
        this.#question = null
        return q[rule]()
      }
      case 'remember':
        this.memory.addFact({ text: `${sender} 說：${text}`, pinned: true })
        return this.say('好，我記住了', sender)
      case 'come': return calls('come', { player: sender }, '來了')
      case 'follow': return calls('follow', { player: sender }, '好，我跟著你，你打什麼我就跟著打')
      case 'coords': {
        const y = nums.length === 3 ? nums[1] : (await this.bridge.state())?.pos?.[1] ?? 64
        if (fly) {
          if (!canFly()) return this.say('我還不會用鞘翅飛', sender)
          this.sayFreely('好，我飛過去', sender)
          return this.#doCalls([{ cmd: 'fly', args: { pos: [nums[0], y, nums.at(-1)], range: 3 } }], ctx)
        }
        this.sayFreely('好，我過去', sender)
        return this.#doCalls([{ cmd: 'goto', args: { pos: [nums[0], y, nums.at(-1)], range: nums.length === 3 ? 3 : 24 } }, ...(toMe ? [{ cmd: 'come', args: { player: sender } }] : [])], ctx)
      }
      case 'guard': return calls('guard', { player: sender }, '好，我跟著你，你打什麼我就跟著打')
      case 'gifts': return this.say(await this.giftAdvice(sender), sender)
      case 'attack': {
        const go = (args, who) => {
          this.say(`好，我${weapon === 'bow' ? '用弓箭' : '去'}打${who}`, sender)
          return this.#doCalls([{ cmd: 'attack', args: { ...args, ...(weapon && { weapon }) } }], ctx)
        }
        if (person) { // a villager dies for good, so it takes the name, and the right one
          if (this.cfg.owner && sender !== this.cfg.owner) return this.say(`只有 ${this.cfg.owner} 可以叫我打村民`, sender)
          const v = await this.findVillager(person)
          return v ? go({ target: v.id, name: v.name, named: true }, v.name) : this.say(`叫 ${person} 的不只一位，或是我看不到，沒辦法確定是誰`, sender)
        }
        if (target === 'player') return this.say('我不打玩家', sender)
        if (isPerson(target)) return this.say('你要我打哪一位？說名字我就去', sender)
        const seen = !target && that ? ctx.speaker?.lookEntity : null
        if (seen?.refuse) return this.say(seen.refuse === 'villager' && seen.name ? `那是${seen.name}，真的要打就說「打${seen.name}」` : explain({ code: 'TARGET_REFUSED', evidence: { reason: seen.refuse } }), sender)
        // Without a target, or with several around, the body takes the one the player looks at
        return go({ ...(target && { target }), ...(that && { player: sender }), ...(count && !that && { count }) }, target ? mobLabel(target) : seen ? mobLabel(seen.type) : '那隻')
      }
      case 'give': {
        const have = countOf((await this.bridge.state())?.inv, item)
        const n = count ?? (have || (gatherTarget(item) ? 16 : 1))
        const give = { cmd: 'give_item', args: { player: sender, item, count: n } }
        if (have >= n) return calls('give_item', give.args, '好，拿給你')
        const stored = this.memory.chests().reduce((sum, c) => sum + countOf(c.items, item), 0) >= n - have
        this.sayFreely(stored ? '好，我去箱子拿給你' : `好，我去弄 ${n} 個${itemLabel(item)}給你`, sender)
        return this.#doCalls([stored ? { cmd: 'take', args: { item, count: n - have } } : { cmd: 'obtain', args: { item, count: n } }, give], ctx)
      }
      case 'dim': {
        if ((await this.bridge.state())?.dim === dim) return this.say(`我已經在${DIM_LABEL[dim]}了`, sender)
        if ((this.bridge.protocol ?? 1) < 3) return this.say('我還不會自己走傳送門', sender)
        return calls('goto', { dim }, `好，我去${DIM_LABEL[dim]}`)
      }
      case 'tunnel': {
        if (!canChores()) return this.say('挖隧道我還不會，要等我的身體更新', sender)
        const way = dir ?? facingOf(ctx.speaker)
        if (!way) return this.say('要往哪邊挖？說「往東挖隧道」，或看著要挖的方向再叫我', sender)
        const args = { dir: way, length: length ?? 16, ...(width && { width }), ...(height && { height }) }
        const far = ctx.speaker?.dist > 4
        this.sayFreely(`好，往${DIR_LABEL[way]}挖 ${args.length} 格${width || height ? `，${width ?? 1} 格寬 ${height ?? 2} 格高` : ''}`, sender)
        return this.#doCalls([...(far ? [{ cmd: 'come', args: { player: sender } }] : []), { cmd: 'tunnel', args }], ctx)
      }
      case 'clear': {
        if (!canChores()) return this.say('清地我還不會，要等我的身體更新', sender)
        let box = from && { from, to }
        if (!box) {
          if (!ctx.speaker?.pos) return this.#whereAreYou(sender)
          const a = clearAround(ctx.speaker, size ?? 9)
          box = { from: a.from, to: a.to }
          this.say(`好，我把這裡 ${a.side}×${a.side} 格、往上 16 格清空`, sender)
        } else this.sayFreely('好，我去清', sender)
        return this.#doCalls([{ cmd: 'clear_area', args: box }], ctx)
      }
      case 'pack': return this.#pack(ctx)
      case 'sort': {
        if (!canChores()) return this.say('整理箱子我還不會，要等我的身體更新', sender)
        const pos = ctx.speaker?.pos?.map(Math.floor)
        this.sayFreely('好，我整理附近的箱子', sender)
        return this.#doCalls([{ cmd: 'sort_chests', args: pos ? { pos } : {} }], ctx)
      }
      case 'torch': {
        if (!canChores()) return this.say('我還不會自己插火把，要等我的身體更新', sender)
        const change = torch !== undefined ? { autoTorch: torch } : { torchOutside: outside }
        this.memory.world.torches = { ...this.memory.world.torches, ...change }
        this.memory.save('world')
        const r = await this.bridge.setReflex(change)
        if (r?.err) return this.say('我的身體沒收到，等一下再說一次', sender)
        return this.say(torch === false ? '好，我不插火把了' : torch ? '好，暗的地方我會插火把' : outside ? '好，晚上在外面我也會插火把' : '好，外面我就不插了', sender)
      }
      case 'breed': {
        if (!canLife()) return later('餵動物生小動物')
        const who = mobLabel(animal)
        return calls('breed', { animal, ...(pairs && { pairs }) }, `好，我去餵 ${2 * (pairs ?? 1)} 隻${who}，讓牠們生小${who}`)
      }
      case 'shear':
        if (!canLife()) return later('剪羊毛')
        return calls('shear', count ? { count } : {}, count ? `好，我去剪 ${count} 隻羊的毛` : '好，我去剪附近的羊毛')
      case 'milk':
        if (!canLife()) return later('擠奶')
        return calls('milk', { ...(count && { count }), ...(animal && { animal }) }, `好，我去擠${count ? ` ${count} 桶` : ''}${animal === 'goat' ? '山羊' : animal === 'mooshroom' ? '哞菇' : '牛'}奶`)
      case 'fish':
        if (!canLife()) return later('釣魚')
        return calls('fish', count ? { count } : {}, count ? `好，我去釣魚，釣到 ${count} 樣就停` : '好，我去釣魚')
      case 'stand_guard': {
        if (!canLife()) return later('站崗')
        const at = ctx.speaker?.pos?.map(Math.floor)
        if (!at) return this.#whereAreYou(sender)
        const args = { pos: at, ...(range && { range }), ...(sec && { sec }) }
        const long = sec ? ` ${sec % 60 ? `${sec} 秒` : `${sec / 60} 分鐘`}` : ''
        this.say(`好，我在這裡站崗${long}，${args.range ?? 12} 格內的怪物我來打。要我走就說「停」`, sender)
        return this.#doCalls([{ cmd: 'stand_guard', args }], ctx)
      }
      case 'pickup': {
        if (!canLife()) return later('撿東西')
        if (here) {
          const at = (ctx.speaker?.lookBlock?.pos ?? ctx.speaker?.pos)?.map(Math.floor)
          if (!at) return this.#whereAreYou(sender)
          return calls('pickup', { pos: at, range: 8 }, '好，我把地上的東西撿起來')
        }
        if (await this.#keepInventory() === true) return this.say('伺服器開著死亡不掉落，你的東西應該都還在你身上', sender)
        const seen = this.#deaths.get(sender)
        const last = seen ?? await this.#lastDeath(sender)
        if (!last) return this.say('我不知道你死在哪裡。打座標給我，像「去 100 70 200」，到了再叫我撿', sender)
        const old = seen && this.now() - seen.at > 5 * 60000
        this.say(`好，我去 ${last.pos.join(', ')} 撿你的東西${old ? '。已經超過 5 分鐘了，東西可能消失了，我還是去看看' : ''}`, sender)
        return this.#doCalls(await this.#pickupCalls(last.pos, last.dim), ctx)
      }
      case 'explore': {
        if (!canLife()) return later('找地方')
        const label = STRUCTURE_LABEL[find]
        const s = await this.bridge.state()
        const need = STRUCTURE_DIM[find] ?? 'overworld'
        if (s?.dim && s.dim !== need) return this.say(`${label}在${DIM_LABEL[need]}，要先去${DIM_LABEL[need]}。說「去${DIM_LABEL[need]}」，到了再叫我找`, sender)
        const known = (this.memory.world.found ?? []).filter(f => f.find === find && (f.dim ?? 'overworld') === need)
        if (known.length && !again) {
          const k = s?.pos ? [...known].sort((a, b) => dist(a.pos, s.pos) - dist(b.pos, s.pos))[0] : known.at(-1)
          return this.say(`我記得 ${k.pos.join(', ')} 有一個${label}。要找別的就說「再找一個${label}」`, sender)
        }
        const args = { find, ...(radius && { radius }), ...(known.length && { exclude: known.map(k => k.pos) }) }
        this.sayFreely(`好，我去找${known.length ? '另一個' : ''}${label}，最遠找到 ${radius ?? 256} 格外`, sender)
        return this.#doCalls([{ cmd: 'explore', args }], ctx)
      }
      case 'bone_meal': {
        if (!canGear()) return later('用骨粉催熟')
        const look = that ? ctx.speaker?.lookBlock?.pos : null
        const at = ctx.speaker?.pos?.map(Math.floor)
        const r = range ?? 8
        const box = look ? { from: look, to: look } : at ? { from: [at[0] - r, at[1] - 3, at[2] - r], to: [at[0] + r, at[1] + 3, at[2] + r] } : { range: r }
        return calls('bone_meal', { ...box, ...(count && { count }) }, look ? '好，我用骨粉催這一格' : `好，我用骨粉把${at ? '你' : '我'}附近 ${r} 格內還沒長好的作物和樹苗催熟`)
      }
      case 'enchant': {
        if (!canGear()) return later('附魔')
        const inv = (await this.bridge.state())?.inv
        const held = ctx.speaker?.held ?? null
        const label = item ? itemLabel(item) : kind ? KIND_LABEL[kind] : null
        const handOver = what => this.say(`${itemLabel(what)}在你手上，我只能附魔我身上的東西。先把它丟給我（按 Q），再叫我附魔`, sender)
        if (!label) return held ? handOver(held) : this.say('要附魔哪一樣？說「附魔鐵鎬」或「附魔一本書」', sender)
        const mine = item ? (countOf(inv, item) > 0 ? item : null) : bestOfKind(inv, kind)
        const theirsHeld = held && (item ? held === item : ofKind(held, kind))
        if (theirsHeld && (theirs || !mine)) return handOver(held)
        if (!mine) return this.say(`我身上沒有${label}，要附魔的話先把它丟給我`, sender)
        return calls('enchant', { item: mine, ...(option && { option }) }, `好，我去附魔台把我的${mine === 'book' ? '一本書' : itemLabel(mine)}附魔${option ? `，選第 ${option} 項` : '，選我付得起最好的那項'}`)
      }
      case 'remedy': {
        const potion = autoPotion !== undefined
        if (!canGear()) return later(potion ? '自動喝藥水' : '自動拿圖騰')
        const change = potion ? { autoPotion } : { autoTotem }
        this.memory.world.remedies = { ...this.memory.world.remedies, ...change }
        this.memory.save('world')
        const r = await this.bridge.setReflex(change)
        if (r?.err) return this.say('我的身體沒收到，等一下再說一次', sender)
        const on = potion ? autoPotion : autoTotem
        return this.say(potion ? (on ? '好，著火、快淹死或快沒血的時候，我會自己喝藥水' : '好，我不自己喝藥水了') : (on ? '好，有危險的時候我會把不死圖騰拿到副手' : '好，我不自己拿圖騰了'), sender)
      }
      case 'boat': return this.say(ok ? '好，路上有大片水的時候我會坐船' : '好，之後我都用走的，不坐船', sender)
      case 'fly_to_me': {
        if (!canFly()) return this.say('我還不會用鞘翅飛', sender)
        const at = ctx.speaker?.pos ? { pos: ctx.speaker.pos } : await this.locate(sender)
        if (!at) return this.#whereAreYou(sender)
        const here = (await this.bridge.state())?.dim
        if (at.dim && here && at.dim !== here) return calls('come', { player: sender }, '好，我過去找你') // through a portal first
        this.sayFreely('好，我飛過去', sender)
        return this.#doCalls([{ cmd: 'fly', args: { pos: at.pos.map(Math.floor), range: 3 } }, { cmd: 'come', args: { player: sender } }], ctx)
      }
      case 'go': if (fly) {
        const w = this.memory.findWaypoint(name)
        if (!canFly()) return this.say('我還不會用鞘翅飛', sender)
        this.sayFreely(`好，我飛去${name}`, sender)
        return this.#doCalls([{ cmd: 'fly', args: { pos: w.pos, range: 3 } }], ctx)
      }
        return calls('go_waypoint', { name }, `好，我去${name}`)
      case 'harvest': return calls('harvest', { ...(crop && { crop }) }, `好，我去收${crop ? cropLabel(crop) : '田裡熟的作物'}，收完會補種`)
      case 'permit': {
        const min = Math.min(minutes, MAX_PERMIT_MIN)
        this.permit = { by: sender, until: this.now() + min * 60000, minutes: min }
        clearTimeout(this.#permitTimer)
        this.#permitTimer = setTimeout(() => this.endPermit('時間到了'), min * 60000)
        this.#permitTimer.unref?.()
        return this.say(`好，接下來 ${min} 分鐘 Da-Hye 可以自己安排我做事。說「停」或「收回授權」就結束`, sender)
      }
      case 'unpermit': return this.say(this.endPermit() ? '好，授權收回了' : '現在沒有授權喔', sender)
      case 'protect': {
        const at = ctx.speaker?.pos
        if (!at) return this.say('我看不到你在哪，站在要保護的地方旁邊再跟我說', sender)
        const r = Math.min(size ?? PROTECT_RADIUS, 64)
        const box = building && await buildingAround(this.bridge, at.map(Math.floor))
        const dim = (await this.bridge.state())?.dim
        const n = this.memory.protectedAreas.length + 1
        const [from, to] = box || [[at[0] - r, at[1] - 10, at[2] - r], [at[0] + r, at[1] + 30, at[2] + r]]
        if (!this.memory.protect(`保護區${n}`, from, to, dim)) return this.say('保護區記滿了，要先取消一些', sender)
        if (box) return this.say(`好，這棟是保護區了，範圍 ${from[0]}, ${from[2]} 到 ${to[0]}, ${to[2]}，我在裡面不會挖也不會放東西`, sender)
        return this.say(`好，你周圍 ${r} 格是保護區了，我在裡面不會挖也不會放東西`, sender)
      }
      case 'unprotect': {
        const all = /所有|全部/.test(text)
        // "取消保護區 東邊房子": the longest name that was said
        const named = this.memory.protectedAreas.map(a => a.name).filter(x => text.includes(x.replace(/\s+/g, '').toLowerCase())).sort((a, b) => b.length - a.length)[0]
        if (all || named) return this.say(this.memory.unprotect(a => all || a.name === named) ? `好，${all ? '所有保護區' : named}取消了` : '現在沒有保護區', sender)
        const n = this.memory.unprotect(a => this.arbiter.guard.areaAt(ctx.speaker?.pos, null) === a)
        return this.say(n ? '好，這裡不是保護區了' : ctx.speaker?.pos ? '你站的地方不是保護區喔' : '我看不到你在哪，站到保護區裡再跟我說', sender)
      }
      case 'protected_list': {
        const list = this.memory.protectedAreas
        return this.say(list.length ? `保護區有 ${list.length} 個：${list.map(a => `${a.name}（${a.min[0]}, ${a.min[2]} 到 ${a.max[0]}, ${a.max[2]}）`).join('、')}` : '現在沒有保護區', sender)
      }
    }
  }

  async #think(ctx, epoch) {
    const { sender, text, speaker, traceId } = ctx
    if (epoch !== this.arbiter.epoch) return
    let d
    this.#deciding++
    try {
      d = await this.desk.decide({ text, sender, speaker, memory: this.memory, state: await this.bridge.state(), task: this.arbiter.doing, players: this.players })
    } catch (e) {
      if (!(e instanceof LlmError)) throw e
      this.trace(traceId, 'l1_error', { error: e.message })
      if (this.now() - this.#lastSorry > 30000) this.say('我剛剛恍神了，可以再說一次嗎？', sender)
      this.#lastSorry = this.now()
      return
    } finally {
      this.#deciding--
    }
    this.trace(traceId, 'l1', d)
    if (epoch !== this.arbiter.epoch) return
    switch (d.route) {
      case 'direct':
        if (await this.#outOfSight(d.calls, ctx)) return
        this.say(d.ack || '好', sender)
        return this.#doCalls(d.calls, ctx)
      case 'query': return this.#query(d.queryKey, ctx)
      case 'planner': return this.#requestPlan({ goalText: text, requester: sender, ack: d.ack, traceId })
      case 'clarify':
        this.say(d.ack || '你可以說清楚一點嗎？', sender)
        return this.addressing.touch(sender, 30000)
      default: return this.#chat(ctx, d.ack || '嗯嗯')
    }
  }

  /** "早安" is answered with "早安". */
  #greeting(text) {
    const same = this.voice && /早安|午安/.exec(text)?.[0]
    return same ? `${same}！` : this.#oneOf(GREETINGS)
  }

  /** Fixed first line without a voice, otherwise any but the last one used. */
  #oneOf(lines) {
    if (!this.voice) return lines[0]
    const rest = lines.filter(l => l !== this.#lastPick)
    return (this.#lastPick = rest[Math.floor(Math.random() * rest.length)])
  }

  /** Small talk: a call of its own, that knows what is going on. `plain` is for when the model has nothing to say. */
  async #chat({ sender, text }, plain, advice = false) {
    const { epoch } = this.arbiter
    const out = await this.voice?.reply({ text, sender, advice, game: advice ? this.knowledge?.find(text, { limit: 3, maxTokens: 400 }) : [] }).catch(e => this.trace(null, 'voice_error', { error: e.message }))
    if (epoch !== this.arbiter.epoch) return // told to stop in the meantime
    return this.say(out || (this.voice ? this.voice.plain(plain, text) ?? '嗯嗯，我在聽' : plain), sender)
  }

  /** "你記得我剛剛說什麼嗎": from the chat lines, further back than the model usually gets. */
  async #recallTalk({ sender, text }) {
    const { epoch } = this.arbiter
    const lines = this.chatBox.filter(l => l.from === sender).slice(-13, -1).map(l => l.text) // the last one is this question
    if (!lines.length) return this.say('我沒聽到你前面說什麼耶', sender)
    const out = await this.voice.recall({ text, sender, lines }).catch(e => this.trace(null, 'voice_error', { error: e.message }))
    if (epoch !== this.arbiter.epoch) return
    return this.say(out || `你剛剛說「${lines.at(-1).slice(0, 40)}」`, sender)
  }

  /** "鑽石要用什麼鎬挖": from the cards and the game's files. False when nothing about it is written there. */
  async #explainGame({ sender, text }) {
    const game = this.knowledge.find(text, { limit: 3, maxTokens: 400 })
    if (!game.length) return false
    const { epoch } = this.arbiter
    const out = await this.voice.explain({ text, sender, game }).catch(e => this.trace(null, 'voice_error', { error: e.message }))
    if (epoch !== this.arbiter.epoch) return true
    // "盾牌怎麼做" must not end in making one: without the model's words, the line from the game's files is read out
    const line = /怎麼|如何|什麼|哪/.test(text) && this.knowledge.itemsIn(text).map(id => this.knowledge.itemLine(id)).find(Boolean)
    if (!out && !line) return false
    await this.say(out ?? line, sender)
    return true
  }

  /** "整理背包，等等要去地獄": she decides what comes along, and the rest goes into the chests. */
  async #pack(ctx) {
    const { sender, text } = ctx
    const inv = (await this.bridge.state())?.inv ?? {}
    if (!Object.values(inv).some(n => n > 0)) return this.say('我身上是空的，沒有東西要整理', sender)
    this.say('好，我看一下哪些用得到', sender)
    const { epoch } = this.arbiter
    const said = this.chatBox.filter(l => l.from === sender).slice(-4, -1).map(l => l.text)
    const { keep, store, by } = await decidePack({ llm: this.judgeLlm, inv, text, said, knowledge: this.knowledge, timeoutMs: this.cfg.judge?.timeoutMs, trace: (stage, data) => this.trace(ctx.traceId, stage, data) })
    if (epoch !== this.arbiter.epoch) return // told to stop in the meantime
    this.trace(ctx.traceId, 'packed', { by, keep, store })
    if (!store.length) return this.say('這些都用得到，我全部帶著', sender)
    const name = id => this.knowledge?.name(id) ?? itemLabel(id)
    this.say(keep.length ? `我帶著${keep.slice(0, 6).map(name).join('、')}${keep.length > 6 ? `等 ${keep.length} 樣` : ''}，其他 ${store.length} 樣放進箱子` : '這趟都用不到，我全部放進箱子', sender)
    this.#doCalls([{ cmd: 'store', args: { items: store } }], ctx)
  }

  /** "昨天我們做了什麼": from the diary, which the code writes. */
  async #tellDiary({ sender, text }) {
    const lines = this.journal.about(text, 8).map(e => this.journal.line(e))
    if (!lines.length) return this.say('我的日記裡沒有記到這個', sender)
    const { epoch } = this.arbiter
    const out = await this.voice?.answer({ text, sender, deeds: lines }).catch(e => this.trace(null, 'voice_error', { error: e.message }))
    if (epoch !== this.arbiter.epoch) return
    return this.say(out || `我記得：${lines.slice(-4).join('；')}`, sender)
  }

  async #query(queryKey, ctx) {
    const answer = await this.secretary.answer(queryKey, ctx)
    if (answer) return this.sayFreely(answer, ctx.sender, ctx.text)
    if (!this.mailbox.present() && this.voice) {
      const deeds = (this.journal?.about(ctx.text, 5) ?? []).map(e => this.journal.line(e))
      const out = await this.voice.answer({ text: ctx.text, sender: ctx.sender, deeds, game: this.knowledge?.find(ctx.text, { limit: 3, maxTokens: 400 }) }).catch(e => this.trace(null, 'voice_error', { error: e.message }))
      if (out) return this.say(out, ctx.sender)
    }
    if (!this.mailbox.present()) return this.say('這個我現在答不出來', ctx.sender)
    this.say('我翻一下帳本喔！', ctx.sender)
    this.mailbox.post(questionJob({ ...this.#jobBase(), question: ctx.text, requester: ctx.sender, state: await this.bridge.state() }), { requester: ctx.sender, traceId: ctx.traceId })
  }

  // ---- doing ----
  async #whereAreYou(player) {
    const pos = (await this.bridge.state())?.pos
    this.say(`我看不到你，離太遠了。${pos ? `我在 ${pos.map(Math.floor).join(', ')}。` : ''}你走近一點，或打座標給我，像「我在 100 70 200」`, player)
  }

  /** Where a player is: from the server if it can be asked, else where they were seen a short while ago (a guess). */
  locate = async player => {
    const at = await this.locator(player)
    if (at) return at
    const last = this.memory.world.lastSeen[player]
    return last && this.now() - last.at < LAST_SEEN_MS ? { pos: last.pos, guess: true } : null
  }

  /** The player's hearts with the villagers around her, and what to give whom, as one line. */
  async giftAdvice(player) {
    if (!this.gifts?.ready) return '我在這裡看不到村民的好感，要在你自己的伺服器上才看得到'
    try {
      const seen = await this.lookForVillagers()
      if (seen && !seen.mca) return '這個世界沒有 MCA 村民'
      const rows = await this.gifts.read(player, seen?.villagers ?? [])
      if (!rows) return '我讀不到你的資料，你在線上嗎？'
      const have = await this.gifts.inventory(player)
      return adviceText(rows, r => {
        const mine = this.gifts.best(r, have, 1)
        return mine.length ? mine : this.gifts.best(r, null, 1)
      }, itemLabel)
    } catch (e) {
      this.trace(null, 'gifts_failed', { error: e.message })
      return '我問不到伺服器，等一下再試試看'
    }
  }

  /** Now and then, notes what villagers around her were given, so that a gift the player made is remembered. */
  async #watchGifts() {
    const player = this.owner
    if (!this.gifts?.ready || !player || !this.#players.has(player) || this.now() - (this.giftsReadAt ?? 0) < GIFT_WATCH_MS) return
    this.giftsReadAt = this.now()
    const seen = await this.lookForVillagers().catch(() => null)
    if (seen?.mca && seen.villagers?.length) await this.gifts.read(player, seen.villagers).catch(e => this.trace(null, 'gifts_failed', { error: e.message }))
  }

  /** Asks the body for the villagers around her and remembers where they are. */
  async lookForVillagers() {
    const r = await this.bridge.villagers()
    for (const { id, name, pos } of r?.villagers ?? []) {
      this.villagerNames.set(id, name)
      if (pos) this.#villagersSeen.set(id, { id, name, pos, at: this.now() })
    }
    return r
  }

  /** Where a villager (id, or a name that only one has) is or was: { id, name, pos, sec_ago } */
  findVillager = async who => {
    await this.lookForVillagers().catch(() => null)
    const all = [...this.#villagersSeen.values()]
    const hits = all.filter(v => v.id === who).concat(all.filter(v => v.name === who))
    return hits.length === 1 ? { ...hits[0], sec_ago: Math.round((this.now() - hits[0].at) / 1000) } : null
  }

  /** Going to a player she cannot see: the skill looks for them. When there is nowhere to look, say so at once. */
  async #outOfSight(calls, ctx) {
    const first = calls[0]
    if (ctx.speaker?.pos || !['come', 'follow', 'guard', 'give_item'].includes(first?.cmd) || first.args.player !== ctx.sender) return false
    if (await this.locate(ctx.sender)) this.#doCalls(['follow', 'guard'].includes(first.cmd) ? [{ cmd: 'come', args: { player: first.args.player } }, ...calls] : calls, ctx)
    else await this.#whereAreYou(ctx.sender)
    return true
  }

  /** Something that can be mined is missing and nobody is there to plan: offer to fetch it and then go on. */
  #offerToFetch(task, err) {
    const need = err.evidence?.need
    if (task.kind !== 'calls' || err.code !== 'MISSING_MATERIAL' || !need?.length || !need.every(n => gatherTarget(n.item))) return false
    const fetch = need.flatMap(({ item, count }) => [
      { cmd: 'gather', args: { item, count } },
      ...(Object.values(SMELT).includes(item) && gatherTarget(item).item !== item ? [{ cmd: 'smelt', args: { item, count } }] : []),
    ])
    this.#ask(task.requester, `${explain(err)}，要我去採嗎？`, {
      yes: () => {
        this.say('好，我去採', task.requester)
        this.#doCalls([...fetch, ...task.calls.slice(task.index)], { sender: task.requester, speaker: task.speaker, text: task.goalText, traceId: task.traceId })
      },
      no: () => this.say('好，那先不做', task.requester),
    })
    return true
  }

  /**
   * No portal to go through: a nether portal is built only after the player said yes in the game, every time, and right
   * where she stands then. Without the blocks for one she says what is missing.
   */
  async #offerPortal(task, err) {
    const e = err.evidence ?? {}
    const to = task.requester
    if (e.need !== 'nether_portal') return this.say(explain(err), to)
    if (!e.canBuild) return this.say(`${explain(err)}。要我蓋一座的話，身上要有 10 塊黑曜石、4 塊做角的方塊和打火石，現在黑曜石有 ${e.obsidian ?? 0} 塊`, to)
    if (this.cfg.owner && to !== this.cfg.owner) return this.say(`${explain(err)}。要蓋門得 ${this.cfg.owner} 同意`, to)
    const s = await this.bridge.state()
    const pos = s?.pos?.map(Math.floor)
    if (!pos) return this.say(explain(err), to)
    const area = this.arbiter.guard?.areaAt(pos, s.dim, MARGIN)
    if (area) return this.say(`${explain(err)}。這裡離保護區「${area.name}」太近，不能蓋門，帶我到別的地方再叫我`, to)
    const rest = task.kind === 'calls' ? task.calls.slice(task.index) : [{ cmd: 'goto', args: { dim: e.to } }]
    this.#ask(to, `${explain(err)}。我身上的材料夠，可以在我面前（${pos.join(', ')}）蓋一座地獄門嗎？蓋了就會一直留在那裡`, {
      yes: () => {
        this.say('好，我在這裡蓋', to)
        this.#doCalls([{ cmd: 'build_portal', args: {} }, ...rest], { sender: to, speaker: task.speaker, text: task.goalText ?? '', traceId: task.traceId }, { portalOk: { pos } })
      },
      no: () => this.say('好，不蓋。要過去的話，帶我到有門的地方再叫我', to),
    })
  }

  /** Built blocks or chests where she is to dig: only after the player said yes in the game, every time. */
  #offerDig(task, err) {
    const e = err.evidence ?? {}
    const to = task.requester
    if (this.cfg.owner && to !== this.cfg.owner) return this.say(`那裡有人蓋的東西，要挖得 ${this.cfg.owner} 同意`, to)
    // the containers are told apart below, so they are not counted twice among the blocks
    const built = Object.entries(e.built ?? {}).filter(([b]) => !(e.containers?.length && /chest|barrel|shulker_box/.test(b))).sort((a, b) => b[1] - a[1])
    const what = [
      ...(built.length ? [`人蓋的方塊：${built.slice(0, 3).map(([b, n]) => `${itemLabel(b)} ${n} 個`).join('、')}${built.length > 3 ? ' 等' : ''}`] : []),
      ...(e.containers?.length ? [`${built.length ? '還有 ' : ''}${e.containers.length} 個箱子（${e.containers[0].join(', ')}${e.containers.length > 1 ? ' 等' : ''}），裡面的東西會掉出來`] : []),
    ].join('，')
    const call = task.calls[task.index]
    this.#ask(to, `那裡有${what}。挖掉就回不來了，確定要挖嗎？`, {
      yes: () => {
        this.say('好，我照樣挖', to)
        this.#doCalls([{ ...call, args: { ...call.args, confirmed: true } }, ...task.calls.slice(task.index + 1)], { sender: to, speaker: task.speaker, text: task.goalText ?? '', traceId: task.traceId })
      },
      no: () => this.say('好，不挖', to),
    })
  }

  /** Out of the End everybody lands at their own spawn point, which may be far apart: ask instead of walking off. */
  #afterEndExit(player, base, at = {}) {
    const dim = at.dim?.replace(/^minecraft:/, '')
    const out = dim && dim !== 'the_end' // she came out after the player, and he is not in sight
    const ctx = { sender: player, text: '' }
    const after = [{ cmd: 'come', args: { player } }, { cmd: 'follow', args: { ...base.args, player } }]
    this.#ask(player, out ? `我們都出了終界，可是我們的重生點不一樣，我在 ${at.pos?.map(Math.floor).join(', ') ?? '我的重生點'}，可能離你很遠。要我走去找你嗎？` : '你從終界出口回去了。我出去會回到我自己的重生點，可能離你很遠。要我出去以後走去找你嗎？', {
      yes: () => {
        this.say(out ? '好，我走去找你' : '好，我出去找你', player)
        this.#doCalls(out ? after : [{ cmd: 'goto', args: { dim: 'overworld' } }, ...after], ctx)
      },
      no: () => {
        this.say(out ? '好，我在這裡等你' : '好，我出去以後在重生點等你', player)
        if (!out) this.#doCalls([{ cmd: 'goto', args: { dim: 'overworld' } }], ctx)
      },
    })
  }
  #doCalls(calls, ctx, { portalOk = null } = {}) {
    if (calls[0].cmd === 'stop') {
      this.#dropPlans()
      this.arbiter.halt()
      return
    }
    // Writing down a place needs no body, so it must not interrupt anything
    const deed = calls.filter(c => {
      if (c.cmd !== 'set_waypoint' || !ctx.speaker?.pos) return true
      if (!this.memory.setWaypoint(c.args.name, ctx.speaker.pos)) this.say('路點記滿了，這個沒記到', ctx.sender)
      return false
    })
    if (!deed.length) return
    const task = new CallsTask({ calls: deed, requester: ctx.sender, speaker: ctx.speaker, goalText: ctx.text, traceId: ctx.traceId, portalOk },
      { memory: this.memory, retryDelayMs: this.retryDelayMs, tell: text => this.say(text, ctx.sender), locate: this.locate, trace: (stage, data) => this.trace(ctx.traceId, stage, data) })
    const later = LATER.test(ctx.text)
    // "Follow me" means: leave that alone for now. Do not ask about it a second later.
    if (!later && ['follow', 'guard'].includes(deed.at(-1).cmd) && this.arbiter.current) this.arbiter.current.asked = true
    if (!this.arbiter.submit(task, { preempt: !later })) this.say('我手上排太多事了，等我做完一些再說', ctx.sender)
  }

  #onTaskEnd(task, { status, err, sec }) {
    if (task.kind === 'plan') this.memory.setPlan('activePlan', null)
    if (task.order) task.order.err = err ?? null
    if (status === 'suspended' || status === 'cancelled') return
    if (status === 'done') {
      const failed = task.saved?.failed ?? []
      if (failed.length) {
        const why = [...new Set(failed.slice(0, 5).map(f => `${describeCall(task.saved.plan.steps.find(s => s.id === f.id))}，${explain(task.saved.record[f.id]?.tries?.at(-1)?.err ?? f)}`))]
        this.secretary.trouble = { at: this.now(), title: task.title, why: `${why.slice(0, 2).join('；')}${failed.length > 2 ? `（一共 ${failed.length} 步）` : ''}` }
      }
      this.memory.addResult(`${task.title}：${failed.length ? `有 ${failed.length} 步沒做成` : '完成'}`)
      const last = (task.calls?.length ?? 0) - 1
      const report = task.kind === 'plan' ? null : reportCall(task.calls[last], task.evidence[last])
      this.#diary(failed.length ? 'failed' : 'done', `${task.title}：${failed.length ? `有 ${failed.length} 步沒做成` : report ?? '完成'}`, task.requester)
      if (task.kind === 'plan') return this.sayFreely(task.report(), task.requester)
      const moved = ['come', 'follow', 'guard', 'go_waypoint'].includes(task.calls[last].cmd)
      return this.sayFreely(report ?? (sec > 8 && !moved ? '好了' : null), task.requester)
    }
    this.memory.addResult(`${task.title}：失敗，${explain(err)}`)
    this.#diary('failed', `${task.title}：沒做成，${explain(err)}`, task.requester)
    this.secretary.trouble = { at: this.now(), title: task.title, why: explain(err) }
    this.trace(task.traceId, 'task_failed', { title: task.title, err })
    const replans = task.saved?.replans ?? 0
    if (err.action === 'prereq' && replans < 1 && this.mailbox.present()) {
      const failure = { code: err.code, evidence: err.evidence, done: task.kind === 'plan' ? task.saved.done : task.calls.slice(0, task.index).map(describeCall), stuck_at: task.step ?? task.calls?.[task.index] }
      return this.#requestPlan({ goalText: task.goalText ?? task.title, requester: task.requester, ack: `${explain(err)}，我想一下怎麼弄`, traceId: task.traceId, failure, replans: replans + 1 })
    }
    if (err.code === 'NO_PORTAL') return this.#offerPortal(task, err)
    if (err.code === 'NEEDS_CONFIRMATION' && (err.evidence?.built || err.evidence?.containers) && task.kind === 'calls') return this.#offerDig(task, err)
    if (err.code === 'PLAYER_OUT_OF_RANGE' && err.evidence?.dim) return this.say(`你在${DIM_LABEL[err.evidence.dim] ?? '別的世界'}，我過不去。你回來再叫我`, task.requester)
    if (task.kind === 'plan') return this.sayFreely(task.report(err), task.requester)
    if (err.code === 'PLAYER_OUT_OF_RANGE') return this.#whereAreYou(task.requester)
    if (this.#offerToFetch(task, err)) return
    this.sayFreely(task.calls.length > 1 ? `${describeCall(task.calls[task.index])}沒成功，${explain(err)}` : explain(err), task.requester)
  }

  #askResume(task) {
    this.#ask(task.requester, `剛剛的「${task.title}」做到一半，要繼續嗎？`, {
      yes: () => {
        const t = this.arbiter.resume()
        return this.say(t ? '好，我接著做' : '那件事已經沒了', task.requester)
      },
      no: () => {
        this.arbiter.dropSuspended()
        return this.say('好，那就不做了', task.requester)
      },
    })
  }

  #ask(player, text, { yes, no }, ms = 120000) {
    this.#question = { player, until: this.now() + ms, yes, no }
    this.addressing.touch(player, ms)
    this.say(text, player)
  }

  // ---- L2 ----
  #jobBase() {
    return { requestId: newId('req'), botId: this.cfg.botId, worldId: this.cfg.worldId, memory: this.memory, now: this.now(), around: this.situation() }
  }

  async #requestPlan({ goalText, requester, ack, traceId, failure, replans = 0 }) {
    if (!this.mailbox.present()) return this.say('這個要好好規劃，可是幫我動腦的現在不在線上，晚點再試', requester)
    this.say(ack || '好，我想一下怎麼做', requester)
    // A new big wish replaces the one still being thought about
    this.mailbox.withdraw((job, local) => job.job_type === 'plan_action' && local.requester === requester)
    const { epoch } = this.arbiter
    const state = await this.bridge.state()
    if (epoch !== this.arbiter.epoch) return
    this.mailbox.post(planJob({ ...this.#jobBase(), goalText, requester, caps: this.caps.l2, state, failure }), { requester, traceId, replans })
  }

  #dropPlans() {
    this.mailbox.withdraw(job => job.job_type === 'plan_action' || job.job_type === 'talk')
  }

  #onL2Result(job, value, local) {
    this.trace(local.traceId, 'l2_result', { request_id: job.request_id, job_type: job.job_type, sec: (this.now() - job.created_at) / 1000, value })
    if (job.job_type === 'secretary_qa') return this.say(value, local.requester)
    if (job.job_type === 'talk') {
      if (value.reply) return this.say(value.reply, local.requester)
      value = value.plan
    }
    if (job.job_type === 'memory_compact') return this.trace(null, 'memory_compacted', this.memory.applyCompact(value, job.created_at))
    this.startPlan(value, local)
  }

  /** order: where an assistant outside the game can look up what became of it. */
  startPlan(plan, { requester, traceId, replans, preempt = false, order = {} }) {
    const start = () => {
      const task = this.#planTask({ plan, requester, traceId, replans })
      Object.assign(task, { order })
      Object.assign(order, { task, state: null })
      if (this.arbiter.submit(task, { preempt })) return
      order.state = 'refused'
      this.say('我手上排太多事了，這個先放著', requester)
    }
    // The question about a changed life is written here, so that a plan cannot play it down
    // An answer can only be judged while its question is open, so only as the first step. Later ones are refused by the body
    const { dialogue } = this
    const life = plan.steps.map((s, i) => lifeChange(s, { names: this.villagerNames, dialogue: i ? null : dialogue })).filter(Boolean)
    const targets = plan.steps.filter(s => s.cmd === 'attack' && this.villagerNames.has(s.args.target)).map(s => s.args.target)
    if (!plan.ask_first && !life.length) return start()
    order.state = 'waiting_for_yes'
    this.#ask(requester, life.length ? `這件事要你點頭：${life.join('、')}。可以嗎？` : `${plan.say_before} ${plan.ask_first_reason} 要開始嗎？`, {
      yes: () => {
        if (life.length) plan.life_ok = { dialogue, targets }
        this.say('好，開始！', requester)
        start()
      },
      no: () => {
        order.state = 'declined'
        this.memory.save('world')
        return this.say('好，那先不做', requester)
      },
    })
  }

  /** Ends the permission. Work that the assistant started on its own is stopped. Returns whether there was one. */
  endPermit(why) {
    const had = this.permit
    this.permit = null
    clearTimeout(this.#permitTimer)
    if (!had) return false
    if (why) {
      const own = [this.arbiter.current, ...this.arbiter.queue].some(t => t?.order?.autonomous)
      if (own) this.stopAll('cancel')
      this.say(`授權${why}${own ? '，我先停下來' : ''}`, had.by)
    }
    return true
  }

  /** Goes on with the plan that was put aside. Returns it, or null. */
  resumePlan() {
    if (this.arbiter.suspended?.kind !== 'plan') return null
    this.#question = null // "shall I go on?" is answered
    return this.arbiter.resume()
  }

  stopAll(mode) {
    this.#dropPlans()
    setImmediate(() => this.bridge.cancelCurrent().catch(() => null))
    if (mode !== 'cancel') return this.arbiter.halt()
    this.#question = null
    return this.arbiter.cancelAll()
  }

  #planTask(saved) {
    return new PlanTask(saved, {
      memory: this.memory, now: this.now, retryDelayMs: this.retryDelayMs, block: pos => this.bridge.block(pos),
      say: text => this.say(text, saved.requester), locate: this.locate, dialogue: () => this.dialogue, findVillager: this.findVillager, workCheckMs: this.workCheckMs, stallMs: this.stallMs, trace: (stage, data) => this.trace(saved.traceId, stage, data),
    })
  }

  /** A plan that was cut off by a restart of this program is offered again. */
  #restorePlan() {
    const saved = this.memory.world.activePlan ?? this.memory.world.suspendedPlan
    if (!saved) return
    this.memory.setPlan('activePlan', null)
    const bad = saved.plan.steps.find(s => !checkCall(this.caps.l2, s, { speaker: saved.requester, players: [saved.requester, s.args?.player] }).ok)
    if (bad) return this.memory.setPlan('suspendedPlan', null)
    const task = this.#planTask(saved)
    task.status = 'suspended'
    this.arbiter.suspended = task
    this.memory.setPlan('suspendedPlan', saved)
  }

  // ---- quiet times ----
  /** Called every few seconds: she looks around by herself, whether or not anybody talks to her. */
  async lookAround() {
    if (!this.arbiter.offline) await this.awareness?.look()
  }

  /**
   * Called about once a minute: the model hears what is going on and forms a thought, which later answers build on.
   * She speaks up only about what a player would want to hear, and not more often than every lookQuietMs.
   */
  async ponder() {
    const { awareness, voice, arbiter } = this
    if (!voice || !awareness?.last || !awareness.last.players.length || arbiter.offline || arbiter.inDanger || this.#deciding || this.#lines.length) return
    const t = this.now()
    const news = awareness.events.filter(e => e.worth && e.at > this.#toldEvents && t - e.at < 2 * 60000).at(-1)
    const asking = this.#question && this.#question.until > t
    const reason = news && !asking && t - this.#spokeUpAt >= (this.cfg.lookQuietMs ?? 5 * 60000) ? news.text : null
    const { epoch } = arbiter
    const heard = this.#lastHeard
    const r = await voice.look({ reason }).catch(e => this.trace(null, 'voice_error', { error: e.message }))
    if (r?.thought) this.thought = { at: this.now(), text: r.thought }
    if (!reason || epoch !== arbiter.epoch || heard !== this.#lastHeard) return // somebody talked to her: not now
    this.#toldEvents = news.at
    this.#spokeUpAt = this.now()
    this.say(r?.say || reason)
  }

  /** Called about once a minute. */
  housekeeping() {
    this.#watchGifts()
    const { lines, compactedAt } = this.memory.digest
    if (!this.canCompact || !this.mailbox.present() || lines.length < COMPACT_MIN_LINES || this.mailbox.openJobs('memory_compact').length) return
    const since = this.now() - compactedAt
    if (since < COMPACT_EVERY_MS && this.now() - this.#lastHeard < IDLE_MS) return
    if (since < IDLE_MS) return
    this.mailbox.post(compactJob(this.#jobBase()))
  }
}
