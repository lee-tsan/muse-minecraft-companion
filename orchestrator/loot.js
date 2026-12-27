// Things that only a creature drops: "去打五個珍珠" is about pearls in the bag, not about five endermen.
import { FOODS, englishItem, findCount, findItems } from './items.js'

/** item: the creature that drops it */
export const DROPS = {
  ender_pearl: 'enderman', string: 'spider', spider_eye: 'spider', bone: 'skeleton', gunpowder: 'creeper', rotten_flesh: 'zombie',
  slime_ball: 'slime', blaze_rod: 'blaze',
}
const MAX = 64
/** These come at her from all sides and have killed her in full iron armour: tests against several in a row ended in death one time in three */
const DANGEROUS = new Set(['enderman', 'blaze'])
const GOOD = '(iron|diamond|netherite)'
const ARMOR = { helmet: '頭盔', chestplate: '胸甲', leggings: '護腿', boots: '靴子' }

/** Null when what drops it is harmless enough, else { lacks }: what she should have for that fight and does not, in words. */
export function huntRisk(item, state) {
  if (!DANGEROUS.has(DROPS[item])) return null
  const bag = Object.keys(state?.inv ?? {}).filter(id => state.inv[id] > 0)
  const all = [...bag, ...(state?.armor ?? [])]
  const lacks = Object.entries(ARMOR).filter(([part]) => !all.some(id => new RegExp(`^${GOOD}_${part}$`).test(id))).map(([, label]) => label)
  return { lacks: [
    ...(all.some(id => new RegExp(`^${GOOD}_(sword|axe)$`).test(id)) ? [] : ['鐵劍']),
    ...(lacks.length === 4 ? ['鐵裝'] : lacks.map(label => `鐵${label}`)),
    ...(bag.some(id => FOODS.includes(id)) ? [] : ['食物']),
  ] }
}

const ZH = /^(?:請|你|去|快|來|幫我|幫忙|先|再)*(?:打|刷|獵|殺|收集|蒐集)(?:到|一些|些)?((?:\d+|[一二兩三四五六七八九十]+)(?:個|顆|根|條|團|份|組))?(.+?)(?:回來)?(給我)?(?:回來)?$/
const EN = /^(?:(?:please|now|go|and|can you|could you) +)*(?:farm|hunt|collect)(?: +me)?(?: +(\d+|some|an?))? +([a-z' ]+?)(?: +for +(me))?(?: +please)?$/i

/** "去打五個珍珠", "刷 10 根骨頭給我", "farm 5 ender pearls": { item, count, give? }. Null for anything no creature drops. */
export function lootOrder(flat, text) {
  const zh = flat.match(ZH)
  const en = zh ? null : text.trim().replace(/[\s.!?]+$/, '').match(EN)
  const [, n, what, give] = zh ?? en ?? []
  // The whole word: "打骨頭怪物" names no item
  const item = what && (zh ? findItems(what).find(x => x.word === what)?.item : englishItem(what))
  if (!item || !Object.hasOwn(DROPS, item)) return null
  const count = Math.min(Math.max((zh ? n && findCount(n) : Number(n)) || 1, 1), MAX)
  return { item, count, ...(give && { give: true }) }
}
