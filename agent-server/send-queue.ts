import type { AgentQueueItem } from '@shared/types';
import { QUEUE_CANCEL as C, WORK_INTERRUPT as W, type QueueCancelResult, type WorkInterruptResult } from '@shared/agent-queue-cancel';

/** The provider binds an interrupt for this exact prompt immediately before native dispatch. */
export type BindWorkInterrupt = (interrupt: () => Promise<void>) => void;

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
  /** Run one send to completion (the provider execution). */
  handle: (msg: T, bindInterrupt: BindWorkInterrupt) => Promise<void>;
  /** Push the full ordered snapshot of in-flight client sends to the client. */
  emitSnapshot: (items: AgentQueueItem[]) => void;
  /** Emit a terminal idle for a dropped queued send's executionId so the main-side
   *  per-execution generator (registered before the send was sent) doesn't hang. */
  terminateExecution: (executionId: string) => void;
  /** A handle() that threw must STILL end the execution (idle), or the renderer —
   *  already streaming — wedges forever. */
  onHandleError: (msg: T, err: unknown) => void;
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
  /** Cancel waiting sends and unstarted controls. Hold new sends until stop and any recovery complete. */
  stop(interrupt: () => Promise<void>, recovery?: { needed(): boolean; run(controlSettled: Promise<void> | undefined): Promise<void> }): Promise<void>;
  /** Test/diagnostic introspection. */
  snapshot(): AgentQueueItem[];
  /** Reserve one independent control slot; never projected as a message. */
  runControl(run: () => Promise<void>, defer: boolean): Promise<void>;
  /** Coalesce background maintenance and run it between executions. */
  scheduleMaintenance(run: () => Promise<void>): void;
  /** An unconfirmed mutation must not allow queued work to run with unknown settings. */
  block(): void;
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
  }
  let running: Running | undefined;
  let control: { run: () => Promise<void>; resolve: () => void; reject: (error: unknown) => void; started: boolean; scheduled: boolean; defer: boolean; finished?: Promise<void> } | undefined;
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
  const terminate = (msg: T) => { if (msg.executionId) deps.terminateExecution(msg.executionId); };

  function pump(): void {
    if (blocked || stopping || maintaining) return;
    if (control) {
      if (!control.scheduled && (!processing || !control.defer)) {
        const current = control;
        current.scheduled = true;
        current.finished = Promise.resolve().then(() => {
          if (control !== current) return; // Stop cancelled this control before invocation.
          current.started = true;
          return current.run();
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
      .then(() => deps.handle(next, interrupt => {
        if (current.cancelledBeforeDispatch) throw new Error('Assignment interrupted before provider dispatch');
        current.interrupt = interrupt;
      }))
      .catch((err) => deps.onHandleError(next, err))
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

  function clear(): void {
    if (queue.length === 0) return;
    const dropped = queue.splice(0, queue.length);
    for (const m of dropped) terminate(m);
    emit();
  }

  return {
    async interruptRunning(clientMsgId) {
      const current = running;
      if (!current || current.finished || current.clientMsgId !== clientMsgId) return { status: W.STATUS.NOT_RUNNING };
      if (stopping) await stopping;
      else if (current.interrupt) {
        const request = current.interrupting ??= interruptWithDeadline(current.interrupt);
        try { await request; }
        catch (error) { if (current.interrupting === request) delete current.interrupting; throw error; }
      } else current.cancelledBeforeDispatch = true;
      return { status: W.STATUS.REQUESTED };
    },
    stop(interrupt, recovery) {
      if (stopping) return stopping;
      // Establish the barrier before interrupt can settle the active execution.
      stopping = Promise.resolve().then(async () => {
        await interrupt();
        if (!recovery?.needed()) return;
        try {
          await recovery.run(control?.finished);
          blocked = false;
        } catch (error) {
          blocked = true;
          throw error;
        }
      }).finally(() => {
        stopping = undefined;
        pump();
      });
      clear();
      if (control && !control.started) {
        const cancelled = control;
        control = undefined;
        cancelled.reject(new Error('Session stopped; pending setting was not applied'));
      }
      return stopping;
    },
    runControl(run, defer) {
      if (stopping) return Promise.reject(new Error('Session is stopping; setting was not applied'));
      if (blocked) return Promise.reject(new Error('Session configuration is uncertain; reconnect before continuing'));
      if (control) return Promise.reject(new Error('A session configuration request is already pending'));
      return new Promise<void>((resolve, reject) => { control = { run, resolve, reject, started: false, scheduled: false, defer }; pump(); });
    },
    block() { blocked = true; },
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
