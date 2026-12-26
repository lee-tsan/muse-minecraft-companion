// The whole of Dahye in the real game: a test player types in the chat, and the server says what really happened.
// Needs `gradlew runServer`, `runDahye` and `runTester` (see README.md), and Ollama for the local model.
//   node tests/ingame.mjs [part of a case name ...]
// The brain runs as its own process with a throwaway data folder. What it decided is in <folder>/dahye/traces.jsonl.
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../orchestrator/config.js'
import { Bridge, Rcon, check, runCases, sleep } from '../bridge-mod/test/harness.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const rcon = await Rcon.connect()
const dahye = new Bridge()
const tester = new Bridge(path.join(root, 'bridge-mod/run/tester/bridge.env'))
await dahye.listen()
await tester.listen()

const X = 3000, Y = 150, Z = 2300 // a flat stone field in the air
const at = (dx, dy, dz) => [X + dx, Y + dy, Z + dz]
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dahye-ingame-'))
console.log('data in', dataDir)

let brain
async function startBrain() {
  brain = spawn(process.execPath, [path.join(root, 'orchestrator/index.js')], { cwd: root, env: { ...process.env, DATA_DIR: dataDir, WORLD_ID: 'ingame-test', SERVER_PROPERTIES: path.join(root, 'bridge-mod/run/server/server.properties') }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  brain.stdout.on('data', d => (out += d))
  brain.stderr.on('data', d => (out += d))
  const end = Date.now() + 60000
  while (!out.includes('"l1_ready"')) {
    if (brain.exitCode !== null || Date.now() > end) throw new Error(`the brain did not start: ${out.slice(-500)}`)
    await sleep(100)
  }
}
process.on('exit', () => brain?.kill())

/** What the test player hears from Dahye after `since`. */
const heard = since => tester.events.filter(e => e.type === 'chat' && e.data.sender === 'Dahye' && e.at >= since)
const say = async text => {
  await sleep(1100) // the server kicks players who type too fast
  const t = Date.now()
  const r = await tester.post('/say', { text })
  check(r.ok, `the test player could not speak: ${JSON.stringify(r)}`)
  return t
}
const until = async (what, fn, sec) => {
  const t = Date.now()
  for (;;) {
    const r = await fn()
    if (r) return r
    if (Date.now() - t > sec * 1000) throw new Error(`${what}: not within ${sec} s; she said ${JSON.stringify(heard(t - 30000).map(e => e.data.text))}; state ${JSON.stringify(await dahye.get('/state'))}`)
    await sleep(100)
  }
}
const hears = (re, since, sec = 15) => until(`to hear ${re}`, () => heard(since).find(e => re.test(e.data.text)), sec)
const has = async (player, item) => Number(/Found (\d+)/.exec(await rcon.run(`clear ${player} minecraft:${item} 0`))?.[1] ?? 0)
const chestHas = async (p, item) => [...(await rcon.run(`data get block ${p.join(' ')} Items`)).matchAll(/\{[^{}]*\}/g)]
  .filter(m => m[0].includes(`"minecraft:${item}"`)).reduce((sum, m) => sum + Number(/count: (\d+)/.exec(m[0])[1]), 0)
const block = async (p, what) => {
  await rcon.run(`setblock ${p.join(' ')} minecraft:${what}`)
  await sleep(150)
}
const apart = async () => {
  const [a, b] = [(await dahye.get('/state')).pos, (await tester.get('/state')).pos]
  return a && b ? Math.hypot(a[0] - b[0], a[2] - b[2]) : Infinity
}
const trees = async () => {
  for (const [dx, dz] of [[6, 6], [9, -6], [-8, 7], [-6, -8]]) await rcon.run(`setblock ${X + dx} ${Y - 1} ${Z + dz} minecraft:dirt`, `fill ${X + dx} ${Y} ${Z + dz} ${X + dx} ${Y + 3} ${Z + dz} minecraft:oak_log`)
  await rcon.run('give Dahye minecraft:iron_axe')
  await sleep(400)
}
/** Takes jobs from the real mailbox over HTTP, as Muse's scripts do. */
function pretendMuse(think) {
  const env = loadConfig().l2
  const url = `http://127.0.0.1:${env.port}/l2/jobs`
  const headers = { authorization: `Bearer ${env.token}`, 'content-type': 'application/json' }
  let on = true
  ;(async () => {
    for (; on; await sleep(500)) {
      const r = await fetch(`${url}/pending?claim_id=t${Date.now()}`, { headers }).catch(() => null)
      if (r?.status !== 200) continue
      const { request_id, lease_id, job } = await r.json()
      const back = await fetch(`${url}/${request_id}/result`, { method: 'POST', headers, body: JSON.stringify({ request_id, lease_id, result: think(job) }) })
      if (!back.ok) console.log('refused:', await back.text())
    }
  })()
  return () => { on = false }
}
const ms = (since, e) => `${e.at - since} ms`
/** What the Muse app does: calls the /app routes. */
async function app(method, route, body) {
  const { port, token } = loadConfig().l2
  const r = await fetch(`http://127.0.0.1:${port}/app/${route}`, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) })
  return { status: r.status, ...(await r.json()) }
}
const order = async (id, plan) => {
  const r = await app('POST', 'order', { request_id: id, plan })
  check(r.ok, JSON.stringify(r))
  return async () => {
    for (const end = Date.now() + 180000; Date.now() < end; await sleep(1500)) { // the mailbox allows few calls per minute
      const o = (await app('GET', 'state')).orders?.find(x => x.request_id === id)
      if (o && ['done', 'partial', 'failed', 'cancelled'].includes(o.status)) return o
    }
    throw new Error(`order ${id} did not end`)
  }
}

await runCases({
  async 'come: answers at once and arrives'() {
    await rcon.run(`tp Tester ${X - 18} ${Y} ${Z}`)
    await sleep(500)
    const t = await say('DH，過來')
    const a = await hears(/./, t)
    await until('her to arrive', async () => await apart() <= 3.5, 20)
    return `answer after ${ms(t, a)}, there after ${((Date.now() - t) / 1000).toFixed(1)} s`
  },
  async 'follow, then stop'() {
    const t = await say('DH，跟著我')
    await until('her to follow', async () => (await dahye.get('/state')).action, 8)
    await tester.post('/actions', { actionId: `t${t}`, cmd: 'goto', args: { pos: at(18, 0, 14) } })
    await sleep(8000)
    const d = await apart()
    check(d <= 6, `${d} blocks behind`)
    const t2 = await say('停')
    await until('her to stop', async () => !(await dahye.get('/state')).action, 5)
    return `${d.toFixed(1)} blocks behind, stopped ${Date.now() - t2} ms after the order`
  },
  async 'gather, asked through the model'() {
    await trees()
    const t = await say('DH，幫我砍 10 個木頭')
    const a = await hears(/./, t)
    await until('10 logs', async () => await has('Dahye', 'oak_log') >= 10, 60)
    const r = await hears(/採到|好了/, t, 8)
    return `answer "${a.data.text}" after ${ms(t, a)}, report "${r.data.text}" after ${((r.at - t) / 1000).toFixed(1)} s`
  },
  async 'stop, stock question, go on'() {
    await trees()
    const t = await say('DH，去砍 12 個木頭')
    await until('3 logs', async () => await has('Dahye', 'oak_log') >= 3, 40)
    const q = await say('DH，妳身上有幾個木頭？')
    const a = await hears(/\d/, q, 6)
    check((await dahye.get('/state')).action, 'the question stopped the work')
    await say('停')
    await until('her to stop', async () => !(await dahye.get('/state')).action, 4)
    await sleep(1500) // what is lying around may still be picked up
    const had = await has('Dahye', 'oak_log')
    await say('DH，繼續')
    const r = await hears(/採到/, t, 60)
    return `stock "${a.data.text}" after ${ms(q, a)}, stopped at ${had}, then "${r.data.text}", has ${await has('Dahye', 'oak_log')}`
  },
  async 'takes from a large chest and hands it over'() {
    const c = at(-4, 0, 3)
    await block(c, 'chest[facing=north,type=left]')
    await block(at(-3, 0, 3), 'chest[facing=north,type=right]')
    await rcon.run(`item replace block ${at(-3, 0, 3).join(' ')} container.0 with minecraft:torch 40`)
    const t = await say('DH，從箱子拿 10 個火把給我')
    await until('10 torches with the test player', async () => await has('Tester', 'torch') >= 10, 40)
    await sleep(500)
    check(await chestHas(at(-3, 0, 3), 'torch') + await chestHas(c, 'torch') === 30, 'wrong amount left')
    const q = await say('DH，倉庫還有多少火把？')
    const a = await hears(/30/, q, 6)
    return `${((Date.now() - t) / 1000).toFixed(1)} s, stock "${a.data.text}"`
  },
  async 'puts her things away'() {
    await block(at(5, 0, 0), 'chest')
    await rcon.run('give Dahye minecraft:cobblestone 50', 'give Dahye minecraft:iron_pickaxe', `tp Tester ${X + 4} ${Y} ${Z + 3}`)
    await sleep(500)
    const t = await say('DH，把鵝卵石放進箱子')
    await until('the chest to be filled', async () => await chestHas(at(5, 0, 0), 'cobblestone') === 50, 30)
    const r = await hears(/放好/, t, 6)
    check(await has('Dahye', 'iron_pickaxe') === 1, 'the pickaxe is gone')
    return `"${r.data.text}"`
  },
  async 'makes a tool from what she carries'() {
    await rcon.run('give Dahye minecraft:oak_log 4', 'give Dahye minecraft:cobblestone 8')
    await sleep(500)
    const t = await say('DH，做一把石鎬')
    await until('the pickaxe', async () => await has('Dahye', 'stone_pickaxe') >= 1, 40)
    const r = await hears(/準備好|好了/, t, 8)
    return `${((r.at - t) / 1000).toFixed(1)} s, "${r.data.text}"`
  },
  async 'smelts, and goes on with what is in the furnace'() {
    await block(at(3, 0, 0), 'furnace')
    await rcon.run('give Dahye minecraft:raw_iron 3', 'give Dahye minecraft:coal 4')
    await sleep(500)
    const t = await say('DH，把鐵礦燒成 3 個鐵錠')
    await until('the furnace to be filled', async () => await has('Dahye', 'raw_iron') === 0, 25)
    await sleep(1000)
    await say('停')
    await until('her to stop', async () => !(await dahye.get('/state')).action, 4)
    await say('DH，繼續')
    await until('3 ingots', async () => await has('Dahye', 'iron_ingot') === 3, 50)
    const r = await hears(/燒好/, t, 6)
    return `"${r.data.text}" after ${((r.at - t) / 1000).toFixed(1)} s`
  },
  async 'says what is missing, and that nobody can plan'() {
    const t = await say('DH，做一把鑽石鎬')
    const r = await until('an explanation', () => heard(t).find(e => /缺|沒有|不夠|規劃|不能/.test(e.data.text)), 20)
    return `"${heard(t).map(e => e.data.text).join(' / ')}" (${ms(t, r)})`
  },
  async 'a fight in the middle of work'() {
    await trees()
    await rcon.run('give Dahye minecraft:iron_sword', 'difficulty easy')
    const t = await say('DH，砍 10 個木頭')
    await until('2 logs', async () => await has('Dahye', 'oak_log') >= 2, 40)
    await rcon.run('execute at Dahye run summon minecraft:husk ~4 ~ ~ {PersistenceRequired:1b}')
    await dahye.waitFor('danger', e => e.type === 'danger' && e.data.phase === 'start', 15000)
    await dahye.waitFor('the end of it', e => e.type === 'danger' && e.data.phase === 'end', 30000)
    const r = await hears(/採到/, t, 60)
    return `"${r.data.text}"`
  },
  async 'death is admitted and ends the work'() {
    await trees()
    const t = await say('DH，砍 12 個木頭')
    await until('her to start', async () => (await dahye.get('/state')).action, 10)
    await rcon.run('kill Dahye')
    const r = await hears(/死/, t, 12)
    await sleep(1500)
    const s = await dahye.get('/state')
    check(s.inWorld && !s.action, JSON.stringify(s))
    return `"${r.data.text}"`
  },
  async 'a restarted brain takes over from the old one'() {
    await trees()
    await say('DH，砍 12 個木頭')
    const old = await until('her to start', async () => (await dahye.get('/state')).action, 10)
    brain.kill()
    await sleep(500)
    check((await dahye.get('/state')).action === old, 'the body stopped by itself')
    await startBrain()
    await until('the old action to be stopped', async () => (await dahye.get('/state')).action !== old, 10)
    const t = await say('DH，過來')
    await hears(/./, t)
    await until('her to arrive', async () => await apart() <= 3.5, 20)
  },
  async 'a chest without enough wood: fetches the rest'() {
    await trees()
    await rcon.run('give Dahye minecraft:birch_log 1')
    const t = await say('DH，做一個箱子')
    await until('the chest', async () => await has('Dahye', 'chest') >= 1, 60)
    const r = await hears(/準備好/, t, 6)
    return `${((r.at - t) / 1000).toFixed(1)} s: ${heard(t).map(e => e.data.text).join(' / ')}`
  },
  async 'a stone pickaxe from nothing'() {
    // On natural ground: from the field in the air she would jump into the sea below for stone
    await rcon.run('clear Dahye', 'tp Dahye 12 73 24', 'tp Tester 14 73 24')
    await sleep(3000)
    const t = await say('DH，做一把石鎬')
    await until('the pickaxe', async () => await has('Dahye', 'stone_pickaxe') >= 1, 90)
    return `${((Date.now() - t) / 1000).toFixed(1)} s: ${heard(t).map(e => e.data.text).join(' / ')}`
  },
  async 'far away: finds the player and hands something over'() {
    await rcon.run('clear Dahye', 'tp Dahye 12 73 24', 'tp Tester 12 73 30', 'execute in overworld run spreadplayers 20 -130 1 15 false Tester', 'give Dahye minecraft:bread 3')
    // On dry land, or the bread floats away, and not on a tree, where she cannot go
    for (let i = 0; i < 20 && /passed/.test(await rcon.run('execute at Tester if block ~ ~-1 ~ #minecraft:leaves')); i++) await rcon.run('execute in overworld run spreadplayers 20 -130 1 15 false Tester')
    await sleep(4000)
    const t = await say('DH，把麵包給我')
    await hears(/你離我 \d+ 格/, t, 6)
    await until('the bread with the player', async () => await has('Tester', 'bread') >= 3, 75)
    return `${((Date.now() - t) / 1000).toFixed(1)} s: ${heard(t).map(e => e.data.text).join(' / ')}`
  },
  async 'another dimension: says so, and goes to coordinates'() {
    await rcon.run('gamemode spectator Tester', `execute in minecraft:the_nether run tp Tester 0 100 0`)
    await sleep(2500)
    const t = await say('DH，過來')
    await hears(/你在地獄/, t, 6)
    const t2 = await say(`DH，去 ${X + 12} ${Y} ${Z + 10}`)
    await until('her to be there', async () => { const p = (await dahye.get('/state')).pos; return Math.hypot(p[0] - X - 12, p[2] - Z - 10) <= 4 }, 20)
    check(!heard(t).some(e => e.data.text === '來了'), 'she said she was coming')
    return `there after ${((Date.now() - t2) / 1000).toFixed(1)} s: ${heard(t).map(e => e.data.text).join(' / ')}`
  },
  async 'the name 多慧 asks Muse (played by this test)'() {
    await trees()
    const stop = pretendMuse(job => (/木頭/.test(job.goal_text)
      ? { reply: null, plan: { ...job.result_template.plan, goal: '木頭', say_before: '我來弄', report_ok: '兩步都做完了', report_partial: '卡住', report_fail: '失敗', steps: [
          { id: 's1', cmd: 'gather', args: { item: 'log', count: 3 }, verify: { type: 'inv_gte', item: 'log', n: 3 } },
          { id: 's2', depends_on: ['s1'], cmd: 'give_item', args: { player: 'Tester', item: 'log', count: 3 } }] } }
      : { reply: `我身上有 ${Object.keys(job.snapshot.me.inv).length} 種東西`, plan: null }))
    try {
      await sleep(1500) // she has to notice that Muse is there
      const t = await say('多慧 準備三個木頭給我')
      const a = await hears(/等等喔|想/, t, 3)
      const r = await hears(/兩步都做完了/, t, 40)
      check(await has('Tester', 'oak_log') + await has('Dahye', 'oak_log') >= 3, 'no logs')
      const q = await say('多慧，你覺得還缺什麼')
      const b = await hears(/種東西/, q, 10)
      return `answer after ${ms(t, a)}, two steps done after ${((r.at - t) / 1000).toFixed(1)} s, question after ${ms(q, b)}`
    } finally {
      stop()
    }
  },
  async 'orders from the Muse app (played by this test)'() {
    await trees()
    await hears(/怎麼了/, await say('多慧'), 3) // so that she knows whom it is for
    const call = app
    const before = await call('GET', 'state')
    check(before.in_game && before.for_player === 'Tester', JSON.stringify(before).slice(0, 300))
    const t = Date.now()
    const sent = await call('POST', 'order', { request_id: `app-${t}`, plan: { goal: '拿木頭給玩家', say_before: '我去拿木頭', report_ok: '木頭給你了', steps: [
      { id: 's1', cmd: 'gather', args: { item: 'log', count: 3 }, verify: { type: 'inv_gte', item: 'log', n: 3 } },
      { id: 's2', depends_on: ['s1'], cmd: 'give_item', args: { item: 'log', count: 3 } }] } })
    check(sent.ok, JSON.stringify(sent))
    const r = await hears(/木頭給你了/, t, 45)
    const { orders } = await call('GET', 'state')
    check(orders.at(-1).status === 'done' && orders.at(-1).steps_done.length === 2, JSON.stringify(orders))
    await until('the logs with the player', async () => await has('Tester', 'oak_log') >= 3, 5)
    const steps = orders.at(-1).steps
    check(steps.length === 2 && steps.every(x => x.sec >= 0 && x.start_pos && x.end_pos), JSON.stringify(steps))
    const log = await call('GET', 'log?since_sec=60')
    console.log('steps', JSON.stringify(steps))
    console.log('log', JSON.stringify(log.events ?? log).slice(0, 3000))
    return `two steps done after ${((r.at - t) / 1000).toFixed(1)} s`
  },
  async 'protected area: works outside it, refuses inside it'() {
    await trees()
    // Around the test player: x -4 +-3, and 5 more where she does not work
    await rcon.run(`fill ${X - 4} ${Y} ${Z + 2} ${X - 4} ${Y + 3} ${Z + 2} minecraft:oak_log`)
    await hears(/周圍 3 格是保護區/, await say('DH，保護這裡 3 格'), 5)
    const bad = await app('POST', 'order', { request_id: `p-${Date.now()}`, plan: { goal: '挖', steps: [{ id: 's1', cmd: 'dig_block', args: { pos: at(-4, 0, 2) } }] } })
    check(bad.status === 422, `digging inside was accepted: ${JSON.stringify(bad)}`)
    const ended = await order(`w-${Date.now()}`, { goal: '木頭', steps: [{ id: 's1', cmd: 'gather', args: { item: 'log', count: 8 }, on_fail: { default: 'abort' } }] })
    let closest = Infinity, left5 = false
    const watch = setInterval(async () => {
      const p = (await dahye.get('/state').catch(() => null))?.pos
      if (!p) return
      // From the edge of the box: blocks X-7 to X-1 and Z-3 to Z+3
      const d = Math.max(X - 7 - p[0], p[0] - X, Z - 3 - p[2], p[2] - Z - 4)
      if (d >= 7.5) left5 = true // she starts next to the area and has to step out first
      if (left5) closest = Math.min(closest, d)
    }, 100)
    const o = await ended()
    clearInterval(watch)
    check(closest > 4.5, `she came within ${closest.toFixed(1)} blocks, near enough to reach in`)
    for (const [dx, dz] of [[-4, 2]]) for (let y = 0; y < 4; y++) check((await rcon.run(`execute if block ${X + dx} ${Y + y} ${Z + dz} minecraft:oak_log`)).includes('passed'), 'a log inside the area is gone')
    const left = await Promise.all([[-8, 7], [-6, -8]].map(([dx, dz]) => rcon.run(`execute if block ${X + dx} ${Y} ${Z + dz} minecraft:oak_log`)))
    const t2 = await say('DH，取消這裡的保護區')
    await hears(/不是保護區了/, t2, 5)
    return `${o.status} ${o.err?.code ?? ''}, ${await has('Dahye', 'oak_log')} logs, closest ${closest.toFixed(1)} blocks from the area while working, trees near the area standing: ${left.filter(x => x.includes('passed')).length} of 2`
  },
  async 'an MCA villager: talk, a gift, and a ring only with a yes'() {
    await hears(/怎麼了/, await say('DH'), 3)
    await rcon.run(`summon mca:female_villager ${X + 6} ${Y} ${Z}`, 'give Dahye minecraft:bread 2', 'give Dahye mca:wedding_ring 1')
    await sleep(1500)
    const near = await app('GET', 'villagers')
    check(near.mca && near.villagers.length === 1, JSON.stringify(near).slice(0, 400))
    const villager = near.villagers[0].id
    const one = (cmd, args) => ({ goal: '村民', steps: [{ id: 's1', cmd, args, on_fail: { default: 'abort' } }] })
    const talk = await (await order(`v1-${Date.now()}`, one('villager_talk', { villager })))()
    console.log('talk', JSON.stringify(talk.steps?.[0]?.evidence ?? talk.err).slice(0, 900))
    const gift = await (await order(`v2-${Date.now()}`, one('villager_gift', { villager, item: 'bread', count: 1 })))()
    console.log('gift', gift.status, JSON.stringify(gift.steps?.[0]?.evidence ?? gift.err).slice(0, 500))
    const ring = await app('POST', 'order', { request_id: `v3-${Date.now()}`, plan: one('villager_gift', { villager, item: 'mca:wedding_ring' }) })
    check(ring.order?.status === 'waiting_for_yes', JSON.stringify(ring))
    const t = await say('DH，不要')
    await hears(/先不做/, t, 5)
    const state = await dahye.get('/state')
    check(Object.entries(state.inv).some(([k, n]) => k.endsWith('wedding_ring') && n === 1), JSON.stringify(state.inv))
    check(talk.status === 'done', `talk ${JSON.stringify(talk)}`)
    return `talk ${talk.status}, gift ${gift.status} ${gift.err?.code ?? ''}, ring kept after "no"`
  },
  async 'scan speed'() {
    const out = []
    for (const n of [4, 8, 12, 16]) {
      const from = at(-n / 2, -1, -n / 2), to = from.map((v, i) => v + n - 1)
      const t = performance.now()
      const r = await app('GET', `blocks?from=${from}&to=${to}`)
      const took = performance.now() - t
      check(r.blocks?.stone?.length === n * n, `${n}: ${JSON.stringify(r).slice(0, 300)}`)
      out.push(`${n}^3 ${(took / 1000).toFixed(2)} s, ${Math.round(JSON.stringify(r).length / 1024)} KB`)
    }
    return out.join('; ')
  },
  async 'a hut from a drawing, then checked by a scan and by walking in'() {
    await hears(/怎麼了/, await say('DH'), 3)
    const palette = { '.': 'air', C: 'cobblestone', P: 'oak_planks', D: 'oak_door[facing=north,half=lower]', d: 'oak_door[facing=north,half=upper]' }
    const wall = m => ['CCCCC', 'C...C', 'C...C', 'C...C', m]
    const design = { name: `hut${Date.now()}`, palette, layers: [wall('CCDCC'), wall('CCdCC'), Array(5).fill('PPPPP')] } // 3 high: she does not jump down 4
    const d = await app('POST', 'design', design)
    check(d.ok, JSON.stringify(d))
    await rcon.run('give Dahye minecraft:cobblestone 64', 'give Dahye minecraft:oak_planks 64', 'give Dahye minecraft:oak_door 1', 'give Dahye minecraft:iron_pickaxe', 'give Dahye minecraft:iron_axe')
    await sleep(400)
    const o = at(6, 0, 6)
    const t = Date.now()
    const b = await (await order(`h-${t}`, { goal: '蓋小屋', steps: [{ id: 's1', cmd: 'build_schematic', args: { file: d.file, origin: o } }] }))()
    const built = ((Date.now() - t) / 1000).toFixed(1)
    const scan = await app('GET', `blocks?from=${o}&to=${[o[0] + 4, o[1] + 2, o[2] + 4]}`)
    const count = Object.fromEntries(Object.entries(scan.blocks).map(([k, v]) => [k, v.length]))
    console.log('materials', JSON.stringify(d.materials), 'scan', JSON.stringify(count))
    check(b.status === 'done', `build ${JSON.stringify(b)}`)
    // outside the door (south), then inside, without digging
    const w = await (await order(`d-${t}`, { goal: '進門', steps: [
      { id: 's1', cmd: 'goto', args: { pos: [o[0] + 2, o[1], o[2] + 7], range: 1 } },
      { id: 's2', depends_on: ['s1'], cmd: 'goto', args: { pos: [o[0] + 2, o[1], o[2] + 2], range: 1 } }] }))()
    const p = (await dahye.get('/state')).pos
    const inside = p[0] > o[0] && p[0] < o[0] + 5 && p[2] > o[2] && p[2] < o[2] + 4.9
    check(w.status === 'done' && inside, `walk ${JSON.stringify(w)} at ${p}`)
    return `built in ${built} s, scan ${JSON.stringify(count)}, walked in`
  },

  // Only on request: Dahye's client has to be started again by hand (or by a second terminal) while this waits
  async '(manual) thrown out of the game in the middle of work'() {
    if (!process.argv.slice(2).some(a => a.includes('manual'))) return 'skipped, run it with "manual"'
    await trees()
    await say('DH，砍 12 個木頭')
    await until('2 logs', async () => await has('Dahye', 'oak_log') >= 2, 40)
    await rcon.run('kick Dahye')
    await sleep(1000)
    console.log('start runDahye again now')
    const back = Date.now()
    const r = await hears(/繼續/, back, 150)
    await say('DH，好')
    await until('12 logs', async () => await has('Dahye', 'oak_log') >= 12, 60)
    return `"${r.data.text}"`
  },
}, async () => {
  if (!brain) await startBrain()
  if (!(await dahye.get('/state')).inWorld) await until('her to be in the world', async () => (await dahye.get('/state')).inWorld, 15)
  await say('DH，取消') // nothing is carried over from the case before
  await sleep(500)
  await rcon.run('difficulty peaceful', 'gamerule doDaylightCycle false', 'gamerule keepInventory false', 'time set day', 'weather clear', 'gamemode survival Dahye', 'gamemode survival Tester',
    `execute in overworld run tp Dahye ${X} ${Y + 1} ${Z}`, `execute in overworld run tp Tester ${X - 4} ${Y + 1} ${Z}`,
    'effect give Dahye minecraft:levitation 1 0 true', 'effect give Tester minecraft:levitation 1 0 true')
  await tester.post('/actions/current/cancel')
  while (!(await rcon.run(`fill ${X - 25} ${Y - 1} ${Z - 25} ${X + 25} ${Y - 1} ${Z + 25} minecraft:stone`,
    `execute if block ${X + 25} ${Y - 1} ${Z + 25} minecraft:stone`)).includes('passed')) await sleep(100)
  await rcon.run(`fill ${X - 25} ${Y} ${Z - 25} ${X + 25} ${Y + 5} ${Z + 25} minecraft:air`, 'clear Dahye', 'clear Tester', 'kill @e[type=!player]')
  await rcon.run(`tp Dahye ${X} ${Y} ${Z}`, `tp Tester ${X - 4} ${Y} ${Z}`, 'effect give Dahye minecraft:instant_health 1 5 true', 'effect give Dahye minecraft:saturation 1 20 true')
  await sleep(800)
  dahye.events.length = 0
})
