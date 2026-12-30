import {
  composeAgyCanvasPrompt,
  normalizeAgyModelForExecution,
  runAgyPrintSync,
} from '@/lib/agy/client';
import { runCodexExecSync } from '@/lib/codex/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import {
  LOCAL_MEDIA_ROOT,
  resolveLocalMediaPathFromUrl,
} from '@/lib/storage/local';
import { respData, respErr } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      prompt?: string;
      model?: string;
      effort?: string;
      contextText?: string[];
      imageUrls?: string[];
      systemHint?: string;
      jsonSchema?: string;
      timeoutSec?: number;
    };

    const prompt = String(body.prompt || '').trim();
    if (!prompt) {
      return respErr('请输入需要处理的提示词内容');
    }

    const settings = await readProviderSettingsFromCookie();
    const model = normalizeAgyModelForExecution(
      String(body.model || ''),
      settings.agyDefaultModel
    );

    const imageLocalPaths = Array.isArray(body.imageUrls)
      ? body.imageUrls
          .map((url) => resolveLocalMediaPathFromUrl(String(url || '')))
          .filter((p): p is string => Boolean(p))
      : [];

    const composedPrompt = composeAgyCanvasPrompt({
      prompt,
      contextText: Array.isArray(body.contextText)
        ? body.contextText.map((item) => String(item || ''))
        : [],
      imageLocalPaths,
      systemHint:
        typeof body.systemHint === 'string' ? body.systemHint : undefined,
    });

    const useCodex =
      settings.aiTextProvider === 'codex' ||
      (settings.runtimeMode === 'local-cli' &&
        settings.localCliProvider === 'codex' &&
        settings.aiTextProvider === 'auto');

    const result = useCodex
      ? await runCodexExecSync({
          cliPath: settings.codexCliPath,
          prompt: composedPrompt,
          model: String(body.model || settings.codexDefaultModel || 'gpt-6.2-sol').trim(),
          imagePaths: imageLocalPaths,
          addDirs: imageLocalPaths.length > 0 ? [LOCAL_MEDIA_ROOT] : undefined,
          timeoutSec:
            typeof body.timeoutSec === 'number' && Number.isFinite(body.timeoutSec)
              ? body.timeoutSec
              : settings.codexTimeoutSec,
          signal: request.signal,
        })
      : await runAgyPrintSync({
          cliPath: settings.agyCliPath,
          prompt: composedPrompt,
          model,
          effort: typeof body.effort === 'string' ? body.effort : undefined,
          timeoutSec:
            typeof body.timeoutSec === 'number' && Number.isFinite(body.timeoutSec)
              ? body.timeoutSec
              : settings.agyTimeoutSec,
          addDirs: imageLocalPaths.length > 0 ? [LOCAL_MEDIA_ROOT] : undefined,
          imageLocalPaths,
          signal: request.signal,
          jsonSchema:
            typeof body.jsonSchema === 'string' ? body.jsonSchema : undefined,
        });

    return respData({
      text: result.text,
      model: useCodex
        ? String(body.model || settings.codexDefaultModel || 'gpt-6.2-sol').trim()
        : model,
      conversationId: 'conversationId' in result ? result.conversationId : null,
      durationSeconds: result.durationSeconds,
      usage: result.usage,
    });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'Antigravity CLI 执行失败'
    );
  }
}
