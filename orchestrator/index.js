// Starts Dahye's brain:  node orchestrator/index.js   (npm run dev restarts it on every change)
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { AppLink } from './appLink.js'
import { Awareness } from './awareness.js'
import { Journal } from './journal.js'
import { Arbiter } from './arbiter.js'
import { Brain } from './brain.js'
import { BridgeClient } from './bridgeClient.js'
import { loadCapabilities } from './capabilities/index.js'
import { loadConfig, requireLoopback, requireToken } from './config.js'
import { FrontDesk } from './l1Frontdesk.js'
import { validateResult } from './l2Jobs.js'
import { L2Mailbox } from './l2Mailbox.js'
import { startWorker } from './l2Worker.js'
import { LlmClient } from './llmClient.js'
import { ask, rconLocator, rconSettings } from './locator.js'
import { Catalog, findJars, gameChinese } from './catalog.js'
import { Knowledge } from './knowledge.js'
import { GiftBook, GiftRules, loadGiftTypes } from './gifts.js'
import { Memory } from './memory.js'
import { Tracer } from './tracer.js'

const MODES = ['mailbox', 'local_think', 'openai_compat']

function readReflexCfg(dir) {
  const file = path.join(dir, 'reflex.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
}

async function main() {
  const cfg = loadConfig()
  if (!MODES.includes(cfg.l2.mode)) throw new Error(`L2_MODE must be one of ${MODES.join(', ')}`)
  requireLoopback('BRIDGE_HOST', cfg.bridge.host)
  requireToken('BRIDGE_TOKEN', cfg.bridge.token)
  const caps = loadCapabilities(cfg.bodyPack)
  const tracer = new Tracer(path.join(cfg.dataDir, 'traces.jsonl'), { echo: true })
  const trace = (stage, data) => tracer.log(null, stage, data)
  const memory = new Memory({ dir: cfg.dataDir, botId: cfg.botId, worldId: cfg.worldId, bodyPack: cfg.bodyPack, max: cfg.memoryMax })
  const bridge = new BridgeClient(cfg.bridge)
  const arbiter = new Arbiter({ bridge, trace })
  const desk = new FrontDesk({ llm: new LlmClient(cfg.l1), caps: caps.l1 })

  let brain
  const mailbox = new L2Mailbox({
    token: cfg.l2.mode === 'mailbox' ? requireToken('L2_MAILBOX_TOKEN', cfg.l2.token) : null,
    progressSec: cfg.l2.progressSec, timeoutSec: cfg.l2.timeoutSec,
    validate: (job, result) => validateResult(job, result, { caps: caps.l2, players: brain.players }),
  })
  // Gift advice reads MCA's gift files from the game's mods and the hearts from the server
  const rcon = rconSettings(cfg.serverProperties)
  const serverMods = cfg.serverProperties && path.join(path.dirname(cfg.serverProperties), 'mods')
  const jars = [...findJars(cfg.schematicsDir), ...(serverMods && existsSync(serverMods) ? readdirSync(serverMods).filter(f => f.endsWith('.jar')).map(f => path.join(serverMods, f)) : [])].filter(f => /mca-/.test(path.basename(f)))
  const gifts = new GiftBook({ rules: new GiftRules(loadGiftTypes(jars)), ask: rcon && (cmds => ask(rcon, cmds, { timeoutMs: 10000 })), memory })
  trace('gifts', { ready: gifts.ready, rcon: Boolean(rcon), types: gifts.rules.types.length, jars: jars.length })
  // Three questions the brain may put to the server itself, all only reading
  const READ_ONLY = /^(gamerule keepInventory|time query daytime|data get entity \w{1,16} LastDeathLocation)$/
  const serverAsk = rcon && (cmds => (cmds.every(c => READ_ONLY.test(c)) ? ask(rcon, cmds, { timeoutMs: 5000 }) : Promise.reject(new Error('not a read-only question'))))
  // What she can look up: her cards, and the items, recipes and drops from the game's own files on this computer
  const catalog = new Catalog(() => findJars(cfg.schematicsDir), { lang: gameChinese, onError: (file, e) => trace('catalog_error', { file, error: e.message }) })
  const knowledge = new Knowledge({ catalog, onError: e => trace('catalog_error', { error: e.message }) })
  const readAt = performance.now()
  trace('knowledge', { cards: knowledge.cards.length, items: catalog.items.size, ms: Math.round(performance.now() - readAt) }) // reads the files now, not when the first question comes
  // The 4B model must not rewrite the long-term memory
  brain = new Brain({ cfg, bridge, arbiter, memory, desk, mailbox, caps, tracer, reflexCfg: readReflexCfg(cfg.dataDir), locator: rconLocator(rcon, { trace }), gifts, serverAsk, canCompact: cfg.l2.mode !== 'local_think',
    journal: new Journal({ dir: cfg.dataDir, worldId: cfg.worldId }), awareness: new Awareness({ bridge, serverAsk }), voiceLlm: cfg.voice ? new LlmClient(cfg.l1) : null, judgeLlm: new LlmClient(cfg.judge), knowledge })

  if (cfg.l2.mode === 'mailbox') {
    mailbox.app = new AppLink({ brain, caps: caps.l2, tracer, schematicsDir: cfg.schematicsDir, catalog })
    mailbox.on('app_call', call => trace('app_call', call))
    mailbox.on('app_error', e => trace('bug', { where: 'app', error: e.stack }))
    const port = await mailbox.listen({ host: requireLoopback('L2_MAILBOX_HOST', cfg.l2.host), port: cfg.l2.port })
    trace('mailbox_open', { port })
  } else {
    startWorker({ mailbox, llm: new LlmClient(cfg.l2.llm), jobTypes: cfg.l2.mode === 'local_think' ? ['talk', 'plan_action', 'secretary_qa'] : undefined, trace })
  }
  const failed = where => e => trace('bug', { where, error: e.stack })
  const timers = [setInterval(() => brain.housekeeping(), 60000)]
  if (cfg.lookSec) timers.push(setInterval(() => brain.lookAround().catch(failed('look')), cfg.lookSec * 1000))
  if (cfg.ponderSec) timers.push(setInterval(() => brain.ponder().catch(failed('ponder')), cfg.ponderSec * 1000))
  bridge.start()
  desk.warmUp().then(() => trace('l1_ready', { model: cfg.l1.model }), e => trace('l1_error', { error: e.message }))

  const stop = async () => {
    timers.forEach(clearInterval)
    bridge.stop()
    memory.flush()
    await Promise.race([Promise.all([mailbox.close(), tracer.flush()]), new Promise(resolve => setTimeout(resolve, 2000))])
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  // Started by start.mjs: Windows has no signal for a clean stop. When that window is gone, stop as well
  if (process.send) process.on('message', m => m === 'stop' && stop()).on('disconnect', stop)
}

main().catch(e => {
  console.error('Dahye\'s brain could not start:', e.message)
  process.exit(1)
})
