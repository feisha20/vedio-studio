import { getCodexStatus } from '@/lib/codex/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const settings = await readProviderSettingsFromCookie();
  const status = await getCodexStatus({ cliPath: settings.codexCliPath });
  return respData({ status });
}
