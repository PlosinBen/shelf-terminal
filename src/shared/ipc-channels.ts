export const IPC = {
  SEARCH_EVERYWHERE_OPEN: 'search-everywhere:open',
  SEARCH_EVERYWHERE_REPORT: 'search-everywhere:report',
  SEARCH_EVERYWHERE_SNAPSHOT: 'search-everywhere:snapshot',
  SEARCH_EVERYWHERE_CHANGED: 'search-everywhere:changed',
  SEARCH_EVERYWHERE_JUMP: 'search-everywhere:jump',
  SEARCH_EVERYWHERE_NAVIGATE: 'search-everywhere:navigate',
  SEARCH_EVERYWHERE_CONFIRM: 'search-everywhere:confirm',
  PROJECT_WINDOW_OPEN: 'project-window:open',
  PROJECT_WINDOW_FOCUS: 'project-window:focus',
  PROJECT_WINDOW_RETURN: 'project-window:return',
  PROJECT_WINDOW_CAPTURE: 'project-window:capture',
  PROJECT_WINDOW_CAPTURED: 'project-window:captured',
  PROJECT_WINDOW_RESTORE: 'project-window:restore',
  PROJECT_WINDOW_READY: 'project-window:ready',
  PROJECT_WINDOW_BOOT: 'project-window:boot',
  PROJECT_WINDOW_CHANGED: 'project-window:changed',
  PROJECT_CHANGED: 'project:changed',
  WINDOW_CONFIRM_RELOAD: 'window:confirm-reload',
  WINDOW_SYSTEM_RESUMED: 'window:system-resumed',
  WEB_SWITCH_TAB: 'web:switch-tab',
  // Renderer → Main (invoke)
  PTY_SPAWN: 'pty:spawn',
  PTY_ATTACH: 'pty:attach',
  PTY_KILL: 'pty:kill',
  PROJECT_GET_ALL: 'project:get-all',
  PROJECT_ADD: 'project:add',
  PROJECT_UPDATE: 'project:update',
  PROJECT_DELETE: 'project:delete',
  PROJECT_RETRY_CLEANUP: 'project:retry-cleanup',
  PROJECT_REORDER: 'project:reorder',
  PROJECT_VALIDATE_DIRS: 'project:validate-dirs',

  // File upload (paste/drag) — generic across local/SSH/WSL/Docker
  FILE_UPLOAD: 'file:upload',
  FILE_CLEAR_UPLOADS: 'file:clear-uploads',
  FILE_UPLOADS_SIZE: 'file:uploads-size',

  // Generic dialog from renderer
  WORKER_AUTHORIZATION_RESULT: 'worker-authorization:result',
  DIALOG_WARN: 'dialog:warn',
  DIALOG_CONFIRM: 'dialog:confirm',

  // Renderer → Main (send, no response)
  PTY_INPUT: 'pty:input',
  PTY_RESIZE: 'pty:resize',
  PTY_MUTE: 'pty:mute',

  // Settings
  SETTINGS_LOAD: 'settings:load',
  SETTINGS_SAVE: 'settings:save',
  SETTINGS_CHANGED: 'settings:changed',

  // Connector (unified)
  CONNECTOR_LIST_DIR: 'connector:list-dir',
  CONNECTOR_HOME_PATH: 'connector:home-path',
  CONNECTOR_CHECK: 'connector:check',
  CONNECTOR_ESTABLISH: 'connector:establish',
  CONNECTOR_AVAILABLE_TYPES: 'connector:available-types',

  // Connector — type-specific operations
  SSH_REMOVE_HOST_KEY: 'ssh:remove-host-key',
  SSH_SERVERS: 'ssh:servers',
  WSL_LIST_DISTROS: 'wsl:list-distros',
  DOCKER_LIST_CONTAINERS: 'docker:list-containers',

  // Git
  GIT_REVIEW: 'git:review',
  GIT_BRANCH_LIST: 'git:branch-list',
  GIT_CHECK_DIRTY: 'git:check-dirty',
  GIT_CHECKOUT: 'git:checkout',
  GIT_WORKTREE_ADD: 'git:worktree-add',
  WORKTREE_LEGACY_CHECKOUT_FILES: 'worktree:legacy-checkout-files',
  GIT_WORKTREE_REMOVE: 'git:worktree-remove',
  GIT_BRANCH_MERGED: 'git:branch-merged',

  // renderer→main: lock + ff-only merge-back (the atomic "check main → ff" step).
  // Finish/abandon are user-initiated in the renderer (#lifecycle); only this
  // git step crosses to main.
  WORKTREE_SOURCE: 'worktree:source',
  WORKTREE_RECONCILE: 'worktree:reconcile',
  WORKTREE_LIFECYCLE: 'worktree:lifecycle',
  WORKTREE_PREFS_QUERY: 'worktree:prefs-query',
  WORKTREE_PREFS_CANCEL: 'worktree:prefs-cancel',
  WORKTREE_PREFS_SNAPSHOT: 'worktree:prefs-snapshot',
  WORKTREE_FINISH_MERGE_BACK: 'worktree:finish-merge-back',
  // agent proposal → renderer only. The user still commits in the dialog/gate.
  WORKTREE_PROPOSE_CREATE: 'worktree:propose-create',
  WORKTREE_PROPOSE_FINISH: 'worktree:propose-finish',

  // Notes (per-project markdown scratch pad — multiple notes per project)
  NOTES_LIST: 'notes:list',
  ROOT_NOTES_LIST: 'notes:list-root',
  ROOT_NOTES_GET: 'notes:get-root',
  ROOT_NOTES_CHANGED: 'notes:root-changed',
  AGENT_HISTORY_LOAD_LATEST: 'agent-history:load-latest',
  AGENT_HISTORY_SAVE_DELTA: 'agent-history:save-delta',
  AGENT_HISTORY_CLEAR_SESSION: 'agent-history:clear-session',
  AGENT_HISTORY_MIGRATION_STATUS: 'agent-history:migration-status',
  AGENT_HISTORY_IMPORT_BATCH: 'agent-history:import-batch',
  AGENT_HISTORY_COMPLETE_MIGRATION: 'agent-history:complete-migration',
  AGENT_BOARD_LIST: 'agent-board:list',
  AGENT_BOARD_GET: 'agent-board:get',
  NOTES_GET: 'notes:get',
  NOTES_CREATE: 'notes:create',
  NOTES_QUICK_CREATE: 'notes:quick-create',
  NOTES_UPDATE: 'notes:update',
  NOTES_DELETE: 'notes:delete',
  NOTES_DELETE_ALL_DONE: 'notes:delete-all-done',
  NOTES_SAVE_IMAGE: 'notes:save-image',
  NOTES_READ_IMAGE: 'notes:read-image',

  // Skills (app-level Agent Skills — one folder per skill under userData)
  SKILLS_LIST: 'skills:list',
  SKILLS_GET: 'skills:get',
  SKILLS_EDITOR_READ: 'skills:editor-read',
  SKILLS_EDITOR_SAVE: 'skills:editor-save',
  SKILLS_CREATE: 'skills:create',
  SKILLS_GITHUB_PREVIEW: 'skills:github-preview',
  SKILLS_GITHUB_IMPORT: 'skills:github-import',
  SKILLS_UPDATE: 'skills:update',
  SKILLS_DELETE: 'skills:delete',
  SKILLS_SET_LOCKED: 'skills:set-locked',
  // Enable/disable a skill's MOUNT (present `.disabled` marker = excluded from the
  // projected/synced tree). UNLIKE set-locked, this runs the full onSkillsChanged
  // pipeline (re-project + remote re-sync + hot-reload) — see ipc/skills.ts.
  SKILLS_SET_DISABLED: 'skills:set-disabled',
  // Aux files inside a skill folder (scripts/reference docs — NOT SKILL.md, which
  // goes through SKILLS_GET/UPDATE). Mirror the skills-store aux-file fns.
  SKILLS_LIST_FILES: 'skills:list-files',
  SKILLS_READ_FILE: 'skills:read-file',
  SKILLS_WRITE_FILE: 'skills:write-file',
  SKILLS_DELETE_FILE: 'skills:delete-file',
  // main→renderer: app-level skills changed (by the manager UI OR the agent
  // bridge) — the SkillsView refetches its list. See skills-sync.ts.
  SKILLS_CHANGED: 'skills:changed',

  // MCP (app-level external MCP servers — single mcp-servers.json under userData)
  MCP_LIST: 'mcp:list',
  MCP_GET: 'mcp:get',
  MCP_ADD: 'mcp:add',
  MCP_UPDATE: 'mcp:update',
  MCP_REMOVE: 'mcp:remove',
  // main→renderer: app-level MCP config changed — the settings view refetches.
  // Sibling of SKILLS_CHANGED; see mcp-sync.ts.
  MCP_CHANGED: 'mcp:changed',

  // Config Backup (App-Level Config Backup & Copy — per-machine git branch)
  CONFIG_BACKUP_GET_BINDING: 'config-backup:get-binding',
  CONFIG_BACKUP_SAVE_SETTINGS: 'config-backup:save-settings',
  CONFIG_BACKUP_LIST: 'config-backup:list',
  CONFIG_BACKUP_COMPARE: 'config-backup:compare',
  CONFIG_BACKUP_PREVIEW: 'config-backup:preview',
  CONFIG_BACKUP_RUN: 'config-backup:run',
  CONFIG_BACKUP_LIST_SOURCES: 'config-backup:list-sources',
  CONFIG_BACKUP_LIST_IMPORT_ITEMS: 'config-backup:list-import-items',
  CONFIG_BACKUP_APPLY_IMPORT: 'config-backup:apply-import',

  // Logs
  LOGS_CLEAR: 'logs:clear',
  LOGS_SIZE: 'logs:size',

  // In-page find (renderer→main: drive webContents.findInPage for DOM-based
  // tabs — agent / web — where there's no xterm SearchAddon). Terminal tabs
  // keep using the xterm addon. See SearchBar.
  WINDOW_FIND: 'window:find',
  WINDOW_STOP_FIND: 'window:stop-find',
  // main→renderer: forwarded 'found-in-page' result (active ordinal + match count)
  WINDOW_FIND_RESULT: 'window:find-result',

  // Web session (login surface + agent web.fetch management)
  WEB_LIST_SESSIONS: 'web:list-sessions',
  WEB_DELETE_SESSION: 'web:delete-session',
  WEB_LIST_DOWNLOAD_GRANTS: 'web:list-download-grants',
  WEB_REVOKE_DOWNLOAD_GRANT: 'web:revoke-download-grant',
  WEB_LIST_GRANTS: 'web:list-grants',
  WEB_LIST_ORIGIN_LABELS: 'web:list-origin-labels',
  WEB_SET_ORIGIN_LABEL: 'web:set-origin-label',
  WEB_REVOKE_GRANT: 'web:revoke-grant',
  // web.fetch per-origin permission popup (main→renderer request, renderer→main resolve)
  WEB_PERMISSION_RESOLVE: 'web:permission-resolve',
  // main→renderer: a pending web-permission was resolved (response /
  // timeout) → dismiss the local popup.
  // browser_open per-call confirm popup (Open/Deny only — never remembered).
  WEB_BROWSER_OPEN_RESOLVE: 'web:browser-open-resolve',
  // main→renderer: a pending browser-open was resolved elsewhere (timeout) →
  // dismiss the local popup.
  // main→renderer: open a Web tab navigated to a URL (post-approval).
  WEB_OPEN_TAB: 'web:open-tab',

  // App-wide external URL intent gate. Main owns validation, queueing, and the
  // selected clipboard/default-app side effect; renderer only presents and resolves.
  EXTERNAL_URL_INTENT_REQUEST: 'external-url-intent:request',
  EXTERNAL_URL_INTENT_SUBMIT: 'external-url-intent:submit',
  EXTERNAL_URL_INTENT_RESOLVE: 'external-url-intent:resolve',
  EXTERNAL_URL_INTENT_CLOSE: 'external-url-intent:close',

  // App info
  APP_LOGS_PATH: 'app:logs-path',
  // renderer→main fire-and-forget diagnostic log → main log file (persists when
  // log level is info/debug). For tracing UI flows unobservable from outside the
  // renderer. See src/renderer/debugLog.ts.
  APP_DEBUG_LOG: 'app:debug-log',
  APP_EXIT_PREPARE: 'app:exit-prepare',
  APP_EXIT_CANCEL: 'app:exit-cancel',
  APP_EXIT_RESULT: 'app:exit-result',

  // Updater
  UPDATE_CHECK: 'update:check',
  UPDATE_DOWNLOAD: 'update:download',
  UPDATE_INSTALL: 'update:install',
  UPDATE_STATUS: 'update:status',

  // Agent (Renderer → Main)
  CONSULTATION_LIST: 'consultation:list',
  CONSULTATION_OWNERS: 'consultation:owners',
  CONSULTATION_HISTORY: 'consultation:history',
  CONSULTATION_DISMISS: 'consultation:dismiss',
  CONSULTATION_UPDATE: 'consultation:update',
  CONSULTATION_RAW_EVENT: 'consultation:raw-event',
  AGENT_INIT: 'agent:init',
  AGENT_READ_REPLY_IMAGE: 'agent:read-reply-image',
  AGENT_SEND: 'agent:send',
  AGENT_SKILL_COMMANDS: 'agent:skill-commands',
  AGENT_SEARCH_MENTION_FILES: 'agent:search-mention-files',
  AGENT_STOP: 'agent:stop',
  AGENT_DESTROY: 'agent:destroy',
  AGENT_RESOLVE_PERMISSION: 'agent:resolve-permission',
  AGENT_RESOLVE_PICKER: 'agent:resolve-picker',
  AGENT_STORE_CREDENTIAL: 'agent:store-credential',
  AGENT_CLEAR_CREDENTIAL: 'agent:clear-credential',
  AGENT_CHECK_AUTH: 'agent:check-auth',
  /** Read a background task's full remote output_file (invoke). See background-tasks#2. */
  AGENT_READ_TASK_OUTPUT: 'agent:read-task-output',
  /** Stop a running background task (fire-and-forget; SDK emits task_notification
   *  'stopped' which flows back via AGENT_BACKGROUND_TASKS). See background-tasks#3. */
  AGENT_STOP_TASK: 'agent:stop-task',
  /** Cancel a specific not-yet-running queued message by clientMsgId
   *  (fire-and-forget). Server drops it from its queue + re-emits AGENT_QUEUE.
   *  No-op once the message is running. See message-queue-ownership design. */
  AGENT_CANCEL_QUEUED: 'agent:cancel-queued',
  AGENT_CONFIGURE: 'agent:configure-session',
  AGENT_CONFIG_CONTROL: 'agent:config-control',
  /** Renderer hydration getter for the latest cached process-memory summary. */
  PERFORMANCE_METRICS_OPEN: 'performance-metrics:open',
  PERFORMANCE_METRICS_SNAPSHOT: 'performance-metrics:snapshot',
  PERFORMANCE_METRICS_RESET: 'performance-metrics:reset',
  PERFORMANCE_METRICS_APPEARANCE: 'performance-metrics:appearance',
  AGENT_MEMORY_USAGE_CURRENT: 'agent:memory-usage-current',

  // Main → Renderer (send)
  PTY_DATA: 'pty:data',
  PTY_SHELL_STATE: 'pty:shell-state',
  PTY_PREVIEW_FILE: 'pty:preview-file',
  PTY_RECALL_COMMAND: 'pty:recall-command',
  PTY_EXIT: 'pty:exit',
  PTY_INIT_SENT: 'pty:init-sent',
  PTY_INIT_PHASE: 'pty:init-phase',

  // Agent (Main → Renderer)
  AGENT_MESSAGE: 'agent:message',
  AGENT_STREAM: 'agent:stream',
  AGENT_STATUS: 'agent:status',
  AGENT_PLAN: 'agent:plan',
  AGENT_PERMISSION_REQUEST: 'agent:permission-request',
  AGENT_PICKER_REQUEST: 'agent:picker-request',
  AGENT_CAPABILITIES: 'agent:capabilities',
  AGENT_AUTH_REQUIRED: 'agent:auth-required',
  /** Renderer → main: start / cancel an interactive device-flow login (Copilot).
   *  See features copilot-device-login. */
  AGENT_START_LOGIN: 'agent:start-login',
  AGENT_CANCEL_LOGIN: 'agent:cancel-login',
  AGENT_SUBMIT_LOGIN_CODE: 'agent:submit-login-code',
  /** Main → renderer: device-flow verification prompt (URL + user code) while an
   *  interactive login runs, and the terminal result. Session-level (executionId-less). */
  AGENT_LOGIN_PROMPT: 'agent:login-prompt',
  AGENT_LOGIN_DONE: 'agent:login-done',
  AGENT_INIT_STATUS: 'agent:init-status',
  /** Background task updates (executionId-less; see background-tasks#2). Carries a TaskEvent. */
  AGENT_BACKGROUND_TASKS: 'agent:background-tasks',
  /** Server-owned send-queue snapshot (session-level, executionId-less). Carries the
   *  full ordered AgentQueueItem[] of in-flight client sends. Renderer mirrors
   *  it. See message-queue-ownership design. */
  AGENT_QUEUE: 'agent:queue',
  AGENT_SHELF_MCP_STATUS: 'agent:shelf-mcp-status',
  /** Per-agent-server connection health from the heartbeat round-trip. Carries a ConnectionHealth. */
  AGENT_CONNECTION_HEALTH: 'agent:connection-health',
  /** Complete process-memory summary snapshot, published independently every 30s. */
  AGENT_MEMORY_USAGE: 'agent:memory-usage',
} as const;
