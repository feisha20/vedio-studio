import {
  normalizeAgyModelForExecution,
  resolveAgyCliPath,
  runAgyPrintSync,
} from '@/lib/agy/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import {
  buildCanvasAgentPrompt,
  parseCanvasAgentResponse,
  serializeCanvasContextForAgent,
  type CanvasAgentHistoryMessage,
} from '@/shared/lib/canvas/agent-actions';
import {
  createEmptyCanvasGraph,
  type SerializedCanvasGraph,
} from '@/shared/lib/canvas/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function POST(request: Request) {
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(formatSseEvent(event, data)));
        } catch {
          // stream closed by client
        }
      };

      const close = () => {
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      try {
        const body = (await request.json().catch(() => ({}))) as {
          message?: string;
          history?: CanvasAgentHistoryMessage[];
          graph?: SerializedCanvasGraph;
          canvasTitle?: string;
          selectedNodeId?: string | null;
          characters?: Array<{ entityId?: string | null; displayName: string }>;
          model?: string;
        };

        const message = String(body.message || '').trim();
        if (!message) {
          send('error', { message: '请输入要让 AI 导演执行的指令。' });
          close();
          return;
        }

        const settings = await readProviderSettingsFromCookie();
        if (!resolveAgyCliPath(settings.agyCliPath)) {
          send('error', {
            message:
              '未检测到本机 Antigravity CLI（agy），请先在终端执行 agy login。',
          });
          close();
          return;
        }

        send('status', {
          stage: 'analyzing',
          text: '正在读取当前画布节点与角色上下文…',
        });

        const existingCharacters = Array.isArray(body.characters)
          ? body.characters.filter(
              (c): c is { entityId?: string | null; displayName: string } =>
                Boolean(
                  c && typeof c.displayName === 'string' && c.displayName.trim()
                )
            )
          : [];

        const model = normalizeAgyModelForExecution(
          String(body.model || ''),
          settings.agyDefaultModel
        );

        const graph = body.graph || createEmptyCanvasGraph();
        const canvasContext = serializeCanvasContextForAgent(graph, {
          canvasTitle: body.canvasTitle,
          selectedNodeId: body.selectedNodeId,
          existingCharacters,
        });

        const prompt = buildCanvasAgentPrompt({
          message,
          history: Array.isArray(body.history) ? body.history : [],
          canvasContext,
          defaultVideoEngine: settings.videoEngine,
        });

        send('status', {
          stage: 'thinking',
          text: 'AI 导演正在构思并生成画布指令…',
          model,
        });

        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': ping\n\n'));
          } catch {
            if (heartbeat) {
              clearInterval(heartbeat);
              heartbeat = null;
            }
          }
        }, 5000);

        const result = await runAgyPrintSync({
          cliPath: settings.agyCliPath,
          prompt,
          model,
          timeoutSec: Math.max(settings.agyTimeoutSec || 180, 180),
          signal: request.signal,
        });

        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }

        send('status', {
          stage: 'applying',
          text: '正在解析并同步渲染画布…',
        });

        const parsed = parseCanvasAgentResponse(result.text, {
          existingCharacters,
          defaultVideoModel:
            settings.videoEngine === 'comfyui'
              ? 'comfyui-video'
              : 'gflow-omni-1.2-flash',
          userMessage: message,
        });

        send('result', {
          reply: parsed.reply,
          actions: parsed.actions,
          model,
          durationSeconds: result.durationSeconds,
        });
        send('done', {});
      } catch (error) {
        send('error', {
          message:
            error instanceof Error ? error.message : 'AI 导演处理失败，请重试。',
        });
      } finally {
        close();
      }
    },
    cancel() {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
