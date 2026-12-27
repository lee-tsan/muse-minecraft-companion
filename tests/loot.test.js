// Hunting for what creatures drop: the number in the bag counts, not the kills.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ActionError } from '../orchestrator/errors.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { describeCall, reportCall, runSkill } from '../orchestrator/skills/index.js'
import { explain } from '../orchestrator/errors.js'
import { rest } from '../orchestrator/skills/heal.js'

test('what counts as an order for drops', () => {
  const pearls = { rule: 'loot', item: 'ender_pearl', count: 5 }
  for (const s of ['去打五個珍珠', '打五個終界珍珠', '幫我去刷 5 顆珍珠', '去打五個珍珠回來', 'farm 5 ender pearls']) assert.deepEqual(matchRule(s), pearls, s)
  assert.deepEqual(matchRule('去打五個珍珠給我'), { ...pearls, give: true })
  assert.deepEqual(matchRule('打十根骨頭'), { rule: 'loot', item: 'bone', count: 10 })
  for (const s of ['打五隻終界使者', '去殺兩隻羊']) assert.equal(matchRule(s)?.rule, 'attack', s)
  for (const s of ['打雞蛋', '不要打珍珠', '打鐵錠', '打骨頭怪物']) assert.notEqual(matchRule(s)?.rule, 'loot', s)
})

/** herds: how many endermen stand near each spot she looks from, by number of walks so far; drop(kill) -> pearls */
function world({ herds, drop = () => 1, inv = {}, failWalk = () => null }) {
  const w = { inv: { ...inv }, pos: [0, 64, 0], walks: [], attacks: [], said: [], kills: 0 }
  const refuse = code => { throw new ActionError({ code, action: 'ask_player', evidence: {} }) }
  w.c = {
    progress: {}, memory: {}, ctx: { bridge: { protocol: 7 }, check() {} }, pickUpMs: 1,
    saveProgress() {}, tell: s => w.said.push(s), budget: () => undefined,
    state: async () => ({ pos: w.pos, dim: 'overworld', inv: { ...w.inv } }),
    async act(cmd, a) {
      if (cmd === 'attack') {
        w.attacks.push(a)
        const i = w.walks.length
        if (!herds[i]) refuse('NO_TARGET')
        herds[i]--
        const n = drop(++w.kills)
        if (n) w.inv.ender_pearl = (w.inv.ender_pearl ?? 0) + n
        return { evidence: { type: 'enderman', killed: 1, gained: {}, onGround: [] } }
      }
      assert.equal(cmd, 'goto')
      w.walks.push(a.pos)
      const code = failWalk(w.walks.length)
      if (code) refuse(code)
      w.pos = a.pos
      return { evidence: {} }
    },
  }
  return w
}
const hunt = (w, count = 5) => runSkill(w.c, { cmd: 'hunt_item', args: { item: 'ender_pearl', count } })

test('she goes on until the pearls are in the bag, and pearls she had before do not count', async () => {
  const w = world({ herds: [20], drop: k => k % 2, inv: { ender_pearl: 3 } })
  const ev = await hunt(w)
  assert.deepEqual(ev, { item: 'ender_pearl', target: 'enderman', gained: 5, killed: 9 })
  assert.equal(w.inv.ender_pearl, 8)
  assert.ok(w.attacks.every(a => a.weapon === 'melee'))
  assert.match(reportCall({ cmd: 'hunt_item' }, ev), /打到 5 個終界珍珠了，一共打倒 9 隻/)
  assert.match(describeCall({ cmd: 'hunt_item', args: { item: 'ender_pearl', count: 5 } }), /打 終界珍珠 5 個/)
})

test('with none around she looks further, past a corner she cannot reach, and comes back', async () => {
  const w = world({ herds: [1, 0, 0, 4], failWalk: n => n === 2 && 'NAV_NO_PATH' })
  assert.equal((await hunt(w)).killed, 5)
  assert.equal(w.said.length, 1)
  assert.deepEqual(w.pos, [0, 64, 0])
})

test('she gives up in the end and says how many she got', async () => {
  const w = world({ herds: [2] })
  const e = await hunt(w).then(() => null, x => x)
  assert.equal(e.err.code, 'HUNT_SHORT')
  assert.deepEqual([e.err.evidence.gained, e.err.evidence.killed, w.walks.length], [2, 2, 13])
  assert.match(explain(e.err), /只打到 2 個終界珍珠.*晚上/)
})

test('after a stop the count goes on from where it was', async () => {
  const w = world({ herds: [9] })
  const act = w.c.act
  w.c.act = async (cmd, a) => { if (w.kills === 2) throw new Error('stopped'); return act(cmd, a) }
  await assert.rejects(hunt(w), /stopped/)
  w.c.act = act
  const ev = await hunt(w)
  assert.deepEqual([ev.gained, ev.killed, w.inv.ender_pearl], [5, 5, 5])
})

test('endermen one at a time: the loner first, never into a crowd, and healed before each fight', async () => {
  const mobs = [{ uuid: 'a', pos: [10, 64, 0] }, { uuid: 'b', pos: [12, 64, 0] }, { uuid: 'c', pos: [11, 64, 3] }, { uuid: 'lone', pos: [40, 64, 0] }]
  const w = world({ herds: [9] })
  let hp = 9
  const act = w.c.act
  w.c.restMs = 2000
  w.c.ctx.bridge.look = async () => ({ ok: true, entities: mobs.map(m => ({ ...m, type: 'enderman', refuse: null, dist: m.pos[0] })) })
  w.c.state = async () => ({ pos: w.pos, dim: 'overworld', hp, food: 20, armor: ['iron_helmet'], inv: { ...w.inv } })
  w.inv.carved_pumpkin = 1
  const heal = setInterval(() => { hp = Math.min(20, hp + 4) }, 200)
  const fights = [], worn = []
  w.c.act = async (cmd, a) => {
    if (cmd === 'equip') return worn.push(a.item) && { evidence: {} }
    if (cmd !== 'attack') return act(cmd, a)
    assert.ok(hp >= 18)
    fights.push(a.target)
    mobs.splice(mobs.findIndex(m => m.uuid === a.target), 1)
    return act(cmd, a)
  }
  const e = await hunt(w).then(() => null, x => x)
  clearInterval(heal)
  assert.deepEqual(fights, ['lone'])
  assert.deepEqual(worn, ['carved_pumpkin', 'iron_helmet'])
  assert.equal(e.err.evidence.crowd, true)
  assert.match(explain(e.err), /只打到 1 個.*擠在一起/)
})

test('too weak and nothing to eat: she stops instead of dying', async () => {
  const w = world({ herds: [9] })
  w.c.restMs = 30
  w.c.state = async () => ({ pos: w.pos, dim: 'overworld', hp: 5, food: 3, inv: {} })
  w.c.act = async () => { throw new ActionError({ code: 'NO_FOOD', action: 'ask_player', evidence: {} }) }
  await assert.rejects(hunt(w), e => e.err.code === 'TOO_WEAK')
})

test('one that teleports back to the others is let go, and fought where it comes to her alone', async () => {
  const mobs = [{ uuid: 'a', pos: [60, 64, 0], hp: 40 }, { uuid: 'b', pos: [62, 64, 0], hp: 40 }, { uuid: 'lone', pos: [20, 64, 0], hp: 40 }]
  const w = world({ herds: Array(9).fill(9) })
  let hp = 20
  const act = w.c.act, why = [], opts = []
  w.c.restMs = 2000
  w.c.ctx.bridge.look = async () => ({ ok: true, entities: mobs.map(m => ({ ...m, type: 'enderman', refuse: null, dist: Math.abs(m.pos[0] - w.pos[0]) })) })
  w.c.state = async () => ({ pos: w.pos, dim: 'overworld', hp, food: 20, inv: { ...w.inv } })
  w.c.act = async (cmd, a, o) => {
    if (cmd !== 'attack') {
      if (cmd === 'goto' && why.length === 2) { // it is after her and hits her on the way back
        assert.equal(await o.stopWhen({ hp: 20 }), null)
        mobs[2].pos = [2, 64, 0]
        assert.equal(await o.stopWhen({ hp: 19 }), null) // no blow
        why.push(await o.stopWhen({ hp: 13 }))
        hp = 13
        throw new ActionError({ code: 'PULLED_BACK', action: 'ask_player', evidence: { why: 'attacked' } })
      }
      return act(cmd, a)
    }
    opts.push([a.target, !!o.stopWhen])
    if (!o.stopWhen) return act(cmd, a)
    const it = mobs.find(m => m.uuid === a.target)
    assert.equal(await o.stopWhen({ hp: 3 }), null) // alone with it she does not turn round, however badly hurt
    it.pos = [58, 64, 3]
    why.push(await o.stopWhen({ hp }))
    it.pos = [20, 64, 0]
    throw new ActionError({ code: 'PULLED_BACK', action: 'ask_player', evidence: { why: 'crowd' } })
  }
  assert.equal((await hunt(w, 1)).gained, 1)
  assert.deepEqual(why, ['crowd', 'crowd', 'attacked'])
  // At 13 health, but it is on her: no resting now, and no letting go
  assert.deepEqual(opts, [['lone', true], ['lone', true], ['lone', false]])
})

test('hit while she rests: she fights back', async () => {
  const w = world({ herds: [9] })
  let hp = 12
  w.c.restMs = 300
  w.c.ctx.bridge.look = async () => ({ ok: true, entities: ['x', 'y'].map((uuid, i) => ({ uuid, type: 'enderman', pos: [i + 2, 64, 0], hp: 40, refuse: null, dist: i + 2 })) })
  w.c.state = async () => ({ pos: w.pos, dim: 'overworld', hp, food: 20, inv: { ...w.inv } })
  setTimeout(() => { hp = 5.6 }, 100)
  assert.equal((await hunt(w, 1)).gained, 1)
  assert.deepEqual(w.attacks.map(a => a.target), ['x'])
})

/** hp and food as given, and an attack that must not happen while she is weak */
function hurt({ hp, food, meals = 0 }) {
  const w = world({ herds: [0] })
  Object.assign(w, { hp, food, eaten: 0, fights: 0 })
  w.c.restMs = 1200
  w.c.state = async () => ({ pos: w.pos, dim: 'overworld', hp: w.hp, food: w.food, inv: { ...w.inv } })
  w.c.act = async (cmd, a) => {
    if (cmd === 'eat') {
      if (w.eaten >= meals) throw new ActionError({ code: 'MISSING_MATERIAL', action: 'prereq', evidence: {} })
      w.eaten++
      Object.assign(w, { hp: 20, food: 20 })
      return { evidence: {} }
    }
    assert.equal(cmd, 'attack')
    w.fights++
    w.inv.bone = (w.inv.bone ?? 0) + 1
    return { evidence: { type: 'skeleton', killed: 1, gained: {}, onGround: [] } }
  }
  return w
}
const order = (w, cmd, args) => runSkill(w.c, { cmd, args }).then(() => null, e => e)

test('badly hurt with nothing to eat she does not go out, whatever she is sent to fight', async () => {
  for (const [cmd, args] of [['hunt_item', { item: 'bone', count: 3 }], ['attack', { target: 'zombie', count: 2 }], ['attack', { target: 'hostile' }]]) {
    const w = hurt({ hp: 6, food: 8 })
    const e = await order(w, cmd, args)
    assert.equal(e?.err?.code, 'TOO_WEAK', cmd)
    assert.match(explain(e.err), /血 6.*再打會死/)
    assert.deepEqual([w.fights, w.walks.length, w.said], [0, 0, []])
  }
})

test('with food she eats first and then goes', async () => {
  for (const [cmd, args] of [['hunt_item', { item: 'bone', count: 1 }], ['attack', { target: 'zombie' }]]) {
    const w = hurt({ hp: 6, food: 8, meals: 1 })
    assert.equal(await order(w, cmd, args), null)
    assert.deepEqual([w.eaten, w.fights, w.said], [1, 1, ['我先補一下血再打']])
  }
})

test('a scratch, or a cow, is no reason to wait, and neither is one that is hitting her', async () => {
  for (const [hp, target] of [[14, 'zombie'], [6, 'cow']]) {
    const w = hurt({ hp, food: 8 })
    assert.equal(await order(w, 'attack', { target }), null)
    assert.equal(w.fights, 1)
  }
  // Neither one that she is not after, nor an archer that hits her from afar, is a reason to go out weak
  for (const [cmd, args, type, d, fights] of [
    ['attack', { target: 'zombie' }, 'zombie', 3, 1], ['attack', { target: 'zombie' }, 'skeleton', 3, 0], ['attack', { target: 'skeleton' }, 'skeleton', 12, 0],
    ['hunt_item', { item: 'bone', count: 1 }, 'skeleton', 3, 1], ['hunt_item', { item: 'bone', count: 1 }, 'skeleton', 12, 0],
  ]) {
    const w = hurt({ hp: 12, food: 18 })
    w.c.ctx.bridge.look = async () => ({ ok: true, entities: [{ type, dist: d, uuid: 'u', pos: [d, 64, 0] }] })
    setTimeout(() => { w.hp = 7 }, 100)
    assert.equal((await order(w, cmd, args))?.err.code, fights ? undefined : 'TOO_WEAK')
    assert.equal(w.fights, fights, `${cmd} ${type} ${d}`)
  }
})

test('only an empty bag is a reason to give up at once, and under her roof not even that', async () => {
  const waits = async (code, opts) => {
    const w = hurt({ hp: 6, food: 8 })
    w.c.act = async () => { throw new ActionError({ code, action: 'retry', evidence: {} }) }
    const t = Date.now()
    await assert.rejects(rest(w.c, opts), e => e.err.code === 'TOO_WEAK')
    return Date.now() - t >= w.c.restMs
  }
  assert.deepEqual(await Promise.all([waits('MISSING_MATERIAL', {}), waits('CMD_TIMEOUT', {}), waits('MISSING_MATERIAL', { patient: true })]), [false, true, true])
})
