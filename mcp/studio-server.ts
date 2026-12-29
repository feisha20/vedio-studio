import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { STUDIO_MCP_TOOLS } from '../lib/studio-mcp/tools';

async function main() {
  const server = new McpServer({
    name: 'google-flow-video-studio',
    version: '0.2.0',
  });

  for (const tool of STUDIO_MCP_TOOLS) {
    server.tool(
      tool.name,
      tool.description,
      tool.inputSchema,
      async (rawArgs: Record<string, unknown>) => {
        try {
          const data = await tool.handler(rawArgs || {});
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(data, null, 2),
              },
            ],
          };
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({ error: message }, null, 2),
              },
            ],
          };
        }
      }
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(
    '[studio-mcp] google-flow-video-studio MCP server ready on stdio\n'
  );
}

main().catch((error) => {
  process.stderr.write(
    `[studio-mcp] fatal: ${error instanceof Error ? error.stack || error.message : String(error)}\n`
  );
  process.exit(1);
});
