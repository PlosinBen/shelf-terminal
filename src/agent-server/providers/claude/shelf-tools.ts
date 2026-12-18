import type { AgentSessionRole } from '@shared/agent-consultation';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { bridgeToolArgs, bridgeToolInputSchema, runBridgeTool, shelfBridgeTools } from '../../app-tool-tools';

// Use the project's MCP/Zod pair: Claude's bundled converter loses constraints
// from newer Zod schemas. See agent-providers#55.
export function createShelfSdkServer(role?: AgentSessionRole): McpSdkServerConfigWithInstance {
  const instance = new McpServer({ name: 'shelf', version: '1.0.0' });
  for (const definition of shelfBridgeTools(role)) {
    instance.registerTool(definition.name, {
      description: definition.description,
      inputSchema: bridgeToolInputSchema(definition),
    }, async (args: Record<string, unknown>) => {
      const { text, isError } = await runBridgeTool(definition.operation, bridgeToolArgs(definition, args));
      return { content: [{ type: 'text' as const, text }], ...(isError ? { isError: true } : {}) };
    });
  }
  return { type: 'sdk', name: 'shelf', instance };
}
