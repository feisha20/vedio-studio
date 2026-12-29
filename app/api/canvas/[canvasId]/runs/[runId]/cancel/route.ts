import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';
import { cancelLocalCanvasNodeRun } from '@/shared/services/canvas/local-canvas-runner';

export const runtime = 'nodejs';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ canvasId: string; runId: string }> }
) {
  try {
    const { canvasId, runId } = await params;
    const settings = await readProviderSettingsFromCookie();
    const result = await cancelLocalCanvasNodeRun({
      canvasId,
      runId,
      settings,
    });
    return respData(result);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'Failed to cancel run'
    );
  }
}
