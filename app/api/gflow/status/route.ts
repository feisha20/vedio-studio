import { GflowClient } from '@/lib/gflow/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const includeCredits = url.searchParams.get('includeCredits') === '1';
    const force = url.searchParams.get('force') === '1' || includeCredits;
    const settings = await readProviderSettingsFromCookie();
    const client = new GflowClient(settings);
    const status = await client.getStatus(includeCredits, { force });
    return respData({ status });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'Failed to probe gflow status'
    );
  }
}
