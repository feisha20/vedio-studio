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
  };

  const hasMetaUpdate =
    body.title !== undefined ||
    body.flowProjectId !== undefined ||
    body.flowProjectTitle !== undefined;

  if (!hasMetaUpdate) {
    return respErr('No canvas fields provided to update');
  }

  if (body.title !== undefined && !String(body.title).trim()) {
    return respErr('canvas title is required');
  }

  const canvas = await updateLocalCanvasDocumentMeta(canvasId, {
    title: body.title !== undefined ? String(body.title).trim() : undefined,
    flowProjectId: body.flowProjectId,
    flowProjectTitle: body.flowProjectTitle,
  });
  if (!canvas) {
    return respErr('canvas not found');
  }

  return respData({ canvas });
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
