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
