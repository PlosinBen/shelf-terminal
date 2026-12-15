import { describe, it, expect, vi } from 'vitest';
import type { AgentQueueItem } from '@shared/types';
import { WORK_INTERRUPT } from '@shared/agent-queue-cancel';
import { createSendQueue, type QueuedSend } from './send-queue';

interface Msg extends QueuedSend { id: string }

function setup() {
  const snapshots: AgentQueueItem[][] = [];
  const terminated: string[] = [];
  const errors: Array<{ msg: Msg; err: unknown }> = [];
  const anomalies: Array<{ reason: string; clientMsgId: string }> = [];
  // Controllable handles: each handle() parks until the test resolves/rejects it.
  const handles: Array<{ msg: Msg; resolve: () => void; reject: (e: unknown) => void }> = [];
  const q = createSendQueue<Msg>({
    handle: (msg) => new Promise<void>((resolve, reject) => handles.push({ msg, resolve, reject })),
    emitSnapshot: (items) => snapshots.push(items),
    terminateExecution: (t) => terminated.push(t),
    onHandleError: (msg, err) => errors.push({ msg, err }),
    onAnomaly: (reason, clientMsgId) => anomalies.push({ reason, clientMsgId }),
  });
  return { q, snapshots, terminated, errors, anomalies, handles };
}

// Flush the microtask/macrotask queue so pump's Promise.then/finally chain runs.
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const running = (id: string): AgentQueueItem => ({ clientMsgId: id, state: 'running' });
const queued = (id: string): AgentQueueItem => ({ clientMsgId: id, state: 'queued' });

describe('createSendQueue', () => {
  it('fails every input dependent on one failed provider preparation', async () => {
    let fail!: (error: Error) => void;
    const prepare = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    const handle = vi.fn(async () => {});
    const onHandleError = vi.fn();
    const queue = createSendQueue<Msg>({
      prepare, handle, onHandleError, emitSnapshot: vi.fn(), terminateExecution: vi.fn(),
    });
    const first = { id: 'A', clientMsgId: 'a' };
    const second = { id: 'B', clientMsgId: 'b' };
    queue.enqueue(first);
    queue.enqueue(second);
    await flush();
    const error = new Error('Cannot resume conversation');
    fail(error);
    await flush();
    expect(prepare).toHaveBeenCalledOnce();
    expect(handle).not.toHaveBeenCalled();
    expect(onHandleError.mock.calls.map(([msg, reason]) => [msg, reason])).toEqual([[first, error], [second, error]]);
    expect(queue.snapshot()).toEqual([]);
  });
  it('coalesces maintenance and retains changes during maintenance ahead of ordered input', async () => {
    const { q, handles } = setup();
    const stale = vi.fn(async () => {});
    let finish!: () => void;
    const first = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const second = vi.fn(async () => {});
    q.enqueue({ id: 'A', clientMsgId: 'a' });
    q.scheduleMaintenance(stale);
    q.scheduleMaintenance(first);
    q.enqueue({ id: 'B', clientMsgId: 'b' });
    await flush();
    expect(first).not.toHaveBeenCalled();
    handles[0].resolve();
    await flush();
    expect(stale).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledOnce();
    q.scheduleMaintenance(second);
    q.enqueue({ id: 'C', clientMsgId: 'c' });
    expect(q.snapshot()).toEqual([queued('b'), queued('c')]);
    expect(second).not.toHaveBeenCalled();
    finish();
    await flush();
    expect(second).toHaveBeenCalledOnce();
    expect(handles.map(({ msg }) => msg.id)).toEqual(['A', 'B']);
    handles[1].resolve();
    await flush();
    expect(handles.map(({ msg }) => msg.id)).toEqual(['A', 'B', 'C']);
    handles[2].resolve();
  });
  it('interrupts only the matching prompt and keeps queued work behind its native acknowledgement', async () => {
    let end!: () => void;
    let confirm!: () => void;
    const interrupt = vi.fn(() => new Promise<void>(resolve => { confirm = resolve; }));
    const started: string[] = [];
    const queue = createSendQueue<Msg>({
      handle: async (msg, bind) => {
        started.push(msg.id);
        bind(interrupt);
        await new Promise<void>(resolve => { end = resolve; });
      },
      emitSnapshot: () => {}, terminateExecution: vi.fn(), onHandleError: vi.fn(),
    });
    queue.enqueue({ id: 'A', clientMsgId: 'a' });
    queue.enqueue({ id: 'B', clientMsgId: 'b' });
    await flush();
    await expect(queue.interruptRunning('unknown')).resolves.toEqual({ status: 'not_running' });
    const first = queue.interruptRunning('a');
    const duplicate = queue.interruptRunning('a');
    end();
    await flush();
    expect(started).toEqual(['A']);
    confirm();
    await expect(first).resolves.toEqual({ status: 'interrupt_requested' });
    await duplicate;
    await flush();
    expect(started).toEqual(['A', 'B']);
    await expect(queue.interruptRunning('a')).resolves.toEqual({ status: 'not_running' });
    expect(interrupt).toHaveBeenCalledTimes(1);
    end();
  });
  it('can interrupt a specific accepted input before it starts', async () => {
    const terminateExecution = vi.fn();
    const work = vi.fn(() => new Promise<void>(() => {}));
    const queue = createSendQueue<Msg>({
      prepare: work, handle: vi.fn(), onHandleError: vi.fn(), emitSnapshot: vi.fn(), terminateExecution,
    });
    queue.enqueue({ id: 'a', clientMsgId: 'a', executionId: 'execution-a' });
    queue.enqueue({ id: 'b', clientMsgId: 'b', executionId: 'execution-b' });
    await expect(queue.interruptRunning('b')).resolves.toEqual({ status: 'interrupt_requested' });
    expect(terminateExecution).toHaveBeenCalledExactlyOnceWith('execution-b', expect.stringContaining('before provider dispatch'));
    expect(queue.snapshot()).toEqual([running('a')]);
  });

  it('releases the next prompt after a completed assignment with a missing native acknowledgement', async () => {
    vi.useFakeTimers();
    try {
      let end!: () => void;
      const started: string[] = [];
      const queue = createSendQueue<Msg>({
        handle: async (item, bind) => {
          started.push(item.id);
          bind(() => new Promise<void>(() => {}));
          await new Promise<void>(resolve => { end = resolve; });
        },
        emitSnapshot: () => {}, terminateExecution: vi.fn(), onHandleError: vi.fn(),
      });
      queue.enqueue({ id: 'A', clientMsgId: 'a' });
      queue.enqueue({ id: 'B', clientMsgId: 'b' });
      await vi.advanceTimersByTimeAsync(0);
      const result = queue.interruptRunning('a').catch((error: Error) => error);
      end();
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toEqual(['A']);
      await vi.advanceTimersByTimeAsync(WORK_INTERRUPT.TIMEOUT_MS);
      expect(await result).toEqual(expect.objectContaining({ message: expect.stringContaining('did not confirm') }));
      expect(started).toEqual(['A', 'B']);
      end();
    } finally { vi.useRealTimers(); }
  });

  it('honors an interrupt received before native prompt dispatch', async () => {
    const dispatch = vi.fn();
    const onHandleError = vi.fn();
    const queue = createSendQueue<Msg>({
      handle: async (_msg, bind) => { bind(async () => {}); dispatch(); },
      emitSnapshot: () => {}, terminateExecution: vi.fn(), onHandleError,
    });
    queue.enqueue({ id: 'A', clientMsgId: 'a' });
    await expect(queue.interruptRunning('a')).resolves.toEqual({ status: 'interrupt_requested' });
    await flush();
    expect(dispatch).not.toHaveBeenCalled();
    expect(onHandleError).toHaveBeenCalledOnce();
    expect(queue.snapshot()).toEqual([]);
  });
  it('idle enqueue runs immediately with no queued flash', async () => {
    const { q, snapshots, handles } = setup();
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't1' });
    // First (and only) snapshot is [running] — no intermediate 'queued'.
    expect(snapshots).toEqual([[running('a')]]);
    await flush();
    expect(handles.map((h) => h.msg.id)).toEqual(['a']);
    handles[0].resolve();
    await flush();
    // Drain-to-empty emits [].
    expect(snapshots.at(-1)).toEqual([]);
  });

  it('serializes: second send waits as queued until the first completes', async () => {
    const { q, snapshots, handles } = setup();
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't1' });
    q.enqueue({ id: 'b', clientMsgId: 'b', executionId: 't2' });
    expect(snapshots).toEqual([
      [running('a')],
      [running('a'), queued('b')],
    ]);
    await flush();
    expect(handles.map((h) => h.msg.id)).toEqual(['a']); // b not started yet
    handles[0].resolve();
    await flush();
    expect(handles.map((h) => h.msg.id)).toEqual(['a', 'b']);
    expect(snapshots.at(-1)).toEqual([running('b')]);
    handles[1].resolve();
    await flush();
    expect(snapshots.at(-1)).toEqual([]);
  });

  it('cancel removes a queued send + terminates its execution; never runs it', async () => {
    const { q, snapshots, terminated, handles } = setup();
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't1' });
    q.enqueue({ id: 'b', clientMsgId: 'b', executionId: 't2' });
    q.enqueue({ id: 'c', clientMsgId: 'c', executionId: 't3' });
    expect(q.cancel('b')).toEqual({ status: 'cancelled' });
    expect(terminated).toEqual(['t2']);
    expect(snapshots.at(-1)).toEqual([running('a'), queued('c')]);
    await flush();
    handles[0].resolve();
    await flush();
    // c runs next; b was dropped, so only a + c ever handled.
    expect(handles.map((h) => h.msg.id)).toEqual(['a', 'c']);
  });

  it('cancel of the running send is a no-op but is FLAGGED (cancel-running), not silent', async () => {
    const { q, snapshots, terminated, anomalies } = setup();
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't1' });
    const before = snapshots.length;
    expect(q.cancel('a')).toEqual({ status: 'running' });
    expect(terminated).toEqual([]);
    expect(snapshots.length).toBe(before); // no new snapshot
    expect(anomalies).toEqual([{ reason: 'cancel-running', clientMsgId: 'a' }]);
  });

  it('cancel of an unknown id is FLAGGED (cancel-unknown), not silent', () => {
    const { q, anomalies } = setup();
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't1' });
    expect(q.cancel('nope')).toEqual({ status: 'not_found' });
    expect(anomalies).toEqual([{ reason: 'cancel-unknown', clientMsgId: 'nope' }]);
  });

  it('a clean cancel of a queued send does NOT flag an anomaly', () => {
    const { q, anomalies } = setup();
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't1' });
    q.enqueue({ id: 'b', clientMsgId: 'b', executionId: 't2' });
    q.cancel('b');
    expect(anomalies).toEqual([]);
  });

  it('clear drops every waiting send (keeps the running one)', async () => {
    const { q, snapshots, terminated } = setup();
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't1' });
    q.enqueue({ id: 'b', clientMsgId: 'b', executionId: 't2' });
    q.enqueue({ id: 'c', clientMsgId: 'c', executionId: 't3' });
    q.clear();
    expect(terminated).toEqual(['t2', 't3']);
    expect(snapshots.at(-1)).toEqual([running('a')]);
  });

  it('omits sends without a clientMsgId from the snapshot but still serializes them', async () => {
    const { q, snapshots, handles } = setup();
    q.enqueue({ id: 'internal', executionId: 't1' }); // no clientMsgId
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't2' });
    // internal running (no clientMsgId → not shown); a queued.
    expect(snapshots).toEqual([
      [],
      [queued('a')],
    ]);
    await flush();
    expect(handles.map((h) => h.msg.id)).toEqual(['internal']);
    handles[0].resolve();
    await flush();
    expect(snapshots.at(-1)).toEqual([running('a')]);
  });

  it('a thrown handle ends the execution and continues to the next', async () => {
    const { q, snapshots, errors, handles } = setup();
    q.enqueue({ id: 'a', clientMsgId: 'a', executionId: 't1' });
    q.enqueue({ id: 'b', clientMsgId: 'b', executionId: 't2' });
    await flush();
    handles[0].reject(new Error('boom'));
    await flush();
    expect(errors.map((e) => e.msg.id)).toEqual(['a']);
    // pump continued → b now running.
    expect(handles.map((h) => h.msg.id)).toEqual(['a', 'b']);
    expect(snapshots.at(-1)).toEqual([running('b')]);
  });
});
