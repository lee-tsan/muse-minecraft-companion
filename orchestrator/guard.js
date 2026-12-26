// Protected areas: boxes where she must not break or place anything, for example around the player's house.
// The body has no such setting, so it is enforced here: before an action, and by watching where she is while it runs.
import { fail } from './errors.js'

/** She can reach blocks up to 4.5 away, and in the game she still moves up to 2 blocks after the order to stop. */
export const MARGIN = 8
/** Actions that may break or place blocks. goto, come and follow only when they may dig. */
const CHANGES = new Set(['gather', 'dig_block', 'place_block', 'build_schematic', 'craft', 'smelt', 'use_item', 'harvest', 'plant', 'build_portal', 'tunnel', 'clear_area'])
// At most a table or a furnace, put next to her: only inside the area itself
const SOFT = new Set(['craft', 'smelt'])
// Given the boxes as `avoid`, a new body keeps out of them itself
const AVOIDS = new Set(['gather', 'harvest', 'plant', 'tunnel', 'clear_area'])
const MOVES = new Set(['goto', 'come', 'follow'])

export const inBox = (pos, a, margin = 0) => pos.every((v, i) => v >= a.min[i] - margin && v <= a.max[i] + margin + (i === 1 ? 0 : 0.999))

export class Guard {
  /** areas() -> [{ name, min, max, dim }] */
  constructor(areas, sizeOf = () => null) {
    Object.assign(this, { areas, sizeOf })
  }

  /** The first area that overlaps the box from `min` with `size` blocks. */
  overlaps(min, size, dim) {
    const max = min.map((v, i) => v + size[i] - 1)
    return this.areas().find(a => (!a.dim || !dim || a.dim === dim) && a.min.every((v, i) => v <= max[i] && a.max[i] >= min[i])) ?? null
  }

  marginFor(cmd) {
    return SOFT.has(cmd) ? 0 : MARGIN
  }

  /** The body keeps out of the boxes by itself, and may walk through one on its way. */
  selfGuarded(cmd) {
    return Boolean(this.bodyAvoids && AVOIDS.has(cmd))
  }

  /** The boxes to send along, for the body to keep out of. */
  avoid(cmd) {
    return AVOIDS.has(cmd) && this.areas().length ? this.areas().map(({ min, max }) => ({ min, max })) : null
  }

  /** Does this action change blocks at all? */
  touches(cmd, args = {}) {
    return CHANGES.has(cmd) || (MOVES.has(cmd) && args.dig === true)
  }

  areaAt(pos, dim, margin = 0) {
    return pos ? this.areas().find(a => (!a.dim || !dim || a.dim === dim) && inBox(pos, a, margin)) ?? null : null
  }

  /** When she is shut in, the body may dig her out and put the blocks back. Not where nothing may be dug. */
  mayBreakOut(cmd, state) {
    if (!this.areas().length) return true
    // Following goes on for long and leads anywhere
    return cmd !== 'follow' && !this.areaAt(state?.pos, state?.dim, MARGIN)
  }

  /** Before an action: null if it may go ahead, { err } if it must not, or { leave } to step out of an area first. */
  check(cmd, args, state) {
    if (!this.touches(cmd, args) || !this.areas().length || this.selfGuarded(cmd)) return null
    const dim = state?.dim
    const size = cmd === 'build_schematic' && this.sizeOf(args.file)
    const origin = args.origin ?? state?.pos?.map(Math.floor)
    if (size && origin) {
      const a = this.overlaps(origin, size, dim)
      if (a) return { err: fail('PROTECTED_AREA', where(a, origin)) }
    }
    for (const p of [args.pos, args.origin].filter(Boolean)) {
      const a = this.areaAt(p, args.dim ?? dim, cmd === 'goto' ? MARGIN : 0)
      if (a) return { err: fail('PROTECTED_AREA', where(a, p)) }
    }
    const here = this.areaAt(state?.pos, dim, this.marginFor(cmd))
    if (!here) return null
    // The player agreed to a portal right where she stands, not somewhere else
    if ((cmd === 'build_schematic' && !args.origin) || cmd === 'build_portal') return { err: fail('PROTECTED_AREA', where(here, state.pos)) }
    return { leave: outside(state.pos, here) }
  }

  /** While an action runs: is she now too close to an area? */
  tooClose(state, cmd) {
    if (this.selfGuarded(cmd)) return null
    return this.areaAt(state?.pos, state?.dim, this.marginFor(cmd))
  }

  /** What the error tells: which area, how far, and where to stand instead. */
  where(area, pos) {
    return where(area, pos)
  }
}

const DIRS = [[0, -1, '北'], [0, 1, '南'], [1, 0, '東'], [-1, 0, '西']]

/** { area, pos, dist, away, toward }: how far from the box, the nearest spot clear of it, and the direction of that spot. */
function where(a, pos) {
  if (!pos) return { area: a.name }
  const p = pos.map(Math.floor)
  const gap = p.map((v, i) => Math.max(a.min[i] - v, 0, v - a.max[i]))
  const away = outside(p, a)
  const d = [away[0] - p[0], away[2] - p[2]]
  return { area: a.name, pos: p, dist: Math.round(Math.hypot(gap[0], gap[2])), away, toward: DIRS.find(([x, z]) => Math.sign(d[0]) === x && Math.sign(d[1]) === z)?.[2] ?? null }
}

/** The nearest spot outside the area and its margin, at the same height. */
function outside(pos, a) {
  const options = []
  for (const i of [0, 2]) {
    options.push(pos.map((v, j) => (j === i ? a.min[i] - MARGIN - 2 : v)))
    options.push(pos.map((v, j) => (j === i ? a.max[i] + MARGIN + 3 : v)))
  }
  return options.sort((p, q) => Math.hypot(p[0] - pos[0], p[2] - pos[2]) - Math.hypot(q[0] - pos[0], q[2] - pos[2]))[0].map(Math.floor)
}
