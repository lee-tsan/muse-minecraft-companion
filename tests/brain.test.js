// The whole brain against the pretend body, over real HTTP and SSE. Only the language models are scripted.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { AppLink } from '../orchestrator/appLink.js'
import { Catalog } from '../orchestrator/catalog.js'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities } from '../orchestrator/capabilities/index.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { validateResult } from '../orchestrator/l2Jobs.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { startWorker } from '../orchestrator/l2Worker.js'
import { LlmError } from '../orchestrator/llmClient.js'
import { Memory } from '../orchestrator/memory.js'
import { Tracer } from '../orchestrator/tracer.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until, wait } from './helpers.js'

const TOKEN = 'mailbox-token-for-tests'

/** answers: { 'part of the sentence': raw model output | Error } */
async function setup(t, { answers = {}, dir = tempDir(t), body: bodyOpts, mailbox: boxOpts, thinkMs = 0, quickNames, locator, gifts } = {}) {
  const body = await new FakeBody(bodyOpts).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20], reconnectMs: [10, 50], checkMs: 100 })
  const caps = loadCapabilities('vanilla')
  const asked = []
  const llm = {
    async chatJson({ user }) {
      const text = user.match(/說：「(.*)」$/s)[1]
      asked.push(text)
      await wait(thinkMs)
      const hit = Object.entries(answers).find(([k]) => text.includes(k))?.[1]
      if (hit instanceof Error) throw hit
      return { data: hit ?? { route: 'chat', ack: '嗯嗯', calls: [] }, ms: thinkMs }
    },
  }
  const traces = []
  const tracer = new Tracer(null)
  tracer.log = (id, stage, data) => traces.push({ stage, ...data })
  const memory = new Memory({ dir, botId: 'dahye', worldId: 'w', bodyPack: 'vanilla' })
  const arbiter = new Arbiter({ bridge, baseRetryMs: 10 })
  let brain
  const mailbox = new L2Mailbox({ token: TOKEN, validate: (j, r) => validateResult(j, r, { caps: caps.l2, players: brain.players }), ...boxOpts })
  brain = new Brain({ cfg: { wakeNames: ['多慧', 'dahye'], quickNames, botId: 'dahye', worldId: 'w' }, bridge, arbiter, memory, desk: new FrontDesk({ llm, caps: caps.l1 }), mailbox, caps, tracer, reflexCfg: { engageRange: 12 }, locator, gifts, retryDelayMs: 5 })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    memory.flush()
    bridge.stop()
    await mailbox.close()
    await body.close()
  }
  t.after(async () => {
    await close()
    assert.deepEqual(traces.filter(x => x.stage === 'bug').map(x => x.error), [])
  })
  bridge.start()
  if (body.inWorld) await until(() => !arbiter.offline)
  else await until(() => bridge.connected)
  const heard = re => until(() => body.said.find(s => re.test(s)), 3000, `someone to say ${re}; said: ${body.said.join(' | ')}`)
  return { body, bridge, arbiter, memory, mailbox, brain, asked, traces, dir, close, heard, tracer }
}

test('come: an instant answer and off she goes', async t => {
  const { body, asked, heard } = await setup(t)
  body.chat('Player1', '多慧，過來')
  await heard(/^來了$/)
  await until(() => body.started.some(a => a.cmd === 'come'))
  assert.deepEqual(asked, [])
  assert.equal(body.reflexCfg.engageRange, 12)
})

test('ignores talk between players, and keeps listening for a while once called', async t => {
  const { body, heard, asked } = await setup(t)
  body.chat('Player1', '過來')
  body.chat('Player1', '多慧？')
  await heard(/怎麼了/)
  assert.equal(body.started.length, 0)
  body.chat('Player2', '好累喔')
  body.chat('Player1', '過來')
  await heard(/來了/)
  assert.deepEqual(asked, [])
})

test('ten torches from the chest next to me', async t => {
  const { body, heard } = await setup(t, { answers: { 火把: { route: 'direct', ack: '好，我拿給你', calls: ['take torch 10', 'give_item torch 10'] } } })
  body.addChest([121, 64, -31], { torch: 16 })
  const chest = { name: 'chest', pos: [121, 64, -31] }
  body.chat('Player1', '多慧，拿旁邊箱子 10 個火把給我', { lookBlock: chest, nearContainers: [{ ...chest, dist: 1 }] })
  await heard(/我拿給你/)
  await until(() => body.started.length === 2 && !body.current)
  assert.deepEqual(body.started.map(a => [a.cmd, a.args.count]), [['take', 10], ['give_item', 10]])
  assert.deepEqual(body.world.chests['121,64,-31'].items, { torch: 6 })
  assert.deepEqual(body.world.inv, {})
})

test('asking about the stock while chopping does not stop the work', async t => {
  const { body, memory, heard, asked } = await setup(t, { answers: { 橡木: { route: 'direct', ack: '好，我去砍', calls: ['gather oak_log 30'] } } })
  memory.updateChest({ pos: [1, 2, 3], items: { iron_ingot: 40 } })
  body.chat('Player1', '多慧，砍 30 個橡木')
  await until(() => body.world.inv.oak_log > 3)
  const t0 = performance.now()
  body.chat('Player1', '多慧，倉庫還剩多少鐵')
  await heard(/鐵錠 40/)
  assert.ok(performance.now() - t0 < 100, 'answered within 0.1 s')
  assert.equal(asked.length, 1)
  await heard(/採到 30 個/)
  assert.equal(body.started.length, 1)
})

test('a new order puts the old one aside, then she asks once and goes on', async t => {
  const { body, heard } = await setup(t, { answers: { 沙子: { route: 'direct', ack: '好', calls: ['gather sand 40'] } } })
  body.chat('Player1', '多慧，挖 40 個沙子')
  await until(() => body.world.inv.sand > 3)
  body.chat('Player1', '過來')
  await heard(/要繼續嗎/)
  const had = body.world.inv.sand
  body.chat('Player1', '好啊')
  await heard(/採到 40 個/)
  assert.equal(body.started.at(-1).args.count, 40 - had)
  assert.equal(body.world.inv.sand, 40)
  assert.equal(body.said.filter(s => /要繼續嗎/.test(s)).length, 1)
})

test('stop needs no name, beats the model, and "go on" works', async t => {
  const { body, arbiter, brain, heard } = await setup(t, { thinkMs: 60, answers: { 沙子: { route: 'direct', ack: '好，挖沙', calls: ['gather sand 400'] }, 泥土: { route: 'direct', ack: '好，挖土', calls: ['gather dirt 5'] } } })
  body.chat('Player1', '多慧，挖 400 個沙子')
  await until(() => body.world.inv.sand > 1)
  brain.addressing.close('Player1')
  body.chat('Player1', '多慧，挖 5 個泥土') // still thinking when the stop arrives
  await wait(20)
  brain.addressing.close('Player1')
  body.chat('Player1', '停！')
  await heard(/停下來了/)
  await wait(100)
  assert.equal(body.current, null)
  assert.equal(body.started.length, 1)
  assert.ok(!body.said.some(s => /挖土/.test(s)))
  body.chat('Player1', '繼續')
  await until(() => body.current?.cmd === 'gather')
  body.chat('Player1', '取消')
  await heard(/不做了/)
  await until(() => !body.current)
  assert.equal(arbiter.suspended, null)
})

test('remembering a place interrupts nothing, and she finds it again', async t => {
  const { body, memory, heard } = await setup(t, { answers: { 農場: { route: 'direct', ack: '記住了', calls: ['set_waypoint 農場'] }, 沙子: { route: 'direct', ack: '好', calls: ['gather sand 400'] } } })
  body.chat('Player1', '多慧，挖 400 個沙子')
  await until(() => body.current)
  body.chat('Player1', '把這裡記成農場')
  await heard(/記住了/)
  await until(() => memory.findWaypoint('農場'))
  assert.equal(body.started.length, 1)
  body.chat('Player1', '我們去農場吧')
  await until(() => body.started.some(a => a.cmd === 'goto'))
  assert.deepEqual(body.started.at(-1).args.pos, [5, 64, 5])
})

test('a model that is away does not break anything', async t => {
  const { body, heard } = await setup(t, { answers: { 天氣: new LlmError('cannot reach the model') } })
  body.chat('Player1', '多慧，你喜歡這個天氣嗎')
  await heard(/再說一次/)
  body.chat('Player1', '過來')
  await heard(/來了/)
})

test('says so when the body cannot do something yet', async t => {
  const { body, heard } = await setup(t, { body: { unsupported: ['sleep'] }, answers: { 睡: { route: 'direct', ack: '好', calls: ['sleep'] } } })
  body.chat('Player1', '多慧，去睡')
  await heard(/還不會/)
})

test('death cancels the work and is admitted, a disconnect offers to go on', async t => {
  const { body, heard, arbiter } = await setup(t, { answers: { 沙子: { route: 'direct', ack: '好', calls: ['gather sand 400'] } } })
  body.chat('Player1', '多慧，挖 400 個沙子')
  await until(() => body.current)
  body.die()
  await heard(/死掉了，「採 沙子 400 個」先取消/)
  assert.equal(arbiter.suspended, null)
  body.chat('Player1', '多慧，挖 400 個沙子')
  await until(() => body.current)
  body.leave()
  await until(() => arbiter.offline)
  body.join()
  await heard(/要繼續嗎/)
})

test('stops what an earlier brain left running in the body', async t => {
  const { body, arbiter } = await setup(t, { body: { autoWorld: false } })
  body.inWorld = true
  const res = await fetch(`http://127.0.0.1:${body.port}/actions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${body.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ actionId: 'from-before', cmd: 'follow', args: { player: 'Player1' } }),
  })
  assert.equal(res.status, 200)
  body.cutStreams() // the brain connects again and compares
  await until(() => !arbiter.offline && body.actions.get('from-before').status === 'cancelled')
})

test('old chat that is replayed after a restart of the game is not obeyed', async t => {
  const { body } = await setup(t)
  const e = { id: `${body.boot}.${++body.seq}`, seq: body.seq, type: 'chat', text: JSON.stringify({ seq: body.seq, ts: Date.now() - 60000, type: 'chat', sev: 'high', data: { sender: 'Player1', text: '多慧，過來', addressed: true, speaker: null } }) }
  for (const s of body.streams) s.write(`id: ${e.id}\nevent: chat\ndata: ${e.text}\n\n`)
  await wait(50)
  assert.deepEqual(body.said, [])
})

// ---- with L2 ----
/** Plays Muse: polls over HTTP and answers with think(job). */
function muse(t, port, think, { everyMs = 15 } = {}) {
  const http = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${TOKEN}` }, body: body && JSON.stringify(body) })
  const log = { jobs: [], replies: [] }
  let stop = false
  const loop = (async () => {
    while (!stop) {
      const r = await http('/l2/jobs/pending').catch(() => null)
      if (r?.status === 200) {
        const c = await r.json()
        log.jobs.push(c.job)
        const result = await think(c.job, log)
        if (result) {
          const a = await http(`/l2/jobs/${c.request_id}/result`, { request_id: c.request_id, lease_id: c.lease_id, result })
          log.replies.push([a.status, await a.json()])
        }
      }
      await wait(everyMs)
    }
  })()
  t.after(() => {
    stop = true
    return loop
  })
  return log
}
const planFor = (job, steps, more = {}) => ({ ...job.result_template, goal: '補鐵錠到 64 個放進箱子', say_before: '背包 12 加箱子 40，再燒 12 個就有 64 個，我來弄！', report_ok: '鐵錠補齊 64 個放進箱子了！', report_partial: '做到一半，卡在 {{stuck_step}}：{{err_code}}', report_fail: '', steps, ...more })
const big = { 補到: { route: 'planner', ack: '好，我先算一下', calls: [] }, 補鐵: { route: 'planner', ack: '好，我先算一下', calls: [] } }

async function withMuse(t, think, opts = {}) {
  const s = await setup(t, { answers: big, ...opts })
  const port = await s.mailbox.listen({ port: 0 })
  const log = muse(t, port, think)
  await until(() => s.mailbox.present())
  return { ...s, log, port }
}
const CHEST = [5, 64, 5]
const ironSteps = [
  { id: 's1', cmd: 'smelt', args: { item: 'raw_iron', count: 12 }, verify: { type: 'inv_gte', item: 'iron_ingot', n: 24 }, on_fail: { default: 'ask_player', by_code: { MISSING_MATERIAL: 'prereq' } } },
  { id: 's2', depends_on: ['s1'], cmd: 'store', args: { pos: CHEST, item: 'iron_ingot', count: 24 }, verify: { type: 'chest_count_gte', pos: CHEST, item: 'iron_ingot', n: 64 } },
]

test('end to end: fill the chest up to 64 iron ingots', async t => {
  const { body, memory, heard, log } = await withMuse(t, job => planFor(job, ironSteps))
  body.addChest(CHEST, { iron_ingot: 40 })
  memory.updateChest({ pos: CHEST, items: { iron_ingot: 40 } })
  body.world.inv = { iron_ingot: 12, raw_iron: 12 }
  body.chat('Player1', '多慧，幫我把箱子的鐵錠補到 64 個')
  await heard(/先算一下/)
  await heard(/我來弄/)
  await heard(/補齊 64 個/)
  assert.equal(body.world.chests[CHEST.join()].items.iron_ingot, 64)
  assert.deepEqual(log.jobs[0].snapshot.me.inv, { iron_ingot: 12, raw_iron: 12 })
  assert.deepEqual(log.jobs[0].snapshot.chests[0].items, { iron_ingot: 40 })
  assert.deepEqual(log.replies, [[200, { ok: true, accepted: true }]])
  assert.equal(memory.world.activePlan, null)
})

test('a plan with invented commands is refused with the reason, and nothing runs', async t => {
  const { body, heard, log } = await withMuse(t, job => planFor(job, [{ id: 's1', cmd: 'inspect_containers', args: {} }]))
  body.chat('Player1', '多慧，鐵錠補到 64')
  await until(() => log.replies.length)
  assert.equal(log.replies[0][0], 422)
  assert.match(log.replies[0][1].err.errors[0], /unknown cmd: inspect_containers/)
  assert.equal(body.started.length, 0)
  await heard(/先算一下/)
})

test('asks first when the plan says so, and takes no for an answer', async t => {
  const { body, heard } = await withMuse(t, job => planFor(job, [{ id: 's1', cmd: 'gather', args: { item: 'dirt', count: 2 } }], { ask_first: true, ask_first_reason: '會用掉你的鑽石。' }))
  body.chat('Player1', '多慧，鐵錠補到 64')
  await heard(/會用掉你的鑽石。 要開始嗎/)
  await wait(30)
  assert.equal(body.started.length, 0)
  body.chat('Player1', '先不要')
  await heard(/那先不做/)
  body.chat('Player1', '多慧，鐵錠補到 64')
  await until(() => body.said.filter(s => /要開始嗎/.test(s)).length === 2)
  body.chat('Player1', '好')
  await heard(/補齊/)
  assert.equal(body.world.inv.dirt, 2)
})

test('a short errand that lacks material is handed to L2 with the facts, once', async t => {
  const { body, heard, log } = await withMuse(t, job => planFor(job, [{ id: 's1', cmd: 'obtain', args: { item: 'iron_sword', count: 1 }, on_fail: { default: 'prereq' } }], { report_fail: '還是不行，{{err_code}}' }),
    { answers: { 鐵劍: { route: 'direct', ack: '好', calls: ['obtain iron_sword 1'] } } })
  body.chat('Player1', '多慧，做一把鐵劍')
  await heard(/還缺鐵錠 2 個、木頭 1 個，我想一下/)
  await heard(/還是不行，還缺鐵錠/)
  await wait(50)
  assert.equal(log.jobs.length, 1) // a failed second attempt goes to the player, not round and round
  assert.deepEqual(log.jobs[0].previous_attempt.evidence.need, [{ item: 'iron_ingot', count: 2 }, { item: 'log', count: 1 }])
})

test('a plan survives a danger, a new order and a lost answer', async t => {
  const { body, heard } = await withMuse(t, job => planFor(job, [{ id: 's1', cmd: 'gather', args: { item: 'sand', count: 30 }, verify: { type: 'inv_delta_gte', item: 'sand', n: 30 } }]))
  body.chat('Player1', '多慧，鐵錠補到 64')
  await until(() => body.world.inv.sand > 3)
  body.danger('creeper', 'start')
  await wait(20)
  body.danger('creeper', 'end')
  body.loseAnswers = 1
  body.chat('Player1', '過來')
  await heard(/要繼續嗎/)
  body.cutStreams()
  body.chat('Player1', '好')
  await heard(/補齊/)
  assert.equal(body.world.inv.sand, 30)
})

test('reassures, gives up in time, and a late plan does nothing', async t => {
  const { body, heard, log } = await withMuse(t, async job => {
    await wait(250)
    return planFor(job, [{ id: 's1', cmd: 'gather', args: { item: 'sand', count: 3 } }])
  }, { mailbox: { progressSec: 0.05, timeoutSec: 0.12 } })
  body.chat('Player1', '多慧，鐵錠補到 64')
  await heard(/再等我一下/)
  await heard(/這次先算了/)
  await until(() => log.replies.length)
  assert.equal(log.replies[0][0], 410)
  assert.equal(body.started.length, 0)
})

test('"cancel" while L2 is thinking means no plan afterwards', async t => {
  const { body, heard, log } = await withMuse(t, async job => {
    await wait(80)
    return planFor(job, [{ id: 's1', cmd: 'gather', args: { item: 'sand', count: 3 } }])
  })
  body.chat('Player1', '多慧，鐵錠補到 64')
  await until(() => log.jobs.length)
  body.chat('Player1', '算了')
  await until(() => log.replies.length)
  assert.equal(log.replies[0][0], 410)
  await heard(/^好/)
  await wait(30)
  assert.equal(body.started.length, 0)
})

test('without anyone to think she says so at once', async t => {
  const { body, heard } = await setup(t, { answers: big })
  body.chat('Player1', '多慧，鐵錠補到 64')
  await heard(/不在線上/)
})

test('a plan that was cut off by a restart of the brain is offered again', async t => {
  const first = await withMuse(t, job => planFor(job, [{ id: 's1', cmd: 'gather', args: { item: 'sand', count: 300 } }]))
  first.body.chat('Player1', '多慧，鐵錠補到 64')
  await until(() => first.body.world.inv.sand > 2)
  await first.close()
  const second = await setup(t, { dir: first.dir })
  await second.heard(/「補鐵錠到 64 個放進箱子」做到一半，要繼續嗎/)
  second.body.chat('Player1', '繼續')
  await until(() => second.body.current?.cmd === 'gather')
})

test('hard questions go to L2, memory is tidied in quiet times', async t => {
  let now = 1e12
  const s = await withMuse(t, job => (job.job_type === 'secretary_qa' ? { answer: '夠做兩套，還剩 3 個鐵錠' }
    : { base_version: job.base_version, removeIds: [], upsertEntries: [{ key: 'likes_sunset', text: 'Player1 喜歡夕陽', tags: ['喜好'] }] }),
  { answers: { 全套: { route: 'query', ack: '', queryKey: 'other', calls: [] } } })
  s.body.chat('Player1', '多慧，鐵夠做幾套全套裝備')
  await s.heard(/翻一下帳本/)
  await s.heard(/夠做兩套/)
  for (let i = 0; i < 12; i++) s.memory.addChat('Player1', `夕陽 ${i}`)
  s.brain.now = () => now
  now = Date.now() + 40 * 60000
  s.brain.housekeeping()
  await until(() => s.memory.facts.entries.length)
  assert.equal(s.memory.facts.entries[0].text, 'Player1 喜歡夕陽')
})

test('a local thinking model works through the same door and gets one chance to repair', async t => {
  const s = await setup(t, { answers: big })
  const prompts = []
  startWorker({
    mailbox: s.mailbox, jobTypes: ['plan_action', 'secretary_qa'],
    llm: { async chatJson({ user }) {
      prompts.push(user)
      const job = JSON.parse(user.split('\n\n你上次')[0])
      return { data: planFor(job, [{ id: 's1', cmd: prompts.length === 1 ? 'teleport' : 'gather', args: prompts.length === 1 ? {} : { item: 'sand', count: 2 } }]) }
    } },
  })
  s.body.chat('Player1', '多慧，鐵錠補到 64')
  await s.heard(/補齊/)
  assert.equal(prompts.length, 2)
  assert.match(prompts[1], /unknown cmd: teleport/)
  assert.equal(s.body.world.inv.sand, 2)
})

// ---- found while the player played ----
test('fetches wood by herself when she is told to make a chest', async t => {
  const { body, heard } = await setup(t, { answers: { 箱子: { route: 'direct', ack: '好，我去做箱子', calls: ['obtain chest 1'] } } })
  body.world.inv = { birch_log: 1 }
  body.chat('Player1', '多慧 做一個箱子')
  await heard(/木頭不夠，我先去弄 2 個/)
  await heard(/箱子準備好了/)
  assert.equal(body.world.inv.chest, 1)
})

test('offers to mine what is missing, and then finishes the order', async t => {
  const { body, heard } = await setup(t, { answers: { 鐵劍: { route: 'direct', ack: '好', calls: ['obtain iron_sword 1'] } } })
  body.world.inv = { stick: 1 }
  body.chat('Player1', '多慧，做一把鐵劍')
  await heard(/還缺鐵錠 2 個，要我去採嗎/)
  body.chat('Player1', '好')
  await heard(/鐵劍準備好了/)
})

test('does not say "coming" to someone out of sight, and takes coordinates', async t => {
  const { body, heard } = await setup(t)
  const far = { ...body.world.players }
  body.world.players = {}
  body.chat('Player1', '多慧 過來', null)
  await heard(/看不到你，離太遠了。我在 0, 64, 0/)
  assert.ok(!body.said.includes('來了'))
  body.world.players = far
  body.chat('Player1', '我在 5 64 5', null)
  await until(() => body.started.at(-1)?.cmd === 'come')
  assert.deepEqual(body.started.map(a => a.cmd), ['goto', 'come'])
})

test('listens longer when there is only one player', async t => {
  const { brain, body } = await setup(t)
  body.chat('Player1', '多慧？')
  await until(() => body.said.length)
  const later = Date.now() + 60000
  brain.addressing.now = () => later
  assert.equal(brain.addressing.isFor('Player1', '你在哪'), true)
  body.chat('Player2', '多慧')
  await until(() => body.said.length === 2)
  brain.addressing.now = () => later + 60000
  assert.equal(brain.addressing.isFor('Player2', '你在哪'), false)
})

test('"多慧" asks Muse, "DH" the local model, and "stop" needs neither', async t => {
  const s = await withMuse(t, job => (/木頭/.test(job.goal_text) ? { reply: null, plan: planFor({ ...job, result_template: job.result_template.plan }, [{ id: 's1', cmd: 'gather', args: { item: 'log', count: 3 }, verify: { type: 'inv_delta_gte', item: 'log', n: 3 } }]) } : { reply: '我覺得海邊不錯', plan: null }),
    { quickNames: ['DH'], answers: { 泥土: { route: 'direct', ack: '好，挖土', calls: ['gather dirt 2'] } } })
  const { body, heard, log, asked } = s
  body.chat('Player1', '多慧 砍三個木頭')
  await heard(/^等等喔$/)
  await heard(/補齊/)
  assert.equal(body.world.inv.oak_log, 3)
  body.chat('Player1', '那家要蓋在哪') // goes on with the same one
  await heard(/海邊/)
  assert.equal(asked.length, 0)
  body.chat('Player1', 'DH挖兩個泥土')
  await until(() => body.world.inv.dirt === 2)
  assert.equal(log.jobs.length, 2)
  body.chat('Player1', '多慧過來')
  await heard(/^來了$/)
  assert.equal(log.jobs.length, 2)
  assert.deepEqual(log.jobs[0].speaker.pos, [5, 64, 5])
})

test('"多慧" falls back to the local model while Muse is away', async t => {
  const { body, heard } = await setup(t, { quickNames: ['DH'], answers: { 泥土: { route: 'direct', ack: '好，挖土', calls: ['gather dirt 2'] } } })
  body.chat('Player1', '多慧 挖兩個泥土')
  await until(() => body.world.inv.dirt === 2)
  assert.ok(!body.said.some(s => /Muse/.test(s)), body.said.join())
})

async function withApp(t, opts = {}) {
  const s = await setup(t, { ...opts, mailbox: { ratePerMinute: 100000, ...opts.mailbox } }) // the tests ask far more often than Muse
  s.tracer.recent = []
  const log = s.tracer.log
  s.tracer.log = (id, stage, data) => { s.tracer.recent.push({ ts: Date.now(), traceId: id, stage, ...data }); log(id, stage, data) }
  s.mailbox.app = new AppLink({ brain: s.brain, caps: loadCapabilities('vanilla').l2, tracer: s.tracer, schematicsDir: path.join(s.dir, 'schematics'), catalog: opts.catalog ?? new Catalog([]) })
  const port = await s.mailbox.listen({ port: 0 })
  const call = async (method, path, body, token = TOKEN) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) })
    return { status: r.status, ...(await r.json()) }
  }
  const order = id => call('GET', '/app/state').then(x => { if (!x.orders) throw new Error(JSON.stringify(x)); return x.orders.find(o => o.request_id === id) })
  const ended = async (id, status) => {
    for (let i = 0; i < 150; i++, await wait(20)) if ((await order(id)).status === status) return order(id)
    assert.fail(JSON.stringify(await order(id)))
  }
  return { ...s, call, ended }
}
const logs = (id, count = 2) => ({ request_id: id, plan: { goal: '砍木頭', say_before: '我去砍', report_ok: '砍好了', steps: [{ id: 's1', cmd: 'gather', args: { item: 'log', count } }] } })

test('app: looks, orders once even if sent twice, and follows the progress', async t => {
  const { body, call, ended, heard, mailbox, brain: s0 } = await withApp(t)
  assert.equal((await call('GET', '/app/state', null, 'wrong')).status, 401)
  assert.equal((await call('POST', '/app/order', logs('a1'))).err.code, 'NO_PLAYER')
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  body.chat('Player2', '今天好累')
  await until(() => s0.chatBox.length === 3)
  const s = await call('GET', '/app/state')
  assert.deepEqual(s.chat_box.map(l => [l.from, l.text]), [['Player1', '多慧'], ['多慧', '在，怎麼了？'], ['Player2', '今天好累']])
  assert.equal(s.for_player, 'Player1')
  assert.deepEqual(s.me.pos, [0, 64, 0])
  const guide = await call('GET', '/app/guide')
  assert.match(guide.guide, /gather/)
  assert.doesNotMatch(guide.guide, /goal_text|schema_version|snapshot/)
  const both = await Promise.all([call('POST', '/app/order', logs('a1')), call('POST', '/app/order', logs('a1'))])
  assert.deepEqual(both.map(r => r.status), [200, 200])
  assert.deepEqual((await ended('a1', 'done')).steps_done, ['s1'])
  await heard(/砍好了/)
  assert.equal(body.world.inv.oak_log, 2)
  assert.equal(mailbox.present(), false) // looking in from the app does not mean that somebody picks up jobs
})

test('app: refuses bad plans and commands, speaks, stops, and shows why something failed', async t => {
  const { body, call, ended, heard } = await withApp(t)
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  const bad = await call('POST', '/app/order', { request_id: 'b1', plan: { goal: 'x', steps: [{ id: 's1', cmd: 'run_command', args: {} }] } })
  assert.equal(bad.status, 422)
  assert.equal((await call('POST', '/app/say', { text: '/op Player1' })).status, 400)
  assert.equal((await call('POST', '/app/say', { text: '晚上一起蓋房子' })).status, 200)
  await heard(/蓋房子/)
  await call('POST', '/app/order', logs('b2', 500))
  await until(() => body.started.some(a => a.cmd === 'gather'))
  assert.equal((await call('POST', '/app/stop', { mode: 'cancel' })).stopped, '砍木頭')
  await ended('b2', 'cancelled')
  await call('POST', '/app/order', { request_id: 'b3', plan: { goal: '做鑽石鎬', steps: [{ id: 's1', cmd: 'obtain', args: { item: 'diamond_pickaxe', count: 1 }, on_fail: { default: 'abort' } }] } })
  assert.equal((await ended('b3', 'failed')).err.code, 'MISSING_MATERIAL')
  assert.equal((await call('POST', '/app/eval', {})).status, 404)
})

test('far away: asks the server where the player is and goes there, for orders, plans and following', async t => {
  const far = [500, 70, -300]
  let dim = 'overworld'
  let body
  const s = await withApp(t, { locator: async name => (body.world.players[name] ? { pos: body.world.players[name], dim } : null) })
  body = s.body
  body.world.sight = 60
  body.chat('Player1', '多慧')
  await s.heard(/怎麼了/)
  body.world.players.Player1 = far
  assert.deepEqual((await s.call('GET', '/app/state')).player_at, { pos: far, dim })
  body.chat('Player1', '多慧過來')
  await s.heard(/^你離我 583 格，我走過去$/)
  await until(() => body.world.pos === far)
  body.world.pos = [0, 64, 0]
  body.world.inv = { oak_log: 5 }
  await s.call('POST', '/app/order', { request_id: 'f1', plan: { goal: '給木頭', report_ok: '給你了', steps: [{ id: 's1', cmd: 'give_item', args: { item: 'oak_log', count: 5 }, timeout_sec: 5 }] } })
  await s.ended('f1', 'done')
  body.world.pos = [0, 64, 0]
  body.chat('Player1', '多慧跟著我')
  await until(() => s.arbiter.base && body.world.pos === far)
  body.chat('Player1', '多慧停')
  await s.heard(/停下來|我不動/)
  body.failNext.push({ cmd: 'come', err: { code: 'NAV_NO_PATH', action: 'ask_player' } })
  body.chat('Player1', '多慧過來')
  await s.heard(/到你附近了，可是過不去/)
  body.world.pos = [0, 64, 0]
  dim = 'the_nether'
  body.chat('Player1', '多慧過來')
  await s.heard(/你在地獄，我過不去/)
})

test('app: every step has a record, the log says why, and the blocks around can be seen', async t => {
  const { body, call, ended, heard } = await withApp(t)
  body.world.blocks = ([x, y, z]) => (y < 64 ? 'grass_block' : x === 1 && y === 64 && z === 1 ? 'oak_log' : y > 70 ? null : 'air')
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  body.failNext.push({ cmd: 'gather', err: { code: 'NAV_STUCK', action: 'retry', msg: 'no progress for 20 s' } })
  await call('POST', '/app/order', { request_id: 'r1', plan: { goal: '木頭', steps: [
    { id: 's1', cmd: 'gather', args: { item: 'log', count: 2 } },
    { id: 's2', cmd: 'smelt', args: { item: 'raw_iron', count: 3 }, on_fail: { default: 'abort' } }] } })
  const o = await ended('r1', 'failed')
  const [s1, s2] = o.steps
  assert.deepEqual([s1.result, s1.tries.length, s1.tries[0].err.code, s1.start_pos, s2.result], ['done', 2, 'NAV_STUCK', [0, 64, 0], 'failed'])
  assert.equal(typeof s1.sec, 'number')
  assert.equal(s2.tries[0].err.code, 'MISSING_MATERIAL')
  const { lines } = await call('GET', '/app/log?since_sec=60')
  assert.ok(lines.some(l => l.stage === 'plan_step' && l.step === 's2'), JSON.stringify(lines.map(l => l.stage)))
  assert.ok(lines.every(l => l.stage !== 'app_call'))
  const scan = await call('GET', '/app/blocks?from=0,63,0&to=2,71,2')
  assert.deepEqual(scan.blocks.oak_log, [[1, 64, 1]])
  assert.equal(scan.blocks.grass_block.length, 9)
  assert.equal(scan.not_loaded, 9)
  assert.equal((await call('GET', '/app/blocks?from=0,0,0&to=99,99,99')).err.code, 'BOX_TOO_BIG')
  const drawn = await call('GET', '/app/blocks?from=2,71,2&to=0,63,0&format=layers&states=1')
  assert.deepEqual([drawn.from, drawn.layers.length, drawn.layers[1]], [[0, 63, 0], 9, { y: 64, rows: ['...', '.B.', '...'] }])
  assert.deepEqual([drawn.palette.A, drawn.palette.B, drawn.layers[8].rows[0]], ['grass_block', 'oak_log', '???'])
  assert.ok(body.requests.some(r => r.path === '/blocks?from=0,63,0&to=2,71,2&states=1'))
  const land = await call('GET', '/app/surface?from=0,0&to=2,1')
  assert.deepEqual([land.ground, land.ground_block, land.palette.B], [[[63, 63, 63], [63, 64, 63]], ['AAA', 'ABA'], 'oak_log'])
  assert.match((await call('GET', '/app/village')).err.message, /older version/)
  body.world.village = { name: 'Dorf', buildings: [] }
  assert.equal((await call('GET', '/app/village')).village.name, 'Dorf')
})

test('protected areas: set by the player or the app, refused in plans, and work stops when she comes too close', async t => {
  const { body, call, heard, ended, memory } = await withApp(t)
  body.chat('Player1', '多慧，這裡是保護區')
  await heard(/周圍 16 格是保護區/)
  assert.deepEqual(memory.protectedAreas[0].min, [-11, 54, -11])
  const bad = await call('POST', '/app/order', { request_id: 'p1', plan: { goal: '挖', steps: [{ id: 's1', cmd: 'dig_block', args: { pos: [5, 64, 5] } }] } })
  assert.equal(bad.status, 422)
  assert.match(bad.err.errors[0], /protected/)
  // Standing inside: she steps out before she gathers
  await call('POST', '/app/order', { request_id: 'p2', plan: { goal: '木頭', steps: [{ id: 's1', cmd: 'gather', args: { item: 'log', count: 2 } }] } })
  await ended('p2', 'done')
  assert.equal(body.started.find(a => a.cmd === 'goto').args.dig, undefined)
  assert.ok(Math.abs(body.world.pos[0]) > 16 || Math.abs(body.world.pos[2]) > 16, JSON.stringify(body.world.pos))
  // Walking back in while gathering: stopped
  assert.equal((await call('POST', '/app/protect', { name: '田', from: [100, 60, 100], to: [110, 80, 110] })).protected_areas.length, 2)
  await call('POST', '/app/order', { request_id: 'p3', plan: { goal: '很多木頭', steps: [{ id: 's1', cmd: 'gather', args: { item: 'log', count: 500 }, on_fail: { default: 'abort' } }] } })
  await until(() => body.current?.cmd === 'gather')
  body.world.pos = [98, 64, 105]
  const o = await ended('p3', 'failed')
  assert.equal(o.err.code, 'PROTECTED_AREA')
  body.chat('Player1', '多慧，保護區有哪些')
  await heard(/保護區有 2 個/)
  body.chat('Player1', '多慧，取消這裡的保護區')
  await heard(/這裡不是保護區了/)
  assert.deepEqual(memory.protectedAreas.map(a => a.name), ['田'])
  await call('POST', '/app/protect', { name: '東邊 房子', from: [0, 60, 0], to: [5, 70, 5] })
  body.chat('Player1', '多慧，取消保護區田')
  await heard(/田取消了/)
  assert.deepEqual(memory.protectedAreas.map(a => a.name), ['東邊 房子'])
  body.chat('Player1', '多慧，取消所有保護區')
  await heard(/所有保護區取消了/)
  assert.equal(memory.protectedAreas.length, 0)
})

test('designs become schematics, buildings may not overlap a protected area, and a permission lets her act alone for a while', async t => {
  const { body, call, heard, ended, dir } = await withApp(t)
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  const d = await call('POST', '/app/design', { name: 'hut', palette: { '.': 'air', C: 'cobblestone' }, layers: [['CCC', 'CCC'], ['C.C', 'CCC']] })
  assert.deepEqual([d.file, d.size, d.materials.cobblestone, d.missing_from_her_bag.cobblestone], ['hut.schem', [3, 2, 2], 11, 11])
  assert.ok(existsSync(path.join(dir, 'schematics', 'hut.schem')))
  assert.deepEqual((await call('GET', '/app/state')).designs[0].size, [3, 2, 2])
  assert.equal((await call('POST', '/app/design', { name: '../x', palette: {}, layers: [] })).status, 400)
  await call('POST', '/app/protect', { name: '家', from: [20, 60, 20], to: [30, 80, 30] })
  await call('POST', '/app/order', { request_id: 'h1', plan: { goal: '蓋', steps: [{ id: 's1', cmd: 'build_schematic', args: { file: 'hut.schem', origin: [19, 64, 19] }, on_fail: { default: 'abort' } }] } })
  assert.equal((await ended('h1', 'failed')).err.code, 'PROTECTED_AREA')
  await call('POST', '/app/order', { request_id: 'h2', plan: { goal: '蓋', steps: [{ id: 's1', cmd: 'build_schematic', args: { file: 'hut.schem', origin: [10, 64, 10] } }] } })
  await ended('h2', 'done')
  // Alone only with a permission, only some commands, and it ends with "stop"
  const alone = { request_id: 'a1', autonomous: true, plan: { goal: '木頭', steps: [{ id: 's1', cmd: 'gather', args: { item: 'log', count: 500 } }] } }
  assert.match((await call('POST', '/app/order', alone)).err.errors[0], /permission/)
  body.chat('Player1', '多慧，授權 30 分鐘')
  await heard(/30 分鐘 Da-Hye 可以自己安排/)
  assert.equal((await call('GET', '/app/state')).permission.minutes_left, 30)
  const dig = await call('POST', '/app/order', { ...alone, request_id: 'a0', plan: { goal: '挖', steps: [{ id: 's1', cmd: 'dig_block', args: { pos: [1, 64, 1] } }] } })
  assert.match(dig.err.errors[0], /not allowed without asking/)
  assert.equal((await call('POST', '/app/order', alone)).status, 200)
  await until(() => body.current?.cmd === 'gather')
  body.chat('Player1', '多慧停')
  await heard(/停下來/)
  assert.equal((await call('GET', '/app/state')).permission, null)
})

test('the door of a drawn building is put in by hand and turned, and a retry does not build again', async t => {
  const { body, call, heard, ended } = await withApp(t)
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  const d = await call('POST', '/app/design', { name: 'gate', palette: { C: 'cobblestone', D: 'oak_door[facing=north,half=lower]', d: 'oak_door[facing=north,half=upper]' }, layers: [['CDC'], ['CdC']] })
  assert.equal(d.materials.oak_door, 1)
  const plan = { goal: '門', steps: [{ id: 's1', cmd: 'build_schematic', args: { file: d.file, origin: [10, 64, 10] }, on_fail: { default: 'abort' } }] }
  await call('POST', '/app/order', { request_id: 'g0', plan })
  assert.equal((await ended('g0', 'failed')).err.code, 'MISSING_MATERIAL') // no door in her bag
  body.world.inv.oak_door = 1
  await call('POST', '/app/order', { request_id: 'g1', plan })
  await ended('g1', 'done')
  assert.deepEqual(body.started.filter(a => a.cmd === 'place_block').at(-1).args, { item: 'oak_door', pos: [11, 64, 10], state: { facing: 'north' } })
})

test('villagers: the app talks and gives, but a ring needs a yes from the player in the game', async t => {
  const { body, call, heard, ended } = await withApp(t)
  body.world.inv['mca:wedding_ring'] = 1
  body.world.inv.bread = 3
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  body.world.villagers = [{ id: 'u1', name: 'Torben', hearts: 0 }]
  const near = await call('GET', '/app/villagers')
  assert.deepEqual([near.mca, near.villagers[0].name], [true, 'Torben'])
  const step = (cmd, args) => ({ goal: '村民', steps: [{ id: 's1', cmd, args, on_fail: { default: 'abort' } }] })
  await call('POST', '/app/order', { request_id: 'v1', plan: step('villager_talk', { villager: 'Torben' }) })
  assert.equal((await ended('v1', 'done')).steps[0].evidence.dialogue.answers[0].id, 'chat')
  await call('POST', '/app/order', { request_id: 'v2', plan: step('villager_gift', { villager: 'Torben', item: 'bread', count: 2 }) })
  assert.equal((await ended('v2', 'done')).steps[0].evidence.given, 2)
  // A plan cannot confirm by itself
  assert.equal((await call('POST', '/app/order', { request_id: 'v3', plan: step('villager_command', { villager: 'Torben', command: 'execute', confirmed: true }) })).status, 422)
  const ring = step('villager_gift', { villager: 'u1', item: 'mca:wedding_ring' })
  assert.equal((await call('POST', '/app/order', { request_id: 'v4', plan: ring })).order.status, 'waiting_for_yes')
  await heard(/要你點頭：把 wedding_ring 送給 Torben/)
  body.chat('Player1', '多慧，不要')
  await ended('v4', 'declined')
  assert.equal(body.world.inv['mca:wedding_ring'], 1)
  await call('POST', '/app/order', { request_id: 'v5', plan: ring })
  await until(() => body.said.filter(s => /要你點頭/.test(s.text ?? s)).length === 2)
  body.chat('Player1', '多慧，好')
  await ended('v5', 'done')
  assert.equal(body.world.inv['mca:wedding_ring'], undefined)
})

test('villagers: a yes is for the open question only, and work that is given up is a failure', async t => {
  const { body, brain, call, heard, ended } = await withApp(t)
  brain.workCheckMs = 10
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  const send = (id, ...steps) => call('POST', '/app/order', { request_id: id, plan: { goal: '村民', steps: steps.map(([cmd, args], i) => ({ id: 's' + i, cmd, args, on_fail: { default: 'abort' } })) } })
  const confirm = ['villager_answer', { answer: 'confirm' }]
  for (const [question, words] of [['adopt', '收養小孩'], ['procreate', '生小孩'], ['divorce', '離婚']]) {
    body.world.nextQuestion = question
    await send(question, ['villager_answer', { answer: question }])
    await ended(question, 'done')
    assert.equal((await send(question + '2', confirm)).order.status, 'waiting_for_yes')
    await heard(new RegExp('要你點頭：跟 Torben ' + words))
    body.world.nextQuestion = null
    body.chat('Player1', '多慧，好')
    await ended(question + '2', 'done')
  }
  // Hidden behind another step it is not asked, and so not done
  body.world.nextQuestion = 'divorce'
  await send('hidden', ['villager_answer', { answer: 'divorce' }], confirm)
  assert.equal((await ended('hidden', 'failed')).err.code, 'NEEDS_CONFIRMATION')
  // The question changes while the player thinks
  await send('q1', ['villager_answer', { answer: 'divorce' }])
  await ended('q1', 'done')
  await send('q2', confirm)
  await until(() => brain.dialogue?.question === 'divorce')
  brain.dialogue = { ...brain.dialogue, question: 'adopt' }
  body.chat('Player1', '多慧，好')
  assert.equal((await ended('q2', 'failed')).err.code, 'NEEDS_CONFIRMATION')
  // Work
  body.world.villagers = [{ id: 'u1', name: 'Torben', job: 'none' }]
  await send('w1', ['villager_command', { villager: 'Torben', command: 'chopping' }])
  assert.equal((await ended('w1', 'failed')).err.evidence.gave_up, true)
  body.world.villagers[0].job = 'chopping'
  await send('w2', ['villager_command', { villager: 'Torben', command: 'chopping' }])
  assert.equal((await ended('w2', 'done')).steps[0].evidence.job, 'chopping')
})

test('a build that stalls: she steps off the building and goes on, and gives up when that never helps', async t => {
  const { body, brain, call, heard, ended } = await withApp(t)
  brain.stallMs = 60
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  const d = await call('POST', '/app/design', { name: 'box', palette: { C: 'cobblestone', F: 'oak_fence' }, layers: [['CC', 'CC'], ['CF', 'CC']] })
  body.world.inv.oak_fence = 1
  body.world.stuckAt = [...body.world.pos]
  const plan = { goal: '箱', steps: [{ id: 's1', cmd: 'build_schematic', args: { file: d.file, origin: [10, 64, 10] }, on_fail: { default: 'abort' } }] }
  await call('POST', '/app/order', { request_id: 'b1', plan })
  assert.equal((await ended('b1', 'done')).steps[0].evidence.by_hand, 1)
  assert.deepEqual(body.started.find(a => a.cmd === 'goto').args.pos, [8, 64, 8])
  body.world.stuckForever = true
  await call('POST', '/app/order', { request_id: 'b2', plan })
  const { err } = await ended('b2', 'failed')
  assert.deepEqual([err.code, err.evidence.progress.where[0].want], ['STALLED', 'oak_stairs[facing=east]'])
  assert.equal(body.current, null)
})

const step = (id, cmd, args, more) => ({ id, cmd, args, ...more })
const plan = (id, ...steps) => ({ request_id: id, plan: { goal: id, steps } })

test('app: a failed step is reported as failed, "continue" keeps the rest, and unknown items are refused with a hint', async t => {
  const catalog = { search: () => [], wrong: i => (i === 'cross_headstone' ? ['mca:cross_headstone'] : null) }
  const { body, call, heard, ended } = await withApp(t, { catalog })
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  body.world.inv.torch = 2
  const no = await call('POST', '/app/order', plan('x', step('s1', 'craft', { item: 'cross_headstone' })))
  assert.equal(no.status, 422)
  assert.match(no.err.errors[0], /mca:cross_headstone/)
  const ok = plan('Lücke', step('s1', 'place_block', { item: 'oak_door', pos: [3, 64, 3] }, { on_fail: { default: 'continue', by_code: { MISSING_MATERIAL: 'continue' } } }), step('s2', 'place_block', { item: 'torch', pos: [4, 64, 3], facing: 'east', state: { half: 'top' }, climb: true }, { depends_on: ['s1'] }))
  assert.equal((await call('POST', '/app/order', { ...ok, check_only: true })).started, false)
  assert.equal(body.started.length, 0)
  await call('POST', '/app/order', ok)
  const o = await ended('Lücke', 'partly_done')
  assert.deepEqual(o.failed_steps, [{ id: 's1', cmd: 'place_block', code: 'MISSING_MATERIAL' }])
  assert.deepEqual(o.steps_done, ['s2'])
  assert.deepEqual(body.started.at(-1).args, { item: 'torch', pos: [4, 64, 3], state: { half: 'top', facing: 'east' }, climb: true })
  assert.match((await call('POST', '/app/order', plan('y', step('s1', 'place_block', { item: 'torch', pos: [4, 64, 3], state: { open: 'true' } })))).err.errors[0], /state/)
  await heard(/1 步沒做成/)
  await call('POST', '/app/order', plan('dig', step('s1', 'dig_block', { pos: [6, 64, 6] })))
  const dug = (await ended('dig', 'done')).steps[0].evidence
  assert.deepEqual([dug.picked_up, dug.left_on_ground, dug.onGround], [{ white_bed: 1 }, undefined, undefined])
  await call('POST', '/app/order', plan('reg', step('s1', 'register_building', {}, { on_fail: { default: 'abort' } })))
  assert.equal((await ended('reg', 'failed')).err.evidence.result, 'no_door')
  await heard(/沒有門/)
  body.world.building = { type: 'house' }
  await call('POST', '/app/order', plan('reg2', step('s1', 'register_building', {})))
  assert.equal((await ended('reg2', 'done')).steps[0].evidence.building.type, 'house')
  body.failNext.push({ cmd: 'place_block', err: { code: 'NAV_NO_PATH', action: 'ask_player', evidence: { cannotStandOn: 'dirt_path' } } })
  await call('POST', '/app/order', plan('path', step('s1', 'place_block', { item: 'torch', pos: [8, 64, 3] }, { on_fail: { default: 'abort' } })))
  await ended('path', 'failed')
  await heard(/不能放在/)
})

test('what the player really typed: give me wood, what is the problem, hit the cow, protect this building', async t => {
  const { body, brain, call, heard, ended, memory } = await withApp(t)
  body.chat('Player1', '多慧 what are you doing')
  await heard(/沒在忙/)
  body.chat('Player1', "what's the problem now?")
  await heard(/沒有遇到問題/)
  body.world.table = true
  body.chat('Player1', 'give me 3 woods')
  await heard(/我去弄 3 個木頭給你/)
  await until(() => body.started.some(a => a.cmd === 'give_item'))
  assert.equal(body.started.find(a => a.cmd === 'give_item').args.count, 3)
  body.world.inv.bread = 9
  body.chat('Player1', '給我 2 個麵包')
  await heard(/拿給你/)
  await until(() => body.world.inv.bread === 7)
  body.world.mobs = [{ type: 'cow', drops: { beef: 2 } }]
  body.chat('Player1', 'hit the cow')
  await heard(/去打牛/)
  await heard(/打倒牛了/)
  body.chat('Player1', '打那隻牛')
  await heard(/附近找不到牛/)
  await call('POST', '/app/order', plan('fence', step('s1', 'place_block', { item: 'oak_fence', pos: [3, 64, 3] }, { on_fail: { default: 'continue', by_code: { MISSING_MATERIAL: 'continue' } } })))
  await ended('fence', 'partly_done')
  assert.match(memory.results.at(-1), /1 步沒做成/)
  body.chat('Player1', '剛剛怎麼了')
  await heard(/「fence」沒全部做成：放方塊 oak fence，還缺oak fence 1 個/)
  // A house of planks with a log at a corner and a tree next to it, 3 blocks from another house
  const inside = ([x, y, z], [a, b]) => [x, y, z].every((v, i) => v >= a[i] && v <= b[i])
  body.world.blocks = p => (inside(p, [[2, 63, 2], [8, 67, 9]]) && !inside(p, [[3, 64, 3], [7, 66, 8]]) ? 'oak_planks' : inside(p, [[9, 64, 9], [9, 70, 9]]) ? 'oak_log' : inside(p, [[12, 62, 2], [15, 66, 9]]) ? 'cobblestone' : inside(p, [[9, 63, 4], [11, 63, 4]]) ? 'cobblestone' : p[1] < 64 ? 'grass_block' : 'air') // and a road between them
  body.chat('Player1', '把這棟建築設為保護區')
  await heard(/這棟是保護區了/)
  assert.deepEqual([memory.protectedAreas[0].min, memory.protectedAreas[0].max], [[2, 63, 2], [9, 67, 9]])
  assert.equal(brain.arbiter.current, null)
})

test('five pearls are counted in the bag, then handed over', async t => {
  const { body, heard } = await withApp(t)
  body.world.mobs = Array.from({ length: 9 }, (_, i) => ({ type: 'enderman', drops: i % 2 ? { ender_pearl: 1 } : {} }))
  body.chat('Player1', '多慧，去打兩個珍珠給我')
  await heard(/很容易死，我還缺鐵劍、鐵裝、食物。/)
  body.chat('Player1', '不要')
  await heard(/先不去/)
  assert.equal(body.started.length, 0)
  Object.assign(body.world.inv, { diamond_sword: 1, iron_helmet: 1, iron_chestplate: 1, iron_leggings: 1, bread: 5 })
  body.chat('Player1', '多慧，去打兩個珍珠給我')
  await heard(/我還缺鐵靴子。/)
  body.world.inv.iron_boots = 1
  body.chat('Player1', '多慧，去打兩個珍珠給我')
  await heard(/我去打 2 個終界珍珠。.*有可能死掉/)
  await until(() => body.started.some(a => a.cmd === 'give_item'), 8000)
  assert.equal(body.started.filter(a => a.cmd === 'attack').length, 4)
  const give = body.started.find(a => a.cmd === 'give_item').args
  assert.deepEqual([give.item, give.count, give.player], ['ender_pearl', 2, 'Player1'])
})

test('a new adventurer: she goes and asks, asks first, or lets it be, as the player wants', async t => {
  const { body, brain, memory, heard } = await withApp(t)
  const asked = () => body.started.filter(a => a.cmd === 'villager_answer').length
  const guest = n => ({ id: `guest-${n}`, name: `Guest${n}`, profession: 'adventurer', hearts: 0, pos: [3, 64, 3] })
  body.world.village = { population: 2, maxPopulation: 5, buildings: [] }
  body.chat('Player1', '多慧，村子還缺幾張床')
  await heard(/2 個人、5 張床，還能再住 3 個人/)
  body.world.villagers = [guest(1)]
  brain.housekeeping()
  await heard(/來了一位冒險者Guest1，我去邀請/)
  await heard(/Guest1答應留在村子了/)
  brain.housekeeping() // known by now
  body.chat('Player1', '多慧，看到冒險者先問我')
  await heard(/我先問你/)
  body.world.villagers = [guest(2)]
  brain.housekeeping()
  await heard(/Guest2，要我去邀請/)
  assert.equal(asked(), 1)
  body.chat('Player1', '不要')
  await heard(/好，不邀請/)
  body.world.villagers = [guest(3)]
  brain.housekeeping()
  await heard(/Guest3，要我去邀請/)
  body.world.stayAnswer = 'fail'
  body.chat('Player1', '好')
  await heard(/Guest3說還是想去冒險/)
  assert.equal(asked(), 2)
  body.chat('Player1', '多慧，不要自動邀請冒險者')
  await heard(/不會自己去邀請/)
  body.world.villagers = [guest(4)]
  brain.housekeeping()
  await wait(100)
  assert.ok(!memory.world.adventurers['guest-4'])
  assert.equal(asked(), 2)
})

test('a no while she is on her way to an adventurer calls it off, and she follows again', async t => {
  const { body, brain, heard, arbiter } = await withApp(t)
  body.chat('Player1', '多慧，跟著我')
  await until(() => arbiter.base)
  body.world.village = { population: 2, maxPopulation: 5, buildings: [] }
  body.world.villagers = [{ id: 'guest-1', name: 'Guest1', profession: 'adventurer', hearts: 0, pos: [60, 64, 3] }]
  body.stepMs = 200
  brain.housekeeping()
  await heard(/Guest1，我去邀請/)
  body.chat('Player1', '不要')
  await heard(/好，不邀請了/)
  await wait(100)
  assert.equal(arbiter.current, null)
  assert.equal(arbiter.base?.player, 'Player1')
  assert.equal(body.started.filter(a => a.cmd === 'villager_answer').length, 0)
})

test('attack with the bow, that one, a villager by name, and never a player', async t => {
  const { body, call, heard } = await withApp(t)
  const sent = () => body.started.filter(a => a.cmd === 'attack').map(a => a.args)
  body.world.mobs = [{ type: 'wither' }, { type: 'sheep' }, { type: 'sheep' }, { type: 'pig', looked: true }, { type: 'mca:male_villager', uuid: 'u-torben' }]
  body.world.villagers = [{ id: 'u-torben', name: 'Torben', pos: [3, 64, 3] }]
  body.danger('hostile', 'start') // a wither nearby must not make her wait
  body.reflex = null
  body.chat('Player1', '多慧，用弓箭攻擊那隻凋零怪')
  await heard(/我用弓箭打凋零怪/)
  await heard(/打倒凋零怪了/)
  assert.deepEqual(sent()[0], { target: 'wither', player: 'Player1', weapon: 'bow', count: 1, timeoutSec: 600 })
  body.danger('hostile', 'end')
  body.chat('Player1', '去殺兩隻羊')
  await heard(/打倒 2 隻綿羊了/)
  body.chat('Player1', '打牠')
  await heard(/打倒豬了/)
  assert.equal(sent().at(-1).target, undefined)
  body.world.mobs.push({ type: 'cow' })
  assert.equal((await call('GET', '/app/entities?range=20')).body?.entities?.length ?? (await call('GET', '/app/entities')).entities.length, 2)
  body.chat('Player1', '殺兩隻牛')
  await heard(/打倒 1 隻，附近找不到牛了/)
  body.chat('Player1', '打村民')
  await heard(/哪一位/)
  body.chat('Player1', '打玩家')
  await heard(/不打玩家/)
  const before = sent().length
  body.chat('Player1', '打 Torben')
  await heard(/去打Torben/)
  await heard(/打倒Torben了/)
  assert.deepEqual([sent().length - before, sent().at(-1).target, sent().at(-1).confirmed], [1, 'u-torben', true])
  body.world.mobs = [{ type: 'pig', looked: true }]
  body.chat('Player1', '打那隻', { lookEntity: { type: 'mca:male_villager', name: 'Torben', refuse: 'villager' } })
  await heard(/那是Torben，真的要打就說「打Torben」/)
  body.chat('Player1', '打那隻', { lookEntity: { type: 'cat', name: 'Cat', refuse: 'pet' } })
  await heard(/有主人的寵物/)
  // A plan from the app needs a yes in the game for a villager
  body.world.mobs = [{ type: 'mca:male_villager', uuid: 'u-torben' }]
  body.world.villagers[0].id = 'u-torben'
  const r = await call('POST', '/app/order', plan('hunt', step('s1', 'attack', { target: 'villager' })))
  assert.equal(r.status, 422)
})

test('shut in: she walks out and tries again, but digs nothing in a protected area', async t => {
  const { body, brain, call, ended, memory } = await withApp(t)
  body.world.inv.dirt = 5
  body.chat('Player1', '多慧你好')
  await until(() => body.said.length)
  body.failNext.push({ cmd: 'place_block', err: { code: 'NAV_NO_PATH', action: 'ask_player', evidence: { shutIn: true } } })
  await call('POST', '/app/order', plan('shut', step('s1', 'place_block', { item: 'dirt', pos: [3, 64, 3] })))
  await ended('shut', 'done')
  assert.deepEqual(body.started.map(a => a.cmd), ['place_block', 'goto', 'place_block'])
  assert.equal(body.started[1].args.breakOut, undefined)
  body.world.inv.dirt = 5
  body.chat('Player1', '多慧給我一個泥土')
  await until(() => body.started.at(-1).cmd === 'give_item')
  assert.equal(body.started.at(-1).args.breakOut, true)
  await until(() => !body.current)
  memory.protect('家', [-5, 60, -5], [5, 70, 5], 'overworld')
  body.chat('Player1', '多慧過來')
  await until(() => body.started.at(-1).cmd === 'come')
  assert.equal(body.started.at(-1).args.breakOut, false)
  await until(() => !body.current)
  body.world.inv.dirt = 5
  body.chat('Player1', '多慧給我一個泥土')
  await until(() => body.started.at(-1).cmd === 'give_item')
  assert.equal(body.started.at(-1).args.breakOut, false)
  await until(() => !body.current)
  body.chat('Player1', '跟著我一起打')
  await until(() => body.current?.cmd === 'follow')
  assert.deepEqual(body.current.args, { player: 'Player1', breakOut: false })
  brain.arbiter.halt()
})

test('guard: stays with the player until they say stop, and stop needs no name', async t => {
  const { body, brain, heard } = await withApp(t)
  body.chat('Player1', '多慧，跟著我')
  await heard(/我跟著你，你打什麼我就跟著打/)
  await until(() => body.current?.cmd === 'follow')
  assert.deepEqual(body.current.args, { player: 'Player1' })
  body.chat('Player1', '你在做什麼')
  await heard(/我跟著 Player1，你打什麼/)
  body.world.mobs = [{ type: 'cow' }]
  body.chat('Player1', '打那隻牛')
  await heard(/打倒牛了/)
  await until(() => body.current?.cmd === 'follow') // and back to following
  body.chat('Player1', '別打了')
  await heard(/不打了，我還是跟著你/)
  await until(() => body.current?.args.guard === false)
  body.chat('Player1', '跟著我一起打')
  await until(() => body.current?.cmd === 'follow' && body.current.args.guard === undefined)
  brain.addressing.close('Player1')
  body.chat('Player1', '停')
  await until(() => !body.current)
  assert.equal(brain.arbiter.base, null)
  // A fight the body began itself has no action, but must end as well
  const cancels = () => body.requests.filter(r => r.path === '/actions/current/cancel').length
  const before = cancels()
  body.danger('reaper', 'start')
  await until(() => brain.arbiter.inDanger)
  brain.addressing.close('Player1')
  body.chat('Player1', '別打了')
  await until(() => cancels() === before + 1)
})

test('app: a villager who walked off is looked for where they were seen, and a gift tells what it changed', async t => {
  const { body, call, heard, ended } = await withApp(t)
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  body.world.inv.golden_apple = 3
  body.world.villagers = [{ id: 'u1', name: 'Ilse', pos: [30, 64, 0], hearts: 0 }]
  await call('GET', '/app/villagers')
  body.world.villagers = []
  const gone = { code: 'NO_VILLAGER', action: 'ask_player', retryable: false, msg: 'the villager is gone', evidence: {} }
  body.failNext.push({ cmd: 'villager_gift', err: gone })
  await call('POST', '/app/order', plan('g1', step('s1', 'villager_gift', { villager: 'Ilse', item: 'golden_apple' })))
  const e = (await ended('g1', 'done')).steps[0].evidence
  assert.deepEqual([e.accepted, e.given], [true, 1])
  assert.deepEqual(body.started.find(a => a.cmd === 'goto').args.pos, [30, 64, 0])
  body.failNext.push({ cmd: 'villager_gift', err: gone }, { cmd: 'villager_gift', err: gone })
  await call('POST', '/app/order', plan('g2', step('s1', 'villager_gift', { villager: 'u1', item: 'golden_apple' }, { on_fail: { default: 'skip' } })))
  const o = await ended('g2', 'partly_done')
  assert.deepEqual(o.steps[0].tries[0].err.evidence.last_seen.pos, [30, 64, 0])
  assert.equal(body.world.inv.golden_apple, 2)
})

test('app: orders survive a restart of the brain, and a plan that was cut off goes on', async t => {
  const a = await withApp(t)
  a.body.chat('Player1', '多慧')
  await a.heard(/怎麼了/)
  await a.call('POST', '/app/order', logs('old'))
  await a.ended('old', 'done')
  await a.call('POST', '/app/order', plan('cut', step('s1', 'gather', { item: 'log', count: 2 }), step('s2', 'gather', { item: 'log', count: 600 })))
  await until(() => a.memory.world.activePlan?.done.includes('s1'))
  a.memory.flush()
  const memory = new Memory({ dir: a.dir, botId: a.memory.world.botId, worldId: a.memory.world.worldId, bodyPack: a.memory.world.bodyPack })
  assert.deepEqual(memory.world.orders.map(o => [o.id, o.status]), [['old', 'done'], ['cut', 'running']])
  const aside = { kind: 'plan', traceId: 'cut', title: 'cut', status: 'suspended', saved: memory.world.activePlan }
  let resumed = 0
  const brain = { memory, arbiter: { suspended: aside }, resumePlan: () => { resumed++; return aside } }
  const app = new AppLink({ brain, caps: loadCapabilities('vanilla').l2, schematicsDir: a.dir, catalog: new Catalog([]) })
  assert.equal((await app.handle('POST /app/resume', { request_id: 'old' })).body.err.code, 'OTHER_PLAN')
  const r = await app.handle('POST /app/resume', { request_id: 'cut' })
  assert.deepEqual([resumed, r.body.order.status, r.body.order.steps_done], [1, 'suspended', ['s1']])
  const lost = new AppLink({ brain: { memory: { ...memory, save() {}, world: { orders: [{ id: 'q', plan: aside.saved.plan, status: 'queued' }] } }, arbiter: {} }, caps: new Map(), schematicsDir: a.dir, catalog: new Catalog([]) })
  assert.equal((await lost.handle('POST /app/resume', {})).body.err.code, 'NOTHING_PUT_ASIDE')
})

test('app: a plan that was stopped goes on with resume, and far places are reached in stretches', async t => {
  const { body, call, heard, ended } = await withApp(t)
  body.chat('Player1', '多慧')
  await heard(/怎麼了/)
  await call('POST', '/app/order', plan('r1', step('s1', 'gather', { item: 'log', count: 40 })))
  await until(() => (body.world.inv.oak_log ?? 0) > 2)
  await call('POST', '/app/stop', { mode: 'stop' })
  await until(() => !body.current)
  assert.equal((await call('GET', '/app/state')).put_aside_request_id, 'r1')
  assert.equal((await call('POST', '/app/resume', {})).resumed, 'r1')
  await ended('r1', 'done')
  assert.equal(body.world.inv.oak_log, 40)
  body.failNext.push({ cmd: 'goto', err: { code: 'NAV_NO_PATH', action: 'ask_player', retryable: false, msg: 'no path', evidence: {} } })
  await call('POST', '/app/order', plan('far', step('s1', 'goto', { pos: [200, 64, 0] })))
  await ended('far', 'done')
  assert.deepEqual(body.started.filter(a => a.cmd === 'goto').map(a => a.args.pos[0]), [200, 80, 160, 200])
})

test('a fight that never ends is told to the player, because her walk waits for it', async t => {
  const { body, brain } = await setup(t)
  brain.stuckFightMs = 50
  body.danger('hostile', 'start', 'fighting spider')
  await until(() => body.said.some(s => /一直打不到那隻蜘蛛/.test(s)))
  const n = body.said.length
  body.danger('hostile', 'end')
  body.danger('hostile', 'start', 'fighting zombie')
  body.danger('hostile', 'end')
  await wait(120)
  assert.equal(body.said.length, n)
})
test('running off to heal is told once, not at every step', async t => {
  const { body, brain } = await setup(t)
  body.danger('hostile', 'start', 'fighting zombie')
  body.danger('hostile', 'end')
  body.danger('low_hp', 'start', 'running from zombie')
  await until(() => body.said.some(s => /快沒血了，先躲開那隻殭屍/.test(s)))
  body.danger('low_hp', 'end')
  body.danger('low_hp', 'start', 'eating away from zombie')
  body.danger('low_hp', 'end')
  await wait(50)
  assert.equal(body.said.filter(s => /快沒血了/.test(s)).length, 1)
  assert.equal(brain.arbiter.inDanger, false) // "come here" still works while she heals
  brain.hpToldAt = -Infinity
  body.danger('low_hp', 'start', 'walling in')
  await until(() => body.said.some(s => /用方塊把自己圍起來/.test(s)))
})
test('"該送誰什麼" is answered from the gift book, and without one she says why not', async t => {
  const asked = []
  const gifts = {
    ready: true,
    async read(player, vs) { asked.push([player, vs.map(v => v.name)]); return vs.map(v => ({ ...v, hearts: 3, home: 1, queue: [] })) },
    async inventory() { return { gold_ingot: 2 } },
    best: (r, have) => (have ? [{ item: 'gold_ingot', hearts: 8, have: 2 }] : []),
  }
  const { body } = await setup(t, { gifts })
  body.world.villagers = [{ id: 'u1', name: 'Ilse', pos: [3, 64, 0], hearts: 0, text: { profession: '農夫' } }]
  body.chat('Player1', '多慧，該送誰什麼？')
  await until(() => body.said.some(s => /Ilse（農夫）現在 3，送金錠約 \+8/.test(s)))
  assert.deepEqual(asked, [['Player1', ['Ilse']]])
  gifts.ready = false
  body.chat('Player1', '多慧，好感多少')
  await until(() => body.said.some(s => /看不到村民的好感/.test(s)))
})
test('a named chest that is full: she puts the rest into a known chest next to it', async t => {
  const { body, call, ended, memory } = await withApp(t)
  body.chat('Player1', '多慧你好')
  await until(() => body.said.length)
  body.addChest([3, 64, 3], { dirt: 5 }, { size: 10 })
  body.addChest([6, 64, 3], {})
  memory.updateChest({ pos: [6, 64, 3], items: {}, full: false })
  body.world.inv.cobblestone = 20
  await call('POST', '/app/order', plan('st', step('s1', 'store', { pos: [3, 64, 3], item: 'cobblestone', count: 20 })))
  await ended('st', 'done')
  assert.equal(body.world.chests['6,64,3'].items.cobblestone, 15)
  assert.equal(body.world.inv.cobblestone ?? 0, 0)
})
test('harvest: heard in Chinese and English, the field is where the player is, and protected areas go along', async t => {
  const { body, brain, memory, heard } = await setup(t)
  body.world.crops = [{ crop: 'wheat', ripe: true, pos: [3, 64, 3] }, { crop: 'wheat', ripe: true, pos: [3, 64, 4] }, { crop: 'carrots', ripe: false, pos: [4, 64, 4] }]
  body.chat('Player1', '多慧，去收小麥')
  await heard(/好，我去收小麥，收完會補種/)
  await heard(/收好了，收了小麥 2 株，補種了 2 株/)
  assert.equal(body.started.at(-1).cmd, 'harvest')
  assert.deepEqual([body.started.at(-1).args.crop, body.started.at(-1).args.range], ['wheat', 24])
  body.chat('Player1', '多慧，收紅蘿蔔')
  await heard(/附近沒有熟的紅蘿蔔，還有 1 株沒長好/)
  memory.protect('家', [-5, 60, -5], [1, 70, 1], 'overworld')
  body.world.crops[0].ripe = true
  brain.addressing.close('Player1')
  const before = body.started.length
  body.chat('Player1', '多慧幫忙種田')
  await until(() => body.started.length > before && body.started.at(-1).cmd === 'harvest')
  assert.deepEqual(body.started.at(-1).args.avoid, [{ min: [-5, 60, -5], max: [1, 70, 1] }])
  assert.equal(body.started.at(-1).args.crop, undefined)
})

test('a place is written down with its world, put right when said again, and never where she stands herself', async t => {
  const { body, memory, heard } = await setup(t, { answers: { 牧場: { route: 'direct', ack: '記住了', calls: ['set_waypoint 牧場'] } } })
  body.world.dim = 'the_nether'
  body.chat('Player1', '多慧，記住這裡是扭曲森林')
  await heard(/^記住了，「扭曲森林」在 5, 64, 5/)
  assert.deepEqual([memory.world.waypoints.扭曲森林.pos, memory.world.waypoints.扭曲森林.dim], [[5, 64, 5], 'the_nether'])
  body.world.players.Player1 = [8, 64, 8]
  body.chat('Player1', '多慧，把這裡記成扭曲森林')
  await heard(/^記住了，「扭曲森林」改成 8, 64, 8/)
  body.world.players = {}
  body.said.length = 0
  body.chat('Player1', '多慧，記住這裡是礦坑', { pos: null })
  await heard(/我看不到你/)
  body.said.length = 0
  body.chat('Player1', '多慧，這邊以後叫牧場', { pos: null })
  await heard(/我看不到你/)
  assert.deepEqual(Object.keys(memory.world.waypoints), ['扭曲森林'])
})
