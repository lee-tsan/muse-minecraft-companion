import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { tempDir, until, wait } from './helpers.js'

const TOKEN = 'mailbox-token-for-tests'
const job = (request_id, job_type = 'plan_action') => ({ request_id, job_type })

async function setup(t, opts = {}) {
  let time = 1e12
  const box = new L2Mailbox({ token: TOKEN, validate: (j, r) => (r?.good ? { ok: true, value: r } : { ok: false, errors: ['not good'] }), now: () => time, ...opts })
  const port = await box.listen({ port: 0 })
  t.after(() => box.close())
  const seen = { result: [], expired: [], progress: [] }
  for (const k of Object.keys(seen)) box.on(k, j => seen[k].push(j.request_id))
  const call = async (method, url, body, token = TOKEN) => {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) })
    const text = await r.text()
    return { status: r.status, body: text && JSON.parse(text) }
  }
  return { box, port, call, seen, pass: sec => { time += sec * 1000 } }
}

test('no work is an empty 204, a wrong token is a 401', async t => {
  const { call, box } = await setup(t)
  assert.deepEqual(await call('GET', '/l2/jobs/pending'), { status: 204, body: '' })
  box.post(job('r1'))
  assert.deepEqual(await call('GET', '/l2/jobs/pending', undefined, 'wrong'), { status: 401, body: { ok: false } })
  assert.equal((await call('GET', '/state')).status, 404)
})

test('claim, result, acknowledgement, and the same result again is accepted once', async t => {
  const { call, box, seen } = await setup(t)
  box.post(job('r1'))
  const { body: c } = await call('POST', '/l2/jobs/claim', {})
  assert.equal(c.request_id, 'r1')
  assert.equal(Object.keys(c)[0], 'request_id') // submit.sh reads the first one
  assert.equal((await call('GET', '/l2/jobs/pending')).status, 204)
  const send = () => call('POST', '/l2/jobs/r1/result', { request_id: 'r1', lease_id: c.lease_id, result: { good: true } })
  assert.deepEqual((await send()).body, { ok: true, accepted: true })
  assert.deepEqual((await send()).body, { ok: true, accepted: true, duplicate: true })
  await wait(10)
  assert.deepEqual(seen.result, ['r1'])
})

test('a claim whose answer got lost gives the same job again', async t => {
  const { call, box } = await setup(t)
  box.post(job('r1'))
  box.post(job('r2'))
  const a = await call('GET', '/l2/jobs/pending?claim_id=abc')
  const b = await call('GET', '/l2/jobs/pending?claim_id=abc')
  assert.deepEqual(a.body, b.body)
  assert.equal((await call('GET', '/l2/jobs/pending?claim_id=def')).body.request_id, 'r2')
})

test('a job goes back when its lease runs out, and the old lease is then refused', async t => {
  const { call, box, pass } = await setup(t)
  box.post(job('r1'))
  const first = (await call('GET', '/l2/jobs/pending')).body
  pass(96)
  const second = (await call('GET', '/l2/jobs/pending')).body
  assert.equal(second.request_id, 'r1')
  assert.notEqual(second.lease_id, first.lease_id)
  const late = await call('POST', '/l2/jobs/r1/result', { request_id: 'r1', lease_id: first.lease_id, result: { good: true } })
  assert.equal(late.status, 409)
})

test('a late answer still counts while nobody else took the job', async t => {
  const { call, box, pass } = await setup(t)
  box.post(job('r1'))
  const c = (await call('GET', '/l2/jobs/pending')).body
  pass(96)
  assert.equal((await call('POST', '/l2/jobs/r1/result', { request_id: 'r1', lease_id: c.lease_id, result: { good: true } })).status, 200)
})

test('a bad result comes back with reasons and can be repaired, but not forever', async t => {
  const { call, box, seen } = await setup(t)
  box.post(job('r1'))
  const c = (await call('GET', '/l2/jobs/pending')).body
  const send = result => call('POST', '/l2/jobs/r1/result', { request_id: 'r1', lease_id: c.lease_id, result })
  const bad = await send({})
  assert.equal(bad.status, 422)
  assert.deepEqual(bad.body.err, { code: 'INVALID_RESULT', retryable: true, errors: ['not good'] })
  assert.equal((await send({ good: true })).status, 200)

  box.post(job('r2'))
  const d = (await call('GET', '/l2/jobs/pending')).body
  for (let i = 0; i < 3; i++) await call('POST', '/l2/jobs/r2/result', { request_id: 'r2', lease_id: d.lease_id, result: null })
  assert.deepEqual(seen.expired, ['r2'])
  assert.equal((await call('POST', '/l2/jobs/r2/result', { request_id: 'r2', lease_id: d.lease_id, result: { good: true } })).status, 410)
})

test('reassures after a while, then gives up, and refuses what comes later', async t => {
  const { call, box, seen } = await setup(t, { progressSec: 0.03, timeoutSec: 0.08 })
  box.post(job('r1'))
  const c = (await call('GET', '/l2/jobs/pending')).body
  await until(() => seen.expired.length)
  assert.deepEqual(seen.progress, ['r1'])
  const late = await call('POST', '/l2/jobs/r1/result', { request_id: 'r1', lease_id: c.lease_id, result: { good: true } })
  assert.deepEqual([late.status, late.body.err.code], [410, 'JOB_EXPIRED'])
  assert.deepEqual(seen.result, [])
})

test('a withdrawn job is neither handed out nor accepted', async t => {
  const { call, box, seen } = await setup(t)
  box.post(job('r1'))
  const c = (await call('GET', '/l2/jobs/pending')).body
  box.withdraw(() => true)
  assert.equal((await call('POST', '/l2/jobs/r1/result', { request_id: 'r1', lease_id: c.lease_id, result: { good: true } })).status, 410)
  assert.deepEqual(seen, { result: [], expired: [], progress: [] })
})

test('posting the same request twice makes one job, and players come before memory cleanup', async t => {
  const { call, box } = await setup(t)
  box.post(job('m1', 'memory_compact'))
  box.post(job('r1'))
  box.post(job('r1'))
  assert.equal((await call('GET', '/l2/jobs/pending')).body.request_id, 'r1')
  assert.equal((await call('GET', '/l2/jobs/pending')).body.request_id, 'm1')
  assert.equal((await call('GET', '/l2/jobs/pending')).status, 204)
})

test('limits the rate, and guesses of the token do not lock out the real worker', async t => {
  const { call } = await setup(t, { ratePerMinute: 5 })
  for (let i = 0; i < 30; i++) await call('GET', '/l2/jobs/pending', undefined, 'guess')
  assert.equal((await call('GET', '/l2/jobs/pending', undefined, 'guess')).status, 429)
  for (let i = 0; i < 5; i++) assert.equal((await call('GET', '/l2/jobs/pending')).status, 204)
  assert.equal((await call('GET', '/l2/jobs/pending')).status, 429)
})

test('broken JSON and oversized bodies are refused', async t => {
  const { port, box } = await setup(t)
  box.post(job('r1'))
  const post = body => fetch(`http://127.0.0.1:${port}/l2/jobs/r1/result`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body }).then(r => r.status, () => 'closed')
  assert.equal(await post('{"a":'), 400)
  assert.ok([413, 'closed'].includes(await post('x'.repeat(300 * 1024))))
  assert.equal(await post('[]'), 400)
})

test('knows whether someone is there to think', async t => {
  const { call, box, pass } = await setup(t)
  assert.equal(box.present(), false)
  await call('GET', '/l2/jobs/pending')
  assert.equal(box.present(), true)
  pass(61)
  assert.equal(box.present(), false)
})

// ---- the scripts that Muse runs ----
// On Windows, the shell that comes with Git or with GitHub Desktop will do
const desktop = path.join(process.env.LOCALAPPDATA ?? '', 'GitHubDesktop')
const bundled = existsSync(desktop) ? readdirSync(desktop).filter(d => d.startsWith('app-')).map(d => path.join(desktop, d, 'resources/app/git/usr/bin/sh.exe')) : []
const SH = ['/bin/sh', ...(process.env.PATH ?? '').split(path.delimiter).map(p => path.join(p, 'sh.exe')), ...bundled].find(p => existsSync(p))
const script = name => fileURLToPath(new URL(`../orchestrator/muse/${name}`, import.meta.url)).replaceAll('\\', '/')

/** Sits between the scripts and the mailbox and loses the first `n` answers after the mailbox has handled them. */
async function lossyLink(t, target) {
  const link = { lose: 0, passed: [] }
  const server = http.createServer((req, res) => {
    const up = http.request({ port: target, host: '127.0.0.1', method: req.method, path: req.url, headers: req.headers }, r => {
      link.passed.push(`${req.method} ${r.statusCode}`)
      if (link.lose-- > 0) return res.destroy()
      res.writeHead(r.statusCode, r.headers)
      r.pipe(res)
    })
    req.pipe(up)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  link.port = server.address().port
  return link
}

test('the Muse scripts survive lost answers in both directions', { skip: SH ? false : 'no POSIX shell found' }, async t => {
  const { box, port, seen } = await setup(t)
  const link = await lossyLink(t, port)
  const dir = tempDir(t)
  const env = { ...process.env, DAHYE_L2_URL: `http://127.0.0.1:${link.port}`, DAHYE_L2_TOKEN: TOKEN, DAHYE_L2_DIR: dir.replaceAll('\\', '/') }
  // The shell's own tools (cat, grep, cut) sit next to it
  env.PATH = `${path.dirname(SH)}${path.delimiter}${process.env.PATH}`
  const run = (name, ...args) => new Promise(resolve => execFile(SH, [script(name), ...args], { env }, (e, stdout) => resolve({ code: e?.code ?? 0, out: stdout.trim() })))

  assert.deepEqual(await run('poll.sh'), { code: 0, out: '' })
  box.post({ ...job('r1'), instructions: '有 "引號" 和\n換行' })
  link.lose = 1
  assert.equal((await run('poll.sh')).out, '')
  assert.match((await run('poll.sh')).out, /job\.json$/)
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'job.json'), 'utf8')).request_id, 'r1')

  const result = path.join(dir, 'result.json')
  writeFileSync(result, '{"bad":true}')
  const refused = await run('submit.sh', result)
  assert.equal(refused.code, 2)
  assert.match(refused.out, /not good/)

  writeFileSync(result, '{"good":true}\n')
  link.lose = 1
  link.passed = []
  assert.deepEqual(await run('submit.sh', result), { code: 0, out: 'accepted' })
  assert.deepEqual(link.passed, ['POST 200', 'POST 200'])
  assert.deepEqual(seen.result, ['r1'])
})
