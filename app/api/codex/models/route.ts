import { listCodexModels, resolveCodexCliPath } from '@/lib/codex/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const settings = await readProviderSettingsFromCookie();
  const available = Boolean(resolveCodexCliPath(settings.codexCliPath));
  const { models, defaultModel } = await listCodexModels();
  return respData({
    available,
    defaultModel: settings.codexDefaultModel || defaultModel,
    models,
  });
}
