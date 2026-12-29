import { GflowClient } from '@/lib/gflow/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { resolveLocalMediaPathFromUrl } from '@/lib/storage/local';
import { respData, respErr } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const settings = await readProviderSettingsFromCookie();
    const client = new GflowClient(settings);

    if (url.searchParams.get('voices') === '1') {
      const voices = await client.listVoices();
      return respData({ voices });
    }

    const projectId =
      url.searchParams.get('projectId')?.trim() ||
      settings.gflowDefaultProjectId.trim();
    if (!projectId) {
      return respErr('请先为当前画布绑定一个 Google Flow 项目。');
    }

    const syncThumbnails = url.searchParams.get('syncThumbnails') === '1';
    const characters = await client.listCharacters(projectId, {
      useCache: !syncThumbnails,
      syncThumbnails,
    });
    return respData({ characters });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'Failed to load Flow characters'
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      projectId?: string;
      name?: string;
      imageUrl?: string;
      imagePath?: string;
      facePrompt?: string;
      bodyPrompt?: string;
      voice?: string;
      personality?: string;
    };

    const settings = await readProviderSettingsFromCookie();
    const projectId =
      String(body.projectId || '').trim() ||
      settings.gflowDefaultProjectId.trim();
    const name = String(body.name || '').trim();

    if (!projectId) {
      return respErr('请先绑定 Google Flow 项目。');
    }
    if (!name) {
      return respErr('角色名称不能为空。');
    }

    const imagePath =
      body.imagePath?.trim() ||
      (body.imageUrl ? resolveLocalMediaPathFromUrl(body.imageUrl) : null) ||
      null;
    const facePrompt = body.facePrompt?.trim() || null;
    const bodyPrompt = body.bodyPrompt?.trim() || null;

    if (!imagePath && !facePrompt) {
      return respErr('请提供角色外观描述（facePrompt）或上传本地头像图片。');
    }

    const client = new GflowClient(settings);
    const character = await client.createCharacter({
      projectId,
      name,
      imagePath,
      facePrompt: imagePath ? null : facePrompt,
      bodyPrompt: imagePath ? null : bodyPrompt,
      voice: body.voice?.trim() || null,
      personality: body.personality?.trim() || null,
    });

    return respData({ character });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'Failed to create Flow character'
    );
  }
}
