// What she can look up about the game: short cards written for her (knowledge/cards.json), and what the game's own files say
// about an item. Only the few lines that fit the question go to the model; the whole prompt has room for about 3,000 tokens.
import { readFileSync } from 'node:fs'
import { GROUPS, findItems, itemLabel } from './items.js'
import { mobLabel } from './mobs.js'
import { estimateTokens } from './promptBuilder.js'

const CARDS = JSON.parse(readFileSync(new URL('./knowledge/cards.json', import.meta.url), 'utf8'))
const TOOLS = { wooden: '木鎬', stone: '石鎬', iron: '鐵鎬', diamond: '鑽石鎬' }
const HOW = { smelt: '燒', stonecutter: '用切石機切', smithing_table: '在鍛造台合' }
const isChinese = t => /[\u4e00-\u9fff]/.test(t ?? '')

/** A question about how the game works, not about her, a place or what is in the chests. */
export const gameQuestion = flat => /怎麼(?!了|辦|還|這|那|會(?!有))|如何|要用什麼|用什麼|需要什麼|要什麼|什麼(可以|能|會|東西(可以|會|能))|會不會|會怎樣|可以(吃|做|合成|用來|拿來)|有什麼用|幹嘛用|哪(裡|邊)(有|找|挖|可以|會|比較|最)|去哪(裡|邊)?(找|挖|弄)|為什麼|怎樣|幾格|要(放|用)?幾|高度|是什麼|能不能|嗎[?？]?$/.test(flat)
  && !/你(在|剛|要|想|還|現在|身上|怎麼|有沒有)|幫我|給我|我們(家|有|還)|還(有|剩)|倉庫|箱子裡|剛剛|昨天|記得/.test(flat)

export class Knowledge {
  #names = null // [name, id], the longest first

  /** catalog: a Catalog, or null when the game's files are not on this computer */
  constructor({ cards = CARDS, catalog = null, onError = () => {} } = {}) {
    Object.assign(this, { cards, catalog, onError })
  }

  /** The cards about what a sentence speaks of, the best first. */
  cardsFor(text, limit = 5) {
    const t = text.toLowerCase()
    const scored = this.cards.map((c, i) => ({ c, i, score: Math.max(0, ...c.topics.filter(w => t.includes(w)).map(w => w.length + (c.topics[0] === w ? 0.5 : 0))) }))
    return scored.filter(s => s.score).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, limit).map(s => s.c)
  }

  /** What to tell the model about `text`, as lines, the most fitting first, within `maxTokens`. */
  find(text, { limit = 5, items = 2, maxTokens = 600 } = {}) {
    const lines = [...(items ? this.itemsIn(text).slice(0, items).map(id => this.itemLine(id)) : []), ...this.cardsFor(text, limit).map(c => c.text)].filter(Boolean)
    const out = []
    let room = maxTokens
    for (const l of new Set(lines)) {
      room -= estimateTokens(l)
      if (room < 0) break
      out.push(l)
    }
    return out
  }

  /** Items a sentence names, by the game's own names and by what players call them. */
  itemsIn(text) {
    const found = findItems(text).map(f => ({ id: GROUPS[f.item]?.ids[0] ?? f.item, index: f.index, length: f.word.length }))
    let rest = text
    for (const [name, id] of this.#gameNames()) {
      const index = rest.indexOf(name)
      if (index < 0) continue
      found.push({ id, index, length: name.length + 0.5 }) // the game's own name wins over a loose word of the same length
      rest = rest.slice(0, index) + '\0'.repeat(name.length) + rest.slice(index + name.length)
    }
    // "鑽石鎬" is no "鑽石"
    const whole = found.filter(a => !found.some(b => b !== a && b.length > a.length && b.index <= a.index && b.index + Math.floor(b.length) >= a.index + Math.floor(a.length)))
    return [...new Set(whole.sort((a, b) => a.index - b.index).map(f => f.id))]
  }

  #gameNames() {
    if (this.#names) return this.#names
    const names = []
    for (const [id, { names: list }] of this.#catalogItems()) if (isChinese(list[0]) && list[0].length > 1) names.push([list[0], id])
    return (this.#names = names.sort((a, b) => b[0].length - a[0].length || a[1].length - b[1].length))
  }

  #catalogItems() {
    try {
      return this.catalog?.items ?? new Map()
    } catch (e) {
      this.onError(e)
      return new Map()
    }
  }

  /** The Chinese name of an item, or its English one when nobody knows better. */
  name(id) {
    const own = itemLabel(id)
    if (isChinese(own)) return own
    return this.#catalogItems().get(id)?.names[0] ?? own
  }

  #needs(needs) {
    return Object.entries(needs).slice(0, 5).map(([what, n]) => {
      const first = what.split(' or ')[0]
      const id = first.replace(/^#(\w+:)?/, '').replace(/^\w+\//, '')
      const name = this.name(GROUPS[id] ? id : GROUPS[id.replace(/s$/, '')] ? id.replace(/s$/, '') : id)
      return `${name}${n > 1 ? ` ${n} 個` : ''}`
    }).join('、')
  }

  /** How to get one item, from the game's files: "盾牌：用木板 6 個、鐵錠合成". Null when the files say nothing. */
  itemLine(id) {
    let a = null
    try {
      a = this.catalog?.about(id) ?? null
    } catch (e) {
      this.onError(e)
    }
    if (!a) return null
    const says = []
    const blocks = a.blocks.slice(0, 3)
    // Taking a storage block apart, or smelting an ore that drops the thing anyway, is not how anybody gets it
    const real = a.recipes.filter(r => !(r.makes === 9 && Object.keys(r.needs).length === 1) && !(blocks.length && r.how === 'smelt'))
    for (const r of real.slice(0, 2)) says.push(r.how === 'craft' ? `用${this.#needs(r.needs)}合成${r.makes > 1 ? ` ${r.makes} 個` : ''}` : `${HOW[r.how]}${this.#needs(r.needs)}得到`)
    if (blocks.length) {
      const tool = blocks.map(b => b.tool).find(Boolean)
      says.push(`挖${blocks.map(b => this.#label(b)).join('、')}會掉${tool ? `，最少要${TOOLS[tool]}` : ''}`)
    } else if (a.tool) says.push(`要用${TOOLS[a.tool]}以上才挖得到`)
    if (a.mobs.length) says.push(`打${a.mobs.slice(0, 4).map(m => this.#mob(m)).join('、')}可能會掉`)
    // Things that go into very many recipes, such as sticks, would only fill the prompt
    if (a.uses.length && a.uses.length <= 6) says.push(`可以用來做${a.uses.map(u => this.name(u)).join('、')}`)
    return says.length ? `${this.name(id)}：${says.join('；')}。` : null
  }

  #label({ id, names }) {
    const own = itemLabel(id)
    return isChinese(own) ? own : names[0] ?? own
  }

  #mob({ id, names }) {
    const own = mobLabel(id)
    return isChinese(own) ? own : names[0] ?? own
  }
}
