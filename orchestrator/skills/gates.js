// She opens the gate of a pen on her way in, and the body leaves it open. This shuts the ones that were shut before.
import { ActionError } from '../errors.js'

const RANGE = 32
const UP = 3 // 65 x 7 x 65 blocks is as much as the body looks at in one go

async function gatesAround(c, at) {
  const [x, y, z] = at.map(Math.floor)
  const r = await c.ctx.bridge.look(`/blocks?from=${[x - RANGE, y - UP, z - RANGE]}&to=${[x + RANGE, y + UP, z + RANGE]}&states=1`).catch(() => null)
  const gates = new Map()
  if (!r?.ok) return gates
  const [w, , l] = r.size
  const open = r.palette.map(p => (/fence_gate\[/.test(p) ? /open=true/.test(p) : null))
  r.data.forEach((n, i) => {
    if (open[n] !== null) gates.set([i % w, Math.floor(i / (w * l)), Math.floor(i / w) % l].map((v, j) => v + r.from[j]).join(), open[n])
  })
  return gates
}

/** Runs fn(), then goes back to where she stood and shuts the gates that she left open. Never makes fn() fail. */
export async function shutGates(c, fn) {
  const start = (await c.state())?.pos?.map(Math.floor)
  const before = start ? await gatesAround(c, start) : new Map()
  const shut = [...before].filter(([, open]) => !open).map(([key]) => key)
  if (!shut.length) return fn()
  const tidy = async () => {
    const now = await gatesAround(c, start)
    const left = shut.filter(key => now.get(key) === true)
    if (!left.length) return
    const s = await c.state()
    // Any item will do for a click on a gate, but not one that does something to it or to an animal next to it
    const item = ['shears', 'stick', 'cobblestone', 'dirt', ...Object.keys(s?.inv ?? {}).filter(id => /_(sword|pickaxe|axe|planks|log)$/.test(id))].find(id => s?.inv?.[id] > 0)
    if (!item) return
    await c.act('goto', { pos: start, range: 1 }, { budget: undefined }) // out of the pen first
    for (const key of left) {
      const pos = key.split(',').map(Number)
      if ((await gatesAround(c, start)).get(key) === true) await c.act('use_item', { item, pos })
    }
  }
  const quietly = () => tidy().catch(e => { if (!(e instanceof ActionError)) throw e })
  let result
  try {
    result = await fn()
  } catch (e) {
    if (e instanceof ActionError) await quietly()
    throw e
  }
  await quietly()
  return result
}
