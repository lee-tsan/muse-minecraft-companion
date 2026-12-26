// Bone meal, enchanting, and the totems and potions her reflexes use (protocol 7).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities, checkCall } from '../orchestrator/capabilities/index.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { bestOfKind, enchantText } from '../orchestrator/gear.js'
import { Memory } from '../orchestrator/memory.js'
import { Tracer } from '../orchestrator/tracer.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until } from './helpers.js'

async function setup(t, { protocol = 7 } = {}) {
  const body = await new FakeBody({ protocol }).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20], reconnectMs: [10, 50], checkMs: 100 })
  const caps = loadCapabilities('vanilla')
  const llm = { chatJson: async () => ({ data: { route: 'chat', ack: '嗯嗯', calls: [] }, ms: 0 }) }
  const traces = []
  const tracer = new Tracer(null)
  tracer.log = (id, stage, data) => traces.push({ stage, ...data })
  const memory = new Memory({ dir: tempDir(t), botId: 'dahye', worldId: 'w', bodyPack: 'vanilla' })
  const arbiter = new Arbiter({ bridge, baseRetryMs: 10 })
  const mailbox = new L2Mailbox({ token: 'mailbox-token-for-tests', validate: () => ({ ok: true }) })
  const brain = new Brain({ cfg: { wakeNames: ['多慧'], botId: 'dahye', worldId: 'w', owner: 'Player1' }, bridge, arbiter, memory, desk: new FrontDesk({ llm, caps: caps.l1 }), mailbox, caps, tracer, retryDelayMs: 5 })
  t.after(async () => {
    memory.flush()
    bridge.stop()
    await mailbox.close()
    await body.close()
    assert.deepEqual(traces.filter(x => x.stage === 'bug').map(x => x.error), [])
  })
  bridge.start()
  await until(() => !arbiter.offline && bridge.protocol === protocol)
  const heard = re => until(() => body.said.find(s => re.test(s)), 3000, `someone to say ${re}; said: ${body.said.join(' | ')}`)
  return { body, brain, heard, memory }
}

test('bone meal, enchanting and the remedies in words', () => {
  assert.deepEqual(matchRule('把田催熟'), { rule: 'bone_meal' })
  assert.deepEqual(matchRule('用骨粉催這棵樹苗'), { rule: 'bone_meal', that: true })
  assert.deepEqual(matchRule('灑 10 個骨粉'), { rule: 'bone_meal', count: 10 })
  assert.deepEqual(matchRule('把田催熟 5 格'), { rule: 'bone_meal', range: 5 })
  assert.deepEqual(matchRule('幫我把這把鎬附魔'), { rule: 'enchant', kind: 'pickaxe', theirs: true })
  assert.deepEqual(matchRule('附魔鐵劍'), { rule: 'enchant', item: 'iron_sword' })
  assert.deepEqual(matchRule('附魔一本書，選第三個'), { rule: 'enchant', item: 'book', option: 3 })
  assert.deepEqual(matchRule('去附魔台把鑽石鎬附魔'), { rule: 'enchant', item: 'diamond_pickaxe' })
  assert.deepEqual(matchRule('不要自動喝藥水'), { rule: 'remedy', autoPotion: false })
  assert.deepEqual(matchRule('自動拿圖騰'), { rule: 'remedy', autoTotem: true })
  for (const [s, rule] of [['給我 3 個骨粉', 'give'], ['拿骨粉給我', 'give'], ['給我附魔台', 'give']]) assert.equal(matchRule(s)?.rule, rule, s)
  for (const s of ['做一個附魔台', '附魔台在哪', '附魔書給我', '做一些骨粉', '書架要怎麼做'])
    assert.ok(!['bone_meal', 'enchant', 'remedy'].includes(matchRule(s)?.rule), s)
  assert.equal(bestOfKind({ stone_pickaxe: 1, diamond_pickaxe: 1, iron_pickaxe: 2 }, 'pickaxe'), 'diamond_pickaxe')
  assert.equal(enchantText({ efficiency: 3, unbreaking: 1, silk_touch: 1 }), '效率 III、耐久 I、絲綢之觸 I')
})

test('plans may use them, and are checked', () => {
  const { l2 } = loadCapabilities('vanilla')
  assert.equal(checkCall(l2, { cmd: 'enchant', args: { item: 'iron_pickaxe', option: 3 } }).ok, true)
  assert.equal(checkCall(l2, { cmd: 'enchant', args: { item: 'iron_pickaxe', option: 4 } }).code, 'BAD_ARGS')
  assert.equal(checkCall(l2, { cmd: 'bone_meal', args: { range: 8, count: 20 } }).ok, true)
})

test('bone meal around the player, from a chest or made from bones', async t => {
  const { body, heard, memory } = await setup(t)
  body.world.players.Player1 = [10, 64, 10]
  body.world.young = 4
  body.world.inv.bone_meal = 10
  body.chat('Player1', '多慧，把田催熟')
  await heard(/^好，我用骨粉把你附近 8 格內還沒長好的作物和樹苗催熟$/)
  await heard(/^催好了，用了 8 個骨粉，長好 4 格，骨粉還剩 2 個$/)
  assert.deepEqual(body.world.lastMeal, { from: [2, 61, 2], to: [18, 67, 18] })
  body.chat('Player1', '多慧，用骨粉催熟')
  await heard(/附近沒有還沒長好、能用骨粉催的作物或樹苗/)
  // none on her: a chest she knows has some
  body.world.young = 2
  delete body.world.inv.bone_meal
  body.addChest([2, 64, 0], { bone_meal: 5 })
  memory.updateChest({ pos: [2, 64, 0], items: { bone_meal: 5 } })
  body.chat('Player1', '多慧，灑骨粉催熟')
  await heard(/先去箱子拿/)
  await heard(/^催好了，用了 4 個骨粉，長好 2 格/)
  // none anywhere, and no bones either
  body.world.young = 2
  body.world.chests = {}
  memory.updateChest({ pos: [2, 64, 0], items: {} })
  delete body.world.inv.bone_meal
  body.chat('Player1', '多慧，幫我催熟作物')
  await heard(/沒有骨粉，也沒有骨頭可以做/)
})

test('enchanting what she carries; what the player holds has to be handed over', async t => {
  const { body, heard } = await setup(t)
  body.world.players.Player1 = [10, 64, 10]
  body.world.inv = { iron_pickaxe: 1, stone_pickaxe: 1, lapis_lazuli: 3 }
  body.world.enchantingTable = true
  body.world.xp = 30
  body.chat('Player1', '多慧，附魔你的鎬')
  await heard(/^好，我去附魔台把我的鐵鎬附魔，選我付得起最好的那項$/)
  await heard(/^附魔好了，鐵鎬得到效率 III、耐久 I，這項要 30 級，扣了 3 級，我還剩 27 級$/)
  // the player holds a sword and says "this one"
  body.chat('Player1', '多慧，幫我把這把劍附魔', { held: 'diamond_sword' })
  await heard(/^鑽石劍在你手上，我只能附魔我身上的東西。先把它丟給我（按 Q），再叫我附魔$/)
  body.chat('Player1', '多慧，附魔弓')
  await heard(/^我身上沒有弓，要附魔的話先把它丟給我$/)
  // levels: option 3 needs 30
  body.world.inv.lapis_lazuli = 3
  body.chat('Player1', '多慧，附魔石鎬，選第三個')
  await heard(/還差 3 級/)
  body.chat('Player1', '多慧，附魔鐵鎬')
  await heard(/我的鐵鎬已經附魔過了，或是不能附魔/)
  body.world.enchantingTable = false
  body.chat('Player1', '多慧，附魔石鎬，選第一個')
  await heard(/附近 16 格內沒有附魔台/)
})

test('lapis from a chest she knows', async t => {
  const { body, heard, memory } = await setup(t)
  body.world.inv = { book: 1 }
  body.world.enchantingTable = true
  body.world.xp = 10
  body.addChest([2, 64, 0], { lapis_lazuli: 20 })
  memory.updateChest({ pos: [2, 64, 0], items: { lapis_lazuli: 20 } })
  body.chat('Player1', '多慧，附魔一本書，選第一個')
  await heard(/我身上沒有青金石，先去箱子拿/)
  await heard(/^附魔好了，那本書得到效率 I、耐久 I，這項要 5 級，扣了 1 級，我還剩 9 級$/)
})

test('she says what her reflexes used, and the switches stay after a restart of the body', async t => {
  const { body, heard, memory } = await setup(t)
  body.world.players.Player1 = [10, 64, 10]
  body.chat('Player1', '多慧，跟著我')
  await heard(/^好，我跟著你/)
  body.remedy('totem', 5.4)
  await heard(/^我把不死圖騰拿到副手了，剛剛只剩 5 點血，有危險它會救我一命$/)
  body.remedy('fire resistance', 12)
  await heard(/喝了一瓶抗火藥水/)
  const n = body.said.length
  body.remedy('totem', 4) // once a minute is enough
  await new Promise(r => setTimeout(r, 100))
  assert.equal(body.said.slice(n).filter(s => /圖騰/.test(s)).length, 0)
  body.chat('Player1', '多慧，不要自動喝藥水')
  await heard(/^好，我不自己喝藥水了$/)
  assert.equal(body.reflexCfg.autoPotion, false)
  assert.deepEqual(memory.world.remedies, { autoPotion: false })
  body.reflexCfg.autoPotion = true // the game restarted
  body.restart?.()
  body.publish('system', { event: 'hello', boot: 'b2', protocol: 7 })
  await until(() => body.reflexCfg.autoPotion === false, 3000, 'the switch to be sent again')
})

test('an older body hears of none of it', async t => {
  const { body, heard } = await setup(t, { protocol: 6 })
  body.world.inv = { iron_pickaxe: 1 }
  body.chat('Player1', '多慧，附魔鐵鎬')
  await heard(/^附魔我還不會，要等我的身體更新$/)
  body.chat('Player1', '多慧，把田催熟')
  await heard(/^用骨粉催熟我還不會，要等我的身體更新$/)
  body.chat('Player1', '多慧，自動拿圖騰')
  await heard(/^自動拿圖騰我還不會，要等我的身體更新$/)
})
