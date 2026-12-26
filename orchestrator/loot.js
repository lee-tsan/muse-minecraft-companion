// Things that only a creature drops: "去打五個珍珠" is about pearls in the bag, not about five endermen.
import { englishItem, findCount, findItems } from './items.js'

/** item: the creature that drops it */
export const DROPS = {
  ender_pearl: 'enderman', string: 'spider', spider_eye: 'spider', bone: 'skeleton', gunpowder: 'creeper', rotten_flesh: 'zombie',
  slime_ball: 'slime', blaze_rod: 'blaze',
}
const MAX = 64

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
