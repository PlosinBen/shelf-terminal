import { WEB_DOWNLOAD } from '@shared/web-session';
import { WORKTREE_PROPOSE_CREATE_OP } from '@shared/worktree-dispatch-compat';
import { ownConversationRestore } from '../conversation-restore';
import { CONSULTANT_ROLE, CONSULTATION_OP } from '@shared/agent-consultation';
import { CODEX_PROVIDER } from '@shared/agent-providers';
import { WORKTREE_MERGE as M } from '@shared/worktree-merge';
import { runBridgeTool } from '../../app-tool-tools';
import { assertCopilotSkillInput } from '../copilot/skill-invocation';
import { AgentInitializationError, AgentInitRecoveryKind, savedPrefRecovery } from '@shared/agent-init-recovery';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { inputPromptForDispatch, modelInputPrompt } from '../../input-prompt';
import { CONFIG_EDIT_KEYS, formatConfigAck } from '@shared/config-ack';
import { ConfigControlRejectedError } from '@shared/agent-config-control';
import { parseSlashPrefix } from '@shared/slash-prefix';
import { FAKE_PROVIDER, COPILOT_PROVIDER, type AgentProvider } from '@shared/agent-providers';
import { SHELF_PERMISSION_CONTROL } from '@shared/permission-controls';
import { PERMISSION_CONTROL_STRATEGIES } from '@shared/permission-controls';
import { mdTable } from '../md-table';
import { callMain } from '../../app-tool-client';
import { NOTES_OP } from '@shared/markdown-note';
import { FAKE_SESSION_WRITES_LOST, FAKE_TEST_ENV, FAKE_RETIRED_MODEL, FAKE_FILE_CHANGES, FAKE_ACP_PLAN_PREFIX, FAKE_WORKTREE_MODEL, FAKE_STOP } from './test-env';
import { unavailableWorktreePrefs, worktreePrefOptions } from '@shared/worktree-agent-prefs';
import { createPlanAccumulator } from '../acp/translate';
import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable';
import { translateCodexAppServerNotification } from '../codex/app-server-translate';
import { SHELF_MCP, SHELF_MCP_STATE, parseShelfMcpStatus } from '@shared/shelf-mcp';
import type { AgentPrefs } from '@shared/types';
import { DELEGATION as D, type AgentViewRef } from '@shared/agent-delegation';
import type {
  OutgoingMessage,
  PickerResolvePayload,
  ProviderCapabilities,
  QueryInput,
  SendFn,
  ServerBackend,
} from '../types';

const FAKE_AUTH_DISPLAY_NAME = 'Fake Harness';

/**
 * Fake provider for E2E — emits scripted OutgoingMessage sequences in
 * response to scenario-prefixed prompts. Gated by `SHELF_TEST_MODE=1`
 * (see `src/agent-server/index.ts`); never reachable in production builds
 * even though it's bundled.
 *
 * Design contract: fake provider speaks the *same* wire shapes as real
 * providers. No test-only events. Anything fake emits, a real provider
 * could also emit. This is what makes renderer specs against fake
 * provider portable as a "wire-level integration check".
 *
 * Scenario syntax (prefix-matched against `input.prompt`):
 *   text:<msg>          stream chunks then finalize as text message
 *   completion:<msg>    final completion summary as a normal reply
 *   chunk:<msg>         stream chunks under a fresh msgId, NO finalize (copilot
 *                       boundary-split segment — settles only at turn-end idle)
 *   late_chunk:<ms>:<msg> schedule a stream chunk after query/idle has returned
 *   late_append:<ms>:<base>:<tail> stream base now, then append tail to the same
 *                              msgId after query/idle (history-upsert fixture)
 *   thinking:<msg>      thinking message
 *   websearch:<query>   bodyless Web search markdown card
 *   file_changes:<scenario>   Codex translator fixtures (see FAKE_FILE_CHANGES)
 *   tool:<name>         tool_use + tool_result success
 *   tool_err:<name>     tool_use + tool_result error
 *   subagent:<label>    outer Agent/Task tool_use card + inner steps tagged with
 *                       parentToolUseId (nested under it in the renderer) + the
 *                       outer card's completion. Emits NO task_event — mirrors a
 *                       real subagent post-filter (routeTask drops it from the
 *                       panel), so the panel stays empty. See subagent-display.
 *   permission:<tool>   permission_request, await resolve, follow-up system msg
 *   picker_single       1-prompt single-select picker (3 options)
 *   picker_combo        1-prompt picker with options AND free-text (real
 *                       AskUserQuestion shape: options + inputType together)
 *   picker_multi        3-prompt picker (single, multi with custom text, free-text)
 *   picker_input        free-text only (options=[], inputType=text)
 *   picker_number       free-text only (options=[], inputType=integer)
 *   auth_required       emit auth_required
 *   shelf_mcp:<state>   emit startup status (available / authorization / listener / startup)
 *   env:<NAME>          echo the exec process env var <NAME> as a reply (proves
 *                       project-env injection reached the agent-server)
 *   error:<msg>         emit error
 *   delay:<ms>          sleep before next step
 *   task:<id>           emit a running background task_event (executionId-less)
 *   taskdone:<id>       emit a completed background task_event + stash its
 *                       output so read_task_output (fetchTaskOutput) returns it
 *   taskfail:<id>       emit a failed (errored) terminal background task_event
 *   plan:<markdown>     emit a plan / todo-list side-channel update (→ PlanPanel,
 *                       distinct from the background-tasks panel)
 *   serverexecution:<msg>    server-initiated turn (auto-resume prose): execution_started
 *                       + reply + idle, all on a fresh executionId
 *
 * Chain steps with `|`:
 *   text:hi|delay:50|tool:Read|text:bye
 *
 * Unknown prompts fall back to a plain `text:<prompt>` echo so ad-hoc
 * manual testing still produces visible output.
 */

interface PendingPicker {
  resolve: (payload: PickerResolvePayload) => void;
}

interface PendingPermission {
  resolve: (allow: boolean, message?: string) => void;
}

function mintId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Pure: split chain string on `|`, drop empty steps. Exported for tests. */
export function parseChain(prompt: string): string[] {
  return prompt.split('|').map((s) => s.trim()).filter((s) => s.length > 0);
}

interface FakePromptOption { label: string; description?: string; preview?: string }
interface FakePrompt {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: FakePromptOption[];
  inputType?: 'text' | 'number' | 'integer';
}

/** Pure: shape the canned picker_multi prompt list. Exported for tests. */
export function pickerMultiPrompts(): FakePrompt[] {
  return [
    {
      question: 'Pick a color',
      multiSelect: false,
      options: [
        { label: 'red' },
        { label: 'green' },
        { label: 'blue' },
      ],
    },
    {
      question: 'Pick toppings',
      header: 'Toppings',
      multiSelect: true,
      inputType: 'text',
      options: [
        { label: 'cheese', description: 'extra fromage' },
        { label: 'mushroom' },
        { label: 'olives' },
      ],
    },
    {
      question: 'Any notes?',
      multiSelect: false,
      options: [],
      inputType: 'text' as const,
    },
  ];
}

/** Pure: shape picker_single. Exported for tests. */
export function pickerSinglePrompts(): FakePrompt[] {
  return [{
    question: 'Pick one',
    multiSelect: false,
    options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
  }];
}

/** Pure: shape picker_combo — options AND free-text in one prompt. This is
 *  the shape every real Claude AskUserQuestion produces (askUserQuestionToPrompts
 *  hardcodes inputType:'text' alongside the listed options), so it exercises
 *  the "type your own without picking an option" path end-to-end. Exported
 *  for tests. */
export function pickerComboPrompts(): FakePrompt[] {
  return [{
    question: 'Pick one or type your own',
    multiSelect: false,
    options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
    inputType: 'text' as const,
  }];
}

export function createFakeBackend(_representedProvider: AgentProvider = FAKE_PROVIDER): ServerBackend {
  let isConsultant = false;
  let delegationTarget: AgentViewRef | null = null;
  let delegationId: string | null = null;
  const pendingPickers = new Map<string, PendingPicker>();
  const pendingPermissions = new Map<string, PendingPermission>();
  // Canned output per background task id, populated by the `taskdone:` scenario
  // so `readTaskOutput` can answer the same way claude's would (without a real
  // remote output_file). Cleared on dispose.
  const taskOutputs = new Map<string, string>();
  let abortController: AbortController | null = null;
  // Most-recent turn's send — reused to emit out-of-turn task_events (the
  // 'stopped' echo from stopTask), mirroring how the claude backend routes
  // task_notifications through its persistent session. See background-tasks#2.
  let lastSend: SendFn | null = null;
  // Live device-flow login send (see startLogin/cancelLogin + the `login_ok` step).
  let fakeLoginSend: SendFn | null = null;
  let fakeLoginTimer: ReturnType<typeof setTimeout> | null = null;
  // Armed only after the deterministic login-success hook completes, so the
  // initial capabilities probe remains healthy and exactly one re-probe fails.
  let failNextPostLoginCapabilities = false;
  // The auth_required scenario makes the next successful auth probe visibly
  // different, allowing E2E to prove main published the fresh capabilities.
  let reportAuthenticatedCapabilities = false;
  let worktreeAuthRequired = process.env[FAKE_TEST_ENV.WORKTREE_AUTH] === _representedProvider;
  let worktreeAuthenticated = false;
  // sdk-managed auth scenario remains logged out across Check again so E2E can
  // prove the pane is not dismissed on a failed manual-login verification.
  let sdkManagedAuthRequired = false;
  let currentModel = 'fake-model';
  let currentEffort = 'medium';
  let worktreePrefsCwd: string | undefined;
  let nativeMode = 'agent';
  let nativePermission = 'off';
  let nativeApproval: string | undefined;
  const usesNativeApproval = process.env[FAKE_TEST_ENV.NATIVE_APPROVAL] === '1';
  // Test hook: the `reloadfail` scenario arms this so the NEXT reloadSkills
  // reports a failure (exercises the agent-view error line). Consumed once.
  let failNextReload = false;
  // Test hook: the `credit` step arms this so the NEXT post-turn
  // refreshAccountStatus emits an account-credit status (executionId-less), mirroring
  // how copilot fetches premium-request credit at turn end. Consumed once.
  let emitCreditNext = false;
  const accumulateAcpPlan = createPlanAccumulator();
  let stopRecovery: 'success' | 'fail-once' | undefined;
  let stopRecoveryGate: string | undefined;
  let stopConfirmationGate: string | undefined;
  async function waitForStopGate(gate: string) {
    appendFileSync(gate + FAKE_STOP.WAITING_SUFFIX, '');
    const deadline = Date.now() + 8_000;
    while (!existsSync(gate)) {
      if (Date.now() >= deadline) throw new Error('Fake stop gate timed out');
      await sleep(25);
    }
  }
  let needsStopRecovery = false;
  let restoreRequiresAuth = false;
  let restoreGeneration = 0;
  let reconcileConfiguration: (() => void) | undefined;
  let sessionSend: SendFn = () => {};
  const lateTimers = new Set<ReturnType<typeof setTimeout>>();

  function nativePermissionCapabilities(confirmedPrefs: import('@shared/types').AgentPrefs = {}): ProviderCapabilities {
    return {
      ...(usesNativeApproval ? { confirmedPrefs } : {}),
      models: [
        { value: 'fake-model', displayName: 'fake-model' },
        { value: 'fake-model-pro', displayName: 'fake-model-pro' },
        { value: 'fake-config-error', displayName: 'Unconfirmed model (test)' },
        { value: 'fake-config-rejected', displayName: 'Rejected model (test)' },
      ],
      permissionModes: [],
      permissionControl: {
        strategy: PERMISSION_CONTROL_STRATEGIES.NATIVE,
        ...(usesNativeApproval ? { approval: { label: 'Approval', currentValue: nativeApproval, currentDisplayName: nativeApproval ? undefined : 'Custom', options: ['untrusted', 'on-request', 'never'].map(value => ({ value, displayName: value })) } } : {}),
        mode: {
          label: 'Mode',
          currentValue: nativeMode,
          options: [
            { value: 'agent', displayName: 'Agent' },
            { value: 'plan', displayName: 'Plan' },
            { value: 'autopilot', displayName: 'Autopilot', severity: 'warning' },
          ],
        },
        permission: {
          label: 'Allow all',
          currentValue: nativePermission,
          options: [
            { value: 'off', displayName: 'Off' },
            { value: 'on', displayName: 'On', severity: 'critical' },
          ],
        },
      },
      effortLevels: [
        { value: 'low', displayName: 'low' },
        { value: 'medium', displayName: 'medium' },
        { value: 'high', displayName: 'high' },
        { value: 'xhigh', displayName: 'xhigh', severity: 'info' },
        { value: 'max', displayName: 'max', severity: 'warning' },
      ],
      appSkillCommands: { available: true },
      slashCommands: [],
      currentModel,
      currentEffort,
    };
  }

  async function runStep(
    step: string,
    send: SendFn,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return;
    if (step === 'worktree_prefs' || step.startsWith('worktree_prefs\n')) {
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply',
        content: JSON.stringify({ cwd: worktreePrefsCwd, model: currentModel, effort: currentEffort }) });
      return;
    }

    // Exercise the production app-tool request/result and queue path, not a UI test backdoor.
    // Deterministic model replies for the worktree Autopilot E2E. Use the same
    // MCP bridge, work IDs, and message queue as the real workflow.
    const pilot = step.match(/^\[Shelf delegation ([^\]]+)\]\nWork ID: ([^ .]+)/);
    const release = process.env[FAKE_TEST_ENV.AUTOPILOT_RELEASE];
    if (pilot && release) {
      const [, id, workId] = pilot;
      const noteId = step.match(/^Work Note: ([\w-]+) \(revision \d+\)/m)?.[1];
      const selected = noteId ? await callMain(NOTES_OP.GET, { id: noteId }) : undefined;
      const note = (selected?.data as { title?: string } | undefined)?.title
        ?? (step.endsWith('demo.md') ? 'demo.md' : 'next.md');
      const revision = step.endsWith('Verify revision');
      if (!revision && note === 'demo.md') {
        while (!existsSync(release)) await sleep(50, signal);
      }
      if (signal.aborted) return;
      const latest = noteId ? await callMain(NOTES_OP.GET, { id: noteId }) : undefined;
      const workNoteRevision = (latest?.data as { revision?: number } | undefined)?.revision;
      await callMain(D.OP.RESULT, { delegationId: id, workId, content: revision ? 'Revision verified' : `Ready for review: ${note}`, workNoteRevision });
      return;
    }
    if (release && step.startsWith('[Shelf Autopilot]')) {
      const selected = step.match(/Read only report (\S+) with/);
      const reports = selected
        ? [{ reportId: selected[1] }]
        : ((await callMain(D.OP.LIST, { readyOnly: true })).data as { reports: { reportId: string }[] }).reports;
      for (const report of reports) {
        const read = await callMain(D.OP.GET, { reportId: report.reportId });
        const { content, delegationId } = read.data as { content: string; delegationId: string };
        if (!content.startsWith('Ready for review:')) continue;
        await callMain(D.OP.CONSUME, { reportId: report.reportId });
        if (content.endsWith('demo.md')) await callMain(D.OP.SEND, { delegationId, content: 'Verify revision' });
      }
      return;
    }
    if (step === 'delegation_select') {
      const result = await callMain(D.OP.SELECT);
      const data = result.data as { target?: AgentViewRef } | undefined;
      delegationTarget = data?.target ? { projectId: data.target.projectId, agentViewId: data.target.agentViewId } : null;
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `delegation selection ${JSON.stringify(result)}` });
      return;
    }
    if (step.startsWith('delegation_start:') || step.startsWith('delegation_send:')) {
      const start = step.startsWith('delegation_start:');
      const content = `delegation_auto:${step.slice(step.indexOf(':') + 1)}`;
      const result = await callMain(start ? D.OP.START : D.OP.SEND,
        start ? { ...delegationTarget, content } : { delegationId, content });
      if (start && result.ok) delegationId = (result.data as { delegationId: string }).delegationId;
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `delegation work ${JSON.stringify(result)}` });
      return;
    }
    if (step === 'delegation_status') {
      const result = await callMain(D.OP.STATUS, delegationId ? { delegationId } : {});
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `delegation status ${JSON.stringify(result)}` });
      return;
    }
    if (step.startsWith('delegation_old_result:')) {
      const result = await callMain(D.OP.RESULT, { delegationId: step.slice('delegation_old_result:'.length), content: 'late old result' });
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `late report ${JSON.stringify(result)}` });
      return;
    }
    const delegated = step.match(/^\[Shelf delegation ([^\] ]+)\][\s\S]*?\n\ndelegation_auto:([\s\S]+)$/);
    if (delegated) {
      const [, id, phase] = delegated;
      const progress = await callMain(D.OP.PROGRESS, { delegationId: id, content: `Checking ${phase}` });
      if (phase.startsWith('slow:')) await sleep(2000, signal);
      if (phase.startsWith('manual:')) {
        send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: 'Waiting for explicit Work Note submission' });
        return;
      }
      const noteId = step.match(/^Work Note: ([\w-]+) \(revision \d+\)/m)?.[1];
      const workId = step.match(/^Work ID: ([\w-]+)\./m)?.[1];
      const note = noteId ? await callMain(NOTES_OP.GET, { id: noteId }) : undefined;
      const workNoteRevision = (note?.data as { revision?: number } | undefined)?.revision;
      const result = await callMain(D.OP.RESULT, {
        delegationId: id, content: `EXPERIMENT RESULT ${phase}`,
        ...(noteId ? { workId, workNoteRevision } : {}),
      });
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `worker submitted ${JSON.stringify({ progress, result })}` });
      const hold = phase.match(/^hold-after-report:(.+)$/)?.[1];
      if (hold) while (!existsSync(hold)) await sleep(50, signal);
      return;
    }

    // reloadfail — arm the next reloadSkills to fail; echo a reply so the e2e can
    // await the turn before triggering a skill change.
    if (step === 'reloadfail') {
      failNextReload = true;
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: 'reload armed to fail' });
      return;
    }

    if (step.startsWith('shelf_mcp:')) {
      const value = step.slice('shelf_mcp:'.length);
      const status = parseShelfMcpStatus(value === SHELF_MCP_STATE.AVAILABLE
        ? { state: value }
        : { state: SHELF_MCP_STATE.UNAVAILABLE, reason: value });
      send({ type: SHELF_MCP.STATUS, status });
      return;
    }

    // text:<msg> — streaming chunks + finalize (renderer-side: reply)
    if (step.startsWith('text:')) {
      const content = step.slice('text:'.length);
      const msgId = mintId('m');
      // Emit two stream chunks then finalize, exercising upsert pairing.
      const mid = Math.ceil(content.length / 2);
      send({ type: 'stream', msgId, streamType: 'text', content: content.slice(0, mid) });
      send({ type: 'stream', msgId, streamType: 'text', content: content.slice(mid) });
      send({ type: 'message', msgId, msgType: 'reply', content });
      return;
    }

    // completion:<msg> — wire shape emitted after Copilot ACP translates a
    // content-bearing task_complete signal (agent-providers#24).
    if (step.startsWith('completion:')) {
      const content = step.slice('completion:'.length);
      send({ type: 'message', msgId: mintId('completion'), msgType: 'reply', content });
      return;
    }

    // chunk:<msg> — stream text chunks under a FRESH msgId with NO finalize
    // message, mirroring copilot ACP boundary-split segments (chunk-only, they
    // settle only at turn-end idle — no per-segment finalize). Lets an E2E assert
    // the single-caret invariant: chaining `chunk:A|tool:x|chunk:B` must leave the
    // caret on ONLY the live segment, not every prior one. See agent-providers#27.
    if (step.startsWith('chunk:')) {
      const content = step.slice('chunk:'.length);
      const msgId = mintId('m');
      const mid = Math.ceil(content.length / 2);
      send({ type: 'stream', msgId, streamType: 'text', content: content.slice(0, mid) });
      send({ type: 'stream', msgId, streamType: 'text', content: content.slice(mid) });
      return;
    }

    // late_chunk:<ms>:<msg> — schedule content after query returns and its idle
    // status has been emitted. Uses an ordinary stream wire event; only timing is
    // special, mirroring provider notification callbacks that settle late.
    if (step.startsWith('late_chunk:')) {
      const [, delayRaw, ...contentParts] = step.split(':');
      const delayMs = Number(delayRaw);
      const content = contentParts.join(':');
      if (!Number.isFinite(delayMs) || delayMs < 0 || !content) return;
      const msgId = mintId('late');
      const timer = setTimeout(() => {
        lateTimers.delete(timer);
        send({ type: 'stream', msgId, streamType: 'text', content });
      }, delayMs);
      lateTimers.add(timer);
      return;
    }

    // late_append:<ms>:<base>:<tail> — one msgId receives a settled snapshot,
    // then a fuller snapshot after idle. This reproduces provider callbacks that
    // arrive after prompt settlement and verifies persistence updates the row
    // instead of appending a duplicate history entry.
    if (step.startsWith('late_append:')) {
      const [, delayRaw, base, ...tailParts] = step.split(':');
      const delayMs = Number(delayRaw);
      const tail = tailParts.join(':');
      if (!Number.isFinite(delayMs) || delayMs < 0 || !base || !tail) return;
      const msgId = mintId('late');
      send({ type: 'stream', msgId, streamType: 'text', content: base });
      const timer = setTimeout(() => {
        lateTimers.delete(timer);
        send({ type: 'stream', msgId, streamType: 'text', content: tail });
      }, delayMs);
      lateTimers.add(timer);
      return;
    }

    if (step.startsWith('thinking:')) {
      const content = step.slice('thinking:'.length);
      const msgId = mintId('m');
      send({
        type: 'message', msgId, msgType: 'fold_text',
        label: 'Thinking',
        body: { content, tone: 'muted' },
      });
      return;
    }

    if (Object.values(FAKE_FILE_CHANGES).some(scenario => scenario === step)) {
      if (step === FAKE_FILE_CHANGES.COPILOT_COMMAND) {
        const { createToolMetaCarry, translateSessionUpdate } = await import('../acp/translate');
        const { normalizeCopilotCommandOutput } = await import('../copilot/command-output');
        const carry = createToolMetaCarry();
        const descriptionId = mintId('acp-description');
        for (const update of [
          { sessionUpdate: 'tool_call' as const, toolCallId: descriptionId, title: '查詢現有待辦', kind: 'other' as const },
          { sessionUpdate: 'tool_call_update' as const, toolCallId: descriptionId, status: 'completed' as const,
            rawOutput: { content: '4 row(s) returned' } },
        ]) for (const message of translateSessionUpdate(carry(update))) send(message);
        for (const [title, command, content, status] of [
          ['建立目錄', 'mkdir "a b"', '\n<shellId: 14 completed with exit code 0>', 'completed'],
          ['讀取位置', 'pwd', '/fixture/project\n<shellId: 14 completed with exit code 0>', 'completed'],
          ['沒有命令資料', undefined, 'raw output', 'completed'],
          ['失敗命令', 'false', 'failure output', 'failed'],
        ] as const) {
          const toolCallId = mintId('acp-command');
          for (const update of [
            { sessionUpdate: 'tool_call' as const, toolCallId, title, kind: 'execute' as const, rawInput: { command } },
            { sessionUpdate: 'tool_call_update' as const, toolCallId, status,
              rawOutput: { content, structuredContent: { shellId: '14' } } },
          ]) for (const message of translateSessionUpdate(carry(normalizeCopilotCommandOutput(update)))) send(message);
        }
        return;
      }
      if (step === FAKE_FILE_CHANGES.COPILOT) {
        const { createToolMetaCarry, translateSessionUpdate } = await import('../acp/translate');
        const carry = createToolMetaCarry();
        for (const kind of ['read', 'edit'] as const) {
          const id = mintId('acp-file');
          const path = `/fixture/project/${kind}.txt`;
          for (const update of [
            { sessionUpdate: 'tool_call' as const, toolCallId: id, title: kind === 'read' ? 'View' : 'apply_patch', kind,
              locations: [{ path }] },
            { sessionUpdate: 'tool_call_update' as const, toolCallId: id, status: 'completed' as const,
              ...(kind === 'read' ? { rawOutput: { content: '/fixture/project/read.txt content' } }
                : { content: [{ type: 'diff' as const, path, oldText: 'before', newText: 'after' }] }) },
          ]) {
            for (const message of translateSessionUpdate(carry(update), '/fixture/project')) send(message);
          }
        }
        return;
      }
      if (step === FAKE_FILE_CHANGES.CLAUDE) {
        const { processMessage, createBlockMsgIdState } = await import('../claude');
        const state = createBlockMsgIdState();
        for (const [file, operation, failed] of [['created.txt', 'create', false], ['updated.txt', 'update', false], ['failed.txt', 'create', true]] as const) {
          const id = mintId('claude-file');
          const filePath = `/fixture/project/${file}`;
          processMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Write',
            input: { file_path: filePath, content: 'proposed content' } }] } } as any, send, '/fixture/project/', state);
          processMessage({ type: 'user', tool_use_result: { type: operation, filePath, content: 'actual content',
            structuredPatch: operation === 'update' ? [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', '+actual content'] }] : [] },
            message: { content: [{ type: 'tool_result', tool_use_id: id, content: failed ? 'permission denied' : 'written', is_error: failed }] },
          } as any, send, '/fixture/project/', state);
        }
        return;
      }
      if (step === FAKE_FILE_CHANGES.LEGACY) {
        send({ type: 'message', msgId: mintId('legacy-diff'), msgType: 'fold_diff', label: 'Legacy edit',
          subtitle: 'legacy.ts', body: { diff: { oldString: 'legacy before', newString: 'legacy after' } } });
        return;
      }
      const changes: Array<{ path: string; kind: { type: string; move_path?: string }; diff: string }> = [
        { path: 'a.ts', kind: { type: 'update' }, diff: '@@ -2,3 +2,3 @@\n context\n-before\n+after\n end\n@@ -16,2 +16,3 @@\n-old\n+new\n+inserted\n tail\n' },
        { path: 'b.ts', kind: { type: 'update' }, diff: '@@ -20 +20 @@\n-old-b\n+new-b\n' },
      ];
      if (step === FAKE_FILE_CHANGES.MIXED) changes.push(
        { path: 'added.md', kind: { type: 'add' }, diff: '```\noriginal added content\n```\n' },
        { path: 'deleted.ts', kind: { type: 'delete' }, diff: 'deleted content\n' },
        { path: 'moved.ts', kind: { type: 'update', move_path: '/fixture/project/destination.ts' }, diff: '\n\nMoved to: /fixture/project/destination.ts' },
        { path: 'empty.ts', kind: { type: 'delete' }, diff: '' },
        { path: 'invalid.ts', kind: { type: 'update' }, diff: '@@ -1,2 +1 @@\n-malformed\n+preserved\n' },
      );
      const item = { id: mintId('file-item'), type: 'fileChange', changes: changes.map(change => ({ ...change, path: `/fixture/project/${change.path}` })) };
      const status = step === FAKE_FILE_CHANGES.FAILED ? 'failed' : step === FAKE_FILE_CHANGES.DECLINED ? 'declined' : 'completed';
      // Exercise actual translation, then normal wire/main/renderer upserts.
      for (const [method, currentStatus] of [
        ['item/started', 'inProgress'], ['item/updated', 'inProgress'],
        ['item/completed', status], ['item/completed', status],
      ]) {
        for (const message of translateCodexAppServerNotification(method, { item: { ...item, status: currentStatus } }, { cwd: '/fixture/project' })) send(message);
      }
      send({ type: 'message', msgId: mintId('markdown'), msgType: 'fold_markdown', label: 'Details',
        body: { content: '**Ordinary Markdown stays expanded**' } });
      return;
    }

    if (step.startsWith('websearch:')) {
      send({
        type: 'message',
        msgId: mintId('m'),
        msgType: 'fold_markdown',
        label: 'Web search',
        subtitle: step.slice('websearch:'.length),
      });
      return;
    }

    if (step.startsWith('tool:') || step.startsWith('tool_err:')) {
      const isErr = step.startsWith('tool_err:');
      const toolName = step.slice((isErr ? 'tool_err:' : 'tool:').length);
      const toolUseId = mintId('t');
      send({
        type: 'message',
        msgId: toolUseId,
        msgType: 'fold_code',
        label: toolName,
        subtitle: '{}',
        body: { content: isErr ? `${toolName} failed` : `${toolName} ok` },
        ...(isErr ? { errorMessage: 'Tool returned an error' } : {}),
      });
      return;
    }

    // subagent:<label> — a Task/Agent subagent. The outer tool_use is a top-level
    // card; the subagent's inner activity carries parentToolUseId so the renderer
    // nests it UNDER that card. NO task_event is emitted (a real subagent is
    // dropped from the panel by routeTask before the wire). See subagent-display.
    if (step.startsWith('subagent:')) {
      const label = step.slice('subagent:'.length) || 'research';
      const outerId = mintId('t');
      // Outer Agent/Task tool_use — pending card in the message list.
      send({ type: 'message', msgId: outerId, msgType: 'fold_code', label: 'Task', subtitle: label });
      // Inner subagent step: a nested tool_use card.
      send({
        type: 'message', msgId: mintId('t'), msgType: 'fold_code',
        label: 'Read', subtitle: 'inner.ts',
        body: { content: 'inner read ok' },
        parentToolUseId: outerId,
      });
      // Inner subagent step: nested prose.
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `subagent step: ${label}`, parentToolUseId: outerId });
      // Outer tool_result — completes the Agent card (same msgId upsert, top-level).
      send({
        type: 'message', msgId: outerId, msgType: 'fold_code',
        label: 'Task', subtitle: label,
        body: { content: `subagent done: ${label}` },
      });
      return;
    }

    if (step.startsWith('permission:')) {
      const restricted = step === 'permission:restricted';
      const toolName = restricted ? 'Write' : step.slice('permission:'.length);
      const toolUseId = mintId('t');
      send({ type: 'permission_request', toolUseId, toolName, input: {}, ...(restricted ? { constraints: { defaultToDeny: true, allowSession: false } } : {}) });
      const { allow, message } = await new Promise<{ allow: boolean; message?: string }>((resolve) => {
        pendingPermissions.set(toolUseId, {
          resolve: (allow, message) => resolve({ allow, message }),
        });
        signal.addEventListener('abort', () => resolve({ allow: false, message: 'turn aborted' }), { once: true });
      });
      pendingPermissions.delete(toolUseId);
      send({
        type: 'message',
        msgId: mintId('m'),
        msgType: 'system',
        content: allow
          ? `permission allowed: ${toolName}`
          : `permission denied: ${toolName}${message ? ` (${message})` : ''}`,
      });
      return;
    }

    // webfetch:<url> — call the real web.fetch app-tool op so the downstream
    // per-origin gate (main handleAppTool → web-permission popup) is exercised
    // E2E. The actual network fetch will fail in tests (unreachable host); we're
    // testing the gate, so the result is just echoed.
    if (step.startsWith(`${WEB_DOWNLOAD.tool}:`)) {
      const url = step.slice(WEB_DOWNLOAD.tool.length + 1);
      const res = await callMain(WEB_DOWNLOAD.op, { url });
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `${WEB_DOWNLOAD.tool} ${JSON.stringify(res)}` });
      return;
    }
    if (step.startsWith('webfetch:')) {
      const url = step.slice('webfetch:'.length);
      const res = await callMain('web.fetch', { url, method: 'GET' });
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `webfetch ${JSON.stringify(res)}` });
      return;
    }

    // browser_open:<url> — call the real web.open app-tool op so the per-call
    // Open/Deny popup (main handleAppTool → browser-open) and the open-Web-tab
    // path are exercised E2E. Echo the result for the spec to assert.
    if (step.startsWith('browser_open:')) {
      // `browser_open:<url>` or `browser_open:<url> <reason>` (optional reason,
      // space-separated — `|` can't be used, it's the chain separator). URLs
      // carry no spaces, so the first space cleanly delimits the reason.
      const rest = step.slice('browser_open:'.length);
      const sp = rest.indexOf(' ');
      const url = sp === -1 ? rest : rest.slice(0, sp);
      const reason = sp === -1 ? undefined : rest.slice(sp + 1);
      const res = await callMain('web.open', { url, reason });
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `browser_open ${JSON.stringify(res)}` });
      return;
    }

    // Open the real New Worktree dialog without creating a checkout.
    if (step.startsWith('worktree_create:')) {
      const branch = step.slice('worktree_create:'.length).trim();
      const res = await callMain(WORKTREE_PROPOSE_CREATE_OP, { branch });
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `worktree_create ${JSON.stringify(res)}` });
      return;
    }

    if (step.startsWith('worktree_merge:')) {
      const res = await runBridgeTool(M.OP, { targetBranch: step.slice('worktree_merge:'.length) });
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: 'worktree_merge\n\n```json\n' + JSON.stringify(res) + '\n```' });
      return;
    }

    // worktree_finish — opens the real Finish gate only for the caller's
    // worktree. Main rejects the base project with an explanatory tool result.
    if (step === 'worktree_finish') {
      const res = await callMain('worktree.propose_finish', {});
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `worktree_finish ${JSON.stringify(res)}` });
      return;
    }

    if (step === 'picker_single' || step === 'picker_combo' || step === 'picker_multi' || step === 'picker_input' || step === 'picker_number') {
      const id = mintId('p');
      const prompts =
        step === 'picker_single' ? pickerSinglePrompts() :
        step === 'picker_combo'  ? pickerComboPrompts() :
        step === 'picker_multi'  ? pickerMultiPrompts() :
        step === 'picker_input'  ? [{ question: 'Type something', multiSelect: false, options: [], inputType: 'text' as const }] :
        /* picker_number */         [{ question: 'Type a number', multiSelect: false, options: [], inputType: 'integer' as const }];
      send({ type: 'picker_request', id, prompts });
      const payload = await new Promise<PickerResolvePayload>((resolve) => {
        pendingPickers.set(id, { resolve });
        // Wire abort: stop() → resolve as cancelled so awaiting promise
        // doesn't strand the turn (otherwise the finally cleanup never
        // runs because we're stuck on this await).
        signal.addEventListener('abort', () => resolve({ cancelled: true }), { once: true });
      });
      pendingPickers.delete(id);
      // Echo result so spec can assert the renderer→provider IPC round-trip.
      const echo = 'cancelled' in payload
        ? 'picker_answers:cancelled'
        : `picker_answers:${JSON.stringify(payload.answers)}`;
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: echo });
      return;
    }

    // task:<id> — a running background task (executionId-less task_event lane).
    if (step.startsWith('task:')) {
      const id = step.slice('task:'.length);
      send({
        type: 'task_event',
        kind: 'started',
        task: { id, type: 'shell', label: `bg ${id}`, status: 'running', done: false },
      });
      return;
    }

    // taskdone:<id> — completed background task + stash its output for read.
    if (step.startsWith('taskdone:')) {
      const id = step.slice('taskdone:'.length);
      taskOutputs.set(id, `output of ${id}\nexit code 0`);
      send({
        type: 'task_event',
        kind: 'done',
        task: { id, type: 'shell', label: `bg ${id}`, status: 'completed', summary: `bg ${id} completed (exit 0)`, done: true },
      });
      return;
    }

    // taskfail:<id> — a failed background task (terminal, carries an error). Used
    // to assert that a failed card is NOT auto-dismissed (the user must see it).
    if (step.startsWith('taskfail:')) {
      const id = step.slice('taskfail:'.length);
      send({
        type: 'task_event',
        kind: 'done',
        task: { id, type: 'shell', label: `bg ${id}`, status: 'failed', summary: `bg ${id} failed (exit 1)`, done: true, error: 'exit 1' },
      });
      return;
    }

    // usage — emit a MID-TURN `state:'streaming'` status carrying usage/quota
    // (contextUsage + rateLimits), the way copilot piggybacks quotaSnapshots on
    // assistant.usage / session.usage_info. Lets an E2E assert the status bar
    // surfaces mid-turn quota — and guards the regression where main dropped
    // streaming-status metrics (only terminal idle must be stripped). See agent-core#10.
    if (step === 'usage') {
      send({
        type: 'status',
        state: 'streaming',
        contextUsage: { text: 'ctx: 42%', severity: 'normal' },
        rateLimits: [{
          text: 'quota: 7%', severity: 'normal', quotaDescription: 'Percent remaining',
          resetAt: Date.UTC(2099, 11, 31, 16, 5),
        }],
      });
      return;
    }

    if (step === 'account-logout') {
      send({ type: 'status', accountChanged: true, credits: null, rateLimits: [] });
      return;
    }

    if (step.startsWith('running-detail:')) {
      send({ type: 'status', runningDetail: step.slice('running-detail:'.length) || null });
      return;
    }

    // plan:<markdown> — emit a plan / todo-list side-channel update. Routed to
    // PlanPanel (tab.currentPlan), NOT the timeline and NOT the background-tasks
    // panel — lets an E2E assert the plan/todo surface renders independently of
    // background tasks. See agent-ui#5 (plan side-channel) / #69.
    if (step.startsWith(FAKE_ACP_PLAN_PREFIX)) {
      const update = JSON.parse(step.slice(FAKE_ACP_PLAN_PREFIX.length)) as SessionUpdate;
      for (const message of accumulateAcpPlan(update) ?? []) send(message);
      return;
    }
    if (step.startsWith('plan:')) {
      send({ type: 'plan', content: step.slice('plan:'.length) });
      return;
    }

    // apptool:<op> — exercise the app-tool bridge end-to-end: call main via
    // callMain(op) and render the result as a reply so an E2E can assert the
    // round-trip (agent-server → main handler → skills-store → reply).
    // `apptool:<op>` or `apptool:<op>:<jsonArgs>` — op names are `resource.verb`
    // (a dot, never a colon), so the FIRST colon after the op cleanly separates
    // optional JSON args. Args let an E2E drive ops that need input (e.g. a
    // worktree branch) without a dedicated per-op scenario.
    if (step.startsWith('apptool:')) {
      const rest = step.slice('apptool:'.length);
      const colonIdx = rest.indexOf(':');
      const op = colonIdx >= 0 ? rest.slice(0, colonIdx) : rest;
      let args: Record<string, unknown> = {};
      if (colonIdx >= 0) {
        const argStr = rest.slice(colonIdx + 1);
        try {
          args = JSON.parse(argStr) as Record<string, unknown>;
        } catch {
          send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `apptool ${op} bad-args ${argStr}` });
          return;
        }
      }
      if (op === CONSULTATION_OP.SUBMIT && !isConsultant) {
        send({ type: 'error', error: 'Consultation submission requires a consultant session' });
        return;
      }
      const res = await callMain(op, args);
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `apptool ${op} ${JSON.stringify(res)}` });
      return;
    }

    // serverexecution:<msg> — a server-initiated turn (auto-resume prose after a
    // background task finishes). Opens a fresh executionId via execution_started, emits
    // the prose tagged with it, then closes with that turn's idle. The renderer
    // still displays one linear timeline; executionId is lifecycle routing only.
    if (step.startsWith('serverexecution:')) {
      const content = step.slice('serverexecution:'.length);
      const executionId = mintId('t');
      send({ type: 'execution_started', executionId });
      send({ type: 'status', state: 'streaming', executionId });
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content, executionId });
      send({ type: 'status', state: 'idle', executionId });
      return;
    }

    // env:<NAME> — echo the exec process's env var as a plain reply, so an E2E
    // can prove project-env injection reached the agent-server (the exec proc
    // inherits the injected map). Normal wire shape (reply), not a test-only event.
    if (step.startsWith('env:')) {
      const name = step.slice('env:'.length);
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `env ${name}=${process.env[name] ?? ''}` });
      return;
    }

    // credit — arm the post-turn account-status refresh. The credit segment is
    // NOT emitted inline (it's account-level, executionId-less); refreshAccountStatus
    // fires it after the turn closes, exercising the real delivery path
    // (post-turn fire → session sink → status bar). See agent-providers#26.
    if (step === 'credit') {
      emitCreditNext = true;
      send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: 'credit armed' });
      return;
    }

    if (step === 'auth_required') {
      reportAuthenticatedCapabilities = true;
      send({ type: 'auth_required', provider: FAKE_AUTH_DISPLAY_NAME });
      return;
    }

    if (step === 'auth_required_sdk') {
      sdkManagedAuthRequired = true;
      send({
        type: 'capabilities',
        authRequired: true,
        authMethod: {
          kind: 'sdk-managed',
          instructions: [{ command: 'fake auth login', label: 'run on the agent host' }],
          loginCommand: "printf 'fake auth login launched\\n'",
        },
      });
      send({ type: 'auth_required', provider: FAKE_AUTH_DISPLAY_NAME });
      return;
    }

    if (step.startsWith('auth_required_api_key:')) {
      send({
        type: 'capabilities',
        authRequired: true,
        authMethod: {
          kind: 'api-key',
          envVar: 'FAKE_API_KEY',
          setupUrl: step.slice('auth_required_api_key:'.length),
        },
      });
      send({ type: 'auth_required', provider: FAKE_AUTH_DISPLAY_NAME });
      return;
    }

    if (step.startsWith('error:')) {
      send({ type: 'error', error: step.slice('error:'.length) });
      return;
    }

    if (step === 'missing-conversation-on-wake') {
      send({ type: 'context_patch', patch: { lastSdkSessionId: 'fake-missing-conversation' } });
      return;
    }
    if (step.startsWith(FAKE_STOP.RECOVERY_GATE_PREFIX)) {
      stopRecoveryGate = step.slice(FAKE_STOP.RECOVERY_GATE_PREFIX.length);
      return;
    }
    if (step.startsWith(FAKE_STOP.CONFIRM_GATE_PREFIX)) {
      stopConfirmationGate = step.slice(FAKE_STOP.CONFIRM_GATE_PREFIX.length);
      return;
    }
    if (step === FAKE_STOP.RECOVER || step === FAKE_STOP.RECOVER_FAIL_ONCE) {
      stopRecovery = step === FAKE_STOP.RECOVER ? 'success' : 'fail-once';
      return;
    }
    if (step === FAKE_STOP.RECOVER_AUTH) {
      restoreRequiresAuth = true;
      stopRecovery = 'success';
      return;
    }

    if (step.startsWith('delay:')) {
      const ms = Number(step.slice('delay:'.length));
      if (Number.isFinite(ms) && ms > 0) await sleep(ms, signal);
      return;
    }

    // Unknown — echo as plain reply so the user sees something during dev.
    send({
      type: 'message',
      msgId: mintId('m'),
      msgType: 'reply',
      content: `fake-echo: ${step}`,
    });
  }

  return ownConversationRestore({
    bindSessionSend(send) { sessionSend = send; },
    hasStoppedConversation: () => needsStopRecovery || reconcileConfiguration !== undefined,
    async restoreStoppedConversation() {
      const generation = restoreGeneration;
      if (stopRecoveryGate) {
        await waitForStopGate(stopRecoveryGate);
        if (generation !== restoreGeneration) throw new Error('Fake conversation changed during restore');
        stopRecoveryGate = undefined;
      } else {
        await sleep(750);
      }
      if (generation !== restoreGeneration) throw new Error('Fake conversation changed during restore');
      if (restoreRequiresAuth) {
        sessionSend({ type: 'auth_required', provider: FAKE_AUTH_DISPLAY_NAME });
        throw new Error('Fake provider sign-in is required to restore this conversation');
      }
      if (stopRecovery === 'fail-once') {
        stopRecovery = 'success';
        throw new Error('Fake Codex thread recovery failed');
      }
      needsStopRecovery = false;
      stopRecovery = undefined;
      sessionSend({ type: 'capabilities', ...nativePermissionCapabilities() });
      reconcileConfiguration?.();
      reconcileConfiguration = undefined;
    },
    configRequiresIdle(key) { return key === CONFIG_EDIT_KEYS.EFFORT; },
    onConfigurationReadback(_key, reconcile) { reconcileConfiguration = reconcile; },
    async configure({ key, value }, send) {
      if (value === 'fake-config-rejected') throw new ConfigControlRejectedError('Fake configuration rejected before submission');
      if (value === 'fake-config-error') throw new Error('Fake configuration was not confirmed');
      if (key === CONFIG_EDIT_KEYS.MODEL) currentModel = value;
      else if (key === CONFIG_EDIT_KEYS.EFFORT) currentEffort = value;
      else if (key === CONFIG_EDIT_KEYS.NATIVE_MODE) nativeMode = value;
      else if (key === CONFIG_EDIT_KEYS.NATIVE_PERMISSION) nativePermission = value;
      else if (key === CONFIG_EDIT_KEYS.NATIVE_APPROVAL) nativeApproval = value;
      send({ type: 'capabilities', ...nativePermissionCapabilities({ [key]: value }) });
    },
    async query(input: QueryInput, send: SendFn): Promise<void> {
      const controller = new AbortController();
      abortController = controller;
      input.bindWorkInterrupt?.(async () => controller.abort());
      const signal = controller.signal;
      lastSend = send;

      if (isConsultant) {
        send({ type: 'status', state: 'streaming', sessionId: input.sessionId });
        try {
          const id = /^Consultation ID: ([\w-]+)$/mi.exec(input.prompt)?.[1];
          if (id) {
            const lastSdkSessionId = input.prompt.includes('missing-conversation-on-wake')
              ? 'fake-missing-conversation' : `fake-consultation-${id}`;
            send({ type: 'context_patch', patch: { lastSdkSessionId } });
          }
          if (id && !input.prompt.includes('fake_consultation_no_submit')) {
            const content = input.prompt.includes('fake_consultation_code_block')
              ? 'Fake consultation conclusion\n\n```text\nRead-only evidence\n```'
              : 'Fake consultation conclusion';
            const result = await callMain(CONSULTATION_OP.SUBMIT, { consultationId: id, content });
            if (!result.ok) send({ type: 'error', error: result.error ?? 'Consultation submission failed' });
          } else {
            send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: 'Fake read-only consultation' });
          }
        } finally {
          send({ type: 'status', state: 'idle' });
          abortController = null;
        }
        return;
      }

      if (input.invocation) {
        if (_representedProvider === COPILOT_PROVIDER) {
          try { assertCopilotSkillInput(input); }
          catch (error) {
            send({ type: 'error', error: (error as Error).message });
            send({ type: 'status', state: 'idle' });
            return;
          }
        }
        send({ type: 'status', state: 'streaming' });
        send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `App skill ${input.invocation.skillName}: ${input.invocation.args}${input.attachments?.length ? `\nAttachments: ${input.attachments.length}` : ''}` });
        send({ type: 'status', state: 'idle' });
        return;
      }

      // Config-edit turn: mirror the real providers — emit a `system` divider
      // and close the turn. No scenario chain runs (prompt is empty).
      if (input.configEdit) {
        const { key, value } = input.configEdit;
        send({ type: 'status', state: 'streaming' });
        if (process.env[FAKE_TEST_ENV.NATIVE_PERMISSIONS] === '1') {
          if (key === 'model') currentModel = value;
          else if (key === 'effort') currentEffort = value;
          else if (key === 'nativeMode') nativeMode = value;
          else if (key === 'nativePermission') nativePermission = value;
          else if (key === 'nativeApproval') nativeApproval = value;
          send({ type: 'capabilities', ...nativePermissionCapabilities({ [key]: value }) });
        }
        send({ type: 'message', msgId: mintId('m'), msgType: 'system', content: formatConfigAck(key, value) });
        send({ type: 'status', state: 'idle' });
        return;
      }

      // /mcp /skills: mirror the real providers — provider-intercepted read-only
      // listing composed as canned markdown (each provider owns its own card;
      // no cross-provider result type). Emitted as a plain `reply`.
      const slash = parseSlashPrefix(inputPromptForDispatch(input));
      if (slash?.args && ['model', 'effort', 'permission'].includes(slash.cmd)) {
        const key = slash.cmd === 'permission' ? CONFIG_EDIT_KEYS.NATIVE_PERMISSION : slash.cmd as 'model' | 'effort';
        if (key === CONFIG_EDIT_KEYS.MODEL) currentModel = slash.args;
        else if (key === CONFIG_EDIT_KEYS.EFFORT) currentEffort = slash.args;
        else nativePermission = slash.args;
        send({ type: 'capabilities', ...nativePermissionCapabilities({ [key]: slash.args }) });
        send({ type: 'message', msgId: mintId('m'), msgType: 'system', content: formatConfigAck(key, slash.args) });
        send({ type: 'status', state: 'idle' });
        return;
      }
      // Wire-level clear fixture: the real Copilot provider emits the same
      // contextUsage null sentinel after replacing its ACP session. Keep quota
      // untouched so E2E covers the session-vs-account status boundary.
      if (slash?.cmd === 'clear') {
        send({ type: 'status', contextUsage: null });
        send({ type: 'message', msgId: mintId('m'), msgType: 'system', content: 'Fake context cleared.' });
        send({ type: 'status', state: 'idle' });
        return;
      }
      if (slash && (slash.cmd === 'mcp' || slash.cmd === 'skills')) {
        send({ type: 'status', state: 'streaming' });
        const content = slash.cmd === 'mcp'
          ? `2 MCP servers:\n\n${mdTable(['Server', 'Status'], [
              ['`fake-fs`', 'connected'],
              ['`fake-db`', 'failed (down)'],
            ])}`
          : `1 skill:\n\n${mdTable(['Skill', 'Source', 'Description'], [
              ['`fake-skill`', 'app', 'a fake skill'],
            ])}`;
        send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content });
        send({ type: 'status', state: 'idle' });
        return;
      }

      if (input.prompt === FAKE_SESSION_WRITES_LOST) {
        send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: 'Completed response before save failure.' });
        send({ type: 'status', state: 'idle' });
        await new Promise(resolve => setTimeout(resolve, 100));
        const { reportSessionWritesLost } = await import('../claude');
        reportSessionWritesLost({ type: 'system', subtype: 'session_writes_lost', session_id: 'fixture-current',
          error_code: 'ENOSPC', lost: ['transcript'], transcript_session_ids: ['fixture-earlier'],
        }, send);
        return;
      }

      send({ type: 'status', state: 'streaming', sessionId: input.sessionId });

      try {
        if (input.prompt === 'inspect shell context') {
          send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content: `Provider prompt: ${modelInputPrompt(input)}` });
          return;
        }
        const mentionProbe = /^read-mention @("(?:[^"\\]|\\.)*") after$/.exec(input.prompt);
        if (mentionProbe) {
          const relative = JSON.parse(mentionProbe[1]) as string;
          const content = readFileSync(resolve(input.cwd, relative), 'utf8');
          send({ type: 'message', msgId: mintId('m'), msgType: 'reply', content });
          return;
        }
        for (const step of parseChain(input.prompt)) {
          if (signal.aborted) break;
          await runStep(step, send, signal);
        }
      } catch (err: any) {
        if (err?.message !== 'aborted') {
          send({ type: 'error', error: err?.message ?? String(err) });
        }
      } finally {
        // Resolve any dangling pickers/permissions as cancelled so awaiting
        // promises don't leak across turn boundaries.
        for (const [, p] of pendingPickers) p.resolve({ cancelled: true });
        pendingPickers.clear();
        for (const [, p] of pendingPermissions) p.resolve(false, 'turn aborted');
        pendingPermissions.clear();
        send({ type: 'status', state: 'idle' });
        abortController = null;
      }
    },

    async refreshAccountStatus(_cache, send): Promise<void> {
      // Mirror copilot: emit an account-level credit segment (executionId-less) after
      // a turn, only when the `credit` step armed it. Consumed once.
      if (!emitCreditNext) return;
      emitCreditNext = false;
      send({
        type: 'status',
        credits: {
          text: 'premium: 3/10 (30%)', severity: 'normal', quotaDescription: 'Used / limit (percent used)',
          resetAt: Date.UTC(2099, 11, 31, 15, 30),
        },
      });
    },

    async stop(): Promise<void> {
      if (stopConfirmationGate) {
        await waitForStopGate(stopConfirmationGate);
        stopConfirmationGate = undefined;
      }
      needsStopRecovery = stopRecovery !== undefined;
      abortController?.abort();
      // Late provider callbacks model Copilot work that outlives prompt
      // settlement. Stopping the session must cancel those too.
      for (const timer of lateTimers) clearTimeout(timer);
      lateTimers.clear();
    },

    dispose(): void {
      restoreGeneration++;
      abortController?.abort();
      for (const timer of lateTimers) clearTimeout(timer);
      lateTimers.clear();
      if (fakeLoginTimer) clearTimeout(fakeLoginTimer);
      fakeLoginTimer = null;
      fakeLoginSend = null;
      pendingPickers.clear();
      pendingPermissions.clear();
      taskOutputs.clear();
    },
    reconnect() { restoreGeneration++; },
    resetSession() {
      restoreGeneration++;
      needsStopRecovery = false;
      stopRecovery = undefined;
      stopRecoveryGate = undefined;
    },

    async reloadSkills() {
      // Mirror the real providers: no-op (reloaded:false) until a turn has run
      // (lastSend captured = a "live session"), then report a re-scan so the
      // agent-server emits a `skills_reloaded` line. The `reloadfail` scenario
      // forces an ok:false outcome to exercise the error line. Drives the e2e.
      if (!lastSend) return { reloaded: false, ok: true };
      if (failNextReload) {
        failNextReload = false;
        return { reloaded: true, ok: false, error: 'fake reload failure' };
      }
      return { reloaded: true, ok: true };
    },

    async queryPreferenceOptions(_context, draft) {
      if (worktreeAuthRequired) {
        return unavailableWorktreePrefs('Sign in to see preference options.', 'auth-required');
      }
      const retiredCwd = process.env[FAKE_TEST_ENV.RETIRED_MODEL_CWD];
      const models = Object.values(FAKE_WORKTREE_MODEL).filter(value => !(retiredCwd && _context.cwd.endsWith(retiredCwd) && value === FAKE_WORKTREE_MODEL.PRO)).map(value => ({ value, displayName: value }));
      const efforts = retiredCwd && _context.cwd.endsWith(retiredCwd) && !draft.model ? ['low', 'high']
        : draft.model === FAKE_WORKTREE_MODEL.UNKNOWN_EFFORT ? []
        : draft.model === FAKE_WORKTREE_MODEL.PRO || draft.model === FAKE_WORKTREE_MODEL.REJECTED ? ['high', 'max'] : ['low', 'medium'];
      return {
        model: worktreePrefOptions(models, 'No fake models available.'),
        effort: worktreePrefOptions(efforts.map(value => ({ value, displayName: value })), 'No effort information for this model.'),
      };
    },

    async gatherCapabilities(
      _cwd: string,
      _sessionId?: string,
      intent?: AgentPrefs,
      _cache?,
      _appId?,
      restoreContext?,
      worktreePrefs?,
      role?,
      restoreConversation?,
    ): Promise<ProviderCapabilities> {
      isConsultant = role === CONSULTANT_ROLE;
      if (restoreConversation && restoreContext?.lastSdkSessionId === 'fake-missing-conversation') {
        throw new Error('Fake original conversation is unavailable');
      }
      // Test hook: a spec launches with SHELF_TEST_CAPS_FAIL=1 to drive the
      // init-failed path — the caps RPC throws → agent-server replies with an
      // `error` payload → remote.ts rejects → startSession marks init 'failed'.
      // Lets an E2E assert the init-readiness gate (locked input, no send, Retry
      // pane) deterministically. Scoped to that spec's own app instance, so it
      // never affects other SHELF_TEST_MODE specs.
      if (intent?.model === FAKE_RETIRED_MODEL) {
        throw new AgentInitializationError('Saved model is unavailable', {
          kind: AgentInitRecoveryKind.CLEAR_SAVED_MODEL, model: intent.model,
        });
      }
      for (const key of Object.values(CONFIG_EDIT_KEYS)) {
        if (intent?.[key] === FAKE_RETIRED_MODEL) {
          throw new AgentInitializationError(`Saved ${key} is unavailable`, savedPrefRecovery(key, intent[key]));
        }
      }
      if (process.env[FAKE_TEST_ENV.CAPS_FAIL] === '1') {
        throw new Error('fake init failure (SHELF_TEST_CAPS_FAIL)');
      }
      if (failNextPostLoginCapabilities) {
        failNextPostLoginCapabilities = false;
        throw new Error('fake post-login capabilities failure (SHELF_TEST_POST_LOGIN_CAPS_FAIL)');
      }
      // Test hook: SHELF_TEST_CAPS_DELAY=<ms> holds init in 'starting' long
      // enough for an E2E to observe the not-ready overlay before it clears to
      // 'ready'. Same scoping as CAPS_FAIL (that spec's own app instance).
      const capsDelay = Number(process.env[FAKE_TEST_ENV.CAPS_DELAY]);
      if (Number.isFinite(capsDelay) && capsDelay > 0) await sleep(capsDelay);
      const workerAttempts = process.env[FAKE_TEST_ENV.WORKER_CAPS_ATTEMPTS];
      if (workerAttempts && _cwd.endsWith('-feature-init-timeout')) {
        appendFileSync(workerAttempts, 'probe\n');
        const attempts = readFileSync(workerAttempts, 'utf8').trim().split('\n').length;
        if (attempts <= Number(process.env[FAKE_TEST_ENV.WORKER_CAPS_TIMEOUT])) await sleep(32_000);
      }
      const childAuthCwd = process.env[FAKE_TEST_ENV.WORKTREE_CHILD_AUTH];
      if (!worktreeAuthenticated && childAuthCwd && _cwd.endsWith(childAuthCwd)) worktreeAuthRequired = true;
      const retiredCwd = process.env[FAKE_TEST_ENV.RETIRED_MODEL_CWD];
      if (!worktreeAuthRequired && retiredCwd && _cwd.endsWith(retiredCwd) && !intent?.model && worktreePrefs?.effort === 'max') {
        throw new AgentInitializationError('Default child model rejected max effort', savedPrefRecovery(CONFIG_EDIT_KEYS.EFFORT, 'max'));
      }
      if (!worktreeAuthRequired && intent?.model === FAKE_WORKTREE_MODEL.REJECTED && worktreePrefs?.model) {
        throw new AgentInitializationError('Child rejected the selected worktree model', savedPrefRecovery(CONFIG_EDIT_KEYS.MODEL, intent.model));
      }
      if (!worktreeAuthRequired && (worktreePrefs || process.env[FAKE_TEST_ENV.NATIVE_PERMISSIONS] === '1')) {
        if (worktreePrefs) worktreePrefsCwd = _cwd;
        if (intent?.model) currentModel = intent.model;
        if (intent?.effort) currentEffort = intent.effort;
        if (intent?.nativeMode) nativeMode = intent.nativeMode;
        if (intent?.nativePermission) nativePermission = intent.nativePermission;
        if (intent?.nativeApproval) nativeApproval = intent.nativeApproval;
        return nativePermissionCapabilities();
      }
      return {
        models: reportAuthenticatedCapabilities
          ? [{ value: 'fake-model-after-auth', displayName: 'fake-model-after-auth' }]
          : [{ value: 'fake-model', displayName: 'fake-model' }],
        permissionModes: [{ value: 'default', displayName: 'ask' }],
        permissionControl: SHELF_PERMISSION_CONTROL,
        effortLevels: [],
        // Enough entries to OVERFLOW the slash-menu fold (max-height scroll) so
        // e2e can exercise render-all + scroll-into-view. mcp/skills stay first
        // for the dispatch tests; the rest are inert autocomplete-only fillers.
        appSkillCommands: { available: true },
        slashCommands: [
          { name: 'mcp', description: 'List loaded MCP servers' },
          { name: 'skills', description: 'List loaded skills' },
          { name: 'alpha', description: 'Filler command alpha' },
          ...(_representedProvider === COPILOT_PROVIDER ? [{ name: 'my-skill', description: 'Fixture native skill', shelfSkillName: 'my-skill' }] : []),
          { name: 'bravo', description: 'Filler command bravo' },
          { name: 'charlie', description: 'Filler command charlie' },
          { name: 'delta', description: 'Filler command delta' },
          { name: 'echo', description: 'Filler command echo' },
          { name: 'foxtrot', description: 'Filler command foxtrot' },
          { name: 'golf', description: 'Filler command golf' },
          { name: 'hotel', description: 'Filler command hotel' },
          { name: 'india', description: 'Filler command india' },
          { name: 'juliet', description: 'Filler command juliet' },
          { name: 'kilo', description: 'Filler command kilo' },
          { name: 'lima', description: 'Filler command lima' },
          { name: 'review-pr', description: 'Review a pull request' },
          { name: 'review', description: 'Review changes' },
          { name: 'zulu', description: 'Filler command zulu (last)' },
        ],
        authMethod: sdkManagedAuthRequired
          ? {
              kind: 'sdk-managed',
              instructions: [{ command: 'fake auth login', label: 'run on the agent host' }],
              loginCommand: "printf 'fake auth login launched\\n'",
            }
          // Declare an oauth method so the AuthPane shows the interactive Login
          // button (device-flow) when auth_required fires.
          : { kind: 'oauth', instructions: [{ command: 'fake login', label: 'fake device flow' }] },
        authRequired: worktreeAuthRequired || sdkManagedAuthRequired || undefined,
      };
    },

    // Interactive device-flow login (deterministic fake for E2E). startLogin
    // emits a verification prompt immediately. By default it stays pending until
    // cancelLogin resolves it as cancelled. The opt-in success hook completes on
    // a short timer so E2E can exercise the real post-login re-probe lifecycle.
    startLogin(_cwd, send) {
      fakeLoginSend = send;
      send({
        type: 'auth_login_prompt',
        provider: FAKE_AUTH_DISPLAY_NAME,
        verificationUri: 'https://github.com/login/device',
        userCode: 'FAKE-CODE',
        prefilledUri: 'https://github.com/login/device?user_code=FAKE-CODE',
      });
      if (process.env[FAKE_TEST_ENV.LOGIN_SUCCESS] === '1') {
        fakeLoginTimer = setTimeout(() => {
          fakeLoginTimer = null;
          if (!fakeLoginSend) return;
          failNextPostLoginCapabilities = process.env[FAKE_TEST_ENV.POST_LOGIN_CAPS_FAIL] === '1';
          worktreeAuthRequired = false;
          worktreeAuthenticated = true;
          restoreRequiresAuth = false;
          fakeLoginSend({ type: 'auth_login_done', provider: FAKE_AUTH_DISPLAY_NAME, ok: true });
          fakeLoginSend = null;
        }, 25);
      }
    },

    cancelLogin() {
      if (fakeLoginTimer) clearTimeout(fakeLoginTimer);
      fakeLoginTimer = null;
      fakeLoginSend?.({ type: 'auth_login_done', provider: FAKE_AUTH_DISPLAY_NAME, ok: false, cancelled: true });
      fakeLoginSend = null;
    },

    resolvePermission(toolUseId, allow, message) {
      const p = pendingPermissions.get(toolUseId);
      if (p) p.resolve(allow, message);
    },

    resolvePicker(id, payload) {
      const p = pendingPickers.get(id);
      if (p) p.resolve(payload);
    },

    async readTaskOutput(taskId: string): Promise<string> {
      const out = taskOutputs.get(taskId);
      if (out === undefined) throw new Error(`No output for task ${taskId}`);
      return out;
    },

    // Mirror claude: stopping a task emits a terminal 'stopped' task_event on the
    // executionId-less lane (here via the last turn's send), which the panel waits for
    // before removing the card. No-op if no turn has run yet.
    async stopTask(taskId: string): Promise<void> {
      lastSend?.({
        type: 'task_event',
        kind: 'done',
        task: { id: taskId, type: 'shell', label: `bg ${taskId}`, status: 'stopped', summary: `bg ${taskId} stopped`, done: true },
      });
    },
  });
}
