import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getAvailableTypes } from './index';
import { wrapPty } from './wrap-pty';

// Mock node-pty so we can spy on spawn args without actually forking a shell.
vi.mock('node-pty', () => ({
  spawn: vi.fn(() => ({
    onData: () => ({ dispose: () => {} }),
    onExit: () => ({ dispose: () => {} }),
    write: () => {},
    resize: () => {},
    kill: () => {},
  })),
}));
vi.mock('../ssh-control', () => ({
  getControlPath: () => '/tmp/shelf-test-control',
  checkConnection: () => true,
  getKnownHostsPath: () => '/tmp/shelf-test-known-hosts',
}));
vi.mock('./terminal-executable', async importOriginal => ({
  ...await importOriginal<typeof import('./terminal-executable')>(),
  resolveLocalWindowsShell: () => 'pwsh.exe',
  findWindowsExecutable: (executable: string) => executable === 'pwsh.exe'
    ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    : executable,
}));
import {
  makePrefix, parseUploadPrefix, sanitizeFilename, shellSingleQuote,
  assertSafeCwd, buildPaths, buildGitignoreGuardCmd, normalizeCwd,
} from './file-utils';

// ── getAvailableTypes ──

describe('getAvailableTypes', () => {
  it('includes local, ssh, docker on non-win32', () => {
    // Current platform is macOS in test env
    if (process.platform !== 'win32') {
      const types = getAvailableTypes();
      expect(types).toContain('local');
      expect(types).toContain('ssh');
      expect(types).toContain('docker');
      expect(types).not.toContain('wsl');
    }
  });
});

// ── wrapPty ──

describe('wrapPty', () => {
  function makeFakePty() {
    const dataCallbacks: Array<(data: string) => void> = [];
    const exitCallbacks: Array<(info: { exitCode: number }) => void> = [];
    return {
      pty: {
        onData(cb: (data: string) => void) {
          dataCallbacks.push(cb);
          return { dispose: () => { const i = dataCallbacks.indexOf(cb); if (i >= 0) dataCallbacks.splice(i, 1); } };
        },
        onExit(cb: (info: { exitCode: number }) => void) {
          exitCallbacks.push(cb);
          return { dispose: () => { const i = exitCallbacks.indexOf(cb); if (i >= 0) exitCallbacks.splice(i, 1); } };
        },
        write: vi.fn(),
        resize: vi.fn(),
        kill: vi.fn(),
      } as any,
      emitData(data: string) { dataCallbacks.forEach((cb) => cb(data)); },
      emitExit(exitCode: number) { exitCallbacks.forEach((cb) => cb({ exitCode })); },
    };
  }

  it('forwards write to underlying pty', () => {
    const { pty } = makeFakePty();
    const shell = wrapPty(pty);
    shell.write('hello');
    expect(pty.write).toHaveBeenCalledWith('hello');
  });

  it('forwards resize to underlying pty', () => {
    const { pty } = makeFakePty();
    const shell = wrapPty(pty);
    shell.resize(120, 40);
    expect(pty.resize).toHaveBeenCalledWith(120, 40);
  });

  it('forwards kill to underlying pty', () => {
    const { pty } = makeFakePty();
    const shell = wrapPty(pty);
    shell.kill();
    expect(pty.kill).toHaveBeenCalled();
  });

  it('relays onData events', () => {
    const { pty, emitData } = makeFakePty();
    const shell = wrapPty(pty);
    const received: string[] = [];
    shell.onData((data) => received.push(data));
    emitData('foo');
    emitData('bar');
    expect(received).toEqual(['foo', 'bar']);
  });

  it('relays onExit with flattened exitCode', () => {
    const { pty, emitExit } = makeFakePty();
    const shell = wrapPty(pty);
    const codes: number[] = [];
    shell.onExit((code) => codes.push(code));
    emitExit(42);
    expect(codes).toEqual([42]);
  });

  it('dispose stops relaying events', () => {
    const { pty, emitData } = makeFakePty();
    const shell = wrapPty(pty);
    const received: string[] = [];
    const disposable = shell.onData((data) => received.push(data));
    emitData('before');
    disposable.dispose();
    emitData('after');
    expect(received).toEqual(['before']);
  });
});

// ── LocalUnixConnector shell-history isolation ──
// Regression: every tab used to inherit the user's ~/.zsh_history (shared),
// causing cross-tab + cross-project history pollution. We now override
// HISTFILE per spawn so each shell process keeps its own in-memory history
// without persisting / sharing.

describe('LocalUnixConnector createShell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('overrides HISTFILE to /dev/null in spawned shell env', async () => {
    if (process.platform === 'win32') return; // unix-only connector
    const pty = await import('node-pty');
    const { LocalUnixConnector } = await import('./local/unix');
    const connector = new LocalUnixConnector();
    connector.createShell('/tmp');
    expect(pty.spawn).toHaveBeenCalledTimes(1);
    const spawnArgs = (pty.spawn as any).mock.calls[0];
    const env = spawnArgs[2].env as Record<string, string>;
    expect(env.HISTFILE).toBe('/dev/null');
  });

  it('merges project env into the pty env, HISTFILE staying Shelf-owned', async () => {
    if (process.platform === 'win32') return;
    const pty = await import('node-pty');
    const { LocalUnixConnector } = await import('./local/unix');
    new LocalUnixConnector().createShell('/tmp', { GH_TOKEN: 'abc' });
    const env = (pty.spawn as any).mock.calls[0][2].env as Record<string, string>;
    expect(env.GH_TOKEN).toBe('abc');
    expect(env.HISTFILE).toBe('/dev/null');
  });

  it('applies the required BROWSER after project env', async () => {
    if (process.platform === 'win32') return;
    const pty = await import('node-pty');
    const { LocalUnixConnector } = await import('./local/unix');
    new LocalUnixConnector().createShell(
      '/tmp',
      { BROWSER: '/tmp/project-browser' },
      { BROWSER: '/opt/shelf/shelf-browser' },
    );
    const env = (pty.spawn as any).mock.calls[0][2].env as Record<string, string>;
    expect(env.BROWSER).toBe('/opt/shelf/shelf-browser');
  });

  it('applies the required BROWSER to a local Windows shell environment', async () => {
    const pty = await import('node-pty');
    const { LocalWin32Connector } = await import('./local/win32');
    new LocalWin32Connector().createShell(
      '/tmp',
      { BROWSER: 'project-browser.cmd' },
      { BROWSER: 'C:\\Shelf\\shelf-browser.cmd' },
    );
    const env = (pty.spawn as any).mock.calls[0][2].env as Record<string, string>;
    expect(env.BROWSER).toBe('C:\\Shelf\\shelf-browser.cmd');
  });
});

// ── Project-env injection into remote createShell commands ──
// docker/ssh/wsl inject via an `export …` prefix on the launched command,
// because the pty `env` only reaches the LOCAL ssh/docker client, not the
// remote shell.

describe('remote connector createShell env injection', () => {
  beforeEach(() => vi.clearAllMocks());

  it('docker prepends an export prefix inside the container command', async () => {
    const pty = await import('node-pty');
    const { DockerConnector } = await import('./docker');
    new DockerConnector('c1').createShell('/work', { GH_TOKEN: 'abc' });
    const args = (pty.spawn as any).mock.calls[0][1] as string[];
    const cmd = args[args.length - 1];
    expect(cmd).toContain("export GH_TOKEN='abc'; ");
    expect(cmd).toContain('cd '); // env prefix precedes the cd/exec
  });

  it('docker with no project env leaves the command prefix-free', async () => {
    const pty = await import('node-pty');
    const { DockerConnector } = await import('./docker');
    new DockerConnector('c1').createShell('/work');
    const args = (pty.spawn as any).mock.calls[0][1] as string[];
    expect(args[args.length - 1]).not.toContain('export ');
  });

  it('wsl prepends an export prefix', async () => {
    const pty = await import('node-pty');
    const { WSLConnector } = await import('./wsl');
    new WSLConnector('Ubuntu').createShell('/work', { FOO: 'bar' });
    const args = (pty.spawn as any).mock.calls[0][1] as string[];
    expect(args[args.length - 1]).toContain("export FOO='bar'; ");
  });

  it('ssh emits required BROWSER after project exports', async () => {
    const pty = await import('node-pty');
    const { SSHUnixConnector } = await import('./ssh/unix');
    new SSHUnixConnector({ host: 'example.com', port: 22, user: 'tester' }).createShell(
      '/work',
      { BROWSER: '/tmp/project-browser', FOO: 'bar' },
      { BROWSER: '/home/tester/.shelf/external-url/1/shelf-browser' },
    );
    const args = (pty.spawn as any).mock.calls[0][1] as string[];
    const command = args[args.length - 1];
    expect(command).not.toContain('/tmp/project-browser');
    expect(command).toContain(
      "export FOO='bar'; export BROWSER='/home/tester/.shelf/external-url/1/shelf-browser'; ",
    );
  });

  it.each([
    ['docker', async () => (await import('./docker')).DockerConnector, ['container']],
    ['wsl', async () => (await import('./wsl')).WSLConnector, ['Ubuntu']],
  ] as const)('%s emits required BROWSER after project exports', async (_name, load, args) => {
    const pty = await import('node-pty');
    const ConnectorClass = await load();
    const connector = new ConnectorClass(...args as [string]);
    connector.createShell(
      '/work',
      { BROWSER: '/tmp/project-browser', FOO: 'bar' },
      { BROWSER: "/home/tester's launcher" },
    );
    const spawnArgs = (pty.spawn as any).mock.calls[0][1] as string[];
    const command = spawnArgs[spawnArgs.length - 1];
    expect(command).not.toContain('/tmp/project-browser');
    expect(command).toContain("export FOO='bar'; export BROWSER='/home/tester'\\''s launcher'; ");
  });
});

// ── Connector PTY launch characterization ──
// These assertions intentionally lock the current executable/argv boundary before
// ConnectorRuntime and AppOS take over its composition.

describe('connector PTY launch characterization', () => {
  beforeEach(() => vi.clearAllMocks());

  it('launches local Unix as a login shell', async () => {
    if (process.platform === 'win32') return;
    const pty = await import('node-pty');
    const { LocalUnixConnector } = await import('./local/unix');

    new LocalUnixConnector().createShell('/tmp');

    const [executable, args, options] = (pty.spawn as any).mock.calls[0];
    expect(executable).toEqual(expect.any(String));
    expect(args).toEqual(['-l']);
    expect(options).toMatchObject({ name: 'xterm-256color', cols: 80, rows: 24, cwd: '/tmp' });
  });

  it('passes the Local Windows Auto result to node-pty as one executable', async () => {
    const pty = await import('node-pty');
    const { LocalWin32Connector } = await import('./local/win32');

    new LocalWin32Connector().createShell('/tmp');

    const [executable, args, options] = (pty.spawn as any).mock.calls[0];
    expect(executable).toBe('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
    expect(args).toEqual([]);
    expect(options).toMatchObject({ name: 'xterm-256color', cols: 80, rows: 24 });
  });

  it('passes the selected Windows executable and argv through AppOS to node-pty', async () => {
    const pty = await import('node-pty');
    const { createAppOS } = await import('./app-os');
    const runtime = createAppOS('win32').createRuntime({ type: 'local' });
    const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
    runtime.spawnTerminalPlan(runtime.createInterpreterLaunchPlan('/tmp', gitBash, ['-l']));
    expect(pty.spawn).toHaveBeenCalledWith(gitBash, ['-l'], expect.any(Object));
  });

  it('launches Docker through exec -it and the target sh compatibility command', async () => {
    const pty = await import('node-pty');
    const { DockerConnector } = await import('./docker');

    new DockerConnector('container-a').createShell('/work tree');

    const [executable, args] = (pty.spawn as any).mock.calls[0];
    expect(executable).toBe('docker');
    expect(args).toEqual([
      'exec', '-it', 'container-a', 'sh', '-c',
      "cd '/work tree' && exec ${SHELL:-sh}",
    ]);
  });

  it('launches WSL through the selected distro and target sh compatibility command', async () => {
    const pty = await import('node-pty');
    const { WSLConnector } = await import('./wsl');

    new WSLConnector('Ubuntu').createShell('/work tree');

    const [executable, args] = (pty.spawn as any).mock.calls[0];
    expect(executable).toBe('wsl.exe');
    expect(args).toEqual([
      '-d', 'Ubuntu', '--', 'sh', '-c',
      "cd '/work tree' && exec $SHELL",
    ]);
  });

  it('launches POSIX-app SSH with ControlMaster and the target login shell command', async () => {
    const pty = await import('node-pty');
    const { SSHUnixConnector } = await import('./ssh/unix');

    new SSHUnixConnector({ host: 'example.com', port: 2222, user: 'tester' }).createShell('/work tree');

    const [executable, args] = (pty.spawn as any).mock.calls[0];
    expect(executable).toBe('ssh');
    expect(args).toEqual(expect.arrayContaining([
      '-o', 'ControlMaster=auto',
      '-o', 'ControlPath=/tmp/shelf-test-control',
      '-p', '2222', 'tester@example.com',
      '-t', "cd '/work tree' && exec $SHELL -l",
    ]));
  });
});

// ── file-utils (these duplicate some file-transfer.test.ts coverage but ──
// ── verify the canonical source in connector/file-utils.ts)               ──

describe('file-utils', () => {
  describe('makePrefix', () => {
    it('returns a non-empty string', () => {
      expect(makePrefix().length).toBeGreaterThan(0);
    });

    it('produces unique prefixes on consecutive calls', () => {
      const a = makePrefix();
      const b = makePrefix();
      expect(a).not.toBe(b);
    });
  });

  describe('parseUploadPrefix', () => {
    it('parses a valid prefix', () => {
      const prefix = makePrefix();
      const name = `${prefix}-test.txt`;
      const ts = parseUploadPrefix(name);
      expect(ts).toBeTypeOf('number');
      expect(ts).toBeGreaterThan(0);
    });

    it('returns null for non-shelf filenames', () => {
      expect(parseUploadPrefix('readme.md')).toBeNull();
      expect(parseUploadPrefix('short-x.txt')).toBeNull();
    });
  });

  describe('sanitizeFilename', () => {
    it('strips path separators', () => {
      expect(sanitizeFilename('a/b\\c')).toBe('a_b_c');
    });
    it('replaces empty/dot names with "file"', () => {
      expect(sanitizeFilename('')).toBe('file');
      expect(sanitizeFilename('.')).toBe('file');
      expect(sanitizeFilename('..')).toBe('file');
    });
  });

  describe('shellSingleQuote', () => {
    it('wraps in single quotes', () => {
      expect(shellSingleQuote('hello')).toBe("'hello'");
    });
    it('escapes embedded single quotes', () => {
      expect(shellSingleQuote("it's")).toBe("'it'\\''s'");
    });
  });

  describe('assertSafeCwd', () => {
    it('throws on empty cwd', () => {
      expect(() => assertSafeCwd('')).toThrow('empty');
    });
    it('throws on root cwd', () => {
      expect(() => assertSafeCwd('/')).toThrow('root');
    });
    it('accepts normal paths', () => {
      expect(() => assertSafeCwd('/home/user/project')).not.toThrow();
    });
  });

  describe('buildPaths', () => {
    it('returns remoteDir and remotePath under .tmp/shelf', () => {
      const { remoteDir, remotePath } = buildPaths('/home/user', 'test.png');
      expect(remoteDir).toBe('/home/user/.tmp/shelf');
      expect(remotePath).toMatch(/^\/home\/user\/\.tmp\/shelf\/[a-z0-9]+-test\.png$/);
    });
  });

  describe('buildGitignoreGuardCmd', () => {
    it('includes mkdir and the non-clobber gitignore guard', () => {
      const cmd = buildGitignoreGuardCmd('/home/u');
      expect(cmd).toContain('mkdir -p');
      expect(cmd).toContain('.gitignore');
      expect(cmd).toContain('[ -f');
    });
  });

  describe('normalizeCwd', () => {
    it('strips trailing slashes', () => {
      expect(normalizeCwd('/home/user/')).toBe('/home/user');
      expect(normalizeCwd('/home/user')).toBe('/home/user');
    });
  });
});
