import { getAgyStatus } from '@/lib/agy/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const includeUsage = url.searchParams.get('includeUsage') === '1';
    const forceRefresh = url.searchParams.get('refresh') === '1';
    const settings = await readProviderSettingsFromCookie();
    const status = await getAgyStatus({
      cliPath: settings.agyCliPath,
      includeUsage,
      forceRefresh,
    });

    return respData({ status });
  } catch (error) {
    return respErr(
      error instanceof Error
        ? error.message
        : '检测 Antigravity CLI 状态失败'
    );
  }
}
