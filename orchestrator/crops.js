// Crops: what the player calls them, and how a farming order is heard.

export const CROPS = {
  wheat: ['小麥', '麥子', '麥'],
  carrots: ['紅蘿蔔', '胡蘿蔔', '蘿蔔'],
  potatoes: ['馬鈴薯', '土豆'],
  beetroots: ['甜菜根', '甜菜'],
  sugar_cane: ['甘蔗'],
  melon: ['西瓜'],
  pumpkin: ['南瓜'],
  cocoa: ['可可豆', '可可'],
  sweet_berry_bush: ['甜莓', '莓果'],
  nether_wart: ['地獄疙瘩', '地獄疣'],
}
const EN = { wheat: /wheat/, carrots: /carrots?/, potatoes: /potato(es)?/, beetroots: /beet(root)?s?/, sugar_cane: /sugar ?cane/, melon: /melons?/, pumpkin: /pumpkins?/, cocoa: /cocoa/, sweet_berry_bush: /berr(y|ies)/, nether_wart: /nether ?wart/ }
// Items that the player may name instead of the plant
const AS = { carrot: 'carrots', potato: 'potatoes', beetroot: 'beetroots', melon_slice: 'melon', cocoa_beans: 'cocoa', sweet_berries: 'sweet_berry_bush', wheat_seeds: 'wheat' }

export const cropLabel = id => CROPS[id]?.[0] ?? '作物'

/** 'wheat', '小麥', 'carrot' -> the crop id, or null. */
export function resolveCrop(name) {
  const s = String(name ?? '').trim().toLowerCase().replace(/^minecraft:/, '')
  if (CROPS[s]) return s
  if (AS[s]) return AS[s]
  return Object.entries(CROPS).find(([, names]) => names.includes(s))?.[0] ?? Object.entries(EN).find(([, re]) => new RegExp(`^${re.source}$`).test(s))?.[0] ?? null
}

const WORDS = Object.values(CROPS).flat().sort((a, b) => b.length - a.length).join('|')
const HARVEST_ZH = new RegExp(`^(?:請|麻煩)?(?:你)?(?:幫我|幫忙|去|來|快)*(?:把)?(?:田裡的?|那邊的?|這邊的?)?(?:(${WORDS})(?:田)?)?(?:收|收割|採收|收成|收穫|割|摘)(?:一下|起來|好)?(?:(${WORDS})|菜|田|作物|農作物)?(?:吧|好嗎|嗎)?$`)
const FARM_ZH = /^(?:請|麻煩)?(?:你)?(?:幫我|幫忙|去|來)*(?:種田|顧田|整理田|照顧田|弄田|收田|收菜)(?:吧)?$/

/** "去收小麥" -> { crop: 'wheat' }, "幫忙種田" -> {}. Null when it is no farming order. */
export function harvestOrder(text) {
  const t = String(text).replace(/[\s,，。.!！~～]+/g, '')
  const zh = HARVEST_ZH.exec(t)
  if (zh && /收|割|摘/.test(t) && !/收集|收回|收起|收拾|收到|收下|收藏/.test(t)) {
    const word = zh[1] ?? zh[2]
    return word ? { crop: resolveCrop(word) } : {}
  }
  if (FARM_ZH.test(t)) return {}
  const en = String(text).toLowerCase().match(/^(?:please )?(?:go )?(?:harvest|farm|collect|pick)(?: the)? ?([a-z ]*?)(?: please)?$/)
  if (en && !/^(wood|logs?|stone|items?)$/.test(en[1])) {
    const crop = en[1] && resolveCrop(en[1].replace(/ (field|crops?|farm)$/, '').trim())
    return crop ? { crop } : /^(the )?(crops?|field|farm|fields)?$/.test(en[1]) ? {} : null
  }
  return null
}
