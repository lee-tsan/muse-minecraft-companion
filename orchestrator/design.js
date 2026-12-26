// A building drawn as text layers becomes a Sponge v2 schematic, which the body builds with Baritone.
//   palette: { ".": "air", "C": "cobblestone", "D": "oak_door[facing=south,half=lower]" }
//   layers: bottom to top; in each layer the rows go from north to south (z), the characters from west to east (x)
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

export const MAX_SIDE = 32
const BLOCK = /^[a-z0-9_]+(\[[a-z0-9_]+=[a-z0-9_]+(,[a-z0-9_]+=[a-z0-9_]+)*\])?$/
// The other half of a door or bed, and blocks that are placed as another item
const NO_ITEM = /\[(?:.*,)?(half=upper|part=head)\b/
const ITEM = { wall_torch: 'torch', redstone_wall_torch: 'redstone_torch', soul_wall_torch: 'soul_torch', redstone_wire: 'redstone' }

/**
 * Baritone cannot place these, and it would replace fences and panes for ever: once they join their neighbours they no
 * longer match the drawing. They are left out of the schematic, and she puts them in by hand afterwards. */
const BY_HAND = /(_door|_bed|torch|_button|lever|ladder|lantern|_fence|_wall|_pane|iron_bars|chain)$/

/** Checks a design. Returns { ok, errors } or
 * { ok, size: [w, h, l], blocks: [[x, y, z, state]], materials, extras: [{ item, at: [x, y, z], facing?, face? }] } */
export function readDesign({ palette, layers } = {}) {
  const errors = []
  if (!palette || typeof palette !== 'object' || Array.isArray(palette)) errors.push('palette must be an object of one character -> block')
  else for (const [k, v] of Object.entries(palette)) {
    if ([...k].length !== 1) errors.push(`palette key "${k}" must be one character`)
    if (typeof v !== 'string' || !BLOCK.test(v.replace(/^minecraft:/, ''))) errors.push(`palette "${k}": "${v}" is not a block like oak_planks or oak_door[facing=south,half=lower]`)
  }
  if (!Array.isArray(layers) || !layers.length || layers.length > MAX_SIDE) errors.push(`layers must be a list of 1 to ${MAX_SIDE} layers, bottom first`)
  if (errors.length) return { ok: false, errors }
  const l = layers[0].length, w = [...(layers[0][0] ?? '')].length
  if (!l || !w || l > MAX_SIDE || w > MAX_SIDE) return { ok: false, errors: [`every layer must have 1 to ${MAX_SIDE} rows of 1 to ${MAX_SIDE} characters`] }
  const blocks = [], materials = {}, extras = []
  layers.forEach((rows, y) => {
    if (!Array.isArray(rows) || rows.length !== l) return errors.push(`layers[${y}] must have ${l} rows like the first layer`)
    rows.forEach((row, z) => {
      const chars = [...String(row)]
      if (chars.length !== w) return errors.push(`layers[${y}][${z}] must have ${w} characters like the first row`)
      chars.forEach((ch, x) => {
        const state = palette[ch]?.replace(/^minecraft:/, '')
        if (!state) return errors.push(`layers[${y}][${z}]: "${ch}" is not in the palette`)
        const id = state.replace(/\[.*$/, '')
        const byHand = BY_HAND.test(id)
        blocks.push([x, y, z, byHand ? 'air' : state])
        if (state === 'air' || NO_ITEM.test(state)) return
        const item = ITEM[id] ?? id
        materials[item] = (materials[item] ?? 0) + 1
        const facing = /\bfacing=(north|south|east|west)\b/.exec(state)?.[1]
        const face = /\bface=(floor|wall|ceiling)\b/.exec(state)?.[1]
        if (byHand) extras.push({ item, at: [x, y, z], ...(facing && { facing }), ...(face && { face }) })
      })
    })
  })
  if (errors.length) return { ok: false, errors: errors.slice(0, 20) }
  return { ok: true, size: [w, layers.length, l], blocks, materials, extras }
}

const varint = n => {
  const out = []
  do {
    let b = n & 0x7f
    n >>>= 7
    if (n) b |= 0x80
    out.push(b)
  } while (n)
  return out
}

/** Writes the design as a gzipped Sponge v2 schematic. */
export function writeSchematic(file, { size: [w, h, l], blocks }) {
  const num = (bytes, v) => {
    const b = Buffer.alloc(bytes)
    b.writeIntBE(v, 0, bytes)
    return b
  }
  const tag = (type, name, body) => Buffer.concat([num(1, type), num(2, Buffer.byteLength(name)), Buffer.from(name), body])
  const end = num(1, 0)
  const ids = new Map()
  const grid = new Array(w * h * l).fill(0)
  ids.set('minecraft:air', 0)
  for (const [x, y, z, state] of blocks) {
    const key = `minecraft:${state}`
    if (!ids.has(key)) ids.set(key, ids.size)
    grid[(y * l + z) * w + x] = ids.get(key)
  }
  const data = Buffer.from(grid.flatMap(varint))
  const nbt = tag(10, 'Schematic', Buffer.concat([
    tag(3, 'Version', num(4, 2)), tag(3, 'DataVersion', num(4, 3955)),
    tag(2, 'Width', num(2, w)), tag(2, 'Height', num(2, h)), tag(2, 'Length', num(2, l)), tag(3, 'PaletteMax', num(4, ids.size)),
    tag(10, 'Palette', Buffer.concat([...[...ids].map(([k, v]) => tag(3, k, num(4, v))), end])),
    tag(7, 'BlockData', Buffer.concat([num(4, data.length), data])), end]))
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, zlib.gzipSync(nbt))
}
