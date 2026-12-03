import { expect, expectTypeOf, test, vi } from 'vitest';
import type { Project, ProjectCreateInput } from '@shared/projects';
import { PROJECT_EDIT_FIELD, PROJECT_MUTATION, type ProjectMutation, type ProjectMutationResult } from '@shared/project-mutations';
import { emitAddProject, emitUpdateProject, onAddProject, onUpdateProject } from './index';

const input: ProjectCreateInput = {
  name: 'Project',
  cwd: '/project',
  connection: { type: 'local' },
  maxTabs: 4,
};

test('ADD_PROJECT accepts creation input and checks optional settlement and focus arguments', () => {
  type Args = Parameters<typeof emitAddProject>;
  type Settled = Parameters<NonNullable<Args[1]>>[0];

  expectTypeOf<Parameters<Parameters<typeof onAddProject>[0]>>().toEqualTypeOf<Args>();
  expectTypeOf<[ProjectCreateInput]>().toMatchTypeOf<Args>();
  expectTypeOf<[ProjectCreateInput, (result: Settled) => void, boolean]>().toMatchTypeOf<Args>();
  expectTypeOf<[string]>().not.toMatchTypeOf<Args>();
  expectTypeOf<[ProjectCreateInput, boolean]>().not.toMatchTypeOf<Args>();
  expectTypeOf<[ProjectCreateInput, undefined, string]>().not.toMatchTypeOf<Args>();
  expectTypeOf<Settled>().toEqualTypeOf<{ ok: true; project: Project } | { ok: false; error: unknown }>();
});

test('ADD_PROJECT forwards both call shapes and supports listener cleanup', () => {
  const error = new Error('Creation cancelled');
  const handler = vi.fn<Parameters<typeof onAddProject>[0]>((_input, settle) => {
    settle?.({ ok: false, error });
  });
  const off = onAddProject(handler);
  const settle = vi.fn();

  try {
    emitAddProject(input);
    emitAddProject(input, settle, true);
    expect(handler.mock.calls).toEqual([[input], [input, settle, true]]);
    expect(settle).toHaveBeenCalledExactlyOnceWith({ ok: false, error });
  } finally {
    off();
  }

  emitAddProject(input);
  expect(handler).toHaveBeenCalledTimes(2);
});

test('UPDATE_PROJECT shares the mutation and optional settlement contract', () => {
  type Args = Parameters<typeof emitUpdateProject>;
  type Settled = Parameters<NonNullable<Args[2]>>[0];

  expectTypeOf<Parameters<Parameters<typeof onUpdateProject>[0]>>().toEqualTypeOf<Args>();
  expectTypeOf<[string, ProjectMutation]>().toMatchTypeOf<Args>();
  expectTypeOf<[string, ProjectMutation, (result: Settled) => void]>().toMatchTypeOf<Args>();
  expectTypeOf<[string, Project]>().not.toMatchTypeOf<Args>();
  expectTypeOf<[string, { kind: typeof PROJECT_MUTATION.AGENT_REPORT; report: object }]>().not.toMatchTypeOf<Args>();
  expectTypeOf<[string, ProjectMutation, boolean]>().not.toMatchTypeOf<Args>();
  expectTypeOf<[string, ProjectMutation, (result: ProjectMutationResult) => void]>().not.toMatchTypeOf<Args>();
  expectTypeOf<Settled>().toEqualTypeOf<ProjectMutationResult | { ok: false; error: string }>();
});

test('UPDATE_PROJECT forwards both call shapes and unsubscribes', () => {
  const mutation = { kind: PROJECT_MUTATION.EDIT, edits: [] } satisfies ProjectMutation;
  const conflict = { ok: false, conflicts: [PROJECT_EDIT_FIELD.NAME] } as const;
  const handler = vi.fn<Parameters<typeof onUpdateProject>[0]>((_id, _mutation, settle) => {
    settle?.(conflict);
  });
  const off = onUpdateProject(handler);
  const settle = vi.fn();

  try {
    emitUpdateProject('project', mutation);
    emitUpdateProject('project', mutation, settle);
    expect(handler.mock.calls).toEqual([['project', mutation], ['project', mutation, settle]]);
    expect(settle).toHaveBeenCalledExactlyOnceWith(conflict);
  } finally {
    off();
  }

  emitUpdateProject('project', mutation, settle);
  expect(handler).toHaveBeenCalledTimes(2);
  expect(settle).toHaveBeenCalledTimes(1);
});
