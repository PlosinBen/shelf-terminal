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

## Entry 格式
`- [<repo> #<n>](<url>) — <一行影響>. STANCE: <現行決策>. WHEN FIXED: <上游修了要做的事>. [→ context/<topic>#N]`

若能力 blocker 尚無精確對應的公開 issue / PR，不可拿相鄰議題冒充。暫用 official
release/source link，附 `TRACKER: no exact public tracker`；每次回檢先搜尋是否出現
正式 issue / PR，有就把 release/source link 換成 tracker，再照上面格式追。

## 提報者追蹤例外

使用者明確指定保留 #4233，作為原提報者追蹤原票剩餘需求；此項不代表 Shelf 的現有需求仍受阻擋，也不自動要求更換現有實作。

## Watching

- [xtermjs/xterm.js #5734](https://github.com/xtermjs/xterm.js/issues/5734) / [修復 PR #5759](https://github.com/xtermjs/xterm.js/pull/5759) — Windows 中文 IME 候選框在 terminal 顯示 placeholder/hint 時可能定位到提示文字尾端。上游已合併修復，issue milestone 為 7.0.0；Shelf 使用 `@xterm/xterm` 6.0.0，沒有自家 workaround。STANCE: 等包含修復的 stable 版本，不將 milestone 或 beta 視為已交付。WHEN RELEASED: 核對正式版包含修復、評估相容性並升級，在 Windows 中文 IME 與 placeholder/hint 情境驗證定位，再移除此條。
- [Copilot CLI releases](https://github.com/github/copilot-cli/releases) — ACP 的 `/mcp show <server>` 只顯示 server 總覽，使用者無法從該指令查看工具名稱。TRACKER: no exact public tracker。STANCE: 接受顯示限制。WHEN FIXED: 升級 bundled CLI，以提供已知工具的 MCP server 驗證 ACP 回覆能列出該工具名稱，再移除此條。[→ context/agent-providers#60](context/agent-providers.md#agent-providers60)
- [minimatch GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) + [electron-builder releases](https://github.com/electron-userland/electron-builder/releases) — 打包開發依賴鏈仍使用 audit 受影響的 minimatch majors。TRACKER: no exact public tracker（工具鏈相容修補）。STANCE: 保留剩餘告警，等上游相容修補；不 force 降級 builder、不全域跨 major override。WHEN AVAILABLE: 核對整條鏈，更新相容版本並跑 audit、typecheck／相關 unit、實際 pack 與受影響平台／universal 打包；確認修補後移除此條。 [→ context/build-packaging#9]
- [electron-userland/electron-builder #10028](https://github.com/electron-userland/electron-builder/pull/10028) — GitHub publisher cache 的並行初始化會讓同一個 platform build 建立重複 draft；上游修正已合併但尚未進 stable release。STANCE: workflow 在 matrix 前自動建立/重用唯一 draft，並暫留序列化 build。WHEN RELEASED: 升到包含此修正的 stable electron-builder，驗證 macOS artifacts 全部附著同一 draft，再移除 pre-create gate並重新評估 `max-parallel: 1`。 [→ context/build-packaging#8]
- [github/copilot-cli #3889](https://github.com/github/copilot-cli/issues/3889) — Shelf 先前確認 `copilot --acp` 不載入經 `session/new` 傳入的 **stdio** MCP server（HTTP transport 正常）；原 #1040 以 duplicate 關閉。上游 #3889 已標為 completed，但 bundled CLI 是否包含修復及 Shelf 實際恢復情況仍待驗證。STANCE: **接受既有 regression，不阻擋 v2.21.0 發版**（使用者明確確認）；issue 關閉不等於已驗證恢復。WHEN VERIFIED: 確認修復版本並實測 stdio custom MCP，再移除各處 accepted-regression 註記與此追蹤；不因 issue 狀態直接移除保護或改變實作。
- [github/copilot-cli #4233](https://github.com/github/copilot-cli/issues/4233) — 提報者 PlosinBen 指定持續追蹤原票；context used/size 已實測可用，ACP AI-credit metadata 與要求的通知時序尚未完整驗證。STANCE: Shelf 現有需求已足夠，account credit 維持 SDK 路徑；保留此項是提報者後續追蹤。WHEN UPDATED: 回檢上游 release／回覆並驗證剩餘欄位與時序，向提報者整理已滿足與尚未滿足的需求，再由提報者決定是否結案。 [→ context/agent-providers#25]
- [GitHub Copilot CLI ACP server](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) — bundled Copilot ACP 以 `wait:false` 提前回覆 prompt、新 prompt 前會 abort 上一輪，並把 cancellation `session.info` 壓成 assistant text。TRACKER: no exact public tracker。STANCE: Autopilot 一般任務以 terminal `task_complete` gate idle/next prompt；agent advertise 的 slash command 不產生該 tool，以 prompt settlement 收尾。Copilot provider 另窄過濾精確的 `Info: Operation cancelled by user` adapter 產物。WHEN FIXED: 升級 pinned Copilot CLI，實測 prompt response 等到真正 session idle、連續 prompt 不再產生假 user-cancel chunk或 ACP 提供 authoritative session activity，再移除 completion gate、slash 例外、filter、常數與 regression tests。 [→ context/agent-providers#37, #48]
- [openai/codex #16028](https://github.com/openai/codex/issues/16028) — Codex `/mcp` 可能把已載入且可呼叫的 app-level / custom MCP 顯示成沒有 tools，slash card 因而不能作為 MCP 可用性的可靠判斷。STANCE: **接受顯示退化**；維持現有 app-server config 注入與 `tool_search` 能力，不因 `/mcp` 空清單停用 MCP。WHEN FIXED: 升級到含修正的 pinned `@openai/codex`，實測 app-level、custom、`shelf` MCP 的 server/tool 清單皆正確，再視 app-server response shape 更新 card formatter並移除此條。 [→ context/skills#3]
- [openai/codex releases](https://github.com/openai/codex/releases) + [app-server protocol](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md) — Shelf 的 Codex Background Tasks integration 目前無法可靠啟用：app-server 缺 initial-yield 後的 authoritative background-promotion notification 與 final process-owner termination reason。STATUS: **TRACKING**。TRACKER: no exact public tracker；回檢時搜尋 app-server issue / PR。STANCE: production integration 暫停；不以 turn timing/list heuristic 猜 task、不維護 Codex binary fork，也不先交付不可 Stop 的殘缺 UI。WHEN AVAILABLE: pin實際 release並跑 promotion→foreground handoff→idle progress/final、Stop/exit race、output read、normal teardown/reaper 的 bounded live probe，全數通過後才恢復 implementation。
