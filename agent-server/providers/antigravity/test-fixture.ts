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
