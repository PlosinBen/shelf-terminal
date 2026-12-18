import { discoverAgentProfiles, selectAgentProfile } from '@shared/agent-profiles';
import { getSettings } from '../app-state';
import { isMainWindowFrame } from '../ipc/main-frame';
import { IPC } from '@shared/ipc-channels';
import { assertAntigravityPlatformSupport } from '@shared/antigravity';
import { ANTIGRAVITY_PROVIDER, projectAgentProviderEntries, requireProjectAgentProvider } from '@shared/agent-providers';
import { workerView } from './worker-prefs';
import type { WorktreePrefsDraft } from '@shared/worktree-agent-prefs';
import path from 'node:path';
import { app, ipcMain, type BrowserWindow } from 'electron';
import { AUTOPILOT as A, AUTOPILOT_WORKER_ROLE, developmentGrants, releaseWorkerSchema, WORKTREE_STARTUP_MESSAGE, type TaskControl, type TaskWorker, type AutopilotSnapshot, type ReleaseWorker } from '@shared/autopilot';
import { AUTOPILOT_FOLD_LABEL, DELEGATION as D, sameAgentView, type DelegationView, type AgentViewRef, type HandoffFold, type WorktreeHandoff } from '@shared/agent-delegation';
import { isWorktreeUnavailable, worktreeLabel } from '@shared/worktree';
import { WORKTREE_MERGE, WorktreeMergeFailure } from '@shared/worktree-merge';
import { buildWorktreeChildConfig, validateWorktreeAgent, type WorktreeStartupOptions } from '@shared/worktree-child-config';
import type { AgentViewConfig, Project } from '@shared/projects';
import { getProjectsRepository } from '../projects/repository-provider';
import { createConnector } from '../connector';
import { addGitWorktree } from '../worktree/add';
import { inspectWorktreeSource, setWorktreeLifecycle } from '../worktree/reconcile';
import { mergeWorktreeProject } from '../worktree/merge-service';
import { closeIntegratedWorker } from '../worktree/autopilot-close';
import { listFeatureNotes } from '../worktree/feature-notes';
import { migrateFeatureNotes } from '../worktree/note-migration';
import { AutopilotTasks } from './autopilot-tasks';
import type { DelegationService } from './delegation';
import { log } from '@shared/logger';
import { staleNoteSubmission, type NoteSubmission } from '../records/note-assignment-access';
import { getRootNotes } from '../records/root-notes';
import { createProjectRootResolver } from '../records/project-root';
import { requireNotesProjectFrame } from '../ipc/notes-frame';
import { NOTE_ASSIGNMENT, noteAssignmentActionSchema, workNoteSelectionSchema, type NoteAssignment, type NoteAssignmentAction, type NoteAssignmentView, type WorkNoteSelection } from '@shared/note-assignment';

interface Dependencies {
  views(): DelegationView[];
  service: DelegationService;
  window(): BrowserWindow | null;
  input(view: DelegationView, content: string, fold?: HandoffFold): Promise<void>;
  retryInitialization?(view: DelegationView): Promise<void>;
}

export function createAutopilot(deps: Dependencies) {
  let store: AutopilotTasks | undefined;
  const tasks = () => store ??= new AutopilotTasks(path.join(app.getPath('userData'), 'autopilot-tasks.json'));
  const live = (ref: AgentViewRef) => deps.views().find(view => sameAgentView(view, ref));
  const repo = getProjectsRepository;
  const resolveRoot = (id: string) => createProjectRootResolver(repo().getAll())(id);
  function withAssignmentChange(rootId: string, change: () => void) {
    if (!tasks().noteAssignments(rootId).length) return change();
    return getRootNotes().assignmentChange(rootId, change);
  }
  function validateSelection(input?: WorkNoteSelection) {
    const { workNote, referenceNotes = [] } = workNoteSelectionSchema.parse(input ?? {});
    if (!workNote) {
      if (referenceNotes.length) throw new Error('Reference Notes require a Work Note');
      return;
    }
    const ids = [workNote, ...referenceNotes].map(note => note.id);
    if (new Set(ids).size !== ids.length) throw new Error('Work and reference Notes must be distinct');
    return { workNote, referenceNotes };
  }
  async function withSelectedNotes<T>(
    parent: AgentViewRef, selected: NonNullable<ReturnType<typeof validateSelection>>,
    run: (rootId: string) => T,
  ) {
    return getRootNotes().withSelectedNotes(parent.projectId, selected, run);
  }
  function preflightWorkNote(parent: AgentViewRef, selected: NonNullable<ReturnType<typeof validateSelection>>) {
    return withSelectedNotes(parent, selected, rootId => {
      if (tasks().noteAssignment(rootId, selected.workNote.id)) throw new Error('Work Note is already assigned');
    });
  }
  function recordWork(worker: AgentViewRef, id: string, workId: string, input?: WorkNoteSelection, check?: () => void) {
    const selected = validateSelection(input);
    if (!selected) return tasks().recordWork(worker, id, workId);
    const task = tasks().worker(worker);
    if (!task) throw new Error('Worker is no longer assigned');
    return getRootNotes().withSelectedNotes(task.parent.projectId, selected, rootId => {
      check?.();
      tasks().require(task.id, task.parent);
      if (!repo().get(task.parent.projectId)?.agentViews[task.parent.agentViewId]
        || !repo().get(worker.projectId)?.agentViews[worker.agentViewId]) throw new Error('Saved Agent View changed');
      if (rootId !== resolveRoot(worker.projectId)) throw new Error('Work Note root changed');
      tasks().recordWork(worker, id, workId, { rootId, ...selected });
    }, true);
  }
  function checkWorkNote(delegationId: string, workId: string) {
    const round = tasks().noteRound(delegationId, workId);
    if (!round) return;
    const current = tasks().noteAssignment(round.rootId, round.workNote.id);
    if (current?.assignmentId !== round.assignmentId || current.acceptingRevision !== undefined
      || resolveRoot(round.worker.projectId) !== round.rootId || resolveRoot(round.parent.projectId) !== round.rootId) {
      throw new Error('Work Note assignment changed');
    }
  }
  async function rollbackUndeliveredNote(delegationId: string, workId: string) {
    const round = tasks().noteRound(delegationId, workId);
    if (!round) return;
    await getRootNotes().assignmentChange(round.rootId, () => tasks().rollbackUndeliveredNote(delegationId, workId));
  }
  function noteAssignmentView(assignment: NoteAssignment): NoteAssignmentView {
    const active = deps.service.activeNoteWork(assignment.delegationId, assignment.noteId);
    const activeRound = active && tasks().noteRound(assignment.delegationId, active);
    return {
      ...assignment,
      workId: tasks().latestNoteRound(assignment)?.workId,
      // Before persistence, a reserved send already names the Note under this delegation.
      roundActive: !!active && (!activeRound || activeRound.assignmentId === assignment.assignmentId),
    };
  }
  function workNoteActivityChanged(parent: AgentViewRef) {
    if (!repo().get(parent.projectId)) return;
    getRootNotes().notifyChanged(resolveRoot(parent.projectId));
  }
  async function changeNoteAssignment(projectId: string, action: NoteAssignmentAction, caller?: AgentViewRef, active = () => true) {
    const input = noteAssignmentActionSchema.parse(action);
    const notes = getRootNotes();
    const authorize = (rootId: string) => {
      const current = tasks().noteAssignment(rootId, input.id);
      if (!active() || !current || current.delegationId !== input.delegationId || current.assignmentId !== input.assignmentId
        || (caller && !sameAgentView(caller, current.parent))) throw new Error('Work Note assignment or caller changed');
      if (resolveRoot(projectId) !== rootId) throw new Error('Work Note root changed');
      if (closing.has(current.worker.projectId)) throw new Error('Worktree is closing');
      if (input.action === NOTE_ASSIGNMENT.ACTION.ACCEPT && current.acceptingRevision === undefined) {
        const state = noteAssignmentView(current);
        if (state.roundActive) throw new Error(NOTE_ASSIGNMENT.ERROR.ROUND_ACTIVE);
        if (!state.workId || input.expectedWorkId !== state.workId) throw new Error(NOTE_ASSIGNMENT.ERROR.ROUND_CHANGED);
      }
      return current;
    };
    if (input.action === NOTE_ASSIGNMENT.ACTION.ACCEPT) {
      await notes.acceptAssignment(projectId, input.id, input.revision, authorize,
        (rootId, revision) => tasks().changeNoteAssignment(authorize(rootId), revision),
        rootId => tasks().changeNoteAssignment(authorize(rootId)));
    } else {
      await notes.reclaimAssignment(projectId, input.id, input.revision, rootId => tasks().changeNoteAssignment(authorize(rootId)));
    }
    return { ok: true };
  }
  function submittedNote(caller: AgentViewRef, { delegationId, workId, workNoteRevision }: NoteSubmission) {
    const task = tasks().worker(caller);
    const worker = task?.workers.find(worker => sameAgentView(worker, caller) && worker.delegationId === delegationId);
    const latest = worker?.workIds?.at(-1);
    const round = workId && tasks().noteRound(delegationId, workId);
    const latestRound = latest && tasks().noteRound(delegationId, latest);
    if (!round && !latestRound && workNoteRevision === undefined
      && (!tasks().hasNoteRound(delegationId) || (!!workId && latest === workId))) return;
    if (!round || !sameAgentView(round.worker, caller) || latest !== workId) staleNoteSubmission();
    return { rootId: round.rootId, noteId: round.workNote.id, assignmentId: round.assignmentId };
  }

  const closing = new Set<string>();
  const disconnected = new Set<string>();
  const recovering = new Map<string, Promise<void>>();
  const pending = new Map<string, { settle(error?: string): void }>();
  const startups = new Map<string, { text: string; error?: string; claimed?: boolean }>();
  const startupKey = (v: AgentViewRef) => JSON.stringify([v.projectId, v.agentViewId]);
  function viewFor(project: Project, id: string): DelegationView {
    const template = project.defaultTabs.find(t => t.kind === 'agent' && t.sessionId === id);
    return live({ projectId: project.id, agentViewId: id }) ?? {
      projectId: project.id, agentViewId: id, tabId: '', displayName: template?.name || project.agentViews[id]?.name || project.agentViews[id]?.provider || 'No saved Agent View',
      projectName: worktreeLabel(project), cwd: project.cwd, provider: project.agentViews[id]?.provider ?? '', worktree: true, available: false,
    };
  }
  function catalog() {
    return repo().getAll().filter(p => p.parentProjectId).flatMap(project => {
      const ids = Object.keys(project.agentViews);
      // Catalog membership follows the saved project; checkout availability is checked on attachment.
      return (ids.length ? ids : ['']).map(id => ({ ...viewFor(project, id), worktree: true }));
    });
  }
  function publicWorker(w: TaskWorker) {
    return { projectId: w.projectId, agentViewId: w.agentViewId, label: w.label, delegationId: w.delegationId };
  }
  function hasDispatchedWork(worker: TaskWorker): boolean {
    return !!worker.workIds?.length;
  }
  function workerSettings(w: TaskWorker) {
    const view = repo().get(w.projectId)?.agentViews[w.agentViewId];
    const session = live(w);
    const initialized = session?.available && !view?.pendingWorktreePrefs;
    return { ...(initialized ? { model: session.currentModel ?? view?.prefs?.model ?? 'provider default', effort: session.currentEffort ?? view?.prefs?.effort ?? 'provider default' } : {}),
      fallback: view?.workerFallback };
  }
  function snapshots(): AutopilotSnapshot {
    return {
      parents: tasks().owners().map(p => {
        const project = repo().get(p.parent.projectId);
        const view = project ? viewFor(project, p.parent.agentViewId) : live(p.parent);
        return { ...p, displayName: view?.displayName, parentTabId: view?.tabId || undefined,
          parentAvailable: !!view?.available, reportState: deps.service.reportState(p.parent) };
      }),
      tasks: tasks().list().map(t => ({ ...t, workers: t.workers.map(publicWorker), parentTabId: live(t.parent)?.tabId })),
    };
  }
  function publish(firstAssignment?: AgentViewRef) {
    const win = deps.window();
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send(A.IPC.UPDATE, snapshots(), firstAssignment); }
    catch (error) { log.error('autopilot', 'Failed to publish task state: ' + String(error)); }
  }
  async function desktop(channel: string, ref: AgentViewRef) {
    const win = deps.window();
    if (!win || win.isDestroyed()) throw new Error('Shelf desktop is unavailable');
    const requestId = crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => settle('Desktop operation unconfirmed. Inspect current state before retrying.'), 60_000);
      function settle(error?: string) {
        clearTimeout(timer); pending.delete(requestId);
        if (error) reject(new Error(error)); else resolve();
      }
      pending.set(requestId, { settle });
      try { win.webContents.send(channel, { ...ref, requestId }); } catch (error) { settle(String(error)); }
    });
  }
  async function connect(ref: AgentViewRef, retryFailed = false) {
    const project = repo().get(ref.projectId);
    if (!project?.agentViews[ref.agentViewId] || isWorktreeUnavailable(project)) throw new Error('Saved worktree Agent is unavailable');
    const existing = live(ref);
    if (existing?.available) return;
    if (existing && retryFailed && deps.retryInitialization && (existing.initError || existing.connectionDead)) {
      await deps.retryInitialization(existing);
    } else {
      if (existing?.initError) throw new Error(existing.initError);
      await desktop(A.IPC.OPEN, ref);
    }
    const readyWaitMs = 45_000;
    let until = Date.now() + readyWaitMs;
    let retrySeen = false;
    while (!live(ref)?.available) {
      const error = live(ref)?.initError;
      if (error) throw new Error(error);
      if (!retrySeen && deps.service.initializationRetried(ref)) {
        retrySeen = true;
        until = Date.now() + readyWaitMs;
      }
      if (Date.now() >= until) throw new Error('Agent did not become ready. Check connection or sign-in in Shelf.');
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  async function connectWorker(ref: AgentViewRef, delegationId: string, retryFailed = false) {
    try {
      await connect(ref, retryFailed);
    } catch (error) {
      deps.service.initFailure(ref, error instanceof Error ? error.message : String(error), delegationId);
      throw error;
    }
  }
  function namedWorker(t: ReturnType<AutopilotTasks['get']>, id: string) {
    const w = t.workers.find(w => w.delegationId === id);
    if (!w) throw new Error('Worker is outside this task');
    const project = repo().get(w.projectId);
    if (!project || project.parentProjectId !== t.parent.projectId || isWorktreeUnavailable(project)) throw new Error('Worktree unavailable');
    const relation = deps.service.snapshots().find(e => e.id === id);
    if (!relation || relation.intervening || relation.autopilot?.ended) throw new Error('Worker is outside active parent control');
    return { w, project };
  }
  function bind(parent: DelegationView, child: DelegationView, content: string | undefined, persist: (w: TaskWorker) => unknown, notes?: WorkNoteSelection, active?: () => boolean) {
    if (tasks().worker(child) || deps.service.hasIncoming(child) || child.running) throw new Error('Worker already assigned or running');
    const id = crypto.randomUUID();
    const worker = { projectId: child.projectId, agentViewId: child.agentViewId, delegationId: id, label: child.projectName };
    const first = !tasks().owners().some(owner => sameAgentView(owner.parent, parent));
    deps.service.reserve(parent, child, content, id, notes, notes ? active : undefined);
    try { persist(worker); } catch (error) { deps.service.stop(id); throw error; }
    publish(first ? { projectId: parent.projectId, agentViewId: parent.agentViewId } : undefined);
    return id;
  }
  async function handoff(request: WorktreeHandoff) {
    const project = repo().get(request.childProjectId);
    const id = project?.defaultTabs.find(t => t.kind === 'agent')?.sessionId;
    const parent = live(request.parent);
    if (!parent || !project || !id || !project.agentViews[id] || project.parentProjectId !== parent.projectId || isWorktreeUnavailable(project)) {
      throw new Error('Invalid worktree handoff target');
    }
    requireProjectAgentProvider(project, project.agentViews[id].provider, import.meta.env.DEV);
    const selection = validateSelection(request);
    if (!Array.isArray(request.notePaths) || (!request.notePaths.length && !selection) || request.notePaths.some(p => typeof p !== 'string' || !p.trim())) throw new Error('Select working notes');
    const instruction = request.startupText === undefined ? WORKTREE_STARTUP_MESSAGE : request.startupText;
    const content = instruction === null ? undefined : request.notePaths.length ? compose(instruction, request.notePaths) : instruction;
    if (selection && !content?.trim()) throw new Error('Work Note selection requires a startup message');
    if (selection) await preflightWorkNote(parent, selection);
    const worker = viewFor(project, id);
    bind(parent, worker, content, w => tasks().create(request.parent, request.goal || project.worktreeBranch || project.name,
      request.grants ?? developmentGrants(project.baseBranch ?? ''), w), selection);
    if (worker.available) await deps.service.ready(worker);
  }
  function compose(instruction: string, paths: string[]) {
    if (typeof instruction !== 'string' || !instruction.trim() || !paths.length || paths.some(p => typeof p !== 'string' || !p.trim())) throw new Error('Startup requires a message and selected notes');
    return instruction + '\n' + paths.join('\n');
  }
  async function ready(view: DelegationView) {
    const current = deps.views().find(v => v.tabId === view.tabId && sameAgentView(v, view));
    if (!current?.available) return;
    for (const task of disconnected.size ? tasks().list() : []) {
      if (!disconnected.has(task.id) || !sameAgentView(task.parent, current)) continue;
      const restored = restoreWorkers(task, current);
      disconnected.delete(task.id);
      if (!restored) continue;
      tasks().resume(task.id);
      publish();
    }
    const item = startups.get(startupKey(view));
    if (!item || item.claimed || !view.available) return;
    item.claimed = true;
    try { await deps.input(view, item.text); startups.delete(startupKey(view)); }
    catch (error) { item.error = String(error); log.error('autopilot', 'Worktree startup delivery: ' + item.error); }
  }
  function restoreWorkers(task: ReturnType<AutopilotTasks['get']>, parent: DelegationView) {
    let restored = false;
    for (const w of task.workers) {
      const project = repo().get(w.projectId);
      const view = project?.agentViews[w.agentViewId];
      if (!project || !view || project.parentProjectId !== parent.projectId
        || !projectAgentProviderEntries(project, import.meta.env.DEV).some(([provider]) => provider === view.provider)) continue;
      deps.service.restore(parent, viewFor(project, w.agentViewId), w.delegationId, w.workIds);
      restored = true;
    }
    return restored;
  }
  function list(caller: AgentViewRef) {
    const delegations = new Map(deps.service.snapshots().map(entry => [entry.id, entry]));
    const owned = tasks().list().filter(t => sameAgentView(t.parent, caller)).map(t => ({
      ...t, workers: t.workers.map(w => {
        const v = live(w);
        const delegation = delegations.get(w.delegationId);
        return { ...publicWorker(w), ...workerSettings(w), available: !!v?.available, execution: v?.available ? (v.running ? 'running' : 'idle') : 'unknown',
          hasDispatchedWork: hasDispatchedWork(w), deliveryState: delegation?.delivery?.state ?? null,
          initError: v?.available ? undefined : delegation?.autopilot?.initError ?? v?.initError };
      }),
    }));
    const project = repo().get(caller.projectId);
    const allowed = project ? projectAgentProviderEntries(project, import.meta.env.DEV).map(([provider]) => provider) : [];
    const enabled = !!project && !project.parentProjectId && project.autopilotCreateWorktrees === true;
    const noteAssignments = tasks().noteAssignments(caller.projectId).filter(assignment => sameAgentView(assignment.parent, caller)).map(noteAssignmentView);
    return {
      grants: tasks().permissions(caller),
      projectAutoCreate: enabled,
      projectAutoCreateProviders: enabled ? allowed : [],
      profiles: enabled ? discoverAgentProfiles(getSettings().agentProfiles, 'worker', allowed) : [],
      ...(noteAssignments.length ? { noteAssignments } : {}),
      tasks: owned,
    };
  }
  function candidates(caller: AgentViewRef, taskId?: string) {
    const parent = repo().get(caller.projectId);
    if (!parent || parent.parentProjectId || !parent.agentViews[caller.agentViewId]) throw new Error('Expected a saved parent Agent');
    if (taskId) tasks().require(taskId, caller);
    return deps.service.candidates(caller).flatMap(({ view, unavailableReason }) => {
      const child = repo().get(view.projectId);
      if (child?.parentProjectId !== caller.projectId) return [];
      const permitted = projectAgentProviderEntries(child, import.meta.env.DEV).some(([id]) => id === view.provider);
      return [{
        projectId: view.projectId, agentViewId: view.agentViewId, name: view.projectName, displayName: view.displayName,
        available: view.available && permitted,
        unavailableReason: permitted ? unavailableReason : 'Agent provider unavailable under Allowed Agent Providers',
      }];
    });
  }
  function needsConsent(caller: AgentViewRef, taskId: string | undefined, ref: AgentViewRef) {
    const task = tasks().worker(ref);
    if (task && taskId === task.id && sameAgentView(task.parent, caller)) return false;
    return !taskId || !tasks().permissions(caller).attach || tasks().needsSelection(ref);
  }
  async function recover(caller: DelegationView, taskId: string, ref: AgentViewRef, worker: TaskWorker, active: () => boolean) {
    const id = worker.delegationId;
    const project = repo().get(ref.projectId);
    if (!project?.agentViews[ref.agentViewId] || project.parentProjectId !== caller.projectId || isWorktreeUnavailable(project)) {
      throw new Error('Saved worktree Agent is unavailable');
    }
    requireProjectAgentProvider(project, project.agentViews[ref.agentViewId].provider, import.meta.env.DEV);
    if (closing.has(ref.projectId)) throw new Error('Worktree is closing');
    let attempt = recovering.get(id);
    if (!attempt) {
      const view = viewFor(project, ref.agentViewId);
      deps.service.recover(caller, view, id, worker.workIds);
      attempt = connectWorker(ref, id, true).finally(() => recovering.delete(id));
      recovering.set(id, attempt);
    }
    await attempt;
    if (!active()) throw new Error('Parent channel closed');
    const task = tasks().worker(ref);
    const current = task?.workers.find(w => sameAgentView(w, ref));
    if (!task || task.id !== taskId || !sameAgentView(task.parent, caller) || current?.delegationId !== id) {
      throw new Error('Worker assignment has changed');
    }
    const latest = repo().get(ref.projectId);
    const saved = latest?.agentViews[ref.agentViewId];
    if (!latest || !saved) throw new Error('Saved worktree Agent is unavailable');
    requireProjectAgentProvider(latest, saved.provider, import.meta.env.DEV);
    const [status] = deps.service.status(caller, id);
    if (status.intervening) throw new Error(D.ERROR.INTERVENING);
    if (closing.has(ref.projectId)) throw new Error('Worktree is closing');
    namedWorker(task, id);
    if (!status.available) throw new Error('Agent View is not available');
    if (!tasks().isActive(task.id)) {
      restoreWorkers(task, caller);
      disconnected.delete(task.id);
      tasks().resume(task.id);
      publish();
    }
    return { ...status, recovered: true as const, needsDispatch: !hasDispatchedWork(current) };
  }
  async function attach(caller: DelegationView, taskId: string | undefined, ref: AgentViewRef, content: string | undefined, active: () => boolean, notes?: WorkNoteSelection) {
    if (!active()) throw new Error('Parent channel closed');
    const selection = validateSelection(notes);
    if (selection && !content?.trim()) throw new Error('Work Note selection requires assignment content');
    const task = tasks().worker(ref);
    if (task) {
      if (taskId !== task.id || !sameAgentView(task.parent, caller)) throw new Error(D.ERROR.OCCUPIED);
      const worker = task.workers.find(w => sameAgentView(w, ref))!;
      if (selection && content) {
        tasks().require(task.id, caller);
        const delivery = await deps.service.send(caller, worker.delegationId, content, selection, active);
        return { ...deps.service.status(caller, worker.delegationId)[0], delivery };
      }
      return recover(caller, task.id, ref, worker, active);
    }
    if (!content?.trim()) throw new Error('Non-empty content is required for a new worktree attachment');
    const original = repo().get(ref.projectId);
    const originalView = original?.agentViews[ref.agentViewId];
    if (original && originalView) requireProjectAgentProvider(original, originalView.provider, import.meta.env.DEV);
    const selected = deps.service.consumeSelection(caller, ref);
    const check = () => {
      if (!active()) throw new Error('Parent channel closed');
      if (taskId) tasks().require(taskId, caller);
      if (needsConsent(caller, taskId, ref) && !selected) throw new Error('Select this worker in Shelf to authorize this Autopilot takeover');
      const project = repo().get(ref.projectId);
      const view = project?.agentViews[ref.agentViewId];
      if (project && view) requireProjectAgentProvider(project, view.provider, import.meta.env.DEV);
      const candidate = candidates(caller, taskId).find(c => sameAgentView(c, ref));
      if (!candidate || candidate.unavailableReason) throw new Error(candidate?.unavailableReason ?? 'Worker is outside this project');
    };
    check();
    await inspectWorktreeSource(ref.projectId);
    if (selection) await preflightWorkNote(caller, selection);
    check();
    const project = repo().get(ref.projectId)!;
    const worker = viewFor(project, ref.agentViewId);
    const id = bind(caller, worker, content, w => taskId ? tasks().add(taskId, w, selected)
      : tasks().create(caller, content.slice(0, 120), developmentGrants(), w, selected), selection, active);
    try {
      await connect(ref);
      await deps.service.ready(live(ref)!);
    } catch (error) {
      deps.service.initFailure(ref, error instanceof Error ? error.message : String(error));
    }
    return deps.service.status(caller, id)[0];
  }
  async function create(caller: DelegationView, taskId: string | undefined, branch: string, content: string, notes: string[], active: () => boolean, draft: WorktreePrefsDraft = {}, provider?: string, profileName?: string, workNotes?: WorkNoteSelection) {
    const selection = validateSelection(workNotes);
    const checkParent = () => {
      if (!active()) throw new Error('Parent channel closed');
      const parent = repo().get(caller.projectId);
      if (!parent || parent.parentProjectId || !parent.agentViews[caller.agentViewId]) throw new Error('Expected a saved parent Agent');
      if (taskId !== undefined) tasks().require(taskId, caller);
      if (parent.autopilotCreateWorktrees !== true) throw new Error('Autopilot permission required: create. Use propose_worktree_create to ask the user to confirm Create.');
      return parent;
    };
    const parent = checkParent();
    const explicit = validateWorktreeAgent(provider, import.meta.env.DEV);
    const resolveProfile = () => selectAgentProfile(getSettings().agentProfiles, 'worker', explicit, profileName);
    const profile = profileName === undefined ? undefined : resolveProfile();
    const target = profile?.provider ?? explicit ?? validateWorktreeAgent(caller.provider, import.meta.env.DEV)!;
    const check = () => {
      requireProjectAgentProvider(checkParent(), target, import.meta.env.DEV);
      if (profile && JSON.stringify(profile) !== JSON.stringify(resolveProfile())) {
        throw new Error('Agent profile changed during worktree creation. Retry with the current profile.');
      }
    };
    check();
    if (selection) {
      await preflightWorkNote(caller, selection);
      check();
    }
    if (target === ANTIGRAVITY_PROVIDER) {
      assertAntigravityPlatformSupport(parent.connection.type, process.platform, process.arch);
    }
    const startup: WorktreeStartupOptions = { startupAgentProvider: target, startupTerminal: false };
    const git = createConnector(parent.connection);
    setWorktreeLifecycle(parent.id, true);
    let worker: DelegationView;
    let id: string;
    let assignedTaskId: string;
    let createdPath: string | undefined;
    try {
      if (notes.length) {
        if (!parent.featureNoteDir) throw new Error('No working note directory configured');
        const listed = await listFeatureNotes(git, parent.cwd, parent.featureNoteDir);
        if (!listed.ok) throw new Error(listed.error);
        if (notes.some(p => !listed.notes.some(n => n.path === p))) throw new Error('Select notes in the parent working note directory');
      }
      const snapshot: AgentViewConfig = { ...workerView(target, undefined, draft, profile), role: AUTOPILOT_WORKER_ROLE };
      const added = await addGitWorktree({ connection: parent.connection, cwd: parent.cwd, branch, newBranch: true, startup }, check);
      if (!added.ok || !added.path) throw new Error(added.error ?? 'Worktree creation failed');
      createdPath = added.path;
      const project = await repo().add(buildWorktreeChildConfig(parent, { ...startup, cwd: added.path, worktreeBranch: branch,
        baseBranch: added.baseBranch, agentSnapshotId: crypto.randomUUID() }), snapshot);
      const win = deps.window();
      if (win && !win.isDestroyed()) win.webContents.send(IPC.PROJECT_CHANGED);
      if (notes.length) await migrateFeatureNotes(git, parent.cwd, project.cwd, notes);
      check();
      worker = viewFor(project, Object.keys(project.agentViews)[0]);
      id = bind(caller, worker, notes.length ? compose(content, notes) : content, w => {
        if (taskId === undefined) return tasks().create(caller, content.slice(0, 120), developmentGrants(), w);
        tasks().add(taskId, w);
      }, selection, active);
      assignedTaskId = tasks().worker(worker)!.id;
    } catch (error) {
      if (createdPath) throw new Error(`Created ${branch} at ${createdPath}, but did not assign it. Inspect this checkout before retrying. ${String(error)}`);
      throw error;
    } finally { setWorktreeLifecycle(parent.id, false); }
    try {
      await connectWorker(worker, id);
      await deps.service.ready(live(worker)!);
      const assigned = tasks().require(assignedTaskId, caller).workers.find(w => w.delegationId === id);
      if (!assigned) throw new Error('The delegation is no longer assigned');
      return { ...deps.service.status(caller, id)[0], taskId: assignedTaskId, worker: { ...publicWorker(assigned), ...workerSettings(assigned) } };
    } catch (error) {
      throw new Error(`Created ${branch} at ${createdPath} and assigned delegation ${id} in task ${assignedTaskId}. Check its current delivery status before sending more work. ${String(error)}`);
    }
  }
  async function integrate(caller: DelegationView, taskId: string, id: string, permission: 'merge' | 'close', active: () => boolean) {
    const task = tasks().require(taskId, caller, permission);
    const { project, w } = namedWorker(task, id);
    const target = tasks().permissions(caller).target;
    const check = () => {
      const current = tasks().require(taskId, caller, permission);
      namedWorker(current, id);
      if (!active() || tasks().permissions(caller).target !== target) throw new Error('Autopilot target or caller changed');
      if (permission === 'close') {
        tasks().requireNoPendingAcceptance(id);
        const inUse = deps.views().some(v => v.projectId === project.id && v.running);
        const anotherAssignment = tasks().list().some(t => t.workers.some(worker => worker.projectId === project.id && worker.delegationId !== id))
          || deps.service.snapshots().some(e => e.spike.projectId === project.id && e.id !== id && !e.autopilot?.ended);
        if (inUse || anotherAssignment) throw new Error('Worktree has other active work');
      }
      return true;
    };
    check();
    if (permission === 'merge') {
      const result = await mergeWorktreeProject(project.id, target, check);
      if (result.outcome !== WORKTREE_MERGE.OUTCOME.MERGED) throw new WorktreeMergeFailure(result);
      return result;
    }
    if (closing.has(project.id)) throw new Error('Worktree close already in progress');
    closing.add(project.id);
    try {
      const result = await closeIntegratedWorker(project, target, check, () => desktop(A.IPC.REMOVE, w));
      await withAssignmentChange(task.parent.projectId, () => tasks().completeClose(id));
      if (deps.service.snapshots().some(e => e.id === id)) deps.service.stop(id);
      publish();
      return result;
    } finally { closing.delete(project.id); }
  }
  function releaseWorker({ parent, taskId, delegationId }: ReleaseWorker) {
    const task = tasks().get(taskId);
    if (!sameAgentView(task.parent, parent)) throw new Error('Autopilot task owner has changed');
    const worker = task.workers.find(w => w.delegationId === delegationId);
    if (!worker) throw new Error('Worker assignment has changed');
    const entry = deps.service.snapshots().find(e => e.id === delegationId);
    if (entry && (!entry.autopilot || !sameAgentView(entry.main, parent) || !sameAgentView(entry.spike, worker))) {
      throw new Error('Worker assignment has changed');
    }
    tasks().releaseWorker(task, delegationId);
    if (!task.workers.some(w => w.delegationId !== delegationId)) disconnected.delete(taskId);
    if (entry?.autopilot && !entry.autopilot.ended) deps.service.stop(delegationId);
    publish();
  }
  async function control(action: Exclude<TaskControl, ReleaseWorker>) {
    if (action.kind === A.CONTROL.PAUSE_DELIVERY) {
      deps.service.pauseParentReports(action.parent);
      return;
    }
    if (action.kind === A.CONTROL.RESUME_DELIVERY) {
      await deps.service.resumeParentReports(action.parent);
      return;
    }
    if (action.kind === A.CONTROL.PERMISSIONS) {
      tasks().edit(action.parent, action.grants);
      publish();
      return;
    }
    const task = tasks().get(action.taskId);
    if (action.kind === A.CONTROL.END) {
      await withAssignmentChange(task.parent.projectId, () => tasks().end(task.id));
      disconnected.delete(task.id);
      for (const w of task.workers) if (deps.service.snapshots().some(e => e.id === w.delegationId)) deps.service.stop(w.delegationId);
    } else if (action.kind === A.CONTROL.RESUME) {
      if (tasks().list().find(t => t.id === task.id)?.active) throw new Error('Task is already active');
      await connect(task.parent);
      const parent = live(task.parent);
      if (!parent?.available) throw new Error('Parent Agent is unavailable');
      if (tasks().list().find(t => t.id === task.id)?.active) return;
      restoreWorkers(tasks().get(task.id), parent);
      disconnected.delete(task.id);
      tasks().resume(task.id);
      publish();
      await deps.input(parent, '[Shelf Autopilot] Task resumed: ' + task.goal + '. Use ' + A.TOOL.LIST + ' to check current worker states and decide the next step.', {
        label: AUTOPILOT_FOLD_LABEL,
        subtitle: `Task resumed — ${task.goal}`,
        body: { content: task.goal },
      });
    } else throw new Error('Unknown task control');
    publish();
  }
  function suspendParent(parent: AgentViewRef) {
    for (const task of tasks().list()) {
      if (!task.active || !sameAgentView(task.parent, parent)) continue;
      tasks().pause(task.id);
      if (!task.workers.length) continue;
      disconnected.add(task.id);
      for (const w of task.workers) deps.service.suspend(w.delegationId);
    }
  }
  function closed(views: AgentViewRef[], disconnect = false) {
    if (disconnect) {
      for (const view of views) suspendParent(view);
    } else {
      for (const t of tasks().list()) {
        if (views.some(v => sameAgentView(v, t.parent))) {
          tasks().pause(t.id);
          disconnected.delete(t.id);
        }
        for (const w of t.workers) {
          // Close owns retirement after Git and desktop cleanup both succeed.
          if (!closing.has(w.projectId) && views.some(v => sameAgentView(v, w))
            && !tasks().noteAssignments(t.parent.projectId).some(assignment => assignment.delegationId === w.delegationId)) tasks().detach(w.delegationId, true);
        }
      }
    }
    for (const v of views) startups.delete(startupKey(v));
    publish();
  }
  function register() {
    ipcMain.handle(A.IPC.NOTE_ASSIGNMENTS, (event, projectId: unknown) =>
      getRootNotes().assignmentView(requireNotesProjectFrame(event, projectId), rootId => {
        requireNotesProjectFrame(event, projectId);
        return tasks().noteAssignments(rootId).map(noteAssignmentView);
      }));
    ipcMain.handle(A.IPC.NOTE_ROUNDS, (event, projectId: unknown) =>
      getRootNotes().assignmentView(requireNotesProjectFrame(event, projectId), rootId => {
        requireNotesProjectFrame(event, projectId);
        return tasks().currentNoteRounds(rootId);
      }));
    ipcMain.handle(A.IPC.CHANGE_NOTE_ASSIGNMENT, (event, projectId: unknown, action: NoteAssignmentAction) =>
      changeNoteAssignment(requireNotesProjectFrame(event, projectId), action, undefined, () => {
        requireNotesProjectFrame(event, projectId);
        return true;
      }));
    ipcMain.handle(A.IPC.CURRENT, snapshots);
    ipcMain.handle(A.IPC.CONTROL, async (event, action: TaskControl) => {
      if (action?.kind === A.CONTROL.END && tasks().noteAssignments(tasks().get(action.taskId).parent.projectId).length
        && !isMainWindowFrame(event)) throw new Error('Ending a Work Note assignment requires the Shelf window');
      if (action?.kind !== A.CONTROL.RELEASE_WORKER) return control(action);
      if (!isMainWindowFrame(event)) throw new Error('Releasing a worker requires the Shelf window');
      const release = releaseWorkerSchema.parse(action);
      await withAssignmentChange(tasks().get(release.taskId).parent.projectId, () => releaseWorker(release));
    });
    ipcMain.handle(A.IPC.SETTLE, (event, id: string, error?: string) => {
      if (!isMainWindowFrame(event)) throw new Error('Settling a worker request requires the Shelf window');
      pending.get(id)?.settle(error);
    });
    ipcMain.handle(A.IPC.STARTUP, async (_event, projectId: string, instruction: string, paths: string[]) => {
      const project = repo().get(projectId);
      const id = project?.defaultTabs.find(t => t.kind === 'agent')?.sessionId;
      if (!project?.parentProjectId || !id || !project.agentViews[id]) throw new Error('Invalid startup Agent');
      const view = viewFor(project, id);
      startups.set(startupKey(view), { text: compose(instruction, paths) });
      await ready(view);
    });
  }
  return { register, ready, publish, closed, suspendParent, list, catalog, candidates, connect, needsConsent, attach, create, integrate, handoff,
    activeParent: (parent: AgentViewRef): boolean => store?.list().some(t => t.active && sameAgentView(t.parent, parent)) ?? false,
    requireActiveTask(caller: AgentViewRef, worker: AgentViewRef) {
      const task = tasks().worker(worker);
      if (!task) throw new Error('Worker no longer assigned');
      tasks().require(task.id, caller);
    },
    authorizeWorker(caller: AgentViewRef, worker: AgentViewRef, id: string) {
      const task = tasks().worker(worker);
      if (!task) throw new Error('Worker no longer assigned');
      const { w } = namedWorker(tasks().require(task.id, caller), id);
      if (!sameAgentView(w, worker)) throw new Error('Worker assignment has changed');
    },
    closing: (ref: AgentViewRef) => closing.has(ref.projectId),
    recordWork, checkWorkNote, rollbackUndeliveredNote, changeNoteAssignment, workNoteActivityChanged,
    noteAssignment: (rootId: string, noteId: string) => tasks().noteAssignment(rootId, noteId),
    assignmentQueries: {
      current: (rootId: string, id: string) => tasks().noteAssignment(rootId, id),
      hasActiveInRoot: (rootId: string) => tasks().noteAssignments(rootId).length > 0,
      submittedNote,
    },
    occupied: (ref: AgentViewRef) => !!tasks().worker(ref),
    detach(id: string) {
      const task = tasks().list().find(task => task.workers.some(worker => worker.delegationId === id));
      if (task) return withAssignmentChange(task.parent.projectId, () => tasks().detach(id, true));
    },
  };
}
export type AutopilotRuntime = ReturnType<typeof createAutopilot>;
