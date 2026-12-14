import { SOURCE_PANE_TAB_ATTRIBUTE } from '@shared/authorization';
import { projectAgentProviderEntries } from '@shared/agent-providers';
import { ShelfModalSurface } from './components/ShelfModalSurface';
import { attachTerminalTabs, composerDrafts, detachedProjectId, getDetachedProjects, setDetachedProjects, terminalSetups, transferredAgentTabs, type ComposerDraft } from './project-window-state';
import { flushAgentHistoryForHandoff, releaseTransferredAgentTab, restoreAgentTab, snapshotAgentTab } from './agentTabStore';
import { restoreProjectRuntime, type ProjectRuntimeState } from './store-projects';
import type { ProjectWindowSnapshot } from '@shared/project-window';
import { AutopilotSidebar } from './components/AutopilotSidebar';
import type { DesktopWorkerRequest } from '@shared/autopilot';
import { setAutopilotSnapshot, setAutopilotError } from './delegationStore';
import { orphanCleanupScope, orphanProjects, projectRemovalTargets } from '@shared/projects';
import { isWorktreeUnavailable, WorktreeScanOutcome } from '@shared/worktree';
import { clearValidatedWorktreeDirectories, setWorktreeScan, getProjectSliceSnapshot, setEditingProjectById } from './store';
import { projectRemovalConfirmation } from '@shared/project-removal-confirmation';
import { confirmProjectRemoval, RemoveProjectDialog } from './components/RemoveConfirmDialog';
import { debugLog } from './debugLog';
import { createPrefRecovery } from './agent-model-recovery';
import { PROJECT_EDIT_FIELD, PROJECT_MUTATION } from '@shared/project-mutations';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { TabBar } from './components/TabBar';
import { TerminalView } from './components/TerminalView';
import { AgentView } from './components/AgentView';
import { WebTabView } from './components/WebTabView';
import { GlobalRequestPrompts } from './components/GlobalRequestPrompts';
import { FolderPicker } from './components/FolderPicker';
import { SettingsPanel } from './components/SettingsPanel';
import { SearchBar } from './components/SearchBar';
import { ProjectEditPanel } from './components/ProjectEditPanel';
import { CommandPicker } from './components/CommandPicker';
import { WorktreeDialog } from './components/WorktreeDialog';
import { WorktreeCloseGate } from './components/WorktreeCloseGate';
import { ProjectNoticeBanner } from './components/ProjectNoticeBanner';
import { SshProjectConnectError, type SshProjectFailure } from './components/SshProjectConnectError';
import { establishProjectSsh } from './ssh-project-connect';
import { SSH_CONNECT_FAILURE } from '@shared/ssh-connect-failure';
import { BottomBar, BottomBarLocation, SWITCH_BRANCH_EVENT } from './components/BottomBar';
import { focusLocationPane } from './terminal-location';
import { AttentionQueue } from './components/AttentionQueue';
import { clearConnectionHealth, getTabConnectionHealth } from './store-connection-health';
import { DevToolsPanel } from './components/DevToolsPanel';
import { GitRightPanel } from './components/GitRightPanel';
import { NotesView } from './components/NotesView';
import { SkillsView } from './components/SkillsView';
import { McpView } from './components/McpView';
import { BackupView } from './components/BackupView';
import { QuickNoteOverlay } from './components/QuickNoteOverlay';
import { isMac, useKeybindings } from './hooks/useKeybindings';
import { moveMenuFocus } from './utils/renderer-overlay';
import { OPEN_SHELF_MODAL_SURFACE, type RemoveProjectConfirmation, type ShelfLinkPreview } from '@shared/shelf-modal';
import { useStore, setUpdateStatus, addTab, addTerminalTabForSource, getTabOpenBlockReason, setActiveTab, removeTab, setSplitTab, clearUnread, setInvalidProjects, setConnectionHealth, setActiveProjectById, getActiveProjectId, getProjectById, getProjectViews, getProjectIndexById, reconcileProjects, listStableProjectViews, showProjectNotice, validateAgentProviderForOpen, projectDisplayLabel, enqueueExternalUrlIntent, removeExternalUrlIntent, beginExternalUrlIntentResolution, setExternalUrlIntentError } from './store';
import { isAgentConnectionDead } from './store';
import type { ConnectionHealth } from '@shared/types';
import { SKILLS_PREVIEW_SOURCE, type ExternalUrlIntentDecision, type ExternalUrlIntentInput } from '@shared/external-url-intent';
import { DOCUMENT_SOURCE, LINK_OPEN, type DocumentSource, type LinkOpenInput, type TerminalPreviewInput } from '@shared/link-open-intent';
import { LinkPreview } from './components/LinkPreview';
import type { Project } from '@shared/projects';
import { disposeTerminal } from './components/TerminalView';
import { teardownTab, waitForAgentViewTeardown } from './tab-teardown';
import { on, emit, Events, onAgent, emitAgent, onBackup, onAddProject, onCloseTab, onNewAgentTab, emitNewAgentTab, onUpdateProject, emitUpdateProject } from './events';
import { bindAgentIPCGroup } from './events';
import { bindAgentStoreSubscriptions } from './agentTabSubscriptions';
import { bindDelegationEvents, prepareDelegationClose } from './delegation-events';
import { setAuthError, setInMemoryMax, setSaveThrottleMs, peekAgentTab, setInitStatus, setCapabilities, flushAgentHistoryForExit } from './agentTabStore';
import { revealFirstAutopilotAssignment, setAppExitPreparing } from './store-ui';
import { clearAgentSession, completeAgentHistoryCleanup, queueAgentHistoryCleanup, loadAgentHistoryCleanup, cancelAgentHistoryCleanup } from './storage/agent-history';
import { collectUnusedAgentViews } from './agent-view-cleanup';
import { bindProcessMemorySummary } from './process-memory-sync';
import { createProjectMutationCoordinator } from './project-mutation-coordinator';
import { createRendererProjectsRepositoryClient } from './projects-repository-client';
import { createProjectUpdateQueue, runProjectOperationWithRecovery } from './project-mutation-recovery';
import {
  acceptBackupPanelList,
  acceptImportApplyFailure,
  acceptImportApplySuccess,
  acceptImportItems,
  acceptImportSources,
  failBackupPanelRequest,
  failImportPanelRequest,
} from './backup-panel-store';

const projectCoordinator = createProjectMutationCoordinator(
  createRendererProjectsRepositoryClient(),
  { reconcile: reconcileProjects },
);
const queueProjectUpdate = createProjectUpdateQueue();

function reportProjectMutationError(operation: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[project-coordinator] operation=${operation} failed: ${message}`);
  void window.shelfApi.dialog.warn('Project update failed', message);
}

async function confirmProjectRetry(input: {
  operation: string;
  kind: 'mutation' | 'refresh';
  error: unknown;
}): Promise<boolean> {
  const detail = input.error instanceof Error ? input.error.message : String(input.error);
  const message = input.kind === 'refresh'
    ? `The project ${input.operation} was saved, but the project list could not be refreshed. Retry refresh?\n\n${detail}`
    : `The project ${input.operation} could not be saved. Retry?\n\n${detail}`;
  try {
    return await window.shelfApi.dialog.confirm('Project update failed', message, 'Retry');
  } catch (error) {
    console.error(`[project-recovery] prompt failed operation=${input.operation}`, error);
    return false;
  }
}

function runProjectOperation<T>(operation: string, action: () => Promise<T>) {
  return runProjectOperationWithRecovery({
    operation,
    action,
    refresh: () => projectCoordinator.refresh(),
    confirmRetry: confirmProjectRetry,
  });
}

async function cleanupAgentViews(projectId: string, candidates: readonly string[], settled: Promise<void> = Promise.resolve()) {
  try {
    await settled;
    const { tasks, parents } = await window.shelfApi.autopilot.current();
    const retained = [...parents.map(p => p.parent), ...tasks.flatMap(t => t.workers)].filter(v => v.projectId === projectId);
    const disposable = candidates.filter(id => !retained.some(v => v.agentViewId === id));
    await queueProjectUpdate(projectId, async () => {
      if (!disposable.length || !getProjectById(projectId)) return;
      const consultationOwners = new Set(await window.shelfApi.consultation.owners(projectId));
      await collectUnusedAgentViews(projectId, disposable.filter(id => !consultationOwners.has(id)), {
        getProject: getProjectById,
        settle: waitForAgentViewTeardown,
        clear: async sessionId => {
          const result = await runProjectOperation(`clear Agent history ${sessionId}`, () => clearAgentSession(sessionId));
          if (result.status === 'cancelled') throw result.error;
        },
        forget: async (id, sessionId) => {
          const result = await runProjectOperation(`forget Agent View ${sessionId}`, () =>
            projectCoordinator.save(id, { kind: PROJECT_MUTATION.FORGET_AGENT_VIEW, sessionId }));
          if (result.status === 'cancelled') throw result.error;
          if (!result.value.ok) throw new Error(`Unexpected cleanup conflict projectId=${id} sessionId=${sessionId}`);
        },
      });
    });
  } catch (error) {
    console.warn('[agent-view] cleanup incomplete; ownership retained for retry', { projectId, candidates, error });
    showProjectNotice({ projectId, severity: 'warning', message: 'Agent history cleanup incomplete. Remaining View records will be retried on next startup.' });
  }
}

async function recoverProjectCleanup(projectId: string, initial: import('@shared/projects').ProjectDeleteResult) {
  let result = initial;
  while (result.cleanupPending) {
    const leftover = result.leftover
      ? `\n\nTarget path: ${result.leftover.targetPath}\nReason: ${result.leftover.reason}`
      : '';
    const retry = await window.shelfApi.dialog.confirm(
      'Project removed with leftover data',
      `The project was removed, but some project data could not be cleaned up. Retry cleanup?${leftover}`,
      'Retry',
    ).catch((error) => {
      console.error(`[project-cleanup] prompt failed projectId=${projectId}`, error);
      return false;
    });
    if (!retry) return false;
    const recovered = await runProjectOperation('cleanup', () => projectCoordinator.retryCleanup(projectId));
    if (recovered.status === 'cancelled') return false;
    result = recovered.value;
  }
  return true;
}

const scanRequests = new Map<string, Promise<void>>();
function scanProjectWorktrees(projectId: string): Promise<void> {
  const project = getProjectById(projectId);
  if (!project) return Promise.resolve();
  const mainId = project.parentProjectId ?? project.id;
  const existing = scanRequests.get(mainId);
  if (existing) return existing;
  setWorktreeScan(mainId, { running: true, error: getProjectSliceSnapshot().worktreeScans[mainId]?.error ?? null });
  const applyAvailability = async () => {
    for (const child of getProjectViews()) {
      if (!isWorktreeUnavailable(child)) continue;
      if (!await prepareDelegationClose(child.tabs.filter(tab => tab.type === 'agent').map(tab => tab.id))) continue;
      if (getProjectSliceSnapshot().editingProjectId === child.id) setEditingProjectById(null);
      const settled = Promise.all(child.tabs.map(teardownTab)).then(() => {});
      const index = getProjectIndexById(child.id);
      for (let i = child.tabs.length - 1; i >= 0; i--) removeTab(index, i);
      setSplitTab(index, null);
      void cleanupAgentViews(child.id, Object.keys(child.agentViews), settled);
    }
  };
  const request = (async () => {
    try {
      const first = await window.shelfApi.worktree.reconcile(projectId);
      const orphans = first.outcome === WorktreeScanOutcome.ORPHANS ? orphanProjects(getProjectViews()) : [];
      if (first.outcome === WorktreeScanOutcome.ORPHANS &&
          (orphans.length !== first.orphanIds.length || orphans.some(project => !first.orphanIds.includes(project.id)))) {
        throw new Error('Orphan project list changed. Rescan to review again.');
      }
      const applyScan = async () => {
        const staged = orphans.length ? orphanCleanupScope(getProjectViews()) : [];
        if (orphans.length) {
          if (staged.length !== orphans.length || staged.some(entry => !orphans.some(project => project.id === entry.id))) {
            throw new Error('Orphan project list changed. Rescan to review again.');
          }
          const names = orphans.map(project => project.cwd).join('\n');
          const confirmed = await window.shelfApi.dialog.confirm('Remove orphan Shelf projects?',
            `These projects have no registered parent. Remove their Shelf data, including notes and conversation history? Git worktrees and branches will be kept.\n\n${names}`, 'Remove and continue');
          if (!confirmed) throw new Error('Scan paused. Orphan projects were kept. Rescan to review them again.');
        }
        const views = orphans.length ? orphanProjects(getProjectViews()) : [];
        const tabs = views.flatMap(project => project.tabs);
        if (views.length && !await prepareDelegationClose(tabs.filter(tab => tab.type === 'agent').map(tab => tab.id))) {
          throw new Error('Scan paused. Project sessions are still open.');
        }
        if (orphans.length) {
          for (const entry of staged) await queueAgentHistoryCleanup(entry.id, entry.sessionIds);
        }
        const result = orphans.length ? await window.shelfApi.worktree.reconcile(projectId, staged) : first;
        if (result.outcome === WorktreeScanOutcome.APPLIED) {
          await projectCoordinator.refresh();
          clearValidatedWorktreeDirectories(mainId);
          if (result.orphanCleanup?.length) {
            await Promise.all(tabs.map(teardownTab));
            for (const entry of staged) {
              for (const sessionId of entry.sessionIds) await completeAgentHistoryCleanup(sessionId);
            }
            const pending = [];
            for (const entry of result.orphanCleanup) {
              if (!await recoverProjectCleanup(entry.id, entry.result)) pending.push(entry.id);
            }
            if (pending.length) throw new Error(`Project changes saved; Shelf data cleanup remains for: ${pending.join(', ')}`);
          }
          await applyAvailability();
        }
        if (result.outcome === WorktreeScanOutcome.STALE) debugLog('worktree', `stale scan mainProjectId=${mainId}`);
        setWorktreeScan(mainId, { running: false, error: result.outcome === WorktreeScanOutcome.STALE ? getProjectSliceSnapshot().worktreeScans[mainId]?.error ?? null : null });
      };
      const lockedIds = orphans.map(project => project.id).sort();
      const runLocked = (index: number): Promise<void> => index < lockedIds.length
        ? queueProjectUpdate(lockedIds[index], () => runLocked(index + 1))
        : applyScan();
      await runLocked(0);
    } catch (error) {
      // The request may have committed before IPC/refresh failed. Refresh only;
      // never replay a stale batch or claim the saved state was rolled back.
      try { await projectCoordinator.refresh(); await applyAvailability(); }
      catch (refreshError) { debugLog('worktree', `refresh failed mainProjectId=${mainId}: ${String(refreshError)}`); }
      setWorktreeScan(mainId, { running: false, error: String(error) });
      debugLog('worktree', `scan failed mainProjectId=${mainId}: ${String(error)}`);
    }
  })().finally(() => {
    const state = getProjectSliceSnapshot().worktreeScans[mainId];
    if (state?.running) setWorktreeScan(mainId, { ...state, running: false });
    scanRequests.delete(mainId);
  });
  scanRequests.set(mainId, request);
  return request;
}

function openWebTabHere(projectId: string, tab: { url?: string; name?: string; partition?: string; documentSource?: DocumentSource; returnTabId?: string }) {
  const project = getProjectById(projectId);
  const blocked = getTabOpenBlockReason(project);
  if (blocked) throw new Error(blocked);
  const opened = addTab(getProjectIndexById(projectId), tab.name, undefined, undefined, 'web', undefined, tab.url, undefined,
    { documentPartition: tab.partition, documentSource: tab.documentSource, returnTabId: tab.returnTabId });
  if (!opened) throw new Error('Could not open Web tab');
  setActiveProjectById(projectId);
  if (!project?.tabs.length) void scanProjectWorktrees(projectId);
}

async function openPreviewDocument(input: LinkOpenInput) {
  if ('projectId' in input.source) {
    const blocked = getTabOpenBlockReason(getProjectById(input.source.projectId));
    if (blocked) throw new Error(blocked);
  }
  const result = await window.shelfApi.openLocalDocument(input);
  if (result.kind !== 'document') {
    throw new Error(result.kind === 'message' ? result.title : 'Could not open document');
  }
  const { projectId, ...tab } = result.tab;
  openWebTabHere(projectId, tab);
}

export function App() {
  const [webWindowPrompt, setWebWindowPrompt] = useState<string | null>(null);
  const [windowError, setWindowError] = useState<string | null>(null);
  const [suspendedProject, setSuspendedProject] = useState<string | null>(null);
  const [restoredProject, setRestoredProject] = useState<string | null>(null);
  const openProjectWindow = useCallback((projectId: string) => {
    setWebWindowPrompt(null);
    void window.shelfApi.projectWindow.open(projectId).catch(error => setWindowError(String(error)));
  }, []);

  useEffect(() => {
    const off = on(Events.OPEN_PROJECT_WINDOW, (projectId: string) => {
      const project = getProjectById(projectId);
      if (!project?.tabs.length) return;
      if (project.tabs.some(tab => tab.type === 'web')) setWebWindowPrompt(projectId);
      else openProjectWindow(projectId);
    });
    return () => { off(); };
  }, [openProjectWindow]);

  useEffect(() => {
    const api = window.shelfApi.projectWindow;
    const stopChanges = api.onChanged(setDetachedProjects);
    const stopCapture = api.onCapture(projectId => {
      const project = getProjectById(projectId);
      if (!project) return;
      const tabs = project.tabs;
      const terminalTabIds = tabs.filter(tab => tab.type === 'terminal').map(tab => tab.id);
      void Promise.all([
        ...terminalTabIds.map(id => terminalSetups.get(id)),
        flushAgentHistoryForHandoff(tabs.flatMap(tab => tab.sessionId ? [tab.sessionId] : [])),
      ]).then(() => {
        const current = getProjectById(projectId);
        if (!current) throw new Error('Project is no longer available');
        const { tabs, activeTabIndex, splitTabId, folderInvalid } = current;
        const agents = tabs.flatMap(tab => {
          const state = snapshotAgentTab(tab.id);
          return state ? [[tab.id, state]] : [];
        });
        const drafts = tabs.filter(tab => tab.type === 'agent').map(tab => [tab.id, composerDrafts.get(tab.id)]);
        const snapshot: ProjectWindowSnapshot = {
          runtime: { tabs, activeTabIndex, splitTabId, folderInvalid },
          terminalTabIds: tabs.filter(tab => tab.type === 'terminal').map(tab => tab.id),
          health: tabs.flatMap(tab => {
            const health = getTabConnectionHealth(tab.id);
            return health ? [[tab.id, health]] : [];
          }),
          agents, drafts,
        };
        return api.captured(projectId, snapshot);
      })
        .then(() => {
          if (detachedProjectId) setSuspendedProject(projectId);
          terminalTabIds.forEach(disposeTerminal);
          for (const tab of tabs) {
            if (tab.type !== 'agent') continue;
            releaseTransferredAgentTab(tab.id);
            clearConnectionHealth(tab.id);
            composerDrafts.delete(tab.id);
          }
        })
        .catch(error => setWindowError(String(error)));
    });
    const stopRestore = api.onRestore((projectId, snapshot) => {
      for (const [id, health] of snapshot.health ?? []) setConnectionHealth(id, health);
      for (const [id, state] of snapshot.agents as [string, NonNullable<ReturnType<typeof snapshotAgentTab>>][]) {
        restoreAgentTab(id, state);
        transferredAgentTabs.add(id);
      }
      for (const [id, value] of snapshot.drafts as [string, ComposerDraft | undefined][]) {
        if (value) composerDrafts.set(id, value);
        else composerDrafts.delete(id);
      }
      snapshot.terminalTabIds.forEach(id => attachTerminalTabs.add(id));
      restoreProjectRuntime(projectId, snapshot.runtime as ProjectRuntimeState);
      if (detachedProjectId) setActiveProjectById(projectId);
      else setDetachedProjects(getDetachedProjects().filter(id => id !== projectId));
      setRestoredProject(projectId);
      setSuspendedProject(null);
    });
    return () => { stopChanges(); stopCapture(); stopRestore(); };
  }, []);
  useEffect(() => {
    if (!restoredProject) return;
    const project = getProjectById(restoredProject);
    void Promise.all(project?.tabs.map(tab => terminalSetups.get(tab.id)) ?? [])
      .then(() => window.shelfApi.projectWindow.ready(restoredProject))
      .catch(error => setWindowError(String(error)));
    setRestoredProject(null);
  }, [restoredProject]);

  const [removal, setRemoval] = useState<RemoveProjectConfirmation | null>(null);
  useEffect(() => window.shelfApi.project.onChanged(() => {
    void projectCoordinator.refresh().catch(error => reportProjectMutationError('refresh', error));
  }), []);
  const pendingConnections = useRef(new Map<string, Promise<void>>());
  const [connectingProjects, setConnectingProjects] = useState(() => new Set<string>());
  const clearConnecting = useCallback((projectId: string) => {
    setConnectingProjects(current => {
      if (!current.has(projectId)) return current;
      const next = new Set(current);
      next.delete(projectId);
      return next;
    });
  }, []);
  const { projects, activeProjectIndex, activeProjectId, sidebarVisible, settingsVisible, commandPickerVisible, devToolsVisible, notesVisible, gitVisible, skillsVisible, mcpVisible, backupVisible, editingProjectIndex, settings, worktreeScans, appExitPreparing, quickNoteProjectId } = useStore();
  useKeybindings();
  const detachedProjects = getDetachedProjects();

  useEffect(() => {
    let activeRequest: string | null = null;
    let saving = Promise.resolve();
    const offPrepare = window.shelfApi.app.onExitPrepare(({ requestId }) => {
      activeRequest = requestId;
      setAppExitPreparing(true);
      // A timed-out attempt may still own an IDB transaction. Serialize retries
      // and suppress obsolete acknowledgements; cancellation never destroys Views.
      saving = saving.then(async () => {
        if (activeRequest !== requestId) return;
        try {
          await queueProjectUpdate.settle();
          if (activeRequest !== requestId) return;
          const sessions = getProjectViews().filter(project => detachedProjectId || !getDetachedProjects().includes(project.id)).flatMap(project => Object.keys(project.agentViews));
          await flushAgentHistoryForExit(sessions, () => activeRequest !== requestId,
            sessionId => getProjectViews().some(project => Object.hasOwn(project.agentViews, sessionId)));
          if (activeRequest === requestId) window.shelfApi.app.exitPrepared({ requestId, ok: true });
        } catch (error) {
          console.error('[app-exit] history preparation failed', { requestId, error });
          if (activeRequest === requestId) window.shelfApi.app.exitPrepared({ requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      });
    });
    const offCancel = window.shelfApi.app.onExitCancel(({ requestId }) => {
      if (activeRequest !== requestId) return;
      activeRequest = null;
      setAppExitPreparing(false);
    });
    return () => { activeRequest = null; offPrepare(); offCancel(); setAppExitPreparing(false); };
  }, []);

  // Auto-connect a just-added project (e.g. a fresh worktree) once it lands in the
  // store. Driven off `projects` (fresh) so the CONNECT_PROJECT handler — which
  // indexes the same fresh snapshot — resolves the new project; emitting inside a
  // bus handler right after ADD_PROJECT would hit the pre-add closure instead.
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [pendingConnectId, setPendingConnectId] = useState<string | null>(null);
  const [linkPreview, setLinkPreview] = useState<(ShelfLinkPreview & { pointerOrigin?: HTMLAnchorElement }) | null>(null);
  const documentInput = linkPreview?.documentInput;
  const previewTerminalFile = useCallback((input: TerminalPreviewInput) => {
    const show = (result: ShelfLinkPreview['result']) => {
      if (!document.querySelector(OPEN_SHELF_MODAL_SURFACE)) setLinkPreview({ result });
    };
    void window.shelfApi.pty.previewFile(input).then(show, error => {
      show({ kind: 'message', title: error instanceof Error ? error.message : 'Could not preview the file', url: input.url });
    });
  }, []);
  const [sshProjectFailures, setSshProjectFailures] = useState(() => new Map<string, SshProjectFailure>());
  const updateSshProjectFailure = useCallback((projectId: string, failure?: SshProjectFailure) => {
    setSshProjectFailures(current => {
      if (!failure && !current.has(projectId)) return current;
      const next = new Map(current);
      if (failure) next.set(projectId, failure);
      else next.delete(projectId);
      return next;
    });
  }, []);
  useEffect(() => {
    if (!pendingConnectId) return;
    const idx = projects.findIndex((p) => p.id === pendingConnectId);
    if (idx < 0) return; // not in the store yet — this effect re-runs when it lands
    setPendingConnectId(null);
    if (projects[idx].tabs.length > 0) return; // already connected
    // Defer until the current store-driven render has committed.
    queueMicrotask(() => emit(Events.CONNECT_PROJECT, pendingConnectId));
  }, [projects, pendingConnectId]);

  useEffect(() => {
    const showPreview = (preview: ShelfLinkPreview, pointerOrigin?: HTMLAnchorElement) => {
      if (!document.querySelector(OPEN_SHELF_MODAL_SURFACE)) setLinkPreview({ ...preview, pointerOrigin });
    };
    const handleLinkClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute('download')) return;
      const rawHref = anchor.getAttribute('href');
      if (!rawHref || rawHref.startsWith('#')) return;

      event.preventDefault();
      event.stopPropagation();

      const owner = anchor.closest(`[${LINK_OPEN.projectAttribute}]`);
      const projectId = owner?.getAttribute(LINK_OPEN.projectAttribute);
      const viewId = owner?.getAttribute(LINK_OPEN.viewAttribute);
      const noteId = owner?.getAttribute(LINK_OPEN.noteAttribute);
      const skillOwner = anchor.closest(`[${LINK_OPEN.skillAttribute}]`);
      const skillName = skillOwner?.getAttribute(LINK_OPEN.skillAttribute);
      const filePath = skillOwner?.getAttribute(LINK_OPEN.skillFileAttribute);
      const source: LinkOpenInput['source'] = skillName && filePath
        ? { kind: SKILLS_PREVIEW_SOURCE, skillName, filePath }
        : projectId && viewId
        ? { kind: 'project-tab', projectId, tabId: viewId }
        : projectId && noteId ? { kind: 'project-note', projectId, noteId } : { kind: 'app-window' };
      const input: LinkOpenInput = {
        url: rawHref,
        reason: 'Open a link from Shelf',
        source,
        ...(source.kind === SKILLS_PREVIEW_SOURCE ? { destinationProjectId: getActiveProjectId() ?? undefined } : {}),
        destination: anchor.getAttribute(LINK_OPEN.destinationAttribute) === LINK_OPEN.external ? LINK_OPEN.external : undefined,
      };
      const pointerOrigin = event.detail > 0 && source.kind === 'project-tab' && anchor.closest('.agent-markdown')
        ? anchor : undefined;
      void window.shelfApi.linkOpen(input).then(async result => {
        if (result.kind === 'web') {
          openWebTabHere(result.projectId, { url: result.url });
        } else if (result.kind === 'document') {
          const { projectId, ...tab } = result.tab;
          openWebTabHere(projectId, { ...tab, returnTabId: source.kind === 'project-tab' ? source.tabId : undefined });
        } else if (result.kind === 'message' || result.kind === 'file') {
          void showPreview({ result, documentInput: result.kind === 'file' && result.canOpenDocument ? input : undefined },
            result.kind === 'file' ? pointerOrigin : undefined);
        }
      }).catch(error => {
        void showPreview({ result: { kind: 'message', title: error instanceof Error ? error.message : 'Shelf could not open this link', url: rawHref } });
      });
    };
    const offRequest = on(Events.EXTERNAL_URL_INTENT_REQUEST, async (input: ExternalUrlIntentInput) => {
      try {
        await window.shelfApi.externalUrlIntent.request(input);
      } catch (error) {
        console.error('[external-url-intent] renderer link request failed');
        void window.shelfApi.dialog.warn(
          'External link blocked',
          error instanceof Error ? error.message : 'Shelf could not handle this external link.',
        );
      }
    });
    document.addEventListener('click', handleLinkClick, true);
    return () => {
      document.removeEventListener('click', handleLinkClick, true);
      offRequest();
    };
  }, []);

  useEffect(() => {
    return window.shelfApi.updater.onStatus(setUpdateStatus);
  }, []);

  // Wire the typed agent event layer once at app lifetime. IPC ↔ bus
  // adapter and bus → store subscriptions are both global; per-tab
  // routing happens inside agentTabStore via tabId in payloads. Living
  // at App.tsx (not AgentView mount) means IPC streams survive
  // AgentView unmount mid-turn — see agent-ui#4.
  useEffect(() => {
    const offIPC = bindAgentIPCGroup();
    const offStore = bindAgentStoreSubscriptions();
    return () => { offIPC(); offStore(); };
  }, []);

  useEffect(() => {
    if (!detachedProjectId && settings.showMemoryUsage) return bindProcessMemorySummary();
  }, [settings.showMemoryUsage]);
  useEffect(() => detachedProjectId ? undefined : bindDelegationEvents(), []);
  useEffect(() => {
    if (detachedProjectId) return;
    let current = true;
    const off = window.shelfApi.autopilot.onUpdate((snapshot, assignment) => {
      current = false;
      setAutopilotSnapshot(snapshot);
      if (!assignment) return;
      const project = getProjectById(assignment.projectId);
      const tab = project?.tabs[project.activeTabIndex];
      revealFirstAutopilotAssignment(getActiveProjectId() === assignment.projectId
        && tab?.type === 'agent' && tab.sessionId === assignment.agentViewId);
    });
    void window.shelfApi.autopilot.current().then(snapshot => { if (current) setAutopilotSnapshot(snapshot); })
      .catch(error => { if (current) setAutopilotError(String(error)); });
    return () => { current = false; off(); };
  }, []);

  useEffect(() => {
    const cancelUnattributed = (requestId: string, detail: string) => {
      console.warn(`[external-url-intent] ${detail}; cancelling ${requestId}`);
      void window.shelfApi.externalUrlIntent.resolve(requestId, 'cancel').catch(() => {
        console.error('[external-url-intent] failed to cancel unattributed request');
      });
    };

    const offRequest = window.shelfApi.externalUrlIntent.onRequest((request) => {
      let sourceLabel: string;
      if (request.source.kind === 'project-tab') {
        const source = request.source;
        const project = getProjectById(source.projectId);
        if (!project) {
          cancelUnattributed(request.requestId, `unknown project ${source.projectId}`);
          return;
        }
        const tab = project.tabs.find((candidate) => candidate.id === source.tabId);
        if (!tab) {
          cancelUnattributed(request.requestId, `unknown tab ${source.tabId} in project ${source.projectId}`);
          return;
        }
        sourceLabel = `${projectDisplayLabel(project)} / ${tab.label}`;
      } else if (request.source.kind === 'project-note') {
        const project = getProjectById(request.source.projectId);
        if (!project) {
          cancelUnattributed(request.requestId, 'unknown note project');
          return;
        }
        sourceLabel = `${projectDisplayLabel(project)} / Note ${request.source.noteId}`;
      } else if (request.source.kind === SKILLS_PREVIEW_SOURCE) {
        sourceLabel = `Skills / ${request.source.skillName} / ${request.source.filePath}`;
      } else {
        sourceLabel = 'Shelf app window';
      }
      enqueueExternalUrlIntent({ ...request, sourceLabel });
    });
    const offClose = window.shelfApi.externalUrlIntent.onClose(removeExternalUrlIntent);
    const offDecision = on(Events.EXTERNAL_URL_INTENT_DECIDE, async (
      requestId: string,
      decision: ExternalUrlIntentDecision,
    ) => {
      if (!beginExternalUrlIntentResolution(requestId)) return;
      try {
        await window.shelfApi.externalUrlIntent.resolve(requestId, decision);
      } catch (error) {
        console.error('[external-url-intent] selected action failed');
        setExternalUrlIntentError(
          requestId,
          error instanceof Error ? error.message : 'The selected action failed.',
        );
      }
    });
    return () => { offRequest(); offClose(); offDecision(); };
  }, []);

  // Backup panel intents cross the renderer→main boundary here. The view owns
  // rendering only; session/request revisions prevent a closed or superseded
  // panel from accepting a late IPC completion.
  useEffect(() => {
    const logStale = (operation: string, sessionRevision: number, requestRevision: number) => {
      window.shelfApi.app.debugLog(
        'config-backup',
        `discarded stale ${operation} result (session=${sessionRevision}, request=${requestRevision})`,
      );
    };
    const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

    const offLoad = onBackup('backup:load-local', async (token) => {
      try {
        const result = await window.shelfApi.configBackup.list();
        if (!acceptBackupPanelList(token, result)) {
          logStale('load-local', token.sessionRevision, token.requestRevision);
        }
      } catch (error) {
        if (!failBackupPanelRequest(token, messageOf(error))) {
          logStale('load-local failure', token.sessionRevision, token.requestRevision);
        }
      }
    });

    const offSave = onBackup('backup:save-settings', async ({ settings: nextSettings, ...token }) => {
      try {
        await window.shelfApi.configBackup.saveSettings(nextSettings);
        const result = await window.shelfApi.configBackup.list();
        if (!acceptBackupPanelList(token, result)) {
          logStale('save-settings', token.sessionRevision, token.requestRevision);
        }
      } catch (error) {
        if (!failBackupPanelRequest(token, messageOf(error))) {
          logStale('save-settings failure', token.sessionRevision, token.requestRevision);
        }
      }
    });

    const offRun = onBackup('backup:run', async ({ selectedIds, ...token }) => {
      try {
        const result = await window.shelfApi.configBackup.run(selectedIds);
        if (!result.ok) {
          if (!failBackupPanelRequest(token, result.message)) {
            logStale('run failure', token.sessionRevision, token.requestRevision);
          }
          return;
        }
        const list = await window.shelfApi.configBackup.list();
        const status = result.pushed
          ? `Backed up ${result.itemCount} item${result.itemCount === 1 ? '' : 's'}.`
          : 'Selected items are already up to date.';
        if (!acceptBackupPanelList(token, list, status)) {
          logStale('run', token.sessionRevision, token.requestRevision);
        }
      } catch (error) {
        if (!failBackupPanelRequest(token, messageOf(error))) {
          logStale('run failure', token.sessionRevision, token.requestRevision);
        }
      }
    });

    const offFindImportSources = onBackup(
      'backup:find-import-sources',
      async ({ remoteUrl, ...token }) => {
        try {
          const sources = await window.shelfApi.configBackup.listSources(remoteUrl);
          if (!acceptImportSources(token, sources)) {
            logStale('find-import-sources', token.sessionRevision, token.requestRevision);
          }
        } catch (error) {
          if (!failImportPanelRequest(token, messageOf(error))) {
            logStale('find-import-sources failure', token.sessionRevision, token.requestRevision);
          }
        }
      },
    );

    const offLoadImportSource = onBackup(
      'backup:load-import-source',
      async ({ remoteUrl, sourceRevision, ...token }) => {
        try {
          const result = await window.shelfApi.configBackup.listImportItems(remoteUrl, sourceRevision);
          if (!acceptImportItems(token, result)) {
            logStale('load-import-source', token.sessionRevision, token.requestRevision);
          }
        } catch (error) {
          if (!failImportPanelRequest(token, messageOf(error))) {
            logStale('load-import-source failure', token.sessionRevision, token.requestRevision);
          }
        }
      },
    );

    const offApplyImport = onBackup(
      'backup:apply-import',
      async ({ remoteUrl, sourceRevision, selectedIds, ...token }) => {
        try {
          const result = await window.shelfApi.configBackup.applyImport(
            remoteUrl,
            sourceRevision,
            selectedIds,
          );
          if (!result.ok) {
            if (!acceptImportApplyFailure(token, result)) {
              logStale('apply-import failure', token.sessionRevision, token.requestRevision);
            }
            return;
          }

          let refreshed = null;
          let refreshError: string | undefined;
          try {
            refreshed = await window.shelfApi.configBackup.listImportItems(remoteUrl, sourceRevision);
          } catch (error) {
            refreshError = `Import succeeded, but impact refresh failed: ${messageOf(error)}`;
          }
          if (!acceptImportApplySuccess(token, result, refreshed, selectedIds.length, refreshError)) {
            logStale('apply-import', token.sessionRevision, token.requestRevision);
          }
        } catch (error) {
          if (!failImportPanelRequest(token, messageOf(error))) {
            logStale('apply-import rejection', token.sessionRevision, token.requestRevision);
          }
        }
      },
    );

    return () => {
      offLoad();
      offSave();
      offRun();
      offFindImportSources();
      offLoadImportSource();
      offApplyImport();
    };
  }, []);

  // Connection health lives in a tab-keyed store shared by the sidebar and Agent views.
  useEffect(() => {
    return window.shelfApi.agent.onConnectionHealth((tabId: string, health: ConnectionHealth) => {
      setConnectionHealth(tabId, health);
    });
  }, []);

  // Push agent in-memory cap + save throttle settings into the
  // agentTabStore module. Store keeps its own module-scoped copies
  // (not React state) so non-React subscription handlers can read
  // them without going through hooks. Re-fires on settings change.
  useEffect(() => {
    setInMemoryMax(settings.agentInMemoryMaxMessages);
    setSaveThrottleMs(settings.agentHistorySaveThrottleMs);
  }, [
    settings.agentInMemoryMaxMessages,
    settings.agentHistorySaveThrottleMs,
  ]);

  // Centralized event handlers
  useEffect(() => {
    const offRescan = on(Events.WORKTREE_RESCAN, (projectId: string) => { void scanProjectWorktrees(projectId); });
    const offCloseTab = onCloseTab(async (projectId, tabIndex) => {
      if (getDetachedProjects().includes(projectId)) return;
      const proj = getProjectById(projectId);
      const tab = proj?.tabs[tabIndex];
      if (tab?.type === 'agent' && !await prepareDelegationClose([tab.id])) return;
      // Re-resolve after the confirmation; tabs may have moved meanwhile.
      const latestIndex = tab ? getProjectById(projectId)?.tabs.findIndex(current => current.id === tab.id) ?? -1 : -1;
      if (latestIndex < 0) return;
      const settled = tab ? teardownTab(tab) : Promise.resolve();
      removeTab(getProjectIndexById(projectId), latestIndex);
      if (tab?.type === 'agent' && tab.sessionId) void cleanupAgentViews(projectId, [tab.sessionId], settled);
    });

    const removeProject = (projectId: string, options?: { focusProjectId?: string; expectedProjectIds?: readonly string[] }) => queueProjectUpdate(projectId, async () => {
      const targets = projectRemovalTargets(getProjectViews(), projectId);
      if (!targets.length || getProjectById(projectId)?.longTermWorktree) return;
      // Hold each child's mutation queue as well: staged history must include
      // all View records, and no child may allocate a new View during removal.
      const childIds = targets.filter(project => project.id !== projectId).map(project => project.id).sort();
      const withChildren = (index: number): Promise<void> => index < childIds.length
        ? queueProjectUpdate(childIds[index], () => withChildren(index + 1))
        : removeGroup();
      const removeGroup = async () => {
        const current = projectRemovalTargets(getProjectViews(), projectId);
        const expectedIds = options?.expectedProjectIds ?? targets.map(project => project.id);
        if (!await prepareDelegationClose(current.flatMap(project => project.tabs.filter(tab => tab.type === 'agent').map(tab => tab.id)))) return;
        const staged = await runProjectOperation('stage deleted Agent history', async () => {
          for (const project of current) await queueAgentHistoryCleanup(project.id, Object.keys(project.agentViews));
        });
        if (staged.status === 'cancelled') return;
        const deleted = await runProjectOperation('delete', () => projectCoordinator.delete(projectId, expectedIds));
        if (deleted.status === 'cancelled') return;
        if (options?.focusProjectId) {
          if (getProjectById(options.focusProjectId)) {
            setActiveProjectById(options.focusProjectId);
          } else {
            console.warn('[project-delete] focus target missing', { projectId, focusProjectId: options.focusProjectId });
          }
        }
        const settled = Promise.all(current.flatMap(project => project.tabs.map(teardownTab)));
        // Teardown flushes idle pending history. Clear only after those writes
        // settle, for every member of the durably removed group.
        const history = await runProjectOperation('clear deleted Agent history', async () => {
          await settled;
          await Promise.all(current.flatMap(project => Object.keys(project.agentViews).map(completeAgentHistoryCleanup)));
        });
        if (history.status === 'cancelled') console.warn('[project-delete] history cleanup cancelled', { projectId });
        await recoverProjectCleanup(projectId, deleted.value);
      };
      await withChildren(0);
    });
    const offConfirmRemove = on(Events.CONFIRM_REMOVE_PROJECT, (projectId: string) => {
      if (!document.querySelector(OPEN_SHELF_MODAL_SURFACE)) {
        setRemoval(projectRemovalConfirmation(getProjectViews(), projectId) ?? null);
      }
    });
    const offRemoveProject = on(Events.REMOVE_PROJECT, removeProject);

    const offWorktreeFinishCompleted = on(Events.WORKTREE_FINISH_COMPLETED, (payload: {
      subProjectId: string;
      parentProjectId: string;
      sourceLabel: string;
      targetBranch: string;
      worktreeRemoved: boolean;
    }) => {
      const configsAfter = getProjectViews()
        .filter((p) => p.id !== payload.subProjectId);
      const parentIndexAfter = configsAfter.findIndex((p) => p.id === payload.parentProjectId);
      if (!getProjectById(payload.subProjectId) || parentIndexAfter === -1) {
        console.warn(`[worktree] finish-completed for unknown project pair ${payload.subProjectId} → ${payload.parentProjectId}`);
        return;
      }

      if (payload.worktreeRemoved) {
        emit(Events.REMOVE_PROJECT, payload.subProjectId);
        setActiveProjectById(payload.parentProjectId);
      }
      showProjectNotice({
        projectId: payload.worktreeRemoved ? payload.parentProjectId : payload.subProjectId,
        severity: 'success',
        message: `Merged ${payload.sourceLabel} → ${payload.targetBranch}${payload.worktreeRemoved ? ' and closed the worktree' : ''}`,
      });
    });

    const offNewTab = on(Events.NEW_TAB, (projectId: string) => {
      if (getDetachedProjects().includes(projectId)) return;
      const projectIndex = getProjectIndexById(projectId);
      const proj = getProjectById(projectId);
      if (!proj || projectIndex === -1) return;
      if (addTab(projectIndex) && !proj.tabs.length) void scanProjectWorktrees(projectId);
    });

    const offNewAgentTab = onNewAgentTab(async (projectId, provider, savedSessionId) => {
      if (getDetachedProjects().includes(projectId)) return;
      const projectIndex = getProjectIndexById(projectId);
      const proj = getProjectById(projectId);
      if (!proj || projectIndex === -1) return;
      const resolvedProvider = validateAgentProviderForOpen(projectId, provider);
      if (!resolvedProvider) return;
      if (getTabOpenBlockReason(proj)) return;
      await queueProjectUpdate(projectId, async () => {
        const current = getProjectById(projectId);
        if (!current || getTabOpenBlockReason(current)) return;
        if (savedSessionId) {
          if (current.agentViews[savedSessionId]?.provider === resolvedProvider
            && !current.tabs.some(tab => tab.sessionId === savedSessionId)) {
            addTab(getProjectIndexById(projectId), undefined, undefined, undefined, 'agent', resolvedProvider, undefined, savedSessionId);
          }
          return;
        }
        const created = await runProjectOperation('create Agent View', () =>
          projectCoordinator.save(projectId, {
            kind: PROJECT_MUTATION.CREATE_AGENT_VIEW, provider: resolvedProvider,
            openTabNames: current.tabs.map(tab => tab.label),
          }));
        if (created.status !== 'completed' || !created.value.ok) return;
        const sessionId = created.value.sessionId;
        if (!sessionId) throw new Error(`Missing created Agent session projectId=${projectId}`);
        const nextIndex = getProjectIndexById(projectId);
        const latestProject = getProjectById(projectId);
        if (!latestProject || (proj.tabs.length > 0 && latestProject.tabs.length === 0)) {
          window.shelfApi.app.debugLog('agent-view', `discarded stale create after disconnect projectId=${projectId} sessionId=${sessionId}`);
          void cleanupAgentViews(projectId, [sessionId]);
          return;
        }
        if (!addTab(nextIndex, undefined, undefined, undefined, 'agent', resolvedProvider, undefined, sessionId)) {
          window.shelfApi.app.debugLog('agent-view', `created View not mounted after runtime changed projectId=${projectId} sessionId=${sessionId}`);
          void cleanupAgentViews(projectId, [sessionId]);
        } else if (!latestProject.tabs.length) {
          void scanProjectWorktrees(projectId);
        }
      });
    });

    const offNewWebTab = on(Events.NEW_WEB_TAB, (projectId: string, url?: string) => {
      if (getDetachedProjects().includes(projectId)) return;
      const projectIndex = getProjectIndexById(projectId);
      const proj = getProjectById(projectId);
      if (!proj || projectIndex === -1) return;
      // `url` (from the + menu's granted-origin shortcuts) pre-navigates the tab;
      // absent = a blank web tab. Unnamed either way → label follows the host.
      if (addTab(projectIndex, undefined, undefined, undefined, 'web', undefined, url) && !proj.tabs.length) {
        void scanProjectWorktrees(projectId);
      }
    });

    const offOpenAuthTerminal = onAgent('agent:openAuthTerminal', ({ tabId, provider, command }) => {
      const terminal = addTerminalTabForSource(tabId, `${provider} Login`, command);
      if (terminal) {
        setAuthError(tabId, null);
        return;
      }
      console.warn(`[agent-auth] could not open login terminal for stale or full source tab ${tabId}`);
      setAuthError(tabId, 'Could not open a login terminal. Close an unused tab and try again.');
    });

    // browser_open (agent tool): main asks to open a Web tab navigated to `url`
    // in the agent's project, AFTER the user approved the per-call popup. addTab
    // auto-activates the new tab so the login page is front-and-center.
    const offOpenWebTab = window.shelfApi.web.onOpenTab((projectId: string, url: string) => {
      const projectIndex = getProjectIndexById(projectId);
      if (projectIndex === -1) {
        // Fail-loud: the target project vanished (closed mid-turn) — don't
        // silently drop the user's login request.
        console.warn(`[browser_open] open-tab for unknown project ${projectId} (${url})`);
        return;
      }
      const blocked = getTabOpenBlockReason(getProjectById(projectId));
      if (blocked) {
        showProjectNotice({ projectId, severity: 'warning', message: blocked });
        return;
      }
      addTab(projectIndex, undefined, undefined, undefined, 'web', undefined, url);
    });

    const offProposeWorktreeCreate = window.shelfApi.worktree.onProposeCreate(({ projectId, branch, notePaths, agent, sourceAgentSessionId }) => {
      const projectIndex = getProjectIndexById(projectId);
      if (projectIndex === -1) {
        console.warn(`[worktree] propose-create for unknown project ${projectId}`);
        return;
      }
      setActiveProjectById(projectId);
      emit(Events.CREATE_WORKTREE, projectId, { branch, notePaths, agent, sourceAgentSessionId });
    });

    const offProposeWorktreeFinish = window.shelfApi.worktree.onProposeFinish(({ projectId }) => {
      const projectIndex = getProjectIndexById(projectId);
      if (projectIndex === -1) {
        console.warn(`[worktree] propose-finish for unknown project ${projectId}`);
        return;
      }
      setActiveProjectById(projectId);
      emit(Events.WORKTREE_CLOSE, projectId, 'finish');
    });

    const recoverPref = createPrefRecovery({
      project: (tabId) => getProjectViews().find((project) => project.tabs.some((tab) => tab.id === tabId)),
      tab: peekAgentTab,
      save: (id, mutation) => queueProjectUpdate(id, () => projectCoordinator.save(id, mutation)),
      refresh: () => projectCoordinator.refresh(),
      status: (tabId, state, error, recovery) => {
        const reconnect = state === 'starting' && peekAgentTab(tabId)?.initStatus === 'ready' && isAgentConnectionDead(tabId);
        setInitStatus(tabId, state, error ?? null, null, recovery, reconnect);
      },
      restart: (tabId, tab, project) => {
        setCapabilities(tabId, null);
        emitAgent('agent:init', {
          tabId, cwd: project.cwd, connection: project.connection,
          provider: tab.provider, sessionId: tab.sessionId,
          opts: { projectId: project.id, retry: true },
        });
      },
    });
    const offRecoverPref = onAgent('agent:recoverPref', ({ tabId }) => { void recoverPref(tabId); });
    const offRetryInit = onAgent('agent:retryInit', ({ tabId }) => { void recoverPref(tabId, false); });

    const connectProject = async (projectId: string, retryPassword?: string, background = false): Promise<void> => {
      const pending = pendingConnections.current.get(projectId);
      if (pending) return pending;
      const project = getProjectById(projectId);
      if (!project || getTabOpenBlockReason(project) || project.tabs.length > 0) return;

      if (!background) setConnectingProjects(current => new Set(current).add(projectId));
      const attempt = (async () => {
        let webOnly = false;
        // Check SSH readiness before spawning remote tabs.
        const conn = project.connection;
        if (conn.type === 'ssh') {
          updateSshProjectFailure(projectId);
          const result = await establishProjectSsh(conn, retryPassword);
          if (result.status === 'failed' && result.message === SSH_CONNECT_FAILURE.WINDOWS_NONINTERACTIVE_AUTH
            && project.defaultTabs.some(tab => tab.kind === 'web')) {
            webOnly = true;
          } else if (result.status === 'failed') {
            debugLog('ssh-project', `projectId=${projectId} ${result.message}`);
            if (getProjectById(projectId)) {
              const needsPassword = retryPassword === undefined && result.message === SSH_CONNECT_FAILURE.AUTHENTICATION;
              updateSshProjectFailure(projectId, {
                message: needsPassword ? 'Enter SSH password to connect' : result.message,
                prompt: needsPassword,
                retryPassword: result.message === SSH_CONNECT_FAILURE.AUTHENTICATION || retryPassword !== undefined,
              });
            }
            return;
          }
          if (result.status === 'cancelled') return;
        } else if (!background) {
          // Give the Connecting status a paint before mounting local startup tabs.
          await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
        }

        const latest = getProjectById(projectId);
        const projectIndex = getProjectIndexById(projectId);
        if (!latest || projectIndex === -1 || getTabOpenBlockReason(latest) || latest.tabs.length > 0) return;
        const templates = webOnly ? latest.defaultTabs.filter(template => template.kind === 'web') : latest.defaultTabs;
        if (webOnly && templates.length < latest.defaultTabs.length) {
          showProjectNotice({
            projectId, severity: 'warning',
            message: 'Windows SSH needs noninteractive authentication to open Terminal and Agent startup tabs.',
          });
        }
        const allowed = new Set<string>(projectAgentProviderEntries(latest, import.meta.env.DEV).map(([provider]) => provider));
        const skipped: string[] = [];
        templates.forEach((template) => {
          if (template.kind === 'web') {
            addTab(projectIndex, template.name, undefined, template.color, 'web', undefined, template.url);
            return;
          }
          if (template.kind === 'agent') {
            if (!allowed.has(template.provider)) {
              skipped.push(template.name || template.provider);
              return;
            }
            const provider = validateAgentProviderForOpen(projectId, template.provider);
            if (provider) addTab(projectIndex, template.name, undefined, template.color, 'agent', provider, undefined, template.sessionId);
            return;
          }
          addTab(projectIndex, template.name, template.cmd, template.color);
        });
        if (skipped.length) showProjectNotice({
          projectId, severity: 'warning',
          message: `Startup tabs skipped because their Agent providers are unavailable under Allowed Agent Providers: ${skipped.join(', ')}.`,
        });
        setActiveTab(projectIndex, 0);
        if (!background && getProjectById(projectId)?.tabs.length) void scanProjectWorktrees(projectId);
      })().finally(() => {
        pendingConnections.current.delete(projectId);
        if (!background) clearConnecting(projectId);
      });
      pendingConnections.current.set(projectId, attempt);
      return attempt;
    };
    const offConnectProject = on(Events.CONNECT_PROJECT, (projectId, password) => {
      void connectProject(projectId, password).catch(error => window.shelfApi.dialog.warn('Could not connect project', String(error)));
    });
    const workerRequest = (kind: 'open' | 'remove') => window.shelfApi.autopilot.onWorker(kind, async (request: DesktopWorkerRequest) => {
      let error: string | undefined;
      try {
        await projectCoordinator.refresh();
        let project = getProjectById(request.projectId);
        if (!project || !project.agentViews[request.agentViewId] || (kind === 'remove' && !project.parentProjectId)) throw new Error('Saved worker View no longer exists');
        if (kind === 'remove') {
          await removeProject(project.id, { expectedProjectIds: [project.id] });
          if (getProjectById(project.id)) throw new Error('Worktree removed but Shelf project cleanup is incomplete');
        } else {
          if (!project.tabs.length) await connectProject(project.id, undefined, true);
          project = getProjectById(request.projectId);
          if (!project?.tabs.length || isWorktreeUnavailable(project)) throw new Error('Worktree could not connect');
          if (!project.tabs.some(t => t.sessionId === request.agentViewId)) {
            const provider = validateAgentProviderForOpen(project.id, project.agentViews[request.agentViewId]?.provider);
            if (!provider || !addTab(getProjectIndexById(project.id), provider, undefined, undefined, 'agent', provider, undefined, request.agentViewId)) {
              throw new Error('Cannot open the saved worktree Agent');
            }
          }
        }
      } catch (cause) { error = String(cause); }
      await window.shelfApi.autopilot.settle(request.requestId, error);
    });
    const offOpenWorker = workerRequest('open');
    const offRemoveWorker = workerRequest('remove');

    const offOpenExistingProject = on(Events.OPEN_EXISTING_PROJECT, (projectId: string) => {
      const project = getProjectById(projectId);
      if (!project) {
        console.warn(`[projects] open-existing-project for unknown project ${projectId}`);
        return;
      }
      setActiveProjectById(projectId);
      if (project.tabs.length === 0) emit(Events.CONNECT_PROJECT, projectId);
    });

    const offDisconnectProject = on(Events.DISCONNECT_PROJECT, async (projectId: string) => {
      if (getDetachedProjects().includes(projectId)) return;
      let proj = getProjectById(projectId);
      if (!proj || proj.tabs.length === 0) return;
      if (!await prepareDelegationClose(proj.tabs.filter(tab => tab.type === 'agent').map(tab => tab.id), true)) return;
      const projectIndex = getProjectIndexById(projectId);
      proj = getProjectById(projectId);
      if (!proj || projectIndex < 0) return;
      // Was leaking: this only killed PTYs and forgot agent tabs, so an agent
      // session's exec (+ provider CLI) survived a project disconnect. Route
      // through teardownTab so agent backends are destroyed too.
      const settled = Promise.all(proj.tabs.map(teardownTab)).then(() => {});
      // Remove all tabs but keep the project
      for (let t = proj.tabs.length - 1; t >= 0; t--) {
        removeTab(projectIndex, t);
      }
      setSplitTab(projectIndex, null);
      const cleanup = cleanupAgentViews(projectId, Object.keys(proj.agentViews), settled);
      void cleanup;
      if (detachedProjectId === projectId) void settled.then(() => window.shelfApi.projectWindow.returnToMain(projectId));
    });

    const offAddProject = onAddProject(async (input, onSettled, keepParentFocus = false) => {
      const added = await runProjectOperation('add', () => projectCoordinator.add(input));
      if (added.status === 'cancelled') {
        onSettled?.({ ok: false, error: added.error });
        return;
      }
      if (!keepParentFocus) setActiveProjectById(added.value.id);
      onSettled?.({ ok: true, project: added.value });
    });

    const offUpdateProject = onUpdateProject(async (projectId, mutation, onSettled) => {
      const candidates = Object.keys(getProjectById(projectId)?.agentViews ?? {});
      const result = await queueProjectUpdate(projectId, () => runProjectOperation('update', () =>
        projectCoordinator.save(projectId, mutation.kind === PROJECT_MUTATION.EDIT
          ? { ...mutation, openTabNames: getProjectById(projectId)?.tabs.map(tab => tab.label) }
          : mutation)));
      if (result.status === 'cancelled') {
        console.warn(`[project-update] update not completed projectId=${projectId} kind=${mutation.kind}`);
        onSettled?.({ ok: false, error: result.error instanceof Error ? result.error.message : String(result.error) });
      } else {
        if (!result.value.ok && !onSettled) console.warn('[project-update] unhandled conflict', { projectId, fields: result.value.conflicts });
        onSettled?.(result.value);
        if (result.value.ok && mutation.kind === PROJECT_MUTATION.EDIT) void cleanupAgentViews(projectId, candidates);
      }
    });

    const offReorderProjects = on(Events.REORDER_PROJECTS, async (sourceId: string, targetId: string) => {
      await runProjectOperation('reorder', () => projectCoordinator.reorder(sourceId, targetId));
    });

    // Just record the id; the store-keyed effect above connects it once it's added
    // (the setter is stable, so the stale `projects` closure here doesn't matter).
    const offAutoConnect = on(Events.AUTO_CONNECT_PROJECT, (projectId: string) => {
      setPendingConnectId(projectId);
    });

    const offToggleSplit = on(Events.TOGGLE_SPLIT, (projectId: string) => {
      if (getDetachedProjects().includes(projectId)) return;
      const projectIndex = getProjectIndexById(projectId);
      const proj = getProjectById(projectId);
      if (!proj || projectIndex === -1) return;

      if (proj.splitTabId) {
        // Close split — kill the split tab
        const splitTab = proj.tabs.find((t) => t.id === proj.splitTabId);
        if (splitTab) {
          // Split only ever holds terminals (opened via addTab below), but guard
          // anyway so a non-terminal never gets a spurious pty.kill.
          if (splitTab.type === 'terminal') {
            window.shelfApi.pty.kill(splitTab.id);
            disposeTerminal(splitTab.id);
          }
          const tabIndex = proj.tabs.findIndex((t) => t.id === splitTab.id);
          if (tabIndex !== -1) removeTab(projectIndex, tabIndex);
        }
        setSplitTab(projectIndex, null);
      } else {
        // Open split — spawn new tab and assign as split
        const tab = addTab(projectIndex);
        if (tab) {
          setSplitTab(projectIndex, tab.id);
        }
      }
    });

    const offSwitchBranch = on(SWITCH_BRANCH_EVENT, async (projectIndex: number, branch: string, callback: (success: boolean, branch?: string) => void) => {
      const proj = getProjectViews()[projectIndex];
      if (!proj || isWorktreeUnavailable(proj)) { callback(false); return; }

      const result = await window.shelfApi.git.checkout(proj.connection, proj.cwd, branch);
      if (result.ok) {
        callback(true, branch);
      } else {
        void window.shelfApi.dialog.warn('Branch switch failed', result.error ?? 'Unknown error');
        callback(false);
      }
    });

    return () => { offOpenWorker(); offRemoveWorker(); offRetryInit(); offRecoverPref(); offRescan(); offCloseTab(); offConfirmRemove(); offRemoveProject(); offWorktreeFinishCompleted(); offNewTab(); offNewAgentTab(); offNewWebTab(); offOpenAuthTerminal(); offOpenWebTab(); offProposeWorktreeCreate(); offProposeWorktreeFinish(); offConnectProject(); offOpenExistingProject(); offAutoConnect(); offDisconnectProject(); offAddProject(); offUpdateProject(); offReorderProjects(); offToggleSplit(); offSwitchBranch(); };
  }, [updateSshProjectFailure, clearConnecting]);

  useEffect(() => {
    projectCoordinator.initialize()
      .then(async () => {
        setProjectsLoaded(true);
        if (detachedProjectId) {
          await window.shelfApi.projectWindow.boot();
          return;
        }
        // Capture before any new View creation: allocation can precede mounting.
        const candidates = getProjectViews().map(project => ({ id: project.id, sessions: Object.keys(project.agentViews) }));
        await Promise.all(candidates.map(project => cleanupAgentViews(project.id, project.sessions)));
        for (const entry of await loadAgentHistoryCleanup()) {
          const owner = getProjectViews().find(project => Object.hasOwn(project.agentViews, entry.sessionId));
          if (getProjectById(entry.projectId) || owner) {
            // Config deletion never committed (or was cancelled). The normal
            // reference-based collector, not this journal, owns surviving Views.
            await cancelAgentHistoryCleanup(entry.sessionId);
            if (owner && owner.id !== entry.projectId) console.warn('[agent-view] cancelled stale cleanup for reassigned session', { ...entry, ownerProjectId: owner.id });
          } else {
            const result = await runProjectOperation(`retry deleted Agent history ${entry.sessionId}`, () => completeAgentHistoryCleanup(entry.sessionId));
            if (result.status === 'cancelled') console.warn('[agent-view] deleted Project history cleanup deferred', entry);
          }
        }
      })
      .then(() => detachedProjectId ? [] : projectCoordinator.getInvalidDirectoryIds())
      .then(setInvalidProjects)
      .catch((error) => reportProjectMutationError('initialize', error));
  }, []);

  useEffect(() => {
    // Chromium retains the focused element and caret across window activation.
    const onWindowFocus = () => {
      const { projects, activeProjectIndex } = getProjectSliceSnapshot();
      const project = projects[activeProjectIndex];
      if (project) clearUnread(activeProjectIndex, project.activeTabIndex);
    };
    window.addEventListener('focus', onWindowFocus);
    return () => window.removeEventListener('focus', onWindowFocus);
  }, []);

  // Restore terminal focus when the existing panels close.
  useEffect(() => {
    if (!settingsVisible && !commandPickerVisible && !devToolsVisible && editingProjectIndex === null) {
      requestAnimationFrame(() => {
        const textarea = document.querySelector<HTMLElement>('.terminal-container:not([style*="display: none"]) .xterm-helper-textarea');
        textarea?.focus();
      });
    }
  }, [settingsVisible, commandPickerVisible, devToolsVisible, editingProjectIndex]);

  const activeProject = projects[activeProjectIndex] ?? null;
  const sshProjectFailure = activeProject && sshProjectFailures.get(activeProject.id);
  const stableProjectViews = listStableProjectViews().filter(project =>
    project.id !== suspendedProject && !detachedProjects.includes(project.id));
  const activeProjectDetached = !detachedProjectId && activeProject && detachedProjects.includes(activeProject.id);
  const connectPromptFocusBlocked = projects.some(project => project.id === quickNoteProjectId)
    || settingsVisible || commandPickerVisible || editingProjectIndex !== null || appExitPreparing;
  // Stable across unrelated store updates; reattach only when overlay ownership
  // changes or the keyed Project prompt mounts. See keybindings-shell#8.
  const focusConnectPrompt = useCallback((element: HTMLDivElement | null) => {
    if (element && !connectPromptFocusBlocked) element.focus();
  }, [connectPromptFocusBlocked]);

  return (
    <div className="app">
      <div className="content">
      {!detachedProjectId && sidebarVisible && <Sidebar />}
      <main className="main-area">
        <div className="terminal-section" data-active-project-id={activeProjectId ?? undefined}>
        {detachedProjectId ? (
          <div className="detached-project-toolbar">
            {activeProjectId !== suspendedProject && <TabBar />}
            <AttentionQueue isMac={isMac} />
            <button className="secondary-action" onClick={() => emit(Events.DISCONNECT_PROJECT, detachedProjectId)}>Disconnect</button>
          </div>
        ) : !activeProjectDetached && <TabBar />}
        <div className="terminal-view">
          <ProjectNoticeBanner />
          {activeProjectDetached && (
            <div className="connect-status detached-project-notice">
              <span>This project is open in a separate window.</span>
              <button className="secondary-action" onClick={() => void window.shelfApi.projectWindow.focus(activeProject.id)}>Go to Window</button>
              <button className="secondary-action" onClick={() => void window.shelfApi.projectWindow.returnToMain(activeProject.id)}>Return to Main Window</button>
            </div>
          )}
          <SearchBar />
          {activeProject && isWorktreeUnavailable(activeProject) && (
            <div className="invalid-folder-overlay worktree-unavailable">
              <span>Worktree is unavailable</span>
              <span className="invalid-folder-path">{activeProject.cwd}</span>
              <div className="worktree-unavailable-actions" onKeyDown={moveMenuFocus}>
                <button className="secondary-action" disabled={worktreeScans[activeProject.parentProjectId!]?.running}
                  onClick={() => emit(Events.WORKTREE_RESCAN, activeProject.id)}>Rescan project worktrees</button>
                <button className="secondary-action" disabled={activeProject.longTermWorktree} onClick={() => emit(Events.CONFIRM_REMOVE_PROJECT, activeProject.id)}>Remove</button>
                {activeProject.longTermWorktree && <button className="secondary-action" onClick={() => emitUpdateProject(activeProject.id, {
                  kind: PROJECT_MUTATION.EDIT,
                  edits: [{ field: PROJECT_EDIT_FIELD.LONG_TERM_WORKTREE, before: true, value: false }],
                })}>Turn off Long-term worktree</button>}
              </div>
            </div>
          )}
          {activeProject && !isWorktreeUnavailable(activeProject) && activeProject.folderInvalid && (
            <div className="invalid-folder-overlay">
              <span>Invalid folder</span>
              <span className="invalid-folder-path">{activeProject.cwd}</span>
            </div>
          )}
          {activeProject && !isWorktreeUnavailable(activeProject) && !activeProject.folderInvalid && activeProject.tabs.length === 0 && !detachedProjectId && (
            connectingProjects.has(activeProject.id) ? (
              <div className="connect-status" role="status" aria-live="polite">
                <span className="connect-spinner" aria-hidden="true" />
                <span>Connecting to {projectDisplayLabel(activeProject)}...</span>
              </div>
            ) : sshProjectFailure ? (
              <SshProjectConnectError
                key={activeProject.id}
                failure={sshProjectFailure}
                onRetry={password => emit(Events.CONNECT_PROJECT, activeProject.id, password)}
                onCancel={() => updateSshProjectFailure(activeProject.id)}
              />
            ) : (
              <div
                key={activeProject.id}
                className="connect-prompt"
                onClick={() => { if (activeProjectId) emit(Events.CONNECT_PROJECT, activeProjectId); }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.defaultPrevented && !event.repeat
                    && !event.nativeEvent.isComposing && activeProjectId) emit(Events.CONNECT_PROJECT, activeProjectId);
                }}
                tabIndex={0}
                ref={focusConnectPrompt}
              >
                Click or press Enter to connect to <strong>{projectDisplayLabel(activeProject)}</strong>
              </div>
            )
          )}
          <div className={activeProject?.splitTabId ? 'split-view' : 'terminal-fill'}>
            {projectsLoaded && projects.length === 0 && !detachedProjectId && (
              <div className="empty-project-action">
                <button className="conn-btn primary-action" onClick={() => emit(Events.OPEN_FOLDER_PICKER)}>
                  Open a project folder
                </button>
              </div>
            )}
            {stableProjectViews.map((proj) => {
                const isActiveProject = proj.id === activeProjectId;
                const isSplit = isActiveProject && proj.splitTabId !== null;

                return (
                  <React.Fragment key={proj.id}>
                    {proj.tabs.map((tab, ti) => {
                      const isActiveTab = ti === proj.activeTabIndex;
                      const isSplitTab = tab.id === proj.splitTabId;
                      const visible = isActiveProject && (isSplit ? (isActiveTab || isSplitTab) : isActiveTab);

                      return (
                        <div
                          key={tab.id}
                          data-view-project-id={proj.id}
                          {...{ [SOURCE_PANE_TAB_ATTRIBUTE]: tab.id }}
                          className={isSplit && visible ? 'split-pane' : undefined}
                          style={!visible ? { display: 'none' } : undefined}
                          onFocusCapture={() => focusLocationPane(tab.id)}
                        >
                          {tab.type === 'web' ? (
                            <WebTabView
                              tabId={tab.id}
                              initialUrl={tab.url}
                              documentPartition={tab.documentPartition}
                              showLocalSource={proj.connection.type !== 'local' && tab.documentSource !== DOCUMENT_SOURCE.remote}
                              visible={visible}
                            />
                          ) : tab.type === 'agent' && tab.provider && tab.sessionId ? (
                            <AgentView
                              tabId={tab.id}
                              sessionId={tab.sessionId}
                              cwd={proj.cwd}
                              connection={proj.connection}
                              provider={tab.provider}
                              projectId={proj.id}
                              visible={visible}
                            />
                          ) : (
                            <TerminalView
                              tabId={tab.id}
                              projectId={proj.id}
                              cwd={proj.cwd}
                              connection={proj.connection}
                              initScript={proj.initScript ?? undefined}
                              tabCmd={tab.cmd}
                              visible={visible}
                              onFilePreview={previewTerminalFile}
                            />
                          )}
                        </div>
                      );
                    })}
                  </React.Fragment>
                );
              })}
          </div>
        </div>
        </div>
        {!detachedProjectId && <AutopilotSidebar />}
        {notesVisible && <NotesView />}
        {gitVisible && <GitRightPanel key={activeProject && JSON.stringify([activeProject.id, activeProject.cwd, activeProject.connection])} projectId={activeProject?.id} />}
        {skillsVisible && <SkillsView />}
        {mcpVisible && <McpView />}
        {backupVisible && <BackupView />}
        {devToolsVisible && <DevToolsPanel />}
      </main>
      </div>
      {detachedProjectId ? <div className="bottom-bar"><BottomBarLocation project={activeProject} /></div> : <BottomBar />}
      <FolderPicker />
      {removal && <RemoveProjectDialog confirmation={removal} dismiss={() => setRemoval(null)}
        confirm={async cleanWorktree => {
          await projectCoordinator.refresh();
          await confirmProjectRemoval(removal, cleanWorktree);
        }} />}
      <SettingsPanel />
      <ProjectEditPanel />
      <CommandPicker />
      <QuickNoteOverlay />
      <WorktreeDialog />
      <WorktreeCloseGate />
      <GlobalRequestPrompts />
      {webWindowPrompt && (
        <ShelfModalSurface label="Open in Project Window" initialFocus=".secondary-action" dismiss={() => setWebWindowPrompt(null)}>
          <p>Web Tabs will reload in the project window. Terminals and Agents will keep running.</p>
          <button className="secondary-action" onClick={() => setWebWindowPrompt(null)}>Cancel</button>
          <button className="primary-action" onClick={() => openProjectWindow(webWindowPrompt)}>Open in Project Window</button>
        </ShelfModalSurface>
      )}
      {windowError && (
        <ShelfModalSurface label="Project Window" initialFocus=".secondary-action" dismiss={() => setWindowError(null)}>
          <p>{windowError}</p>
          <button className="secondary-action" onClick={() => setWindowError(null)}>OK</button>
        </ShelfModalSurface>
      )}
      {linkPreview && <LinkPreview
        result={linkPreview.result}
        pointerOrigin={linkPreview.pointerOrigin}
        close={() => setLinkPreview(null)}
        openDocument={documentInput && (async () => {
          await openPreviewDocument(documentInput);
          setLinkPreview(current => current === linkPreview ? null : current);
        })}
      />}
      {appExitPreparing && (
        <div className="app-exit-overlay" role="status" aria-live="polite">Saving Agent history before exit…</div>
      )}
    </div>
  );
}
