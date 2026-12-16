export const SESSION_DOWN = 'session_down';

export const EXEC_DOWN_CAUSE = {
  UNRESPONSIVE: 'unresponsive',
  EXITED: 'exited',
  RECONNECT_GAVE_UP: 'reconnect_gave_up',
} as const;

export function parseExecDownCause(value: unknown) {
  switch (value) {
    case EXEC_DOWN_CAUSE.UNRESPONSIVE:
    case EXEC_DOWN_CAUSE.EXITED:
    case EXEC_DOWN_CAUSE.RECONNECT_GAVE_UP:
      return value;
    default:
      return 'unknown';
  }
}
