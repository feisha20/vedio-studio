import {
  deleteComfyWorkflow,
  getComfyWorkflowOverview,
  saveComfyWorkflow,
  type ComfyWorkflowKind,
} from '@/lib/comfyui/workflow-store';
import { respData, respErr } from '@/shared/lib/resp';

function parseKind(raw: string | null | undefined): ComfyWorkflowKind | null {
  if (raw === 'i2v' || raw === 't2v') return raw;
  return null;
}

export async function GET() {
  try {
    const overview = await getComfyWorkflowOverview();
    return respData(overview);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : '读取 ComfyUI 工作流状态失败。'
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      kind?: string;
      workflowJson?: unknown;
    };
    const kind = parseKind(body.kind);
    if (!kind) {
      return respErr('工作流类型无效，仅支持 i2v 或 t2v。');
    }
    const info = await saveComfyWorkflow(kind, body.workflowJson);
    const overview = await getComfyWorkflowOverview();
    return respData({ info, overview });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : '保存 ComfyUI 工作流失败。'
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url);
    const kind = parseKind(url.searchParams.get('kind'));
    if (!kind) {
      return respErr('工作流类型无效，仅支持 i2v 或 t2v。');
    }
    await deleteComfyWorkflow(kind);
    const overview = await getComfyWorkflowOverview();
    return respData({ overview });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : '删除 ComfyUI 工作流失败。'
    );
  }
}
