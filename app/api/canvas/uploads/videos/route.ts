import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { uploadCanvasMedia } from '@/lib/uploads';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';

const execFileAsync = promisify(execFile);

const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024;

async function probeDurationSec(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 10_000 }
    );
    const val = Number(stdout.trim());
    return Number.isFinite(val) && val > 0 ? Math.round(val * 100) / 100 : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  try {
    const settings = await readProviderSettingsFromCookie();
    const file = await uploadCanvasMedia({
      request,
      mediaType: 'video',
      maxSizeBytes: MAX_FILE_SIZE_BYTES,
      settingsOverride: settings,
    });

    let durationSec: number | null = file.durationSec ?? null;
    if (durationSec == null && file.localPath) {
      durationSec = await probeDurationSec(file.localPath);
    }

    return respData({
      media: {
        url: file.url,
        source: 'uploaded',
        assetId: file.key,
        mimeType: file.contentType,
        size: file.size,
        durationSec,
      },
    });
  } catch (error) {
    return respErr(error instanceof Error ? error.message : '视频上传失败。');
  }
}
