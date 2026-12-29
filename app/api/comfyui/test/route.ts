import { testComfyConnection } from '@/lib/comfyui/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';

export async function POST(request: Request) {
  try {
    const settings = await readProviderSettingsFromCookie();
    const body = (await request.json().catch(() => ({}))) as {
      baseUrl?: string;
      authToken?: string;
    };
    const baseUrl =
      typeof body.baseUrl === 'string' && body.baseUrl.trim()
        ? body.baseUrl.trim()
        : settings.comfyuiBaseUrl;
    const authToken =
      typeof body.authToken === 'string'
        ? body.authToken.trim()
        : settings.comfyuiAuthToken;

    const result = await testComfyConnection(baseUrl, authToken);
    if (!result.ok) {
      return respErr(result.error || '无法连接 ComfyUI。');
    }
    return respData(result);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : '测试 ComfyUI 连接失败。'
    );
  }
}
