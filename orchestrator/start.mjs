// One window for playing: opens the server and Dahye's brain, shows who is there, and closes everything in the right order.
// Started by a double click on 開伺服器.cmd. What is already running is left alone and only shown.
import { execFile, fork, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { ask, rconSettings } from './locator.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_DIR = path.join(ROOT, 'bridge-mod', 'run', 'server')
const PROPERTIES = path.join(SERVER_DIR, 'server.properties')
const LOGS = path.join(ROOT, 'data', 'logs')
const TAILSCALE = 'C:\\Program Files\\Tailscale\\tailscale.exe'
const PORT = { game: 25565, body: 3001, brain: 3002, funnel: 8443 }
const SERVER_WAIT_SEC = 300
const GAME_WAIT_SEC = 240
// Prism Launcher can start a game with a chosen account from the command line, which the official launcher cannot
const PRISM = process.env.PRISM_DIR ?? path.join(os.homedir(), 'Games', 'PrismLauncher')
const GAME = { instance: process.env.DAHYE_INSTANCE ?? 'Dahye', account: process.env.DAHYE_ACCOUNT ?? 'Dahye' }
const canStartGame = () => existsSync(path.join(PRISM, 'prismlauncher.exe')) && existsSync(path.join(PRISM, 'accounts.json'))

const log = text => console.log(`${new Date().toLocaleTimeString('zh-TW', { hour12: false })}  ${text}`)
const open = port => new Promise(resolve => {
  const s = net.connect(port, '127.0.0.1')
  const end = ok => {
    s.destroy()
    resolve(ok)
  }
  s.setTimeout(1000, () => end(false)).on('connect', () => end(true)).on('error', () => end(false))
})
async function until(fn, sec) {
  for (const end = Date.now() + sec * 1000; Date.now() < end; await sleep(1000)) if (await fn()) return true
  return false
}
const logFile = name => path.join(LOGS, name)
const tail = (name, n = 12) => readFileSync(logFile(name), 'utf8').trimEnd().split(/\r?\n/).slice(-n).join('\n')
const rcon = async command => {
  const settings = rconSettings(PROPERTIES)
  return settings ? (await ask(settings, [command]))[0] : null
}

/** The process that listens on this port, or null. */
const pidOn = port => new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-Command', `(Get-NetTCPConnection -State Listen -LocalPort ${port}).OwningProcess`], { windowsHide: true, timeout: 15000 },
  (e, text) => resolve(Number(String(text).trim().split(/\s+/)[0]) || null)))
const alive = pid => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
/** The port closes before the world is written, so only the log tells when that is done. */
const worldSaved = () => /Stopping server[\s\S]*All dimensions are saved/.test(readFileSync(path.join(SERVER_DIR, 'logs', 'latest.log'), 'utf8').slice(-8000))

/** Each world has its own memory: chests and places of another world would send her the wrong way. */
const worldId = () => {
  const level = /^level-name=(.*)$/m.exec(readFileSync(PROPERTIES, 'utf8'))?.[1].trim() || 'world'
  return level === 'world' ? 'playtest' : level
}

let brain = null // only when it was started here
let funnel = null
let closing = false

async function startServer() {
  if (await open(PORT.game)) return log('伺服器已經開著')
  log('正在開伺服器，第一次大約一分鐘…')
  const out = openSync(logFile('server.log'), 'w')
  // Detached: closing this window by accident must not cut off the world while it is being saved
  let ended = false
  spawn('cmd.exe', ['/c', '.\\gradlew.bat', 'runServer'], { cwd: path.join(ROOT, 'bridge-mod'), detached: true, windowsHide: true, stdio: ['ignore', out, out] }).on('exit', () => { ended = true }).unref()
  // It answers commands only once the world is there, which for a new world is much later than its port
  const ready = async () => await open(PORT.game) && (!rconSettings(PROPERTIES) || (await rcon('list').catch(() => null)) != null)
  await until(async () => ended || await ready(), SERVER_WAIT_SEC)
  if (!await ready()) throw new Error(`伺服器沒有開起來。最後幾行紀錄：\n${tail('server.log')}`)
  log('伺服器開好了')
}

async function startBrain() {
  if (await open(PORT.brain)) return log('多慧的大腦已經開著')
  const out = openSync(logFile('brain.log'), 'w')
  brain = fork(path.join(ROOT, 'orchestrator', 'index.js'), [], {
    cwd: ROOT, stdio: ['ignore', out, out, 'ipc'],
    env: { WORLD_ID: worldId(), SERVER_PROPERTIES: PROPERTIES, SCHEMATICS_DIR: path.join(ROOT, 'dahye-client', 'schematics'), ...process.env },
  })
  brain.on('exit', () => {
    brain = null
    if (!closing) log('多慧的大腦停掉了。關掉這個視窗再開一次就會重開')
  })
  if (!await until(() => !brain || open(PORT.brain), 30) || !brain) throw new Error(`多慧的大腦沒有開起來。最後幾行紀錄：\n${tail('brain.log')}`)
  log('多慧的大腦開好了')
}

async function startGame() {
  if (await open(PORT.body)) return log('多慧的遊戲已經開著')
  if (!canStartGame()) return log('多慧的遊戲要從啟動器開（Prism Launcher 還沒登入她的帳號）')
  log('正在開多慧的遊戲，大約一到兩分鐘…')
  spawn(path.join(PRISM, 'prismlauncher.exe'), ['--launch', GAME.instance, '--profile', GAME.account, '--server', `127.0.0.1:${PORT.game}`], { cwd: PRISM, detached: true, stdio: 'ignore' }).on('error', e => log(`Prism Launcher 打不開：${e.message}`)).unref()
  log(await until(() => open(PORT.body), GAME_WAIT_SEC) ? '多慧進遊戲了' : '多慧的遊戲還沒好，看看 Prism Launcher 的視窗有沒有跳出問題')
}

// "funnel status" leaves out the ones that belong to a window
const funnelOpen = () => new Promise(resolve => execFile(TAILSCALE, ['serve', 'status', '--json'], { windowsHide: true, timeout: 5000 }, (e, text) => resolve(String(text).includes(`:${PORT.funnel}`))))

async function toggleFunnel() {
  if (funnel) {
    funnel.kill()
    funnel = null
    return log('Da-Hye 的連線關掉了')
  }
  if (await funnelOpen()) return log('Da-Hye 的連線已經開著（不是這個視窗開的，所以從這裡關不掉）')
  funnel = spawn(TAILSCALE, ['funnel', `--https=${PORT.funnel}`, `http://127.0.0.1:${PORT.brain}`], { windowsHide: true, stdio: 'ignore' })
  funnel.on('error', e => log(`Tailscale 打不開：${e.message}`)).on('exit', () => { funnel = null })
  log(await until(funnelOpen, 15) ? 'Da-Hye 可以從 Muse App 連進來了' : '連線沒有開成功，看看 Tailscale 有沒有登入')
}

async function status() {
  const [game, body, mind, muse] = await Promise.all([open(PORT.game), open(PORT.body), open(PORT.brain), funnelOpen()])
  const yes = ok => (ok ? '開著' : '沒開')
  log(`伺服器：${yes(game)}　多慧的遊戲：${yes(body)}　多慧的大腦：${yes(mind)}　Da-Hye 的連線：${yes(muse)}`)
  if (game) log(`線上：${(await rcon('list').catch(() => null))?.split(':').slice(1).join(':').trim() || '沒有人'}`)
}

async function stopBrain() {
  if (!brain) return
  const gone = new Promise(resolve => brain.once('exit', resolve))
  brain.send('stop')
  await Promise.race([gone, sleep(5000)])
}

async function closeAll() {
  closing = true
  log('正在關閉…')
  funnel?.kill()
  await stopBrain()
  const other = await open(PORT.brain) && await pidOn(PORT.brain) // from an earlier window
  if (other) process.kill(other)
  if (await open(PORT.game)) {
    const pid = await pidOn(PORT.game)
    await rcon('stop').catch(() => null)
    const saved = await until(async () => !await open(PORT.game) && worldSaved(), 90)
    // A mod leaves a thread behind, so the emptied process never ends by itself
    if (saved && pid && !await until(() => !alive(pid), 10)) process.kill(pid)
    log(saved ? '世界存好了，伺服器關了' : '伺服器還沒關掉，再等一下，或重新開這個視窗按 Q')
  }
  process.exit(0)
}

const HELP = `
接下來：
  1. 打開 Minecraft 啟動器，左上角先選「多慧的帳號」，安裝選 dahye-client，按「開始遊戲」。
     進去後選「多人遊戲」，加入 127.0.0.1。
  2. 再打開一次啟動器，左上角換回「你自己的帳號」，安裝選 NeoForge，按「開始遊戲」，一樣加入 127.0.0.1。

按鍵：  S 看狀況    M 開或關 Da-Hye（Muse App）的連線    Q 全部關掉
玩完請按 Q。直接關視窗的話，伺服器會繼續開著，再開一次這個檔案就能關。
`

const HELP_AUTO = `
接下來：打開 Minecraft 啟動器，用你自己的帳號、安裝選 NeoForge，按「開始遊戲」，加入 127.0.0.1。
多慧的遊戲由 Prism Launcher 自動開，不用管它。

按鍵：  S 看狀況    M 開或關 Da-Hye（Muse App）的連線    Q 全部關掉
玩完請按 Q。直接關視窗的話，伺服器會繼續開著，再開一次這個檔案就能關。
`

async function main() {
  if (process.argv.includes('--close')) return closeAll()
  mkdirSync(LOGS, { recursive: true })
  await startServer()
  await startBrain()
  await startGame()
  console.log(canStartGame() ? HELP_AUTO : HELP)
  await status()
  if (!process.stdin.isTTY) return stopBrain() // nobody can press a key
  process.stdin.setRawMode(true).resume().setEncoding('utf8')
  let busy = false
  process.stdin.on('data', async key => {
    if (busy) return
    busy = true
    try {
      if (/^q|\u0003/i.test(key)) await closeAll()
      else if (/^m/i.test(key)) await toggleFunnel()
      else if (/^s/i.test(key)) await status()
    } catch (e) {
      log(`出錯了：${e.message}`)
    }
    busy = false
  })
}

main().catch(e => {
  console.error(`\n${e.message}`)
  process.exit(1)
})
