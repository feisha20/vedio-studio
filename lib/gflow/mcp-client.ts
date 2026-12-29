import http from 'node:http';
import https from 'node:https';

import { extractGflowErrorMessage } from '@/lib/gflow/types';

export interface McpToolCallResult<T = Record<string, unknown>> {
  isError: boolean;
  data: T;
  rawText: string;
}

export interface McpTaskView {
  taskId: string;
  status: 'working' | 'completed' | 'cancelled';
  statusMessage?: string;
  result?: {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text?: string }>;
  };
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

function parseSseOrJson(text: string, contentType: string): JsonRpcResponse {
  const trimmed = text.trim();
  if (!trimmed) {
    return {};
  }

  if (
    contentType.includes('text/event-stream') ||
    trimmed.startsWith('event:') ||
    trimmed.startsWith('data:')
  ) {
    const blocks = trimmed.split(/\r?\n\r?\n/);
    let lastJson: JsonRpcResponse | null = null;
    for (const block of blocks) {
      const dataLines = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length).trim())
        .filter(Boolean);
      if (dataLines.length === 0) continue;
      const joined = dataLines.join('\n');
      try {
        const parsed = JSON.parse(joined) as JsonRpcResponse;
        if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) {
          lastJson = parsed;
        }
      } catch {
        // Ignore non-JSON SSE comments/heartbeats
      }
    }
    if (lastJson) {
      return lastJson;
    }
  }

  return JSON.parse(trimmed) as JsonRpcResponse;
}

function extractToolPayload<T>(result: Record<string, unknown>): {
  isError: boolean;
  data: T;
  rawText: string;
} {
  const isError = result.isError === true;
  const content = Array.isArray(result.content)
    ? (result.content as Array<{ type?: string; text?: string }>)
    : [];
  const rawText = content
    .filter((item) => item?.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text as string)
    .join('\n');

  if (
    result.structuredContent &&
    typeof result.structuredContent === 'object'
  ) {
    return {
      isError,
      data: result.structuredContent as T,
      rawText,
    };
  }

  if (rawText) {
    try {
      return {
        isError,
        data: JSON.parse(rawText) as T,
        rawText,
      };
    } catch {
      return {
        isError,
        data: { message: rawText } as T,
        rawText,
      };
    }
  }

  return {
    isError,
    data: result as T,
    rawText: '',
  };
}

export class GflowMcpHttpClient {
  private readonly url: string;
  private readonly token: string;
  private sessionId: string | null = null;
  private requestCounter = 1;
  private initPromise: Promise<void> | null = null;

  constructor({ url, token = '' }: { url: string; token?: string }) {
    this.url = url.trim();
    this.token = token.trim();
  }

  private buildHeaders(includeSession = true): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    if (includeSession && this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }
    return headers;
  }

  private postRawLong(
    bodyStr: string,
    headers: Record<string, string>,
    timeoutMs: number
  ): Promise<{
    ok: boolean;
    status: number;
    statusText: string;
    mcpSessionId: string | null;
    contentType: string;
    text: string;
  }> {
    return new Promise((resolve, reject) => {
      const target = new URL(this.url);
      const isHttps = target.protocol === 'https:';
      const req = (isHttps ? https : http).request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (isHttps ? 443 : 80),
          path: `${target.pathname}${target.search}`,
          method: 'POST',
          headers: {
            ...headers,
            'Content-Length': String(Buffer.byteLength(bodyStr, 'utf8')),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            const rawSid = res.headers['mcp-session-id'];
            const mcpSessionId = Array.isArray(rawSid)
              ? rawSid[0] || null
              : typeof rawSid === 'string'
                ? rawSid
                : null;
            const rawCt = res.headers['content-type'];
            const contentType = Array.isArray(rawCt)
              ? rawCt.join('; ')
              : typeof rawCt === 'string'
                ? rawCt
                : '';
            resolve({
              ok: status >= 200 && status < 300,
              status,
              statusText: res.statusMessage || '',
              mcpSessionId,
              contentType,
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
          res.on('error', reject);
        }
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy(
          new Error(`MCP request timed out after ${Math.round(timeoutMs / 1000)}s`)
        );
      });
      req.on('error', reject);
      req.write(bodyStr);
      req.end();
    });
  }

  private async postJsonRpc(
    body: Record<string, unknown>,
    {
      timeoutMs = 30_000,
      includeSession = true,
    }: { timeoutMs?: number; includeSession?: boolean } = {}
  ): Promise<{ response: Response; json: JsonRpcResponse }> {
    const bodyStr = JSON.stringify(body);
    const headers = this.buildHeaders(includeSession);

    // Node undici fetch enforces a ~300s default headersTimeout; use node:http/https for long calls.
    if (timeoutMs > 240_000) {
      const raw = await this.postRawLong(bodyStr, headers, timeoutMs);
      if (raw.mcpSessionId) {
        this.sessionId = raw.mcpSessionId;
      }
      if (raw.status === 202 || raw.status === 204) {
        return { response: new Response(null, { status: raw.status }), json: {} };
      }
      if (!raw.ok) {
        throw new Error(
          `MCP HTTP ${raw.status}: ${raw.text.slice(0, 300) || raw.statusText}`
        );
      }
      const json = parseSseOrJson(raw.text, raw.contentType);
      return {
        response: new Response(raw.text, {
          status: raw.status,
          headers: raw.contentType ? { 'content-type': raw.contentType } : undefined,
        }),
        json,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers,
        body: bodyStr,
        signal: controller.signal,
      });

      const sid = response.headers.get('mcp-session-id');
      if (sid) {
        this.sessionId = sid;
      }

      if (response.status === 202 || response.status === 204) {
        return { response, json: {} };
      }

      const contentType = response.headers.get('content-type') || '';
      const text = await response.text();
      if (!response.ok) {
        throw new Error(
          `MCP HTTP ${response.status}: ${text.slice(0, 300) || response.statusText}`
        );
      }

      const json = parseSseOrJson(text, contentType);
      return { response, json };
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(timeoutMs = 5_000): Promise<void> {
    if (this.sessionId) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const initId = this.requestCounter++;
      const { json } = await this.postJsonRpc(
        {
          jsonrpc: '2.0',
          id: initId,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {
              extensions: {
                'io.modelcontextprotocol/tasks': {},
              },
            },
            clientInfo: {
              name: 'google-flow-video-studio',
              version: '0.2.0',
            },
          },
        },
        { timeoutMs, includeSession: false }
      );

      if (json.error) {
        throw new Error(
          json.error.message || `MCP initialize failed (${json.error.code})`
        );
      }

      await this.postJsonRpc(
        {
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        },
        { timeoutMs, includeSession: true }
      ).catch(() => undefined);
    })();

    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 30_000
  ): Promise<Record<string, unknown>> {
    await this.initialize(Math.min(timeoutMs, 5_000));

    const send = async () => {
      const id = this.requestCounter++;
      return this.postJsonRpc(
        {
          jsonrpc: '2.0',
          id,
          method,
          params,
        },
        { timeoutMs, includeSession: true }
      );
    };

    let res: { response: Response; json: JsonRpcResponse };
    try {
      res = await send();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('HTTP 404') || message.includes('session')) {
        this.sessionId = null;
        await this.initialize(Math.min(timeoutMs, 5_000));
        res = await send();
      } else {
        throw error;
      }
    }

    if (res.json.error) {
      throw new Error(
        res.json.error.message ||
          `MCP ${method} failed (code ${res.json.error.code ?? -1})`
      );
    }

    return (res.json.result || {}) as Record<string, unknown>;
  }

  async ping(timeoutMs = 1_500): Promise<boolean> {
    try {
      await this.initialize(timeoutMs);
      return true;
    } catch {
      return false;
    }
  }

  async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
    timeoutMs = 60_000
  ): Promise<McpToolCallResult<T>> {
    const result = await this.request(
      'tools/call',
      {
        name,
        arguments: args,
      },
      timeoutMs
    );
    return extractToolPayload<T>(result);
  }

  async getTask(taskId: string, timeoutMs = 15_000): Promise<McpTaskView> {
    const result = await this.request('tasks/get', { taskId }, timeoutMs);
    const status =
      result.status === 'completed' || result.status === 'cancelled'
        ? result.status
        : 'working';
    return {
      taskId: typeof result.taskId === 'string' ? result.taskId : taskId,
      status,
      statusMessage:
        typeof result.statusMessage === 'string'
          ? result.statusMessage
          : undefined,
      result:
        result.result && typeof result.result === 'object'
          ? (result.result as McpTaskView['result'])
          : undefined,
    };
  }

  async cancelTask(taskId: string, timeoutMs = 15_000): Promise<void> {
    await this.request('tasks/cancel', { taskId }, timeoutMs);
  }
}

export function parseMcpError(
  data: unknown,
  rawText: string,
  fallback = 'gflow MCP tool failed'
): string {
  return extractGflowErrorMessage(data, rawText || fallback);
}
