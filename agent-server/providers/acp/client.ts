// ACP session drive — the runtime half of the shared acp/ toolkit.
//
// Semantics-free session driver: starts NEW or RESUMES sessions uniformly (the
// SDK's convenience ActiveSession is new-only, so we route session/update
// notifications ourselves through a persistent per-session router) and maps
// updates through the pure `translate` layer onto Shelf's wire. No codex specifics.

import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  methods,
  type ClientContext,
  type SessionNotification,
  type SessionUpdate,
  type NewSessionResponse,
  type LoadSessionResponse,
  type ResumeSessionResponse,
  type StopReason,
  type McpServer,
  type AvailableCommand,
  type SessionConfigOption,
  type ContentBlock,
} from '@agentclientprotocol/sdk/unstable';
import type { AgentAttachment } from '@shared/types';
import { AGENT_INPUT_ATTACHMENT_KIND } from '@shared/agent-input';
import { SHELF_UPLOAD_DIR_REL } from '@shared/shelf-paths';
import type { OutgoingMessage, SendFn } from '../types';
import { translateSessionUpdate, createPlanAccumulator, createToolMetaCarry, imageContentBlocks } from './translate';
import { readUploadedImageAttachments } from '../shared';
import { serverLog } from '../../server-logger';
import { EXECUTION_STATE as ES } from '@shared/agent-execution';
import { AGENT_STREAM_LOG_TAG } from '@shared/agent-stream-diagnostics';

async function uploadedFileLinks(cwd: string | undefined, attachments: AgentAttachment[] | undefined): Promise<ContentBlock[]> {
  const files = (attachments ?? []).filter(attachment => attachment.kind === AGENT_INPUT_ATTACHMENT_KIND.FILE);
  if (files.length === 0) return [];
  if (!cwd) throw new Error('Cannot attach uploaded files without a session workspace');
  const uploads = path.resolve(cwd, SHELF_UPLOAD_DIR_REL);
  const canonicalUploads = path.join(await realpath(cwd), SHELF_UPLOAD_DIR_REL);
  return Promise.all(files.map(async ({ path: filename, name, mimeType }) => {
    try {
      if (!path.isAbsolute(filename) || path.relative(uploads, path.dirname(filename)) !== '') {
        throw new Error('outside the uploads directory');
      }
      const target = await realpath(filename);
      const info = await lstat(filename);
      if (!info.isFile() || path.relative(canonicalUploads, path.dirname(target)) !== '') {
        throw new Error('not a regular project upload');
      }
      return { type: 'resource_link', uri: pathToFileURL(target).href, name, ...(mimeType ? { mimeType } : {}), size: info.size };
    } catch {
      throw new Error(`Uploaded attachment "${name}" is missing or outside the session workspace uploads`);
    }
  }));
}

interface SessionRouteState {
  cwd?: string;
  send: SendFn | null;
  promptBase: string;
  seg: number;
  streamedSinceTool: boolean;
  toolOrigins: Map<string, string>;
  thoughtStarted: Set<string>;
  loggedStreams?: Set<string>;
  carryToolMeta: ReturnType<typeof createToolMetaCarry>;
  accumulatePlan: ReturnType<typeof createPlanAccumulator>;
}

interface HydrationState {
  currentModeId?: string;
  configOptions?: SessionConfigOption[];
}

export interface AcpSession {
  sessionId: string;
  /** Present for NEW sessions (drives capability mapping); absent on resume. */
  newSessionResponse?: NewSessionResponse;
  /** Present for resumed sessions when the agent reports restored native state. */
  resumeSessionResponse?: ResumeSessionResponse;
  /** Present for loaded sessions after replay hydration completes. */
  loadSessionResponse?: LoadSessionResponse;
}

export interface StartSessionOptions {
  cwd: string;
  /** Extra workspace roots (e.g. the projected skills root → codex extraRoots). */
  additionalDirectories?: string[];
  /** App-level MCP servers to hand the agent at session/new (already shaped to ACP). */
  mcpServers?: McpServer[];
}

export const ACP_SESSION_STATE_CHANGES = {
  MODE: 'mode',
  CONFIG_OPTIONS: 'config_options',
} as const;

export type AcpSessionStateChange =
  | {
      kind: typeof ACP_SESSION_STATE_CHANGES.MODE;
      currentModeId: string;
    }
  | {
      kind: typeof ACP_SESSION_STATE_CHANGES.CONFIG_OPTIONS;
      configOptions: SessionConfigOption[];
    };

export interface SessionDriverOptions {
  traceStreams?: boolean;
  onStateChange?: (sessionId: string, change: AcpSessionStateChange) => void;
  /** Provider-specific presentation for an update after partial tool metadata has been carried. */
  translatePresentation?: (update: SessionUpdate) => OutgoingMessage[] | undefined;
  /** Return a legacy plan snapshot, null to hide the tool without updating the plan,
   * or undefined to use ordinary ACP translation. The input is from this event. */
  projectToolPlan?: (title: string | null | undefined, rawInput: unknown) => string | null | undefined;
}

export interface SessionDriver {
  /** Register on the ACP connection: routes session/update for the session lifetime. */
  onSessionUpdate(notification: SessionNotification): void;
  startNew(agent: ClientContext, opts: StartSessionOptions): Promise<AcpSession>;
  load(agent: ClientContext, sessionId: string, opts: StartSessionOptions): Promise<AcpSession>;
  resume(agent: ClientContext, sessionId: string, opts: StartSessionOptions): Promise<AcpSession>;
  drivePromptTurn(
    agent: ClientContext,
    session: AcpSession,
    prompt: string,
    send: (msg: OutgoingMessage) => void,
    images?: string[],
    attachments?: AgentAttachment[],
    beforePrompt?: () => void,
  ): Promise<StopReason>;
  /** Set the session's mode (`session/set_mode`). Mode-id semantics are the agent's. */
  setMode(agent: ClientContext, session: AcpSession, modeId: string): Promise<void>;
  /** Set a session config option value (`session/set_config_option`, select variant). */
  setConfigOption(agent: ClientContext, session: AcpSession, configId: string, value: string): Promise<void>;
  /** The agent's advertised slash commands for a session (captured from
   *  `available_commands_update`, which arrives out-of-turn near session start).
   *  Undefined until the first such update lands. */
  getAvailableCommands(sessionId: string): AvailableCommand[] | undefined;
  /** Drop all routing/presentation state for a session (session ended / reset). */
  forget(sessionId: string): void;
}

export function createSessionDriver(options: SessionDriverOptions = {}): SessionDriver {
  const routeBySession = new Map<string, SessionRouteState>();
  // Per-session slash commands captured from `available_commands_update` (arrives
  // out-of-turn near session start; the backend reads it at gatherCapabilities).
  const commandsBySession = new Map<string, AvailableCommand[]>();
  // session/load replays prior conversation by protocol. Shelf already restores
  // its timeline from local history, so consume metadata during hydration but
  // suppress renderable replay to avoid duplicate messages.
  const hydratingSessions = new Set<string>();
  // session/load can publish authoritative state notifications before its
  // response settles. Retain the latest snapshots so a stale response cannot
  // overwrite the restored provider truth after hydration.
  const hydrationStateBySession = new Map<string, HydrationState>();
  function routeState(sessionId: string): SessionRouteState {
    let state = routeBySession.get(sessionId);
    if (!state) {
      state = {
        send: null,
        promptBase: `${sessionId}#${randomUUID()}`,
        seg: 0,
        streamedSinceTool: false,
        toolOrigins: new Map(),
        thoughtStarted: new Set<string>(),
        loggedStreams: options.traceStreams ? new Set() : undefined,
        carryToolMeta: createToolMetaCarry(),
        accumulatePlan: createPlanAccumulator(),
      };
      routeBySession.set(sessionId, state);
    }
    return state;
  }

  function routeUpdate(sessionId: string, update: SessionUpdate): void {
    const state = routeState(sessionId);
    const carriedUpdate = state.carryToolMeta(update);
    // Shelf uses one history key per content role even if ACP reuses a step ID.
    // Keep the invocation's origin even when its result arrives during a later prompt.
    // Register starts before translation, including tools whose pending card is hidden.
    let cardId: string | undefined;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        cardId = JSON.stringify([state.promptBase, update.sessionUpdate,
          update.messageId ?? null, update.messageId == null ? state.seg : null]);
        break;
      case 'tool_call':
      case 'tool_call_update': {
        const origin = update.sessionUpdate === 'tool_call_update'
          ? state.toolOrigins.get(update.toolCallId) ?? state.promptBase
          : state.promptBase;
        state.toolOrigins.set(update.toolCallId, origin);
        cardId = JSON.stringify([origin, 'tool_call', update.toolCallId]);
        break;
      }
    }

    const toolPlan = (carriedUpdate.sessionUpdate === 'tool_call' || carriedUpdate.sessionUpdate === 'tool_call_update')
      ? options.projectToolPlan?.(carriedUpdate.title, 'rawInput' in update ? update.rawInput : undefined)
      : undefined;
    const translated = options.translatePresentation?.(carriedUpdate)
      ?? state.accumulatePlan(carriedUpdate, toolPlan) ?? translateSessionUpdate(carriedUpdate, state.cwd);
    const streamUpdate = state.loggedStreams &&
      (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') ? update : undefined;
    const trace = streamUpdate ? { sessionId, runId: state.promptBase } : undefined;
    const record = (outcome: string, msgId?: string, streamType?: string, length?: number) => {
      if (!streamUpdate || !state.loggedStreams) return;
      const key = JSON.stringify([outcome, streamUpdate.sessionUpdate, streamUpdate.messageId, msgId]);
      if (state.loggedStreams.has(key)) return;
      state.loggedStreams.add(key);
      serverLog('info', AGENT_STREAM_LOG_TAG, 'acp', {
        ...trace, outcome, updateType: streamUpdate.sessionUpdate, providerMsgId: streamUpdate.messageId,
        contentType: streamUpdate.content.type, msgId, streamType, length,
      });
    };
    if (!translated.length) record('untranslated');
    for (let wire of translated) {
      if (cardId !== undefined && (wire.type === 'message' || wire.type === 'stream')) {
        wire = { ...wire, msgId: cardId };
      }
      if (wire.type === 'message') {
        if (wire.msgType === 'fold_code' && wire.execution?.state === ES.UNKNOWN) {
          serverLog('warn', 'acp', 'Unknown execution outcome', { sessionId, msgId: wire.msgId });
        }
        // Tool/other card after streamed text = message boundary → next text
        // is a new segment. Consecutive tools do not over-bump.
        if (state.streamedSinceTool) {
          state.seg++;
          state.streamedSinceTool = false;
        }
      } else if (wire.type === 'stream') {
        if (wire.streamType === 'thinking' && !state.thoughtStarted.has(wire.msgId)) {
          const content = wire.content.trimStart();
          if (!content) {
            record('leading-whitespace', wire.msgId, wire.streamType, wire.content.length);
            continue;
          }
          wire = { ...wire, content };
          state.thoughtStarted.add(wire.msgId);
        }
        record(state.send ? 'translated' : 'no-output-sink', wire.msgId, wire.streamType, wire.content.length);
        if (trace) wire = { ...wire, streamDiagnostic: trace };
        state.streamedSinceTool = true;
      }
      if (state.send) state.send(wire);
      else {
        // Session setup normally emits metadata-only updates. A renderable update
        // before the first prompt has no provider output callback to reach main;
        // surface that protocol anomaly instead of silently losing content.
        serverLog('error', 'acp', `session update produced ${wire.type} before output sink was bound (session=${sessionId})`);
      }
    }
  }

  return {
    onSessionUpdate(n) {
      if (n.update.sessionUpdate === 'available_commands_update') {
        commandsBySession.set(n.sessionId, n.update.availableCommands);
      } else if (n.update.sessionUpdate === 'current_mode_update') {
        if (hydratingSessions.has(n.sessionId)) {
          hydrationStateBySession.set(n.sessionId, {
            ...hydrationStateBySession.get(n.sessionId),
            currentModeId: n.update.currentModeId,
          });
        }
        options.onStateChange?.(n.sessionId, {
          kind: ACP_SESSION_STATE_CHANGES.MODE,
          currentModeId: n.update.currentModeId,
        });
      } else if (n.update.sessionUpdate === 'config_option_update') {
        if (hydratingSessions.has(n.sessionId)) {
          hydrationStateBySession.set(n.sessionId, {
            ...hydrationStateBySession.get(n.sessionId),
            configOptions: n.update.configOptions,
          });
        }
        options.onStateChange?.(n.sessionId, {
          kind: ACP_SESSION_STATE_CHANGES.CONFIG_OPTIONS,
          configOptions: n.update.configOptions,
        });
      }
      if (hydratingSessions.has(n.sessionId)) {
        routeState(n.sessionId).accumulatePlan(n.update);
        return;
      }
      routeUpdate(n.sessionId, n.update);
    },

    getAvailableCommands(sessionId) {
      return commandsBySession.get(sessionId);
    },

    async startNew(agent, opts) {
      const res = await agent.request(methods.agent.session.new, {
        cwd: opts.cwd,
        mcpServers: opts.mcpServers ?? [],
        ...(opts.additionalDirectories?.length ? { additionalDirectories: opts.additionalDirectories } : {}),
      });
      routeState(res.sessionId).cwd = opts.cwd;
      return { sessionId: res.sessionId, newSessionResponse: res };
    },

    async load(agent, sessionId, opts) {
      routeState(sessionId).cwd = opts.cwd;
      hydratingSessions.add(sessionId);
      hydrationStateBySession.delete(sessionId);
      try {
        const response = await agent.request(methods.agent.session.load, {
          sessionId,
          cwd: opts.cwd,
          mcpServers: opts.mcpServers ?? [],
          ...(opts.additionalDirectories?.length ? { additionalDirectories: opts.additionalDirectories } : {}),
        });
        const hydrated = hydrationStateBySession.get(sessionId);
        const modes = response.modes && hydrated?.currentModeId
          ? { ...response.modes, currentModeId: hydrated.currentModeId }
          : response.modes;
        const configOptions = hydrated?.configOptions ?? response.configOptions;
        return {
          sessionId,
          loadSessionResponse: {
            ...response,
            ...(modes ? { modes } : {}),
            ...(configOptions ? { configOptions } : {}),
          },
        };
      } catch (error) {
        routeBySession.delete(sessionId);
        commandsBySession.delete(sessionId);
        throw error;
      } finally {
        hydratingSessions.delete(sessionId);
        hydrationStateBySession.delete(sessionId);
      }
    },

    async resume(agent, sessionId, opts) {
      const response = await agent.request(methods.agent.session.resume, {
        sessionId,
        cwd: opts.cwd,
        mcpServers: opts.mcpServers ?? [],
        ...(opts.additionalDirectories?.length ? { additionalDirectories: opts.additionalDirectories } : {}),
      });
      routeState(sessionId).cwd = opts.cwd;
      return { sessionId, resumeSessionResponse: response };
    },

    async drivePromptTurn(agent, session, prompt, send, images, attachments, beforePrompt) {
      // Text block + any attached images (legacy data URLs or uploaded paths →
      // ACP image ContentBlocks).
      const uploadedImages = (await readUploadedImageAttachments(attachments)).map(({ mimeType, data }) => ({
        type: 'image' as const,
        data,
        mimeType,
      }));
      const content = [{ type: 'text' as const, text: prompt }, ...imageContentBlocks(images), ...uploadedImages];
      // `seg` splits messageId-less text at tool boundaries. ACP's explicit
      // messageId lets identified streams continue across these boundaries.
      // When the agent omits it, mirror Zed's reference client: text
      // arriving AFTER a tool card is a NEW assistant message. Without this, a
      // turn's opening remark and its post-tool closing summary collapse onto one
      // `turnBase:text` card anchored at the FIRST chunk's position — so the
      // closing text is merged up top, above the tool cards, and the turn appears
      // to end with no reply. Bumping `seg` when a tool card follows streamed text
      // gives the later text a fresh msgId → its own card at the right position.
      const state = routeState(session.sessionId);
      state.send = send;
      // A fresh agent-server can resume a session whose history already contains
      // ids minted by an older process. A process-local sequence would restart
      // and collide, so each prompt gets an opaque namespace. Content roles
      // and tool invocations occupy separate identities within that namespace.
      state.promptBase = `${session.sessionId}#${randomUUID()}`;
      state.seg = 0;
      state.streamedSinceTool = false;
      state.thoughtStarted.clear();
      state.loggedStreams?.clear();
      try {
        const fileLinks = await uploadedFileLinks(state.cwd, attachments);
        beforePrompt?.();
        const res = await agent.request(methods.agent.session.prompt, {
          sessionId: session.sessionId,
          prompt: [...content, ...fileLinks],
        }) as { stopReason: StopReason };
        return res.stopReason;
      } catch (err) {
        send({ type: 'error', error: `ACP prompt failed: ${(err as Error)?.message ?? String(err)}` });
        return 'refusal';
      }
    },

    async setMode(agent, session, modeId) {
      await agent.request(methods.agent.session.setMode, { sessionId: session.sessionId, modeId });
    },

    async setConfigOption(agent, session, configId, value) {
      const response = await agent.request(methods.agent.session.setConfigOption, {
        sessionId: session.sessionId,
        configId,
        value,
      });
      options.onStateChange?.(session.sessionId, {
        kind: ACP_SESSION_STATE_CHANGES.CONFIG_OPTIONS,
        configOptions: response.configOptions,
      });
    },

    forget(sessionId) {
      routeBySession.delete(sessionId);
      commandsBySession.delete(sessionId);
      hydratingSessions.delete(sessionId);
      hydrationStateBySession.delete(sessionId);
    },
  };
}
