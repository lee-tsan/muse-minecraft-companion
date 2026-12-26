// Looks around every few seconds, whether or not anybody talks to her, so that she knows what is going on.
// Only facts from the body and the server. Whether something is worth saying is decided in brain.js.
import { DIM_LABEL } from './errors.js'
import { itemLabel } from './items.js'
import { isPerson, mobLabel } from './mobs.js'

const KEEP = 12
const FRESH_MS = 10 * 60000
const LOW_HP = 6
const CLOCK_MS = 2 * 60000 // the server is asked for the time this often, and in between it is counted on
const DUSK = [11500, 13000] // ticks of the day: the last light before monsters come out
const MONSTERS = new Set(['zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'bogged', 'creeper', 'spider', 'cave_spider', 'witch', 'slime', 'phantom', 'pillager', 'vindicator', 'evoker', 'ravager',
  'blaze', 'ghast', 'magma_cube', 'hoglin', 'piglin_brute', 'wither_skeleton', 'wither', 'warden', 'breeze', 'guardian', 'elder_guardian', 'silverfish', 'endermite', 'vex', 'grim_reaper'])
const PRECIOUS = ['diamond', 'emerald', 'ancient_debris', 'netherite_ingot', 'netherite_scrap', 'totem_of_undying', 'elytra', 'nether_star']
const plain = id => String(id ?? '').replace(/^\w+:/, '')
const label = id => (isPerson(id) ? '村民' : mobLabel(id))

export class Awareness {
  /** The last look: { at, state, players, monsters, animals, daytime }, or null */
  last = null
  /** { at, kind, text, worth }: worth marks what a player would want to hear */
  events = []
  #low = new Set() // players whose low health has been noted
  #dusk = false
  #clock = null // { at, ticks }
  #busy = false

  constructor({ bridge, serverAsk = null, now = Date.now }) {
    Object.assign(this, { bridge, serverAsk, now })
  }

  note(kind, text, worth = false) {
    this.events = [...this.events, { at: this.now(), kind, text, worth }].slice(-KEEP)
  }

  /** One look around. Never throws: a missed look does not matter. */
  async look() {
    if (this.#busy) return this.last
    this.#busy = true
    try {
      const state = await this.bridge.state()
      if (!state?.inWorld) return (this.last = null)
      const [seen, time] = await Promise.all([this.bridge.look('/entities?range=24').catch(() => null), this.#daytime(state.day)])
      const all = seen?.ok ? seen.entities ?? [] : []
      const kind = e => plain(e.type)
      const now = {
        at: this.now(), state, daytime: time,
        players: all.filter(e => kind(e) === 'player').map(({ name, hp, dist }) => ({ name, hp, dist })),
        monsters: count(all.filter(e => MONSTERS.has(kind(e))).map(e => e.type)),
        others: count(all.filter(e => kind(e) !== 'player' && e.hp != null && !MONSTERS.has(kind(e))).map(e => e.type)),
      }
      this.#compare(this.last, now)
      this.last = now
      return now
    } finally {
      this.#busy = false
    }
  }

  async #daytime(day) {
    if (!this.serverAsk) return null
    const c = this.#clock
    // A slept night moves the clock: ask again when day and night changed
    if (c && c.day === day && this.now() - c.at < CLOCK_MS) return Math.floor(c.ticks + (this.now() - c.at) / 50) % 24000
    const [answer] = await this.serverAsk(['time query daytime']).catch(() => [])
    const n = Number(/(\d+)/.exec(answer ?? '')?.[1] ?? NaN)
    this.#clock = Number.isFinite(n) ? { at: this.now(), ticks: n % 24000, day } : null
    return this.#clock?.ticks ?? null
  }

  #compare(old, now) {
    for (const p of now.players) {
      if (p.hp == null) continue
      if (p.hp > LOW_HP) this.#low.delete(p.name)
      else if (p.hp > 0 && !this.#low.has(p.name)) {
        this.#low.add(p.name)
        this.note('player_low', `${p.name} 只剩 ${Math.ceil(p.hp)} 點血`, true)
      }
    }
    const overworld = plain(now.state.dim) === 'overworld'
    if (overworld && now.daytime != null) {
      const dusk = now.daytime >= DUSK[0] && now.daytime < DUSK[1]
      if (dusk && !this.#dusk) this.note('dusk', '快天黑了，怪物要出來了', true)
      this.#dusk = dusk
    }
    if (!old) return
    const [was, is] = [old.state, now.state]
    if (overworld && typeof was.day === 'boolean' && was.day !== is.day) this.note(is.day ? 'day' : 'night', is.day ? '天亮了' : '天黑了', !is.day && now.daytime == null)
    if (was.dim !== is.dim) this.note('dim', `到了${DIM_LABEL[plain(is.dim)] ?? is.dim}`)
    if (is.hp <= was.hp - 5) this.note('hurt', `我受傷了，血從 ${Math.round(was.hp)} 掉到 ${Math.round(is.hp)}`)
    for (const id of PRECIOUS) {
      const more = (is.inv?.[id] ?? 0) - (was.inv?.[id] ?? 0)
      if (more > 0) this.note('precious', `我拿到 ${more} 個${itemLabel(id)}`)
    }
    for (const [m, n] of Object.entries(now.monsters)) if (!old.monsters[m]) this.note('monster', `附近出現 ${n} 隻${label(m)}`)
    const before = new Set(old.players.map(p => p.name))
    for (const p of now.players) if (!before.has(p.name)) this.note('near', `${p.name} 來到附近`)
  }

  /** What is around her right now, in a few short lines. Empty when she has not looked yet. */
  describe() {
    if (!this.last) return ''
    const { state: s, players, monsters, others, daytime } = this.last
    const group = o => Object.entries(o).slice(0, 5).map(([k, n]) => `${label(k)} ${n} 隻`).join('、')
    const overworld = plain(s.dim) === 'overworld'
    const light = !overworld ? '' : daytime != null ? partOfDay(daytime) : typeof s.day === 'boolean' ? (s.day ? '白天' : '晚上') : ''
    return [
      `${DIM_LABEL[plain(s.dim)] ?? ''}${light && `，${light}`}，血量 ${Math.round(s.hp)}/20，飽食 ${Math.round(s.food)}/20`,
      players.length ? `旁邊的玩家：${players.slice(0, 5).map(p => `${p.name}${p.hp != null ? `（血 ${Math.ceil(p.hp)}）` : ''}`).join('、')}` : '旁邊沒有玩家',
      Object.keys(monsters).length ? `附近的怪物：${group(monsters)}` : '附近沒有怪物',
      Object.keys(others).length ? `附近的動物和村民：${group(others)}` : '',
    ].filter(Boolean).join('。')
  }

  /** The same for a player who asks, as a person would say it. */
  tell(sender, chests = 0) {
    const { state: s, players, monsters, others, daytime } = this.last
    const group = o => Object.entries(o).slice(0, 5).map(([k, n]) => `${n} 隻${label(k)}`).join('、')
    const people = players.filter(p => p.name !== sender).slice(0, 5).map(p => p.name).join('、')
    const things = [group(others), chests ? `${chests} 個箱子` : ''].filter(Boolean).join('，還有 ')
    const dark = plain(s.dim) === 'overworld' && (daytime != null ? daytime >= DUSK[0] && daytime < 23000 : s.day === false)
    return [
      Object.keys(monsters).length ? `小心，附近有 ${group(monsters)}` : '',
      people && `${people} 也在旁邊`,
      things && `我看到 ${things}`,
      !Object.keys(monsters).length ? (things || people ? '沒看到怪物' : '這附近沒什麼特別的，也沒看到怪物') : '',
      dark ? '天色暗了，別走太遠' : '',
    ].filter(Boolean).join('，')
  }

  /** What happened lately: "3 分鐘前 天黑了" */
  happened(n = 6) {
    return this.events.filter(e => this.now() - e.at < FRESH_MS).slice(-n).map(e => `${ago(this.now() - e.at)}${e.text}`)
  }
}

const count = list => list.reduce((o, k) => ({ ...o, [k]: (o[k] ?? 0) + 1 }), {})
const ago = ms => (ms < 60000 ? '剛剛' : `${Math.round(ms / 60000)} 分鐘前`)
const partOfDay = t => (t < 1000 || t >= 23000 ? '清晨' : t < 5000 ? '早上' : t < 7000 ? '中午' : t < 11500 ? '下午' : t < 13000 ? '傍晚' : '晚上')
