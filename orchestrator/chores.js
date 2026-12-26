// Digging a tunnel, clearing a patch of ground, sorting the chests and the torches, said in a few words.

const CN = { 零: 0, 一: 1, 兩: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
/** "20", "二十", "十六", "一百二十八" */
export function number(s) {
  if (!s) return null
  if (/^\d+$/.test(s)) return Number(s)
  let n = 0, cur = 0
  for (const ch of s) {
    if (ch in CN) cur = CN[ch]
    else if (ch === '十') { n += (cur || 1) * 10; cur = 0 }
    else if (ch === '百') { n += (cur || 1) * 100; cur = 0 }
    else return null
  }
  return n + cur
}
const NUM = '(\\d{1,3}|[零一兩二三四五六七八九十百]{1,5})'
const DIRS = { 東: 'east', 西: 'west', 南: 'south', 北: 'north' }
export const DIR_LABEL = { east: '東', west: '西', south: '南', north: '北' }

/** "挖一條往東 20 格的隧道", "往北挖隧道，3 格寬 3 格高": { dir?, length?, width?, height? } */
export function tunnelOrder(flat) {
  const t = flat.replace(/東西/g, '')
  if (!/(?:挖|開|打|鑿)/.test(t) || !/(?:隧道|通道|坑道|礦道|地道)/.test(t) || /[?？嗎]|哪|怎麼/.test(t)) return null
  const dir = t.match(/(?:往|向|朝)(東|西|南|北)|(東|西|南|北)(?:邊|方|面)/)
  const width = t.match(new RegExp(`${NUM}格寬|寬${NUM}格?`))
  const height = t.match(new RegExp(`${NUM}格高|高${NUM}格?`))
  const length = t.replace(width?.[0] ?? '\0', '').replace(height?.[0] ?? '\0', '').match(new RegExp(`${NUM}格(?:長|遠)?|長${NUM}格?`))
  const n = m => m && number(m[1] ?? m[2])
  return {
    ...(dir && { dir: DIRS[dir[1] ?? dir[2]] }),
    ...(n(length) && { length: Math.min(n(length), 128) }),
    ...(n(width) && { width: Math.min(Math.max(n(width), 1), 5) }),
    ...(n(height) && { height: Math.min(Math.max(n(height), 2), 5) }),
  }
}

/** "把這裡清空", "把這座土丘剷平", "清出一塊 10 格的空地": { size? } */
export function clearOrder(flat) {
  if (/箱|桶|背包|包包|保護區|[?？嗎]|哪|怎麼/.test(flat)) return null
  const verb = /(?:清空|清掉|清乾淨|清出|剷平|鏟平|挖平|夷平|整平|弄平|挖空)/.test(flat)
  const where = /(?:這裡|這邊|這片|這塊|這座|這個|附近|周圍|土丘|山丘|小山|空地|這一帶)/.test(flat)
  if (!verb || !where) return null
  const size = flat.match(new RegExp(`${NUM}格`))
  return size && number(size[1]) ? { size: number(size[1]) } : {}
}

/** "清空 100 64 200 到 110 70 210" */
export function clearBox(text) {
  const m = text.trim().replace(/^(?:請|麻煩|幫我)?(?:清空|清掉|挖空|挖掉)\s*(.+)$/, '$1清空').match(/^(?:請|麻煩|幫我)?(?:把)?\s*(-?\d{1,7})[\s,，]+(-?\d{1,4})[\s,，]+(-?\d{1,7})\s*(?:到|至|~|～|-)\s*(-?\d{1,7})[\s,，]+(-?\d{1,4})[\s,，]+(-?\d{1,7})\s*(?:之間)?(?:的)?(?:方塊)?(?:全部)?(?:清空|清掉|挖空|挖掉)$/)
  if (!m) return null
  const v = m.slice(1).map(Number)
  return { from: v.slice(0, 3), to: v.slice(3) }
}

export const sortOrder = flat => /^(?:幫我|你)?(?:把)?(?:這裡的|這邊的|附近的|這些|我的)?(?:箱子|木桶|倉庫|儲物箱|大箱子)(?:都)?(?:整理|分類|歸類|排好|理好)(?:一下|好)?$|^(?:幫我|你)?(?:整理|分類|歸類)(?:一下)?(?:這裡的|這邊的|附近的|這些|我的)?(?:箱子|木桶|倉庫|儲物箱)$|^sort(?:the)?chests$/.test(flat)

/** "別插火把" { torch: false }, "外面也插火把" { outside: true } */
export function torchOrder(flat) {
  if (!/火把/.test(flat) || /[?？嗎]|哪/.test(flat)) return null
  const no = /(?:不要|別|不用|不准|不必|停止)(?:再)?(?:自己)?(?:插|放|點)/.test(flat)
  if (/(?:外面|地上|地面|室外|晚上)/.test(flat)) return { outside: !no }
  if (no) return { torch: false }
  if (/^(?:可以|要|記得|繼續|你可以)(?:再)?(?:自己)?(?:插|放|點)火把(?:了)?$/.test(flat)) return { torch: true }
  return null
}

/** The box in front of the player to clear: `side` blocks wide, from the ground they stand on, 16 high. */
export function clearAround(speaker, side = 9) {
  const r = Math.min(Math.max(Math.floor(side / 2), 1), 15)
  const feet = speaker.pos.map(Math.floor)
  const look = speaker.lookBlock?.pos
  const c = look && Math.hypot(look[0] - feet[0], look[2] - feet[2]) <= 16 ? look : feet
  const base = look ? Math.min(feet[1], look[1] + 1) : feet[1]
  return { from: [c[0] - r, base, c[2] - r], to: [c[0] + r, base + 15, c[2] + r], side: 2 * r + 1 }
}

/** Which way the player looks, from the block they look at. */
export function facingOf(speaker) {
  const look = speaker?.lookBlock?.pos
  if (!look || !speaker.pos) return null
  const dx = look[0] - Math.floor(speaker.pos[0]), dz = look[2] - Math.floor(speaker.pos[2])
  if (!dx && !dz) return null
  return Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')
}
