// Rules that need no model: who is being spoken to, and the phrases that must be answered at once.
import { englishItem, findCount, findItems } from './items.js'
import { attackOrder, guardOrder } from './mobs.js'
import { harvestOrder } from './crops.js'
import { giftQuestion } from './gifts.js'
import { clearBox, clearOrder, sortOrder, torchOrder, tunnelOrder } from './chores.js'
import { breedOrder, exploreOrder, fishOrder, milkOrder, pickupOrder, shearOrder, standGuardOrder } from './life.js'
import { storageOrder } from './storage.js'
import { lootOrder } from './loot.js'
import { villageOrder } from './village.js'
import { boneMealOrder, enchantOrder, remedyOrder } from './gear.js'

const WINDOW_MS = 15000

const nameRe = (n, flags = 'i') => {
  const s = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(/^[\x00-\x7f]+$/.test(n) ? `(?<![a-z0-9])${s}(?![a-z0-9])` : s, flags) // "DH" is not in "width"
}

/** Decides whether a chat line is meant for her: by name, or within 15 s of the last exchange with that player. */
export class Addressing {
  #until = new Map() // player -> time

  constructor({ wakeNames, now = Date.now, windowMs = WINDOW_MS }) {
    Object.assign(this, { wakeNames, now, windowMs })
  }

  named(text) {
    return this.wakeNames.some(n => nameRe(n).test(text))
  }

  isFor(sender, text, { flagged = false, otherPlayers = [] } = {}) {
    if (flagged || this.named(text)) return true
    if (otherPlayers.some(p => p !== sender && text.toLowerCase().startsWith(p.toLowerCase()))) return false
    return (this.#until.get(sender) ?? -Infinity) >= this.now()
  }

  /** Called on every line meant for her and on every reply. */
  touch(player, ms = this.windowMs) {
    this.#until.set(player, Math.max(this.#until.get(player) ?? 0, this.now() + ms))
  }

  close(player) {
    this.#until.delete(player)
  }

  strip(text) {
    let t = text.replace(/[妳您]/g, '你')
    for (const n of this.wakeNames) t = t.replace(nameRe(n, 'gi'), '')
    return t.replace(/^[\s,，.。!！?？:：、~～@]+|[\s,，、:：]+$/g, '')
  }
}

// Each clause of the sentence has to match the whole pattern, so "不要過來" or "停車場在哪" never trigger a rule.
const RULES = [
  ['cancel', /^(取消|算了|別做了|不要做了|不做了|不用做了|別弄了|不要弄了|不用弄了|全部取消|取消任務|不用了|cancel)$/],
  ['unfollow', /^(不用跟|不用跟了|別跟|別跟了|別跟著我|別跟著我了|不要跟|不要跟了|不要跟著我|不要跟著我了|不用跟著我|不用跟著我了|別再跟了|留在這裡|留在這|待在這裡|在這裡等|在這裡等我|在這等我|stopfollowing|stopfollowingme|dontfollowme|don'tfollowme|stayhere|waithere)$/],
  ['stop', /^(先)?(停|停停|停下|停下來|停手|停止|暫停|站住|別動|不要動|不動|等等|等一下|等我一下|stop|wait)(一下)?$/],
  ['peace', /^(先)?(住手|停火|別打了|不要打了|不打了|不用打了|別再打了|(停止|不用|不要|別|取消|結束|關閉)(再)?(攻擊|戰鬥|護衛|打怪|保護)(我)?(了|模式)?|stop(attacking|fighting|hitting|shooting|guarding|protecting)(it|me|that)?|ceasefire|don'?t(attack|fight|shoot))$/],
  ['come', /^(過來|過來一下|過來這裡|過來這邊|來這裡|來這邊|來我這|來我這裡|來我這邊|來我旁邊|到我這|到我這邊|到我旁邊|來找我|come|comehere)$/],
  ['follow', /^(跟我來|跟我走|跟著我|跟著我走|跟上|跟上來|跟好|跟緊我|跟隨|跟隨我|跟我|followme|follow)$/],
  ['resume', /^(繼續|繼續做|繼續吧|接著做|接著|做完它|goon|continue)$/],
  ['bye', /^(掰|掰掰|拜拜|再見|bye|byebye|晚安|我先下了|先下了|我下線了|下線了|我要下線了|我先走了|先走了|明天見|下次見)$/],
  ['thanks', /^(謝|謝謝|謝謝你|謝啦|感謝|感恩|thanks|thankyou|thx|3q)$/],
  ['hello', /^(你好|哈囉|嗨|嘿|安安|早|早安|午安|在嗎|hi|hello|hey)$/],
]
const SPOT = '(?:這裡|這邊|這個(?:位置|地方|點))'
const PLACE_NAME = '(?:我們的|我的)?((?!.*(?:保護區|什麼|哪|誰|嗎|不是|沒有|很|太|好像|有點))[^\\s]{1,12}?)'
/** "記住這裡是礦坑", "把這裡記成礦坑": the model answers "noted already" when it knows the name, and the place is never put right */
const MARK_PLACE = new RegExp(`^(?:請|麻煩|幫我|你)*(?:記住|記得|記一下|標記)(?:一下)?${SPOT}(?:就)?(?:是|叫做|叫|為|成)${PLACE_NAME}(?:了|喔|哦|吧)?$|^(?:請|麻煩|幫我|你)*(?:把)?${SPOT}(?:標記|記)(?:成|為|作|做)${PLACE_NAME}(?:了|喔|哦|吧)?$`)
const YES = /^(好|好啊|好喔|好的|要|可以|嗯|嗯嗯|對|對啊|ok|okay|yes|y|繼續|開始|做|沒問題|麻煩你了)$/
const NO = /^(不|不要|不用|不用了|不要了|先不要|先不用|算了|取消|別|不好|no|n|等等再說|之後再說)$/
// Endings that change nothing. 了 stays, it is part of the patterns.
const PARTICLES = /(啊|阿|喔|哦|噢|啦|吧|呢|耶|唷|囉|嘛|欸|~|～)+$/
const POLITE = /^(請你|請|麻煩你|麻煩|拜託|欸|誒|喂|那|你|快點|快|趕快|先)+(?=.)/

const clean = c => c.replace(/\s+/g, '').toLowerCase().replace(PARTICLES, '')
const clauses = text => text.split(/[,，.。!！?？;；:：、…]+/).map(clean).filter(Boolean)

/** "給我 64 個原木", "拿一組火把給我", "give me 64 woods": { item, count }. Null when a chest or anything unclear is mentioned. */
function wanted(text) {
  const t = text.trim().replace(/[\s.。!！?？~～]+$/, '')
  const zh = t.match(/^(?:請|麻煩|拜託)?你?(?:可以|能不能|能)?(?:再)?(?:拿|丟|分)?給我(.+?)(?:可以嗎|好嗎|嗎|吧|啦|喔)?$/) ?? t.match(/^(?:請|麻煩|拜託)?你?(?:可以|能不能|能)?(?:幫我)?(?:再)?(?:去)?(?:拿|弄|找|準備)(.+?)(?:來)?給我(?:嗎|吧|啦|喔)?$/)
  const en = !zh && t.match(/^(?:(?:can|could) you |please )*(?:give|get|bring) me (?:some |an? )?(.+?)(?: please)?$/i)
  const what = (zh ?? en)?.[1].trim()
  if (!what) return null
  const count = findCount(what)
  const name = count === null ? what : what.replace(/^(\d+|[零一二兩三四五六七八九十百]+)\s*(組|個|塊|顆|根|把|支|片|條|張|份|桶|隻|件|棵)?\s*(的|of )?/, '').trim()
  const found = findItems(name)
  const item = found.length === 1 && found[0].word === name ? found[0].item : /^[a-z _]+$/i.test(name) ? englishItem(name) : null
  return item && { item, ...(count > 0 && { count: Math.min(count, 640) }) }
}
const NO_BOAT = /^(?:不要|別|不用|不准|不可以)(?:再)?(?:坐|搭|划|用)船(?:了)?$/
const BOAT_OK = /^(?:可以|要|能)(?:再)?(?:坐|搭|划|用)船(?:了)?$/
const FLY_TO_ME = /^(?:用鞘翅|用翅膀)?(?:飛過來|飛來|飛來找我|飛過來找我|飛來我這|飛來我這裡|飛來我這邊|飛到我這|飛到我這裡|飛到我這邊|飛到我旁邊|飛過去|flytome|flyhere|flyover)$/
const DIMS = { 地獄: 'the_nether', 下界: 'the_nether', 地域: 'the_nether', nether: 'the_nether', 終界: 'the_end', 末地: 'the_end', end: 'the_end', 主世界: 'overworld', overworld: 'overworld' }
const BUILDING ='(?:建築物|建築|房子|屋子|樓)'

/** Returns { rule, text? } for a phrase that needs no model, or null. `pending` is true while she waits for a yes or no. */
export function matchRule(text, { pending = false, waypoints = [], people = [] } = {}) {
  const parts = clauses(text)
  if (!parts.length) return { rule: 'called' }
  if (pending) {
    if (parts.every(p => YES.test(p))) return { rule: 'yes' }
    if (parts.every(p => NO.test(p))) return { rule: 'no' }
  }
  // "去礦坑，不要坐船": what is left is the order, and the boat is off from now on
  const boat = parts.findIndex(p => NO_BOAT.test(p) || BOAT_OK.test(p))
  if (boat >= 0) {
    const ok = BOAT_OK.test(parts[boat])
    const rest = text.split(/[,，.。!！?？;；:：、…]+/).filter(c => clean(c) && clean(c) !== parts[boat]).join('，')
    const order = rest && matchRule(rest, { waypoints, people })
    return order && order.rule !== 'called' ? { ...order, boat: ok } : { rule: 'boat', ok }
  }
  const coords = text.trim().match(/^(我在|過來|來|來找我|去|到|走到|飛到|飛去|用鞘翅飛到|用鞘翅飛去)?\s*(-?\d{1,7})[\s,，]+(-?\d{1,7})(?:[\s,，]+(-?\d{1,7}))?$/)
  if (coords && (coords[1] || coords[4])) {
    const fly = /飛/.test(coords[1] ?? '')
    return { rule: 'coords', nums: coords.slice(2, 5).filter(Boolean).map(Number), toMe: !fly && !/^(去|到|走到)/.test(coords[1] ?? ''), ...(fly && { fly }) }
  }
  // "飛過來", "用鞘翅飛去礦坑"
  if (parts.length === 1 && FLY_TO_ME.test(parts[0].replace(POLITE, ''))) return { rule: 'fly_to_me' }
  const flyTo = parts.length === 1 && parts[0].replace(POLITE, '').match(/^(?:我們|一起)?(?:用鞘翅|用翅膀)?飛(?:回去|回|去|到)(.+?)$/)
  if (flyTo) {
    const name = waypoints.find(w => w.toLowerCase() === flyTo[1])
    if (name) return { rule: 'go', name, fly: true }
  }
  const find = p => RULES.find(([, re]) => re.test(p) || re.test(p.replace(POLITE, '')))?.[0]
  const hits = parts.map(find)
  if (hits.every(Boolean)) {
    // Greetings around a real request do not count: "嗨，過來" means come
    const real = hits.filter(h => h !== 'hello' && h !== 'thanks')
    const distinct = [...new Set(real.length ? real : hits)]
    if (distinct.length === 1) return { rule: distinct[0] }
    if (distinct.includes('cancel')) return { rule: 'cancel' }
    // "停，過來": the stop is implied by any new order
    const orders = distinct.filter(h => h !== 'stop')
    if (orders.length === 1) return { rule: orders[0] }
    return null
  }
  // "授權 30 分鐘", "你自己玩 30 分鐘", "收回授權"
  if (/^(收回|取消|結束|停止)授權$|^授權(結束|取消)$/.test(clean(text))) return { rule: 'unpermit' }
  const permit = clean(text).match(/^(?:我)?(?:授權|給你|讓你|你可以|你)?(?:自己玩|自由活動|自己安排|授權)(\d{1,3})分鐘(?:吧)?$/)
  if (permit) return { rule: 'permit', minutes: Number(permit[1]) }
  // "這裡是保護區", "保護這裡 30 格", "取消這裡的保護區", "保護區有哪些"
  const flat = clean(text)
  if (/保護區/.test(flat) && /(取消|拿掉|移除|刪掉|不用|解除)/.test(flat)) return { rule: 'unprotect', text: flat }
  if (/保護區(有哪些|在哪|列表)|有哪些保護區/.test(flat)) return { rule: 'protected_list' }
  if (giftQuestion(flat)) return { rule: 'gifts' }
  if (new RegExp(`^(?:請)?(?:幫我)?(?:把)?(?:我(?:所)?在的)?這(?:棟|間|座|個)${BUILDING}?(?:設定成|設定為|設成|設為|當作|當成|變成|劃成|是)保護區$|^保護(?:我(?:所)?在的)?這(?:棟|間|座|個)${BUILDING}?$|^protectthis(?:building|house)$`).test(flat)) return { rule: 'protect', building: true }
  const guard = flat.match(/^(?:把)?(?:這裡|這邊|這附近|我這)(?:設定成|設定為|設成|設為|當作|是|劃成)?保護區(?:(\d{1,3})格)?$|^保護(?:這裡|這邊|這附近)(?:(\d{1,3})格)?$/)
  if (guard) return { rule: 'protect', size: Number(guard[1] ?? guard[2] ?? 0) || null }
  const village = villageOrder(flat, findCount)
  if (village) return village
  const store = storageOrder(flat)
  if (store) return store
  const post = standGuardOrder(flat)
  if (post) return { rule: 'stand_guard', ...post }
  if (guardOrder(parts.join(''))) return { rule: 'guard' }
  const loot = lootOrder(flat, text)
  if (loot) return { rule: 'loot', ...loot }
  const attack = attackOrder(parts.join(''), text, people)
  if (attack) return { rule: 'attack', ...attack }
  const crop = harvestOrder(parts.join('')) ?? harvestOrder(text)
  if (crop) return { rule: 'harvest', ...crop }
  // Chores: a tunnel, clearing ground, sorting the chests, the torches
  const box = clearBox(text)
  if (box) return { rule: 'clear', ...box }
  const torch = torchOrder(flat)
  if (torch) return { rule: 'torch', ...torch }
  if (sortOrder(flat)) return { rule: 'sort' }
  const tunnel = tunnelOrder(flat)
  if (tunnel) return { rule: 'tunnel', ...tunnel }
  const clear = clearOrder(flat)
  if (clear) return { rule: 'clear', ...clear }
  // Animals, fishing, picking up and looking for structures
  const breed = breedOrder(flat)
  if (breed) return { rule: 'breed', ...breed }
  const shear = shearOrder(flat)
  if (shear) return { rule: 'shear', ...shear }
  const milk = milkOrder(flat)
  if (milk) return { rule: 'milk', ...milk }
  const fish = fishOrder(flat)
  if (fish) return { rule: 'fish', ...fish }
  const pick = pickupOrder(flat)
  if (pick) return { rule: 'pickup', ...pick }
  const explore = exploreOrder(flat)
  if (explore) return { rule: 'explore', ...explore }
  // Bone meal, enchanting, and whether her reflexes use totems and potions
  const meal = boneMealOrder(flat)
  if (meal) return { rule: 'bone_meal', ...meal }
  const ench = enchantOrder(flat)
  if (ench) return { rule: 'enchant', ...ench }
  const remedy = remedyOrder(flat)
  if (remedy) return { rule: 'remedy', ...remedy }
  const want = wanted(text)
  if (want) return { rule: 'give', ...want }
  // "去地獄", "回主世界", "去終界": through a portal
  const dim = parts.length === 1 && parts[0].match(/^(?:請|麻煩)?(?:你|我們|一起)?(?:先)?(?:走|快)?(?:回到|回去|回|去|到|進去|進|下|前往|goto)(?:the)?(地獄|下界|地域|終界|末地|主世界|nether|end|overworld)(?:去|看看|一趟|一下)?$/)
  if (dim) return { rule: 'dim', dim: DIMS[dim[1]] }
  // "回家", "我們去礦坑吧": only for places she knows, anything else needs the model
  const go = parts.length === 1 && parts[0].match(/^(?:請|麻煩)?(?:你|我們|一起)?(?:走|先|快)?(?:帶我)?(?:回去|回|去|到)(.+?)(?:等我|等|集合)?$/)
  if (go) {
    const name = waypoints.find(w => w.toLowerCase() === go[1])
    if (name) return { rule: 'go', name }
  }
  const mark = parts.length <= 2 && parts.join('').match(MARK_PLACE)
  if (mark) return { rule: 'mark_place', name: mark[1] ?? mark[2] }
  // "記住 X" is a fact, but "記住這裡是 X" is a waypoint and needs the position
  const fact = text.trim().match(/^(?:請|麻煩)?(?:你)?(?:幫我)?(?:要)?(?:記住|記得|記一下|記下來)[\s,，:：]*(.{2,})$/s)
  if (fact && !/這裡|這邊|這個位置|這個地方|這個點|目前位置|[?？嗎]\s*$/.test(fact[1]) && !/^(去|要去|拿|帶|幫|給)/.test(fact[1])) return { rule: 'remember', text: fact[1].trim() }
  return null
}
