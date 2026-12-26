// Animals, fishing, standing guard, picking up what a player dropped, looking for structures, and replanting trees.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities, checkCall } from '../orchestrator/capabilities/index.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { splitReplant } from '../orchestrator/life.js'
import { Memory } from '../orchestrator/memory.js'
import { Tracer } from '../orchestrator/tracer.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until } from './helpers.js'

async function setup(t, { protocol = 6, serverAsk = null, llm } = {}) {
  const body = await new FakeBody({ protocol }).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20], reconnectMs: [10, 50], checkMs: 100 })
  const caps = loadCapabilities('vanilla')
  llm ??= { chatJson: async () => ({ data: { route: 'chat', ack: '嗯嗯', calls: [] }, ms: 0 }) }
  const traces = []
  const tracer = new Tracer(null)
  tracer.log = (id, stage, data) => traces.push({ stage, ...data })
  const memory = new Memory({ dir: tempDir(t), botId: 'dahye', worldId: 'w', bodyPack: 'vanilla' })
  const arbiter = new Arbiter({ bridge, baseRetryMs: 10 })
  const mailbox = new L2Mailbox({ token: 'mailbox-token-for-tests', validate: () => ({ ok: true }) })
  const brain = new Brain({ cfg: { wakeNames: ['多慧'], botId: 'dahye', worldId: 'w', owner: 'Player1' }, bridge, arbiter, memory, desk: new FrontDesk({ llm, caps: caps.l1 }), mailbox, caps, tracer, serverAsk, retryDelayMs: 5 })
  t.after(async () => {
    memory.flush()
    bridge.stop()
    await mailbox.close()
    await body.close()
    assert.deepEqual(traces.filter(x => x.stage === 'bug').map(x => x.error), [])
  })
  bridge.start()
  await until(() => !arbiter.offline && bridge.protocol === protocol)
  const heard = re => until(() => body.said.find(s => re.test(s)), 3000, `someone to say ${re}; said: ${body.said.join(' | ')}`)
  return { body, brain, heard, memory, caps }
}

test('animals, fishing, guard, pickup and structures in words', () => {
  assert.deepEqual(matchRule('餵兩對牛'), { rule: 'breed', animal: 'cow', pairs: 2 })
  assert.deepEqual(matchRule('讓雞生小雞'), { rule: 'breed', animal: 'chicken' })
  assert.deepEqual(matchRule('餵 6 隻羊'), { rule: 'breed', animal: 'sheep', pairs: 3 })
  assert.deepEqual(matchRule('餵羊駝'), { rule: 'breed', animal: 'llama' })
  assert.deepEqual(matchRule('幫我剪 5 隻羊'), { rule: 'shear', count: 5 })
  assert.deepEqual(matchRule('剪羊毛'), { rule: 'shear' })
  assert.deepEqual(matchRule('擠 3 桶牛奶'), { rule: 'milk', count: 3 })
  assert.deepEqual(matchRule('去擠山羊奶'), { rule: 'milk', animal: 'goat' })
  assert.deepEqual(matchRule('釣 5 條魚'), { rule: 'fish', count: 5 })
  assert.deepEqual(matchRule('去釣魚'), { rule: 'fish' })
  assert.deepEqual(matchRule('在這裡站崗'), { rule: 'stand_guard' })
  assert.deepEqual(matchRule('守著這裡 5 分鐘'), { rule: 'stand_guard', sec: 300 })
  assert.deepEqual(matchRule('去撿我的東西'), { rule: 'pickup', mine: true })
  assert.deepEqual(matchRule('把地上的東西撿起來'), { rule: 'pickup', here: true })
  assert.deepEqual(matchRule('找一個村莊'), { rule: 'explore', find: 'village' })
  assert.deepEqual(matchRule('幫我找地獄要塞'), { rule: 'explore', find: 'fortress' })
  assert.deepEqual(matchRule('去找要塞'), { rule: 'explore', find: 'stronghold' })
  assert.deepEqual(matchRule('再找一個礦坑'), { rule: 'explore', find: 'mineshaft', again: true })
  for (const s of ['給我一根釣竿', '釣竿在哪', '附近有村莊嗎', '打那隻羊', '保護我', '去礦坑', '剪刀給我', '我餓了'])
    assert.ok(!['breed', 'shear', 'milk', 'fish', 'stand_guard', 'pickup', 'explore'].includes(matchRule(s)?.rule), s)
  assert.deepEqual(splitReplant('砍樹別種回去'), { ok: false, rest: '' })
  assert.deepEqual(splitReplant('去砍 20 個原木，不要種回去'), { ok: false, rest: '去砍 20 個原木' })
  assert.deepEqual(splitReplant('砍樹要種回去喔'), { ok: true, rest: '' })
  assert.equal(splitReplant('種回去要多久'), null)
})

test('plans may use them, and are checked', ({ }) => {
  const { l2 } = loadCapabilities('vanilla')
  assert.equal(checkCall(l2, { cmd: 'explore', args: { find: 'village', exclude: [[1, 64, 2]] } }).ok, true)
  assert.equal(checkCall(l2, { cmd: 'explore', args: { find: 'castle' } }).code, 'BAD_ARGS')
  assert.equal(checkCall(l2, { cmd: 'breed', args: { animal: 'cow', range: 2 } }).code, 'BAD_ARGS')
  assert.deepEqual(checkCall(l2, { cmd: 'pickup', args: { pos: [1, 2, 3] } }, { speaker: 'Player1' }).call.args, { pos: [1, 2, 3] })
})

test('breeding, with the food from a chest she knows', async t => {
  const { body, heard, memory } = await setup(t)
  body.world.animals = { cow: 4 }
  body.world.inv.wheat = 4
  body.chat('Player1', '多慧，餵兩對牛')
  await heard(/^好，我去餵 4 隻牛，讓牠們生小牛$/)
  await heard(/^餵好了，餵了 4 隻牛，生了 2 隻小牛$/)
  delete body.world.inv.wheat
  body.addChest([2, 64, 0], { wheat: 10 })
  memory.updateChest({ pos: [2, 64, 0], items: { wheat: 10 } })
  body.chat('Player1', '多慧，餵牛')
  await heard(/先去箱子拿小麥/)
  await heard(/^餵好了，餵了 2 隻牛/)
  body.world.animals = { pig: 1 }
  body.chat('Player1', '多慧，餵豬')
  await heard(/成年的豬不到兩隻/)
  body.world.animals = { pig: 2 }
  body.chat('Player1', '多慧，幫豬配種')
  await heard(/我身上沒有豬吃的東西，要胡蘿蔔或馬鈴薯$/)
})

test('shearing makes shears first, milking makes buckets first', async t => {
  const { body, heard } = await setup(t)
  body.world.wool = 3
  body.world.inv.iron_ingot = 8
  body.chat('Player1', '多慧，剪羊毛')
  await heard(/^好，我去剪附近的羊毛$/)
  await heard(/我沒有剪刀，先做一把/)
  await heard(/^剪好了，剪了 3 隻羊，撿到羊毛 6 個$/)
  body.chat('Player1', '多慧，剪羊毛')
  await heard(/附近沒有可以剪毛的羊/)
  body.world.animals = { cow: 1 }
  body.chat('Player1', '多慧，擠 2 桶牛奶')
  await heard(/^好，我去擠 2 桶牛奶$/)
  await heard(/空桶不夠/)
  await heard(/^擠好了，裝了 2 桶奶$/)
  assert.equal(body.world.inv.milk_bucket, 2)
})

test('fishing, and when there is no water', async t => {
  const { body, heard } = await setup(t)
  body.world.inv.fishing_rod = 1
  body.chat('Player1', '多慧，去釣魚')
  await heard(/找不到夠大的水/)
  body.world.water = 'shore'
  body.chat('Player1', '多慧，去釣魚')
  await heard(/浮標一直落不進水裡/)
  body.world.water = true
  body.chat('Player1', '多慧，釣 3 條魚')
  await heard(/^好，我去釣魚，釣到 3 樣就停$/)
  await heard(/^釣好了，釣到生鱈魚 3 個，一共拋了 4 次竿$/)
})

test('standing guard where the player stands, until told to stop', async t => {
  const { body, heard } = await setup(t)
  body.world.players.Player1 = [10, 64, 10]
  body.chat('Player1', '多慧，在這裡站崗')
  await heard(/^好，我在這裡站崗，12 格內的怪物我來打。要我走就說「停」$/)
  await until(() => body.current?.cmd === 'stand_guard')
  assert.deepEqual(body.current.args.pos, [10, 64, 10])
  body.chat('Player1', '多慧，停')
  await heard(/停下來了/)
  await until(() => !body.current)
  body.chat('Player1', '多慧，守著這裡 1 分鐘')
  await heard(/站崗 1 分鐘/)
  await heard(/^站崗結束了，打倒了 2 隻怪物$/)
})

test('a player dies: she offers to pick the things up, unless the server keeps them', async t => {
  let keep = 'false'
  const asked = []
  const { body, heard } = await setup(t, { serverAsk: async cmds => { asked.push(...cmds); return cmds.map(c => (/gamerule/.test(c) ? `Gamerule keepInventory is currently set to: ${keep}` : 'Player1 has the following entity data: {dimension: "minecraft:overworld", pos: [I; 30, 64, 40]}')) } })
  body.playerDeath('Player1', [20, 64, 20])
  await heard(/^你死掉了，東西掉在 20, 64, 20 附近。要我去幫你撿回來嗎？/)
  body.chat('Player1', '好')
  await heard(/^撿好了，撿到鐵錠 12 個、鑽石劍 1 個$/)
  assert.deepEqual(body.started.at(-1).args, { pos: [20, 64, 20], range: 8 })
  // one she did not see: the server remembers where
  body.world.ground = { pos: [30, 64, 40], items: { dirt: 3 } }
  body.chat('Player2', '多慧，去撿我的東西')
  await heard(/^好，我去 30, 64, 40 撿你的東西$/)
  await heard(/撿到泥土 3 個/)
  assert.ok(asked.includes('data get entity Player2 LastDeathLocation'))
  body.chat('Player2', '多慧，去撿我的東西')
  await heard(/那裡地上沒有東西了/)
})

test('with keepInventory on, nothing is offered and nothing is fetched', async t => {
  const { body, heard } = await setup(t, { serverAsk: async cmds => cmds.map(() => 'Gamerule keepInventory is currently set to: true') })
  body.playerDeath('Player1', [20, 64, 20])
  body.chat('Player1', '多慧，去撿我的東西')
  await heard(/^伺服器開著死亡不掉落，你的東西應該都還在你身上$/)
  assert.ok(!body.said.some(s => /要我去幫你撿/.test(s)))
  assert.ok(!body.started.some(a => a.cmd === 'pickup'))
})

test('looking for a village, remembering it, and looking for another one', async t => {
  const { body, heard, memory } = await setup(t)
  body.world.structures = [{ find: 'village', pos: [200, 64, 0] }, { find: 'village', pos: [600, 64, 0] }]
  body.chat('Player1', '多慧，找一個村莊')
  await heard(/^好，我去找村莊，最遠找到 256 格外$/)
  await heard(/^找到村莊了，在 200, 64, 0，離出發的地方 180 格$/)
  assert.deepEqual(memory.world.found.map(f => f.pos), [[200, 64, 0]])
  body.chat('Player1', '多慧，找村莊')
  await heard(/^我記得 200, 64, 0 有一個村莊。要找別的就說「再找一個村莊」$/)
  body.chat('Player1', '多慧，再找一個村莊')
  await heard(/^好，我去找另一個村莊/)
  await heard(/在 600, 64, 0/)
  assert.deepEqual(body.started.at(-1).args.exclude, [[200, 64, 0]])
  body.chat('Player1', '多慧，再找一個村莊')
  await heard(/都沒看到村莊/)
  body.chat('Player1', '多慧，找地獄要塞')
  await heard(/^地獄要塞在地獄，要先去地獄/)
})

test('trees are replanted unless the player says not to', async t => {
  const llm = { chatJson: async () => ({ data: { route: 'direct', ack: '好', calls: [{ cmd: 'gather', args: { item: 'oak_log', count: 2 } }] }, ms: 0 }) }
  const { body, heard, memory } = await setup(t, { llm })
  body.chat('Player1', '多慧，砍兩個原木')
  await heard(/補種了 1 棵樹苗/)
  body.said.length = 0
  body.chat('Player1', '多慧，砍兩個原木，別種回去')
  await heard(/不種樹苗回去/)
  await heard(/採到 2 個$/)
  assert.equal(memory.world.noReplant, true)
  assert.equal(body.started.at(-1).args.replant, false)
})

test('an older body hears of none of it', async t => {
  const { body, heard } = await setup(t, { protocol: 5 })
  body.chat('Player1', '多慧，餵牛')
  await heard(/餵動物生小動物我還不會/)
  body.chat('Player1', '多慧，找一個村莊')
  await heard(/找地方我還不會/)
  body.playerDeath('Player1', [1, 64, 1])
  body.chat('Player1', '多慧，砍兩個原木')
  await until(() => body.started.some(a => a.cmd === 'gather') || body.said.length > 3, 3000).catch(() => null)
  assert.ok(!body.started.some(a => ['breed', 'explore', 'pickup'].includes(a.cmd) || a.args.replant !== undefined))
})
