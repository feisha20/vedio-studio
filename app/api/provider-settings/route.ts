import { NextResponse } from 'next/server';

import { providerSettingsToGflowConfig } from '@/lib/gflow/client';
import { flowMcpSetPacing } from '@/lib/gflow/flow-mcp-client';
import {
  normalizeProviderSettings,
  providerSettingsToErrorMap,
  validateProviderSettings,
} from '@/lib/provider-settings';
import { readProviderSettingsFromCookie, writeProviderSettingsCookie } from '@/lib/provider-settings-cookie';

export async function GET() {
  const settings = await readProviderSettingsFromCookie();
  return NextResponse.json({
    ok: true,
    settings,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const settings = normalizeProviderSettings(body);
    const validation = validateProviderSettings(settings);

    if (!validation.success) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Invalid provider settings',
          fieldErrors: providerSettingsToErrorMap(settings),
        },
        { status: 400 }
      );
    }

    await writeProviderSettingsCookie(settings);

    let flowMcpPacingSynced = false;
    if (
      settings.gflowTransport === 'flow-mcp' ||
      settings.gflowTransport === 'auto'
    ) {
      const synced = await flowMcpSetPacing(
        providerSettingsToGflowConfig(settings),
        settings.flowMcpPauseMinSec,
        settings.flowMcpPauseMaxSec,
        true
      ).catch(() => ({ applied: false }));
      flowMcpPacingSynced = synced.applied;
    }

    return NextResponse.json({
      ok: true,
      settings,
      flowMcpPacingSynced,
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error:
          error instanceof Error ? error.message : 'Failed to save provider settings',
      },
      { status: 400 }
    );
  }
}
