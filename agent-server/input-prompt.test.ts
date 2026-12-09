import { expect, it } from 'vitest';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
import { inputPromptForDispatch, modelInputPrompt } from './input-prompt';

it('adds shell results to model text while preserving canonical input and native commands', () => {
  const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: 'Read @notes.txt' });
  if (!built.ok) throw new Error(built.error);
  const shellResults = [{ command: 'exit 7', output: 'shell output', exitCode: 7 }];
  const input = { prompt: built.message.content, inputMessage: built.message, shellResults };
  expect(modelInputPrompt(input)).toContain(JSON.stringify(shellResults));
  expect(input.inputMessage.content).toBe('Read @notes.txt');
  expect(modelInputPrompt(input, '/help')).toBe('/help');
});

it('normalizes padded commands at dispatch without trimming ordinary text or changing the message', () => {
  const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: '  original text\n' });
  if (!built.ok) throw new Error(built.error);
  const input = { prompt: built.message.content, inputMessage: built.message };
  expect(inputPromptForDispatch({ ...input, prompt: '  /model new  ' })).toBe('/model new');
  expect(inputPromptForDispatch(input)).toBe('  original text\n');
  expect(input.inputMessage.content).toBe('  original text\n');
  expect(inputPromptForDispatch({ prompt: '/help\n' })).toBe('/help\n');
});
