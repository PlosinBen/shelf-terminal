import { CONSULTANT_ROLE } from '@shared/agent-consultation';
import { createShelfMcpAuthentication } from './shelf-mcp-auth';
import { createShelfSdkServer } from './providers/claude/shelf-tools';
import { WORKTREE_MERGE as M } from '@shared/worktree-merge';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { ANTIGRAVITY_PROVIDER, CODEX_PROVIDER, FAKE_PROVIDER, visibleAgentProviderEntries } from '../shared/agent-providers';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startShelfMcpServer, type ShelfMcpHandle } from './shelf-mcp';
import { createShelfMcpAuthority } from '../main/agent/shelf-mcp-authority';

const { callMainMock, sdkQueryMock } = vi.hoisted(() => ({ callMainMock: vi.fn(), sdkQueryMock: vi.fn() }));
vi.mock('./app-tool-client', () => ({ callMain: callMainMock }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: sdkQueryMock,
}));
import { createClaudeBackend } from './providers/claude';

// Independent expectations: changing a shared definition must not silently change
// both adapters and make parity alone pass.
const cases = [
  { name: 'list_notes', op: 'notes.list', args: { category: ['note', 'feedback'], isDone: false, textContains: '中文 *.md --space-3' } },
  { name: 'get_note', op: 'notes.get', args: { id: '0123abcd', startLine: 2, endLine: 3 } },
  { name: 'create_note', op: 'notes.create', args: { title: 'Note', body: 'Draft' } },
  { name: 'update_note', op: 'notes.update', args: { id: '0123abcd', expectedRevision: 2, body: { kind: 'append', text: '\nNext' } } },
  { name: 'shelf_move_note_to_trash', op: 'notes.move_to_trash', args: { id: '0123abcd', expectedRevision: 1 } },
  { name: 'shelf_restore_note', op: 'notes.restore_from_trash', args: { id: '0123abcd', expectedRevision: 2 } },
  { name: 'shelf_list_consultants', op: 'consultation.list', args: {} },
  { name: 'shelf_consult_agent', op: 'consultation.consult', args: { provider: CODEX_PROVIDER, prompt: 'review', model: 'model', effort: 'low', consultationId: undefined } },
  { name: 'shelf_get_consultation', op: 'consultation.get', args: { consultationId: 'consult-1' } },
  { name: 'shelf_stop_consultation', op: 'consultation.stop', args: { consultationId: 'consult-1' } },
  { name: 'post_board_message', op: 'board.post', args: { category: 'feedback', title: 'Improve flow', body: 'Suggestion', scope: 'app' } },
  { name: 'list_board_messages', op: 'board.list', args: { scope: 'project', category: 'feedback', limit: 5 } },
  { name: 'get_board_message', op: 'board.get', args: { id: '0123abcd' } },
  { name: 'shelf_list_autopilots', op: 'autopilot.list', args: {} },
  { name: 'shelf_list_worktree_agents', op: 'autopilot.candidates', args: { taskId: 'task' } },
  { name: 'shelf_attach_worktree', op: 'autopilot.attach', args: { taskId: 'task', projectId: 'child', agentViewId: 'worker', content: 'do A' } },
  { name: 'shelf_create_task_worktree', op: 'autopilot.create', args: { taskId: 'task', branch: 'feature/B', content: 'do B', provider: ANTIGRAVITY_PROVIDER, notes: ['b.md'] } },
  { name: 'shelf_merge_task_worktree', op: 'autopilot.merge', args: { taskId: 'task', delegationId: 'child' } },
  { name: 'shelf_close_task_worktree', op: 'autopilot.close', args: { taskId: 'task', delegationId: 'child' } },
  { name: 'shelf_select_agent', op: 'agent_delegation.select', args: {} },
  { name: 'shelf_start_delegation', op: 'agent_delegation.start', args: { projectId: 'p', agentViewId: 'view', content: 'verify A' } },
  { name: 'shelf_cancel_delegation_work', op: 'agent_delegation.cancel_work', args: { delegationId: 'delegation', workId: 'work' } },
  { name: 'shelf_send_delegation', op: 'agent_delegation.send', args: { delegationId: 'delegation', content: 'verify B', workNote: { id: '0123abcd', revision: 2 }, referenceNotes: [{ id: '4567abcd', revision: 1 }] } },
  { name: 'shelf_change_note_assignment', op: 'autopilot.change_note_assignment', args: { id: '0123abcd', revision: 3, delegationId: 'delegation', assignmentId: 'assignment', action: 'accept', expectedWorkId: 'work' } },
  { name: 'shelf_delegation_status', op: 'agent_delegation.status', args: { delegationId: 'delegation' } },
  { name: 'shelf_report_progress', op: 'agent_delegation.progress', args: { delegationId: 'delegation', content: 'checking A' } },
  { name: 'shelf_submit_result', op: 'agent_delegation.result', args: { delegationId: 'delegation', content: 'A holds', workId: 'work', workNoteRevision: 2 } },
  { name: 'shelf_list_reports', op: 'agent_delegation.reports', args: { readyOnly: true } },
  { name: 'shelf_get_report', op: 'agent_delegation.get_report', args: { reportId: 'report' } },
  { name: 'shelf_consume_report', op: 'agent_delegation.consume_report', args: { reportId: 'report' } },
  { name: 'list_app_skills', op: 'app_skill.list', args: {} },
  { name: 'get_app_skill', op: 'app_skill.get', args: { name: 'sample' }, omitted: { names: undefined } },
  { name: 'create_app_skill', op: 'app_skill.create', args: { content: 'skill' } },
  { name: 'update_app_skill', op: 'app_skill.update', args: { name: 'sample', content: 'skill' } },
  { name: 'read_app_skill_file', op: 'app_skill.read_file', args: { name: 'sample', path: 'ref.md' }, omitted: { paths: undefined } },
  { name: 'write_app_skill_file', op: 'app_skill.write_file', args: { name: 'sample', path: 'ref.md', content: 'text' } },
  { name: 'delete_app_skill_file', op: 'app_skill.delete_file', args: { name: 'sample', path: 'ref.md' } },
  { name: 'browser_fetch', op: 'web.fetch', args: { url: 'https://example.com', method: 'POST', headers: { test: 'value' }, body: 'query' } },
  { name: 'browser_download', op: 'web.download', args: { url: 'https://example.com/report.pdf' } },
  { name: 'browser_open', op: 'web.open', args: { url: 'https://example.com', reason: 'login' } },
  { name: 'propose_worktree_create', op: 'worktree.propose_create', args: { branch: 'feature', note: 'one.md', notes: ['two.md'], agent: CODEX_PROVIDER } },
  { name: M.TOOL, op: M.OP, args: { targetBranch: 'main' } },
  { name: 'propose_worktree_finish', op: 'worktree.propose_finish', args: {} },
] as const;

describe('Shelf tool contracts across Claude SDK and HTTP MCP', () => {
  let host: ShelfMcpHandle;
  let client: Client;
  let claudeClient: Client;
  let claudeServer: McpSdkServerConfigWithInstance;

  beforeAll(async () => {
    sdkQueryMock.mockImplementation(() => {
      const probe = (async function* () { yield { type: 'system', subtype: 'init', session_id: 'contract' }; })();
      return Object.assign(probe, { mcpServerStatus: async () => [], supportedCommands: async () => [] });
    });
    const backend = createClaudeBackend();
    await backend.query({ prompt: '/mcp', cwd: '/tmp' }, () => {});
    claudeServer = sdkQueryMock.mock.calls[0][0].options.mcpServers.shelf;
    claudeClient = new Client({ name: 'claude-contract-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await claudeServer.instance.connect(serverTransport);
    await claudeClient.connect(clientTransport);
    const authority = createShelfMcpAuthority();
    callMainMock.mockImplementation(async (_op, args) => ({ ok: true, data: authority.authorize('p', 'agent', args.endpointId) }));
    host = await startShelfMcpServer();
    client = new Client({ name: 'contract-test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(host.url), { requestInit: { headers: host.headers } }));
  });
  afterAll(async () => {
    await claudeClient?.close();
    await claudeServer?.instance.close();
    await client?.close();
    host?.close();
  });
  beforeEach(() => { callMainMock.mockReset(); });

  it('preserves each adapter’s advertised names, descriptions and schemas', async () => {
    const httpTools = (await client.listTools()).tools;
    const claudeTools = (await claudeClient.listTools()).tools;
    expect(claudeTools.map(tool => tool.name)).toEqual(cases.map(tool => tool.name));
    expect(httpTools.map(tool => tool.name)).toEqual(cases.map(tool => tool.name));
    expect(claudeTools.map(({ name, description, inputSchema }) => ({
      name, description, inputSchema,
    }))).toMatchSnapshot('Claude SDK surface');
    expect(httpTools).toMatchSnapshot('HTTP MCP surface');
  });

  for (const adapter of ['Claude', 'HTTP'] as const) {
    const invoke = (name: string, args: Record<string, unknown>) => adapter === 'HTTP'
      ? client.callTool({ name, arguments: args })
      : claudeClient.callTool({ name, arguments: args });

    describe(adapter, () => {
      it.each(cases)('$name forwards only declared arguments to $op', async (entry) => {
        const { name, op, args } = entry;
        callMainMock.mockResolvedValue({ ok: true, data: { result: 'ok' } });
        await expect(invoke(name, { ...args, extra: 'not forwarded' })).resolves.toEqual({
          content: [{ type: 'text', text: '{"result":"ok"}' }],
        });
        expect(callMainMock).toHaveBeenCalledExactlyOnceWith(op, { ...args, ...('omitted' in entry ? entry.omitted : {}) });
      });

      it.each([
        { name: 'get_app_skill', op: 'app_skill.get', args: { names: ['sample', 'missing'] }, absent: 'name' },
        { name: 'read_app_skill_file', op: 'app_skill.read_file', args: { name: 'sample', paths: ['ref.md', 'missing'] }, absent: 'path' },
      ])('$name forwards batches and returns mixed results', async ({ name, op, args, absent }) => {
        const data = { results: [{ index: 0, ok: true, content: 'readable' }, { index: 1, ok: false, error: 'missing' }] };
        callMainMock.mockResolvedValue({ ok: true, data });
        await expect(invoke(name, args)).resolves.toEqual({ content: [{ type: 'text', text: JSON.stringify(data) }] });
        expect(callMainMock).toHaveBeenCalledExactlyOnceWith(op, { ...args, [absent]: undefined });
      });

      it.each([{ items: [] }, { items: Array(21).fill('sample') }, { items: [42] }])('rejects malformed batch $items before dispatch', async ({ items }) => {
        await expect(invoke('get_app_skill', { names: items })).resolves.toMatchObject({ isError: true });
        await expect(invoke('read_app_skill_file', { name: 'sample', paths: items })).resolves.toMatchObject({ isError: true });
        expect(callMainMock).not.toHaveBeenCalled();
      });

      it('only accepts submission from a consultant', async () => {
        const args = { consultationId: 'consult-1', content: 'finding' };
        await expect(invoke('shelf_submit_consultation', args)).resolves.toMatchObject({ isError: true });
        expect(callMainMock).not.toHaveBeenCalled();
      });

      it('preserves a structured merge failure and marks it as an MCP error', async () => {
        const data = { outcome: 'non-ff', targetBranch: 'main', error: 'Git rejected non-fast-forward' };
        callMainMock.mockResolvedValue({ ok: false, error: data.error, data });
        await expect(invoke('merge_worktree', { targetBranch: 'main' })).resolves.toEqual({
          content: [{ type: 'text', text: JSON.stringify(data) }], isError: true,
        });
      });

      it.each(cases)('$name preserves bridge failures', async ({ name, args }) => {
        callMainMock.mockResolvedValue({ ok: false, error: 'denied' });
        await expect(invoke(name, args)).resolves.toEqual({
          content: [{ type: 'text', text: 'Error: denied' }], isError: true,
        });
      });

      it.each([
        { name: 'browser_fetch', args: { url: 'https://example.com' }, op: 'web.fetch', expected: { url: 'https://example.com', method: undefined, headers: undefined, body: undefined } },
        { name: 'browser_open', args: { url: 'https://example.com' }, op: 'web.open', expected: { url: 'https://example.com', reason: undefined } },
        { name: 'propose_worktree_create', args: {}, op: 'worktree.propose_create', expected: { branch: undefined, note: undefined, notes: undefined, agent: undefined } },
        { name: 'shelf_create_task_worktree', args: { branch: 'feature/first', content: 'Do A' }, op: 'autopilot.create', expected: { branch: 'feature/first', content: 'Do A' } },
      ])('$name keeps omitted optional arguments compatible', async ({ name, args, op, expected }) => {
        callMainMock.mockResolvedValue({ ok: true, data: 'ok' });
        await expect(invoke(name, args)).resolves.toEqual({ content: [{ type: 'text', text: 'ok' }] });
        expect(callMainMock).toHaveBeenCalledExactlyOnceWith(op, expected);
      });

      it('exposes project authorization when there is no task', async () => {
        const listing = { grants: { attach: false, target: '', merge: false, close: false }, projectAutoCreate: true, projectAutoCreateProviders: ['codex'], tasks: [] };
        callMainMock.mockResolvedValue({ ok: true, data: listing });
        await expect(invoke('shelf_list_autopilots', {})).resolves.toEqual({ content: [{ type: 'text', text: JSON.stringify(listing) }] });
      });

      it('forwards recovery without content and preserves the recovery response', async () => {
        const args = { taskId: 'task', projectId: 'child', agentViewId: 'worker' };
        const data = { available: true, recovered: true, needsDispatch: true };
        callMainMock.mockResolvedValue({ ok: true, data });
        await expect(invoke('shelf_attach_worktree', args)).resolves.toEqual({
          content: [{ type: 'text', text: JSON.stringify(data) }],
        });
        expect(callMainMock).toHaveBeenCalledExactlyOnceWith('autopilot.attach', args);
      });
    });
  }

  it('retains stale file arguments for Main rejection without advertising them', async () => {
    for (const adapter of [claudeClient, client]) {
      const tools = (await adapter.listTools()).tools;
      for (const name of ['propose_worktree_create', 'shelf_create_task_worktree', 'shelf_attach_worktree', 'shelf_send_delegation']) {
        const properties = tools.find(tool => tool.name === name)!.inputSchema.properties;
        expect(properties).toHaveProperty('workNote');
        expect(properties).not.toHaveProperty('note');
        expect(properties).not.toHaveProperty('notes');
      }
      callMainMock.mockResolvedValueOnce({ ok: false, error: 'Select a Work Note in root Notes.' });
      const reply = await adapter.callTool({ name: 'propose_worktree_create', arguments: { notes: ['legacy.md'] } });
      expect(reply).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('Select a Work Note') }] });
      expect(callMainMock).toHaveBeenLastCalledWith('worktree.propose_create', expect.objectContaining({ notes: ['legacy.md'] }));
    }
  });

  it('publishes exactly the public providers as an optional automatic worker selection', async () => {
    const { tools } = await client.listTools();
    const schema = tools.find(tool => tool.name === 'shelf_create_task_worktree')!.inputSchema;
    expect(schema.properties?.provider).toMatchObject({ enum: visibleAgentProviderEntries(false).map(([id]) => id) });
    expect(schema.required).not.toContain('provider');
    for (const provider of [FAKE_PROVIDER, 'unknown-provider']) {
      await expect(client.callTool({ name: 'shelf_create_task_worktree', arguments: { branch: 'test', content: 'test', provider } }))
        .resolves.toMatchObject({ isError: true });
    }
    expect(callMainMock).not.toHaveBeenCalled();
  });

  it('rejects invalid arguments before HTTP dispatch to main', async () => {
    const result = await client.callTool({ name: 'get_app_skill', arguments: { name: 42 } });
    expect(result.isError).toBe(true);
    expect(callMainMock).not.toHaveBeenCalled();
  });

  it('rejects invalid arguments before Claude dispatch to main', async () => {
    expect(await claudeClient.callTool({ name: 'get_app_skill', arguments: { name: 42 } }))
      .toMatchObject({ isError: true });
    expect(callMainMock).not.toHaveBeenCalled();
  });
});

it.each(['Claude', 'HTTP'])('%s consultant advertises read-only Notes and submission', async adapter => {
  const client = new Client({ name: 'consultant-contract-test', version: '1' });
  const authority = createShelfMcpAuthority();
  const host = adapter === 'HTTP'
    ? await startShelfMcpServer(async endpointId => createShelfMcpAuthentication(authority.authorize('p', 'consultant', endpointId), endpointId), CONSULTANT_ROLE)
    : undefined;
  const sdk = host ? undefined : createShelfSdkServer(CONSULTANT_ROLE);
  try {
    if (host) {
      await client.connect(new StreamableHTTPClientTransport(new URL(host.url), { requestInit: { headers: host.headers } }));
    } else {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await sdk!.instance.connect(serverTransport);
      await client.connect(clientTransport);
    }
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['list_notes', 'get_note', 'shelf_submit_consultation']);
    callMainMock.mockReset();
    for (const { name, args } of cases.filter(candidate => !['list_notes', 'get_note'].includes(candidate.name))) {
      await expect(client.callTool({ name, arguments: args })).resolves.toMatchObject({ isError: true });
    }
    await expect(client.callTool({
      name: 'shelf_submit_consultation', arguments: { consultationId: 'consult-1', content: '' },
    })).resolves.toMatchObject({ isError: true });
    expect(callMainMock).not.toHaveBeenCalled();
    const list = cases[0];
    for (const invalid of [
      { textContains: '' }, { textContains: ' \t' }, { textContains: 'a'.repeat(257) },
      { textContains: ['note'] }, { category: [] }, { category: [' '] },
      { category: ['a'.repeat(65)] }, { category: Array(33).fill('note') },
    ]) {
      await expect(client.callTool({ name: list.name, arguments: invalid })).resolves.toMatchObject({ isError: true });
    }
    expect(callMainMock).not.toHaveBeenCalled();
    callMainMock.mockResolvedValue({ ok: true, data: { notes: [] } });
    const response = { content: [{ type: 'text', text: '{"notes":[]}' }] };
    await expect(client.callTool({ name: list.name, arguments: list.args })).resolves.toEqual(response);
    expect(callMainMock).toHaveBeenCalledWith(list.op, list.args);
    const legacy = { category: 'note', limit: 1 };
    await expect(client.callTool({ name: list.name, arguments: legacy })).resolves.toEqual(response);
    expect(callMainMock).toHaveBeenCalledWith(list.op, legacy);
    callMainMock.mockClear();
    const args = { consultationId: 'consult-1', content: 'finding' };
    callMainMock.mockResolvedValue({ ok: true, data: 'submitted' });
    await expect(client.callTool({
      name: 'shelf_submit_consultation', arguments: { ...args, extra: true },
    })).resolves.toEqual({ content: [{ type: 'text', text: 'submitted' }] });
    expect(callMainMock).toHaveBeenCalledExactlyOnceWith('consultation.submit', args);
  } finally {
    await client.close();
    await sdk?.instance.close();
    host?.close();
  }
});
