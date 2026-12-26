[中文](README.md) | **English**

# muse-minecraft-companion

**Dola: a Minecraft companion that understands Chinese.** Muse is an external AI assistant that does the planning in this project. This is a personal project, not an official Muse product.

Dola is an AI companion who lives in Minecraft. She joins the game with a real player account. Players talk to her in Chinese in the in-game chat, and she does what they ask: follow you, help you fight monsters, chop trees, farm, dig tunnels, tidy chests, feed animals, fish, find villages, and travel to and from the Nether and the End. When she is in danger, she takes cover and heals on her own.

> **About the name**: Dola is the name used for introducing the project. In the code and in in-game commands she is still called 「多慧」 (Dahye).

If you have never played Minecraft, think of her as a robot that understands instructions in Chinese and can walk around and do things in a 3D world. The hard part is turning one vague sentence into a series of safe, doable actions in a world that can change at any moment.

### Demo video

[![Play the demo video: a player asks Dola in Chinese to harvest wheat, and she does it and replies](docs/demo-poster.jpg)](docs/demo.mp4)

Click the image to play (75 seconds, no sound). **The captions are in Chinese.** What happens, in order:

1. **Harvesting wheat**: the player asks in chat, and she replies and runs into the field.
2. **Flying**: asked to come over, she flies to the player with an elytra (glider wings).
3. **Sword fight**: a creeper (a monster that explodes) approaches, and she draws her sword and defeats it before it blows up.
4. **Archery**: she shoots a creeper with a bow when asked.
5. **Building**: she places a small wooden house block by block, from a blueprint provided by AI (8x speed).
6. **Cave exploration**: she fights off a zombie, asks before going to mine the missing coal, mines it and hands it over, then places torches along the way deeper into the cave.

The footage is real gameplay, and some scenes were staged in a test world. Player names are masked, and her name is replaced with Dola in the video.

---

## What she can do

Everything below either has automated tests or has been run in a test world. She takes commands in Chinese, so the examples show what the player types, followed by the meaning in English.

| Category | Examples (what the player types in chat) |
|---|---|
| Company and protection | 「跟著我」 (follow me), 「保護我」 (protect me), 「過來」 (come here): she stays by your side and attacks whatever you attack, and follows you through Nether portals and the End exit |
| Combat and self-preservation | 「用弓箭打那隻凋零怪」 (shoot that wither with your bow), 「去打五個珍珠」 (go get five ender pearls: she counts what she picks up, and looks around when there are no endermen). When surrounded, she runs first. If she can't get away, she walls herself in with blocks, heals, and takes the blocks back once the monsters leave. When close to death, she automatically equips a totem of undying or drinks healing or fire resistance potions |
| Movement | 「去 100 70 200」 (go to 100 70 200), 「去地獄」 (go to the Nether), 「飛過來」 (fly over here): she finds her own path and, when needed, takes a boat, flies with an elytra and fireworks, or goes through portals |
| Gathering, farming and animals | 「給我 20 個橡木原木」 (give me 20 oak logs), 「收小麥」 (harvest the wheat), 「把田催熟」 (use bone meal on the field), 「餵兩對牛」 (feed two pairs of cows), 「剪羊毛」 (shear the sheep), 「去釣魚」 (go fishing). She replants saplings after chopping trees and doesn't trample farmland when harvesting |
| Engineering | 「往東挖一條 12 格的隧道」 (dig a 12-block tunnel to the east), 「把這裡清空」 (clear out this area), 「整理箱子」 (tidy the chests), 「這裡是倉庫」 (this is the store room), 「整理倉庫」 (sort the store room by kind), 「擴建倉庫」 (put more chests where they are not in the way, fetching the wood herself), 「把這些箱子搬到倉庫」 (move these chests into the store room; she names the chests and asks first). She places torches in dark spots automatically |
| Exploration | 「幫我找試煉密室」 (find me a trial chamber), 「找一個村莊」 (find a village): she remembers the places she finds |
| Looking after the player | When a player dies, she offers to pick up the items they dropped. When a tool is about to break, she warns you, and if there are enough materials she asks whether to make a new one |
| Enchanting and crafting | 「附魔你的鎬」 (enchant your pickaxe), 「附魔一本書，選第三個」 (enchant a book, pick the third option). If she is missing materials, she first gets them from chests she remembers |
| MCA villager mod (optional) | Talk to villagers, give them gifts, and ask them to do things. She invites adventurers to stay, after a few small gifts, and makes more beds when the village is full (MCA Reborn mod) |

**MCA Reborn is optional.** This version integrates the MCA Reborn villager mod, but works without it: only the villager features are unavailable, and nothing else is affected.

She always asks first about anything important or irreversible. Digging through blocks or chests someone else placed, building a portal, and life-changing actions such as marrying or adopting a villager all require the player to say 「好」 (OK) in the game.

---

## Architecture

```
  Player (in-game chat)                 Muse App (the user's separate AI assistant)
          |                                          |  HTTPS + revocable credentials
          v                                          v
+--------------------------- Brain (Node.js) ----------------------------+
|  L0 rules:    understands common Chinese phrasings directly, with no   |
|               model, and responds within milliseconds                  |
|  L1 front:    a small local model (Ollama / Qwen 3.5 4B) handles       |
|               phrasings the rules don't cover                          |
|  L2 planning: when called by name (多慧), hands work that needs        |
|               thinking to Muse, which turns it into a plan             |
|  Arbiter:     danger > what the player asked for > following;          |
|               one thing at a time, can pause and resume                |
|  Skills:      break a command into body actions and gather             |
|               missing materials                                        |
|  Memory:      places, chest contents, structures found and             |
|               unfinished plans (JSON files)                            |
+-----------------------------------+------------------------------------+
                                    |  HTTP + SSE, local only, with a token
+-----------------------------------v------------------------------------+
|  Body (Java, a NeoForge client mod running in Dola's own Minecraft)    |
|  Actions:     walk, dig, place blocks, craft, fight, fish, enchant,    |
|               build portals...                                         |
|  Reflexes:    avoid water and lava, flee, wall in, eat, use totems     |
|               and potions, without waiting for the brain               |
|  Pathfinding: Baritone                                                 |
+-----------------------------------+------------------------------------+
                                    |  a normal player connection
             Minecraft server (NeoForge, optionally with MCA Reborn)
```

Key design points:

- **Fast things go at the bottom, thinking goes at the top.** Reflexes such as avoiding lava and running for her life happen directly in the body without waiting for the brain. Rules are enough to understand most chat commands, and only things that really need planning go to a model. So even when the model is slow or offline, she can still move and protect herself.
- **The body and the brain communicate through an explicit protocol** ([`bridge-mod/PROTOCOL.md`](bridge-mod/PROTOCOL.md)). Every command has fixed parameters and error codes, and the brain translates the error codes into Chinese that players understand. The protocol is versioned: when the brain meets an older body, it says 「這個我還不會」 (I can't do this yet) instead of failing.
- **Safety boundaries**: the body only listens locally and requires a token. The external entry point requires HTTPS and revocable credentials. The server exposes only two read-only queries to the brain. Protected areas, things other people built, and life-changing actions all need the player's consent.

---

## Technology

| Part | What it uses |
|---|---|
| Body | Java 21, NeoForge 21.1.230 (Minecraft 1.21.1), Gradle + ModDevGradle, Baritone API 1.11.3 |
| Brain | Node.js 22 or later, pure ESM, **no npm packages** |
| Local model | Ollama + Qwen 3.5 4B (L1 front) |
| Planning | An external AI assistant connects through a custom connector ([`orchestrator/muse/CONNECTOR.md`](orchestrator/muse/CONNECTOR.md)) |
| Communication | HTTP, Server-Sent Events, JSON, RCON |
| Mod compatibility (optional) | MCA Reborn 7.7.36-beta.3, MCA Capitals 1.3.5 |
| Remote connection | Tailscale |
| Testing | Node's built-in `node:test` plus a fake body (`tests/fakeBody.js`) for offline tests; `bridge-mod/test/` runs in a real test world over RCON |

Approximate size: about 14,000 lines of Java for the body, about 6,000 lines of JavaScript for the brain and about 4,000 lines of tests, with 192 offline tests and 20 in-game test scripts.

---

## How it is tested

- **Offline**: `node --test "tests/*.test.js"`. The fake body simulates situations such as inventory, chests, animals and death, and the tests check what the brain says and which commands it sends after hearing each sentence.
- **In game**: Gradle starts a separate test server, Dola's game and a "test player". The scripts in `bridge-mod/test/*.mjs` then set up scenes over RCON (for example, summoning a group of zombies or placing a patch of farmland) to see what she actually does.
- New features run in the test world before they go into the real game world, which is backed up first.

---

## Files

```
bridge-mod/      Body: NeoForge client mod (Java)
  PROTOCOL.md    Protocol between the body and the brain
  test/          In-game tests
orchestrator/    Brain (Node.js)
  start.mjs      Starts the server, the brain and Dola's game in one step
  muse/          Connection guide for the external AI assistant
tests/           Offline tests for the brain
.env.example     Example settings, with no real values
```

This version does **not** include: the server and world saves, other people's mod files (download MCA and Baritone from their official pages), local settings and credentials, Dola's memory and log files, internal development notes, or the earliest version of the body, which was written with Mineflayer.

---

## Running it (in brief)

You need: Java 21, Node.js 22 or later, Minecraft 1.21.1 with NeoForge 21.1.230, Baritone API 1.11.3, a Minecraft account for Dola, and (optionally) Ollama and MCA Reborn. The MCA Reborn jar is needed to compile the body (compile time only), but not to play.

1. Create `.env` from `.env.example` and fill in your own token.
2. Run `gradlew build` in `bridge-mod/`, then put the resulting jar and the other mods into the `mods` folder of Dola's game.
3. Run `node orchestrator/start.mjs`.

This is a personal project, so only the main steps are listed here.

---

## My role

I built this project together with AI:

**What I was responsible for**

- **Product design**: I proposed centering everything on the player who is speaking. She normally doesn't interrupt, and when a player says "the chest next to me", it depends on who said it.
- **Dividing work between the player and the AI**: she has to know what she can do. For things she isn't good at, she does the preparation first and then asks the player for help.
- **Coordinating several AIs**: I had Antigravity diagnose, Muse verify, and Claude review and implement, then compared their opinions against each other. For example, Antigravity once suggested swapping the orientation of the bed and the door, and Muse tested it and found the original was correct.
- **Questioning and gatekeeping**: for example, I pointed out that vague "hand me something" commands can't be handled by fast reactions, and the layering of the architecture was adjusted as a result.
- **Scope and trade-offs**: I postponed the advanced tasks and chose not to use paid APIs.
- **Hands-on testing**: I did the final testing in the real game world.

**What AI (Claude) was responsible for**: most of the implementation, the detailed adjustments, and most of the tests.

At first I used only Muse. After hitting a bottleneck, I moved to the current architecture, which splits the work into body, brain and Muse planning.

## Status and limitations

- The planning layer depends on an external AI assistant that only connects when called, so she can't yet do work that means constantly watching something.
- The small local model is limited by graphics card memory, so its ability to understand uncommon phrasings is limited.
- Seeing the screen and voice are not implemented at the moment.
- The MCA Reborn version used is a beta, and problems in the mod itself can only be worked around.

Development period: since mid-December 2026.
