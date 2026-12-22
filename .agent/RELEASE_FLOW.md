# Release Flow

> ⛔ **禁止自主發版**。版號 bump、commit release note、push tag、觸發 release workflow —— 這些動作**一律等使用者明確要求(例如「發 2.x.y」「release」)才執行**。即使測試全綠、即使修了 blocker、即使「看起來就差發版」,也**不要自己 bump / tag / push**。可以做好前置(寫 code、測試、commit 到 branch/main)並**告知已就緒、詢問是否發版**,但發版的板機由使用者扣。

## Steps

0. **先同步 + 核對 origin 狀態(commit + tag),再決定範圍**。本機 tag / branch 可能落後 origin —— 若漏了某個 tag,`git describe` 會抓到**更舊的 last-tag**,release note 範圍就會多含已發布的內容(2.11.0 就這樣多列了 2.10.0 的功能)。發版前一律:
   ```bash
   git fetch origin --tags        # 補齊 origin 上但本機沒有的 tag
   git tag --sort=-v:refname | head -3           # 確認最新 tag 真的是 last-tag
   git log --oneline origin/main..HEAD           # 確認要發的 commit 都在、且 main 領先 origin（不是落後）
   ```
   `git describe --tags --abbrev=0` 抓到的 last-tag 必須跟「origin 上真正最新的 release tag」一致才往下走。
0.5. **每天第一次發版時，先跑一次 `npm audit`**（安全掃描）。頻率綁「當天第一次」而非每次發版：同一天內依賴版本不會變，後續發版可略過；有跨天再查。
   - **high / critical 預設擋版**。有相容修正時，採用修正並驗證受影響的流程。若無相容修正，依下方[單次發版例外](#單次發版例外)判斷。
   - 無，或只剩 low / moderate 且僅影響 build/dev 工具鏈 → 記錄後放行。
   - ⚠️ `npm audit` 只涵蓋「有登記 advisory」的漏洞。**Electron 的 Chromium-CVE 安全版通常不在其內**（CVE 掛在 Chromium tracker、發在 Electron blog，不以 npm advisory 形式掛在 `electron` 上）；要確認 Electron 是否有安全 patch，需另行看 Electron releases（同 major 的新 patch ≈ CVE backport）。
   - Electron release candidate 必須位於官方仍支援的三個 stable major 內。若現行 major 已 EOL，先比較支援中的 major；major upgrade 若提高 OS 版本下限或移除 CPU architecture，須取得使用者明確同意，再以 typecheck、完整 unit 與完整 E2E 驗證。
0.6. **回檢 [UPSTREAM_WATCH.md](UPSTREAM_WATCH.md)**。逐條確認上游 issue、包含修復的正式版本、Shelf 採用及整合驗證各自的狀態。依該條的回檢與移除條件處理。仍待正式版、升級或整合驗證的條目繼續保留。清單為空則跳過。
1. Run `git log <last-tag>..HEAD --oneline` to get actual changes since last release
2. Update `version` in `package.json`
3. Write commit message based on the git log output (not memory), listing only changes in this release
4. Commit, push, tag, push tag:
   ```bash
   git add package.json
   git commit -m "$(cat <<'EOF'
   vX.X.X

   - feat: ...
   - fix: ...

   Co-Authored-By: <model name> <noreply@anthropic.com>
   EOF
   )"
   git show -s --format=%B HEAD      # 確認是真正的多行 body + trailer，不是字面上的 \n
   git push origin main
   git tag vX.X.X && git push origin vX.X.X
   ```
   上述 heredoc 是強制寫法：禁止在 `git commit -m` 參數中用 `\n` 或 `\\n` 拼接 release notes / trailer。字面 escape 會破壞 commit 格式、Co-Authored-By trailer 與 GitHub Actions run title；驗證未通過時不得 push / tag。
4.5. **Agent 操作到確認 workflow 已觸發為止**。Tag push 成功後，僅確認對應 tag／commit 的 release workflow 已觸發，回報版本、tag 與 workflow 連結，隨即結束操作。**不等待 workflow 完成，不持續輪詢 jobs、build、assets 或 draft 狀態**，避免消耗 AI quota。若未能確認觸發，應如實回報「尚未確認」，不得宣稱已觸發。除非使用者另外要求，後續建置結果、draft review 與 publish 皆交由人工確認。
5. **自動流程（非 agent 等待項目）**：GitHub Actions 先自動建立或重用該 tag 的唯一 **draft** release（description 保持空白），再平行 build 三平台（mac/win/linux）並上傳各自 assets；若同 tag 已有多份 release 或已 publish，workflow 會 fail-loud，不會自行選擇或覆寫
6. **人工確認**：使用者確認建置結果，在 GitHub 上 review draft，手動 publish

## 單次發版例外

逐一比對同一 advisory 在已發布版與候選版的相依路徑。分別查核正式 App 執行時和 release CI 建置時，哪些輸入會到達受影響的程式碼。

- 候選版新增或擴大暴露，或安裝檔完整性仍有疑慮時，維持擋版。任一路徑缺乏證據時，先補查。
- 若無相容修正，且證據顯示上述路徑均已排除觸發條件或有有效防護，可請使用者明確核准一次例外。已發布版也受影響，可列入延後發版的代價，單憑這點不足以放行。
- 在[上游追蹤](UPSTREAM_WATCH.md)的對應條目記下 advisory ID、相依路徑、適用的 Shelf 版本、查核證據、剩餘風險、延後交付的修正與核准結果。核准只適用於該 advisory、路徑與版本。
- 下一版重新確認上游修正及候選版的暴露範圍。相依版本、打包流程與輸入來源相同時可引用前次證據；若仍需例外，須就新版本取得核准。

## Commit Message Format

Title = 版本號，body = release note（英文）。

```
vX.X.X

- feat: short description
- fix: short description
- refactor: short description

Co-Authored-By: <model name> <noreply@anthropic.com>
```

只列 feat / fix / refactor 等使用者可感知的變更，省略 docs / chore。
文件變更可以包含在 release commit 中，但功能變更不行。

## Versioning

Shelf 採用 `MAJOR.MINOR.PATCH`。依升級對使用者及已承諾穩定的公開介面的影響選擇版號，同一版有多種變更時取最高層級。

- **MAJOR** — 既有資料無法沿用、核心設定必須手動轉換、核心操作流程有重大不相容變更、移除受支援的平台，或破壞已承諾穩定的公開介面。
- **MINOR** — 新增功能、重整 UI、可自動遷移並保留既有資料的格式變更，以及下述 MCP 工具調整。
- **PATCH** — 相容的錯誤修正與 UI 微調。

Shelf 的 MCP 工具預設供 Agent 在呼叫前探索。Agent 可讀取當前的工具清單、說明與參數結構，因此工具增刪、改名或參數調整通常列為 MINOR。若同時符合 MAJOR 條件，仍按 MAJOR 處理。移除舊用法時，在發版說明列出受影響的工具與替代方式，方便使用固定參數的 Skill 或腳本更新。

## Important

- macOS 發行版僅支援 Apple Silicon（`arm64`）。DMG 和 ZIP 的架構都在 `package.json` 的 `build.mac.target` 明確指定。見 [build-packaging#11](context/build-packaging.md#macos-arm64-packaging)。

- **Never write release notes from memory** — always `git log <last-tag>..HEAD` first
- `package.json` version 必須與 tag 一致，否則 electron-builder 不會建立對應的 GitHub Release
- Version bump + release note 合在同一個 commit，tag 打在該 commit 上
- GitHub Actions 由 tag push 觸發 build，產出 draft release
- **Tag push 出去後視為不可變 —— 絕對不要移動 / 覆蓋既有 tag**。remote 對 tag 有 ref protection（刪除/重建要 admin bypass，且會重觸發一輪 build、留下混亂歷史）。build 失敗時：修好問題，**bump 下一個 patch 版號重發**（例：v2.6.1 build 掛 → 修完發 v2.6.2），失敗的 tag 原地留著即可，不用回收。
