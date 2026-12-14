import { isRecallableCommand } from '@shared/terminal-recall';

export interface TerminalCommandText {
  command?: string;
  output?: string;
  exitCode: number;
  cwd?: string;
  durationMs?: number;
}

export function canRecallTerminalCommand(
  command: string | undefined,
  prompt: { complete: boolean; interactive: boolean; empty: boolean },
): command is string {
  return command !== undefined && prompt.complete && prompt.interactive && prompt.empty && isRecallableCommand(command);
}

export const TERMINAL_DRAFT_MAX_BYTES = 16 * 1024;
const encoder = new TextEncoder();
const truncation = '\n[Terminal context truncated]';

export function terminalDraftBytes(text: string): number {
  return encoder.encode(text).length;
}

export function terminalDraftPreview(block: TerminalCommandText) {
  const text = [
    `Directory: ${block.cwd ?? 'Unavailable'}`,
    `Command: ${block.command ?? '[Unavailable]'}`,
    `Exit code: ${block.exitCode}`,
    `Output:\n${block.output ?? '[Incomplete output]'}`,
  ].join('\n').replace(/[\p{Cc}\p{Cf}]/gu, character => character === '\n' || character === '\t' ? character : '');
  if (terminalDraftBytes(text) <= TERMINAL_DRAFT_MAX_BYTES) return { text, truncated: false };

  const budget = TERMINAL_DRAFT_MAX_BYTES - terminalDraftBytes(truncation);
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const size = terminalDraftBytes(character);
    if (bytes + size > budget) break;
    bytes += size;
    end += character.length;
  }
  return { text: text.slice(0, end) + truncation, truncated: true };
}

export function editableAgentTargets<T extends { id: string; type?: string }>(
  projectId: string,
  project: { id: string; tabs: readonly T[] } | undefined,
  canEdit: (id: string) => boolean,
): T[] {
  if (project?.id !== projectId) return [];
  return project.tabs.filter(tab => tab.type === 'agent' && canEdit(tab.id));
}
