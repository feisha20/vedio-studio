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

  private async postJsonRpc(
    body: Record<string, unknown>,
    {
      timeoutMs = 30_000,
      includeSession = true,
    }: { timeoutMs?: number; includeSession?: boolean } = {}
  ): Promise<{ response: Response; json: JsonRpcResponse }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: this.buildHeaders(includeSession),
        body: JSON.stringify(body),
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
