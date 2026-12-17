import { CONSULTANT_SHELF_TOOLS } from '@shared/agent-consultation';
import { DELEGATION } from '@shared/agent-delegation';
import type { McpServerBlock, McpServersFile } from '@shared/mcp';
import { SHELF_MCP_SERVER_NAME } from '@shared/mcp';
import type { ShelfMcpEndpoint } from '@shared/shelf-mcp';

interface CodexConfigObject {
  tools: { update_plan: { enabled: boolean } };
  mcp_servers?: Record<string, CodexMcpServerConfig>;
  features?: { apps: false; plugins: false; skill_mcp_dependency_install: false };
}

interface BuildConfigInput {
  cwd: string;
  mcpServers?: McpServersFile;
  shelfMcp?: ShelfMcpEndpoint;
  isAutopilotWorker?: boolean;
  disabledMcpServers?: readonly string[];
  baseEnv?: Record<string, string | undefined>;
}

type CodexMcpServerConfig =
  | { enabled: false }
  | {
      command: string;
      args?: string[];
      env_vars?: string[];
    }
  | {
      url: string;
      required?: boolean;
      tools?: Record<string, { approval_mode: 'approve' }>;
      bearer_token_env_var?: string;
      env_http_headers?: Record<string, string>;
    };

export interface CodexSdkRuntimeConfigResult {
  ok: boolean;
  errors: string[];
  codexOptions: { config: CodexConfigObject; env: Record<string, string> };
}

export function buildCodexRuntimeConfig(input: BuildConfigInput): CodexSdkRuntimeConfigResult {
  const errors: string[] = [];
  const env = compactEnv(input.baseEnv ?? {});
  const consultant = input.disabledMcpServers !== undefined;
  const mcpServers: Record<string, CodexMcpServerConfig> = Object.fromEntries(
    (input.disabledMcpServers ?? []).map(name => [name, { enabled: false }]),
  );
  const stdioEnvOwners = new Map<string, { value: string; serverName: string }>();
  if (input.shelfMcp) {
    const mapped = mapMcpServer(SHELF_MCP_SERVER_NAME, {
      type: 'http', url: input.shelfMcp.url, headers: { ...input.shelfMcp.headers },
    }, env, stdioEnvOwners, errors);
    if (mapped) {
      mcpServers[SHELF_MCP_SERVER_NAME] = {
        ...mapped,
        required: true,
        ...(consultant && { tools: Object.fromEntries(
          CONSULTANT_SHELF_TOOLS.map(tool => [tool, { approval_mode: 'approve' as const }]),
        ) }),
        ...(!consultant && input.isAutopilotWorker && { tools: {
          [DELEGATION.TOOL.PROGRESS]: { approval_mode: 'approve' },
          [DELEGATION.TOOL.RESULT]: { approval_mode: 'approve' },
        } }),
      };
    }
  }

  for (const [serverName, server] of Object.entries(input.mcpServers ?? {})) {
    if (!isSafeMcpServerName(serverName)) {
      errors.push(`Invalid MCP server name for Codex SDK config: ${serverName}`);
      continue;
    }
    const mapped = mapMcpServer(serverName, server, env, stdioEnvOwners, errors);
    if (mapped) mcpServers[serverName] = mapped;
  }

  // Codex defaults this tool off; Shelf's task panel needs native plan updates (agent-ui#1).
  const config: CodexConfigObject = { tools: { update_plan: { enabled: true } } };
  if (consultant) config.features = { apps: false, plugins: false, skill_mcp_dependency_install: false };
  if (Object.keys(mcpServers).length > 0) {
    config.mcp_servers = mcpServers;
  }

  return {
    ok: errors.length === 0,
    errors,
    codexOptions: { config, env },
  };
}

function mapMcpServer(
  serverName: string,
  server: McpServerBlock,
  env: Record<string, string>,
  stdioEnvOwners: Map<string, { value: string; serverName: string }>,
  errors: string[],
): CodexMcpServerConfig | null {
  if (server.type === 'stdio') {
    const envVars: string[] = [];
    for (const [name, value] of Object.entries(server.env ?? {})) {
      if (!isSafeEnvName(name)) {
        errors.push(`Invalid MCP env var name for server "${serverName}": ${name}`);
        continue;
      }
      const prior = stdioEnvOwners.get(name);
      if (prior && prior.value !== value) {
        errors.push(
          `MCP env var "${name}" has conflicting values for servers "${prior.serverName}" and "${serverName}"; Codex SDK stdio MCP env_vars are process-wide.`,
        );
        continue;
      }
      stdioEnvOwners.set(name, { value, serverName });
      env[name] = value;
      envVars.push(name);
    }
    return {
      command: server.command,
      ...(server.args?.length ? { args: server.args } : {}),
      ...(envVars.length ? { env_vars: envVars } : {}),
    };
  }

  if (server.type === 'http') {
    const headers: Record<string, string> = {};
    let bearerTokenEnvVar: string | undefined;
    for (const [headerName, headerValue] of Object.entries(server.headers ?? {})) {
      const envName = generatedHttpHeaderEnvName(serverName, headerName);
      if (!isSafeEnvName(envName)) {
        errors.push(`Invalid generated MCP HTTP header env var name for server "${serverName}" header "${headerName}": ${envName}`);
        continue;
      }
      const bearer = /^Bearer\s+(.+)$/i.exec(headerValue);
      if (headerName.toLowerCase() === 'authorization' && bearer) {
        bearerTokenEnvVar = envName;
        env[envName] = bearer[1];
      } else {
        headers[headerName] = envName;
        env[envName] = headerValue;
      }
    }
    return {
      url: server.url,
      ...(bearerTokenEnvVar ? { bearer_token_env_var: bearerTokenEnvVar } : {}),
      ...(Object.keys(headers).length ? { env_http_headers: headers } : {}),
    };
  }

  errors.push(`Unsupported MCP server type for "${serverName}": ${(server as { type?: unknown }).type}`);
  return null;
}

function compactEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function isSafeMcpServerName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

function isSafeEnvName(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

function generatedHttpHeaderEnvName(serverName: string, headerName: string): string {
  return `SHELF_CODEX_MCP_${sanitizeEnvPart(serverName)}_${sanitizeEnvPart(headerName)}`;
}

function sanitizeEnvPart(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'VALUE';
}
