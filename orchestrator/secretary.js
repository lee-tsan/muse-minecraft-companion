// The read-only side: answers questions from the books without touching the body, and without a model where possible.
import { countOf, findItems, idsOf, itemLabel, resolveItem } from './items.js'

const ago = ms => {
  const min = Math.round(ms / 60000)
  return min < 2 ? '剛剛' : min < 60 ? `${min} 分鐘前` : min < 1440 ? `${Math.round(min / 60)} 小時前` : `${Math.round(min / 1440)} 天前`
}
const at = p => p.map(Math.floor).join(', ')
const list = items => Object.entries(items).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
const brief = (items, max = 6) => {
  const all = list(items)
  return all.slice(0, max).map(([id, n]) => `${itemLabel(id)} ${n}`).join('、') + (all.length > max ? `，還有另外 ${all.length - max} 種` : '')
}

export class Secretary {
  /** The last thing that went wrong: { at, title, why } */
  trouble = null

  constructor({ memory, bridge, arbiter, now = Date.now }) {
    Object.assign(this, { memory, bridge, arbiter, now })
  }

  /** Common questions that need no model at all, for example "倉庫還剩多少鐵". Returns a query key or null. */
  quick(text) {
    const t = text.replace(/[\s，,。.！!？?]/g, '')
    const amount = t.match(/^(?:現在|目前|我們|你)?(?:的)?(倉庫|箱子|家|身上|背包)?(?:裡面|裡|那邊)?(?:現在|目前)?(?:總共|一共)?(?:還)?(?:剩下|剩|有)(?:多少|幾個|幾顆|幾塊|幾根|幾條|沒有)(?:個)?(.+?)(?:嗎|呢|啊)?$/)
      ?? t.match(/^(倉庫|箱子|家)?(?:裡面|裡)?(?:的)?(.+?)(?:現在|目前)?(?:還)?(?:剩下|剩|有)(?:多少|幾個|幾顆|幾塊|幾根|幾條)(?:呢|啊)?$/)
    if (amount) {
      const found = findItems(amount[2])
      if (found.length === 1 && found[0].word === amount[2]) return `stock:${found[0].item}`
    }
    if (/^你?(現在)?(正)?在(做|幹)(什麼|嘛|啥)$/.test(t) || /^你?在忙什麼$/.test(t) || /^what('?re| are) you doing/i.test(text.trim())) return 'doing'
    if (/^(你|剛剛|剛才|現在)*(怎麼了|(出了|遇到|有)?什麼問題|哪裡有問題|卡在哪|卡在哪裡|(為什麼|怎麼)(失敗|停了|停下來|沒做成|沒做完|沒成功)(了)?)$/.test(t) || /^(what('?s| is) (the |your )?(problem|wrong|matter|issue)|what happened|why did you (stop|fail))/i.test(text.trim())) return 'problem'
    if (/^你(現在)?在(哪|哪裡|哪邊)$/.test(t) || /^where are you/i.test(text.trim())) return 'where'
    if (/^你?(現在)?(的)?(血量|血|飽食度|狀態)(還)?(剩|有)?(多少|怎麼樣|如何|幾滴)$/.test(t)) return 'status'
    if (/^你?(身上|背包)(裡|裡面)?(現在)?有(什麼|哪些東西|什麼東西)$/.test(t)) return 'inventory'
    const place = t.match(/^(.+?)(的座標)?在(哪|哪裡|哪邊|什麼座標|哪個座標)$/)
    if (place && this.memory.world.waypoints[place[1]]) return `waypoint:${place[1]}`
    return null
  }

  /** Returns the answer, or null when the books cannot answer and someone has to think. */
  async answer(queryKey, { speaker, text = '' } = {}) {
    const [kind, ...rest] = (queryKey ?? '').split(':')
    const arg = rest.join(':').trim()
    switch (kind) {
      case 'stock': {
        const item = resolveItem(arg) ?? findItems(text)[0]?.item
        return item ? this.#stock(item) : null
      }
      case 'waypoint': {
        const w = this.memory.findWaypoint(arg)
        return w ? `${w.name}在 ${at(w.pos)}` : `我還沒記過${arg ? `「${arg}」` : '這個地方'}在哪裡`
      }
      case 'waypoints': {
        const names = Object.keys(this.memory.world.waypoints)
        return names.length ? `我記得這些地方：${names.slice(0, 12).join('、')}` : '我還沒記任何地點'
      }
      case 'inventory': {
        const s = await this.bridge.state()
        return s && (list(s.inv ?? {}).length ? `我身上有 ${brief(s.inv)}` : '我身上是空的')
      }
      case 'chest': return this.#chest(speaker)
      case 'status': {
        const s = await this.bridge.state()
        return s && `血量 ${Math.round(s.hp)}/20，飽食 ${Math.round(s.food)}/20${s.hp <= 8 ? '，有點危險' : ''}`
      }
      case 'where': {
        const s = await this.bridge.state()
        return s?.pos && `我在 ${at(s.pos)}`
      }
      case 'doing': return this.#doing()
      case 'problem': return this.trouble && this.now() - this.trouble.at < 30 * 60000 ? `${ago(this.now() - this.trouble.at)}的「${this.trouble.title}」沒全部做成：${this.trouble.why}` : '最近沒有遇到問題'
      case 'time': {
        const s = await this.bridge.state()
        return typeof s?.day === 'boolean' ? (s.day ? '現在是白天' : '現在是晚上') : null
      }
      default: return null
    }
  }

  async #stock(item) {
    const mine = (await this.bridge.state())?.inv ?? {}
    const chests = this.memory.chests().filter(c => countOf(c.items, item) > 0)
    const onMe = Object.fromEntries(idsOf(item).map(id => [id, mine[id] ?? 0]))
    const inStore = Object.fromEntries(idsOf(item).map(id => [id, chests.reduce((n, c) => n + (c.items[id] ?? 0), 0)]))
    const name = itemLabel(item)
    const carrying = countOf(onMe, item) ? `我身上有 ${brief(onMe)}` : ''
    if (!this.memory.chests().length) return carrying ? `${carrying}，倉庫的箱子我還沒看過` : `我身上沒有${name}，倉庫的箱子我也還沒看過`
    if (!countOf(inStore, item)) return carrying ? `箱子裡沒看到${name}，${carrying}` : `沒有${name}了，箱子裡和我身上都沒有`
    const seen = ago(this.now() - Math.min(...chests.map(c => c.at)))
    return `箱子裡有 ${brief(inStore)}（${seen}看的）${carrying && `，${carrying}`}`
  }

  #chest(speaker) {
    const near = [speaker?.lookBlock, ...(speaker?.nearContainers ?? [])].filter(b => b && /chest|barrel|shulker/.test(b.name))
    const c = near.map(b => this.memory.chestAt(b.pos)).find(Boolean) ?? (near.length ? null : this.memory.chests(speaker?.pos)[0])
    if (!c) return '這個箱子我還沒打開看過'
    return `${list(c.items).length ? `裡面有 ${brief(c.items)}` : '裡面是空的'}（${ago(this.now() - c.at)}看的）`
  }

  #doing() {
    const { current, suspended, base, inDanger } = this.arbiter
    if (inDanger) return '我正在保命，等一下！'
    if (current) return `我正在${current.title}`
    if (base) return base.args.guard !== false ? `我跟著 ${base.player}，你打什麼我就打什麼` : `我跟著 ${base.player}`
    return suspended ? `我停著，剛剛的「${suspended.title}」做到一半` : '我沒在忙，你說'
  }
}
