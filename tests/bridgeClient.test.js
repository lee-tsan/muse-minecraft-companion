import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { FakeBody } from './fakeBody.js'
import { until } from './helpers.js'

async function setup(t, opts = {}) {
  const body = await new FakeBody(opts).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20, 40], reconnectMs: [10, 50], checkMs: 100, timeoutMs: 500 })
  const events = []
  bridge.on('event', e => events.push(e))
  t.after(async () => {
    bridge.stop()
    await body.close()
  })
  bridge.start()
  await until(() => bridge.connected)
  return { body, bridge, events }
}

test('runs an action and returns its verified result', async t => {
  const { body, bridge } = await setup(t)
  const r = await bridge.run('gather', { blocks: ['oak_log'], count: 3, item: 'oak_log' })
  assert.equal(r.ok, true)
  assert.deepEqual(r.delta.inv, { oak_log: 3 })
  assert.equal(body.world.inv.oak_log, 3)
})

test('resends after a lost answer without doing the work twice', async t => {
  const { body, bridge } = await setup(t)
  body.loseAnswers = 2
  const r = await bridge.run('gather', { blocks: ['oak_log'], count: 4, item: 'oak_log' })
  assert.equal(r.ok, true)
  assert.equal(body.started.length, 1)
  assert.equal(body.world.inv.oak_log, 4)
  const ids = body.requests.filter(q => q.path === '/actions').map(q => q.body.actionId)
  assert.equal(ids.length, 3)
  assert.equal(new Set(ids).size, 1)
})

test('a say whose answer got lost is heard once', async t => {
  const { body, bridge } = await setup(t)
  body.loseAnswers = 1
  assert.equal(await bridge.say('好，我過去'), true)
  assert.deepEqual(body.said, ['好，我過去'])
})

test('say never sends commands, line breaks or more than 256 characters', async t => {
  const { body, bridge } = await setup(t)
  await bridge.say('/op someone\n#stop')
  await bridge.say('長'.repeat(450))
  assert.equal(body.said[0], 'op someone #stop')
  assert.equal(body.said.slice(1).join(''), '長'.repeat(450))
  assert.ok(body.said.every(s => s.length <= 256))
})

test('picks up events missed while the stream was cut, each one once', async t => {
  const { body, bridge, events } = await setup(t)
  body.chat('Player1', '一')
  await until(() => events.some(e => e.type === 'chat'))
  body.cutStreams()
  body.chat('Player1', '二')
  body.chat('Player1', '三')
  await until(() => events.filter(e => e.type === 'chat').length === 3)
  assert.deepEqual(events.filter(e => e.type === 'chat').map(e => e.data.text), ['一', '二', '三'])
  assert.equal(bridge.connected, true)
})

test('an action that finished while the stream was cut still settles', async t => {
  const { body, bridge } = await setup(t, { stepMs: 2 })
  const p = bridge.run('gather', { blocks: ['sand'], count: 5, item: 'sand' })
  await until(() => body.started.length)
  body.cutStreams()
  assert.equal((await p).ok, true)
})

test('an action forgotten by a restarted game fails instead of hanging', async t => {
  const { body, bridge } = await setup(t)
  const p = bridge.run('follow', { player: 'Player1' })
  await until(() => body.current)
  body.restart()
  const r = await p
  assert.equal(r.ok, false)
  assert.equal(r.err.code, 'CMD_TIMEOUT')
})

test('a cancel sent before the body confirmed the action still stops it', async t => {
  const { body, bridge } = await setup(t)
  let id
  const p = bridge.run('follow', { player: 'Player1' }, { onStart: i => { id = i } })
  await bridge.cancel(id)
  assert.equal((await p).err.code, 'CANCELLED')
  assert.equal(body.current, null)
})

test('"done" without proof counts as a failure', async t => {
  const { body, bridge } = await setup(t)
  const p = bridge.run('follow', { player: 'Player1' })
  await until(() => body.current)
  const { actionId } = body.current
  body.publish('action_done', { actionId, cmd: 'follow', sec: 1, verified: false, evidence: {}, delta: {} })
  assert.equal((await p).err.code, 'VERIFY_MISMATCH')
})

test('a body that is gone gives a clear error', async t => {
  const { body, bridge } = await setup(t)
  bridge.stop()
  await body.close()
  const gone = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [5], timeoutMs: 200 })
  assert.equal((await gone.run('goto', { pos: [1, 2, 3] })).err.code, 'BODY_OFFLINE')
  body.close = async () => {}
})

test('a wrong token is refused', async t => {
  const { body } = await setup(t)
  const wrong = new BridgeClient({ host: '127.0.0.1', port: body.port, token: 'x', retryDelaysMs: [5] })
  assert.match((await wrong.run('goto', { pos: [1, 2, 3] })).err.msg, /BRIDGE_TOKEN/)
})
