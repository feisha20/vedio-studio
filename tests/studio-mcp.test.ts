import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('Studio MCP stdio server creates template canvas, upserts/connects nodes, reads, and deletes canvas', async () => {
  const cwd = process.cwd();
  const transport = new StdioClientTransport({
    command: path.join(cwd, 'node_modules', '.bin', 'tsx'),
    args: [path.join(cwd, 'mcp', 'studio-server.ts')],
    cwd,
  });

  const client = new Client({ name: 'test-client', version: '0.0.1' });
  await client.connect(transport);

  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    assert.ok(names.includes('studio_create_canvas'));
    assert.ok(names.includes('studio_upsert_node'));
    assert.ok(names.includes('studio_execute_node'));
    assert.ok(names.includes('studio_gflow_status'));

    const createdRes = await client.callTool({
      name: 'studio_create_canvas',
      arguments: { title: 'MCP Test Film', templateId: 't2v-quick' },
    });
    const created = JSON.parse(
      (createdRes.content as Array<{ text: string }>)[0].text
    ) as { canvas: { id: string } };
    const canvasId = created.canvas.id;
    assert.ok(canvasId);

    const imgRes = await client.callTool({
      name: 'studio_upsert_node',
      arguments: {
        canvasId,
        nodeId: 'test-img',
        nodeType: 'image',
        title: 'Keyframe Test',
        prompt: 'A red lantern in rain',
      },
    });
    assert.ok(!imgRes.isError);

    const connRes = await client.callTool({
      name: 'studio_connect_nodes',
      arguments: {
        canvasId,
        sourceNodeId: 'test-img',
        targetNodeId: 'video-main',
      },
    });
    assert.ok(!connRes.isError);

    const getRes = await client.callTool({
      name: 'studio_get_canvas',
      arguments: { canvasId },
    });
    const fetched = JSON.parse(
      (getRes.content as Array<{ text: string }>)[0].text
    ) as { canvas: { graph: { nodes: Array<{ id: string }>; edges: Array<{ source: string; target: string }> } } };
    assert.ok(fetched.canvas.graph.nodes.some((n) => n.id === 'test-img'));
    assert.ok(
      fetched.canvas.graph.edges.some(
        (e) => e.source === 'test-img' && e.target === 'video-main'
      )
    );

    const delRes = await client.callTool({
      name: 'studio_delete_canvas',
      arguments: { canvasId },
    });
    assert.ok(!delRes.isError);
  } finally {
    await client.close();
  }
});
