// Animals, fishing, standing guard, picking things up and looking for structures, said in a few words.
import { number } from './chores.js'

const NUM = '(\\d{1,3}|[零一兩二三四五六七八九十百]{1,5})'
const ASKING = /[?？嗎]|哪|怎麼|什麼|多少|會不會|能不能|可不可以.*[?？]/
const n = (t, re) => {
  const m = t.match(re)
  return m ? number(m[1]) : null
}

/** What each animal eats to breed, from the bag or a chest. The first is what she says she lacks. */
export const FOOD = {
  cow: ['wheat'], mooshroom: ['wheat'], sheep: ['wheat'], goat: ['wheat'],
  pig: ['carrot', 'potato', 'beetroot'], chicken: ['wheat_seeds', 'melon_seeds', 'pumpkin_seeds', 'beetroot_seeds'],
  rabbit: ['carrot', 'dandelion', 'golden_carrot'], horse: ['golden_carrot', 'golden_apple'], donkey: ['golden_carrot', 'golden_apple'],
  llama: ['hay_block'], wolf: ['beef', 'porkchop', 'chicken', 'mutton', 'rabbit', 'cooked_beef', 'cooked_porkchop'], cat: ['cod', 'salmon'],
  turtle: ['seagrass'], fox: ['sweet_berries', 'glow_berries'], panda: ['bamboo'], frog: ['slime_ball'], camel: ['cactus'], armadillo: ['spider_eye'],
}

// Longer words first: 羊駝 is no sheep and 熊貓 no cat
const ANIMALS = [['哞菇|蘑菇牛', 'mooshroom'], ['乳牛|牛', 'cow'], ['羊駝|駱馬', 'llama'], ['山羊', 'goat'], ['綿羊|羊', 'sheep'], ['雞', 'chicken'], ['豬', 'pig'], ['兔', 'rabbit'],
  ['驢', 'donkey'], ['駱駝', 'camel'], ['馬', 'horse'], ['狼|狗', 'wolf'], ['熊貓', 'panda'], ['貓', 'cat'], ['烏龜|海龜', 'turtle'], ['狐狸', 'fox'], ['青蛙', 'frog'], ['犰狳', 'armadillo']]
const animalIn = t => ANIMALS.find(([w]) => new RegExp(w).test(t))?.[1] ?? null

/** "餵牛", "讓雞生小雞", "餵兩對羊", "幫豬配種": { animal, pairs? } */
export function breedOrder(flat) {
  if (ASKING.test(flat) || !/餵|繁殖|配種|交配|生小|生寶寶|生蛋寶寶/.test(flat) || /餵我|我餓/.test(flat)) return null
  const animal = animalIn(flat)
  if (!animal || !FOOD[animal]) return null
  const pairs = n(flat, new RegExp(`${NUM}對`))
  const heads = n(flat, new RegExp(`${NUM}(?:隻|頭)`))
  const p = pairs ?? (heads && Math.ceil(heads / 2))
  return { animal, ...(p && { pairs: Math.min(Math.max(p, 1), 8) }) }
}

/** "剪羊毛", "幫我剪 5 隻羊": { count? } */
export function shearOrder(flat) {
  if (ASKING.test(flat) || !/剪.{0,4}(?:羊|毛)|羊毛剪/.test(flat) || /剪刀/.test(flat)) return null
  const count = n(flat, new RegExp(`${NUM}(?:隻|頭)`))
  return count ? { count: Math.min(count, 64) } : {}
}

/** "去擠牛奶", "擠 3 桶奶", "擠山羊奶": { count?, animal? } */
export function milkOrder(flat) {
  if (ASKING.test(flat) || !/擠.{0,5}奶|擠牛|擠羊/.test(flat)) return null
  const count = n(flat, new RegExp(`${NUM}(?:桶|罐)`))
  const animal = /山羊|羊/.test(flat) ? 'goat' : /哞菇|蘑菇牛/.test(flat) ? 'mooshroom' : null
  return { ...(count && { count: Math.min(count, 16) }), ...(animal && { animal }) }
}

/** "去釣魚", "釣 5 條魚": { count? } */
export function fishOrder(flat) {
  if (ASKING.test(flat) || /竿/.test(flat) || !/釣/.test(flat)) return null
  if (!/釣魚|釣.{0,6}(?:條|隻|個|樣)|去釣|釣一下|釣點/.test(flat)) return null
  const count = n(flat, new RegExp(`${NUM}(?:條|隻|個|樣)`))
  return count ? { count: Math.min(count, 64) } : {}
}

/** "在這裡站崗", "守著這裡 5 分鐘", "幫我守在這邊": { sec?, range? } */
export function standGuardOrder(flat) {
  if (ASKING.test(flat)) return null
  if (!/站崗|放哨|守(?:著|在|住|衛)?(?:這裡|這邊|這|這個地方|門口|家)|(?:在|待在)(?:這裡|這邊)(?:守|顧|看守)|顧(?:著)?(?:這裡|這邊|家)|看守(?:這裡|這邊)/.test(flat)) return null
  const min = n(flat, new RegExp(`${NUM}分鐘`))
  const sec = n(flat, new RegExp(`${NUM}秒`))
  const range = n(flat, new RegExp(`${NUM}格`))
  return { ...((min || sec) && { sec: Math.min((min ?? 0) * 60 + (sec ?? 0), 3600) }), ...(range && { range: Math.min(Math.max(range, 4), 32) }) }
}

/** "去撿我的東西", "把我掉的東西撿回來": { mine: true }; "把地上的東西撿起來": { here: true } */
export function pickupOrder(flat) {
  if (ASKING.test(flat) || !/撿/.test(flat)) return null
  if (/我的(?:東西|裝備|物品)|我掉的|我死掉的|我噴的|噴掉的|掉落物/.test(flat)) return { mine: true }
  if (/地上的|撿起來|撿一撿|撿乾淨|全部撿|撿東西/.test(flat)) return { here: true }
  return null
}

export const STRUCTURE_LABEL = {
  village: '村莊', mineshaft: '廢棄礦坑', fortress: '地獄要塞', bastion: '堡壘遺跡', stronghold: '要塞', monument: '海底神殿', desert_pyramid: '沙漠神殿',
  jungle_temple: '叢林神殿', ruined_portal: '廢棄傳送門', ancient_city: '遠古城市', trial_chambers: '試煉密室', outpost: '掠奪者前哨站',
}
// Longer words first, so that 地獄要塞 is not 要塞
const STRUCTURE_WORDS = [
  ['地獄要塞|下界要塞|地域要塞', 'fortress'], ['終界要塞|要塞', 'stronghold'], ['堡壘遺跡|堡壘|豬布林堡壘', 'bastion'], ['廢棄礦坑|廢礦|礦坑|礦井', 'mineshaft'],
  ['村莊|村子|村落|村民村', 'village'], ['海底神殿|海底遺跡|海洋神殿', 'monument'], ['沙漠神殿|沙漠金字塔|沙漠寺廟', 'desert_pyramid'], ['叢林神殿|叢林寺廟', 'jungle_temple'],
  ['廢棄傳送門|廢棄的傳送門|破損的傳送門|廢墟傳送門|壞掉的傳送門', 'ruined_portal'], ['遠古城市|古城', 'ancient_city'], ['試煉密室|試煉室|試煉之間', 'trial_chambers'], ['掠奪者前哨站|前哨站|前哨', 'outpost'],
]
/** Where each structure is: fortresses and bastions in the nether, the rest in the overworld. */
export const STRUCTURE_DIM = { fortress: 'the_nether', bastion: 'the_nether' }

/** "找一個村莊", "幫我找地獄要塞", "再找一個礦坑", "找 500 格內的村莊": { find, again?, radius? } */
export function exploreOrder(flat) {
  if (ASKING.test(flat) || !/找|尋|探索|探勘|搜/.test(flat)) return null
  const hit = STRUCTURE_WORDS.find(([w]) => new RegExp(w).test(flat))
  if (!hit) return null
  const radius = n(flat, new RegExp(`${NUM}格`))
  return { find: hit[1], ...(/再|另一|另外|別的|其他|新的/.test(flat) && { again: true }), ...(radius && { radius: Math.min(Math.max(radius, 32), 2048) }) }
}

/** "去砍 20 個原木，別種回去": { ok: false, rest: '去砍 20 個原木' }. Null when no clause is about replanting. */
export function splitReplant(text) {
  const parts = text.split(/[,，.。!！?？;；、…]+/).map(s => s.trim()).filter(Boolean)
  const flat = s => s.replace(/\s+/g, '').replace(/(啊|喔|哦|啦|吧|呢|囉|~|～)+$/, '')
  const i = parts.findIndex(p => replantOrder(flat(p)) !== null)
  if (i < 0) return null
  return { ok: replantOrder(flat(parts[i])), rest: parts.filter((_, j) => j !== i).join('，') }
}

/** "砍樹別種回去": false, "砍樹要種回去": true, as a clause of its own. */
export function replantOrder(clause) {
  if (/^(?:砍樹)?(?:以後)?(?:砍完)?(?:不要|別|不用|不必)(?:再)?(?:補種|種回去|種樹苗|種回來|種樹)(?:了)?$|^砍樹(?:以後)?(?:不要|別|不用)(?:再)?(?:補種|種回去|種樹苗|種回來|種)(?:了)?$/.test(clause)) return false
  if (/^(?:砍樹)?(?:以後)?(?:要|記得|可以)(?:再)?(?:補種|種回去|種樹苗|種回來)(?:了)?$|^砍樹(?:以後)?(?:要|記得)(?:補種|種回去|種樹苗)$/.test(clause)) return true
  return null
}
