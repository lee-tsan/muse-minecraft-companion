// Talk to the real brain and the real local model in a terminal, with the pretend body instead of the game.
//   node tests/play.js          then type, for example: 多慧，砍 5 個橡木
// Nothing here touches the game, the real memory files, port 3001 or port 3002.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { FakeBody } from './fakeBody.js'

const body = await new FakeBody({ stepMs: 150 }).listen()
const chest = { name: 'chest', pos: [6, 64, 6] }
body.addChest(chest.pos, { torch: 20, iron_ingot: 40, bread: 8 })
body.world.inv = { raw_iron: 12, iron_ingot: 12, coal: 5 }
body.world.mobs = [{ id: 1, uuid: 'p1', type: 'player', name: 'Player1', dist: 3, hp: 20 }, { id: 2, uuid: 'c1', type: 'cow', name: 'Cow', dist: 8, hp: 10 }, { id: 3, uuid: 'c2', type: 'cow', name: 'Cow', dist: 9, hp: 10 }]
const dir = mkdtempSync(path.join(tmpdir(), 'dahye-play-'))
const brain = spawn(process.execPath, [fileURLToPath(new URL('../orchestrator/index.js', import.meta.url))], {
  env: { ...process.env, BRIDGE_PORT: String(body.port), BRIDGE_TOKEN: body.token, DATA_DIR: dir, L2_MAILBOX_PORT: '0', L2_MAILBOX_TOKEN: 'play-only-not-a-real-secret' },
})
brain.stderr.pipe(process.stderr)

let ready
const started = new Promise(resolve => { ready = resolve })
createInterface({ input: brain.stdout }).on('line', line => {
  if (/"stage":"l1_(ready|error)"/.test(line)) ready()
  const ms = line.match(/"stage":"answered","via":"([^"]+)","ms":(\d+)/)
  if (ms) console.log(`        (${ms[1]}, ${ms[2]} ms)`)
  if (/"stage":"(bug|arbiter_bug|l1_error|retry)"|"retried"/.test(line)) console.log(line)
})
let shown = 0, ran = 0
const timer = setInterval(() => {
  for (; shown < body.said.length; shown++) console.log(`  多慧：${body.said[shown]}`)
  for (; ran < body.started.length; ran++) console.log(`        [身體] ${body.started[ran].cmd} ${JSON.stringify(body.started[ran].args)}`)
}, 50)

const end = async () => {
  clearInterval(timer)
  brain.kill()
  await new Promise(resolve => (brain.exitCode === null && brain.signalCode === null ? brain.once('exit', resolve) : resolve()))
  await body.close()
  rmSync(dir, { recursive: true, force: true })
  process.exit(0)
}
brain.once('exit', code => code && end())
console.log('正在載入模型……')
await started
console.log('可以開始打字了（你是 Player1，旁邊有一個箱子）。Ctrl+C 結束。')
const input = createInterface({ input: process.stdin })
process.on('SIGINT', end)
for await (const line of input) {
  if (!line.trim()) continue
  if (!process.stdin.isTTY) console.log(`Player1：${line}`)
  body.chat('Player1', line, { lookBlock: chest, nearContainers: [{ ...chest, dist: 1.4 }] })
  if (!process.stdin.isTTY) await new Promise(resolve => setTimeout(resolve, 5000)) // a script: leave time to answer
}
await end()
