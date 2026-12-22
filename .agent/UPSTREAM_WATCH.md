---
type: reference
title: Upstream Watch
---

# Upstream Watch

> 這裡放**「必要追」的上游 issue** —— 我們目前把某個能力留在**退化 / workaround 狀態、要等上游修好才能回復或簡化**的外部問題。
> **每次 release 回檢一次**（綁進 `RELEASE_FLOW.md`）:逐條確認上游是否已修;修了就執行該條的「WHEN FIXED」並更新/移除該條。
> 目的是**消除搜尋成本**——不用 release 時跨各 `context/` topic 去翻「哪些上游要回檢」。

## 什麼該放 / 不該放

- ✅ **放**:上游 bug/限制**此刻正壓著我們一個能力、或迫使一個 workaround**,且「上游修了 → 我們會改 code / 回復能力 / 移除 workaround」。
- ❌ **不放**:
  - 上游限制逼我們**轉去一個刻意的替代方案、修了也不會 revert**。
    (例:`--add-dir` 對 skill 死掉 → 我們改走 config-home,並**同步把 auth 定位調成 device-scoped**;config-home 已成為 feature,就算 `--add-dir` 修了也不回頭 → **不追**。)
  - 已關閉且沒有後續整合工作的 issue，或以 not planned / won't-fix 結案的 issue；仍存在的限制與 workaround 留在 context。
  - 純解釋「為什麼這樣設計」的 —— 那是 `context/<topic>.md` 的 gotcha,不是 watch-item。
- **單一真相**:「為什麼」的完整脈絡寫在對應的 `context/<topic>.md`;這個檔只放**連結 + 影響 + 現行決策 + 「修了要做什麼」**,不複製 rationale。
- 上游已修復並關閉，但仍待正式版、套件升級或 Shelf 驗證的項目繼續保留；完成整合與驗證後才移除。

## 回查紀錄

文件更新：**2026-12-22**（Asia/Taipei）。逐項記錄兩種日期：**上游回查**是 issue／release／registry 的查閱日期；**本地驗證**是指定版本與環境的執行日期。只更新文件不推進這兩種日期；未重跑的項目明示未重跑。Issue 關閉、修復發布、Shelf 採用與整合驗收是不同階段。

### 2026-12-22 發版回檢

以本機 `73e823e4` 為升級前基準，當時與 v3.2.0 的 lockfile 僅有專案版號差異。本次只升級 Electron。先前的實機證據保留原日期，本輪未使用已登入的 provider 帳戶重測。

- **Antigravity**　Shelf 固定 1.5.30，[上游正式版](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.1) 已到 1.6.1。#1530 已有修正，詳見下方。#888、#1472、#1793、#1968、#2060、#1781、#1897 仍開啟。1.5.30 的權限修正仍需在 Shelf 驗收。未找到能單獨涵蓋兩條管理指令、建立 session 前查詢模型、或指定 Skill 來源的精確 tracker。
- **Copilot**　Shelf 使用 CLI 1.0.114、SDK 2.0.1。已查到 [CLI 1.0.129](https://github.com/github/copilot-cli/releases/tag/v1.0.129) 和 SDK 2.0.16。#4363 仍開啟，#4233、#3889、#4743、#4555 已關閉。尚未取得足夠的 Shelf 驗證來解除 stdio 與完成判定的限制。未找到精確對應 ACP `/mcp show` 工具清單或 macOS 原生模組載入問題的 tracker。
- **Codex**　Shelf 使用 0.177.4。#38638、#58883、#16028、#32188 仍開啟。[0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0) 提到暫時性 HTTP 啟動失敗後恢復 MCP 工具，未能確認清單顯示、首次 WS retry 通知或背景程序歸屬問題已解決。未找到同時涵蓋背景轉換通知與終止原因的精確 tracker。
- **xterm 與打包**　#5759 已合併，npm 的 `@xterm/xterm` stable 和 Shelf 均為 6.0.0，未重測 Windows IME。electron-builder 的 npm latest 仍為 26.18.0，v26 的 26.18.1 早於 #10606 合併，維持預建唯一 draft 的流程。未觸發發布。
- **Electron**　依[官方三個穩定主版本政策](https://www.electronjs.org/docs/latest/tutorial/electron-timelines)與[發行清單](https://releases.electronjs.org/releases.json)，43、44、45 受支援。[44.13.0 到 44.13.3](https://github.com/electron/electron/compare/v44.13.0...v44.13.3) 有 FFmpeg、Chromium、V8 回補。Shelf 已從 44.13.0 升到 44.13.3。建置輸入與驗證結果見下方 node-gyp 追蹤。

2026-11-25 的 Copilot 實測使用 macOS 14.1.1 arm64、CLI 1.0.114、既有 packaged app 的登入環境與獨立測試 session；不是透過 Shelf UI 執行。既有 Shelf mock unit 105 項與 fake-provider completion E2E 2 項通過，只證明現有保護；不證明移除保護後仍正確。結果摘要保留於各條，原始本機紀錄位於 `/tmp/shelf-upstream-probe-20261125/`，屬暫存佐證，其他機器或清理後須按各條情境重測。

## Entry 格式
`- [<repo> #<n>](<url>) — <一行影響>. STANCE: <現行決策>. WHEN FIXED: <上游修了要做的事>. [→ context/<topic>#N]`

每條另附上游回查日期、本地驗證日期／版本、狀態與尚缺證據；下一步與移除條件放在 WHEN FIXED／WHEN VERIFIED。

若能力 blocker 尚無精確對應的公開 issue / PR，不可拿相鄰議題冒充。暫用 official
release/source link，附 `TRACKER: no exact public tracker`；每次回檢先搜尋是否出現
正式 issue / PR，有就把 release/source link 換成 tracker，再照上面格式追。

## 提報者追蹤例外

依原提報者 PlosinBen 的要求，透過 Copilot CLI #4363 追蹤 #4233 尚未完成的 session 用量需求。Shelf 現有功能不受阻擋。

## Watching

- [Antigravity 官方 ACP 文件](https://antigravity.google/docs/ide/extensions/acp/) — Shelf 的 Antigravity Agent View 缺少終端提供的 `/skills`、`/mcp` 管理指令。TRACKER: no exact public tracker（兩條指令）。2026-11-29 上游回查：[ACP 指令覆蓋需求 #888](https://github.com/google-antigravity/antigravity-cli/issues/888) 仍 open，提報者在 Emacs 觀察到相同的清單落差，舉例為 `/btw`；[自訂 agent 的 /compact 回歸 #1472](https://github.com/google-antigravity/antigravity-cli/issues/1472) 提供舊版 ACP 指令缺項後收到聊天回覆的對照紀錄。
  - **本地觀察 2026-11-29**：使用者在已登入的 Shelf Agent View 確認兩者均未列於選單，手動送出 `/skills` 得到模型文字回覆。`/mcp` 僅確認選單缺項；尚缺該次 session 的原始命令公告。Skill 載入與 MCP 工具呼叫按各自的整合測試驗收。
  - **回檢與移除條件**：每次 release 查上游是否新增對應指令或精確 tracker。用 Shelf 固定的 `agy` 在已登入 session 比對 `available_commands_update` 與選單；若已公告但選單缺項，轉查 Shelf 顯示路徑。逐條驗證呼叫後可取得實際 skill／server 清單，再移除對應指令的追蹤。

- [google-antigravity/antigravity-cli #1793](https://github.com/google-antigravity/antigravity-cli/issues/1793) / [#1968](https://github.com/google-antigravity/antigravity-cli/issues/1968) — ACP `usage_update` 用於對話 context。STANCE: Shelf 以 pinned `agy -p /usage` 暫時提供 Gemini 五小時／每週剩餘比例與重設倒數。WHEN AVAILABLE: 以已登入的 pinned `agy acp` 確認同帳號、同模型群組的額度窗口，和終端 `/usage` 對照剩餘比例與重設時間。評估改用原生 ACP，並在狀態列與跨 View 驗收後移除追蹤。[→ context/agent-providers#61](context/agent-providers.md#agent-providers61)
  - **上游回查 2026-12-01**：`#1793`（`agy acp: expose plan quota and AI credits over ACP`）與 `#1968`（`Expose five-hour and weekly quota windows over ACP`）皆為 open，可作精確公開追蹤票；另參考 [Google AI Developers Forum #206161](https://discuss.ai.google.dev/t/acp-clients-cant-show-remaining-quota-without-breaking-the-terms/206161)、舊 IDE server 票 [#1045](https://github.com/google-antigravity/antigravity-cli/issues/1045) 與 [Google CLI 額度文件](https://antigravity.google/docs/cli/commands/usage)。
  - **本地證據 2026-11-29**：已核對 Shelf 的 ACP translator；本輪未在已登入的 1.5.20 session 重測 quota。狀態：等待可供 ACP client 使用的官方介面。

- [google-antigravity/antigravity-cli #1530](https://github.com/google-antigravity/antigravity-cli/issues/1530) — ACP 注入大型 MCP 工具集的預算限制。舊版強制預載全部工具，超過 20k token 時可能捨棄工具。Shelf 保留完整 schema。[→ context/agent-providers#61](context/agent-providers.md#agent-providers61)
  - **上游回查 2026-12-22**　#1530 已於 12 月 21 日 UTC 結案，#1531 為 duplicate。[agy 1.5.26](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.26) 起預設透過 `call_mcp_tool` 延遲載入。Shelf 已固定 1.5.30。待已登入的 ACP session 以多組超過原預算的自訂 server 驗證工具都能找到並呼叫，再移除追蹤。

- [google-antigravity/antigravity-cli #2060](https://github.com/google-antigravity/antigravity-cli/issues/2060) — ACP session resume 不保留先前選定的 model 與 reasoning effort。STANCE: Shelf 在 resume／load 後透過 `reconcilePreferences` 自行重套並驗證已保存的 model／effort／mode 偏好。WHEN FIXED: 升級含修復的 pinned `agy`，驗證 resume 回傳正確的已選 model／effort 後，評估簡化重套路徑（保留確認檢查）並移除此條。[→ context/agent-providers#61](context/agent-providers.md#agent-providers61)
  - **上游回查 2026-12-01**：`#2060` 仍 open。本地驗證：目前由 ACP fixture 驗證重套邏輯，未於本輪重跑實機 resume。狀態：等待上游於 resume 保留偏好。

- [Antigravity 官方 ACP 文件](https://antigravity.google/docs/ide/extensions/acp/#models-and-thinking-level) — ACP 缺少不建立 session 即可查詢已登入帳號可用 model 與 effort 清單的介面，導致 Worktree Create 等建立前設定畫面無法直接預查選項。TRACKER: no exact public tracker（2026-12-01 檢索 `google-antigravity/antigravity-cli` 未見精確對應 issue）。STANCE: Worktree Create 讀取已認證 session 留下的 model 與 model-specific effort 快取；無適用快取時顯示 unavailable，在實際 child session 確認偏好。WHEN AVAILABLE: 若上游提供 session-less discovery（如 `initialize` 或獨立 RPC），改接官方介面並於 Worktree Create 驗收後移除。[→ context/agent-providers#61](context/agent-providers.md#agent-providers61)
  - **上游回查 2026-12-01**：未找到精確 tracker（`#1723` 僅針對 `authenticate` 冷啟動效能，非預查介面）。本地驗證：已核對 Shelf `src/main/agent/index.ts` 與 `src/agent-server/providers/antigravity/index.ts`。狀態：等待官方 session-less 查詢介面。

- [Antigravity CLI 權限](https://antigravity.google/docs/cli-permissions) — agy 1.5.21 的 ACP Auto mode 仍要求核准注入式 HTTP MCP。Shelf 的 View 在原生 Auto 模式及有效 turn 中選擇單次核准，完整語意見 [agent-providers#65](context/agent-providers.md#agent-providers65)。[→ context/agent-providers#63](context/agent-providers.md#agent-providers63)
  - **本地驗證 2026-12-03**：在 macOS ARM64 的 agy 1.5.21，以隔離 profile 與 `--settings` 套用 `permissions.allow: ["mcp(*)"]`。Shelf progress、final、查詢與獨立 MCP 仍要求核准。
  - ACP 已設定 MCP allow 規則仍跳提示，主要追蹤 [#1781](https://github.com/google-antigravity/antigravity-cli/issues/1781)。核准提示只提供單次選項，以及新增 session、project、global 授權的進展，另見 [#1897](https://github.com/google-antigravity/antigravity-cli/issues/1897)。
  - [agy 1.5.30 發行說明](https://antigravity.google/docs/changelog/) 宣稱修正 ACP 忽略 `settings.json` 中 `permissions` 規則的問題。Shelf 在新版固定 runtime 上的已登入驗證仍待完成。
  - 任一 issue 有修復或行為更新，或 Shelf 更新固定版 agy 時，重測自動建立的 worker：驗證原生 MCP-only 規則的適用範圍、真實 parent 的 progress／final、獨立 MCP、非 Auto 的詢問和 Shelf main 工具閘門。根據結果評估是否可移除這條上游追蹤。

- [ACP Slash Commands](https://agentclientprotocol.com/protocol/v1/slash-commands) — ACP 缺少顯式指定來源（source-bound）的 skill 呼叫參數，且 `available_commands_update` 未提供 skill 來源路徑。Antigravity 的原生搜尋可能讓同名 workspace／global skill 覆蓋 Shelf 投影的 App Skill。TRACKER: no exact public tracker（2026-12-01 檢索 `google-antigravity/antigravity-cli` 未見精確對應 issue）。STANCE: Shelf 透過 Gemini profile discovery manifest 提供 enabled App Skills 供原生命令呼叫。App Skill 選單的來源綁定維持停用。WHEN AVAILABLE: 評估上游能否以顯式來源呼叫或可驗證的 session 來源資訊，保證呼叫選到註冊的 App Skill。[→ context/agent-providers#61](context/agent-providers.md#agent-providers61)
  - **上游回查 2026-12-01**：未找到精確 tracker。本地驗證：已核對 `src/agent-server/providers/antigravity/runtime.ts` 與 `index.ts`。狀態：等待上游提供 skill 來源識別／呼叫契約。

- [xtermjs/xterm.js #5734](https://github.com/xtermjs/xterm.js/issues/5734) / [修復 PR #5759](https://github.com/xtermjs/xterm.js/pull/5759) — Windows 中文 IME 候選框在 terminal 顯示 placeholder/hint 時可能定位到提示文字尾端。上游已合併修復，issue milestone 為 7.0.0；Shelf 使用 `@xterm/xterm` 6.0.0，沒有自家 workaround。STANCE: 等包含修復的 stable 版本，不將 milestone 或 beta 視為已交付。WHEN RELEASED: 核對正式版包含修復、評估相容性並升級，在 Windows 中文 IME 與 placeholder/hint 情境驗證定位，再移除此條。
  - **回查／驗證**：上游回查：2026-11-24；修復已合併、milestone 7.0.0，npm stable 仍為 6.0.0。本地驗證：本輪未測 Windows IME。狀態：等待含修復的正式版。
- [Copilot CLI releases](https://github.com/github/copilot-cli/releases) — ACP 的 `/mcp show <server>` 只顯示 server 總覽，使用者無法從該指令查看工具名稱。TRACKER: no exact public tracker。STANCE: 接受顯示限制。WHEN FIXED: 升級 bundled CLI，以提供已知工具的 MCP server 驗證 ACP 回覆能列出該工具名稱，再移除此條。[→ context/agent-providers#60](context/agent-providers.md#agent-providers60)
  - **回查／驗證**：上游回查：2026-11-24，未找到精確 ACP tracker。本地驗證：2026-11-25／1.0.114，已知測試工具可實際呼叫，但 `/mcp show` 仍只回 server 總覽。狀態：顯示限制仍重現。
- [electron/rebuild #1339](https://github.com/electron/rebuild/issues/1339) — 追蹤 `@electron/rebuild` 升級 node-gyp 以解決 tar 7 的安全告警。Shelf 暫時保留 node-gyp 專用的 `tar@7.5.24` override。[打包驗證背景](context/build-packaging.md#node-gyp-tar)
  - **上游回查（2026-12-15）**：#1339 仍開啟。[node-gyp #3395](https://github.com/nodejs/node-gyp/issues/3395) 已結案，[PR #3396](https://github.com/nodejs/node-gyp/pull/3396) 已合併，`node-gyp@13.2.0` 已支援 tar 8。Shelf 鎖定的 `@electron/rebuild@4.2.0` 和最新正式版 `4.2.1` 都要求 `node-gyp ^12.2.0`。
  - **回檢與移除條件**：每次發版核對 #1339 和 npm 正式版的相依範圍。待 rebuild 支援含 tar 8 修正的 node-gyp，升級並移除該 override，確認 lockfile 實際解析到修正版。以空快取執行 postinstall，驗證 headers 下載、checksum 與原生模組重建，再執行 pack、完整及 production audit。確認打包成功且這條路徑的告警已解除後，再移除追蹤。
  - **發版查核**：剩餘 high／critical 適用[單次發版例外規則](RELEASE_FLOW.md#單次發版例外)。逐版確認正式 App 是否會呼叫這條解壓路徑、誰能控制 release CI 的 headers 來源，以及 checksum 在解壓前或解壓後生效。
  - **Shelf v3.0.0 單次例外（2026-12-11）**：使用者在確認建置鏈 high 告警與剩餘風險後要求本版發行。此例外只涵蓋 v2.22.0 與候選 f6737bfd 共有的開發相依路徑 `@electron/rebuild@4.2.0 → node-gyp@12.4.0 → tar@7.5.24`；下次發版重新查核。完整 audit 為 2 high 套件、7 moderate，production audit 為 0。正式 App 不包含這條 header 安裝路徑。相容的 rebuild 4.2.1 仍要求 node-gyp 12.x；支援 tar 8 的 node-gyp 13.2.0 超出其範圍。
  - CI 只由版本 tag 啟動，以固定 Electron 44.11.5 和官方 HTTPS headers 來源執行 postinstall，workflow 未指定替代 dist-url 或本地 tarball。與上一版比較，這條路徑的 workflow、postinstall、Electron 版本與鎖定工具版本相同。實查官方 `node-v44.11.5-headers.tar.gz` SHA-256 為 `9c90761244fcb88f4c319daf15323400057def4ed80a8089143b8b05e222dea0`，與官方 SHASUMS256 相符，131 個項目無連結、絕對路徑或上層目錄元件。剩餘風險為 CI 仍信任官方來源與 runner 環境，node-gyp 在串流解壓後比對 checksum，本次實查不能鎖定未來回應。延後將推遲單 renderer、終端視窗交接、唯讀諮詢與 Autopilot 修正。
  - 本次 tar advisory ID：GHSA-25mm-r35j-6hgm、GHSA-mhqm-9wj8-w7r4、GHSA-jmj2-9c5q-vw73、GHSA-hqgx-p3r3-2cfg、GHSA-gvrf-jx37-rjv5、GHSA-6wwr-g865-f46r、GHSA-4pf9-5fpx-xmr6、GHSA-3wwj-8j6r-q339、GHSA-98v3-7xjr-fg83、GHSA-wpwg-r92p-fjjh、GHSA-rgjp-p5j7-w36x、GHSA-qv2w-fc3h-pm27、GHSA-p96f-8xj2-g85p、GHSA-mpg7-vg3p-wc3m、GHSA-ffhw-4r4q-5cwv、GHSA-7c32-79xj-j3jp、GHSA-72fp-85cc-g945、GHSA-xm6h-2993-3ch9、GHSA-9hmx-4f52-v64x、GHSA-9239-v992-p74f、GHSA-5qxq-cgm8-6j7r、GHSA-343g-5v7x-x325。
  - **Shelf v3.0.1 單次例外（2026-12-11）**：使用者指定推送 3.0.1。相對 v3.0.0 僅修正 Oxlint 測試輸出格式並更新驗證文件；建置相依鏈、headers 來源及 release workflow 相同。重新核對 rebuild 4.2.1 仍要求 node-gyp 12.x，完整 audit 仍為 2 high、7 moderate、production 0；tar advisory 與上列 v3.0.0 清單相同。本版就同一路徑引用前述輸入查核與剩餘風險，以交付前一 tag 因 CI 測試輸出差異未能建置的版本。
  - **Shelf v3.1.0 單次例外（2026-12-15）**。使用者已核准本版沿用下列建置鏈例外。npm registry 顯示 `@electron/rebuild` latest 4.2.1 仍要求 `node-gyp ^12.2.0`。12.4.0 要求 `tar ^7.5.4`，含 tar 8 支援的 node-gyp 13.2.0 超出相容範圍。保留 `tar@7.5.24` override，等 rebuild 支援後以空快取及正式打包流程驗收。
  - **相依與 audit**。從 v3.0.1 tag 的 lockfile 與候選版各自執行完整及 production audit。兩者的路徑均為開發相依 `@electron/rebuild@4.2.0 → node-gyp@12.4.0 → tar@7.5.24`，electron-builder 也共用這個 rebuild。兩版都是 7 moderate、2 high（tar 與 npm 推導的 node-gyp）、0 critical，production 都是 0。空 npm 快取的完整 audit 初次可只計入 tar 的 1 high，22 個直接 tar advisory 仍與上列 v3.0.0 清單一致。兩版的直接 advisory 集合相同。此例外只涵蓋這 22 個 advisory 與這條建置路徑。
  - **建置輸入**。已核對 [Release workflow](../.github/workflows/build.yml) 自 v3.0.1 以來相同。版本 tag 觸發測試和各平台的 `npm ci`，postinstall 固定從官方 HTTPS Electron headers 下載，未在 workflow 設定替代來源或本地 tarball。這次 Electron 從 44.11.5 改為 44.12.2。已下載候選的 [官方 headers](https://www.electronjs.org/headers/v44.12.2/node-v44.12.2-headers.tar.gz) 並核對 [SHASUMS256](https://www.electronjs.org/headers/v44.12.2/SHASUMS256.txt)，SHA-256 為 `b2d1d714b1defae352954f1ff44c08384480686271a74268921ec480bb6f3b7f`。131 項均為普通檔案或目錄，無連結、絕對路徑或上層目錄元件。macOS 14.1.1 arm64、Node 22.22.0 的空 headers 快取 `npm ci` 已成功下載並重建 node-pty。
  - **剩餘風險與回檢**。串流解壓先於 checksum 比對，實查僅涵蓋取得的檔案。Release CI 仍信任官方來源、其未來回應和 runner 環境。延後交付也會推遲 Electron 上游修正、唯讀諮詢恢復以及本輪 Agent 與終端修正。後續候選版須重新核對 advisories、相依及實際輸入，再決定是否需要新的核准。
  - **正式 App 路徑**。本機 Electron 44.12.2 macOS arm64 隔離輸出 `pack` 成功。已檢查 `app.asar` 和額外 Resources，App 內有已建置的 node-pty，沒有 `@electron/rebuild`、`node-gyp` 或 npm `tar` 建置鏈。Release CI 的平台矩陣仍使用相同的 production 檔案和資源設定。
  - **Shelf v3.2.0 單次例外（2026-12-17）**。使用者已核准本版發行，僅涵蓋下列 35 筆公告在開發建置鏈 `@electron/rebuild@4.2.0 → node-gyp@12.4.0 → tar@7.5.24` 的風險。electron-builder 共用此鏈。v3.1.0 與候選版 `c0c9a0cd` 的三個 lockfile 項目相同。`app-builder-lib → tar@8.1.9` 不在例外範圍內。
  - **公告範圍**。兩版的 npm audit 均列出上列 v3.0.0 清單的 22 筆 tar 公告。候選版完整 audit 有 2 high（tar 及其衍生的 node-gyp）、7 moderate，production 為 0。上游另有 13 筆適用於此版本的公告，包括 GHSA-fv35-hr65-fh5c、GHSA-2h56-6pjq-xv8m、GHSA-5vw7-xqq4-x9hg、GHSA-9pfw-68pj-348w、GHSA-hjrx-998g-jwmr、GHSA-p4w4-63wp-74wq、GHSA-844h-fxvq-x544、GHSA-8282-h5g3-523j、GHSA-5mp5-f8vr-fwgg、GHSA-qm2x-gh7j-rqqf、GHSA-wq85-w9p7-pgrm、GHSA-xgqw-r6hj-48hf、GHSA-xv7h-rgq8-7m7v。
  - **建置輸入**。相較 v3.1.0，[Release workflow](../.github/workflows/build.yml) 僅將 Node 22.22.0 升至 22.24.0。版本 tag 觸發的 `npm ci` 在 postinstall 取用官方 HTTPS headers，未配置替代來源或本地壓縮檔。macOS arm64 清空 headers 快取後成功重建 node-pty。[Electron 44.13.0 headers](https://www.electronjs.org/headers/v44.13.0/node-v44.13.0-headers.tar.gz) 的 SHA-256 `37d32d1a10513db16d2eee009282373ec0ec97080ba226b0f3e230ba94de99f1` 符合[官方清單](https://www.electronjs.org/headers/v44.13.0/SHASUMS256.txt)。封包僅有 7 個目錄和 124 個一般檔案，無連結或路徑穿越，解壓後逐檔比對相符。
  - **正式 App 與剩餘風險**。macOS arm64 未簽章打包成功，`app.asar` 和額外 Resources 包含 node-pty 與 agent-server，未包含此建置鏈。未在本機驗證 Windows 或 Linux 產物。串流解壓先於 checksum 比對，CI 仍信任官方後續回應和 runner。延後發版也會延後 Electron 44.13.0、內含的 Node 24.24.0 以及 Vite、js-yaml 的修正。
  - **下版回檢**。#1339 仍開啟，`@electron/rebuild@4.2.1` 仍要求 `node-gyp ^12.2.0`。待上游支援使用 tar 8 的 node-gyp，再移除 override，重驗冷快取安裝、打包和 audit。下版若仍需例外，須重新核准。
  - **升級前候選 73e823e4，2026-12-22**。v3.2.0 與候選同日 audit 均為 6 high、3 moderate、0 critical，排除 dev 後均為 0。high 涵蓋 tar、node-gyp 及下方 plist 路徑共六個套件。兩版 `@electron/rebuild@4.2.0 → node-gyp@12.4.0 → tar@7.5.24` 相同。#1339 仍開啟，4.2.1 仍要求 node-gyp 12。npm audit 的 22 筆 tar 公告相同。比對 [node-tar 公告](https://github.com/isaacs/node-tar/security/advisories)，7.5.24 適用前述 35 筆及 [GHSA-276f-qhr9-5cp8](https://github.com/isaacs/node-tar/security/advisories/GHSA-276f-qhr9-5cp8)，共 36 筆。
  - **建置與產物**　[CI](../.github/workflows/build.yml) 以 tag 觸發，Node 從 22.24.0 改成 24.24.0。postinstall 及官方 HTTPS headers 來源不變。重取 44.13.0 headers，SHA-256 與上述官方值相同，7 個目錄、124 個一般檔案，無連結或越界路徑，逐檔與本機快取一致。node-gyp 在比對 checksum 前串流解壓，仍依賴下載來源與 runner。本機 macOS arm64 未簽章 pack 成功，已核對 app.asar 和 Resources 的 node-pty、agent-server 及建置工具路徑，未見上述建置鏈。未測 Windows、Linux 成品。上次例外只適用 v3.2.0。
  - **Electron 44.13.3 複驗，2026-12-22**　macOS arm64 以 Node 24.24.0 執行 `npm ci`，在沒有該版 headers 快取的環境重建 node-pty。[headers 封包](https://www.electronjs.org/headers/v44.13.3/node-v44.13.3-headers.tar.gz) 的 SHA-256 `8d0a82c9e0deb2a4b4f8b5ba85e55bf0b067623440464cab392059e3aa3828dd` 符合[官方清單](https://www.electronjs.org/headers/v44.13.3/SHASUMS256.txt)。封包有 7 個目錄、124 個一般檔案，無連結或越界路徑，與安裝後快取逐檔一致。未簽章 App 的 Electron Framework 與測試版本逐位元相同，含 node-pty、agent-server，未見上述建置工具或 plist。未測 Windows、Linux 成品。
  - **升級後風險**　與 v3.2.0、升級前基準相比，audit 公告、受影響套件及安裝路徑相同。建置依賴仍有 6 high、3 moderate，正式依賴為 0。CI 仍須信任串流解壓的來源和 runner。延後發版也會延後上述 Electron 回補。
  - **v3.3.0 單次例外**　2026-12-22 經使用者明確核准，僅適用於上述 `@electron/rebuild@4.2.0 → node-gyp@12.4.0 → tar@7.5.24` 建置路徑的 36 筆公告。下版需重新查核及核准。
- [plist GHSA-rwwr-mcmf-whxp](https://github.com/advisories/GHSA-rwwr-mcmf-whxp) · [electron-builder #10804](https://github.com/electron-userland/electron-builder/issues/10804) · [PR #10800](https://github.com/electron-userland/electron-builder/pull/10800) — 2026-12-22 兩票仍開啟。v3.2.0 與候選 `73e823e4` 均由 app-builder-lib 26.15.3 直接與經 @electron/osx-sign、@electron/universal 引入 plist 3.1.0，四個套件列為 high。26.18.1 仍指定 3.1.0。
  - **適用性**　公告列出 <5.0.1，觸發點在二進位 `parseBinary`。依 lockfile 完整性值核對 npm 3.1.0 封包，入口及 lib 檔與安裝內容相同，只提供 XML 解析和建構，無該函式。macOS 工具讀取 plist／entitlements，本機 App 產物未見該套件。audit 仍列 high。待上游修訂適用範圍或整條相依鏈有相容修補後重跑 audit 及打包，再移除追蹤。
  - **v3.3.0 單次例外**　2026-12-22 經使用者明確核准，僅適用於 GHSA-rwwr-mcmf-whxp 在上述 app-builder-lib 26.15.3 直接及經 @electron/osx-sign、@electron/universal 引入 plist 3.1.0 的建置路徑。延後發版也會延後 Electron 44.13.3 的回補。下版需重新查核及核准。
- [electron-builder #10683](https://github.com/electron-userland/electron-builder/issues/10683) · [v26 PR #10700](https://github.com/electron-userland/electron-builder/pull/10700) — minimatch 開發相依仍有 [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) 及 [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)。待相容修補後核對整條鏈，重跑 audit、typecheck、相關 unit 及受影響平台打包。[→ context/build-packaging#9](context/build-packaging.md)
  - **回查／驗證 2026-12-22**　#10683 仍開啟，#10700 於 12 月 4 日合併。app-builder-lib 26.18.1 仍要求 ^10.2.5。Shelf 的 app-builder-lib 與 @electron/universal 分別解析為 10.2.6 與 9.0.9，兩條路徑均出現在 audit，production 未報告。
- [electron-userland/electron-builder #10028](https://github.com/electron-userland/electron-builder/pull/10028) — GitHub publisher cache 的並行初始化會讓同一個 platform build 建立重複 draft；上游修正與 [v26 backport #10606](https://github.com/electron-userland/electron-builder/pull/10606) 已合併；尚未確認含 backport 的 stable release。STANCE: workflow 在 matrix 前自動建立/重用唯一 draft，其後各平台平行 build（目前沒有 `max-parallel: 1`）。WHEN RELEASED: 升到包含此修正的 stable electron-builder，驗證 macOS artifacts 全部附著同一 draft，再評估移除 pre-create gate；單一 process publisher 修復不等於跨 matrix job 建立 release 的競爭已消失。 [→ context/build-packaging#8]
  - **回查／驗證**：上游回查：2026-11-24；#10606 於 2026-11-13 合併，查到的 [26.18.1 release](https://github.com/electron-userland/electron-builder/releases/tag/electron-builder@26.18.1) 早於 backport；npm latest=26.18.0、v26=26.18.1，dist-tag 與 release 不可混用。本地檢查：2026-11-24，宣告 26.15.3，workflow 已是 pre-create draft 後平行 build；本輪未做實際發布驗證。狀態：等待確認含修復版本。
- [github/copilot-cli #3889](https://github.com/github/copilot-cli/issues/3889) — Shelf 先前確認 `copilot --acp` 不載入經 `session/new` 傳入的 **stdio** MCP server（HTTP transport 正常）；原 #1040 以 duplicate 關閉。上游 #3889 已標為 completed，但 1.0.114 的 stdio 注入仍實測失敗，不能視為 Shelf 已恢復。STANCE: **v2.21.0 發版時已接受此 regression**（使用者明確確認）；issue 關閉不等於已驗證恢復。WHEN VERIFIED: 確認修復版本並實測 stdio custom MCP，再移除各處 accepted-regression 註記與此追蹤；不因 issue 狀態直接移除保護或改變實作。
  - **回查／驗證**：上游回查：2026-11-24；#3889 於 2026-11-19 標為 completed，未確認修復版。本地驗證：2026-11-25／1.0.114，`session/new.mcpServers` 的 stdio server 未啟動、搜尋不到工具；相同 server 經 `--additional-mcp-config` 的對照組成功 initialize／tools/list／tools/call。HTTP 本輪未重測。狀態：stdio regression 仍重現；對照參數不是已採用的產品替代方案。
- [github/copilot-cli #4363](https://github.com/github/copilot-cli/issues/4363) — 追蹤 ACP `usage_update` 的 session `cost` 與本次對話已用的 AI credits。Shelf 維持以 ACP 顯示 context 用量，以 SDK `account.getQuota` 取得帳戶額度。見 [agent-providers#25](context/agent-providers.md#agent-providers25--copilot-acp-ctx-使用經驗證的-usage-欄位----gotcha)。
  - **上游回查 2026-12-19**　[原票 #4233](https://github.com/github/copilot-cli/issues/4233) 已於 2026-12-18 結案。上游確認 [CLI 1.0.78](https://github.com/github/copilot-cli/releases/tag/v1.0.78) 已提供即時通知，並將上述兩項需求集中到仍開啟的 #4363。原票另提的帳戶剩餘額度及 `session/new`、`session/load`、`session/resume` 後立即通知，均未列入 #4363 的明確範圍。
  - **本地驗證**　原提報者於 2026-10-25 回報 CLI 1.0.103 在新建與載入後的對話中，均於 prompt 期間收到有效的 `used`、`size`。本次未重跑 ACP 實測。
  - **WHEN UPDATED**　核對上游回覆與發布版本。功能發布後，以真實 ACP 對話驗證欄位、單位與累計範圍，評估是否在 Agent View 顯示單次對話消耗。將原票其餘需求的驗證狀態分開回報，由提報者決定是否結束追蹤。
- [Copilot #4743](https://github.com/github/copilot-cli/issues/4743) / [#4555](https://github.com/github/copilot-cli/issues/4555) — ACP 提前回覆 prompt 與後續 prompt 中止上一輪的問題，曾迫使 Shelf 補上完成等待與取消文字過濾。兩票已標為 completed；1.0.114 已有部分恢復證據，Shelf 整合驗收未完成。STANCE: 暫留 Autopilot 的 terminal `task_complete` gate、advertised slash command settlement 例外，以及精確 `Info: Operation cancelled by user` filter。WHEN VERIFIED: 以可啟動的 pinned CLI 驗證真實 Autopilot、背景 subagent、連續／重疊 prompt、Stop race、恢復與 idle ownership，再逐一判斷哪些 gate／例外／filter 可移除，更新回歸測試並通過 Shelf 整合驗證；不得只憑 issue 關閉或現有 fake tests 通過刪除保護。[→ context/agent-providers#37, #48](context/agent-providers.md)
  - **回查／驗證**：上游回查：2026-11-24；#4743 於 2026-09-20、#4555 於 2026-11-04 標為 completed。本地驗證：2026-11-25／1.0.114，async 非 detached shell 執行 `sleep 12; printf ACP_SHELL_DONE`，先回 WAITING、背景完成後讀取結果並回 FINAL_DONE，最後才 end_turn；有／無 runtime-event 訂閱兩組皆通過。訂閱組的 session.idle 也在最終回答之後，assistant.idle 則較早，兩者不可等同。正常接續第二輪未出現假取消文字；工作未完時插入第二輪，第一輪收到 cancelled，但 shell 繼續完成。狀態：部分上游恢復已驗證，尚未達成移除 workaround 的驗收條件；subagent 與 Stop race 未覆蓋。
- [openai/codex #38638](https://github.com/openai/codex/issues/38638)（app-server 首次 WS retry 無通知）與 [#58883](https://github.com/openai/codex/issues/58883)（TUI 的 WS 429 長等待）分別涵蓋通知序列與使用者症狀。[PR #11548](https://github.com/openai/codex/pull/11548) 刻意在 release build 隱藏首輪 WS retry。Shelf 只能依實際收到的事件顯示重試次數。
  - **回查／驗證**：2026-12-03 核對 0.171.0 與 0.173.0 原始碼，通知條件仍在。既有 0.171.0 隔離 loopback 實測中，HTTP POST 429 即使帶 Retry-After: 399 仍送出 1/5；WS upgrade 429 從 2/5 起才送出。現場沒有原始 RPC 可定位握手。上游變更通知條件或 Shelf 換 pin 時，用候選 release binary 對照這兩條路徑的 stdio 通知順序。
- [openai/codex #16028](https://github.com/openai/codex/issues/16028) — Codex `/mcp` 可能把已載入且可呼叫的 app-level / custom MCP 顯示成沒有 tools，slash card 因而不能作為 MCP 可用性的可靠判斷。STANCE: **接受顯示退化**；維持現有 app-server config 注入與 `tool_search` 能力，不因 `/mcp` 空清單停用 MCP。WHEN FIXED: 升級到含修正的 pinned `@openai/codex`，實測 app-level、custom、`shelf` MCP 的 server/tool 清單皆正確，再視 app-server response shape 更新 card formatter並移除此條。 [→ context/skills#3]
  - **回查／驗證 2026-12-22**　#16028 仍開啟。Shelf 固定 0.177.4。未重測該版或 0.179.0 的實際清單，繼續保留顯示限制。
- [openai/codex releases](https://github.com/openai/codex/releases) + [app-server protocol](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md) — Shelf 的 Codex Background Tasks integration 目前無法可靠啟用：app-server 缺 initial-yield 後的 authoritative background-promotion notification 與 final process-owner termination reason。STATUS: **TRACKING**。TRACKER: no exact public tracker；回檢時搜尋 app-server issue / PR。STANCE: production integration 暫停；不以 turn timing/list heuristic 猜 task、不維護 Codex binary fork，也不先交付不可 Stop 的殘缺 UI。WHEN AVAILABLE: pin實際 release並跑 promotion→foreground handoff→idle progress/final、Stop/exit race、output read、normal teardown/reaper 的 bounded live probe，全數通過後才恢復 implementation。
  - **回查／驗證**：上游回查：2026-11-24；找到相關 [#32188](https://github.com/openai/codex/issues/32188) 完成喚醒提案，但它不完整對應 Shelf 的 promotion／process-owner termination 契約，故不取代精確 tracker 缺口。本地驗證：本輪未跑新的 app-server live probe。狀態：尚無足夠交付證據恢復整合。

- [Copilot CLI releases](https://github.com/github/copilot-cli/releases) — 新啟動的 1.0.115（及 1.0.125）在本機 macOS 14.1.1 arm64 載入 native runtime 失敗，無法建立 ACP connection。TRACKER: no exact public tracker（此相容性問題尚未對應上游票）。STANCE: 維持 `@github/copilot@1.0.114` 與 `@microsoft/copilot-sdk@2.0.1`，與認證及 completion 問題分開追；沒有自行降版、替換 binary 或清除 cache。WHEN VERIFIED: 查明官方支援的 macOS 範圍與修復版本，在目標 OS 上以全新 CLI process 驗證 ACP initialize、已登入 session/new 與簡單 prompt，再確認 Shelf 啟動／重連可用後結案。
  - **回查／驗證**：本地驗證 2026-11-25（1.0.115）與 **2026-12-14（1.0.125）**；normal HOME 與 isolated HOME 都在啟動 `--acp --stdio` 載入 `prebuilds/darwin-arm64/runtime.node` 時缺少 libSystem 的 `_proc_signal_with_audittoken`，錯誤發生於認證前（`1.0.125 --version` 可執行，但 `--acp` 仍失敗）。既有 packaged Copilot 程序映射的 runtime 是 1.0.114，但磁碟上的 packaged CLI 回報 1.0.115，因此「既有程序可用」不證明重啟 1.0.115 可用。[官方安裝要求](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) 列出 macOS 14 以上。2026-12-22 回查尚無本機 14.1.1 arm64 上新 CLI 的 ACP 啟動及對話驗收，保留 1.0.114。
