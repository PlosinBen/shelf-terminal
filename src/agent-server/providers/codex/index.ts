import { ownConversationRestore } from '../conversation-restore';
import { SHELF_MCP_SERVER_NAME } from '@shared/mcp';
import { CONSULTANT_ROLE, type AgentSessionRole } from '@shared/agent-consultation';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import { codexWorkerPermission } from '@shared/codex-worker-permission';
import { SKILL_PLUGIN } from '@shared/skill-commands';
import * as fs from 'node:fs';
import { SKILL_COMMAND_ERROR as SCE, SkillCommandFailure } from '@shared/skill-invocation';
import { resolveInvocationSkillPath } from '../skill-invocation';
import { resolveSkillsPluginRoot } from '../shared';
import { CodexNativeControls, CODEX_NATIVE_RPC } from './native-controls';
import { ConfigControlRejectedError } from '@shared/agent-config-control';
import { CODEX_PROVIDER } from '@shared/agent-providers';
import { PERMISSION_CONTROL_STRATEGIES } from '@shared/permission-controls';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { inputPromptForDispatch, modelInputPrompt } from '../../input-prompt';
import type { AgentAttachment } from '@shared/types';
import { parseSlashPrefix } from '@shared/slash-prefix';
import { codexConfigHome, codexEnv, resolveCodexCliCommand } from '../codex-shared/runtime';
import { driveDeviceCodeLogin, spawnCodexAppServerRpc, type LoginHandle, type LoginRpc } from '../codex-shared/app-server-login';
import { pickEffortLevels, type ModelCacheClient, type ProviderCapabilities, type SendFn, type ServerBackend } from '../types';
import { CONFIG_EDIT_KEYS, formatConfigAck, type ConfigEditKey } from '@shared/config-ack';
import { buildCodexRuntimeConfig } from './config';
import {
  CODEX_RATE_LIMITS_READ, CODEX_RATE_LIMITS_UPDATED, normalizeCodexAccountStatus,
  normalizeCodexRateLimits, redactCodexAccountText, refreshCodexAccountStatus,
} from './account-status';
import { spawnCodexAppServerClient, type CodexAppServerNotificationHandler } from './app-server-client';
import { CODEX_PLAN_UPDATED, summarizeTokenUsageForLog, translateCodexAppServerNotification } from './app-server-translate';
import { loadProjectedMcpServers, withoutBuiltinShelfMcp, type ParsedMcpConfig } from '../mcp-config';
import { getSharedShelfMcp } from '../../shelf-mcp';
import type { ShelfMcpEndpoint } from '@shared/shelf-mcp';
import { serverLog } from '../../server-logger';
import { unavailableWorktreePrefs, worktreePrefOptions } from '@shared/worktree-agent-prefs';

interface CodexAppServerLike {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  onNotification(method: string, handler: CodexAppServerNotificationHandler): void;
  onRequest?(method: string, handler: (params: unknown) => unknown | Promise<unknown>): void;
  close(): void;
  terminate(): Promise<void>;
}

interface CodexCatalog {
  models: ProviderCapabilities['models'];
  defaultModel?: string;
}

function catalogScope(env: NodeJS.ProcessEnv): string | undefined {
  const home = env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
  try {
    // A file-backed login can be scoped without parsing or sending credentials.
    // Unobservable credential stores fall through to live discovery.
    const auth = fs.statSync(path.join(home, 'auth.json'), { bigint: true });
    if (!auth.isFile()) return undefined;
    const configPath = path.join(home, 'config.toml');
    const config = fs.statSync(configPath, { bigint: true, throwIfNoEntry: false });
    if (config && (!config.isFile() || fs.readFileSync(configPath, 'utf8').includes('cli_auth_credentials_store'))) {
      return undefined;
    }
    return createHash('sha256').update(JSON.stringify([
      home, env.HOME, env.OPENAI_API_KEY, env.CODEX_API_KEY,
      env.OPENAI_BASE_URL, env.SHELF_CODEX_CLI_PATH,
      String(auth.dev), String(auth.ino), String(auth.mtimeNs), String(auth.ctimeNs), String(auth.size),
      config && [String(config.dev), String(config.ino), String(config.mtimeNs), String(config.ctimeNs), String(config.size)],
    ])).digest('hex');
  } catch {
    return undefined;
  }
}

function codexCatalogAccess(cache: ModelCacheClient | undefined, env: NodeJS.ProcessEnv, includeHidden: boolean) {
  const scope = cache && catalogScope(env);
  const key = (hidden: boolean) => `model-catalog:${scope}:${hidden ? 'all' : 'visible'}`;
  return {
    async read(model?: string): Promise<CodexCatalog | undefined> {
      if (!cache || !scope) return undefined;
      // A visible result can confirm a named model. Its absence does not rule out a hidden model.
      for (const hidden of includeHidden ? [true, false] : [false]) {
        const { hit, value } = await cache.get(key(hidden), CODEX_PROVIDER);
        const catalog = value as CodexCatalog | undefined;
        if (hit && catalog?.models.length && (!model || catalog.models.some(item => item.value === model))) {
          return catalogScope(env) === scope ? catalog : undefined;
        }
      }
      return undefined;
    },
    write(catalog: CodexCatalog): void {
      if (cache && scope && catalog.models.length && catalogScope(env) === scope) {
        cache.put(key(includeHidden), CODEX_PROVIDER, catalog);
      }
    },
  };
}

interface ApprovalResolution {
  allow: boolean;
  message?: string;
  scope?: 'once' | 'session';
  cancelled?: boolean;
}

const CODEX_SDK_SLASH_COMMANDS = [
  { name: 'status', description: 'Show current Codex session status' },
  { name: 'usage', description: 'Show Codex account usage and quota limits' },
  { name: 'mcp', description: 'List loaded MCP servers' },
  { name: 'skills', description: 'List loaded skills' },
  { name: 'skill', description: 'List loaded skills' },
  { name: 'compact', description: 'Compact Codex thread context' },
  { name: 'clear', description: 'Clear Codex session context' },
  { name: 'new', description: 'Start a new Codex thread for the next turn' },
  { name: 'review', description: 'Review uncommitted changes' },
  { name: 'diff', description: 'Show git diff to remote' },
  { name: 'goal', description: 'Get, set, or clear the current Codex goal' },
  { name: 'rename', description: 'Rename the current Codex thread' },
  { name: 'logout', description: 'Log out of the current Codex account' },
  { name: 'ps', description: 'List background Codex tasks' },
  { name: 'stop', description: 'Stop a background Codex task' },
  { name: 'clean', description: 'Clean completed background Codex tasks' },
] as const;

const CODEX_APP_SERVER_SLASH_COMMAND_NAMES = new Set<string>(CODEX_SDK_SLASH_COMMANDS.map((command) => command.name));
const UNSUPPORTED_APP_SERVER_SLASH_COMMANDS = new Set(['ps', 'stop', 'clean']);
const CODEX_STALE_THREAD_NOTICE = 'Previous Codex thread was unavailable; started a new thread.';
const CODEX_INTERRUPT_GRACE_MS = 1_000;
const CODEX_TURN_COMPLETION_LOG_LIMIT = 2_000;
const CODEX_RATE_LIMIT_LOG_LIMIT = 2_000;
const CODEX_RATE_LIMIT_BUCKET_LIMIT = 20;
export const CODEX_PLAN_LOG_TAG = 'codex-plan';
const HTTP_TOO_MANY_REQUESTS = 429;
const CODEX_TURN_STATUS = {
  completed: 'completed',
  interrupted: 'interrupted',
  failed: 'failed',
} as const;
const CODEX_AUTH_METHOD = {
  kind: 'oauth' as const,
  instructions: [{ label: 'Sign in with your ChatGPT account (device code)' }],
};

export interface CodexBackendDeps {
  spawnLoginRpc?: (env: NodeJS.ProcessEnv) => { rpc: LoginRpc };
  createAppServer?: (env: NodeJS.ProcessEnv) => CodexAppServerLike;
  getShelfMcp?: (role?: AgentSessionRole) => Promise<ShelfMcpEndpoint | null>;
  loadMcpServers?: (appId: string | undefined, env?: Record<string, string | undefined>) => ParsedMcpConfig;
  listBundledModels?: () => ProviderCapabilities['models'];
  refreshAccountStatus?: (
    cache: Parameters<NonNullable<ServerBackend['refreshAccountStatus']>>[0],
    send: SendFn,
    appId?: string,
  ) => Promise<void>;
}

export function codexHome(appId: string | undefined): string | undefined {
  const home = codexConfigHome(appId);
  return home ? path.join(path.dirname(home), `${CODEX_PROVIDER}-home`) : undefined;
}

export function codexSkillTarget(appId: string | undefined): string | undefined {
  const home = codexHome(appId);
  return home ? path.join(home, '.agents', 'skills') : undefined;
}

export function createCodexBackend(deps: CodexBackendDeps = {}): ServerBackend {
  let currentModel: string | undefined;
  let currentEffort: string | undefined;
  const nativeControls = new CodexNativeControls();
  let sessionSend: SendFn = () => {};
  let quotaRead: { client: CodexAppServerLike } | null = null;
  let latestQuotaAt: number | undefined;
  let nativeReady = false;
  let stoppedThread: { id: string; cwd: string } | undefined;
  let unconfirmedSetting: ConfigEditKey | undefined;
  let reconcileSetting: (() => void) | undefined;
  let restoringConversation: AbortController | undefined;
  let nativeCatalogLoaded = false;
  let models: ProviderCapabilities['models'] = [];
  let isAutopilotWorker = false;
  let isConsultant = false;
  let explicitPrefs: import('@shared/types').AgentPrefs = {};
  let lastAppId: string | undefined;
  let loginHandle: LoginHandle | null = null;
  let activeRun: symbol | null = null;
  let appServer: CodexAppServerLike | null = null;
  let appServerAppId: string | undefined;
  let appServerCatalogScope: string | undefined;
  let appServerInitialized = false;
  let activeSend: SendFn | null = null;
  let activeThreadId: string | null = null;
  let displayCwd: string | undefined;
  let activeTurnId: string | null = null;
  let retryPending = false;
  let resolveActiveTurn: (() => void) | null = null;
  const commandMetadataByItemId = new Map<string, { command?: string }>();
  const commandOutputByItemId = new Map<string, string>();
  const reasoningByItemId = new Map<string, string>();
  const pendingPermissionRequests = new Map<string, {
    resolve: (value: ApprovalResolution) => void;
    toolName: string;
  }>();
  const spawnLoginRpc = deps.spawnLoginRpc ?? ((env: NodeJS.ProcessEnv) => spawnCodexAppServerRpc(env));
  const createAppServer = deps.createAppServer ?? ((env: NodeJS.ProcessEnv) => spawnCodexAppServerClient(env).client);
  const getShelfMcp = deps.getShelfMcp ?? getSharedShelfMcp;
  let shelfMcpPromise: Promise<ShelfMcpEndpoint | null> | undefined;
  const resolveShelfMcp = () => shelfMcpPromise ??= getShelfMcp(isConsultant ? CONSULTANT_ROLE : undefined);
  const loadMcpServers = deps.loadMcpServers ?? loadProjectedMcpServers;
  const listBundledModels = deps.listBundledModels ?? listCodexBundledModels;
  const refreshAccount = deps.refreshAccountStatus ?? refreshCodexAccountStatus;

  async function ensureAppServer(appId: string | undefined, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<CodexAppServerLike> {
    if (appServer && appServerAppId !== appId) {
      latestQuotaAt = undefined;
      appServer.close();
      appServer = null;
      appServerInitialized = false;
    }
    if (!appServer) {
      const shelfMcp = await resolveShelfMcp();
      signal?.throwIfAborted();
      const mapped = buildCodexRuntimeConfig({ cwd: '', baseEnv: env, shelfMcp: shelfMcp ?? undefined });
      if (!mapped.ok) throw new Error(mapped.errors.join('; '));
      // Endpoint bootstrap is async. A concurrent caller may have completed
      // the spawn while this caller was waiting for the shared authorization.
      if (!appServer) {
        appServerCatalogScope = catalogScope(mapped.codexOptions.env);
        appServer = createAppServer(mapped.codexOptions.env);
        appServerAppId = appId;
        registerAppServerNotifications(appServer);
        registerAppServerRequests(appServer);
      }
    }
    if (!appServerInitialized) {
      await appServer.request('initialize', {
        capabilities: { experimentalApi: true },
        clientInfo: { name: 'shelf', version: '0.0.0', title: 'Shelf' },
      });
      signal?.throwIfAborted();
      appServerInitialized = true;
    }
    return appServer;
  }

  function registerAppServerNotifications(client: CodexAppServerLike): void {
    client.onNotification(CODEX_NATIVE_RPC.UPDATED, params => {
      if (appServer !== client) return;
      try { nativeControls.observe(params); } catch (error) { serverLog('error', 'codex-settings', String(error)); }
    });
    client.onNotification(CODEX_RATE_LIMITS_UPDATED, () => {
      void refreshNotifiedQuota(client);
    });
    const forward = (method: string) => {
      client.onNotification(method, (params) => {
        const payload = asRecord(params);
        const currentTurn = !!activeThreadId && !!activeTurnId
          && payload?.threadId === activeThreadId && payload.turnId === activeTurnId;
        if (method === 'error') {
          const willRetry = typeof payload?.willRetry === 'boolean' ? payload.willRetry : null;
          const trace = {
            threadId: stringValue(payload?.threadId) ?? null,
            turnId: stringValue(payload?.turnId) ?? null,
            activeThreadId, activeTurnId, willRetry, hasOutput: !!activeSend,
          };
          if (!currentTurn || !willRetry || !activeSend) {
            serverLog('debug', 'codex-app-server', 'retry notification skipped', trace);
            return;
          }
          const error = asRecord(payload.error);
          const attempt = /\b(?:reconnecting|retrying)\s*(?:\.\.\.|…)?\s*\(?([0-9]{1,3})\s*\/\s*([0-9]{1,3})\b/i.exec(stringValue(error?.message) ?? '');
          const reason = isRateLimitError(error) ? 'Rate limited · retrying' : 'Retrying request';
          retryPending = true;
          activeSend({ type: 'status', runningDetail: reason + (attempt ? ` (${attempt[1]}/${attempt[2]})` : '') });
          serverLog('debug', 'codex-app-server', 'retry notification forwarded', trace);
          return;
        }
        if (retryPending && currentTurn && (method.startsWith('item/') || method === CODEX_PLAN_UPDATED)) {
          retryPending = false;
          activeSend?.({ type: 'status', runningDetail: null });
        }
        const planPayload = method === CODEX_PLAN_UPDATED ? asRecord(params) : null;
        const planTrace = method === CODEX_PLAN_UPDATED ? {
          threadId: stringValue(planPayload?.threadId),
          turnId: stringValue(planPayload?.turnId),
          entryCount: Array.isArray(planPayload?.plan) ? planPayload.plan.length : null,
        } : null;
        if (planTrace) serverLog('debug', CODEX_PLAN_LOG_TAG, 'received', planTrace);
        if (method === 'turn/started') {
          retryPending = false;
          activeTurnId = stringValue(asRecord(asRecord(params)?.turn)?.id) ?? activeTurnId;
          commandMetadataByItemId.clear();
          commandOutputByItemId.clear();
          reasoningByItemId.clear();
        }
        if (method === 'turn/completed') {
          handleTurnCompleted(client, params);
          return;
        }
        if (method === 'thread/tokenUsage/updated') logTokenUsageUpdate(params);
        if (!activeSend) {
          if (planTrace) serverLog('debug', CODEX_PLAN_LOG_TAG, 'dropped: no output sink', planTrace);
          return;
        }
        if (method === 'item/commandExecution/outputDelta') {
          const message = translateCommandOutputDelta(params);
          if (message) activeSend(message);
          return;
        }
        if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
          const message = translateReasoningDelta(params);
          logReasoningNotification(method, params, message ? [message] : []);
          if (message) activeSend(message);
          return;
        }
        const translatedParams = method === 'item/started' || method === 'item/updated' || method === 'item/completed'
          ? carryAppServerItemState(params)
          : params;
        const messages = translateCodexAppServerNotification(method, translatedParams, { cwd: displayCwd });
        if (planTrace && messages.length === 0) serverLog('debug', CODEX_PLAN_LOG_TAG, 'rejected', planTrace);
        if (method === 'item/started' || method === 'item/updated' || method === 'item/completed') {
          logReasoningNotification(method, translatedParams, messages);
        }
        for (const message of messages) {
          activeSend(message);
          if (planTrace && message.type === 'plan') {
            serverLog('debug', CODEX_PLAN_LOG_TAG, 'output', { ...planTrace, contentLength: message.content.length });
          }
        }
      });
    };
    for (const method of [
      'error',
      'thread/status/changed',
      'turn/started',
      'turn/completed',
      CODEX_PLAN_UPDATED,
      'item/started',
      'item/updated',
      'item/completed',
      'item/agentMessage/delta',
      'item/commandExecution/outputDelta',
      'item/reasoning/summaryTextDelta',
      'item/reasoning/textDelta',
      'item/reasoning/summaryPartAdded',
      'thread/tokenUsage/updated',
      'mcpServer/startupStatus/updated',
    ]) {
      forward(method);
    }
  }

  async function refreshNotifiedQuota(client: CodexAppServerLike): Promise<void> {
    if (client !== appServer || quotaRead?.client === client) return;
    const request = { client };
    quotaRead = request;
    const send = sessionSend;
    const accountQuotaAt = Date.now();
    try {
      // A rolling notification can omit windows and other buckets. Read the
      // complete snapshot before publishing an account-wide replacement.
      const raw = await client.request(CODEX_RATE_LIMITS_READ);
      if (client !== appServer || quotaRead !== request || accountQuotaAt < (latestQuotaAt ?? 0)) return;
      const rateLimits = normalizeCodexRateLimits(raw);
      if (!rateLimits.length) return;
      latestQuotaAt = accountQuotaAt;
      send({ type: 'status', rateLimits, accountQuotaAt });
    } catch (err) {
      serverLog('warn', 'codex-account', `notification refresh failed: ${redactCodexAccountText(String(err))}`);
    } finally {
      if (quotaRead === request) quotaRead = null;
    }
  }

  function handleTurnCompleted(client: CodexAppServerLike, params: unknown): void {
    const payload = asRecord(params);
    const turn = asRecord(payload?.turn);
    const threadId = stringValue(payload?.threadId ?? payload?.thread_id) ?? '<unknown>';
    const turnId = stringValue(turn?.id) ?? '<unknown>';
    const status = stringValue(turn?.status) ?? '<missing>';
    const durationMs = numberValue(turn?.durationMs ?? turn?.duration_ms);
    const error = asRecord(turn?.error);
    const activeThread = activeThreadId ?? '<none>';
    const activeTurn = activeTurnId ?? '<none>';
    const details = error
      ? ` error=${redactCodexAccountText(formatJsonForLog(error)).slice(0, CODEX_TURN_COMPLETION_LOG_LIMIT)}`
      : '';
    const summary = `turn/completed thread=${threadId} turn=${turnId} status=${status} durationMs=${durationMs ?? '<unknown>'} activeThread=${activeThread} activeTurn=${activeTurn}${details}`;

    if (status === CODEX_TURN_STATUS.completed || status === CODEX_TURN_STATUS.interrupted) {
      serverLog('debug', 'codex-app-server', summary);
    } else if (status === CODEX_TURN_STATUS.failed) {
      serverLog('error', 'codex-app-server', summary);
      const message = stringValue(error?.message) ?? 'app-server turn failed without an error message';
      activeSend?.({ type: 'error', error: `codex: ${redactCodexAccountText(message)}` });
      if (isRateLimitError(error)) {
        // Diagnostics must not delay turn settlement or change retry behavior.
        void logFreshRateLimitSnapshot(client, threadId, turnId);
      }
    } else {
      serverLog('error', 'codex-app-server', summary);
      activeSend?.({
        type: 'error',
        error: `codex: app-server turn/completed returned invalid status ${redactCodexAccountText(status)}`,
      });
    }

    resolveActiveTurn?.();
  }

  async function logFreshRateLimitSnapshot(
    client: CodexAppServerLike,
    threadId: string,
    turnId: string,
  ): Promise<void> {
    try {
      const raw = await client.request(CODEX_RATE_LIMITS_READ);
      const buckets = summarizeRateLimitBucketsForLog(raw);
      const encoded = redactCodexAccountText(formatJsonForLog(buckets)).slice(0, CODEX_RATE_LIMIT_LOG_LIMIT);
      serverLog('warn', 'codex-app-server', `rate-limit snapshot thread=${threadId} turn=${turnId} buckets=${encoded}`);
    } catch (err) {
      const message = redactCodexAccountText((err as Error)?.message ?? String(err)).slice(0, CODEX_RATE_LIMIT_LOG_LIMIT);
      serverLog('warn', 'codex-app-server', `rate-limit snapshot read failed thread=${threadId} turn=${turnId} error=${message}`);
    }
  }

  function translateReasoningDelta(params: unknown): Parameters<SendFn>[0] | null {
    const p = asRecord(params);
    const itemId = stringValue(p?.itemId ?? p?.item_id);
    const delta = stringValue(p?.delta);
    if (!itemId || delta == null) return null;
    const text = `${reasoningByItemId.get(itemId) ?? ''}${delta}`;
    reasoningByItemId.set(itemId, text);
    if (!text.trim()) return null;
    return {
      type: 'message',
      msgId: itemId,
      msgType: 'fold_text',
      label: 'Reasoning',
      body: { content: redactCodexAccountText(text), tone: 'muted' },
    };
  }

  function logReasoningNotification(method: string, params: unknown, messages: Parameters<SendFn>[0][]): void {
    const item = asRecord(asRecord(params)?.item) ?? asRecord(params);
    const itemType = stringValue(item?.type);
    const isReasoningDelta = method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta';
    if (itemType !== 'reasoning' && !isReasoningDelta) return;
    const itemId = stringValue(item?.id ?? item?.itemId ?? item?.item_id) ?? '<unknown>';
    const delta = stringValue(item?.delta);
    const reasoningSummary = asArray(item?.summary).map(stringValue).filter((value): value is string => !!value).join('');
    const reasoningContent = asArray(item?.content).map(stringValue).filter((value): value is string => !!value).join('');
    const route = messages.map((message) => {
      if (message.type === 'message') return message.msgType;
      if (message.type === 'stream') return `stream:${message.streamType}`;
      return message.type;
    }).join(',') || 'ignored';
    serverLog(
      'debug',
      'codex-app-server',
      `reasoning-notification method=${method} itemId=${itemId} route=${route} deltaLen=${delta?.length ?? 0} reasoningLen=${reasoningSummary.length + reasoningContent.length}`,
    );
  }

  function translateCommandOutputDelta(params: unknown): Parameters<SendFn>[0] | null {
    const p = asRecord(params);
    const itemId = stringValue(p?.itemId ?? p?.item_id);
    const delta = stringValue(p?.delta);
    if (!itemId || delta == null) return null;
    const output = `${commandOutputByItemId.get(itemId) ?? ''}${delta}`;
    commandOutputByItemId.set(itemId, output);
    const meta = commandMetadataByItemId.get(itemId);
    return {
      type: 'message',
      msgId: itemId,
      msgType: 'fold_code',
      label: 'Command',
      ...(meta?.command ? { subtitle: redactCodexAccountText(meta.command) } : {}),
      body: { content: redactCodexAccountText(output) },
    };
  }

  function carryAppServerItemState(params: unknown): unknown {
    const outer = asRecord(params);
    const item = asRecord(outer?.item);
    if (!outer || !item) return params;
    const itemType = stringValue(item.type);
    const itemId = stringValue(item.id);
    if (!itemId) return params;
    if (itemType === 'reasoning') {
      const carried = reasoningByItemId.get(itemId);
      if (!carried) return params;
      return {
        ...outer,
        item: {
          ...item,
          summary: [carried],
        },
      };
    }
    if (itemType !== 'commandExecution' && itemType !== 'command_execution') return params;
    const command = stringValue(item.command);
    if (command) commandMetadataByItemId.set(itemId, { command });
    const aggregate = stringValue(item.aggregatedOutput ?? item.aggregated_output);
    if (aggregate) commandOutputByItemId.set(itemId, aggregate);
    const carried = commandOutputByItemId.get(itemId);
    if (!carried || aggregate) return params;
    return {
      ...outer,
      item: {
        ...item,
        aggregatedOutput: carried,
      },
    };
  }

  function registerAppServerRequests(client: CodexAppServerLike): void {
    if (!client.onRequest) {
      serverLog('warn', 'codex-app-server', 'app-server client does not support server request handlers');
      return;
    }
    client.onRequest('item/commandExecution/requestApproval', (params) => handleCommandApprovalRequest(params));
    client.onRequest('item/fileChange/requestApproval', (params) => handleFileChangeApprovalRequest(params));
    client.onRequest('item/permissions/requestApproval', (params) => handlePermissionProfileApprovalRequest(params));
    client.onRequest('execCommandApproval', (params) => handleLegacyExecApprovalRequest(params));
    client.onRequest('applyPatchApproval', (params) => handleLegacyApplyPatchApprovalRequest(params));
    client.onRequest('mcpServer/elicitation/request', (params) => {
      serverLog('warn', 'codex-app-server', `unsupported MCP elicitation request: ${redactCodexAccountText(formatJsonForLog(summarizeApprovalInput(params)).slice(0, 500))}`);
      return { action: 'cancel', content: null, _meta: null };
    });
  }

  async function handleCommandApprovalRequest(params: unknown): Promise<Record<string, unknown>> {
    const p = asRecord(params);
    const toolUseId = stringValue(p?.approvalId) ?? stringValue(p?.itemId) ?? `codex-approval-${randomUUID()}`;
    const command = stringValue(p?.command) ?? 'command';
    const resolution = await requestPermission(toolUseId, 'Command', {
      command,
      cwd: stringValue(p?.cwd),
      reason: stringValue(p?.reason),
      commandActions: asArray(p?.commandActions),
    });
    return { decision: resolutionToAppServerDecision(resolution) };
  }

  async function handleFileChangeApprovalRequest(params: unknown): Promise<Record<string, unknown>> {
    const p = asRecord(params);
    const toolUseId = stringValue(p?.itemId) ?? `codex-file-approval-${randomUUID()}`;
    const resolution = await requestPermission(toolUseId, 'File changes', {
      reason: stringValue(p?.reason),
      grantRoot: stringValue(p?.grantRoot),
    });
    return { decision: resolutionToAppServerDecision(resolution) };
  }

  async function handlePermissionProfileApprovalRequest(params: unknown): Promise<Record<string, unknown>> {
    const p = asRecord(params);
    const permissions = asRecord(p?.permissions) ?? {};
    const toolUseId = stringValue(p?.itemId) ?? `codex-permission-approval-${randomUUID()}`;
    const resolution = await requestPermission(toolUseId, 'Permissions', {
      cwd: stringValue(p?.cwd),
      reason: stringValue(p?.reason),
      permissions,
    });
    if (!resolution.allow) return { permissions: {}, scope: 'turn', strictAutoReview: true };
    const granted: Record<string, unknown> = {};
    if (permissions.network) granted.network = permissions.network;
    if (permissions.fileSystem) granted.fileSystem = permissions.fileSystem;
    return { permissions: granted, scope: resolution.scope === 'session' ? 'session' : 'turn', strictAutoReview: false };
  }

  async function handleLegacyExecApprovalRequest(params: unknown): Promise<Record<string, unknown>> {
    const p = asRecord(params);
    const command = asArray(p?.command).map((part) => String(part)).join(' ') || 'command';
    const toolUseId = stringValue(p?.approvalId) ?? stringValue(p?.callId) ?? `codex-exec-approval-${randomUUID()}`;
    const resolution = await requestPermission(toolUseId, 'Command', {
      command,
      cwd: stringValue(p?.cwd),
      reason: stringValue(p?.reason),
      parsedCmd: asArray(p?.parsedCmd),
    });
    return { decision: resolutionToLegacyReviewDecision(resolution) };
  }

  async function handleLegacyApplyPatchApprovalRequest(params: unknown): Promise<Record<string, unknown>> {
    const p = asRecord(params);
    const toolUseId = stringValue(p?.callId) ?? `codex-patch-approval-${randomUUID()}`;
    const resolution = await requestPermission(toolUseId, 'File changes', {
      reason: stringValue(p?.reason),
      grantRoot: stringValue(p?.grantRoot),
      fileChanges: asRecord(p?.fileChanges) ?? {},
    });
    return { decision: resolutionToLegacyReviewDecision(resolution) };
  }

  function requestPermission(toolUseId: string, toolName: string, input: Record<string, unknown>): Promise<ApprovalResolution> {
    if (isConsultant) return Promise.resolve({ allow: false });
    if (!activeSend) {
      serverLog('warn', 'codex-app-server', `approval requested without active turn: ${toolName} ${toolUseId}`);
      return Promise.resolve({ allow: false, cancelled: true });
    }
    if (pendingPermissionRequests.has(toolUseId)) {
      serverLog('warn', 'codex-app-server', `duplicate approval id from app-server: ${toolUseId}`);
      return Promise.resolve({ allow: false, cancelled: true });
    }
    activeSend({ type: 'permission_request', toolUseId, toolName, input });
    return new Promise((resolve) => {
      pendingPermissionRequests.set(toolUseId, { resolve, toolName });
    });
  }

  function resolutionToAppServerDecision(resolution: ApprovalResolution): string {
    if (resolution.cancelled) return 'cancel';
    if (!resolution.allow) return 'decline';
    return resolution.scope === 'session' ? 'acceptForSession' : 'accept';
  }

  function resolutionToLegacyReviewDecision(resolution: ApprovalResolution): unknown {
    if (resolution.cancelled) return 'abort';
    if (!resolution.allow) return { denied: { rejection: resolution.message ?? 'Denied by user' } };
    return resolution.scope === 'session' ? 'approved_for_session' : 'approved';
  }

  function logTokenUsageUpdate(params: unknown): void {
    const p = asRecord(params);
    const summary = summarizeTokenUsageForLog(p?.tokenUsage ?? p?.token_usage ?? p);
    if (!summary) {
      serverLog('debug', 'codex-app-server', 'tokenUsage update without displayable context values');
      return;
    }
    const threadId = stringValue(p?.threadId ?? p?.thread_id) ?? activeThreadId ?? '<unknown>';
    const executionId = stringValue(p?.executionId ?? p?.turn_id) ?? activeTurnId ?? '<unknown>';
    serverLog(
      'info',
      'codex-app-server',
      `tokenUsage thread=${threadId} turn=${executionId} cumulativeTotalTokens=${summary.cumulativeTotalTokens ?? 'null'} lastInputTokens=${summary.lastInputTokens ?? 'null'} lastTotalTokens=${summary.lastTotalTokens ?? 'null'} modelContextWindow=${summary.modelContextWindow} cumulativePercent=${summary.cumulativePercent ?? 'null'} lastPercent=${summary.lastPercent ?? 'null'}`,
    );
  }

  function buildCapabilities(confirmedPrefs: import('@shared/types').AgentPrefs = {}): ProviderCapabilities {
    return { appSkillCommands: { available: true }, models, permissionModes: [], slashCommands: [...CODEX_SDK_SLASH_COMMANDS],
      ...nativeControls.capabilities(), confirmedPrefs };
  }

  async function applyConfigEdit(key: ConfigEditKey, value: string, send: SendFn, acknowledge = true, signal?: AbortSignal): Promise<void> {
    if (isConsultant && key !== CONFIG_EDIT_KEYS.MODEL && key !== CONFIG_EDIT_KEYS.EFFORT) {
      throw new ConfigControlRejectedError('Codex consultant permissions are locked');
    }
    if (!appServer || !nativeReady) throw new Error('Codex settings are not initialized');
    const owner = appServer;
    signal?.throwIfAborted();
    const changed = await nativeControls.apply(owner, key, value);
    signal?.throwIfAborted();
    if (appServer !== owner) throw new Error('Codex connection changed during configuration');
    if (!changed) { if (!acknowledge) send({ type: 'capabilities', ...buildCapabilities() }); return; }
    explicitPrefs = { ...explicitPrefs, [key]: value };
    currentModel = nativeControls.value(CONFIG_EDIT_KEYS.MODEL);
    currentEffort = nativeControls.value(CONFIG_EDIT_KEYS.EFFORT);
    send({ type: 'capabilities', ...buildCapabilities({ [key]: value }) });
    if (acknowledge) send({ type: 'message', msgId: `m-${randomUUID().slice(0, 8)}`, msgType: 'system', content: formatConfigAck(key, value) });
  }

  return ownConversationRestore({
    bindSessionSend(send): void { sessionSend = send; },
    configRequiresIdle(key) {
      if (key === CONFIG_EDIT_KEYS.PERMISSION_MODE) throw new Error('Codex requires native configuration keys');
      return true;
    },
    async configure(edit, send, signal) {
      nativeControls.assertUsable();
      // Direct-control rejection must not replace initialization recovery metadata.
      try { nativeControls.validate(edit.key, edit.value); }
      catch (error) { throw new ConfigControlRejectedError(error instanceof Error ? error.message : String(error)); }
      unconfirmedSetting = edit.key;
      try {
        await applyConfigEdit(edit.key, edit.value, send, false, signal);
        unconfirmedSetting = undefined;
      } catch (error) {
        if (error instanceof ConfigControlRejectedError) unconfirmedSetting = undefined;
        throw error;
      }
    },
    async query(input, send): Promise<void> {
      if (activeRun) {
        send({ type: 'error', error: 'codex: a turn is already running' });
        send({ type: 'status', state: 'idle' });
        return;
      }
      if (input.appId) lastAppId = input.appId;
      const runId = Symbol('codex-app-server-run');
      activeRun = runId;
      activeSend = send;
      try {
        if (input.configEdit) {
          await applyConfigEdit(input.configEdit.key, input.configEdit.value, send);
          return;
        }

        const slash = input.invocation ? null : parseSlashPrefix(inputPromptForDispatch(input));
        if (slash && (slash.cmd === 'model' || slash.cmd === 'effort' || slash.cmd === 'permission')) {
          if (!slash.args) {
            send({ type: 'status', state: 'streaming' });
            send({ type: 'message', msgId: mintSlashMsgId(), msgType: 'error', content: `Usage: /${slash.cmd} <value>` });
            return;
          }
          const key: ConfigEditKey = slash.cmd === 'permission' ? CONFIG_EDIT_KEYS.NATIVE_PERMISSION : slash.cmd;
          await applyConfigEdit(key, slash.args, send);
          return;
        }

        if (isConsultant && (slash?.cmd === 'logout' || slash?.cmd === 'goal')) {
          throw new Error(`/${slash.cmd} is unavailable in a read-only consultation`);
        }

        if (slash && CODEX_APP_SERVER_SLASH_COMMAND_NAMES.has(slash.cmd)) {
          send({ type: 'status', state: 'streaming' });
          const baseEnv = codexEnv(input.appId);
          const sdkHome = codexHome(input.appId);
          if (sdkHome) baseEnv.HOME = sdkHome;
          const client = await ensureAppServer(input.appId, baseEnv);
          if (slash.cmd === 'status') {
            sendSlashMessage(send, 'reply', formatCodexAppServerStatusCard(input, activeThreadId, {
              model: currentModel,
              effort: currentEffort,
              permissionMode: nativeControls.value(CONFIG_EDIT_KEYS.NATIVE_PERMISSION),
            }));
            return;
          }
          if (slash.cmd === 'usage') {
            const [rateLimits, usage] = await Promise.all([
              client.request(CODEX_RATE_LIMITS_READ),
              client.request('account/usage/read'),
            ]);
            sendSlashMessage(send, 'reply', formatCodexAppServerUsageCard(rateLimits, usage));
            return;
          }
          if (slash.cmd === 'mcp') {
            const content = formatCodexAppServerMcpCard(await client.request('mcpServerStatus/list', activeThreadId ? { threadId: activeThreadId } : {}));
            sendSlashMessage(send, 'reply', content);
            return;
          }
          if (slash.cmd === 'skills' || slash.cmd === 'skill') {
            sendSlashMessage(send, 'reply', formatCodexAppServerSkillsCard(await client.request('skills/list', { cwds: [input.cwd], forceReload: false })));
            return;
          }
          if (slash.cmd === 'clear' || slash.cmd === 'new') {
            activeThreadId = null;
            send({ type: 'context_patch', patch: { lastSdkSessionId: null } });
            sendSlashMessage(send, 'system', slash.cmd === 'new' ? 'Started a new Codex thread for the next turn.' : 'Cleared Codex app-server session context.');
            return;
          }
          if (slash.cmd === 'diff') {
            sendSlashMessage(send, 'reply', formatCodexAppServerDiffCard(await client.request('gitDiffToRemote', { cwd: input.cwd })));
            return;
          }
          if (slash.cmd === 'logout') {
            await client.request('account/logout');
            latestQuotaAt = undefined;
            quotaRead = null;
            send({ type: 'status', accountChanged: true, rateLimits: [], credits: null });
            activeThreadId = null;
            send({ type: 'context_patch', patch: { lastSdkSessionId: null } });
            sendSlashMessage(send, 'system', 'Logged out of Codex.');
            return;
          }
          if (UNSUPPORTED_APP_SERVER_SLASH_COMMANDS.has(slash.cmd)) {
            sendSlashMessage(send, 'error', `/${slash.cmd} is not available through the current Codex app-server schema yet.`);
            return;
          }
          const threadId = await ensureThread(client, input, send, baseEnv);
          if (slash.cmd === 'compact') {
            await waitForTurnCompletion(() => client.request('thread/compact/start', { threadId }));
            return;
          }
          if (slash.cmd === 'review') {
            await waitForTurnCompletion(() => client.request('review/start', { threadId, target: { type: 'uncommittedChanges' } }));
            return;
          }
          if (slash.cmd === 'goal') {
            await handleGoalSlash(client, threadId, slash.args, send);
            return;
          }
          if (slash.cmd === 'rename') {
            if (!slash.args) {
              sendSlashMessage(send, 'error', 'Usage: /rename <thread name>');
              return;
            }
            await client.request('thread/name/set', { threadId, name: slash.args });
            sendSlashMessage(send, 'system', `Renamed Codex thread to "${redactCodexAccountText(slash.args)}".`);
            return;
          }
          return;
        }

        const baseEnv = codexEnv(input.appId);
        const sdkHome = codexHome(input.appId);
        if (sdkHome) baseEnv.HOME = sdkHome;
        const client = await ensureAppServer(input.appId, baseEnv);
        let selectedSkillPath: string | undefined;
        let selectedSkillName: string | undefined;
        if (input.invocation) {
          selectedSkillPath = resolveInvocationSkillPath(input.invocation, resolveSkillsPluginRoot(input.appId));
          const listed = asRecord(await client.request('skills/list', { cwds: [input.cwd], forceReload: true }));
          const matches = asArray(listed?.data).flatMap(group => asArray(asRecord(group)?.skills)).filter(raw => {
            const skill = asRecord(raw);
            if ((skill?.name !== input.invocation!.skillName && skill?.name !== `${SKILL_PLUGIN.NAME}:${input.invocation!.skillName}`) || skill?.enabled !== true || typeof skill.path !== 'string' || !path.isAbsolute(skill.path)) return false;
            try { return fs.realpathSync(skill.path) === selectedSkillPath; }
            catch { return false; } // An unresolvable native path cannot identify the target.
          });
          if (matches.length !== 1) {
            const groups = asArray(listed?.data).map(raw => {
              const group = asRecord(raw);
              return { errors: group?.errors, candidates: asArray(group?.skills).map(rawSkill => {
                const skill = asRecord(rawSkill);
                return { name: skill?.name, path: skill?.path, enabled: skill?.enabled };
              }) };
            });
            serverLog('error', 'skill-invocation', `Native skill source mismatch binding=${input.invocation.bindingId} expected=${selectedSkillPath}`, JSON.stringify(groups));
            throw new SkillCommandFailure(SCE.SOURCE, 'Codex did not advertise the enabled app skill at its exact path');
          }
          selectedSkillName = stringValue(asRecord(matches[0])?.name) ?? undefined;
        }
        const threadId = await ensureThread(client, input, send, baseEnv);
        await waitForTurnCompletion(async () => {
          const prompt = input.invocation ? `$${selectedSkillName}${input.invocation.args ? ` ${input.invocation.args}` : ''}` : modelInputPrompt(input);
          const turnInput = toCodexAppServerInput(prompt, input.images, input.attachments);
          if (input.invocation) {
            resolveInvocationSkillPath(input.invocation, resolveSkillsPluginRoot(input.appId));
            turnInput.push({ type: 'skill', name: selectedSkillName, path: selectedSkillPath });
          }
          let start: Promise<unknown>;
          input.bindWorkInterrupt?.(async () => {
            const turnId = stringValue(asRecord(asRecord(await start)?.turn)?.id);
            if (!turnId || activeRun !== runId) throw new Error('The assigned Codex turn is no longer active');
            await client.request('turn/interrupt', { threadId, turnId });
          });
          start = client.request('turn/start', {
            threadId,
            clientUserMessageId: `shelf-${randomUUID()}`,
            input: turnInput,
            ...turnOverrides(input),
          });
          activeTurnId = stringValue(asRecord(asRecord(await start)?.turn)?.id) ?? activeTurnId;
        });
      } catch (err) {
        if (input.invocation) serverLog('error', 'skill-invocation', `bindingId=${input.invocation.bindingId} skill=${input.invocation.skillName} msgId=${input.inputMessage?.msgId}: ${String(err)}`);
        send({ type: 'error', error: `codex: ${(err as Error)?.message ?? String(err)}` });
      } finally {
        if (activeRun === runId) {
          activeRun = null;
          activeSend = null;
          resolveActiveTurn = null;
          activeTurnId = null;
        }
        send({ type: 'status', state: 'idle' });
      }
    },

    async queryPreferenceOptions({ cwd, appId, signal }, draft, cache) {
      const env = codexEnv(appId);
      const home = codexHome(appId);
      if (home) env.HOME = home;
      const catalogAccess = codexCatalogAccess(cache, env, !!draft.model);
      if (draft.model) {
        const cached = await catalogAccess.read(draft.model);
        signal.throwIfAborted();
        if (cached) return catalogPreferenceOptions(cached, draft.model, true);
      }

      signal.throwIfAborted();
      const client = createAppServer(env);
      const close = () => client.close();
      signal.addEventListener('abort', close, { once: true });
      try {
        await client.request('initialize', {
          capabilities: { experimentalApi: true },
          clientInfo: { name: 'shelf', version: '0.0.0', title: 'Shelf' },
        });
        if (codexAuthRequired(await client.request('account/read', { refreshToken: false }))) {
          return unavailableWorktreePrefs('Sign in to Codex to see options.', 'auth-required');
        }
        const cached = draft.model ? undefined : await catalogAccess.read();
        const catalog = cached ?? await listAppServerModels(client, !!draft.model);
        if (!cached) catalogAccess.write(catalog);
        let selectedModel = draft.model;
        if (!selectedModel) {
          try {
            const config = asRecord(asRecord(await client.request(CODEX_NATIVE_RPC.CONFIG_READ, { cwd, includeLayers: false }))?.config);
            if (config) selectedModel = stringValue(config.model) ?? catalog.defaultModel ?? currentModel;
          } catch (error) {
            serverLog('warn', 'codex-app-server', `Could not read the preview default model: ${String(error)}`);
          }
        }
        return catalogPreferenceOptions(catalog, selectedModel, !!draft.model);
      } finally {
        signal.removeEventListener('abort', close);
        close();
      }
    },

    async gatherCapabilities(
      _cwd,
      _sessionId,
      intent,
      cache,
      appId,
      restoreContext,
      worktreePrefs,
      role,
      restoreConversation,
    ): Promise<ProviderCapabilities> {
      displayCwd = _cwd;
      if (appId) lastAppId = appId;
      if (!nativeReady && intent?.model) currentModel = intent.model;
      if (!nativeReady && intent?.effort) currentEffort = intent.effort;
      isConsultant = role === CONSULTANT_ROLE;
      isAutopilotWorker = role === AUTOPILOT_WORKER_ROLE;
      const enforcedPrefs = isConsultant ? { nativePermission: ':read-only', nativeApproval: 'never' } : isAutopilotWorker
        ? { nativePermission: codexWorkerPermission(intent?.nativePermission), nativeApproval: 'never' }
        : undefined;
      if (!nativeReady || intent) explicitPrefs = { ...intent, ...enforcedPrefs };
      const baseEnv = codexEnv(appId);
      const sdkHome = codexHome(appId);
      if (sdkHome) baseEnv.HOME = sdkHome;
      const includeHidden = !!worktreePrefs?.model;
      const client = await ensureAppServer(appId, baseEnv);
      const authState = await client.request('account/read', { refreshToken: false });
      if (codexAuthRequired(authState)) {
        return {
          models: [],
          permissionModes: [],
          permissionControl: { strategy: PERMISSION_CONTROL_STRATEGIES.NATIVE },
          effortLevels: [],
          slashCommands: [],
          authRequired: true,
          authMethod: CODEX_AUTH_METHOD,
        };
      }
      if (nativeReady) {
        if (enforcedPrefs) {
          await nativeControls.apply(client, CONFIG_EDIT_KEYS.NATIVE_PERMISSION, enforcedPrefs.nativePermission);
          await nativeControls.apply(client, CONFIG_EDIT_KEYS.NATIVE_APPROVAL, enforcedPrefs.nativeApproval);
        }
        return buildCapabilities();
      }
      const catalogAccess = codexCatalogAccess(
        appServerCatalogScope === catalogScope(baseEnv) ? cache : undefined,
        baseEnv,
        includeHidden,
      );
      try {
        const cached = await catalogAccess.read(worktreePrefs?.model ?? intent?.model);
        const catalog = cached ?? await listAppServerModels(client, includeHidden);
        if (!cached) catalogAccess.write(catalog);
        models = [...catalog.models];
        currentModel ??= catalog.defaultModel;
      }
      catch (err) {
        serverLog('warn', 'codex-app-server', `model/list failed; using bundled fallback: ${String(err)}`);
        models = listBundledModels();
      }
      await nativeControls.load(client, _cwd, models);
      nativeCatalogLoaded = true;
      for (const key of [CONFIG_EDIT_KEYS.MODEL, CONFIG_EDIT_KEYS.NATIVE_PERMISSION, CONFIG_EDIT_KEYS.NATIVE_APPROVAL, CONFIG_EDIT_KEYS.NATIVE_MODE]) {
        if (explicitPrefs[key] !== undefined) nativeControls.validate(key, explicitPrefs[key]);
      }
      await ensureThread(client, { cwd: _cwd, prompt: '', appId, restoreContext }, sessionSend, baseEnv, worktreePrefs?.effort, undefined, restoreConversation);
      currentModel = nativeControls.value(CONFIG_EDIT_KEYS.MODEL);
      currentEffort = nativeControls.value(CONFIG_EDIT_KEYS.EFFORT);
      nativeReady = true;
      return buildCapabilities();
    },

    resolvePermission(toolUseId, allow, message, scope): void {
      const pending = pendingPermissionRequests.get(toolUseId);
      if (!pending) {
        serverLog('warn', 'codex-app-server', `resolvePermission for unknown approval id: ${toolUseId}`);
        return;
      }
      pendingPermissionRequests.delete(toolUseId);
      pending.resolve({ allow, message, scope });
    },

    startLogin(_cwd: string, send: SendFn): void {
      loginHandle?.cancel();
      const { rpc } = spawnLoginRpc(codexEnv(lastAppId));
      loginHandle = driveDeviceCodeLogin(rpc, send);
    },

    cancelLogin(): void {
      loginHandle?.cancel();
      loginHandle = null;
    },

    skillTarget(appId): string | undefined {
      return codexSkillTarget(appId);
    },

    refreshAccountStatus(cache, send, appId): Promise<void> {
      return refreshAccount(cache, event => {
        if (event.type === 'status' && event.accountQuotaAt !== undefined) {
          if (event.accountQuotaAt < (latestQuotaAt ?? 0)) return;
          latestQuotaAt = event.accountQuotaAt;
        }
        send(event);
      }, appId);
    },

    configHome(appId): string | undefined {
      return codexConfigHome(appId);
    },

    onConfigurationReadback(key, reconcile) {
      unconfirmedSetting = key;
      reconcileSetting = reconcile;
    },

    async stop(): Promise<void> {
      if (stoppedThread) return; // A manual recovery retry has no turn to interrupt.
      const client = appServer;
      if (!client) throw new Error('codex stop failed: no app-server session');
      if (activeThreadId && activeTurnId) {
        await requestCodexInterrupt(client, activeThreadId, activeTurnId);
      }
      try {
        await client.terminate();
      } catch (err) {
        const message = (err as Error)?.message ?? String(err);
        serverLog('error', 'codex-app-server', `force-close after stop failed: ${message}`);
        throw new Error(`codex stop failed: could not close app-server: ${message}`);
      }
      if (appServer === client) {
        if (nativeReady && activeThreadId && displayCwd) stoppedThread = { id: activeThreadId, cwd: displayCwd };
        appServer = null;
        appServerAppId = undefined;
        appServerInitialized = false;
        nativeReady = false;
        nativeControls.dispose();
        activeThreadId = null;
        activeTurnId = null;
      }
      for (const [toolUseId, pending] of pendingPermissionRequests) {
        serverLog('warn', 'codex-app-server', `cancelling approval during stop: ${toolUseId} (${pending.toolName})`);
        pending.resolve({ allow: false, cancelled: true });
      }
      pendingPermissionRequests.clear();
      resolveActiveTurn?.();
    },

    hasStoppedConversation: () => stoppedThread !== undefined,

    async restoreStoppedConversation(): Promise<void> {
      const stopped = stoppedThread;
      if (!stopped) return;
      const env = codexEnv(lastAppId);
      const sdkHome = codexHome(lastAppId);
      if (sdkHome) env.HOME = sdkHome;
      let client: CodexAppServerLike | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const recovery = new AbortController();
      restoringConversation = recovery;
      const recover = async () => {
        client = await ensureAppServer(lastAppId, env, recovery.signal);
        const auth = await client.request('account/read', { refreshToken: false });
        recovery.signal.throwIfAborted();
        if (codexAuthRequired(auth)) {
          sessionSend({ type: 'auth_required', provider: 'Codex' });
          throw new Error('Codex sign-in is required');
        }
        const key = unconfirmedSetting;
        await ensureThread(client, {
          cwd: stopped.cwd, prompt: '', appId: lastAppId,
        }, sessionSend, env, undefined, { threadId: stopped.id, unconfirmed: key, signal: recovery.signal });
        recovery.signal.throwIfAborted();
        currentModel = nativeControls.value(CONFIG_EDIT_KEYS.MODEL);
        currentEffort = nativeControls.value(CONFIG_EDIT_KEYS.EFFORT);
        const observed = key === undefined ? undefined : nativeControls.value(key);
        if (key !== undefined) explicitPrefs = { ...explicitPrefs, [key]: observed };
        unconfirmedSetting = undefined;
        stoppedThread = undefined;
        sessionSend({
          type: 'capabilities',
          ...buildCapabilities(key && observed !== undefined ? { [key]: observed } : {}),
          ...(key && observed === undefined ? { defaultedPrefs: [key] } : {}),
        });
        reconcileSetting?.();
        reconcileSetting = undefined;
      };
      try {
        await Promise.race([recover(), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Codex session recovery timed out')), 20_000);
        })]);
      } catch (error) {
        recovery.abort(error);
        if (restoringConversation === recovery && (!client || appServer === client)) {
          appServer?.close();
          appServer = null;
          appServerInitialized = false;
          nativeReady = false;
          activeThreadId = null;
          nativeControls.dispose();
        }
        throw error;
      } finally {
        clearTimeout(timer);
        if (restoringConversation === recovery) restoringConversation = undefined;
      }
    },

    reconnect(): void {
      restoringConversation?.abort();
      restoringConversation = undefined;
      latestQuotaAt = undefined;
      resolveActiveTurn?.();
      appServer?.close();
      appServer = null;
      appServerAppId = undefined;
      appServerInitialized = false;
      nativeReady = false;
      nativeControls.dispose();
      activeThreadId = null;
      activeTurnId = null;
    },

    dispose(): void {
      restoringConversation?.abort();
      restoringConversation = undefined;
      resolveActiveTurn?.();
      for (const [toolUseId, pending] of pendingPermissionRequests) {
        serverLog('warn', 'codex-app-server', `disposing unresolved approval id: ${toolUseId} (${pending.toolName})`);
        pending.resolve({ allow: false, cancelled: true });
      }
      pendingPermissionRequests.clear();
      appServer?.close();
      appServer = null;
      appServerInitialized = false;
      nativeReady = false;
      nativeControls.dispose();
      loginHandle?.cancel();
      loginHandle = null;
    },
  });

  async function ensureThread(
    client: CodexAppServerLike,
    input: Parameters<ServerBackend['query']>[0],
    send: SendFn,
    baseEnv: NodeJS.ProcessEnv,
    initialEffort?: string,
    recovery?: { threadId: string; unconfirmed?: ConfigEditKey; signal: AbortSignal },
    restoreConversation = false,
  ): Promise<string> {
        displayCwd = input.cwd;
        if (activeThreadId) {
          nativeControls.assertUsable();
          return activeThreadId;
        }
        const mcp = isConsultant ? { servers: {}, errors: [] } : loadMcpServers(input.appId, baseEnv);
        if (mcp.errors.length) {
          throw new Error(mcp.errors.join('; '));
        }
        const shelfMcp = await resolveShelfMcp();
        const nativeConfig = await readThreadConfig(client, input.cwd);
        const mapped = buildCodexRuntimeConfig({
          cwd: input.cwd,
          baseEnv,
          mcpServers: withoutBuiltinShelfMcp(mcp.servers, message => serverLog('warn', 'codex', message)),
          shelfMcp: shelfMcp ?? undefined,
          isAutopilotWorker,
          disabledMcpServers: isConsultant ? consultantMcpOverrides(nativeConfig) : undefined,
        });
        if (!mapped.ok) {
          throw new Error(mapped.errors.join('; '));
        }
        recovery?.signal.throwIfAborted();
        const resumeId = recovery?.threadId ?? input.restoreContext?.lastSdkSessionId;
        const unconfirmed = recovery?.unconfirmed;
        const config = {
          ...mapped.codexOptions.config,
          // A dotted override preserves sibling features from the native layers.
          ...(nativeConfig && asRecord(nativeConfig.features)?.omit_skill_descriptions === undefined
            ? { 'features.omit_skill_descriptions': false }
            : {}),
          ...(initialEffort ? { model_reasoning_effort: initialEffort } : {}),
        };
        const params = {
          ...(unconfirmed && !isConsultant ? { cwd: input.cwd } : threadOverrides(input)),
          config: Object.keys(config).length ? config : undefined,
        };
        let response: unknown;
        let resumed = false;
        let recoveredMissingRollout = false;
        if (resumeId) {
          try {
            response = await client.request('thread/resume', { threadId: resumeId, ...params });
            resumed = true;
          } catch (err) {
            if (isConsultant || recovery || restoreConversation || !isMissingCodexRolloutError(err, resumeId)) throw err;
            // A persisted pointer can outlive its rollout (manual cleanup,
            // config-home migration, or upstream retention). Clear it before
            // starting so a failed thread/start cannot wedge every later send
            // on the same stale resume. Context loss is visible, not silent.
            activeThreadId = null;
            serverLog('warn', 'codex-app-server', 'persisted thread rollout unavailable; starting a new thread', { threadId: resumeId });
            send({ type: 'context_patch', patch: { lastSdkSessionId: null } });
            recoveredMissingRollout = true;
            response = await client.request('thread/start', { ...params, sessionStartSource: 'startup' });
          }
        } else {
          response = await client.request('thread/start', { ...params, sessionStartSource: 'startup' });
        }
        recovery?.signal.throwIfAborted();
        const threadId = stringValue(asRecord(asRecord(response)?.thread)?.id);
        if (!threadId) throw new Error('app-server did not return a thread id');
        if (resumed && threadId !== resumeId) {
          throw new Error(`resume thread mismatch (requested ${resumeId}, got ${threadId})`);
        }
        if (recoveredMissingRollout) sendSlashMessage(send, 'system', CODEX_STALE_THREAD_NOTICE);
        activeThreadId = threadId;
        send({ type: 'context_patch', patch: { lastSdkSessionId: threadId } });
        try {
          nativeControls.seed(threadId, response, unconfirmed === CONFIG_EDIT_KEYS.NATIVE_MODE);
          if (unconfirmed && !nativeControls.hasReadback(unconfirmed, response)) {
            throw new Error(`Codex did not report the effective ${unconfirmed} after recovery`);
          }
          if (nativeCatalogLoaded) {
            for (const key of [CONFIG_EDIT_KEYS.MODEL, CONFIG_EDIT_KEYS.EFFORT, CONFIG_EDIT_KEYS.NATIVE_PERMISSION,
              CONFIG_EDIT_KEYS.NATIVE_APPROVAL, CONFIG_EDIT_KEYS.NATIVE_MODE]) {
              if (key === unconfirmed) continue;
              const value = explicitPrefs[key];
              if (value !== undefined) await nativeControls.apply(client, key, value);
              recovery?.signal.throwIfAborted();
            }
            nativeReady = true;
          }
        } catch (error) {
          recovery?.signal.throwIfAborted();
          activeThreadId = null;
          nativeReady = false;
          nativeControls.dispose();
          throw error;
        }
        if (activeRun && !recovery) send({ type: 'status', state: 'streaming', sessionId: threadId });
        return threadId;
  }

  function isMissingCodexRolloutError(err: unknown, threadId: string): boolean {
    const message = (err as Error)?.message ?? String(err);
    return message.includes('codex app-server thread/resume failed:')
      && message.includes('"code":-32600')
      && message.includes(`"message":"no rollout found for thread id ${threadId}"`);
  }

  function waitForTurnCompletion(start: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      resolveActiveTurn = resolve;
      start().catch((err) => {
        resolveActiveTurn = null;
        reject(err);
      });
    });
  }

  async function requestCodexInterrupt(client: CodexAppServerLike, threadId: string, turnId: string): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        client.request('turn/interrupt', { threadId, turnId }),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`no acknowledgement within ${CODEX_INTERRUPT_GRACE_MS}ms`)), CODEX_INTERRUPT_GRACE_MS);
        }),
      ]);
    } catch (err) {
      serverLog('warn', 'codex-app-server', `turn/interrupt failed; force-closing app-server: ${(err as Error)?.message ?? String(err)}`);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async function handleGoalSlash(client: CodexAppServerLike, threadId: string, args: string, send: SendFn): Promise<void> {
    const trimmed = args.trim();
    if (!trimmed) {
      sendSlashMessage(send, 'reply', formatCodexAppServerGoalCard(await client.request('thread/goal/get', { threadId })));
      return;
    }
    if (trimmed === 'clear') {
      await client.request('thread/goal/clear', { threadId });
      sendSlashMessage(send, 'system', 'Cleared Codex goal.');
      return;
    }
    await client.request('thread/goal/set', { threadId, objective: trimmed });
    sendSlashMessage(send, 'system', `Set Codex goal: ${redactCodexAccountText(trimmed)}`);
  }

  async function readThreadConfig(client: CodexAppServerLike, cwd: string): Promise<Record<string, unknown> | undefined> {
    try {
      const response = asRecord(await client.request(CODEX_NATIVE_RPC.CONFIG_READ, { cwd, includeLayers: false }));
      const config = asRecord(response?.config);
      if (config) return config;
    } catch {
      // An unknown native value must never be replaced by the Shelf default.
    }
    serverLog('warn', 'codex', 'Could not read native configuration for the skill description default');
    return undefined;
  }

  function consultantMcpOverrides(config: Record<string, unknown> | undefined): string[] {
    // The app-server merges native MCP entries into the thread's config.
    // Explicitly disable those entries before starting the consultant thread.
    if (!config) throw new Error('Codex did not return the configuration needed to restrict consultant MCP tools');
    const names = Object.keys(asRecord(config.mcp_servers) ?? {});
    if (names.includes(SHELF_MCP_SERVER_NAME)) {
      throw new Error('The native Codex MCP config uses the reserved Shelf server name');
    }
    return names;
  }

  function threadOverrides(input: Parameters<ServerBackend['query']>[0]): Record<string, unknown> {
    return { cwd: input.cwd,
      ...(explicitPrefs.model ? { model: explicitPrefs.model } : {}),
      ...(explicitPrefs.nativePermission ? { permissions: explicitPrefs.nativePermission } : {}),
      ...(explicitPrefs.nativeApproval ? { approvalPolicy: explicitPrefs.nativeApproval } : {}) };
  }

  function turnOverrides(input: Parameters<ServerBackend['query']>[0]): Record<string, unknown> {
    // Initialized threads own native settings; do not replay stale renderer defaults.
    return nativeReady ? {} : { cwd: input.cwd };
  }

  async function listAppServerModels(client: CodexAppServerLike, includeHidden: boolean): Promise<CodexCatalog> {
    const out: ProviderCapabilities['models'] = [];
    let defaultModel: string | undefined;
    const seenCursors = new Set<string>();
    let cursor: string | null | undefined = null;
    do {
      const response = asRecord(await client.request('model/list', { ...(cursor ? { cursor } : {}), includeHidden }));
      if (!Array.isArray(response?.data)) throw new Error('Invalid Codex model catalog page');
      for (const model of response.data) {
        const record = asRecord(model);
        const value = stringValue(record?.model ?? record?.id);
        if (!value) continue;
        out.push({
          value,
          displayName: stringValue(record?.displayName) ?? value,
          effortLevels: normalizeAppServerEfforts(record?.supportedReasoningEfforts),
        });
        if (record?.isDefault === true) defaultModel ??= value;
      }
      cursor = stringValue(response?.nextCursor);
      if (cursor) {
        if (seenCursors.has(cursor)) throw new Error('Codex model catalog repeated a cursor');
        seenCursors.add(cursor);
      }
    } while (cursor);
    return { models: out, defaultModel };
  }

  function normalizeAppServerEfforts(raw: unknown): ProviderCapabilities['effortLevels'] {
    return asArray(raw).flatMap(entry => {
      const item = asRecord(entry);
      const value = stringValue(item?.reasoningEffort);
      return value ? [{ value, displayName: value, ...(stringValue(item?.description) ? { description: String(item?.description) } : {}) }] : [];
    });
  }
}

function toCodexAppServerInput(prompt: string, images: string[] = [], attachments: AgentAttachment[] = []): Array<Record<string, unknown>> {
  const input: Array<Record<string, unknown>> = [];
  if (prompt.trim()) input.push({ type: 'text', text: prompt, text_elements: [] });
  for (const image of images) {
    if (isImageDataUrl(image)) {
      throw new Error('data URL images must be uploaded before reaching Codex app-server');
    }
    input.push(isCodexAppServerImageUrl(image)
      ? { type: 'image', url: image }
      : { type: 'localImage', path: image });
  }
  for (const attachment of attachments) {
    if (attachment.kind === 'image') {
      input.push({ type: 'localImage', path: attachment.path });
    }
  }
  return input;
}

function isCodexAppServerImageUrl(image: string): boolean {
  return /^https?:\/\//i.test(image);
}

function isImageDataUrl(image: string): boolean {
  return /^data:image\/[^;,]+;base64,/i.test(image);
}

function formatCodexAppServerMcpCard(raw: unknown): string {
  const rows = asArray(asRecord(raw)?.data)
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => !!entry)
    .map((entry) => [`\`${mdCell(stringValue(entry.name) ?? 'unknown')}\``, mdCell(stringValue(entry.authStatus) ?? 'loaded')]);
  if (rows.length === 0) return 'No MCP servers loaded for Codex app-server.';
  return `${rows.length} MCP server${rows.length > 1 ? 's' : ''}:\n\n${mdTable(['Server', 'Status'], rows)}`;
}

function formatCodexAppServerSkillsCard(raw: unknown): string {
  const lines: string[] = [];
  for (const entry of asArray(asRecord(raw)?.data)) {
    const record = asRecord(entry);
    for (const skill of asArray(record?.skills)) {
      const item = asRecord(skill);
      const name = stringValue(item?.name);
      if (!name) continue;
      const description = stringValue(item?.shortDescription) ?? stringValue(item?.description) ?? '';
      lines.push(`- \`${name}\`${description ? ` — ${description}` : ''}`);
    }
    for (const error of asArray(record?.errors)) {
      lines.push(`- error: ${mdCell(JSON.stringify(error))}`);
    }
  }
  if (lines.length === 0) return 'No skills loaded for Codex app-server.';
  return `${lines.length} skill${lines.length > 1 ? 's' : ''}:\n\n${lines.join('\n')}`;
}

function formatCodexAppServerStatusCard(
  input: Parameters<ServerBackend['query']>[0],
  activeThreadId: string | null,
  current: { model?: string; effort?: string; permissionMode?: string },
): string {
  const rows = [
    ['Provider', CODEX_PROVIDER],
    ['Thread', activeThreadId ?? input.restoreContext?.lastSdkSessionId ?? 'none'],
    ['Model', current.model ?? 'provider default'],
    ['Effort', current.effort ?? 'provider default'],
    ['Permission', current.permissionMode ?? 'provider default'],
    ['CWD', input.cwd],
  ];
  return `Codex status:\n\n${mdTable(['Field', 'Value'], rows.map(([key, value]) => [key, redactCodexAccountText(value)]))}`;
}

function formatCodexAppServerUsageCard(rateLimits: unknown, usage: unknown): string {
  const normalized = normalizeCodexAccountStatus({ account: null, rateLimits, usage });
  const lines: string[] = [];
  if (normalized?.rateLimits.length) {
    lines.push('Quota limits (percent remaining):');
    for (const segment of normalized.rateLimits) lines.push(`- ${redactCodexAccountText(segment.text)}`);
  } else {
    lines.push('Quota limits: no rate-limit buckets returned.');
  }

  const usageSummary = summarizeCodexUsage(usage);
  lines.push('', 'Account usage:');
  if (usageSummary.length) {
    for (const row of usageSummary) lines.push(`- ${row}`);
  } else {
    lines.push('- No displayable usage counters returned.');
  }
  return lines.join('\n');
}

function summarizeCodexUsage(raw: unknown): string[] {
  const record = asRecord(raw);
  if (!record) return [];
  const candidates = [
    ['Total tokens', record.totalTokens ?? record.total_tokens ?? record.lifetimeTokens ?? record.lifetime_tokens],
    ['Input tokens', record.inputTokens ?? record.input_tokens],
    ['Output tokens', record.outputTokens ?? record.output_tokens],
    ['Requests', record.requests ?? record.requestCount ?? record.request_count],
    ['Current streak', record.currentStreak ?? record.current_streak],
  ];
  return candidates
    .map(([label, value]) => {
      const n = numberValue(value);
      if (n == null) return null;
      return `${label}: ${new Intl.NumberFormat('en-US').format(n)}`;
    })
    .filter((line): line is string => !!line);
}

function formatCodexAppServerDiffCard(raw: unknown): string {
  const record = asRecord(raw);
  const diff = stringValue(record?.diff ?? record?.text ?? record?.content) ?? (typeof raw === 'string' ? raw : null);
  if (!diff?.trim()) return 'No git diff to remote returned.';
  return `Git diff to remote:\n\n\`\`\`diff\n${redactCodexAccountText(diff).slice(0, 20_000)}\n\`\`\``;
}

function formatCodexAppServerGoalCard(raw: unknown): string {
  const record = asRecord(raw);
  const goal = asRecord(record?.goal) ?? record;
  const objective = stringValue(goal?.objective);
  const status = stringValue(goal?.status);
  const tokenBudget = numberValue(goal?.tokenBudget ?? goal?.token_budget);
  if (!objective && !status && tokenBudget == null) return 'No Codex goal is set.';
  const rows = [
    ...(objective ? [['Objective', redactCodexAccountText(objective)]] : []),
    ...(status ? [['Status', status]] : []),
    ...(tokenBudget != null ? [['Token budget', new Intl.NumberFormat('en-US').format(tokenBudget)]] : []),
  ];
  return `Codex goal:\n\n${mdTable(['Field', 'Value'], rows)}`;
}

function summarizeApprovalInput(raw: unknown): Record<string, unknown> {
  const record = asRecord(raw);
  if (!record) return {};
  const out: Record<string, unknown> = {};
  for (const key of ['threadId', 'executionId', 'itemId', 'approvalId', 'serverName', 'mode', 'message', 'url', 'reason', 'cwd', 'grantRoot']) {
    const value = record[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value == null) out[key] = value;
  }
  return out;
}

function formatJsonForLog(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null';
  } catch {
    return '[unserializable]';
  }
}

function isRateLimitError(error: Record<string, unknown> | null): boolean {
  if (!error) return false;
  const info = asRecord(error.codexErrorInfo ?? error.codex_error_info);
  const attempts = asRecord(info?.responseTooManyFailedAttempts ?? info?.response_too_many_failed_attempts);
  const detail = attempts ?? asRecord(info?.responseStreamDisconnected);
  const status = numberValue(detail?.httpStatusCode ?? detail?.http_status_code);
  if (status === HTTP_TOO_MANY_REQUESTS) return true;
  const message = stringValue(error.message);
  return !!message && /(?:\b429\b|too many requests)/i.test(message);
}

function summarizeRateLimitBucketsForLog(raw: unknown): Record<string, unknown>[] {
  const container = asRecord(raw);
  if (!container) return [];
  const byId = asRecord(container.rateLimitsByLimitId ?? container.rate_limits_by_limit_id);
  let entries: Array<[string, unknown]>;
  if (byId) {
    entries = Object.entries(byId);
  } else {
    const single = asRecord(container.rateLimits ?? container.rate_limits);
    if (!single) return [];
    entries = [[stringValue(single.limitId ?? single.limit_id) ?? 'codex', single]];
  }

  return entries.slice(0, CODEX_RATE_LIMIT_BUCKET_LIMIT).flatMap(([id, value]) => {
    const bucket = asRecord(value);
    if (!bucket) return [];
    const primary = asRecord(bucket.primary) ?? bucket;
    const limitId = stringValue(bucket.limitId ?? bucket.limit_id) ?? id;
    const limitName = stringValue(bucket.limitName ?? bucket.limit_name);
    const usedPercent = numberValue(primary.usedPercent ?? primary.used_percent);
    const windowDurationMins = numberValue(primary.windowDurationMins ?? primary.window_duration_mins);
    const resetsAt = scalarValue(primary.resetsAt ?? primary.resets_at);
    const rateLimitReachedType = stringValue(bucket.rateLimitReachedType ?? bucket.rate_limit_reached_type);
    return [{
      limitId,
      ...(limitName ? { limitName } : {}),
      ...(usedPercent != null ? { usedPercent } : {}),
      ...(windowDurationMins != null ? { windowDurationMins } : {}),
      ...(resetsAt != null ? { resetsAt } : {}),
      ...(rateLimitReachedType ? { rateLimitReachedType } : {}),
    }];
  });
}

function scalarValue(value: unknown): string | number | null {
  return typeof value === 'string' || typeof value === 'number' ? value : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function catalogPreferenceOptions(catalog: CodexCatalog, selectedModel: string | undefined, explicit: boolean) {
  const selected = catalog.models.find(model => model.value === selectedModel);
  return {
    model: worktreePrefOptions(catalog.models, 'Codex did not advertise any models.'),
    effort: worktreePrefOptions(selected?.effortLevels, explicit
      ? 'Codex did not advertise effort options for this model.' : 'Effort options for the default model are unavailable.'),
  };
}

function codexAuthRequired(value: unknown): boolean {
  const state = asRecord(value);
  const account = state?.account;
  if (
    !state
    || !Object.prototype.hasOwnProperty.call(state, 'account')
    || typeof state.requiresOpenaiAuth !== 'boolean'
    || (account !== null && !asRecord(account))
  ) {
    throw new Error('codex app-server account/read returned an invalid auth state');
  }
  return account === null && state.requiresOpenaiAuth;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numberValue(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function mintSlashMsgId(): string {
  return `slash-${randomUUID().slice(0, 8)}`;
}

function sendSlashMessage(send: SendFn, msgType: 'reply' | 'system' | 'error', content: string): void {
  send({ type: 'message', msgId: mintSlashMsgId(), msgType, content });
}

function mdTable(headers: string[], rows: string[][]): string {
  return [
    `| ${headers.map(mdCell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(mdCell).join(' | ')} |`),
  ].join('\n');
}

function mdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

function listCodexBundledModels(): ProviderCapabilities['models'] {
  try {
    const { command, args } = resolveCodexCliCommand();
    const result = spawnSync(command, [...args, 'debug', 'models', '--bundled'], {
      encoding: 'utf8',
      timeout: 30_000,
      env: codexEnv(undefined),
    });
    if (result.status !== 0) {
      serverLog('warn', 'codex', `codex debug models --bundled failed: ${result.stderr || `exit ${result.status}`}`);
      return [];
    }
    const parsed = JSON.parse(result.stdout) as { models?: Array<{ slug?: unknown; display_name?: unknown; supported_reasoning_levels?: Array<{ effort?: unknown }> }> };
    return (parsed.models ?? [])
      .filter((model): model is { slug: string; display_name?: string; supported_reasoning_levels?: Array<{ effort?: unknown }> } => typeof model.slug === 'string')
      .map((model) => ({
        value: model.slug,
        displayName: typeof model.display_name === 'string' ? model.display_name : model.slug,
        effortLevels: pickEffortLevels(
          (model.supported_reasoning_levels ?? [])
            .map((level) => level.effort)
            .filter((effort): effort is string => typeof effort === 'string' ),
        ),
      }));
  } catch (err) {
    serverLog('warn', 'codex', `failed to list bundled Codex models: ${(err as Error)?.message ?? String(err)}`);
    return [];
  }
}
