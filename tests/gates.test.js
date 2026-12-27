// Gates of a pen: shut again after shearing, and only those that were shut.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ActionError } from '../orchestrator/errors.js'
import { runSkill } from '../orchestrator/skills/index.js'

function pen({ gates, inv = { shears: 1 }, opens = ['5,64,0'], fails }) {
  const w = { gates: { ...gates }, pos: [0, 64, 0], log: [] }
  w.c = {
    progress: {}, memory: {}, saveProgress() {}, tell() {}, budget: () => undefined, state: async () => ({ pos: w.pos, inv }),
    ctx: {
      check() {}, bridge: {
        protocol: 7, look: async path => {
          const q = new URL(path, 'http://x').searchParams, [from, to] = ['from', 'to'].map(k => q.get(k).split(',').map(Number)), size = to.map((v, i) => v - from[i] + 1)
          assert.ok(size[0] * size[1] * size[2] <= 32768)
          const palette = ['air', 'oak_fence_gate[facing=north,in_wall=false,open=false]', 'oak_fence_gate[facing=north,in_wall=false,open=true]']
          const data = Array.from({ length: size[0] * size[1] * size[2] }, (_, i) => {
            const g = w.gates[[from[0] + i % size[0], from[1] + Math.floor(i / (size[0] * size[2])), from[2] + Math.floor(i / size[0]) % size[2]].join()]
            return g === undefined ? 0 : g ? 2 : 1
          })
          return { ok: true, from, size, palette, data }
        },
      },
    },
    async act(cmd, a) {
      w.log.push(cmd)
      if (cmd === 'shear') {
        w.pos = [8, 64, 0]
        for (const g of opens) w.gates[g] = true
        if (fails) throw new ActionError({ code: fails, action: 'ask_player', evidence: {} })
        return { evidence: { sheared: 2 } }
      }
      if (cmd === 'goto') w.pos = a.pos
      if (cmd === 'use_item') {
        assert.deepEqual(w.pos, [0, 64, 0], 'she shuts it from outside')
        w.gates[a.pos.join()] = !w.gates[a.pos.join()]
      }
      return { evidence: {} }
    },
  }
  return w
}
const shear = w => runSkill(w.c, { cmd: 'shear', args: { count: 2 } })

test('the gate she opened is shut from outside, one that stood open stays open', async () => {
  const w = pen({ gates: { '5,64,0': false, '9,64,3': true } })
  assert.equal((await shear(w)).sheared, 2)
  assert.deepEqual(w.gates, { '5,64,0': false, '9,64,3': true })
  assert.deepEqual(w.log, ['shear', 'goto', 'use_item'])
})

test('nothing to shut, nothing done; and it is shut as well when the shearing fails', async () => {
  const none = pen({ gates: { '5,64,0': false }, opens: [] })
  await shear(none)
  assert.deepEqual(none.log, ['shear'])
  const w = pen({ gates: { '5,64,0': false }, fails: 'NAV_NO_PATH' })
  await assert.rejects(shear(w), e => e.err.code === 'NAV_NO_PATH')
  assert.equal(w.gates['5,64,0'], false)
})
