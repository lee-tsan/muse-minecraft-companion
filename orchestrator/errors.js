import { cropLabel } from './crops.js'
// Standard error codes (bridge-mod/PROTOCOL.md) and how to explain them to the player.
import { itemLabel, looseLabel } from './items.js'
import { mobLabel } from './mobs.js'

export const DIM_LABEL = { overworld: '主世界', the_nether: '地獄', the_end: '終界' }

export const needText =need => (need || []).map(n => `${looseLabel(n.item)} ${n.count} 個`).join('、')

// code: [default action, retryable, explanation]
const TABLE = {
  NAV_STUCK: ['retry', true, '我卡住了，走不過去'],
  NAV_NO_PATH: ['ask_player', false, e => (e?.cannotStandOn ? `那個東西不能放在${itemLabel(e.cannotStandOn)}上面` : e?.standingThere?.length ? '有人站在那一格，我放不下去' : e?.against && !Object.keys(e.against).length ? '那一格旁邊沒有東西可以貼著放' : e?.near ? '我到你附近了，可是過不去。你換個好走的地方再叫我' : e?.item ? `附近找不到${looseLabel(e.item)}了${e.gained ? `，只採到 ${e.gained} 個` : ''}` : '我找不到路過去')],
  NAV_GOAL_PREEMPTED: ['abort', false, '被別的動作打斷了'],
  NAV_PATH_TIMEOUT: ['retry', true, '走太久還沒到'],
  PHYS_PULLBACK: ['retry', true, '一直被伺服器拉回原位'],
  WATER_HAZARD: ['ask_player', false, '那邊水太深，我一直溺水'],
  ENTITY_UNDEFINED: ['retry', true, '目標不見了'],
  CMD_TIMEOUT: ['retry', true, '做太久沒做完'],
  INV_SYNC_TIMEOUT: ['retry', true, '背包畫面沒同步好'],
  VERIFY_MISMATCH: ['retry', true, '做完檢查數量對不上'],
  MISSING_MATERIAL: ['prereq', false, e => (e?.need?.length ? `還缺${needText(e.need)}` : '材料不夠')],
  MISSING_TOOL: ['prereq', false, e => (e?.block ? `我沒有挖得動${itemLabel(e.block)}的工具` : '我沒有適合的工具')],
  INV_FULL: ['prereq', false, '我的背包滿了'],
  CHEST_FULL: ['ask_player', false, '附近的箱子都滿了，要再放一個箱子嗎？'],
  CHEST_BLOCKED: ['ask_player', false, '箱子打不開，可能被擋住了'],
  NO_CHEST: ['ask_player', false, '我不知道要用哪個箱子'],
  PLAYER_OUT_OF_RANGE: ['ask_player', false, '我看不到你在哪裡'],
  NO_BED: ['ask_player', false, '附近沒有床'],
  NOT_NIGHT: ['ask_player', false, '現在還不能睡覺'],
  CANCELLED: ['abort', false, '已經取消了'],
  BUSY: ['retry', true, '我正在忙別的事'],
  BAD_ARGS: ['abort', false, '這個指令我看不懂'],
  UNKNOWN_CMD: ['abort', false, '這個我還不會做'],
  NOT_IN_WORLD: ['retry', true, '我現在不在遊戲裡'],
  SQUAD_MEMBER_LOST: ['ask_player', false, '有隊員跟丟了'],
  MEMBER_REFUSED: ['ask_player', false, '有隊員不肯跟'],
  MEMBER_LOW_HP: ['ask_player', false, '有隊員快不行了'],
  SQUAD_STUCK: ['ask_player', false, '隊伍卡住了'],
  NIGHTFALL_ABORT: ['ask_player', false, '天黑了，太危險'],
  // Raised by the brain itself
  BODY_OFFLINE: ['retry', true, '我的身體沒有回應'],
  UNKNOWN_WAYPOINT: ['ask_player', false, e => `我不知道「${e?.name ?? ''}」在哪裡`],
  WAYPOINTS_FULL: ['ask_player', false, '路點記滿了，要先刪掉一些'],
  PRECONDITION_FAILED: ['prereq', false, '現在的狀況不適合做這一步'],
  NO_TARGET: ['ask_player', false, e => e?.crop !== undefined ? `附近沒有熟的${e.crop ? cropLabel(e.crop) : '作物'}${e.young ? `，還有 ${e.young} 株沒長好` : ''}` : (e?.target ? `${e.killed ? `打倒 ${e.killed} 隻，` : ''}附近找不到${mobLabel(e.target)}${e.killed ? '了' : ''}` : '我看不出你在看哪一隻，跟我說名字吧')],
  TARGET_REFUSED: ['ask_player', false, e => ({ player: '我不打玩家', villager: '那是村民，要打的話跟我說名字', pet: '那是有主人的寵物，我不打', named: '牠有名字，我不打' }[e?.reason] ?? '那個我不能打')],
  NO_MCA: ['abort', false, '這裡沒有裝 MCA 村民模組'],
  NO_VILLAGE: ['ask_player', false, '附近 32 格內沒有村子，帶我到村子裡再說一次'],
  NO_ADVENTURER: ['ask_player', false, e => (e?.asked?.length ? `${e.asked.join('、')}之前拒絕過我了，再問也不會答應` : '附近沒看到冒險者，旅館偶爾會有人來')],
  ADVENTURER_LEFT: ['ask_player', false, e => `${e?.name ?? '那位冒險者'}已經離開了`],
  ADVENTURER_BUSY: ['ask_player', false, e => `我還沒問到${e?.name ?? '那位冒險者'}要不要留下來，對方一直在講別的。等一下再叫我去邀請`],
  ADVENTURER_NO: ['ask_player', false, e => `${e?.name ?? '冒險者'}說還是想去冒險，不留下來。同一個人我不能再問第二次，你可以自己去問問看`],
  NO_BED_ROOM: ['ask_player', false, e => `${e?.placed ? `擺了 ${e.placed} 張床，` : ''}村子的房子裡找不到地方再擺${e?.count ? ` ${e.count} 張` : ''}床了。要我蓋一間新房子的話跟我說`],
  BEDS_NOT_COUNTED: ['ask_player', false, '床擺好了，可是村子還沒算進去。等一下再叫我邀請一次'],
  NO_WOOL: ['ask_player', false, e => `擺床還缺 ${e?.wool ?? 3} 個同顏色的羊毛，附近沒有能剪的羊了`],
  NO_VILLAGER: ['ask_player', false, '我看不到那位村民'],
  VILLAGER_AMBIGUOUS: ['ask_player', false, '同名的村民不只一位，我不知道是哪位'],
  VILLAGER_BUSY: ['retry', true, '那位村民現在不理我'],
  VILLAGER_NO_ANSWER: ['retry', true, '村民一直沒有回應'],
  VILLAGER_REFUSED: ['ask_player', false, e => (e?.gave_up ? `${e.villager}答應了又放棄，可能身上沒有工具` : '村民不肯')],
  BUILDING_REFUSED: ['ask_player', false, e => `村莊不收這間房子，${{ no_door: '沒有門', too_small: '太小了', size_limit: '太大了', block_limit: '太大了', overlap: '跟別的房子重疊', invalid_type: '認不出是什麼房子' }[e?.result] ?? '原因不明'}`],
  NO_DIALOGUE: ['ask_player', false, '我們的對話已經結束了，要重新聊'],
  NEEDS_CONFIRMATION: ['ask_player', false, e => (e?.why === 'portal' ? '我已經不在你答應蓋門的地方了，要蓋的話再問我一次' : e?.built || e?.containers ? '那裡有人蓋的東西或箱子，要你先同意才能挖' : '這件事會改變一生，要你先同意')],
  STALLED: ['ask_player', false, '我停在原地做不下去'],
  NO_PORTAL: ['ask_player', false, e => (e?.need === 'end_portal' ? (e?.dim === 'the_end' ? '終界的出口還沒開，要先打倒終界龍' : '我不知道哪裡有終界門') : `附近找不到去${DIM_LABEL[e?.to] ?? '那邊'}的地獄門`)],
  NO_ROOM: ['ask_player', false, '我前面沒有 4 格寬、5 格高的平地可以蓋門，換個空曠的地方再叫我'],
  BLOCKED: ['ask_player', false, '門有一塊放不上去，或是點不著火'],
  PORTALS_UNSUPPORTED: ['ask_player', false, '我還不會自己走傳送門'],
  FLY_UNSUPPORTED: ['ask_player', false, '我還不會用鞘翅飛'],
  CHORES_UNSUPPORTED: ['ask_player', false, '這個我還不會，要等我的身體更新'],
  PROTECTED: ['ask_player', false, '那塊地有一部分是保護區，我不能挖'],
  DIG_BLOCKED: ['ask_player', false, e => `有幾格我挖不動${e?.stuckOn?.length ? `：${e.stuckOn.slice(0, 3).map(s => s.replace(/^(-?\d+), (-?\d+), (-?\d+) (\S+)$/, (_, x, y, z, b) => `${itemLabel(b)}（${x}, ${y}, ${z}）`)).join('、')}` : ''}`],
  CLEAR_TOO_BIG: ['ask_player', false, '那塊太大了，或是有一部分離我太遠還沒載入，一次最多 16384 格'],
  TUNNEL_UNLOADED: ['ask_player', false, '隧道前面有一段離我太遠，還沒載入，靠近一點再叫我挖'],
  LIFE_UNSUPPORTED: ['ask_player', false, '這個我還不會，要等我的身體更新'],
  NO_FOOD: ['prereq', false, e => `我身上沒有${mobLabel(e?.animal)}吃的東西，要${(e?.food ?? []).slice(0, 2).map(itemLabel).join('或')}`],
  FEW_ANIMALS: ['ask_player', false, e => `附近 ${e?.range ?? 16} 格內成年的${mobLabel(e?.animal)}不到兩隻${e?.skipped ? '，或是剛生過還不肯吃' : ''}`],
  NO_SHEEP: ['ask_player', false, '附近沒有可以剪毛的羊'],
  NO_MILK_ANIMAL: ['ask_player', false, e => `附近沒有可以擠奶的${e?.animal ? mobLabel(e.animal) : '牛或山羊'}`],
  NO_WATER: ['ask_player', false, '附近 24 格內找不到夠大的水可以釣魚，帶我到湖邊或海邊'],
  FISH_BLOCKED: ['ask_player', false, '浮標一直落不進水裡，換個開闊一點的水邊再叫我'],
  NOTHING_THERE: ['ask_player', false, e => (e?.dim ? `你是在${DIM_LABEL[e.dim] ?? '別的地方'}死掉的，東西在 ${e.pos?.map(Math.floor).join(', ') ?? '那裡'}，要先過去` : '那裡地上沒有東西了，可能已經消失了')],
  NOT_FOUND: ['ask_player', false, e => `我繞了 ${e?.waypoints ?? 0} 個點${e?.farthest != null ? `、最遠走到 ${Math.round(e.farthest)} 格外` : ''}，都沒看到${e?.label ?? '要找的地方'}`],
  WRONG_DIM: ['ask_player', false, e => `${e?.label ?? '那個'}在${DIM_LABEL[e?.need] ?? '別的維度'}，要先去${DIM_LABEL[e?.need] ?? '那裡'}`],
  NO_STORE: ['ask_player', false, '我還不知道倉庫在哪。你站在倉庫裡跟我說「這裡是倉庫」，我就記住'],
  NO_DROP: ['ask_player', false, '這個東西不是打怪掉的'],
  TOO_WEAK: ['ask_player', false, e => `我受傷還沒好（血 ${e?.hp ?? '很少'}），再打會死，先停下來${e?.gained ? `。已經拿到 ${e.gained} 個${itemLabel(e.item)}` : e?.killed ? `。已經打倒 ${e.killed} 隻` : ''}。給我一點吃的，等一下再叫我`],
  PULLED_BACK: ['ask_player', false, () => '太危險了，我先退回來'],
  NO_FOREST: ['ask_player', false, e => `${e?.known ? '我走不到你標記的扭曲森林' : '我在地獄找不到能走到扭曲森林的路'}，所以沒打珍珠${e?.back ? '，已經回來了' : '，現在還在地獄，沒走回去'}。帶我到森林附近，說「記住這裡是扭曲森林」，下次我就從那裡找`],
  HUNT_SHORT: ['ask_player', false, e => `${e?.gained ? `只打到 ${e.gained} 個${itemLabel(e.item)}，` : `沒打到${itemLabel(e?.item)}，`}${e?.killed ? `打倒 ${e.killed} 隻${mobLabel(e.target)}，` : ''}${e?.crowd ? `剩下的${mobLabel(e.target)}都擠在一起，我一個人打會死，` : e?.noSpot ? '這裡沒有平坦又離岩漿夠遠的地方可以搭頂，' : `附近找不到${mobLabel(e?.target)}了`}${e?.crowd ? '要的話跟我一起去打' : e?.noSpot ? '帶我到平坦一點的地方再叫我' : e?.nether ? '，換個有終界使者的地方再叫我' : e?.target === 'blaze' ? '，牠們在地獄要塞' : '，晚上比較容易遇到'}${e?.left?.length ? `。有 ${e.left.length} 塊搭頂的石頭沒拆掉，在 ${e.left[0].join(', ')} 旁邊` : ''}`],
  STORE_NO_ROOM: ['ask_player', false, '倉庫裡找不到不擋路的地方再放箱子了。要加蓋的話，說「往外擴建倉庫」'],
  STORE_EMPTY: ['ask_player', false, '倉庫的範圍裡沒有箱子或木桶'],
  FEW_CHESTS: ['ask_player', false, '附近不到兩個箱子或木桶，沒什麼好整理的'],
  GEAR_UNSUPPORTED: ['ask_player', false, '這個我還不會，要等我的身體更新'],
  NO_BONE_MEAL: ['prereq', false, '我身上和箱子裡都沒有骨粉，也沒有骨頭可以做。打骷髏會掉骨頭'],
  NOTHING_TO_GROW: ['ask_player', false, '附近沒有還沒長好、能用骨粉催的作物或樹苗'],
  NO_ENCHANT_TABLE: ['ask_player', false, '附近 16 格內沒有附魔台。做一個要鑽石 2 顆、黑曜石 4 塊和書 1 本，放好再叫我'],
  NOT_CARRIED: ['ask_player', false, e => `我身上沒有${itemLabel(e?.item ?? '那個東西')}，要附魔的話先把它丟給我`],
  NO_LAPIS: ['prereq', false, e => `附魔要青金石，我身上和箱子裡都沒有${e?.need > 1 ? `，這一項要 ${e.need} 個` : ''}`],
  ALREADY_ENCHANTED: ['ask_player', false, e => `我的${itemLabel(e?.item ?? '那個東西')}已經附魔過了，或是不能附魔`],
  NOT_ENOUGH_XP: ['prereq', false, e => {
    const need = Math.max(e?.need ?? 1, 1), have = e?.levels ?? 0
    return `我的經驗等級不夠，現在 ${have} 級，${e?.option ? `第 ${e.option} 項` : '這一項'}要 ${need} 級，還差 ${need - have} 級。打怪、挖礦或燒東西都能拿經驗`
  }],  NO_WINGS: ['ask_player', false, e => `要飛的話，我身上要有一件還能用的鞘翅和至少 2 支煙火（不能是有火藥星會爆炸的）${e?.need?.length ? `，現在還缺${needText(e.need)}` : ''}`],
  FLY_BLOCKED: ['ask_player', false, '我頭上有東西擋著，飛不起來，先帶我到空曠的地方'],
  PROTECTED_AREA: ['ask_player', false, e => (e?.dist > 0 ? `離保護區「${e.area}」只有 ${e.dist} 格，我不能在那附近挖或放東西` : `那裡是保護區${e?.area ? `「${e.area}」` : ''}，我不能挖也不能放東西`) + (e?.away && e.toward ? `，要往${e.toward}走到 ${e.away[0]}, ${e.away[2]} 外面才行` : '')],
}

export const ERROR_CODES = Object.keys(TABLE)

/** A failed action or skill. `delta` is what still changed before it failed, so that a retry only does the rest. */
export class ActionError extends Error {
  constructor(err, { delta, sec } = {}) {
    super(`${err.code}${err.msg ? `: ${err.msg}` : ''}`)
    this.err = err
    this.delta = delta
    this.sec = sec
  }
}

export function makeError(code, evidence, msg) {
  const [action, retryable] = TABLE[code] ?? ['abort', false]
  return { code, action, retryable, msg, evidence }
}

export const fail = (code, evidence, msg) => new ActionError(makeError(code, evidence, msg))

export function explain(err) {
  const text = TABLE[err?.code]?.[2]
  return typeof text === 'function' ? text(err.evidence) : text ?? '出了點問題'
}

/** Thrown inside a task when the arbiter stops it: 'cancel', 'suspend' or 'reset'. */
export class Interrupted extends Error {
  constructor(reason) {
    super(`interrupted: ${reason}`)
    this.reason = reason
  }
}
