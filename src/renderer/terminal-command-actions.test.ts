import { expect, it, vi } from 'vitest';
import { appendComposerText, composerDrafts, subscribeComposerDraft, updateComposerDraft } from './project-window-state';
import {
  canRecallTerminalCommand, editableAgentTargets, terminalDraftBytes, terminalDraftPreview, TERMINAL_DRAFT_MAX_BYTES,
} from './terminal-command-actions';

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
