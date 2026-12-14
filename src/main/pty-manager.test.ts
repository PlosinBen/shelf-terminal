import { IPC } from '@shared/ipc-channels';
import { log } from '@shared/logger';
import { TerminalExecutableMissing } from './connector/terminal-executable';
import { encodeTerminalInitFrame, TERMINAL_INIT_PHASE, TERMINAL_INIT_RESULT } from '@shared/terminal-init-osc';
import { hostname } from 'node:os';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Idle-notification logic (terminal-pty#4) is the risky bit in pty-manager:
// a "Command finished" notification fires only when ALL hold —
//   active for >= 5s (MIN_ACTIVE_MS), the user typed something this window
//   (userInput), the tab isn't muted, and the window is alive but unfocused.
// We drive a fake shell's onData with fake timers to exercise the gate.

const h = vi.hoisted(() => {
  const dataCbs: Array<(d: string) => void> = [];
  const exitCbs: Array<(code: number) => void> = [];
  const kill = vi.fn();
  const write = vi.fn();
  const resize = vi.fn();
  const createShell = () => ({
    onData: (cb: (d: string) => void) => { dataCbs.push(cb); return { dispose: () => {} }; },
    onExit: (cb: (code: number) => void) => { exitCbs.push(cb); return { dispose: () => {} }; },
    write,
    resize,
    kill,
  });
  let targetFactsResult: any = { ok: false, reason: 'probe-failed', attempts: [] };
  let spawnCount = 0;
  const spawnTerminalPlan = vi.fn(() => createShell());
  const exec = vi.fn();
  const show = vi.fn();
  const Notification = vi.fn(function () { return { show }; });
  const launchIdentity = { nonce: '', aid: '' };
  return {
    dataCbs, exitCbs, kill, write, resize, createShell, show, Notification, spawnTerminalPlan, exec, launchIdentity,
    get targetFactsResult() { return targetFactsResult; },
    set targetFactsResult(value: any) { targetFactsResult = value; },
    get spawnCount() { return spawnCount; },
    incrementSpawn() { spawnCount++; },
    resetSpawn() { spawnCount = 0; },
  };
});

vi.mock('electron', () => ({ Notification: h.Notification, BrowserWindow: class {} }));
vi.mock('./connector', () => ({
  createConnector: () => ({
    isCurrentGeneration: () => true,
    exec: h.exec,
    generation: { id: 'test-generation' },
    createCompatibilityLaunchPlan: () => ({
      kind: 'compatibility', executable: 'test', args: [], cwd: '/cwd', env: {}, logContext: 'test',
    }),
    createInterpreterLaunchPlan: () => ({
      kind: 'interpreter', executable: '/bin/zsh', args: ['-l'], cwd: '/cwd', env: {}, logContext: 'test',
    }),
    spawnTerminalPlan: () => { h.incrementSpawn(); return h.spawnTerminalPlan(); },
  }),
}));
vi.mock('./connector/target-facts', () => ({
  TargetFactsResolver: class {
    resolve() {
      return Promise.resolve(h.targetFactsResult);
    }
  },
}));
vi.mock('./terminal-runner/runners', () => ({
  prepareRunnerLaunch: async (context: any) => {
    h.launchIdentity.nonce = context.nonce;
    h.launchIdentity.aid = context.shellIntegrationId;
    return {
      plan: 'compatibilityPlan' in context.selection
        ? context.selection.compatibilityPlan
        : { kind: 'interpreter', executable: context.selection.interpreter, args: ['-l'], cwd: context.cwd, env: {}, logContext: 'test' },
      mode: context.selection.kind === 'zsh' ? 'explicit' : 'native',
      directiveMode: context.selection.kind === 'zsh' ? 'shell' : 'none',
      historyIsolation: context.selection.kind === 'zsh' ? 'attempted' : 'native',
    };
  },
}));
vi.mock('./app-instance-id', () => ({ getAppInstanceId: () => 'test-app' }));
vi.mock('./file-transfer', () => ({ maybeScheduleCleanup: () => {} }));

import { attachPtyPresentation, suspendPtyPresentation, spawnPty, trackPtySize, resizePty, writePty, setMuted, setPtyObserver, teardownProjectPtys, terminalPreviewContext, recallPtyCommand } from './pty-manager';
import { encodeExternalUrlOscFrame, EXTERNAL_URL_OSC_PREFIX } from '@shared/external-url-osc';

const conn = { type: 'local' } as const;
function makeWin(focused = false) {
  return { isDestroyed: () => false, isFocused: () => focused, webContents: { send: vi.fn() } } as any;
}
const emit = (d: string) => h.dataCbs.forEach((cb) => cb(d));

const marker = (body: string) => `\x1b]133;${body};aid=${h.launchIdentity.aid}\x07`;
async function startTrackedCommand(tabId: string, win: ReturnType<typeof makeWin>, submitted = true) {
  h.targetFactsResult = { ok: true, facts: { targetOS: 'unix', defaultShell: '/bin/zsh' } };
  await spawnPty('tracked', tabId, '/project', conn, win);
  emit(encodeTerminalInitFrame({
    nonce: h.launchIdentity.nonce, phase: TERMINAL_INIT_PHASE.runner, result: TERMINAL_INIT_RESULT.ready,
  }));
  emit(marker('A') + `\x1b]7;file://${hostname()}/project/child\x07` + marker('B'));
  if (submitted) writePty(tabId, 'sleep 6\r');
  emit(marker('C'));
}

it('notifies once for a silent completed live command and leaves replay without wall time', async () => {
  const win = makeWin();
  await startTrackedCommand('silent', win);
  await vi.advanceTimersByTimeAsync(6000);
  expect(h.show).not.toHaveBeenCalled();
  emit(marker('D;0') + marker('D;0'));
  expect(h.Notification).toHaveBeenCalledExactlyOnceWith({ title: 'Shelf Terminal', body: 'Command completed successfully' });
  expect(suspendPtyPresentation('tracked', 'silent')).toBe(true);
  const next = makeWin();
  expect(attachPtyPresentation('tracked', 'silent', next, { cols: 80, rows: 24 })).toBe(true);
  expect(next.webContents.send).toHaveBeenCalledWith(IPC.PTY_DATA, expect.objectContaining({
    source: 'replay', boundaries: expect.arrayContaining([expect.objectContaining({ kind: 'D', durationMs: undefined })]),
  }));
  expect(h.show).toHaveBeenCalledOnce();
});

it('uses the presentation owner at D and keeps the launch-bound historical directory', async () => {
  const main = makeWin(true);
  await startTrackedCommand('moved-live', main);
  expect(suspendPtyPresentation('tracked', 'moved-live')).toBe(true);
  const detached = makeWin(false);
  expect(attachPtyPresentation('tracked', 'moved-live', detached, { cols: 80, rows: 24 })).toBe(true);
  await vi.advanceTimersByTimeAsync(6000);
  emit(marker('D;7') + marker('A') + marker('B'));
  expect(h.Notification).toHaveBeenCalledExactlyOnceWith({ title: 'Shelf Terminal', body: 'Command failed (exit 7)' });
  expect(() => terminalPreviewContext(main.webContents, 'tracked', 'moved-live', 1)).toThrow('presentation');
  expect(() => terminalPreviewContext(detached.webContents, 'wrong', 'moved-live', 1)).toThrow('presentation');
  expect(() => terminalPreviewContext(detached.webContents, 'tracked', 'moved-live', 99)).toThrow('command');
  expect(terminalPreviewContext(detached.webContents, 'tracked', 'moved-live', 1).cwd).toBe('/project/child');
  expect(terminalPreviewContext(detached.webContents, 'tracked', 'moved-live', 2).cwd).toBe('/project');
});

it.each(['automatic', 'muted'] as const)('does not notify a timed %s command', async kind => {
  await startTrackedCommand(kind, makeWin(), kind !== 'automatic');
  if (kind === 'muted') setMuted(kind, true);
  await vi.advanceTimersByTimeAsync(6000);
  emit(marker('D;0'));
  expect(h.show).not.toHaveBeenCalled();
  setMuted(kind, false);
});

it('restores text once to the owned empty live prompt and never writes an Enter', async () => {
  const window = makeWin();
  const tabId = 'recall';
  await startTrackedCommand(tabId, window);
  const request = (promptId: number, command = 'echo reviewed') => ({ tabId, promptId, command });
  expect(recallPtyCommand(window.webContents, request(1))).toBe(false);
  emit(marker('D;0') + marker('A') + marker('B'));
  expect(recallPtyCommand(makeWin().webContents, request(2))).toBe(false);
  expect(recallPtyCommand(window.webContents, request(1))).toBe(false);
  expect(recallPtyCommand(window.webContents, request(2, 'echo reviewed\r'))).toBe(false);
  h.write.mockClear();
  expect(recallPtyCommand(window.webContents, request(2))).toBe(true);
  expect(recallPtyCommand(window.webContents, request(2))).toBe(false);
  expect(h.write).toHaveBeenCalledExactlyOnceWith('echo reviewed');

  emit(marker('C') + marker('D;0') + marker('A') + marker('B'));
  emit('\x1b[?1049h');
  expect(recallPtyCommand(window.webContents, request(3))).toBe(false);
});

/** Drive >5s of sustained output (chunks every 2s so the 3s idle timer keeps
 *  resetting and firstDataTime stays put), then 3s of silence to fire idle. */
async function sustainThenIdle() {
  emit('a');
  await vi.advanceTimersByTimeAsync(2000); emit('b');
  await vi.advanceTimersByTimeAsync(2000); emit('c');
  await vi.advanceTimersByTimeAsync(2000); emit('d'); // ~6s of activity
  await vi.advanceTimersByTimeAsync(3000);            // idle threshold elapses
}

beforeEach(() => {
  vi.useFakeTimers();
  h.dataCbs.length = 0;
  h.exitCbs.length = 0;
  h.kill.mockClear();
  h.write.mockClear();
  h.exec.mockReset();
  h.resize.mockClear();
  h.resetSpawn();
  h.targetFactsResult = { ok: false, reason: 'probe-failed', attempts: [] };
  h.show.mockClear();
  h.Notification.mockClear();
  setPtyObserver({});
});

it('reports a synchronous transport failure with the shell and omits raw spawn details', async () => {
  const win = makeWin();
  h.spawnTerminalPlan.mockImplementationOnce(() => { throw new Error('spawn failed with SECRET=private'); });
  await spawnPty('failure-project', 'failure-tab', '/cwd', { type: 'local' }, win,
    undefined, undefined, undefined, undefined, { projectShell: '/bin/sh' });
  expect(win.webContents.send).toHaveBeenCalledWith(IPC.PTY_INIT_PHASE, { tabId: 'failure-tab', phase: 'failed' });
  expect(win.webContents.send).toHaveBeenCalledWith(IPC.PTY_EXIT, { tabId: 'failure-tab', exitCode: 1 });
  const output = JSON.stringify(win.webContents.send.mock.calls);
  expect(output).toContain('Terminal transport');
  expect(output).toContain('/bin/sh');
  expect(output).toContain('Project Edit');
  expect(output).not.toContain('SECRET');
});

it('reports a missing explicit shell and never attempts the target default', async () => {
  const win = makeWin();
  h.targetFactsResult = { ok: true, facts: { targetOS: 'unix', defaultShell: '/bin/zsh' } };
  h.spawnTerminalPlan.mockImplementationOnce(() => { throw new TerminalExecutableMissing('/missing/shell'); });
  await spawnPty('missing-project', 'missing-tab', '/cwd', { type: 'local' }, win,
    undefined, undefined, undefined, undefined, { projectShell: '/missing/shell' });
  expect(h.spawnCount).toBe(1);
  expect(h.write).not.toHaveBeenCalled();
  expect(JSON.stringify(win.webContents.send.mock.calls)).toContain('target executable is missing');
});

it('keeps an explicit remote shell selected when its transport probe fails', async () => {
  const win = makeWin();
  h.exec.mockRejectedValueOnce(new Error('transport failed with SECRET=private'));
  await spawnPty('remote-project', 'remote-tab', '/cwd', { type: 'docker', container: 'target' }, win,
    undefined, undefined, undefined, undefined, { projectShell: '/custom/shell' });
  expect(h.exec).toHaveBeenCalledOnce();
  expect(h.spawnCount).toBe(0);
  const output = JSON.stringify(win.webContents.send.mock.calls);
  expect(output).toContain('Terminal transport');
  expect(output).toContain('/custom/shell');
  expect(output).not.toContain('SECRET');
});

describe('pty-manager project teardown', () => {
  it('waits for PTY exit acknowledgement before confirming project teardown', async () => {
    await spawnPty('project-teardown', 'tab-teardown', '/cwd', conn, makeWin(false));

    const teardown = teardownProjectPtys('project-teardown', 1000);
    expect(h.kill).toHaveBeenCalledOnce();
    h.exitCbs.forEach((callback) => callback(0));

    await expect(teardown).resolves.toEqual({ confirmed: true, unconfirmedTabIds: [] });
  });

  it('reports an unconfirmed tab when the bounded exit acknowledgement expires', async () => {
    await spawnPty('project-timeout', 'tab-timeout', '/cwd', conn, makeWin(false));

    const teardown = teardownProjectPtys('project-timeout', 1000);
    await vi.advanceTimersByTimeAsync(1000);

    await expect(teardown).resolves.toEqual({
      confirmed: false,
      unconfirmedTabIds: ['tab-timeout'],
    });
  });
});

describe('pty-manager runner degradation', () => {
  it('retries the same resolved shell once without isolation only after enhanced launch exits', async () => {
    h.targetFactsResult = {
      ok: true,
      facts: { targetOS: 'unix', defaultShell: '/bin/zsh' },
    };
    const win = makeWin(false);
    trackPtySize('tab-retry', { cols: 110, rows: 35 });
    const spawning = spawnPty('project-retry', 'tab-retry', '/cwd', conn, win, 'setup', 'tab command');
    resizePty('tab-retry', 120, 40);
    expect(h.resize).not.toHaveBeenCalled();
    await spawning;
    expect(h.spawnCount).toBe(1);
    expect(h.resize).toHaveBeenCalledExactlyOnceWith(120, 40);

    resizePty('tab-retry', 130, 45);
    h.exitCbs[0](1);

    expect(h.spawnCount).toBe(2);
    expect(h.resize).toHaveBeenCalledTimes(3);
    expect(h.resize).toHaveBeenLastCalledWith(130, 45);
    expect(h.resize.mock.invocationCallOrder[2]).toBeLessThan(h.write.mock.invocationCallOrder[0]);
    expect(h.write).toHaveBeenCalledWith('setup\ntab command\n');
    expect(win.webContents.send).not.toHaveBeenCalledWith('pty:exit', expect.anything());
    h.exitCbs[1](0);
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('pty-manager idle notification (terminal-pty#4)', () => {
  it('notifies after sustained activity when user typed and window is unfocused', async () => {
    await spawnPty('p', 'tab-ok', '/cwd', conn, makeWin(false));
    emit('seed');                 // create activity state
    writePty('tab-ok', 'ls\n');   // userInput = true
    await sustainThenIdle();
    expect(h.show).toHaveBeenCalledTimes(1);
  });

  it('does NOT notify when the user never typed (no userInput)', async () => {
    await spawnPty('p', 'tab-noinput', '/cwd', conn, makeWin(false));
    await sustainThenIdle();      // output only, no writePty
    expect(h.show).not.toHaveBeenCalled();
  });

  it('does NOT notify when the tab is muted', async () => {
    await spawnPty('p', 'tab-muted', '/cwd', conn, makeWin(false));
    setMuted('tab-muted', true);
    emit('seed');
    writePty('tab-muted', 'ls\n');
    await sustainThenIdle();
    expect(h.show).not.toHaveBeenCalled();
  });

  it('does NOT notify when the window is focused', async () => {
    await spawnPty('p', 'tab-focused', '/cwd', conn, makeWin(true));
    emit('seed');
    writePty('tab-focused', 'ls\n');
    await sustainThenIdle();
    expect(h.show).not.toHaveBeenCalled();
  });

  it('does NOT notify when active for less than 5s', async () => {
    await spawnPty('p', 'tab-short', '/cwd', conn, makeWin(false));
    emit('seed');
    writePty('tab-short', 'ls\n');
    await vi.advanceTimersByTimeAsync(3000); // idle fires after ~0s of activity
    expect(h.show).not.toHaveBeenCalled();
  });
});

describe('pty-manager external URL frames', () => {
  it('strips a frame from renderer output and preserves PTY source identity', async () => {
    const onExternalUrl = vi.fn();
    const onProtocolAnomaly = vi.fn();
    const win = makeWin(false);
    setPtyObserver({ onExternalUrl, onProtocolAnomaly });
    await spawnPty('project-1', 'tab-1', '/cwd', conn, win);
    const url = 'https://terminal.example/oauth?state=exact-private';

    emit(`before${encodeExternalUrlOscFrame(url)}after`);

    expect(onExternalUrl).toHaveBeenCalledWith('project-1', 'tab-1', url);
    expect(onProtocolAnomaly).not.toHaveBeenCalled();
    expect(win.webContents.send).toHaveBeenCalledWith('pty:data', {
      tabId: 'tab-1',
      data: 'beforeafter',
      source: 'live',
    });
    expect(JSON.stringify(win.webContents.send.mock.calls)).not.toContain(EXTERNAL_URL_OSC_PREFIX);
  });

  it('strips malformed frames and reports a bounded anomaly without payload data', async () => {
    const onExternalUrl = vi.fn();
    const onProtocolAnomaly = vi.fn();
    const win = makeWin(false);
    setPtyObserver({ onExternalUrl, onProtocolAnomaly });
    await spawnPty('project-1', 'tab-1', '/cwd', conn, win);

    emit(`left${EXTERNAL_URL_OSC_PREFIX}private+payload\x07right`);

    expect(onExternalUrl).not.toHaveBeenCalled();
    expect(onProtocolAnomaly).toHaveBeenCalledWith('project-1', 'tab-1', 'invalid-payload');
    expect(win.webContents.send).toHaveBeenCalledWith('pty:data', { tabId: 'tab-1', data: 'leftright', source: 'live' });
    expect(JSON.stringify(onProtocolAnomaly.mock.calls)).not.toContain('private+payload');
  });
});


it('logs only the first raw and visible output sizes, including across hidden initialization', async () => {
  const info = vi.spyOn(log, 'info').mockImplementation(() => {});
  try {
    h.targetFactsResult = { ok: true, facts: { targetOS: 'unix', defaultShell: '/bin/zsh' } };
    await spawnPty('diag-project', 'diag-tab', '/cwd', conn, makeWin());
    emit('private hidden output');
    emit('more hidden output');
    let messages = info.mock.calls.map((call) => call[1]).join('\n');
    expect(messages.match(/first-raw-data/g)).toHaveLength(1);
    expect(messages).not.toContain('first-visible-data');
    await vi.advanceTimersByTimeAsync(10_000);
    emit('private visible output');
    emit('more visible output');
    messages = info.mock.calls.map((call) => call[1]).join('\n');
    expect(messages.match(/first-visible-data/g)).toHaveLength(1);
    expect(messages).toContain('project=diag-project tab=diag-tab');
    expect(messages).toContain('fallback timeoutMs=10000');
    expect(messages).toContain('phase=ready');
    expect(messages).not.toContain('private');
    h.exitCbs.forEach((callback) => callback(0));
  } finally { info.mockRestore(); }
});

it('logs terminal resolution and accepted/rejected OSC without exposing payloads', async () => {
  using info = vi.spyOn(log, 'info').mockImplementation(() => {});
  using debug = vi.spyOn(log, 'debug').mockImplementation(() => {});
  await spawnPty('diag-project', 'diag-tab', '/private-cwd', conn, makeWin(),
    'echo private-bootstrap', 'echo private-start-command', { SECRET: 'private-env' },
    { SECRET: 'private-required-env' }, { projectShell: '/private-shell-path/zsh' });
  emit(encodeTerminalInitFrame({
    nonce: h.launchIdentity.nonce, phase: TERMINAL_INIT_PHASE.runner, result: TERMINAL_INIT_RESULT.ready,
  }));
  emit(encodeTerminalInitFrame({
    nonce: h.launchIdentity.nonce, phase: TERMINAL_INIT_PHASE.initScript, result: TERMINAL_INIT_RESULT.success,
  }));
  const launch = {
    projectId: 'diag-project', tabId: 'diag-tab', connectorType: 'local',
    source: 'project-override', executable: 'zsh', runner: 'zsh',
  };
  expect(info).toHaveBeenCalledWith('terminal-runtime', 'terminal-launch-resolved', {
    ...launch, mode: 'explicit', fallback: undefined,
  });
  emit('\x1b]133;A;aid=private-foreign-aid\x07'.repeat(2));
  expect(info.mock.calls.filter(([, event]) => event === 'osc-133-prompt-confirmed')).toHaveLength(0);
  const badCwd = `\x1b]7;file://${hostname()}/private-path%00\x07`;
  emit(marker('A') + badCwd + marker('B') + marker('D;0'));
  emit(marker('A') + badCwd + marker('B') + 'private-output');
  writePty('diag-tab', 'echo private-input\n');
  expect(info.mock.calls.filter(([, event]) => event === 'osc-133-prompt-confirmed')).toEqual([
    ['terminal-runtime', 'osc-133-prompt-confirmed', launch],
  ]);
  expect(debug.mock.calls.filter(([, event]) => event === 'terminal-osc-rejected')).toEqual([
    ['terminal-runtime', 'terminal-osc-rejected', { ...launch, osc: '133', reason: 'aid-mismatch' }],
    ['terminal-runtime', 'terminal-osc-rejected', { ...launch, osc: '7', reason: 'control-character' }],
  ]);
  expect(JSON.stringify([info.mock.calls, debug.mock.calls])).not.toContain('private-');
});

it('records probe failure details and keeps compatibility terminal input/output usable', async () => {
  const error = vi.spyOn(log, 'error').mockImplementation(() => {});
  h.targetFactsResult = { ok: false, reason: 'probe-failed', attempts: [
    { candidate: 'posix', category: 'exec-error', detail: 'POSIX probe exited 33' },
  ] };
  const win = makeWin();
  await spawnPty('wsl-project', 'wsl-tab', '/cwd', { type: 'wsl', distro: 'Ubuntu' }, win);
  expect(error).toHaveBeenCalledWith('terminal-runtime', expect.stringContaining('posix:exec-error'));
  expect(error).toHaveBeenCalledWith('terminal-runtime', expect.stringContaining('fallback=compatibility'));
  emit('ubuntu$ ');
  expect(win.webContents.send).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ data: 'ubuntu$ ' }));
  writePty('wsl-tab', 'pwd\n');
  expect(h.write).toHaveBeenCalledWith('pwd\n');
  error.mockRestore();
});

describe('PTY presentation handoff', () => {
  it('replays output in each direction, then sends live output to the attached window', async () => {
    const main = makeWin();
    const detached = makeWin();
    const tabId = 'round-trip';
    await spawnPty('project', tabId, '/cwd', conn, main);
    emit('before\r\n');
    expect(suspendPtyPresentation('project', tabId)).toBe(true);
    main.webContents.send.mockClear();
    emit('during\r\n');
    expect(main.webContents.send).not.toHaveBeenCalled();
    expect(attachPtyPresentation('other', tabId, detached, { cols: 90, rows: 30 })).toBe(false);
    expect(attachPtyPresentation('project', tabId, detached, { cols: 90, rows: 30 })).toBe(true);
    expect(detached.webContents.send).toHaveBeenCalledWith(IPC.PTY_DATA, { tabId, data: 'before\r\nduring\r\n', source: 'replay' });
    expect(h.resize).toHaveBeenLastCalledWith(90, 30);
    emit('detached\r\n');
    expect(main.webContents.send).not.toHaveBeenCalled();
    expect(suspendPtyPresentation('project', tabId)).toBe(true);
    expect(attachPtyPresentation('project', tabId, main, { cols: 120, rows: 40 })).toBe(true);
    expect(main.webContents.send).toHaveBeenCalledWith(IPC.PTY_DATA, { tabId, data: 'before\r\nduring\r\ndetached\r\n', source: 'replay' });
    expect(h.resize).toHaveBeenLastCalledWith(120, 40);
    expect(h.spawnCount).toBe(1);
  });

  it('replays output followed by an exit recorded while no renderer is attached', async () => {
    const main = makeWin();
    const detached = makeWin();
    const tabId = 'handoff-exit';
    await spawnPty('project', tabId, '/cwd', conn, main);
    suspendPtyPresentation('project', tabId);
    main.webContents.send.mockClear();
    emit('final\r\n');
    h.exitCbs[0](7);
    expect(main.webContents.send).not.toHaveBeenCalled();
    expect(attachPtyPresentation('project', tabId, detached, { cols: 90, rows: 30 })).toBe(true);
    expect(detached.webContents.send.mock.calls.slice(-2)).toEqual([
      [IPC.PTY_DATA, { tabId, data: 'final\r\n', source: 'replay' }],
      [IPC.PTY_EXIT, { tabId, exitCode: 7 }],
    ]);
    expect(attachPtyPresentation('project', tabId, detached, { cols: 90, rows: 30 })).toBe(false);
    expect(h.resize).not.toHaveBeenCalled();
  });
});
