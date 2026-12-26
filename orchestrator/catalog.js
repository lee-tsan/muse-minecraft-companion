// Every item of the game and its mods, with names and recipes, read from the jar files that Dahye's game itself uses.
// So that an assistant can look up "headstone" and find mca:upright_headstone instead of guessing.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { GROUPS, findItems } from './items.js'

/** The entries of a zip file whose names pass `want`: name -> text. */
export function readZip(buf, want) {
  let end = buf.length - 22
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('not a zip file')
  const out = new Map()
  let p = buf.readUInt32LE(end + 16)
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), at = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32)
    if (!want(name)) continue
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
    const data = buf.subarray(start, start + size)
    out.set(name, (method ? zlib.inflateRawSync(data) : data).toString('utf8'))
  }
  return out
}

const WANT = /^(data\/[^/]+\/recipe\/.+\.json|data\/minecraft\/tags\/block\/(needs_(stone|iron|diamond)_tool|mineable\/pickaxe)\.json|data\/[^/]+\/loot_table\/(blocks|entities)\/[^/]+\.json|assets\/[^/]+\/lang\/(en_us|zh_tw)\.json|assets\/[^/]+\/models\/item\/[^/]+\.json)$/
const short = id => String(id).replace(/^minecraft:/, '')
const KINDS = { crafting_shaped: 'craft', crafting_shapeless: 'craft', smelting: 'smelt', stonecutting: 'stonecutter', smithing_transform: 'smithing_table' }

const ingredient = i => (Array.isArray(i) ? i.map(ingredient).join(' or ') : i?.item ? short(i.item) : i?.tag ? `#${short(i.tag)}` : '?')

function readRecipe(r) {
  const how = KINDS[short(r.type)]
  const item = r.result?.id ?? r.result?.item ?? (typeof r.result === 'string' ? r.result : null)
  if (!how || !item) return null
  const parts = r.pattern ? r.pattern.join('').replaceAll(' ', '').split('').map(ch => r.key[ch]) : r.ingredients ?? (r.ingredient ? [r.ingredient] : [r.template, r.base, r.addition])
  const needs = {}
  for (const p of parts) needs[ingredient(p)] = (needs[ingredient(p)] ?? 0) + 1
  return { item: short(item), how, makes: r.result.count ?? 1, needs }
}

/** Every item that a loot table can give. Tables inside tables are left out. */
function lootItems(node, out = new Set()) {
  if (Array.isArray(node)) for (const n of node) lootItems(n, out)
  else if (node && typeof node === 'object') {
    if (short(node.type ?? '') === 'item' && typeof node.name === 'string') out.add(short(node.name))
    for (const key of ['pools', 'entries', 'children']) lootItems(node[key], out)
  }
  return out
}

export class Catalog {
  #items = null // id -> { names: [], recipes: [] }
  #sources = { blocks: new Map(), entities: new Map() } // item -> what gives it
  #tools = new Map() // block -> the weakest pickaxe that works: wooden, stone, iron, diamond
  #mobs = new Map() // creature -> its names
  #uses = new Map() // item -> what is made of it
  #spaces = new Set() // whose items are known: minecraft, mca, ...

  /** jars: a list of files, or a function that finds them */
  constructor(jars, { onError = () => {}, lang = () => ({}) } = {}) {
    Object.assign(this, { jars, onError, lang })
  }

  get items() {
    if (this.#items) return this.#items
    const items = this.#items = new Map()
    let chinese = {} // the game's jar only has English
    try {
      chinese = this.lang() ?? {}
    } catch (e) {
      this.onError('lang', e)
    }
    for (const file of typeof this.jars === 'function' ? this.jars() : this.jars) {
      try {
        const zip = readZip(readFileSync(file), n => WANT.test(n))
        const json = name => {
          try {
            return JSON.parse(zip.get(name) ?? '{}')
          } catch {
            return {}
          }
        }
        for (const name of zip.keys()) {
          const m = name.match(/^assets\/([^/]+)\/models\/item\/([^/]+)\.json$/)
          if (!m) continue
          const [, ns, id] = m
          const names = ['zh_tw', 'en_us'].map(l => json[l + ns] ??= { ...(l === 'zh_tw' && ns === 'minecraft' && chinese), ...json(`assets/${ns}/lang/${l}.json`) }).map(l => l[`item.${ns}.${id}`] ?? l[`block.${ns}.${id}`]).filter(Boolean)
          if (!names.length) continue // a template, not an item
          items.set(short(`${ns}:${id}`), { names, recipes: [] })
          this.#spaces.add(ns)
        }
        for (const name of zip.keys()) {
          const r = name.startsWith('data/') && readRecipe(json(name))
          if (!r || !items.has(r.item)) continue
          items.get(r.item).recipes.push({ how: r.how, makes: r.makes, needs: r.needs })
          for (const need of Object.keys(r.needs)) for (const id of need.split(' or ')) this.#uses.set(id, new Set([...(this.#uses.get(id) ?? []), r.item]))
        }
        this.#readSources(zip, json, chinese)
      } catch (e) {
        this.onError(file, e)
      }
    }
    return items
  }

  #readSources(zip, json, chinese) {
    for (const name of zip.keys()) {
      const loot = name.match(/^data\/([^/]+)\/loot_table\/(blocks|entities)\/([^/]+)\.json$/)
      if (loot) {
        const from = short(`${loot[1]}:${loot[3]}`)
        for (const item of lootItems(json(name))) {
          if (item === from) continue // a block that drops itself says nothing new
          const map = this.#sources[loot[2]]
          map.set(item, [...new Set([...(map.get(item) ?? []), from])])
        }
      }
      const lang = name.match(/^assets\/([^/]+)\/lang\/en_us\.json$/)
      if (lang) {
        const [zh, en] = [{ ...(lang[1] === 'minecraft' && chinese), ...json(`assets/${lang[1]}/lang/zh_tw.json`) }, json(name)]
        for (const key of Object.keys(en)) {
          const mob = key.match(/^entity\.([^.]+)\.([^.]+)$/)
          if (mob) this.#mobs.set(short(`${mob[1]}:${mob[2]}`), [zh[key], en[key]].filter(Boolean))
        }
      }
    }
    for (const [file, tool] of [['mineable/pickaxe', 'wooden'], ['needs_stone_tool', 'stone'], ['needs_iron_tool', 'iron'], ['needs_diamond_tool', 'diamond']]) {
      for (const v of json(`data/minecraft/tags/block/${file}.json`).values ?? []) {
        const id = short(v?.id ?? v)
        // The other tags hold shovel blocks too. "wooden" comes first and is replaced
        if (!id.startsWith('#') && (tool === 'wooden' ? !this.#tools.has(id) : true)) this.#tools.set(id, tool)
      }
    }
  }

  /** What the game's files say about one item: { names, recipes, blocks: [{ id, tool }], mobs: [{ id, names }], uses: [id] }. Null when it is unknown. */
  about(id) {
    const item = this.items.get(id)
    if (!item) return null
    return {
      ...item,
      ...(this.#tools.has(id) && { tool: this.#tools.get(id) }),
      blocks: (this.#sources.blocks.get(id) ?? []).map(b => ({ id: b, names: this.items.get(b)?.names ?? [], tool: this.#tools.get(b) ?? null })),
      uses: [...(this.#uses.get(id) ?? [])],
      mobs: (this.#sources.entities.get(id) ?? []).map(m => ({ id: m, names: this.#mobs.get(m) ?? [] })),
    }
  }

  /** Items whose id or name contains every word of the question. */
  search(q, limit = 30) {
    const words = String(q).toLowerCase().replace(/^minecraft:/, '').split(/[\s_]+/).filter(Boolean)
    if (!words.length) return []
    const known = new Set(findItems(String(q)).flatMap(f => GROUPS[f.item]?.ids ?? [f.item])) // Chinese names of ordinary things
    const hits = [...this.items].filter(([id, v]) => known.has(id) || words.every(w => id.includes(w) || v.names.some(n => n.toLowerCase().includes(w))))
    return hits.sort((a, b) => a[0].length - b[0].length).slice(0, limit).map(([item, v]) => ({ item, names: v.names, recipes: v.recipes.slice(0, 4) }))
  }

  /** Null when the item exists or nothing is known about that mod; otherwise ids that look like it. */
  wrong(id) {
    if (GROUPS[id] || this.items.has(id) || !this.#spaces.has(id.includes(':') ? id.split(':')[0] : 'minecraft')) return null
    const name = id.replace(/^.*:/, '')
    const like = [...this.items.keys()].filter(k => k.replace(/^.*:/, '') === name)
    return (like.length ? like : this.search(name.split('_').at(-1), 8).map(i => i.item)).slice(0, 8)
  }
}

/** The jars of the game that owns this schematics folder: its mods, and the game itself from the launcher's folder. */
export function findJars(schematicsDir, { env = process.env, version = '1.21.1' } = {}) {
  const mods = path.join(schematicsDir, '..', 'mods')
  const game = env.APPDATA && path.join(env.APPDATA, '.minecraft', 'versions', version, `${version}.jar`)
  return [...(game && existsSync(game) ? [game] : []), ...(existsSync(mods) ? readdirSync(mods).filter(f => f.endsWith('.jar')).map(f => path.join(mods, f)) : [])]
}

/** The game's own Traditional Chinese names. They are not in the jar but in the launcher's assets folder. Empty when not found. */
export function gameChinese({ env = process.env, version = '1.21.1' } = {}) {
  const root = env.APPDATA && path.join(env.APPDATA, '.minecraft')
  const read = file => JSON.parse(readFileSync(file, 'utf8'))
  const info = root && path.join(root, 'versions', version, `${version}.json`)
  if (!info || !existsSync(info)) return {}
  const index = path.join(root, 'assets', 'indexes', `${read(info).assetIndex?.id}.json`)
  const hash = existsSync(index) && read(index).objects?.['minecraft/lang/zh_tw.json']?.hash
  const file = hash && path.join(root, 'assets', 'objects', hash.slice(0, 2), hash)
  return file && existsSync(file) ? read(file) : {}
}
