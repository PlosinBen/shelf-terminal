import { expect, expectTypeOf, test, vi } from 'vitest';
import type { Project, ProjectCreateInput } from '@shared/projects';
import { emitAddProject, onAddProject } from './index';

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
