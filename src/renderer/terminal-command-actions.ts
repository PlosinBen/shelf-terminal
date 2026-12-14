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
  return boundTerminalDraft([
    `Directory: ${block.cwd ?? 'Unavailable'}`,
    `Command: ${block.command ?? '[Unavailable]'}`,
    `Exit code: ${block.exitCode}`,
    `Output:\n${block.output ?? '[Incomplete output]'}`,
  ].join('\n'));
}

export function terminalSelectionDraftPreview(selection: string, cwd: string) {
  return boundTerminalDraft(`Directory: ${cwd}\nSelection:\n${selection}`);
}

function boundTerminalDraft(raw: string) {
  const text = raw.replace(/[\p{Cc}\p{Cf}]/gu, character => character === '\n' || character === '\t' ? character : '');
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

type TerminalSelection = {
  hasSelection(): boolean;
  getSelection(): string;
};

export function terminalSelectionText(term: TerminalSelection): string {
  return term.hasSelection() ? term.getSelection() : '';
}

export function terminalContextSelection(term: TerminalSelection & { modes: { mouseTrackingMode: string } }, shift: boolean): string {
  return shift || term.modes.mouseTrackingMode === 'none' ? terminalSelectionText(term) : '';
}

export function terminalSelectionShortcutAllowed(
  event: Pick<KeyboardEvent, 'defaultPrevented' | 'isComposing' | 'keyCode' | 'repeat'>,
  overlayOpen: boolean,
): boolean {
  return !overlayOpen && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && !event.repeat;
}

export function editableAgentTargets<T extends { id: string; type?: string }>(
  projectId: string,
  project: { id: string; tabs: readonly T[] } | null | undefined,
  canEdit: (id: string) => boolean,
): T[] {
  if (project?.id !== projectId) return [];
  return project.tabs.filter(tab => tab.type === 'agent' && canEdit(tab.id));
}
