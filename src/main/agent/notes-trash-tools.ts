import { NOTES_TRASH_MCP } from '@shared/notes-trash';
import { noteTrashTargetSchema } from '@shared/notes-trash-schema';
import { getProjectsRepository } from '../projects/repository-provider';
import { getNotesTrashRepository, resolveNotesTrashRoot } from '../records/notes-trash-service';
import type { AppToolContext } from './app-tool';
import { requireDelegationRuntime } from './delegation-runtime';

export function runNotesTrashTool(restore: boolean, args: Record<string, unknown>, ctx: AppToolContext) {
  const { id, expectedRevision } = noteTrashTargetSchema.parse(args);
  const runtime = requireDelegationRuntime();
  const caller = runtime.caller(ctx);
  const root = resolveNotesTrashRoot(caller.projectId);
  const authorize = () => {
    const current = runtime.caller(ctx);
    const view = getProjectsRepository().get(current.projectId)?.agentViews[current.agentViewId];
    if (ctx.consultationId || ctx.isActive?.() === false || !view || view.role
      || runtime.service.hasIncoming(current) || runtime.service.isAutopilotWorker(current)
      || resolveNotesTrashRoot(current.projectId) !== root) {
      throw new Error('Trash mutations require a live Parent Agent');
    }
  };
  const repo = getNotesTrashRepository();
  return restore
    ? repo.restoreFromTrash(root, id, expectedRevision, authorize)
    : repo.moveToTrash(root, id, expectedRevision, authorize);
}

export const notesTrashTools = {
  [NOTES_TRASH_MCP.move.operation]: { safe: false, run: async (args: Record<string, unknown>, ctx: AppToolContext) =>
    runNotesTrashTool(false, args, ctx) },
  [NOTES_TRASH_MCP.restore.operation]: { safe: false, run: async (args: Record<string, unknown>, ctx: AppToolContext) =>
    runNotesTrashTool(true, args, ctx) },
};
