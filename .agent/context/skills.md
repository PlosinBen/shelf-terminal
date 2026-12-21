---
type: context
title: Skills
related:
  - architecture/skills-projection
  - context/deployment
  - context/connection-health
---

# Skills

> App-level Agent Skills：跨 project、四家 provider 共用的 `SKILL.md`，UI 編輯 → 投影 → provider 載入。
> 投影/部署的母規則見 `deployment`；heartbeat lease 見 `connection-health`。

## skills#1 — App 層 Agent Skills（開放標準 + 投影）  ·  [Decision]

**Background**：要 app 層、跨 project 的共用 skill。Agent Skills 是開放標準（`SKILL.md`），各 provider 有自己的載入方式，但沒有共用的自訂目錄機制：Claude SDK 不認 env/settings 自訂路徑（只認寫死 `~/.claude/skills`）。（**Copilot 消費機制已改**：走 ACP 後由 agent-server 投影到 `$COPILOT_HOME/skills`、provider 只宣告 target，見 `skills#10`；下方「Copilot `skillDirectories`」屬已刪 native SDK backend。）

**Decision**：
- **Source of truth = `<userData>/skills/`**（Shelf UI 編輯，`skills-store.ts` CRUD）。layout 即 Claude **plugin root**：`.claude-plugin/plugin.json`（`{name:"shelf-skills"}`）+ `skills/<name>/SKILL.md`。SKILL.md 視為使用者 opaque raw md（store 只 parse name/description）；**frontmatter `name` = identity**，存檔 rename folder（kebab 驗證 + 撞名檢查）。
- **消費端 = 共用投影 + provider 個別掛載**（`deployment#1` 的第一個實例）：投影到 `~/.shelf/apps/<appId>/skills`（local fs cp = `skills-projection.ts`；remote = `remote.ts syncSkillsToRemote`，content-hash `.synced` gate）。Claude `options.plugins=[{type:'local',path:<root>}]`（自訂目錄的唯一官方解法，skill 顯示為 `shelf-skills:<name>`）；Copilot（ACP）由 agent-server 中央投影到 `$COPILOT_HOME/skills`（`skills#10`，取代原 native SDK 的 `createSession({skillDirectories})`）。Codex 掛載投影的 plugin（`skills#17`）；Antigravity 的 Gemini profile 用 discovery manifest 指向啟用中的投影（`agent-providers#61`）。
- **載入時機 = 持久 session 建立時**（`background-tasks#3`）；skill 改完由 `skills#4` hot-reload 進 live session、免重連。`scripts/verify-skill-loading.mjs` 驗 Claude 載入。
- **appId = `app-instance-id.ts` 的 userData UUID**（`deployment#1` 隔離 key）。

**Do not change casually because**：
- 別為 Claude 改用 `settingSources` / 塞 `~/.claude/skills` —— `plugins` 是官方自訂目錄解法且不汙染使用者目錄。
- 別在 renderer 分流 provider（Claude 帶 namespace、Copilot 不帶）或感知 skill 載入細節。
- 投影/sync 完**必須** touch `apps/<appId>/.heartbeat`，否則被 agent-server 啟動 sweep 當 orphan 回收（見 `connection-health#3`）。
- **別把 `skills/skills` 兩層化簡成單層** —— 內層 `skills/` 是 Claude plugin 格式強制（`<root>/skills/<name>`），外層刻意 = source 即 plugin root，換取投影**零路徑改寫**（直接 `cpSync`，Claude 指 root、Copilot 指 `root/skills`）。化簡頂多改外層名（純美觀），代價是動態合成 plugin root + 改寫 relpath + 連動 hash gate / remote sync。

**Open**：Copilot（ACP）從 `$COPILOT_HOME/skills` 載入 skills 仍待 field-test 真機驗（見 `skills#10`）。

**Related**：`deployment#1`（投影母規則）、`connection-health#1`（heartbeat lease）、`skills#2`（bridge）、`skills#4`（hot-reload）、`agent-providers#1`、`src/main/{skills-store,skills-projection,app-instance-id}.ts`、`src/agent-server/providers/{shared,claude/index,copilot/index}.ts`、`src/renderer/components/SkillsView.tsx`。

## skills#2 — App-skill bridge：agent 經 in-process MCP 改 client-owned skills + 統一 mutation pipeline + lock  ·  [Decision]

**Problem**：讓 agent 自己新增/修改 app 層 skills（`skills#1`）。source-of-truth 在 **client/main**（`<userData>/skills`），但 agent 跑在 **remote / agent-server**。需要跨 provider、不讓 renderer 感知 provider 細節（守 `agent-providers#1`）的路徑，且要防「agent 亂改全域 skill 污染所有 session」。

**Decision A — in-process 工具當 RPC bridge，不是真 server**：provider 各用自家機制註冊「shelf」工具（Claude 以 `new McpServer` 與 `registerTool` 建立 SDK bridge；**copilot 走 ACP 後 = L1 in-process HTTP MCP server**，見 `mcp#9`——**原 native SDK 的 `defineTool`+`session.registerTools` 已刪**），handler **不在 agent-server 做事**，而是 `callMain(op,args)` emit `{type:'app_tool',…}` 經 stdio wire 給 main → main `handleAppTool` 動 `skills-store` → 回 `app_tool_result`。**client 才是真正執行主體**，renderer 完全無感。

**Decision B — main 端 dispatcher 用 `op=resource.verb` registry**（`agent/app-tool.ts`，純函式可單測）：每筆標 `safe`；read（`app_skill.list/get`）免確認，write（`create/update`）走 provider tool-permission。Main 在寫入前共用 YAML 驗證，讓 Agent 可依拒絕原因修正內容。Codex 相容性及樣板提醒屬警告，保留其他 provider 使用額外欄位的彈性。Create 暫存完整檔案後發布，Update 守「存在且未 locked」（見 `skills#5`）。**不開 `delete` 給 agent**（高風險，同 UI-only 立場）。回覆格式見 [App-Tool Bridge](../contracts/app-tool-bridge.md#write-path-details-srcmainagentapp-toolts)。

**Decision C — 統一 mutation pipeline**（`skills-sync.ts onSkillsChanged()`）：所有觸發點（manager UI 的 `ipc/skills.ts`、agent bridge 的 `app-tool.ts`）mutation 後**只呼叫 `onSkillsChanged()`**：①本機 re-project ②跑 subscribers（remote re-mirror + hot-reload，由 `agent/index.ts` 經 `subscribeSkillsChanged` **反向注入**避免 `remote→app-tool→skills-sync` import cycle）③`SKILLS_CHANGED` 通知 renderer。觸發點只負責寫 store + 喊一聲。`onSkillsChanged()` 涵蓋的是**內容變更**（create/update/delete/aux）。**lock/unlock 不是內容變更**（skill bytes 不動）→ 本就不屬於這條 pipeline：`SKILLS_SET_LOCKED` 只呼叫抽出來的 `notifyRendererSkillsChanged()`（即 ③ 那步）重畫鎖頭 badge。lock 在 main 端強制、agent 從不讀,所以無需 re-project / re-sync / reload —— 若硬讓它走完整 `onSkillsChanged()`,反而會在無關的 live agent tab 冒出 `skills#9` 的 "Skills reloaded"。

**Decision D — per-skill lock（防全域污染）**：`update` 雖被 permission gate，但 **bypass/allow-all 會繞過** → lock 是不受權限模式影響的硬性「agent 別碰這顆」。folder 內 `.locked` marker（`isSkillLocked`/`setSkillLocked`；**in-folder → rename 自動帶走**），`app_skill.update` 在 **main 端**檢查 locked 就報錯（remote agent + bypass 都擋得住）。manager UI 永遠能改/解鎖；**agent 無解鎖工具**（同 delete 立場）。`.locked` 是 **main-only 控制檔**：`skills-projection` 的 `listSkillFilesRel` / `projectSkillsLocal` 都把它**排除**(basename `.locked`),所以它不外流到 consumption tree、也不進 `hashSkillsTree` → lock/unlock 讓投影樹與 hash **不變**(不觸發遠端 re-sync)。

**Do not change casually because**：編輯器存檔與備份共用 `parseSkillMeta` 回讀名稱。MCP 寫入前比對 YAML 名稱與原文回讀值。行尾註解、引號包住的 key 或某些 CRLF 排列雖是有效 YAML，既有讀取器可能得到不同名稱。接受這類內容會讓已落盤的 Skill 在編輯器或備份流程失敗。相容的名稱可保留引號值，例如 `name: "demo"`。

**Related**：`skills#1`、`deployment#1`、`agent-providers#1`、`background-tasks#3`、`src/main/agent/app-tool.ts`、`src/main/{skills-sync,skills-store,ipc/skills}.ts`、`src/agent-server/{app-tool-client,app-tool-tools}.ts`、測試 `app-tool.test.ts` / `skills-store.test.ts`。

## skills#3 — Claude `/mcp` `/skills` provider 內部攔截與唯讀卡片  ·  [Decision]

**Decision**：Claude provider 攔截 `/mcp`、`/skills`，讀取 SDK 結構化資料並組 markdown，以 `reply` 回傳。Copilot 走 ACP 原生派發，不使用這套卡片或 cache（見 `agent-providers#13`）。renderer／wire／main 不處理 provider listing 差異，也不為此建立跨 provider 共通 result type（見 `agent-providers#6`）。

**Reason**：Claude 的這兩個指令屬互動式 CLI 功能，不能直接當 SDK slash 派發，否則可能失敗或成為模型 prompt。卡片使用 `Query.mcpServerStatus()` 與 `supportedCommands()`；cache 保留 raw 結果，顯示時才 format。

- **資料來源**：真正持久 session 的 `system/init` 觸發 `refreshLoadedContext()`，使用包含 app skills、使用者 MCP 與 SDK in-process `shelf` bridge 的完整 options。
- **卡片**：`/mcp` 顯示 servers 表與跨 server 的 tools 表，包含 SDK 回報的工具 annotations；`/skills` 從 `supportedCommands()` 排除已知 built-ins。
- **cold-start read-through warm**：slash handler 先等待 `ensureLoadedContext()`。尚未送出訊息的 streaming session 不會發 `system/init`，因此另開字串 prompt `' '` 的拋棄式 probe，帶入完整 plugins／MCP／cwd options，init 後讀清單並 abort。暖機 idempotent 並合併並行請求，真實 session init 後再刷新。
- **錯誤邊界**：probe 未能填入 cache 時，卡片顯示「Could not load …」，不把未初始化當成空清單。SDK listing RPC 的個別錯誤目前會轉為空陣列；這不代表已確認沒有 server／skill，也不保證失敗時仍顯示 `shelf`。
- **list ↔ dispatch 成對**：列出自訂攔截指令時，必須同時實作 dispatch，避免把指令當 prompt 餵給模型。

**Do not change casually because**：只帶 cwd 的 auth probe 會漏掉 app skills 與 `shelf` bridge；冷窗不能只呼叫 `ensureSession()` 而不送訊息來暖機。listing probe 刻意與 auth probe 分離，避免 MCP／skill 載入健康度影響登入判斷。

**Related**：`agent-providers#1`、`agent-providers#6`、`skills#2`、`src/agent-server/providers/claude/{index,helpers}.ts`、測試 `src/agent-server/providers/claude/{loaded-context-warm,mcp-skills-cards}.test.ts`。

## skills#4 — App-skill live hot-reload：skill 改完免重連即生效  ·  [Decision]

**Problem**：plugins/skillDirectories 在持久 session 建立時載入一次（`background-tasks#3`），所以 skill 改完預設要下一個 session 才生效。使用者直覺是「改完最多 reconnect 就該吃到新的」，但**連線跨 project 共用**（真重連得 disconnect 所有 project），且 reconnect 會依 persisted pointer restore 舊 session **把舊 skill 快照接回來、根本沒重掃** → 改完怎樣都看不到新的。

**Decision**：有 live-reload API 的 provider 接成 `ServerBackend.reloadSkills?()`，掛在 `onSkillsChanged()` 下游：skill 改 → 自動 reload 進每個 live session，**免重連、不丟對話歷史**，該 session **下一個 turn** 生效。
- **Claude** `query.reloadPlugins()`（回傳 refreshed `commands`/`mcpServers` → 更新 `/skills` `/mcp` cache）。best-effort：無 live session = no-op，失敗則退回「下次 init 生效」。
- **Copilot（ACP，cutover 後）不實作 `reloadSkills`**：skill 經 `$COPILOT_HOME/skills` **symlink** 投影（`skills#10`），canonical 一改 symlink 即反映、免重投影；但 live session 不主動重掃，**新內容下一個 session 生效**（ACP 無 skill reload RPC；原 native SDK 的 `session.rpc.skills.reload()` 已刪）。
- **觸發鏈**：`onSkillsChanged()` → `subscribeSkillsChanged` → local session 立即 reload；remote session **先 `syncSkillsForConnection` 再 reload**（sync 失敗就不 reload，免重載舊檔）→ `reload_skills` wire → agent-server dispatch 對**所有 backend**（skill 是 app 全域）。

**Do not change casually because**：別把「reconnect 才生效」當解（跨 project 共用 + resume 接回舊快照）；也別為 reload 改走 fresh `createSession`（會丟 CLI 端對話記憶）—— 有 in-place reload API 就用它。Claude 有 slash-index 限制見 `skills#7`。

**Related**：`skills#1`/`skills#2`/`skills#3`、`agent-providers#1`、`src/main/agent/{index,remote,types}.ts`、`src/agent-server/{index}.ts`、`src/agent-server/providers/{types,claude/index,copilot/index}.ts`。

## skills#5 — `skills-store.updateSkill` 是 upsert，對不存在的 name 會「靜默新建」  ·  [Gotcha]

**Symptom**：agent 經 `update_app_skill` 改一個打錯/不存在的 skill name，竟然**成功**並建出新 skill（而非報錯）。

**Root cause**：共用的 store 寫入路徑在來源缺少時可建立目錄。Bridge 的 `app_skill.update` 契約要求已有來源。

**Fix**：`app_skill.update` 先檢查 `getSkill(name)`，缺少來源時指引使用 `create_app_skill`，接著檢查 `isSkillLocked`。Store 在序列化的 mutation 內再次執行兩項檢查，涵蓋等待寫入期間的刪除或鎖定。

## skills#6 — SKILL.md frontmatter 無效 YAML → Copilot 默默跳過該 skill（Claude 卻載得到）  ·  [Gotcha]

**Symptom**：在 SkillsView 存了 skill，**Claude 用得到、Copilot 完全載不到**，且兩邊零錯誤訊息，重啟/重連都救不了。

**Root cause**：frontmatter 某值（最常見是 `description`）**未引號卻含 `: `（冒號+空格）**，是無效 YAML。Copilot CLI 用嚴格 parser → 解析失敗 → 整個 skill 被跳過；Claude loader 寬鬆 → 照載。而 Shelf 的 `parseSkillMeta` 是 regex 寬鬆解析（只抽 name/description），所以這種檔**存得進去、零警告**，延後到 Copilot 端才無聲爆掉。

**Fix**：`updateSkill`（UI 與 agent bridge 寫入的**共用 chokepoint**）寫檔前用 `js-yaml` 嚴格 parse frontmatter（`validateFrontmatterYaml`），不合法回 `{ok:false,error}`。使用者修法：含冒號的值包雙引號（`description: "a: b"`）。**別**用 regex 半套驗證（只擋冒號會給假安全感，其他 YAML 破綻照漏）；**別**把驗證放 renderer（agent bridge 那條會繞過）—— 放共用 `updateSkill` 才兩條路都守得到。

## skills#7 — Claude `reloadPlugins()` 熱重載後，全新 skill 的 `/` slash 仍可能 "Unknown skill"  ·  [Gotcha]

**Symptom**：hot-reload（`skills#4`）後**新增**一個 skill，model 用得到，但直接打 `/<新skill名>` 回 "Unknown skill" 或不進 autocomplete —— 要整個 restart 才正常。

**Root cause**：`query.reloadPlugins()` 重掃磁碟、把新 skill 餵進 **model-facing** 能力集，但**不重建 `/` slash 解析索引**。這是 SDK 行為，不是我們的 bug。

**Fix**：認知差異即可。**改既有 skill 內容不受此限**（名稱已在索引），只有「全新 skill 名稱」會這樣，且 model 仍可主動使用；我們 `/skills` 卡用 `reloadPlugins()` 回傳值自己重組、會即時反映。**別**為此把 reload 改成 fresh session（會丟對話歷史）。（此 gotcha 只涉 claude `reloadPlugins()`；copilot 走 ACP 後不做 in-session skill reload，見 `skills#4`。）

## skills#8 — 多檔 skill：SKILL.md 維持特權，aux 檔走通用 file ops（agent 經 bridge 管理 scripts）  ·  [Decision]

**Background**：skill 資料夾可帶 aux 檔（`scripts/`、`reference.md`）。**消費端本來就 folder-aware**（投影是整棵 `cpSync`、provider 從投影目錄載入）—— 缺的只有 **authoring**：app-tool bridge 原本只把 SKILL.md 當一個字串（`get/create/update`），agent 看不到也管不到 aux 檔。

**Why bridge（不是 worker 直接寫）**：投影到 worker 的是**下游 copy**，每次 `onSkillsChanged()` wipe-and-copy 覆寫。agent 可在 worker bash *讀* 那些檔，但 *改* 會被下次投影蓋掉、永不回流真相源 → 寫入**必須**經 bridge（同 SKILL.md 走 bridge 的理由）。

**Decision**：
- **SKILL.md 維持特權**：identity（frontmatter `name`）、rename、YAML 驗證、lock 都綁它 → 仍由 `update_app_skill` 獨佔，**不可降級成普通檔**。aux 檔走另一組通用 `*_file` ops（`read/write/delete_app_skill_file`），內容當 opaque utf-8。`get_app_skill` 加吐 `files`（aux 路徑清單，排除 SKILL.md/.locked），agent 才知道有 scripts。
- **Full CRUD**（非唯讀）：authoring 含 script 的 skill 要能*建*出 script，唯讀會讓 SKILL.md 引用一個生不出來的檔 → 壞 skill。
- **路徑封閉 = security gate**：store 的 `resolveAuxPath(name, rel)` 是唯一閘 —— resolve 進 `skillDir` 內，blank/絕對/backslash/drive-letter/`..`-escape/保留字（`SKILL.md`/`.locked`）一律 null，「resolve 後仍在 skillDir 內」是權威檢查。
- **無孤兒不變式**：保留 `SKILL.md`（`*_file` 刪不到）+ **不開 whole-skill delete 給 agent**（UI-only）→ **沒有任何 bridge 路徑能拿掉 SKILL.md**，skill 不會變「有 script 沒 SKILL.md」。防呆：`listSkills` 本就跳過無 SKILL.md 的資料夾。
- **Lock 一致（但只對 agent）**：lock = 「agent 整顆別碰」，aux 檔 write/delete 在 **bridge/main 端**也擋（bypass mode 也守得住）；read 仍允許。**manager UI 不受 lock 約束**（lock 只 fence agent，使用者永遠能改，同 SKILL.md/unlock 立場）→ UI 的 aux IPC handler 直接打 store、不檢查 lock。
- **良性中間態不報錯**：寫了一個 SKILL.md 還沒引用的 script（或反之）照投影、引用補上即生效。
- **Manager UI 同樣 full CRUD（與 agent 對齊）**：`SkillsView` editor 多一個 `activeFile` 維度 —— SKILL.md 走 `skills.update`（特權：驗證/rename），aux 檔走 `skills.writeFile`/`deleteFile`（新 IPC `skills:*-file`，寫入照樣 `onSkillsChanged()` 重投影）。Files 清單**沒 aux 檔就隱藏**（簡單 skill 視覺零變）；Preview 只對 SKILL.md/`*.md`，script 純文字編輯。

**Out of scope**：binary 檔（bridge 與 UI 都是字串/utf-8 模型，text-only）；rich code 編輯（syntax highlight/LSP，UI 維持純 textarea）；chmod/exec bit/runtime deps（使用者環境問題，寫檔 0644）。

Skills 編輯器的檔案清單以面板高度比例和固定上限約束，短清單隨內容高度顯示。長清單可獨立捲動，讓正文在窄而矮的面板中仍有空間。Skills 的 textarea 隨正文區縮放並自行捲動，Markdown Preview 由正文區捲動。

**Do not change casually because**：別把 SKILL.md 併進通用 file ops（會丟掉 identity/rename/YAML/lock 語意）；別把保留字檢查從 `resolveAuxPath` 搬走（無孤兒不變式靠它 + no-agent-delete 兩者共同成立）。

**Related**：`skills#2`（bridge + 統一 mutation pipeline）、`skills#4`（hot-reload，aux 寫入同樣 `onSkillsChanged()`）、`contracts/app-tool-bridge`、`src/main/{skills-store,agent/app-tool,ipc/skills}.ts`、`src/renderer/components/SkillsView.tsx`、`src/agent-server/{app-tool-tools,providers/claude/index,providers/copilot/index}.ts`、e2e `skills.spec.ts`。

## skills#9 — App-skill reload 在 agent view 顯示回饋（不再靜默）  ·  [Decision]

**Problem**：`skills#4` 的 hot-reload 是 **fire-and-forget**——`reloadSkills()` 回 `void`、成功只進 agent-server stderr，**什麼都不回 renderer**。使用者改完 skill，reload 默默發生,無從得知「我的編輯到底有沒有進到正在跑的 agent」。

**Decision**：reload 完由 **provider 在 agent view 顯示一條線**（成功 system 分隔線 `Skills reloaded`、失敗既有 error 樣式），責任切分清楚：
- `SKILLS_CHANGED` IPC = **sidebar 的事**（刷新 Skills 面板 list），與此無關。
- agent-view 回饋 = **agent-server 的事**：`reloadSkills()` 改回傳 `{reloaded, ok, error?}`；`reload_skills` handler 依結果**用 base send** emit `skills_reloaded`（session-scoped、executionId-less），main 合成 system/error `AGENT_MESSAGE` 到該 tab。
- **per live session**：skill 是 app 全域,一次編輯 reload N 個 live session,每個在自己的 tab 各顯示一條;沒 live session(`reloaded:false`)不顯示。
- 失敗走 **fail-loud**(error 線),正好落在 reload 完那個時間點。

**Do not change casually because**：別把回饋掛回 `SKILLS_CHANGED`(那是 sidebar，不分 tab、不知 reload 結果);emit 必須走 base send 而非 execution-scoped send（reload 不屬於任何 execution；見 `architecture/agent-execution` 的 session-scoped 投遞）。wire 規格見 `contracts/agent-routing` 的 `skills_reloaded`。

**Related**：`skills#4`(hot-reload)、`contracts/agent-routing`(`skills_reloaded` wire)、`architecture/agent-execution`(executionId-scoping / session-scoped 投遞)、`src/agent-server/{index,providers/{claude,copilot}/index}.ts`、`src/main/agent/{execution-dispatcher,remote,index}.ts`、e2e `app-tool.spec.ts`。

## skills#10 — Skill 投影權責:provider 宣告 target,agent-server 執行投影;ACP 逼 skill 走 config-home  ·  [Decision]

**Background**：`skills#1` 的原始模型是「投影到 canonical `~/.shelf/apps/<appId>/skills`,各 provider 各自指」—— 但 provider 各自在 backend 內做 fs 投影,違反「provider = 純 SDK/CLI adapter」(`agent-providers#16`),且同一個 appId target 被 N 個 provider instance 各投一次、有 race。且 **copilot 走 ACP 後,原本的 per-session `skillDirectories` 欄位消失**(ACP `NewSessionRequest` 只有 `{cwd, additionalDirectories, mcpServers, _meta}`,無 skill 欄位;`--add-dir` 對 skill 也是死的,copilot #3173)。

**Decision — provider 宣告「投到哪」,agent-server 執行「怎麼投」**：
- provider 只 export `skillTarget(appId) → <path>`(「我的 CLI 掃哪」,純 SDK/CLI 知識);**不碰 fs**。不需投影的 provider（claude `plugins`、native SDK 走 `skillDirectories` 直接指 canonical)回 undefined。
- **agent-server（`exec.ts`)執行投影**:session 用前（caps/send）與 `reload_skills` 時,讀各 backend 的 `skillTarget`,呼叫共用 `projectAppSkills(appId, target)`（`providers/shared.ts`)—— 泛用、**冪等 + 原子**（symlink 到暫存名再 `rename`）。source 固定 = canonical `…/skills/skills`。
- **各 provider 的 target（掃描機制 per-provider,不統一)**:
  - **copilot（ACP）→ config-home**:`$COPILOT_HOME/skills`（ACP 沒 per-session skill 欄位 → 只能靠 config-home 自動掃。這是 ACP 的退化,見 `agent-providers#13` 反例 b)。
  - **codex（app-server）→ isolated HOME skill root**:`~/.shelf/apps/<appId>/codex-home/.agents/skills`，由 app-server thread 使用同一個 isolated HOME 掃描。
  - **claude → 無投影**:`options.plugins` 直接指 canonical。

**Reason**：`agent-providers#16`（provider 不碰 fs)+ 中央投影 = 冪等/原子讓 N 個 instance 併發只成一次、無 race;symlink 讓 skill **更新**免重投影（canonical 一改,symlink 自動反映;只有 copy 模式才需重投）。skill 掃描機制天生 per-provider（SDK 欄位 / config-home / additionalDirectory 各不同),所以「投到哪」留 provider、「怎麼投」收中央。

**Do not change casually because**：別把 fs 投影搬回 provider backend（違反 `agent-providers#16` + 重造 race);別假設「copilot 用 `skillDirectories`」（那是已刪 SDK backend 的機制,ACP 走 `$COPILOT_HOME/skills`);Codex 的 skill root 跟 app-server isolated HOME 必須一致。

**Related**：`skills#1`、`agent-providers#13`、`agent-providers#15`、`agent-providers#16`、`src/agent-server/providers/shared.ts`、`src/agent-server/providers/copilot/index.ts`、`src/agent-server/providers/codex/index.ts`、`src/agent-server/exec.ts`。

## skills#11 — 可停用（optional）skill：`.disabled` marker 是 mount 開關，鏡像 `.locked` 但語意相反  ·  [Decision]

**Problem**：app-level skill **永遠掛載**進每個 live session 的 projected tree,每個 skill 的 `name + description` 每回合都佔 model context（progressive disclosure 先載 description）。有些 skill（init-time 的 authoring skill 等)只偶爾用,長駐純浪費 context。

**Decision — per-skill `.disabled` marker（present=停用、absence=啟用=預設 → 零 migration）**：folder 內 marker（同 `.locked`:rename 自動帶走、loader 忽略 stray dotfile;`RESERVED_AUX_FILES` 擋 agent aux-op)。停用 = 該 skill **整個資料夾**從 projected/synced tree 移除 → provider 掃不到 → description 離開 context;重啟用重投影 + hot-reload 回來。`skills-store` 出 `isSkillDisabled`/`setSkillDisabled` trio + `SkillMeta.disabled`。

**與 `.locked` 的關鍵反轉(別搞錯)**：`.locked`（`skills#2`D / `skills#8`）刻意 **hash-invariant**——marker 排除出 projection、lock 在 main 端強制 agent 從不讀,所以 lock/unlock 只跑 `notifyRendererSkillsChanged()`（重畫 badge)。`.disabled` **相反**:移除整個資料夾 **必須改 tree hash** 且 **必須跑完整 `onSkillsChanged()`**（`skills#2` Decision C 那條 pipeline:re-project + remote re-mirror hash-gated + hot-reload live session)——否則 panel 看似有效但 skill 仍留 context。`ipc/skills.ts` 的 `SKILLS_SET_DISABLED` handler 因此呼叫 `onSkillsChanged()`（對比 `SKILLS_SET_LOCKED` 的 badge-only)。lock 與 disabled 是**兩條獨立 axis**（兩個獨立 marker,可 locked+enabled / disabled+unlocked 任意組合)。

**投影 filter 兩個 touch-point（機制不同、彼此不覆蓋)**:`skills-projection.ts` 的 `listSkillFilesRel`（remote wipe-then-replace + `hashSkillsTree` 的單一槓桿:排除 disabled subtree → remote 掉它 + hash 變 → `.synced` gate re-sync)與 `projectSkillsLocal` 的 `fs.cpSync({filter})`（自己一套 copy,filter 回 false 給 disabled skill dir → cpSync 不遞迴進去,整棵跳過)。disabled-dir set 用 inline `.disabled` 存在檢查算,**不 import skills-store**（保持 projection 自足)。`.disabled` marker byte 本身跟 `.locked` 一樣永不進任何 projected tree。持久化靠 `ensureScaffold()` 從不 re-seed skill folder → marker 自然跨重啟存活。

**Decision — UI-only,無 agent tool**：同 lock/unlock 與整 skill delete（`skills#2`D、`skills#8`)—— enable/disable 是使用者的 mount 決定,**無 `app_tool` bridge op**,agent 不切自己的掛載。disabled 是 **mount** 概念非 **existence**:agent bridge 仍 source-level（`list/get/update_app_skill` 對 disabled skill 照常運作,編輯無害、下次 enable 撿到新 bytes);`list_app_skills` 可選擇性 surface `disabled` flag。scope:per-project / per-conversation 明確 OUT（projection tree 以 appId(device) 為 key,per-session 掛載要大改架構)。

**Do not change casually because**：別把 `SKILLS_SET_DISABLED` 降級成 badge-only（會讓 live agent 不掉 skill);別只改一個 projection touch-point（local 與 remote 各一套 copy 機制);別為了 per-project scope 而拆 per-session projection root（破壞 app-global invariant)。

**Related**：`skills#2`（lock marker pattern)、`skills#8`（`.locked` reserved-aux + UI-only stance)、`skills#2` Decision C（`onSkillsChanged` pipeline)、`architecture/skills-projection`（disable 進 fan-out、lock 不進)、`contracts/ipc-channels`（`skills:set-disabled`)、`src/main/{skills-store,skills-projection,ipc/skills}.ts`、`src/renderer/components/SkillsView.tsx`、e2e `skills.spec.ts`。


## skills#12 — Command registration stays source-owned and separate from skill instructions · [Decision]

**Decision**：command 基礎層以 per-skill `.shelf-command.json` 保存 alias／description／registration ID，不改寫 SKILL.md。主來源內讀寫、既有 skill mutations 與 Backup／Import 的 live 部分共用序列化邊界；bridge 保留 agent 授權責任，並在實際寫入前於該邊界內重查存在性／lock，避免排隊期間的 UI lock 被舊檢查繞過。直接使用者 update 仍保留既有 upsert 契約。

**Reason**：folder rename／delete 自然攜帶設定，whole-item Backup／Import 可維持完整資料；中央 registry 會多一份跨 rename／delete 對帳。metadata 與 temp 排除 aux／Files／兩條投影路徑及 consumption hash，避免 agent 改使用者入口、把控制設定送給 provider，或因 alias 修改觸發 reload。portable sidecar 需獨立 schema 驗證，不能當成「不備份且保留 destination」的 local marker；Import 在 swap 前驗最終 alias／ID 唯一性，metadata-only Import 只刷新 renderer。

**Boundary**：命令設定已有 schema、source service、pure parser／lookup、資料邊界與相容 IPC；Agent menu／queue binding 已接線；Codex 與 Claude 有原生 adapter；Copilot 以 native source catalog 與新 session snapshot 驗證純文字 invocation，帶附件的命令明確拒絕（skills#18）。lookup match 不等於已執行，也不取消 native feasibility 的驗證需求。讀取／解析失敗明確回傳 error並記錄 context，不當作未登記。

**Related**：`contracts/skill-commands`、`architecture/skills-projection`、`src/shared/skill-commands.ts`、`src/main/{skill-commands,skills-mutation,skills-store}.ts`。

## skills#13 — User editor Save coordinates content and registration · [Decision]

The user editor sends content changes and leaves legacy metadata in place. Compatibility IPC callers may submit a command draft, which is validated before writes. The coordinator serializes content and rename before any requested metadata write, then reads back each step. A rename can succeed before content or metadata fails; return the observed folder name and individual saved flags so the editor retries only unfinished work. An uncertain readback/IPC acknowledgement requires reopening for reconciliation. A multi-file journal was not chosen: the current contract exposes partial persistence and does not promise crash atomicity. Agent upsert remains separate; the user coordinator requires existing files to avoid resurrecting stale deleted editors. Metadata-only Save refreshes the renderer without provider reload.

## skills#14 — Explicit commands bind before queueing and authorize after dequeue · [Decision]

**Decision**: Main resolves every Caller through the same command registry and binds a concrete skill/registration/content identity; the server queue requests authorization from that owner immediately before native dispatch. The control reply is routed outside the queue, by execution and current process epoch. Stop invalidates pending and not-yet-started validation.

**Reason**: Re-resolving aliases after queue delay could execute a different skill. Hash equality alone also misses a managed edit followed by byte restoration or a whole-item replacement, so managed revisions and directory identity participate. Alias/description changes preserve prior bindings; content/mount/identity changes invalidate them. An independent control lane avoids a turn waiting for its own queued validation reply.

**Boundary**: Native control names win collisions. Copilot merges an advertised duplicate only when the loaded catalog verifies the same Shelf skill. Stale selected entries fail explicitly. Codex verifies enabled canonical native source and target projection before skill-item dispatch. Claude verifies a refreshed live plugin namespace/path and command index before native slash dispatch, retains images, and rejects qualified-name shadows. Copilot dispatches text-only commands after native source and loaded-payload verification; command attachments fail inside the provider (skills#18). No provider silently forwards an unverified alias or copies instructions into the prompt.

**Related**: `contracts/skill-commands`, `contracts/agent-routing`, `src/main/agent/skill-invocations.ts`, `src/agent-server/skill-invocation-client.ts`.


## skills#15 — Native command completion does not prove image skill dispatch · [Gotcha]

Copilot CLI 1.0.103 ACP expands text-only skill slash prompts into native skill context, but multipart text/image prompts can retain the literal slash while passing the image to model input. This occurs in existing and fresh sessions with either block order. An `end_turn` result therefore does not prove the requested skill was invoked; verify current-turn native source expansion for the supported input shape; command attachments must fail explicitly (skills#18). Same-name project skills also take precedence over personal skills, so alias text alone cannot guarantee the Shelf target. Do not copy skill instructions or discard attachments to bypass these requirements.

Claude CLI 2.1.159 with SDK 0.3.159 can dispatch namespaced plugin skills with images, reload existing content, and dispatch a newly added name after `reloadPlugins()` in a live query. A reload command list alone is still weaker evidence than the exact current-turn source expansion. These are native preprocessing observations using synthetic inference, not real model service or Shelf adapter acceptance.


## skills#16 — Claude app commands verify the live namespace before enqueueing SDK input · [Decision]

Claude app invocation reloads the actual streaming query, verifies the sole Shelf plugin namespace resolves to the expected canonical app root, checks the manifest and live command index, and rechecks the target skill digest before pushing SDK input. A project command named with the full plugin namespace takes precedence over the plugin, so that qualified-name collision is rejected before inference. Commands use the native namespace plus bound args, retaining image blocks; skill instructions are never copied into a prompt. Cancellation during reload or attachment preparation invalidates the pending invocation. Ordinary turns retain their existing foreground registration timing so concurrent model selection cannot be overwritten by an older response.


## skills#17 — Codex plugin discovery can qualify the native skill name · [Gotcha]

Codex discovers Shelf's projected plugin manifest and may advertise `shelf-skills:<name>` even though source identity and folder use the leaf name. Native invocation accepts either expected catalog name only when enabled and its canonical path exactly matches the bound app target. Use the matched native name consistently in the text reference and native skill item. Requiring the leaf name alone rejects a valid app projection; trusting a matching name without the exact path can select a project shadow. Source mismatch diagnostics log candidate names/paths/enabled state and loader errors without skill instruction bodies.


## skills#18 — Copilot limits command input rather than disabling the provider · [Decision]

Copilot supports text-only app skill commands, including empty arguments. Native `skill list --json` under the live session cwd and config-home supplies source precedence; canonical target and enabled state must match the bound app skill. A same-name project skill is rejected rather than invoked as the app skill. Native discovery reports skill directories, so validation resolves their SKILL.md files before comparing canonical paths.

ACP has no skill reload or loaded-payload RPC. Shelf captures app payload snapshots around new session creation and verifies the invocation against that unchanged snapshot plus current discovery. Changed content and resumed sessions without a verified snapshot reject the affected command and request a new conversation; ordinary chat stays usable. A disk listing alone cannot prove what an older session loaded. Shelf does not reset conversations to hide this restriction.

ACP multipart slash prompts can pass images while failing to expand the skill, so attachment-bearing app and advertised native commands fail with `unsupported_attachments` before prompt dispatch. Do not disable all Copilot commands, drop attachments, or copy skill instructions as a workaround. Ordinary image chat retains its existing path, and stop invalidates pending source checks. This policy is provider-local; renderer remains provider-neutral.


## skills#19 — Canonical skill names and legacy aliases share native dispatch · [Decision]

The runtime derives an entry from the source directory name. A persisted alias keeps its original target when it occupies another skill's derived name. This preserves existing scripts and avoids changing targets during upgrade. The editor omits metadata writes, so existing aliases survive edits, renames, and Backup/Import. In-memory derivation requires no migration and automatically reflects source changes. The provider capability controls menu exposure. Copilot combines a positively identified native duplicate with the ready canonical Shelf entry and still checks current source and payload before dispatch. See [skill command contracts](../contracts/skill-commands.md).

## skills#20 — GitHub import publishes a verified directory once · [Decision]

**Decision**: Main resolves an unauthenticated public GitHub link to a commit and validates the selected tree and its root `SKILL.md`. Confirmation downloads from the same commit and checks Git blob hashes. It stages the directory outside the plugin tree and publishes it under the Skills mutation lock, with a collision check before the rename.

**Reason**: A remote branch can advance after preview. A complete verified snapshot keeps the local copy consistent with the confirmation and keeps partial downloads out of projection and Backup. An existing local skill retains its content even when two imports race.

**Boundary**: The import admits regular files and directories with portable paths. Links, submodules, incomplete trees, conflicting paths and Shelf control paths fail the import. Each directory is limited to 256 entries and 20 MiB. Imported source content enters the usual projection and starts enabled. Shelf does not retain upstream revision tracking.

## skills#21 — App skill 投影的檔案權限  ·  [Decision]

**Decision**：本機與 POSIX 遠端都在發布投影時移除檔案與目錄的寫入權限。目錄保留讀取、搜尋所需權限。投影保留本機 owner 可執行的腳本在目標帳號下直接執行的能力。Claude、Codex、Copilot 與 Antigravity 經 plugin 或 discovery 路徑讀取同一棵樹。App-level MCP 的寫入仍由正式來源的 lock 與工具授權控制。

**Reason**：檔案唯讀能擋住直接改寫。暫存檔加 rename 取決於目的目錄的寫入權限，須一併保護目錄。macOS 要求被 rename 的目錄可寫，因此 Shelf 先保護內容，再搬移根目錄，最後移除根目錄寫入權限。發布時暫時恢復實體根目錄的 owner 寫入權限，將現用投影搬到 `skills.previous`。新版根目錄完成保護後才移除前版。發布失敗會先移除未完成的新版，再搬回並保護前版根目錄。Lease 清理會移除現用、暫存與前版目錄。投影略過來源連結，清理略過連結所指向的內容。

**Boundary**：POSIX 主機須由檔案系統落實 mode bits。同 UID 擁有者仍可主動 chmod，也可經可寫的上層目錄更動整個掛載路徑。root 或被授權略過檔案權限的程序可繞過。原生 Windows 使用檔案唯讀屬性，目錄仍可寫，檔案替換取決於 Windows API 與 ACL。這些權限用於避免一般檔案操作誤寫。對 app skill 的授權仍在正式來源。

**Related**：`architecture/skills-projection`、`contracts/persistence-formats`、`src/shared/skill-projection-fs.ts`、`src/agent-server/cleanup.ts`。

## skills#22 — Codex 與 Claude 的 On-demand 說明預設值  ·  [Decision]

**Decision**　Shelf 維持 provider 原生技能清單與按需載入。Codex 在建立或恢復 thread 前讀取該工作目錄的原生有效設定。只有未設定 `features.omit_skill_descriptions` 時才以 thread 設定補上 `false`，且保留同層其他功能旗標。Claude 在送出 prompt 前讀取 SDK 有效設定及來源，未指定時才以 session flag 補上 `skillListingBudgetFraction=0.025`。既有 SDK 設定來源照常載入。若 Claude 在對話中由原生設定來源讀到明確值，先移除 Shelf 的 flag 再派送 prompt。

**Reason**　完整說明讓模型可判斷何時選用技能。兩家原生覆寫介面均具有較高優先序，因此必須先由 provider 解譯使用者設定。讀取失敗時保留原生值。若已套用 Claude 預設且 SDK 拒絕移除，該輪會回報失敗。

**Boundary**　預算是清單容量，並無固定的技能份數門檻。Claude 還受模型上下文大小、`SLASH_COMMAND_TOOL_CHAR_BUDGET`、單項長度與其他外掛影響。即使 Claude 的有效設定已更新，後續請求仍可能帶有該對話已送出的說明。需用新對話驗證較低的預算。Codex 仍依原生可見性與清單處理規則產生請求。清單完整度、正文載入、明確指令派送與模型自動選用各自需要證據。回檢方式見 [Provider SDK 升級驗收](../verification.md#provider-sdk-升級驗收與後續驗證)。
