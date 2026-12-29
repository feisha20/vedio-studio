import { NextResponse } from 'next/server';

import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { findStudioMcpTool, STUDIO_MCP_TOOLS } from '@/lib/studio-mcp/tools';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function GET() {
  return NextResponse.json({
    name: 'google-flow-video-studio',
    version: '0.2.0',
    transport: 'streamable-http',
    tools: STUDIO_MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
    })),
  });
}

export async function POST(request: Request) {
  let body: JsonRpcRequest;
  try {
    body = (await request.json()) as JsonRpcRequest;
  } catch {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      },
      { status: 400 }
    );
  }

  const id = body.id ?? null;
  const method = body.method || '';

  if (method === 'notifications/initialized') {
    return new NextResponse(null, { status: 202 });
  }

  if (method === 'initialize') {
    return NextResponse.json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion:
          typeof body.params?.protocolVersion === 'string'
            ? body.params.protocolVersion
            : '2025-11-25',
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: 'google-flow-video-studio',
          version: '0.2.0',
        },
      },
    });
  }

  if (method === 'tools/list') {
    return NextResponse.json({
      jsonrpc: '2.0',
      id,
      result: {
        tools: STUDIO_MCP_TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.jsonSchema,
        })),
      },
    });
  }

  if (method === 'tools/call') {
    const toolName = String(body.params?.name || '');
    const toolArgs =
      (body.params?.arguments as Record<string, unknown> | undefined) || {};
    const tool = findStudioMcpTool(toolName);
    if (!tool) {
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      });
    }

    try {
      const settings = await readProviderSettingsFromCookie();
      const data = await tool.handler(toolArgs, settings);
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: {
          isError: false,
          structuredContent: data,
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return NextResponse.json({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
        },
      });
    }
  }

  return NextResponse.json(
    {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
    { status: 404 }
  );
}
