// Chores: tunnels, clearing ground, sorting chests and torches, and what is asked first. Also leaving the End together.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities } from '../orchestrator/capabilities/index.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { Memory } from '../orchestrator/memory.js'
import { Tracer } from '../orchestrator/tracer.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until } from './helpers.js'

async function setup(t, { protocol = 5, locator, owner = 'Player1' } = {}) {
  const body = await new FakeBody({ protocol }).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20], reconnectMs: [10, 50], checkMs: 100 })
  const caps = loadCapabilities('vanilla')
  const llm = { chatJson: async () => ({ data: { route: 'chat', ack: '嗯嗯', calls: [] }, ms: 0 }) }
  const traces = []
  const tracer = new Tracer(null)
  tracer.log = (id, stage, data) => traces.push({ stage, ...data })
  const memory = new Memory({ dir: tempDir(t), botId: 'dahye', worldId: 'w', bodyPack: 'vanilla' })
  const arbiter = new Arbiter({ bridge, baseRetryMs: 10 })
  const mailbox = new L2Mailbox({ token: 'mailbox-token-for-tests', validate: () => ({ ok: true }) })
  const brain = new Brain({ cfg: { wakeNames: ['多慧'], botId: 'dahye', worldId: 'w', owner }, bridge, arbiter, memory, desk: new FrontDesk({ llm, caps: caps.l1 }), mailbox, caps, tracer, locator, retryDelayMs: 5 })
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
  return { body, brain, heard, caps }
}

test('chores in words', () => {
  assert.deepEqual(matchRule('挖一條往東 20 格的隧道'), { rule: 'tunnel', dir: 'east', length: 20 })
  assert.deepEqual(matchRule('往北挖隧道，3 格寬 3 格高'), { rule: 'tunnel', dir: 'north', width: 3, height: 3 })
  assert.deepEqual(matchRule('挖一條二十格長的通道'), { rule: 'tunnel', length: 20 })
  assert.deepEqual(matchRule('把這座土丘剷平'), { rule: 'clear' })
  assert.deepEqual(matchRule('清出一塊 10 格的空地'), { rule: 'clear', size: 10 })
  assert.deepEqual(matchRule('清空 100 64 200 到 110 70 210'), { rule: 'clear', from: [100, 64, 200], to: [110, 70, 210] })
  assert.deepEqual(matchRule('幫我把箱子整理一下'), { rule: 'sort' })
  assert.deepEqual(matchRule('別插火把'), { rule: 'torch', torch: false })
  assert.deepEqual(matchRule('可以插火把了'), { rule: 'torch', torch: true })
  assert.deepEqual(matchRule('外面也插火把'), { rule: 'torch', outside: true })
  for (const s of ['清空箱子', '隧道在哪', '把東西放進箱子', '給我 10 個火把']) assert.ok(!['clear', 'tunnel', 'torch'].includes(matchRule(s)?.rule), s)
  assert.equal(matchRule('給我 10 個火把').rule, 'give')
})

test('a tunnel: the way the player looks, coming over first when far', async t => {
  const { body, heard } = await setup(t)
  body.world.players.Player1 = [10, 64, 0]
  body.chat('Player1', '多慧，挖隧道', { lookBlock: { name: 'stone', pos: [10, 64, -3] } })
  await heard(/^好，往北挖 16 格$/)
  await heard(/隧道挖好了，一共挖掉 32 格，撿到鵝卵石 30 個/)
  assert.deepEqual(body.started.map(a => [a.cmd, a.args.dir ?? a.args.player]), [['come', 'Player1'], ['tunnel', 'north']])
  body.chat('Player1', '多慧，挖隧道', { lookBlock: null })
  await heard(/要往哪邊挖/)
  body.world.unloaded = true
  body.chat('Player1', '多慧，往東挖隧道')
  await heard(/還沒載入/)
})

test('clearing: built blocks are only dug after a yes, every time', async t => {
  const { body, heard } = await setup(t)
  body.world.players.Player1 = [0, 64, 0]
  body.world.built = { cobblestone: 12, glass: 4, chest: 1 }
  body.chat('Player1', '多慧，把這裡清空', { lookBlock: null })
  await heard(/^好，我把這裡 9×9 格、往上 16 格清空$/)
  await heard(/^那裡有人蓋的方塊：鵝卵石 12 個、玻璃 4 個，還有 1 個箱子（3, 64, 4），裡面的東西會掉出來。挖掉就回不來了，確定要挖嗎？$/)
  body.chat('Player1', '不要')
  await heard(/^好，不挖$/)
  assert.deepEqual(body.started.map(a => a.args.confirmed), [undefined])
  assert.deepEqual(body.started[0].args.from, [-4, 64, -4])
  assert.deepEqual(body.started[0].args.to, [4, 79, 4])
  body.said.length = 0
  body.chat('Player1', '多慧，把這裡清空', { lookBlock: null })
  await heard(/確定要挖嗎/)
  body.chat('Player1', '好')
  await heard(/清好了，一共挖掉 32 格/)
  assert.deepEqual(body.started.map(a => a.args.confirmed), [undefined, undefined, true])
})

test('clearing: too big, or blocks that do not give', async t => {
  const { body, heard } = await setup(t)
  body.chat('Player1', '多慧，清空 0 0 0 到 100 10 100')
  await heard(/那塊太大了/)
  body.world.hard = true
  body.chat('Player1', '多慧，清空 0 60 0 到 5 65 5')
  await heard(/有幾格我挖不動：黑曜石（3, 60, 4）/)
})

test('only the owner may agree to digging up what someone built', async t => {
  const { body, heard } = await setup(t, { owner: 'Alex' })
  body.world.players.Player1 = [0, 64, 0]
  body.world.built = { oak_planks: 40 }
  body.chat('Player1', '多慧，把這裡清空', { lookBlock: null })
  await heard(/要挖得 Alex 同意/)
})

test('sorting chests, and what she knew about them is out of date', async t => {
  const { body, heard, brain } = await setup(t)
  body.world.players.Player1 = [0, 64, 0]
  brain.memory.updateChest({ pos: [2, 64, 0], items: { dirt: 5 } })
  body.world.containers = 1
  body.chat('Player1', '多慧，整理箱子')
  await heard(/不到兩個箱子/)
  body.world.containers = 4
  body.chat('Player1', '多慧，整理箱子')
  await heard(/^整理好了，4 個箱子之間搬了 76 個東西$/)
  assert.equal(brain.memory.chestAt([2, 64, 0]).stale, true)
  assert.deepEqual(body.started.at(-1).args.pos, [0, 64, 0])
})

test('torches: switched off and on, and sent again after every hello', async t => {
  const { body, heard, brain } = await setup(t)
  body.chat('Player1', '多慧，別插火把')
  await heard(/不插火把了/)
  assert.equal(body.reflexCfg.autoTorch, false)
  body.chat('Player1', '多慧，外面也插火把')
  await heard(/晚上在外面/)
  assert.equal(body.reflexCfg.torchOutside, true)
  assert.deepEqual(brain.memory.world.torches, { autoTorch: false, torchOutside: true })
  body.reflexCfg = {}
  body.restart()
  await until(() => body.reflexCfg.autoTorch === false && body.reflexCfg.torchOutside === true, 3000)
})

test('an older body hears of no chores', async t => {
  const { body, heard } = await setup(t, { protocol: 4 })
  body.chat('Player1', '多慧，挖一條往東的隧道')
  await heard(/挖隧道我還不會/)
  body.chat('Player1', '多慧，別插火把')
  await heard(/還不會自己插火把/)
  assert.equal(body.started.length, 0)
  assert.equal(body.reflexCfg.autoTorch, undefined)
})

test('out of the End the player went home: she asks before walking after him', async t => {
  const { body, heard } = await setup(t, { locator: async () => ({ pos: [0, 64, 0], dim: 'overworld' }) })
  body.world.players.Player1 = [0, 64, 0]
  body.world.endExit = true
  body.world.dim = 'the_end'
  body.chat('Player1', '多慧，跟著我')
  await heard(/要我出去以後走去找你嗎/)
  body.world.endExit = false
  body.chat('Player1', '不要')
  await heard(/在重生點等你/)
  await until(() => body.started.some(a => a.cmd === 'goto'))
  assert.deepEqual(body.started.filter(a => a.cmd !== 'follow').map(a => [a.cmd, a.args.dim]), [['goto', 'overworld']])
})

test('out of the End on her own far from the player: she asks before walking over', async t => {
  const { body, heard } = await setup(t, { locator: async () => ({ pos: [300, 64, 0], dim: 'overworld' }) })
  body.world.players.Player1 = [300, 64, 0]
  body.world.endExit = true
  body.world.dim = 'overworld'
  body.chat('Player1', '多慧，跟著我')
  await heard(/^我們都出了終界，可是我們的重生點不一樣，我在 0, 64, 0，可能離你很遠。要我走去找你嗎？$/)
  body.world.endExit = false
  body.chat('Player1', '好')
  await heard(/^好，我走去找你$/)
  await until(() => body.started.filter(a => a.cmd === 'follow').length >= 2)
  assert.ok(!body.started.some(a => a.cmd === 'goto'))
  assert.ok(body.started.some(a => a.cmd === 'come'))
})
