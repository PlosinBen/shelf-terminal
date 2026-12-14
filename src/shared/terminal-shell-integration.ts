export const SHELL_OSC = { cwd: '7', command: '133' } as const;
export const SHELL_COMMAND = { prompt: 'A', input: 'B', start: 'C', end: 'D' } as const;
export const PTY_DATA_SOURCE = { live: 'live', replay: 'replay' } as const;
export const PTY_SHELL_STATE_SOURCE = { live: 'live', snapshot: 'snapshot' } as const;
export const TERMINAL_COMMAND_LIMIT = 10_000;
export const TERMINAL_SELECTION_DRAFT_ACTION = 'terminalSelectionToAgentDraft';

export const TERMINAL_JUMP_ACTION = {
  previous: 'terminalPreviousCommand',
  next: 'terminalNextCommand',
  failure: 'terminalPreviousFailedCommand',
} as const;

/** Offset immediately after the OSC terminator, relative to the data payload. */
export type TerminalBoundary =
  | { kind: typeof SHELL_COMMAND.input; offset: number; id: number; cwd?: string }
  | { kind: typeof SHELL_COMMAND.start; offset: number; id: number }
  | { kind: typeof SHELL_COMMAND.end; offset: number; id: number; exitCode?: number; durationMs?: number };

export type PtyDataSource = typeof PTY_DATA_SOURCE[keyof typeof PTY_DATA_SOURCE];
export type ShellCommandMarker = (
  | { kind: typeof SHELL_COMMAND.prompt | typeof SHELL_COMMAND.input | typeof SHELL_COMMAND.start }
  | { kind: typeof SHELL_COMMAND.end; exitCode?: number }
) & { aid?: string };

export function parseShellCommand(body: string): ShellCommandMarker | undefined {
  const match = /^([ABCD])(?:;(-?\d{1,10}))?(?:;aid=([a-zA-Z0-9_.-]{1,64}))?$/.exec(body);
  if (!match || match[0] !== body) return undefined;
  const [, kind, rawStatus, aid] = match;
  const identity = aid ? { aid } : {};
  if (kind === SHELL_COMMAND.prompt || kind === SHELL_COMMAND.input || kind === SHELL_COMMAND.start) {
    return rawStatus === undefined ? { kind, ...identity } : undefined;
  }
  if (rawStatus === undefined) return { kind: SHELL_COMMAND.end, ...identity };
  const exitCode = Number(rawStatus);
  if (exitCode < -0x80000000 || exitCode > 0x7fffffff) return undefined;
  return { kind: SHELL_COMMAND.end, exitCode, ...identity };
}

export interface ShellCwdTarget {
  readonly hostname: string;
  readonly platform: 'unix' | 'windows';
}

export function shellHostname(value: string): string | undefined {
  return /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(value) && !value.includes('..')
    ? value.toLowerCase()
    : undefined;
}

export const SHELL_OSC_MAX_BODY = 8192;

export type ShellCwdRejection =
  | 'invalid-uri' | 'invalid-authority' | 'cross-host' | 'invalid-encoding'
  | 'control-character' | 'query-or-fragment' | 'unsupported-unc' | 'invalid-windows-path';

export function parseShellCwd(uri: string, target: ShellCwdTarget): string | undefined {
  const result = inspectShellCwd(uri, target);
  return result.ok ? result.cwd : undefined;
}

/** Preserve a target path verbatim after one decoding pass. */
export function inspectShellCwd(uri: string, target: ShellCwdTarget):
  { ok: true; cwd: string } | { ok: false; reason: ShellCwdRejection } {
  if (uri.length > SHELL_OSC_MAX_BODY) return { ok: false, reason: 'invalid-uri' };
  if (/[\p{Cc}\p{Cf}]/u.test(uri)) return { ok: false, reason: 'control-character' };
  if (/[?#]/.test(uri)) return { ok: false, reason: 'query-or-fragment' };
  const match = /^file:\/\/([^/]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)$/.exec(uri);
  if (!match) return { ok: false, reason: 'invalid-uri' };
  const hostname = shellHostname(match[1]);
  if (!hostname) return { ok: false, reason: 'invalid-authority' };
  if (hostname !== shellHostname(target.hostname)) return { ok: false, reason: 'cross-host' };
  let pathname: string;
  try {
    pathname = decodeURIComponent(match[2]);
  } catch {
    return { ok: false, reason: 'invalid-encoding' };
  }
  if (/[\p{Cc}\p{Cf}]/u.test(pathname)) return { ok: false, reason: 'control-character' };
  if (pathname.startsWith('//')) return { ok: false, reason: 'unsupported-unc' };
  if (target.platform === 'unix') return { ok: true, cwd: pathname };
  if (/^\/[\\/]{2}/.test(pathname)) return { ok: false, reason: 'unsupported-unc' };
  if (!/^\/[A-Za-z]:\//.test(pathname) || /[\\:*?"<>|]/.test(pathname.slice(3))) {
    return { ok: false, reason: 'invalid-windows-path' };
  }
  return { ok: true, cwd: pathname.slice(1).replaceAll('/', '\\') };
}

export interface LiveShellState {
  readonly phase: 'waiting' | 'prompt' | 'input' | 'running' | 'unavailable';
  readonly timing: 'command-start' | 'unavailable';
  readonly cwd?: string;
  readonly lastExitCode?: number;
  /** Values from the main process's monotonic clock. */
  readonly startedAt?: number;
  readonly lastCommand?: {
    readonly startedAt: number;
    readonly endedAt: number;
    readonly exitCode: number;
  };
}

export interface PtyShellStatePayload {
  readonly tabId: string;
  readonly aid: string;
  readonly state: LiveShellState;
  readonly source: typeof PTY_SHELL_STATE_SOURCE[keyof typeof PTY_SHELL_STATE_SOURCE];
}
