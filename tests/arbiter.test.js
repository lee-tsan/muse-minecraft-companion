import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arbiter, PRIORITY } from '../orchestrator/arbiter.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { FakeBody } from './fakeBody.js'
import { until, wait } from './helpers.js'

async function setup(t, opts = {}) {
  const body = await new FakeBody(opts).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20], reconnectMs: [10, 50], checkMs: 100 })
  const bugs = []
  const arbiter = new Arbiter({ bridge, baseRetryMs: 10, dangerHoldMs: 300, trace: (stage, d) => stage === 'arbiter_bug' && bugs.push(d) })
  bridge.on('event', e => e.type === 'danger' && arbiter.danger(e.data))
  const ended = [], asked = []
  arbiter.on('end', (task, o) => ended.push([task.title, o.status]))
  arbiter.on('ask_resume', task => asked.push(task.title))
  t.after(async () => {
    bridge.stop()
    await body.close()
    assert.deepEqual(bugs, [])
  })
  bridge.start()
  await until(() => bridge.connected)
  arbiter.ready()
  return { body, bridge, arbiter, ended, asked }
}

const gather = (title, item, count, kind = 'calls') => ({ title, kind, run: ctx => ctx.act('gather', { blocks: [item], item, count }) })

test('a new order preempts, the old one is kept and asked about once', async t => {
  const { body, arbiter, ended, asked } = await setup(t)
  arbiter.submit(gather('木頭', 'oak_log', 500, 'plan'))
  await until(() => body.world.inv.oak_log > 2)
  arbiter.submit(gather('沙子', 'sand', 3))
  await until(() => ended.length === 2)
  assert.deepEqual(ended, [['木頭', 'suspended'], ['沙子', 'done']])
  await until(() => asked.length)
  arbiter.submit(gather('泥土', 'dirt', 1))
  await until(() => ended.length === 3)
  await wait(20)
  assert.deepEqual(asked, ['木頭'])
  assert.equal(arbiter.resume().title, '木頭')
  await until(() => body.current?.cmd === 'gather')
})

test('without preempt the new order waits in line', async t => {
  const { arbiter, ended } = await setup(t)
  arbiter.submit(gather('一', 'sand', 5))
  arbiter.submit(gather('二', 'dirt', 1), { preempt: false })
  arbiter.submit(gather('三', 'gravel', 1), { preempt: false })
  await until(() => ended.length === 3)
  assert.deepEqual(ended.map(e => e[0]), ['一', '二', '三'])
})

test('the line has a limit', async t => {
  const { arbiter } = await setup(t)
  arbiter.submit(gather('忙', 'sand', 500))
  for (let i = 0; i < 5; i++) assert.equal(arbiter.submit(gather(`${i}`, 'dirt', 1), { preempt: false }), true)
  assert.equal(arbiter.submit(gather('太多', 'dirt', 1), { preempt: false }), false)
})

test('cancel clears everything, stop keeps the task for later', async t => {
  const { body, arbiter, ended } = await setup(t)
  arbiter.submit(gather('木頭', 'oak_log', 500))
  arbiter.submit(gather('排隊', 'dirt', 1), { preempt: false })
  await until(() => body.current)
  arbiter.cancelAll()
  await until(() => ended.length)
  assert.deepEqual(ended, [['木頭', 'cancelled']])
  assert.equal(arbiter.suspended, null)
  assert.equal(body.current, null)

  arbiter.submit(gather('沙子', 'sand', 500))
  await until(() => body.current)
  arbiter.halt()
  await until(() => arbiter.suspended)
  assert.equal(arbiter.suspended.title, '沙子')
  await wait(20)
  assert.equal(body.current, null)
})

test('a cancel right after a stop wins', async t => {
  const { body, arbiter, ended } = await setup(t)
  arbiter.submit(gather('木頭', 'oak_log', 500))
  await until(() => body.current)
  arbiter.halt()
  arbiter.cancelAll()
  await until(() => ended.length)
  assert.equal(ended[0][1], 'cancelled')
  assert.equal(arbiter.suspended, null)
})

test('a reflex pauses the task and it goes on afterwards by itself', async t => {
  const { body, arbiter, ended } = await setup(t)
  arbiter.submit(gather('木頭', 'oak_log', 10))
  await until(() => body.world.inv.oak_log > 2)
  body.danger('creeper', 'start')
  await until(() => arbiter.inDanger)
  assert.equal(arbiter.current.status, 'paused')
  assert.equal(arbiter.priority, PRIORITY.COMBAT_FLEE)
  const during = body.world.inv.oak_log
  await wait(50)
  assert.equal(body.world.inv.oak_log, during)
  body.danger('creeper', 'end')
  await until(() => ended.length)
  assert.deepEqual(ended, [['木頭', 'done']])
  assert.equal(body.started.length, 1)
})

test('no new action starts during a danger, until the last one is over', async t => {
  const { body, arbiter, ended } = await setup(t)
  body.danger('water', 'start')
  body.danger('hostile', 'start')
  await until(() => arbiter.priority === PRIORITY.SURVIVAL_RESCUE)
  arbiter.submit(gather('木頭', 'oak_log', 1))
  body.danger('water', 'end')
  await until(() => arbiter.priority === PRIORITY.COMBAT_FLEE)
  await wait(30)
  assert.equal(body.started.length, 0)
  body.danger('hostile', 'end')
  await until(() => ended.length)
  assert.equal(body.started.length, 1)
})

test('a lost "danger over" event does not block her forever', async t => {
  const { body, arbiter, ended } = await setup(t)
  body.danger('lava', 'start')
  await until(() => arbiter.inDanger)
  arbiter.submit(gather('木頭', 'oak_log', 1))
  await until(() => ended.length)
  assert.equal(ended[0][1], 'done')
})

test('follows again after an errand, and not after a stop', async t => {
  const { body, arbiter, ended } = await setup(t)
  arbiter.setBase('Player1')
  await until(() => body.current?.cmd === 'follow')
  arbiter.submit(gather('木頭', 'oak_log', 2))
  await until(() => ended.length)
  await until(() => body.current?.cmd === 'follow')
  assert.deepEqual(body.started.map(a => a.cmd), ['follow', 'gather', 'follow'])
  arbiter.halt()
  await until(() => !body.current)
  await wait(30)
  assert.equal(body.current, null)
})

test('switching whom to follow ends with exactly the new one', async t => {
  const { body, arbiter } = await setup(t)
  body.world.players.Player2 = [9, 64, 9]
  arbiter.setBase('Player1')
  await until(() => body.current?.cmd === 'follow')
  arbiter.setBase('Player2')
  await until(() => body.current?.args.player === 'Player2')
  arbiter.submit(gather('木頭', 'oak_log', 1))
  await until(() => body.started.length === 4)
  assert.equal(body.started.at(-1).args.player, 'Player2')
})

test('losing sight of the player ends following with a reason', async t => {
  const { body, arbiter } = await setup(t)
  const lost = []
  arbiter.on('base_lost', (player, err) => lost.push([player, err.code]))
  arbiter.setBase('Player1')
  await until(() => body.current)
  delete body.world.players.Player1
  await until(() => lost.length)
  assert.deepEqual(lost, [['Player1', 'PLAYER_OUT_OF_RANGE']])
  assert.equal(arbiter.base, null)
})

test('death clears everything, a disconnect keeps one task to ask about', async t => {
  const { body, arbiter, ended, asked } = await setup(t)
  arbiter.submit(gather('木頭', 'oak_log', 500))
  await until(() => body.current)
  arbiter.recover('death')
  await until(() => ended.length)
  assert.equal(arbiter.suspended, null)
  assert.equal(arbiter.priority, PRIORITY.SYSTEM_RECOVERY)

  arbiter.ready()
  arbiter.submit(gather('沙子', 'sand', 500))
  await until(() => body.current)
  arbiter.recover('left')
  await until(() => ended.length === 2)
  assert.equal(asked.length, 0)
  arbiter.ready()
  await until(() => asked.length)
  assert.deepEqual(asked, ['沙子'])
})

test('takes over from an action that an earlier brain left running', async t => {
  const { body, bridge, arbiter, ended } = await setup(t)
  bridge.run('follow', { player: 'Player1' })
  await until(() => body.current)
  arbiter.submit(gather('木頭', 'oak_log', 1))
  await until(() => ended.length)
  assert.deepEqual(ended, [['木頭', 'done']])
})

test('a step time budget does not cut off a walk, which may need minutes to dig out', async t => {
  const { SkillContext } = await import('../orchestrator/skills/index.js')
  const { arbiter } = await setup(t, { stepMs: 100 })
  let done
  arbiter.submit({ title: '走', kind: 'calls', run: async ctx => {
    const c = new SkillContext(ctx, { memory: null, budget: ctx.budget(0.2) })
    done = await c.act('goto', { pos: [9, 64, 9], range: 1 }).then(() => 'arrived', e => e.err?.code)
  } })
  await until(() => done, 3000)
  assert.equal(done, 'arrived')
})

test('a time budget stops an action that takes too long', async t => {
  const { body, arbiter } = await setup(t)
  let error
  arbiter.submit({ title: '慢', kind: 'calls', run: async ctx => {
    await ctx.act('gather', { blocks: ['sand'], item: 'sand', count: 500 }, { budget: ctx.budget(0.2) }).catch(e => { error = e })
  } })
  await until(() => error)
  assert.equal(error.err.code, 'CMD_TIMEOUT')
  assert.ok(error.delta.inv.sand > 0)
  assert.equal(body.current, null)
})

test('an action is ended when its own watch says so, and an unsure watch does not stop it', async t => {
  const { body, arbiter } = await setup(t)
  const run = stopWhen => new Promise(resolve => arbiter.submit({
    title: '木頭', kind: 'calls',
    run: ctx => ctx.act('gather', { blocks: ['oak_log'], item: 'oak_log', count: 400 }, { stopWhen }).then(() => resolve('done'), e => resolve(e.err)),
  }))
  let n = 0
  const err = await run(async s => {
    assert.ok(s.inv)
    if (!n++) throw new Error('no answer')
    return n > 1 && 'crowd'
  })
  assert.deepEqual([err.code, err.evidence.why, n], ['PULLED_BACK', 'crowd', 2])
  assert.equal(body.current, null)
  assert.equal(await run(() => null), 'done')
})
