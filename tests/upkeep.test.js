// Looking after her things: a tool that is about to break.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities } from '../orchestrator/capabilities/index.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { Memory } from '../orchestrator/memory.js'
import { Tracer } from '../orchestrator/tracer.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until } from './helpers.js'
async function setup(t, { protocol = 4, locator, owner = 'Player1' } = {}) {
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

const low = (body, item, left) => body.publish('system', { event: 'tool_low', item, left })

test('a tool about to break: offers a new one when the bag has what it takes, and makes it after a yes', async t => {
  const { body, heard } = await setup(t)
  body.world.inv = { iron_pickaxe: 1, iron_ingot: 3, stick: 2, crafting_table: 1 }
  low(body, 'iron_pickaxe', 25)
  await heard(/^我的鐵鎬快壞了，只剩 25 次，材料夠，要我現在做一個新的嗎？$/)
  body.chat('Player1', '好')
  await heard(/我做一個新的/)
  await until(() => body.world.inv.iron_pickaxe === 2 && !body.current)
  assert.equal(body.world.inv.iron_ingot ?? 0, 0)
})

test('a tool about to break: a no is a no, and what is missing is named', async t => {
  const { body, heard } = await setup(t)
  body.world.inv = { iron_sword: 1, iron_ingot: 2, stick: 1 }
  low(body, 'iron_sword', 20)
  await heard(/要我現在做一個新的嗎/)
  body.chat('Player1', '不要')
  await heard(/先用著/)
  assert.equal(body.started.length, 0)
  body.world.inv = { diamond_pickaxe: 1, diamond: 1 }
  low(body, 'diamond_pickaxe', 100)
  await heard(/^我的鑽石鎬快壞了，只剩 100 次，要做新的還缺鑽石 2 個$/)
})

test('a tool about to break: a spare, or one she cannot make', async t => {
  const { body, heard } = await setup(t)
  body.world.inv = { iron_axe: 2 }
  low(body, 'iron_axe', 15)
  await heard(/鐵斧快壞了.*還有一個新的/)
  body.world.inv = {}
  body.world.armor = ['elytra']
  low(body, 'elytra', 40)
  await heard(/鞘翅快壞了.*做不出來/)
  assert.equal(body.started.length, 0)
})