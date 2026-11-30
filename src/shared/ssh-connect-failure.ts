export const SSH_CONNECT_FAILURE = {
  AUTHENTICATION: 'SSH authentication failed',
  TIMEOUT: 'SSH connection timeout',
  REFUSED: 'SSH connection refused',
  UNREACHABLE: 'SSH host is unreachable',
  HOSTNAME: 'SSH hostname could not be resolved',
  HOST_KEY: 'SSH host key verification failed',
  UNKNOWN: 'SSH connection failed',
} as const;

export const SSH_HOST_KEY_CHANGED = 'HOST_KEY_CHANGED';
