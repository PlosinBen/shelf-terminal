import { randomUUID } from 'node:crypto';
import { CONFIG_EDIT_KEYS, formatConfigAck } from '@shared/config-ack';
import { CONFIG_CONTROL as C, ConfigControlRejectedError, validConfigControl, type ConfigControlUpdate } from '@shared/agent-config-control';
import type { SendQueue, QueuedSend } from './send-queue';
import type { ServerBackend, SendFn } from './providers/types';
import { serverLog } from './server-logger';

/** Independent control lifecycle. Unknown mutation outcomes retain the queue barrier. */
export function createSessionConfigControl<T extends QueuedSend>(queue: SendQueue<T>, report: (update: ConfigControlUpdate) => void, send: SendFn = () => {}) {
  let pending = false;
  let uncertain: ConfigControlUpdate | undefined;
  return async (request: unknown, backend: ServerBackend | undefined): Promise<void> => {
    if (!validConfigControl(request)) throw new Error('Invalid session configuration request');
    const { requestId, key, value } = request;
    const emit = (state: ConfigControlUpdate['state'], error?: string) => report({ requestId, key, value, state, ...(error ? { error } : {}) });
    if (pending || !backend?.configure || !backend.configRequiresIdle) {
      emit(C.STATE.REJECTED, pending ? 'A session configuration request is already pending' : 'Session configuration is unavailable');
      return;
    }
    let defer: boolean;
    try { defer = backend.configRequiresIdle(request.key); }
    catch (error) { emit(C.STATE.REJECTED, String(error)); return; }
    pending = true;
    emit(C.STATE.DEFERRED);
    try {
      await queue.runControl(async (beforeMutation, markMutationStarted) => {
        emit(C.STATE.APPLYING);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let accepting = true;
        let mutationStarted = false;
        const application = new AbortController();
        let onStop: (() => void) | undefined;
        try {
          const deadline = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              accepting = false;
              application.abort();
              reject(new Error('Session configuration confirmation timed out'));
            }, C.APPLY_TIMEOUT_MS);
          });
          try {
            const stopped = new Promise<never>((_, reject) => {
              onStop = () => reject(beforeMutation.reason);
              beforeMutation.addEventListener('abort', onStop, { once: true });
            });
            await Promise.race([backend.ensureConversation?.(), deadline, stopped]);
          } catch (error) {
            if (!beforeMutation.aborted) queue.failWaiting(error);
            throw error;
          } finally {
            if (onStop) beforeMutation.removeEventListener('abort', onStop);
          }
          markMutationStarted();
          mutationStarted = true;
          await Promise.race([
            backend.configure!(request, event => {
              if (!accepting) { serverLog('debug', 'config-control', `ignored late provider confirmation requestId=${requestId}`); return; }
              if (event.type !== 'capabilities') throw new Error(`Unexpected provider config event ${event.type} requestId=${requestId}`);
              send(event);
            }, application.signal),
            deadline,
          ]);
          emit(C.STATE.CONFIRMED);
          // agent-config-flow#16: record confirmed model selection without an execution.
          if (key === CONFIG_EDIT_KEYS.MODEL) {
            send({ type: 'message', msgId: `m-${randomUUID()}`, msgType: 'system', content: formatConfigAck(key, value) });
          }
        } catch (error) {
          if (!mutationStarted || error instanceof ConfigControlRejectedError) { emit(C.STATE.REJECTED, String(error)); return; }
          // Setter failures can follow an upstream mutation. Never claim rollback.
          queue.block();
          const write = { requestId, key, value, state: C.STATE.UNCERTAIN } as const;
          uncertain = write;
          backend.onConfigurationReadback?.(key, () => {
            if (uncertain !== write) return;
            uncertain = undefined;
            queue.unblock();
            send({ type: C.RECONCILED, request: write });
          });
          emit(C.STATE.UNCERTAIN, `${String(error)}. Retry settings before continuing.`);
        } finally { accepting = false; clearTimeout(timer); }
      }, defer);
    } catch (error) { emit(C.STATE.REJECTED, String(error)); }
    finally { pending = false; }
  };
}
