import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';
import {
  cancelFlowAgentImageBatch,
  pollFlowAgentImageBatch,
  startFlowAgentImageBatch,
} from '@/shared/services/canvas/flow-batch-images';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  try {
    const { canvasId } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      nodeIds?: string[];
      revision?: number;
    };

    const nodeIds = Array.isArray(body.nodeIds)
      ? body.nodeIds.map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    const revision = Number(body.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      return respErr('invalid_graph');
    }

    const settings = await readProviderSettingsFromCookie();
    const result = await startFlowAgentImageBatch({
      canvasId,
      nodeIds,
      revision,
      settings,
    });
    return respData(result);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'batch_images_failed'
    );
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  try {
    const { canvasId } = await params;
    const url = new URL(request.url);
    const batchId = url.searchParams.get('batchId')?.trim() || '';
    if (!batchId) {
      return respErr('missing_batch_id');
    }

    const settings = await readProviderSettingsFromCookie();
    const result = await pollFlowAgentImageBatch({
      canvasId,
      batchId,
      settings,
    });
    return respData(result);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'batch_images_poll_failed'
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  try {
    const { canvasId } = await params;
    const url = new URL(request.url);
    const batchId = url.searchParams.get('batchId')?.trim() || '';
    if (!batchId) {
      return respErr('missing_batch_id');
    }

    const settings = await readProviderSettingsFromCookie();
    const result = await cancelFlowAgentImageBatch({
      canvasId,
      batchId,
      settings,
    });
    return respData(result);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'batch_images_cancel_failed'
    );
  }
}
