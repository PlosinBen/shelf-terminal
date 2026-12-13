import { z } from 'zod';

const id = z.string().min(1);
const tab = z.object({ tabId: id });
const parent = z.object({ parent: z.object({ projectId: id, agentViewId: id }), delegationId: id });
const base = z.object({ key: id, projectId: id, title: z.string().max(512), detail: z.string().max(1024) });
const blocker = z.union([
  base.extend({ kind: z.enum(['permission', 'picker', 'reconnect']), destination: tab }),
  base.extend({ kind: z.literal('worker'), destination: z.union([tab, parent]) }),
]);
export const attentionReport = z.object({
  items: z.array(blocker), handoff: z.object({ projectId: id, token: z.number().int() }).optional(),
});
