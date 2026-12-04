export interface AgentShellResult {
  command: string;
  output: string;
  exitCode: number | null;
  error?: string;
}

export function agentShellCommand(content: string): string | null {
  return content.startsWith('!') ? content.slice(1).trim() : null;
}
