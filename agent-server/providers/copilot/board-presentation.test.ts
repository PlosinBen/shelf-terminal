import { describe, expect, it } from 'vitest';
import { createToolMetaCarry } from '../acp/translate';
import { translateBoardPresentation } from './board-presentation';

describe('Copilot board post presentation', () => {
  it.each(['completed', 'failed'] as const)('correlates the Shelf tool across a partial %s update', status => {
    const carry = createToolMetaCarry();
    const start = carry({
      sessionUpdate: 'tool_call', toolCallId: 'board', title: 'shelf-post_board_message', kind: 'other', status: 'pending',
    });
    expect(translateBoardPresentation(start)).toEqual([]);
    expect(translateBoardPresentation(carry({ sessionUpdate: 'tool_call_update', toolCallId: 'board', status })))
      .toEqual(status === 'failed' ? [expect.objectContaining({ msgId: 'board', errorMessage: 'Board message could not be saved' })] : []);
  });

  it('leaves tools from other servers visible', () => {
    expect(translateBoardPresentation({
      sessionUpdate: 'tool_call', toolCallId: 'external', title: 'external-post_board_message', kind: 'other', status: 'pending',
    })).toBeUndefined();
  });
});
