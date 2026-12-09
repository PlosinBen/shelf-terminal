import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { z } from 'zod';
import { GIT_COMMIT_DETAIL, type GitReviewResult } from '@shared/git-review';
import { createConnector } from '../connector';
import { queryGitReview } from '../connector/git-review';
import { requireProjectOrShell } from '../project-windows';
import { getProjectsRepository } from '../projects/repository-provider';

const hash = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const path = z.string().min(1).max(32_768);
const requestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('changes') }),
  z.object({ kind: z.literal('commits') }),
  z.object({ kind: z.literal(GIT_COMMIT_DETAIL), commit: hash }),
  z.object({
    kind: z.literal('diff'),
    commit: hash.optional(),
    untracked: z.boolean().optional(),
    file: z.object({ path, previousPath: path.optional(), status: z.string().max(2) }),
  }),
]);

export function registerGitReviewHandlers() {
  ipcMain.handle(IPC.GIT_REVIEW, (event, projectId: string, request: unknown): Promise<GitReviewResult> => {
    requireProjectOrShell(event, projectId);
    const project = getProjectsRepository().get(projectId);
    if (!project) return Promise.resolve({ kind: 'notice', message: 'Select a project to view Git.' });
    const parsed = requestSchema.safeParse(request);
    if (!parsed.success) return Promise.resolve({ kind: 'notice', message: 'Invalid Git review request.' });
    return queryGitReview(createConnector(project.connection), project.cwd, parsed.data);
  });
}
