import type { ServerBackend } from './types';
import { serverLog } from '../server-logger';
import { ConfigControlRejectedError } from '@shared/agent-config-control';

/** Share one provider restore between background work and requests that depend on it. */
export function ownConversationRestore(backend: ServerBackend & {
  hasStoppedConversation(): boolean;
  restoreStoppedConversation(): Promise<void>;
}): ServerBackend {
  const { hasStoppedConversation, restoreStoppedConversation, configure, reconnect, resetSession, dispose, ...operations } = backend;
  let attempt: Promise<void> | undefined;

  function ensureConversation(settled?: Promise<void>): Promise<void> | undefined {
    if (attempt) return attempt;
    if (!hasStoppedConversation()) return undefined;
    const current = Promise.resolve(settled).then(() => {
      if (attempt !== current) throw new Error('Conversation changed before restore');
      return restoreStoppedConversation();
    }).finally(() => {
      if (attempt === current) attempt = undefined;
    });
    attempt = current;
    return current;
  }

  return {
    ...operations,
    ensureConversation,
    canHibernate: () => !attempt && !hasStoppedConversation(),
    waitForConversation: () => attempt,
    warmConversation(settled) {
      void ensureConversation(settled)?.catch(error => serverLog('warn', 'conversation-restore', String(error)));
    },
    configure: configure && (async (edit, send, signal) => {
      try {
        const preparing = ensureConversation();
        if (preparing) await preparing;
      } catch (error) {
        throw new ConfigControlRejectedError(`Could not restore the conversation: ${String(error)}. The setting was not applied.`);
      }
      signal?.throwIfAborted();
      await configure.call(backend, edit, send, signal);
    }),
    reconnect: reconnect && (() => { attempt = undefined; reconnect.call(backend); }),
    resetSession: resetSession && (id => { attempt = undefined; resetSession.call(backend, id); }),
    dispose() { attempt = undefined; return dispose.call(backend); },
  };
}
