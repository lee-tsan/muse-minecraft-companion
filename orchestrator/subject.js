// "月光礦在哪裡找": what a question is about, and whether that is something she has a name for.
// A small model makes up an answer for things that do not exist, so the code has to notice.
import { findItems } from './items.js'
import { STRUCTURE_LABEL } from './life.js'
import { namedMob, mobLabel } from './mobs.js'

const WHERE = '(?:在)?(?:哪裡|哪邊|哪|那裡)'
const FORMS = [
  new RegExp(`^(.{2,10}?)(?:要|會|該|應該)?(?:去)?(?:怎麼|如何|怎樣)(?:做|合成|弄|製作|取得|拿到|找|挖|來)`),
  new RegExp(`^(.{2,10}?)(?:要|會|可以)?(?:去)?${WHERE}(?:可以|會|才)?(?:有|找|挖|出現|生成)`),
  new RegExp(`^(?:要)?(?:去)?${WHERE}(?:可以|會|才)?(?:有|找得到|找到|找|挖得到|挖到|挖|出現)(.{2,10}?)(?:呢|啊|嗎)?$`),
  /^(?:要)?(?:怎麼|如何|怎樣)(?:做|合成|製作|取得|拿到|找到|找|挖)(.{2,10}?)(?:呢|啊|嗎)?$/,
  /^(?:什麼是)(.{2,10}?)$/, /^(.{2,10}?)是(?:什麼|啥)(?:東西|怪|啊|呢)?$/,
]

/** The thing a how, where or what question is about, or null. */
export function subjectOf(text) {
  const flat = text.replace(/[\s，,。！!？?～~]/g, '').replace(/^(?:請問|你知道|知道)/, '')
  for (const re of FORMS) {
    const s = re.exec(flat)?.[1]
    if (s) return /[你我他她它牠這那]|什麼|東西/.test(s) ? null : s.replace(/^(?:一個|一把|一隻)/, '')
  }
  return null
}

/** True when a question is about something nobody gave her a name for. `names`: places, people and other words she knows. */
export function unheardOf(text, names = []) {
  const s = subjectOf(text)
  if (!s) return false
  const mob = namedMob(s)
  const known = [...findItems(s).map(f => f.word), ...(mob ? [mobLabel(mob)] : []), ...Object.values(STRUCTURE_LABEL), ...names].filter(w => w && (s.includes(w) || w.includes(s)))
  return !known.some(w => w.length >= s.length / 2)
}
