---
type: context
title: Agent event pipeline — no silent drops
related:
  - context/agent-core
  - context/agent-providers
  - contracts/agent-wire-protocol
---

# Agent event pipeline — no silent drops

> 從 provider SDK event → agent-server → wire → renderer → IndexedDB 的整條路上,**任何事件(正常或異常)都必須留下痕跡**。這是 `CLAUDE.md`「禁止靜默吞錯 / 丟資料」在 agent 管線的具體落實。

## agent-observability#1 — 每個事件都要有痕跡:renderer 或 logger,二選一至少有一  ·  [Decision]

**Background**：agent 是 event-driven —— provider SDK 吐 message / stream / tool_use / tool_result / task event,agent-server 翻成渲染原語送 renderer,renderer 存進 IndexedDB(`shelf-agent-history`,見 `contracts/persistence-formats`)。中間任何一個 `return;` / `break;` / `catch {}` 把事件默默丟掉,就等於**銷毀了還原現場的證據**。

**Decision**：**沒有靜默丟棄。** 每個進來的事件,結局只能是二者之一:
1. **發到 renderer**(某個 `msgType`)→ 使用者看得到、且被 IndexedDB 持久化 → 事後可還原。
2. **落 logger**(`serverLog(...)`)→ 至少 log 檔裡有痕跡可 debug。

分級(照 `CLAUDE.md`):**真資料 / 使用者可見內容遺失 → 大聲**(`warn`/`error`,而且盡量也發一張 error 卡到 renderer);**良性 race / 預期 no-op → 低調**(`debug`),但**仍要留一筆**。高頻未知型別用 dedup(`seenUnknownWire`)避免洗版,但**第一次一定 log**。

**Do not change casually because**：這條是「為什麼很多 agent 狀況難還原」的根治。實例:一段連續 32 張 tool 卡沒 body,就是因為 `emitClaudeToolResult` 的 `if (!entry) return`(靜默)—— 要不是去挖 IndexedDB 根本查不到。已補的守門點:claude/copilot 的 `processMessage`/dispatcher **default case**(未知 SDK message type)、claude `content_block_delta` 未知 delta type、`exec.ts` 主 dispatcher default(未知 wire 指令)、router-drift `case 'ignore'`(warn + session-scoped 重發)。新增 event handler / switch **一律**要有 default 或 else 留痕。

**Related**：`agent-observability#2`、`agent-server/providers/{claude,copilot}/index.ts`、`agent-server/exec.ts`。

## agent-observability#2 — Orphan tool card:兩個方向都要 fail-loud + 收斂  ·  [Gotcha]

**Background**：tool 卡是「pending → completed」的 upsert(同 msgId):`tool_use` 先發一張沒 body 的卡並在 process-local 的 `inflightToolUses` map 登記;`tool_result` 回來時靠 map 補 body。map 是 **module-level = 每個 agent-server 程序一份**,只有 `/clear` 會清。

**Gotcha**：session 若被**換手到新的 agent-server 程序**(reconnect / idle-shutdown 重生 / 第二個 window 接手),新程序的 map 是空的 → 兩個方向都會 orphan:
- Claude 的工具結果若找不到對應 use，保留 output 並發出錯誤卡及診斷。Copilot 的對照鍵來自 ACP tool call。
- 還原歷史時，renderer 的 `reviveOrphanPending` 會將未完成卡標為「Session ended before completion」。

**Do not change casually because**：真正的根因是「live session 被換到新程序、舊 in-memory 狀態被孤立」。上面的 fail-loud 是止血 + 裝偵測 —— orphan 的 warn log 會指出是哪個 lifecycle 事件清空了 map,再據此修根因。

**Related**：`agent-observability#1`、`context/connection-health`、`context/agent-core`。

## agent-observability#3 — Tab log label 必須保留完整 id  ·  [Gotcha]

**Background**：renderer tab id 格式為 `tab-<UUID>`。各專案 renderer 可獨立配置識別值，並在搬移原生視窗時沿用。

**Gotcha**：tab log label 一律經 `formatTabLogId()` 保留完整 id，讓 main 與 renderer 的紀錄可精確 grep、逐行對帳；不可用 `slice(0, 8)` 等前綴截斷，截斷後的標籤可能碰撞。App id 與 provider task id 沿用各自的記錄格式。

**Do not change casually because**：任何非一對一的縮碼都可能讓多 worktree 並行時的診斷紀錄重新碰撞。若未來確實要縮短，必須先改 tab id 格式或引入能證明無碰撞的映射，不能只改截取位置。

**Related**：`src/shared/tab-id.ts`、`src/main/agent/index.ts`、`src/renderer/agentTabSubscriptions.ts`、`src/renderer/agentTabStore.ts`。

## agent-observability#4 — Antigravity 串流跨層對照

重現前在 Settings → General 將 Log Level 設為 Info，從同頁的 Log files 取得目錄。搜尋該日的 `<YYYYMM>/<MMDD>.log`，或用 `rg -F '[antigravity-stream]' <logs-dir>` 搜尋整個目錄。Log 行首為 UTC 時間，檔名依本機日期。

`acp` 用 `sessionId`、`runId`、`providerMsgId` 和轉譯後的 `msgId` 記錄 update type 與轉譯結果。用 `runId` 和 `msgId` 串起 `wire-tx` 與 renderer，再用完整 `executionId` 和 `tabId` 篩選。原始 `providerMsgId` 可以對應到多個邏輯 `msgId`，例如同一步驟的 Thinking 與正文。若供應商省略 message ID，`providerMsgId` 欄位會省略。Renderer 的 `received`、`buffered`、`applied-create` 和 `applied-append` 記錄首次走過的階段。

`buffer-merged-type` 表示同 ID 異型片段併入既有 buffer，`targetType` 為 buffer 保留的類型。`apply-skipped-type` 表示異型片段到達套用階段，因 `targetType` 所指的既有卡片類型而略過。診斷依回合、類型與結果去重，`length` 是該筆片段或當次 flush 累積長度（UTF-16 code units）。用這些紀錄判斷經過的分支；逐片段順序與完整文字需由其他證據判讀。
