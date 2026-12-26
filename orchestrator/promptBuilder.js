// Builds the L1 prompt from scratch for every message, so its size never grows with the length of the game.
// The system part never changes while running: Ollama then reuses it and only reads the few hundred new tokens.
import { describe } from './capabilities/index.js'
import { findItems } from './items.js'

const MAX_TOKENS = 3000

/** Deliberately high: about one token per Chinese character, one per 3 others. */
export const estimateTokens = text => {
  const wide = (text.match(/[\u2e80-\uffef]/g) ?? []).length
  return Math.ceil(wide + (text.length - wide) / 3)
}

// The code knows better than the model which chest is meant, and coordinates cost a lot of tokens
const HIDDEN = ['pos', 'player']

const EXAMPLES = [
  ['去挖 5 個煤', { route: 'direct', ack: '好，我去挖煤', calls: ['gather coal 5'] }],
  ['給我 3 顆蘋果', { route: 'direct', ack: '好，拿去', calls: ['give_item apple 3'] }],
  ['從這箱子拿 20 個木炭給我', { route: 'direct', ack: '好，我拿給你', calls: ['take charcoal 20', 'give_item charcoal 20'] }],
  ['幫我做一個盾牌', { route: 'direct', ack: '好，我來做', calls: ['obtain shield 1', 'give_item shield 1'] }],
  ['泥土收到箱子裡', { route: 'direct', ack: '好，我放進去', calls: ['store dirt'] }],
  ['把生牛肉烤一烤', { route: 'direct', ack: '好，我去烤', calls: ['smelt beef'] }],
  ['這邊叫漁港', { route: 'direct', ack: '記住了，這裡是漁港', calls: ['set_waypoint 漁港'] }],
  ['走，去漁港', { route: 'direct', ack: '好，我們走', calls: ['go_waypoint 漁港'] }],
  ['別再跟著我了', { route: 'direct', ack: '好，我留在這裡', calls: ['stop'] }],
  ['有一隻凋零怪在追我，拿弓箭打牠', { route: 'direct', ack: '好，我用弓箭打牠', calls: ['attack wither bow'] }],
  ['該睡了', { route: 'direct', ack: '好，我去睡覺', calls: ['sleep'] }],
  ['我們有幾顆鑽石', { route: 'query', ack: '我看一下喔', queryKey: 'stock:diamond', calls: [] }],
  ['漁港在哪', { route: 'query', ack: '我看一下喔', queryKey: 'waypoint:漁港', calls: [] }],
  ['你還好嗎，有沒有受傷', { route: 'query', ack: '我看一下喔', queryKey: 'status', calls: [] }],
  ['以現在的材料夠做全套鐵裝嗎', { route: 'query', ack: '我翻一下帳本喔', queryKey: 'other', calls: [] }],
  ['幫我蓋一座城堡', { route: 'planner', ack: '好，我想一下怎麼蓋', calls: [] }],
  ['把倉庫整理好，順便補滿火把', { route: 'planner', ack: '好，我先規劃一下', calls: [] }],
  ['把那個拿來', { route: 'clarify', ack: '你是指哪一個呢？', calls: [] }],
  ['拿一些過來', { route: 'clarify', ack: '你要我拿什麼呢？', calls: [] }],
  ['你剛剛忘記關門了', { route: 'chat', ack: '啊，對不起，我下次會注意', calls: [] }],
  ['今天的夕陽好漂亮', { route: 'chat', ack: '對啊，看了心情很好', calls: [] }],
]

export function buildSystem(caps) {
  return `你是「多慧」，玩家在 Minecraft 裡的夥伴，個性溫和、講話簡短。把玩家的話轉成一個 JSON。
route 選一個：
- direct：一到三個技能就能做完，依順序寫在 calls，每個寫成「技能 參數 數量」
- query：玩家在問存量、位置、狀態，或你在做什麼，不用動手。calls 留空，queryKey 寫要查什麼
- clarify：只說「那個」「那邊」「東西」，沒說是什麼。calls 留空，ack 寫反問。東西有名字就不要反問
- planner：蓋、搭、鋪、圍、建造任何東西，準備一整套東西，或超過三步的工程。calls 留空
- chat：閒聊、感想、道謝。calls 留空，ack 就是你的回答
技能（有 ? 的可以不寫）：
${describe(caps, { hide: HIDDEN })}
規則：
- item 用 Minecraft 英文 id。對象不是說話的人時，把那個玩家的名字寫在最後，例如 "come Steve"
- 玩家說「做、合成、需要一把」用 obtain；說「砍、挖、採」用 gather；說「燒、烤、弄熟」用 smelt
- 要去「地點」裡的名字用 go_waypoint，「回某地」和「我們去某地」也是
- 只做玩家說的事，不要自己加步驟：要燒就只 smelt，不要先去採；要做東西就只 obtain，不要先去挖材料
- 玩家要你拿箱子裡的東西給他：先 take 再 give_item。只說「丟、給我」而沒提箱子：只用 give_item
- 箱子是哪一個不用寫，程式會找
- 玩家沒說數量就不要寫 count
- queryKey 是 stock:物品id、waypoint:地名、waypoints、inventory、chest、status、where、doing、problem、time、other 之一，只有 query 才寫
- ack 是繁體中文一句話，20 字以內，不要說已經做完
範例：
${EXAMPLES.map(([q, a]) => `「${q}」=> ${JSON.stringify(a)}`).join('\n')}`
}

export function l1Schema(caps) {
  return {
    type: 'object',
    required: ['route', 'ack', 'calls'], // queryKey only for questions: every token costs time
    properties: {
      route: { enum: ['direct', 'query', 'clarify', 'planner', 'chat'] },
      // The limits end a sentence that the model forgot to close
      ack: { type: 'string', maxLength: 60 },
      queryKey: { type: 'string', maxLength: 40 },
      calls: {
        // "gather coal 5" instead of nested objects: half the tokens, so half the waiting
        type: 'array', maxItems: 3, items: { type: 'string', maxLength: 60, pattern: `^(${[...caps.keys()].join('|')})( [^"]{1,45})?$` },
      },
    },
  }
}

/** The part that changes: who speaks, what they look at, and the little that is worth remembering. */
export function buildUser({ text, sender, speaker, memory, state, task, system = '' }) {
  const box = c => `${c.name}[${c.pos}]`
  const inv = Object.entries(state?.inv ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, n]) => `${id}*${n}`)
  const words = findItems(text, { minLength: 2 }).map(f => `${f.word}=${f.item}`)
  const facts = memory.recall(text, state?.pos).map(e => e.text)
  const sections = [
    // The least important first: these are dropped first when the prompt gets too long
    ['記得的事', facts.join('；')],
    ['剛做完', memory.results.join('；')],
    ['最近對話', memory.chat.map(c => `${c.who}：${c.text}`).join('\n')],
    ['你身上', inv.join(' ')],
    ['地點', Object.keys(memory.world.waypoints).join('、')],
    ['你正在', task ?? '沒事做'],
    ['玩家手上', speaker?.held ?? ''],
    ['玩家準心', speaker?.lookBlock ? box(speaker.lookBlock) : ''],
    ['玩家旁邊的箱子', (speaker?.nearContainers ?? []).slice(0, 4).map(box).join(' ')],
    ['詞彙', words.join(' ')],
  ].filter(([, v]) => v)
  const say = `玩家 ${sender} 說：「${text.slice(0, 256)}」`
  const render = () => [...sections.map(([k, v]) => `${k}：${v}`), say].join('\n')
  while (sections.length && estimateTokens(system) + estimateTokens(render()) > MAX_TOKENS) sections.shift()
  return render()
}
