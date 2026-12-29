import { listAgyModels } from '@/lib/agy/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const forceRefresh = url.searchParams.get('refresh') === '1';
    const settings = await readProviderSettingsFromCookie();
    const result = await listAgyModels({
      cliPath: settings.agyCliPath,
      forceRefresh,
    });

    return respData({
      ...result,
      defaultModel: settings.agyDefaultModel,
      aiTextProvider: settings.aiTextProvider,
    });
  } catch (error) {
    return respErr(
      error instanceof Error
        ? error.message
        : '读取 Antigravity CLI 模型列表失败'
    );
  }
}
