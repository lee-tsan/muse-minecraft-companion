// "整理背包，等等要去挖鑽石": the model decides for every single thing whether it comes along, with what the game says about the trip.
// Asked for two lists instead, the small models forgot things and mixed the lists up; asked one by one they do much better
// (tests/knowledge). Whatever goes wrong, the fixed list in items.js decides, and things only go into a chest.
import { isKept } from './items.js'

const MAX_KINDS = 45 // a full bag has 36 slots, plus the rest of the body

const SYSTEM = `你是「多慧」，玩家在 Minecraft 裡的夥伴。玩家要你整理背包。請自己判斷每樣東西該留在身上（keep）還是放進倉庫（store）。
想一想接下來要做的事會用到什麼、什麼會派上用場、什麼只是佔位子，以及什麼帶出門弄丟會很可惜。
每樣東西都要回答 keep 或 store。reason 用繁體中文一兩句說明你的想法。`

/** "整理背包", "用不到的東西放倉庫", "你看看哪些要帶": true for an order to sort out her own bag. */
export function packOrder(flat) {
  if (/我的(背包|包包|東西)|怎麼|為什麼|[?？嗎]$/.test(flat)) return false
  return /(整理|收拾|清理|清)(一下|好)?(你的|自己的|身上的?|你身上的?)?(背包|包包|行李|東西|裝備)(?!箱)/.test(flat) && !/箱子|倉庫整理/.test(flat)
    || /(背包|包包|行李)(都|先)?(整理|收拾|清)/.test(flat)
    || /(用不到|不需要|用不著|沒用|不用帶|多餘|不必要)的?(東西|物品)?(都|先|就)?(放|收|丟|存)(進|到|回|在)?(倉庫|箱子)/.test(flat)
    || /(哪些|什麼)(東西)?(要|該)(帶|留).*(倉庫|箱子|不帶|別帶|不要帶)/.test(flat)
}

/** What the model is asked. `said` are earlier lines of the player: the trip may have been named there. */
export function packPrompt({ inv, text, said = [], knowledge }) {
  const ids = Object.keys(inv)
  const about = knowledge?.find(text, { items: 0, maxTokens: 500 }) ?? []
  // "整理背包" alone says nothing about the trip
  for (const line of about.length ? [] : [...said].reverse()) {
    const more = knowledge?.find(line, { items: 0, maxTokens: 500 }) ?? []
    if (!more.length) continue
    about.push(...more)
    break
  }
  const user = [
    about.length ? `Minecraft 知識：${about.join('')}` : '',
    said.length ? `玩家前面說過：${said.map(l => `「${l.slice(0, 80)}」`).join('')}` : '',
    `你的背包：${ids.map(id => `${id}（${knowledge?.name(id) ?? id}）*${inv[id]}`).join('、')}`,
    `玩家說：「${text.slice(0, 200)}」`,
  ].filter(Boolean).join('\n')
  const schema = { type: 'object', required: ['reason', ...ids], properties: { reason: { type: 'string', maxLength: 200 }, ...Object.fromEntries(ids.map(id => [id, { type: 'string', enum: ['keep', 'store'] }])) } }
  return { system: SYSTEM, user, schema, maxTokens: 160 + ids.length * 16 }
}

/** Returns { keep, store, reason, by: 'model'|'list' }. */
export async function decidePack({ llm, inv, text, said, knowledge, timeoutMs, trace = () => {} }) {
  const ids = Object.keys(inv).filter(id => inv[id] > 0)
  const split = (stays, more) => ({ keep: ids.filter(stays), store: ids.filter(id => !stays(id)), ...more })
  if (!llm || !ids.length || ids.length > MAX_KINDS) return split(isKept, { reason: null, by: 'list' })
  try {
    const { data, ms, tokensIn } = await llm.chatJson({ ...packPrompt({ inv: Object.fromEntries(ids.map(id => [id, inv[id]])), text, said, knowledge }), temperature: 0.3, timeoutMs })
    trace('pack', { ms, tokensIn, out: data })
    if (ids.some(id => !['keep', 'store'].includes(data[id]))) throw new Error('not every item was answered')
    return split(id => data[id] === 'keep', { reason: typeof data.reason === 'string' ? data.reason : null, by: 'model' })
  } catch (e) {
    trace('pack_error', { error: e.message })
    return split(isKept, { reason: null, by: 'list' })
  }
}
