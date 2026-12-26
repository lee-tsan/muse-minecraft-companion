// Looking things up about the game, and packing her bag with it.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { Arbiter } from '../orchestrator/arbiter.js'
import { Brain } from '../orchestrator/brain.js'
import { BridgeClient } from '../orchestrator/bridgeClient.js'
import { loadCapabilities } from '../orchestrator/capabilities/index.js'
import { Catalog, gameChinese } from '../orchestrator/catalog.js'
import { Knowledge, gameQuestion } from '../orchestrator/knowledge.js'
import { matchRule } from '../orchestrator/l0Rules.js'
import { FrontDesk } from '../orchestrator/l1Frontdesk.js'
import { L2Mailbox } from '../orchestrator/l2Mailbox.js'
import { Memory } from '../orchestrator/memory.js'
import { decidePack, packOrder, packPrompt } from '../orchestrator/pack.js'
import { estimateTokens } from '../orchestrator/promptBuilder.js'
import { Tracer } from '../orchestrator/tracer.js'
import { FakeBody } from './fakeBody.js'
import { tempDir, until } from './helpers.js'
import { zip } from './zip.js'

/** A tiny game: what the real jar looks like, with made-up contents. */
function catalog(t) {
  const dir = tempDir(t), file = path.join(dir, 'game.jar')
  const item = (...ids) => Object.fromEntries(ids.map(i => [`assets/minecraft/models/item/${i}.json`, {}]))
  writeFileSync(file, zip({
    ...item('diamond', 'diamond_ore', 'diamond_pickaxe', 'shield', 'oak_planks', 'iron_ingot', 'gunpowder', 'breeze_rod'),
    'assets/minecraft/lang/en_us.json': { 'item.minecraft.diamond': 'Diamond', 'block.minecraft.diamond_ore': 'Diamond Ore', 'item.minecraft.diamond_pickaxe': 'Diamond Pickaxe', 'item.minecraft.shield': 'Shield', 'block.minecraft.oak_planks': 'Oak Planks', 'item.minecraft.iron_ingot': 'Iron Ingot', 'item.minecraft.gunpowder': 'Gunpowder', 'item.minecraft.breeze_rod': 'Breeze Rod', 'entity.minecraft.creeper': 'Creeper' },
    'data/minecraft/recipe/shield.json': { type: 'minecraft:crafting_shaped', pattern: ['WoW', 'WWW', ' W '], key: { W: { tag: 'minecraft:planks' }, o: { item: 'minecraft:iron_ingot' } }, result: { id: 'minecraft:shield', count: 1 } },
    'data/minecraft/tags/block/mineable/pickaxe.json': { values: ['minecraft:diamond_ore', '#minecraft:walls'] },
    'data/minecraft/tags/block/needs_iron_tool.json': { values: ['minecraft:diamond_ore'] },
    'data/minecraft/loot_table/blocks/diamond_ore.json': { pools: [{ entries: [{ type: 'minecraft:alternatives', children: [{ type: 'minecraft:item', name: 'minecraft:diamond_ore' }, { type: 'minecraft:item', name: 'minecraft:diamond' }] }] }] },
    'data/minecraft/loot_table/entities/creeper.json': { pools: [{ entries: [{ type: 'minecraft:item', name: 'minecraft:gunpowder' }] }] },
  }))
  return new Catalog([file], { lang: () => ({ 'item.minecraft.breeze_rod': '旋風棒', 'item.minecraft.diamond_pickaxe': '鑽石鎬' }), onError: (f, e) => { throw e } })
}

test('recipes, the tool that is needed and what drops an item come from the game files', t => {
  const k = new Knowledge({ catalog: catalog(t) })
  assert.equal(k.itemLine('shield'), '盾牌：用木板 6 個、鐵錠合成。')
  assert.equal(k.itemLine('diamond'), '鑽石：挖鑽石礦會掉，最少要鐵鎬。')
  assert.equal(k.itemLine('gunpowder'), '火藥：打苦力怕可能會掉。')
  assert.equal(k.itemLine('iron_ingot'), '鐵錠：可以用來做盾牌。')
  assert.equal(k.itemLine('nothing_like_this'), null)
  assert.equal(k.name('breeze_rod'), '旋風棒') // the game's own Chinese name, for things items.js does not know
  assert.deepEqual(k.itemsIn('鑽石鎬怎麼做'), ['diamond_pickaxe'])
  assert.deepEqual(k.itemsIn('旋風棒可以幹嘛'), ['breeze_rod'])
})

test('the Chinese names are found in the assets folder of the launcher', t => {
  const dir = tempDir(t), mc = path.join(dir, '.minecraft')
  assert.deepEqual(gameChinese({ env: { APPDATA: dir } }), {})
  for (const d of ['versions/1.21.1', 'assets/indexes', 'assets/objects/ab']) mkdirSync(path.join(mc, d), { recursive: true })
  writeFileSync(path.join(mc, 'versions/1.21.1/1.21.1.json'), JSON.stringify({ assetIndex: { id: '17' } }))
  writeFileSync(path.join(mc, 'assets/indexes/17.json'), JSON.stringify({ objects: { 'minecraft/lang/zh_tw.json': { hash: 'abcd' } } }))
  writeFileSync(path.join(mc, 'assets/objects/ab/abcd'), JSON.stringify({ 'item.minecraft.kelp': '海帶' }))
  assert.deepEqual(gameChinese({ env: { APPDATA: dir } }), { 'item.minecraft.kelp': '海帶' })
})

test('the cards that fit are found, and never more than there is room for', () => {
  const k = new Knowledge()
  assert.equal(new Set(k.cards.map(c => c.id)).size, k.cards.length)
  for (const c of k.cards) assert.ok(c.topics.length && c.text.length <= 120 && !c.topics.some(w => w.length < 2), c.id)
  const ids = s => k.cardsFor(s).map(c => c.id)
  assert.equal(ids('等等我們要去礦坑挖鑽石')[0], 'mining')
  assert.ok(ids('等等我們要去礦坑挖鑽石').includes('diamond'))
  assert.ok(ids('要去地獄找烈焰神殿').includes('fortress') && ids('要去地獄找烈焰神殿').includes('piglin'))
  assert.ok(ids('去終界打龍').includes('dragon'))
  assert.deepEqual(ids('今天天氣真好'), [])
  assert.deepEqual(ids('馬上回來'), [])
  for (const s of ['地獄 終界 種田 海底神殿 挖礦 村民 附魔', '下界 藥水 熔爐']) assert.ok(k.find(s, { maxTokens: 200 }).reduce((n, l) => n + estimateTokens(l), 0) <= 200)
})

test('questions about the game are told from orders and from questions about her', () => {
  for (const s of ['鑽石要用什麼鎬挖', '附魔台怎麼做', '哪裡找得到鐵礦', '在地獄可以放水嗎', '為什麼小麥不會長', '豬布林會不會打人', '鑽石在哪個高度最多', '終界門要放幾個終界之眼', '豬布林怎樣才不會打我']) assert.ok(gameQuestion(s), s)
  for (const s of ['幫我挖鑽石', '你在哪裡', '你怎麼了', '箱子裡有什麼', '去地獄', '我們家在哪裡', '你剛剛挖了什麼', '現在怎麼辦', '我們有幾個鐵錠', '還剩幾個火把']) assert.ok(!gameQuestion(s), s)
})

test('packing is recognised, also when the trip sounds like a fight or farm work', () => {
  for (const s of ['到家了，你把背包整理一下，等等我們要去礦坑挖鑽石', '把用不到的東西放倉庫，我們接下來要去種田', '等等要去地獄找烈焰神殿，你自己看看哪些要帶、哪些放倉庫', '整理背包', '等等要去終界打龍，你把背包整理一下，用不到的放倉庫', '整理一下你的背包', '不需要的東西收進箱子']) assert.deepEqual(matchRule(s), { rule: 'pack' }, s)
  for (const s of ['整理箱子', '泥土收到箱子裡', '把鐵錠放進箱子', '背包裡有什麼', '你的背包怎麼整理', '幫我整理我的背包', '去打龍']) assert.notEqual(matchRule(s)?.rule, 'pack', s)
  assert.ok(!packOrder('整理倉庫'))
})

test('the question about the bag has every item with its Chinese name, and the trip may have been named before', () => {
  const knowledge = new Knowledge()
  const inv = { golden_helmet: 1, white_bed: 1 }
  const p = packPrompt({ inv, text: '整理背包', said: ['我們等等去地獄'], knowledge })
  assert.match(p.user, /Minecraft 知識：.*金裝備/)
  assert.match(p.user, /golden_helmet（金頭盔）\*1、white_bed（床）\*1/)
  assert.deepEqual(p.schema.required, ['reason', 'golden_helmet', 'white_bed'])
  const full = Object.fromEntries(knowledge.cards.slice(0, 45).map((c, i) => [`some_long_item_name_${i}`, 64]))
  assert.ok(estimateTokens(p.system + packPrompt({ inv: full, text: '等等要去地獄找烈焰神殿', knowledge }).user) < 2400)
})

test('without a usable answer the fixed list decides', async () => {
  const inv = { iron_pickaxe: 1, dirt: 64, bread: 0 }
  const list = { keep: ['iron_pickaxe'], store: ['dirt'], reason: null, by: 'list' }
  assert.deepEqual(await decidePack({ llm: null, inv, text: '整理背包' }), list)
  assert.deepEqual(await decidePack({ llm: { chatJson: async () => { throw new Error('away') } }, inv, text: '整理背包' }), list)
  assert.deepEqual(await decidePack({ llm: { chatJson: async () => ({ data: { reason: '', dirt: 'store' } }) }, inv, text: '整理背包' }), list) // forgot one
  assert.deepEqual(await decidePack({ llm: { chatJson: async () => ({ data: { reason: '蓋房子', dirt: 'keep', iron_pickaxe: 'store' } }) }, inv, text: '整理背包' }), { keep: ['dirt'], store: ['iron_pickaxe'], reason: '蓋房子', by: 'model' })
})

async function setup(t, { speak, judge, files = null }) {
  const body = await new FakeBody({ protocol: 6 }).listen()
  const bridge = new BridgeClient({ host: '127.0.0.1', port: body.port, token: body.token, retryDelaysMs: [10, 20], reconnectMs: [10, 50], checkMs: 100 })
  const caps = loadCapabilities('vanilla'), asked = [], traces = []
  const model = answer => ({ chatJson: async q => {
    asked.push(q.user)
    return { data: await answer(q.user), ms: 0 }
  } })
  const tracer = new Tracer(null)
  tracer.log = (id, stage, data) => traces.push({ stage, ...data })
  const memory = new Memory({ dir: tempDir(t), botId: 'dahye', worldId: 'w', bodyPack: 'vanilla' })
  const arbiter = new Arbiter({ bridge, baseRetryMs: 10 })
  const mailbox = new L2Mailbox({ token: 'mailbox-token-for-tests', validate: () => ({ ok: true }) })
  const desk = new FrontDesk({ llm: model(() => ({ route: 'chat', ack: '嗯嗯', calls: [] })), caps: caps.l1 })
  new Brain({ cfg: { wakeNames: ['多慧'], botId: 'dahye', worldId: 'w', owner: 'Player1' }, bridge, arbiter, memory, desk, mailbox, caps, tracer, retryDelayMs: 5, voiceLlm: model(speak), judgeLlm: model(judge), knowledge: new Knowledge({ catalog: files }) })
  t.after(async () => {
    memory.flush()
    bridge.stop()
    await mailbox.close()
    await body.close()
    assert.deepEqual(traces.filter(x => x.stage === 'bug').map(x => x.error), [])
  })
  bridge.start()
  await until(() => !arbiter.offline && bridge.protocol === 6)
  return { body, asked, traces, heard: re => until(() => body.said.find(s => re.test(s)), 3000, `someone to say ${re}; said: ${body.said.join(' | ')}`) }
}

test('she packs for a trip: the model decides, the rest goes into the chest', async t => {
  const chest = [6, 64, 6]
  const { body, asked, heard } = await setup(t, { speak: () => ({ say: '' }), judge: () => ({ reason: '地獄用不到樹苗', golden_helmet: 'keep', iron_sword: 'keep', oak_sapling: 'store', wheat: 'store' }) })
  body.addChest(chest, {})
  body.world.inv = { golden_helmet: 1, iron_sword: 1, oak_sapling: 12, wheat: 60 }
  body.chat('Player1', '多慧，整理一下背包，等等要去地獄', { nearContainers: [{ name: 'chest', pos: chest, dist: 2 }] })
  await heard(/^我帶著金頭盔、鐵劍，其他 2 樣放進箱子$/)
  await until(() => !body.world.inv.wheat && !body.world.inv.oak_sapling)
  assert.equal(body.world.inv.golden_helmet, 1)
  assert.ok(asked.some(u => /Minecraft 知識：.*金裝備/.test(u)))
})

test('a question about the game is answered from what she looked up, and made-up numbers do not get through', async t => {
  const answers = ['要用鐵鎬以上才挖得到鑽石喔', '鑽石在 Y 200 最多', '']
  const { body, asked, traces, heard } = await setup(t, { speak: u => ({ say: /只根據上面的 Minecraft 知識/.test(u) ? answers.shift() : '嗯嗯' }), judge: () => ({}) })
  body.chat('Player1', '多慧，鑽石要用什麼鎬挖')
  await heard(/鐵鎬以上才挖得到/)
  assert.ok(asked.some(u => /Minecraft 知識：.*Y -59/s.test(u)))
  body.chat('Player1', '多慧，哪裡找得到鑽石礦')
  await until(() => traces.filter(x => x.stage === 'answered').length === 2) // goes on to the front desk instead
  assert.ok(!body.said.some(s => /200/.test(s)))
})

test('asking how something is made is no order to make it, even when the model has no words', async t => {
  const { body, traces, heard } = await setup(t, { speak: () => ({ say: '' }), judge: () => ({}), files: catalog(t) })
  body.chat('Player1', '多慧，盾牌怎麼做')
  await heard(/^盾牌：用木板 6 個、鐵錠合成。$/)
  await until(() => traces.some(x => x.stage === 'answered' && x.via === 'knowledge'))
  assert.equal(body.started.length, 0)
})
