# 多慧的大腦

純 Node.js（22 以上），沒有任何 npm 套件要裝。透過 `bridge-mod/PROTOCOL.md` 指揮身體，換身體不用改這裡。

## 指令（在專案根目錄）

| 指令 | 用途 |
| :--- | :--- |
| `node tests/play.js` | 不開遊戲，在終端機直接跟多慧對話（真的本機模型 + 假身體） |
| `node --test "tests/*.test.js"` | 離線測試，約 5 秒，不用模型也不用遊戲 |
| `node tests/l1_eval.js --set holdout --fails` | 模型準確率與速度，會用到顯示卡 |
| `node tests/ingame.mjs [案例名稱的一部分]` | 遊戲內測試：測試玩家打字，由伺服器核對結果。先開 `gradlew runServer`、`runDahye`、`runTester` |
| 雙擊 `orchestrator/開伺服器.cmd` | 平常玩用這個：開伺服器和大腦，按 S 看狀況、M 開關 Da-Hye 的連線、Q 全部關掉（`start.mjs`）。`node orchestrator/start.mjs --close` 等於按 Q。開哪個世界看 `server.properties` 的 `level-name`，每個世界的記憶分開存 |
| `orchestrator/datapack` | 世界的死亡規則：多慧死掉不掉東西，其他人照常掉。複製到世界資料夾的 `datapacks/` 裡使用 |
| `node orchestrator/index.js` | 只啟動大腦，要先填好 `.env` |

`.env` 必填 `BRIDGE_TOKEN`（和身體用同一個）；`L2_MODE=mailbox` 時還要 `L2_MAILBOX_TOKEN`。兩個都至少 16 字元，而且不要一樣。

## 一句話怎麼走

1. `l0Rules.js`：是不是在跟她說話，是不是「過來、停、取消、繼續」這類固定句子。
2. `secretary.js`：常見的存量和位置問題，直接查帳本回答，不打斷手上的事。
3. `l1Frontdesk.js`：其他的交給本機模型分類。程式會再檢查一次，看不懂就反問，不會亂做。
4. `arbiter.js`：決定現在做哪件事。`planRunner.js` 執行 L2 的多步計畫。
5. `l2Mailbox.js`：需要規劃的事放進信箱（`127.0.0.1:3002`），等 Muse 來領。Muse 端的腳本在 `muse/`。

## 行為約定

- Muse App 裡的 Da-Hye 用自訂 connector 交代多慧做事：`/app/...`，說明在 `muse/CONNECTOR.md`。計畫是給 `BOT_OWNER` 的，沒設就是最後跟她說話的玩家。Muse 不准用 hook 存密碼輪詢，所以遊戲裡叫「多慧」目前由本機模型回答。
- 叫「DH」用本機模型，叫「多慧」交給 Muse（`BOT_QUICK_NAMES`、`BOT_WAKE_NAMES`）。沒叫名字時沿用上次叫的那個。「過來、停」和查帳不管叫誰都立刻回。Muse 不在時「多慧」退回本機模型。
- 缺木頭、石頭、泥土會自己去採；缺其他挖得到的東西會先問。
- 蓋房子：Da-Hye 用 `/app/design` 交文字設計圖，大腦寫成 Sponge 藍圖放進 `SCHEMATICS_DIR`（預設 `bridge-mod/run/schematics`，正式遊玩用 `dahye-client/schematics`），再用 `build_schematic` 蓋。
- 村民：L2 可以用 `villager_talk`、`villager_answer`、`villager_command`、`villager_gift`，用 `/app/villagers` 看附近有誰。玩家問「該送誰什麼」「好感多少」時，她用 RCON 讀玩家和村民的好感、村民最近收過的禮物（只讀），配合 MCA 自己的禮物檔（`gifts.js`）給建議，L2 用 `/app/gifts`。會改變一生的事（`villagers.js`）一定由多慧在遊戲裡問玩家，玩家說好後才帶 `confirmed`。
- 攻擊：玩家說「用弓箭打那隻凋零怪」就打到牠死為止，「那隻」是玩家看著的那隻。村民要說出名字才打（`BOT_OWNER` 有設時只聽他的），Da-Hye 的計畫要打村民會先在遊戲裡問。玩家、寵物和取過名字的動物不打。說「跟著我」時她也會一起打：玩家打什麼就打什麼。說「停」就全停，說「別打了」是不打但繼續跟，兩個都不用叫名字。
- 被關住時身體會自己挖開再放回去，但人在保護區旁邊，或跟隨時有任何保護區，就不准挖。
- 授權：玩家說「授權 30 分鐘」（最多 120），Da-Hye 在這段時間送 `autonomous` 的計畫不用先問，只能用部分動作。說「停」、「取消」、「收回授權」或時間到就結束，她自己排的工作也停。
- 計畫紀錄存在 `world.json` 的 `orders`，重開後還查得到；做到一半的用 `/app/resume` 接著做。
- 物品和配方（`/app/items`）讀自 `SCHEMATICS_DIR` 旁邊的 `mods/*.jar` 和啟動器的 1.21.1 遊戲檔。
- 保護區：玩家說「這裡是保護區」（預設周圍 16 格，可說「保護這裡 30 格」），或 Da-Hye 用 `/app/protect` 新增。裡面和外圍 8 格內不挖、不放方塊；做事時每 0.25 秒檢查位置，靠近就停。取消只能在遊戲裡說「取消這裡的保護區」。
- 玩家太遠時，如果 `SERVER_PROPERTIES` 指到這台電腦上的伺服器設定檔（要開 RCON），她會向伺服器查玩家座標再走過去。查不到就去最後看到玩家的地方找，再沒有才請玩家給座標。
- 只有一個玩家時，最後一次對話後 90 秒內不用叫名字；多人時是 15 秒。
- 新指令會插隊，原本的事先擱著，做完後問一次要不要繼續。說「等一下再…」則是排隊。
- 「停」會記得做到哪裡，可以說「繼續」。「取消」全部忘掉。兩者都會讓還在想的計畫作廢。
- 死掉時全部取消。斷線時保留一件事，連回來後會問。這比規格 4.1 的「全部清空」寬鬆，因為斷線不會掉東西。
- 大腦重開後，做到一半的計畫會再問一次。簡單指令不會保留。
- Muse 超過 60 秒沒來輪詢，就直接告訴玩家現在不能規劃，不讓人白等 90 秒。
- 沒收到回覆一律用同一個編號重送：對身體是 `actionId` 和 `sayId`，對信箱是 `claim_id` 和 `request_id`。

## 檔案

- `data/<BOT_ID>/`：`world.json`、`memory.json`、`digest.json`（待整理的聊天）、`journal.jsonl`（日記）、`traces.jsonl`（每個決定的紀錄）。

## 說話、日記和觀察

- 決定做什麼和怎麼說是分開的。`l1Frontdesk.js` 只決定要做的事；`voice.js` 再問一次本機模型，把話說得自然。
- `voice.js` 換句話說時，數字、物品名稱、「」裡的名字和「沒有／不行」都要和原句一樣，否則就說原句。超過 `VOICE_TIMEOUT_SEC`（預設 3.5 秒）也說原句，換較大的模型時要調高。
- 閒聊時，提到的回憶、地點、數字如果不在她知道的資料裡，那一句和後面的都會刪掉（`grounded`），重複玩家的話和多餘的反問也會拿掉（`tidy`），全刪掉就說固定台詞。這是用字比對，擋不住所有編造。
- 問「你記得我剛剛說什麼」會去翻玩家說過的話（`recall`）；Muse 不在時，問意見（「怎麼辦」「該做什麼」）會要模型直接給一個做法。
- 打招呼和道謝從幾句固定台詞裡輪流挑，不問模型。
- 停止、取消、危險、是或否的問題，一律用固定台詞，馬上說。超過 60 字的清單也照念。
- `journal.js`：每次任務的結果、死亡都由程式寫進日記，不經過模型。問「昨天做了什麼」就查日記回答。
- `awareness.js`：每 `LOOK_SEC` 秒看一次四周（血量、時間、玩家、怪物、動物、拿到的珍貴物品）。每 `PONDER_SEC` 秒把狀況告訴模型，讓它留一句想法，之後聊天會用到。
- 沒人問時，只有快天黑或玩家血很少才會主動開口，兩次至少隔 `LOOK_QUIET_MIN` 分鐘。
- 身體目前不回報天氣和生態域，所以多慧不知道。時間要有 RCON 才準，沒有就只分白天和晚上。
- 查遊戲知識：`knowledge.js` 依玩家的話，從 `knowledge/cards.json`（自己寫的小卡，沒有抄百科）和這台電腦的遊戲檔找出最相關的幾條，只把那幾條放進提示詞。配方、要用什麼鎬、什麼會掉落，在啟動時從 1.21.1 和模組的 jar 讀；中文名讀自啟動器的 assets。遊戲檔的內容不會放進儲存庫。
- 知識用在三個地方：問遊戲怎麼玩（「鑽石要用什麼鎬挖」）、Muse 不在時問意見、整理背包。小卡沒寫到的事照原本的流程走。要教她新的事，在 `cards.json` 加一張：`topics` 是玩家會說的詞，`text` 是 120 字以內的事實。
- 整理背包（`pack.js`）：玩家說「整理背包，等等要去挖鑽石」，由模型逐樣決定帶著或放箱子。模型沒回答、漏答或超過 `JUDGE_TIMEOUT_SEC` 就照固定清單。`JUDGE_MODEL` 可以指定另一個模型來決定。
- 知識有沒有用的測試在 `tests/knowledge/`：`node tests/knowledge/know.mjs <模型> false 5 out.json bare,lookup bag`，會用到顯示卡。
- `data/<BOT_ID>/reflex.json`：選填，內容是要改的 L0 反射參數，連上身體時自動送出。
