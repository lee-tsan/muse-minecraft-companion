import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities } from '../orchestrator/capabilities/index.js'
import { Memory } from '../orchestrator/memory.js'
import { PlanTask, evaluate, validatePlan } from '../orchestrator/planRunner.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until } from './helpers.js'

const caps = loadCapabilities('vanilla').l2
const NOW = 1000
const step = (id, cmd, args, more = {}) => ({ id, depends_on: [], cmd, args, ...more })
const plan = (steps, more = {}) => ({ schema_version: '1.0', request_id: 'r1', priority: 'normal', expires_at: NOW + 60000, goal: '補鐵錠', say_before: '開始囉', report_ok: '好了', report_partial: '卡在 {{stuck_step}}（{{err_code}}）', report_fail: '失敗 {{err_code}}', steps, ...more })
const validate = (p, opts) => validatePlan(p, { caps, requestId: 'r1', now: NOW, requester: 'Player1', ...opts })

test('accepts the example from the spec', () => {
  const r = validate(plan([{
    id: 's1', depends_on: [], cmd: 'take', args: { pos: [121, 64, -31], only: ['iron_ingot'], count: 40 }, preconditions: [{ type: 'dist_lte', target: [121, 64, -31], d: 32 }],
    verify: { type: 'inv_gte', item: 'iron_ingot', n: 52 }, timeout_sec: 30, max_retries: 2, on_fail: { default: 'ask_player', by_code: { NAV_STUCK: 'retry', CHEST_BLOCKED: 'ask_player' } },
  }]))
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.plan.steps[0].args, { pos: [121, 64, -31], item: 'iron_ingot', count: 40 })
})

test('refuses everything that is not on the lists, and names every problem at once', () => {
  const ok = step('s1', 'goto', { pos: [1, 2, 3] })
  const bad = [
    [plan([step('s1', 'run_shell', { cmd: 'x' })]), /unknown cmd/],
    [plan([step('s1', 'stop', {})]), /unknown cmd/],
    [plan([{ ...ok, verify: { type: 'js', code: 'process.exit()' } }]), /unknown type/],
    [plan([{ ...ok, verify: { type: 'constructor' } }]), /unknown type/],
    [plan([step('s1', 'craft', { item: 'constructor' })]), /unknown item/],
    [plan([step('s1', 'go_waypoint', { name: '__proto__' })]), /short text/],
    [plan([{ ...ok, verify: { type: 'inv_gte', item: 'torch' } }]), /bad or missing "n"/],
    [plan([{ ...ok, preconditions: 'x' }]), /must be a list/],
    [plan([{ ...ok, depends_on: ['s2'] }, step('s2', 'sleep', {})]), /earlier steps/],
    [plan([ok, ok]), /unique/],
    [plan([]), /1 to 20/],
    [plan([{ ...ok, max_retries: 99 }]), /max_retries/],
    [plan([{ ...ok, on_fail: { default: 'eval' } }]), /on_fail/],
    [plan([{ ...ok, on_fail: { by_code: { OOPS: 'retry' } } }]), /unknown error code/],
    [plan([ok], { expires_at: NOW - 1 }), /expired/],
    [plan([ok], { request_id: 'other' }), /request_id/],
    [plan([ok], { schema_version: '2.0' }), /schema_version/],
    [null, /object/],
  ]
  for (const [p, why] of bad) {
    const r = validate(p)
    assert.equal(r.ok, false, String(why))
    assert.match(r.errors.join('\n'), why)
  }
  assert.equal(validate(plan([step('a', 'nope', {}), step('b', 'take', {})], { goal: '' })).errors.length, 3)
})

test('conditions: unknown facts are not success', async t => {
  const memory = new Memory({ dir: tempDir(t), botId: 'x', worldId: 'w', bodyPack: 'vanilla', now: () => 500 })
  const state = { pos: [0, 64, 0], inv: { oak_log: 3, birch_log: 2 }, day: true }
  const is = async (c, want, more) => assert.equal(await evaluate(c, { state, memory, ...more }), want, JSON.stringify(c))
  await is({ type: 'inv_gte', item: 'log', n: 5 }, true)
  await is({ type: 'inv_delta_gte', item: 'oak_log', n: 2 }, true, { baseInv: { oak_log: 1 } })
  await is({ type: 'inv_delta_gte', item: 'oak_log', n: 3 }, false, { baseInv: { oak_log: 1 } })
  await is({ type: 'dist_lte', target: [3, 64, 4], d: 5 }, true)
  await is({ type: 'time_is_day' }, true)
  await is({ type: 'is_sleeping' }, null)
  await is({ type: 'stored_gte', item: 'torch', n: 1 }, null)
  await is({ type: 'chest_count_gte', pos: [1, 2, 3], item: 'torch', n: 1 }, null)
  memory.updateChest({ pos: [1, 2, 3], items: { torch: 4 } })
  await is({ type: 'chest_count_gte', pos: [1, 2, 3], item: 'torch', n: 4 }, true)
  await is({ type: 'chest_count_gte', pos: [1, 2, 3], item: 'torch', n: 4 }, null, { since: 501 }) // seen before the step began
  await is({ type: 'block_at', pos: [1, 2, 3], name: 'stone' }, null)
  await is({ type: 'block_at', pos: [1, 2, 3], name: 'minecraft:stone' }, true, { block: async () => 'stone' })
  await is({ type: 'surprise' }, null)
})

async function setup(t, dir = tempDir(t)) {
  const body = await new FakeBody().listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10], reconnectMs: [10, 50], checkMs: 100 })
  const arbiter = new Arbiter({ bridge })
  const memory = new Memory({ dir, botId: 'x', worldId: 'w', bodyPack: 'vanilla' })
  const said = [], steps = [], ended = []
  arbiter.on('end', (task, o) => ended.push(o))
  t.after(async () => {
    memory.flush()
    bridge.stop()
    await body.close()
  })
  bridge.start()
  await until(() => bridge.connected)
  arbiter.ready()
  const deps = { memory, say: s => said.push(s), trace: (stage, d) => steps.push([d.step, d.ok ? 'ok' : d.err.code]), retryDelayMs: 1 }
  const run = raw => {
    const r = validatePlan(raw, { caps, requestId: 'r1', requester: 'Player1' })
    assert.deepEqual(r.errors, [])
    const task = new PlanTask({ plan: r.plan, requester: 'Player1' }, deps)
    arbiter.submit(task)
    return task
  }
  return { body, arbiter, memory, said, steps, ended, deps, run }
}
const later = { expires_at: Date.now() + 600000 }

test('runs the steps in order and proves each one', async t => {
  const { body, memory, said, steps, ended, run } = await setup(t)
  body.addChest([5, 64, 5], { iron_ingot: 40 })
  body.world.inv = { raw_iron: 4 }
  const task = run(plan([
    step('s1', 'take', { pos: [5, 64, 5], item: 'iron_ingot', count: 10 }, { verify: { type: 'inv_gte', item: 'iron_ingot', n: 10 } }),
    step('s2', 'smelt', { item: 'raw_iron', count: 4 }, { verify: { type: 'inv_delta_gte', item: 'iron_ingot', n: 4 } }),
    step('s3', 'store', { pos: [5, 64, 5], item: 'iron_ingot' }, { depends_on: ['s1', 's2'], verify: { type: 'chest_count_gte', pos: [5, 64, 5], item: 'iron_ingot', n: 44 } }),
  ], later))
  await until(() => ended.length)
  assert.equal(ended[0].status, 'done')
  assert.deepEqual(steps, [['s1', 'ok'], ['s2', 'ok'], ['s3', 'ok']])
  assert.deepEqual(said, ['開始囉'])
  assert.equal(task.report(), '好了')
  assert.equal(memory.stored('iron_ingot'), 44)
  assert.equal(memory.world.activePlan, null)
})

test('retries what may pass, and does only the rest', async t => {
  const { body, steps, ended, run } = await setup(t)
  run(plan([step('s1', 'gather', { item: 'sand', count: 8 })], later))
  await until(() => body.world.inv.sand === 5)
  // The body gives up after 5 of 8
  body.failNext.push({ cmd: 'gather', err: { code: 'NAV_STUCK', action: 'retry', retryable: true } })
  await until(() => ended.length)
  assert.equal(ended[0].status, 'done')
  assert.deepEqual(steps, [['s1', 'NAV_STUCK'], ['s1', 'ok']])
  assert.equal(body.world.inv.sand, 8)
})

test('gives up after the allowed retries and says where it is stuck', async t => {
  const { body, ended, run } = await setup(t)
  for (let i = 0; i < 9; i++) body.failNext.push({ cmd: 'goto', err: { code: 'NAV_STUCK', action: 'retry', retryable: true } })
  const task = run(plan([step('s1', 'gather', { item: 'sand', count: 1 }), step('s2', 'goto', { pos: [1, 2, 3] }, { max_retries: 1 })], later))
  await until(() => ended.length)
  assert.equal(body.started.filter(a => a.cmd === 'goto').length, 2)
  assert.equal(ended[0].err.action, 'ask_player')
  assert.equal(task.report(ended[0].err), '卡在 「走過去」（我卡住了，走不過去）')
})

test('a step that is claimed done but not visible in the world fails', async t => {
  const { ended, run } = await setup(t)
  run(plan([step('s1', 'equip', { item: 'iron_sword' }, { verify: { type: 'inv_gte', item: 'iron_sword', n: 1 }, max_retries: 1 })], later))
  await until(() => ended.length)
  assert.equal(ended[0].err.code, 'VERIFY_MISMATCH')
})

test('skip leaves out the steps that depend on it, unmet preconditions stop', async t => {
  const { body, steps, ended, run } = await setup(t)
  const task = run(plan([
    step('s1', 'give_item', { item: 'diamond', count: 1 }, { on_fail: { default: 'skip' } }),
    step('s2', 'goto', { pos: [1, 2, 3] }, { depends_on: ['s1'] }),
    step('s3', 'gather', { item: 'dirt', count: 1 }),
  ], later))
  await until(() => ended.length)
  assert.deepEqual(steps, [['s1', 'MISSING_MATERIAL'], ['s3', 'ok']])
  assert.match(task.report(), /2 步沒做成/)
  run(plan([step('s1', 'goto', { pos: [1, 2, 3] }, { preconditions: [{ type: 'inv_gte', item: 'torch', n: 1 }], on_fail: { default: 'prereq' } })], later))
  await until(() => ended.length === 2)
  assert.deepEqual([ended[1].err.code, ended[1].err.action], ['PRECONDITION_FAILED', 'prereq'])
  assert.equal(body.started.length, 1)
})

test('continues after a suspension, and after a restart of the brain, from where it was', async t => {
  const dir = tempDir(t)
  const { body, arbiter, memory, said, deps, ended, run } = await setup(t, dir)
  run(plan([step('s1', 'gather', { item: 'dirt', count: 2 }), step('s2', 'gather', { item: 'sand', count: 30 }, { verify: { type: 'inv_delta_gte', item: 'sand', n: 30 } })], later))
  await until(() => body.world.inv.sand >= 5)
  arbiter.halt()
  await until(() => arbiter.suspended)
  const had = body.world.inv.sand
  assert.ok(had < 30)
  // Only what was written to disk is left
  memory.flush()
  const saved = JSON.parse(JSON.stringify(memory.world.activePlan))
  arbiter.dropSuspended()
  arbiter.submit(new PlanTask(saved, deps))
  await until(() => ended.length === 2)
  assert.equal(ended[1].status, 'done')
  assert.deepEqual(body.world.inv, { dirt: 2, sand: 30 })
  assert.equal(body.started.at(-1).args.count, 30 - had)
  assert.equal(said.length, 1)
})

test('smelting goes on with what is still in the furnace', async t => {
  const { body, arbiter, deps, memory, ended, run } = await setup(t)
  body.world.inv = { raw_iron: 20 }
  run(plan([step('s1', 'smelt', { item: 'iron_ingot' })], later))
  await until(() => body.world.inv.iron_ingot >= 3)
  arbiter.halt()
  await until(() => arbiter.suspended)
  assert.equal(body.world.inv.raw_iron, undefined)
  const saved = JSON.parse(JSON.stringify(memory.world.activePlan))
  arbiter.dropSuspended()
  arbiter.submit(new PlanTask(saved, deps))
  await until(() => ended.length === 2)
  assert.equal(ended[1].status, 'done')
  assert.deepEqual(body.world.inv, { iron_ingot: 20 })
})

test('a large chest is one chest, whichever half is meant', async t => {
  const { body, memory, ended, run } = await setup(t)
  memory.updateChest({ pos: [6, 64, 5], items: { coal: 9 } }) // from before it was made larger
  body.addChest([5, 64, 5], { coal: 9 }, { half: [6, 64, 5] })
  run(plan([step('s1', 'take', { pos: [6, 64, 5], item: 'coal', count: 4 }, { verify: { type: 'chest_count_gte', pos: [6, 64, 5], item: 'coal', n: 5 } })], later))
  await until(() => ended.length)
  assert.equal(ended[0].status, 'done')
  assert.equal(memory.stored('coal'), 5)
  assert.deepEqual(memory.chestAt([6, 64, 5]).pos, [5, 64, 5])
  memory.updateChest({ pos: [6, 64, 5], items: { coal: 1 } }) // split up again
  assert.equal(memory.stored('coal'), 6)
})

test('makes a crafting table first when there is none', async t => {
  const { body, ended, run } = await setup(t)
  body.world.inv = { oak_log: 4, cobblestone: 8 }
  run(plan([step('s1', 'obtain', { item: 'stone_pickaxe', count: 1 })], later))
  await until(() => ended.length)
  assert.equal(ended[0].status, 'done', JSON.stringify(ended[0].err))
  assert.equal(body.world.inv.stone_pickaxe, 1)
  assert.deepEqual(body.started.map(a => a.args.item), ['oak_planks', 'stick', 'oak_planks', 'crafting_table', 'stone_pickaxe'])
})

test('a craft that worked although the body reports a timeout is not done twice', async t => {
  const { body, ended, run } = await setup(t)
  body.world.inv = { oak_log: 4 }
  body.failAfter.push({ cmd: 'craft', err: { code: 'INV_SYNC_TIMEOUT', action: 'retry', retryable: true } })
  run(plan([step('s1', 'craft', { item: 'oak_planks', count: 4 })], later))
  await until(() => ended.length)
  assert.equal(ended[0].status, 'done')
  assert.deepEqual(body.world.inv, { oak_log: 3, oak_planks: 4 })
})

test('climbs out of her mine when there is no room for a crafting table', async t => {
  const { body, ended, run } = await setup(t)
  body.world.inv = { oak_log: 4, cobblestone: 8, oak_planks: 4, stick: 2 }
  body.failNext.push({ cmd: 'craft', err: { code: 'NAV_NO_PATH', action: 'ask_player' } })
  run(plan([step('s1', 'obtain', { item: 'stone_pickaxe', count: 1 })], later))
  await until(() => ended.length)
  assert.equal(ended[0].status, 'done', JSON.stringify(ended[0].err))
  assert.deepEqual(body.started.map(a => a.cmd), ['craft', 'goto', 'craft'])
  assert.equal(body.started[1].args.dig, true)
})
