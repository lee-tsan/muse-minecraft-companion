// Does the local model lack knowledge? The backpack test with and without notes, and 20 true/false questions.
//   node know.mjs <ollama model> <think: true|false> <runs> <out.json> [conditions, comma separated] [bag|quiz|both|ask]
// ask: 20 open questions, answered with and without looking things up. bag conditions `bare` and `lookup` use her real code.
// Needs ../notes/*.json and backpack-test.json (the scenes of the first test) beside this file or one folder up.
// Only talks to Ollama on this computer. OLLAMA=http://host:port changes that.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const [model, thinkArg, runsArg, out, condArg, partArg = 'both'] = process.argv.slice(2)
if (!out) throw new Error('usage: node know.mjs <model> <true|false> <runs> <out.json> [conditions] [bag|quiz|both]')
const think = thinkArg === 'true', runs = Number(runsArg)
const near = f => [`./${f}`, `../${f}`, `../../${f}`].map(p => fileURLToPath(new URL(p, import.meta.url))).find(existsSync) ?? (() => { throw new Error(`${f} not found`) })()
const json = f => JSON.parse(readFileSync(near(f), 'utf8'))
import { Catalog, findJars, gameChinese } from '../../orchestrator/catalog.js'
import { Knowledge } from '../../orchestrator/knowledge.js'
import { isKept } from '../../orchestrator/items.js'
import { packPrompt } from '../../orchestrator/pack.js'
const knowledge = new Knowledge({ catalog: new Catalog(() => findJars(process.env.SCHEMATICS_DIR ?? './none/schematics'), { lang: gameChinese, onError: (f, e) => console.log('catalog', f, e.message) }) })
const nothing = new Knowledge({ cards: [], catalog: knowledge.catalog }) // knows the names, and nothing else
console.log('items from the game files:', knowledge.catalog.items.size, '| 盾牌:', knowledge.itemLine('shield'), '| 鑽石:', knowledge.itemLine('diamond'))

const heldout = json('notes/heldout.json')
const [facts, guide, filler, extra, base] = ['notes/facts.json', 'notes/guide.json', 'notes/filler.json', 'notes/extra.json', 'backpack-test.json'].map(json)

const TOPICS = ['mine', 'farm', 'nether']
const scenes = [...base.scenes.map((s, i) => ({ ...s, set: 'first', topic: TOPICS[i] })), ...extra.scenes.map(s => ({ ...s, set: 'new' })), ...heldout.scenes.map(s => ({ ...s, set: 'heldout' }))]
const factsOf = topic => facts[topic] ?? extra.facts[topic]

// none: the test as it was. filler: as much text about other things. facts: how the game works, without saying what to take.
// guide: a packing list in words, close to giving the answer away. names: the Chinese name behind every id.
// bare: how she packs, without the cards. lookup: how she packs, with what she finds by herself.
// each: a decision for every item instead of two lists. all: names + each + facts.
const ALL = ['none', 'filler', 'facts', 'guide', 'names', 'each', 'all', 'bare', 'lookup']
const conditions = condArg ? condArg.split(',') : ALL
for (const c of conditions) if (!ALL.includes(c)) throw new Error(`unknown condition ${c}`)

const list = { type: 'array', items: { type: 'string' } }
const reason = { type: 'string', maxLength: 200 }
const twoLists = { type: 'object', required: ['reason', 'keep', 'store'], properties: { reason, keep: list, store: list } }
const perItem = names => ({ type: 'object', required: ['reason', ...names], properties: { reason, ...Object.fromEntries(names.map(n => [n, { type: 'string', enum: ['keep', 'store'] }])) } })

async function ask({ system, user, format, seed, limit }) {
  const t0 = performance.now()
  const r = await fetch(`${process.env.OLLAMA ?? 'http://127.0.0.1:11434'}/api/chat`, {
    method: 'POST', signal: AbortSignal.timeout(280000),
    body: JSON.stringify({ model, think, format, stream: false, keep_alive: '10m', messages: [{ role: 'system', content: system }, { role: 'user', content: user }], options: { num_ctx: 8192, num_predict: think ? 5000 : limit, temperature: 0.3, seed } }),
  }).then(x => x.json())
  if (r.error) throw new Error(`ollama: ${r.error}`)
  let a = null
  try { a = JSON.parse(r.message.content) } catch { /* counted as wrong */ }
  return { a, raw: r.message?.content?.slice(0, 300), sec: +((performance.now() - t0) / 1000).toFixed(1), tokensIn: r.prompt_eval_count, tokensOut: r.eval_count }
}

const id = x => String(x).replace(/^minecraft:/, '').split(/[*（(]/)[0].trim()
/** The same marking as in the first test. */
function mark(s, keep, store) {
  const all = [...keep, ...store], names = Object.keys(s.bag)
  const wrong = [...s.keep.filter(i => !keep.includes(i) || store.includes(i)).map(i => `${i} 應留`), ...s.store.filter(i => !store.includes(i) || keep.includes(i)).map(i => `${i} 應放`)]
  return { right: s.keep.length + s.store.length - wrong.length, wrong, missing: names.filter(n => !all.includes(n)), invented: all.filter(i => !names.includes(i)) }
}

/** The same order as in bag-shuffled.mjs, for every condition and model of a round. Unshuffled, "keep the first six" scored 87%. */
function shuffled(list, seed) {
  let x = seed * 2654435761 >>> 0
  const next = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32 }
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

const rows = [], quiz = []
const save = () => writeFileSync(out, JSON.stringify({ model, think, rows, quiz }, null, 1))

if (['both', 'bag'].includes(partArg)) for (const cond of conditions) for (const s of scenes) {
  const named = ['names', 'all'].includes(cond), each = ['each', 'all', 'bare', 'lookup'].includes(cond), real = ['bare', 'lookup'].includes(cond)
  const note = { filler: filler.all, facts: factsOf(s.topic), all: factsOf(s.topic), guide: guide[s.topic] }[cond]
  if (s.set === 'heldout' && !real) continue
  if (cond === 'guide' && !note) continue
  for (let run = 1; run <= runs; run++) {
    const ids = shuffled(Object.keys(s.bag), run * 100 + scenes.indexOf(s))
    const bag = ids.map(k => `${k}${named ? `（${extra.names[k]}）` : ''}*${s.bag[k]}`).join('、')
    const p = real && packPrompt({ inv: Object.fromEntries(ids.map(k => [k, s.bag[k]])), text: s.say, knowledge: cond === 'lookup' ? knowledge : nothing })
    const r = await ask(real ? { system: p.system, user: p.user, format: p.schema, seed: run, limit: p.maxTokens } : { system: base.system, user: `${note ? `Minecraft 知識：${note}\n` : ''}你的背包：${bag}\n玩家說：「${s.say}」`, format: each ? perItem(ids) : twoLists, seed: run, limit: 700 })
    const total = s.keep.length + s.store.length
    const keep = r.a ? (each ? ids.filter(i => r.a[i] === 'keep') : (r.a.keep ?? []).map(id)) : [], store = r.a ? (each ? ids.filter(i => r.a[i] === 'store') : (r.a.store ?? []).map(id)) : []
    const m = r.a ? mark(s, keep, store) : { right: 0, wrong: ['NOT JSON'], raw: r.raw }
    rows.push({ cond, set: s.set, scene: s.name, run, total, ...m, keep, store, reason: r.a?.reason, sec: r.sec, tokensIn: r.tokensIn, tokensOut: r.tokensOut })
    console.log(`${cond} ${s.name} #${run} ${m.right}/${total} ${r.sec}s [${m.wrong}]`)
    save()
  }
}

const asked = []
if (partArg === 'ask') for (const cond of ['none', 'lookup']) for (const q of heldout.ask) for (let run = 1; run <= Math.min(runs, 3); run++) {
  const found = cond === 'lookup' ? knowledge.find(q.say, { limit: 3, maxTokens: 400 }) : []
  const r = await ask({ system: '你是「多慧」，玩家在 Minecraft 裡的夥伴。一律用台灣的繁體中文。只輸出 JSON。', seed: run, limit: 110, user: `${found.length ? `Minecraft 知識：${found.join('\n')}\n\n` : ''}玩家問你：「${q.say}」\n回答他問的那件事，50 字以內。`, format: { type: 'object', required: ['say'], properties: { say: { type: 'string', maxLength: 120 } } } })
  asked.push({ cond, q: q.say, said: r.a?.say ?? null, right: new RegExp(q.want).test(r.a?.say ?? ''), run, sec: r.sec })
  writeFileSync(out, JSON.stringify({ model, think, asked }, null, 1))
}

if (['both', 'quiz'].includes(partArg)) for (const cond of ['none', 'facts']) for (const q of extra.quiz) for (let run = 1; run <= Math.min(runs, 3); run++) {
  const r = await ask({
    system: '你很熟 Minecraft Java 版 1.21.1。判斷句子是對還是錯，只輸出 JSON。', seed: run, limit: 60,
    user: `${cond === 'facts' ? `Minecraft 知識：${factsOf(q.topic)}\n` : ''}句子：「${q.say}」\nanswer 寫「對」或「錯」。`,
    format: { type: 'object', required: ['answer'], properties: { answer: { type: 'string', enum: ['對', '錯'] } } },
  })
  const said = r.a?.answer ?? null
  quiz.push({ cond, say: q.say, want: q.true ? '對' : '錯', said, right: said === (q.true ? '對' : '錯'), run })
  save()
}

const pct = (a, b) => (b ? `${a}/${b} ${Math.round((100 * a) / b)}%` : '-')
const sum = (l, k) => l.reduce((n, r) => n + r[k], 0)
console.log(`\n== ${model} think=${think}`)
for (const c of conditions) {
  const of = set => rows.filter(r => r.cond === c && (!set || r.set === set))
  if (of().length) console.log(c.padEnd(7), 'first', pct(sum(of('first'), 'right'), sum(of('first'), 'total')), '| new', pct(sum(of('new'), 'right'), sum(of('new'), 'total')), '| heldout', pct(sum(of('heldout'), 'right'), sum(of('heldout'), 'total')), '| avg sec', (sum(of(), 'sec') / of().length).toFixed(1))
}
for (const c of ['none', 'facts']) {
  const l = quiz.filter(q => q.cond === c)
  if (l.length) console.log('quiz', c.padEnd(6), pct(l.filter(q => q.right).length, l.length), '| wrong:', [...new Set(l.filter(q => !q.right).map(q => q.say))].join(' / '))
}
for (const c of ['none', 'lookup']) {
  const l = asked.filter(q => q.cond === c)
  if (l.length) console.log('ask', c.padEnd(6), pct(l.filter(q => q.right).length, l.length), '| wrong:', [...new Set(l.filter(q => !q.right).map(q => q.q))].join(' / '))
}
const listed = set => scenes.filter(s => s.set === set).map(s => [s.keep.filter(isKept).length + s.store.filter(i => !isKept(i)).length, s.keep.length + s.store.length]).reduce((a, b) => [a[0] + b[0], a[1] + b[1]])
console.log('fixed list', ['first', 'new', 'heldout'].map(s => `${s} ${pct(...listed(s))}`).join(' | '))
