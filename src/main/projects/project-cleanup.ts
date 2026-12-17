import type { Project } from '@shared/projects';
import type { Connection } from '@shared/types';
import { removeProjectStorage } from '../project-storage';
import { createConnector } from '../connector';
import { removeTargetProjectHistory, deriveTargetHistoryPaths } from '../terminal-runner/history-path';
import { getAppInstanceId } from '../app-instance-id';
import { teardownProjectPtys } from '../pty-manager';
import { destroyProjectAgentSessions } from '../agent';
import { getAgentHistoryStore } from '../storage/agent-history-store';
import { getRecordRepository } from '../records/repository';
import { createProjectRootResolver, type ProjectIdentity } from '../records/project-root';

export interface ProjectCleanup {
  prepareRemoval?(removed: readonly Project[], projects: readonly Project[]): Promise<void>;
  commitRemoval?(removed: readonly Project[], persist: () => Promise<void>): Promise<void>;
  capture?(project: Project): void;
  cleanup(projectId: string): Promise<void>;
}

interface ProjectCleanupSnapshot {
  readonly projectId: string;
  readonly connection: Connection;
  readonly appId: string;
  readonly sessionIds: readonly string[];
  readonly projects?: readonly ProjectIdentity[];
  storageRemoved?: boolean;
}

interface ProjectCleanupDependencies {
  readonly stageAgentHistoryCleanup: (projectId: string, sessionIds: readonly string[]) => void;
  readonly clearAgentHistory: (sessionIds: readonly string[]) => void;
  readonly removeStorage: (projectId: string) => Promise<void>;
  readonly teardownProject: (projectId: string, connection: Connection) => Promise<{ confirmed: boolean; unconfirmedTabIds: string[] }>;
  readonly removeTargetHistory: typeof removeTargetProjectHistory;
  readonly createRuntime: (connection: Connection) => Pick<ReturnType<typeof createConnector>, 'homePath' | 'exec'>;
  readonly appId: () => string;
  readonly rootStorage?: {
    prepareRemoval: NonNullable<ProjectCleanup['prepareRemoval']>;
    commitRemoval?: ProjectCleanup['commitRemoval'];
    remove: (projectId: string) => Promise<void>;
  };
  readonly recordMigration?: {
    readonly getProjects: () => readonly ProjectIdentity[];
    readonly migrate: (projectId: string, projects: readonly ProjectIdentity[]) => Promise<void>;
  };
}

const DEFAULT_DEPENDENCIES: ProjectCleanupDependencies = {
  stageAgentHistoryCleanup: (projectId, sessionIds) => getAgentHistoryStore().stageProjectCleanup(projectId, sessionIds),
  clearAgentHistory: sessionIds => getAgentHistoryStore().clearSessions(sessionIds),
  removeStorage: async projectId => {
    await getRecordRepository().removeProject(projectId);
    await removeProjectStorage(projectId);
  },
  teardownProject: async (projectId, connection) => {
    await destroyProjectAgentSessions(projectId, connection);
    return teardownProjectPtys(projectId);
  },
  removeTargetHistory: removeTargetProjectHistory,
  createRuntime: createConnector,
  appId: getAppInstanceId,
};

export class ProjectHistoryCleanupError extends Error {
  readonly name = 'ProjectHistoryCleanupError';

  constructor(
    message: string,
    readonly targetPath: string,
  ) {
    super(message);
  }
}

export function createProjectCleanup(
  overrides: Partial<ProjectCleanupDependencies> = {},
): ProjectCleanup {
  const dependencies = { ...DEFAULT_DEPENDENCIES, ...overrides };
  const snapshots = new Map<string, ProjectCleanupSnapshot>();

  async function confirmStorageRemoval(projectId: string, snapshot: ProjectCleanupSnapshot | undefined) {
    const migration = dependencies.recordMigration;
    if (!migration) return;
    if (!snapshot?.projects) throw new Error(`Missing project identity for storage cleanup: ${projectId}`);
    const rootId = createProjectRootResolver(snapshot.projects)(projectId);
    if (rootId === projectId) return;

    const confirmCurrentRoot = () => {
      if (createProjectRootResolver(migration.getProjects())(rootId) !== rootId) {
        throw new Error(`Storage root changed for project ${projectId}`);
      }
    };
    confirmCurrentRoot();
    await migration.migrate(projectId, snapshot.projects);
    confirmCurrentRoot();
  }

  return {
    prepareRemoval: dependencies.rootStorage?.prepareRemoval,
    commitRemoval: dependencies.rootStorage?.commitRemoval,
    capture(project) {
      const sessionIds = Object.keys(project.agentViews);
      if (sessionIds.length) dependencies.stageAgentHistoryCleanup(project.id, sessionIds);
      snapshots.set(project.id, {
        projectId: project.id,
        connection: project.connection as Connection,
        appId: dependencies.appId(),
        sessionIds,
        projects: dependencies.recordMigration?.getProjects().map(({ id, parentProjectId }) => ({ id, parentProjectId })),
      });
    },

    async cleanup(projectId) {
      const failures: unknown[] = [];
      const snapshot = snapshots.get(projectId);
      if (snapshot) {
        let runtime: ReturnType<ProjectCleanupDependencies['createRuntime']> | undefined;
        let targetPath: string | undefined;
        try {
          runtime = dependencies.createRuntime(snapshot.connection);
          const home = await runtime.homePath();
          targetPath = deriveTargetHistoryPaths(home, snapshot.appId, snapshot.projectId).projectRoot;
        } catch (error) {
          failures.push(error);
        }
        try {
          const teardown = await dependencies.teardownProject(projectId, snapshot.connection);
          if (!teardown.confirmed) {
            throw new Error(`terminal exit unconfirmed: ${teardown.unconfirmedTabIds.join(', ')}`);
          }
          if (runtime && targetPath) {
            await dependencies.removeTargetHistory(runtime, snapshot.appId, snapshot.projectId);
          }
        } catch (error) {
          failures.push(error instanceof ProjectHistoryCleanupError || targetPath === undefined
            ? error
            : new ProjectHistoryCleanupError(
              error instanceof Error ? error.message : String(error),
              targetPath,
            ));
        }
      }

      if (snapshot?.sessionIds.length) {
        try {
          dependencies.clearAgentHistory(snapshot.sessionIds);
        } catch (error) {
          failures.push(error);
        }
      }

      try {
        if (!snapshot?.storageRemoved) {
          await confirmStorageRemoval(projectId, snapshot);
          await (dependencies.rootStorage?.remove ?? dependencies.removeStorage)(projectId);
          if (snapshot && dependencies.recordMigration) snapshot.storageRemoved = true;
        }
      } catch (error) {
        failures.push(error);
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, `cleanup failed for project ${projectId}`);
      }
      snapshots.delete(projectId);
    },
  };
}
