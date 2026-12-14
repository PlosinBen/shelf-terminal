import { describe, expect, it, vi } from 'vitest';
import { inspectShellCwd, parseShellCommand, parseShellCwd, PTY_DATA_SOURCE } from '@shared/terminal-shell-integration';
import { TerminalLiveState } from './terminal-live-state';

const unix = { hostname: 'target.example', platform: 'unix' } as const;
const windows = { hostname: 'target.example', platform: 'windows' } as const;
const osc = (code: number, body: string) => `\x1b]${code};${body}\x07`;
const marker = (body: string, aid = 'outer') => osc(133, `${body};aid=${aid}`);
const cwd = (path: string, host = unix.hostname as string) => osc(7, `file://${host}${path}`);
const prompt = (path: string) => marker('A') + cwd(path) + 'prompt>' + marker('B');

describe('standard terminal payloads', () => {
  it('parses only supported command boundaries and bounded decimal exit codes', () => {
    expect(parseShellCommand('A')).toEqual({ kind: 'A' });
    expect(parseShellCommand('D')).toEqual({ kind: 'D' });
    expect(parseShellCommand('D;-1')).toEqual({ kind: 'D', exitCode: -1 });
    expect(parseShellCommand('D;7;aid=outer')).toEqual({ kind: 'D', exitCode: 7, aid: 'outer' });
    for (const invalid of ['E', 'A;foo', 'D;NaN', 'D;1;2', 'D;2147483648', 'D;2\n']) {
      expect(parseShellCommand(invalid)).toBeUndefined();
    }
  });

  it('accepts exact target hostnames and decodes paths once without URL normalization', () => {
    expect(parseShellCwd('file://TARGET.example/home/%E6%97%A5%20%23%25', unix)).toBe('/home/日 #%');
    expect(parseShellCwd('file://target.example/a/%252F', unix)).toBe('/a/%2F');
    expect(parseShellCwd('file://target.example/C:/Work%20Tree/%23repo', windows)).toBe('C:\\Work Tree\\#repo');
    expect(parseShellCwd('file://target.example/C:/', windows)).toBe('C:\\');
  });

  it.each([
    'https://target.example/a', 'file:///a', 'file://localhost/a', 'file://other.example/a',
    'file://user@target.example/a', 'file://target.example:22/a', 'file://target.example',
    'file://target.example/%0A', 'file://target.example/%C2%9D', 'file://target.example/%E2%80%AE',
    'file://target.example/%FF', 'file://target.example/%', 'file://target.example/a\n',
    'file://target.example/a?b', 'file://target.example/a#b', 'file://target.example//share/name',
    'file://target.example/%2Fshare/name', 'file://target.example/' + 'a'.repeat(8192),
  ])('rejects unsafe OSC 7 reports %s', uri => {
    expect(parseShellCwd(uri, unix)).toBeUndefined();
    expect(parseShellCwd(uri, windows)).toBeUndefined();
  });

  it.each(['/C:relative', '/C:/a%5Cb', '/C:/a:stream', '/%5C%5Cserver/share'])(
    'rejects unsupported Windows path %s', path => {
      expect(parseShellCwd(`file://target.example${path}`, windows)).toBeUndefined();
    },
  );

  it.each([
    ['file://user@target.example/a', 'invalid-authority'],
    ['file://other.example/a', 'cross-host'],
    ['file://target.example/%FF', 'invalid-encoding'],
    ['file://target.example/%0A', 'control-character'],
    ['file://target.example/a?b', 'query-or-fragment'],
    ['file://target.example/a#b', 'query-or-fragment'],
    ['file://target.example/%2Fshare/a', 'unsupported-unc'],
    ['file://target.example/%5C%5Cserver/share', 'unsupported-unc'],
  ])('classifies rejected OSC 7 URL %s without returning the payload', (uri, reason) => {
    expect(inspectShellCwd(uri, windows)).toEqual({ ok: false, reason });
  });
});

describe('live terminal session', () => {
  it('closes a command with an unknown exit without publishing timing or duplicating boundaries', () => {
    let nextId = 0;
    const tracker = new TerminalLiveState(unix, 'outer', true, vi.fn(), undefined, () => ++nextId);
    const boundaries = tracker.accept(
      prompt('/live') + marker('B') + marker('C') + marker('C') + marker('D') + marker('D;9') + prompt('/next'),
      PTY_DATA_SOURCE.live,
    );
    expect(boundaries.map(({ kind, id }) => [kind, id])).toEqual([
      ['B', 1], ['C', 1], ['D', 1], ['B', 2],
    ]);
    expect(boundaries[2]).toMatchObject({ exitCode: undefined, durationMs: undefined });
    expect(tracker.snapshot()).toMatchObject({ phase: 'input', cwd: '/next' });
    expect(tracker.snapshot().lastCommand).toBeUndefined();
  });

  it('pairs only complete live markers and ignores replay even when it supplies the missing start', () => {
    let now = 100;
    const publish = vi.fn();
    const tracker = new TerminalLiveState(unix, 'outer', true, publish, () => now);
    tracker.accept(prompt('/replayed') + marker('C'), PTY_DATA_SOURCE.replay);
    tracker.accept(marker('D;0'), PTY_DATA_SOURCE.live);
    expect(publish).not.toHaveBeenCalled();
    // Split OSC and ST across arbitrary PTY reads.
    for (const char of prompt('/live')) tracker.accept(char, PTY_DATA_SOURCE.live);
    tracker.accept(marker('C'), PTY_DATA_SOURCE.replay);
    tracker.accept(marker('D;1'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot().lastCommand).toBeUndefined();
    tracker.accept(prompt('/current') + marker('C'), PTY_DATA_SOURCE.live);
    now = 223;
    tracker.accept('\x1b]133;D;7;aid=outer\x1b', PTY_DATA_SOURCE.live);
    expect(tracker.snapshot().phase).toBe('running');
    tracker.accept('\\' + prompt('/after'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot()).toMatchObject({
      phase: 'input', timing: 'command-start', cwd: '/after', lastCommand: { startedAt: 100, endedAt: 223, exitCode: 7 },
    });
  });

  it('ignores foreign cwd and a nested shell that reports the same hostname', () => {
    const tracker = new TerminalLiveState(unix, 'outer', true, vi.fn());
    tracker.accept(marker('A') + cwd('/wrong', 'remote.example') + marker('B'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot().cwd).toBeUndefined();
    tracker.accept(marker('D') + prompt('/outer') + marker('C'), PTY_DATA_SOURCE.live);
    tracker.accept(marker('D;7', 'inner') + marker('A', 'inner') + cwd('/nested') + marker('B', 'inner'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot().cwd).toBe('/outer');
    expect(tracker.snapshot().phase).toBe('running');
    tracker.accept(marker('D;0') + prompt('/back'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot().cwd).toBe('/back');
  });

  it('suppresses controls inside alternate screen and tmux passthrough', () => {
    const tracker = new TerminalLiveState(unix, 'outer', true, vi.fn());
    tracker.accept(prompt('/outer') + marker('C'), PTY_DATA_SOURCE.live);
    tracker.accept('\x1b[?1049h' + prompt('/tui') + marker('D;0') + '\x1b[?1049l', PTY_DATA_SOURCE.live);
    const wrapped = (prompt('/nested') + marker('D;0')).replaceAll('\x1b', '\x1b\x1b');
    tracker.accept('\x1bPtmux;' + wrapped + '\x1b\\', PTY_DATA_SOURCE.live);
    expect(tracker.snapshot().cwd).toBe('/outer');
    tracker.accept(marker('D;0') + prompt('/back'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot().cwd).toBe('/back');
    expect(tracker.snapshot().lastCommand).toBeUndefined();
  });

  it('supports cwd-only shells without fabricating duration or keeping a stale cwd at a provider prompt', () => {
    const tracker = new TerminalLiveState(windows, 'outer', false, vi.fn());
    tracker.accept(prompt('/C:/work') + marker('C') + marker('D;3') + marker('A') + marker('B'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot()).toMatchObject({ phase: 'input', timing: 'unavailable', lastExitCode: 3 });
    expect(tracker.snapshot().cwd).toBeUndefined();
    expect(tracker.snapshot().lastCommand).toBeUndefined();
  });

  it('discards oversized OSC frames without treating their nested escapes as commands', () => {
    const tracker = new TerminalLiveState(unix, 'outer', true, vi.fn());
    tracker.accept('\x1b]7;' + 'x'.repeat(9000) + marker('A') + marker('B'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot()).toEqual({ phase: 'waiting', timing: 'unavailable' });
    tracker.accept(prompt('/live'), PTY_DATA_SOURCE.live);
    expect(tracker.snapshot().cwd).toBe('/live');
  });
});
