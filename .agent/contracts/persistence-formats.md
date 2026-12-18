---
type: contract
title: Persistence Formats
related:
  - context/storage
  - context/settings-config
  - context/deployment
  - contracts/process-memory
---

# Persistence Formats

The on-disk artifacts Shelf persists and their layout. Two roots: `<userData>` (Electron per-install dir — the client's source of truth; `-dev` suffix when unpackaged, see `context/settings-config`) and `~/.shelf/` (per-machine server data, addressed via `os.homedir()` so agent-server resolves it identically local or remote, see `context/deployment`). For authoritative shapes this names the source file + TypeScript type rather than duplicating field lists.

## Versioned JSON files

Shelf stores with versioned JSON formats share `src/main/storage/versioned-file.ts` for JSON envelope handling and physical file I/O. The envelope is `{ "schemaVersion": N, "<payloadKey>": ... }`. Domain codecs validate the document and migrate supported older formats in memory. Reads distinguish a missing file from permission, other I/O, and invalid-document failures. Reading never rewrites the source. Writes stage a temporary file in the target directory, then publish it by atomic rename for replacement or by hard link for creation without overwrite. The writer cleans up its temporary file after publication or failure.

The projects codec retains historical `featureNoteDir` values in saved projects and config backups. A missing field reads as null. A saved child value is used only by the checkout deletion guard.

## Autopilot tasks and Web grants

- `<userData>/autopilot-tasks.json` uses envelope version 2 with payload version 2. The payload may contain `assignments` for current Work Note authority and `noteRounds` for immutable Work and reference Note revision snapshots. A pending acceptance records the revision that the Done write should advance. Work and reference Notes stay in the root Markdown repository. Envelope version 1 and unversioned task states with payload version 1 or 2 load in memory. Startup retires empty tasks in memory. The next successful mutation saves the envelope. The authoritative schemas are in `src/main/agent/autopilot-tasks.ts` and `src/shared/note-assignment.ts`.
- `<userData>/projects/<projectId>/web-grants.json` uses `{ "schemaVersion": 1, "origins": ["https://example.com"] }`. An unversioned origin array loads in memory. The next successful write saves the sorted, deduplicated origin array in the envelope. Grants are evaluated per project even when the Web session is shared.
- These two stores and both config-backup stores below preserve the file on an invalid document or unsupported envelope version. Web grant and config-backup reads log the failure and use their empty or unbound defaults. Writes reject the invalid document.

## `<userData>/web-origin-labels.json`

`{ "schemaVersion": 1, "labels": { "https://example.com": "Example" } }` stores app-wide Site names by canonical HTTP(S) origin. A missing file starts empty. An invalid or unreadable file rejects reads and writes, preserving existing data. Config Backup covers Skills and MCP servers, so Site names stays in local app storage.

## `<userData>/search-recents.json`

`{ "schemaVersion": 1, "projectIds": ["latest-id", "earlier-id"] }` stores up to 40 unique canonical project IDs, most recent first. The codec lives in `src/main/storage/search-recents-store.ts`. Reads drop IDs absent from the canonical project repository. A missing file starts empty. Invalid or unreadable files log a warning and start empty. The next successful write publishes the current project list by atomic replacement. Runtime tab IDs stay in memory.

## `<userData>/projects.json`

- **Path**: `<userData>/projects.json`
- **Current format**: versioned envelope with two-space indentation. Authoritative persisted DTO and validation live only in `src/main/projects/project-config-codec.ts`.

  ```json
  {
    "schemaVersion": 6,
    "projects": [
      {
        "id": "opaque-id",
        "name": "Example",
        "cwd": "/repo/example",
        "connection": { "type": "local" },
        "maxTabs": 5,
        "initScript": null,
        "envPlain": {},
        "defaultTabs": [
          { "name": "Terminal" },
          { "name": "Claude", "kind": "agent", "provider": "claude", "sessionId": "agent-example" },
          { "name": "Docs", "kind": "web", "url": "https://example.com" }
        ],
        "quickCommands": [],
        "autopilotCreateWorktrees": true,
        "allowedAgentProviders": ["claude", "codex"],
        "allowConsultation": true,
        "parentProjectId": null,
        "worktreeBranch": null,
        "baseBranch": null,
        "agentViews": { "agent-example": { "provider": "claude", "prefs": {} } }
      }
    ]
  }
  ```

- **Compatibility**: unversioned v0 arrays and v1–v5 envelopes load into canonical v6. Load is read-only and the next successful mutation writes v6. Legacy absent/empty tab lists become one Terminal. A non-null legacy `defaultAgentProvider` becomes the first Agent template regardless of `openAgentOnConnect`; without a provider, that boolean produces no Agent. Legacy Agent defaults, provider session keys and prefs keys all contribute session-keyed records, including unknown/unreferenced providers. Existing session keys are retained; missing keys receive deterministic migration identities. Duplicate owners, malformed data and unsupported versions fail all-or-nothing, preserving the original file.
- **Source of truth**: `src/main/projects/project-config-{file-io,codec,persistence}.ts`. Missing file → canonical `[]`; an existing zero-byte file is malformed, not missing. Writes use same-directory temp + atomic replace. Before a nonempty persisted collection is replaced by canonical empty, the source document is saved to `projects.json.backup.<timestamp>`. The codec removes SSH passwords from that backup if present in the source.
- **SSH connection**: Host is required. User, port, local identity file and idle-shutdown minutes are optional. The codec discards SSH passwords from any supported document and omits them when formatting.
- **Terminal shell**. Project Edit reads and writes optional v6 `terminalShell`, which stores one executable name or absolute target path. Saving a blank value omits the field and restores default resolution. Worktree creation copies the parent's saved value into the child record. Older writers may drop the optional field if they rewrite the file.
- **Sidebar preferences**. Optional booleans `pinned` and child-only `longTermWorktree` default off and are omitted when false. Project array order records manual order. Pinning changes a field while the renderer derives the displayed order.
- **Agent provider policy**. Optional `allowedAgentProviders` contains distinct registry keys. Omission allows all visible providers and an empty array allows none. Independent optional booleans `autopilotCreateWorktrees` and `allowConsultation` default off. Only main projects can enable automatic checkout creation. A child's saved allowlist narrows its parent's current policy. The inherited ceiling is computed at runtime.
- **Policy migration**. The v6 codec unions legacy worker and consultation lists. It disables an enabled role if the new list would expand that role's grants. It also disables automatic creation when its old worker list was absent or empty. Without either legacy list or any prior grant, omission remains unrestricted for ordinary Agent Views and both role toggles remain off.
- **Startup tabs**: `defaultTabs` is non-empty. Agent rows require provider plus a stable sessionId matching `agentViews[sessionId].provider`. Multiple same-provider rows are valid; duplicate session references and dangling/mismatched references reject. Unknown provider ids are preserved but refused at runtime if unavailable. Only this list determines connect-time opening.
- **Agent records**: `agentViews[sessionId]` contains `{ provider, prefs, name? }`. New records store their assigned name. Older records may omit it and retain their existing startup or provider label. A fresh worktree Agent may also carry `pendingWorktreePrefs` with explicit model or effort selections awaiting provider confirmation. After confirmation, main writes the values to `prefs` and removes the pending field in the same save. View references retain metadata and history. Unused View collection clears owned history and then forgets metadata. Current v6 preserves unreferenced legacy metadata and rejects legacy provider maps.
- **Agent preference values**: each record's `prefs` is `AgentPrefs` from `src/shared/types.ts`: `{ model?, effort?, permissionMode?, nativeMode?, nativePermission?, nativeApproval? }`, with string values. Provider-specific initialization stays in the provider; reports update only the addressed stable session. Missing controls do not implicitly delete saved values.

- **Codex preference migration**: v0/v1/v2 `permissionMode` converts to profile/approval: `default` → `:workspace` / `on-request`, `plan` → `:read-only` / `never`, `bypassPermissions` → `:danger-full-access` / `never`. Existing native values win, then the legacy field is removed; no `nativeMode` is inferred. Unknown legacy values reject; v3–v6 reject legacy Codex permission fields. Conversion occurs at versioned load before record migration; other providers remain unchanged.
- **Explicit intent**: Codex capabilities carry `confirmedPrefs`; only that patch persists. An empty patch displays effective defaults without pinning them. Profiles and approval remain independent; structured granular approval is runtime-only, never serialized into a string preference.

## `<userData>/settings.json`

- **Path**: `<userData>/settings.json`
- **Format**: Two-space JSON with envelope `{ "schemaVersion": 1, "settings": { ... } }`. The payload follows `AppSettings` in `src/shared/types.ts`.
- **Local Windows terminal shell**. Settings → General writes `localWindowsTerminalShell` as `auto`, `pwsh`, `powershell` or `cmd`. Loading a missing or invalid stored value uses `auto`. The preference applies when a new Local Windows terminal has no project override.
- **Notes Trash retention**. Settings → General writes `notesTrashRetentionDays` as a positive whole number of 24-hour days. Fresh profiles and ordinary legacy settings without this field use 30 days. After malformed Config recovery, the `settings.json.corrupt.*` backup keeps automatic expiry paused across restarts while the field is absent. An invalid value also pauses expiry. Saving a valid value restores the policy.
- **Agent Profiles**. `agentProfiles` contains records with stable `id`, globally unique trimmed case-insensitive `name`, registry `provider`, `worker` and `consultant` booleans and optional nonblank `model`, `effort` and `description`. `codexWorkerPermission` independently sets the sandbox for new Codex workers.
- **Migration**. Both unversioned settings and v1 migrate old provider defaults before field filtering. Matching trimmed model and effort pairs produce one shared profile. Differing pairs produce separate role profiles. A permission-only Codex entry sets the sandbox without creating a profile. An explicit `agentProfiles: []` is authoritative. The next successful save atomically writes canonical v1 fields. Unsupported versions preserve the original and stop startup. Malformed JSON follows the corrupt-file backup flow.
- **Legacy model settings**. Loading either format ignores `providerModels`. The next successful save omits the retired field.
- **Owner**: `src/main/settings-store.ts`.
- **Retired data**: The upgrade leaves former PM note and history files in place. Shelf stops loading and migrating them. Agent history still reads historical Telegram source and attachment metadata.

## `<userData>/logs/{mem,mem-summary}/YYYYMMDD.log` — retained memory diagnostics

- **Paths**: `<userData>/logs/mem/YYYYMMDD.log` and `<userData>/logs/mem-summary/YYYYMMDD.log`, using local calendar dates.
- **Line format**: `<writer ISO timestamp> [<LEVEL>][<tag>] <JSON payload>`; one append-only record per line.
- **`mem` payload**: `MemorySourceRecord` from `src/main/process-memory-manager.ts` — `{ receivedAt, sourceId, source?, accepted, reason?, report }`. Successful `report` values contain every attributed process row; failed and rejected attempts remain explicit records.
- **`mem-summary` payload**: the exact `ProcessMemorySummary` object cached for hydration and pushed to renderer on that 30-second tick. Its authoritative shape is `src/shared/process-memory.ts`; see `contracts/process-memory`.
- **Retention**: both named channels keep 30 days. `src/shared/channel-log.ts` owns the policies; `src/main/channel-log.ts` owns daily rotation and cleanup at initialization and the first write of each new day.

## `<userData>/projects/<projectId>/` — per-project dir

- **Path**: `<userData>/projects/<projectId>/`
- **Source of truth**: `src/main/project-storage.ts` (`projectDir(id)` / `ensureProjectDir(id)` / `removeProjectStorage(id)`). Project deletion removes this tree and the Project-scoped entries in the record repository (see `context/storage` storage#1). `<projectId>` matches the `id` in `projects.json`.
- **Format**: a file tree —

  ```
  projects/<projectId>/
  ├── notes/<noteId>.md     ← existing Markdown user notes (compatibility format)
  ├── images/<uuid>.<ext>   ← note image attachments (png/jpg/jpeg/gif/webp/bmp)
  └── consultations/<uuid>.json ← undismissed consultation records
  ```

  - `notes/<noteId>.md`: legacy user notes are migration inputs and retain their Markdown files and IDs.
  - `images/<uuid>.<ext>`: legacy attachment bytes read during Project record import.
  - `consultations/<uuid>.json`: main writes a consultation's `snapshot`, ordered raw `history`, and optional model/effort `prefs` by atomic replacement. The durable owner key is `(projectId, ownerAgentViewId)`. Main replaces `ownerTabId` on attachment. Dismissal, permanent View removal, and Project removal delete local records and attempt cleanup of the target's matching Shelf context pointer. Provider runtimes own the native conversation data.
  - An optional `delivery` holds the frozen `content`, `state`, optional `model`, elapsed `duration` in seconds as a decimal string, and FIFO `sequence`. Before dispatch, main replaces `status: "unsent"` with `status: "in-flight"`. Attachment restores only explicit unsent deliveries for the durable owner in ascending sequence order. An interrupted in-flight record becomes manual review and its delivery is cleared. Legacy snapshot state and review flags carry no replay intent.

## `<userData>/agent-message-board/` — Shared record repository

The legacy repository reads both unversioned Board records and v1 envelopes `{ "schemaVersion": 1, "record": … }`. The codec validates the complete payload and matches its ID to the filename. Legacy Project records are migration inputs and are removed with their source Project. App Board records retain instance-wide read access and stay outside config backup and Project cleanup.

### Legacy Project record import

The standalone migration reads Board JSON and v1 envelopes from `agent-message-board/` and legacy Markdown from each source Project's `notes/<noteId>.md`. It resolves ownership from a canonical Project snapshot and imports only Project records within the selected root. Each call to `importLegacy(rootProjectId, record, images)` receives the original record identity and provenance. Image filenames resolve against the source Project's `images/` directory, with the bytes passed separately. The importer owns atomic publication, initial revision, retry identity and destination conflicts.

The migration reader accepts LF and CRLF frontmatter with an optional leading UTF-8 BOM. It slices the body from the original text. Malformed header lines, unsupported fields and invalid attachment lists block migration so cleanup cannot proceed with an incomplete record.

Root-level validation rejects ambiguous record IDs before publishing. A shared Board file that cannot be decoded blocks discovery because its ownership is unknown. Per-record attachment and import failures are reported together, and any successful imports may be encountered again on retry. The migration only reads legacy sources. See [storage#7](../context/storage.md#storage7--legacy-project-records-migrate-by-root--decision) for the cutover and cleanup gate.

## Root project Markdown note repository

`createMarkdownNoteRepository(userDataDir)` takes Main's existing user-data directory. Its operations take the authorized root project ID resolved by the caller. It stores entries in `projects/<rootProjectId>/notes/<id>-<creation-title-slug>/note.md`. The slug uses lowercase ASCII letters, digits and underscores, with `note` as the fallback. Renaming a title keeps the original directory. Existing flat Markdown files in `notes/` belong to the legacy repository.

The YAML frontmatter fields are `id`, `title`, `rootProjectId`, `origin`, `source`, `category`, `isDone`, `revision`, `images`, `createdAt`, and `updatedAt`. The text following the closing delimiter is the Markdown body. Relative image links use `./images/<filename>`. Each Note owns its `images/` directory. Creation can publish image bytes with the Note. For an existing Note, call `writeImage(rootProjectId, id, filename, bytes)` before adding the filename to the metadata and linking it in the body. Image writes require unused filenames. Removing metadata or Markdown references retains the image bytes. Managed directories and files reject symbolic links.

`list(rootProjectId)` returns notes ordered by descending update time, then ID. `get(rootProjectId, id)` and `update(rootProjectId, id, patch)` return null for missing IDs. Update accepts `expectedRevision` and edits to title, completion, image references and body. Body edits may set the whole body, append text, or replace a string that occurs exactly once. New bodies and body edits allow up to 200,000 JavaScript string code units. A successful update returns `{ ok: true, note }` with the next revision. A stale revision returns `{ ok: false, code: 'revision_conflict', currentRevision }`. Repository instances in the Main process share a per-root write queue.

`importLegacy(rootProjectId, record, images)` accepts Project-scoped `BoardRecord` values and a map of attachment filenames to bytes matching the record's image references. It preserves the supplied body verbatim and carries forward the source, origin, ID, category, timestamps and completion state. Missing completion and image metadata default to false and an empty array. Revision starts at 1. A single directory rename publishes each import with its image files and a `.legacy-import` receipt. A retry with the same input and intact imported images succeeds without replacing the destination, including after later edits. Changed input and destinations without matching receipts fail explicitly so callers can retain the source. Legacy discovery, authorization and source retirement belong to the caller.


The root service publishes `notes/.legacy-cutover-v1` with the root ID followed by a newline after the entire legacy import succeeds. The marker survives individual Note moves or deletions. The service gates access on this marker and retains legacy inputs through import and retries.

Before canonical Project removal, Main atomically writes one `project-storage-cleanup-v1/<projectId>.json` intent per authorized member. Each intent carries `{ id, rootId }` from the current Project snapshot. An orphan with missing ancestry can carry `{ id, rootId: id, orphan: true }` only when its Notes, images, Trash and legacy Project Board are empty. Recovery checks that invariant again before removing storage. After the config commit, Main clears each intent after its local cleanup succeeds. After restart, a live ID or unavailable config prevents deletion. Failed local cleanup keeps its intent for retry.

### Root project Notes Trash

`moveToTrash(rootProjectId, id, expectedRevision)` renames the whole managed directory to `projects/<rootProjectId>/trash/<13-digit Unix milliseconds>__<original folder name>/` with the original revision. The prefix supplies `trashedAt` in the Trash projection. Repository list and image reads resolve the active directory. `listTrash` and `readTrashImage` read the Trash directory under the same root queue. An undated entry may be restored or manually purged, and automatic expiry skips it.

`restoreFromTrash` advances the revision before renaming back to the original folder name. Consumers reload the Trash entry after a failed restore because the revision write may already have succeeded. Both transfers accept the same revision conflict response as active writes and return null for a missing source. `moveBatchToTrash` applies targets in order under one queue slot.

Main checks the owning IPC frame and resolves the canonical root. Manual purge takes a revision snapshot, requests native confirmation, and revalidates the frame, root and revisions before deletion. Empty Trash uses the snapshot taken before confirmation. The MCP tools `shelf_move_note_to_trash` and `shelf_restore_note` accept only `id` and `expectedRevision`; the trusted Main View binding supplies the root and Parent capability.

The root queue also serializes retention and manual purge. A pending `.purge-<32 lowercase hex digits>` directory records a committed deletion. Shelf retries removal during the retention sweep, and a partially removed folder stays outside both active and Trash views. The sweep runs at startup and hourly for roots with a committed cutover marker. It never initiates legacy import. See [storage#8](../context/storage.md#storage8--trash-shares-the-root-notes-queue--decision).

## `<userData>/skills/` — Agent Skills plugin tree

- **Path**: `<userData>/skills/`
- **Format**: a Claude **plugin root** (source of truth; main-only controls are excluded from projection). File tree:

  ```
  skills/
  ├── .claude-plugin/plugin.json     ← { "name": "shelf-skills" } (Shelf-ensured scaffold)
  └── skills/<name>/
      ├── SKILL.md                    ← user-authored markdown; <name> = folder = identity
      ├── .locked                     ← optional marker: skill locked against AGENT edits
      ├── .disabled                   ← optional marker: excluded from consumption
      └── .shelf-command.json         ← optional portable registration; source-only control
  ```

  - `<name>` is kebab-case (`^[a-z0-9]+(?:-[a-z0-9]+)*$`) and equals the folder name. The frontmatter `name:` is authoritative; the folder is renamed to match on save.
  - `SKILL.md`: opaque user markdown written verbatim. The store only parses `name` / `description` from its YAML frontmatter (lenient regex for the list view; strict `js-yaml` validation at save time to reject frontmatter Copilot would silently skip).
- **Source of truth**: `src/main/skills-store.ts` (types `SkillMeta` / `SkillUpdateResult`). Note the deliberate two-layer `skills/skills/` nesting (outer = plugin root, inner = skill collection) — must not be collapsed.
- **Command registration**: `src/main/skill-commands.ts`; source API/schema in [skill-commands](skill-commands.md). Metadata follows whole-skill rename/delete and validated Backup/Import, but is reserved from aux APIs and excluded with its staging files from consumption copies/hashes. The registration preserves a legacy slash alias. The canonical slash command is derived at runtime without writing a sidecar.
- **GitHub directory import**: `skills:github-preview(url: string) → { id, name, description?, files }` and `skills:github-import(id: string) → name` reject failures through IPC. Preview IDs belong to the requesting renderer, expire after ten minutes, and refer to its latest preview. Input is a public `https://github.com/<owner>/<repo>/tree/<ref>/<directory>` link. Percent-encode slashes inside the ref. Confirmation persists a local skill directory named for the `SKILL.md` frontmatter, with no link or credentials stored. The authoritative preview type is `src/shared/skill-github-import.ts`. See [skills#20](../context/skills.md#skills20--github-import-publishes-a-verified-directory-once--decision).

## `<userData>/app-instance-id`

- **Path**: `<userData>/app-instance-id`
- **Format**: a single line — one UUID (`crypto.randomUUID()`) + trailing newline. Plain text, not JSON.
- **Source of truth**: `src/main/app-instance-id.ts` (`getAppInstanceId()`). Generated once, persisted, cached in-process; survives restarts/updates, regenerates only on reinstall / userData wipe. Because it lives in `<userData>`, dev/test/prod each get a distinct id. Used as `<appId>`, the namespace for per-app projections under `~/.shelf/apps/<appId>/`.

## Other `<userData>` app-global files

- `runtime-cache/<targetId>/…` — host-side cache of extracted Node + CLI binaries per arch×libc target. Source: `src/main/agent/deploy-layout.ts` (`cacheDir` / `cachedNodeBin` / `cachedClaudeBin` / `cachedCopilotBin`).
- `mcp-servers.json` — app-level MCP servers. **Keyed object** `Record<name, McpServerBlock>` (NOT an array, NOT wrapped in `mcpServers`): `{ "<name>": {type:'stdio',command,args?,env?} | {type:'http',url,headers?} }`. Name is the key. Stored opaque — `env`/`headers` may hold literal tokens or `${VAR}` refs (resolved later on the worker). Types + validators: `src/shared/mcp.ts`. CRUD: `src/main/mcp-store.ts`. See `context/mcp` (mcp#3).
  Shelf authoring reserves the exact lowercase name `shelf`: add, rename into that name, and Backup Import reject it. Import listings retain the item with `valid:false` and an explanation. Schema reads still accept legacy entries for display, same-name editing, rename-away, removal, and preservation when importing other items; provider loading is unchanged. Prefixes such as `shelf-tools` remain allowed. See `context/mcp` (mcp#11).

## `<userData>/config-backup.json` — config-backup binding

- **Path**: `<userData>/config-backup.json`
- **Format**: `{ "schemaVersion": 1, "binding": { "remoteUrl": "https://example.com/backup.git", "machineLabel": "work-mac" } }`. An unversioned `ConfigBackupBinding` object loads in memory and the next successful save wraps it. Git handles authentication for `remoteUrl`. The `machineLabel` is the display name for this machine's branch.
- **Source of truth**: `src/main/config-backup/binding-store.ts`。**機器本地、永不進任何備份 payload**（描述「本機備份去哪」，是機器特定的，備份它會循環且洩漏 remote URL）。缺檔 = 未綁定。見 `context/config-backup` config-backup#1/#3。

## `<userData>/config-backup-intent.json` — Backup checklist intent

- **Format**：`{ "schemaVersion": 1, "ids": ["skill:example"] }`，記錄上一次成功 Backup 選取的 item ids（`skill:<name>` / `mcp:<name>`）。無版本的字串陣列可直接載入，下次成功寫入時才加上封套。
- **Source of truth**：`src/main/config-backup/intent-store.ts`。只用來預勾下次 checklist；它不是 remote inventory，也不讓未勾選項目產生刪除語意。沒有 saved Backup binding 時 `list()` 不回傳 intent。
- **Scope**：機器本地、永不進 payload。只有 Backup 成功（包含內容已相同、無需 push）後才更新。

## `<userData>/config-backup-repo/` — side-car git clone

- **Path**: `<userData>/config-backup-repo/`（一個一般 git clone，非 bare）
- **用途**：config-backup 的 transport cache。git **只**在這裡操作，永不包住 live 資料夾。可丟棄、隨時可刪（下次操作會重新 clone/fetch）。Backup 與 Import 共用此 clone，所以所有操作由 process-local lock 序列化；Import source 另 export 到 operation temp dir，不把此 working tree/index 當 pinned view。
- **Source of truth**: `src/main/config-backup/side-car.ts`（`simple-git`）。每台機器一個 `backup/<app-instance-id>` 分支，分支的 working-tree payload layout：

  ```
  <repo root>@backup/<app-instance-id>/
  ├── skills/<name>/…            ← 鏡射 <userData>/skills/skills/<name>/（整包，binary-safe）
  ├── mcp-servers.json           ← keyed object，只含備份時勾選的 server（verbatim block）
  └── machine.json               ← { appInstanceId, machineLabel }（BackupMachineManifest）— 給 Import 來源選單顯示 label
  ```

  layout 常數是 Skills/MCP 兩端共用的單一真相源（`REPO_SKILLS_DIR` / `REPO_MCP_FILE` / `REPO_MACHINE_MANIFEST`，`src/shared/config-backup.ts`）。Backup 的 selected Skill 取代同名整個目錄，selected MCP 取代同名 block；未選 remote payload 與不相關路徑不動。Import source revision token 只存在 process memory，綁定 remote URL + fetched commit，不持久化。`.locked` / `.disabled` 與 binding、intent、app identity 都不進 portable payload。見 `context/config-backup`、`architecture/config-backup`。

## `~/.shelf/apps/<appId>/skills/` — per-app skills projection

- **Path**: `os.homedir()/.shelf/apps/<appId>/skills/` (`<appId>` = `app-instance-id`)
- **Format**: a **whole-tree mirror** of `<userData>/skills/` (same plugin layout above). Shelf stages the replacement in sibling `skills.staging/` and publishes the new tree at `skills/`, keeping `skills.previous/` until root protection succeeds. POSIX projections remove write bits from files and directories. The `<userData>` source remains authoritative. A sibling `~/.shelf/apps/<appId>/.heartbeat` lease file is touched on projection so the agent-server cleanup sweep doesn't reclaim a just-projected dir.
- **Source of truth**: `src/main/skills-projection.ts` (`localSkillsTarget` / `projectSkillsLocal`). This is the L2 (local) transport; L3 swaps the fs copy for scp/docker cp/wsl, with a versioned content-and-executable-status `.synced` sentinel gating remote re-sync (`hashSkillsTree`). The agent-server always reads this path with zero local/remote branching (see `context/deployment` deployment#1).

## `~/.shelf/apps/<appId>/mcp-servers.json` — per-app MCP config projection

- **Path**: `os.homedir()/.shelf/apps/<appId>/mcp-servers.json` — the落點由 SHARED `shelfPlacement('mcp', {appId})` 決定(`src/shared/shelf-paths.ts`),placement 端與讀取端共用同一規則。
- **Format**: a copy of `<userData>/mcp-servers.json` (same keyed-object schema above). **UNLIKE skills 投影樹**:agent-server 不讓 SDK 自動讀,而是 session-create 時**讀+解析**這份檔組成 SDK `mcpServers` 參數(`src/agent-server/providers/mcp-config.ts`)。`${VAR}` 在此對 worker env 展開。
- **Source of truth**: local = `src/main/mcp-projection.ts` (`projectMcpLocal`);remote = `src/main/mcp-remote.ts` (`syncMcpForConnection`) 經 type-declared transport(`architecture/transport`)。app-dir `.heartbeat` lease 由 deploy 持有(`context/mcp` mcp#6)。

## `~/.shelf/apps/<appId>/projects/<projectId>/shell-history/` — target-local shell history

- **Path**: the home directory of the host running the initial shell, with separate `zsh` and `bash` files under `shell-history/`.
- **Format**: native shell-owned history content. Shelf chooses and protects the namespace but does not parse, mirror, merge, or synchronize entries.
- **Source of truth**: `src/main/terminal-runner/history-path.ts`. Zsh uses the app-level immutable shim `~/.shelf/apps/<appId>/shell-init/zsh/v2/.zshenv` and Bash uses `~/.shelf/apps/<appId>/shell-init/bash/v1/bashrc`. Upgrading the shim leaves earlier versions and project history paths in place. Session values travel in the launch environment.
- **Lifecycle**: same-project tabs reuse the namespace. Project deletion tears down owned sessions before best-effort target removal; failures retain only a current-process retry snapshot. PowerShell, `sh`, and other runners do not create this history contract.

## `~/.shelf/agent-context/<sessionId>.json` — agent session context

- **Path**: `os.homedir()/.shelf/agent-context/<sessionId>.json` (keyed by sessionId, not projectId)
- **Format**: single JSON object — `PersistedContext` (`src/agent-server/context-store.ts`): `{ sessionId, provider, updatedAt, modelMessages?, totalInputTokens?, totalOutputTokens?, model?, lastResponseId?, lastSdkSessionId? }`. `lastSdkSessionId: null` is the explicit "cleared" sentinel.
- **Source of truth**: `src/agent-server/context-store.ts` (`loadContext` / `saveContext` / `deleteContext`). Written atomically (tmp + rename) by `wrapSendForContext`, including capability-time native session pointers. Lives on the agent host. Startup does not delete pointers by age or sweep other sessions; the target-wide directory lacks a complete ownership inventory. Explicit clear remains supported; temporary contexts also remain until explicit cleanup. This does not guarantee that a provider retains its own native history indefinitely.

## `<userData>/agent-history.sqlite` — Shelf UI history

- Main owns the SQLite database and opens it with WAL, NORMAL synchronization and a 5-second busy timeout. Schema version 1 is recorded in `PRAGMA user_version`.
- `messages` stores JSON renderer payloads in rows keyed by `db_id`. A unique `(session_id, msg_id)` constraint updates dirty snapshots in place. The `(session_id, timestamp, db_id)` index supports bounded latest reads in chronological order, with insertion order breaking timestamp ties.
- Optional `inputMessage: AgentInputMessage` preserves source, content, attachment metadata and reply requirements. Optional `exitInterrupted: true` marks a display snapshot of an interrupted reply or thinking stream. Both fields are renderer metadata. Session context and provider-native transcripts have their own stores.
- `meta.idb_migrated` (key/value entry with value `'1'`) records migration completion. Before marking it, the main renderer reads legacy IndexedDB v4/v5 rows by `dbId` in bounded batches and excludes sessions present in `pending-cleanup`. Idempotent import preserves existing SQLite snapshots. The renderer requests deletion of `shelf-agent-history` after completion. Fresh profiles mark completion without opening IndexedDB. Pre-v4 data follows the historical clean-break policy.
- `project_cleanup` records session ownership before Project config deletion. Main clears the affected messages after commit and reconciles interrupted removals against canonical ownership on startup. During legacy migration, recorded removals remain available until the completion marker commits.

## `~/.shelf/agent-server/<version>/` — deployed runtime (remote/local)

- **Path**: `<base>/.shelf/agent-server/<version>/` where `<base>` is the connection home (`~` for SSH, `/root` for Docker)
- **Format**: version-keyed (shared across apps, dedups the large binaries) file tree:

  ```
  agent-server/<version>/
  ├── node          ← pinned Node binary (glibc only; omitted for musl)
  ├── index.mjs     ← agent-server esbuild bundle
  ├── <provider>    ← optional provider-specific runtime payload
  └── .deployed     ← completion sentinel, written LAST
  ```

  The `.deployed` sentinel is written only after every expected payload file lands; redeploy is skipped only when the sentinel **and** all expected files are present (`needsDeploy`). A provider with a null runtime binding expects only the base runtime (`node` where applicable + `index.mjs`) and still follows the same deploy/sentinel contract.
- **Source of truth**: `src/main/agent/deploy-layout.ts` (`deployRoot` / `remoteFilePath` / `DEPLOY_FILES` / `deployFilesFor`). Remote paths are always POSIX (never `path.join`). See `context/deployment` deployment#2.

## `<userData>/metrics.sqlite` — Performance Metrics

Main opens the local WAL database with the shared SQLite migration helper. Schema version 1 defines three timestamp-indexed tables. All timestamps use epoch milliseconds and durations use milliseconds.

| Table | Fields |
|---|---|
| `agent_turns` | `ts`, `provider`, `provider_version`, `model`, `effort`, `connection_type`, `role`, `app_version`, nullable `wake_ms`, `first_event_ms`, `first_text_ms`, `total_ms`, `permission_wait_ms`, `outcome`, `tool_calls`, nullable `input_tokens` and `output_tokens` |
| `agent_lifecycle` | `ts`, `event`, `provider`, `provider_version`, `connection_type`, `role`, `app_version`, nullable `duration_ms`, `outcome`, nullable `error_kind` |
| `memory_samples` | `ts`, `app_kib`, `runtime_kib`, `agents_kib`, `by_provider_json`, `provider_sessions_json`, `active_tabs`, `app_version` |

Turn indexes also cover `(provider, model, effort, ts)` and `(app_version, provider, ts)`. Roles are `view`, `worker`, and `consultant`. Connections are `local`, `ssh`, `docker`, and `wsl`. Turn outcomes are `ok`, `error`, and `aborted`. Lifecycle outcomes are `ok` and `error`, with coarse failure kinds `transport`, `initialization`, or `auth`. Lifecycle events are `cold_start`, `wake`, `hibernate`, `reconnect`, `disconnect`, and `init_error`.

Latency distributions use successful turns, with P50 and P95 interpolated over present values. Success counts all outcomes. Output rate uses reported output tokens and elapsed generation time after first visible text. Permission wait is measured across overlapping requests and excluded from turn total and phase offsets. An empty effort represents the provider default. The bundled runtime pins supply provider versions.

Memory samples aggregate fresh sources every five minutes. Runtime covers dispatcher memory, and Agents covers exec and provider processes. The JSON fields contain aggregate KiB by provider and the provider session count and peak session size at each sample. Range and App Version apply to memory. The connection and role dimensions apply to turns and lifecycle events.
