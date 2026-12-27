// Finding her own words, the diary, and looking around by herself.
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Awareness } from '../orchestrator/awareness.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities } from '../orchestrator/capabilities/index.js'
import { Journal } from '../orchestrator/journal.js'
import { findItems, itemLabel, resolveItem } from '../orchestrator/items.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { Memory } from '../orchestrator/memory.js'
import { unheardOf } from '../orchestrator/subject.js'
import { Tracer } from '../orchestrator/tracer.js'
import { grounded, keepsFacts, tidy } from '../orchestrator/voice.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until, wait } from './helpers.js'

/** `speak(user)` plays the model that finds the words. It may return an object, throw, or take its time. */
async function setup(t, { speak, cfg = {} }) {
  const body = await new FakeBody({ protocol: 6 }).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20], reconnectMs: [10, 50], checkMs: 100 })
  const caps = loadCapabilities('vanilla')
  const asked = []
  const voiceLlm = { chatJson: async ({ user }) => {
    asked.push(user)
    return { data: await speak(user), ms: 0 }
  } }
  const deskLlm = { chatJson: async () => ({ data: { route: 'chat', ack: '嗯嗯', calls: [] }, ms: 0 }) }
  const traces = []
  const tracer = new Tracer(null)
  tracer.log = (id, stage, data) => traces.push({ stage, ...data })
  const dir = tempDir(t)
  const memory = new Memory({ dir, botId: 'dahye', worldId: 'w', bodyPack: 'vanilla' })
  const arbiter = new Arbiter({ bridge, baseRetryMs: 10 })
  const mailbox = new L2Mailbox({ token: 'mailbox-token-for-tests', validate: () => ({ ok: true }) })
  const journal = new Journal({ dir, worldId: 'w' })
  const awareness = new Awareness({ bridge })
  const brain = new Brain({ cfg: { wakeNames: ['多慧'], botId: 'dahye', worldId: 'w', owner: 'Player1', ...cfg }, bridge, arbiter, memory, desk: new FrontDesk({ llm: deskLlm, caps: caps.l1 }), mailbox, caps, tracer, retryDelayMs: 5, journal, awareness, voiceLlm })
  t.after(async () => {
    memory.flush()
    bridge.stop()
    await mailbox.close()
    await body.close()
    assert.deepEqual(traces.filter(x => x.stage === 'bug').map(x => x.error), [])
  })
  bridge.start()
  await until(() => !arbiter.offline && bridge.protocol === 6)
  const heard = re => until(() => body.said.find(s => re.test(s)), 3000, `someone to say ${re}; said: ${body.said.join(' | ')}`)
  return { body, brain, heard, journal, awareness, asked, arbiter }
}

test('a reworded line keeps numbers, items, names, refusals and questions', () => {
  assert.ok(keepsFacts('好，我去弄 5 個火把給你', '收到，5 個火把等我一下'))
  assert.ok(!keepsFacts('好，我去弄 5 個火把給你', '收到，火把等我一下')) // the number is gone
  assert.ok(!keepsFacts('好，我去弄 5 個火把給你', '收到，6 個火把等我一下'))
  assert.ok(!keepsFacts('好，我去弄 5 個火把給你', '收到，5 個鐵錠等我一下'))
  assert.ok(!keepsFacts('我沒有鐵鎬', '我有鐵鎬喔'))
  assert.ok(!keepsFacts('好，我去「礦坑」', '好，出發囉'))
  assert.ok(!keepsFacts('要往哪邊挖？', '往那邊挖'))
  assert.ok(!keepsFacts('好了', '这个好了'))
  assert.ok(!keepsFacts('好了', ''))
})

test('numbers may be written in characters', () => {
  assert.ok(keepsFacts('我身上有鐵錠 12 個', '鐵錠我有十二個喔'))
  assert.ok(!keepsFacts('我身上有鐵錠 12 個', '鐵錠我有十三個喔'))
  assert.ok(!keepsFacts('木頭放好了', '木頭五個放好了'))
})

test('memories and places she does not know about are cut', () => {
  const known = '主世界，下午。旁邊的玩家：Player1。今天 20:50 採 橡木原木 5 個：好了，補種了 1 棵樹苗'
  for (const s of ['剛剛還看到你在探索地底世界呢，有沒有發現新的礦洞？', '好久不見啦！', '偶爾會吧，但和你一起撿石頭、種花的時候就不覺得了。上次我們去的山坡風景不錯。', '我們該去基地喝杯咖啡聊聊？']) assert.equal(grounded(s, known), '')
  assert.equal(grounded('嗨！上次我們去的山坡很美。', known), '嗨！')
  assert.equal(grounded('看起來很用心耶！牆壁顏色搭配得不錯，還有個小露台。', known), '看起來很用心耶！')
  assert.equal(grounded('可以蓋在森林邊或平原喔，採集資源比較方便。', known), '可以蓋在森林邊或平原喔，採集資源比較方便。')
  assert.equal(grounded('看不太清楚細節啦，你穿什麼顏色？', known), '看不太清楚細節啦，你穿什麼顏色？')
  assert.equal(tidy('累喔？快去休息吧，要不要喝杯紅茶？', '多慧今天好累喔'), '累喔？快去休息吧，要不要喝杯紅茶？')
  assert.equal(tidy('是啊，今天好累喔？要不要多歇一會兒', '多慧今天好累喔'), '要不要多歇一會兒')
  assert.equal(tidy('我喜歡牛，看著很療癒。你今天遇到什麼事了嗎？', '多慧你喜歡什麼動物'), '我喜歡牛，看著很療癒。')
  assert.equal(grounded('辛苦了！先休息一下吧。', known), '辛苦了！先休息一下吧。')
  assert.equal(grounded('我剛剛採了五個橡木原木，還補種了樹苗喔。', known), '我剛剛採了五個橡木原木，還補種了樹苗喔。')
})

test('small talk is a call of its own that knows what is around her', async t => {
  const { body, brain, heard, asked } = await setup(t, { speak: () => ({ say: '有你在就不無聊啊' }) })
  body.world.mobs = [{ id: 1, uuid: 'a', type: 'player', name: 'Player1', dist: 3, hp: 20 }, { id: 2, uuid: 'b', type: 'cow', name: 'Cow', dist: 5, hp: 10 }]
  await brain.lookAround()
  body.chat('Player1', '多慧你會不會覺得無聊')
  await heard(/有你在就不無聊啊/)
  assert.match(asked[0], /旁邊的玩家：Player1/)
  assert.doesNotMatch(asked[0], /牛/) // not what was asked
  body.chat('Player1', '多慧附近有什麼')
  await heard(/我看到 1 隻牛，沒看到怪物/)
})

test('when the model fails or promises work, the plain line is used', async t => {
  let n = 0
  const { body, heard } = await setup(t, { speak: () => {
    if (n++) return { say: '我馬上去幫你挖鑽石！' }
    throw new Error('away')
  } })
  body.chat('Player1', '多慧你會不會覺得無聊')
  await heard(/嗯嗯/)
  body.said.length = 0
  body.chat('Player1', '多慧你喜歡什麼')
  await heard(/嗯嗯/)
})

test('what must be said at once does not wait, and lines keep their order', async t => {
  let free
  const { body, brain, heard } = await setup(t, { speak: () => new Promise(resolve => { free = resolve }) })
  brain.sayFreely('木頭放好了', 'Player1')
  brain.say('小心，有苦力怕', 'Player1')
  await heard(/苦力怕/)
  assert.deepEqual(body.said, ['木頭放好了', '小心，有苦力怕'])
  free({ say: '木頭都放好囉' })
  await wait(50)
  assert.equal(body.said.length, 2) // not said twice
})

test('"stop" drops what was waiting to be said', async t => {
  let free
  const { body, brain, heard } = await setup(t, { speak: () => new Promise(resolve => { free = resolve }) })
  brain.sayFreely('木頭放好了', 'Player1')
  body.chat('Player1', '多慧停')
  await heard(/./)
  free({ say: '木頭都放好囉' })
  await wait(50)
  assert.ok(!body.said.some(s => /木頭/.test(s)), body.said.join(' | '))
})

test('the diary remembers after a restart, per world and per day', t => {
  const dir = tempDir(t)
  let now = new Date(2026, 11, 25, 20, 0).getTime()
  const a = new Journal({ dir, worldId: 'w', now: () => now })
  a.add('done', '挖煤：完成', { pos: [1.5, 60, 2.2] })
  new Journal({ dir, worldId: 'other', now: () => now }).add('done', '蓋房子：完成')
  now += 24 * 3600 * 1000
  a.add('done', '釣魚：完成')
  appendFileSync(path.join(dir, 'journal.jsonl'), '{"at":1,"wor') // a crash in the middle of a line
  const b = new Journal({ dir, worldId: 'w', now: () => now })
  assert.deepEqual(b.recent().map(e => e.text), ['挖煤：完成', '釣魚：完成'])
  assert.deepEqual(b.about('昨天做了什麼').map(e => e.text), ['挖煤：完成'])
  assert.deepEqual(b.about('今天做了什麼').map(e => e.text), ['釣魚：完成'])
  assert.equal(b.line(b.recent()[0]), '昨天 20:00 挖煤：完成（在 1, 60, 2）')
})

test('"what did you do today" is answered from the diary, without made-up numbers', async t => {
  let out = '今天挖了 64 個鑽石'
  const { body, journal, heard, asked } = await setup(t, { speak: () => ({ say: out }) })
  body.chat('Player1', '多慧你昨天做了什麼')
  await heard(/日記裡沒有/)
  journal.add('done', '挖 8 個煤炭：完成')
  body.chat('Player1', '多慧你今天做了什麼')
  await heard(/我記得：.*挖 8 個煤炭/)
  assert.match(asked.at(-1), /相關的日記：.*挖 8 個煤炭/)
  out = '今天挖了 8 個煤炭，手好痠'
  body.chat('Player1', '多慧你今天做了什麼')
  await heard(/手好痠/)
})

test('she looks around by herself, notes changes, and speaks up only when it is worth it', async t => {
  const { body, brain, awareness, asked } = await setup(t, { speak: () => ({ thought: '有點可怕', say: '天要黑了，小心喔' }), cfg: { lookQuietMs: 60000 } })
  const player = hp => ({ id: 1, uuid: 'a', type: 'player', name: 'Player1', dist: 3, hp })
  body.world.mobs = [player(20)]
  await brain.lookAround()
  await brain.ponder()
  assert.equal(body.said.length, 0) // nothing happened: a thought, no words
  assert.equal(brain.thought.text, '有點可怕')
  const calls = asked.length
  await brain.ponder()
  assert.equal(asked.length, calls) // nothing new: the model is not asked again
  body.world.mobs = [player(20), { id: 2, uuid: 'b', type: 'zombie', name: 'Zombie', dist: 9, hp: 20 }]
  await brain.lookAround()
  await brain.ponder()
  assert.match(awareness.happened().join(), /附近出現 1 隻殭屍/)
  assert.match(asked.at(-1), /附近的怪物：殭屍 1 隻/)
  assert.equal(body.said.length, 0) // known, but not worth interrupting for
  body.world.mobs = [player(4)]
  await brain.lookAround()
  await brain.ponder()
  await until(() => body.said.length === 1)
  body.world.mobs = [player(20)]
  await brain.lookAround()
  body.world.mobs = [player(3)]
  await brain.lookAround()
  await brain.ponder()
  await wait(50)
  assert.equal(body.said.length, 1) // too soon after the last time
})

test('the clock comes from the server and is not asked for at every look', async () => {
  let now = 0, asks = 0
  const bridge = { state: async () => ({ inWorld: true, dim: 'overworld', hp: 20, food: 20, day: true, inv: {} }), look: async () => ({ ok: true, entities: [] }) }
  const a = new Awareness({ bridge, now: () => now, serverAsk: async () => (asks++, ['The time is 11400']) })
  await a.look()
  assert.match(a.describe(), /主世界，下午/)
  now += 15000 // 300 ticks
  await a.look()
  assert.equal(asks, 1)
  assert.match(a.happened().join(), /快天黑了/)
})

test('being tired is something to talk about, not an order to eat', async t => {
  const { body, heard, asked } = await setup(t, { speak: () => ({ say: '辛苦了，先坐下來休息吧' }) })
  body.chat('Player1', '多慧今天好累喔')
  await heard(/辛苦了/)
  assert.equal(body.started.length, 0)
  assert.match(asked[0], /今天好累喔/)
})

test('woods by the names players use', () => {
  for (const [w, id] of Object.entries({ 樺木: 'birch_log', 白樺木: 'birch_log', 白樺原木: 'birch_log', 雲杉木: 'spruce_log', 金合歡木: 'acacia_log', 深色橡木: 'dark_oak_log', 樺木板: 'birch_planks', 橡木: 'oak_log' })) assert.deepEqual(findItems(w).map(f => f.item), [id], w)
  assert.equal(resolveItem('birch'), 'birch_log')
  assert.equal(itemLabel('birch_log'), '白樺木原木')
})

test('the front desk may not praise what she cannot see either', async t => {
  const { body, heard } = await setup(t, { speak: () => ({ say: '牆壁顏色很美' }) })
  body.chat('Player1', '多慧你會不會覺得無聊')
  await heard(/嗯嗯/)
  assert.ok(!body.said.some(s => /牆壁/.test(s)))
})

test('"do you remember what I said" is answered from what was said', async t => {
  const { body, heard, asked } = await setup(t, { speak: user => ({ say: /問你：/.test(user) ? '你剛剛說上班很累，辛苦了' : '辛苦啦' }) })
  body.chat('Player1', '多慧我今天上班好累')
  await heard(/辛苦啦|嗯嗯/)
  body.chat('Player1', '多慧你記得我剛剛說我怎麼了嗎')
  await heard(/你剛剛說上班很累/)
  assert.match(asked.at(-1), /「.*我今天上班好累」/)
})

test('advice is asked for as advice, orders stay orders', async t => {
  const { body, heard, asked, brain } = await setup(t, { speak: () => ({ say: '先蓋個圍欄把牛圈起來，之後才有牛排吃' }) })
  brain.mailbox.present = () => false
  for (const s of ['旁邊那兩隻牛要怎麼辦', '你覺得我們接下來該做什麼', '你覺得我家要蓋在哪']) {
    body.said.length = asked.length = 0
    body.chat('Player1', `多慧${s}`)
    await heard(/圍欄/)
    assert.match(asked[0], /問你的意見/, s)
  }
  asked.length = 0
  body.chat('Player1', '多慧你記得鐵錠放在哪嗎')
  await wait(100)
  assert.ok(!asked.some(a => /問你的意見|前面說過的話/.test(a)))
})

test('a warning is said as it was written', async t => {
  const { body, brain, heard, asked } = await setup(t, { speak: () => ({ say: '有點累了呢' }) })
  brain.sayFreely('我受傷還沒好，再打會死，先停下來', 'Player1')
  brain.sayFreely('還缺木棍 2 個', 'Player1')
  await heard(/還缺木棍 2 個/)
  assert.deepEqual(body.said, ['我受傷還沒好，再打會死，先停下來', '還缺木棍 2 個'])
  assert.equal(asked.length, 0)
})

test('things nobody has heard of are not made up', async t => {
  for (const s of ['月光礦在哪裡找', '哪裡找得到月光礦', '彩虹鎬怎麼做', '什麼是星塵錠', '怎麼做彩虹鎬']) assert.ok(unheardOf(s), s)
  for (const s of ['鑽石在哪裡找', '哪裡找得到鑽石礦', '盾牌怎麼做', '村莊在哪裡找', '終界使者是什麼', '你怎麼做到的', '這個怎麼做', '你在哪', '今天好累喔', '礦坑在哪裡']) assert.ok(!unheardOf(s, ['礦坑']), s)
  const { body, brain, heard } = await setup(t, { speak: () => ({ say: '在這裡，-6000, 201, -5990' }) })
  brain.mailbox.present = () => false
  body.chat('Player1', '多慧，月光礦在哪裡找')
  await heard(/「月光礦」我沒聽過/)
  assert.equal(body.said.length, 1)
})

test('a plan is not told as done', () => {
  assert.ok(!keepsFacts('好，我去把倉庫分類好', '倉庫的箱子整齊起來囉'))
  assert.ok(keepsFacts('好，我去弄 5 個火把給你', '5 個火把是吧，等我一下'))
})
