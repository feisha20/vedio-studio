import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { GflowMcpHttpClient } from '../lib/gflow/mcp-client';

test('GflowMcpHttpClient handles initialize, SSE tool call, SEP-2663 tasks/get success/isError, and cancel', async () => {
  let taskCounter = 0;
  let cancelledId: string | null = null;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      const msg = JSON.parse(body || '{}') as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
      };

      res.setHeader('Mcp-Session-Id', 'sess-test-1');

      if (msg.method === 'initialize') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-11-25',
              capabilities: { tools: {} },
              serverInfo: { name: 'mock-gflow', version: '0.0.1' },
            },
          })
        );
        return;
      }

      if (msg.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }

      if (msg.method === 'tools/call') {
        const name = msg.params?.name;
        res.setHeader('Content-Type', 'text/event-stream');
        const payload =
          name === 'gflow_auth_status'
            ? {
                isError: false,
                structuredContent: {
                  status: 'authenticated',
                  user_email: 'mock@example.com',
                },
                content: [],
              }
            : {
                isError: false,
                structuredContent: {
                  status: 'pending',
                  task_id: `task-${++taskCounter}`,
                },
                content: [],
              };

        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: payload,
          })}\n\n`
        );
        return;
      }

      if (msg.method === 'tasks/get') {
        const taskId = String(msg.params?.taskId || '');
        res.setHeader('Content-Type', 'application/json');
        if (taskId === 'task-fail') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                taskId,
                status: 'completed',
                result: {
                  isError: true,
                  structuredContent: {
                    status: 'failed',
                    error: { title: 'Credit Cap', detail: 'quote exceeded' },
                  },
                },
              },
            })
          );
          return;
        }
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              taskId,
              status: 'completed',
              result: {
                isError: false,
                structuredContent: {
                  status: 'completed',
                  files: ['/tmp/out.mp4'],
                },
              },
            },
          })
        );
        return;
      }

      if (msg.method === 'tasks/cancel') {
        cancelledId = String(msg.params?.taskId || '');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
        return;
      }

      res.statusCode = 404;
      res.end('unknown');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const client = new GflowMcpHttpClient({ url: `http://127.0.0.1:${port}/mcp` });
    assert.equal(await client.ping(2000), true);

    const auth = await client.callTool<{ status: string; user_email: string }>(
      'gflow_auth_status',
      {}
    );
    assert.equal(auth.isError, false);
    assert.equal(auth.data.user_email, 'mock@example.com');

    const failView = await client.getTask('task-fail');
    assert.equal(failView.status, 'completed');
    assert.equal(failView.result?.isError, true);

    const okView = await client.getTask('task-1');
    assert.equal(okView.status, 'completed');
    assert.equal(okView.result?.isError, false);

    await client.cancelTask('task-99');
    assert.equal(cancelledId, 'task-99');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
