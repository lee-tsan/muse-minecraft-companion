import { resolveCrop } from '../crops.js'
// Which skills exist, who may use them, and whether a call is well formed. Nothing outside these lists can run.
//   core.json + <BODY_PACK>.json   shown to the small local model (L1), never more than 18
//   l2.json                        primitives that only a plan from L2 may use
import { existsSync, readFileSync } from 'node:fs'
import { resolveItem } from '../items.js'
import { isPerson, resolveMob } from '../mobs.js'

const MAX_L1 = 18
const load = name => JSON.parse(readFileSync(new URL(`./${name}.json`, import.meta.url), 'utf8'))

export function loadCapabilities(bodyPack = 'vanilla') {
  if (!/^\w+$/.test(bodyPack) || !existsSync(new URL(`./${bodyPack}.json`, import.meta.url))) throw new Error(`BODY_PACK=${bodyPack} has no capability file`)
  const l1 = [...load('core'), ...load(bodyPack)]
  if (l1.length > MAX_L1) throw new Error(`L1 may see at most ${MAX_L1} skills, got ${l1.length}`)
  const l2 = [...l1.filter(c => c.cmd !== 'stop'), ...load('l2')]
  const index = list => new Map(list.map(c => [c.cmd, c]))
  return { l1: index(l1), l2: index(l2) }
}

/** One line per skill for a prompt: `take{pos?,item,count?} 從箱子拿東西` */
export const describe = (caps, { hide = [] } = {}) => [...caps.values()]
  .map(c => `${c.cmd}{${Object.entries(c.args).filter(([k]) => !hide.includes(k)).map(([k, a]) => k + (a.required ? '' : '?')).join(',')}} ${c.desc}`).join('\n')

const STRUCTURES = ['village', 'mineshaft', 'fortress', 'bastion', 'stronghold', 'monument', 'desert_pyramid', 'jungle_temple', 'ruined_portal', 'ancient_city', 'trial_chambers', 'outpost']
const isPos = p => Array.isArray(p) && p.length === 3 && p.every(n => Number.isFinite(n) && Math.abs(n) < 3e7)

/**
 * Checks and tidies one call. Returns { ok: true, call } or { ok: false, code, msg, ask? }, where `ask` is what to ask the player.
 * lenient: for the small model. Unusable optional values are dropped instead of refused.
 *   players      names that exist; anything else becomes `speaker`
 *   chestKnown   tells whether a container is known at a position, so that invented coordinates are dropped
 */
export function checkCall(caps, { cmd, args = {} }, { speaker, players = [], chestKnown = () => true, lenient = false } = {}) {
  const cap = caps.get(cmd)
  if (!cap) return { ok: false, code: 'UNKNOWN_CMD', msg: `unknown cmd: ${cmd}` }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return { ok: false, code: 'BAD_ARGS', msg: `${cmd}: args must be an object` }
  const given = { ...args }
  // The spec also writes items as only: ["torch"]
  if (given.item === undefined && cap.args.item) given.item = [given.only, given.items, given.blocks].flat().find(v => typeof v === 'string')
  delete given.only
  delete given.items
  delete given.blocks
  const out = {}
  for (const [name, spec] of Object.entries(cap.args)) {
    const value = given[name] ?? undefined
    delete given[name]
    const r = value === undefined || value === '' ? {} : parse(spec, value, { speaker, players, chestKnown, lenient })
    if (r.bad && !lenient) return { ok: false, code: 'BAD_ARGS', msg: `${cmd}.${name}: ${r.bad}` }
    if (r.value !== undefined) out[name] = r.value
    else if (spec.type === 'player' && speaker) out[name] = speaker
    else if (spec.required) return { ok: false, code: 'BAD_ARGS', msg: `${cmd}.${name} is required`, ask: spec.ask }
  }
  if (!lenient && Object.keys(given).length) return { ok: false, code: 'BAD_ARGS', msg: `${cmd}: unknown args ${Object.keys(given).join(', ')}` }
  return { ok: true, call: { cmd, args: out } }
}

function parse(spec, value, { players, chestKnown, lenient }) {
  switch (spec.type) {
    case 'player': return players.includes(value) ? { value } : { bad: `no such player: ${value}` }
    case 'name': return typeof value === 'string' && value.trim() && value.length <= 40 && !(value.trim() in {}) ? { value: value.trim() } : { bad: 'must be a short text' }
    case 'file': return typeof value === 'string' && /^[\w\u4e00-\u9fff-][\w\u4e00-\u9fff .-]*\.(litematic|schem|schematic)$/.test(value) && !value.includes('..') ? { value } : { bad: 'must be a plain schematic file name' }
    case 'item': {
      const item = resolveItem(value)
      return item ? { value: item } : { bad: `unknown item: ${value}` }
    }
    case 'itemId': return typeof value === 'string' && /^([a-z0-9_.-]+:)?[a-z0-9_/]+$/.test(value) ? { value: value.replace(/^minecraft:/, '') } : { bad: `not an item id: ${value}` }
    case 'mob': {
      const mob = resolveMob(value)
      return !mob ? { bad: `no such creature: ${value}` } : isPerson(mob) ? { bad: 'players and villagers are never attacked' } : { value: mob }
    }
    case 'crop': {
      const crop = resolveCrop(value)
      return crop ? { value: crop } : { bad: `not a crop: ${value}` }
    }
    case 'weapon': return ['bow', 'melee'].includes(value) ? { value } : { bad: 'must be bow or melee' }
    case 'facing': return ['north', 'south', 'east', 'west'].includes(value) ? { value } : { bad: 'must be north, south, east or west' }
    case 'dim': {
      const dim = { overworld: 'overworld', the_nether: 'the_nether', nether: 'the_nether', the_end: 'the_end', end: 'the_end' }[String(value).replace(/^minecraft:/, '').toLowerCase()]
      return dim ? { value: dim } : { bad: 'must be overworld, the_nether or the_end' }
    }
    case 'flag': return typeof value === 'boolean' ? { value } : { bad: 'must be true or false' }
    case 'state': return typeof value === 'object' && Object.entries(value).every(([k, v]) => ['facing', 'half', 'axis', 'type', 'face'].includes(k) && /^[a-z_]{1,20}$/.test(v)) ? { value } : { bad: 'must be an object with facing, half, axis, type or face, for example {"facing":"north","half":"top"}' }
    case 'count': {
      const n = Math.floor(Number(value))
      if (!(n >= 1)) return { bad: 'must be at least 1' }
      if (n > spec.max && !lenient) return { bad: `must be at most ${spec.max}` }
      if (spec.min && n < spec.min && !lenient) return { bad: `must be at least ${spec.min}` }
      return { value: Math.max(Math.min(n, spec.max), spec.min ?? 1) }
    }
    case 'structure': return STRUCTURES.includes(value) ? { value } : { bad: `must be one of ${STRUCTURES.join(', ')}` }
    case 'milkable': return ['cow', 'mooshroom', 'goat'].includes(value) ? { value } : { bad: 'must be cow, mooshroom or goat' }
    case 'posList': return Array.isArray(value) && value.length <= 32 && value.every(isPos) ? { value } : { bad: 'must be a list of [x, y, z], at most 32' }
    case 'pos': return isPos(value) ? { value } : { bad: 'must be [x, y, z]' }
    case 'chest': {
      if (!isPos(value)) return { bad: 'must be [x, y, z]' }
      const pos = value.map(Math.floor)
      return chestKnown(pos) || !lenient ? { value: pos } : { bad: 'no known container there' }
    }
    default: return { bad: `unsupported type ${spec.type}` }
  }
}
