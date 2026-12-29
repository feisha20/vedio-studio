import {
  filterComfySnapshotForCanvas,
  hydrateComfyPromptTasks,
  subscribeComfyMonitor,
} from '@/lib/comfyui/monitor';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { listActiveComfyRunsForCanvas } from '@/shared/models/local-canvas-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const settings = await readProviderSettingsFromCookie();
  const canvasId =
    new URL(request.url).searchParams.get('canvasId')?.trim() || null;

  if (canvasId) {
    try {
      const activeRuns = await listActiveComfyRunsForCanvas(canvasId);
      if (activeRuns.length > 0) {
        hydrateComfyPromptTasks(
          activeRuns.map((r) => ({
            ...r,
            baseUrl: r.baseUrl || settings.comfyuiBaseUrl,
          }))
        );
      }
    } catch {
      // ignore hydration error so monitor stream still connects
    }
  }

  const encoder = new TextEncoder();

  let unsubscribe: (() => void) | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };

  const stream = new ReadableStream({
    start(controller) {
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      unsubscribe = subscribeComfyMonitor(
        settings.comfyuiBaseUrl,
        settings.comfyuiAuthToken,
        (snapshot) => {
          const scoped = filterComfySnapshotForCanvas(snapshot, canvasId);
          send(`event: snapshot\ndata: ${JSON.stringify(scoped)}\n\n`);
        }
      );

      pingTimer = setInterval(() => {
        send(': ping\n\n');
      }, 15_000);

      request.signal.addEventListener('abort', () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      cleanup();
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
