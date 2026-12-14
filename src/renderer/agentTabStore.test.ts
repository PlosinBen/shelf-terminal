import { EXECUTION_STATE as ES } from '@shared/agent-execution';
import { SKILL_COMMAND_AVAILABILITY as SCA } from '@shared/skill-invocation';
import { selectSkillCommand, setSkillCommandMenu, reconcileSkillCommandSelection } from './agentTabStore';
import { AgentInitRecoveryKind } from '@shared/agent-init-recovery';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
import { SHELF_MCP_STATE, SHELF_MCP_FAILURE } from '@shared/shelf-mcp';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AgentMsg } from './components/AgentMessage';
import * as diagnostics from './debugLog';
import { AGENT_STREAM_LOG_TAG } from '@shared/agent-stream-diagnostics';
import { bindAgentStoreSubscriptions } from './agentTabSubscriptions';
import { emitAgent } from './events';

// Mock the IDB storage module — we don't want real IndexedDB calls,
// and we need to control load/save timing for race tests.
const mockedStorage = vi.hoisted(() => ({
  loadAgentMessagesLatest: vi.fn<(sessionId: string, limit: number) => Promise<AgentMsg[]>>(),
  saveAgentMessagesDelta: vi.fn<(sessionId: string, dirty: AgentMsg[], deleted?: Set<string>) => Promise<void>>(),
  clearAgentSession: vi.fn<(sessionId: string) => Promise<void>>(),
}));
vi.mock('./storage/agent-history', () => mockedStorage);

import {
  initTab,
  removeTab,
  upsertMessage,
  appendChunk,
  enqueuePendingSend,
  applyQueueSnapshot,
  cancelPendingSend,
  beginPendingCancel,
  finishPendingCancel,
  clearPendingSends,
  clearMessages,
  setExecutionActive,
  setStatus,
  setPlan,
  AGENT_PLAN_LOG_TAG,
  applyTaskEvent,
  removeBackgroundTask,
  setCapabilities,
  setActualModel,
  setActualEffort,
  setActualPermissionMode,
  setPendingPermission,
  setPendingPicker,
  setLocalPicker,
  beginConfigControl,
  updateConfigControl,
  setAuthRequired,
  beginLogin,
  setLoginPrompt,
  finishLogin,
  setInitStatus,
  setShelfMcpStatus,
  setInMemoryMax,
  setSaveThrottleMs,
  buildMessageTimeline,
  __resetStoreForTests,
  __getCapsForTests,
  __getTabForTests,
  __getPendingSaveForTests,
  __subscribeForTests,
  flushAgentHistoryForExit,
} from './agentTabStore';

const TAB = 'tab-1';
const SESSION = 'sess-1';

it('keeps direct config requests out of history and ignores results after incarnation replacement', () => {
  initTab(TAB, { sessionId: SESSION, provider: 'claude' });
  setInitStatus(TAB, 'ready');
  const request = beginConfigControl(TAB, { key: 'model', value: 'new' })!;
  expect(request.requestId).toBeTruthy();
  expect(beginConfigControl(TAB, { key: 'effort', value: 'high' })).toBeUndefined();
  updateConfigControl(TAB, { ...request, state: 'confirmed' });
  expect(__getTabForTests(TAB)?.messages).toEqual([]);
  const next = beginConfigControl(TAB, { key: 'effort', value: 'high' })!;
  setInitStatus(TAB, 'starting'); setInitStatus(TAB, 'ready');
  updateConfigControl(TAB, { ...next, state: 'confirmed' });
  expect(__getTabForTests(TAB)?.configControl).toBeUndefined();
});

it('retains command outcomes across late output and marks unfinished partial output unknown on idle', () => {
  initTab(TAB, { sessionId: SESSION, provider: 'codex' });
  setExecutionActive(TAB, true);
  const base = { id: 'cmd', type: 'fold_code' as const, label: 'Command', timestamp: 1 };
  upsertMessage(TAB, { ...base, execution: { state: ES.FAILED, exitCode: 130 }, errorMessage: 'failed', body: { content: 'first' } });
  upsertMessage(TAB, { ...base, execution: { state: ES.RUNNING }, body: { content: 'first\nlate' } });
  expect(__getTabForTests(TAB)?.messages[0]).toMatchObject({ execution: { state: ES.FAILED, exitCode: 130 }, errorMessage: 'failed', body: { content: 'first\nlate' } });
  upsertMessage(TAB, { ...base, id: 'unfinished', details: 'pwd', execution: { state: ES.RUNNING }, body: { content: 'partial' } });
  setExecutionActive(TAB, false);
  expect(__getTabForTests(TAB)?.messages[1]).toMatchObject({ execution: { state: ES.UNKNOWN }, body: { content: 'partial' } });
  upsertMessage(TAB, { ...base, id: 'unfinished', execution: { state: ES.SUCCEEDED, exitCode: 0 } });
  expect(__getTabForTests(TAB)?.messages[1]).toMatchObject({ details: 'pwd', execution: { state: ES.SUCCEEDED, exitCode: 0 }, body: { content: 'partial' } });
  upsertMessage(TAB, { ...base, id: 'unfinished', details: '' });
  expect(__getTabForTests(TAB)?.messages[1]).toMatchObject({ details: '' });
});

it('does not let delayed progress overwrite a terminal control result', () => {
  initTab(TAB, { sessionId: SESSION, provider: 'claude' }); setInitStatus(TAB, 'ready');
  const request = beginConfigControl(TAB, { key: 'model', value: 'new' })!;
  updateConfigControl(TAB, { ...request, state: 'confirmed' });
  updateConfigControl(TAB, { ...request, state: 'applying' });
  expect(__getTabForTests(TAB)?.configControl?.state).toBe('confirmed');
});

it('retains canonical input metadata through existing queue promotion and history save', async () => {
  initTab(TAB, { sessionId: SESSION, provider: 'claude' });
  const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: '  original\n' });
  if (!built.ok) throw new Error(built.error);
  enqueuePendingSend(TAB, built.message.msgId, built.message.content, undefined, undefined, built.message);
  applyQueueSnapshot(TAB, [{ clientMsgId: built.message.msgId, state: 'running' }]);
  const message = __getTabForTests(TAB)?.messages.find(m => m.type === 'user');
  expect(message).toMatchObject({ content: '  original\n', inputMessage: built.message });
  await flushAgentHistoryForExit([SESSION]);
  expect(mockedStorage.saveAgentMessagesDelta.mock.calls.flatMap(call => call[1])).toContainEqual(expect.objectContaining({ inputMessage: built.message }));
});

function textMsg(id: string, content: string, streaming = false): AgentMsg {
  return { id, type: 'reply', content, streaming, provider: 'claude', timestamp: 1000 };
}

function userMsg(id: string, content: string): AgentMsg {
  return { id, type: 'user', content, timestamp: 1000 };
}

beforeEach(() => {
  __resetStoreForTests();
  mockedStorage.loadAgentMessagesLatest.mockReset().mockResolvedValue([]);
  mockedStorage.saveAgentMessagesDelta.mockReset().mockResolvedValue();
  mockedStorage.clearAgentSession.mockReset().mockResolvedValue();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('agentTabStore — applyTaskEvent (background tasks)', () => {
  beforeEach(() => initTab(TAB, { sessionId: SESSION, provider: 'claude' }));

  const task = (id: string, over: Partial<import('../shared/types').NormalizedTask> = {}) => ({
    id, type: 'shell' as const, label: id, status: 'running' as const, done: false, ...over,
  });

  it('started → adds a running task', () => {
    applyTaskEvent(TAB, { kind: 'started', task: task('t1') });
    expect(__getTabForTests(TAB)!.backgroundTasks).toEqual([task('t1')]);
  });

  it('upserts by id (later event replaces, preserving position)', () => {
    applyTaskEvent(TAB, { kind: 'started', task: task('t1') });
    applyTaskEvent(TAB, { kind: 'started', task: task('t2') });
    applyTaskEvent(TAB, { kind: 'done', task: task('t1', { status: 'completed', done: true, summary: 'ok' }) });
    const bg = __getTabForTests(TAB)!.backgroundTasks;
    expect(bg.map((t) => t.id)).toEqual(['t1', 't2']); // order preserved
    expect(bg[0]).toMatchObject({ id: 't1', status: 'completed', done: true, summary: 'ok' });
  });

  it('snapshot upserts running tasks without dropping already-completed ones', () => {
    applyTaskEvent(TAB, { kind: 'done', task: task('t0', { status: 'completed', done: true }) });
    applyTaskEvent(TAB, { kind: 'snapshot', tasks: [task('t1'), task('t2')] });
    const bg = __getTabForTests(TAB)!.backgroundTasks;
    expect(bg.map((t) => t.id)).toEqual(['t0', 't1', 't2']);
    expect(bg[0].done).toBe(true); // completed task survived the snapshot
  });

  it('ignores empty events (no task / empty snapshot)', () => {
    applyTaskEvent(TAB, { kind: 'started', task: task('t1') });
    applyTaskEvent(TAB, { kind: 'snapshot', tasks: [] });
    applyTaskEvent(TAB, { kind: 'updated' });
    expect(__getTabForTests(TAB)!.backgroundTasks).toEqual([task('t1')]);
  });

  it('removeBackgroundTask dismisses a single task by id', () => {
    applyTaskEvent(TAB, { kind: 'started', task: task('t1') });
    applyTaskEvent(TAB, { kind: 'started', task: task('t2') });
    removeBackgroundTask(TAB, 't1');
    expect(__getTabForTests(TAB)!.backgroundTasks.map((t) => t.id)).toEqual(['t2']);
    // Removing an unknown id is a no-op (no throw, no change).
    removeBackgroundTask(TAB, 'nope');
    expect(__getTabForTests(TAB)!.backgroundTasks.map((t) => t.id)).toEqual(['t2']);
  });

  it('tombstones a removed id — a later task_notification cannot resurrect it', () => {
    applyTaskEvent(TAB, { kind: 'started', task: task('t1') });
    removeBackgroundTask(TAB, 't1');
    // The SDK's 'stopped' echo (and any execution-boundary snapshot) arrives AFTER
    // the user deleted the card — it must not re-add it.
    applyTaskEvent(TAB, { kind: 'done', task: task('t1', { status: 'stopped', done: true }) });
    applyTaskEvent(TAB, { kind: 'snapshot', tasks: [task('t1')] });
    expect(__getTabForTests(TAB)!.backgroundTasks).toEqual([]);
  });

  it('clearMessages resets the tombstone (a reused id can appear again)', async () => {
    applyTaskEvent(TAB, { kind: 'started', task: task('t1') });
    removeBackgroundTask(TAB, 't1');
    await clearMessages(TAB);
    applyTaskEvent(TAB, { kind: 'started', task: task('t1') });
    expect(__getTabForTests(TAB)!.backgroundTasks.map((t) => t.id)).toEqual(['t1']);
  });

  it('clearMessages also clears background tasks (session wiped)', async () => {
    applyTaskEvent(TAB, { kind: 'started', task: task('t1') });
    await clearMessages(TAB);
    expect(__getTabForTests(TAB)!.backgroundTasks).toEqual([]);
  });
});

describe('agentTabStore — lifecycle', () => {
  it('exit saves buffered streaming content without settling or removing runtime', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    setExecutionActive(TAB, true);
    appendChunk(TAB, 'reply-partial', 'received before exit', 'text');
    upsertMessage(TAB, { id: 'partial-command', type: 'fold_code', label: 'Command', timestamp: 1,
      execution: { state: ES.RUNNING }, body: { content: 'not a result' } });
    upsertMessage(TAB, { id: 'done-empty-command', type: 'fold_code', label: 'Command', timestamp: 2,
      execution: { state: ES.SUCCEEDED, exitCode: 0 } });
    await flushAgentHistoryForExit([SESSION]);
    expect(mockedStorage.saveAgentMessagesDelta).toHaveBeenLastCalledWith(SESSION, expect.arrayContaining([
      expect.objectContaining({ id: 'reply-partial', content: 'received before exit', streaming: false, exitInterrupted: true }),
      expect.objectContaining({ id: 'partial-command', execution: { state: ES.UNKNOWN }, body: { content: 'not a result' } }),
    ]));
    expect(__getTabForTests(TAB)!.isExecutionActive).toBe(true);
    expect(__getTabForTests(TAB)!.messages.find(m => m.id === 'reply-partial')).toMatchObject({ streaming: true });
    expect(__getTabForTests(TAB)!.messages.find(m => m.id === 'reply-partial')).not.toHaveProperty('exitInterrupted');
    expect(__getTabForTests(TAB)!.messages.find(m => m.id === 'partial-command')).toMatchObject({ execution: { state: ES.RUNNING } });
    const saved = mockedStorage.saveAgentMessagesDelta.mock.calls.at(-1)![1];
    expect(saved.find(m => m.id === 'done-empty-command')).not.toHaveProperty('errorMessage');
  });

  it('exit retries failed dirty messages even after in-memory trimming', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockedStorage.saveAgentMessagesDelta.mockRejectedValueOnce(new Error('disk full'));
    upsertMessage(TAB, userMsg('old-user', 'must not lose'));
    vi.advanceTimersByTime(5001);
    await Promise.resolve();
    setInMemoryMax(1);
    setExecutionActive(TAB, true);
    upsertMessage(TAB, userMsg('new-user', 'latest'));
    setExecutionActive(TAB, false);
    expect(__getTabForTests(TAB)!.messages.some(message => message.id === 'old-user')).toBe(false);
    await flushAgentHistoryForExit([SESSION]);
    expect(mockedStorage.saveAgentMessagesDelta).toHaveBeenLastCalledWith(SESSION, expect.arrayContaining([
      expect.objectContaining({ id: 'old-user', content: 'must not lose' }),
    ]));
  });

  it('failed exit save can retry, but never revives explicitly cleared history', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    upsertMessage(TAB, textMsg('m1', 'save me'));
    mockedStorage.saveAgentMessagesDelta.mockRejectedValueOnce(new Error('IDB unavailable'));
    await expect(flushAgentHistoryForExit([SESSION])).rejects.toThrow('IDB unavailable');
    expect(__getTabForTests(TAB)!.messages).toHaveLength(1);
    await flushAgentHistoryForExit([SESSION]);
    await clearMessages(TAB);
    mockedStorage.saveAgentMessagesDelta.mockClear();
    await flushAgentHistoryForExit([SESSION]);
    expect(mockedStorage.saveAgentMessagesDelta).not.toHaveBeenCalled();
  });

  it('a cancelled exit write remains part of teardown settlement before history cleanup', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    upsertMessage(TAB, textMsg('m1', 'pending snapshot'));
    let finish!: () => void;
    mockedStorage.saveAgentMessagesDelta.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const saving = flushAgentHistoryForExit([SESSION]);
    await Promise.resolve(); await Promise.resolve();
    let closed = false;
    const closing = removeTab(TAB).then(() => { closed = true; });
    await Promise.resolve();
    expect(closed).toBe(false);
    finish();
    await Promise.all([saving, closing]);
    expect(closed).toBe(true);
  });

  it('exit retries a failed explicit clear rather than reviving the pre-clear snapshot', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    upsertMessage(TAB, textMsg('m1', 'discarded'));
    mockedStorage.clearAgentSession.mockRejectedValueOnce(new Error('clear failed'));
    await clearMessages(TAB);
    await flushAgentHistoryForExit([SESSION]);
    expect(mockedStorage.clearAgentSession).toHaveBeenCalledTimes(2);
    expect(mockedStorage.saveAgentMessagesDelta).not.toHaveBeenCalled();
  });

  it('normal saves finish a failed clear before acknowledging new post-clear messages', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockedStorage.clearAgentSession.mockRejectedValueOnce(new Error('clear failed'));
    await clearMessages(TAB);
    upsertMessage(TAB, userMsg('new-user', 'after clear'));
    await vi.advanceTimersByTimeAsync(5001);
    // Otherwise exit's later clear retry would delete already-acknowledged new
    // messages that have since been trimmed from the in-memory window.
    expect(mockedStorage.clearAgentSession).toHaveBeenCalledTimes(2);
    expect(mockedStorage.clearAgentSession.mock.invocationCallOrder[1]).toBeLessThan(mockedStorage.saveAgentMessagesDelta.mock.invocationCallOrder[0]);
  });

  it('exit does not save a session whose canonical owner disappeared while awaiting writes', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    upsertMessage(TAB, textMsg('m1', 'collected'));
    await flushAgentHistoryForExit([SESSION], () => false, () => false);
    expect(mockedStorage.saveAgentMessagesDelta).not.toHaveBeenCalled();
  });
  it('initTab creates a slice and is idempotent', () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    const tab = __getTabForTests(TAB);
    expect(tab).toBeDefined();
    expect(tab!.sessionId).toBe(SESSION);
    expect(tab!.messages).toEqual([]);

    initTab(TAB, { sessionId: 'other', provider: 'copilot' });  // no-op
    expect(__getTabForTests(TAB)!.sessionId).toBe(SESSION);
  });

  it('warm-starts actual* from intent', () => {
    initTab(TAB, {
      sessionId: SESSION,
      provider: 'claude',
      intent: { model: 'opus', effort: 'high', permissionMode: 'plan' },
    });
    const tab = __getTabForTests(TAB)!;
    expect(tab.actualModel).toBe('opus');
    expect(tab.actualEffort).toBe('high');
    expect(tab.actualPermissionMode).toBe('plan');
  });

  it('removeTab clears slice, listeners, and flushes pending save', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    upsertMessage(TAB, textMsg('m1', 'hello'));
    expect(__getPendingSaveForTests(TAB)).toBeDefined();
    removeTab(TAB);
    expect(__getTabForTests(TAB)).toBeUndefined();
    expect(__getPendingSaveForTests(TAB)).toBeUndefined();
    // flushSave fires synchronously inside removeTab.
    expect(mockedStorage.saveAgentMessagesDelta).toHaveBeenCalledTimes(1);
  });

  it('removeTab waits for an already-running history write before allowing cleanup', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    let finish!: () => void;
    mockedStorage.saveAgentMessagesDelta.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    upsertMessage(TAB, textMsg('m1', 'in flight'));
    vi.advanceTimersByTime(5001);
    let settled = false;
    const closing = Promise.resolve(removeTab(TAB)).then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    finish();
    await closing;
    expect(settled).toBe(true);
  });

  it('removeTab settles active execution dirty history without leaving a deferred writer', async () => {
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    setExecutionActive(TAB, true);
    upsertMessage(TAB, userMsg('u1', 'pending user input'));
    await removeTab(TAB);
    expect(mockedStorage.saveAgentMessagesDelta).toHaveBeenCalledWith(SESSION, [userMsg('u1', 'pending user input')], expect.any(Set));
    expect(__getPendingSaveForTests(TAB)).toBeUndefined();
  });
});

describe('agentTabStore — IDB load merge (race-safe)', () => {
  it('merges loaded behind current messages, preserving in-flight events', async () => {
    let resolveLoad!: (msgs: AgentMsg[]) => void;
    mockedStorage.loadAgentMessagesLatest.mockReturnValue(new Promise<AgentMsg[]>((r) => { resolveLoad = r; }));
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    // Backend event arrives before load resolves
    upsertMessage(TAB, textMsg('m-live', 'live'));
    // Now load resolves with old history
    resolveLoad([textMsg('m-old1', 'old1'), textMsg('m-old2', 'old2')]);
    await vi.waitFor(() => {
      expect(__getTabForTests(TAB)!.messages.length).toBe(3);
    });
    const ids = __getTabForTests(TAB)!.messages.map((m) => m.id);
    expect(ids).toEqual(['m-old1', 'm-old2', 'm-live']);
  });

  it('ID-conflict between loaded and current → keeps current', async () => {
    let resolveLoad!: (msgs: AgentMsg[]) => void;
    mockedStorage.loadAgentMessagesLatest.mockReturnValue(new Promise<AgentMsg[]>((r) => { resolveLoad = r; }));
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    upsertMessage(TAB, textMsg('m-shared', 'new-version'));
    resolveLoad([textMsg('m-shared', 'old-version')]);
    await vi.waitFor(() => {
      const msgs = __getTabForTests(TAB)!.messages;
      expect(msgs.length).toBe(1);
      expect((msgs[0] as any).content).toBe('new-version');
    });
  });

  it('load failure does not crash; messages stays as-is', async () => {
    mockedStorage.loadAgentMessagesLatest.mockRejectedValueOnce(new Error('idb gone'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    upsertMessage(TAB, textMsg('m1', 'live'));
    await vi.waitFor(() => expect(errSpy).toHaveBeenCalled());
    expect(__getTabForTests(TAB)!.messages.length).toBe(1);
    errSpy.mockRestore();
  });

  it('does not restore stale IDB history when an in-flight load resolves after clearMessages', async () => {
    let resolveLoad!: (msgs: AgentMsg[]) => void;
    mockedStorage.loadAgentMessagesLatest.mockReturnValue(new Promise<AgentMsg[]>((r) => { resolveLoad = r; }));
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });

    await clearMessages(TAB);
    resolveLoad([textMsg('m-old', 'old history')]);
    await Promise.resolve();
    await Promise.resolve();

    expect(__getTabForTests(TAB)!.messages).toEqual([]);
  });
});

describe('agentTabStore — message actions', () => {
  beforeEach(() => initTab(TAB, { sessionId: SESSION, provider: 'claude' }));

  it('upsertMessage appends new and replaces existing by id', () => {
    upsertMessage(TAB, textMsg('m1', 'v1'));
    upsertMessage(TAB, textMsg('m2', 'v2'));
    upsertMessage(TAB, textMsg('m1', 'v1-updated'));
    const msgs = __getTabForTests(TAB)!.messages;
    expect(msgs.length).toBe(2);
    expect((msgs[0] as any).content).toBe('v1-updated');
  });

  it('persists the position-stable timestamp on upsert-replace, not the fresh finalize stamp', () => {
    const early = { id: 'm1', type: 'reply', content: 'streaming', streaming: true, provider: 'claude', timestamp: 1000 } as AgentMsg;
    const late = { id: 'm1', type: 'reply', content: 'final', streaming: false, provider: 'claude', timestamp: 9000 } as AgentMsg;
    upsertMessage(TAB, early);   // streaming card at t=1000
    upsertMessage(TAB, late);    // finalize at t=9000 — replaces in place
    // in-memory keeps the early (position-stable) stamp
    expect(__getTabForTests(TAB)!.messages.find((m) => m.id === 'm1')!.timestamp).toBe(1000);
    // and the PERSISTED copy must match — otherwise reload's by-session-time sort
    // clumps finalized replies at execution-end, past the interleaved tool cards.
    removeTab(TAB);  // flushSave fires synchronously
    const dirty = mockedStorage.saveAgentMessagesDelta.mock.calls.at(-1)![1];
    expect(dirty.find((m) => m.id === 'm1')!.timestamp).toBe(1000);
  });

  it('appendChunk buffers deltas and flushes after the 50ms window', () => {
    setExecutionActive(TAB, true);
    appendChunk(TAB, 'chunk-1', 'Hello ', 'text');
    appendChunk(TAB, 'chunk-1', 'world', 'text');
    // Before the timer fires, messages is still empty — deltas live
    // in the chunk buffer, not in the store slice.
    expect(__getTabForTests(TAB)!.messages.length).toBe(0);

    vi.advanceTimersByTime(50);

    const msgs = __getTabForTests(TAB)!.messages;
    expect(msgs.length).toBe(1);
    expect((msgs[0] as any).content).toBe('Hello world');
    expect((msgs[0] as any).streaming).toBe(true);
  });

  it('preserves arrival order in history when streamed cards and a tool share a millisecond', () => {
    setExecutionActive(TAB, true);
    appendChunk(TAB, 'thought', 'Inspecting', 'thinking');
    appendChunk(TAB, 'reply', 'Complete answer', 'text');
    upsertMessage(TAB, { id: 'tool', type: 'fold_code', label: 'Read', timestamp: Date.now(), body: { content: 'Result' } });
    setExecutionActive(TAB, false);
    removeTab(TAB);

    const dirty = mockedStorage.saveAgentMessagesDelta.mock.calls.at(-1)![1];
    // IndexedDB breaks equal timestamp ties by insert order. An active reply
    // becomes dirty after the tool even when the reply arrived first.
    expect([...dirty].sort((a, b) => a.timestamp - b.timestamp).map(message => message.id))
      .toEqual(['thought', 'reply', 'tool']);
  });

  it('traces mixed types in one buffer while retaining the first card type', () => {
    const log = vi.spyOn(diagnostics, 'debugLog').mockImplementation(() => {});
    const trace = { sessionId: 'acp-session', runId: 'turn', executionId: 'execution' };
    appendChunk(TAB, 'same-id', 'private thought', 'thinking', trace);
    appendChunk(TAB, 'same-id', 'private reply', 'text', trace);
    appendChunk(TAB, 'same-id', 'private tail', 'text', trace);
    vi.advanceTimersByTime(50);

    expect(__getTabForTests(TAB)?.messages).toMatchObject([
      { id: 'same-id', type: 'fold_text', body: { content: 'private thoughtprivate replyprivate tail' } },
    ]);
    const entries = log.mock.calls.filter(([tag]) => tag === AGENT_STREAM_LOG_TAG).map(([, message]) => message);
    const merged = entries.filter(message => message.startsWith('buffer-merged-type '));
    expect(merged).toHaveLength(1);
    expect(JSON.parse(merged[0].slice(merged[0].indexOf(' ') + 1))).toMatchObject({
      ...trace, msgId: 'same-id', streamType: 'text', targetType: 'thinking', length: 13,
    });
    expect(entries.join('\n')).not.toContain('private');
    log.mockRestore();
  });

  it('appendChunk coalesces multiple chunks into a single notify', () => {
    let notifyCount = 0;
    const unsub = __subscribeForTests(TAB, () => { notifyCount += 1; });
    for (let i = 0; i < 10; i++) appendChunk(TAB, 'chunk-1', 'x', 'text');
    expect(notifyCount).toBe(0);  // nothing flushed yet
    vi.advanceTimersByTime(49);
    expect(notifyCount).toBe(0);
    vi.advanceTimersByTime(1);
    expect(notifyCount).toBe(1);  // ten chunks → one re-render
    unsub();
  });

  it('appendChunk for separate msgIds in same window merges into one flush', () => {
    appendChunk(TAB, 'm1', 'A', 'text');
    appendChunk(TAB, 'm2', 'B', 'thinking');
    vi.advanceTimersByTime(50);
    const msgs = __getTabForTests(TAB)!.messages;
    expect(msgs.length).toBe(2);
    expect(msgs.find((m) => m.id === 'm1')).toBeDefined();
    expect(msgs.find((m) => m.id === 'm2')).toBeDefined();
  });

  it('boundary-split: minting a new streaming segment settles the previous one (single caret)', () => {
    // Regression: copilot ACP splits a execution's text into one reply per tool
    // boundary (agent-providers#27). Each segment is a distinct msgId. The
    // caret (message.streaming) must live on ONLY the segment currently
    // receiving chunks — earlier segments must settle at the boundary, not
    // linger with a blinking caret until execution-end idle.
    setExecutionActive(TAB, true);
    appendChunk(TAB, 'segA', 'first answer', 'text');
    vi.advanceTimersByTime(50);
    expect((__getTabForTests(TAB)!.messages.find((m) => m.id === 'segA') as any).streaming).toBe(true);

    // Tool boundary passes; a later window brings segment B's first chunk.
    appendChunk(TAB, 'segB', 'second answer', 'text');
    vi.advanceTimersByTime(50);
    const msgs = __getTabForTests(TAB)!.messages;
    expect((msgs.find((m) => m.id === 'segA') as any).streaming).toBe(false); // settled
    expect((msgs.find((m) => m.id === 'segB') as any).streaming).toBe(true);  // live
    // The settled segment is queued for persistence at the boundary (not only at idle).
    expect(__getPendingSaveForTests(TAB)).toBeDefined();
  });

  it('appendChunk does NOT requestSave (skips during streaming)', () => {
    setExecutionActive(TAB, true);
    appendChunk(TAB, 'chunk-1', 'hi', 'text');
    vi.advanceTimersByTime(50);
    expect(__getPendingSaveForTests(TAB)).toBeUndefined();
  });

  it('appendChunk after idle settles immediately and is persisted without another status transition', () => {
    setExecutionActive(TAB, true);
    setExecutionActive(TAB, false);
    appendChunk(TAB, 'late', 'tail content', 'text');
    vi.advanceTimersByTime(50);

    const tab = __getTabForTests(TAB)!;
    expect(tab.isExecutionActive).toBe(false);
    expect(tab.messages).toContainEqual(expect.objectContaining({
      id: 'late', type: 'reply', content: 'tail content', streaming: false,
    }));
    expect(__getPendingSaveForTests(TAB)).toBeDefined();

    vi.advanceTimersByTime(5001);
    expect(mockedStorage.saveAgentMessagesDelta).toHaveBeenCalledWith(
      SESSION,
      [expect.objectContaining({ id: 'late', content: 'tail content', streaming: false })],
      expect.any(Set),
    );
  });

  it('setExecutionActive(false) flushes pending chunks before clearing streaming flag', () => {
    setExecutionActive(TAB, true);
    appendChunk(TAB, 'chunk-1', 'pending', 'text');
    // Buffer not yet flushed
    expect(__getTabForTests(TAB)!.messages.length).toBe(0);
    setExecutionActive(TAB, false);
    // Flushed synchronously by setExecutionActive, AND the streaming flag
    // got cleared on the flushed entry in the same pass.
    const msgs = __getTabForTests(TAB)!.messages;
    expect(msgs.length).toBe(1);
    expect((msgs[0] as any).content).toBe('pending');
    expect((msgs[0] as any).streaming).toBe(false);
  });

  it('upsertMessage clears pending chunks for same msgId — fixes stream-finalize race (no trailing duplicate)', () => {
    // 模擬 race：finalize message 在 50ms timer 觸發前抵達。
    // Buffer 內未 flush 的 delta 已經包含在 finalize content 內，不該再追加。
    appendChunk(TAB, 'm1', '可以開', 'text');
    appendChunk(TAB, 'm1', '工。', 'text');
    // Buffer 還沒 flush
    expect(__getTabForTests(TAB)!.messages.length).toBe(0);

    // Finalize message 帶完整 content 抵達
    upsertMessage(TAB, textMsg('m1', '確認後寫進 plan 文件，五個 Q 全部完成可以開工。'));

    // 推進 timer — buffer 應該已被 upsertMessage 清掉，不該追加重複文字
    vi.advanceTimersByTime(50);

    const msgs = __getTabForTests(TAB)!.messages;
    expect(msgs.length).toBe(1);
    expect((msgs[0] as any).content).toBe('確認後寫進 plan 文件，五個 Q 全部完成可以開工。');
    // 修復前的 bug：content 會變成 '...可以開工。可以開工。'（buffer 追加）
  });

  it('upsertMessage only clears buffer for the same msgId — other msgIds untouched', () => {
    appendChunk(TAB, 'm1', 'foo', 'text');
    appendChunk(TAB, 'm2', 'bar', 'text');
    // 只 finalize m1
    upsertMessage(TAB, textMsg('m1', 'final-m1'));
    vi.advanceTimersByTime(50);

    const msgs = __getTabForTests(TAB)!.messages;
    expect(msgs.length).toBe(2);
    expect((msgs.find((m) => m.id === 'm1') as any).content).toBe('final-m1');
    // m2 沒被 finalize，buffer 仍正常 flush
    expect((msgs.find((m) => m.id === 'm2') as any).content).toBe('bar');
  });

  it.each([
    ['tool card', () => upsertMessage(TAB, { id: 'tool', type: 'fold_code', timestamp: 1, label: 'Read' })],
    ['status', () => setStatus(TAB, { runningDetail: 'Retry' })],
    ['permission', () => setPendingPermission(TAB, { toolUseId: 'tool', toolName: 'Read', input: {} })],
    ['picker', () => setPendingPicker(TAB, { id: 'picker', prompts: [] })],
    ['user send', () => enqueuePendingSend(TAB, 'send', 'Question')],
    ['disconnect', () => setInitStatus(TAB, 'starting', null, null, undefined, true)],
  ] as const)('flushes text and thinking synchronously before %s', (_event, transition) => {
    setExecutionActive(TAB, true);
    appendChunk(TAB, 'reply', 'answer', 'text');
    appendChunk(TAB, 'thought', 'thinking', 'thinking');
    const notify = vi.fn(() => __getTabForTests(TAB)?.messages.map(message => message.id));
    __subscribeForTests(TAB, notify);

    transition();

    expect(notify.mock.results[0]?.value).toEqual(['reply', 'thought']);
    const notifications = notify.mock.calls.length;
    vi.advanceTimersByTime(50);
    expect(notify).toHaveBeenCalledTimes(notifications);
  });

  it('removeTab flushes pending chunks and cancels the timer before tab reuse', () => {
    appendChunk(TAB, 'chunk-1', 'last chunk', 'text');
    vi.advanceTimersByTime(20);
    const notify = vi.fn();
    __subscribeForTests(TAB, notify);

    removeTab(TAB);

    expect(notify).toHaveBeenCalledTimes(1);
    expect(mockedStorage.saveAgentMessagesDelta).toHaveBeenCalledWith(
      SESSION, [expect.objectContaining({ content: 'last chunk' })], expect.any(Set),
    );
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    appendChunk(TAB, 'new-reply', 'new content', 'text');
    vi.advanceTimersByTime(49);
    expect(__getTabForTests(TAB)?.messages).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(__getTabForTests(TAB)?.messages).toMatchObject([{ id: 'new-reply', content: 'new content' }]);
  });

  it('pending sends: optimistic chip → snapshot promotes to timeline', () => {
    enqueuePendingSend(TAB, 'cm-1', 'A');
    enqueuePendingSend(TAB, 'cm-2', 'B');
    expect(__getTabForTests(TAB)!.pendingSends.map((p) => p.clientMsgId)).toEqual(['cm-1', 'cm-2']);

    // Snapshot: cm-1 running, cm-2 queued → cm-1 promoted to a timeline user bubble.
    applyQueueSnapshot(TAB, [
      { clientMsgId: 'cm-1', state: 'running' },
      { clientMsgId: 'cm-2', state: 'queued' },
    ]);
    const tab = __getTabForTests(TAB)!;
    expect(tab.pendingSends.map((p) => p.clientMsgId)).toEqual(['cm-2']);
    const bubble = tab.messages.find((m) => m.id === 'user-cm-1');
    expect(bubble).toMatchObject({ type: 'user', content: 'A' });
  });

  it('pending sends: cancel removes the optimistic chip', () => {
    enqueuePendingSend(TAB, 'cm-1', 'A');
    enqueuePendingSend(TAB, 'cm-2', 'B');
    cancelPendingSend(TAB, 'cm-1');
    expect(__getTabForTests(TAB)!.pendingSends.map((p) => p.clientMsgId)).toEqual(['cm-2']);
    clearPendingSends(TAB);
    expect(__getTabForTests(TAB)!.pendingSends.length).toBe(0);
  });

  it('retains cancelling content until authority confirms removal, without a vanished anomaly', () => {
    enqueuePendingSend(TAB, 'cancel-me', 'keep until confirmed');
    applyQueueSnapshot(TAB, [{ clientMsgId: 'cancel-me', state: 'queued' }]);
    expect(beginPendingCancel(TAB, 'cancel-me')).toBe(true);
    expect(beginPendingCancel(TAB, 'cancel-me')).toBe(false);
    applyQueueSnapshot(TAB, []); // Remote removal snapshot may arrive before RPC result.
    expect(__getTabForTests(TAB)!.pendingSends).toMatchObject([{ content: 'keep until confirmed', cancelling: true }]);
    finishPendingCancel(TAB, 'cancel-me', { status: 'cancelled' });
    expect(__getTabForTests(TAB)!.pendingSends).toEqual([]);
    expect(__getTabForTests(TAB)!.messages).toEqual([]);
  });

  it('promotes and saves an input that starts running while cancellation is in flight', () => {
    enqueuePendingSend(TAB, 'race', 'executed input');
    applyQueueSnapshot(TAB, [{ clientMsgId: 'race', state: 'queued' }]);
    beginPendingCancel(TAB, 'race');
    applyQueueSnapshot(TAB, [{ clientMsgId: 'race', state: 'running' }]);
    finishPendingCancel(TAB, 'race', { status: 'running' });
    applyQueueSnapshot(TAB, [{ clientMsgId: 'race', state: 'running' }]);
    expect(__getTabForTests(TAB)!.messages.filter(m => m.type === 'user')).toMatchObject([{ id: 'user-race', content: 'executed input' }]);
    expect(__getTabForTests(TAB)!.pendingSends).toEqual([]);
    vi.advanceTimersByTime(6000);
    expect(mockedStorage.saveAgentMessagesDelta.mock.calls.flatMap(call => call[1])).toContainEqual(expect.objectContaining({ id: 'user-race', content: 'executed input' }));
  });

  it('keeps a rejected/unknown cancellation retryable without losing its input', () => {
    enqueuePendingSend(TAB, 'retain', 'not cancelled');
    beginPendingCancel(TAB, 'retain');
    finishPendingCancel(TAB, 'retain');
    expect(__getTabForTests(TAB)!.pendingSends).toMatchObject([{ content: 'not cancelled', cancelling: false }]);
    expect(beginPendingCancel(TAB, 'retain')).toBe(true);
    finishPendingCancel(TAB, 'retain', { status: 'not_found' });
    expect(__getTabForTests(TAB)!.pendingSends).toMatchObject([{ content: 'not cancelled', cancelling: false }]);
  });

  it('clearMessages flushes pending and calls clearAgentSession', async () => {
    upsertMessage(TAB, textMsg('m1', 'hi'));
    await clearMessages(TAB);
    expect(__getTabForTests(TAB)!.messages.length).toBe(0);
    expect(mockedStorage.clearAgentSession).toHaveBeenCalledWith(SESSION);
  });

  it('clearMessages flushes the stream and cancels its timer before clearing', async () => {
    appendChunk(TAB, 'chunk-1', 'stale tail', 'text');
    const notify = vi.fn(() => __getTabForTests(TAB)?.messages.length);
    __subscribeForTests(TAB, notify);

    await clearMessages(TAB);
    expect(notify.mock.results.map(result => result.value)).toEqual([1, 0]);
    vi.advanceTimersByTime(50);

    expect(__getTabForTests(TAB)!.messages).toEqual([]);
    expect(__getPendingSaveForTests(TAB)).toBeUndefined();
  });
});

describe('agentTabStore — status / capabilities (no-fallback semantics)', () => {
  beforeEach(() => initTab(TAB, {
    sessionId: SESSION,
    provider: 'claude',
    intent: { model: 'opus', effort: 'high', permissionMode: 'plan' },
  }));

  it('setCapabilities overwrites actual* from backend report; does NOT read intent', () => {
    setCapabilities(TAB, {
      models: [], permissionModes: [], effortLevels: [], slashCommands: [],
      currentModel: 'sonnet',        // backend reports fallback model
      currentEffort: 'medium',
      currentPermissionMode: 'default',
    });
    const tab = __getTabForTests(TAB)!;
    expect(tab.actualModel).toBe('sonnet');     // not 'opus' (intent)
    expect(tab.actualEffort).toBe('medium');
    expect(tab.actualPermissionMode).toBe('default');
  });

  it('setCapabilities without currentX keeps prior actual', () => {
    setActualModel(TAB, 'haiku');
    setCapabilities(TAB, { models: [], permissionModes: [], effortLevels: [], slashCommands: [] });
    expect(__getTabForTests(TAB)!.actualModel).toBe('haiku');
  });

  it('setStatus updates metric fields but does NOT touch actualModel', () => {
    // Model display is capabilities-driven only — per-execution status must not
    // change actualModel (prevents alias flip-flop, see claude.ts).
    setActualModel(TAB, 'default');
    setStatus(TAB, { costUsd: 0.05, numTurns: 3 });
    const tab = __getTabForTests(TAB)!;
    expect(tab.costUsd).toBe(0.05);
    expect(tab.numTurns).toBe(3);
    expect(tab.actualModel).toBe('default'); // unchanged by setStatus
  });

  it('clears context usage only for an explicit null status value', () => {
    setStatus(TAB, {
      contextUsage: { text: 'ctx: 42%', severity: 'normal' },
      credits: { text: 'premium: 3/10', severity: 'normal' },
    });
    setStatus(TAB, {});
    expect(__getTabForTests(TAB)!.contextUsage?.text).toBe('ctx: 42%');

    setStatus(TAB, { contextUsage: null });
    const tab = __getTabForTests(TAB)!;
    expect(tab.contextUsage).toBeNull();
    expect(tab.credits?.text).toBe('premium: 3/10');
  });

  it('retains omitted quota fields and clears them independently of context and execution state', () => {
    const contextUsage = { text: 'ctx: 42%', severity: 'normal' } as const;
    const credits = { text: 'premium: 3/10', severity: 'normal' } as const;
    const rateLimits = [{ text: 'quota: 7%', severity: 'normal' }] as const;
    setExecutionActive(TAB, true);
    setStatus(TAB, { contextUsage, credits, rateLimits: [...rateLimits] });
    setStatus(TAB, { credits: null });
    expect(__getTabForTests(TAB)).toMatchObject({ contextUsage, credits: null, rateLimits, isExecutionActive: true });
    setStatus(TAB, { rateLimits: [] });
    expect(__getTabForTests(TAB)).toMatchObject({ contextUsage, credits: null, rateLimits: [], isExecutionActive: true });
  });
});

describe('agentTabStore — streaming transitions', () => {
  beforeEach(() => initTab(TAB, { sessionId: SESSION, provider: 'claude' }));

  it('tracks the running turn through queued submissions and session streaming status', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const first = { clientMsgId: 'first', state: 'running' } as const;
    const second = { clientMsgId: 'second', state: 'queued' } as const;
    const state = () => __getTabForTests(TAB);
    enqueuePendingSend(TAB, 'first', 'First prompt');
    setExecutionActive(TAB, true);
    clock.mockReturnValue(1_000);
    applyQueueSnapshot(TAB, [first]);
    setStatus(TAB, { runningDetail: 'Retrying (1/5)' });

    clock.mockReturnValue(31_000);
    enqueuePendingSend(TAB, 'second', 'Second prompt');
    setExecutionActive(TAB, true);
    applyQueueSnapshot(TAB, [first, second]);
    expect(state()).toMatchObject({ outputActivityAt: 1_000, runningDetail: 'Retrying (1/5)' });

    applyQueueSnapshot(TAB, [second]);
    expect(state()).toMatchObject({ outputActivityAt: null, runningDetail: null });
    upsertMessage(TAB, textMsg('late', 'Late output from the first turn'));
    expect(state()?.outputActivityAt).toBeNull();

    clock.mockReturnValue(32_000);
    applyQueueSnapshot(TAB, [{ ...second, state: 'running' }]);
    expect(state()).toMatchObject({ isExecutionActive: true, outputActivityAt: 32_000, runningDetail: null });
    setExecutionActive(TAB, false);
    expect(state()?.outputActivityAt).toBeNull();
  });

  it('setExecutionActive(false) clears streaming flag on in-flight text', () => {
    appendChunk(TAB, 'm1', 'hi', 'text');
    setExecutionActive(TAB, true);
    setExecutionActive(TAB, false);
    const m = __getTabForTests(TAB)!.messages[0] as any;
    expect(m.streaming).toBe(false);
  });

  it('setExecutionActive(false) clears pendingPicker (ghost panel guard)', () => {
    setExecutionActive(TAB, true);
    setPendingPicker(TAB, { id: 'p1', prompts: [] });
    setExecutionActive(TAB, false);
    expect(__getTabForTests(TAB)!.pendingPicker).toBeNull();
  });

  it('streaming flag transition true→false triggers requestSave', () => {
    setExecutionActive(TAB, true);
    setExecutionActive(TAB, false);
    expect(__getPendingSaveForTests(TAB)).toBeDefined();
  });
});

describe('agentTabStore — save throttle', () => {
  beforeEach(() => initTab(TAB, { sessionId: SESSION, provider: 'claude' }));

  it('multiple requestSave within window coalesce into one save', async () => {
    upsertMessage(TAB, textMsg('m1', 'a'));
    upsertMessage(TAB, textMsg('m2', 'b'));
    upsertMessage(TAB, textMsg('m3', 'c'));
    expect(mockedStorage.saveAgentMessagesDelta).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5001);
    expect(mockedStorage.saveAgentMessagesDelta).toHaveBeenCalledTimes(1);
  });

  it('streaming-in-progress skips doSave (deferred to execution end)', () => {
    setExecutionActive(TAB, true);
    upsertMessage(TAB, textMsg('m1', 'mid-stream'));
    vi.advanceTimersByTime(5001);
    expect(mockedStorage.saveAgentMessagesDelta).not.toHaveBeenCalled();
  });

  it('removeTab flushes pending save synchronously', () => {
    upsertMessage(TAB, textMsg('m1', 'hi'));
    removeTab(TAB);
    expect(mockedStorage.saveAgentMessagesDelta).toHaveBeenCalledTimes(1);
  });
});

describe('agentTabStore — in-memory trim', () => {
  beforeEach(() => {
    setInMemoryMax(5);
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
  });

  it('trim runs at setExecutionActive(false), aligned to nearest user msg', () => {
    // Build u0,t0, u1,t1, u2,t2, u3,t3 — 8 msgs, user every other slot.
    for (let i = 0; i < 4; i++) {
      upsertMessage(TAB, userMsg(`u${i}`, `q${i}`));
      upsertMessage(TAB, textMsg(`t${i}`, `a${i}`));
    }
    // doSave throttle no longer trims — only setExecutionActive(false) does.
    vi.advanceTimersByTime(5001);
    expect(__getTabForTests(TAB)!.messages.length).toBe(8);

    setExecutionActive(TAB, true);
    setExecutionActive(TAB, false);
    // target idx = length - cap = 8 - 5 = 3 → messages[3] = t1 (not user),
    // so the loop walks forward to messages[4] = u2 and cuts there.
    // Kept tail = [u2, t2, u3, t3] = 4 msgs (slightly under cap — the
    // execution-alignment trade-off).
    const msgs = __getTabForTests(TAB)!.messages;
    expect(msgs.length).toBe(4);
    expect(msgs[0].id).toBe('u2');
  });

  it('streaming-in-progress does NOT trim (cap deferred to execution end)', () => {
    setExecutionActive(TAB, true);
    for (let i = 0; i < 8; i++) upsertMessage(TAB, textMsg(`m${i}`, `c${i}`));
    vi.advanceTimersByTime(5001);
    expect(__getTabForTests(TAB)!.messages.length).toBe(8);
  });
});

describe('agentTabStore — settings constraints', () => {
  it('setInMemoryMax floors at 1', () => {
    setInMemoryMax(0);
    expect(__getCapsForTests().inMemoryMax).toBe(1);
    setInMemoryMax(-50);
    expect(__getCapsForTests().inMemoryMax).toBe(1);
  });

  it('setSaveThrottleMs floors at 0', () => {
    setSaveThrottleMs(-10);
    expect(__getCapsForTests().saveThrottleMs).toBe(0);
  });
});

describe('agentTabStore — buildMessageTimeline selector', () => {
  it('keeps top-level messages in store order without execution grouping', () => {
    const msgs: AgentMsg[] = [
      textMsg('m1', 'sys boot'),
      userMsg('u1', 'hi'),
      textMsg('m2', 'response'),
      userMsg('u2', 'follow-up'),
      textMsg('m3', 'second response'),
    ];
    const timeline = buildMessageTimeline(msgs);
    expect(timeline.topLevel.map((m) => m.id)).toEqual(['m1', 'u1', 'm2', 'u2', 'm3']);
    expect(timeline.children).toEqual({});
  });

  it('nests subagent messages under their outer Agent card (parentToolUseId), not the main list', () => {
    const outer: AgentMsg = { id: 'outer-1', type: 'fold_code', label: 'Task', timestamp: 1000, provider: 'claude' };
    const innerTool: AgentMsg = { id: 'inner-1', type: 'fold_code', label: 'Read', timestamp: 1000, provider: 'claude', parentToolUseId: 'outer-1' };
    const innerReply: AgentMsg = { ...textMsg('inner-2', 'subagent step'), parentToolUseId: 'outer-1' };
    const msgs: AgentMsg[] = [
      userMsg('u1', 'do research'),
      outer,
      innerTool,
      innerReply,
      textMsg('m-after', 'main agent resumes'),
    ];
    const timeline = buildMessageTimeline(msgs);
    // Main list holds the user, outer card, and main-agent reply, NOT the inner steps.
    expect(timeline.topLevel.map((m) => m.id)).toEqual(['u1', 'outer-1', 'm-after']);
    // Inner steps nested under the outer card's id, in order.
    expect(timeline.children['outer-1']?.map((m) => m.id)).toEqual(['inner-1', 'inner-2']);
  });

  it('nests under an earlier parent even when a user message appears between them', () => {
    const outer: AgentMsg = { id: 'outer-1', type: 'fold_code', label: 'Task', timestamp: 1000 };
    const child: AgentMsg = { ...textMsg('inner-1', 'late subagent step'), parentToolUseId: 'outer-1' };
    const timeline = buildMessageTimeline([outer, userMsg('u1', 'follow-up'), child]);
    expect(timeline.topLevel.map((m) => m.id)).toEqual(['outer-1', 'u1']);
    expect(timeline.children['outer-1']?.map((m) => m.id)).toEqual(['inner-1']);
  });

  it('falls back to top-level when a parentToolUseId has no earlier matching card (never drops)', () => {
    const orphan: AgentMsg = { ...textMsg('orphan-1', 'stray subagent msg'), parentToolUseId: 'missing-parent' };
    const timeline = buildMessageTimeline([userMsg('u1', 'hi'), orphan]);
    expect(timeline.topLevel.map((m) => m.id)).toEqual(['u1', 'orphan-1']);
    expect(timeline.children['missing-parent']).toBeUndefined();
  });

  it('falls back to top-level when the referenced row cannot render nested content', () => {
    const parent = textMsg('reply-parent', 'plain reply');
    const child: AgentMsg = { ...textMsg('child-1', 'must remain visible'), parentToolUseId: 'reply-parent' };
    const timeline = buildMessageTimeline([parent, child]);
    expect(timeline.topLevel.map((m) => m.id)).toEqual(['reply-parent', 'child-1']);
    expect(timeline.children['reply-parent']).toBeUndefined();
  });
});

describe('agentTabStore — decisions / auth / init', () => {
  it('retains Shelf failure across starting/ready, clear, auth and remount until explicit availability', () => {
    const unavailable = { state: SHELF_MCP_STATE.UNAVAILABLE, reason: SHELF_MCP_FAILURE.AUTHORIZATION } as const;
    setShelfMcpStatus(TAB, unavailable);
    setInitStatus(TAB, 'starting');
    setInitStatus(TAB, 'ready');
    clearMessages(TAB);
    setAuthRequired(TAB, { provider: 'claude' });
    initTab(TAB, { sessionId: SESSION, provider: 'claude' });
    expect(__getTabForTests(TAB)!.shelfMcpStatus).toEqual(unavailable);
    setShelfMcpStatus(TAB, { state: SHELF_MCP_STATE.AVAILABLE });
    expect(__getTabForTests(TAB)!.shelfMcpStatus).toEqual({ state: SHELF_MCP_STATE.AVAILABLE });
  });
  beforeEach(() => initTab(TAB, { sessionId: SESSION, provider: 'claude' }));

  it('setPendingPermission / setPendingPicker / setLocalPicker', () => {
    setPendingPermission(TAB, { toolUseId: 'tu1', toolName: 'Bash', input: {} });
    expect(__getTabForTests(TAB)!.pendingPermission?.toolUseId).toBe('tu1');
    setPendingPicker(TAB, { id: 'p1', prompts: [] });
    expect(__getTabForTests(TAB)!.pendingPicker?.id).toBe('p1');
    setLocalPicker(TAB, { key: 'model', origin: 'status-bar' });
    expect(__getTabForTests(TAB)!.localPicker?.key).toBe('model');
  });

  it.each([false, true])('settles permission on idle (previously active: %s)', active => {
    setExecutionActive(TAB, active);
    setPendingPermission(TAB, { toolUseId: 'old-turn', toolName: 'Bash', input: {} });
    setExecutionActive(TAB, false);
    expect(__getTabForTests(TAB)!.pendingPermission).toBeNull();
  });

  it.each(['starting', 'failed'] as const)('settles permission when initialization becomes %s', status => {
    setPendingPermission(TAB, { toolUseId: 'old-dispatcher', toolName: 'Bash', input: {} });
    setInitStatus(TAB, status);
    expect(__getTabForTests(TAB)!.pendingPermission).toBeNull();
  });

  it('discards requests when login replaces the dispatcher', () => {
    setAuthRequired(TAB, { provider: 'claude' });
    setPendingPermission(TAB, { toolUseId: 'old-dispatcher', toolName: 'Bash', input: {} });
    finishLogin(TAB, { provider: 'claude', ok: true });
    expect(__getTabForTests(TAB)!.pendingPermission).toBeNull();
  });

  it('clears recovery on a new attempt or ordinary failure', () => {
    const recovery = { kind: AgentInitRecoveryKind.CLEAR_SAVED_MODEL, model: 'retired' };
    setInitStatus(TAB, 'failed', 'unavailable', null, recovery);
    expect(__getTabForTests(TAB)!.initRecovery).toEqual(recovery);
    setInitStatus(TAB, 'starting');
    expect(__getTabForTests(TAB)!.initRecovery).toBeUndefined();
    setInitStatus(TAB, 'failed', 'network');
    expect(__getTabForTests(TAB)!.initRecovery).toBeUndefined();
  });

  it('setAuthRequired / setInitStatus', () => {
    setAuthRequired(TAB, { provider: 'claude' });
    expect(__getTabForTests(TAB)!.authRequired?.provider).toBe('claude');
    setInitStatus(TAB, 'failed', 'no creds');
    expect(__getTabForTests(TAB)!.initStatus).toBe('failed');
    expect(__getTabForTests(TAB)!.initError).toBe('no creds');
    expect(__getTabForTests(TAB)!.initPhase).toBe(null);
    // starting + phase drives the refined spinner text
    setInitStatus(TAB, 'starting', null, 'checking-auth');
    expect(__getTabForTests(TAB)!.initStatus).toBe('starting');
    expect(__getTabForTests(TAB)!.initPhase).toBe('checking-auth');
    expect(__getTabForTests(TAB)!.initError).toBe(null);
  });

  it('device-flow login: beginLogin / setLoginPrompt / finishLogin(ok) clears the pane', () => {
    setAuthRequired(TAB, { provider: 'copilot' });
    beginLogin(TAB);
    expect(__getTabForTests(TAB)!.loginBusy).toBe(true);
    expect(__getTabForTests(TAB)!.loginPrompt).toBe(null);

    const prompt = { provider: 'copilot', verificationUri: 'https://github.com/login/device', userCode: '1E5E-903B', prefilledUri: 'https://github.com/login/device?user_code=1E5E-903B' };
    setLoginPrompt(TAB, prompt);
    expect(__getTabForTests(TAB)!.loginPrompt).toEqual(prompt);

    finishLogin(TAB, { provider: 'copilot', ok: true });
    expect(__getTabForTests(TAB)!.loginBusy).toBe(false);
    expect(__getTabForTests(TAB)!.loginPrompt).toBe(null);
    expect(__getTabForTests(TAB)!.authRequired).toBe(null); // success clears AuthPane
    expect(__getTabForTests(TAB)!.authError).toBe(null);
  });

  it('device-flow login: finishLogin(cancelled) keeps the pane, no error', () => {
    setAuthRequired(TAB, { provider: 'copilot' });
    beginLogin(TAB);
    finishLogin(TAB, { provider: 'copilot', ok: false, cancelled: true });
    expect(__getTabForTests(TAB)!.loginBusy).toBe(false);
    expect(__getTabForTests(TAB)!.authRequired?.provider).toBe('copilot'); // still needs auth
    expect(__getTabForTests(TAB)!.authError).toBe(null); // cancel is not an error
  });

  it('device-flow login: finishLogin(fail) surfaces the error, keeps the pane', () => {
    setAuthRequired(TAB, { provider: 'copilot' });
    beginLogin(TAB);
    finishLogin(TAB, { provider: 'copilot', ok: false, error: 'copilot login exited with code 1' });
    expect(__getTabForTests(TAB)!.authRequired?.provider).toBe('copilot');
    expect(__getTabForTests(TAB)!.authError).toBe('copilot login exited with code 1');
  });

  it('traces plan receipt and application or missing-tab drops without content', () => {
    const log = vi.spyOn(diagnostics, 'debugLog').mockImplementation(() => {});
    const unbind = bindAgentStoreSubscriptions();
    try {
      emitAgent('agent:onPlan', { tabId: TAB, content: 'private-task' });
      expect(__getTabForTests(TAB)!.currentPlan).toBe('private-task');
      emitAgent('agent:onPlan', { tabId: TAB, content: '' });
      expect(__getTabForTests(TAB)!.currentPlan).toBe('');
      emitAgent('agent:onPlan', { tabId: 'missing-tab', content: 'private-task' });
      const trace = log.mock.calls.filter(call => call[0] === AGENT_PLAN_LOG_TAG);
      expect(trace.filter(call => call[1].startsWith('received '))).toHaveLength(3);
      expect(trace.filter(call => call[1].startsWith('applied '))).toHaveLength(2);
      expect(trace.some(call => call[1].includes('contentLength=0'))).toBe(true);
      expect(trace.some(call => call[1].includes('dropped: uninitialized tab=missing-tab'))).toBe(true);
      expect(JSON.stringify(trace)).not.toContain('private-task');
    } finally { unbind(); log.mockRestore(); }
  });

  it('setPlan / setActual*', () => {
    setPlan(TAB, '## Plan');
    expect(__getTabForTests(TAB)!.currentPlan).toBe('## Plan');
    setActualModel(TAB, 'opus');
    setActualEffort(TAB, 'high');
    setActualPermissionMode(TAB, 'plan');
    const tab = __getTabForTests(TAB)!;
    expect(tab.actualModel).toBe('opus');
    expect(tab.actualEffort).toBe('high');
    expect(tab.actualPermissionMode).toBe('plan');
  });
});


it('keeps a selected command hint across catalog changes and argument edits, but clears it when the alias is edited', () => {
  initTab(TAB, { sessionId: SESSION, provider: 'claude' });
  const entry = { name: 'dev-flow', description: 'Run flow', skillName: 'flow', selection: { registrationId: 'registration', catalogRevision: 'old' }, availability: SCA.READY };
  selectSkillCommand(TAB, entry);
  setSkillCommandMenu(TAB, { entries: [] });
  reconcileSkillCommandSelection(TAB, '/dev-flow changed task');
  expect(__getTabForTests(TAB)?.selectedSkillCommand).toEqual(entry);
  reconcileSkillCommandSelection(TAB, '/different task');
  expect(__getTabForTests(TAB)?.selectedSkillCommand).toBeUndefined();
});
