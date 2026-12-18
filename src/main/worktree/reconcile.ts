import { orphanProjects } from '@shared/projects';
import { sameWorktreeBaseline } from '../projects/projects-repository';
import { repoLockKey } from './repo-lock';
import { isDeepStrictEqual } from 'node:util';
import { createConnector } from '../connector';
import { TargetFactsResolver, TARGET_OS } from '../connector/target-facts';
import { WorktreeProbe } from '../connector/worktree-probe';
import { getProjectsRepository } from '../projects/repository-provider';
import { buildWorktreeChildConfig } from '@shared/worktree-child-config';
import { isWorktreeUnavailable, WorktreeAvailability, WorktreeScanOutcome, type WorktreeIdentity, type WorktreeScanResult } from '@shared/worktree';
import type { Project, ProjectCreateInput, StagedOrphan } from '@shared/projects';
import { log } from '@shared/logger';
import { scanWorktrees } from './scan';
import { mapWorktrees } from './mapping';

const inFlight = new Map<string, Promise<WorktreeScanResult>>();
const generations = new Map<string, number>();
const activeLifecycle = new Set<string>();
export function setWorktreeLifecycle(projectId: string, active: boolean): void {
  const project = getProjectsRepository().get(projectId);
  if (!project) throw new Error(`Unknown worktree project: ${projectId}`);
  const id = project.parentProjectId ?? project.id;
  if (active && activeLifecycle.has(id)) throw new Error('Another worktree operation is in progress');
  generations.set(id, (generations.get(id) ?? 0) + 1);
  if (active) activeLifecycle.add(id); else activeLifecycle.delete(id);
}

export function reconcileWorktrees(projectId: string, stagedOrphans?: readonly StagedOrphan[]): Promise<WorktreeScanResult> {
  const repo = getProjectsRepository();
  const source = repo.get(projectId);
  if (!source) return Promise.reject(new Error(`Unknown project: ${projectId}`));
  const id = source.parentProjectId ?? source.id;
  const running = inFlight.get(id);
  if (running) {
    if (stagedOrphans?.length) return Promise.reject(new Error('Another worktree scan is running. Rescan after it completes.'));
    return running;
  }
  const task = run(id, stagedOrphans).catch(error => {
    log.error('worktree', `scan failed mainProjectId=${id}: ${String(error)}`);
    throw error;
  }).finally(() => inFlight.delete(id));
  inFlight.set(id, task);
  return task;
}
async function run(id: string, stagedOrphans?: readonly StagedOrphan[]): Promise<WorktreeScanResult> {
  const repo = getProjectsRepository();
  const baseline = repo.getAll();
  const main = repo.get(id);
  if (!main) throw new Error(`Main project not found: ${id}`);
  if (activeLifecycle.has(id)) return { outcome: WorktreeScanOutcome.STALE };
  const generation = generations.get(id) ?? 0;
  const runtime = createConnector(main.connection);
  const target = await new TargetFactsResolver().resolve(runtime, undefined, main.cwd);
  if (!target.ok) throw new Error(`Cannot inspect target: ${JSON.stringify(target.attempts)}`);
  const probe = new WorktreeProbe(runtime, main.cwd, target.facts.targetOS === TARGET_OS.windows);
  const children = baseline.filter(child => child.parentProjectId === id);
  const snapshot = await scanWorktrees(probe, main.cwd);
  const isCurrent = () => runtime.isCurrentGeneration() && !activeLifecycle.has(id) && generation === (generations.get(id) ?? 0);
  if (!isCurrent() || !sameWorktreeBaseline(repo.getAll(), baseline)) return { outcome: WorktreeScanOutcome.STALE };
  if (!snapshot) {
    if (children.length) throw new Error('Main project is no longer a Git repository');
    if (stagedOrphans?.length) throw new Error('Cannot complete orphan cleanup without a Git worktree scan. Rescan from a Git project.');
    return { outcome: WorktreeScanOutcome.SKIPPED };
  }
  if (!stagedOrphans) {
    const orphans = orphanProjects(baseline);
    if (orphans.length) return { outcome: WorktreeScanOutcome.ORPHANS, orphanIds: orphans.map(project => project.id) };
  }
  const identities = new Map<string, WorktreeIdentity | null>();
  for (const child of children) {
    if (repoLockKey(child.connection, '') !== repoLockKey(main.connection, '')) throw new Error(`Worktree connection differs from main: ${child.id}`);
    identities.set(child.id, await probe.identity(child.cwd));
  }
  const checked = await scanWorktrees(probe, main.cwd);
  if (!checked || !isDeepStrictEqual(snapshot, checked)) throw new Error('Worktree snapshot changed during mapping; rescan to retry');
  const mapping = mapWorktrees(children, identities, snapshot.worktrees);
  const additions: ProjectCreateInput[] = mapping.additions.map(candidate => ({
    ...buildWorktreeChildConfig(main, { cwd: candidate.path, worktreeBranch: candidate.branch, baseBranch: snapshot.branch ?? undefined }),
    worktreeState: { availability: WorktreeAvailability.VALID, identity: candidate.identity },
  }));
  const projects = await repo.reconcileWorktrees(baseline, mapping.updates, additions, isCurrent, stagedOrphans);
  if (!projects) {
    log.debug('worktree', `discarded stale scan mainProjectId=${id}`);
    return { outcome: WorktreeScanOutcome.STALE };
  }
  const orphanCleanup = [];
  for (const { id } of stagedOrphans ?? []) orphanCleanup.push({ id, result: await repo.retryCleanup(id) });
  return { outcome: WorktreeScanOutcome.APPLIED, projects, ...(orphanCleanup.length ? { orphanCleanup } : {}) };
}

export async function inspectWorktreeTarget(projectId: string) {
  const repo = getProjectsRepository();
  const project = repo.get(projectId);
  if (!project?.parentProjectId || isWorktreeUnavailable(project)) throw new Error('Worktree is unavailable');
  const parent = repo.get(project.parentProjectId);
  if (!parent) throw new Error('Worktree parent is missing');
  const runtime = createConnector(project.connection);
  const target = await new TargetFactsResolver().resolve(runtime, undefined, parent.cwd);
  if (!target.ok) throw new Error(`Cannot inspect worktree target: ${JSON.stringify(target.attempts)}`);
  const windows = target.facts.targetOS === TARGET_OS.windows;
  const probe = new WorktreeProbe(runtime, parent.cwd, windows);
  const identity = await probe.identity(project.cwd);
  const parentIdentity = await probe.identity(parent.cwd);
  if (!identity || !parentIdentity || identity.commonDir !== parentIdentity.commonDir || identity.gitDir === parentIdentity.gitDir) throw new Error('Worktree identity no longer matches its parent');
  const commit = (await probe.git(project.cwd, 'rev-parse', '--verify', 'HEAD')).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('Invalid worktree HEAD');
  const branch = (await probe.git(project.cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();
  const source: import('@shared/worktree').WorktreeSource = { commit, branch: branch === 'HEAD' ? null : branch, identity };
  return { source, probe, runtime, windows };
}

export async function inspectWorktreeSource(projectId: string) {
  return (await inspectWorktreeTarget(projectId)).source;
}
