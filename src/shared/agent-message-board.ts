export const BOARD_SCOPE = { PROJECT: 'project', APP: 'app' } as const;
export const RECORD_ORIGIN = { USER: 'user', AGENT: 'agent' } as const;
export const BOARD_OP = { POST: 'board.post', LIST: 'board.list', GET: 'board.get' } as const;
export const BOARD_TOOL = { POST: 'post_board_message', LIST: 'list_board_messages', GET: 'get_board_message' } as const;
export type BoardSource = { projectId: string; sessionId: string; viewId?: string };
interface RecordFields {
  id: string;
  category: string;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}
export type UserRecord = RecordFields & {
  origin: typeof RECORD_ORIGIN.USER;
  scope: typeof BOARD_SCOPE.PROJECT;
  source: { projectId: string };
  isDone: boolean;
  images: string[];
};
export type AgentRecord = RecordFields & {
  origin: typeof RECORD_ORIGIN.AGENT;
  scope: typeof BOARD_SCOPE[keyof typeof BOARD_SCOPE];
  source: BoardSource;
};
export type BoardRecord = UserRecord | AgentRecord;
export type BoardSummary = Omit<BoardRecord, 'body'>;
