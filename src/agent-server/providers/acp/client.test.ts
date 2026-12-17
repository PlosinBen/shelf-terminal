import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SHELF_UPLOAD_DIR_REL } from '@shared/shelf-paths';
import type { PromptRequest, SessionConfigOption, SessionUpdate } from '@agentclientprotocol/sdk/unstable';
import { createMockAcpAgent } from './mock-agent';
import { openAcpConnection } from './connection';
import { createSessionDriver } from './client';
import type { OutgoingMessage } from '../types';

// Exercises the toolkit runtime path end-to-end (connection + driver + turn)
// against the in-process mock agent — no stdio, no binary, no credentials.
describe('acp session driver (connection + new/resume + turn)', () => {
  it('assigns one identity per logical card when an ACP step ID is reused', async () => {
    const messageId = 'step-60';
    const updates: SessionUpdate[] = [
      { sessionUpdate: 'agent_thought_chunk', messageId, content: { type: 'text', text: 'Inspecting' } },
      { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: 'Complete ' } },
      { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: 'answer.' } },
      { sessionUpdate: 'tool_call', toolCallId: messageId, title: 'Read fixture', kind: 'read', status: 'in_progress' },
      { sessionUpdate: 'tool_call_update', toolCallId: messageId, status: 'completed', rawOutput: 'fixture output' },
    ];
    const drive = async (mode: 'new' | 'resume') => {
      const driver = createSessionDriver();
      const conn = openAcpConnection(createMockAcpAgent({ updatesOnPrompt: updates }), { onSessionUpdate: driver.onSessionUpdate });
      const opts = { cwd: '/tmp' };
      const wire: OutgoingMessage[] = [];
      try {
        const session = mode === 'new' ? await driver.startNew(conn.agent, opts) : await driver.resume(conn.agent, 'mock-session', opts);
        await driver.drivePromptTurn(conn.agent, session, 'first', message => wire.push(message));
        await driver.drivePromptTurn(conn.agent, session, 'second', message => wire.push(message));
      } finally {
        conn.close();
      }
      return wire;
    };
    const historical = await drive('new');
    const resumed = await drive('resume');
    const allIds = new Set<string>();
    for (const wire of [historical, resumed]) {
      expect(wire).toHaveLength(10);
      for (const offset of [0, 5]) {
        const [thought, reply, tail, start, finish] = wire.slice(offset, offset + 5);
        expect(thought).toMatchObject({ type: 'stream', streamType: 'thinking', content: 'Inspecting' });
        expect(reply).toMatchObject({ type: 'stream', streamType: 'text', content: 'Complete ' });
        expect(tail).toMatchObject({ ...reply, content: 'answer.' });
        expect(start).toMatchObject({ type: 'message', msgType: 'fold_code', subtitle: 'Read fixture' });
        expect(finish).toMatchObject({ ...start, body: { content: 'fixture output' } });
        for (const card of [thought, reply, start]) {
          if (!('msgId' in card)) throw new Error('Expected a card identity');
          expect(allIds.has(card.msgId)).toBe(false);
          allIds.add(card.msgId);
        }
      }
    }
  });

  it('retains hydrated plan IDs without replaying the timeline', async () => {
    const mock = createMockAcpAgent({ updatesOnLoadSession: [
      { sessionUpdate: 'plan_update', plan: { type: 'markdown', planId: 'a', content: 'Loaded A' } },
      { sessionUpdate: 'plan_update', plan: { type: 'markdown', planId: 'b', content: 'Loaded B' } },
    ], updatesOnPrompt: [{ sessionUpdate: 'plan_removed', planId: 'a' }] });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { name: 'test', onSessionUpdate: driver.onSessionUpdate });
    try {
      const session = await driver.load(conn.agent, 'mock-session', { cwd: '/tmp' });
      const wire: OutgoingMessage[] = [];
      await driver.drivePromptTurn(conn.agent, session, 'next', m => wire.push(m));
      expect(wire).toEqual([{ type: 'plan', content: 'Loaded B' }]);
    } finally { conn.close(); }
  });
  it('replaces plans by ID across turns, isolates sessions, and forgets removed session state', async () => {
    const mock = createMockAcpAgent({ updatesOnPrompt: [] });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { name: 'test', onSessionUpdate: driver.onSessionUpdate });
    const wire: OutgoingMessage[] = [];
    const other: OutgoingMessage[] = [];
    const update = (sessionId: string, value: SessionUpdate) => driver.onSessionUpdate({ sessionId, update: value });
    const plan = (planId: string, content: string): SessionUpdate => ({ sessionUpdate: 'plan_update', plan: { type: 'markdown', planId, content } });
    try {
      const session = await driver.startNew(conn.agent, { cwd: '/tmp' });
      await driver.drivePromptTurn(conn.agent, session, 'first', m => wire.push(m));
      update(session.sessionId, plan('a', 'Inspect'));
      update(session.sessionId, plan('b', 'Verify'));
      await driver.drivePromptTurn(conn.agent, session, 'next', m => wire.push(m));
      update(session.sessionId, plan('a', 'Inspected'));
      expect(wire.at(-1)).toEqual({ type: 'plan', content: 'Inspected\n\nVerify' });
      await driver.drivePromptTurn(conn.agent, { sessionId: 'other' }, 'other', m => other.push(m));
      update('other', plan('a', 'Isolated'));
      update(session.sessionId, { sessionUpdate: 'plan_removed', planId: 'a' });
      expect(wire.at(-1)).toEqual({ type: 'plan', content: 'Verify' });
      update(session.sessionId, { sessionUpdate: 'plan_removed', planId: 'missing' });
      expect(wire.at(-1)).toEqual({ type: 'plan', content: 'Verify' });
      update(session.sessionId, { sessionUpdate: 'plan_removed', planId: 'b' });
      expect(wire.at(-1)).toEqual({ type: 'plan', content: '' });
      expect(other.at(-1)).toEqual({ type: 'plan', content: 'Isolated' });
      driver.forget('other');
      await driver.drivePromptTurn(conn.agent, { sessionId: 'other' }, 'fresh', m => other.push(m));
      update('other', plan('b', 'Fresh'));
      expect(other.at(-1)).toEqual({ type: 'plan', content: 'Fresh' });
    } finally { conn.close(); }
  });
  it('routes tool snapshots through the legacy plan slot without replaying carried input', async () => {
    const mock = createMockAcpAgent({ updatesOnPrompt: [
      { sessionUpdate: 'tool_call', title: 'Plan tool', toolCallId: 'plan', status: 'pending' },
      { sessionUpdate: 'tool_call_update', toolCallId: 'plan', rawInput: 'Tool plan' },
      { sessionUpdate: 'plan_update', plan: { type: 'markdown', planId: 'draft', content: 'Draft' } },
      { sessionUpdate: 'plan', entries: [{ content: 'Native plan', status: 'completed', priority: 'high' }] },
      { sessionUpdate: 'tool_call_update', toolCallId: 'plan', status: 'completed' },
      { sessionUpdate: 'plan_removed', planId: 'draft' },
      { sessionUpdate: 'tool_call', title: 'Plan tool', toolCallId: 'clear', rawInput: '' },
    ] });
    const driver = createSessionDriver({
      projectToolPlan: (title, input) => title === 'Plan tool'
        ? (typeof input === 'string' ? input : null)
        : undefined,
    });
    const conn = openAcpConnection(mock, { name: 'test', onSessionUpdate: driver.onSessionUpdate });
    const wire: OutgoingMessage[] = [];
    try {
      const session = await driver.startNew(conn.agent, { cwd: '/tmp' });
      await driver.drivePromptTurn(conn.agent, session, 'plan', m => wire.push(m));
      expect(wire).toEqual([
        { type: 'plan', content: 'Tool plan' },
        { type: 'plan', content: 'Tool plan\n\nDraft' },
        { type: 'plan', content: '- [x] Native plan\n\nDraft' },
        { type: 'plan', content: '- [x] Native plan' },
        { type: 'plan', content: '' },
      ]);
    } finally { conn.close(); }
  });
  it.each(['new', 'load', 'resume'] as const)('uses the %s session execution cwd for file display', async (mode) => {
    const mock = createMockAcpAgent({ updatesOnPrompt: [
      { sessionUpdate: 'tool_call', toolCallId: 'read-file', title: 'View', kind: 'read', locations: [{ path: '/remote/project/a.txt' }] },
      { sessionUpdate: 'tool_call_update', toolCallId: 'read-file', status: 'completed', rawOutput: { content: 'text' } },
    ] });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { name: 'test', onSessionUpdate: driver.onSessionUpdate });
    try {
      const opts = { cwd: '/remote/project' };
      const session = mode === 'new' ? await driver.startNew(conn.agent, opts)
        : await driver[mode](conn.agent, 'mock-session', opts);
      const wire: OutgoingMessage[] = [];
      await driver.drivePromptTurn(conn.agent, session, 'read', m => wire.push(m));
      expect(wire.at(-1)).toMatchObject({ label: 'Read file', subtitle: 'a.txt', body: { content: 'text' } });
    } finally { conn.close(); }
  });
  it('drives a prompt: forwards stream deltas and a tool card without manufacturing a full reply', async () => {
    const updates: SessionUpdate[] = [
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hel' }, messageId: 'm1' },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lo' }, messageId: 'm1' },
      { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read', kind: 'read', status: 'completed' },
    ];
    let promptSeen: unknown;
    const mock = createMockAcpAgent({ updatesOnPrompt: updates, onPrompt: (p) => { promptSeen = p; } });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { name: 'test', onSessionUpdate: driver.onSessionUpdate });

    const wire: OutgoingMessage[] = [];
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/proj' });
    const stopReason = await driver.drivePromptTurn(conn.agent, session, 'hi', (m) => wire.push(m));
    conn.close();

    expect(stopReason).toBe('end_turn');
    expect((promptSeen as { prompt?: unknown }).prompt).toBeTruthy();
    const [first, second] = wire;
    expect(second).toEqual({ ...first, content: 'lo' });
    expect(wire).toEqual([
      { type: 'stream', msgId: expect.any(String), streamType: 'text', content: 'Hel' },
      { type: 'stream', msgId: expect.any(String), streamType: 'text', content: 'lo' },
      { type: 'message', msgId: expect.any(String), msgType: 'fold_code', label: 'Read', subtitle: 'Read', details: '', body: { content: '' } },
    ]);
  });

  it('promotes a task_complete-only turn to a markdown reply even when completion settles after the prompt response', async () => {
    const driver = createSessionDriver();
    const lateSummary: SessionUpdate = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'task-complete-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'final summary' } }],
    };
    const mock = createMockAcpAgent({
      updatesOnPrompt: [{
        sessionUpdate: 'tool_call',
        toolCallId: 'task-complete-1',
        title: 'task_complete',
        kind: 'other',
        status: 'in_progress',
      }],
      onPrompt: () => {
        // The ACP SDK processes notifications independently from the matching
        // prompt response. Reproduce the production race beyond the old one-tick
        // barrier: the response resolves, then the result-bearing partial update
        // reaches our callback two event-loop turns later.
        setImmediate(() => setImmediate(() => driver.onSessionUpdate({
          sessionId: 'mock-session', update: lateSummary,
        })));
      },
    });
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/proj' });
    const wire: OutgoingMessage[] = [];

    try {
      await driver.drivePromptTurn(conn.agent, session, 'hi', (m) => wire.push(m));
      // Prompt settlement controls idle/queue release; content delivery remains
      // live. The terminal callback intentionally has not run yet.
      expect(wire).not.toContainEqual(expect.objectContaining({ type: 'message' }));
      await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
      expect(wire).toContainEqual({
        type: 'message',
        msgId: expect.any(String),
        msgType: 'reply',
        content: 'final summary',
      });
    } finally {
      conn.close();
    }
  });

  it('renders task_complete as a normal reply when the same turn already emitted assistant text', async () => {
    const updates: SessionUpdate[] = [
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } },
      { sessionUpdate: 'tool_call', toolCallId: 'task-complete-2', title: 'task_complete', kind: 'other', status: 'in_progress' },
      {
        sessionUpdate: 'tool_call_update', toolCallId: 'task-complete-2', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'completion summary' } }],
      },
    ] as SessionUpdate[];
    const mock = createMockAcpAgent({ updatesOnPrompt: updates });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/p' });
    const wire: OutgoingMessage[] = [];

    await driver.drivePromptTurn(conn.agent, session, 'go', (m) => wire.push(m));
    conn.close();

    expect(wire).toContainEqual(expect.objectContaining({ type: 'stream', streamType: 'text', content: 'answer' }));
    expect(wire).toContainEqual({
      type: 'message', msgId: expect.any(String), msgType: 'reply', content: 'completion summary',
    });
  });

  it('attributes a late task_complete to the turn where its tool call started', async () => {
    const mock = createMockAcpAgent();
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/p' });
    const firstWire: OutgoingMessage[] = [];
    await driver.drivePromptTurn(conn.agent, session, 'first', (m) => firstWire.push(m));
    driver.onSessionUpdate({
      sessionId: session.sessionId,
      update: {
        sessionUpdate: 'tool_call', toolCallId: 'late-task-complete', title: 'task_complete',
        kind: 'other', status: 'in_progress', rawOutput: 'partial first summary',
      },
    });

    const secondWire: OutgoingMessage[] = [];
    await driver.drivePromptTurn(conn.agent, session, 'second', (m) => secondWire.push(m));
    driver.onSessionUpdate({
      sessionId: session.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'second answer' } } as SessionUpdate,
    });
    driver.onSessionUpdate({
      sessionId: session.sessionId,
      update: {
        sessionUpdate: 'tool_call_update', toolCallId: 'late-task-complete', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'first summary' } }],
      },
    });
    conn.close();

    const original = firstWire.find(message => message.type === 'message');
    expect(original).toMatchObject({ msgType: 'reply', content: 'partial first summary' });
    expect(secondWire).toContainEqual({ ...original, content: 'first summary' });
  });

  it('namespaces messageId-less replies per prompt so they do not collide (copilot --acp case)', async () => {
    // copilot --acp omits `messageId` on agent_message_chunk → translate falls back
    // to the DEFAULT_AGENT_MSG_ID constant. Without per-prompt namespacing, every
    // prompt's reply reuses that id and the renderer upserts them onto one entry.
    const mock = createMockAcpAgent({
      updatesOnPrompt: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } as SessionUpdate],
    });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/p' });

    const w1: OutgoingMessage[] = [];
    await driver.drivePromptTurn(conn.agent, session, 'a', (m) => w1.push(m));
    const w2: OutgoingMessage[] = [];
    await driver.drivePromptTurn(conn.agent, session, 'b', (m) => w2.push(m));
    conn.close();

    const stream = (w: OutgoingMessage[]) => w.find((m) => m.type === 'stream') as Extract<OutgoingMessage, { type: 'stream' }>;
    expect(stream(w1).content).toBe('hi');
    expect(stream(w2).content).toBe('hi');
    // Distinct per prompt → renderer keeps them as separate bubbles.
    expect(stream(w1).msgId).not.toBe(stream(w2).msgId);
  });

  it('keeps messageId-less reply ids unique after a fresh driver resumes the same session', async () => {
    const driveResumedPrompt = async (): Promise<string> => {
      const mock = createMockAcpAgent({
        updatesOnPrompt: [{
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'resumed reply' },
        } as SessionUpdate],
      });
      const driver = createSessionDriver();
      const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
      const session = await driver.resume(conn.agent, 'mock-session', { cwd: '/tmp/p' });
      const wire: OutgoingMessage[] = [];

      try {
        await driver.drivePromptTurn(conn.agent, session, 'continue', (message) => wire.push(message));
      } finally {
        conn.close();
      }

      const stream = wire.find((message): message is Extract<OutgoingMessage, { type: 'stream' }> =>
        message.type === 'stream' && message.streamType === 'text');
      expect(stream?.content).toBe('resumed reply');
      return stream!.msgId;
    };

    // Each driver represents a fresh agent-server process. A process-local
    // sequence restarts at one and reuses an id already present in history.
    const historicalId = await driveResumedPrompt();
    const currentId = await driveResumedPrompt();

    expect(currentId).not.toBe(historicalId);
  });

  it('strips only a thought message prefix, preserving a later paragraph chunk (codex)', async () => {
    const updates: SessionUpdate[] = [
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '\n  \n' }, messageId: 'thought-1' },
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '**Inspecting the runtime**' }, messageId: 'thought-1' },
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '\n\n**Verifying the result**' }, messageId: 'thought-1' },
    ];
    const mock = createMockAcpAgent({ updatesOnPrompt: updates });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/p' });
    const wire: OutgoingMessage[] = [];
    await driver.drivePromptTurn(conn.agent, session, 'go', (m) => wire.push(m));
    conn.close();

    expect(wire.filter((m) => m.type === 'stream')).toEqual([
      { type: 'stream', msgId: expect.any(String), streamType: 'thinking', content: '**Inspecting the runtime**' },
      { type: 'stream', msgId: expect.any(String), streamType: 'thinking', content: '\n\n**Verifying the result**' },
    ]);
  });

  it('splits messageId-less text at TOOL boundaries → separate reply cards (copilot interleaving)', async () => {
    // text → tool → text with no messageId: mirrors Zed (text after a tool is a
    // NEW message). Without segmenting, both texts collapse onto one early card.
    const updates: SessionUpdate[] = [
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before' } } as SessionUpdate,
      { sessionUpdate: 'tool_call', toolCallId: 'x1', title: 'Do', kind: 'execute', status: 'completed' },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after' } } as SessionUpdate,
    ];
    const mock = createMockAcpAgent({ updatesOnPrompt: updates });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/p' });
    const wire: OutgoingMessage[] = [];
    await driver.drivePromptTurn(conn.agent, session, 'go', (m) => wire.push(m));
    conn.close();

    const textStreams = wire.filter((m): m is Extract<OutgoingMessage, { type: 'stream' }> =>
      m.type === 'stream' && m.streamType === 'text');
    expect(textStreams.map((m) => m.content)).toEqual(['before', 'after']);
    // Distinct ids → two cards at their own positions (closing text not merged up top).
    expect(textStreams[0].msgId).not.toBe(textStreams[1].msgId);
  });

  it('forwards attached images as ACP image content blocks (drops non-data-urls)', async () => {
    let promptParams: { prompt?: unknown } | undefined;
    const mock = createMockAcpAgent({ onPrompt: (p) => { promptParams = p as typeof promptParams; } });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/p' });
    await driver.drivePromptTurn(conn.agent, session, 'look at this', () => {}, [
      'data:image/png;base64,QUJD',
      'not-a-data-url',
    ]);
    conn.close();
    expect(promptParams?.prompt).toEqual([
      { type: 'text', text: 'look at this' },
      { type: 'image', data: 'QUJD', mimeType: 'image/png' },
    ]);
  });

  it('references uploaded files by target-host URI alongside text and images', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-acp-attachment-'));
    const uploadDir = path.join(cwd, SHELF_UPLOAD_DIR_REL);
    const filename = path.join(uploadDir, 'report #1%.txt');
    const prompts: unknown[] = [];
    const mock = createMockAcpAgent({ onPrompt: params => { prompts.push((params as PromptRequest).prompt); } });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    try {
      await fs.mkdir(uploadDir, { recursive: true });
      await fs.writeFile(filename, 'fixture');
      const session = await driver.startNew(conn.agent, { cwd });
      const attachment = { kind: 'file' as const, path: filename, displayPath: 'display only', name: 'report #1%.txt', mimeType: 'text/plain', size: 7 };
      await driver.drivePromptTurn(conn.agent, session, 'inspect', () => {}, ['data:image/png;base64,QUJD'], [attachment]);
      await driver.drivePromptTurn(conn.agent, session, '', () => {}, undefined, [attachment]);
      const link = { type: 'resource_link', uri: pathToFileURL(await fs.realpath(filename)).href,
        name: attachment.name, mimeType: 'text/plain', size: 7 };
      expect(prompts).toEqual([
        [{ type: 'text', text: 'inspect' }, { type: 'image', mimeType: 'image/png', data: 'QUJD' }, link],
        [{ type: 'text', text: '' }, link],
      ]);
    } finally {
      conn.close();
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it('rejects file attachments outside the project uploads, including symlink targets', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-acp-attachment-'));
    const uploadDir = path.join(cwd, SHELF_UPLOAD_DIR_REL);
    const outside = path.join(cwd, 'private.txt');
    const linked = path.join(uploadDir, 'linked.txt');
    const prompts: unknown[] = [];
    const driver = createSessionDriver();
    const conn = openAcpConnection(createMockAcpAgent({ onPrompt: params => { prompts.push((params as PromptRequest).prompt); } }),
      { onSessionUpdate: driver.onSessionUpdate });
    try {
      await fs.mkdir(uploadDir, { recursive: true });
      await fs.writeFile(outside, 'private data');
      await fs.symlink(outside, linked, 'file');
      const session = await driver.startNew(conn.agent, { cwd });
      for (const filename of [outside, linked, path.join(uploadDir, 'missing.txt'), 'relative.txt']) {
        const wire: OutgoingMessage[] = [];
        await expect(driver.drivePromptTurn(conn.agent, session, 'inspect', message => wire.push(message), undefined, [
          { kind: 'file', path: filename, displayPath: 'display only', name: 'attachment.txt' },
        ])).resolves.toBe('refusal');
        expect(wire).toContainEqual({ type: 'error', error: expect.stringContaining('attachment.txt') });
      }
      expect(prompts).toEqual([]);
    } finally {
      conn.close();
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it('captures available_commands_update per session', () => {
    const driver = createSessionDriver();
    expect(driver.getAvailableCommands('s1')).toBeUndefined();
    driver.onSessionUpdate({
      sessionId: 's1',
      update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'x' }] },
    } as Parameters<typeof driver.onSessionUpdate>[0]);
    expect(driver.getAvailableCommands('s1')).toEqual([{ name: 'compact', description: 'x' }]);
    driver.forget('s1');
    expect(driver.getAvailableCommands('s1')).toBeUndefined();
  });

  it('clears carried tool metadata when a session is forgotten', async () => {
    const driver = createSessionDriver();
    const mock = createMockAcpAgent();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const first = await driver.startNew(conn.agent, { cwd: '/tmp/p' });
    await driver.drivePromptTurn(conn.agent, first, 'first', () => {});
    driver.onSessionUpdate({
      sessionId: first.sessionId,
      update: {
        sessionUpdate: 'tool_call', toolCallId: 'reused', title: 'task_complete',
        kind: 'other', status: 'in_progress',
      },
    });

    driver.forget(first.sessionId);
    const resumed = await driver.resume(conn.agent, first.sessionId, { cwd: '/tmp/p' });
    const wire: OutgoingMessage[] = [];
    await driver.drivePromptTurn(conn.agent, resumed, 'second', (m) => wire.push(m));
    driver.onSessionUpdate({
      sessionId: resumed.sessionId,
      update: {
        sessionUpdate: 'tool_call_update', toolCallId: 'reused', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'not a summary without its title' } }],
      },
    });
    conn.close();

    expect(wire).not.toContainEqual(expect.objectContaining({ msgType: 'reply' }));
    expect(wire).toContainEqual({
      type: 'message', msgId: expect.any(String), msgType: 'fold_code', label: 'Tool',
      body: { content: 'not a summary without its title' },
    });
  });

  it('sends session/set_mode and session/set_config_option', async () => {
    let modeParams: { modeId?: string } | undefined;
    let configParams: { configId?: string; value?: string } | undefined;
    const mock = createMockAcpAgent({
      onSetMode: (p) => { modeParams = p as typeof modeParams; },
      onSetConfigOption: (p) => { configParams = p as typeof configParams; },
    });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/p' });

    await driver.setMode(conn.agent, session, 'mode-x');
    await driver.setConfigOption(conn.agent, session, 'model', 'gpt-5.4');
    conn.close();

    expect(modeParams).toMatchObject({ sessionId: 'mock-session', modeId: 'mode-x' });
    expect(configParams).toMatchObject({ sessionId: 'mock-session', configId: 'model', value: 'gpt-5.4' });
  });

  it('publishes authoritative mode and config replacement snapshots from ACP', async () => {
    const initialConfig: SessionConfigOption[] = [{
      type: 'select',
      id: 'allow_all',
      name: 'Allow all',
      category: 'permissions',
      currentValue: 'on',
      options: [
        { value: 'off', name: 'Off' },
        { value: 'on', name: 'On' },
      ],
    }];
    const changes: unknown[] = [];
    const driver = createSessionDriver({ onStateChange: (sessionId, change) => changes.push({ sessionId, change }) });
    const mock = createMockAcpAgent({ configOptions: initialConfig });
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, { cwd: '/tmp/p' });

    await driver.setConfigOption(conn.agent, session, 'allow_all', 'on');
    driver.onSessionUpdate({
      sessionId: session.sessionId,
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'autopilot' },
    });
    const replacementConfig: SessionConfigOption[] = initialConfig.map((option) => (
      option.type === 'select' ? { ...option, currentValue: 'off' } : option
    ));
    driver.onSessionUpdate({
      sessionId: session.sessionId,
      update: { sessionUpdate: 'config_option_update', configOptions: replacementConfig },
    });
    conn.close();

    expect(changes).toEqual([
      {
        sessionId: 'mock-session',
        change: { kind: 'config_options', configOptions: initialConfig },
      },
      {
        sessionId: 'mock-session',
        change: { kind: 'mode', currentModeId: 'autopilot' },
      },
      {
        sessionId: 'mock-session',
        change: { kind: 'config_options', configOptions: replacementConfig },
      },
    ]);
  });

  it('passes additionalDirectories + mcpServers to session/new', async () => {
    let newParams: { additionalDirectories?: string[]; mcpServers?: unknown } | undefined;
    const mock = createMockAcpAgent({ onNewSession: (p) => { newParams = p as typeof newParams; } });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.startNew(conn.agent, {
      cwd: '/tmp/p',
      additionalDirectories: ['/tmp/p/codex'],
      mcpServers: [{ name: 'fs', command: 'x', args: [], env: [] }],
    });
    expect(session.sessionId).toBe('mock-session');
    expect(newParams?.additionalDirectories).toEqual(['/tmp/p/codex']);
    expect(newParams?.mcpServers).toEqual([{ name: 'fs', command: 'x', args: [], env: [] }]);
    conn.close();
  });

  it('resumes an existing session and drives a turn on it', async () => {
    const mock = createMockAcpAgent({
      updatesOnPrompt: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'resumed' }, messageId: 'r1' }],
    });
    const driver = createSessionDriver();
    const conn = openAcpConnection(mock, { onSessionUpdate: driver.onSessionUpdate });
    const session = await driver.resume(conn.agent, 'mock-session', { cwd: '/tmp/p' });
    expect(session.sessionId).toBe('mock-session');
    expect(session.newSessionResponse).toBeUndefined();

    const wire: OutgoingMessage[] = [];
    const stop = await driver.drivePromptTurn(conn.agent, session, 'again', (m) => wire.push(m));
    conn.close();
    expect(stop).toBe('end_turn');
    expect(wire).toContainEqual({ type: 'stream', msgId: expect.any(String), streamType: 'text', content: 'resumed' });
  });
});
