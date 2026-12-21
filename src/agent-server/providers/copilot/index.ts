import { ownConversationRestore } from '../conversation-restore';
import { CONSULTANT_ROLE, type AgentSessionRole } from '@shared/agent-consultation';
import { consultantPlanMode, decideConsultantPermission } from '../acp/consultant';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import { assertCopilotSkillInput, readCopilotSkillCatalog, snapshotCopilotSkills, loadedCopilotSkills, verifiedCopilotSkillName, resolveCopilotSkillCommand, type CopilotNativeSkill, type CopilotSkillSnapshot } from './skill-invocation';
import { resolveSkillsPluginRoot } from '../shared';
import { normalizeCopilotCommandOutput } from './command-output';
import { SKILL_COMMAND_ERROR as SCE, SkillCommandFailure } from '@shared/skill-invocation';
import { AgentInitializationError, savedPrefRecovery } from '@shared/agent-init-recovery';
// Copilot agent provider over ACP (ServerBackend), peer to createCodexBackend.
// Uses the shared, semantics-free acp/ toolkit for the runtime and OWNS copilot
// specifics (binary launch via `copilot --acp`, device-flow login, config-home).
// ACP is an internal detail; the provider identity is 'copilot'. (This IS the
// copilot backend post-cutover — the pre-ACP native SDK backend was deleted.)

import { randomUUID } from 'node:crypto';
import { inputPromptForDispatch, modelInputPrompt } from '../../input-prompt';
import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { stopProcess } from '../stop-process';
import {
  methods,
  RequestError,
  type Stream,
  type AgentApp,
  type SessionModeState,
  type SessionConfigOption,
  type SessionNotification,
  type StopReason,
  type AvailableCommand,
} from '@agentclientprotocol/sdk/unstable';
import { COPILOT_PROVIDER } from '@shared/agent-providers';
import { unavailableWorktreePrefs, worktreePrefOptions } from '@shared/worktree-agent-prefs';
import type { AgentPrefs } from '@shared/types';
import { PERMISSION_CONTROL_STRATEGIES, type PermissionControlCapabilities } from '@shared/permission-controls';
import { CONFIG_EDIT_KEYS, formatConfigAck, type ConfigEditKey } from '@shared/config-ack';
import { ConfigControlRejectedError } from '@shared/agent-config-control';
import { parseSlashPrefix } from '@shared/slash-prefix';
import { severityFromUtilization, type ServerBackend, type QueryInput, type SendFn, type ProviderCapabilities } from '../types';
import { serverLog } from '../../server-logger';
import { openAcpConnection, spawnAgentStdio, type AcpConnection, type PermissionHandler } from '../acp/connection';
import { createSessionDriver, type AcpSession } from '../acp/client';
import { isCopilotTaskCompleteTitle } from '../acp/translate';
import { FILE_TOOL_LOG_TAG, summarizeAcpFileTool } from '../file-tool-diagnostics';
import { COPILOT_COMPLETION_LOG_TAG, summarizeCompletionIdentity } from './completion-diagnostics';
import { translateBoardPresentation } from './board-presentation';
import { createPermissionBridge } from '../acp/permission';
import { mapSessionCapabilities, currentSelections, configOptionIdForCategory } from '../acp/capabilities';
import { toAcpMcpServers } from '../acp/mcp';
import { getSharedShelfMcp } from '../../shelf-mcp';
import type { ShelfMcpEndpoint } from '@shared/shelf-mcp';
import { SHELF_MCP_SERVER_NAME } from '@shared/mcp';
import { replaceSession } from '../acp/session-replacement';
import { loadProjectedMcpServers, withoutBuiltinShelfMcp } from '../mcp-config';
import {
  resolveCopilotCommand,
  copilotConfigHome,
  copilotEnv,
  isCopilotCancellationNotice,
} from './helpers';
import { refreshCopilotCredit } from './credit';
import { COPILOT_USAGE_LOG_TAG, createCopilotUsageObserver, summarizeCopilotUsage } from './usage-observation';
import { startLogin as startCopilotLogin, prefillLoginUrl, type LoginRunner } from './login';

const COPILOT_STALE_SESSION_NOTICE = 'Previous Copilot session was unavailable; started a new session.';
const COPILOT_CLEAR_NOTICE = 'Copilot context cleared.';
const COPILOT_COMMANDS = {
  CLEAR: 'clear',
  NEW: 'new',
  RESET: 'reset',
} as const;
const COPILOT_CLEAR_COMMAND: AvailableCommand = {
  name: COPILOT_COMMANDS.CLEAR,
  description: 'Clear conversation context',
};
const ACP_RESOURCE_NOT_FOUND_ERROR_CODE = RequestError.resourceNotFound().code;
export const COPILOT_AUTOPILOT_MODE_ID = 'https://agentclientprotocol.com/protocol/session-modes#autopilot';
const COPILOT_AUTOPILOT_COMPLETION_TIMEOUT_MS = 30 * 60_000;
const COPILOT_MODE_CONFIRMATION_TIMEOUT_MS = 5_000;
export const COPILOT_PLAN_LOG_TAG = 'copilot-plan';

type AutopilotCompletionOutcome = 'task_complete' | 'terminated' | 'connection_closed' | 'timeout';

interface AutopilotCompletionGate {
  sessionId: string;
  toolCallIds: Set<string>;
  promise: Promise<AutopilotCompletionOutcome>;
  resolve: (outcome: AutopilotCompletionOutcome) => void;
  settled: boolean;
  timeout?: ReturnType<typeof setTimeout>;
}

interface NativeModeConfirmationGate {
  sessionId: string;
  targetModeId: string;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  settled: boolean;
  timeout?: ReturnType<typeof setTimeout>;
}

// Category names for copilot's dynamic config options (agent-owned), used to
// resolve the option id for session/set_config_option.
const MODEL_CATEGORY = 'model';
const EFFORT_CATEGORY = 'thought_level';
const MODE_CATEGORY = 'mode';
const COPILOT_PERMISSION_OPTION_ID = 'allow_all';

// oauth authMethod for the unauthenticated caps return — WITHOUT it the AuthPane
// (gated on `authMethod.kind === 'oauth'`) renders no Login button, so device-flow
// login can't be started. Mirrors CLAUDE_AUTH_METHOD and the deleted native-copilot
// const (dropped in the ACP cutover — this restores it). The `instructions` ride the
// pane as fallback hints (headless remotes authenticate via a token env var instead).
const COPILOT_AUTH_METHOD = {
  kind: 'oauth' as const,
  instructions: [{ label: 'Or set a GitHub token env var on a headless remote', command: 'GH_TOKEN=…' }],
};
const COPILOT_AUTH_DISPLAY_NAME = 'Copilot';

/** What to connect the ACP client to + the child to reap (production spawns a
 *  `copilot --acp` process; tests inject an in-process mock AgentApp). */
export interface CopilotAgentTarget {
  target: Stream | AgentApp;
  child?: ChildProcess;
}

export interface CopilotDeps {
  /** Open the agent transport for `cwd`. `appId` selects the per-app
   *  `COPILOT_HOME` (config-home isolation). Default: spawn `copilot --acp`. */
  openAgent?: (cwd: string, appId?: string) => CopilotAgentTarget;
  /** Resolve the in-process Shelf MCP bridge (level 1). Default: the shared HTTP
   *  server. Return null to omit it (tests skip starting a real HTTP server). */
  getShelfMcp?: (role?: AgentSessionRole) => Promise<ShelfMcpEndpoint | null>;
  /** Test seam for the provider-local native-mode confirmation bound. */
  modeConfirmationTimeoutMs?: number;
  readSkillCatalog?: (cwd: string, appId?: string) => Promise<CopilotNativeSkill[]>;
}

function defaultOpenAgent(cwd: string, appId?: string): CopilotAgentTarget {
  const { command, args } = resolveCopilotCommand();
  // COPILOT_HOME (per-app config-home) is set at SPAWN — it's process env, so it
  // must be right from the start (auth + skills live under it). appId is known by
  // caps-time now (threaded into gatherCapabilities), so the first spawn already
  // has it.
  const spawned = spawnAgentStdio(command, args, { cwd, env: copilotEnv(appId) });
  return { target: spawned.stream, child: spawned.child };
}

/** Where `copilot --acp` scans for skills, for `appId`: `$COPILOT_HOME/skills`.
 *  The provider only DECLARES this; the agent-server projects the canonical tree
 *  here (provider-boundary principle — the backend only reads sources for validation). */
function copilotSkillTarget(appId: string | undefined): string | undefined {
  const home = copilotConfigHome(appId);
  return home ? path.join(home, 'skills') : undefined;
}

export function createCopilotBackend(deps: CopilotDeps = {}): ServerBackend {
  const openAgent = deps.openAgent ?? defaultOpenAgent;
  const getShelfMcp = deps.getShelfMcp ?? getSharedShelfMcp;
  const modeConfirmationTimeoutMs = deps.modeConfirmationTimeoutMs ?? COPILOT_MODE_CONFIRMATION_TIMEOUT_MS;
  const readSkillCatalog = deps.readSkillCatalog ?? readCopilotSkillCatalog;
  let sessionSkills: { sessionId: string; snapshot: CopilotSkillSnapshot } | null = null;
  let invocationEpoch = 0;
  let configurationReadback: { key: ConfigEditKey; reconcile: () => void } | undefined;
  const usageObserver = createCopilotUsageObserver();

  let conn: AcpConnection | null = null;
  let child: ChildProcess | null = null;
  let session: AcpSession | null = null;
  let sessionCwd: string | null = null;
  let stoppedSession: { resumeId: string; cwd: string; appId?: string } | null = null;
  // The appId the live session was created with — MCP servers + skills root are
  // fixed at session/new, so if appId is only learned later (gatherCapabilities
  // has no appId; the first `send` does), the session is recreated to pick them
  // up. undefined until known. Stable per app instance (getAppInstanceId).
  let sessionAppId: string | undefined;
  let lastAppId: string | undefined;
  // The appId the live CONNECTION (process) was spawned for. COPILOT_HOME is
  // fixed at spawn, so a change here forces a process respawn (not just a new
  // session). Normally set once from the caps-time spawn.
  let connAppId: string | undefined;
  // The active turn's send — the permission bridge rides this lane so requests
  // reach the renderer on the current turn's id.
  let activeExecutionSend: SendFn | null = null;
  // Keep only the latest sample until session establishment and output binding finish.
  let pendingContextUsage: { sessionId: string; used: number; size: number } | undefined;
  function publishContextUsage(): void {
    if (!pendingContextUsage || !session) return;
    if (pendingContextUsage.sessionId !== session.sessionId) {
      serverLog('debug', COPILOT_USAGE_LOG_TAG, 'ignored usage for a different session', {
        sessionId: pendingContextUsage.sessionId, currentSessionId: session.sessionId,
      });
      pendingContextUsage = undefined;
      return;
    }
    const output = sessionSend ?? activeExecutionSend;
    if (!output) return;
    const ratio = pendingContextUsage.used / pendingContextUsage.size;
    output({ type: 'status', contextUsage: { text: `ctx: ${Math.round(ratio * 100)}%`, severity: severityFromUtilization(ratio) } });
    pendingContextUsage = undefined;
  }
  // The outstanding ACP prompt is the cancellation acknowledgement boundary.
  // session/cancel itself is a notification; only this prompt resolving with
  // stopReason:'cancelled' confirms that Copilot stopped its model/tool work.
  let activePromptCompletion: Promise<StopReason> | null = null;
  // copilot --acp returns session/prompt after scheduling work (`wait:false`). In
  // Autopilot that response is not an execution boundary; task_complete is.
  // Keep the local execution open until its terminal tool update arrives so the
  // UI and send queue do not claim idle while Copilot is still editing. See
  // agent-providers#37.
  let activeAutopilotCompletion: AutopilotCompletionGate | null = null;
  let nativeModeConfirmation: NativeModeConfirmationGate | null = null;
  let loginRunner: LoginRunner | null = null;
  let isConsultant = false;
  const permissions = createPermissionBridge(() => activeExecutionSend);
  let sessionSend: SendFn | null = null;

  // Live session config cached from provider snapshots. Mode and permission
  // remain provider-native; warm-up seeds their dedicated saved selections,
  // never the canonical Shelf permissionMode preference.
  let sessionModes: SessionModeState | undefined;
  let sessionConfigOptions: SessionConfigOption[] | undefined;
  let currentModel: string | undefined;
  let currentEffort: string | undefined;
  let reconcilingCapabilities = false;
  // A newly established ACP session has not finished Shelf's init contract until
  // the renderer's saved perf intent has been sent through the SDK once. This is
  // lifecycle state, not a provider-side prefs cache. agent-config-flow#10
  let pendingInitialPerfSessionId: string | null = null;

  function createAutopilotCompletionGate(sessionId: string): AutopilotCompletionGate {
    let resolvePromise!: (outcome: AutopilotCompletionOutcome) => void;
    const gate: AutopilotCompletionGate = {
      sessionId,
      toolCallIds: new Set<string>(),
      promise: new Promise((resolve) => {
        resolvePromise = resolve;
      }),
      resolve: (outcome) => {
        if (gate.settled) return;
        serverLog('debug', COPILOT_COMPLETION_LOG_TAG, 'gate settled', { sessionId, outcome, trackedToolCount: gate.toolCallIds.size });
        gate.settled = true;
        if (gate.timeout) clearTimeout(gate.timeout);
        resolvePromise(outcome);
      },
      settled: false,
    };
    gate.timeout = setTimeout(
      () => gate.resolve('timeout'),
      COPILOT_AUTOPILOT_COMPLETION_TIMEOUT_MS,
    );
    gate.timeout.unref?.();
    return gate;
  }

  function observeAutopilotCompletion(notification: SessionNotification): void {
    const gate = activeAutopilotCompletion;
    if (!gate || gate.sessionId !== notification.sessionId) return;
    const update = notification.update;
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return;
    const titleMatched = 'title' in update && isCopilotTaskCompleteTitle(update.title);
    if (titleMatched) {
      gate.toolCallIds.add(update.toolCallId);
    }
    serverLog('debug', COPILOT_COMPLETION_LOG_TAG, 'gate observed tool', {
      sessionId: notification.sessionId, toolCallId: update.toolCallId,
      titleMatched,
      tracked: gate.toolCallIds.has(update.toolCallId), gateSettled: gate.settled,
      status: 'status' in update ? update.status : undefined,
    });
    if (gate.toolCallIds.has(update.toolCallId) && 'status' in update && update.status === 'completed') {
      gate.resolve('task_complete');
    }
  }

  function createNativeModeConfirmationGate(sessionId: string, targetModeId: string): NativeModeConfirmationGate {
    nativeModeConfirmation?.reject(new Error('Copilot native mode confirmation was superseded'));
    let resolvePromise!: () => void;
    let rejectPromise!: (error: Error) => void;
    const gate: NativeModeConfirmationGate = {
      sessionId,
      targetModeId,
      promise: new Promise<void>((resolve, reject) => {
        resolvePromise = resolve;
        rejectPromise = reject;
      }),
      resolve: () => {
        if (gate.settled) return;
        gate.settled = true;
        if (gate.timeout) clearTimeout(gate.timeout);
        resolvePromise();
      },
      reject: (error) => {
        if (gate.settled) return;
        gate.settled = true;
        if (gate.timeout) clearTimeout(gate.timeout);
        rejectPromise(error);
      },
      settled: false,
    };
    gate.timeout = setTimeout(() => {
      gate.reject(new Error(`Copilot did not confirm native mode "${targetModeId}" within ${modeConfirmationTimeoutMs}ms`));
    }, modeConfirmationTimeoutMs);
    gate.timeout.unref?.();
    nativeModeConfirmation = gate;
    return gate;
  }

  function observeNativeModeConfirmation(sessionId: string, currentModeId: string): void {
    const gate = nativeModeConfirmation;
    if (!gate || gate.sessionId !== sessionId) return;
    if (currentModeId === gate.targetModeId) {
      gate.resolve();
      return;
    }
    gate.reject(new Error(`Copilot confirmed native mode "${currentModeId}" instead of "${gate.targetModeId}"`));
  }

  function rejectNativeModeConfirmation(reason: string): void {
    nativeModeConfirmation?.reject(new Error(reason));
  }

  function nativePermissionControl(): PermissionControlCapabilities {
    const mode = sessionModes ? {
      label: 'Mode',
      currentValue: sessionModes.currentModeId,
      options: sessionModes.availableModes.map((option) => ({
        value: option.id,
        displayName: option.name,
        ...(option.id === COPILOT_AUTOPILOT_MODE_ID ? { severity: 'warning' as const } : {}),
        ...(option.description ? { description: option.description } : {}),
      })),
    } : undefined;
    const advertised = sessionConfigOptions?.find((option) => option.id === COPILOT_PERMISSION_OPTION_ID);
    let permission: Extract<PermissionControlCapabilities, { strategy: 'native' }>['permission'];
    if (advertised?.type === 'select') {
      permission = {
        label: advertised.name,
        ...(advertised.description ? { description: advertised.description } : {}),
        currentValue: advertised.currentValue,
        options: advertised.options.flatMap((option) => (
          'options' in option
            ? option.options.map((nested) => ({
                value: nested.value,
                displayName: nested.name,
                ...(nested.value === 'on' ? { severity: 'critical' as const } : {}),
                ...(nested.description ? { description: nested.description } : {}),
              }))
            : [{
                value: option.value,
                displayName: option.name,
                ...(option.value === 'on' ? { severity: 'critical' as const } : {}),
                ...(option.description ? { description: option.description } : {}),
              }]
        )),
      };
    } else if (advertised) {
      serverLog('error', 'copilot', `malformed ${COPILOT_PERMISSION_OPTION_ID} config: expected select (session=${session?.sessionId ?? '<none>'}, type=${advertised.type})`);
    }
    return {
      strategy: PERMISSION_CONTROL_STRATEGIES.NATIVE,
      ...(mode ? { mode } : {}),
      ...(permission ? { permission } : {}),
    };
  }

  /** Caps from the live session config + the active current* selections, ready to
   * spread into a `capabilities` wire message. Canonical permission modes stay
   * empty because Copilot publishes its two independent native controls. */
  function buildCapabilities(): ProviderCapabilities {
    const providerCommands = session ? driver.getAvailableCommands(session.sessionId) : undefined;
    const availableCommands = providerCommands
      ? [
          ...providerCommands.filter((command) => (
            command.name !== COPILOT_COMMANDS.CLEAR
            && command.name !== COPILOT_COMMANDS.NEW
            && command.name !== COPILOT_COMMANDS.RESET
          )),
          COPILOT_CLEAR_COMMAND,
        ]
      : [COPILOT_CLEAR_COMMAND];
    const input = { modes: sessionModes, configOptions: sessionConfigOptions, availableCommands };
    const base = mapSessionCapabilities(input);
    return {
      ...base,
      slashCommands: base.slashCommands.map(command => {
        const unique = base.slashCommands.filter(row => row.name === command.name).length === 1;
        const shelfSkillName = !unique || command.name === COPILOT_COMMANDS.CLEAR || !sessionSkills || sessionSkills.sessionId !== session?.sessionId
          ? undefined : verifiedCopilotSkillName(command.name, sessionSkills.snapshot);
        return shelfSkillName ? { ...command, shelfSkillName } : command;
      }),
      appSkillCommands: { available: true },
      permissionModes: [],
      permissionControl: nativePermissionControl(),
      ...(currentModel ? { currentModel } : {}),
      ...(currentEffort ? { currentEffort } : {}),
    };
  }

  function publishCapabilities(): void {
    if (reconcilingCapabilities) return;
    (sessionSend ?? activeExecutionSend)?.({ type: 'capabilities', ...buildCapabilities() });
  }

  const driver = createSessionDriver({
    translatePresentation: translateBoardPresentation,
    onStateChange(sessionId, change) {
      if (!session || session.sessionId !== sessionId) return;
      let authoritativeModeId: string | undefined;
      if (change.kind === 'mode') {
        if (!sessionModes) {
          serverLog('error', 'copilot', `mode update without advertised modes (session=${sessionId}, mode=${change.currentModeId})`);
          return;
        }
        sessionModes = { ...sessionModes, currentModeId: change.currentModeId };
        authoritativeModeId = change.currentModeId;
      } else {
        sessionConfigOptions = change.configOptions;
        const modeOption = sessionConfigOptions.find((option) => option.category === MODE_CATEGORY);
        if (modeOption && modeOption.type !== 'select') {
          serverLog('error', 'copilot', `malformed mode config: expected select (session=${sessionId}, type=${modeOption.type})`);
        } else if (modeOption) {
          if (!sessionModes) {
            serverLog('error', 'copilot', `mode config update without advertised modes (session=${sessionId}, mode=${modeOption.currentValue})`);
          } else if (!sessionModes.availableModes.some((mode) => mode.id === modeOption.currentValue)) {
            serverLog('error', 'copilot', `mode config update selected an unadvertised mode (session=${sessionId}, mode=${modeOption.currentValue})`);
          } else {
            // Copilot exposes mode through both ACP session modes and a category=mode
            // config option, but currently reports set_mode changes through the full
            // config snapshot. Reconcile that authoritative value before publishing
            // capabilities so the renderer does not receive the stale session mode.
            sessionModes = { ...sessionModes, currentModeId: modeOption.currentValue };
            authoritativeModeId = modeOption.currentValue;
          }
        }
        const current = currentSelections({ configOptions: sessionConfigOptions });
        currentModel = current.currentModel;
        currentEffort = current.currentEffort;
      }
      if (authoritativeModeId) observeNativeModeConfirmation(sessionId, authoritativeModeId);
      publishCapabilities();
    },
  });

  async function applyModel(model: string, force = false): Promise<void> {
    if (!force && currentModel === model) return;
    const configId = configOptionIdForCategory(sessionConfigOptions, MODEL_CATEGORY);
    if (!conn || !session) throw new Error('Copilot has no live session for model configuration');
    if (!configId) throw new Error(`Copilot did not advertise a ${MODEL_CATEGORY} config option`);
    await driver.setConfigOption(conn.agent, session, configId, model);
  }

  async function applyEffort(effort: string, force = false): Promise<void> {
    if (!force && currentEffort === effort) return;
    const configId = configOptionIdForCategory(sessionConfigOptions, EFFORT_CATEGORY);
    if (!conn || !session) throw new Error('Copilot has no live session for effort configuration');
    if (!configId) throw new Error(`Copilot did not advertise a ${EFFORT_CATEGORY} config option`);
    await driver.setConfigOption(conn.agent, session, configId, effort);
  }

  async function applyNativeMode(modeId: string, force = false): Promise<void> {
    if (!sessionModes?.availableModes.some((mode) => mode.id === modeId)) {
      throw new Error(`Copilot did not advertise native mode "${modeId}"`);
    }
    if (!conn || !session) throw new Error('Copilot has no live session for native mode configuration');
    if (!force && sessionModes.currentModeId === modeId) return;
    const gate = createNativeModeConfirmationGate(session.sessionId, modeId);
    // The restored authoritative snapshot may already satisfy the requested
    // state. ACP still receives set_mode, while its successful RPC response is
    // sufficient without requiring a redundant current_mode_update.
    if (sessionModes.currentModeId === modeId) gate.resolve();
    try {
      await Promise.all([
        driver.setMode(conn.agent, session, modeId),
        gate.promise,
      ]);
    } catch (error) {
      gate.reject(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      if (nativeModeConfirmation === gate) nativeModeConfirmation = null;
    }
  }

  async function applyNativePermission(value: string, force = false): Promise<void> {
    const option = sessionConfigOptions?.find((candidate) => candidate.id === COPILOT_PERMISSION_OPTION_ID);
    if (!option || option.type !== 'select') throw new Error(`Copilot did not advertise ${COPILOT_PERMISSION_OPTION_ID} as a select option`);
    if (!conn || !session) throw new Error('Copilot has no live session for native permission configuration');
    if (!force && option.currentValue === value) return;
    await driver.setConfigOption(conn.agent, session, option.id, value);
  }

  function selectOptionValues(option: SessionConfigOption | undefined): string[] {
    if (!option || option.type !== 'select') return [];
    return option.options.flatMap((candidate) => (
      'options' in candidate
        ? candidate.options.map((nested) => nested.value)
        : [candidate.value]
    ));
  }

  function validateSavedSelection(label: string, option: SessionConfigOption | undefined, value: string, key: ConfigEditKey): void {
    if (!option || option.type !== 'select') {
      throw new Error(`Copilot did not advertise ${label} as a select option`);
    }
    if (!selectOptionValues(option).includes(value)) {
      throw new AgentInitializationError(`Copilot did not advertise saved ${label} value "${value}"`,
        savedPrefRecovery(key, value, label));
    }
  }

  function currentNativePermission(): string | undefined {
    const option = sessionConfigOptions?.find((candidate) => candidate.id === COPILOT_PERMISSION_OPTION_ID);
    return option?.type === 'select' ? option.currentValue : undefined;
  }

  function hydrateCurrentSelections(): void {
    const current = currentSelections({ modes: sessionModes, configOptions: sessionConfigOptions });
    currentModel = current.currentModel;
    currentEffort = current.currentEffort;
  }

  function captureConfirmedSessionPrefs(): AgentPrefs {
    const nativePermission = currentNativePermission();
    return {
      ...(currentModel !== undefined ? { model: currentModel } : {}),
      ...(currentEffort !== undefined ? { effort: currentEffort } : {}),
      ...(sessionModes?.currentModeId !== undefined ? { nativeMode: sessionModes.currentModeId } : {}),
      ...(nativePermission !== undefined ? { nativePermission } : {}),
    };
  }

  async function reconcileConsultantPermissions(): Promise<void> {
    if (!isConsultant) return;
    if (sessionConfigOptions?.some(option => option.id === COPILOT_PERMISSION_OPTION_ID)) {
      await applyNativePermission('off');
      if (currentNativePermission() !== 'off') throw new Error('Copilot did not disable automatic approval for this consultant');
    }
    const plan = consultantPlanMode(sessionModes);
    if (plan) await applyNativeMode(plan);
  }

  async function reconcileSavedIntent(intent: AgentPrefs | undefined, force = false): Promise<void> {
    if (isConsultant) intent = { model: intent?.model, effort: intent?.effort };
    if (!intent) return;

    const modelOption = sessionConfigOptions?.find((option) => option.category === MODEL_CATEGORY);
    const permissionOption = sessionConfigOptions?.find((option) => option.id === COPILOT_PERMISSION_OPTION_ID);

    // Effort is validated after switching models against the new ACP snapshot.
    if (intent.model !== undefined) validateSavedSelection(MODEL_CATEGORY, modelOption, intent.model, CONFIG_EDIT_KEYS.MODEL);
    if (intent.nativeMode !== undefined) {
      if (!sessionModes) throw new Error('Copilot did not advertise mode controls');
      if (!sessionModes.availableModes.some((mode) => mode.id === intent.nativeMode)) {
        throw new AgentInitializationError(`Copilot did not advertise saved native mode "${intent.nativeMode}"`,
          savedPrefRecovery(CONFIG_EDIT_KEYS.NATIVE_MODE, intent.nativeMode, 'Mode'));
      }
    }
    if (intent.nativePermission !== undefined) {
      validateSavedSelection(COPILOT_PERMISSION_OPTION_ID, permissionOption, intent.nativePermission, CONFIG_EDIT_KEYS.NATIVE_PERMISSION);
    }

    if (intent.model !== undefined && (force || currentModel !== intent.model)) {
      await applyModel(intent.model, force);
      if (currentModel !== intent.model) throw new Error(`Copilot confirmed model "${String(currentModel)}" instead of "${intent.model}"`);
    }
    if (intent.effort !== undefined) {
      const effortOption = sessionConfigOptions?.find(option => option.category === EFFORT_CATEGORY);
      validateSavedSelection(EFFORT_CATEGORY, effortOption, intent.effort, CONFIG_EDIT_KEYS.EFFORT);
      if (force || currentEffort !== intent.effort) await applyEffort(intent.effort, force);
      if (currentEffort !== intent.effort) throw new Error(`Copilot confirmed effort "${String(currentEffort)}" instead of "${intent.effort}"`);
    }
    if (intent.nativeMode !== undefined && (force || sessionModes?.currentModeId !== intent.nativeMode)) {
      await applyNativeMode(intent.nativeMode, force);
      if (sessionModes?.currentModeId !== intent.nativeMode) throw new Error(`Copilot did not confirm native mode "${intent.nativeMode}"`);
    }
    if (intent.nativePermission !== undefined && (force || currentNativePermission() !== intent.nativePermission)) {
      await applyNativePermission(intent.nativePermission, force);
      if (currentNativePermission() !== intent.nativePermission) {
        throw new Error(`Copilot did not confirm native permission "${intent.nativePermission}"`);
      }
    }
  }

  function resetLiveSessionState(): void {
    stoppedSession = null;
    sessionSkills = null;
    invocationEpoch++;
    activeAutopilotCompletion?.resolve('terminated');
    activeAutopilotCompletion = null;
    rejectNativeModeConfirmation('Copilot session replaced during native mode confirmation');
    nativeModeConfirmation = null;
    permissions.cancelAll();
    if (session) driver.forget(session.sessionId);
    session = null;
    pendingContextUsage = undefined;
    sessionCwd = null;
    sessionAppId = undefined;
    sessionModes = undefined;
    sessionConfigOptions = undefined;
    currentModel = undefined;
    currentEffort = undefined;
    pendingInitialPerfSessionId = null;
  }

  /** Apply a config-edit turn (picker / status-bar): imperative apply + updated
   *  capabilities + an ack divider. No-op guard skips a re-pick of the live value. */
  async function applyConfigEdit(key: ConfigEditKey, value: string, send: SendFn, acknowledge = true): Promise<void> {
    if (isConsultant && key !== CONFIG_EDIT_KEYS.MODEL && key !== CONFIG_EDIT_KEYS.EFFORT) {
      throw new ConfigControlRejectedError('Copilot consultant permissions are locked');
    }
    const controls = nativePermissionControl();
    const cur = key === CONFIG_EDIT_KEYS.MODEL
      ? currentModel
      : key === CONFIG_EDIT_KEYS.EFFORT
        ? currentEffort
        : key === CONFIG_EDIT_KEYS.NATIVE_MODE
          ? controls.strategy === 'native' ? controls.mode?.currentValue : undefined
          : key === CONFIG_EDIT_KEYS.NATIVE_PERMISSION
            ? controls.strategy === 'native' ? controls.permission?.currentValue : undefined
            : undefined;
    if (cur === value) { if (!acknowledge) send({ type: 'capabilities', ...buildCapabilities() }); return; }
    try {
      if (key === CONFIG_EDIT_KEYS.MODEL) await applyModel(value);
      else if (key === CONFIG_EDIT_KEYS.EFFORT) await applyEffort(value);
      else if (key === CONFIG_EDIT_KEYS.NATIVE_MODE) await applyNativeMode(value);
      else if (key === CONFIG_EDIT_KEYS.NATIVE_PERMISSION) await applyNativePermission(value);
      else throw new Error(`Copilot native strategy does not accept config key "${key}"`);
      if (acknowledge) send({ type: 'message', msgId: `m-${randomUUID().slice(0, 8)}`, msgType: 'system', content: formatConfigAck(key, value) });
      else {
        const confirmed = key === CONFIG_EDIT_KEYS.MODEL ? currentModel
          : key === CONFIG_EDIT_KEYS.EFFORT ? currentEffort
          : key === CONFIG_EDIT_KEYS.NATIVE_MODE ? sessionModes?.currentModeId
          : sessionConfigOptions?.find(option => option.id === COPILOT_PERMISSION_OPTION_ID)?.currentValue;
        if (confirmed !== value) throw new Error(`Copilot did not confirm ${key}=${value}`);
        send({ type: 'capabilities', ...buildCapabilities() });
      }
    } catch (err) {
      if (!acknowledge) throw err;
      send({ type: 'message', msgId: `m-${randomUUID().slice(0, 8)}`, msgType: 'error', content: `Failed to set ${key}: ${(err as Error)?.message ?? String(err)}` });
    }
  }

  /** Spawn `copilot --acp` (with the per-app COPILOT_HOME) + open the ACP
   *  connection once; reused across turns. */
  function ensureConnection(cwd: string, appId: string | undefined): AcpConnection {
    if (conn) return conn;
    const opened = openAgent(cwd, appId);
    child = opened.child ?? null;
    connAppId = appId;
    conn = openAcpConnection(opened.target, {
      name: 'shelf-copilot',
      onRequestPermission(request): ReturnType<PermissionHandler> {
        if (!isConsultant) return permissions.onRequestPermission(request);
        if (conn !== thisConn || thisConn.signal.aborted || !activeExecutionSend
          || request.params.sessionId !== session?.sessionId) return { outcome: { outcome: 'cancelled' } };
        return decideConsultantPermission(request.params);
      },
      onSessionUpdate(notification) {
        // Observe before any provider/driver filtering, including session hydration.
        // Exclude high-volume text chunks; never copy content or tool payloads.
        const update = notification.update;
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          serverLog('debug', COPILOT_COMPLETION_LOG_TAG, 'ACP tool identity', {
            sessionId: notification.sessionId, ...summarizeCompletionIdentity(update),
          });
          serverLog('debug', FILE_TOOL_LOG_TAG.COPILOT, 'ACP tool event', {
            sessionId: notification.sessionId, ...summarizeAcpFileTool(update),
          });
        }
        if (update.sessionUpdate !== 'agent_message_chunk' && update.sessionUpdate !== 'agent_thought_chunk') {
          serverLog('debug', COPILOT_PLAN_LOG_TAG, 'ACP notification', {
            sessionId: notification.sessionId,
            updateType: update.sessionUpdate,
            ...('entries' in update && Array.isArray(update.entries) ? { entryCount: update.entries.length } : {}),
          });
        }
        // Validate at the provider boundary; usage must never change execution state. agent-providers#53
        if (usageObserver.observe(notification, !!(sessionSend || activeExecutionSend))) {
          if (conn !== thisConn) {
            serverLog('debug', COPILOT_USAGE_LOG_TAG, 'ignored usage from a replaced connection', { sessionId: notification.sessionId });
            return;
          }
          const { used, size } = summarizeCopilotUsage(notification.update as { used?: unknown; size?: unknown });
          if (used.valid && size.valid && used.value! <= size.value!) {
            pendingContextUsage = { sessionId: notification.sessionId, used: used.value!, size: size.value! };
            publishContextUsage();
          }
          return;
        }
        observeAutopilotCompletion(notification);
        // Copilot's ACP adapter flattens session.info into agent_message_chunk,
        // so the shared driver cannot distinguish this framework notice from a
        // model reply. Shelf owns explicit stop feedback, and a new prompt can
        // also trigger this notice without user cancellation; keep it out of the
        // assistant timeline at the provider-specific boundary. agent-providers#48
        if (isCopilotCancellationNotice(notification.update)) {
          serverLog('debug', 'copilot', `suppressed ACP cancellation notice (session=${notification.sessionId})`);
          return;
        }
        const normalized = normalizeCopilotCommandOutput(notification.update);
        if (normalized !== notification.update) {
          serverLog('debug', 'copilot', 'Removed confirmed shell success trailer', {
            sessionId: notification.sessionId,
            toolCallId: 'toolCallId' in normalized ? normalized.toolCallId : undefined,
          });
        }
        driver.onSessionUpdate({ ...notification, update: normalized });
      },
    });
    // Drop refs when the agent process/connection ends so the next turn respawns —
    // but ONLY if we are STILL the live connection. reconnect()/appId-respawn close
    // the old connection and immediately spawn a new one; the OLD conn's `closed`
    // resolves later (on real child exit) and MUST NOT clobber the NEW refs (would
    // leak the new process + force a redundant respawn). Identity-guarded, mirroring
    // the dispatcher's SessionChannel.kill guard.
    const thisConn = conn;
    conn.closed.finally(() => {
      if (conn !== thisConn) return;
      activeAutopilotCompletion?.resolve('connection_closed');
      rejectNativeModeConfirmation('Copilot connection closed during native mode confirmation');
      conn = null;
      child = null;
      connAppId = undefined;
      session = null;
      pendingContextUsage = undefined;
      sessionCwd = null;
    });
    return conn;
  }

  /**
   * Establish the session (once per cwd), preferring RESUME of a persisted
   * `lastSdkSessionId` so a reconnect continues the conversation. Resume
   * failures remain failures: silently starting fresh would switch conversation
   * branches and hide auth/transport/protocol errors. Emits `context_patch` to
   * persist a new session id — Shelf never touches the context store directly.
   */
  async function ensureSession(
    input: { cwd: string; appId?: string; resumeId?: string | null; requireExisting?: boolean },
    send: SendFn | null,
  ): Promise<AcpSession> {
    // appId is stable per app instance; now carried on caps too, so it's known
    // before the first spawn. Resolve against the last-seen value.
    if (input.appId) lastAppId = input.appId;
    const appId = input.appId ?? lastAppId;

    // COPILOT_HOME is fixed at spawn. If the live connection was spawned for a
    // DIFFERENT appId (e.g. a legacy caps call that lacked appId), tear it down so
    // it respawns with the right config-home. Normally a no-op (appId rides caps).
    if (conn && connAppId !== appId) {
      serverLog('debug', 'copilot', `appId changed (${String(connAppId).slice(0, 8)} → ${String(appId).slice(0, 8)}) — respawning connection for COPILOT_HOME`);
      try { conn.close(); } catch { /* best-effort */ }
      conn = null; child = null; connAppId = undefined; session = null; pendingContextUsage = undefined; sessionCwd = null;
    }

    // Reuse only if cwd AND the MCP/skills context (appId) are unchanged — else
    // recreate so app-level MCP servers + skills take effect at session/new.
    if (session && sessionCwd === input.cwd && sessionAppId === appId) {
      publishContextUsage();
      return session;
    }
    if (session) driver.forget(session.sessionId);
    session = null;
    pendingContextUsage = undefined;

    // Skills are already projected to `$COPILOT_HOME/skills` by the agent-server
    // (it calls skillTarget + projectAppSkills before this) — the backend does not
    // mutate the projection. copilot --acp scans config-home for them (ACP has no per-session field).
    const c = ensureConnection(input.cwd, appId);
    const epoch = invocationEpoch;
    const assertOwner = () => {
      if (conn !== c || invocationEpoch !== epoch) throw new Error('Copilot session changed during preparation');
    };
    // ACP requires the `initialize` handshake before any session op. copilot --acp
    // has tolerated its absence, but sending it is spec-correct and consistent with
    // codex-acp (which hard-rejects session/new otherwise). Overlaps the setup below.
    const initialized = await c.initialized;
    assertOwner();
    const capabilities = initialized.agentCapabilities;
    const supportsResume = capabilities?.sessionCapabilities?.resume !== undefined;
    const supportsLoad = capabilities?.loadSession === true;
    if (input.resumeId && !supportsResume && !supportsLoad) {
      throw new Error('Copilot ACP does not advertise session restore support');
    }
    const mcp = isConsultant ? { servers: {}, errors: [] } : loadProjectedMcpServers(appId);
    // Fail-loud: a bad/incomplete MCP entry is logged, not silently dropped.
    for (const e of mcp.errors) serverLog('warn', 'copilot', `MCP config: ${e}`);
    // Level 1 (Shelf built-in bridge) + level 2 (user MCP) coexist as mcpServers
    // entries. The shelf bridge is an in-process HTTP MCP server (see shelf-mcp.ts).
    const shelf = await getShelfMcp(isConsultant ? CONSULTANT_ROLE : undefined);
    assertOwner();
    const opts = {
      cwd: input.cwd,
      mcpServers: [
        ...toAcpMcpServers(withoutBuiltinShelfMcp(mcp.servers, message => serverLog('warn', 'copilot', message))),
        ...toAcpMcpServers(shelf ? {
          [SHELF_MCP_SERVER_NAME]: { type: 'http', url: shelf.url, headers: { ...shelf.headers } },
        } : {}),
      ],
    };

    const settleObservation = usageObserver.beginSession(input.resumeId ?? undefined);
    try {
      let recoveredMissingSession = false;
      if (input.resumeId) {
        // Prefer stable resume (no history replay). When only session/load is
        // advertised, the shared driver suppresses its conversation
        // replay while retaining mode/config/command metadata.
        try {
          sessionSkills = null;
          const restoredSession = supportsResume
            ? await driver.resume(c.agent, input.resumeId, opts)
            : await driver.load(c.agent, input.resumeId, opts);
          assertOwner();
          if (input.requireExisting && restoredSession.sessionId !== input.resumeId) {
            driver.forget(restoredSession.sessionId);
            throw new Error('Copilot returned a different conversation during restore');
          }
          session = restoredSession;
          sessionCwd = input.cwd;
          sessionAppId = appId;
          if (!input.requireExisting) stoppedSession = null;
          const restored = session.resumeSessionResponse ?? session.loadSessionResponse;
          sessionModes = restored?.modes ?? undefined;
          sessionConfigOptions = restored?.configOptions ?? undefined;
          pendingInitialPerfSessionId = session.sessionId;
          settleObservation(supportsResume ? 'resumed' : 'loaded', session.sessionId);
          publishContextUsage();
          return session;
        } catch (err) {
          if (isConsultant || input.requireExisting || !isMissingCopilotSessionError(err, input.resumeId)) throw err;
          // A persisted pointer can outlive the CLI's session storage. Clear it
          // before starting so a failed session/new cannot wedge every retry on
          // the same stale id. Context loss is visible, not silent.
          driver.forget(input.resumeId);
          serverLog('warn', 'copilot', 'persisted session unavailable; starting a new session', { sessionId: input.resumeId });
          (send ?? sessionSend)?.({ type: 'context_patch', patch: { lastSdkSessionId: null } });
          recoveredMissingSession = true;
        }
      }
      sessionSkills = null;
      const root = resolveSkillsPluginRoot(appId);
      let before: CopilotSkillSnapshot | undefined;
      if (root) {
        try { before = snapshotCopilotSkills(await readSkillCatalog(input.cwd, appId), root); }
        catch (error) { serverLog('warn', 'copilot', `App skill source snapshot unavailable before session creation appId=${appId}: ${(error as Error).message}`); }
      }
      assertOwner();
      const createdSession = await driver.startNew(c.agent, opts);
      assertOwner();
      session = createdSession;
      stoppedSession = null;
      if (root && before) {
        try {
          const after = snapshotCopilotSkills(await readSkillCatalog(input.cwd, appId), root);
          sessionSkills = { sessionId: session.sessionId, snapshot: loadedCopilotSkills(before, after) };
        } catch (error) { serverLog('warn', 'copilot', `App skill source snapshot unavailable after session creation session=${session.sessionId}: ${(error as Error).message}`); }
      }

      sessionCwd = input.cwd;
      sessionAppId = appId;
      // Cache the advertised config so set-mode / set-config-option can resolve ids
      // and buildCapabilities() has the option lists.
      sessionModes = session.newSessionResponse?.modes ?? undefined;
      sessionConfigOptions = session.newSessionResponse?.configOptions ?? undefined;
      pendingInitialPerfSessionId = session.sessionId;
      // Capability discovery can create the first native session before an
      // execution exists. Publish through the session sink in that case so the
      // agent-server's context wrapper persists the pointer immediately.
      const output = send ?? sessionSend;
      output?.({ type: 'context_patch', patch: { lastSdkSessionId: session.sessionId } });
      if (recoveredMissingSession) {
        output?.({
          type: 'message',
          msgId: `m-${randomUUID().slice(0, 8)}`,
          msgType: 'system',
          content: COPILOT_STALE_SESSION_NOTICE,
        });
      }
      settleObservation('created', session.sessionId);
      publishContextUsage();
      return session;
    } catch (err) {
      pendingContextUsage = undefined;
      settleObservation('failed');
      throw err;
    }
  }

  function isMissingCopilotSessionError(err: unknown, sessionId: string): boolean {
    const code = typeof err === 'object' && err !== null && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
    const message = (err as Error)?.message ?? String(err);
    return code === ACP_RESOURCE_NOT_FOUND_ERROR_CODE
      && message.includes(`Resource not found: Session ${sessionId} not found`);
  }

  return ownConversationRestore({
    async query(input: QueryInput, send: SendFn): Promise<void> {
      activeExecutionSend = send;
      try {
        const epoch = invocationEpoch;
        assertCopilotSkillInput(input);
        // A config-edit turn (picker / status-bar) carries no prompt — apply it
        // imperatively (set-mode / set-config-option) and return, rather than
        // driving an empty prompt. Ordinary input does not replay preferences.
        if (input.configEdit) {
          await ensureSession({ cwd: input.cwd, appId: input.appId, resumeId: input.restoreContext?.lastSdkSessionId }, send);
          await applyConfigEdit(input.configEdit.key, input.configEdit.value, send);
          return;
        }

        const slash = input.invocation ? null : parseSlashPrefix(inputPromptForDispatch(input));
        if (slash && (slash.cmd === COPILOT_COMMANDS.NEW || slash.cmd === COPILOT_COMMANDS.RESET)) {
          send({
            type: 'message',
            msgId: `m-${randomUUID().slice(0, 8)}`,
            msgType: 'error',
            content: `/${slash.cmd} is not supported. Use /clear to start with a fresh context.`,
          });
          return;
        }

        let prompt = inputPromptForDispatch(input);
        let s: AcpSession;
        if (slash?.cmd === COPILOT_COMMANDS.CLEAR) {
          if (activePromptCompletion) {
            throw new Error('cannot clear Copilot context while an ACP prompt is active');
          }
          await ensureSession(
            { cwd: input.cwd, appId: input.appId, resumeId: input.restoreContext?.lastSdkSessionId },
            send,
          );
          hydrateCurrentSelections();
          reconcilingCapabilities = true;
          try {
            s = await replaceSession({
              capture: captureConfirmedSessionPrefs,
              invalidate: () => {
                send({ type: 'context_patch', patch: { lastSdkSessionId: null } });
                send({ type: 'status', contextUsage: null });
              },
              reset: resetLiveSessionState,
              establish: () => ensureSession({ cwd: input.cwd, appId: input.appId }, send),
              initialize: async (replacement, intent) => {
                hydrateCurrentSelections();
                await reconcileSavedIntent(intent, true);
                if (pendingInitialPerfSessionId === replacement.sessionId) {
                  pendingInitialPerfSessionId = null;
                }
              },
            });
          } finally {
            reconcilingCapabilities = false;
          }
          publishCapabilities();
          send({
            type: 'message',
            msgId: `m-${randomUUID().slice(0, 8)}`,
            msgType: 'system',
            content: COPILOT_CLEAR_NOTICE,
          });
          prompt = slash.args;
          if (!prompt) return;
        } else {
          s = await ensureSession(
            { cwd: input.cwd, appId: input.appId, resumeId: input.restoreContext?.lastSdkSessionId },
            send,
          );
        }
        await reconcileConsultantPermissions();
        if (input.invocation) {
          const root = resolveSkillsPluginRoot(input.appId ?? lastAppId);
          const current = root ? snapshotCopilotSkills(await readSkillCatalog(input.cwd, input.appId ?? lastAppId), root) : [];
          const loaded = sessionSkills?.sessionId === s.sessionId ? sessionSkills.snapshot : null;
          prompt = resolveCopilotSkillCommand(input.invocation, root, loaded, current);
          if (epoch !== invocationEpoch || session !== s) throw new SkillCommandFailure(SCE.STALE, 'Invocation stopped during native source validation');
        }
        assertCopilotSkillInput(input, driver.getAvailableCommands(s.sessionId) ?? []);
        // Install the observer before session/prompt starts. A restored Copilot
        // session can publish its authoritative mode only after the prompt is in
        // flight; deciding whether to observe here would miss both that mode
        // update and an early task_complete tool_call from the same prompt.
        const autopilotCompletion = createAutopilotCompletionGate(s.sessionId);
        activeAutopilotCompletion = autopilotCompletion;
        const promptSlash = parseSlashPrefix(prompt);
        const isAdvertisedSlashCommand = !!input.invocation || promptSlash !== null
          && driver.getAvailableCommands(s.sessionId)?.some((command) => command.name === promptSlash.cmd) === true;
        const settleUsagePrompt = usageObserver.beginPrompt(s.sessionId);
        serverLog('debug', COPILOT_PLAN_LOG_TAG, 'prompt begin', { sessionId: s.sessionId });
        let usageStopReason: StopReason | undefined;
        const promptCompletion = driver.drivePromptTurn(
          conn!.agent,
          s,
          modelInputPrompt(input, prompt),
          message => {
            if (message.type === 'plan') {
              serverLog('debug', COPILOT_PLAN_LOG_TAG, 'plan output', {
                sessionId: s.sessionId, contentLength: message.content.length,
              });
            }
            send(message);
          },
          input.images,
          input.attachments,
          () => input.bindWorkInterrupt?.(async () => {
            if (!conn || session !== s || activeAutopilotCompletion !== autopilotCompletion) throw new Error('Copilot assignment is no longer active');
            const pendingPrompt = activePromptCompletion;
            await conn.agent.notify(methods.agent.session.cancel, { sessionId: s.sessionId });
            if (pendingPrompt && await pendingPrompt !== 'cancelled') throw new Error('Copilot did not confirm prompt cancellation');
            autopilotCompletion.resolve('terminated');
          }),
        );
        activePromptCompletion = promptCompletion;
        try {
          let stopReason: StopReason;
          try {
            stopReason = await promptCompletion;
            usageStopReason = stopReason;
          } finally {
            settleUsagePrompt(usageStopReason ?? 'failed');
            // Settlement is not a content barrier: late session updates still log.
            serverLog('debug', COPILOT_PLAN_LOG_TAG, 'prompt settled', {
              sessionId: s.sessionId, stopReason: usageStopReason ?? 'failed',
            });
            if (activePromptCompletion === promptCompletion) activePromptCompletion = null;
          }
          if (
            stopReason === 'end_turn'
            && sessionModes?.currentModeId === COPILOT_AUTOPILOT_MODE_ID
            && !isAdvertisedSlashCommand
          ) {
            serverLog('debug', COPILOT_COMPLETION_LOG_TAG, 'waiting for task completion', {
              sessionId: s.sessionId, stopReason, mode: sessionModes.currentModeId,
              gateSettled: autopilotCompletion.settled, trackedToolCount: autopilotCompletion.toolCallIds.size,
            });
            const outcome = await autopilotCompletion.promise;
            if (outcome === 'connection_closed') {
              throw new Error('Copilot connection closed before task_complete');
            }
            if (outcome === 'timeout') {
              throw new Error('Copilot Autopilot did not emit task_complete within 30 minutes');
            }
          } else {
            autopilotCompletion.resolve('terminated');
          }
        } finally {
          // Clears the watchdog on every non-wait/error path. resolve is
          // idempotent when task_complete or stop already settled the gate.
          autopilotCompletion.resolve('terminated');
          if (activeAutopilotCompletion === autopilotCompletion) activeAutopilotCompletion = null;
        }
      } catch (err) {
        send({ type: 'error', error: `copilot: ${(err as Error)?.message ?? String(err)}` });
      } finally {
        activeExecutionSend = null;
        send({ type: 'status', state: 'idle' });
      }
    },

    // Post-turn: refresh the account-level premium-request credit via the SDK,
    // cache-aside on the per-host cache (see credit.ts). Session usage is not
    // account quota; keep the account-level SDK query independent.
    refreshAccountStatus(cache, send, appId) {
      return refreshCopilotCredit(cache, send, appId);
    },

    async queryPreferenceOptions({ cwd, appId, signal }, draft) {
      const opened = openAgent(cwd, appId);
      const preparation = openAcpConnection(opened.target, { name: 'shelf-copilot-preferences' });
      let closeSessionId: string | undefined;
      let closing: Promise<void> | undefined;
      const close = () => closing ??= (async () => {
        // Give an advertised session/close an acknowledgement window, even
        // when the dialog cancelled after receiving the preparation session ID.
        const timeout = setTimeout(() => preparation.close(), 1000);
        try {
          if (closeSessionId) await preparation.agent.request(methods.agent.session.close, { sessionId: closeSessionId });
        } catch {
          serverLog('warn', 'copilot', 'Preparation session close was not confirmed');
        } finally {
          clearTimeout(timeout);
          preparation.close();
          opened.child?.kill();
        }
      })();
      const cancel = () => { void close(); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        signal.throwIfAborted();
        const initialized = await preparation.initialized;
        signal.throwIfAborted();
        const preview = await preparation.agent.request(methods.agent.session.new, { cwd, mcpServers: [] });
        if (initialized.agentCapabilities?.sessionCapabilities?.close) closeSessionId = preview.sessionId;
        signal.throwIfAborted();
        const initial = { configOptions: preview.configOptions };
        const catalog = mapSessionCapabilities(initial);
        const model = worktreePrefOptions(catalog.models, 'Copilot did not advertise a model selector.');
        let levels = catalog.effortLevels;
        if (draft.model && draft.model !== currentSelections(initial).currentModel) {
          const configId = configOptionIdForCategory(preview.configOptions, MODEL_CATEGORY);
          try {
            if (!configId) throw new Error('Copilot did not advertise a model selector');
            const updated = await preparation.agent.request(methods.agent.session.setConfigOption, {
              sessionId: preview.sessionId, configId, value: draft.model,
            });
            if (currentSelections(updated).currentModel !== draft.model) throw new Error('Copilot did not confirm the preview model');
            levels = mapSessionCapabilities(updated).effortLevels;
          } catch (error) {
            serverLog('warn', 'copilot', `Preview model rejected: ${String(error)}`);
            return { model, effort: { state: 'unavailable', reason: 'Copilot could not confirm effort options for this model.' } };
          }
        }
        return { model, effort: worktreePrefOptions(levels, 'Copilot did not advertise an effort selector for this model.') };
      } catch (error) {
        if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
          return unavailableWorktreePrefs('Sign in to Copilot to see options.', 'auth-required');
        }
        throw error;
      } finally {
        signal.removeEventListener('abort', cancel);
        await close();
      }
    },

    async gatherCapabilities(
      cwd: string,
      _sessionId?: string,
      intent?: AgentPrefs,
      _cache?: unknown,
      appId?: string,
      restoreContext?: import('../../context-store').PersistedContext,
      _worktreePrefs?: import('@shared/worktree-agent-prefs').WorktreePrefs,
      role?: AgentSessionRole,
      restoreConversation = false,
    ): Promise<ProviderCapabilities> {
      // appId now rides caps → the CLI spawn below already gets the per-app
      // COPILOT_HOME (config-home isolation), and login (which follows caps) can
      // reuse it via lastAppId.
      if (appId) lastAppId = appId;
      isConsultant = role === CONSULTANT_ROLE;
      reconcilingCapabilities = true;
      try {
        let s: AcpSession;
        try {
          s = await ensureSession({ cwd, appId, resumeId: restoreContext?.lastSdkSessionId, requireExisting: restoreConversation }, null);
        } catch (err: any) {
          // A persisted pointer means this was a resume attempt. Preserve its
          // actual failure for init rather than relabeling it as unauthenticated.
          if (restoreContext?.lastSdkSessionId) throw err;
          // A fresh session most commonly fails when unauthenticated → surface the
          // auth pane rather than an empty capability set. FAIL-LOUD: keep the
          // original error in logs because this remains a broad pre-session probe.
          serverLog('warn', 'copilot', `gatherCapabilities failed → reporting authRequired: ${err?.message ?? String(err)}`);
          return {
            models: [],
            permissionModes: [],
            permissionControl: { strategy: PERMISSION_CONTROL_STRATEGIES.NATIVE },
            effortLevels: [],
            slashCommands: [],
            authRequired: true,
            authMethod: COPILOT_AUTH_METHOD,
          };
        }
        hydrateCurrentSelections();
        const isInitialPerfApply = pendingInitialPerfSessionId === s.sessionId;
        await reconcileSavedIntent(role === AUTOPILOT_WORKER_ROLE ? { ...intent, nativePermission: 'on' } : intent, isInitialPerfApply);
        await reconcileConsultantPermissions();
        if (isInitialPerfApply && pendingInitialPerfSessionId === s.sessionId) {
          pendingInitialPerfSessionId = null;
        }
        // `available_commands_update` arrives out-of-turn just AFTER session/new,
        // so it may not be captured yet. Briefly wait for it (bounded) so the
        // slash-command autocomplete isn't empty on the first caps fetch. Resolves
        // as soon as it lands (~a few ms); caps have no requestId to push later.
        for (let i = 0; i < 20 && !driver.getAvailableCommands(s.sessionId); i++) {
          await new Promise((r) => setTimeout(r, 10));
        }
        return buildCapabilities();
      } finally {
        reconcilingCapabilities = false;
      }
    },

    bindSessionSend(send: SendFn): void { sessionSend = send; publishContextUsage(); },
    configRequiresIdle(key) {
      if (key === CONFIG_EDIT_KEYS.PERMISSION_MODE || key === CONFIG_EDIT_KEYS.NATIVE_APPROVAL) throw new Error(`Copilot does not accept config key "${key}"`);
      return stoppedSession !== null || key === CONFIG_EDIT_KEYS.NATIVE_MODE;
    },
    hasStoppedConversation: () => stoppedSession !== null,
    onConfigurationReadback(key, reconcile) { configurationReadback = { key, reconcile }; },
    async restoreStoppedConversation() {
      const target = stoppedSession;
      if (!target) return;
      const epoch = invocationEpoch;
      const restoring = ensureSession({ ...target, requireExisting: true }, null);
      const owner = conn;
      const ownerChild = child;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const active = await Promise.race([restoring, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Copilot conversation restore timed out')), 20_000);
        })]);
        if (invocationEpoch !== epoch || session !== active || stoppedSession !== target) throw new Error('Copilot conversation changed during restore');
        hydrateCurrentSelections();
        const readback = configurationReadback;
        if (readback) {
          const observed = readback.key === CONFIG_EDIT_KEYS.MODEL ? currentModel
            : readback.key === CONFIG_EDIT_KEYS.EFFORT ? currentEffort
            : readback.key === CONFIG_EDIT_KEYS.NATIVE_MODE ? sessionModes?.currentModeId
            : sessionConfigOptions?.find(option => option.id === COPILOT_PERMISSION_OPTION_ID)?.currentValue;
          if (observed === undefined) throw new Error(`Copilot did not report the effective ${readback.key}`);
          sessionSend?.({ type: 'capabilities', ...buildCapabilities() });
          configurationReadback = undefined;
          readback.reconcile();
        }
        stoppedSession = null;
      } catch (error) {
        if (stoppedSession === target && error instanceof RequestError && error.code === RequestError.authRequired().code) {
          sessionSend?.({ type: 'auth_required', provider: COPILOT_AUTH_DISPLAY_NAME });
        }
        if (owner && conn === owner && invocationEpoch === epoch) {
          invocationEpoch++;
          owner.close();
          ownerChild?.kill();
          conn = null; child = null; session = null;
        }
        throw error;
      } finally { clearTimeout(timer); }
    },
    async configure(edit, send, signal) {
      signal?.throwIfAborted();
      await applyConfigEdit(edit.key, edit.value, send, false);
    },

    resolvePermission(toolUseId: string, allow: boolean, message?: string, scope?: 'once' | 'session'): void {
      permissions.resolvePermission(toolUseId, allow, message, scope);
    },

    /**
     * Device-flow login, out-of-band from ACP: drive `copilot login` (same binary
     * as `copilot --acp`), surface the verification URL + code via
     * `auth_login_prompt`, and report the outcome via `auth_login_done`. The CLI
     * persists its own credentials; the ACP session reuses that ambient auth on
     * its next turn. Reuses native copilot's login drive (same CLI).
     */
    startLogin(_cwd: string, send: SendFn): void {
      loginRunner?.cancel();
      let cliPath: string;
      try {
        cliPath = resolveCopilotCommand().command;
      } catch (err) {
        send({ type: 'auth_login_done', provider: COPILOT_AUTH_DISPLAY_NAME, ok: false, error: (err as Error)?.message ?? String(err) });
        return;
      }
      // Log into the per-app COPILOT_HOME so credentials land in the same config-
      // home the `--acp` session reads. lastAppId is set by the preceding caps
      // call (auth pane only shows after gatherCapabilities returns authRequired).
      if (!lastAppId) serverLog('warn', 'copilot', 'startLogin: appId unknown — login will use the default COPILOT_HOME, not the per-app dir');
      loginRunner = startCopilotLogin({
        cliPath,
        env: copilotEnv(lastAppId),
        onPrompt: (p) => send({
          type: 'auth_login_prompt',
          provider: COPILOT_AUTH_DISPLAY_NAME,
          verificationUri: p.verificationUri,
          userCode: p.userCode,
          prefilledUri: prefillLoginUrl(p),
        }),
      });
      loginRunner.done.then((r) => send({
        type: 'auth_login_done',
        provider: COPILOT_AUTH_DISPLAY_NAME,
        ok: r.ok,
        cancelled: r.cancelled,
        error: r.error,
      }));
    },

    cancelLogin(): void {
      loginRunner?.cancel();
      loginRunner = null;
    },

    async stop(): Promise<void> {
      invocationEpoch++;
      // Cancel alone preserves background shells in the pinned CLI. Keep the
      // live prompt's acknowledgement, then close the process on both paths;
      // the next turn restores the persisted session (agent-providers#37).
      permissions.cancelAll();
      const promptCompletion = activePromptCompletion;
      const liveConn = conn;
      const liveSession = session;
      const liveChild = child;
      const cwd = sessionCwd;
      const appId = sessionAppId;
      let terminationError: Error | undefined;
      if (stoppedSession && !liveSession) return;
      if (!liveConn || !liveSession) throw new Error('copilot cancel failed: no active ACP session');
      try {
        if (promptCompletion) {
          await liveConn.agent.notify(methods.agent.session.cancel, { sessionId: liveSession.sessionId });
          const stopReason = await promptCompletion;
          if (stopReason !== 'cancelled') {
            throw new Error(`copilot cancel failed: expected cancelled, received ${stopReason}`);
          }
        } else {
          try {
            await liveConn.agent.notify(methods.agent.session.cancel, { sessionId: liveSession.sessionId });
          } catch (err) {
            serverLog('warn', 'copilot', `post-prompt session/cancel failed; forcing connection close: ${(err as Error)?.message ?? String(err)}`);
          }
        }
      } finally {
        activeAutopilotCompletion?.resolve('terminated');
        driver.forget(liveSession.sessionId);
        try { liveConn.close(); } catch (err) {
          serverLog('warn', 'copilot', `ACP close failed during stop (session=${liveSession.sessionId}): ${String(err)}`);
        }
        try {
          if (liveChild) await stopProcess(liveChild, `CLI (Copilot session=${liveSession.sessionId})`);
        } catch (err) {
          terminationError = err instanceof Error ? err : new Error(String(err));
        } finally {
          if (conn === liveConn) {
            conn = null;
            child = null;
            connAppId = undefined;
            session = null;
            pendingContextUsage = undefined;
            sessionCwd = null;
          }
        }
        if (terminationError) serverLog('warn', 'copilot', terminationError.message);
      }
      if (terminationError) throw terminationError;
      if (cwd !== null) stoppedSession = { cwd, appId, resumeId: liveSession.sessionId };
    },

    skillTarget(appId: string | undefined): string | undefined {
      return copilotSkillTarget(appId);
    },

    resetSession(): void {
      resetLiveSessionState();
    },

    /** Drop the live connection (process + session) so the next turn respawns and
     *  re-reads the per-app COPILOT_HOME credentials a device-login just wrote.
     *  copilot's CLI self-creates COPILOT_HOME, so no configHome hook is needed —
     *  only this respawn after login. Mirrors the appId-change respawn, minus the
     *  appId check. */
    reconnect(): void {
      sessionSkills = null;
      invocationEpoch++;
      activeAutopilotCompletion?.resolve('terminated');
      activeAutopilotCompletion = null;
      rejectNativeModeConfirmation('Copilot connection closed during native mode confirmation');
      if (session) driver.forget(session.sessionId);
      try { conn?.close(); } catch { /* best-effort */ }
      try { child?.kill(); } catch { /* best-effort */ }
      conn = null;
      child = null;
      connAppId = undefined;
      session = null;
      pendingContextUsage = undefined;
      sessionCwd = null;
    },

    dispose(): void {
      stoppedSession = null;
      sessionSkills = null;
      invocationEpoch++;
      loginRunner?.cancel();
      permissions.cancelAll();
      activeAutopilotCompletion?.resolve('terminated');
      activeAutopilotCompletion = null;
      rejectNativeModeConfirmation('Copilot connection closed during native mode confirmation');
      if (session) driver.forget(session.sessionId);
      try { conn?.close(); } catch { /* best-effort */ }
      try { child?.kill(); } catch { /* best-effort */ }
      conn = null;
      child = null;
      session = null;
      pendingContextUsage = undefined;
      sessionCwd = null;
    },
  });
}
