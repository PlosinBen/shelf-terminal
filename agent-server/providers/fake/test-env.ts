export const FAKE_TEST_ENV = {
  AUTOPILOT_RELEASE: 'SHELF_TEST_AUTOPILOT_RELEASE',
  COPILOT_USAGE: 'SHELF_TEST_COPILOT_USAGE',
  NATIVE_APPROVAL: 'SHELF_TEST_NATIVE_APPROVAL',
  CAPS_FAIL: 'SHELF_TEST_CAPS_FAIL',
  CAPS_DELAY: 'SHELF_TEST_CAPS_DELAY',
  WORKER_CAPS_TIMEOUT: 'SHELF_TEST_WORKER_CAPS_TIMEOUT',
  WORKER_CAPS_ATTEMPTS: 'SHELF_TEST_WORKER_CAPS_ATTEMPTS',
  LOGIN_SUCCESS: 'SHELF_TEST_LOGIN_SUCCESS',
  POST_LOGIN_CAPS_FAIL: 'SHELF_TEST_POST_LOGIN_CAPS_FAIL',
  NATIVE_PERMISSIONS: 'SHELF_TEST_NATIVE_PERMISSIONS',
  RETIRED_MODEL_CWD: 'SHELF_TEST_RETIRED_MODEL_CWD',
  WORKTREE_AUTH: 'SHELF_TEST_WORKTREE_AUTH',
  WORKTREE_CHILD_AUTH: 'SHELF_TEST_WORKTREE_CHILD_AUTH',
} as const;

export const FAKE_RETIRED_MODEL = 'fake-retired-model';
export const FAKE_WORKTREE_MODEL = {
  BASE: 'fake-model',
  PRO: 'fake-model-pro',
  REJECTED: 'fake-worktree-rejected',
  UNKNOWN_EFFORT: 'fake-worktree-unknown-effort',
} as const;
export const FAKE_ACP_PLAN_PREFIX = 'acp_plan:';
export const FAKE_STOP = {
  RECOVER: 'recover-stop',
  RECOVER_FAIL_ONCE: 'recover-stop-fail-once',
  RECOVER_AUTH: 'recover-stop-auth-required',
  CONFIRM_GATE_PREFIX: 'confirm-stop-gate:',
  RECOVERY_GATE_PREFIX: 'recover-stop-gate:',
  WAITING_SUFFIX: '.waiting',
} as const;

export const FAKE_FILE_CHANGES = {
  COPILOT_COMMAND: 'file_changes:copilot-command',
  COPILOT: 'file_changes:copilot',
  CLAUDE: 'file_changes:claude',
  SUCCESS: 'file_changes:success',
  MIXED: 'file_changes:mixed',
  FAILED: 'file_changes:failed',
  DECLINED: 'file_changes:declined',
  LEGACY: 'file_changes:legacy',
} as const;

export const FAKE_SESSION_WRITES_LOST = 'session_writes_lost';
