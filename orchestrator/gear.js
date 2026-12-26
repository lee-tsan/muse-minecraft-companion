// Bone meal on what grows, enchanting what she carries, and what her reflexes used to save her, said in a few words.
import { number } from './chores.js'
import { findItems } from './items.js'

const NUM = '(\\d{1,3}|[零一兩二三四五六七八九十百]{1,5})'
const ASKING = /[?？嗎]|哪|怎麼|什麼|多少|會不會|能不能|可不可以.*[?？]/
const n = (t, re) => {
  const m = t.match(re)
  return m ? number(m[1]) : null
}

/** "把田催熟", "用骨粉催這棵樹苗", "灑 10 個骨粉": { count?, range?, that? } */
export function boneMealOrder(flat) {
  if (ASKING.test(flat)) return null
  if (!/催熟|催長|催大|施肥|(?:灑|撒|用)[^，,]{0,6}骨粉|骨粉(?:催|灑|撒)|快點長|長快一點|長大一點/.test(flat)) return null
  if (/(?:做|磨|弄)(?:點|一些)?骨粉|骨粉給我|給我.{0,6}骨粉/.test(flat)) return null
  const count = n(flat, new RegExp(`${NUM}(?:個|包|份)(?:的)?骨粉`)) ?? n(flat, new RegExp(`骨粉${NUM}(?:個|包|份)`))
  const range = n(flat, new RegExp(`${NUM}格`))
  return { ...(count && { count: Math.min(count, 256) }), ...(range && { range: Math.min(Math.max(range, 1), 24) }), ...(/這(?:棵|顆|株|格|個)/.test(flat) && { that: true }) }
}

// What a player calls each kind of thing that takes an enchantment, longest first
const KINDS = [['十字鎬|鎬子|稿子|鎬', 'pickaxe'], ['斧頭|斧', 'axe'], ['鏟子|鏟|鍬', 'shovel'], ['鋤頭|鋤', 'hoe'], ['劍', 'sword'], ['三叉戟', 'trident'], ['弩', 'crossbow'], ['弓', 'bow'],
  ['釣魚竿|釣竿', 'fishing_rod'], ['頭盔|帽子', 'helmet'], ['胸甲|盔甲|衣服', 'chestplate'], ['護腿|褲子', 'leggings'], ['靴子|鞋子|靴', 'boots'], ['重錘', 'mace'], ['書', 'book']]
// Better ones first: with several in the bag she takes the best
const MATERIAL_RANK = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'stone', 'leather', 'wooden']

/** "幫我把這把鎬附魔", "附魔鐵劍", "附魔一本書，選第三個": { item?, kind?, option?, theirs? }. Null for a question or a table. */
export function enchantOrder(flat) {
  if (ASKING.test(flat) || !/附魔/.test(flat)) return null
  const what = flat.replace(/(?:用|去|到|在)?(?:那個|這個)?附魔台(?:那邊|那裡|旁邊)?/g, '')
  if (/(?:做|蓋|放|合成)(?:一個|個)?附魔台|書架/.test(flat) || !/附魔/.test(what)) return null
  if (/附魔(?:書)?(?:拿|給)/.test(what)) return null // "附魔書給我" is a give
  const found = findItems(what).map(f => f.item).find(id => typeof id === 'string' && KINDS.some(([, k]) => id === k || id.endsWith(`_${k}`)))
  const kind = found ? null : KINDS.find(([w]) => new RegExp(w).test(what))?.[1] ?? null
  const pick = what.match(/第([一二三123])(?:個|項|種|格|排|行)/)?.[1]
  const option = pick ? number(pick) : /最便宜|最低|最少|最省/.test(what) ? 1 : null
  const theirs = /這(?:把|件|個|本|頂|雙)|我手上|我拿的|我的/.test(what)
  return { ...(found && { item: found }), ...(kind && { kind }), ...(option && { option }), ...(theirs && { theirs: true }) }
}

/** Of the things in her bag, the best one of a kind ("pickaxe"), or null. */
export function bestOfKind(inv, kind) {
  const ids = Object.keys(inv ?? {}).filter(id => inv[id] > 0 && (id === kind || id.endsWith(`_${kind}`)))
  const rank = id => {
    const i = MATERIAL_RANK.indexOf(id.split('_')[0])
    return i < 0 ? MATERIAL_RANK.length : i
  }
  return ids.sort((a, b) => rank(a) - rank(b))[0] ?? null
}
export const ofKind = (item, kind) => typeof item === 'string' && (item === kind || item.endsWith(`_${kind}`))

export const KIND_LABEL = { pickaxe: '鎬', axe: '斧頭', shovel: '鏟子', hoe: '鋤頭', sword: '劍', trident: '三叉戟', crossbow: '弩', bow: '弓', fishing_rod: '釣竿', helmet: '頭盔', chestplate: '胸甲', leggings: '護腿', boots: '靴子', mace: '重錘', book: '書' }

const ENCHANTMENTS = {
  efficiency: '效率', unbreaking: '耐久', fortune: '幸運', silk_touch: '絲綢之觸', sharpness: '鋒利', smite: '不死剋星', bane_of_arthropods: '節肢剋星', knockback: '擊退',
  fire_aspect: '燃燒', looting: '掠奪', sweeping_edge: '橫掃之刃', protection: '保護', fire_protection: '火焰保護', blast_protection: '爆炸保護', projectile_protection: '投射物保護',
  feather_falling: '輕盈', respiration: '水下呼吸', aqua_affinity: '親水性', thorns: '尖刺', depth_strider: '深海漫遊', frost_walker: '冰霜行者', soul_speed: '靈魂疾走', swift_sneak: '迅捷潛行',
  power: '強力', punch: '衝擊', flame: '火焰', infinity: '無限', luck_of_the_sea: '海洋的祝福', lure: '魚餌', loyalty: '忠誠', impaling: '魔約', riptide: '激流', channeling: '喚雷',
  multishot: '分裂箭', quick_charge: '快速上弦', piercing: '貫穿', mending: '修補', density: '密度', breach: '破甲', wind_burst: '風爆', binding_curse: '綁定詛咒', vanishing_curse: '消失詛咒',
}
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V']
/** { efficiency: 3, unbreaking: 2 } -> "效率 III、耐久 II" */
export function enchantText(ench) {
  return Object.entries(ench ?? {}).map(([k, lv]) => `${ENCHANTMENTS[k] ?? k.replaceAll('_', ' ')} ${ROMAN[lv] ?? lv}`).join('、')
}

/** What she says when a reflex used a totem or a potion. */
export function remedyText({ used, hp }) {
  const low = Number.isFinite(hp) ? `，剛剛只剩 ${Math.round(hp)} 點血` : ''
  switch (used) {
    case 'totem': return `我把不死圖騰拿到副手了${low}，有危險它會救我一命`
    case 'healing': return `我用了一瓶治療藥水${low}`
    case 'fire resistance': return '我身上著火了，喝了一瓶抗火藥水'
    case 'water breathing': return '我在水裡快沒氣了，喝了一瓶水下呼吸藥水'
    default: return null
  }
}

/** "不要自動喝藥水", "自動拿圖騰": { autoPotion } or { autoTotem }, as a clause of its own. */
export function remedyOrder(flat) {
  const potion = /藥水/.test(flat), totem = /圖騰/.test(flat)
  if (potion === totem || ASKING.test(flat)) return null
  const key = potion ? 'autoPotion' : 'autoTotem'
  if (/^(?:以後|之後)?(?:不要|別|不用|不必|不准)(?:再)?(?:自動|自己)?(?:喝|用|拿|換|丟)(?:不死)?(?:藥水|圖騰)(?:了)?$/.test(flat)) return { [key]: false }
  if (/^(?:以後|之後)?(?:要|記得|可以)?(?:自動|自己)(?:喝|用|拿|換)(?:不死)?(?:藥水|圖騰)(?:了)?$/.test(flat)) return { [key]: true }
  return null
}
