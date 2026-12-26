import assert from 'node:assert/strict'
import { test } from 'node:test'
import { explain } from '../orchestrator/errors.js'
import { checkCall, describe, loadCapabilities } from '../orchestrator/capabilities/index.js'
import { parseEnv, requireLoopback, requireToken } from '../orchestrator/config.js'
import { findCount, findItems, gatherTarget, planObtain, resolveItem } from '../orchestrator/items.js'
import { Addressing, matchRule } from '../orchestrator/l0Rules.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { parseJson } from '../orchestrator/llmClient.js'
import { Memory } from '../orchestrator/memory.js'
import { buildUser, estimateTokens } from '../orchestrator/promptBuilder.js'
import { tempDir } from './helpers.js'

const rule = (text, opts) => matchRule(text, opts)?.rule ?? null

test('phrases that must be answered at once', () => {
  const expected = {
    '過來': 'come', '快過來！': 'come', '過來一下啦': 'come', '跟我來': 'follow', '跟著我走吧': 'follow', '停': 'stop', '停，先別動': 'stop', '等一下': 'stop', '取消': 'cancel', '算了，別做了': 'cancel',
    '別跟著我了': 'unfollow', '不用跟了': 'unfollow', '繼續': 'resume', '掰掰～': 'bye', '謝謝你': 'thanks', '嗨，過來': 'come', '停，過來': 'come', '': 'called', '？': 'called',
  }
  for (const [text, want] of Object.entries(expected)) assert.equal(rule(text), want, text)
})

test('similar phrases are left to the model', () => {
  for (const text of ['不要過來', '停車場在哪', '過來的時候帶火把', '先不要停', '跟我說你在哪', '等一下再過來', '掰掰之前先把東西放好', '取消剛剛那個然後去挖礦', '你覺得呢']) assert.equal(rule(text), null, text)
})

test('yes and no only mean something while a question is open', () => {
  assert.equal(rule('好啊'), null)
  assert.equal(rule('好啊', { pending: true }), 'yes')
  assert.equal(rule('不用了', { pending: true }), 'no')
  assert.equal(rule('算了', { pending: true }), 'no')
  assert.equal(rule('過來', { pending: true }), 'come')
})

test('"give me", "hit" and "protect this house", in both languages', () => {
  const give = {
    'give me 64 woods': ['log', 64], '給我64個原木': ['log', 64], '給我一組火把': ['torch', 64], '拿 5 個麵包給我': ['bread', 5], 'Can you give me some oak logs?': ['oak_log'], '可以給我鑽石嗎': ['diamond'],
    'please bring me 3 torches': ['torch', 3], '你去弄20個泥土給我吧': ['dirt', 20], 'give me an iron pickaxe': ['iron_pickaxe'],
  }
  for (const [text, [item, count]] of Object.entries(give)) assert.deepEqual(matchRule(text), { rule: 'give', item, ...(count && { count }) }, text)
  for (const text of ['給我那個', '給我箱子裡的 5 個麵包', '給我火把和麵包', 'give me a hug', 'give me 5 minutes', '做一把鐵劍給我', '給我看看', '拿 10 個給我']) assert.notEqual(rule(text), 'give', text)
  const fight = {
    'hit the cow': { target: 'cow', that: false }, '打那隻牛': { target: 'cow', that: true }, '去殺三隻雞': { target: 'chicken', that: false, count: 3 }, 'kill 2 pigs with your bow': { target: 'pig', that: false, weapon: 'bow', count: 2 },
    '用弓箭攻擊那隻凋零怪': { target: 'wither', that: true, weapon: 'bow' }, '用弓箭攻擊MCA死神': { target: 'mca:grim_reaper', that: false, weapon: 'bow' }, '把那隻苦力怕幹掉': { target: 'creeper', that: true }, '拿劍打殭屍': { target: 'zombie', that: false, weapon: 'melee' },
    'shoot that wither': { target: 'wither', that: true, weapon: 'bow' }, '打牠': { target: null, that: true }, 'attack it': { target: null, that: true }, '打怪': { target: 'hostile', that: false }, '打村民': { target: 'villager', that: false },
  }
  for (const [text, want] of Object.entries(fight)) assert.deepEqual(matchRule(text), { rule: 'attack', ...want }, text)
  for (const text of ['打 Torben', '攻擊村民 Torben', 'attack torben', 'kill the villager Torben']) assert.deepEqual(matchRule(text, { people: ['Torben'] }), { rule: 'attack', person: 'Torben' }, text)
  for (const text of ['打 Torben', '打水', '打雞蛋', 'kill time', 'hit me up', '別打牛', '不要打那隻牛', "don't attack the cow"]) assert.equal(rule(text), null, text)
  for (const text of ['跟著我一起打', '我打甚麼東西你就跟著攻擊', '我打什麼你就打什麼', '像狗那樣跟著我攻擊', '保護我', '幫我打怪', 'fight with me', 'attack what I attack', 'guard me']) assert.equal(rule(text), 'guard', text)
  for (const text of ['別打了', '不要打了', '停止攻擊', '不用保護我了', '住手', 'stop attacking', 'stop fighting']) assert.equal(rule(text), 'peace', text)
  for (const text of ['打開門', '打造一把劍', '這隻牛好可愛']) assert.equal(rule(text), null, text)
  for (const text of ['把這棟建築設為保護區', '這間房子是保護區', '保護這棟房子', 'protect this building', '把我所在的這棟設成保護區']) assert.deepEqual(matchRule(text), { rule: 'protect', building: true }, text)
  assert.deepEqual(matchRule('把這裡設定為保護區 20 格'), { rule: 'protect', size: 20 })
  assert.equal(rule('stop following'), 'unfollow')
})

test('the creature that was named beats the one the model wrote', t => {
  const desk = new FrontDesk({ llm: null, caps: loadCapabilities('vanilla').l1 })
  const memory = new Memory({ dir: tempDir(t), botId: 'b', worldId: 'w', bodyPack: 'vanilla' })
  const r = desk.check({ route: 'direct', ack: '好', calls: ['attack wither bow'] }, { text: '拿你的弓去把MCA死神處理掉', sender: 'P', memory })
  assert.deepEqual(r.calls, [{ cmd: 'attack', args: { target: 'mca:grim_reaper', weapon: 'bow' } }])
  assert.equal(desk.check({ route: 'direct', ack: '好', calls: ['attack cow'] }, { text: '這隻牛好可愛', sender: 'P', memory }).route, 'clarify')
})

test('remembers facts and named places, and leaves requests to the model', () => {
  assert.deepEqual(matchRule('記住我不喜歡吃魚'), { rule: 'remember', text: '我不喜歡吃魚' })
  for (const [text, name] of [['記住這裡是農場', '農場'], ['把這裡記成農場', '農場'], ['記住這邊是我的家喔', '家'], ['記住這裡是扭曲森林', '扭曲森林']]) assert.deepEqual(matchRule(text), { rule: 'mark_place', name }, text)
  for (const text of ['記住這裡是哪裡', '記住這裡很危險', '這裡是農場', '記住這裡是保護區', '記得幫我拿火把', '你記得家在哪嗎']) assert.equal(rule(text), null, text)
})

test('goes to known places without the model', () => {
  const waypoints = ['家', '礦坑']
  assert.deepEqual(matchRule('我們去礦坑吧', { waypoints }), { rule: 'go', name: '礦坑' })
  assert.deepEqual(matchRule('回家', { waypoints }), { rule: 'go', name: '家' })
  assert.equal(matchRule('去海邊', { waypoints }), null)
})

test('listens for 15 seconds after the last exchange, and not to talk between others', () => {
  let t = 0
  const a = new Addressing({ wakeNames: ['多慧', 'dahye'], now: () => t })
  assert.equal(a.isFor('A', '過來'), false)
  assert.equal(a.isFor('A', 'Dahye come'), true)
  a.touch('A')
  t = 14000
  assert.equal(a.isFor('A', '過來'), true)
  assert.equal(a.isFor('B', '過來'), false)
  assert.equal(a.isFor('A', 'B 你過來', { otherPlayers: ['A', 'B'] }), false)
  t = 16000
  assert.equal(a.isFor('A', '過來'), false)
  assert.equal(a.strip('多慧，過來！'), '過來！')
  assert.equal(a.strip('過來 多慧'), '過來')
  assert.equal(a.strip('多慧，妳在哪'), '你在哪')
  assert.deepEqual([matchRule('授權 30 分鐘'), matchRule('你自己玩20分鐘'), matchRule('收回授權')], [{ rule: 'permit', minutes: 30 }, { rule: 'permit', minutes: 20 }, { rule: 'unpermit' }])
  const dh = new Addressing({ wakeNames: ['DH'] })
  assert.deepEqual([dh.named('dh過來'), dh.named('DH come'), dh.named('width'), dh.strip('DH過來')], [true, true, false, '過來'])
})

test('understands item names and spoken numbers', () => {
  const ids = { '火把': 'torch', 'minecraft:oak_log': 'oak_log', 'Iron Ingot': 'iron_ingot', '鐵鎬': 'iron_pickaxe', '木頭': 'log', '鑽石劍': 'diamond_sword', 'mca:rose_gold_ore': 'mca:rose_gold_ore', '那個東西': null }
  for (const [name, id] of Object.entries(ids)) assert.equal(resolveItem(name), id, name)
  assert.deepEqual(findItems('拿鐵鎬和火把').map(f => f.item), ['iron_pickaxe', 'torch'])
  const counts = { '挖 20 個': 20, '十六個橡木': 16, '三個麵包': 3, '兩把劍': 2, '一組沙子': 64, '兩組': 128, '二十五塊': 25, '一百二十個': 120, '過來一下': null, '一起走': null }
  for (const [text, n] of Object.entries(counts)) assert.equal(findCount(text), n, text)
})

test('knows what to mine', () => {
  assert.deepEqual(gatherTarget('iron_ingot').item, 'raw_iron')
  assert.deepEqual(gatherTarget('stone').counts, ['cobblestone'])
  assert.equal(gatherTarget('bread'), null)
})

test('works out crafts from bag and chests, at most two levels deep', () => {
  assert.deepEqual(planObtain('torch', 4, { torch: 9 }), { steps: [], missing: [] })
  assert.deepEqual(planObtain('torch', 8, { coal: 2, birch_log: 1 }).steps, [
    { op: 'craft', item: 'birch_planks', count: 4 }, { op: 'craft', item: 'stick', count: 4 }, { op: 'craft', item: 'torch', count: 8 },
  ])
  assert.deepEqual(planObtain('iron_sword', 1, { stick: 1 }, { iron_ingot: 5 }).steps, [{ op: 'take', item: 'iron_ingot', count: 2 }, { op: 'craft', item: 'iron_sword', count: 1 }])
  assert.deepEqual(planObtain('iron_sword', 1, { stick: 1 }).missing, [{ item: 'iron_ingot', count: 2 }])
  assert.deepEqual(planObtain('stick', 4, {}).missing, [{ item: 'log', count: 1 }])
  const mixed = planObtain('chest', 1, { birch_log: 1, oak_log: 1 })
  assert.deepEqual([mixed.missing, mixed.steps.map(s => s.item).sort()], [[], ['birch_planks', 'chest', 'oak_planks']])
  assert.deepEqual(planObtain('chest', 1, { birch_log: 1 }).missing, [{ item: 'log', count: 1 }])
  assert.deepEqual(planObtain('diamond', 2, {}).missing, [{ item: 'diamond', count: 2 }])
})

test('L1 sees at most 18 skills and none of the primitives', () => {
  const { l1, l2 } = loadCapabilities('vanilla')
  assert.ok(l1.size <= 18)
  for (const cmd of ['dig_block', 'place_block', 'equip', 'use_item', 'build_schematic', 'goto']) {
    assert.equal(l1.has(cmd), false, cmd)
    assert.equal(l2.has(cmd), true, cmd)
  }
  assert.ok(estimateTokens(describe(l1)) < 600)
  assert.throws(() => loadCapabilities('nope'), /capability file/)
})

test('calls are checked against the list', () => {
  const { l1, l2 } = loadCapabilities('vanilla')
  const check = (cmd, args, opts) => checkCall(l2, { cmd, args }, { speaker: 'A', players: ['A'], ...opts })
  assert.deepEqual(check('take', { pos: [1.5, 2, 3], only: ['minecraft:torch'], count: '10' }).call, { cmd: 'take', args: { pos: [1, 2, 3], item: 'torch', count: 10 } })
  assert.equal(check('rm', {}).code, 'UNKNOWN_CMD')
  assert.equal(check('take', {}).ok, false)
  assert.equal(check('take', { item: 'torch', evil: 1 }).ok, false)
  assert.equal(check('give_item', { item: 'torch', player: 'Nobody' }).ok, false)
  for (const file of ['../../x.schem', 'C:\\x.schem', 'a/b.schem', 'x.exe']) assert.equal(check('build_schematic', { file }).ok, false, file)
  assert.equal(check('build_schematic', { file: '小屋 v2.litematic' }).ok, true)
  const lenient = checkCall(l1, { cmd: 'take', args: { item: '火把', pos: [9, 9, 9], count: -3 } }, { speaker: 'A', lenient: true, chestKnown: () => false })
  assert.deepEqual(lenient.call, { cmd: 'take', args: { item: 'torch' } })
})

function desk(t) {
  const memory = new Memory({ dir: tempDir(t), botId: 'x', worldId: 'w', bodyPack: 'vanilla' })
  memory.save = () => {}
  memory.setWaypoint('家', [0, 64, 0])
  const d = new FrontDesk({ llm: null, caps: loadCapabilities('vanilla').l1 })
  const speaker = { pos: [1, 64, 1], lookBlock: { name: 'chest', pos: [2, 64, 2] }, nearContainers: [] }
  return (raw, text, state) => d.check({ ack: '好', ...raw }, { text, sender: 'A', speaker, memory, state, players: ['A', 'Steve'] })
}

test('the front desk corrects what the model gets wrong', t => {
  const check = desk(t)
  const direct = (calls, text, state) => check({ route: 'direct', calls }, text, state)
  assert.deepEqual(direct(['take torch', 'give_item torch'], '拿旁邊箱子 10 個火把給我').calls, [
    { cmd: 'take', args: { pos: [2, 64, 2], item: 'torch', count: 10 } }, { cmd: 'give_item', args: { player: 'A', item: 'torch', count: 10 } },
  ])
  assert.deepEqual(direct(['give_item bread 2 Steve'], '給 Steve 兩個麵包').calls[0].args, { player: 'Steve', item: 'bread', count: 2 })
  assert.deepEqual(direct(['gather iron_ore 9', 'smelt raw_iron'], '把鐵礦拿去燒').calls, [{ cmd: 'smelt', args: { item: 'raw_iron' } }])
  assert.deepEqual(direct(['come'], '帶我回家').calls, [{ cmd: 'go_waypoint', args: { name: '家' } }])
  assert.deepEqual(direct(['gather oak_log 99'], '去砍點橡木').calls, [{ cmd: 'gather', args: { item: 'oak_log' } }])
  assert.equal(direct(['store cobblestone'], '把它收起來').route, 'clarify')
  assert.equal(direct(['take torch', 'give_item torch'], '火把分我', { inv: { torch: 5 } }).calls.length, 1)
})

test('nonsense from the model becomes a question, never an action', t => {
  const check = desk(t)
  for (const raw of [{ route: 'direct', calls: ['dig_block 1 2 3'] }, { route: 'direct', calls: [] }, { route: 'hack' }, { route: 'direct', calls: ['gather'] }, {}]) {
    const r = check(raw, '做點什麼')
    assert.equal(r.route, 'clarify', JSON.stringify(raw))
    assert.deepEqual(r.calls, [])
  }
})

test('the prompt stays small however much there is to say', t => {
  const memory = new Memory({ dir: tempDir(t), botId: 'x', worldId: 'w', bodyPack: 'vanilla', max: 1000 })
  memory.save = () => {}
  for (let i = 0; i < 30; i++) memory.setWaypoint(`很長很長的地點名字${i}`, [i, 64, i])
  for (let i = 0; i < 300; i++) memory.addFact({ text: `火把 ${'很長的事情'.repeat(30)} ${i}` })
  for (let i = 0; i < 20; i++) memory.addChat('A', '囉嗦'.repeat(120))
  const inv = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`some_long_item_name_${i}`, 64]))
  const { system } = new FrontDesk({ llm: null, caps: loadCapabilities('vanilla').l1 })
  const user = buildUser({ text: '拿火把', sender: 'A', speaker: null, memory, state: { inv }, system })
  assert.ok(estimateTokens(system) + estimateTokens(user) <= 3000)
  assert.match(user, /玩家 A 說：「拿火把」$/)
})

test('reads JSON out of chatty answers', () => {
  assert.deepEqual(parseJson('<think>{"a":0}</think>```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(parseJson('sure: {"a":2} ok'), { a: 2 })
  assert.throws(() => parseJson('no'), /not JSON/)
})

test('settings: comments, placeholders and foreign hosts', () => {
  assert.deepEqual(parseEnv('# x\nA=1   # note\nB=\nC=a#b\nD=    # empty\n'), { A: '1', B: '', C: 'a#b', D: '' })
  assert.throws(() => requireToken('T', 'change-me-local-secret'))
  assert.throws(() => requireToken('T', 'short'))
  assert.throws(() => requireLoopback('H', '0.0.0.0'))
})

test('explains what is missing in the words of the body', () => {
  assert.match(explain({ code: 'MISSING_MATERIAL', evidence: { total: 9, need: [{ item: 'coal', count: 5 }] } }), /^還缺.+ 5 個$/)
  assert.match(explain({ code: 'MISSING_TOOL', evidence: { block: 'diamond_ore' } }), /^我沒有挖得動.+的工具$/)
})

test('coordinates in the chat are a place to go to', () => {
  assert.deepEqual(matchRule('我在 110 75 -148'), { rule: 'coords', nums: [110, 75, -148], toMe: true })
  assert.deepEqual(matchRule('110, 75, 148'), { rule: 'coords', nums: [110, 75, 148], toMe: true })
  assert.deepEqual(matchRule('去 110 148'), { rule: 'coords', nums: [110, 148], toMe: false })
  assert.equal(matchRule('3 5'), null)
  assert.equal(matchRule('來 2 個火把'), null)
})

test('farming orders', async () => {
  const { harvestOrder } = await import('../orchestrator/crops.js')
  for (const [text, crop] of [['去收小麥', 'wheat'], ['幫我收割小麥', 'wheat'], ['把小麥收一收', undefined], ['收成', undefined], ['幫忙種田', undefined], ['去採收紅蘿蔔', 'carrots'], ['摘甜莓', 'sweet_berry_bush'], ['harvest the wheat', 'wheat'], ['go harvest', undefined], ['收菜', undefined]]) {
    const o = harvestOrder(text)
    if (text === '把小麥收一收') continue
    assert.ok(o, text)
    assert.equal(o.crop, crop, text)
  }
  for (const text of ['收集木頭', '收回授權', '收到了', '收起來', 'collect wood', '給我小麥', '小麥在哪']) assert.equal(harvestOrder(text), null, text)
  assert.equal(matchRule('多慧去收小麥'.replace('多慧', '')).rule, 'harvest')
})
