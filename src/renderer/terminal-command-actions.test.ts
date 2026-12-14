import { expect, it, vi } from 'vitest';
import { appendComposerText, composerDrafts, subscribeComposerDraft, updateComposerDraft } from './project-window-state';
import {
  canRecallTerminalCommand, editableAgentTargets, terminalDraftBytes, terminalDraftPreview, TERMINAL_DRAFT_MAX_BYTES,
  terminalContextSelection, terminalSelectionDraftPreview, terminalSelectionShortcutAllowed,
} from './terminal-command-actions';
import { DEFAULT_KEYBINDINGS } from '@shared/defaults';
import { TERMINAL_SELECTION_DRAFT_ACTION } from '@shared/terminal-shell-integration';

const emptyPrompt = { complete: true, interactive: true, empty: true };

it('allows only a complete single line at an interactive empty prompt', () => {
  expect(canRecallTerminalCommand("printf 'hello world'", emptyPrompt)).toBe(true);
  for (const text of [undefined, '', ' ', 'first\nsecond', 'a\rb', 'a\tb', 'a\u2028b', 'a\x1bb', 'a\u202Eb']) {
    expect(canRecallTerminalCommand(text, emptyPrompt)).toBe(false);
  }
  for (const condition of ['complete', 'interactive', 'empty'] as const) {
    expect(canRecallTerminalCommand('echo foo', { ...emptyPrompt, [condition]: false })).toBe(false);
  }
});

it('selects only editable Agent tabs within the source project', () => {
  const project = { id: 'same', tabs: [
    { id: 'shell', type: 'terminal' }, { id: 'readonly', type: 'agent' }, { id: 'ready', type: 'agent' },
  ] };
  expect(editableAgentTargets('same', project, id => id !== 'readonly')).toEqual([project.tabs[2]]);
  expect(editableAgentTargets('same', project, () => false)).toEqual([]);
  expect(editableAgentTargets('other', project, () => true)).toEqual([]);
});

it('caps the complete draft in UTF-8 bytes and marks the truncation', () => {
  const draft = terminalDraftPreview({
    cwd: '/workspace', command: 'echo ok', exitCode: 1, output: 'ok\x1b\n' + '台😀'.repeat(6000),
  });
  expect(draft.text).toMatch(/^Directory: \/workspace\nCommand: echo ok\nExit code: 1\nOutput:\nok\n/);
  expect(draft.text).not.toContain('\ufffd');
  expect(draft.text.endsWith('\n[Terminal context truncated]')).toBe(true);
  expect(draft.truncated).toBe(true);
  expect(terminalDraftBytes(draft.text)).toBeLessThanOrEqual(TERMINAL_DRAFT_MAX_BYTES);
  expect(terminalDraftPreview({ cwd: '台'.repeat(6000), exitCode: 0 }).truncated).toBe(true);
});

it('formats the visible selection with its directory and applies the shared UTF-8 limit', () => {
  expect(terminalSelectionDraftPreview('line\n\tnext\x07', '/live')).toEqual({
    text: 'Directory: /live\nSelection:\nline\n\tnext',
    truncated: false,
  });
  const draft = terminalSelectionDraftPreview('😀'.repeat(5000), '/project');
  expect(draft.text).toMatch(/^Directory: \/project\nSelection:\n😀+\n\[Terminal context truncated\]$/u);
  expect(draft.truncated).toBe(true);
  expect(TERMINAL_DRAFT_MAX_BYTES - terminalDraftBytes(draft.text)).toBeLessThan(4);
  expect(terminalDraftBytes(draft.text)).toBeLessThanOrEqual(TERMINAL_DRAFT_MAX_BYTES);
});

it('allows the selection menu only for nonempty selection and respects TUI mouse tracking unless Shift is held', () => {
  const term = {
    hasSelection: vi.fn(() => false),
    getSelection: vi.fn(() => 'selected'),
    modes: { mouseTrackingMode: 'none' },
  };
  expect(terminalContextSelection(term, false)).toBe('');
  expect(term.getSelection).not.toHaveBeenCalled();
  term.hasSelection.mockReturnValue(true);
  term.getSelection.mockReturnValueOnce('');
  expect(terminalContextSelection(term, false)).toBe('');
  expect(terminalContextSelection(term, false)).toBe('selected');
  term.modes.mouseTrackingMode = 'any';
  expect(terminalContextSelection(term, false)).toBe('');
  expect(terminalContextSelection(term, true)).toBe('selected');
});

it('leaves the selection shortcut unbound and ignores composition, repeats and open overlays', () => {
  expect(DEFAULT_KEYBINDINGS[TERMINAL_SELECTION_DRAFT_ACTION]).toBe('');
  const event = { defaultPrevented: false, isComposing: false, repeat: false, keyCode: 0 };
  expect(terminalSelectionShortcutAllowed(event, false)).toBe(true);
  expect(terminalSelectionShortcutAllowed(event, true)).toBe(false);
  expect(terminalSelectionShortcutAllowed({ ...event, isComposing: true }, false)).toBe(false);
  expect(terminalSelectionShortcutAllowed({ ...event, keyCode: 229 }, false)).toBe(false);
  expect(terminalSelectionShortcutAllowed({ ...event, repeat: true }, false)).toBe(false);
  expect(terminalSelectionShortcutAllowed({ ...event, defaultPrevented: true }, false)).toBe(false);
});

it('publishes an append to the mounted composer and keeps its attachments', () => {
  const id = 'draft-append';
  const file = { kind: 'file' as const, path: '/file', name: 'file', displayPath: 'file', mimeType: 'text/plain', size: 1 };
  const image = { previewUrl: 'data:image/png;base64,AA==', attachment: { ...file, kind: 'image' as const } };
  updateComposerDraft(id, 'input', 'Original text');
  updateComposerDraft(id, 'files', [file]);
  updateComposerDraft(id, 'images', [image]);
  const notified = vi.fn();
  const unsubscribe = subscribeComposerDraft(id, notified);
  appendComposerText(id, 'Reviewed text');
  expect(composerDrafts.get(id)).toEqual({ input: 'Original text\n\nReviewed text', files: [file], images: [image] });
  expect(notified).toHaveBeenCalledOnce();
  unsubscribe();
  composerDrafts.delete(id);
});
