import type { WorktreeBranchCleanup, WorktreeSource } from '@shared/worktree';
import { METRICS_PRELOAD_ARGUMENT, type PerformanceMetricsApi } from '@shared/performance-metrics';
import { AUTHORIZATION_IPC, type AuthorizationPane, type AuthorizationRequest } from '@shared/authorization';
import type { AgentHistoryApi } from '@shared/agent-history';
import { NOTES_TRASH_IPC, type NoteTrashTarget } from '@shared/notes-trash';
import type { NoteAssignmentAction } from '@shared/note-assignment';
import type { ConsultationApi } from '@shared/agent-consultation';
import { PROJECT_WINDOW_PRELOAD_ARGUMENT, type ProjectWindowSnapshot } from '@shared/project-window';
import type { SearchRuntimeReport } from '@shared/search-everywhere';
import type { Destination } from '@shared/search-recents';
import { ATTENTION_IPC, type AttentionBlocker, type AttentionHandoff, type AttentionItem, type AttentionWorker } from '@shared/attention';
import type { SSHTarget } from '@shared/types';
import type { AutopilotSnapshot, DesktopWorkerRequest, TaskControl } from '@shared/autopilot';
import { contextBridge, ipcRenderer as electronIpcRenderer } from 'electron';
import type { WorktreeStartupOptions, WorktreeCreateProposal } from '@shared/worktree-child-config';
import { IPC } from '@shared/ipc-channels';
import { AUTOPILOT_IPC, DELEGATION, type DelegationPicker } from '@shared/agent-delegation';
import { LINK_OPEN, type LinkOpenInput } from '@shared/link-open-intent';
import type { BoardRecord } from '@shared/agent-message-board';
import type { WorktreePrefsQuery, WorktreePrefsDraft } from '@shared/worktree-agent-prefs';
import { isOrdinaryReloadDomKey, WEB_ADDRESS_CLASS } from '@shared/reload-shortcut';
import { OPEN_SHELF_MODAL_SURFACE } from '@shared/shelf-modal';

import { NOTES_IMPORT_IPC } from '@shared/notes-import';
import { createNotesImportApi } from './notes-import-preload';

const detached = process.argv.includes(PROJECT_WINDOW_PRELOAD_ARGUMENT);
const projectWindowInvokes = new Set<string>([
  ...Object.values(NOTES_IMPORT_IPC),
  IPC.SEARCH_EVERYWHERE_SNAPSHOT, IPC.SEARCH_EVERYWHERE_JUMP,
  AUTHORIZATION_IPC.current, IPC.WEB_PERMISSION_RESOLVE, IPC.WEB_BROWSER_OPEN_RESOLVE,
  ATTENTION_IPC.jump, ATTENTION_IPC.confirmJump, ATTENTION_IPC.workers,
  IPC.PROJECT_WINDOW_BOOT, IPC.PROJECT_WINDOW_CAPTURED, IPC.PROJECT_WINDOW_READY, IPC.PROJECT_WINDOW_RETURN,
  IPC.PROJECT_GET_ALL, IPC.PROJECT_UPDATE, IPC.SETTINGS_LOAD,
  IPC.NOTES_LIST, IPC.NOTES_GET, IPC.ROOT_NOTES_LIST, IPC.ROOT_NOTES_GET,
  IPC.NOTES_CREATE, IPC.NOTES_QUICK_CREATE, IPC.NOTES_UPDATE, IPC.NOTES_DELETE, IPC.NOTES_DELETE_ALL_DONE,
  IPC.NOTES_SAVE_IMAGE, IPC.NOTES_READ_IMAGE, IPC.AGENT_BOARD_LIST, IPC.AGENT_BOARD_GET,
  ...Object.values(NOTES_TRASH_IPC),
  IPC.PTY_SPAWN, IPC.PTY_ATTACH, IPC.PTY_KILL, IPC.PTY_PREVIEW_FILE, IPC.PTY_RECALL_COMMAND,
  IPC.CONSULTATION_LIST, IPC.CONSULTATION_OWNERS, IPC.CONSULTATION_HISTORY, IPC.CONSULTATION_DISMISS,
  IPC.AGENT_HISTORY_LOAD_LATEST, IPC.AGENT_HISTORY_SAVE_DELTA, IPC.AGENT_HISTORY_CLEAR_SESSION,
  IPC.AGENT_HISTORY_MIGRATION_STATUS,
  IPC.AGENT_INIT, IPC.AGENT_READ_REPLY_IMAGE, IPC.AGENT_SKILL_COMMANDS, IPC.AGENT_SEARCH_MENTION_FILES, IPC.AGENT_SEND,
  IPC.AGENT_STOP, IPC.AGENT_DESTROY, IPC.AGENT_RESOLVE_PERMISSION, IPC.AGENT_RESOLVE_PICKER,
  IPC.AGENT_READ_TASK_OUTPUT, IPC.AGENT_STOP_TASK, IPC.AGENT_CANCEL_QUEUED, IPC.AGENT_CONFIGURE,
  DELEGATION.IPC.RENAME, DELEGATION.IPC.PREPARE_CLOSE,
]);
const projectWindowSends = new Set<string>([
  IPC.SEARCH_EVERYWHERE_REPORT, IPC.SEARCH_EVERYWHERE_CONFIRM,
  ATTENTION_IPC.report, AUTHORIZATION_IPC.pane,
  IPC.PTY_INPUT, IPC.PTY_RESIZE, IPC.PTY_MUTE, IPC.APP_EXIT_RESULT, IPC.APP_DEBUG_LOG,
]);

const ipcRenderer = {
  invoke(channel: string, ...args: unknown[]) {
    if (detached && !projectWindowInvokes.has(channel)) return Promise.reject(new Error('IPC is unavailable in a project window'));
    return electronIpcRenderer.invoke(channel, ...args);
  },
  send(channel: string, ...args: unknown[]): void {
    if (!detached || projectWindowSends.has(channel)) electronIpcRenderer.send(channel, ...args);
  },
  on: electronIpcRenderer.on.bind(electronIpcRenderer),
  removeListener: electronIpcRenderer.removeListener.bind(electronIpcRenderer),
};

function onProjectWindowEvent<T extends unknown[]>(channel: string, callback: (...args: T) => void) {
  const listener = (_event: Electron.IpcRendererEvent, ...args: T) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// Read the current key target before Terminal or Agent handlers can consume it.
window.addEventListener('keydown', (event) => {
  if (!event.isTrusted || !isOrdinaryReloadDomKey(event, process.platform === 'darwin')) return;
  if (document.querySelector(OPEN_SHELF_MODAL_SURFACE)) return;
  if (event.target instanceof HTMLInputElement && event.target.classList.contains(WEB_ADDRESS_CLASS)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) ipcRenderer.send(IPC.WINDOW_CONFIRM_RELOAD);
}, true);

if (process.argv.includes(METRICS_PRELOAD_ARGUMENT)) {
  contextBridge.exposeInMainWorld('performanceMetrics', {
    snapshot: filter => electronIpcRenderer.invoke(IPC.PERFORMANCE_METRICS_SNAPSHOT, filter),
    reset: () => electronIpcRenderer.invoke(IPC.PERFORMANCE_METRICS_RESET),
    appearance: () => electronIpcRenderer.invoke(IPC.PERFORMANCE_METRICS_APPEARANCE),
  } satisfies PerformanceMetricsApi);
} else contextBridge.exposeInMainWorld('shelfApi', {
  notesImport: createNotesImportApi(ipcRenderer),
  openPerformanceMetrics: (): Promise<void> => ipcRenderer.invoke(IPC.PERFORMANCE_METRICS_OPEN),
  authorization: {
    current: (): Promise<AuthorizationRequest[]> => ipcRenderer.invoke(AUTHORIZATION_IPC.current),
    onChanged: (callback: () => void) => onProjectWindowEvent(AUTHORIZATION_IPC.changed, callback),
    pane: (pane: AuthorizationPane | null) => ipcRenderer.send(AUTHORIZATION_IPC.pane, pane),
  },
  attention: {
    report: (items: AttentionBlocker[], handoff?: AttentionHandoff) => ipcRenderer.send(ATTENTION_IPC.report, { items, handoff }),
    jump: (occurrence: number, enterCode?: string): Promise<boolean> => ipcRenderer.invoke(ATTENTION_IPC.jump, occurrence, enterCode),
    confirmJump: (requestId: number, actionable: boolean): Promise<boolean> => ipcRenderer.invoke(ATTENTION_IPC.confirmJump, requestId, actionable),
    workers: (): Promise<AttentionWorker[]> => ipcRenderer.invoke(ATTENTION_IPC.workers),
    onUpdate: (callback: (items: AttentionItem[]) => void) => onProjectWindowEvent(ATTENTION_IPC.update, callback),
    onRefresh: (callback: (handoff?: AttentionHandoff) => void) => onProjectWindowEvent(ATTENTION_IPC.refresh, callback),
    onNavigate: (callback: (requestId: number, item: AttentionItem, enterCode?: string) => void) => onProjectWindowEvent(ATTENTION_IPC.navigate, callback),
    onWorkers: (callback: (workers: AttentionWorker[]) => void) => onProjectWindowEvent(ATTENTION_IPC.workers, callback),
  },
  onSystemResume: (callback: () => void) => onProjectWindowEvent(IPC.WINDOW_SYSTEM_RESUMED, callback),
  searchEverywhere: {
    onOpen: (callback: () => void) => onProjectWindowEvent(IPC.SEARCH_EVERYWHERE_OPEN, callback),
    report: (report: SearchRuntimeReport) => ipcRenderer.send(IPC.SEARCH_EVERYWHERE_REPORT, report),
    snapshot: () => ipcRenderer.invoke(IPC.SEARCH_EVERYWHERE_SNAPSHOT),
    jump: (destination: Destination) => ipcRenderer.invoke(IPC.SEARCH_EVERYWHERE_JUMP, destination),
    confirm: (id: number, accepted: boolean) => ipcRenderer.send(IPC.SEARCH_EVERYWHERE_CONFIRM, id, accepted),
    onChanged: (callback: () => void) => onProjectWindowEvent(IPC.SEARCH_EVERYWHERE_CHANGED, callback),
    onNavigate: (callback: (id: number, destination: Destination) => void) => onProjectWindowEvent(IPC.SEARCH_EVERYWHERE_NAVIGATE, callback),
  },
  projectWindow: {
    boot: () => ipcRenderer.invoke(IPC.PROJECT_WINDOW_BOOT),
    open: (projectId: string) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_OPEN, projectId),
    focus: (projectId: string) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_FOCUS, projectId),
    returnToMain: (projectId: string) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_RETURN, projectId),
    captured: (projectId: string, snapshot: ProjectWindowSnapshot) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_CAPTURED, projectId, snapshot),
    ready: (projectId: string) => ipcRenderer.invoke(IPC.PROJECT_WINDOW_READY, projectId),
    onCapture: (callback: (projectId: string) => void) => onProjectWindowEvent(IPC.PROJECT_WINDOW_CAPTURE, callback),
    onRestore: (callback: (projectId: string, snapshot: ProjectWindowSnapshot) => void) => onProjectWindowEvent(IPC.PROJECT_WINDOW_RESTORE, callback),
    onChanged: (callback: (projectIds: string[]) => void) => onProjectWindowEvent(IPC.PROJECT_WINDOW_CHANGED, callback),
  },
  workerAuthorization: {
    choose: (requestId: string, index: number | null) => ipcRenderer.send(IPC.WORKER_AUTHORIZATION_RESULT, requestId, index),
  },
  linkOpen: (input: LinkOpenInput) => ipcRenderer.invoke(LINK_OPEN.submit, input),
  openLocalDocument: (input: LinkOpenInput) => ipcRenderer.invoke(LINK_OPEN.openDocument, input),
  pty: {
    attach: (payload: import('@shared/types').PtyAttachPayload) => ipcRenderer.invoke(IPC.PTY_ATTACH, payload),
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
    previewFile: (payload: import('@shared/link-open-intent').TerminalPreviewInput) => ipcRenderer.invoke(IPC.PTY_PREVIEW_FILE, payload),
    recallCommand: (payload: import('@shared/terminal-recall').TerminalRecallInput) => ipcRenderer.invoke(IPC.PTY_RECALL_COMMAND, payload),
    onData: (callback: (tabId: string, data: string, source: import('@shared/terminal-shell-integration').PtyDataSource, boundaries?: import('@shared/types').PtyDataPayload['boundaries']) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: import('@shared/types').PtyDataPayload) => {
        callback(payload.tabId, payload.data, payload.source, payload.boundaries);
      };
      ipcRenderer.on(IPC.PTY_DATA, listener);
      return () => ipcRenderer.removeListener(IPC.PTY_DATA, listener);
    },
    onShellState: (callback: (payload: import('@shared/terminal-shell-integration').PtyShellStatePayload) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: import('@shared/terminal-shell-integration').PtyShellStatePayload) => callback(payload);
      ipcRenderer.on(IPC.PTY_SHELL_STATE, listener);
      return () => ipcRenderer.removeListener(IPC.PTY_SHELL_STATE, listener);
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
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(IPC.PROJECT_CHANGED, listener);
      return () => ipcRenderer.removeListener(IPC.PROJECT_CHANGED, listener);
    },
    getAll: () => ipcRenderer.invoke(IPC.PROJECT_GET_ALL),
    add: (input: unknown) => ipcRenderer.invoke(IPC.PROJECT_ADD, input),
    update: (projectId: string, mutation: import('@shared/project-mutations').ProjectMutation) => ipcRenderer.invoke(IPC.PROJECT_UPDATE, projectId, mutation),
    delete: (projectId: string, expectedProjectIds?: readonly string[]) => ipcRenderer.invoke(IPC.PROJECT_DELETE, projectId, expectedProjectIds),
    retryCleanup: (projectId: string) => ipcRenderer.invoke(IPC.PROJECT_RETRY_CLEANUP, projectId),
    reorder: (sourceId: string, targetId: string) => ipcRenderer.invoke(IPC.PROJECT_REORDER, sourceId, targetId),
    validateDirs: () => ipcRenderer.invoke(IPC.PROJECT_VALIDATE_DIRS),
  },
  dialog: {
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
  gitReview: (projectId: string, request: import('@shared/git-review').GitReviewRequest) =>
    ipcRenderer.invoke(IPC.GIT_REVIEW, projectId, request),
  git: {
    branchList: (connection: any, cwd: string) =>
      ipcRenderer.invoke(IPC.GIT_BRANCH_LIST, { connection, cwd }),
    checkDirty: (connection: any, cwd: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.GIT_CHECK_DIRTY, { connection, cwd }),
    checkout: (connection: any, cwd: string, branch: string): Promise<void> =>
      ipcRenderer.invoke(IPC.GIT_CHECKOUT, { connection, cwd, branch }),
    worktreeAdd: (connection: any, cwd: string, branch: string, newBranch: boolean, startup?: WorktreeStartupOptions, projectId?: string) =>
      ipcRenderer.invoke(IPC.GIT_WORKTREE_ADD, { connection, cwd, branch, newBranch, startup, projectId }),
    worktreeRemove: (projectId: string, source: WorktreeSource, discardedPaths?: string[], cleanup?: WorktreeBranchCleanup) =>
      ipcRenderer.invoke(IPC.GIT_WORKTREE_REMOVE, projectId, source, discardedPaths, cleanup),
    branchMerged: (connection: any, cwd: string, target: string, branch: string) =>
      ipcRenderer.invoke(IPC.GIT_BRANCH_MERGED, { connection, cwd, target, branch }),

  },
  worktree: {
    queryPrefs: (request: WorktreePrefsQuery) => ipcRenderer.invoke(IPC.WORKTREE_PREFS_QUERY, request),
    cancelPrefs: (id: string) => ipcRenderer.invoke(IPC.WORKTREE_PREFS_CANCEL, id),
    snapshotPrefs: (projectId: string, provider: string, sourceId: string | undefined, draft: WorktreePrefsDraft, worker = false) =>
      ipcRenderer.invoke(IPC.WORKTREE_PREFS_SNAPSHOT, projectId, provider, sourceId, draft, worker),
    legacyCheckoutFiles: (projectId: string) => ipcRenderer.invoke(IPC.WORKTREE_LEGACY_CHECKOUT_FILES, projectId),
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
  notesTrash: {
    list: (projectId: string) => ipcRenderer.invoke(NOTES_TRASH_IPC.list, projectId),
    readImage: (projectId: string, target: NoteTrashTarget, filename: string) =>
      ipcRenderer.invoke(NOTES_TRASH_IPC.readImage, projectId, target, filename),
    restore: (projectId: string, target: NoteTrashTarget) => ipcRenderer.invoke(NOTES_TRASH_IPC.restore, projectId, target),
    purge: (projectId: string, target: NoteTrashTarget | 'all') => ipcRenderer.invoke(NOTES_TRASH_IPC.purge, projectId, target),
  },
  notes: {
    onChanged: (callback: (rootId: string) => void) => onProjectWindowEvent(IPC.ROOT_NOTES_CHANGED, callback),
    listRoot: (projectId: string) => ipcRenderer.invoke(IPC.ROOT_NOTES_LIST, projectId),
    getRoot: (projectId: string, noteId: string) => ipcRenderer.invoke(IPC.ROOT_NOTES_GET, { projectId, noteId }),
    list: (projectId: string) => ipcRenderer.invoke(IPC.NOTES_LIST, projectId),
    get: (projectId: string, noteId: string) =>
      ipcRenderer.invoke(IPC.NOTES_GET, { projectId, noteId }),
    create: (projectId: string) => ipcRenderer.invoke(IPC.NOTES_CREATE, projectId),
    quickCreate: (projectId: string, body: string, images: import('@shared/markdown-note').QuickNoteImage[] = []) =>
      ipcRenderer.invoke(IPC.NOTES_QUICK_CREATE, { projectId, body, images }),
    update: (projectId: string, noteId: string, patch: import('@shared/markdown-note').MarkdownNoteUpdate) =>
      ipcRenderer.invoke(IPC.NOTES_UPDATE, { projectId, noteId, patch }),
    delete: (projectId: string, noteId: string, expectedRevision: number) =>
      ipcRenderer.invoke(IPC.NOTES_DELETE, { projectId, noteId, expectedRevision }),
    deleteAllDone: (projectId: string, targets: NoteTrashTarget[]): Promise<import('@shared/notes-trash').DoneNoteTrashResult[]> =>
      ipcRenderer.invoke(IPC.NOTES_DELETE_ALL_DONE, { projectId, targets }),
    saveImage: (projectId: string, noteId: string, buffer: ArrayBuffer, ext: string): Promise<string> =>
      ipcRenderer.invoke(IPC.NOTES_SAVE_IMAGE, { projectId, noteId, buffer, ext }),
    readImage: (projectId: string, noteId: string, filename: string): Promise<ArrayBuffer | null> =>
      ipcRenderer.invoke(IPC.NOTES_READ_IMAGE, { projectId, noteId, filename }),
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
    compare: () => ipcRenderer.invoke(IPC.CONFIG_BACKUP_COMPARE),
    preview: (request: import('@shared/config-backup').BackupPreviewRequest) =>
      ipcRenderer.invoke(IPC.CONFIG_BACKUP_PREVIEW, request),
    run: (selectedIds: string[], expected: import('@shared/config-backup').BackupExpectedRevisions) =>
      ipcRenderer.invoke(IPC.CONFIG_BACKUP_RUN, { selectedIds, expected }),
    listSources: (remoteUrl: string) => ipcRenderer.invoke(IPC.CONFIG_BACKUP_LIST_SOURCES, remoteUrl),
    listImportItems: (remoteUrl: string, sourceRevision: string) =>
      ipcRenderer.invoke(IPC.CONFIG_BACKUP_LIST_IMPORT_ITEMS, { remoteUrl, sourceRevision }),
    applyImport: (remoteUrl: string, sourceRevision: string, selectedIds: string[],
      expected: import('@shared/config-backup').BackupExpectedRevisions) =>
      ipcRenderer.invoke(IPC.CONFIG_BACKUP_APPLY_IMPORT, { remoteUrl, sourceRevision, selectedIds, expected }),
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
    listDownloadGrants: () => ipcRenderer.invoke(IPC.WEB_LIST_DOWNLOAD_GRANTS),
    revokeDownloadGrant: (projectId: string, origin: string, destinationKey: string) =>
      ipcRenderer.invoke(IPC.WEB_REVOKE_DOWNLOAD_GRANT, { projectId, origin, destinationKey }),
    listGrants: () => ipcRenderer.invoke(IPC.WEB_LIST_GRANTS),
    listOriginLabels: () => ipcRenderer.invoke(IPC.WEB_LIST_ORIGIN_LABELS),
    setOriginLabel: (origin: string, label: string) => ipcRenderer.invoke(IPC.WEB_SET_ORIGIN_LABEL, origin, label),
    revokeGrant: (projectId: string, origin: string) =>
      ipcRenderer.invoke(IPC.WEB_REVOKE_GRANT, { projectId, origin }),
    resolvePermission: (requestId: string, decision: 'once' | 'always' | 'deny') =>
      ipcRenderer.invoke(IPC.WEB_PERMISSION_RESOLVE, { requestId, decision }),
    // browser_open: per-call Open/Deny confirm (never remembered).
    resolveBrowserOpen: (requestId: string, decision: 'open' | 'deny') =>
      ipcRenderer.invoke(IPC.WEB_BROWSER_OPEN_RESOLVE, { requestId, decision }),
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
  autopilot: {
    noteAssignments: (projectId: string) => ipcRenderer.invoke(AUTOPILOT_IPC.NOTE_ASSIGNMENTS, projectId),
    noteRounds: (projectId: string) => ipcRenderer.invoke(AUTOPILOT_IPC.NOTE_ROUNDS, projectId),
    changeNoteAssignment: (projectId: string, action: NoteAssignmentAction) => ipcRenderer.invoke(AUTOPILOT_IPC.CHANGE_NOTE_ASSIGNMENT, projectId, action),
    current: () => ipcRenderer.invoke(AUTOPILOT_IPC.CURRENT),
    control: (action: TaskControl) => ipcRenderer.invoke(AUTOPILOT_IPC.CONTROL, action),
    startup: (id: string, text: string) => ipcRenderer.invoke(AUTOPILOT_IPC.STARTUP, id, text),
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
    prepareClose: (tabIds: string[], discard = false, disconnect = false) => ipcRenderer.invoke(DELEGATION.IPC.PREPARE_CLOSE, { tabIds, discard, disconnect }),
    rename: (tabId: string, displayName: string) => ipcRenderer.invoke(DELEGATION.IPC.RENAME, { tabId, displayName }),
    onUpdate: (callback: (value: import('../shared/agent-delegation').DelegationSnapshot[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import('../shared/agent-delegation').DelegationSnapshot[]) => callback(value);
      ipcRenderer.on(DELEGATION.IPC.UPDATE, listener); return () => ipcRenderer.removeListener(DELEGATION.IPC.UPDATE, listener);
    },
  },
  consultation: {
    list: (tabId) => ipcRenderer.invoke(IPC.CONSULTATION_LIST, tabId),
    owners: (projectId) => ipcRenderer.invoke(IPC.CONSULTATION_OWNERS, projectId),
    getHistory: (tabId, consultationId) => ipcRenderer.invoke(IPC.CONSULTATION_HISTORY, tabId, consultationId),
    dismiss: (tabId, consultationId) => ipcRenderer.invoke(IPC.CONSULTATION_DISMISS, tabId, consultationId),
    onUpdate: (callback) => onProjectWindowEvent(IPC.CONSULTATION_UPDATE, callback),
    onRawEvent: (callback) => onProjectWindowEvent(IPC.CONSULTATION_RAW_EVENT, callback),
  } satisfies ConsultationApi,
  agentHistory: {
    loadLatest: (sessionId, limit) => ipcRenderer.invoke(IPC.AGENT_HISTORY_LOAD_LATEST, sessionId, limit),
    saveDelta: (sessionId, messages, deletedIds) => ipcRenderer.invoke(IPC.AGENT_HISTORY_SAVE_DELTA, sessionId, messages, deletedIds),
    clearSession: sessionId => ipcRenderer.invoke(IPC.AGENT_HISTORY_CLEAR_SESSION, sessionId),
    getMigrationStatus: () => ipcRenderer.invoke(IPC.AGENT_HISTORY_MIGRATION_STATUS),
    importLegacyBatch: rows => ipcRenderer.invoke(IPC.AGENT_HISTORY_IMPORT_BATCH, rows),
    completeMigration: () => ipcRenderer.invoke(IPC.AGENT_HISTORY_COMPLETE_MIGRATION),
  } satisfies AgentHistoryApi,
  agent: {
    readReplyImage: (tabId: string, reference: string): Promise<import('@shared/agent-reply-image').AgentReplyImage | null> =>
      ipcRenderer.invoke(IPC.AGENT_READ_REPLY_IMAGE, tabId, reference),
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
