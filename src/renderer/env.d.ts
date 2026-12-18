declare const __APP_VERSION__: string;

// Vite-injected build env (subset we use). DEV is true under `vite` dev server,
// false in production builds.
interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly MODE: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface ShelfApi {
  notesImport: import('@shared/notes-import').NotesImportApi;
  openPerformanceMetrics(): Promise<void>;
  agentHistory: import('@shared/agent-history').AgentHistoryApi;
  authorization: {
    current(): Promise<import('@shared/authorization').AuthorizationRequest[]>;
    onChanged(callback: () => void): () => void;
    pane(pane: import('@shared/authorization').AuthorizationPane | null): void;
  };
  attention: {
    report(items: import('@shared/attention').AttentionBlocker[], handoff?: import('@shared/attention').AttentionHandoff): void;
    jump(occurrence: number, enterCode?: string): Promise<boolean>;
    confirmJump(requestId: number, actionable: boolean): Promise<boolean>;
    workers(): Promise<import('@shared/attention').AttentionWorker[]>;
    onUpdate(callback: (items: import('@shared/attention').AttentionItem[]) => void): () => void;
    onRefresh(callback: (handoff?: import('@shared/attention').AttentionHandoff) => void): () => void;
    onNavigate(callback: (requestId: number, item: import('@shared/attention').AttentionItem, enterCode?: string) => void): () => void;
    onWorkers(callback: (workers: import('@shared/attention').AttentionWorker[]) => void): () => void;
  };
  onSystemResume: (cb: () => void) => () => void;
  consultation: import('../shared/agent-consultation').ConsultationApi;
  workerAuthorization: {
    choose(requestId: string, index: number | null): void;
  };
  linkOpen: (input: import('../shared/link-open-intent').LinkOpenInput) => Promise<import('../shared/link-open-intent').LinkOpenResult>;
  openLocalDocument: (input: import('../shared/link-open-intent').LinkOpenInput) => Promise<import('../shared/link-open-intent').LinkOpenResult>;
  searchEverywhere: {
    onOpen(callback: () => void): () => void;
    report(report: import('@shared/search-everywhere').SearchRuntimeReport): void;
    snapshot(): Promise<import('@shared/search-everywhere').SearchSnapshot>;
    jump(destination: import('@shared/search-recents').Destination): Promise<boolean>;
    confirm(id: number, accepted: boolean): void;
    onChanged(callback: () => void): () => void;
    onNavigate(callback: (id: number, destination: import('@shared/search-recents').Destination) => void): () => void;
  };
  projectWindow: {
    boot(): Promise<boolean>;
    open(projectId: string): Promise<void>;
    focus(projectId: string): Promise<void>;
    returnToMain(projectId: string): Promise<void>;
    captured(projectId: string, snapshot: import('@shared/project-window').ProjectWindowSnapshot): Promise<void>;
    ready(projectId: string): Promise<void>;
    onCapture(callback: (projectId: string) => void): () => void;
    onRestore(callback: (projectId: string, snapshot: import('@shared/project-window').ProjectWindowSnapshot) => void): () => void;
    onChanged(callback: (projectIds: string[]) => void): () => void;
  };
  pty: {
    attach: (payload: import('../shared/types').PtyAttachPayload) => Promise<void>;
    spawn: (payload: import('../shared/types').PtySpawnPayload) => Promise<void>;
    input: (tabId: string, data: string) => void;
    resize: (tabId: string, cols: number, rows: number) => void;
    kill: (tabId: string) => Promise<void>;
    mute: (tabId: string, muted: boolean) => void;
    previewFile: (payload: import('@shared/link-open-intent').TerminalPreviewInput) => Promise<import('@shared/link-open-intent').LinkPreviewResult>;
    recallCommand: (payload: import('@shared/terminal-recall').TerminalRecallInput) => Promise<boolean>;
    onData: (callback: (tabId: string, data: string, source: import('../shared/terminal-shell-integration').PtyDataSource, boundaries?: import('@shared/types').PtyDataPayload['boundaries']) => void) => () => void;
    onShellState: (callback: (payload: import('../shared/terminal-shell-integration').PtyShellStatePayload) => void) => () => void;
    onExit: (callback: (tabId: string, exitCode: number) => void) => () => void;
    onInitSent: (callback: (tabId: string) => void) => () => void;
    onInitPhase: (callback: (tabId: string, phase: import('../shared/types').PtyInitPresentationPhase) => void) => () => void;
  };
  connector: {
    listDir: (connection: import('../shared/types').Connection, dirPath: string) => Promise<import('../shared/types').FolderListResult>;
    homePath: (connection: import('../shared/types').Connection) => Promise<string>;
    isConnected: (connection: import('../shared/types').Connection) => Promise<boolean>;
    connect: (connection: import('../shared/types').Connection, password?: string) => Promise<void>;
    availableTypes: () => Promise<import('../shared/types').Connection['type'][]>;
    uploadFile: (
      connection: import('../shared/types').Connection,
      cwd: string,
      filename: string,
      buffer: ArrayBuffer,
    ) => Promise<import('../shared/types').FileUploadResult>;
    clearUploads: (
      connection: import('../shared/types').Connection,
      cwd: string,
    ) => Promise<import('../shared/types').FileClearResult>;
    getUploadsSize: (
      connection: import('../shared/types').Connection,
      cwd: string,
    ) => Promise<{ totalBytes: number; fileCount: number }>;
  };
  project: {
    onChanged: (callback: () => void) => () => void;
    getAll: () => Promise<readonly import('../shared/projects').Project[]>;
    add: (input: import('../shared/projects').ProjectCreateInput) => Promise<import('../shared/projects').Project>;
    update: (projectId: string, mutation: import('../shared/project-mutations').ProjectMutation) => Promise<import('../shared/project-mutations').ProjectMutationResult>;
    delete: (projectId: string, expectedProjectIds?: readonly string[]) => Promise<import('../shared/projects').ProjectDeleteResult>;
    retryCleanup: (projectId: string) => Promise<import('../shared/projects').ProjectDeleteResult>;
    reorder: (sourceId: string, targetId: string) => Promise<void>;
    validateDirs: () => Promise<string[]>;
  };
  dialog: {
    warn: (title: string, message: string) => Promise<void>;
    confirm: (title: string, message: string, confirmLabel?: string) => Promise<boolean>;
  };
  docker: {
    listContainers: () => Promise<string[]>;
  };
  wsl: {
    listDistros: () => Promise<string[]>;
  };
  ssh: {
    removeHostKey: (target: import('@shared/types').SSHTarget) => Promise<void>;
    servers: () => Promise<import('@shared/types').SSHTarget[]>;
  };
  gitReview: (projectId: string, request: import('@shared/git-review').GitReviewRequest) => Promise<import('@shared/git-review').GitReviewResult>;
  git: {
    branchList: (connection: import('../shared/types').Connection, cwd: string) => Promise<import('../shared/types').GitBranchInfo[]>;
    checkDirty: (connection: import('../shared/types').Connection, cwd: string) => Promise<boolean>;
    checkout: (connection: import('../shared/types').Connection, cwd: string, branch: string) => Promise<{ ok: boolean; error?: string }>;
    worktreeAdd: (connection: import('../shared/types').Connection, cwd: string, branch: string, newBranch: boolean, startup?: import('../shared/worktree-child-config').WorktreeStartupOptions, projectId?: string) => Promise<import('../shared/types').WorktreeAddResult>;
    worktreeRemove: (connection: import('../shared/types').Connection, cwd: string, worktreePath: string) => Promise<import('../shared/types').WorktreeRemoveResult>;
    migrateNote: (connection: import('../shared/types').Connection, baseCwd: string, worktreeCwd: string, notePaths: string[]) => Promise<import('../shared/types').MigrateNoteResult>;
    restoreNotes: (connection: import('../shared/types').Connection, baseCwd: string, worktreeCwd: string, featureNoteDir: string) => Promise<import('../shared/types').MigrateNoteResult>;
    deleteBranch: (connection: import('../shared/types').Connection, cwd: string, branch: string, force?: boolean) => Promise<import('../shared/types').DeleteBranchResult>;
    branchMerged: (connection: import('../shared/types').Connection, cwd: string, target: string, branch: string) => Promise<import('../shared/types').BranchMergedInfo>;
    listFeatureNotes: (connection: import('../shared/types').Connection, cwd: string, featureNoteDir: string) => Promise<import('../shared/types').FeatureNoteListResult>;
  };
  worktree: {
    queryPrefs: (request: import('../shared/worktree-agent-prefs').WorktreePrefsQuery) => Promise<import('../shared/worktree-agent-prefs').WorktreePrefsOptions>;
    cancelPrefs: (id: string) => Promise<void>;
    snapshotPrefs: (projectId: string, provider: string, sourceId: string | undefined, draft: import('../shared/worktree-agent-prefs').WorktreePrefsDraft, worker?: boolean) => Promise<string>;
    source: (projectId: string) => Promise<import('../shared/worktree').WorktreeSource>;
    reconcile: (projectId: string, stagedOrphans?: readonly import('../shared/projects').StagedOrphan[]) => Promise<import('../shared/worktree').WorktreeScanResult>;
    lifecycle: (projectId: string, active: boolean) => Promise<void>;
    finishMergeBack: (payload: { connection: import('../shared/types').Connection; featureCwd: string; baseCwd: string; baseBranch: string; featureBranch: string; sourceCommit?: string }) => Promise<import('../shared/types').FinishMergeBackResult>;
    onProposeCreate: (callback: (payload: import('../shared/worktree-child-config').WorktreeCreateProposal) => void) => () => void;
    onProposeFinish: (callback: (payload: { projectId: string }) => void) => () => void;
  };
  settings: {
    onChanged: (callback: (settings: import('../shared/types').AppSettings) => void) => () => void;
    load: () => Promise<import('../shared/types').AppSettings>;
    save: (settings: import('../shared/types').AppSettings, baseline?: import('../shared/types').AppSettings) => Promise<import('../shared/types').AppSettings>;
  };
  logs: {
    clear: () => Promise<void>;
    size: () => Promise<{ totalBytes: number; fileCount: number }>;
  };
  agentBoard: {
    list: (projectId: string, scope: import('@shared/agent-message-board').BoardRecord['scope']) => Promise<import('@shared/agent-message-board').BoardSummary[]>;
    get: (projectId: string, id: string) => Promise<import('@shared/agent-message-board').BoardRecord>;
  };
  notesTrash: {
    list(projectId: string): Promise<import('@shared/notes-trash').TrashedMarkdownNote[]>;
    readImage(projectId: string, target: import('@shared/notes-trash').NoteTrashTarget, filename: string): Promise<ArrayBuffer | null>;
    restore(projectId: string, target: import('@shared/notes-trash').NoteTrashTarget): Promise<import('@shared/markdown-note').MarkdownNoteUpdateResult | null>;
    purge(projectId: string, target: import('@shared/notes-trash').NoteTrashTarget | 'all'): Promise<number>;
  };
  notes: {
    onChanged: (callback: (rootId: string) => void) => () => void;
    listRoot: (projectId: string) => Promise<import('@shared/markdown-note').RootMarkdownNoteSummary[]>;
    getRoot: (projectId: string, noteId: string) => Promise<import('@shared/markdown-note').MarkdownNote | null>;
    list: (projectId: string) => Promise<Array<{ id: string; title: string; isDone: boolean; created: string; updated: string; revision: number }>>;
    get: (projectId: string, noteId: string) => Promise<{ id: string; title: string; isDone: boolean; created: string; updated: string; revision: number; body: string; images: string[] } | null>;
    create: (projectId: string) => Promise<{ id: string; title: string; isDone: boolean; created: string; updated: string; revision: number }>;
    quickCreate: (projectId: string, body: string, images?: import('@shared/markdown-note').QuickNoteImage[]) => Promise<{ id: string; title: string; isDone: boolean; created: string; updated: string; revision: number } | null>;
    update: (
      projectId: string,
      noteId: string,
      patch: import('@shared/markdown-note').MarkdownNoteUpdate,
    ) => Promise<import('@shared/markdown-note').MarkdownNoteUpdateResult | null>;
    delete: (projectId: string, noteId: string, expectedRevision: number) => Promise<void>;
    deleteAllDone: (projectId: string, targets: import('@shared/notes-trash').NoteTrashTarget[]) => Promise<import('@shared/notes-trash').DoneNoteTrashResult[]>;
    saveImage: (projectId: string, noteId: string, buffer: ArrayBuffer, ext: string) => Promise<string>;
    readImage: (projectId: string, noteId: string, filename: string) => Promise<ArrayBuffer | null>;
  };
  skills: {
    list: () => Promise<Array<{ name: string; description?: string; locked?: boolean; disabled?: boolean; commandAlias?: string; commandError?: string }>>;
    get: (name: string) => Promise<string | null>;
    readEditor: (name: string) => Promise<import('../shared/skill-commands').SkillCommandResult<import('../shared/skill-editor').SkillEditorState>>;
    saveEditor: (request: import('../shared/skill-editor').SkillEditorSaveRequest) => Promise<import('../shared/skill-editor').SkillEditorSaveResult>;
    previewGitHub: (url: string) => Promise<import('../shared/skill-github-import').GitHubSkillPreview>;
    importGitHub: (id: string) => Promise<string>;
    create: () => Promise<{ name: string; description?: string }>;
    update: (name: string, content: string) => Promise<{ ok: boolean; name?: string; error?: string }>;
    delete: (name: string) => Promise<void>;
    setLocked: (name: string, locked: boolean) => Promise<void>;
    setDisabled: (name: string, disabled: boolean) => Promise<void>;
    /** Aux files inside a skill folder (scripts/reference docs — NOT SKILL.md). */
    listFiles: (name: string) => Promise<string[]>;
    readFile: (name: string, path: string) => Promise<string | null>;
    writeFile: (name: string, path: string, content: string) => Promise<{ ok: boolean; error?: string }>;
    deleteFile: (name: string, path: string) => Promise<{ ok: boolean; error?: string }>;
    /** Subscribe to "skills changed" (any trigger). Returns an unsubscribe fn. */
    onChanged: (callback: () => void) => () => void;
  };
  mcp: {
    list: () => Promise<Record<string, import('../shared/mcp').McpServerBlock>>;
    get: (name: string) => Promise<import('../shared/mcp').McpServerBlock | null>;
    add: (name: string, block: import('../shared/mcp').McpServerBlock) => Promise<{ ok: boolean; name?: string; error?: string }>;
    update: (name: string, block: import('../shared/mcp').McpServerBlock, nextName?: string) => Promise<{ ok: boolean; name?: string; error?: string }>;
    remove: (name: string) => Promise<void>;
    /** Subscribe to "MCP config changed". Returns an unsubscribe fn. */
    onChanged: (callback: () => void) => () => void;
  };
  configBackup: {
    getBinding: () => Promise<import('../shared/config-backup').ConfigBackupBinding | null>;
    saveSettings: (
      settings: import('../shared/config-backup').ConfigBackupBinding,
    ) => Promise<void>;
    list: () => Promise<import('../shared/config-backup').BackupListResult>;
    run: (
      selectedIds: string[],
    ) => Promise<import('../shared/config-backup').BackupRunResult>;
    listSources: (remoteUrl: string) => Promise<import('../shared/config-backup').BackupSource[]>;
    listImportItems: (
      remoteUrl: string,
      sourceRevision: string,
    ) => Promise<import('../shared/config-backup').ImportListResult>;
    applyImport: (
      remoteUrl: string,
      sourceRevision: string,
      selectedIds: string[],
    ) => Promise<import('../shared/config-backup').ImportApplyResult>;
  };
  app: {
    onExitPrepare: (callback: (request: import('../shared/app-exit').AppExitRequest) => void) => () => void;
    onExitCancel: (callback: (request: import('../shared/app-exit').AppExitRequest) => void) => () => void;
    exitPrepared: (result: import('../shared/app-exit').AppExitResult) => void;
    logsPath: () => Promise<string>;
    debugLog: (tag: string, msg: string) => void;
  };
  find: {
    query: (text: string, opts: { forward: boolean; findNext: boolean }) => void;
    stop: () => void;
    onResult: (
      callback: (result: { activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => void,
    ) => () => void;
  };
  web: {
    onSwitchTab: (callback: (number: number) => void) => () => void;
    listSessions: () => Promise<import('../shared/web-session').WebSessionEntry[]>;
    deleteSession: (domain: string) => Promise<void>;
    listGrants: () => Promise<import('../shared/web-session').WebGrantsByProject>;
    listOriginLabels: () => Promise<import('../shared/web-session').WebOriginLabels>;
    setOriginLabel: (origin: string, label: string) => Promise<import('../shared/web-session').WebOriginLabels>;
    revokeGrant: (projectId: string, origin: string) => Promise<void>;
    resolvePermission: (requestId: string, decision: 'once' | 'always' | 'deny') => Promise<boolean>;
    resolveBrowserOpen: (requestId: string, decision: 'open' | 'deny') => Promise<boolean>;
    onOpenTab: (callback: (projectId: string, url: string) => void) => () => void;
  };
  externalUrlIntent: {
    request: (
      input: import('../shared/external-url-intent').ExternalUrlIntentInput,
    ) => Promise<import('../shared/external-url-intent').ExternalUrlIntentDecision>;
    resolve: (
      requestId: string,
      decision: import('../shared/external-url-intent').ExternalUrlIntentDecision,
    ) => Promise<void>;
    onRequest: (
      callback: (request: import('../shared/external-url-intent').ExternalUrlIntentRequest) => void,
    ) => () => void;
    onClose: (callback: (requestId: string) => void) => () => void;
  };
  autopilot: {
    noteAssignments(projectId: string): Promise<import('@shared/note-assignment').NoteAssignmentView[]>;
    noteRounds(projectId: string): Promise<import('@shared/note-assignment').WorkNoteRound[]>;
    changeNoteAssignment(projectId: string, action: import('@shared/note-assignment').NoteAssignmentAction): Promise<{ ok: true }>;
    current(): Promise<import('../shared/autopilot').AutopilotSnapshot>;
    control(action: import('../shared/autopilot').TaskControl): Promise<void>;
    startup(id: string, text: string, notes: string[]): Promise<void>;
    settle(id: string, error?: string): Promise<void>;
    onUpdate(cb: (snapshot: import('../shared/autopilot').AutopilotSnapshot, firstAssignment?: import('../shared/agent-delegation').AgentViewRef) => void): () => void;
    onWorker(kind: 'open' | 'remove', cb: (request: import('../shared/autopilot').DesktopWorkerRequest) => void): () => void;
  };
  delegation: {
    handoff(request: import('../shared/agent-delegation').WorktreeHandoff): Promise<void>;
    current(): Promise<import('../shared/agent-delegation').DelegationSnapshot[]>;
    action(payload: import('../shared/agent-delegation').DelegationUiAction): Promise<{ ok: boolean; error?: string; data?: unknown }>;
    prepareClose(tabIds: string[], discard?: boolean, disconnect?: boolean): Promise<boolean>;
    rename(tabId: string, displayName: string): Promise<void>;
    onUpdate(callback: (value: import('../shared/agent-delegation').DelegationSnapshot[]) => void): () => void;
  };
  agent: {
    readReplyImage: (tabId: string, reference: string) => Promise<import('@shared/agent-reply-image').AgentReplyImage | null>;
    skillCommands: (tabId: string) => Promise<import('../shared/skill-invocation').SkillCommandMenu>;
    searchMentionFiles: (tabId: string, query: string) => Promise<string[]>;
    getMemoryUsage: () => Promise<import('../shared/process-memory').ProcessMemorySummary | null>;
    onMemoryUsage: (callback: (summary: import('../shared/process-memory').ProcessMemorySummary) => void) => () => void;
    init: (tabId: string, cwd: string, connection: import('../shared/types').Connection, provider: string, sessionId?: string, opts?: Record<string, unknown>) => Promise<boolean>;
    send: {
      (tabId: string, input: { inputMessage: import('../shared/agent-input').AgentInputMessage; configEdit?: never }): Promise<import('../shared/agent-submission').SubmissionResult>;
      (tabId: string, input: { configEdit: { key: import('../shared/config-ack').ConfigEditKey; value: string }; inputMessage?: never }): Promise<boolean>;
      (tabId: string, input: import('../shared/agent-input').AgentInputRequest): Promise<import('../shared/agent-submission').SubmissionResult | boolean>;
    };
    stop: (tabId: string, showFeedback?: boolean) => Promise<boolean>;
    cancelQueued: (tabId: string, clientMsgId: string) => Promise<import('../shared/agent-queue-cancel').QueueCancelResult>;
    configure: (tabId: string, request: import('../shared/agent-config-control').ConfigControlRequest) => Promise<import('../shared/agent-config-control').ConfigControlUpdate>;
    onConfigControl: (cb: (tabId: string, update: import('../shared/agent-config-control').ConfigControlUpdate) => void) => () => void;
    destroy: (tabId: string) => Promise<void>;
    resolvePermission: (tabId: string, toolUseId: string, allow: boolean, scope?: 'once' | 'session') => Promise<boolean>;
    resolvePicker: (
      tabId: string,
      pickerId: string,
      payload: { answers: Array<string | string[]> } | { cancelled: true },
    ) => Promise<boolean>;
    storeCredential: (tabId: string, key: string) => Promise<boolean>;
    clearCredential: (tabId: string) => Promise<boolean>;
    checkAuth: (tabId: string) => Promise<boolean>;
    startLogin: (tabId: string) => Promise<boolean>;
    cancelLogin: (tabId: string) => Promise<void>;
    submitLoginCode: (tabId: string, attemptId: string, code: string) => Promise<boolean>;
    fetchTaskOutput: (tabId: string, taskId: string) => Promise<string>;
    stopTask: (tabId: string, taskId: string) => Promise<void>;
    onMessage: (callback: (tabId: string, msg: unknown) => void) => () => void;
    onStream: (callback: (tabId: string, chunk: unknown) => void) => () => void;
    onStatus: (callback: (tabId: string, status: unknown) => void) => () => void;
    onPlan: (callback: (tabId: string, payload: { content: string }) => void) => () => void;
    onBackgroundTasks: (callback: (tabId: string, event: import('../shared/types').TaskEvent) => void) => () => void;
    onShelfMcpStatus: (callback: (tabId: string, status: import('../shared/shelf-mcp').ShelfMcpStatus) => void) => () => void;
    onQueue: (callback: (tabId: string, items: import('../shared/types').AgentQueueItem[]) => void) => () => void;
    onConnectionHealth: (callback: (tabId: string, health: import('../shared/types').ConnectionHealth) => void) => () => void;
    onPermissionRequest: (callback: (tabId: string, req: unknown) => void) => () => void;
    onPickerRequest: (callback: (tabId: string, req: unknown) => void) => () => void;
    onCapabilities: (callback: (tabId: string, caps: unknown) => void) => () => void;
    onAuthRequired: (callback: (tabId: string, provider: string) => void) => () => void;
    onInitStatus: (callback: (tabId: string, status: import('../shared/types').AgentInitStatus) => void) => () => void;
    onLoginPrompt: (callback: (tabId: string, prompt: import('../shared/types').AgentLoginPrompt) => void) => () => void;
    onLoginDone: (callback: (tabId: string, result: import('../shared/types').AgentLoginResult) => void) => () => void;
  };
  updater: {
    check: () => Promise<void>;
    download: () => Promise<void>;
    install: () => Promise<void>;
    onStatus: (callback: (status: import('../shared/types').UpdateStatus) => void) => () => void;
  };
}

interface Window {
  performanceMetrics?: import('@shared/performance-metrics').PerformanceMetricsApi;
  shelfApi: ShelfApi;
}

// The Electron <webview> tag (enabled via webviewTag) isn't part of React's
// intrinsic elements. Declare the attributes the Web tab uses. The runtime
// object is an Electron.WebviewTag (loadURL/getURL/goBack/reload/etc.).
declare namespace JSX {
  interface IntrinsicElements {
    webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
      src?: string;
      partition?: string;
      allowpopups?: string;
      useragent?: string;
    };
  }
}
