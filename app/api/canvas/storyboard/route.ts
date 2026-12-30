import {
  normalizeAgyModelForExecution,
  resolveAgyCliPath,
  runAgyPrintSync,
} from '@/lib/agy/client';
import { resolveCodexCliPath, runCodexExecSync } from '@/lib/codex/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { getDefaultImageModelForMode } from '@/shared/lib/canvas/model-options';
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
    const useCodex =
      settings.aiTextProvider === 'codex' ||
      (settings.runtimeMode === 'local-cli' &&
        settings.localCliProvider === 'codex' &&
        settings.aiTextProvider === 'auto');
    if (useCodex && !resolveCodexCliPath(settings.codexCliPath)) {
      return respErr('未检测到本机 Codex CLI，请先执行 codex login。');
    }
    if (!useCodex && !resolveAgyCliPath(settings.agyCliPath)) {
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
    const isLocalCli = settings.runtimeMode === 'local-cli';
    const defaultVideoModel =
      isLocalCli || settings.videoEngine === 'comfyui'
        ? 'comfyui-video'
        : 'gflow-omni-1.2-flash';
    const defaultImageModel =
      isLocalCli && settings.localImageProvider !== 'flow'
        ? getDefaultImageModelForMode(settings.runtimeMode, settings.localImageProvider)
        : undefined;
    const defaultAudioModel = isLocalCli ? 'local-edge-tts' : undefined;
    const videoModel = String(body.videoModel || defaultVideoModel).trim();
    const voice = String(body.voice || 'zh-CN-YunjianNeural').trim();
    const existingCharacters = Array.isArray(body.existingCharacters)
      ? body.existingCharacters.filter(
          (c): c is { entityId?: string | null; displayName: string } =>
            Boolean(c && typeof c.displayName === 'string' && c.displayName.trim())
        )
      : [];

    const model = useCodex
      ? String(body.model || settings.codexDefaultModel || 'gpt-6.2-sol').trim()
      : normalizeAgyModelForExecution(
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

    const result = useCodex
      ? await runCodexExecSync({
          cliPath: settings.codexCliPath,
          prompt,
          model,
          timeoutSec: Math.max(settings.codexTimeoutSec || 180, 180),
        })
      : await runAgyPrintSync({
          cliPath: settings.agyCliPath,
          prompt,
          model,
          timeoutSec: Math.max(settings.agyTimeoutSec || 180, 180),
        });

    const plan = parseStoryboardPlanJson(result.text, {
      aspectRatio,
      imageModel: defaultImageModel,
      audioModel: defaultAudioModel,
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
