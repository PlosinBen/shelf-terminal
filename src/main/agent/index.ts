import { beginLifecycle, beginTurn, metricsIdentity } from './performance-metrics';
import { readAgentReplyImage } from './reply-image';
import { AGENT_REPLY_IMAGE_CONCURRENCY } from '@shared/agent-reply-image';
import { isDeepStrictEqual } from 'node:util';
import { CONSULTANT_ROLE, type ConsultationSnapshot } from '@shared/agent-consultation';
import { configureConsultationTools } from './app-tool';
import { createConsultationManager } from './consultation';
import { consultationStore } from './consultation-store';
import { registerConsultationIpc } from './consultation-ipc';
import { sendProjectAgentEvent } from '../detached-project-windows';
import { cancelTabAuthorizations } from '../authorization';
import { publishAttentionWorkers } from '../attention';
import { detachedProjectForFrame, hasRegisteredTab, isMainWindowFrame, registerTab, registeredTabProject, requireMainWindowFrame, unregisterTab } from '../ipc/main-frame';
import { createAutopilot, type AutopilotRuntime } from './autopilot';
import type { PermissionPromptConstraints } from '@shared/permission-controls';
import { buildSkillCommandMenu } from './skill-command-menu';
import { readSkillInvocationCatalog } from '../skill-commands';
import { withSkillsMutation } from '../skills-mutation';
import { SKILL_COMMAND_ERROR, SkillCommandFailure } from '@shared/skill-invocation';
import { createSkillInvocationRegistry } from './skill-invocations';
import { skillsCollectionDir } from '../skills-store';
import { parseShelfCommandPrefix } from '@shared/skill-commands';
import type { AgentBackendRequest } from './types';
import type { ConnectionHealthState } from '@shared/types';
import { AGENT_WAKE_LOG_TAG, createAgentWakeDiagnostics } from './wake-diagnostics';
import { recoveryFromError } from '@shared/agent-init-recovery';
import { validConfigControl, CONFIG_CONTROL as CC } from '@shared/agent-config-control';
import { BrowserWindow, ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { SHELF_MCP } from '@shared/shelf-mcp';
import { log } from '@shared/logger';
import { formatTabLogId } from '@shared/tab-id';
import { ANTIGRAVITY_PROVIDER, projectAgentProviderEntries, providerLabel, requireProjectAgentProvider } from '@shared/agent-providers';
import { assertProviderInput } from './provider-input-policy';
import { type AgentPermissionSettlement, type AgentPrefs, type Connection, type AgentProvider } from '@shared/types';
import { validAntigravityLoginCode } from '@shared/antigravity-login-code';
import { AGENT_INPUT_SOURCE, createAgentInputMessage, validateAgentInputRequest, type AgentInputMessage, type AgentInputRequest } from '@shared/agent-input';
import type { AgentSessionState, AgentEvent, PermissionResult, ProviderCapabilities } from './types';
import { CapabilitiesTimeoutError, createRemoteBackend, syncSkillsForConnection } from './remote';
import { loadSettings } from '../settings-store';
import { getSettings } from '../app-state';
import { createIdleTracker } from './idle-tracker';
import { projectSkillsLocal } from '../skills-projection';
import { projectMcpLocal } from '../mcp-projection';
import { getAppInstanceId } from '../app-instance-id';
import { subscribeSkillsChanged } from '../skills-sync';
import { subscribeMcpChanged } from '../mcp-sync';
import { syncMcpForConnection } from '../mcp-remote';
import {
  acceptDispatcherMemoryReport,
  acceptExecMemoryReport,
  forgetExecMemoryScope,
  registerDispatcherMemorySource,
  registerExecMemorySource,
  unregisterDispatcherMemorySource,
  unregisterExecMemorySource,
} from '../process-memory-manager';
import { requestExternalUrlIntent } from '../external-url-intent';
import { mediateAgentLoginUrl } from './login-url-intent';
import { getProjectsRepository } from '../projects/repository-provider';
import { validateViewBinding } from './view-binding';
import { sameProjectTarget } from '@shared/project-target';
import { isWorktreeUnavailable, worktreeLabel } from '@shared/worktree';
import { DELEGATION as D, type AgentViewRef, type DelegationPicker, type DelegationView, type DelegationUiAction, type HandoffFold, type WorktreeHandoff } from '@shared/agent-delegation';
import { createDelegationService, delegationRunning, updateQueueActivity } from './delegation';
import { createMessageSender, PreDispatchFailure } from './message-sender';
import { SUBMISSION_ERROR as E, QUEUE_PROJECTION as P, submissionFailed, isSubmissionUncertain, type SubmissionResult } from '@shared/agent-submission';
import { configureDelegationRuntime, resolveDelegationTarget, cancelDelegationPickers } from './delegation-runtime';
import { configureRootNoteAssignments } from '../records/root-notes';
import { validateWorktreeAgent } from '@shared/worktree-child-config';
import { ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE, WORKTREE_PREFS_RPC, readWorktreePrefsDraft, unavailableWorktreePrefs, type WorktreePrefsQuery } from '@shared/worktree-agent-prefs';
import { PROJECT_MUTATION } from '@shared/project-mutations';
import { createConnector } from '../connector';
import { listMentionFiles, matchMentionFiles } from './file-mentions';
import { agentShellCommand, type AgentShellResult } from '@shared/agent-shell';
import { EXECUTION_STATE } from '@shared/agent-execution';
import { parseSlashPrefix } from '@shared/slash-prefix';
import { resolveProjectEnv } from '../project-env';
import { runAgentShell } from './shell-command';

interface SessionInstance {
  metrics: ReturnType<typeof metricsIdentity>;
  metricsWake?: Promise<number>;
  metricsWorktree: boolean;
  metricsReconnect?: ReturnType<typeof beginLifecycle>;
  capabilities?: ProviderCapabilities;
  initError?: string;
  initializationIntervened?: boolean;
  displayName: string;
  ready: boolean;
  connectionDead?: boolean;
  wakeConnectionHealth?: ConnectionHealthState;
  disconnecting?: boolean;
  tabId: string;
  sessionId: string;
  projectId?: string;
  provider: AgentProvider;
  connection: Connection;
  cwd: string;
  backend: ReturnType<typeof createRemoteBackend>;
  state: AgentSessionState;
  /**
   * Count of concurrently in-flight foreground executions. With the server-owned
   * queue the renderer eager-sends, so several `executeMessage` readers can run
   * at once (agent-server serializes them, but main holds one generator each).
   * `state` is 'streaming' while this is > 0 — without the counter, the FIRST
   * execution's finally would flip `state` to 'idle' while later queued executions are
   * still draining, breaking the server-execution busy-skip (see startSession).
   */
  activeExecutions: number;
  queueBusy: boolean;
  serverExecutions: number;
  userSubmissions: number;
  execDown?: boolean;
  pendingPermissions: Map<string, (result: PermissionResult) => void>;
  /** The executor was retired and the conversation still needs to wake. */
  hibernated?: boolean;
  idleCheck?: object;
  retryPostLogin?: boolean;
  configuring?: number;
  stopping?: Promise<boolean>;
  shellRun?: AbortController;
  shellResults?: AgentShellResult[];
}

const sessions = new Map<string, SessionInstance>();
let wakeLogWriteFailed = false;
export const agentWakeDiagnostics = createAgentWakeDiagnostics(
  (event, fields) => {
    try {
      log.debug(AGENT_WAKE_LOG_TAG, event, fields);
    } catch {
      if (!wakeLogWriteFailed) console.warn(`[${AGENT_WAKE_LOG_TAG}] could not write diagnostics to the application log`);
      wakeLogWriteFailed = true;
    }
  },
  tabId => sessions.get(tabId),
);
const MAX_SHELL_RESULTS = 4;
const mentionScans = new WeakMap<SessionInstance, { generation: string; files: Promise<string[]> }>();
const CHILD_AUTH_REQUIRED = 'Child Agent requires authentication';
function setInitializationFailure(session: SessionInstance, reason?: string) {
  session.initError = reason;
  if (reason) session.ready = false;
  syncParentIdle(session);
  if (!reason) return;
  if (session.projectId) delegations.initFailure({ projectId: session.projectId, agentViewId: session.sessionId }, reason);
}
const skillInvocations = createSkillInvocationRegistry<SessionInstance>(skillsCollectionDir);
function isMetricsWorker(ref: AgentViewRef): boolean {
  try {
    return delegations.isAutopilotWorker(ref);
  } catch {
    log.warn('metrics', 'Could not resolve the metrics role from Autopilot state');
    return false;
  }
}

function sessionMetrics(session: SessionInstance): SessionInstance['metrics'] {
  if (session.metrics.role === 'worker' || !session.projectId || !session.metricsWorktree) return session.metrics;
  if (isMetricsWorker({ projectId: session.projectId, agentViewId: session.sessionId })) {
    return { ...session.metrics, role: 'worker' };
  }
  return session.metrics;
}

function recordMetricsDisconnect(session: SessionInstance): void {
  if (session.metricsReconnect || session.disconnecting || session.hibernated) return;
  beginLifecycle(sessionMetrics(session), 'disconnect')('transport');
  session.metricsReconnect = beginLifecycle(sessionMetrics(session), 'reconnect');
}

function wakeSession(session: SessionInstance): Promise<number> {
  if (session.metricsWake) return session.metricsWake;
  const finish = beginLifecycle(sessionMetrics(session), 'wake');
  const wake = session.backend.wake(session.cwd).then(
    () => finish(),
    error => { finish('initialization'); throw error; },
  ).finally(() => { session.metricsWake = undefined; });
  session.metricsWake = wake;
  return wake;
}

async function prepareProviderRequest(session: SessionInstance) {
  session.idleCheck = undefined;
  const stopping = session.stopping;
  if (stopping) await stopping;
  if (sessions.get(session.tabId) !== session || session.disconnecting) throw new Error('Target Agent View changed before dispatch');
  if ((!session.ready && session.initError)) throw new Error(session.initError ?? 'Agent conversation recovery failed');
  const wakeMs = session.hibernated ? await wakeSession(session) : null;
  if (sessions.get(session.tabId) !== session || session.disconnecting) throw new Error('Target Agent View changed before dispatch');
  return wakeMs;
}

const messageSender = createMessageSender({
  target: (tabId) => sessions.get(tabId),
  execute: async (session, message, written, selection, beforeExecute) => {
    assertProviderInput(session.provider, message.source);
    const user = message.source.kind === AGENT_INPUT_SOURCE.AGENT_VIEW;
    if (user) {
      session.userSubmissions++;
      syncParentIdle(session);
    }
    let invocation: import('@shared/skill-invocation').SkillInvocation | undefined;
    let shellResults: AgentShellResult[] | undefined;
    let submitted = false;
    const preserveRejectedInput = () => {
      if (!submitted && message.source.kind === AGENT_INPUT_SOURCE.AGENT_VIEW && (selection || parseShelfCommandPrefix(message.content))) mirrorInput(session.tabId, message);
    };
    try {
      let wakeMs = await prepareProviderRequest(session);
      const native = session.capabilities?.slashCommands ?? [];
      invocation = await skillInvocations.prepare(session, message, new Set(native.map(command => command.name)), selection,
        session.provider === 'copilot' && session.ready && session.capabilities?.appSkillCommands?.available ? native : []);
      if (invocation && (!session.ready || !session.capabilities?.appSkillCommands?.available)) throw new SkillCommandFailure(SKILL_COMMAND_ERROR.UNAVAILABLE, 'Native app skill invocation is not verified for this session');
      if (session.stopping || session.hibernated) wakeMs = await prepareProviderRequest(session) ?? wakeMs;
      if (sessions.get(session.tabId) !== session) throw new Error('Target Agent View changed before dispatch');
      assertProviderInput(session.provider, message.source);
      if (message.source.kind === AGENT_INPUT_SOURCE.AGENT_VIEW && !invocation && !parseSlashPrefix(message.content.trim())) {
        shellResults = session.shellResults;
        session.shellResults = undefined;
      }
      beforeExecute?.();
      const result = await executeMessage(session.tabId, session, { inputMessage: message, invocation, shellResults }, message.msgId, () => { submitted = true; written(); }, wakeMs);
      if (!submitted && invocation) preserveRejectedInput();
      return result;
    } catch (error) {
      preserveRejectedInput();
      throw error;
    } finally {
      if (invocation) skillInvocations.release(invocation.bindingId);
      if (!submitted && shellResults) {
        session.shellResults = [...shellResults, ...session.shellResults ?? []].slice(-MAX_SHELL_RESULTS);
      }
      if (user) {
        session.userSubmissions--;
        if (sessions.get(session.tabId) === session) syncParentIdle(session);
      }
    }
  },
  report: (context, error) => log.warn('agent', `message submission ${context}: ${error instanceof Error ? error.message : JSON.stringify(error)}`),
});
const consultations = createConsultationManager({
  store: consultationStore,
  clearContext: async snapshot => {
    const project = getProjectsRepository().get(snapshot.projectId);
    if (project) await clearConsultationContext(snapshot, project.connection);
  },
  owner: ctx => {
    const session = ctx.agentTabId ? sessions.get(ctx.agentTabId) : undefined;
    if (!session?.projectId || !session.ready || session.disconnecting || session.connectionDead
      || session.projectId !== ctx.projectId || session.sessionId !== ctx.agentViewId || session.provider !== ctx.provider) return;
    const project = getProjectsRepository().get(session.projectId);
    if (project?.agentViews[session.sessionId]?.provider !== ctx.provider) return;
    return { tabId: session.tabId, sessionId: session.sessionId, projectId: session.projectId, provider: session.provider };
  },
  providers: projectId => {
    const project = getProjectsRepository().get(projectId);
    return project?.allowConsultation ? projectAgentProviderEntries(project, import.meta.env.DEV).map(([provider]) => provider) : [];
  },
  profiles: () => getSettings().agentProfiles,
  create: (owner, provider, id, prefs, sinks, resume) => {
    const session = sessions.get(owner.tabId);
    if (!session || session.disconnecting || session.sessionId !== owner.sessionId) throw new Error('Consultation owner changed before startup');
    const { connection, cwd } = session;
    const metrics = metricsIdentity(provider, connection, 'consultant');
    projectAgentResources(connection);
    const backend = createRemoteBackend(
      connection, undefined, provider, id, sinks.phase, undefined, undefined,
      health => { if (health.state === 'dead') sinks.disconnected('Consultation connection lost'); },
      (_queue, execDown) => { if (execDown) sinks.disconnected('Consultation process exited'); },
      undefined, sinks.event, owner.projectId, undefined,
      {
        read: () => ({
          role: CONSULTANT_ROLE, intent: prefs,
          worktreePrefs: Object.keys(prefs).length ? prefs : undefined,
        }),
        onFailure: error => log.warn('consultation', String(error)),
      },
      { consultationId: id, provider },
      resume,
    );
    return {
      metrics,
      initialize: () => backend.getCapabilities!(cwd),
      wake: () => backend.wake(cwd),
      query: (prompt, observeContent) => {
        const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: prompt });
        if (!built.ok) throw new Error(built.error);
        return backend.query({ inputMessage: built.message }, cwd, {
          clientMsgId: built.message.msgId,
          observeContent,
          canUseTool: async () => ({ behavior: 'deny', message: 'Consultants cannot request interactive approval' }),
        });
      },
      stop: () => backend.stop(),
      hibernate: () => backend.dispose(),
      clearContext: () => backend.clearStoredContext(cwd),
      dispose: () => backend.dispose(),
    };
  },
  update: snapshot => send(IPC.CONSULTATION_UPDATE, snapshot.ownerTabId, snapshot),
  raw: (tabId, event) => send(IPC.CONSULTATION_RAW_EVENT, tabId, event),
  fold: (tabId, message) => send(IPC.AGENT_MESSAGE, tabId, message),
  canDeliver: snapshot => {
    const session = sessions.get(snapshot.ownerTabId);
    return !!session && session.sessionId === snapshot.ownerAgentViewId && session.projectId === snapshot.projectId
      && getProjectsRepository().get(snapshot.projectId)?.agentViews[session.sessionId]?.provider === session.provider
      && !!sessionAvailable(session) && !sessionRunning(session);
  },
  deliveryChanged: tabId => {
    const session = sessions.get(tabId);
    if (session?.projectId) delegations.syncIdle({ projectId: session.projectId, agentViewId: session.sessionId });
  },
  wake: (snapshot, content, beforeExecute, received, settled) => {
    const session = sessions.get(snapshot.ownerTabId);
    const built = createAgentInputMessage({
      source: { kind: AGENT_INPUT_SOURCE.AGENT, agentViewId: snapshot.consultationId, displayName: 'Consult' },
      content,
    });
    if (!built.ok) return Promise.resolve(submissionFailed(E.INVALID, built.error));
    return messageSender.submit(snapshot.ownerTabId, built.message, {
      projection: P.MIRRORED,
      beforeExecute: () => {
        if (sessions.get(snapshot.ownerTabId) !== session || !beforeExecute()) {
          throw new Error('Consultation delivery deferred or cancelled');
        }
      },
      onReceived: () => {
        if (sessions.get(snapshot.ownerTabId) !== session || session?.disconnecting) return;
        delegations.pauseReports(snapshot.ownerTabId);
        received(built.message.msgId);
      },
      onSettled: settled,
    });
  },
  report: error => log.warn('consultation', String(error)),
});

async function clearConsultationContext(snapshot: ConsultationSnapshot, connection: Connection) {
  const home = await createConnector(connection).resolveHomePath();
  const backend = createRemoteBackend(connection, undefined, snapshot.provider, snapshot.consultationId);
  try { await backend.clearStoredContext(home); }
  finally { backend.dispose(); }
}

export async function removeSavedViewConsultations(projectId: string, sessionId: string) {
  await consultations.removeSaved(projectId, sessionId);
}

function sessionAvailable(session: SessionInstance) {
  const project = session.projectId ? getProjectsRepository().get(session.projectId) : null;
  return project && session.ready && !session.initError && !session.connectionDead && !session.disconnecting
    && (!session.execDown || session.hibernated) && !isWorktreeUnavailable(project);
}
function sessionRunning(session: SessionInstance) {
  return delegationRunning(session) || !!(session.userSubmissions || session.stopping || session.configuring || session.shellRun);
}
function delegationViews(): DelegationView[] {
  return [...sessions.values()].flatMap(session => {
    const project = session.projectId ? getProjectsRepository().get(session.projectId) : null;
    if (!project) return [];
    return [{ projectId: project.id, agentViewId: session.sessionId, tabId: session.tabId,
      displayName: session.displayName, projectName: project.parentProjectId ? worktreeLabel(project) : project.name, cwd: project.cwd, provider: session.provider,
      worktree: !!project.parentProjectId && !isWorktreeUnavailable(project),
      initError: session.initError, connectionDead: session.connectionDead,
      currentModel: session.capabilities?.currentModel, currentEffort: session.capabilities?.currentEffort,
      running: sessionRunning(session), available: !!sessionAvailable(session) }];
  });
}
function dispatchWorktreeHandoff(tabId: string) {
  syncParentIdle(sessions.get(tabId));
  const view = delegationViews().find(v => v.tabId === tabId);
  if (view?.available) {
    void autopilot.ready(view).catch(error => log.error('autopilot', 'Ready: ' + String(error)));
    void delegations.ready(view);
  }
}
function prepareClose(tabIds: string[], discard = false, disconnect = false): boolean {
  if (!delegations.prepareClose(tabIds, discard, disconnect)) return false;
  if (disconnect) {
    for (const id of tabIds) {
      consultations.closeTab(id);
      const session = sessions.get(id);
      if (session) {
        session.disconnecting = true;
        session.shellRun?.abort();
      }
    }
  }
  autopilot.closed(delegationViews().filter(v => tabIds.includes(v.tabId)), disconnect);
  cancelDelegationPickers(tabIds);
  return true;
}
function sendDelegationSnapshots() {
  const snapshots = delegations.snapshots();
  publishAttentionWorkers(snapshots);
  const win = getWindow?.();
  if (win && !win.isDestroyed()) win.webContents.send(D.IPC.UPDATE, snapshots);
}
function publishDelegations() {
  sendDelegationSnapshots();
  autopilot.publish();
}
function syncParentIdle(session: SessionInstance | undefined) {
  if (!session?.projectId) return;
  if (sessions.get(session.tabId) === session) consultations.syncIdle(session.tabId);
  delegations.syncIdle({ projectId: session.projectId, agentViewId: session.sessionId });
}
function publishWorkerExecution(session: SessionInstance | undefined) {
  if (!session?.projectId) return;
  const ref = { projectId: session.projectId, agentViewId: session.sessionId };
  syncParentIdle(session);
  if (!delegations.hasIncoming(ref)) return;
  sendDelegationSnapshots();
}
function submitHandoff(tabId: string, message: AgentInputMessage, fold?: HandoffFold, received?: () => void, settled?: (failure?: string) => void, beforeExecute?: () => void) {
  return messageSender.submit(tabId, message, {
    projection: P.MIRRORED,
    onDispatch: fold ? undefined : () => mirrorInput(tabId, message),
    onReceived: () => {
      received?.();
      if (fold) send(IPC.AGENT_MESSAGE, tabId, { type: 'fold_markdown', msgId: message.msgId, ...fold });
    },
    onSettled: settled,
    beforeExecute,
  });
}
const delegations = createDelegationService({
  activeParent: ref => autopilot.activeParent(ref),
  requireActiveTask: (caller, worker) => autopilot.requireActiveTask(caller, worker),
  closing: ref => autopilot.closing(ref),
  recordWork: (ref, id, work, notes, check) => autopilot.recordWork(ref, id, work, notes, check),
  workNoteActivityChanged: parent => autopilot.workNoteActivityChanged(parent),
  checkWorkNote: (id, work) => autopilot.checkWorkNote(id, work),
  rollbackUndeliveredNote: (id, work) => autopilot.rollbackUndeliveredNote(id, work),
  catalog: () => autopilot.catalog(), connect: ref => autopilot.connect(ref), occupied: ref => autopilot.occupied(ref),
  views: delegationViews, mintId: () => crypto.randomUUID(), changed: publishDelegations,
  consultPending: tabId => consultations.hasPending(tabId),
  interrupt: (caller, worker, delegationId, msgId) => {
    autopilot.authorizeWorker(caller, worker, delegationId);
    const session = sessions.get(worker.tabId);
    if (session?.sessionId !== worker.agentViewId || !session.backend.interruptWork) throw new Error('Child execution is unavailable');
    return session.backend.interruptWork(msgId);
  },
  deliver: async (target, message, accepted, settled, fold, beforeExecute) => {
    const session = sessions.get(target.tabId);
    if (!session || session.sessionId !== target.agentViewId) return { state: D.DELIVERY.FAILED, error: 'Target View closed' };
    const result = await submitHandoff(target.tabId, message, fold, accepted, settled, beforeExecute);
    return result.ok ? { state: D.DELIVERY.RECEIVED }
      : { state: isSubmissionUncertain(result.error) ? D.DELIVERY.UNKNOWN : D.DELIVERY.FAILED, error: result.error.message };
  },
});

const autopilot: AutopilotRuntime = createAutopilot({
  views: delegationViews, service: delegations, window: () => getWindow?.() ?? null,
  retryInitialization: async view => {
    const session = sessions.get(view.tabId);
    if (!session || session.sessionId !== view.agentViewId || session.disconnecting) throw new Error('Worker Agent View changed');
    await startSession(session.tabId, session.cwd, session.connection, session.provider, {
      sessionId: session.sessionId, projectId: session.projectId, retry: true,
    });
  },
  input: async (view, content, fold) => {
    const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content });
    if (!built.ok) throw new Error(built.error);
    const result = await submitHandoff(view.tabId, built.message, fold);
    if (!result.ok) {
      send(IPC.AGENT_MESSAGE, view.tabId, { type: 'error', content: result.error.message });
      throw new Error(result.error.message);
    }
  },
});

configureRootNoteAssignments(autopilot.assignmentQueries);

/** Retire the idle executor and keep the View available for the next provider request. */
function canHibernate(session: SessionInstance | undefined): session is SessionInstance {
  return !!session?.ready && !session.hibernated && !session.stopping
    && !sessionRunning(session) && !consultations.hasPending(session.tabId);
}

async function hibernateTab(tabId: string): Promise<void> {
  const session = sessions.get(tabId);
  if (!canHibernate(session)) return;
  const check = {};
  session.idleCheck = check;
  const safe = await session.backend.canHibernate();
  if (sessions.get(tabId) !== session || session.idleCheck !== check || !canHibernate(session)) return;
  session.idleCheck = undefined;
  if (!safe) { idleTracker.arm(tabId); return; }
  log.info('agent', `[agent:${formatTabLogId(tabId)}] idle-teardown → dispose exec+CLI (resumes on next provider request)`);
  skillInvocations.close(session);
  const finish = beginLifecycle(sessionMetrics(session), 'hibernate');
  session.backend.dispose();
  finish();
  session.hibernated = true;
  unregisterExecMemorySource(tabId);
}

// Per-tab idle timer. `arm` on execution-end, `touch` on activity; fires hibernateTab
// after the configured timeout (0 = disabled). Timeout seeded in initAgentManager
// and updated on settings save (setAgentIdleTeardownMinutes).
const idleTracker = createIdleTracker({ onIdle: tabId => { void hibernateTab(tabId); } });

/** Update the idle-teardown timeout (minutes; 0 disables). Called on settings save. */
export function setAgentIdleTeardownMinutes(minutes: number): void {
  idleTracker.setTimeoutMinutes(minutes);
}

let getWindow: (() => BrowserWindow | null) | null = null;

export function initAgentManager(
  windowGetter: () => BrowserWindow | null,
  presentWorkerAuthorization: (request: DelegationPicker | { requestId: string }, resolve: (target: AgentViewRef | null) => void) => boolean,
): void {
  getWindow = windowGetter;
  configureConsultationTools(consultations);
  registerConsultationIpc(ipcMain, consultations);
  configureDelegationRuntime({
    service: delegations, autopilot,
    caller: ctx => {
      const session = ctx.agentTabId ? sessions.get(ctx.agentTabId) : null;
      if (!session || session.disconnecting || session.projectId !== ctx.projectId || session.sessionId !== ctx.agentViewId) throw new Error('Missing or stale trusted Agent View binding');
      const view = delegationViews().find(v => v.tabId === session.tabId);
      if (!view) throw new Error('Agent View Project no longer exists');
      return view;
    },
    picker: request => {
      return presentWorkerAuthorization(request, target => resolveDelegationTarget(request.requestId, target));
    },
  });
  autopilot.register();
  const preferenceQueries = new WeakMap<Electron.WebContents, { requestId: string; abort: AbortController }>();
  ipcMain.handle(IPC.WORKTREE_PREFS_QUERY, async ({ sender }, request: WorktreePrefsQuery) => {
    const project = getProjectsRepository().get(request.projectId);
    const provider = validateWorktreeAgent(request.provider, import.meta.env.DEV);
    if (!project || project.parentProjectId || !provider || typeof request.requestId !== 'string') throw new Error('Invalid worktree preference query');
    requireProjectAgentProvider(project, provider, import.meta.env.DEV);
    const draft = readWorktreePrefsDraft(request.draft);
    const abort = new AbortController();
    preferenceQueries.get(sender)?.abort.abort();
    preferenceQueries.set(sender, { requestId: request.requestId, abort });
    const close = () => abort.abort();
    sender.once('destroyed', close);
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(WORKTREE_PREFS_RPC.TIMEOUT_MS)]);
    try {
      if (provider === ANTIGRAVITY_PROVIDER) {
        const sourceId = request.sourceSessionId;
        const source = sourceId && project.connection.type === 'local' && project.agentViews?.[sourceId]?.provider === provider
          ? [...sessions.values()].find(session => session.projectId === project.id && session.sessionId === sourceId
            && session.provider === provider && session.connection.type === 'local')
          : undefined;
        const unavailable = unavailableWorktreePrefs(ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE);
        const options = await source?.backend.readCachedWorktreePrefs?.(draft.model ?? undefined, signal);
        return source && sessions.get(source.tabId) === source ? options ?? unavailable : unavailable;
      }
      const preparation = createRemoteBackend(project.connection, undefined, provider, undefined,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, project.id);
      return await preparation.queryPreferenceOptions(project.cwd, {
        model: draft.model ?? undefined, effort: draft.effort ?? undefined,
      }, signal);
    } catch (error) {
      if (!abort.signal.aborted) log.warn('worktree-prefs', `${provider} preference query failed: ${String(error)}`);
      return unavailableWorktreePrefs(signal.aborted ? 'Preference lookup did not finish.' : 'Could not reach the provider to look up preferences.');
    } finally {
      sender.removeListener('destroyed', close);
      if (preferenceQueries.get(sender)?.abort === abort) preferenceQueries.delete(sender);
    }
  });
  ipcMain.handle(IPC.WORKTREE_PREFS_CANCEL, ({ sender }, requestId: string) => {
    const current = preferenceQueries.get(sender);
    if (current?.requestId === requestId) current.abort.abort();
  });
  ipcMain.handle(D.IPC.CREATE, (event, request: WorktreeHandoff) => {
    requireMainWindowFrame(event);
    return autopilot.handoff(request);
  });
  ipcMain.handle(D.IPC.CURRENT, event => {
    requireMainWindowFrame(event);
    return delegations.snapshots();
  });
  ipcMain.handle(D.IPC.RENAME, (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload?.tabId);
    if (!session || typeof payload.displayName !== 'string' || !payload.displayName.trim()) throw new Error('Invalid Agent View name update');
    session.displayName = payload.displayName; publishDelegations();
  });
  ipcMain.handle(D.IPC.PREPARE_CLOSE, (event, payload) => {
    if (!Array.isArray(payload?.tabIds) || !payload.tabIds.every((id: unknown) => typeof id === 'string')) throw new Error('Invalid View closure request');
    if (!payload.tabIds.every((id: string) => hasRegisteredTab(event, id))) requireMainWindowFrame(event);
    return prepareClose(payload.tabIds, payload.discard === true, payload.disconnect === true);
  });
  ipcMain.handle(D.IPC.ACTION, async (event, payload: DelegationUiAction) => {
    try {
      if (typeof payload?.id !== 'string') throw new Error('Invalid delegation action');
      requireMainWindowFrame(event);
      switch (payload.action) {
        case D.ACTION.RESUME_REPORTS: await delegations.resumeReports(payload.id); return { ok: true };
        case D.ACTION.SEND_REPORT: await delegations.sendReport(payload.id, payload.reportId ?? '', autopilot.connect); return { ok: true };
        case D.ACTION.INTERVENE: return { ok: true, data: delegations.intervene(payload.id, true) };
        case D.ACTION.RESUME: return { ok: true, data: delegations.intervene(payload.id, false) };
        case D.ACTION.EXTRACT: return { ok: true, data: await delegations.extract(payload.id) };
        case D.ACTION.STOP: await autopilot.detach(payload.id); delegations.stop(payload.id, payload.discard === true); return { ok: true };
        default: throw new Error('Unknown delegation action');
      }
    } catch (error) { log.warn('agent', `delegation action id=${payload?.id}: ${String(error)}`); return { ok: false, error: String(error) }; }
  });

  // Seed the idle-teardown timeout from settings (0 = disabled).
  const s0 = loadSettings();
  idleTracker.setTimeoutMinutes(s0.ok ? (s0.value.agentIdleTeardownMinutes ?? 0) : 0);

  // After ANY skill mutation: get the new files onto each live session's
  // consumption path, then tell that session to hot-reload so the edit lands
  // WITHOUT a reconnect (effect from the session's next execution). Two transports:
  //   - local  : onSkillsChanged already re-projected to the local path
  //              synchronously → reload the session right away.
  //   - remote : must re-mirror onto the remote FIRST (blocking execSync
  //              round-trip, hash-gated, usually a quick no-op) → deferred off
  //              the mutation's call stack so N syncs don't stall the IPC/tool
  //              handler — then reload once the files have landed.
  // Reload is per-session (each tab is its own agent-server process), best-effort
  // (no-op for providers without a hot-reload API). See DECISIONS (skill reload).
  subscribeSkillsChanged(localProjected => {
    const live = [...sessions.values()];
    const localCount = live.filter((s) => s.connection.type === 'local').length;
    // Low-key trace (info) so a dev build can confirm the change reached the
    // reload pipeline and how many live sessions it targets. The per-session
    // reload outcome is logged provider-side (console.warn → main log). #80.
    if (live.length > 0) {
      log.info('agent', `skills changed → reloading live sessions: local=${localCount} remote=${live.length - localCount}`);
    }

    // Local: files are already on disk → reload immediately (cheap sendLine).
    for (const s of live) {
      if (s.connection.type !== 'local' || !localProjected) continue;
      try {
        s.backend.reloadSkills?.();
      } catch (err: any) {
        log.error('agent', `local skills reload failed: ${err?.message ?? err}`);
      }
    }

    // Remote: sync files (deduped by connection) THEN reload that connection's
    // sessions. Skip reload when the file sync failed — we'd only reload stale.
    const remote = live.filter((s) => s.connection.type !== 'local');
    if (remote.length === 0) return;
    setImmediate(async () => {
      const syncOk = new Map<string, boolean>();
      for (const s of remote) {
        const key = JSON.stringify(s.connection);
        if (!syncOk.has(key)) {
          let ok = true;
          try {
            // Await: syncSkillsForConnection now places bytes via the async
            // transport. The reload below must not fire before the sync lands
            // (skills#9 — reloading stale files defeats the purpose).
            await syncSkillsForConnection(s.connection);
          } catch (err: any) {
            ok = false;
            log.error('agent', `skills resync failed for ${s.connection.type}: ${err?.message ?? err}`);
          }
          syncOk.set(key, ok);
        }
        if (!syncOk.get(key)) continue;
        try {
          s.backend.reloadSkills?.();
        } catch (err: any) {
          log.error('agent', `remote skills reload failed: ${err?.message ?? err}`);
        }
      }
    });
  });

  // After ANY MCP config mutation: (1) re-mirror onto each live REMOTE connection
  // via the transport (deduped) so a reconnect picks it up; (2) tell EVERY live
  // session to reconnect. MCP can't be live-set uniformly (no hot-reload), so the
  // change only lands on the next session create — mirror skills#9's feedback,
  // inverted: instead of "reloaded", a per-tab "reconnect to apply" system line so
  // the user isn't left guessing. No live session → nothing. Local needs no sync
  // (onMcpChanged already re-projected) but still gets the notice.
  subscribeMcpChanged(() => {
    const live = [...sessions.values()];
    if (live.length === 0) return;

    const remote = live.filter((s) => s.connection.type !== 'local');
    if (remote.length > 0) {
      setImmediate(() => {
        const done = new Set<string>();
        for (const s of remote) {
          const key = JSON.stringify(s.connection);
          if (done.has(key)) continue;
          done.add(key);
          syncMcpForConnection(s.connection).catch((err: any) =>
            log.error('agent', `mcp resync failed for ${s.connection.type}: ${err?.message ?? err}`));
        }
      });
    }

    for (const s of live) {
      send(IPC.AGENT_MESSAGE, s.tabId, {
        type: 'system',
        content: 'MCP servers updated — reconnect this project to apply.',
      });
    }
  });

  ipcMain.handle(IPC.AGENT_INIT, async (event, payload) => {
    const { tabId, cwd: _cwd, connection: _connection, provider, sessionId, ...opts } = payload;
    if (!registerTab(event, opts.projectId, tabId)) throw new Error('Agent View belongs to another renderer');
    try {
      const project = getProjectsRepository().get(opts.projectId);
      if (!project) throw new Error('Project no longer exists');
      const existing = sessions.get(tabId);
      if (existing?.projectId !== project.id || existing.sessionId !== sessionId || existing.provider !== provider) {
        requireProjectAgentProvider(project, provider, import.meta.env.DEV);
      }
      return await startSession(tabId, project.cwd, project.connection, provider, { ...opts, sessionId });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log.error('agent', `init rejected tabId=${tabId} sessionId=${sessionId}: ${reason}`);
      send(IPC.AGENT_INIT_STATUS, tabId, { state: 'failed', reason });
      return false;
    }
  });

  let activeReplyImageReads = 0;
  ipcMain.handle(IPC.AGENT_READ_REPLY_IMAGE, async (event, tabId: unknown, reference: unknown) => {
    if (typeof tabId !== 'string' || typeof reference !== 'string' || !hasRegisteredTab(event, tabId)) return null;
    const projectId = registeredTabProject(tabId);
    const session = sessions.get(tabId);
    const project = projectId && getProjectsRepository().get(projectId);
    if (!project || !session?.ready || session.projectId !== project.id || session.disconnecting || session.connectionDead
      || session.cwd !== project.cwd || !isDeepStrictEqual(session.connection, project.connection)) return null;
    if (activeReplyImageReads >= AGENT_REPLY_IMAGE_CONCURRENCY * 2) return null;
    activeReplyImageReads++;
    try {
      const image = await readAgentReplyImage(project, reference);
      const current = getProjectsRepository().get(project.id);
      if (sessions.get(tabId) !== session || !hasRegisteredTab(event, tabId) || session.disconnecting || session.connectionDead
        || current?.cwd !== project.cwd || !isDeepStrictEqual(current.connection, project.connection)) return null;
      return image;
    } finally {
      activeReplyImageReads--;
    }
  });

  ipcMain.handle(IPC.AGENT_SKILL_COMMANDS, async (event, tabId: string) => {
    if (!hasRegisteredTab(event, tabId)) return { entries: [], error: 'Target Agent View is not available' };
    return withSkillsMutation(() => {
      const session = sessions.get(tabId);
      if (!session) return { entries: [], error: 'Target Agent View is not available' };
      if (!session.capabilities?.appSkillCommands?.available) return { entries: [] };
      const catalog = readSkillInvocationCatalog(skillsCollectionDir());
      if (!catalog.ok) return { entries: [], error: catalog.error };
      const native = session.capabilities?.slashCommands ?? [];
      return buildSkillCommandMenu(catalog.value, new Set(native.map(command => command.name)), session.ready && !session.connectionDead,
        session.capabilities.appSkillCommands, session.provider === 'copilot' ? native : []);
    });
  });

  ipcMain.handle(IPC.AGENT_SEARCH_MENTION_FILES, async (event, tabId: string, query: string) => {
    if (typeof tabId !== 'string' || !hasRegisteredTab(event, tabId)) throw new Error('Target Agent View is not available');
    if (typeof query !== 'string' || query.length > 4096) throw new Error('Invalid file search query');
    const session = sessions.get(tabId);
    if (!session?.ready || session.disconnecting || session.connectionDead) throw new Error('Target Agent View is not available');
    const runtime = createConnector(session.connection);
    let scan = mentionScans.get(session);
    if (scan?.generation !== runtime.generation.id) {
      const files = listMentionFiles(session.cwd, session.connection.type === 'local' ? undefined : runtime)
        .finally(() => {
          if (mentionScans.get(session)?.files === files) mentionScans.delete(session);
        });
      scan = { generation: runtime.generation.id, files };
      mentionScans.set(session, scan);
    }
    const files = await scan.files;
    if (sessions.get(tabId) !== session || !runtime.isCurrentGeneration() || !session.ready || session.disconnecting || session.connectionDead) {
      throw new Error('Target Agent View changed during file search');
    }
    return matchMentionFiles(files, query);
  });

  ipcMain.handle(IPC.AGENT_SEND, async (event, payload) => {
    if (!isMainWindowFrame(event) && !detachedProjectForFrame(event)) {
      return submissionFailed(E.FORBIDDEN, 'Agent input requires a trusted renderer');
    }
    // Renderer can submit user input, never claim delegated Agent provenance.
    const checked = validateAgentInputRequest(payload, AGENT_INPUT_SOURCE.AGENT_VIEW);
    if (!checked.ok) {
      log.error('agent', `input rejected tabId=${payload?.tabId} msgId=${payload?.inputMessage?.msgId}: ${checked.error}`);
      return submissionFailed(E.INVALID, checked.error);
    }
    if (!hasRegisteredTab(event, payload.tabId)) return submissionFailed(E.TARGET_MISSING, 'Agent View is no longer available');
    if (checked.message.inputMessage) {
      try { delegations.assertUserInput(payload.tabId); delegations.pauseReports(payload.tabId); }
      catch (error) { log.warn('agent', String(error)); return submissionFailed(E.FORBIDDEN, String(error)); }
    }
    if (checked.message.inputMessage) {
      const message = checked.message.inputMessage;
      const command = agentShellCommand(message.content);
      if (command !== null) return submitShellCommand(payload.tabId, message, command);
      if (sessions.get(payload.tabId)?.shellRun) return submissionFailed(E.NOT_SENT, 'Wait for the shell command to finish');
      return messageSender.submit(payload.tabId, message, { commandSelection: checked.message.commandSelection });
    }
    // Config control is not a message submission: preserve its existing FIFO
    // and completion return until the separate session-control feature lands.
    const session = sessions.get(payload.tabId);
    if (!session) return false;
    await prepareProviderRequest(session);
    return executeMessage(payload.tabId, session, checked.message);
  });

  ipcMain.handle(IPC.AGENT_STOP, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const { tabId } = payload;
    const session = sessions.get(tabId);
    const reportStop = session && agentWakeDiagnostics.stop(session, payload.showFeedback !== false);
    try {
      const confirmed = await stopSession(tabId, payload.showFeedback !== false);
      reportStop?.(confirmed);
      return confirmed;
    } catch (error) {
      reportStop?.(false);
      if (session && sessions.get(tabId) === session) {
        send(IPC.AGENT_MESSAGE, tabId, { type: 'error', content: `Stop was not confirmed: ${(error as Error).message}` });
      }
      return false;
    }
  });

  ipcMain.handle(IPC.AGENT_DESTROY, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const result = await destroySession(payload.tabId);
    unregisterTab(event, payload.tabId);
    return result;
  });

  ipcMain.handle(IPC.AGENT_RESOLVE_PERMISSION, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    return resolvePermission(payload.tabId, payload.toolUseId, payload.allow, payload.scope);
  });

  ipcMain.handle(IPC.AGENT_RESOLVE_PICKER, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    if (!session?.backend.resolvePicker) return false;
    // Payload comes from renderer pre-shaped as PickerResolvePayload; preload
    // is a thin pass-through (see src/main/preload.ts resolvePicker).
    session.backend.resolvePicker(payload.pickerId, payload.payload);
    return true;
  });

  ipcMain.handle(IPC.AGENT_STORE_CREDENTIAL, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    if (!session?.backend.storeCredential) return false;
    await session.backend.storeCredential(payload.key);
    return true;
  });

  ipcMain.handle(IPC.AGENT_CLEAR_CREDENTIAL, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    if (!session?.backend.clearCredential) return false;
    await session.backend.clearCredential();
    return true;
  });

  ipcMain.handle(IPC.AGENT_CHECK_AUTH, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    if (!session) return false;
    session.initializationIntervened = true;
    skillInvocations.close(session);
    const caps = await session.backend.checkAuth(session.cwd);
    if (!caps) return false;
    return applyPostAuthResult(payload.tabId, session, caps);
  });

  ipcMain.handle(IPC.AGENT_START_LOGIN, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    if (!session?.backend.startLogin) return false;
    session.initializationIntervened = true;
    session.backend.startLogin(session.cwd);
    return true;
  });

  ipcMain.handle(IPC.AGENT_CANCEL_LOGIN, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    session?.backend.cancelLogin?.();
  });
  ipcMain.handle(IPC.AGENT_SUBMIT_LOGIN_CODE, (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    if (typeof payload.attemptId !== 'string' || !validAntigravityLoginCode(payload.code)) return false;
    return sessions.get(payload.tabId)?.backend.submitLoginCode?.(payload.attemptId, payload.code) ?? false;
  });

  ipcMain.handle(IPC.AGENT_READ_TASK_OUTPUT, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    if (!session?.backend.readTaskOutput) throw new Error('No session for task output');
    return session.backend.readTaskOutput(payload.taskId);
  });

  ipcMain.handle(IPC.AGENT_STOP_TASK, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    await session?.backend.stopTask?.(payload.taskId);
  });

  ipcMain.handle(IPC.AGENT_CANCEL_QUEUED, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    if (!session?.backend.cancelQueued || typeof payload.clientMsgId !== 'string') throw new Error('Queue cancellation target is unavailable or invalid');
    return session.backend.cancelQueued(payload.clientMsgId);
  });

  ipcMain.handle(IPC.AGENT_CONFIGURE, async (event, payload) => {
    if (!hasRegisteredTab(event, payload?.tabId)) throw new Error('Agent View belongs to another renderer');
    const session = sessions.get(payload.tabId);
    if (!validConfigControl(payload.request)) throw new Error('Invalid session configuration request');
    const request = { requestId: payload.request.requestId, key: payload.request.key, value: payload.request.value };
    if (!session?.backend.configure) return { ...request, state: CC.STATE.REJECTED, error: 'Session configuration is unavailable' };
    idleTracker.touch(payload.tabId);
    session.configuring = (session.configuring ?? 0) + 1;
    syncParentIdle(session);
    try {
      await prepareProviderRequest(session);
      if (!session.ready) throw new Error('Session configuration is unavailable');
      const result = await session.backend.configure(request, update => {
        if (sessions.get(payload.tabId) === session) send(IPC.AGENT_CONFIG_CONTROL, payload.tabId, update);
        else log.debug('agent', `ignored stale config progress requestId=${update.requestId}`);
      });
      if (sessions.get(payload.tabId) !== session) return { ...request, state: CC.STATE.UNCERTAIN, error: 'Session was replaced' };
      return result;
    } catch (error) {
      return { ...request, state: CC.STATE.REJECTED, error: String(error) };
    } finally {
      session.configuring--;
      syncParentIdle(session);
      if (sessions.get(payload.tabId) === session && session.ready && !session.stopping && !session.configuring && !session.activeExecutions) idleTracker.arm(payload.tabId);
    }
  });

}

export function hasPendingProjectPermission(projectId: string): boolean {
  return [...sessions.values()].some(session => session.projectId === projectId && session.pendingPermissions.size > 0);
}

function send(channel: string, tabId: string, ...args: unknown[]) {
  if (sendProjectAgentEvent(sessions.get(tabId)?.projectId ?? registeredTabProject(tabId), channel, [tabId, ...args])) return;
  const contents = getWindow?.()?.webContents;
  if (contents && !contents.isDestroyed()) contents.send(channel, tabId, ...args);
}

function projectAgentResources(connection: Connection) {
  if (connection.type === 'local') {
    projectSkillsLocal(getAppInstanceId());
    projectMcpLocal(getAppInstanceId());
  }
}

async function startSession(
  tabId: string,
  cwd: string,
  connection: Connection,
  provider: AgentProvider,
  opts?: Record<string, unknown>,
): Promise<boolean> {
  const sessionId = typeof opts?.sessionId === 'string' ? opts.sessionId : undefined;
  const projectId = typeof opts?.projectId === 'string' ? opts.projectId : undefined;
  const project = projectId ? getProjectsRepository().get(projectId) : null;
  validateViewBinding(project, sessionId, provider, tabId, sessions.values());
  if (!project || !sessionId || !sameProjectTarget(project, { cwd, connection })) throw new Error(`Agent Project target mismatch projectId=${projectId}`);
  const previous = sessions.get(tabId);
  if (previous?.hibernated && opts?.retry === true) {
    try {
      await wakeSession(previous);
      return sessions.get(tabId) === previous && previous.ready;
    } catch { return false; }
  }
  if (previous?.retryPostLogin && !previous.connectionDead && opts?.retry === true) {
    await reinitAfterLogin(tabId);
    return sessions.get(tabId) === previous && previous.ready;
  }
  if (previous && opts?.retry === true) {
    // Explicit retry replaces the session even if heartbeat recovered or a
    // provider configuration became uncertain while transport stayed healthy.
    destroySession(tabId, true);
  } else if (previous) {
    log.debug('agent', `[agent:${formatTabLogId(tabId)}] init ignored: session already live`);
    return true;
  }

  const metricsWorktree = Boolean(project.parentProjectId);
  const isWorker = project.agentViews[sessionId]?.role || (metricsWorktree && isMetricsWorker({ projectId: project.id, agentViewId: sessionId }));
  const metrics = metricsIdentity(provider, connection, isWorker ? 'worker' : 'view');
  const finishInitialization = beginLifecycle(metrics, previous ? 'reconnect' : 'cold_start');
  const tag = `[agent:${formatTabLogId(tabId)}]`;
  log.info('agent', `${tag} start provider=${provider} cwd=${cwd}`);

  // Project app-level skills onto this machine's ~/.shelf/apps/<appId>/skills so
  // the (local) agent-server's provider can load them. Remote machines get the
  // skills via deploy-time sync (L3); this local projection covers local agents.
  // See deployment#1 / feature §5.4.
  projectAgentResources(connection);

  const backend = createRemoteBackend(
    connection,
    undefined,
    provider,
    sessionId,
    // Refine the renderer's "starting" spinner text as deploy/spawn/probe
    // progress (deploying → connecting → checking-auth).
    (phase) => send(IPC.AGENT_INIT_STATUS, tabId, { state: 'starting', phase }),
    // Background-task sink — forwarded straight to the renderer. Session-level
    // (NOT tied to session.state): a backgrounded task outlives its execution, so we
    // never touch the execution's busy/idle state here. See background-tasks#2.
    (ev) => send(IPC.AGENT_BACKGROUND_TASKS, tabId, ev),
    // Server-initiated execution (auto-resume prose after a background task). Drain
    // the execution's events into the renderer like a normal execution. Busy/idle is now a
    // single active-cycle counter in the claude provider: it emits idle ONLY when
    // ALL cycles (foreground + auto-resume) have drained, so an auto-resume close
    // can no longer clear a live foreground spinner. The old suppression here
    // (skip server status while a foreground execution streams) is therefore redundant
    // and removed. See features/claude-content-execution-unify.
    (executionId, events, observeContent) => {
      const owner = sessions.get(tabId);
      const wakeTurn = owner?.backend === backend ? agentWakeDiagnostics.begin(owner, undefined, executionId) : undefined;
      if (wakeTurn) observeContent(event => agentWakeDiagnostics.observe(wakeTurn, event));
      if (owner) owner.serverExecutions++;
      publishWorkerExecution(owner);
      void (async () => {
        let failed = false;
        try {
          for await (const ev of events) {
            if (wakeTurn) agentWakeDiagnostics.observe(wakeTurn, ev);
            dispatchEvent(tabId, ev);
          }
        } catch (err: any) {
          failed = true;
          log.error('agent', `${tag} server-execution ${executionId} drain error: ${err?.message ?? err}`);
        } finally {
          if (wakeTurn) agentWakeDiagnostics.end(wakeTurn, failed ? 'failed' : 'drained');
          if (owner) owner.serverExecutions--;
          publishWorkerExecution(owner);
          if (sessions.get(tabId) === owner) dispatchWorktreeHandoff(tabId);
        }
      })();
    },
    // Connection health from the heartbeat round-trip (per-tab agent-server).
    // The renderer aggregates per-project (worst among the project's agent
    // tabs) for the project status icon. See §5.9.
    (healthState) => {
      const current = sessions.get(tabId);
      if (current) {
        if (current.backend === backend) current.wakeConnectionHealth = healthState.state;
        const wasDead = current.connectionDead;
        current.connectionDead = healthState.state === 'dead';
        if (current.connectionDead && !wasDead) {
          recordMetricsDisconnect(current);
          cancelTabAuthorizations(tabId);
        }
        if (current.connectionDead && !wasDead && !current.disconnecting && current.projectId) {
          autopilot.suspendParent({ projectId: current.projectId, agentViewId: current.sessionId });
        }
      }
      syncParentIdle(current);
      send(IPC.AGENT_CONNECTION_HEALTH, tabId, healthState); publishDelegations();
      if (current?.ready && !current.connectionDead) dispatchWorktreeHandoff(tabId);
    },
    // Server-owned send-queue snapshot — forwarded straight to the renderer,
    // which mirrors it (optimistic chips reconciled against this authoritative
    // list). Session-level (executionId-less). See message-queue-ownership.
    (items, execDown) => {
      const owner = sessions.get(tabId);
      if (!owner || owner.backend !== backend) return;
      if (execDown) owner.execDown = true;
      const changed = updateQueueActivity(owner, items, () => publishWorkerExecution(owner));
      if (execDown) {
        syncParentIdle(owner);
        recordMetricsDisconnect(owner);
        return;
      }
      send(IPC.AGENT_QUEUE, tabId, messageSender.snapshot(tabId, items));
      if (changed && !owner.queueBusy) dispatchWorktreeHandoff(tabId);
    },
    // App-skill reload result → a system/error line in THIS tab's agent view
    // (reuses AGENT_MESSAGE rendering). Session-level (executionId-less); the agent-
    // server emits it after a live re-scan, no-op sessions emit nothing. See
    // skill-reload feedback.
    (ok, error) => send(IPC.AGENT_MESSAGE, tabId, ok
      ? { type: 'system', content: 'Skills reloaded' }
      : { type: 'error', content: `Skills reload failed: ${error ?? 'unknown error'}` }),
    // Session-scoped DISPLAY events (Phase 2 executionId-scoping): the dispatcher
    // delivers message/stream/error here by tabId instead of via the per-execution
    // generator, so late-at-the-seam content is never dropped as "unknown execution".
    // Same sink dispatchEvent the per-execution drain uses. Wired type-by-type.
    (ev) => dispatchEvent(tabId, ev),
    // Owning project — the app_tool bridge keys the web.fetch grant on it.
    projectId,
    {
      session: (report) => { acceptExecMemoryReport(tabId, report); },
      host: (report) => { acceptDispatcherMemoryReport(connection, report); },
      hostStarted: () => { registerDispatcherMemorySource(connection); },
      hostStopped: () => { unregisterDispatcherMemorySource(connection); },
    },
    {
      read: () => {
        if (!projectId) return {};
        const project = getProjectsRepository().get(projectId);
        if (!project) throw new Error(`Agent initialization Project no longer exists: ${projectId}`);
        const view = validateViewBinding(project, sessionId, provider, tabId, sessions.values());
        return { role: project.parentProjectId ? view.role : undefined, intent: { ...view.prefs, ...view.pendingWorktreePrefs }, worktreePrefs: view.pendingWorktreePrefs, appPreferenceKeys: view.appPreferenceKeys };
      },
      async confirmWorktreePrefs(prefs, applied, fallback) {
        if (!projectId || sessions.get(tabId)?.backend !== backend) throw new Error('Child Agent View changed during initialization');
        const result = await getProjectsRepository().mutate(projectId, {
          kind: PROJECT_MUTATION.CONFIRM_WORKTREE_PREFS, sessionId, prefs, applied, fallback,
        });
        if (!result.ok) throw new Error('Could not save confirmed worktree preferences');
      },
      onFailure: error => {
        const current = sessions.get(tabId);
        if (!current || current.backend !== backend) return;
        const reason = error instanceof Error ? error.message : String(error);
        setInitializationFailure(current, reason);
        send(IPC.AGENT_INIT_STATUS, tabId, { state: 'failed', reason, recovery: recoveryFromError(error) });
        publishDelegations();
      },
      onReady: () => {
        const current = sessions.get(tabId);
        if (!current || current.backend !== backend) return;
        if (current.hibernated) {
          current.hibernated = false;
          registerExecMemorySource(tabId, current.provider, current.connection);
          idleTracker.arm(tabId);
        }
        current.execDown = false;
        current.metricsReconnect?.();
        current.metricsReconnect = undefined;
        current.ready = !current.capabilities?.authRequired;
        setInitializationFailure(current, current.ready ? undefined : CHILD_AUTH_REQUIRED);
        if (current.ready) backend.refreshAccountQuota?.();
        send(IPC.AGENT_INIT_STATUS, tabId, { state: 'ready' });
        publishDelegations();
        dispatchWorktreeHandoff(tabId);
      },
    },
    { agentViewId: sessionId, agentTabId: tabId, provider },
  );

  const session: SessionInstance = {
    metrics,
    metricsWorktree,
    ready: false,
    displayName: typeof opts?.displayName === 'string' && opts.displayName.trim() ? opts.displayName : previous?.displayName ?? providerLabel(provider),
    tabId,
    sessionId,
    projectId,
    provider,
    connection,
    cwd,
    backend,
    state: 'idle',
    activeExecutions: 0,
    queueBusy: false,
    serverExecutions: 0,
    userSubmissions: 0,
    pendingPermissions: new Map(),
  };

  sessions.set(tabId, session);
  consultations.attach({ tabId, sessionId, projectId: project.id, provider });
  registerExecMemorySource(tabId, provider, connection);

  // Init lifecycle hint for the renderer's loading spinner / retry UI.
  send(IPC.AGENT_INIT_STATUS, tabId, { state: 'starting' });

  if (backend.getCapabilities) {
    // `intent` originates in canonical `Project.agentViews[sessionId].prefs`
    // (`Project` is defined by `@shared/projects`),
    // carried through agent:init's opts → preload spread into AGENT_INIT
    // payload. Seeds the provider's session-level closures before the first
    // capabilities event so renderer's status bar reflects saved prefs after
    // reconnect instead of the provider's hardcoded default ("ask" etc.).
    const intent = (opts as { intent?: AgentPrefs } | undefined)?.intent;
    backend.getCapabilities(cwd, intent).then((caps) => {
      if (sessions.get(tabId) !== session) { log.debug('agent', `ignored stale capabilities tabId=${tabId} sessionId=${sessionId}`); return; }
      // Capabilities first so AuthPane can read caps.authMethod for its
      // instructions; then flip auth (reusing the existing auth_required
      // routing → setAuthRequired → AuthPane takeover); then mark ready (the
      // chat underneath is harmless while AuthPane covers the pane).
      session.capabilities = caps;
      session.execDown = false;
      send(IPC.AGENT_CAPABILITIES, tabId, caps);
      session.ready = !caps.authRequired;
      finishInitialization(caps.authRequired ? 'auth' : null);
      setInitializationFailure(session, caps.authRequired ? CHILD_AUTH_REQUIRED : undefined);
      if (session.ready) backend.refreshAccountQuota?.();
      publishDelegations(); dispatchWorktreeHandoff(tabId);
      if (caps.authRequired) {
        send(IPC.AGENT_AUTH_REQUIRED, tabId, providerLabel(provider));
      }
      send(IPC.AGENT_INIT_STATUS, tabId, { state: 'ready' });
    }).catch((err) => {
      if (sessions.get(tabId) !== session) { log.debug('agent', `ignored stale init error tabId=${tabId} sessionId=${sessionId}`); return; }
      log.error('agent', `${tag} capabilities error: ${err.message}`);
      log.flushTrace('agent', `${tag} init failed`);
      const ref = { projectId: project.id, agentViewId: sessionId };
      if (err instanceof CapabilitiesTimeoutError && (session.ready || session.initError)) return;
      finishInitialization('initialization');
      if (err instanceof CapabilitiesTimeoutError && opts?.retry !== true && !session.initializationIntervened
        && delegations.claimInitializationRetry(ref)) {
        log.info('agent', `${tag} retrying worker initialization before first assignment sessionId=${sessionId}`);
        return startSession(tabId, cwd, connection, provider, { ...opts, retry: true }).catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          log.error('agent', `${tag} worker initialization retry rejected: ${reason}`);
          const current = sessions.get(tabId);
          if (current?.sessionId === sessionId) setInitializationFailure(current, reason);
          else delegations.initFailure(ref, reason);
          send(IPC.AGENT_INIT_STATUS, tabId, { state: 'failed', reason });
          publishDelegations();
        });
      }
      setInitializationFailure(session, err?.message ?? String(err));
      publishDelegations();
      send(IPC.AGENT_INIT_STATUS, tabId, { state: 'failed', reason: err.message, recovery: recoveryFromError(err) });
    });
  } else {
    // Backend that exposes no capabilities is still "ready" — nothing to wait for.
    send(IPC.AGENT_INIT_STATUS, tabId, { state: 'ready' });
    finishInitialization();
    session.ready = true; syncParentIdle(session); publishDelegations(); dispatchWorktreeHandoff(tabId);
  }

  return true;
}

async function executeMessage(tabId: string, session: SessionInstance, input: AgentBackendRequest, queueMessageId?: string, onSubmitted?: () => void, wakeMs?: number | null): Promise<boolean> {

  const tag = `[agent:${formatTabLogId(tabId)}]`;
  log.info('agent', `${tag} send msgId=${input.inputMessage?.msgId ?? '-'} promptLen=${input.inputMessage?.content.length ?? 0}${input.configEdit ? ` configEdit=${input.configEdit.key}` : ''}`);

  idleTracker.touch(tabId);

  session.activeExecutions += 1;
  publishWorkerExecution(session);
  session.state = 'streaming';
  send(IPC.AGENT_STATUS, tabId, { state: 'streaming' });

  const caps = session.capabilities;
  const model = caps?.currentModel ?? (caps?.models.length === 1 ? caps.models[0].value : undefined);
  const turn = input.inputMessage && beginTurn(sessionMetrics(session), { model, effort: caps?.currentEffort, wakeMs });
  const wakeTurn = agentWakeDiagnostics.begin(session, input.inputMessage);
  let failed = false;
  let aborted = false;
  const executionPermissions = new Map<string, (result: PermissionResult) => void>();
  const canUseTool = async (toolUseId: string, toolName: string, input: Record<string, unknown>, constraints?: PermissionPromptConstraints) => {
    agentWakeDiagnostics.milestone(wakeTurn, 'permission-requested');
    send(IPC.AGENT_PERMISSION_REQUEST, tabId, { toolUseId, toolName, input, constraints });
    const endWait = turn ? turn.permission() : undefined;
    return new Promise<PermissionResult>((resolve) => {
      const settle = (result: PermissionResult) => {
        agentWakeDiagnostics.milestone(wakeTurn, result.behavior === 'allow' ? 'permission-allowed' : 'permission-denied');
        endWait?.();
        resolve(result);
      };
      session.pendingPermissions.set(toolUseId, settle);
      executionPermissions.set(toolUseId, settle);
    });
  };

  try {
    for await (const event of session.backend.query(input, session.cwd, {
      canUseTool,
      observeContent: event => {
        turn && turn.event(event);
        agentWakeDiagnostics.observe(wakeTurn, event);
      },
      onExecution: executionId => {
        wakeTurn.executionId = executionId;
        if (input.invocation) skillInvocations.attach(session, input.invocation, input.inputMessage!.msgId, executionId);
      },
      validateSkillInvocation: request => sessions.get(tabId) === session ? skillInvocations.validate(session, request) : Promise.resolve({ ok: false, code: SKILL_COMMAND_ERROR.CHANGED, error: 'Agent View was replaced' }),
      clientMsgId: queueMessageId,
      onSubmitted: () => {
        onSubmitted?.();
        agentWakeDiagnostics.submitted(wakeTurn);
      },
    })) {
      if (turn) turn.event(event);
      agentWakeDiagnostics.observe(wakeTurn, event);
      // A per-execution `status` event is execution-lifecycle plumbing (it closes THIS
      // execution's generator), NOT a session-level signal. The renderer's streaming
      // flag is a SESSION fact owned here via `activeExecutions` — so we must not let
      // one execution's idle flip the whole tab to idle. Concretely: cancelling a
      // QUEUED send makes agent-server emit a bare `idle` on that send's executionId
      // (to release its generator); forwarding it verbatim used to clear the
      // spinner while a foreground execution was still streaming. So intercept status:
      // forward its cost/usage metrics (idempotent, must not be lost — a real
      // execution's terminal idle carries them) but strip `state`, and emit the
      // session-level idle exclusively from `finally` (post-decrement → race-free
      // vs. multiple idles arriving together).
      if (event.type === 'status') {
        aborted ||= event.executionAborted === true;
        if (event.preDispatchFailure) {
          if (sessions.get(tabId) === session && (!event.executionAborted || input.inputMessage?.source.kind === AGENT_INPUT_SOURCE.AGENT)) {
            if (input.inputMessage?.source.kind === AGENT_INPUT_SOURCE.AGENT_VIEW) mirrorInput(tabId, input.inputMessage, true);
            send(IPC.AGENT_MESSAGE, tabId, { type: 'error', content: event.preDispatchFailure });
          }
          throw new PreDispatchFailure(event.preDispatchFailure);
        }
        const turnState = (event.payload as { state?: string }).state;
        if (turnState === 'idle' || turnState === 'done') {
          // Terminal per-execution idle: relay its metrics but STRIP `state`, so a
          // cancelled queued execution's idle can't flip the whole tab to idle — the
          // session-level idle is emitted from `finally` (activeExecutions → 0).
          const { state: _terminal, ...metrics } = event.payload;
          send(IPC.AGENT_STATUS, tabId, metrics);
        } else {
          // Streaming (non-terminal): forward as-is. Providers piggyback mid-execution
          // usage on `state:'streaming'` events (copilot: rateLimits / contextUsage
          // / token counts) — dropping it blanks the status-bar quota. Re-flagging
          // streaming is idempotent in the renderer.
          send(IPC.AGENT_STATUS, tabId, event.payload);
        }
        continue;
      }
      dispatchEvent(tabId, event);
    }
  } catch (err: any) {
    failed = true;
    if (err instanceof PreDispatchFailure) throw err;
    log.error('agent', `${tag} query error: ${err.message}`);
    send(IPC.AGENT_MESSAGE, tabId, { type: 'error', content: err.message });
  } finally {
    // Only the LAST in-flight execution flips the session back to idle — earlier
    // executions finishing while later queued executions still drain must keep it
    // streaming (see activeExecutions doc on SessionInstance). This is the ONLY place
    // a foreground idle reaches the renderer, so a cancelled queued execution (which
    // leaves other executions running) never emits it.
    session.activeExecutions = Math.max(0, session.activeExecutions - 1);
    publishWorkerExecution(session);
    const settledPermissionIds: string[] = [];
    for (const [id, resolve] of executionPermissions) {
      if (session.pendingPermissions.get(id) !== resolve) continue;
      session.pendingPermissions.delete(id);
      resolve({ behavior: 'deny', message: 'Execution ended' });
      settledPermissionIds.push(id);
    }
    const currentSession = sessions.get(tabId) === session;
    agentWakeDiagnostics.end(wakeTurn, aborted ? 'aborted' : failed ? 'failed' : 'drained');
    if (turn) turn.finish(session.stopping || !currentSession ? 'aborted' : failed || session.connectionDead ? 'error' : undefined);
    if (currentSession && settledPermissionIds.length) {
      send(IPC.AGENT_STATUS, tabId, { settledPermissionIds } satisfies AgentPermissionSettlement);
    }
    const sessionIdle = session.activeExecutions === 0;
    // Execution-end trace (debug). Shows whether a execution's generator actually ended
    // (vs. wedged mid-execution after a stall, leaving activeExecutions > 0 forever) and
    // whether this was the transition that released the renderer spinner.
    log.debug('agent', `${tag} execution end activeExecutions=${session.activeExecutions} sessionIdle=${sessionIdle}`);
    if (currentSession && sessionIdle && !session.stopping) {
      cancelTabAuthorizations(tabId);
      session.state = 'idle';
      dispatchWorktreeHandoff(tabId);
      send(IPC.AGENT_STATUS, tabId, { state: 'idle' });
      agentWakeDiagnostics.idle(session);
      // Tab is idle → arm idle-teardown (no-op if disabled / already busy again).
      idleTracker.arm(tabId);
    }
  }

  return true;
}

/**
 * Post-login re-init (Gap C): after a successful device-login, drop the provider's
 * stale (pre-login) ACP connection so the capabilities probe respawns and re-reads
 * the credentials the login wrote to the config-home, then push the fresh caps.
 * WITHOUT this the running `--acp` process — spawned at caps time, unauthenticated —
 * keeps serving stale credentials and the first post-login execution errors.
 *
 * The FRESH caps drive the pane: the renderer already cleared it optimistically
 * (finishLogin on ok), so an authed result leaves it cleared; a still-unauth result
 * re-asserts AGENT_AUTH_REQUIRED (login genuinely didn't stick). Fail-loud on error.
 */
async function reinitAfterLogin(tabId: string): Promise<void> {
  const session = sessions.get(tabId);
  if (!session?.backend.getCapabilities) return;
  const tag = `[agent:${formatTabLogId(tabId)}]`;
  const provider = session.provider;
  skillInvocations.close(session);
  const finish = beginLifecycle(sessionMetrics(session), 'reconnect');
  session.backend.reconnect?.();
  try {
    const caps = await session.backend.getCapabilities(session.cwd);
    if (sessions.get(tabId) !== session) return;
    const authenticated = applyPostAuthResult(tabId, session, caps);
    session.retryPostLogin = false;
    finish(authenticated ? null : 'auth');
    if (!authenticated) {
      // Fail-loud: a "successful" login whose re-init still reports unauth is an
      // anomaly (login didn't stick) — re-show the pane, but leave a trace.
      log.warn('agent', `${tag} post-login re-init: STILL authRequired for ${provider} — re-showing the auth pane (login did not stick)`);
    }
    send(IPC.AGENT_INIT_STATUS, tabId, { state: 'ready' });
  } catch (err: any) {
    if (sessions.get(tabId) !== session) return;
    const reason = err?.message ?? String(err);
    finish('initialization');
    log.error('agent', `${tag} post-login re-init failed: ${reason}`);
    session.retryPostLogin = true;
    setInitializationFailure(session, reason);
    publishDelegations();
    send(IPC.AGENT_INIT_STATUS, tabId, { state: 'failed', reason, recovery: recoveryFromError(err) });
  }
}

function applyPostAuthResult(
  tabId: string,
  session: SessionInstance,
  caps: ProviderCapabilities,
): boolean {
  const current = sessions.get(tabId);
  if (current !== session) return false;
  current.ready = !caps.authRequired;
  current.execDown = false;
  current.capabilities = caps;
  setInitializationFailure(current, caps.authRequired ? CHILD_AUTH_REQUIRED : undefined);
  if (current.ready) current.backend.refreshAccountQuota?.();
  publishDelegations(); dispatchWorktreeHandoff(tabId);
  send(IPC.AGENT_CAPABILITIES, tabId, caps);
  if (caps.authRequired) send(IPC.AGENT_AUTH_REQUIRED, tabId, providerLabel(session.provider));
  return !caps.authRequired;
}

function dispatchEvent(tabId: string, event: AgentEvent) {
  switch (event.type) {
    case 'message':
      send(IPC.AGENT_MESSAGE, tabId, event.payload);
      break;
    case 'stream':
      send(IPC.AGENT_STREAM, tabId, event.payload);
      break;
    case 'status':
      send(IPC.AGENT_STATUS, tabId, event.payload);
      break;
    case SHELF_MCP.STATUS:
      send(IPC.AGENT_SHELF_MCP_STATUS, tabId, event.status);
      break;
    case 'plan':
      send(IPC.AGENT_PLAN, tabId, { content: event.content });
      break;
    case 'capabilities':
      if (sessions.get(tabId)) sessions.get(tabId)!.capabilities = event.caps;
      // Mid-execution capabilities update (model/effort/permission changed during a
      // execution). Same IPC channel as the initial capabilities so the renderer's
      // onCapabilities → setCapabilities path updates the status bar.
      send(IPC.AGENT_CAPABILITIES, tabId, event.caps);
      {
        const current = sessions.get(tabId);
        if (current && !current.stopping) current.ready = !event.caps.authRequired;
        syncParentIdle(current);
        publishDelegations();
      }
      break;
    case 'picker_request':
      send(IPC.AGENT_PICKER_REQUEST, tabId, {
        id: event.id,
        prompts: event.prompts,
      });
      break;
    case 'auth_required':
      { const current = sessions.get(tabId); if (current) setInitializationFailure(current, CHILD_AUTH_REQUIRED); publishDelegations(); }
      send(IPC.AGENT_AUTH_REQUIRED, tabId, event.provider);
      break;
    case CC.RECONCILED:
      send(IPC.AGENT_CONFIG_CONTROL, tabId, event.update);
      break;
    case 'auth_login_prompt':
      // The provider runs locally or remotely, but the user chooses whether to
      // copy the URL or hand it to the LOCAL default app. Preserve the owning
      // project/tab instead of attributing it to whichever project is active.
      if (!event.manualAttemptId) mediateAgentLoginUrl({
        projectId: sessions.get(tabId)?.projectId,
        tabId,
        provider: event.provider,
        url: event.prefilledUri,
      }, {
        request: requestExternalUrlIntent,
        reportFailure: (message) => {
          log.error('agent', `[agent:${formatTabLogId(tabId)}] login URL mediation failed: ${message}`);
        },
      });
      send(IPC.AGENT_LOGIN_PROMPT, tabId, {
        provider: event.provider,
        verificationUri: event.verificationUri,
        userCode: event.userCode,
        prefilledUri: event.prefilledUri,
        ...(event.manualAttemptId ? { manualAttemptId: event.manualAttemptId } : {}),
      });
      break;
    case 'auth_login_done':
      if (event.ok && sessions.get(tabId)?.provider === ANTIGRAVITY_PROVIDER) {
        send(IPC.AGENT_INIT_STATUS, tabId, { state: 'starting' });
      }
      send(IPC.AGENT_LOGIN_DONE, tabId, {
        provider: event.provider,
        ok: event.ok,
        cancelled: event.cancelled,
        error: event.error,
      });
      // Post-login re-init (Gap C): on success, drop the stale ACP connection and
      // re-fetch capabilities so the next execution is authenticated. The renderer already
      // cleared the pane optimistically (finishLogin); fresh caps confirm or re-assert.
      if (event.ok) void reinitAfterLogin(tabId);
      break;
    case 'error':
      send(IPC.AGENT_MESSAGE, tabId, { type: 'error', content: event.error });
      break;
    case 'permission_request':
      // Handled via canUseTool callback in executeMessage — never reaches the
      // dispatcher event queue. Exhaustiveness only.
      break;
  }
}

async function stopSession(tabId: string, showFeedback = true): Promise<boolean> {
  const session = sessions.get(tabId);
  if (!session) return false;
  if (session.stopping) return session.stopping;
  session.idleCheck = undefined;
  session.stopping = Promise.resolve().then(async () => {
    try {
      cancelTabAuthorizations(tabId);
      await session.backend.stop();
      if (sessions.get(tabId) !== session) return false;
      if (showFeedback) send(IPC.AGENT_MESSAGE, tabId, { type: 'system', content: 'Stopped by user' });
      return true;
    } finally {
      session.stopping = undefined;
      if (sessions.get(tabId) === session && session.ready && session.activeExecutions === 0) {
        session.state = 'idle';
        dispatchWorktreeHandoff(tabId);
        send(IPC.AGENT_STATUS, tabId, { state: 'idle' });
        agentWakeDiagnostics.idle(session);
        idleTracker.arm(tabId);
      }
    }
  });
  syncParentIdle(session);
  return session.stopping;
}

function destroySession(tabId: string, retry = false): boolean {
  const session = sessions.get(tabId);
  if (!session) return false;
  if (!retry && !session.disconnecting && !delegations.prepareClose([tabId])) throw new Error(D.ERROR.DISCARD);
  if (!retry) consultations.closeTab(tabId);
  cancelDelegationPickers([tabId]);
  cancelTabAuthorizations(tabId);
  session.shellRun?.abort();
  idleTracker.forget(tabId);
  session.backend.dispose();
  messageSender.close(tabId);
  skillInvocations.close(session);
  sessions.delete(tabId);
  syncParentIdle(session);
  publishDelegations();
  forgetExecMemoryScope(tabId);
  return true;
}

/** Main-owned project teardown used by durable project removal orchestration. */
export async function destroyProjectAgentSessions(projectId: string, connection: Connection): Promise<number> {
  const tabIds = [...sessions.values()]
    .filter((session) => session.projectId === projectId)
    .map((session) => session.tabId);
  try {
    await consultations.removeSaved(projectId, undefined, snapshot => clearConsultationContext(snapshot, connection));
  } finally {
    consultations.closeProject(projectId);
    await Promise.all(tabIds.map((tabId) => destroySession(tabId)));
  }
  return tabIds.length;
}

function resolvePermission(tabId: string, toolUseId: string, allow: boolean, scope?: 'once' | 'session'): boolean {
  const session = sessions.get(tabId);
  if (!session) return false;
  const resolve = session.pendingPermissions.get(toolUseId);
  if (!resolve) return false;
  session.pendingPermissions.delete(toolUseId);
  resolve(allow ? { behavior: 'allow', scope } : { behavior: 'deny', message: 'Denied by user' });
  return true;
}

function mirrorInput(tabId: string, message: AgentInputMessage, fromQueue = false): void {
  send(IPC.AGENT_MESSAGE, tabId, {
    type: 'user',
    msgId: message.msgId,
    content: message.content,
    inputMessage: message,
    fromQueue,
  });
}

async function submitShellCommand(tabId: string, message: AgentInputMessage, command: string): Promise<SubmissionResult> {
  if (!command || command.length > 4096 || command.includes('\0') || message.attachments.length > 0) {
    return submissionFailed(E.INVALID, 'Shell commands require 1–4096 characters and no attachments');
  }
  const session = sessions.get(tabId);
  if (!session?.ready || session.disconnecting || session.connectionDead || session.stopping) {
    return submissionFailed(E.TARGET_MISSING, 'Target Agent View is not available');
  }
  if (session.shellRun) return submissionFailed(E.NOT_SENT, 'Wait for the shell command to finish');
  const abort = new AbortController();
  session.shellRun = abort;
  syncParentIdle(session);
  mirrorInput(tabId, message);
  const msgId = `shell-${message.msgId}`;
  const fold = { type: 'fold_code', msgId, label: 'Shell command', details: command };
  send(IPC.AGENT_MESSAGE, tabId, { ...fold, execution: { state: EXECUTION_STATE.RUNNING } });
  let result: AgentShellResult;
  try {
    const runtime = createConnector(session.connection);
    result = await runAgentShell(runtime, command, session.cwd, resolveProjectEnv(session.projectId),
      session.connection.type === 'local' && process.platform === 'win32', abort.signal);
  } catch (error) {
    result = { command, exitCode: null, output: '', error: error instanceof Error ? error.message : String(error) };
  } finally {
    session.shellRun = undefined;
  }
  if (sessions.get(tabId) === session) {
    session.shellResults = [...session.shellResults ?? [], result].slice(-MAX_SHELL_RESULTS);
    send(IPC.AGENT_MESSAGE, tabId, {
      ...fold,
      ...(result.exitCode === 0 ? { subtitle: 'Exit code 0' } : {}),
      execution: {
        state: result.exitCode === 0 ? EXECUTION_STATE.SUCCEEDED : EXECUTION_STATE.FAILED,
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      },
      body: { content: result.output },
      errorMessage: result.error,
    });
    syncParentIdle(session);
  }
  return { ok: true };
}

export function disposeAllAgents(): void {
  consultations.dispose();
  const tabIds = [...sessions.keys()];
  cancelDelegationPickers(tabIds);
  delegations.prepareClose(tabIds, true);
  for (const session of sessions.values()) {
    session.backend.dispose();
    messageSender.close(session.tabId);
    skillInvocations.close(session);
    forgetExecMemoryScope(session.tabId);
  }
  sessions.clear();
}
