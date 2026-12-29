import { uploadCanvasMedia } from '@/lib/uploads';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    const settings = await readProviderSettingsFromCookie();
    const file = await uploadCanvasMedia({
      request,
      mediaType: 'audio',
      maxSizeBytes: MAX_FILE_SIZE_BYTES,
      settingsOverride: settings,
    });

    return respData({
      url: file.url,
      key: file.key,
      media: {
        url: file.url,
        source: 'uploaded',
        assetId: file.key,
        mimeType: file.contentType,
        size: file.size,
      },
    });
  } catch (error) {
    return respErr(error instanceof Error ? error.message : '音频上传失败。');
  }
}
