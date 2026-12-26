// Settings from the repo's .env (same KEY=value format as the bridge mod). Real environment variables win.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function parseEnv(text) {
  const out = {}
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq <= 0 || line.trimStart().startsWith('#')) continue
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).replace(/(^|\s+)#.*$/, '').trim()
  }
  return out
}

export function loadConfig({ file = path.join(ROOT, '.env'), env = process.env } = {}) {
  const raw = { ...(existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}), ...env }
  const str = (k, d = '') => raw[k] || d
  const num = (k, d) => {
    const n = Number(raw[k] || d)
    if (!Number.isFinite(n)) throw new Error(`${k} must be a number`)
    return n
  }
  const botId = str('BOT_ID', 'dahye')
  if (!/^[\w-]+$/.test(botId)) throw new Error('BOT_ID may only contain letters, digits, _ and -')
  const l1 = {
    provider: str('L1_PROVIDER', 'ollama'),
    baseUrl: str('L1_BASE_URL', 'http://127.0.0.1:11434'),
    model: str('L1_MODEL', 'qwen3.5:4b'),
    apiKey: str('L1_API_KEY'),
    numCtx: num('L1_NUM_CTX', 4096),
    keepAlive: str('L1_KEEP_ALIVE', '30m'),
    think: str('L1_THINK', 'false') === 'true',
    timeoutMs: num('L1_TIMEOUT_MS', 8000),
  }
  return {
    botId,
    worldId: str('WORLD_ID', 'main_1211'),
    bodyPack: str('BODY_PACK', 'vanilla'),
    wakeNames: str('BOT_WAKE_NAMES', '多慧,dahye').split(',').map(s => s.trim()).filter(Boolean),
    owner: str('BOT_OWNER'), // the player whom orders from the Muse app are for. Empty: whoever talked to her last
    quickNames: str('BOT_QUICK_NAMES', 'DH').split(',').map(s => s.trim()).filter(Boolean), // called by these, the local model answers. The others go to L2
    voice: str('BOT_VOICE', 'true') === 'true', // the local model finds the words for answers and reports
    voiceTimeoutMs: num('VOICE_TIMEOUT_SEC', 3.5) * 1000, // after this the fixed line is said. A larger model needs more
    // Decides what to pack. A larger model is better at it; another one than L1_MODEL makes Ollama swap them on a small graphics card
    judge: { ...l1, model: str('JUDGE_MODEL', l1.model), think: str('JUDGE_THINK', 'false') === 'true', timeoutMs: num('JUDGE_TIMEOUT_SEC', 60) * 1000 },
    lookSec: num('LOOK_SEC', 15), // she looks around by herself this often. 0: never
    ponderSec: num('PONDER_SEC', 60), // the local model hears what is going on this often. 0: never
    lookQuietMs: num('LOOK_QUIET_MIN', 5) * 60000, // at least this long between two things she says unasked
    dataDir: path.join(str('DATA_DIR', path.join(ROOT, 'data')), botId),
    bridge: { host: str('BRIDGE_HOST', '127.0.0.1'), port: num('BRIDGE_PORT', 3001), token: str('BRIDGE_TOKEN') },
    schematicsDir: str('SCHEMATICS_DIR', path.join(ROOT, 'bridge-mod/run/schematics')), // the schematics folder in Dahye's game folder
    serverProperties: str('SERVER_PROPERTIES'), // server.properties of a server on this computer: lets her look up far players
    l1,
    memoryMax: num('MEMORY_MAX_ENTRIES', 100),
    l2: {
      mode: str('L2_MODE', 'mailbox'),
      host: str('L2_MAILBOX_HOST', '127.0.0.1'),
      port: num('L2_MAILBOX_PORT', 3002),
      token: str('L2_MAILBOX_TOKEN'),
      progressSec: num('L2_PROGRESS_SEC', 45),
      timeoutSec: num('L2_TIMEOUT_SEC', 90),
      // Same shape as l1, so that one client serves both. local_think reuses the L1 model with thinking on.
      llm: {
        provider: str('L2_MODE', 'mailbox') === 'openai_compat' ? 'openai_compat' : 'ollama',
        baseUrl: str('L2_BASE_URL', l1.baseUrl),
        model: str('L2_MODEL', l1.model),
        apiKey: str('L2_API_KEY'),
        numCtx: num('L2_NUM_CTX', 8192),
        keepAlive: l1.keepAlive,
        think: str('L2_MODE', 'mailbox') === 'local_think',
        timeoutMs: num('L2_TIMEOUT_SEC', 90) * 1000,
      },
    },
  }
}

/** The same rule as the bridge mod: no placeholder and no short secrets. */
export function requireToken(name, value) {
  if (!value || value.length < 16 || value.startsWith('change-me')) {
    throw new Error(`${name} is missing, shorter than 16 characters or still the placeholder in .env`)
  }
  return value
}

export function requireLoopback(name, host) {
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') throw new Error(`${name} must stay on 127.0.0.1`)
  return host
}
