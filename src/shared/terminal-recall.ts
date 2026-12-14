export interface TerminalRecallInput {
  tabId: string;
  promptId: number;
  command: string;
}

export const TERMINAL_RECALL_MAX_CHARS = 8192;

export function hasCommandControls(command: string): boolean {
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(command);
}

export function isRecallableCommand(command: string): boolean {
  return command.length <= TERMINAL_RECALL_MAX_CHARS && !!command.trim() && !hasCommandControls(command);
}
