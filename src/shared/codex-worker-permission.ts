export const CODEX_WORKER_PERMISSION = {
  WORKSPACE: ':workspace',
  FULL_ACCESS: ':danger-full-access',
} as const;

export function codexWorkerPermission(value: unknown) {
  return value === CODEX_WORKER_PERMISSION.FULL_ACCESS
    ? CODEX_WORKER_PERMISSION.FULL_ACCESS
    : CODEX_WORKER_PERMISSION.WORKSPACE;
}
