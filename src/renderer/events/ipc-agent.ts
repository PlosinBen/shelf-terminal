import { setSkillCommandMenu } from '../agentTabStore';
import type { AgentInitStatus } from '../../shared/types';
import { onAgent, emitAgent } from './types';
import { CONFIG_CONTROL as CC } from '../../shared/agent-config-control';
import { beginConfigControl, updateConfigControl } from '../agentTabStore';
import { SHELF_MCP } from '../../shared/shelf-mcp';
import { beginPendingCancel, finishPendingCancel, cancelPendingSend } from '../agentTabStore';
import { QUEUE_CANCEL as C } from '../../shared/agent-queue-cancel';
import { isSubmissionUncertain, SUBMISSION_ERROR as E, type SubmissionError } from '../../shared/agent-submission';
import { isAgentSendBlockedByConnection } from '../agent-connection-recovery';

// Single global binder that wires window.shelfApi.agent.* IPC ↔ typed
// agent event bus. Caller (App.tsx mount) gets a cleanup function that
// removes every listener + subscription it created.
//
// Why module-level / global-once: per-tab listeners (the old AgentView
// pattern) tear down when the agent tab unmounts mid-stream, dropping
// IPC events the user could otherwise see on tab return. With the
// binder living at App.tsx lifetime, streams survive tab unmount.
// agentTabStore handles per-tab routing by tabId in payloads.
//
// Pure adapter — no business logic. Inbound: forward IPC callback args
// into a typed emit. Outbound: subscribe to bus event, call IPC method.
//
// `shelfApi` resolved at call time (not at module init) so tests can
// stub window.shelfApi before calling bindAgentIPCGroup().
export function bindAgentIPCGroup(): () => void {
  const api = window.shelfApi.agent;
  const commandTabs = new Set<string>();
  const commandVersions = new Map<string, number>();
  let disposed = false;
  const refreshCommands = (tabId: string) => {
    const version = (commandVersions.get(tabId) ?? 0) + 1;
    commandVersions.set(tabId, version);
    void api.skillCommands(tabId).then(menu => {
      if (!disposed && commandVersions.get(tabId) === version) setSkillCommandMenu(tabId, menu);
    }).catch(error => {
      console.error('Skill command catalog failed', { tabId, error });
      if (!disposed && commandVersions.get(tabId) === version) setSkillCommandMenu(tabId, { entries: [], error: String(error) });
    });
  };
  const offSkills = window.shelfApi.skills.onChanged(() => { for (const tabId of commandTabs) refreshCommands(tabId); });
  const offConfigProgress = api.onConfigControl((tabId, update) => updateConfigControl(tabId, update));
  const offConfigure = onAgent(CC.EVENT, ({ tabId, key, value }) => {
    if (isAgentSendBlockedByConnection(tabId)) return;
    const request = beginConfigControl(tabId, { key, value });
    if (!request) return;
    void api.configure(tabId, request).then(result => updateConfigControl(tabId, result)).catch(error => {
      console.error('Session configuration failed', { tabId, requestId: request.requestId, error });
      updateConfigControl(tabId, { ...request, state: CC.STATE.UNCERTAIN, error: `${String(error)}. Reconnect before continuing; do not automatically resend.` });
    });
  });
  const offShelfMcp = api.onShelfMcpStatus((tabId, status) => {
    emitAgent(SHELF_MCP.STATUS_EVENT, { tabId, status });
  });

  // -------- Inbound: IPC → bus --------
  const offMessage = api.onMessage((tabId, msg) => {
    emitAgent('agent:onMessage', { tabId, msg });
  });
  const offStream = api.onStream((tabId, chunk) => {
    emitAgent('agent:onStream', { tabId, chunk });
  });
  const offStatus = api.onStatus((tabId, status) => {
    emitAgent('agent:onStatus', { tabId, status });
  });
  const offPlan = api.onPlan((tabId, payload) => {
    emitAgent('agent:onPlan', { tabId, content: payload.content });
  });
  const offBackgroundTasks = api.onBackgroundTasks((tabId, event) => {
    emitAgent('agent:onBackgroundTasks', { tabId, event });
  });
  const offQueue = api.onQueue((tabId, items) => {
    emitAgent('agent:onQueue', { tabId, items });
  });
  const offCapabilities = api.onCapabilities((tabId, caps) => {
    emitAgent('agent:onCapabilities', { tabId, caps });
    commandTabs.add(tabId); refreshCommands(tabId);
  });
  const offPermission = api.onPermissionRequest((tabId, req) => {
    emitAgent('agent:onPermissionRequest', { tabId, req });
  });
  const offPicker = api.onPickerRequest((tabId, req) => {
    emitAgent('agent:onPickerRequest', { tabId, req });
  });
  const offAuth = api.onAuthRequired((tabId, provider) => {
    emitAgent('agent:onAuthRequired', { tabId, provider });
  });
  const offInit = api.onInitStatus((tabId, status: AgentInitStatus) => {
    emitAgent('agent:onInitStatus', { tabId, status });
    if (status.state === 'ready') { commandTabs.add(tabId); refreshCommands(tabId); }
  });
  const offLoginPrompt = api.onLoginPrompt((tabId, prompt) => {
    emitAgent('agent:onLoginPrompt', { tabId, prompt });
  });
  const offLoginDone = api.onLoginDone((tabId, result) => {
    emitAgent('agent:onLoginDone', { tabId, result });
  });

  // -------- Outbound: bus → IPC --------
  const offInitEvt = onAgent('agent:init', ({ tabId, cwd, connection, provider, sessionId, opts }) => {
    api.init(tabId, cwd, connection, provider, sessionId, opts);
  });
  const offSendEvt = onAgent('agent:send', ({ tabId, onNotSent, ...input }) => {
    const failed = (error: SubmissionError) => {
      console.error('Agent input submission failed', { tabId, msgId: input.inputMessage?.msgId, error });
      if (input.inputMessage && !isSubmissionUncertain(error) && error.code !== E.DUPLICATE) cancelPendingSend(tabId, input.inputMessage.msgId);
      if (error.code === E.NOT_SENT) onNotSent?.();
      emitAgent('agent:onMessage', { tabId, msg: { type: 'error', content: `Input submission failed (${error.code}): ${error.message}` } });
    };
    if (isAgentSendBlockedByConnection(tabId)) {
      if (onNotSent) failed({ code: E.NOT_SENT, message: 'Agent connection is unavailable' });
      return;
    }
    void Promise.resolve(api.send(tabId, input)).then(result => {
      if (result === false) failed({ code: E.NOT_SENT, message: 'Target Agent View is not available' });
      else if (typeof result === 'object' && !result.ok) failed(result.error);
    }).catch(error => {
      failed({ code: E.UNCONFIRMED, message: `Could not confirm submission: ${String(error)}. Do not automatically resend.` });
    });
  });
  const offStopEvt = onAgent('agent:stop', ({ tabId, showFeedback }) => {
    api.stop(tabId, showFeedback);
  });
  const offCancelQueuedEvt = onAgent('agent:cancelQueued', ({ tabId, clientMsgId }) => {
    if (!beginPendingCancel(tabId, clientMsgId)) return;
    void api.cancelQueued(tabId, clientMsgId).then(result => {
      finishPendingCancel(tabId, clientMsgId, result);
      if (result.status === C.STATUS.NOT_FOUND) {
        console.warn('Queue cancellation target no longer exists', { tabId, clientMsgId });
        emitAgent('agent:onMessage', { tabId, msg: { type: 'error', content: 'Could not cancel: the message is no longer in the remote queue.' } });
      }
    }).catch(error => {
      finishPendingCancel(tabId, clientMsgId);
      console.error('Queue cancellation was not confirmed', { tabId, clientMsgId, error });
      emitAgent('agent:onMessage', { tabId, msg: { type: 'error', content: `Queue cancellation was not confirmed: ${String(error)}. The message may still execute.` } });
    });
  });
  const offDestroyEvt = onAgent('agent:destroy', ({ tabId }) => {
    commandTabs.delete(tabId); commandVersions.delete(tabId);
    api.destroy(tabId);
  });
  const offResolvePerm = onAgent('agent:resolvePermission', ({ tabId, toolUseId, allow, scope }) => {
    api.resolvePermission(tabId, toolUseId, allow, scope);
  });
  const offResolvePicker = onAgent('agent:resolvePicker', ({ tabId, pickerId, payload }) => {
    api.resolvePicker(tabId, pickerId, payload);
  });

  return () => {
    disposed = true;
    offSkills();
    offConfigProgress();
    offConfigure();
    offShelfMcp();
    offMessage();
    offStream();
    offStatus();
    offPlan();
    offBackgroundTasks();
    offQueue();
    offCapabilities();
    offPermission();
    offPicker();
    offAuth();
    offInit();
    offLoginPrompt();
    offLoginDone();
    offInitEvt();
    offSendEvt();
    offStopEvt();
    offCancelQueuedEvt();
    offDestroyEvt();
    offResolvePerm();
    offResolvePicker();
  };
}
