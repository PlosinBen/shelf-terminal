---
type: architecture
title: MCP Config Sync
related:
  - context/mcp
  - architecture/skills-projection
  - architecture/transport
---

# MCP Config Sync

App-level MCP config 從 UI 編輯到 provider 載入的抽象資料流。**sibling of skills projection**(`architecture/skills-projection`)但獨立管線——細節與「為什麼」見 `context/mcp`(mcp#2/#4/#5)。

```
manager UI ─┐
agent bridge┴→ MCP config store ─→ onMcpChanged()   ← sibling, NOT onSkillsChanged()
                                      │
        ┌─────────────────────────────┼──────────────────────────────┐
        ▼                             ▼                              ▼
  projectMcpLocal              subscribers(注入)              MCP_CHANGED
  寫單一 mcp-servers.json        ① remote re-mirror VIA transport      → 設定 UI refetch
  + touch .heartbeat            ② 每個 live session emit
  (local 消費路徑)               "reconnect to apply" 通知(無 reload)

支援 app-level 自訂 MCP 的 provider 建立 session：
  讀取投影 → 依 worker 環境解析變數 → 組合自訂設定與內建 Shelf bridge
    → 經 provider 的設定介面啟動 stdio 或連線 HTTP
```

## 關鍵差異(對照 skills projection)

- **內容是單一 JSON,不是樹**:`projectMcpLocal` 寫一份 `mcp-servers.json`;遠端走 type-declared transport(`architecture/transport`),不是複製 RemoteOps。
- **消費方式**：Claude 透過 SDK 選項載入自訂設定，Copilot 與 Antigravity 經 ACP session 設定注入，Codex 經 app-server 設定注入。Antigravity 在認證後建立或恢復 session 時讀取投影，並使用該 Project 的環境解析變數。實際 transport 支援與上游限制見 `context/mcp` 與 `context/agent-providers`。
- **無 hot-reload**:skills 的 reload 步驟換成 reconnect 通知(`context/mcp` mcp#5)。
- **兩個 sync 觸發點**:connect-time(`deployAgentServer` 內,鏈路已建、reuse ssh ControlMaster)讓 fresh remote session 載到;edit-time(`subscribeMcpChanged` subscriber)re-mirror 到 live remotes。client-side in-memory hash-gate 跳過無謂重推。

模組落點見 `map`(`mcp-sync.ts` / `mcp-projection.ts` / `mcp-remote.ts` / `agent-server/providers/mcp-config.ts`)。
