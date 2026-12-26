// Getting about: to the Nether and the End (a portal is only built after a yes in the game), by boat and by elytra.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { checkCall, loadCapabilities } from '../orchestrator/capabilities/index.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { Memory } from '../orchestrator/memory.js'
import { Tracer } from '../orchestrator/tracer.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until } from './helpers.js'

async function setup(t, { protocol = 3, locator, owner } = {}) {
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

test('the names of the other worlds', () => {
  assert.deepEqual(matchRule('去地獄'), { rule: 'dim', dim: 'the_nether' })
  assert.deepEqual(matchRule('我們去地域吧'), { rule: 'dim', dim: 'the_nether' })
  assert.deepEqual(matchRule('回主世界'), { rule: 'dim', dim: 'overworld' })
  assert.deepEqual(matchRule('去終界看看'), { rule: 'dim', dim: 'the_end' })
  assert.deepEqual(matchRule('go to the nether'), { rule: 'dim', dim: 'the_nether' })
  assert.equal(matchRule('去地獄門那邊'), null)
  assert.equal(matchRule('地獄好熱'), null)
})

test('a plan may go to another world, but never build a portal', () => {
  const { l2 } = loadCapabilities('vanilla')
  assert.deepEqual(checkCall(l2, { cmd: 'goto', args: { dim: 'nether' } }).call, { cmd: 'goto', args: { dim: 'the_nether' } })
  assert.equal(checkCall(l2, { cmd: 'goto', args: { dim: 'mars' } }).ok, false)
  assert.equal(checkCall(l2, { cmd: 'build_portal', args: { confirmed: true } }).code, 'UNKNOWN_CMD')
})

test('goes through a portal and says so, and knows where she is already', async t => {
  const { body, heard } = await setup(t)
  body.chat('Player1', '多慧，去地獄')
  await heard(/^好，我去地獄$/)
  await heard(/^到地獄了$/)
  assert.deepEqual(body.started.map(a => [a.cmd, a.args.dim]), [['goto', 'the_nether']])
  body.chat('Player1', '多慧，去地獄')
  await heard(/^我已經在地獄了$/)
  assert.equal(body.started.length, 1)
})

test('an older body cannot, and she says so instead of walking off in the wrong world', async t => {
  const { body, heard } = await setup(t, { protocol: 2 })
  body.chat('Player1', '多慧，去終界')
  await heard(/還不會自己走傳送門/)
  assert.equal(body.started.length, 0)
})

test('no portal: asks every time before building one, takes no for an answer, and builds after a yes', async t => {
  const { body, heard } = await setup(t)
  body.world.noPortal = { need: 'nether_portal', obsidian: 14, canBuild: true }
  body.chat('Player1', '多慧，去地獄')
  await heard(/附近找不到去地獄的地獄門。我身上的材料夠，可以在我面前（0, 64, 0）蓋一座地獄門嗎/)
  body.chat('Player1', '不要')
  await heard(/好，不蓋/)
  assert.ok(!body.started.some(a => a.cmd === 'build_portal'))
  body.said.length = 0
  body.chat('Player1', '多慧，去地獄')
  await heard(/蓋一座地獄門嗎/)
  body.chat('Player1', '好')
  await heard(/^好，我在這裡蓋$/)
  await heard(/^到地獄了$/)
  assert.deepEqual(body.started.map(a => a.cmd), ['goto', 'goto', 'build_portal', 'goto'])
  assert.equal(body.started.find(a => a.cmd === 'build_portal').args.confirmed, true)
  assert.equal(body.world.dim, 'the_nether')
})

test('no portal and too little obsidian, or in the End before the dragon is dead', async t => {
  const { body, heard } = await setup(t)
  body.world.noPortal = { need: 'nether_portal', obsidian: 3, canBuild: false }
  body.chat('Player1', '多慧，去地獄')
  await heard(/10 塊黑曜石、4 塊做角的方塊和打火石，現在黑曜石有 3 塊/)
  body.world.dim = 'the_end'
  body.world.noPortal = { need: 'end_portal' }
  body.chat('Player1', '多慧，回主世界')
  await heard(/要先打倒終界龍/)
  assert.ok(!body.started.some(a => a.cmd === 'build_portal'))
})

test('only the owner may agree to a portal', async t => {
  const { body, heard } = await setup(t, { owner: 'Alex' })
  body.world.noPortal = { need: 'nether_portal', obsidian: 14, canBuild: true }
  body.chat('Player1', '多慧，去地獄')
  await heard(/要蓋門得 Alex 同意/)
})

test('"come" when the player is in another world: through the portal, then to him', async t => {
  const far = [300, 70, 40]
  const { body, heard } = await setup(t, { locator: async () => ({ pos: far, dim: 'the_nether' }) })
  body.world.sight = 30
  body.world.players.Player1 = far
  body.chat('Player1', '多慧過來', null)
  await heard(/你在地獄，我過去找你/)
  await until(() => body.started.some(a => a.cmd === 'come') && !body.current)
  assert.deepEqual(body.started.map(a => [a.cmd, a.args.dim ?? null]), [['goto', 'the_nether'], ['come', null]])
  assert.equal(body.world.dim, 'the_nether')
})

test('flying and boats in words', () => {
  assert.deepEqual(matchRule('飛過來'), { rule: 'fly_to_me' })
  assert.deepEqual(matchRule('用鞘翅飛過來'), { rule: 'fly_to_me' })
  assert.deepEqual(matchRule('用鞘翅飛到 100 70 200'), { rule: 'coords', nums: [100, 70, 200], toMe: false, fly: true })
  assert.deepEqual(matchRule('飛到 100 200'), { rule: 'coords', nums: [100, 200], toMe: false, fly: true })
  assert.deepEqual(matchRule('飛去礦坑', { waypoints: ['礦坑'] }), { rule: 'go', name: '礦坑', fly: true })
  assert.deepEqual(matchRule('去礦坑，不要坐船', { waypoints: ['礦坑'] }), { rule: 'go', name: '礦坑', boat: false })
  assert.deepEqual(matchRule('過來，不要坐船'), { rule: 'come', boat: false })
  assert.deepEqual(matchRule('不要坐船'), { rule: 'boat', ok: false })
  assert.deepEqual(matchRule('可以坐船了'), { rule: 'boat', ok: true })
})

test('flies to the player and lands beside him, and says what she lacks', async t => {
  const { body, heard } = await setup(t, { protocol: 4 })
  body.chat('Player1', '多慧，飛過來')
  await heard(/還缺鞘翅 1 個、煙火 2 個/)
  body.world.inv = { elytra: 1, firework_rocket: 5 }
  body.world.roofed = true
  body.chat('Player1', '多慧，用鞘翅飛到 100 70 200')
  await heard(/頭上有東西擋著/)
  body.world.roofed = false
  body.said.length = 0
  body.started.length = 0
  body.chat('Player1', '多慧，飛過來')
  await heard(/^好，我飛過去$/)
  await until(() => body.started.some(a => a.cmd === 'come') && !body.current)
  assert.deepEqual(body.started.map(a => [a.cmd, a.args.pos ?? a.args.player]), [['fly', [5, 64, 5]], ['come', 'Player1']])
})

test('far away with wings she flies by herself, and walks when that fails', async t => {
  const far = [600, 70, 0]
  let body
  const s = await setup(t, { protocol: 4, locator: async () => ({ pos: far, dim: 'overworld' }) })
  body = s.body
  body.world.sight = 60
  body.world.players.Player1 = far
  body.world.inv = { elytra: 1, firework_rocket: 5 }
  body.chat('Player1', '多慧過來', null)
  await s.heard(/有點遠，我用鞘翅飛過去/)
  await until(() => body.started.some(a => a.cmd === 'come') && !body.current)
  assert.deepEqual(body.started.map(a => a.cmd), ['fly', 'come'])
  body.world.pos = [0, 64, 0]
  body.world.roofed = true
  body.started.length = 0
  body.chat('Player1', '多慧過來', null)
  await until(() => body.started.some(a => a.cmd === 'come') && !body.current)
  assert.deepEqual(body.started.map(a => a.cmd), ['fly', 'goto', 'come'])
})

test('"no boat" holds for every walk after, and an older body never hears of boats or wings', async t => {
  const { body, heard, brain } = await setup(t, { protocol: 4 })
  body.chat('Player1', '多慧，不要坐船')
  await heard(/不坐船/)
  body.chat('Player1', '多慧，去 100 70 200')
  await until(() => body.started.length === 1 && !body.current)
  assert.equal(body.started[0].args.boat, false)
  body.chat('Player1', '多慧，可以坐船了')
  await heard(/會坐船/)
  assert.equal(brain.memory.world.noBoat, false)
  const old = await setup(t, { protocol: 3 })
  old.brain.memory.world.noBoat = true
  old.body.chat('Player1', '多慧，去 100 70 200')
  await until(() => old.body.started.length === 1 && !old.body.current)
  assert.equal(old.body.started[0].args.boat, undefined)
  old.body.chat('Player1', '多慧，飛過來')
  await old.heard(/還不會用鞘翅飛/)
})