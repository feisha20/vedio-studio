import { GflowClient } from '@/lib/gflow/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { sanitizeOutputFileStem } from '@/lib/storage/local';
import { respData, respErr } from '@/shared/lib/resp';
import {
  deleteLocalCanvasDocument,
  findLocalCanvasDocumentById,
  touchLocalCanvasDocumentOpenedAt,
  updateLocalCanvasDocumentMeta,
} from '@/shared/models/local-canvas-store';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  const { canvasId } = await params;
  const canvas = await findLocalCanvasDocumentById(canvasId);
  if (!canvas) {
    return respErr('canvas not found');
  }

  await touchLocalCanvasDocumentOpenedAt(canvasId);
  return respData({ canvas });
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  const { canvasId } = await params;
  const body = (await request.json().catch(() => ({}))) as {
    title?: string;
    flowProjectId?: string | null;
    flowProjectTitle?: string | null;
    outputFolder?: string | null;
    switchFlow?: boolean;
  };

  const hasMetaUpdate =
    body.title !== undefined ||
    body.flowProjectId !== undefined ||
    body.flowProjectTitle !== undefined ||
    body.outputFolder !== undefined;

  if (!hasMetaUpdate) {
    return respErr('No canvas fields provided to update');
  }

  if (body.title !== undefined && !String(body.title).trim()) {
    return respErr('canvas title is required');
  }

  let resolvedFlowProjectTitle = body.flowProjectTitle;
  let switched = false;

  if (
    typeof body.flowProjectId === 'string' &&
    body.flowProjectId.trim() &&
    body.switchFlow !== false
  ) {
    const settings = await readProviderSettingsFromCookie();
    if (settings.gflowTransport === 'flow-mcp') {
      try {
        const opened = await new GflowClient(settings).openProject(
          body.flowProjectId.trim()
        );
        if (opened) {
          switched = opened.switched;
          if (
            opened.title &&
            (!resolvedFlowProjectTitle ||
              resolvedFlowProjectTitle.startsWith('常驻 Chrome 当前打开项目'))
          ) {
            resolvedFlowProjectTitle = opened.title;
          }
        }
      } catch (err) {
        return respErr(
          err instanceof Error ? err.message : '切换 Flow 项目失败'
        );
      }
    }
  }

  const nextOutputFolder =
    typeof body.outputFolder === 'string' && body.outputFolder.trim()
      ? sanitizeOutputFileStem(body.outputFolder.trim(), '未命名作品', 64)
      : undefined;

  const canvas = await updateLocalCanvasDocumentMeta(canvasId, {
    title: body.title !== undefined ? String(body.title).trim() : undefined,
    flowProjectId: body.flowProjectId,
    flowProjectTitle: resolvedFlowProjectTitle,
    outputFolder: nextOutputFolder,
  });
  if (!canvas) {
    return respErr('canvas not found');
  }

  return respData({ canvas, switched });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  const { canvasId } = await params;
  const deleted = await deleteLocalCanvasDocument(canvasId);
  if (!deleted) {
    return respErr('canvas not found');
  }

  return respData({
    id: canvasId,
    deleted: true,
    status: 'archived',
  });
}
