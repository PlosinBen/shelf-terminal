import { app } from 'electron';
import { ANTIGRAVITY_PROVIDER, CLAUDE_PROVIDER, CODEX_PROVIDER, COPILOT_PROVIDER } from '@shared/agent-providers';
import type { AgentProvider, Connection } from '@shared/types';
import { metricsWriter, type LifecycleMetric, type MetricsIdentity, type TurnMetric } from '../storage/metrics-store';
import { CLAUDE_SDK_VERSION, CODEX_CLI_VERSION, COPILOT_CLI_VERSION, PROVIDER_RUNTIME_VERSIONS } from './agent-runtime-versions';
import type { AgentEvent } from './types';

const versions: Partial<Record<AgentProvider, string>> = {
  [CLAUDE_PROVIDER]: CLAUDE_SDK_VERSION,
  [CODEX_PROVIDER]: CODEX_CLI_VERSION,
  [COPILOT_PROVIDER]: COPILOT_CLI_VERSION,
  [ANTIGRAVITY_PROVIDER]: PROVIDER_RUNTIME_VERSIONS[ANTIGRAVITY_PROVIDER].version,
};

export function metricsIdentity(provider: AgentProvider, connection: Connection, role: MetricsIdentity['role']): MetricsIdentity {
  return { provider, provider_version: versions[provider] ?? '', connection_type: connection.type, role, app_version: app.getVersion() };
}

export function beginLifecycle(identity: MetricsIdentity, event: LifecycleMetric['event']) {
  const ts = Date.now();
  const start = performance.now();
  const write = metricsWriter();
  return (error_kind: LifecycleMetric['error_kind'] = null) => {
    const duration_ms = Math.round(performance.now() - start);
    write(store => store.lifecycle({
      ...identity, ts, event: error_kind && event !== 'disconnect' ? 'init_error' : event,
      duration_ms, outcome: error_kind ? 'error' : 'ok', error_kind,
    }));
    return duration_ms;
  };
}

function identifier(value: string | undefined): string {
  // Provider identifiers come from capability/status fields. Reject path-like
  // values, arbitrary prose, control characters, and oversized values.
  return value && /^[a-z\d][a-z\d._+-]{0,99}$/i.test(value) ? value : '';
}

function tokens(value?: number): number | null {
  return Number.isSafeInteger(value) && value! >= 0 ? value! : null;
}

export function beginTurn(
  identity: MetricsIdentity,
  options: { model?: string; effort?: string; wakeMs?: number | null } = {},
  now = () => performance.now(),
) {
  const row: TurnMetric = {
    ...identity, ts: Date.now() - (options.wakeMs ?? 0), model: identifier(options.model), effort: identifier(options.effort),
    wake_ms: options.wakeMs ?? null, first_event_ms: null, first_text_ms: null, total_ms: 0,
    permission_wait_ms: 0, outcome: 'ok', tool_calls: 0, input_tokens: null, output_tokens: null,
  };
  const write = metricsWriter();
  const tools = new Set<string>();
  const start = now();
  let waiting = 0;
  let waitStart = 0;

  const permissionWait = (at: number) => row.permission_wait_ms + (waiting ? at - waitStart : 0);
  const elapsed = (at: number) => Math.round(at - start - permissionWait(at) + (options.wakeMs ?? 0));

  return {
    permission() {
      if (waiting++ === 0) waitStart = now();
      return () => {
        if (--waiting === 0) row.permission_wait_ms += now() - waitStart;
      };
    },
    effort(value?: string) {
      row.effort = identifier(value);
    },
    wake(duration: number) {
      row.wake_ms = duration;
    },
    event(event: AgentEvent) {
      const at = elapsed(now());
      if (event.type === 'error' || event.type === 'auth_required') row.outcome = 'error';
      if (event.type === 'status') {
        if (event.executionAborted) row.outcome = 'aborted';
        row.model = identifier(event.payload.model) || row.model;
        row.input_tokens = tokens(event.payload.inputTokens) ?? row.input_tokens;
        row.output_tokens = tokens(event.payload.outputTokens) ?? row.output_tokens;
      }
      if (event.type === 'capabilities') {
        row.model = identifier(event.caps.currentModel) || row.model;
        row.effort = identifier(event.caps.currentEffort);
      }
      if (event.type === 'stream') {
        row.first_event_ms ??= at;
        if (event.payload.type === 'text' && event.payload.content.trim()) row.first_text_ms ??= at;
      }
      if (event.type !== 'message') return;
      const message = event.payload;
      if (message.type === 'error') row.outcome = 'error';
      if (message.type === 'reply' && message.content.trim()) {
        row.first_event_ms ??= at;
        row.first_text_ms ??= at;
      }
      if (message.type === 'fold_text' || message.type === 'fold_code' || message.type === 'fold_diff' || message.type === 'fold_markdown') {
        row.first_event_ms ??= at;
        if (message.type !== 'fold_text') tools.add(message.msgId);
      }
    },
    finish(outcome?: TurnMetric['outcome']) {
      const at = now();
      row.total_ms = elapsed(at);
      row.permission_wait_ms = Math.round(permissionWait(at));
      row.tool_calls = tools.size;
      row.outcome = outcome ?? row.outcome;
      write(store => store.turn(row));
    },
  };
}
