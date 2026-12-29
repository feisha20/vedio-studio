import {
  getCanvasTemplateById,
  getCanvasTemplateSummaryById,
  listCanvasTemplateSummaries,
} from '@/lib/canvas-templates';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';
import { createLocalCanvasDocument } from '@/shared/models/local-canvas-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const settings = await readProviderSettingsFromCookie();
  return respData({
    templates: listCanvasTemplateSummaries(settings.videoEngine),
    videoEngine: settings.videoEngine,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      templateId?: string;
      title?: string;
      flowProjectId?: string | null;
      flowProjectTitle?: string | null;
    };
    const templateId = String(body.templateId || '').trim();
    const template = getCanvasTemplateById(templateId);
    if (!template) {
      return respErr(`Template not found: ${templateId}`);
    }

    const settings = await readProviderSettingsFromCookie();
    const summary = getCanvasTemplateSummaryById(
      templateId,
      settings.videoEngine
    );

    const canvas = await createLocalCanvasDocument(
      body.title?.trim() || summary?.nameZh || template.nameZh,
      {
        graph: template.buildGraph(settings.videoEngine),
        flowProjectId: body.flowProjectId || null,
        flowProjectTitle: body.flowProjectTitle || null,
      }
    );

    return respData({ canvas });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'Failed to create from template'
    );
  }
}
