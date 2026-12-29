import { importVideoFromUrl } from '@/lib/video/import-url';
import { respData, respErr } from '@/shared/lib/resp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      url?: string;
    };
    const url = String(body.url || '').trim();
    if (!url) {
      return respErr('请输入视频链接 URL。');
    }
    const result = await importVideoFromUrl(url);
    return respData(result);
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : '拉取视频链接失败，请稍后重试。'
    );
  }
}
