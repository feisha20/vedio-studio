import { subscribeComfyMonitor } from '@/lib/comfyui/monitor';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const settings = await readProviderSettingsFromCookie();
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
          send(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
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
