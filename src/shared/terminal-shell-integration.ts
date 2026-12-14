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

/** Preserve a target path verbatim after one decoding pass. */
export function parseShellCwd(uri: string, target: ShellCwdTarget): string | undefined {
  if (uri.length > SHELL_OSC_MAX_BODY || /[\p{Cc}\p{Cf}]/u.test(uri)) return undefined;
  const match = /^file:\/\/([^/]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)$/.exec(uri);
  if (!match) return undefined;
  const hostname = shellHostname(match[1]);
  if (!hostname || hostname !== shellHostname(target.hostname)) return undefined;
  let pathname: string;
  try {
    pathname = decodeURIComponent(match[2]);
  } catch {
    return undefined;
  }
  if (/[\p{Cc}\p{Cf}]/u.test(pathname) || pathname.startsWith('//')) return undefined;
  if (target.platform === 'unix') return pathname;
  if (!/^\/[A-Za-z]:\//.test(pathname) || /[\\:*?"<>|]/.test(pathname.slice(3))) return undefined;
  return pathname.slice(1).replaceAll('/', '\\');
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
