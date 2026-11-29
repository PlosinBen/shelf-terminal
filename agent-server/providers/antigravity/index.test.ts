import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAntigravityBackend } from './index';
import { createMockAcpAgent, type MockAgentScript } from '../acp/mock-agent';
import { createAgentInputMessage, AGENT_INPUT_SOURCE } from '@shared/agent-input';
import { ANTIGRAVITY } from '@shared/antigravity';
import type { OutgoingMessage } from '../types';
import { antigravityEnv, antigravityArgs, antigravityRoot } from './runtime';

const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(fn => fn()); });
function fixture(script: MockAgentScript = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-unit-'));
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const auth = vi.fn(script.onAuthenticate);
  const start = vi.fn(script.onNewSession);
  const prompt = vi.fn(script.onPrompt);
  const backend = createAntigravityBackend({ root: () => root, timeoutMs: 1000,
    openAgent: () => ({ target: createMockAcpAgent({ authMethods: [{ id: ANTIGRAVITY.authMethod, name: 'Personal' }],
      ...script, onAuthenticate: auth, onNewSession: start, onPrompt: prompt }) }) });
  cleanup.push(() => backend.dispose());
  const messages: OutgoingMessage[] = [];
  const send = (m: OutgoingMessage) => messages.push(m);
  backend.bindSessionSend!(send);
  const caps = () => backend.gatherCapabilities!('/', undefined, undefined, undefined, undefined, 'test-app');
  return { backend, messages, send, caps, auth, start, prompt, root };
}
async function login(f: ReturnType<typeof fixture>) {
  f.backend.startLogin!('/', f.send);
  await vi.waitFor(() => expect(f.messages).toContainEqual(expect.objectContaining({ type: 'auth_login_done', ok: true })));
}
function input(source: typeof AGENT_INPUT_SOURCE[keyof typeof AGENT_INPUT_SOURCE] = AGENT_INPUT_SOURCE.AGENT_VIEW) {
  const built = createAgentInputMessage({ content: 'hello', source: source === 'agent' ? { kind: source, agentViewId: 'worker', displayName: 'worker' } : { kind: source } });
  if (!built.ok) throw new Error(built.error);
  return { cwd: '/', appId: 'test-app', prompt: 'hello', inputMessage: built.message };
}
describe('Antigravity personal ACP adapter (protocol fixtures, no account)', () => {
  it('initializes without authentication or session; denies prompts until explicit personal sign-in', async () => {
    const f = fixture();
    expect(await f.caps()).toMatchObject({ authRequired: true });
    expect(f.auth).not.toHaveBeenCalled(); expect(f.start).not.toHaveBeenCalled();
    await f.backend.query(input(), f.send);
    expect(f.prompt).not.toHaveBeenCalled();
    await login(f);
    expect(f.auth).toHaveBeenCalledWith({ methodId: 'oauth-personal' });
    f.backend.reconnect!();
    expect(await f.caps()).toMatchObject({ authRequired: false });
    expect(f.auth).toHaveBeenCalledTimes(1);
    await f.backend.query(input(), f.send);
    expect(f.start).toHaveBeenCalledTimes(1); expect(f.prompt).toHaveBeenCalledTimes(1);
  });
  it.each(['telegram', 'agent'] as const)('blocks %s even after sign-in', async source => {
    const f = fixture(); await f.caps(); await login(f);
    await f.backend.query(input(source), f.send);
    expect(f.start).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled();
    expect(f.messages).toContainEqual({ type: 'error', error: ANTIGRAVITY.inputError });
  });
  it('fails closed when personal auth is absent or fails, never tries another method', async () => {
    const absent = fixture({ authMethods: [{ id: 'gemini-api-key', name: 'API' }] });
    await expect(absent.caps()).rejects.toThrow('personal Google OAuth');
    const f = fixture({ onAuthenticate: () => { throw new Error('denied'); } });
    await f.caps(); f.backend.startLogin!('/', f.send);
    await vi.waitFor(() => expect(f.messages).toContainEqual(expect.objectContaining({ type: 'auth_login_done', ok: false })));
    await f.backend.query(input(), f.send);
    expect(f.start).not.toHaveBeenCalled(); expect(f.auth).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(f.root, 'personal-sign-in.json'))).toBe(false);
  });
  it('cancels login, ignores stale success and permits retry on a fresh connection', async () => {
    let resolve!: () => void;
    const f = fixture({ onAuthenticate: () => new Promise<void>(r => { resolve = r; }) });
    await f.caps(); f.backend.startLogin!('/', f.send);
    await vi.waitFor(() => expect(f.auth).toHaveBeenCalledTimes(1));
    f.backend.cancelLogin!(); resolve();
    await new Promise(r => setTimeout(r, 10));
    expect(f.messages).not.toContainEqual(expect.objectContaining({ type: 'auth_login_done', ok: true }));
    f.auth.mockImplementation(() => {}); await login(f);
    expect(f.auth).toHaveBeenCalledTimes(2);
  });
  it('reselects personal auth using the saved choice, and restores without creating a replacement session', async () => {
    const resume = vi.fn();
    const f = fixture({ agentCapabilities: { sessionCapabilities: { resume: {} } }, onResumeSession: resume });
    await f.caps(); await login(f); f.backend.dispose();
    expect(await f.caps()).toMatchObject({ authRequired: false });
    expect(f.auth).toHaveBeenCalledTimes(2);
    await f.backend.query({ ...input(), resume: 'saved' }, f.send);
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'saved' }));
    expect(f.start).not.toHaveBeenCalled();
  });
  it.each([true, false])('bridges tool approval allow=%s', async allow => {
    const outcome = vi.fn();
    const f = fixture({ requestPermissionOnPrompt: { toolCallId: 'tool', title: 'Read', options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ] }, onPermissionOutcome: outcome });
    await f.caps(); await login(f);
    await f.backend.query(input(), m => { f.send(m); if (m.type === 'permission_request') f.backend.resolvePermission!('tool', allow); });
    expect(outcome).toHaveBeenCalledWith({ outcome: 'selected', optionId: allow ? 'yes' : 'no' });
  });
  it('settles a running prompt on cancel', async () => {
    const cancel = vi.fn(); const f = fixture({ waitForCancelOnPrompt: true, onCancel: cancel });
    await f.caps(); await login(f);
    const query = f.backend.query(input(), f.send);
    await vi.waitFor(() => expect(f.prompt).toHaveBeenCalled());
    await f.backend.stop(); await query;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(f.messages.at(-1)).toEqual({ type: 'status', state: 'idle' });
  });
  it('rejects modified profile configuration before opening ACP', async () => {
    const f = fixture(); await f.caps(); f.backend.dispose();
    fs.writeFileSync(path.join(f.root, 'gemini/shelf/settings.json'), JSON.stringify({ auth: { type: 'gemini-api-key' } }));
    await expect(f.caps()).rejects.toThrow('personal Google OAuth only');
  });
});
describe('Antigravity runtime boundary', () => {
  it('drops ambient auth overrides without reading credential stores', () => {
    expect(antigravityEnv({ HOME: '/user', PATH: '/bin', GEMINI_API_KEY: 'secret', AGY_ADC_AUTH: 'true', GOOGLE_APPLICATION_CREDENTIALS: '/key', NODE_OPTIONS: '--require evil' })).toEqual({ HOME: '/user', PATH: '/bin' });
    expect(antigravityArgs('/owned')).toContain('/owned/gemini');
    expect(antigravityRoot('app', '/user')).toBe('/user/.shelf/apps/app/antigravity');
    expect(() => antigravityRoot('../escape')).toThrow();
  });
});
