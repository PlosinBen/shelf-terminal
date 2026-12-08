import type { SSHTarget } from '@shared/types';
import type { AutopilotSnapshot, DesktopWorkerRequest, TaskControl } from '@shared/autopilot';
import { contextBridge, ipcRenderer } from 'electron';
import type { WorktreeStartupOptions, WorktreeCreateProposal } from '@shared/worktree-child-config';
import { IPC } from '@shared/ipc-channels';
import { AUTOPILOT_IPC, DELEGATION } from '@shared/agent-delegation';
import { LINK_OPEN, type LinkOpenInput } from '@shared/link-open-intent';
import type { BoardRecord } from '@shared/agent-message-board';
import type { WorktreePrefsQuery, WorktreePrefsDraft } from '@shared/worktree-agent-prefs';
import { isOrdinaryReloadDomKey, WEB_ADDRESS_CLASS } from '@shared/reload-shortcut';
import { OPEN_SHELF_MODAL_SURFACE, SHELF_MODAL_PARAM, type ShelfModalRequest, type ShelfModalAction, type ShelfModalActionRequest, type ShelfModalActionResult, type FolderSelection } from '@shared/shelf-modal';

// Read the current key target before Terminal or Agent handlers can consume it.
window.addEventListener('keydown', (event) => {
  if (!event.isTrusted || !isOrdinaryReloadDomKey(event, process.platform === 'darwin')) return;
  if (new URLSearchParams(location.search).has(SHELF_MODAL_PARAM) || document.querySelector(OPEN_SHELF_MODAL_SURFACE)) return;
  if (event.target instanceof HTMLInputElement && event.target.classList.contains(WEB_ADDRESS_CLASS)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) ipcRenderer.send(IPC.WINDOW_CONFIRM_RELOAD);
}, true);

contextBridge.exposeInMainWorld('shelfApi', {
  shelfModal: {
    open: (request: ShelfModalRequest) => ipcRenderer.invoke(IPC.SHELF_MODAL_OPEN, request),
    content: () => ipcRenderer.invoke(IPC.SHELF_MODAL_CONTENT),
    ready: () => ipcRenderer.send(IPC.SHELF_MODAL_READY),
    close: (selection?: FolderSelection) => ipcRenderer.send(IPC.SHELF_MODAL_CLOSE, selection),
    action: (action: ShelfModalAction) => ipcRenderer.invoke(IPC.SHELF_MODAL_ACTION, action),
    settleAction: (id: number, result: ShelfModalActionResult) => ipcRenderer.send(IPC.SHELF_MODAL_ACTION_RESULT, id, result),
    onAction: (callback: (action: ShelfModalActionRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, action: ShelfModalActionRequest) => callback(action);
      ipcRenderer.on(IPC.SHELF_MODAL_ACTION, listener);
      return () => ipcRenderer.removeListener(IPC.SHELF_MODAL_ACTION, listener);
    },
    local: (open: boolean) => ipcRenderer.send(IPC.SHELF_MODAL_LOCAL, open),
    onScrim: (callback: (open: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, open: boolean) => callback(open);
      ipcRenderer.on(IPC.SHELF_MODAL_SCRIM, listener);
      return () => ipcRenderer.removeListener(IPC.SHELF_MODAL_SCRIM, listener);
    },
    onFolderSelected: (callback: (selection: FolderSelection) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, selection: FolderSelection) => callback(selection);
      ipcRenderer.on(IPC.SHELF_MODAL_FOLDER_SELECTED, listener);
      return () => ipcRenderer.removeListener(IPC.SHELF_MODAL_FOLDER_SELECTED, listener);
    },
  },
  projectWindow: {
    stageChat: (id: string, draft: import('@shared/project-windows').ProjectWindowChatStage) =>
      ipcRenderer.invoke(IPC.PROJECT_WINDOW_STAGE_CHAT, id, draft),
    openTab: (id: string, tab: import('@shared/project-windows').ProjectWindowTabRequest) =>
      ipcRenderer.invoke(IPC.PROJECT_WINDOW_OPEN_TAB, id, tab),
    reportWorktreeError: (id: string, tabId: string, text: string) =>
      ipcRenderer.invoke(IPC.PROJECT_WINDOW_REPORT_WORKTREE_ERROR, id, tabId, text),
    onStageChat: (callback: (draft: import('@shared/project-windows').ProjectWindowChatStage) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, draft: import('@shared/project-windows').ProjectWindowChatStage) => callback(draft);
      ipcRenderer.on(IPC.PROJECT_WINDOW_STAGE_CHAT, listener);
      return () => ipcRenderer.removeListener(IPC.PROJECT_WINDOW_STAGE_CHAT, listener);
    },
    list: () => ipcRenderer.invoke(IPC.PROJECT_WINDOW_LIST),
    onConfigChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(IPC.PROJECT_WINDOW_CONFIG_CHANGED, listener);
      return () => ipcRenderer.removeListener(IPC.PROJECT_WINDOW_CONFIG_CHANGED, listener);
    },
    onVisibility: (callback: (visible: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, visible: boolean) => callback(visible);
      ipcRenderer.on(IPC.PROJECT_WINDOW_VISIBILITY, listener);
      return () => ipcRenderer.removeListener(IPC.PROJECT_WINDOW_VISIBILITY, listener);
    },
    shellAction: (action: import('@shared/project-windows').ProjectWindowShellAction) => ipcRenderer.send(IPC.PROJECT_WINDOW_SHELL_ACTION, action),
    tabAction: (id: string, action: import('@shared/project-windows').ProjectWindowTabAction) => ipcRenderer.send(IPC.PROJECT_WINDOW_TAB_ACTION, id, action),
    onKeyAction: (project: boolean, callback: (action: string) => void) => {
      const channel = project ? IPC.PROJECT_WINDOW_TAB_ACTION : IPC.PROJECT_WINDOW_SHELL_ACTION;
      const listener = (_event: Electron.IpcRendererEvent, action: string) => callback(action);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
    connect: (id: string, webOnly?: boolean) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_CONNECT, id, webOnly),
    disconnect: (id: string) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_DISCONNECT, id),
    detach: (id: string) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_DETACH, id),
    focus: (id: string) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_FOCUS, id),
    layout: (id: string | null, bounds: import('@shared/project-windows').ProjectWindowBounds | null) => ipcRenderer.send(IPC.PROJECT_WINDOW_LAYOUT, id, bounds),
    publish: (state: import('@shared/project-windows').ProjectWindowRuntime) => ipcRenderer.send(IPC.PROJECT_WINDOW_STATE, state),
    release: () => ipcRenderer.send(IPC.PROJECT_WINDOW_RELEASE),
    onState: (callback: (state: import('@shared/project-windows').ProjectWindowState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: import('@shared/project-windows').ProjectWindowState) => callback(state);
      ipcRenderer.on(IPC.PROJECT_WINDOW_STATE, listener);
      return () => ipcRenderer.removeListener(IPC.PROJECT_WINDOW_STATE, listener);
    },
    onCommand: (callback: (command: import('@shared/project-windows').ProjectWindowCommand) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, command: import('@shared/project-windows').ProjectWindowCommand) => callback(command);
      ipcRenderer.on(IPC.PROJECT_WINDOW_COMMAND, listener);
      ipcRenderer.send(IPC.PROJECT_WINDOW_READY);
      return () => ipcRenderer.removeListener(IPC.PROJECT_WINDOW_COMMAND, listener);
    },
  },
  linkOpen: (input: LinkOpenInput) => ipcRenderer.invoke(LINK_OPEN.submit, input),
  openLocalDocument: (input: LinkOpenInput) => ipcRenderer.invoke(LINK_OPEN.openDocument, input),
  pty: {
    spawn: (payload: import('@shared/types').PtySpawnPayload) =>
      ipcRenderer.invoke(IPC.PTY_SPAWN, payload),
    input: (tabId: string, data: string) =>
      ipcRenderer.send(IPC.PTY_INPUT, { tabId, data }),
    resize: (tabId: string, cols: number, rows: number) =>
      ipcRenderer.send(IPC.PTY_RESIZE, { tabId, cols, rows }),
    kill: (tabId: string) =>
      ipcRenderer.invoke(IPC.PTY_KILL, { tabId }),
    mute: (tabId: string, muted: boolean) =>
      ipcRenderer.send(IPC.PTY_MUTE, { tabId, muted }),
    onData: (callback: (tabId: string, data: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { tabId: string; data: string }) => {
        callback(payload.tabId, payload.data);
      };
      ipcRenderer.on(IPC.PTY_DATA, listener);
      return () => ipcRenderer.removeListener(IPC.PTY_DATA, listener);
    },
    onExit: (callback: (tabId: string, exitCode: number) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { tabId: string; exitCode: number }) => {
        callback(payload.tabId, payload.exitCode);
      };
      ipcRenderer.on(IPC.PTY_EXIT, listener);
      return () => ipcRenderer.removeListener(IPC.PTY_EXIT, listener);
    },
    onInitSent: (callback: (tabId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { tabId: string }) => {
        callback(payload.tabId);
      };
      ipcRenderer.on(IPC.PTY_INIT_SENT, listener);
      return () => ipcRenderer.removeListener(IPC.PTY_INIT_SENT, listener);
    },
    onInitPhase: (callback: (tabId: string, phase: import('@shared/types').PtyInitPresentationPhase) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: import('@shared/types').PtyInitPhasePayload) => {
        callback(payload.tabId, payload.phase);
      };
      ipcRenderer.on(IPC.PTY_INIT_PHASE, listener);
      return () => ipcRenderer.removeListener(IPC.PTY_INIT_PHASE, listener);
    },
  },
  connector: {
    listDir: (connection: any, dirPath: string) =>
      ipcRenderer.invoke(IPC.CONNECTOR_LIST_DIR, { connection, path: dirPath }),
    homePath: (connection: any) =>
      ipcRenderer.invoke(IPC.CONNECTOR_HOME_PATH, connection),
    isConnected: (connection: any) =>
      ipcRenderer.invoke(IPC.CONNECTOR_CHECK, connection),
    connect: (connection: any, password?: string) =>
      ipcRenderer.invoke(IPC.CONNECTOR_ESTABLISH, { connection, password }),
    availableTypes: () =>
      ipcRenderer.invoke(IPC.CONNECTOR_AVAILABLE_TYPES),
    uploadFile: (connection: any, cwd: string, filename: string, buffer: ArrayBuffer) =>
      ipcRenderer.invoke(IPC.FILE_UPLOAD, { connection, cwd, filename, buffer }),
    clearUploads: (connection: any, cwd: string) =>
      ipcRenderer.invoke(IPC.FILE_CLEAR_UPLOADS, { connection, cwd }),
    getUploadsSize: (connection: any, cwd: string): Promise<{ totalBytes: number; fileCount: number }> =>
      ipcRenderer.invoke(IPC.FILE_UPLOADS_SIZE, { connection, cwd }),
  },
  project: {
    getAll: () => ipcRenderer.invoke(IPC.PROJECT_GET_ALL),
    add: (input: unknown) => ipcRenderer.invoke(IPC.PROJECT_ADD, input),
    update: (projectId: string, mutation: import('@shared/project-mutations').ProjectMutation) => ipcRenderer.invoke(IPC.PROJECT_UPDATE, projectId, mutation),
    delete: (projectId: string, expectedProjectIds?: readonly string[]) => ipcRenderer.invoke(IPC.PROJECT_DELETE, projectId, expectedProjectIds),
    retryCleanup: (projectId: string) => ipcRenderer.invoke(IPC.PROJECT_RETRY_CLEANUP, projectId),
    reorder: (sourceId: string, targetId: string) => ipcRenderer.invoke(IPC.PROJECT_REORDER, sourceId, targetId),
    validateDirs: () => ipcRenderer.invoke(IPC.PROJECT_VALIDATE_DIRS),
  },
  dialog: {
    confirmStopDelegation: (worker: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.DIALOG_STOP_DELEGATION, worker),
    resolveStopDelegation: (confirmed: boolean) =>
      ipcRenderer.send(IPC.DIALOG_STOP_DELEGATION_RESULT, confirmed),
    warn: (title: string, message: string) =>
      ipcRenderer.invoke(IPC.DIALOG_WARN, { title, message }),
    confirm: (title: string, message: string, confirmLabel?: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.DIALOG_CONFIRM, { title, message, confirmLabel }),
  },
  docker: {
    listContainers: () =>
      ipcRenderer.invoke(IPC.DOCKER_LIST_CONTAINERS),
  },
  wsl: {
    listDistros: () =>
      ipcRenderer.invoke(IPC.WSL_LIST_DISTROS),
  },
  ssh: {
    removeHostKey: (target: SSHTarget) =>
      ipcRenderer.invoke(IPC.SSH_REMOVE_HOST_KEY, target),
    servers: () =>
      ipcRenderer.invoke(IPC.SSH_SERVERS),
  },
  git: {
    branchList: (connection: any, cwd: string) =>
      ipcRenderer.invoke(IPC.GIT_BRANCH_LIST, { connection, cwd }),
    checkDirty: (connection: any, cwd: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.GIT_CHECK_DIRTY, { connection, cwd }),
    checkout: (connection: any, cwd: string, branch: string): Promise<void> =>
      ipcRenderer.invoke(IPC.GIT_CHECKOUT, { connection, cwd, branch }),
    worktreeAdd: (connection: any, cwd: string, branch: string, newBranch: boolean, startup?: WorktreeStartupOptions) =>
      ipcRenderer.invoke(IPC.GIT_WORKTREE_ADD, { connection, cwd, branch, newBranch, startup }),
    worktreeRemove: (connection: any, cwd: string, worktreePath: string) =>
      ipcRenderer.invoke(IPC.GIT_WORKTREE_REMOVE, { connection, cwd, worktreePath }),
    migrateNote: (connection: any, baseCwd: string, worktreeCwd: string, notePaths: string[]) =>
      ipcRenderer.invoke(IPC.GIT_MIGRATE_NOTE, { connection, baseCwd, worktreeCwd, notePaths }),
    restoreNotes: (connection: any, baseCwd: string, worktreeCwd: string, featureNoteDir: string) =>
      ipcRenderer.invoke(IPC.GIT_RESTORE_NOTES, { connection, baseCwd, worktreeCwd, featureNoteDir }),
    deleteBranch: (connection: any, cwd: string, branch: string, force?: boolean) =>
      ipcRenderer.invoke(IPC.GIT_DELETE_BRANCH, { connection, cwd, branch, force }),
    branchMerged: (connection: any, cwd: string, target: string, branch: string) =>
      ipcRenderer.invoke(IPC.GIT_BRANCH_MERGED, { connection, cwd, target, branch }),
    listFeatureNotes: (connection: any, cwd: string, featureNoteDir: string) =>
      ipcRenderer.invoke(IPC.GIT_LIST_FEATURE_NOTES, { connection, cwd, featureNoteDir }),
  },
  worktree: {
    queryPrefs: (request: WorktreePrefsQuery) => ipcRenderer.invoke(IPC.WORKTREE_PREFS_QUERY, request),
    cancelPrefs: (id: string) => ipcRenderer.invoke(IPC.WORKTREE_PREFS_CANCEL, id),
    snapshotPrefs: (projectId: string, provider: string, sourceId: string | undefined, draft: WorktreePrefsDraft, worker = false) =>
      ipcRenderer.invoke(IPC.WORKTREE_PREFS_SNAPSHOT, projectId, provider, sourceId, draft, worker),
    source: (projectId: string) => ipcRenderer.invoke(IPC.WORKTREE_SOURCE, projectId),
    reconcile: (projectId: string, stagedOrphans?: readonly import('../shared/projects').StagedOrphan[]) => ipcRenderer.invoke(IPC.WORKTREE_RECONCILE, projectId, stagedOrphans),
    lifecycle: (projectId: string, active: boolean) => ipcRenderer.invoke(IPC.WORKTREE_LIFECYCLE, projectId, active),
    // renderer→main: lock + ff-only merge-back step (finish/abandon themselves
    // are user-initiated in the renderer — #lifecycle).
    finishMergeBack: (payload: { connection: any; featureCwd: string; baseCwd: string; baseBranch: string; featureBranch: string; sourceCommit?: string }) =>
      ipcRenderer.invoke(IPC.WORKTREE_FINISH_MERGE_BACK, payload),
    onProposeCreate: (callback: (payload: WorktreeCreateProposal) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: WorktreeCreateProposal) => callback(payload);
      ipcRenderer.on(IPC.WORKTREE_PROPOSE_CREATE, listener);
      return () => ipcRenderer.removeListener(IPC.WORKTREE_PROPOSE_CREATE, listener);
    },
    onProposeFinish: (callback: (payload: { projectId: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { projectId: string }) => callback(payload);
      ipcRenderer.on(IPC.WORKTREE_PROPOSE_FINISH, listener);
      return () => ipcRenderer.removeListener(IPC.WORKTREE_PROPOSE_FINISH, listener);
    },
  },
  settings: {
    onChanged: (callback: (settings: import('@shared/types').AppSettings) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, settings: import('@shared/types').AppSettings) => callback(settings);
      ipcRenderer.on(IPC.SETTINGS_CHANGED, listener);
      return () => ipcRenderer.removeListener(IPC.SETTINGS_CHANGED, listener);
    },
    load: () => ipcRenderer.invoke(IPC.SETTINGS_LOAD),
    save: (settings: unknown, baseline?: unknown) => ipcRenderer.invoke(IPC.SETTINGS_SAVE, settings, baseline),
  },
  logs: {
    clear: () => ipcRenderer.invoke(IPC.LOGS_CLEAR),
    size: (): Promise<{ totalBytes: number; fileCount: number }> =>
      ipcRenderer.invoke(IPC.LOGS_SIZE),
  },
  notes: {
    list: (projectId: string) => ipcRenderer.invoke(IPC.NOTES_LIST, projectId),
    get: (projectId: string, noteId: string) =>
      ipcRenderer.invoke(IPC.NOTES_GET, { projectId, noteId }),
    create: (projectId: string) => ipcRenderer.invoke(IPC.NOTES_CREATE, projectId),
    quickCreate: (projectId: string, body: string, images: string[] = []) =>
      ipcRenderer.invoke(IPC.NOTES_QUICK_CREATE, { projectId, body, images }),
    update: (projectId: string, noteId: string, patch: { title?: string; isDone?: boolean; body?: string; images?: string[] }) =>
      ipcRenderer.invoke(IPC.NOTES_UPDATE, { projectId, noteId, patch }),
    delete: (projectId: string, noteId: string) =>
      ipcRenderer.invoke(IPC.NOTES_DELETE, { projectId, noteId }),
    deleteAllDone: (projectId: string): Promise<number> =>
      ipcRenderer.invoke(IPC.NOTES_DELETE_ALL_DONE, projectId),
    saveImage: (projectId: string, buffer: ArrayBuffer, ext: string): Promise<string> =>
      ipcRenderer.invoke(IPC.NOTES_SAVE_IMAGE, { projectId, buffer, ext }),
    readImage: (projectId: string, filename: string): Promise<ArrayBuffer | null> =>
      ipcRenderer.invoke(IPC.NOTES_READ_IMAGE, { projectId, filename }),
  },
  agentBoard: {
    list: (projectId: string, scope: BoardRecord['scope']) => ipcRenderer.invoke(IPC.AGENT_BOARD_LIST, projectId, scope),
    get: (projectId: string, id: string) => ipcRenderer.invoke(IPC.AGENT_BOARD_GET, projectId, id),
  },
  skills: {
    list: () => ipcRenderer.invoke(IPC.SKILLS_LIST),
    get: (name: string) => ipcRenderer.invoke(IPC.SKILLS_GET, name),
    readEditor: (name: string) => ipcRenderer.invoke(IPC.SKILLS_EDITOR_READ, name),
    saveEditor: (request: import('../shared/skill-editor').SkillEditorSaveRequest) => ipcRenderer.invoke(IPC.SKILLS_EDITOR_SAVE, request),
    create: () => ipcRenderer.invoke(IPC.SKILLS_CREATE),
    previewGitHub: (url: string) => ipcRenderer.invoke(IPC.SKILLS_GITHUB_PREVIEW, url),
    importGitHub: (id: string) => ipcRenderer.invoke(IPC.SKILLS_GITHUB_IMPORT, id),
    update: (name: string, content: string) =>
      ipcRenderer.invoke(IPC.SKILLS_UPDATE, { name, content }),
    delete: (name: string) => ipcRenderer.invoke(IPC.SKILLS_DELETE, name),
    setLocked: (name: string, locked: boolean) =>
      ipcRenderer.invoke(IPC.SKILLS_SET_LOCKED, { name, locked }),
    setDisabled: (name: string, disabled: boolean) =>
      ipcRenderer.invoke(IPC.SKILLS_SET_DISABLED, { name, disabled }),
    listFiles: (name: string) => ipcRenderer.invoke(IPC.SKILLS_LIST_FILES, name),
    readFile: (name: string, path: string) =>
      ipcRenderer.invoke(IPC.SKILLS_READ_FILE, { name, path }),
    writeFile: (name: string, path: string, content: string) =>
      ipcRenderer.invoke(IPC.SKILLS_WRITE_FILE, { name, path, content }),
    deleteFile: (name: string, path: string) =>
      ipcRenderer.invoke(IPC.SKILLS_DELETE_FILE, { name, path }),
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(IPC.SKILLS_CHANGED, listener);
      return () => ipcRenderer.removeListener(IPC.SKILLS_CHANGED, listener);
    },
  },
  mcp: {
    list: () => ipcRenderer.invoke(IPC.MCP_LIST),
    get: (name: string) => ipcRenderer.invoke(IPC.MCP_GET, name),
    add: (name: string, block: unknown) => ipcRenderer.invoke(IPC.MCP_ADD, { name, block }),
    update: (name: string, block: unknown, nextName?: string) =>
      ipcRenderer.invoke(IPC.MCP_UPDATE, { name, block, nextName }),
    remove: (name: string) => ipcRenderer.invoke(IPC.MCP_REMOVE, name),
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(IPC.MCP_CHANGED, listener);
      return () => ipcRenderer.removeListener(IPC.MCP_CHANGED, listener);
    },
  },
  configBackup: {
    getBinding: () => ipcRenderer.invoke(IPC.CONFIG_BACKUP_GET_BINDING),
    saveSettings: (settings: { remoteUrl: string; machineLabel: string }) =>
      ipcRenderer.invoke(IPC.CONFIG_BACKUP_SAVE_SETTINGS, settings),
    list: () => ipcRenderer.invoke(IPC.CONFIG_BACKUP_LIST),
    run: (selectedIds: string[]) => ipcRenderer.invoke(IPC.CONFIG_BACKUP_RUN, selectedIds),
    listSources: (remoteUrl: string) => ipcRenderer.invoke(IPC.CONFIG_BACKUP_LIST_SOURCES, remoteUrl),
    listImportItems: (remoteUrl: string, sourceRevision: string) =>
      ipcRenderer.invoke(IPC.CONFIG_BACKUP_LIST_IMPORT_ITEMS, { remoteUrl, sourceRevision }),
    applyImport: (remoteUrl: string, sourceRevision: string, selectedIds: string[]) =>
      ipcRenderer.invoke(IPC.CONFIG_BACKUP_APPLY_IMPORT, { remoteUrl, sourceRevision, selectedIds }),
  },
  app: {
    onExitPrepare: (callback: (request: import('../shared/app-exit').AppExitRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, request: import('../shared/app-exit').AppExitRequest) => callback(request);
      ipcRenderer.on(IPC.APP_EXIT_PREPARE, listener);
      return () => ipcRenderer.removeListener(IPC.APP_EXIT_PREPARE, listener);
    },
    onExitCancel: (callback: (request: import('../shared/app-exit').AppExitRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, request: import('../shared/app-exit').AppExitRequest) => callback(request);
      ipcRenderer.on(IPC.APP_EXIT_CANCEL, listener);
      return () => ipcRenderer.removeListener(IPC.APP_EXIT_CANCEL, listener);
    },
    exitPrepared: (result: import('../shared/app-exit').AppExitResult): void => ipcRenderer.send(IPC.APP_EXIT_RESULT, result),
    logsPath: (): Promise<string> => ipcRenderer.invoke(IPC.APP_LOGS_PATH),
    debugLog: (tag: string, msg: string): void => ipcRenderer.send(IPC.APP_DEBUG_LOG, tag, msg),
  },
  find: {
    query: (text: string, opts: { forward: boolean; findNext: boolean }): void =>
      ipcRenderer.send(IPC.WINDOW_FIND, { text, forward: opts.forward, findNext: opts.findNext }),
    stop: (): void => ipcRenderer.send(IPC.WINDOW_STOP_FIND),
    onResult: (callback: (result: { activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, result: { activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => callback(result);
      ipcRenderer.on(IPC.WINDOW_FIND_RESULT, listener);
      return () => ipcRenderer.removeListener(IPC.WINDOW_FIND_RESULT, listener);
    },
  },
  web: {
    onSwitchTab: (callback: (number: number) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, number: number) => callback(number);
      ipcRenderer.on(IPC.WEB_SWITCH_TAB, listener);
      return () => ipcRenderer.removeListener(IPC.WEB_SWITCH_TAB, listener);
    },
    listSessions: () => ipcRenderer.invoke(IPC.WEB_LIST_SESSIONS),
    deleteSession: (domain: string) => ipcRenderer.invoke(IPC.WEB_DELETE_SESSION, domain),
    listGrants: () => ipcRenderer.invoke(IPC.WEB_LIST_GRANTS),
    revokeGrant: (projectId: string, origin: string) =>
      ipcRenderer.invoke(IPC.WEB_REVOKE_GRANT, { projectId, origin }),
    onPermissionRequest: (callback: (req: { requestId: string; origin: string; registrableDomain: string | null; method: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, req: any) => callback(req);
      ipcRenderer.on(IPC.WEB_PERMISSION_REQUEST, listener);
      return () => ipcRenderer.removeListener(IPC.WEB_PERMISSION_REQUEST, listener);
    },
    resolvePermission: (requestId: string, decision: 'once' | 'always' | 'deny') =>
      ipcRenderer.invoke(IPC.WEB_PERMISSION_RESOLVE, { requestId, decision }),
    onPermissionClose: (callback: (requestId: string) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { requestId: string }) => callback(payload.requestId);
      ipcRenderer.on(IPC.WEB_PERMISSION_CLOSE, listener);
      return () => ipcRenderer.removeListener(IPC.WEB_PERMISSION_CLOSE, listener);
    },
    // browser_open: per-call Open/Deny confirm (never remembered).
    onBrowserOpenRequest: (callback: (req: { requestId: string; url: string; origin: string; registrableDomain: string | null; reason?: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, req: any) => callback(req);
      ipcRenderer.on(IPC.WEB_BROWSER_OPEN_REQUEST, listener);
      return () => ipcRenderer.removeListener(IPC.WEB_BROWSER_OPEN_REQUEST, listener);
    },
    resolveBrowserOpen: (requestId: string, decision: 'open' | 'deny') =>
      ipcRenderer.invoke(IPC.WEB_BROWSER_OPEN_RESOLVE, { requestId, decision }),
    onBrowserOpenClose: (callback: (requestId: string) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { requestId: string }) => callback(payload.requestId);
      ipcRenderer.on(IPC.WEB_BROWSER_OPEN_CLOSE, listener);
      return () => ipcRenderer.removeListener(IPC.WEB_BROWSER_OPEN_CLOSE, listener);
    },
    // main→renderer: open a Web tab (in projectId) navigated to url (post-approval).
    onOpenTab: (callback: (projectId: string, url: string) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { projectId: string; url: string }) => callback(payload.projectId, payload.url);
      ipcRenderer.on(IPC.WEB_OPEN_TAB, listener);
      return () => ipcRenderer.removeListener(IPC.WEB_OPEN_TAB, listener);
    },
  },
  externalUrlIntent: {
    request: (input: import('../shared/external-url-intent').ExternalUrlIntentInput) =>
      ipcRenderer.invoke(IPC.EXTERNAL_URL_INTENT_SUBMIT, input),
    resolve: (requestId: string, decision: import('../shared/external-url-intent').ExternalUrlIntentDecision) =>
      ipcRenderer.invoke(IPC.EXTERNAL_URL_INTENT_RESOLVE, { requestId, decision }),
    onRequest: (callback: (request: import('../shared/external-url-intent').ExternalUrlIntentRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, request: import('../shared/external-url-intent').ExternalUrlIntentRequest) => callback(request);
      ipcRenderer.on(IPC.EXTERNAL_URL_INTENT_REQUEST, listener);
      return () => ipcRenderer.removeListener(IPC.EXTERNAL_URL_INTENT_REQUEST, listener);
    },
    onClose: (callback: (requestId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { requestId: string }) => callback(payload.requestId);
      ipcRenderer.on(IPC.EXTERNAL_URL_INTENT_CLOSE, listener);
      return () => ipcRenderer.removeListener(IPC.EXTERNAL_URL_INTENT_CLOSE, listener);
    },
  },
  pm: {
    send: (message: string) => ipcRenderer.invoke(IPC.PM_SEND, message),
    stop: () => ipcRenderer.invoke(IPC.PM_STOP),
    history: () => ipcRenderer.invoke(IPC.PM_HISTORY),
    clear: () => ipcRenderer.invoke(IPC.PM_CLEAR),
    compact: () => ipcRenderer.invoke(IPC.PM_COMPACT) as Promise<{ kept: number; removed: number }>,
    syncState: (state: any) => ipcRenderer.send(IPC.PM_SYNC_STATE, state),
    setAwayMode: (on: boolean) => ipcRenderer.invoke(IPC.PM_AWAY_MODE, on),
    getAwayMode: () => ipcRenderer.invoke(IPC.PM_AWAY_MODE_GET) as Promise<boolean>,
    listModels: (baseURL: string) =>
      ipcRenderer.invoke(IPC.PM_LIST_MODELS, baseURL) as Promise<import('../shared/types').PmListModelsResult>,
    onAwayMode: (callback: (on: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, on: boolean) => callback(on);
      ipcRenderer.on(IPC.PM_AWAY_MODE, listener);
      return () => ipcRenderer.removeListener(IPC.PM_AWAY_MODE, listener);
    },
    setActive: (on: boolean) => ipcRenderer.invoke(IPC.PM_SET_ACTIVE, on),
    getActive: () => ipcRenderer.invoke(IPC.PM_ACTIVE_GET) as Promise<boolean>,
    onActive: (callback: (on: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, on: boolean) => callback(on);
      ipcRenderer.on(IPC.PM_ACTIVE, listener);
      return () => ipcRenderer.removeListener(IPC.PM_ACTIVE, listener);
    },
    onActiveError: (callback: (reason: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, reason: string) => callback(reason);
      ipcRenderer.on(IPC.PM_ACTIVE_ERROR, listener);
      return () => ipcRenderer.removeListener(IPC.PM_ACTIVE_ERROR, listener);
    },
    onStream: (callback: (chunk: import('../shared/types').PmStreamChunk) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, chunk: import('../shared/types').PmStreamChunk) => {
        callback(chunk);
      };
      ipcRenderer.on(IPC.PM_STREAM, listener);
      return () => ipcRenderer.removeListener(IPC.PM_STREAM, listener);
    },
  },
  autopilot: {
    current: () => ipcRenderer.invoke(AUTOPILOT_IPC.CURRENT),
    control: (action: TaskControl) => ipcRenderer.invoke(AUTOPILOT_IPC.CONTROL, action),
    startup: (id: string, text: string, notes: string[]) => ipcRenderer.invoke(AUTOPILOT_IPC.STARTUP, id, text, notes),
    settle: (id: string, error?: string) => ipcRenderer.invoke(AUTOPILOT_IPC.SETTLE, id, error),
    onUpdate: (cb: (snapshot: AutopilotSnapshot, firstAssignment?: import('@shared/agent-delegation').AgentViewRef) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, ...args: Parameters<typeof cb>) => cb(...args);
      ipcRenderer.on(AUTOPILOT_IPC.UPDATE, listener); return () => ipcRenderer.removeListener(AUTOPILOT_IPC.UPDATE, listener);
    },
    onWorker: (kind: 'open' | 'remove', cb: (request: DesktopWorkerRequest) => void) => {
      const channel = kind === 'open' ? AUTOPILOT_IPC.OPEN : AUTOPILOT_IPC.REMOVE;
      const listener = (_event: Electron.IpcRendererEvent, request: DesktopWorkerRequest) => cb(request);
      ipcRenderer.on(channel, listener); return () => ipcRenderer.removeListener(channel, listener);
    },
  },
  delegation: {
    handoff: (request: import('../shared/agent-delegation').WorktreeHandoff) => ipcRenderer.invoke(DELEGATION.IPC.CREATE, request),
    current: () => ipcRenderer.invoke(DELEGATION.IPC.CURRENT),
    action: (payload: import('../shared/agent-delegation').DelegationUiAction) => ipcRenderer.invoke(DELEGATION.IPC.ACTION, payload),
    resolve: (requestId: string, target: import('../shared/agent-delegation').AgentViewRef | null) => ipcRenderer.invoke(DELEGATION.IPC.RESOLVE, { requestId, target }),
    prepareClose: (tabIds: string[], discard = false, disconnect = false) => ipcRenderer.invoke(DELEGATION.IPC.PREPARE_CLOSE, { tabIds, discard, disconnect }),
    rename: (tabId: string, displayName: string) => ipcRenderer.invoke(DELEGATION.IPC.RENAME, { tabId, displayName }),
    onUpdate: (callback: (value: import('../shared/agent-delegation').DelegationSnapshot[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import('../shared/agent-delegation').DelegationSnapshot[]) => callback(value);
      ipcRenderer.on(DELEGATION.IPC.UPDATE, listener); return () => ipcRenderer.removeListener(DELEGATION.IPC.UPDATE, listener);
    },
    onPicker: (callback: (value: import('../shared/agent-delegation').DelegationPicker) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import('../shared/agent-delegation').DelegationPicker) => callback(value);
      ipcRenderer.on(DELEGATION.IPC.PICKER, listener); return () => ipcRenderer.removeListener(DELEGATION.IPC.PICKER, listener);
    },
    onPickerClose: (callback: (value: { requestId: string }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, value: { requestId: string }) => callback(value);
      ipcRenderer.on(DELEGATION.IPC.PICKER_CLOSE, listener); return () => ipcRenderer.removeListener(DELEGATION.IPC.PICKER_CLOSE, listener);
    },
  },
  agent: {
    skillCommands: (tabId: string) => ipcRenderer.invoke(IPC.AGENT_SKILL_COMMANDS, tabId),
    searchMentionFiles: (tabId: string, query: string) => ipcRenderer.invoke(IPC.AGENT_SEARCH_MENTION_FILES, tabId, query),
    getMemoryUsage: () =>
      ipcRenderer.invoke(IPC.AGENT_MEMORY_USAGE_CURRENT) as Promise<import('../shared/process-memory').ProcessMemorySummary | null>,
    onMemoryUsage: (callback: (summary: import('../shared/process-memory').ProcessMemorySummary) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, summary: import('../shared/process-memory').ProcessMemorySummary) => callback(summary);
      ipcRenderer.on(IPC.AGENT_MEMORY_USAGE, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_MEMORY_USAGE, listener);
    },
    init: (tabId: string, cwd: string, connection: unknown, provider: string, sessionId?: string, opts?: Record<string, unknown>) =>
      ipcRenderer.invoke(IPC.AGENT_INIT, { tabId, cwd, connection, provider, sessionId, ...opts }),
    send: (tabId: string, input: import('../shared/agent-input').AgentInputRequest) =>
      ipcRenderer.invoke(IPC.AGENT_SEND, { tabId, ...input } satisfies import('../shared/agent-input').AgentInputEnvelope),
    stop: (tabId: string, showFeedback?: boolean) =>
      ipcRenderer.invoke(IPC.AGENT_STOP, { tabId, showFeedback }),
    cancelQueued: (tabId: string, clientMsgId: string) =>
      ipcRenderer.invoke(IPC.AGENT_CANCEL_QUEUED, { tabId, clientMsgId }),
    configure: (tabId: string, request: import('../shared/agent-config-control').ConfigControlRequest) =>
      ipcRenderer.invoke(IPC.AGENT_CONFIGURE, { tabId, request }),
    onConfigControl: (cb: (tabId: string, update: import('../shared/agent-config-control').ConfigControlUpdate) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, tabId: string, update: import('../shared/agent-config-control').ConfigControlUpdate) => cb(tabId, update);
      ipcRenderer.on(IPC.AGENT_CONFIG_CONTROL, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_CONFIG_CONTROL, listener);
    },
    destroy: (tabId: string) =>
      ipcRenderer.invoke(IPC.AGENT_DESTROY, { tabId }),
    resolvePermission: (tabId: string, toolUseId: string, allow: boolean, scope?: 'once' | 'session') =>
      ipcRenderer.invoke(IPC.AGENT_RESOLVE_PERMISSION, { tabId, toolUseId, allow, scope }),
    resolvePicker: (
      tabId: string,
      pickerId: string,
      payload: { answers: Array<string | string[]> } | { cancelled: true },
    ) => ipcRenderer.invoke(IPC.AGENT_RESOLVE_PICKER, { tabId, pickerId, payload }),
    storeCredential: (tabId: string, key: string) =>
      ipcRenderer.invoke(IPC.AGENT_STORE_CREDENTIAL, { tabId, key }),
    clearCredential: (tabId: string) =>
      ipcRenderer.invoke(IPC.AGENT_CLEAR_CREDENTIAL, { tabId }),
    checkAuth: (tabId: string) =>
      ipcRenderer.invoke(IPC.AGENT_CHECK_AUTH, { tabId }),
    startLogin: (tabId: string) =>
      ipcRenderer.invoke(IPC.AGENT_START_LOGIN, { tabId }),
    cancelLogin: (tabId: string) =>
      ipcRenderer.invoke(IPC.AGENT_CANCEL_LOGIN, { tabId }),
    submitLoginCode: (tabId: string, attemptId: string, code: string) =>
      ipcRenderer.invoke(IPC.AGENT_SUBMIT_LOGIN_CODE, { tabId, attemptId, code }),
    fetchTaskOutput: (tabId: string, taskId: string) =>
      ipcRenderer.invoke(IPC.AGENT_READ_TASK_OUTPUT, { tabId, taskId }),
    stopTask: (tabId: string, taskId: string) =>
      ipcRenderer.invoke(IPC.AGENT_STOP_TASK, { tabId, taskId }),
    onMessage: (callback: (tabId: string, msg: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, msg: unknown) => callback(tabId, msg);
      ipcRenderer.on(IPC.AGENT_MESSAGE, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_MESSAGE, listener);
    },
    onStream: (callback: (tabId: string, chunk: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, chunk: unknown) => callback(tabId, chunk);
      ipcRenderer.on(IPC.AGENT_STREAM, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_STREAM, listener);
    },
    onStatus: (callback: (tabId: string, status: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, status: unknown) => callback(tabId, status);
      ipcRenderer.on(IPC.AGENT_STATUS, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_STATUS, listener);
    },
    onPlan: (callback: (tabId: string, payload: { content: string }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, payload: { content: string }) => callback(tabId, payload);
      ipcRenderer.on(IPC.AGENT_PLAN, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_PLAN, listener);
    },
    onBackgroundTasks: (callback: (tabId: string, event: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, event: unknown) => callback(tabId, event);
      ipcRenderer.on(IPC.AGENT_BACKGROUND_TASKS, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_BACKGROUND_TASKS, listener);
    },
    onShelfMcpStatus: (callback: (tabId: string, status: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, status: unknown) => callback(tabId, status);
      ipcRenderer.on(IPC.AGENT_SHELF_MCP_STATUS, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_SHELF_MCP_STATUS, listener);
    },
    onQueue: (callback: (tabId: string, items: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, items: unknown) => callback(tabId, items);
      ipcRenderer.on(IPC.AGENT_QUEUE, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_QUEUE, listener);
    },
    onConnectionHealth: (callback: (tabId: string, health: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, health: unknown) => callback(tabId, health);
      ipcRenderer.on(IPC.AGENT_CONNECTION_HEALTH, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_CONNECTION_HEALTH, listener);
    },
    onPermissionRequest: (callback: (tabId: string, req: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, req: unknown) => callback(tabId, req);
      ipcRenderer.on(IPC.AGENT_PERMISSION_REQUEST, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_PERMISSION_REQUEST, listener);
    },
    onPickerRequest: (callback: (tabId: string, req: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, req: unknown) => callback(tabId, req);
      ipcRenderer.on(IPC.AGENT_PICKER_REQUEST, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_PICKER_REQUEST, listener);
    },
    onCapabilities: (callback: (tabId: string, caps: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, caps: unknown) => callback(tabId, caps);
      ipcRenderer.on(IPC.AGENT_CAPABILITIES, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_CAPABILITIES, listener);
    },
    onAuthRequired: (callback: (tabId: string, provider: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, provider: string) => callback(tabId, provider);
      ipcRenderer.on(IPC.AGENT_AUTH_REQUIRED, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_AUTH_REQUIRED, listener);
    },
    onInitStatus: (callback: (tabId: string, status: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, status: unknown) => callback(tabId, status);
      ipcRenderer.on(IPC.AGENT_INIT_STATUS, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_INIT_STATUS, listener);
    },
    onLoginPrompt: (callback: (tabId: string, prompt: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, prompt: unknown) => callback(tabId, prompt);
      ipcRenderer.on(IPC.AGENT_LOGIN_PROMPT, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_LOGIN_PROMPT, listener);
    },
    onLoginDone: (callback: (tabId: string, result: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tabId: string, result: unknown) => callback(tabId, result);
      ipcRenderer.on(IPC.AGENT_LOGIN_DONE, listener);
      return () => ipcRenderer.removeListener(IPC.AGENT_LOGIN_DONE, listener);
    },
  },
  updater: {
    check: () => ipcRenderer.invoke(IPC.UPDATE_CHECK),
    download: () => ipcRenderer.invoke(IPC.UPDATE_DOWNLOAD),
    install: () => ipcRenderer.invoke(IPC.UPDATE_INSTALL),
    onStatus: (callback: (status: import('../shared/types').UpdateStatus) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: import('../shared/types').UpdateStatus) => {
        callback(status);
      };
      ipcRenderer.on(IPC.UPDATE_STATUS, listener);
      return () => ipcRenderer.removeListener(IPC.UPDATE_STATUS, listener);
    },
  },
});
