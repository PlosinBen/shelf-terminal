import type { AgentQueueItem } from '@shared/types';
import { QUEUE_CANCEL as C, WORK_INTERRUPT as W, type QueueCancelResult, type WorkInterruptResult } from '@shared/agent-queue-cancel';

/** The provider binds an interrupt for this exact prompt immediately before native dispatch. */
export type BindWorkInterrupt = (interrupt: () => Promise<void>) => void;
type RunControl = (beforeMutation: AbortSignal, markMutationStarted: () => void) => Promise<void>;

/**
 * Server-owned send queue (Architecture: queue lives in agent-server, the
 * execution plane that serializes executions). The client eager-sends every
 * submission; this owns排序 + 釋放時機 and emits a snapshot the renderer
 * mirrors. See agent-core#7.
 *
 * Why serialize at all (the original `sendChain` reason): concurrent execution
 * handlers race on the provider backend's module-level state (activeExecutionSend /
 * abortController / activeQuery / lastSessionId). One execution runs at a time.
 *
 * Pure factory (no stdin/stdout / no provider imports) so the enqueue / pump /
 * cancel / clear / snapshot logic is unit-testable without a real backend.
 */
export interface QueuedSend {
  /** Main-minted per-execution id. Present for real sends; used to emit a terminal
   *  idle if the send is dropped before running (else main's per-execution generator
   *  hangs forever). */
  executionId?: string;
  /** Factory message id for queue receipts/projection. Control-only sends omit
   *  it and are still serialized without appearing in the snapshot. */
  clientMsgId?: string;
}

export interface SendQueueDeps<T extends QueuedSend> {
  prepare?: (msg: T) => Promise<void> | undefined;
  /** Run one send to completion (the provider execution). */
  handle: (msg: T, bindInterrupt: BindWorkInterrupt) => Promise<void>;
  /** Push the full ordered snapshot of in-flight client sends to the client. */
  emitSnapshot: (items: AgentQueueItem[]) => void;
  /** Emit a terminal idle for a dropped queued send's executionId so the main-side
   *  per-execution generator (registered before the send was sent) doesn't hang. */
  terminateExecution: (executionId: string, reason?: string) => void;
  /** A handle() that threw must STILL end the execution (idle), or the renderer —
   *  already streaming — wedges forever. */
  onHandleError: (msg: T, err: unknown, preDispatch?: boolean) => void;
  /** Diagnostic for a cancel/clear edge that isn't a clean queue removal (never
   *  silent). `reason`: 'cancel-running' = the id is the execution already running
   *  (benign race — can't un-run); 'cancel-unknown' = no such id anywhere. */
  onAnomaly?: (reason: 'cancel-running' | 'cancel-unknown', clientMsgId: string) => void;
}

export interface SendQueue<T extends QueuedSend> {
  /** Eager-sent submission arrives → queue it + pump. */
  enqueue(msg: T): void;
  /** Drop a specific not-yet-running send by clientMsgId. No-op if running/unknown. */
  cancel(clientMsgId: string): QueueCancelResult;
  interruptRunning(clientMsgId: string): Promise<WorkInterruptResult>;
  /** Drop waiting messages only; use stop() to coordinate provider interruption and controls. */
  clear(): void;
  /** Cancel waiting sends and unstarted controls until interruption is confirmed. */
  stop(interrupt: () => Promise<void>, warm?: (controlSettled?: Promise<void>) => void): Promise<void>;
  failWaiting(error: unknown): void;
  /** Test/diagnostic introspection. */
  snapshot(): AgentQueueItem[];
  /** Reserve one independent control slot; never projected as a message. */
  runControl(run: RunControl, defer: boolean): Promise<void>;
  /** Coalesce background maintenance and run it between executions. */
  scheduleMaintenance(run: () => Promise<void>): void;
  /** An unconfirmed mutation must not allow queued work to run with unknown settings. */
  block(): void;
  unblock(): void;
  canHibernate(): boolean;
}

export function createSendQueue<T extends QueuedSend>(deps: SendQueueDeps<T>): SendQueue<T> {
  const queue: T[] = [];
  let processing = false;
  interface Running {
    clientMsgId?: string;
    finished?: boolean;
    cancelledBeforeDispatch?: boolean;
    interrupt?: () => Promise<void>;
    interrupting?: Promise<void>;
    cancelPreparation?: () => void;
  }
  let running: Running | undefined;
  let control: { run: RunControl; resolve: () => void; reject: (error: unknown) => void; abort: AbortController; mutating: boolean; invoked?: boolean; scheduled: boolean; defer: boolean; finished?: Promise<void> } | undefined;
  let blocked = false;
  let stopping: Promise<void> | undefined;
  let maintenance: (() => Promise<void>) | undefined;
  let maintaining = false;

  function snapshot(): AgentQueueItem[] {
    const items: AgentQueueItem[] = [];
    if (running?.clientMsgId !== undefined) items.push({ clientMsgId: running.clientMsgId, state: 'running' });
    for (const m of queue) {
      if (m.clientMsgId !== undefined) items.push({ clientMsgId: m.clientMsgId, state: 'queued' });
    }
    return items;
  }
  const emit = () => deps.emitSnapshot(snapshot());
  const terminate = (msg: T, reason?: string) => {
    if (!msg.executionId) return;
    if (reason) deps.terminateExecution(msg.executionId, reason);
    else deps.terminateExecution(msg.executionId);
  };

  function pump(): void {
    if (stopping || maintaining) return;
    if (control) {
      if (!control.scheduled && (!processing || !control.defer)) {
        const current = control;
        current.scheduled = true;
        current.finished = Promise.resolve().then(() => {
          if (control !== current) return; // Stop cancelled this control before invocation.
          current.invoked = true;
          return current.run(current.abort.signal, () => {
            current.abort.signal.throwIfAborted();
            current.mutating = true;
          });
        }).then(current.resolve, current.reject).finally(() => {
          if (control === current) control = undefined;
          pump();
        });
      }
      return;
    }
    if (processing) return;
    if (maintenance) {
      maintaining = true;
      void Promise.resolve().then(() => {
        const run = maintenance;
        maintenance = undefined;
        return run?.();
      }).finally(() => {
        maintaining = false;
        pump();
      });
      return;
    }
    const next = queue.shift();
    if (!next) return;
    processing = true;
    const current: Running = { clientMsgId: next.clientMsgId };
    running = current;
    emit();
    Promise.resolve()
      .then(async () => {
        const preparation = deps.prepare?.(next);
        if (preparation) {
          try {
            await Promise.race([preparation, new Promise<void>(resolve => { current.cancelPreparation = resolve; })]);
          } catch (error) {
            deps.onHandleError(next, error, true);
            failWaiting(error);
            return;
          } finally {
            delete current.cancelPreparation;
          }
        }
        if (current.cancelledBeforeDispatch) {
          deps.onHandleError(next, new Error('Input interrupted before provider dispatch'), true);
          return;
        }
        if (blocked) {
          const error = new Error('Session configuration is uncertain');
          deps.onHandleError(next, error, true);
          failWaiting(error);
          return;
        }
        await deps.handle(next, interrupt => {
          if (current.cancelledBeforeDispatch) throw new Error('Input interrupted before provider dispatch');
          current.interrupt = interrupt;
        });
      })
      .catch((err) => deps.onHandleError(next, err, current.cancelledBeforeDispatch))
      .finally(async () => {
        current.finished = true;
        // Keep the next prompt behind the native acknowledgement or its deadline.
        if (current.interrupting) await current.interrupting.catch(() => {});
        running = undefined;
        emit();
        processing = false;
        pump();
      });
  }

  function clear(reason?: string): void {
    if (queue.length === 0) return;
    const dropped = queue.splice(0, queue.length);
    for (const m of dropped) terminate(m, reason);
    emit();
  }

  function failWaiting(error: unknown): void {
    const dropped = queue.splice(0);
    for (const msg of dropped) deps.onHandleError(msg, error, true);
    if (dropped.length) emit();
  }

  return {
    async interruptRunning(clientMsgId) {
      const index = queue.findIndex(msg => msg.clientMsgId === clientMsgId);
      if (index !== -1) {
        const [cancelled] = queue.splice(index, 1);
        terminate(cancelled, 'Assignment interrupted before provider dispatch');
        emit();
        return { status: W.STATUS.REQUESTED };
      }
      const current = running;
      if (!current || current.finished || current.clientMsgId !== clientMsgId) return { status: W.STATUS.NOT_RUNNING };
      if (stopping) await stopping;
      else if (current.interrupt) {
        const request = current.interrupting ??= interruptWithDeadline(current.interrupt);
        try { await request; }
        catch (error) { if (current.interrupting === request) delete current.interrupting; throw error; }
      } else {
        current.cancelledBeforeDispatch = true;
        current.cancelPreparation?.();
      }
      return { status: W.STATUS.REQUESTED };
    },
    stop(interrupt, warm) {
      if (stopping) return stopping;
      // Establish the barrier before interrupt can settle the active execution.
      stopping = Promise.resolve().then(async () => {
        if (running?.cancelPreparation) {
          running.cancelledBeforeDispatch = true;
          running.cancelPreparation();
        } else {
          await interrupt();
          warm?.(control?.finished);
        }
      }).finally(() => {
        stopping = undefined;
        pump();
      });
      clear('Assignment stopped before provider dispatch');
      if (control && !control.mutating) {
        const cancelled = control;
        control = undefined;
        const error = new Error('Session stopped; pending setting was not applied');
        cancelled.abort.abort(error);
        if (!cancelled.invoked) cancelled.reject(error);
      }
      return stopping;
    },
    runControl(run, defer) {
      if (stopping) return Promise.reject(new Error('Session is stopping; setting was not applied'));
      if (blocked) return Promise.reject(new Error('Session configuration is uncertain; reconnect before continuing'));
      if (control) return Promise.reject(new Error('A session configuration request is already pending'));
      return new Promise<void>((resolve, reject) => {
        control = { run, resolve, reject, abort: new AbortController(), mutating: false, scheduled: false, defer };
        pump();
      });
    },
    block() { blocked = true; },
    unblock() { blocked = false; pump(); },
    canHibernate() { return !blocked && !stopping && !processing && !control && !maintaining && !maintenance && queue.length === 0; },
    scheduleMaintenance(run) {
      maintenance = run;
      pump();
    },
    enqueue(msg: T): void {
      queue.push(msg);
      // Show the new chip immediately when busy (pump won't emit until the
      // current execution ends). When idle, skip — pump emits [running] right away,
      // avoiding a one-tick 'queued' flash for the common idle send.
      if (processing || blocked || control || stopping || maintaining) emit();
      pump();
    },
    cancel(clientMsgId: string): QueueCancelResult {
      const i = queue.findIndex((m) => m.clientMsgId === clientMsgId);
      if (i < 0) {
        // Queue authority decides the outcome; a local cancellation intent cannot
        // remove content that may already be running.
        deps.onAnomaly?.(clientMsgId === running?.clientMsgId ? 'cancel-running' : 'cancel-unknown', clientMsgId);
        return { status: clientMsgId === running?.clientMsgId ? C.STATUS.RUNNING : C.STATUS.NOT_FOUND };
      }
      const [removed] = queue.splice(i, 1);
      terminate(removed);
      emit();
      return { status: C.STATUS.CANCELLED };
    },
    clear,
    failWaiting,
    snapshot,
  };
}

async function interruptWithDeadline(interrupt: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([interrupt(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Provider did not confirm the work interrupt before timeout')), W.TIMEOUT_MS);
    })]);
  } finally { clearTimeout(timer); }
}
