import { Notification, type WebContents } from 'electron';
import { IPC } from '@shared/ipc-channels';
import type { LocalWindowsTerminalShell } from '@shared/terminal-shell';
import {
  PTY_INIT_PRESENTATION_PHASE,
  type Connection,
  type PtyDimensions,
  type PtyInitPresentationPhase,
} from '@shared/types';
import type { Shell } from './connector/types';
import type { ConnectorRuntime } from './connector/runtime';
import { createConnector } from './connector';
import { log } from '@shared/logger';
import { maybeScheduleCleanup } from './file-transfer';
import { TargetFactsResolver, type TargetFactsResult } from './connector/target-facts';
import { classifyTerminalShell, selectTerminalRunner, RUNNER_KIND, type TerminalRunnerSelection } from './terminal-runner/selector';
import { prepareRunnerLaunch, type PreparedRunnerLaunch } from './terminal-runner/runners';
import { TerminalInitSession, TERMINAL_SESSION_PHASE, TERMINAL_STARTUP_LOG_TAG } from './terminal-init-session';
import { createTerminalInitTokens } from '@shared/terminal-init-osc';
import { getAppInstanceId } from './app-instance-id';
import { randomBytes } from 'crypto';
import { PtyReplayBuffer } from './pty-replay-buffer';
import { assertRemoteExecutable, resolveLocalWindowsShell, TerminalExecutableMissing } from './connector/terminal-executable';
import { executableLogLabel } from './connector/executable-log-label';
import { resolveTerminalShellTarget } from './connector/terminal-shell-target';
import { TerminalLiveState, type TerminalOscRejection } from './terminal-live-state';
import {
  PTY_DATA_SOURCE, PTY_SHELL_STATE_SOURCE, SHELL_COMMAND, TERMINAL_COMMAND_LIMIT,
  type PtyShellStatePayload, type TerminalBoundary,
} from '@shared/terminal-shell-integration';
import path from 'node:path';
import { isRecallableCommand, type TerminalRecallInput } from '@shared/terminal-recall';

interface TerminalShellOptions {
  readonly projectShell?: string;
  readonly localWindowsShell?: LocalWindowsTerminalShell;
  readonly prepareRequiredEnv?: () => Promise<Record<string, string>>;
}

export interface PtyObserver {
  /** A validated external URL frame with its immutable PTY source identity. */
  onExternalUrl?(projectId: string, tabId: string, url: string): void;
  /** A bounded protocol error that never includes the frame payload. */
  onProtocolAnomaly?(projectId: string, tabId: string, anomaly: string): void;
}

let observer: PtyObserver = {};

export function setPtyObserver(o: PtyObserver): void {
  observer = o;
}

const shells = new Map<string, Shell>();
const initSessions = new Map<string, TerminalInitSession>();
const pendingSpawns = new Map<string, AbortController>();
const ptySizes = new Map<string, { size?: PtyDimensions }>();
const targetFactsResolver = new TargetFactsResolver();
const projectTabs = new Map<string, Set<string>>();
const tabProjects = new Map<string, string>();
const exitWaiters = new Map<string, Set<() => void>>();

type PtyWindow = {
  isDestroyed: () => boolean;
  isFocused: () => boolean;
  webContents: Pick<WebContents, 'send'>;
};

interface PtyPresentation {
  projectId: string;
  window: PtyWindow | null;
  replay: PtyReplayBuffer;
  phase: PtyInitPresentationPhase;
  shellIntegration?: Pick<PtyShellStatePayload, 'aid' | 'state'>;
  launch?: { cwd: string; connection: Connection; runtime: ConnectorRuntime };
  commandCwds: Map<number, string | undefined>;
  pendingInput?: boolean;
  emptyPromptId?: number;
  commandUserInput?: boolean;
  exitCode?: number;
  disposed?: boolean;
}

const presentations = new Map<string, PtyPresentation>();

/** Pause delivery before the old renderer unmounts its terminal. */
export function suspendPtyPresentation(projectId: string, tabId: string): boolean {
  const presentation = presentations.get(tabId);
  if (!presentation || presentation.projectId !== projectId) return false;
  presentation.window = null;
  return true;
}

export function isPtyPresentedTo(tabId: string, contents: Pick<WebContents, 'send'>): boolean {
  const presentation = presentations.get(tabId);
  return !presentation || presentation.window?.webContents === contents;
}

export function terminalPreviewContext(
  contents: Pick<WebContents, 'send'>, projectId: string, tabId: string, commandId?: number,
) {
  const presentation = presentations.get(tabId);
  if (!presentation?.launch || presentation.disposed || presentation.projectId !== projectId
    || presentation.window?.webContents !== contents || !presentation.launch.runtime.isCurrentGeneration()) {
    throw new Error('Terminal presentation is unavailable');
  }
  if (commandId !== undefined && !presentation.commandCwds.has(commandId)) throw new Error('Terminal command is unavailable');
  const cwd = commandId === undefined ? undefined : presentation.commandCwds.get(commandId);
  return { ...presentation.launch, cwd: cwd ?? presentation.launch.cwd, lease: presentation.launch };
}

/** The receiver must subscribe to PTY events before attaching. */
export function attachPtyPresentation(projectId: string, tabId: string, window: PtyWindow, size: PtyDimensions): boolean {
  const presentation = presentations.get(tabId);
  if (!presentation || presentation.projectId !== projectId || presentation.window || window.isDestroyed()) return false;
  if (presentation.exitCode === undefined) resizePty(tabId, size.cols, size.rows);
  presentation.window = window;
  window.webContents.send(IPC.PTY_INIT_PHASE, { tabId, phase: presentation.phase });
  const data = presentation.replay.snapshot();
  const boundaries = presentation.replay.snapshotBoundaries();
  if (data) window.webContents.send(IPC.PTY_DATA, {
    tabId, data, source: PTY_DATA_SOURCE.replay, ...(boundaries.length ? { boundaries } : {}),
  });
  if (presentation.shellIntegration) {
    window.webContents.send(IPC.PTY_SHELL_STATE, {
      tabId, ...presentation.shellIntegration, source: PTY_SHELL_STATE_SOURCE.snapshot,
    });
  }
  if (presentation.exitCode !== undefined) {
    window.webContents.send(IPC.PTY_EXIT, { tabId, exitCode: presentation.exitCode });
  }
  return true;
}

// ── Idle detection for notifications ──
const IDLE_THRESHOLD_MS = 3000;    // 3s no output → idle
const MIN_ACTIVE_MS = 5000;        // must have been active for 5s+ to notify
interface ActivityState {
  firstDataTime: number;
  lastDataTime: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  userInput: boolean;
}
const activity = new Map<string, ActivityState>();
const mutedTabs = new Set<string>();

function clearActivity(tabId: string) {
  const state = activity.get(tabId);
  if (state?.idleTimer) clearTimeout(state.idleTimer);
  activity.delete(tabId);
}

/** Start tracking before the spawn handler awaits launcher preparation. */
export function trackPtySize(tabId: string, size?: PtyDimensions): () => void {
  const tracked = { size };
  ptySizes.set(tabId, tracked);
  return () => {
    if (ptySizes.get(tabId) === tracked) ptySizes.delete(tabId);
  };
}

export async function spawnPty(
  projectId: string,
  tabId: string,
  cwd: string,
  connection: Connection,
  win: PtyWindow,
  initScript?: string,
  tabCmd?: string,
  env?: Record<string, string>,
  requiredEnv?: Record<string, string>,
  shellOptions: TerminalShellOptions = {},
): Promise<void> {
  const started = Date.now();
  const trackedSize = ptySizes.get(tabId);
  const trace = (message: string) => log.info(
    TERMINAL_STARTUP_LOG_TAG, `project=${projectId} tab=${tabId} elapsedMs=${Date.now() - started} ${message}`,
  );
  let receivedVisibleData = false;
  const controller = new AbortController();
  pendingSpawns.get(tabId)?.abort();
  pendingSpawns.set(tabId, controller);
  tabProjects.set(tabId, projectId);
  let tabs = projectTabs.get(projectId);
  if (!tabs) {
    tabs = new Set();
    projectTabs.set(projectId, tabs);
  }
  tabs.add(tabId);

  const presentation: PtyPresentation = {
    projectId, window: win, replay: new PtyReplayBuffer(), phase: PTY_INIT_PRESENTATION_PHASE.initializing,
    commandCwds: new Map(),
  };
  presentations.set(tabId, presentation);

  const send = (channel: string, payload: object) => {
    const target = presentation.window;
    if (target && !target.isDestroyed()) target.webContents.send(channel, payload);
  };
  const sendExit = (exitCode: number) => {
    if (presentations.get(tabId) !== presentation) return;
    presentation.exitCode = exitCode;
    if (!presentation.window) return;
    send(IPC.PTY_EXIT, { tabId, exitCode });
    if (presentation.disposed) presentations.delete(tabId);
  };
  const sendPresentationPhase = (phase: PtyInitPresentationPhase) => {
    presentation.phase = phase;
    send(IPC.PTY_INIT_PHASE, { tabId, phase });
  };
  sendPresentationPhase(PTY_INIT_PRESENTATION_PHASE.initializing);

  const forwardVisibleData = (data: string, interactive = false, boundaries: readonly TerminalBoundary[] = []) => {
    if (!data) return;
    if (!receivedVisibleData) {
      receivedVisibleData = true;
      trace(`first-visible-data bytes=${Buffer.byteLength(data, 'utf8')} windowAlive=${!win.isDestroyed()}`);
    }

    for (const boundary of boundaries) {
      if (boundary.kind === SHELL_COMMAND.input) {
        const history = presentation.commandCwds;
        history.set(boundary.id, boundary.cwd);
        if (history.size > TERMINAL_COMMAND_LIMIT) {
          const oldest = history.keys().next().value;
          if (oldest !== undefined) history.delete(oldest);
        }
      } else if (boundary.kind === SHELL_COMMAND.start) {
        presentation.commandUserInput = presentation.pendingInput;
        presentation.pendingInput = false;
        clearActivity(tabId);
      } else {
        if (boundary.durationMs !== undefined && boundary.durationMs >= MIN_ACTIVE_MS
          && boundary.exitCode !== undefined && presentation.commandUserInput) {
          const target = presentation.window;
          if (!mutedTabs.has(tabId) && target && !target.isDestroyed() && !target.isFocused()) {
            new Notification({
              title: 'Shelf Terminal',
              body: boundary.exitCode === 0 ? 'Command completed successfully' : `Command failed (exit ${boundary.exitCode})`,
            }).show();
          }
        }
        presentation.commandUserInput = false;
        presentation.pendingInput = false;
      }
    }
    presentation.replay.append(data, boundaries);
    send(IPC.PTY_DATA, { tabId, data, source: PTY_DATA_SOURCE.live, ...(boundaries.length ? { boundaries } : {}) });
    if (!interactive || presentation.shellIntegration?.state.timing === 'command-start') return;

    const now = Date.now();
    let state = activity.get(tabId);
    if (!state) {
      state = { firstDataTime: now, lastDataTime: now, idleTimer: null, userInput: false };
      activity.set(tabId, state);
    }
    state.lastDataTime = now;

    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      const duration = state!.lastDataTime - state!.firstDataTime;
      const target = presentation.window;
      if (duration >= MIN_ACTIVE_MS && state!.userInput && !mutedTabs.has(tabId) && target && !target.isDestroyed() && !target.isFocused()) {
        new Notification({
          title: 'Shelf Terminal',
          body: 'Command finished',
        }).show();
      }
      state!.firstDataTime = Date.now();
      state!.idleTimer = null;
      state!.userInput = false;
    }, IDLE_THRESHOLD_MS);
  };

  const localWindows = connection.type === 'local' && process.platform === 'win32';
  const override = shellOptions.projectShell?.trim() ? shellOptions.projectShell : undefined;
  const source = override ? 'project-override' : localWindows ? 'local-windows-setting' : 'target-default';
  const diagnostic = { projectId, tabId, connectorType: connection.type, source };
  let selectedShell = override || 'target default';
  const correction = override
    ? 'Check Terminal Shell in Project Edit and the executable on the target.'
    : localWindows
      ? 'Check Local Windows Default Terminal in Settings → General and the executables on PATH.'
      : 'Check the project connection, the target default shell or Terminal Shell in Project Edit.';
  const showStartupFailure = (reason: string, hint = correction) => {
    const label = selectedShell.replace(/[\p{Cc}\p{Cf}]/gu, '?').slice(0, 512);
    forwardVisibleData(`\r\n[Terminal startup failed: ${reason}]\r\nShell: ${label}\r\n${hint}\r\n`);
  };
  const reportLaunchFailure = (error: unknown, reason: string) => {
    if (error instanceof TerminalExecutableMissing) {
      selectedShell = error.executable;
      reason = 'target executable is missing or is not executable';
    }
    log.error('pty', `startup failed: tabId=${tabId} ${reason}`);
    sendPresentationPhase(PTY_INIT_PRESENTATION_PHASE.failed);
    showStartupFailure(reason, reason.startsWith('Terminal transport')
      ? `Check the project connection. ${correction}`
      : correction);
    clearActivity(tabId);
  };

  let activeShell: Shell | undefined;
  let failureReason = 'Terminal transport could not start';
  try {
    const runtime = createConnector(connection);
    let resolution: TerminalRunnerSelection | Extract<TargetFactsResult, { ok: false }>;
    if (localWindows || override) {
      selectedShell = override ?? resolveLocalWindowsShell(undefined, shellOptions.localWindowsShell);
      const targetPath = localWindows ? path.win32 : path.posix;
      if (/[\p{Cc}]/u.test(selectedShell)
        || (!targetPath.isAbsolute(selectedShell) && (targetPath.basename(selectedShell) !== selectedShell || selectedShell.startsWith('-')))) {
        failureReason = 'choose a bare executable name or an absolute path on the target';
        throw new Error(failureReason);
      }
      resolution = classifyTerminalShell(selectedShell, localWindows);
      if (connection.type !== 'local') {
        await assertRemoteExecutable(runtime, cwd, selectedShell, env);
      }
    } else {
      trace('target-facts:start');
      const targetFacts = await targetFactsResolver.resolve(runtime, controller.signal, cwd);
      trace(`target-facts:complete ok=${targetFacts.ok}`);
      if (targetFacts.ok) {
        selectedShell = targetFacts.facts.defaultShell;
        resolution = classifyTerminalShell(selectedShell, targetFacts.facts.targetOS === 'windows');
        if (connection.type !== 'local' && targetFacts.facts.targetOS === 'unix') {
          await assertRemoteExecutable(runtime, cwd, selectedShell, env);
        }
      } else {
        resolution = targetFacts;
        const attempts = targetFacts.attempts.map(attempt => `${attempt.candidate}:${attempt.category}`).join(',');
        log.error('terminal-runtime',
          `target facts unavailable project=${projectId} tab=${tabId} generation=${runtime.generation.id} reason=${targetFacts.reason} fallback=compatibility attempts=${attempts}`);
      }
    }
    if (controller.signal.aborted) { trace('cancelled'); return; }
    if (shellOptions.prepareRequiredEnv) requiredEnv = await shellOptions.prepareRequiredEnv();
    if (controller.signal.aborted) { trace('cancelled'); return; }
    const chosenRunner = 'ok' in resolution
      ? selectTerminalRunner(resolution, runtime.createCompatibilityLaunchPlan(cwd, env, requiredEnv))
      : resolution;
    if ('compatibilityPlan' in chosenRunner && connection.type === 'local') selectedShell = chosenRunner.compatibilityPlan.executable;
    trace(`runner-prepare:start runner=${chosenRunner.kind}`);
    const nonce = randomBytes(18).toString('base64url');
    const shellIntegrationId = randomBytes(12).toString('hex');
    const shellTarget = chosenRunner.kind === RUNNER_KIND.native ? undefined : await resolveTerminalShellTarget(
      runtime, connection.type === 'local', localWindows || chosenRunner.kind === RUNNER_KIND.powerShell,
    );
    if (controller.signal.aborted) { trace('cancelled'); return; }
    const runnerContext = {
      runtime,
      selection: chosenRunner,
      cwd,
      appId: getAppInstanceId(),
      projectId,
      nonce,
      tokens: createTerminalInitTokens(nonce),
      initScript,
      env,
      requiredEnv,
      terminalHost: shellTarget?.hostname,
      shellIntegrationId,
    };
    failureReason = 'shell initialization could not be prepared';
    const prepared = await prepareRunnerLaunch(runnerContext);
    if (controller.signal.aborted) { trace('cancelled'); return; }

    trace(`runner-prepare:complete mode=${prepared.mode} isolation=${prepared.historyIsolation}`);

    const launchDiagnostic = {
      ...diagnostic,
      executable: executableLogLabel('interpreter' in chosenRunner ? chosenRunner.interpreter : prepared.plan.executable),
      runner: chosenRunner.kind,
    };
    const fallback = 'ok' in resolution ? resolution.reason
      : prepared.historyIsolation === 'unconfirmed' ? 'isolation-setup-failed' : undefined;
    log.info('terminal-runtime', 'terminal-launch-resolved', {
      ...launchDiagnostic, mode: prepared.mode, fallback,
    });

    let retriedWithoutIsolation = false;
    let promptConfirmed = false;
    const oscRejections = new Set<TerminalOscRejection>();

    let attempt = 0;
    let commandSequence = 0;
    const attachShell = (launch: PreparedRunnerLaunch) => {
      const attemptId = ++attempt;
      const sessionTrace = (message: string) => trace(`attempt=${attemptId} ${message}`);
      sessionTrace(`pty-spawn:start mode=${launch.mode}`);
      const shell = runtime.spawnTerminalPlan(launch.plan);
      sessionTrace('pty-spawn:complete');
      const size = trackedSize?.size;
      if (size) {
        try {
          shell.resize(size.cols, size.rows);
        } catch (error) {
          shell.kill();
          throw error;
        }
      }
      activeShell = shell;
      presentation.launch = { cwd, connection, runtime };
      shells.set(tabId, shell);
      const shellState = launch.mode === 'explicit' ? new TerminalLiveState(
        shellTarget, shellIntegrationId, chosenRunner.kind !== RUNNER_KIND.powerShell, state => {
          if (!promptConfirmed && state.phase === 'prompt') {
            promptConfirmed = true;
            log.info('terminal-runtime', 'osc-133-prompt-confirmed', launchDiagnostic);
          }
          presentation.shellIntegration = { aid: shellIntegrationId, state };
          send(IPC.PTY_SHELL_STATE, { tabId, ...presentation.shellIntegration, source: PTY_SHELL_STATE_SOURCE.live });
        }, undefined, () => ++commandSequence, reason => {
          if (oscRejections.has(reason)) return;
          oscRejections.add(reason);
          log.debug('terminal-runtime', 'terminal-osc-rejected', {
            ...launchDiagnostic, osc: reason === 'aid-mismatch' ? '133' : '7', reason,
          });
        },
      ) : undefined;
      presentation.shellIntegration = shellState && { aid: shellIntegrationId, state: shellState.snapshot() };
      if (presentation.shellIntegration) {
        send(IPC.PTY_SHELL_STATE, { tabId, ...presentation.shellIntegration, source: PTY_SHELL_STATE_SOURCE.snapshot });
      }
      const session = new TerminalInitSession({
        shell,
        nonce,
        mode: launch.mode,
        directiveMode: launch.directiveMode,
        initScript,
        tabCmd,
        commandTerminator: localWindows ? '\r' : '\n',
        onDiagnostic: sessionTrace,
        onVisibleData: (data, interactive) => {
          const boundaries = interactive ? shellState?.accept(data, PTY_DATA_SOURCE.live) : undefined;
          const promptId = shellState?.recallPromptId();
          if (promptId === undefined) presentation.emptyPromptId = undefined;
          else if (boundaries?.some(boundary => boundary.kind === SHELL_COMMAND.input && boundary.id === promptId)) {
            presentation.emptyPromptId = promptId;
          }
          forwardVisibleData(data, interactive, boundaries);
        },
        onExternalUrl: (url) => observer.onExternalUrl?.(projectId, tabId, url),
        onProtocolAnomaly: (anomaly) => {
          const normalized = anomaly === 'external-url:invalid-payload' ? 'invalid-payload' : anomaly;
          observer.onProtocolAnomaly?.(projectId, tabId, normalized);
        },
        onIsolationUnconfirmed: () => {
          log.error('terminal-history', 'terminal-isolation-unconfirmed', launchDiagnostic);
        },
        onPhase: (phase) => {
          sessionTrace(`phase=${phase}`);
          if (phase === TERMINAL_SESSION_PHASE.runnerInitializing) {
            sendPresentationPhase(PTY_INIT_PRESENTATION_PHASE.initializing);
          } else if (phase === TERMINAL_SESSION_PHASE.initScript) {
            sendPresentationPhase(PTY_INIT_PRESENTATION_PHASE.initScript);
          } else if (phase === TERMINAL_SESSION_PHASE.ready) {
            sendPresentationPhase(PTY_INIT_PRESENTATION_PHASE.ready);
            send(IPC.PTY_INIT_SENT, { tabId });
          } else if (phase === TERMINAL_SESSION_PHASE.failed) {
            sendPresentationPhase(PTY_INIT_PRESENTATION_PHASE.failed);
          }
        },
        onStartupFailure: (reason) => showStartupFailure(reason, reason.startsWith('project init script')
          ? 'Check Project Edit → Init Script.'
          : correction),
      });
      initSessions.set(tabId, session);

      let receivedRawData = false;
      shell.onData((data) => {
        if (!receivedRawData && data.length > 0) {
          receivedRawData = true;
          sessionTrace(`first-raw-data bytes=${Buffer.byteLength(data, 'utf8')}`);
        }
        if (activeShell !== shell) return;
        try {
          session.handleData(data);
        } catch {
          session.failStartup('shell initialization could not submit automatic input');
          try { shell.kill(); } catch { sessionTrace('cleanup:kill-failed'); }
        }
      });
      shell.onExit((exitCode) => {
        if (activeShell !== shell) return;
        sessionTrace(`exit code=${exitCode} phase=${session.currentPhase()}`);
        const enhancedExitedBeforeReady = launch.historyIsolation === 'attempted'
          && session.currentPhase() === TERMINAL_SESSION_PHASE.runnerInitializing
          && !retriedWithoutIsolation;
        const transportFailed = (connection.type === 'ssh' && exitCode === 255)
          || (connection.type === 'docker' && exitCode === 125);
        if (enhancedExitedBeforeReady && !transportFailed && hasResolvedInterpreter(chosenRunner)) {
          retriedWithoutIsolation = true;
          session.dispose();
          shellState?.end();
          log.warn('terminal-history', 'terminal-launch-retry', {
            ...launchDiagnostic, mode: 'native', fallback: 'runner-exited-before-ready',
          });
          try {
            const cleanPlan = runtime.createInterpreterLaunchPlan(
              cwd, chosenRunner.interpreter, ['-l'], env, requiredEnv, [],
            );
            attachShell({
              plan: cleanPlan,
              mode: 'native',
              directiveMode: 'none',
              historyIsolation: 'unconfirmed',
            });
          } catch (error) {
            reportLaunchFailure(error, 'Terminal transport could not restart the selected shell');
            shells.delete(tabId);
            initSessions.delete(tabId);
            if (ptySizes.get(tabId) === trackedSize) ptySizes.delete(tabId);
            removeProjectTab(tabId);
            resolveExitWaiters(tabId);
            sendExit(exitCode);
          }
          return;
        }

        if (transportFailed && (!receivedRawData || session.currentPhase() === TERMINAL_SESSION_PHASE.runnerInitializing)) {
          session.failStartup(`Terminal transport exited with code ${exitCode}`);
        } else if (session.currentPhase() === TERMINAL_SESSION_PHASE.runnerInitializing
          || session.currentPhase() === TERMINAL_SESSION_PHASE.initScript) {
          session.failStartup(`shell exited during initialization (code ${exitCode})`);
        }
        session.dispose();
        shellState?.end();
        log.info('pty', `exit: tabId=${tabId} exitCode=${exitCode}`);
        clearActivity(tabId);
        shells.delete(tabId);
        initSessions.delete(tabId);
        if (ptySizes.get(tabId) === trackedSize) ptySizes.delete(tabId);
        removeProjectTab(tabId);
        resolveExitWaiters(tabId);
        sendExit(exitCode);
      });
      session.start();
    };

    failureReason = 'Terminal transport could not start';
    attachShell(prepared);
    maybeScheduleCleanup(projectId, connection, cwd);
  } catch (error) {
    if (controller.signal.aborted) { trace('cancelled'); return; }
    if (ptySizes.get(tabId) === trackedSize) ptySizes.delete(tabId);
    const failedShell = activeShell;
    activeShell = undefined;
    initSessions.get(tabId)?.dispose();
    initSessions.delete(tabId);
    shells.delete(tabId);
    try { failedShell?.kill(); } catch { trace('cleanup:kill-failed'); }
    reportLaunchFailure(error, failureReason);
    sendExit(1);
    removeProjectTab(tabId);
    resolveExitWaiters(tabId);
  } finally {
    if (pendingSpawns.get(tabId) === controller) pendingSpawns.delete(tabId);
  }
}

function hasResolvedInterpreter(
  selection: TerminalRunnerSelection,
): selection is Extract<TerminalRunnerSelection, { interpreter: string }> {
  return 'interpreter' in selection
    && (selection.kind === RUNNER_KIND.zsh || selection.kind === RUNNER_KIND.bash);
}

export function setMuted(tabId: string, muted: boolean) {
  if (muted) {
    mutedTabs.add(tabId);
  } else {
    mutedTabs.delete(tabId);
  }
}

export function writePty(tabId: string, data: string) {
  const session = initSessions.get(tabId);
  const state = activity.get(tabId);
  if (session?.currentPhase() === TERMINAL_SESSION_PHASE.ready) {
    if (state) state.userInput = true;
    const presentation = presentations.get(tabId);
    if (presentation && data) presentation.emptyPromptId = undefined;
    if (presentation?.shellIntegration?.state.phase === 'input' && /[\r\n]/.test(data)
      && !data.includes('\x1b[200~')) presentation.pendingInput = true;
  }
  session?.writeUser(data);
}

export function recallPtyCommand(contents: Pick<WebContents, 'send'>, { tabId, promptId, command }: TerminalRecallInput): boolean {
  const presentation = presentations.get(tabId);
  if (presentation?.window?.webContents !== contents || presentation.emptyPromptId !== promptId
    || initSessions.get(tabId)?.currentPhase() !== TERMINAL_SESSION_PHASE.ready
    || typeof command !== 'string' || !isRecallableCommand(command)) return false;
  writePty(tabId, command);
  return true;
}

export function resizePty(tabId: string, cols: number, rows: number) {
  const tracked = ptySizes.get(tabId);
  if (tracked) tracked.size = { cols, rows };
  shells.get(tabId)?.resize(cols, rows);
}

export function killPty(tabId: string) {
  const presentation = presentations.get(tabId);
  if (presentation) presentation.disposed = true;
  if (presentation && (!presentation.window || presentation.exitCode !== undefined || pendingSpawns.has(tabId))) {
    presentations.delete(tabId);
  }
  ptySizes.delete(tabId);
  const pending = pendingSpawns.get(tabId);
  pending?.abort();
  pendingSpawns.delete(tabId);
  initSessions.get(tabId)?.dispose();
  initSessions.delete(tabId);
  const s = shells.get(tabId);
  if (s) {
    s.kill();
    clearActivity(tabId);
    shells.delete(tabId);
  } else if (pending) {
    removeProjectTab(tabId);
    resolveExitWaiters(tabId);
  }
}

export async function teardownProjectPtys(
  projectId: string,
  timeoutMs = 3000,
): Promise<{ confirmed: boolean; unconfirmedTabIds: string[] }> {
  const tabIds = [...(projectTabs.get(projectId) ?? [])];
  for (const [tabId, presentation] of presentations) {
    if (presentation.projectId === projectId && presentation.exitCode !== undefined) presentations.delete(tabId);
  }
  if (tabIds.length === 0) return { confirmed: true, unconfirmedTabIds: [] };

  const pending = new Set(tabIds);
  const waits = tabIds.map((tabId) => new Promise<void>((resolve) => {
    let waiters = exitWaiters.get(tabId);
    if (!waiters) {
      waiters = new Set();
      exitWaiters.set(tabId, waiters);
    }
    waiters.add(() => {
      pending.delete(tabId);
      resolve();
    });
  }));
  for (const tabId of tabIds) killPty(tabId);

  let timeout: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(waits),
    new Promise<void>((resolve) => { timeout = setTimeout(resolve, timeoutMs); }),
  ]);
  if (timeout) clearTimeout(timeout);
  return { confirmed: pending.size === 0, unconfirmedTabIds: [...pending] };
}

export function killAllPtys() {
  presentations.clear();
  ptySizes.clear();
  for (const controller of pendingSpawns.values()) controller.abort();
  pendingSpawns.clear();
  for (const session of initSessions.values()) session.dispose();
  initSessions.clear();
  for (const [tabId, s] of shells) {
    clearActivity(tabId);
    s.kill();
    shells.delete(tabId);
  }
}

function removeProjectTab(tabId: string): void {
  const projectId = tabProjects.get(tabId);
  if (!projectId) return;
  tabProjects.delete(tabId);
  const tabs = projectTabs.get(projectId);
  tabs?.delete(tabId);
  if (tabs?.size === 0) projectTabs.delete(projectId);
}

function resolveExitWaiters(tabId: string): void {
  const waiters = exitWaiters.get(tabId);
  if (!waiters) return;
  exitWaiters.delete(tabId);
  for (const resolve of waiters) resolve();
}
