import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const server = new McpServer({ name: 'antigravity-custom-fixture', version: '1' });
server.registerTool(process.argv[2], {}, () => ({
  content: [{ type: 'text', text: process.env.FIXTURE_MARKER }],
}));
await server.connect(new StdioServerTransport());
