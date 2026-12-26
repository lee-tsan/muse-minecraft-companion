# 橋接協議 v1（`127.0.0.1:3001`）

身體和大腦之間的協定。`orchestrator/` 只能依賴本文件，不能依賴 Java 實作。

- 只綁 `127.0.0.1`。每個請求都要帶 `Authorization: Bearer <BRIDGE_TOKEN>`，否則回 `401`。
- 請求與回應都是 UTF-8 JSON，請求上限 64 KB。
- 座標一律是 `[x, y, z]`。方塊與物品名稱不帶 `minecraft:` 前綴；其他模組的保留前綴（如 `mca:rose_gold_ore`）。
- 錯誤格式：`{ "ok": false, "err": { "code", "action", "retryable", "msg", "evidence" } }`。`action` 為 `retry`、`prereq`、`ask_player`、`abort` 其中之一。

## 沒收到回覆就重送

呼叫端逾時（建議 3 秒）時，用**同一個 `actionId`** 原樣重送。身體記得最近 64 個動作，重複的 `actionId` 不會再執行一次，只回目前狀態並帶 `"duplicate": true`。`/say` 同理，用選填的 `sayId` 去重。

## 端點

### `GET /events/stream`（SSE）

每筆事件：

```
id: <boot>.<seq>
event: <type>
data: {"seq":412,"ts":1797665808123,"type":"chat","sev":"high","data":{...}}
```

- 斷線重連時帶 `Last-Event-ID`，會補送漏掉的事件（保留最近 512 筆）。`boot` 在每次開遊戲時更換；對不上時補送全部保留的事件。
- 沒帶 `Last-Event-ID` 時只收新事件。
- 連上後先收到一筆 `system` / `hello`，它不佔 `seq`，也沒有 `id`。每 10 秒一行 `: ping`。

| type | data |
| :--- | :--- |
| `chat` | `sender`, `text`, `addressed`, `speaker`（見下；看不到發言者時為 `null`）。不含自己說的話 |
| `action_done` | `actionId`, `cmd`, `sec`, `verified`, `evidence`, `delta: { inv, pos }` |
| `action_fail` | `actionId`, `cmd`, `sec`, `err`, `delta` |
| `danger` | `kind`（`water`, `lava`, `creeper`, `hostile`, `low_hp`, `reaper`, `potion`）, `phase`（`start`, `end`）, `hp`, `air`, `pos`, `pausedActionId`, `detail` |
| `villager_say` | `id`, `name`, `text`：MCA 村民對多慧說的話（含路過時的招呼） |
| `state_delta` | 有變動的欄位：`hp`, `food`, `dim`, `inv`（物品數量差），最多每秒一筆 |
| `system` | `event`：`hello`（附 `boot`, `protocol`；`2` 起 `gather`、`harvest`、`plant` 都接受 `avoid`；`3` 起 `goto` 接受 `dim`，並有 `build_portal`；`4` 起有 `fly`，`goto` 會搭船，`goto` 接受 `boat`；`5` 起有 `tunnel`、`clear_area`、`sort_chests`，反射會自動插火把，離開終界後跟丟會回 `PLAYER_OUT_OF_RANGE` 並附 `afterEndExit`；`6` 起有 `breed`、`shear`、`milk`、`fish`、`stand_guard`、`pickup`、`explore`，`gather` 砍樹後補種樹苗，並有 `player_death` 事件；`7` 起有 `bone_meal`、`enchant`，反射會自動拿圖騰、喝藥水，並有 `remedy` 事件和 `NOT_ENOUGH_XP`）, `joined`, `left`, `dimension`（她換了維度，附 `from`、`dim` 和到達的 `pos`）, `player_death`（她看到別的玩家死了，附 `player`、`pos`、`dim`；`pickup` 會記住這個位置）, `death`（附 `pos`, `dim`, `cause`；`cause` 是死亡畫面上伺服器給的那句，例如「Dahye 被苦力怕炸死了」；1.5 秒後自動重生）, `respawn`（附重生的 `pos`、`dim`、死掉的地方 `diedAt`，和身上少了什麼 `lost: { item: 數量 }`；開著 keepInventory 時是空的）, `tool_low`（工具、武器或盔甲只剩一成耐久時說一次，附 `item`, `left`；換新的再說）, `explosion`（64 格內點燃的 TNT 或膨脹的苦力怕爆開，附 `by`: `tnt`/`creeper`, `pos`, `dist`）, `remedy`（反射用了圖騰或藥水：`used` 為 `totem`（不死圖騰換到副手）、`healing`、`fire resistance` 或 `water breathing`，附當時的 `hp`）, `reflex_cfg`（附 `cfg`） |

`speaker`：`{ pos, dist, held, lookBlock: { name, pos } | null, lookEntity, nearContainers: [{ name, pos, dist }] }`。`lookEntity` 是發言者正看著的生物（最遠 48 格，格式同 `GET /entities`，`dist` 從發言者算起），沒有時為 `null`。`lookBlock` 最遠 16 格，`nearContainers` 為 8 格內最近的 8 個。

### `POST /actions`

`{ "actionId": "t_89", "cmd": "gather", "args": {...}, "preempt": false }`

立即回 `{ "ok": true, "actionId", "status": "running" }`，結果走 SSE。身體一次只做一件事，**沒有佇列**（排隊是 `arbiter.js` 的工作）：

- 正在忙且 `preempt` 為 `false`：`409`，`err.code` 為 `BUSY`，`evidence.actionId` 是進行中的動作。
- `preempt: true`：舊動作以 `NAV_GOAL_PREEMPTED` 失敗，新動作開始。

| cmd | args | 完成條件 |
| :--- | :--- | :--- |
| `goto` | `pos`，選填 `range`（預設 1）、`dim` | 與目標距離不超過 `range`。給了 `dim`（`overworld`、`the_nether`、`the_end`）時，`pos` 是那個維度的座標，也可以不給 `pos`，只是過去。她會找最近的門走進去：主世界和地獄之間走地獄門，主世界和終界之間走終界門，從地獄到終界會先回主世界再轉。她知道的門是載入範圍內看得到的，加上以前走過時記下的。到了以後會先走出門外（站在門裡會被送回去；門外是岩漿時她會挖開或墊方塊）。`evidence` 多了 `dim` 和 `through`（依序經過的維度）。找不到門時回 `NO_PORTAL`。從終界出口門回來時，片尾字幕她會自己關掉。路上直線有 12 格以上的水（湖、海），而她身上有船或水邊有空船時，她會先搭船：走到岸邊把船放下、划到離目標最近的對岸、下船把船收回，再走完剩下的路；搭過船時 `evidence.boat` 為 `{ from, to, boatBack }`。`boat: false` 就不搭船 |
| `fly` | `pos`，選填 `range`（預設 3） | 用鞘翅和煙火飛過去：把鞘翅換到胸甲的位置、跳起來張開、先直直往上飛離樹和牆，再離地約 24 格飛過去，到了在目標上方減速、慢慢降下（下降比每刻半格慢就不算摔），落地後換回原來的胸甲；沒降在範圍內就走完剩下的路。`evidence.flight` 為 `{ rockets, sec, lowestHp, chest }`。要一件還能用的鞘翅和至少 2 支沒有火藥星的煙火（有星的會炸傷她），不夠時回 `MISSING_MATERIAL` 的 `need`；頭上 14 格內有東西擋著時回 `BLOCKED`。飛行中不會停下來打怪或吃東西 |
| `come` | `player`，選填 `range`（預設 2） | 走到玩家身邊；途中玩家移動會跟著更新 |
| `follow` | `player`，選填 `weapon`、`guard`（預設 `true`） | 不會自己結束，直到取消或玩家離開視野超過 30 秒。途中會護衛玩家，見下面的「戰鬥」；`guard: false` 就只跟著。玩家在地獄門或終界門裡消失、而且還在伺服器上時，她會走進同一個門跟過去，到了再接著跟。玩家坐船而且船上有空位時，她會坐上同一艘船，玩家下船她也下；玩家划船走遠時，她用自己的船（或岸邊的空船）划過去，玩家上岸她也靠岸、把船收回。玩家用鞘翅飛走時，她身上有鞘翅和煙火就飛過去，玩家落地後降在玩家旁邊 |
| `build_portal` | `confirmed: true`（玩家要求每次蓋門前都先問過） | 在她面前兩格蓋一座 4 寬 5 高的地獄門並點火；`evidence` 為 `{ pos, axis }`，`pos` 是門裡最下面一格。要 10 塊黑曜石、4 塊做角的方塊（黑曜石有 14 塊就全用黑曜石）、打火石或火焰彈；不夠時回 `MISSING_MATERIAL`。前面沒有平坦、4 寬 5 高的空地時回 `NO_ROOM`。終界裡不能點。沒帶 `confirmed: true` 回 `NEEDS_CONFIRMATION` |
| `breed` | `animal`（例如 `cow`、`sheep`、`minecraft:pig`），選填 `pairs`（預設 1，1～8）、`range`（預設 16，4～32） | 用背包裡那種動物吃的東西，一隻一隻餵附近的成年動物，共 `2×pairs` 隻，再等最多 8 秒小動物出生。`evidence` 為 `{ animal, fed, babies, gained, skipped? }`；`skipped` 的 `why` 是 `not_ready`（餵了不吃，多半是剛生過）或 `unreachable`。附近成年的少於 2 隻回 `NO_TARGET`，身上沒有牠吃的東西回 `MISSING_MATERIAL`（`evidence.animal`）。進度事件為 `{ done, of }` |
| `shear` | 選填 `count`（預設 64，1～64）、`range`（預設 16） | 用剪刀剪附近有毛的成年羊，再撿起地上的羊毛。`evidence` 為 `{ animal, sheared, gained }`。沒剪刀回 `MISSING_TOOL`（`tool: "shears"`），附近沒有可剪的羊回 `NO_TARGET` |
| `milk` | 選填 `count`（裝幾桶，預設 1，1～16）、`animal`（`cow`、`mooshroom`、`goat`，不給就是任一種）、`range` | 用空桶擠成年牛或山羊的奶，同一頭可以一直擠。`evidence` 為 `{ animal, milked, gained }`。空桶不夠回 `MISSING_MATERIAL`，附近沒有回 `NO_TARGET` |
| `fish` | 選填 `count`（釣到幾樣，預設 1，1～64）、`pos`（要釣的水；不給就找 24 格內最近、周圍也是水的水面） | 走到水邊，對著 4～8 格外的水拋竿，咬鉤時收竿，直到釣到 `count` 樣。浮標落在岸上會調整角度再拋，連續 7 次落不進水回 `BLOCKED`。`evidence` 為 `{ caught: { 物品: 數量 }, casts, water }`。沒釣竿回 `MISSING_TOOL`（`tool: "fishing_rod"`），找不到水回 `NO_TARGET`。進度事件為 `{ caught, casts }` |
| `stand_guard` | 選填 `pos`（預設她腳下）、`range`（預設 12，4～32）、`sec`（站多久，預設 0 = 直到取消或被新動作取代）、`weapon` | 站在那裡守著：範圍內她看得到的怪物（苦力怕交給苦力怕反射）就去打，追出範圍 8 格以外就放掉，打完走回原位。`evidence` 和進度為 `{ pos, killed, weapons, … }`，`killed` 算進範圍內死掉的怪，不管是這個動作還是戰鬥反射打死的。進度另有 `target`、`inside`（範圍內還有幾隻） |
| `pickup` | `pos` 或 `player`（她看到那位玩家最後死在哪），選填 `range`（預設 8，1～24） | 走過去，把範圍內地上的東西一樣一樣撿起來；撿不到的（在岩漿裡、卡在方塊下）10 秒後跳過。`evidence` 為 `{ pos, gained, left, bagFull? }`，`left` 是範圍內還剩幾個掉落物。到了卻什麼都沒有回 `NO_TARGET`。給 `player` 但她沒看到那人死，或死在別的維度，回 `NO_TARGET`（另一個維度時附 `pos`、`dim`）。伺服器開著 `keepInventory` 時，死亡不會掉東西 |
| `explore` | `find`（`village`、`mineshaft`、`fortress`、`bastion`、`stronghold`、`monument`、`desert_pyramid`、`jungle_temple`、`ruined_portal`、`ancient_city`、`trial_chambers`、`outpost`），選填 `radius`（預設 256，32～2048）、`exclude`（已知的座標陣列，各自周圍 96 格不算） | 客戶端不知道結構在哪，所以她看載入範圍內只有那種結構才有的東西：村莊是鐘或 2 個以上村民，礦坑是 y 60 以下 8 段以上的鐵軌，要塞是地獄磚，前哨站是 2 個以上掠奪者，其他同理。看不到就以 64 格為一段、繞方形螺旋往外走，走不到的點跳過。找到時 `evidence` 為 `{ found, pos, distance, fromStart, signs, waypoints }`，`pos` 是那些方塊的中心，`signs` 是看到哪些方塊幾個。走完 `radius` 還沒有回 `NO_TARGET`（`{ find, waypoints, farthest, skipped }`）。進度事件為 `{ find, waypoints, farthest }` || `tunnel` | 選填 `dir`（`north`、`south`、`east`、`west`，預設她面向的方向）、`length`（預設 16，1～128）、`width`（預設 1，1～5，她在中間）、`height`（預設 2，2～5，從腳下算起）、`avoid`、`confirmed` | 從她面前那格起，挖一條直的通道；暗的地方她會自己插火把（見 `autoTorch`）。規則和回報都和 `clear_area` 相同 |
| `clear_area` | `from`, `to`（方框的兩角，含兩角），選填 `avoid`、`confirmed` | 把方框裡能挖的方塊都挖掉（空氣、水、岩漿、基岩不算；她插的火把留著），一次最多 16384 格。一段一段由近到遠挖，卡住時先挖過去靠近再試；挖完把方框裡（和外圍 2 格）地上的掉落物撿起來，最多 1 分鐘。`evidence` 為 `{ from, to, removed, left, gained }`，`gained` 是背包多出的東西。方框裡有看起來是別人蓋的方塊或任何容器時，不帶 `confirmed: true` 回 `NEEDS_CONFIRMATION`，`evidence` 為 `{ built: { 方塊: 數量 }, containers: [座標…] }`。碰到 `avoid` 的區域回 `PROTECTED`。方框有一部分沒載入回 `BAD_ARGS`。挖不動時回 `BLOCKED`（`evidence.stuckOn` 列出最多 8 格還在的方塊），背包滿了回 `INV_FULL`。進度事件為 `{ left, of }` || `gather` | `blocks`（字串或陣列），`count`，選填 `item`（預設為方塊掉落物）、`avoid` | 背包的 `item` 比開始時多 `count` 個。`evidence` 為 `{ item, gained, have }`，另可能有 `skipped: [{ pos, why }]`（走不到或卡住而跳過的格子）和 `leftBuilt`（看起來是別人蓋的、所以沒碰的方塊數）。砍的是原木時預設會補種：做完後先撿起樹根附近掉的樹苗，再在每個長在土上的樹根位置種一棵同種的樹苗；`evidence` 多了 `replanted`（種了幾棵）和 `notReplanted: [{ pos, why }]`，`why` 是 `no_sapling`（身上沒有）、`needs_four`（深色橡木要 4 棵才長）、`unreachable` 或 `blocked`。`replant: false` 就不種。見下面的「採集時不拆房子」 |
| `harvest` | 選填 `crop`（字串或陣列：`wheat`、`carrots`、`potatoes`、`beetroots`、`nether_wart`、`sugar_cane`、`melon`、`pumpkin`、`cocoa`、`sweet_berry_bush`；不給就是全部）、`from`/`to`（方框）或 `range`（她周圍幾格，預設 24、最多 48，上下 6 格）、`replant`（預設 `true`）、`avoid` | 方框內成熟的都收完、撿起掉落物、再補種。`{ harvested: { wheat: 40 }, gained: { wheat: 40, wheat_seeds: 61 }, replanted, young, notReplanted: [{ pos, why }] }`，`why` 為 `no_seed`、`unreachable`、`blocked`。一株都沒熟時直接回 `400 NO_TARGET`，`evidence` 為 `{ young, nearest }` |
| `plant` | `item`（`wheat_seeds`、`carrot`、`potato`、`beetroot_seeds`、`nether_wart`、`sugar_cane`、`sweet_berries`）、`from`、`to`，選填 `avoid` | 方框內每格能種的都種上，或身上的種子用完。小麥這類先用鋤頭把泥土、草地、土徑鋤成農地；要鋤地卻沒鋤頭時回 `MISSING_TOOL`。`{ planted, tilled, notPlanted: [{ pos, why }], left }` |
| `bone_meal` | 選填 `from`/`to`（方框）或 `range`（她周圍幾格，預設 8、最多 48，上下 6 格）、`count`（最多用幾個，預設 64，1～256）、`avoid` | 對方框內還沒長好的作物、樹苗、莖、可可豆、甜莓叢用骨粉，由近到遠，每格用到長好為止，直到都長好、骨粉用完或用了 `count` 個。樹苗上方沒空間長不成樹時，同一格用 12 次就放棄，列為 `still_growing`。`{ used, grown, left, notGrown: [{ pos, why }] }`。沒骨粉回 `MISSING_MATERIAL`，範圍內沒有能催的回 `NO_TARGET` |
| `enchant` | `item`（身上一件還沒附魔、能附魔的東西，例如 `iron_pickaxe`、`book`），選填 `option`（`1`～`3`，附魔台上第幾項；不給就選她付得起的最貴那項） | 走到 16 格內最近的附魔台，放進東西和最多 3 個青金石，選一項附魔，再把東西和剩下的青金石拿回來。附魔台不會自己做（要鑽石和黑曜石），沒有就回 `MISSING_MATERIAL`。第三項要 30 級得在附魔台周圍放 15 個書架；實際扣的是 `option` 級，不是畫面上的數字。`{ item, enchantments: { 名稱: 等級 }, cost, levelsLeft, offers: [三項的等級], table }`。等級不夠回 `NOT_ENOUGH_XP`，沒青金石回 `MISSING_MATERIAL` |
| `build_schematic` | `file`（`schematics/` 內的檔名），選填 `origin`（預設為腳下） | 每個方塊都和藍圖相符，包括樓梯等的方向；`evidence` 為 `{ total, byHand, need }`；沒蓋完（包括取消）時，`err.evidence.progress` 為 `{ total, wrong, byHand, where: [{ pos, want, there }] }`，`where` 最多 16 格。施工中也可從 `GET /actions/:id` 的 `progress` 看到。Baritone 卡住 10 秒時，剩下的她會改用手放。Baritone 不會處理方向，所以樓梯、橫放的原木、上半磚、熔爐、門、床這類方塊由她親手放（`byHand` 是數量），必要時會墊方塊爬上去 |

採集時不拆房子：

- `gather` 一次挖一格，只拿「沒人蓋的」：原木要是真的樹（旁邊有自然長的樹葉，整棵樹上沒有去皮原木，也沒貼著木板、玻璃、門、樓梯、火把這類做出來的方塊；倒在地上的短樹幹也算）。石頭、泥土、沙這類只要貼著做出來的方塊或其他模組的方塊（村民的、墓碑）就不碰。走不到或站著 10 秒沒進展的格子跳過，同一棵樹的其他原木也一起跳過，然後換下一格；連續 8 格都失敗才回 `NAV_NO_PATH`。
- 只挖礦石（`*_ore`）又沒給 `avoid` 時，照舊交給 Baritone，比較快。
- `avoid: [{ min: [x,y,z], max: [x,y,z] }]` 是保護區，兩個角都算在內。裡面的方塊不採、作物不收不種。身體不會再往外多留空間。
- `harvest` 走路時盡量走在作物之間的空地上，不踩上作物；走不到才進田裡走（平地走路不會踩壞農地，只有跳上去或掉上去才會）。甘蔗留最下面一格，西瓜和南瓜只收長在莖旁邊的（不是長出來的不碰），甜莓用右鍵摘、不破壞樹叢，可可豆補種回同一面原木。

戰鬥：

| cmd | args | 完成條件與 `evidence` |
| :--- | :--- | :--- |
| `attack` | `target`，選填 `count`（預設 1）、`weapon`（`auto`、`melee`、`bow`）、`player`、`confirmed` | 目標真的死了才算完成，之後花最多 6 秒撿掉落物。`{ type, killed, gained, weapons, shots, arrowsHit }`；沒射箭時沒有後兩項。失敗時 `err.evidence` 也有這些欄位 |
| `guard` | `player`，選填 `weapon` | 和 `follow` 相同 |

- **`target`**：種類（`cow`、`wither`、`mca:grim_reaper`；`villager` 也會對到 MCA 村民）、`GET /entities` 的 `id` 或 `uuid`、或 `hostile`（最近的怪物）。有 `player`（發言者）時，優先打那個人正看著的，其次是離那個人最近的；只給 `player` 就是「那隻」。用種類找時會略過小動物，除非玩家正看著牠。用 `id`、`uuid` 或「那隻」時只打一隻。
- **不打的對象**：`TARGET_REFUSED`，`evidence.reason` 為 `player`、`villager`、`pet`（馴服、有主人、拴著、裝了鞍）或 `named`。`confirmed: true` 只放行村民，其他三種一律拒絕。她也不會讓箭飛過這些對象的附近。
- 找不到時回 `NO_TARGET`，`evidence.nearby` 為 `[{ type, count }]`（64 格內）。
- **武器**：`auto` 對會飛的用弓，其他用近戰；`bow` 缺弓或箭時回 `MISSING_MATERIAL`。箭無效的時候會自動改近戰：凋零怪半血以下、終界使者、停在祭壇上的終界龍。連射 6 箭沒中也會先改近戰 10 秒。終界水晶只用弓。
- **終界龍**：先射掉塔上的水晶。鐵籠裡的水晶箭射不進去，她也不會爬上去拆，龍會一直補血，需要別人先打掉。
- **護衛**：打玩家剛打的生物、打傷玩家的生物，以及舉起手衝向玩家、離玩家 6 格內的怪物（不等牠先打到；苦力怕交給躲苦力怕的反射）；離玩家超過 40 格就放棄，打完回到玩家身邊。不打村民、玩家、寵物和取名的動物。取消時馬上停手。`GET /actions/current` 的 `progress` 為 `{ target, killed, weapons }`。
- 進行 `attack` 或護衛的打鬥時，路過的怪物不會打斷她，只有正在 4 格內打她的才會；苦力怕和低血量逃跑照舊。
- 和平難度沒有怪物，凋零怪和死神也不能存在。
- **死神是反射，不是指令**：40 格內一出現 MCA 死神，她就暫停手上的動作自己去打，事件是 `danger` 的 `reaper`。身上沒有劍或斧這類武器時不打。她用近戰、不舉盾；死神格擋時站在旁邊吃東西，回血時先清掉它叫來的小怪。苦力怕靠近時先處理苦力怕。
- 要她停手：打死神的時候呼叫 `POST /actions/current/cancel`（沒有進行中的動作時會回 `NOT_FOUND`，但一樣有效），她 60 秒內不再理死神。要一直不打就把 `reaper` 設為 `false`。`attack` 指定 `weapon: "bow"` 時改用弓打，反射不插手；其他 `weapon` 一樣由反射打，`attack` 在死神死後完成。

被關住時（周圍走得到的地方很小，又沒有路出去）：

- 任何走路的動作都會先試著**翻出去**，例如踩上墓碑跳過柵欄，不改變任何方塊。
- `goto`、`come`、`follow`、`guard` 翻不出去時會**挖出去**：最多 6 格，優先挖軟的，出去後放回原位，再接著做原本的動作。結果附 `brokeOut: [{ broken: [{ pos, block }], notRestored: [{ pos, block }] }]`；挖了會變成別的東西的方塊（例如石頭變鵝卵石）放不回去，會列在 `notRestored`。
- 不挖：箱子等有內容的方塊、床、門、其他模組的方塊（包括墓碑）、旁邊有水或岩漿的、黑曜石之類太硬的。
- `breakOut: false` 就只翻、只跳，不挖也不放。身體不知道保護區在哪裡，要由呼叫端決定。

找不到路時（`goto`、`come`、`follow`、`guard`、`give_item`），依序多試幾種辦法，成功就停：

0. **涉水、游泳、潛水**：Baritone 不走流水、也不會潛到水面下，所以先找一條經過水的路：走過淺淺的流水、游過去、從牆下的水道潛過去，或潛到水底的目的地。只在氧氣夠用、還多留 4 秒時才潛；途中氧氣不夠時照舊浮上去換氣。結果附 `dived`（用了幾次這種走法）。
1. **跳下去**：每多掉 1 格扣半顆心（3 格以內不扣）。最多扣 10 點，而且至少留 8 點血。快捷欄有水桶時改用落地水，最高 20 格，也不會超過目前血量的格數；水桶在背包裡會自己移到快捷欄。地獄不能用水。
2. **挖出去再補回去**，就是上面的 `brokeOut`。
3. **往上墊方塊、挖過去**：用身上的泥土、鵝卵石、深板岩這類方塊墊高，只挖天然的地面（石頭、泥土、沙、礫石、礦石、樹葉這些），不挖木板、鵝卵石等建材，也不會補回去。沒有方塊可墊時就挖樓梯，沒有鎬子也挖得動，只是慢（石頭一階約 20 秒）。結果附 `dug: true`，時間上限多加 900 秒；實測從 y=-50 回到地面要 2～8 分鐘。

- 第 2、3 種受 `breakOut` 控制。`give_item` 沒帶 `breakOut` 時當作 `false`，要明確給 `true` 才會挖。
- `follow` 是離玩家 6 格以上又沒路，約 5 秒後才換下一種；玩家在飛的時候不換。跟上之後就恢復普通走法。
- 挖方塊的時間不算「沒進展」，所以空手挖石頭不會被當成 `NAV_STUCK`。
- `gather` 不會直直往下挖，但挖完的坑還是可能走不上來，要靠第 3 種回來。
- 其他原因的 `NAV_NO_PATH` 附 `evidence.shutIn`，表示她是不是被關住。

箱子、合成與互動（Phase 1B）。都會自己走到點得到的位置，不會隔牆點擊，也不挖路：

| cmd | args | 完成條件與 `evidence` |
| :--- | :--- | :--- |
| `take` | `pos`, `items`（陣列，任一種都算），選填 `count`（預設全部） | 盡量拿，最多 `count` 個。箱子裡的不夠仍算成功，完全沒有才回 `MISSING_MATERIAL`。`{ gained, container }` |
| `store` | 同上 | 盡量放，最多 `count` 個。背包裡完全沒有回 `MISSING_MATERIAL`，放不下回 `CHEST_FULL`（能放的已經放了）。`{ stored, container }` |
| `sort_chests` | 選填 `pos`（預設她腳下）、`range`（預設 8，1～16，上下 4 格）、`avoid` | 整理附近的箱子和木桶（最多 24 個；終界箱、界伏盒、`avoid` 裡的不碰）：先一個個打開看裡面有什麼，每種東西歸到原本放最多的那個，再一種一種搬過去。界伏盒留在原處。她自己背包裡原有的東西不動。歸屬的箱子放不下時放回原處，記在 `skipped`。`evidence` 為 `{ chests, moved: { 物品: 數量 }, skipped: [說明…] }`。附近少於 2 個容器回 `NO_CHEST`。進度事件為 `{ chests, looked, movesLeft }` |
| `craft` | `item`, `count`（成品數，預設 1） | `{ item, gained }`，`gained` 可能比 `count` 多。2×2 配方在背包裡做；其他的用 24 格內的工作台，沒有就放一個，再沒有就用木板做一個。只做一層，不會自動合成材料。不用受損、附魔或改過名的物品 |
| `smelt` | `item`（原料）, `count`（預設 1），選填 `pos` | 找 24 格內的熔爐，沒有就放一個或做一個；跳過裝著別種東西的熔爐。燃料依序用煤炭、木炭、煤炭塊或乾海帶塊、木板、原木或木棒。`{ item, gained, furnace }` |
| `give_item` | `player`, `item`, `count`（預設 1） | 走到玩家身邊丟出，再退開幾步，免得自己撿回來。`{ given, pickedUp }`；`pickedUp` 為 `false` 表示 5 秒後還在地上 |
| `sleep` | 選填 `pos` | 躺上床，等到天亮或最多 8 秒。`{ pos, nightSkipped, stillInBed }`；`stillInBed: true` 表示她躺著，但夜晚沒有跳過（通常是其他玩家沒睡）。躺著時收到其他動作會自己起床 |
| `eat` | 選填 `item` | `{ item, food }`。不餓時直接算完成 |
| `equip` | `item` | 盔甲穿上、盾牌放副手、其他拿在手上。`{ item, slot }` |
| `use_item` | `item`，選填 `pos` | 對空氣或對著方塊使用。`{ item }` |
| `dig_block` | `pos` | 方塊消失。先站在看得到的地方用手挖，不站在那格上面；沒有這種地方才**會**挖路過去。`{ block, pos, gained, onGround }`：`gained` 是撿到的東西，`onGround` 是等了最多 2 秒後還掉在旁邊的 `[{ item, count, pos }]`，她不會自己走去撿 |
| `place_block` | `item`, `pos`，選填 `state`、`climb` | 該處已是這種方塊（和方向）也算完成。`state` 例如 `{ "facing": "north", "half": "top" }`，可用 `facing`、`half`、`axis`、`type`（半磚的 `top`、`bottom`）、`face`，值和 `/setblock` 相同；方塊沒有這個屬性或值就回 `BAD_ARGS`。樓梯的 `facing` 是往上走的方向。火把不能指定。沒給 `state` 時，床會自己轉到放得下的方向。`climb: true` 允許墊泥土或石頭爬上去，墊的方塊會留著。放的時候會蹲下，所以可以貼著箱子、門和柵欄門放。`{ block, state, pos }` |

- **`container`**：`{ pos, name, items: { id: 數量 }, full }`。只要箱子打開過，成功和失敗（`err.evidence.container`）都會附。大箱子的兩半是同一個容器，`pos` 固定回報座標較小的那一半，所以可能和你送的 `pos` 不同。`full` 表示連半疊的空位都沒有。
- 取消或失敗時，游標和合成格裡的東西會先收回背包，才計算 `delta.inv`。**熔爐裡的東西不會收回**：再送一次同樣的 `smelt`，它會接著燒完並算進 `gained`。
- 數量都在伺服器重送一次完整內容之後才核對。
- `place_block`、`dig_block` 等走過去再點的動作失敗時，`NAV_NO_PATH` 的 `evidence.spots` 為 `[{ pos, why }]`：第一筆是現在站的位置，其餘是離目標最近、站得住的 8 格。`why`：`in_the_way`（會擋到自己）、`nothing_to_click`（從那裡點不到能用的面，或那樣放不下）、`too_far`、`no_way_there`、`tried`。
- `place_block` 的 `NAV_NO_PATH` 和 `VERIFY_MISMATCH` 另附 `there`（那格現在的方塊和狀態）、`against`（六面中可以貼著放的方塊，空的表示懸空）、`standingThere`（站在那格的人或村民）、`cannotStandOn`（這個方塊不能放在下面那種方塊上，例如直立墓碑不能放在土路 `dirt_path` 上，要先把路換成泥土），床再附 `bed: [{ facing, head, block, free }]`（四個方向的床頭各在哪格、現在是什麼、能不能放）。
- 開始前就能確定做不到的要求（缺材料、沒有床、不是晚上、看不到玩家），`POST /actions` 會直接回 `400`，不會有 `action_fail`。

村民互動（需要 MCA Reborn，針對 7.7.36 寫的；沒裝時回 `NO_MCA`）。她用 MCA 自己的對話畫面，只能按村民真的有給的按鈕。`villager` 可填名字或 `id`，64 格內才找得到：

| cmd | args | 完成條件與 `evidence` |
| :--- | :--- | :--- |
| `villager_talk` | `villager` | 走過去、打開畫面、按「交談」。已經在和這位村民對話時，直接回目前的問題 |
| `villager_answer` | `answer`（目前問題的答案 `id`） | 點選答案，等到下一個問題或對話結束 |
| `villager_command` | `villager`, `command` | `{ command, checked }`。`checked: false` 表示按了，但從村民身上看不出結果，請看 `said` |
| `villager_gift` | `villager`, `item`，選填 `count`（1～16，預設 1） | 一次送一個。`{ given }`；不肯收回 `VILLAGER_REFUSED`，已經收下的算在 `given` |

- `register_building`（沒有 `args`）：把她**站在裡面**的房子登記到 MCA 村莊，和設計圖的「新增建築」相同，但不需要設計圖。`evidence` 為 `{ result, already, building: { type, text, size }, village: { name, buildings, population } }`；`already: true` 表示早就登記過，這次只是重新掃描。不接受時回 `BUILDING_REFUSED`，`evidence.result` 是原因：`no_door`、`too_small`、`size_limit`、`block_limit`、`overlap`、`invalid_type`。
- 前四個動作的 `evidence` 都有 `{ villager, heartsDelta, said }`。`villager` 同 `GET /villagers`，再加上 `relation: { state, spouse, father, mother }` 和 `commands`（現在可以下的指令）。`said` 是這個動作期間村民說的話。
- `villager_talk` 和 `villager_answer` 另有 `dialogue: { question, answers: [{ id, text }] }`；`null` 表示村民結束了對話。主選單的 `question` 是 `main`，但村民有時會先打招呼（例如 `greet`），要先回答，也可能不想聊而直接結束。
- 對話在動作之間會保持開著。收到其他動作、遇到危險或 60 秒沒有動作時會自動關閉，之後 `villager_answer` 回 `NO_DIALOGUE`。
- `command`：`follow`, `stay`, `move`（自由移動）, `armor`（切換穿盔甲）, `ridehorse`, `pick_up`（抱小孩）, `sethome`, `setworkplace`, `gohome`, `profession.none|guard|archer`, `harvesting`, `chopping`, `hunting`, `fishing`, `stopworking`, `execute`, `pardon`。陌生村民通常只給前幾個；工作類只有家人和傭兵才有，而且村民身上要有工具，沒有就先用 `villager_gift` 送（砍樹要斧頭、收成要鋤頭、打獵要劍、釣魚要釣竿），否則會回 `VILLAGER_REFUSED`，或先答應、幾秒內又放棄（`job` 變回 `none`，並用 `villager_say` 說沒有工具）。
- `follow` 跟的是**多慧**，不是下令的玩家；`sethome` 和 `setworkplace` 用的也是她站的位置。
- 會改變一生的事要先問過玩家，再帶 `confirmed: true` 重送，否則回 `NEEDS_CONFIRMATION`：送戒指、花束或蛋糕（蛋糕是要生小孩）、`execute`，以及問題 `procreate`（生小孩）、`divorce`、`adopt` 的答案 `confirm`。
- 還不支援交易和打開村民的物品欄。

- `goto`、`come`、`follow` 預設不挖也不放方塊，免得拆了玩家的房子；`args.dig` 設為 `true` 才允許。真的沒路時的例外見「被關住時」。
- `args.timeoutSec` 可改時限（預設：移動與互動 180、`gather` 600、建造 3600、`follow` 無限，`craft` 與 `smelt` 依數量增加）。L0 反射插隊的時間不算在內。

### 其他

| 端點 | 說明 |
| :--- | :--- |
| `GET /actions/:id` | `{ ok, actionId, cmd, status, pausedBy, result }`；`status` 為 `running`, `paused`, `done`, `failed`, `cancelled`。不認得的 id 回 `404` |
| `POST /actions/:id/cancel` | `:id` 可用 `current`。已結束的動作也回 `ok: true` 與其狀態。取消後推一筆 `action_fail`，`err.code` 為 `CANCELLED` |
| `POST /say` | `{ text, sayId? }`。最長 256 字；以 `/` 或 `#` 開頭會被拒絕（避免變成指令） |
| `GET /state` | `{ ok, inWorld, pos, dim, hp, food, air, day, inv, held, armor, durability, inWater, sleeping, screen, threats, action, reflex, reflexDetail }`。`air` 為 0～20；`reflexDetail` 是正在處理危險的反射現在在做什麼，和 `danger` 的 `detail` 用一樣的字，但會隨時更新（例如 `walling in` 變成 `walled in, healing`），沒有反射在處理時為 `null`；`durability` 是身上每件會磨損的東西 `[{ item, left, of }]`；`screen` 是遊戲視窗開著的選單，沒有時為 `null` |
| `GET /block?pos=x,y,z` | `{ ok, name }`，未載入時回 `404` |
| `GET /blocks?from=x,y,z&to=x,y,z` | 一次讀一整塊，最多 32768 格。`{ ok, from, size: [寬, 高, 長], order: "yzx", palette, data }`：`data` 是 `palette` 的索引，第 `((y - from[1]) * 長 + (z - from[2])) * 寬 + (x - from[0])` 個。`from` 固定是最小的角落。加 `&states=1` 會附方向等狀態。未載入的格子是 `unloaded` |
| `GET /surface?from=x,z&to=x,z` | 地表高度，最多 4096 欄。`{ ok, from, size: [寬, 長], order: "zx", palette, top, topBlock, ground, groundBlock }`：`top` 是最高的方塊，`ground` 略過樹和草；房子的屋頂仍算 `ground`。未載入為 `null` |
| `GET /village` | 32 格內最近的 MCA 村莊：`{ ok, village: { id, name, isVillage, population, maxPopulation, autoScan, buildings: [{ id, type, text, from, to, size }], residents: [{ id, name }] } }`，沒有時 `village` 為 `null`。會開一下設計圖畫面，所以正開著別的選單時回 `BUSY` |
| `GET /entities?range=48` | 由近到遠最多 64 個生物、玩家和終界水晶，`range` 為 1～160：`{ ok, entities: [{ id, uuid, type, name, pos, dist, hp, baby, refuse }] }`。`refuse` 是 `attack` 會拒絕的原因，可以打時為 `null` |
| `GET /villagers` | `{ ok, mca, villagers: [...] }`，64 格內、由近到遠、最多 32 位：`{ id, name, pos, dist, hearts, age, gender, profession, mood, personality, move, job, hp, sleeping, text: { profession, mood, personality, traits } }`。`hearts` 是對多慧的好感；`text` 是遊戲語言的文字。沒裝 MCA 時 `mca` 為 `false` |
| `GET /reflex/cfg` | 目前的 L0 參數：`{ ok, cfg }` |
| `POST /reflex/cfg` | 只送要改的欄位，回完整設定。未知欄位或超出範圍會整筆拒絕。重開遊戲後恢復預設，`orchestrator` 收到 `hello` 後要重送 |

### L0 參數

| 欄位 | 預設 | 範圍 | 說明 |
| :--- | :--- | :--- | :--- |
| `oxygenLow` | 12 | 1～19 | 執行任務中，空氣剩這麼多就先上浮（0～20） |
| `idleSubmergeMs` | 1000 | 0～5000 | 沒有任務時，頭在水裡多久就上岸 |
| `engageRange` | 10 | 0～32 | 走得到的敵人在這個距離內就應戰。15 秒都傷不到牠、牠也沒打到她（例如在頭上樹葉裡的蜘蛛、打不死的怪），就不理牠 60 秒，被暫停的動作繼續；這段時間牠打到她就再應戰 |
| `creeperRange` | 8 | 3～16 | 對苦力怕開始反應的距離 |
| `retreatDist` | 7 | 4～16 | 打完苦力怕要退到多遠 |
| `creeperCalmMs` | 800 | 0～5000 | 退開後保持多久才再靠近。苦力怕點燃後，剩下的引信不夠她跑出 6 格的爆炸範圍、或退路被堵住時，身上有盾就面向牠舉盾（盾放到副手），`detail` 是 `shield up against creeper`；這是最後一招，因為會讓牠在旁邊炸出坑，所以來得及跑時一律先退開 |
| `fleeHp` | 6 | 0～19 | 血量低於或等於就逃跑。8 格內有 2 隻以上時多 4 點就逃，4 隻以上時多 8 點就逃（預設是 10 和 14）；逃了以後要回到 fleeHp 再多 4 點才回頭打；還有 2 隻以上在追時再多 4 點，4 隻以上時再多 4 點（預設 10、14、18）。被骷髏、掠奪者、女巫這類射箭的怪或拿弓弩的看得到時，她優先躲到牠們看不到她頭和身體的地方（牆後、轉角），躲好且 4 格內沒有近戰的怪就停在那裡，`detail` 是 `taking cover from …`。逃跑時離最近的怪 6 格以上就停下來吃東西，血量 8 以下先吃金蘋果（一次一顆，回血效果還在就不吃第二顆）；被追到 3 格內會順手打一下把牠擊退。`danger` 的 `detail` 這時是 `eating away from …`。身上有夠多泥土、圓石、石頭、深板岩、地獄岩這類方塊時（約 10 個），她會改成用方塊把自己圍起來：四面兩格高加屋頂，只放進原本是空的格子，在裡面吃東西回血，回到 18 點（或 fleeHp 加 12）再挖掉自己放的方塊出來，原本就在旁邊的牆不動。14 格內（射箭的怪 20 格內）一隻怪都沒有才出來；還剩一隻，或被圍超過 45 秒，要等到滿血（或 8 秒沒再回血）才出來。苦力怕在 4 格內時不開，開到一半苦力怕靠近就補回去。腳下不穩、旁邊是坑或門、在水裡、太近的近戰怪（3.5 格內）或快爆的苦力怕在旁邊時不圍，照舊逃跑。圍到一半被打出去，她先逃，安全後再走回去把方塊拿回來（32 格內）。挖掉的方塊出來後 10 秒內又冒回來（伺服器沒接受挖掘）也會回去拿。`detail` 依序是 `walling in`、`walled in, healing`、`taking the shelter down`；被打出去是 `knocked out of the shelter`，回去拿是 `going back for the shelter blocks` |
| `shelter` | `true` | 布林 | 血少被追時用方塊把自己圍起來（見 `fleeHp`）。關掉就只逃跑和找掩護 |
| `eatFood` | 17 | 0～19 | 飽食度低於或等於就吃東西；少了 4 點血以上時至少用 17，因為飽食度 18 以上才會自然回血。沒有別的食物，而且少了 4 點血以上或飽食度 6 以下時，也吃腐肉和生雞肉 |
| `reaperRange` | 40 | 8～64 | 死神在這個距離內就去打 |
| `rescue`, `combat`, `reaper`, `autoEat`, `autoArmor`, `autoRespawn` | `true` | 布林 | 各項反射的開關 |
| `autoTorch` | `true` | 布林 | 腳下的方塊光照 5 以下、而且沒有天空光（地底、室內）時，在腳下或旁邊的牆上插一支火把，插完換回原本拿的東西。跑、游泳、坐船、飛、開著選單或正在用東西時不插，不插在耕地上 |
| `torchOutside` | `false` | 布林 | 地面上晚上暗的地方也插 |
| `autoTotem` | `true` | 布林 | 血量不到 `totemHp`、掉落超過 12 格、在岩漿裡或快掉進虛空時，把背包裡的不死圖騰換到副手（原本副手的東西換進背包）。正舉著盾擋攻擊時等放下再換 |
| `totemHp` | `8` | 1～19 | |
| `autoPotion` | `true` | 布林 | 有用的藥水就用：著火或在岩漿裡喝抗火，在水下空氣剩不到 4 秒喝水下呼吸，血量不到 `potionHp` 用治療（先往腳下丟噴濺藥水，因為馬上有效；沒有才喝，再沒有用回復）。喝的 1.6 秒內 `danger` 為 `potion`，正在做的動作暫停，游泳和逃命不停 |
| `potionHp` | `6` | 1～19 | |

## 錯誤碼

| code | action | 說明 |
| :--- | :--- | :--- |
| `NAV_NO_PATH` | `ask_player` | 找不到路 |
| `NO_PORTAL` | `ask_player` | `goto` 帶 `dim` 時找不到要走的門。`evidence` 為 `{ dim, to, need }`，`need` 是 `nether_portal` 或 `end_portal`；要地獄門時另有 `obsidian`（身上幾塊）和 `canBuild`（材料夠不夠 `build_portal`）。在終界時是出口門還沒開（龍還活著） |
| `NO_ROOM` | `ask_player` | `build_portal` 面前沒有可以蓋的空地 |
| `BLOCKED` | `ask_player` | `build_portal` 有一塊放不上去，或蓋好了點不著；`clear_area`、`tunnel` 有方塊挖不動 |
| `PROTECTED` | `ask_player` | `clear_area`、`tunnel` 的方框碰到 `avoid` 區域，`evidence` 為那個區域的 `{ from, to }` |
| `NAV_STUCK` | `retry` | 20 秒沒有前進 |
| `NAV_PATH_TIMEOUT` | `retry` | 移動逾時 |
| `NAV_GOAL_PREEMPTED` | `abort` | 被新動作取代 |
| `CMD_TIMEOUT` | `retry` | 非移動類動作逾時 |
| `VERIFY_MISMATCH` | `retry` | 程序結束了，但遊戲內狀態不符 |
| `WATER_HAZARD` | `ask_player` | 同一動作內溺水自救 3 次，已放棄 |
| `PLAYER_OUT_OF_RANGE` | `ask_player` | 看不到指定玩家。`follow` 跟著玩家離開終界後 5 秒內還看不到（每個人回到自己的重生點，所以可能離很遠），`evidence` 為 `{ afterEndExit: true, dim, pos }` |
| `INV_FULL` | `prereq` | 背包滿了 |
| `MISSING_TOOL` | `prereq` | 背包裡沒有採得到該方塊的工具 |
| `NOT_ENOUGH_XP` | `prereq` | 經驗等級不夠附魔；`evidence` 為 `{ levels, need, option }` |
| `MISSING_MATERIAL` | `prereq` | 缺材料、燃料或工作台；`evidence.need` 為 `[{ item, count }]` |
| `NO_CHEST` | `ask_player` | 那個座標沒有容器 |
| `CHEST_FULL` | `ask_player` | 容器放不下了 |
| `CHEST_BLOCKED` | `ask_player` | 點了 3 次都打不開（上面有方塊、上鎖），或指定的熔爐有別人的東西 |
| `NO_BED` | `ask_player` | 附近沒有空床、床被擋住，或這個維度的床會爆炸 |
| `NOT_NIGHT` | `ask_player` | 還不能睡，包括附近有怪物；原因在 `msg` |
| `INV_SYNC_TIMEOUT` | `retry` | 伺服器 3 秒內沒有送來箱子內容 |
| `NO_MCA` | `abort` | 沒裝 MCA Reborn，或版本不支援 |
| `NO_VILLAGER` | `ask_player` | 看不到那位村民 |
| `VILLAGER_AMBIGUOUS` | `ask_player` | 同名的不只一位，`evidence.villagers` 是名單，改送 `id` |
| `VILLAGER_BUSY` | `retry` | 點了 3 次都沒反應，可能正在害怕 |
| `VILLAGER_NO_ANSWER` | `retry` | 伺服器 3 秒內沒有回應 |
| `VILLAGER_REFUSED` | `ask_player` | 村民沒給這個選項、沒照做或不收禮物 |
| `BUILDING_REFUSED` | `ask_player` | MCA 不接受這棟建築，原因在 `evidence.result` |
| `TARGET_REFUSED` | `ask_player` | 她不打這個對象，原因在 `evidence.reason` |
| `NO_TARGET` | `ask_player` | 附近沒有這種生物 |
| `NO_DIALOGUE` | `retry` | 沒有開著的對話，先送 `villager_talk` |
| `NEEDS_CONFIRMATION` | `ask_player` | 要先問過玩家，再帶 `confirmed: true` |
| `CANCELLED` | `abort` | 被取消 |
| `BUSY` | `retry` | 正在做別的事 |
| `BAD_ARGS`, `UNKNOWN_CMD` | `abort` | 請求有誤 |
| `NOT_FOUND`, `UNAUTHORIZED`, `INTERNAL` | `abort` | 沒有這個端點或動作（`404`）、權杖不對（`401`）、程式錯誤（`500`） |
| `NOT_IN_WORLD` | `retry` | 還沒進遊戲、已死亡或已斷線 |
