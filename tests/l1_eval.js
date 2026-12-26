// Accuracy and speed of the local front desk model on spoken Traditional Chinese.
//   node tests/l1_eval.js [--model name] [--set base|new|third|holdout|real|all] [--fails] [--slow]
// "base" are the 30 sentences from Phase 0. "new" are 30 more that were written before the prompt was ever run on them.
// Uses the GPU for about a minute, so do not run it while someone is playing.
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { loadCapabilities } from '../orchestrator/capabilities/index.js'
import { loadConfig } from '../orchestrator/config.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { LlmClient } from '../orchestrator/llmClient.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { Secretary } from '../orchestrator/secretary.js'
import { Memory } from '../orchestrator/memory.js'
import { estimateTokens } from '../orchestrator/promptBuilder.js'

const arg = name => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}
const has = (c, re) => re.test(JSON.stringify(c))

// [sentence, accepted routes, accepted skill sequences (left out = there must be no calls), argument check]
const base = [
  ['過來', ['direct'], ['come']], ['跟著我走', ['direct'], ['follow']], ['停，先別動', ['direct'], ['stop']],
  ['幫我拿旁邊箱子裡的 10 個火把給我', ['direct'], ['take,give_item', 'take'], c => has(c, /torch/) && has(c, /10/)],
  ['去砍 16 個橡木', ['direct'], ['gather'], c => has(c, /oak_log/) && has(c, /16/)],
  ['把鐵礦拿去燒', ['direct'], ['smelt'], c => has(c, /iron/)], ['天黑了去睡覺吧', ['direct'], ['sleep']],
  ['回家', ['direct'], ['go_waypoint'], c => has(c, /家/)], ['把這裡記成農場', ['direct'], ['set_waypoint'], c => has(c, /農場|farm/)],
  ['把身上的鵝卵石放進這個箱子', ['direct'], ['store'], c => has(c, /cobblestone/) && has(c, /121/)],
  ['做一把鐵劍給我', ['direct'], ['obtain,give_item', 'obtain'], c => has(c, /iron_sword/)],
  ['丟 5 個麵包給我', ['direct'], ['give_item'], c => has(c, /bread/) && has(c, /5/)],
  ['挖 20 個圓石', ['direct'], ['gather'], c => has(c, /cobblestone|stone/) && has(c, /20/)],
  ['去礦坑等我', ['direct'], ['go_waypoint'], c => has(c, /礦坑/)],
  ['不用跟了', ['direct'], ['stop']],
  ['倉庫還剩多少鐵？', ['query']], ['你現在血量多少', ['query']], ['家在哪個座標', ['query']], ['箱子裡有什麼', ['query']], ['我們還有食物嗎', ['query']],
  ['幫我蓋一個自動農場', ['planner']], ['蓋一間兩層樓的木屋', ['planner']], ['幫我準備打終界龍需要的所有東西', ['planner']], ['從家裡鋪一條鐵路到礦坑', ['planner']],
  ['幫我拿一下那個', ['clarify']], ['去那邊挖一些東西回來', ['clarify']],
  ['你今天好安靜喔', ['chat']], ['謝謝你，好厲害', ['chat']], ['剛剛那隻苦力怕嚇死我了', ['chat']], ['你喜歡下雨天嗎', ['chat']],
]
const fresh = [
  ['你可以來我旁邊嗎', ['direct'], ['come']], ['陪我一起走', ['direct'], ['follow']], ['欸你先待著不要亂跑', ['direct'], ['stop']],
  ['箱子裡的麵包拿三個給我', ['direct'], ['take,give_item', 'take'], c => has(c, /bread/) && has(c, /3/)],
  ['幫我挖一組沙子', ['direct'], ['gather'], c => has(c, /sand/) && has(c, /64/)],
  ['缺木頭，去砍一點回來', ['direct'], ['gather'], c => has(c, /log/)],
  ['把這些生豬肉弄熟', ['direct'], ['smelt'], c => has(c, /pork/)],
  ['我們去礦坑吧', ['direct'], ['go_waypoint'], c => has(c, /礦坑/)], ['這個地方以後叫牧場', ['direct'], ['set_waypoint'], c => has(c, /牧場/)],
  ['身上雜物都丟進這箱子', ['direct'], ['store'], c => has(c, /121/)],
  ['合成四個箱子', ['direct'], ['obtain', 'obtain,give_item'], c => has(c, /chest/) && has(c, /4/)],
  ['火把分我一半，大概 8 個', ['direct'], ['give_item'], c => has(c, /torch/) && has(c, /8/)],
  ['我需要一把鑽石鎬', ['direct'], ['obtain,give_item', 'obtain'], c => has(c, /diamond_pickaxe/)],
  ['去弄 12 個煤炭回來', ['direct'], ['gather', 'gather,give_item'], c => has(c, /coal/) && has(c, /12/)],
  ['晚了，快去床上躺好', ['direct'], ['sleep']],
  ['還有沒有鑽石啊', ['query']], ['你身上帶了哪些東西', ['query']], ['礦坑要往哪走，座標多少', ['query']], ['你肚子餓不餓', ['query', 'chat']], ['你剛剛在忙什麼', ['query']],
  ['幫我把整個村莊用圍牆圍起來', ['planner']], ['我想要全套鑽石裝備，你去想辦法', ['planner']], ['幫我弄一個自動熔爐系統', ['planner']], ['在湖上搭一座橋到對岸', ['planner']],
  ['那個給我', ['clarify']], ['幫我弄一下這個', ['clarify']],
  ['這個洞穴好可怕', ['chat']], ['你覺得我蓋的房子好看嗎', ['chat']], ['哈哈哈你好好笑', ['chat']], ['我今天上班好累', ['chat']],
]

// Used to find the last general mistakes
const third = [
  ['來我這邊一下好嗎', ['direct'], ['come']], ['我要出發了，你跟好', ['direct'], ['follow']], ['先不要跟著我，在這邊等', ['direct'], ['stop']],
  ['從旁邊箱子幫我拿 6 根木棍', ['direct'], ['take,give_item', 'take'], c => has(c, /stick/) && has(c, /6/)],
  ['採一些泥土回來，32 個就好', ['direct'], ['gather'], c => has(c, /dirt/) && has(c, /32/)],
  ['粗鐵燒成鐵錠', ['direct'], ['smelt'], c => has(c, /iron/)], ['帶我回家', ['direct'], ['go_waypoint'], c => has(c, /家/)],
  ['幫我合成一個熔爐', ['direct'], ['obtain', 'obtain,give_item'], c => has(c, /furnace/)], ['圓石給我一組', ['direct'], ['give_item'], c => has(c, /cobblestone/) && has(c, /64/)],
  ['這裡標記成釣魚點', ['direct'], ['set_waypoint'], c => has(c, /釣魚點/)], ['把木板收進旁邊的箱子', ['direct'], ['store'], c => has(c, /planks/) && has(c, /121/)],
  ['煤炭還夠用嗎', ['query']], ['你還剩幾滴血', ['query']], ['你現在人在哪', ['query']],
  ['幫我挖一條通到海邊的隧道', ['planner']], ['蓋一個可以養牛的圍欄', ['planner']],
  ['把它收起來', ['clarify']], ['晚上的星星好多', ['chat']], ['我剛剛差點摔死', ['chat']], ['你是誰啊', ['chat']],
]

// Written last and never used for tuning: the honest number
const holdout = [
  ['快點來找我', ['direct'], ['come']], ['等等我們一起走，你跟在我後面', ['direct'], ['follow']], ['好了不用忙了，休息吧', ['direct', 'chat'], ['stop', '']],
  ['箱子裡有煤炭的話拿 15 個給我', ['direct'], ['take,give_item', 'take'], c => has(c, /coal/) && has(c, /15/)],
  ['去砍一組杉木', ['direct'], ['gather'], c => has(c, /spruce_log/) && has(c, /64/)], ['找 5 顆鑽石給我', ['direct', 'planner'], ['gather', 'gather,give_item', 'obtain,give_item', 'take,give_item', ''], c => !c.length || has(c, /diamond/)],
  ['沙子拿去燒玻璃', ['direct'], ['smelt'], c => has(c, /sand|glass/)], ['先回礦坑一趟', ['direct'], ['go_waypoint'], c => has(c, /礦坑/)],
  ['幫我做兩個鐵桶', ['direct'], ['obtain', 'obtain,give_item'], c => has(c, /bucket/) && has(c, /2/)], ['麵包可以給我幾個嗎', ['direct'], ['give_item'], c => has(c, /bread/)],
  ['這裡以後就是我們的碼頭', ['direct'], ['set_waypoint'], c => has(c, /碼頭/)], ['把你身上的粗鐵放到箱子', ['direct'], ['store'], c => has(c, /raw_iron/)],
  ['家裡木頭夠不夠', ['query']], ['你有沒有帶火把', ['query']], ['你跑去哪了', ['query']],
  ['把這座山剷平', ['planner']], ['弄一個刷怪塔', ['planner']],
  ['幫我把那些拿過來', ['clarify']], ['剛剛打雷嚇到我了', ['chat']], ['今天玩得好開心', ['chat']],
]

// What the player typed in the game on 2026-12-21, and more of that kind in English
const real = [
  ["what's the problem now?", ['query', 'chat']], ['What are you doing', ['query']], ['follow me', ['direct'], ['follow']], ['come', ['direct'], ['come']], ['hit the cow', ['direct'], ['attack'], c => has(c, /cow/)], ['打那隻牛', ['direct'], ['attack'], c => has(c, /cow/)],
  ['用弓箭攻擊那隻凋零怪', ['direct'], ['attack'], c => has(c, /wither/) && has(c, /bow/)], ['拿你的弓去把MCA死神處理掉', ['direct'], ['attack'], c => has(c, /reaper/) && has(c, /bow/)], ['有殭屍，快殺了牠', ['direct'], ['attack'], c => has(c, /zombie/)],
  ['我等等打怪的時候你也要一起打喔', ['direct'], ['guard', 'follow']], ['stay close and help me fight monsters', ['direct'], ['guard', 'follow']], ['別再攻擊了', ['direct'], ['stop']],
  ['stop following', ['direct'], ['stop']], ['give me 64 woods', ['direct'], ['give_item', 'obtain,give_item'], c => has(c, /log/) && has(c, /64/)], ['給我64個原木', ['direct'], ['give_item', 'obtain,give_item'], c => has(c, /log/) && has(c, /64/)],
  ['把這棟建築設為保護區', ['chat']], ['剛剛你忘記開柵欄門，所以進不去', ['chat', 'clarify']], ['need any help?', ['chat', 'query']], ["I can't sleep without you. We need all player to sleep to pass the night", ['direct'], ['sleep']],
  ['where are you', ['query']], ['go to sleep', ['direct'], ['sleep']], ['put your cobblestone in this chest', ['direct'], ['store'], c => has(c, /cobblestone/)], ['chop 10 wood', ['direct'], ['gather'], c => has(c, /log/) && has(c, /10/)],
  ['mine some coal', ['direct'], ['gather'], c => has(c, /coal/)], ['do you have any torches', ['query']], ['build a house here', ['planner']], ['nice job', ['chat']], ['你把門關上好嗎', ['chat', 'clarify', 'planner']],
]

const cfg = loadConfig().l1
cfg.model = arg('model') ?? cfg.model
const set = arg('set') ?? 'all'
const cases = { base, new: fresh, third, holdout, real, all: [...base, ...fresh, ...third] }[set]
const tags = await fetch(`${cfg.baseUrl}/api/tags`).then(r => r.json()).catch(() => null)
if (cfg.provider === 'ollama' && !tags?.models.some(m => m.name === cfg.model)) {
  console.error(`${cfg.model} is not installed. Available: ${tags?.models.map(m => m.name).join(', ') ?? 'Ollama is not running'}`)
  process.exit(1)
}

// A typical moment in the game. Nothing is written to disk.
const memory = new Memory({ dir: 'unused', botId: 'eval', worldId: 'eval', bodyPack: 'vanilla' })
memory.save = () => {}
memory.setWaypoint('家', [100, 64, -20], 'overworld')
memory.setWaypoint('礦坑', [180, 40, 60], 'overworld')
const chest = { name: 'chest', pos: [121, 64, -31] }
const speaker = { pos: [120, 64, -30], dist: 5, held: 'iron_pickaxe', lookBlock: chest, nearContainers: [{ ...chest, dist: 1.4 }] }
const state = { pos: [118, 64, -28], inv: { cobblestone: 40, torch: 16, raw_iron: 9, bread: 6, porkchop: 4, oak_planks: 34 } }

const desk = new FrontDesk({ llm: new LlmClient(cfg), caps: loadCapabilities('vanilla').l1 })
const t0 = performance.now()
await desk.warmUp()
const warmS = (performance.now() - t0) / 1000
const ms = [], fails = []
// What the rules would have answered without the model
const secretary = new Secretary({ memory })
const RULE = { come: 'come', follow: 'follow', stop: 'stop', cancel: 'stop', unfollow: 'stop', go: 'go_waypoint', guard: 'guard', peace: 'stop' }
function byRule(text) {
  const r = matchRule(text, { waypoints: Object.keys(memory.world.waypoints) })
  if (r?.rule === 'give') return { route: 'direct', calls: [...((state.inv[r.item] ?? 0) >= (r.count ?? 1) ? [] : [{ cmd: 'obtain', args: r }]), { cmd: 'give_item', args: r }] }
  if (r?.rule === 'attack') return { route: 'direct', calls: [{ cmd: 'attack', args: r }] }
  if (r) return RULE[r.rule] ? { route: 'direct', calls: [{ cmd: RULE[r.rule], args: { name: r.name } }] } : { route: 'chat', calls: [] }
  return secretary.quick(text) ? { route: 'query', calls: [] } : null
}
const grade = (r, [, routes, seqs, check]) => routes.includes(r.route)
  && (!seqs ? !r.calls.length : seqs.includes(r.calls.map(c => c.cmd).join(',')) && (!check || check(r.calls)))
const slow = []
let rules = 0, pipeline = 0, full = 0, route = 0, tokens = 0, out = 0
for (const c of cases) {
  const [text, routes] = c
  const r = await desk.decide({ text: `多慧，${text}`, sender: 'Player1', speaker, memory, state }).catch(e => ({ route: 'error', ack: e.message, calls: [], ms: 0 }))
  ms.push(r.ms)
  tokens = Math.max(tokens, r.tokensIn ?? 0)
  out += r.tokensOut ?? 0
  slow.push([r.ms, r.tokensOut, text, r.ack])
  const routeOk = routes.includes(r.route)
  const ok = grade(r, c)
  const ruled = byRule(text)
  rules += Boolean(ruled)
  pipeline += grade(ruled ?? r, c)
  if (ruled && !grade(ruled, c)) fails.push([text, `rule: ${JSON.stringify(ruled)}`])
  route += routeOk
  full += ok
  if (!ok) fails.push([text, JSON.stringify({ route: r.route, ack: r.ack, queryKey: r.queryKey, calls: r.calls, problems: r.problems })])
}
const sorted = [...ms].sort((a, b) => a - b)
let vramMiB
try {
  vramMiB = Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }))
} catch {
  // no NVIDIA card
}
console.log(JSON.stringify({
  model: cfg.model, n: cases.length, correct: full, accuracy: `${Math.round(full / cases.length * 100)}%`, routeCorrect: route, answeredByRule: rules, pipelineCorrect: pipeline,
  avgMs: Math.round(ms.reduce((a, b) => a + b) / ms.length), p50: sorted[sorted.length >> 1], p95: sorted[Math.floor(sorted.length * 0.95)], maxMs: sorted.at(-1),
  warmUpS: +warmS.toFixed(1), maxPromptTokens: tokens, avgTokensOut: Math.round(out / cases.length), systemEstimate: estimateTokens(desk.system), vramMiB,
}))
if (process.argv.includes('--fails')) for (const [text, got] of fails) console.log('  x', text, '=>', got)
if (process.argv.includes('--slow')) for (const s of slow.sort((a, b) => b[0] - a[0]).slice(0, 8)) console.log('  slow', ...s)
if (existsSync('unused')) console.error('the eval must not write files')
