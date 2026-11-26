export const BOARD_SCOPE = { PROJECT: 'project', APP: 'app' } as const;
export const BOARD_OP = { POST: 'board.post', LIST: 'board.list', GET: 'board.get' } as const;
export const BOARD_TOOL = { POST: 'post_board_message', LIST: 'list_board_messages', GET: 'get_board_message' } as const;
export type { BoardSource, BoardRecord, BoardSummary } from './agent-message-board-schema';
