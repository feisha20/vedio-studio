import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  normalizeAgyModelForExecution,
  resolveAgyCliPath,
  runAgyPrintSync,
} from '@/lib/agy/client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import {
  isInsideLocalMediaRoot,
  LOCAL_MEDIA_ROOT,
  resolveLocalMediaPathFromUrl,
} from '@/lib/storage/local';
import {
  buildViralBreakdownPrompt,
  extractVideoBreakdownFrames,
  formatViralBreakdownText,
  formatViralStrategyNoteHtml,
  parseViralBreakdownResponse,
} from '@/lib/video/viral-analyzer';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function POST(request: Request) {
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const workDir = path.join(LOCAL_MEDIA_ROOT, '.viral-work', randomUUID());

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(formatSseEvent(event, data)));
        } catch {
          // stream closed by client
        }
      };

      const close = async () => {
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      try {
        const body = (await request.json().catch(() => ({}))) as {
          videoUrl?: string;
          videoLocalPath?: string | null;
          sourceUrl?: string | null;
          sourceTitle?: string | null;
          sourceSubtitle?: string | null;
          adaptPrompt?: string | null;
          targetShotCount?: number | 'auto';
          imageResolution?: '1K' | '2K';
          videoResolution?: '360p' | '720p' | '1080p';
          existingCharacters?: Array<{ entityId?: string | null; displayName: string }>;
          model?: string;
        };

        let videoAbsPath: string | null = null;
        if (body.videoUrl) {
          videoAbsPath = resolveLocalMediaPathFromUrl(body.videoUrl);
        }
        if (!videoAbsPath && body.videoLocalPath) {
          const candidate = path.resolve(body.videoLocalPath);
          if (isInsideLocalMediaRoot(candidate)) {
            videoAbsPath = candidate;
          }
        }
        if (!videoAbsPath || !existsSync(videoAbsPath)) {
          send('error', {
            message: '未找到本地参考视频文件，请先粘贴链接拉取或上传视频。',
          });
          await close();
          return;
        }

        const settings = await readProviderSettingsFromCookie();
        if (!resolveAgyCliPath(settings.agyCliPath)) {
          send('error', {
            message:
              '未检测到本机 Antigravity CLI（agy），请先在终端执行 agy login。',
          });
          await close();
          return;
        }

        send('status', {
          stage: 'probing',
          text: '正在探测参考视频并检测镜头切点…',
        });

        const extracted = await extractVideoBreakdownFrames(videoAbsPath, workDir);

        send('status', {
          stage: 'extracted',
          text: `已检测 ${extracted.cutTimestamps.length} 个切镜点，抽取 ${extracted.framePaths.length} 张关键帧故事板，正在交给 AI 深度拆解（0 积分）…`,
        });

        const imageResolution: '1K' | '2K' =
          body.imageResolution === '2K' ? '2K' : '1K';
        const videoResolution: '360p' | '720p' | '1080p' =
          body.videoResolution === '1080p'
            ? '1080p'
            : body.videoResolution === '720p'
              ? '720p'
              : '360p';

        const existingCharacters = Array.isArray(body.existingCharacters)
          ? body.existingCharacters.filter(
              (c): c is { entityId?: string | null; displayName: string } =>
                Boolean(
                  c && typeof c.displayName === 'string' && c.displayName.trim()
                )
            )
          : [];

        const prompt = buildViralBreakdownPrompt({
          videoAbsPath,
          extracted,
          sourceUrl: body.sourceUrl,
          sourceTitle: body.sourceTitle,
          sourceSubtitle: body.sourceSubtitle,
          adaptPrompt: body.adaptPrompt,
          targetShotCount: body.targetShotCount,
          imageResolution,
          videoResolution,
          existingCharacters,
        });

        const model = normalizeAgyModelForExecution(
          String(body.model || ''),
          settings.agyDefaultModel
        );

        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': ping\n\n'));
          } catch {
            // closed
          }
        }, 5000);

        const aiRes = await runAgyPrintSync({
          cliPath: settings.agyCliPath,
          model,
          prompt,
          timeoutSec: Math.max(180, settings.agyTimeoutSec || 180),
          addDirs: [workDir, path.dirname(videoAbsPath)],
          imageLocalPaths: extracted.contactSheetPath
            ? [extracted.contactSheetPath]
            : undefined,
          signal: request.signal,
        });

        const defaultVideoModel =
          settings.videoEngine === 'comfyui'
            ? 'comfyui-video'
            : 'gflow-omni-1.2-flash';
        const { analysis, plan } = parseViralBreakdownResponse(aiRes.text, {
          aspectRatio: extracted.aspectRatio,
          imageResolution,
          videoResolution,
          videoModel: defaultVideoModel,
          existingCharacters,
        });

        const meta = {
          width: extracted.width,
          height: extracted.height,
          aspectRatio: extracted.aspectRatio,
          durationSec: extracted.durationSec,
          cutTimestamps: extracted.cutTimestamps,
        };

        const strategyNoteHtml = formatViralStrategyNoteHtml(analysis, meta);
        const breakdownText = formatViralBreakdownText(analysis, plan);

        send('result', {
          analysis,
          plan,
          meta,
          strategyNoteHtml,
          breakdownText,
        });
      } catch (error) {
        send('error', {
          message:
            error instanceof Error
              ? error.message
              : '爆款视频拆解失败，请稍后重试。',
        });
      } finally {
        await close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
