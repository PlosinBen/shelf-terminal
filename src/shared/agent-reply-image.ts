export interface AgentReplyImage {
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
  pixels: number;
}

export const AGENT_REPLY_IMAGE_CONCURRENCY = 4;
