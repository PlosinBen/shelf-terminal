export const ANTIGRAVITY_TEST_GATE = {
  CANCEL_REQUESTED: 'cancel-requested',
  CONFIRM_CANCEL: 'confirm-cancel',
  EXECUTE_REQUESTED: 'execute-mode-requested',
  CONFIRM_EXECUTE: 'confirm-execute-mode',
  RELEASE_PROMPT_BEFORE_CLEAR: 'release-prompt-before-clear',
  FAIL_REPLACEMENT: 'fail-session-replacement',
} as const;
export const ANTIGRAVITY_TEST_MCP = {
  SERVER: 'fixture-custom',
  PROMPT: 'call custom MCP fixture',
  TOOL: 'read_project_marker',
} as const;
export const ANTIGRAVITY_TEST_QUOTA = {
  SIGNED_IN_ENV: 'AGY_FIXTURE_SIGNED_IN',
  CONTROL_DIR_ENV: 'AGY_FIXTURE_QUOTA_CONTROL_DIR',
  STARTED: 'quota-started',
  RELEASE: 'quota-release',
  FAIL: 'quota-fail',
  PROMPT: 'check quota fixture',
} as const;

export const ANTIGRAVITY_TEST_MANUAL_LOGIN = {
  ENV: 'AGY_FIXTURE_MANUAL_LOGIN',
  URL: 'https://accounts.google.com/o/oauth2/auth?state=shelf-fixture&code_challenge=fixture',
  CODE: 'fixture-authorization-code',
} as const;

export const ANTIGRAVITY_TEST_STREAM = {
  SAME_ID: 'diagnostic same ID prompt',
  DISTINCT_IDS: 'diagnostic distinct IDs prompt',
  RELEASE: 'release-diagnostic-text',
  THINKING: 'diagnostic private thinking marker',
  TEXT: 'diagnostic private reply marker',
  COLLISION_ID: 'diagnostic-collision',
  THINKING_ID: 'diagnostic-thinking',
  TEXT_ID: 'diagnostic-text',
} as const;
