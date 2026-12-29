import {
  normalizeAgyModelForExecution,
  resolveAgyCliPath,
  runAgyPrintSync,
} from '@/lib/agy/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import {
  buildStoryboardSystemPrompt,
  parseStoryboardPlanJson,
} from '@/shared/lib/canvas/storyboard';
import { respData, respErr } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      idea?: string;
      shotCount?: number;
      aspectRatio?: '16:9' | '9:16';
      stylePreset?: string;
      videoModel?: string;
      voice?: string;
      model?: string;
      existingCharacters?: Array<{ entityId?: string | null; displayName: string }>;
    };

    const idea = String(body.idea || '').trim();
    if (!idea) {
      return respErr('请先输入一句创意或剧本内容。');
    }

    const settings = await readProviderSettingsFromCookie();
    if (!resolveAgyCliPath(settings.agyCliPath)) {
      return respErr(
        '未检测到本机 Antigravity CLI（agy），请先安装并执行 agy login。'
      );
    }

    const rawCount = Math.round(Number(body.shotCount || 5));
    const shotCount = Number.isFinite(rawCount)
      ? Math.max(2, Math.min(8, rawCount))
      : 5;
    const aspectRatio: '16:9' | '9:16' =
      body.aspectRatio === '9:16' ? '9:16' : '16:9';
    const defaultVideoModel =
      settings.videoEngine === 'comfyui' ? 'comfyui-video' : 'gflow-omni-1.2-flash';
    const videoModel = String(body.videoModel || defaultVideoModel).trim();
    const voice = String(body.voice || 'zh-CN-YunjianNeural').trim();
    const existingCharacters = Array.isArray(body.existingCharacters)
      ? body.existingCharacters.filter(
          (c): c is { entityId?: string | null; displayName: string } =>
            Boolean(c && typeof c.displayName === 'string' && c.displayName.trim())
        )
      : [];

    const model = normalizeAgyModelForExecution(
      String(body.model || ''),
      settings.agyDefaultModel
    );

    const prompt = buildStoryboardSystemPrompt({
      idea,
      shotCount,
      aspectRatio,
      stylePreset: typeof body.stylePreset === 'string' ? body.stylePreset : '',
      existingCharacters,
    });

    const result = await runAgyPrintSync({
      cliPath: settings.agyCliPath,
      prompt,
      model,
      timeoutSec: Math.max(settings.agyTimeoutSec || 180, 180),
    });

    const plan = parseStoryboardPlanJson(result.text, {
      aspectRatio,
      videoModel,
      voice,
      existingCharacters,
    });

    return respData({
      plan,
      model,
      durationSeconds: result.durationSeconds,
    });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'AI 拆解分镜方案失败'
    );
  }
}
