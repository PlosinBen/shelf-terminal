---
type: context
title: Build & Packaging
related:
  - context/deployment
---

# Build & Packaging

> electron-builder CI / 打包、npm 環境、code signing、E2E build 的踩雷集。

## build-packaging#1 — electron-builder CI 需要 top-level permissions  ·  [Gotcha]

**Symptom**：GitHub Actions build 報 `403 Forbidden`。

**Root cause**：electron-builder 在 build 時自動嘗試 publish 到 GitHub Release，需要 `contents: write` 權限。如果權限只在 release job 而非 build job，會被拒絕。

**Fix**：workflow 頂層設 `permissions: contents: write`，讓 electron-builder 直接 publish。

## build-packaging#2 — Linux deb 打包需要 author email  ·  [Gotcha]

**Symptom**：CI Linux build 報 `Please specify author 'email'`。

**Root cause**：electron-builder 打 `.deb` 時需要 maintainer email，從 `package.json` 的 `author` 欄位讀取。

**Fix**：`package.json` 的 `author` 必須包含 email：`"PlosinBen <plosinben@gmail.com>"`。

## build-packaging#3 — npm sudo 污染 ~/.npm 導致後續 install EACCES  ·  [Gotcha]

**Symptom**：`npm install vitest` 報 `EACCES: permission denied` 寫 `~/.npm/_cacache`，但專案本身的 node_modules 是使用者擁有的。

**Root cause**：過去用過 `sudo npm install -g <pkg>` → npm 在 `~/.npm/_cacache` / `~/.npm/_logs` 留下 root-owned 檔，之後非 sudo 的 npm 寫不進去。

**Fix**：
1. 確認 global prefix 是使用者可寫的路徑（`npm root -g` 不應指向 `/usr/local/lib/node_modules` 等系統目錄）。具體怎麼設定是使用者自己的環境問題（版本管理工具、手動設 prefix、或其他）。
2. 把曾經 sudo 裝過的 global package 重新非 sudo 安裝：先 `sudo npm uninstall -g <pkg...>`、再 `sudo rm -rf ~/.npm/_cacache`、最後 `npm install -g <pkg...>`。
3. AI CLI tool 的 session（Claude Code、Copilot、Gemini 等）放在 `~/.copilot/` / `~/.claude/` / `~/.gemini/` 等獨立目錄，npm uninstall 不會碰。

**Rule**：即使是全域 CLI 工具也用 `npm install -g`，**永遠不要 `sudo npm`**。

## build-packaging#4 — macOS 自動更新需要 code signing  ·  [Gotcha]

**Symptom**：macOS 上 electron-updater 檢查到新版但無法安裝更新。

**Root cause**：CI build 設了 `CSC_IDENTITY_AUTO_DISCOVERY: false`、出來的 macOS binary 沒簽名；Squirrel.Mac 要求更新包必須經 code signing。Windows 不受影響。

**Status**：沒 Apple Developer cert（年費 $99），macOS 用戶手動下載新版。要啟用時把 cert 經 `CSC_LINK` + `CSC_KEY_PASSWORD` 帶進 CI、移除 `CSC_IDENTITY_AUTO_DISCOVERY: false`、補 notarization。

## build-packaging#5 — E2E 測試需要先 build（npm run build）  ·  [Gotcha]

**Symptom**：E2E 測試找不到 剛修改的 DOM 元素。

**Root cause**：E2E 透過 Playwright 啟動 Electron，載入的是 `dist/` 的 static build，不是 vite dev server。如果 `dist/` 裡是舊 build，看不到新加的 UI。

**Fix**：跑 E2E 前一律先 `NODE_ENV=test npm run build`。`npm run test:e2e` script 已經包含 build 步驟。

## build-packaging#6 — agent-server bundle 的 esbuild `target: node20`，遇舊/缺 remote node 會 SyntaxError  ·  [Gotcha]

**Symptom**：agent-server bundle 在某些遠端機器跑出 cryptic `SyntaxError`。

**Root cause**：agent-server 用 esbuild 以 `target: node20` 打包，產物含 node20 才支援的語法。遠端若裝舊版 node（或沒裝），執行即 SyntaxError。

**Fix**：**自帶 pinned Node**、不依賴遠端的 node —— `NODE_VERSION`（`agent-runtime-versions.ts`）對齊 esbuild `target: node20`，部署時把 Node 一起送（見 `deployment#1`/`deployment#2`）。Node builder 為 **glibc-only**（不出 musl Node，musl target 直接 throw）；Claude companion binary 另有官方 `-musl` 版。

## build-packaging#8 — electron-builder 可能在單一 platform job 建立重複 draft release  ·  [Gotcha]

**Symptom**：同一個 tag 出現兩份 draft release；macOS artifacts 被拆開，後續 Windows/Linux artifacts 各自附著到其中一份。即使 matrix 設了 `max-parallel: 1`，仍可能發生。

**Root cause**：electron-builder 的 publisher cache 在非同步建立 publisher 完成後才寫入；同一個 macOS build 內並行處理 DMG、ZIP、blockmap 時，會各自看見 cache miss 並建立不同的 GitHub publisher。publisher 各自執行非原子的 find-or-create，因而建立兩份 draft。讀取 release notes 的非同步步驟放大了此競速窗口。

**Fix**：release workflow 在 build matrix 前先執行 `create_release` gate：查詢 exact tag 的所有 releases；零份就自動建立 draft、一份 draft 就重用、多份或已 publish 就 fail-loud。workflow 另以 tag-scoped concurrency 防止 rerun 同時通過 gate。各平台可在 gate 通過後平行 build 與 upload。追蹤入口見 `UPSTREAM_WATCH.md`。

## build-packaging#9 — 打包工具鏈的 minimatch 告警等待相容修補，不強制跨 major  ·  [Decision]

**Decision:** 暫保留 electron-builder 開發依賴鏈中的 minimatch 衍生 audit 告警，
每次 release 回檢上游相容修補；現有範圍內的相容安全修補正常更新。不以
`npm audit fix --force` 降級 builder，也不全域 override minimatch 到另一個 major。
不關閉 audit、提高 severity 門檻或把剩餘告警標為已修復。立即替換打包工具鏈須另案評估。

**Reason:** [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)
將 minimatch <11.0.1 列為受影響範圍。鎖定的打包依賴分別要求 3／5／9／10.x；
其中 asar 3 的實作直接呼叫 default function，而 11.x 提供 named export，不能只
強制替換版本來清空 audit。這些告警來自開發／打包依賴圖，不等於打包過程沒有風險；
production dependency audit 無告警也不是整個應用的安全保證。

**Do not change casually because:** 版本更新必須保留實際 glob 語意、asar unpack
與平台打包行為。上游提供相容修補後，核對整條依賴鏈，執行完整及 omit-dev audit、
typecheck／相關 unit，並驗實際 electron-builder pack 與受影響的平台／universal
產物；一般 Vite／agent-server build 不能代替打包驗證。完成後移除對應 upstream watch。

<a id="node-gyp-tar"></a>

## build-packaging#10 — node-gyp 的 tar 升級須驗證空快取下載

node-gyp 12.4.0 搭配 tar 8.1.0 下載 headers 時曾在 macOS arm64 回報 `TypeError: extract needs input or file`。node-gyp 維持獨立的 tar 7.5.24 override 以支援下載與 checksum 驗證。app-builder-lib 的解壓路徑採用 tar 8.1.9。已有 headers 快取時會跳過下載路徑。

更換版本後在空的 Electron headers 快取執行 `npm ci`，核對 postinstall 的 headers 下載和原生模組重建。相容版本及解除條件見[上游追蹤](../UPSTREAM_WATCH.md)。

## build-packaging#12 — semver override 須限定相依範圍 · [Decision]

**Decision:** 在 app-builder-lib 和 electron-updater 下使用 `semver@~7.7.3` 選擇器，將符合該範圍的相依更新至 7.8.6。

**Reason:** 兩個父套件宣告的 `~7.7.3` 排除修正版。未限定版本的 `semver` key 會往下套用，也會替換 tiny-async-pool 的 semver 5 和 builder 下 @electron/get 的 semver 6。

**Do not change casually because:** lockfile 有目標版本仍可能與安裝後的實際解析不同。用 `npm ci` 和 `npm run test:unit -- src/package-scripts.test.ts` 核對各消費者載入的版本。父套件涵蓋修正版後，重驗實際解析、pack 和更新版本比較，再移除各自的 override。

<a id="macos-arm64-packaging"></a>

## build-packaging#11 — macOS 發行版僅支援 Apple Silicon · [Decision]

**Decision**：在 `package.json` 的 `build.mac.target` 將 DMG 和 ZIP 都指定為 `arm64`。

**Reason**：兩種下載格式共用相同的架構支援範圍。明確設定可避免 electron-builder 依建置主機的架構決定發行產物。

**Do not change casually because**：調整任一目標的架構就會改變該下載格式支援的 Mac。若調整支援範圍，須同步核對兩種產物與雙語下載說明。
