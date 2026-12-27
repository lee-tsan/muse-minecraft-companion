// Names of living things in Traditional Chinese and English, and what players say when they want something attacked.
import { findCount } from './items.js'

// id: [label, ...other names]. The labels are the names in the game.
const MONSTERS = {
  zombie: ['殭屍', '僵屍', '喪屍'], husk: ['屍殼'], drowned: ['沉屍', '溺屍'], zombie_villager: ['殭屍村民'], skeleton: ['骷髏', '骷髏弓箭手', '小白'], stray: ['流髑'], bogged: ['沼骸'],
  wither_skeleton: ['凋零骷髏'], wither: ['凋零怪', '凋靈', '凋零', '凋零王'], creeper: ['苦力怕', '爬行者'], spider: ['蜘蛛'], cave_spider: ['洞穴蜘蛛', '毒蜘蛛'], enderman: ['終界使者', '小黑', '安德'],
  endermite: ['終界蟎'], silverfish: ['蠹魚'], witch: ['女巫', '巫婆'], slime: ['史萊姆'], magma_cube: ['岩漿立方怪', '岩漿怪', '岩漿史萊姆'], phantom: ['夜魅', '幻翼'], blaze: ['烈焰使者', '烈焰人'],
  ghast: ['地獄幽靈', '惡魂'], piglin: ['豬布林'], piglin_brute: ['豬布林蠻兵'], zombified_piglin: ['殭屍化豬布林', '殭屍豬人', '豬人'], hoglin: ['豬布獸'], zoglin: ['豬屍獸'], pillager: ['掠奪者'],
  vindicator: ['衛道士'], evoker: ['喚魔者'], vex: ['惱鬼'], ravager: ['劫毀獸'], guardian: ['深海守衛'], elder_guardian: ['遠古深海守衛'], shulker: ['界伏蚌'], breeze: ['旋風使者'], warden: ['伏守者', '監守者'],
  ender_dragon: ['終界龍', '末影龍'], 'mca:grim_reaper': ['死神', '死神怪', '收割者'],
}
const NAMES = {
  ...MONSTERS,
  // the rest
  cow: ['牛', '乳牛'], mooshroom: ['哞菇', '蘑菇牛'], pig: ['豬'], sheep: ['綿羊', '羊'], chicken: ['雞'], rabbit: ['兔子', '兔'], goat: ['山羊'], horse: ['馬'], donkey: ['驢子', '驢'], mule: ['騾子'], llama: ['駱馬', '羊駝'],
  camel: ['駱駝'], wolf: ['狼'], fox: ['狐狸'], cat: ['貓'], ocelot: ['山貓'], parrot: ['鸚鵡'], panda: ['貓熊', '熊貓'], polar_bear: ['北極熊'], bat: ['蝙蝠'], bee: ['蜜蜂'], squid: ['魷魚'], glow_squid: ['螢光魷魚'],
  cod: ['鱈魚'], salmon: ['鮭魚'], tropical_fish: ['熱帶魚'], pufferfish: ['河豚'], dolphin: ['海豚'], turtle: ['海龜', '烏龜'], frog: ['青蛙'], axolotl: ['六角恐龍'], armadillo: ['犰狳'], strider: ['熾足獸'], sniffer: ['嗅探獸'],
  iron_golem: ['鐵魔像', '鐵巨人'], snow_golem: ['雪人'], skeleton_horse: ['骷髏馬'], zombie_horse: ['殭屍馬'], allay: ['悅靈'], tadpole: ['蝌蚪'], trader_llama: ['商駝'],
  // never attacked, but she has to understand who is meant
  villager: ['村民'], wandering_trader: ['流浪商人'], player: ['玩家'],
  // whatever hostile is nearest
  hostile: ['怪物', '怪', '敵人', '魔物'],
}
const ENGLISH = { monster: 'hostile', mob: 'hostile', enemy: 'hostile', enemie: 'hostile', grim_reaper: 'mca:grim_reaper', reaper: 'mca:grim_reaper', the_wither: 'wither', wither_boss: 'wither', dragon: 'ender_dragon', bunny: 'rabbit', bear: 'polar_bear', golem: 'iron_golem', trader: 'wandering_trader', zombie_pigman: 'zombified_piglin', endermen: 'enderman', wolve: 'wolf' }
const WORDS = new Map(Object.entries(NAMES).flatMap(([id, names]) => names.map(n => [n, id])))
const PEOPLE = new Set(['villager', 'wandering_trader', 'player', 'mca:male_villager', 'mca:female_villager'])
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const bare = id => String(id ?? '').trim().toLowerCase().replace(/^minecraft:/, '')
export const isPerson = id => PEOPLE.has(bare(id))
/** Something that hits back. Creatures of mods that are not known here count too. */
export const isMonster = id => !!id && !isPerson(id) && (bare(id) === 'hostile' || Object.hasOwn(MONSTERS, bare(id)) || !Object.hasOwn(NAMES, bare(id)))
export const mobLabel = id => NAMES[bare(id)]?.[0] ?? (UUID.test(id ?? '') ? '那隻' : bare(id).replace(/^\w+:/, '').replaceAll('_', ' '))

/** "凋零怪", "the withers", "mca:grim_reaper" or the uuid of one creature -> what the body calls it. Null when it is no creature. */
export function resolveMob(name) {
  if (typeof name !== 'string') return null
  if (UUID.test(name.trim())) return name.trim()
  const zh = name.trim().replace(/^mca的?(?=[\u4e00-\u9fff])/i, '').replace(/們$/, '')
  if (WORDS.has(zh)) return WORDS.get(zh)
  const s = bare(name).replace(/[\s-]+/g, '_').replace(/^mca_/, '')
  if (/^[a-z0-9_.-]+:[a-z0-9_/]+$/.test(s)) return s
  for (const w of [s, s.replace(/s$/, ''), s.replace(/es$/, '')]) {
    if (Object.hasOwn(NAMES, w)) return w
    if (Object.hasOwn(ENGLISH, w)) return ENGLISH[w]
  }
  return null
}

/** The creature that a Chinese sentence names, the longest name first ("凋零骷髏" is no "凋零"). Null when there is none. */
export const namedMob = text => WORDS.get([...WORDS.keys()].filter(w => w.length > 1 && text.includes(w)).sort((a, b) => b.length - a.length)[0]) ?? null

/** Worth asking who is around before giving up on a name */
export const mayBeFight = text => /[打殺射宰揍扁]|攻擊|擊|幹掉|解決|處理掉|消滅|attack|kill|hit|shoot|fight|hunt|slay|punch/i.test(text)

const VERB = '(?:攻擊|打倒|打敗|擊敗|擊殺|幹掉|解決|處理掉|消滅|射擊|獵殺|打|殺|射|宰|揍|扁)'
const MEASURE = '(?:隻|頭|條|匹|個|位)'
const NUMBER = '[一二兩三四五六七八九十]+|\\d+'
const WHICH = `(那|這)?(${NUMBER}|幾)?${MEASURE}?`
const IT = /^(?:牠|它|他|她)(?:們)?$/
const ZH = [
  new RegExp(`^(?:請|你|去|快|來|幫我|幫忙|先)*${VERB}(?:死|掉|爆|一下)?${WHICH}(.*?)$`),
  new RegExp(`^(?:請|你|去|快|來|幫我|幫忙|先)*把${WHICH}(.*?)${VERB}(?:死|掉|爆|倒)?$`),
]
const EN = /^(?:(?:please|now|go|and|can you|could you|dahye|help me) +)*(?:attack|kill|hit|shoot|fight|hunt|slay|punch)(?: +(the|that|this|those|a|an|some|\d+))?(?: +(.+?))?(?: +(?:please|now|for me))*$/i
const ZH_BOW = /(?:拿|用|使用)(?:著)?(?:你的)?(?:弓箭|弓|箭)(?:去|來)?/
const ZH_MELEE = /(?:拿|用|使用)(?:著)?(?:你的)?(?:劍|斧頭|斧|近戰|刀)(?:去|來)?/
const EN_BOW = / *\b(?:with|using|use) +(?:a +|an +|the +|your +)?(?:bow(?: and arrows?)?|arrows?)\b/i
const EN_MELEE = / *\b(?:with|using|use) +(?:a +|an +|the +|your +)?(?:sword|axe)\b/i

/**
 * "用弓箭攻擊那隻凋零怪", "kill 2 pigs with your bow" -> { target, that, weapon?, count? }.
 * target is null for "打那隻": the one the player looks at. Null when nobody is to be attacked or the name is unknown.
 * flat: the sentence without spaces and punctuation, text: as it was typed.
 * people: names of villagers. For one of them the answer is { person }.
 */
export function attackOrder(flat, text, people = []) {
  const plain = s => s.replace(/\s+/g, '').toLowerCase()
  const weapon = ZH_BOW.test(flat) || EN_BOW.test(text) || /^\W*(?:please +|go +)*shoot\b/i.test(text) || /^(?:請|你|去|快|來|幫我|先)*射/.test(flat) ? 'bow' : ZH_MELEE.test(flat) || EN_MELEE.test(text) ? 'melee' : null
  const done = (who, that, count) => {
    const it = !who || IT.test(who) || /^(it|one|him|her|them|thing)$/i.test(who)
    if (it && !that && !IT.test(who) && !/^(it|him|her|them)$/i.test(who) && who !== undefined && who !== '') return null
    const name = plain(who ?? '').replace(/^(?:村民|(?:the)?villager)(?=.)/, '')
    const person = people.find(p => plain(p) === name)
    if (person) return { person, ...(weapon && { weapon }) }
    const target = it ? null : resolveMob(who)
    if (!it && !target) return null
    return { target, that: Boolean(that) || it, ...(weapon && { weapon }), ...(count > 1 && { count: Math.min(count, 20) }) }
  }
  const zh = flat.replace(ZH_BOW, '').replace(ZH_MELEE, '')
  for (const re of ZH) {
    const m = zh.match(re)
    if (!m) continue
    const [, that, n, who] = m
    // "打" alone says nothing, "攻擊" does
    if (!that && !n && !who && !/攻擊$/.test(zh)) return null
    return done(who, that, n && n !== '幾' ? findCount(`${n}隻`) : n ? 3 : 1)
  }
  const en = text.trim().replace(EN_BOW, '').replace(EN_MELEE, '').replace(/[\s.!?。！？~]+$/, '').match(EN)
  return en ? done(en[2] ?? '', /^(that|this)$/i.test(en[1] ?? ''), Number(en[1]) || 1) : null
}

const GUARD = [
  /^(?:你)?(?:要)?(?:像(?:狗|狼)(?:狗)?(?:一樣|那樣)?)?(?:跟著|跟|和|陪|幫)我(?:一起)?(?:去)?(?:打|攻擊|戰鬥|打怪|作戰|打架)$/, /^(?:我們)?一起(?:去)?(?:打|攻擊|戰鬥|打怪|作戰)$/,
  /^(?=.*(?:就|也|跟|自動|打.*打|攻擊.*攻擊))(?:只要)?(?:我|看我)(?:在)?(?:打|攻擊)(?:什麼|誰|哪隻|哪個|的)(?:東西|怪|怪物)?(?:你|妳)?(?:就|也)?(?:自動)?(?:跟著|跟)?(?:一起)?(?:去)?(?:打|攻擊)?(?:什麼|誰|哪隻|哪個)?$/,
  /^(?:你)?(?:來)?(?:當|做)我的?(?:護衛|保鑣|保鏢|守衛)$|^(?:開始|開啟|進入|打開)?(?:護衛|保鑣|保鏢|戰鬥)(?:我|模式)?$|^(?:你)?(?:來|要)?(?:保護|掩護|護衛)我$|^(?:自動)?(?:跟著)攻擊$/,
  /^(?:you)?(?:guard|protect|defend|cover)me$|^(?:fight|attack)(?:with|alongside|beside)me$|^helpmefight$|^(?:attack|hit|fight|kill)what(?:ever)?i(?:attack|hit|fight|kill)$|^(?:be|you're|youare)?my?bodyguard$|^(?:guard|bodyguard|combat)mode$|^followmeand(?:attack|fight)$/,
]
/** "跟著我一起打", "保護我", "attack what I attack": stay with the player and attack whatever they attack. */
export const guardOrder = flat => GUARD.some(re => re.test(flat.replaceAll('甚麼', '什麼')))
