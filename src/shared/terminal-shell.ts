export const LOCAL_WINDOWS_TERMINAL_SHELL = {
  auto: 'auto',
  pwsh: 'pwsh',
  powershell: 'powershell',
  cmd: 'cmd',
} as const;

export type LocalWindowsTerminalShell =
  typeof LOCAL_WINDOWS_TERMINAL_SHELL[keyof typeof LOCAL_WINDOWS_TERMINAL_SHELL];

export function validLocalWindowsTerminalShell(value: unknown): value is LocalWindowsTerminalShell {
  return Object.values(LOCAL_WINDOWS_TERMINAL_SHELL).some(shell => shell === value);
}

/** Whitespace-only means default. Preserve the spelling of an executable path. */
export function normalizeProjectTerminalShell(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error('Terminal Shell must be a string');
  return value.trim() ? value : undefined;
}
