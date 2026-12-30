import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

import {
  normalizeAgyModelForExecution,
  resolveAgyCliPath,
  runAgyPrintSync,
} from '@/lib/agy/client';
import { resolveCodexCliPath, runCodexExecSync } from '@/lib/codex/client';
import { runAgyImageSubagentSync } from '@/lib/local-cli/image-tasks';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import {
  ensureCanvasOutputDirs,
  guessMimeTypeFromPath,
  importLocalFileIntoMediaDir,
  importLocalFileIntoOutputDir,
  isInsideLocalMediaRoot,
  isInsideOutputRoot,
  LOCAL_MEDIA_ROOT,
  resolveLocalMediaPathFromUrl,
  resolveOutputRoot,
  resolveSafeOutputMediaPath,
  sanitizeOutputFileStem,
  sanitizeOutputFolderName,
} from '@/lib/storage/local';
import {
  buildCanvasAgentPrompt,
  parseCanvasAgentResponse,
  serializeCanvasContextForAgent,
  type CanvasAgentAction,
  type CanvasAgentHistoryMessage,
} from '@/shared/lib/canvas/agent-actions';
import {
  createEmptyCanvasGraph,
  type CanvasNodeMedia,
  type SerializedCanvasGraph,
} from '@/shared/lib/canvas/types';
import { findLocalCanvasDocumentById } from '@/shared/models/local-canvas-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function hydrateLocalMediaFromPath({
  rawPath,
  outputFolder,
  customRoot,
  category,
}: {
  rawPath: string;
  outputFolder: string;
  customRoot?: string | null;
  category: 'images' | 'characters' | 'videos' | 'audio';
}): Promise<CanvasNodeMedia | null> {
  const cleaned = String(rawPath || '').trim();
  if (!cleaned || !path.isAbsolute(cleaned) || !existsSync(cleaned)) {
    return null;
  }
  const info = await stat(cleaned).catch(() => null);
  if (!info || !info.isFile() || info.size < 64) {
    return null;
  }
  if (isInsideLocalMediaRoot(cleaned)) {
    const imported = await importLocalFileIntoMediaDir(cleaned);
    return {
      url: imported.url,
      source: 'uploaded',
      assetId: imported.key,
      mimeType: imported.mimeType,
      size: imported.size,
      localPath: imported.absPath,
    };
  }
  const root = resolveOutputRoot(customRoot);
  if (isInsideOutputRoot(cleaned, customRoot)) {
    const rel = path.relative(root, path.resolve(cleaned)).split(path.sep).join('/');
    const safe = resolveSafeOutputMediaPath(rel, customRoot);
    return {
      url: safe.url,
      source: 'generated',
      assetId: safe.key,
      mimeType: guessMimeTypeFromPath(cleaned),
      size: info.size,
      localPath: safe.absPath,
    };
  }
  const ext = path.extname(cleaned) || (category === 'videos' ? '.mp4' : category === 'audio' ? '.mp3' : '.png');
  const targetRel = `${outputFolder}/${category}/${sanitizeOutputFileStem(
    path.basename(cleaned, ext),
    'asset',
    40
  )}-${Date.now().toString(36).slice(-4)}${ext}`;
  const imported = await importLocalFileIntoOutputDir(cleaned, targetRel, customRoot);
  return {
    url: imported.url,
    source: 'generated',
    assetId: imported.key,
    mimeType: imported.mimeType,
    size: imported.size,
    localPath: imported.absPath,
  };
}

async function scanCreatedOutputFiles(
  outputFolder: string,
  absDir: string,
  sinceMs: number,
  customRoot?: string | null
) {
  const found: Array<{
    name: string;
    category: string;
    url: string;
    absPath: string;
    size: number;
    mimeType: string;
  }> = [];

  async function walk(dir: string, depth: number) {
    if (depth > 2) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile()) {
        const info = await stat(full).catch(() => null);
        if (!info || info.mtimeMs < sinceMs - 1500) continue;
        const relInside = path.relative(absDir, full).split(path.sep).join('/');
        const relFromRoot = `${outputFolder}/${relInside}`;
        const safe = resolveSafeOutputMediaPath(relFromRoot, customRoot);
        found.push({
          name: entry.name,
          category: relInside.includes('/') ? relInside.split('/')[0] : 'root',
          url: safe.url,
          absPath: full,
          size: info.size,
          mimeType: guessMimeTypeFromPath(full),
        });
      }
    }
  }

  await walk(absDir, 0);
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  const { canvasId } = await params;
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const tempPreviewFiles: string[] = [];

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(formatSseEvent(event, data)));
        } catch {
          // stream closed by client
        }
      };

      const close = () => {
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      try {
        const body = (await request.json().catch(() => ({}))) as {
          message?: string;
          history?: CanvasAgentHistoryMessage[];
          graph?: SerializedCanvasGraph;
          canvasTitle?: string;
          selectedNodeId?: string | null;
          characters?: Array<{ entityId?: string | null; displayName: string }>;
          model?: string;
          engine?: 'agy' | 'codex';
          creativeMode?: 'fast' | 'autonomous';
          attachments?: Array<{
            kind?: 'image' | 'video';
            name?: string;
            url?: string;
            mimeType?: string;
            size?: number;
            durationSec?: number | null;
          }>;
        };

        const rawAttachments = Array.isArray(body.attachments)
          ? body.attachments.filter(
              (a) =>
                a &&
                (a.kind === 'image' || a.kind === 'video') &&
                typeof a.url === 'string' &&
                a.url.trim()
            )
          : [];

        const rawMessage = String(body.message || '').trim();
        if (!rawMessage && rawAttachments.length === 0) {
          send('error', { message: '请输入指令，或粘贴/上传图片或视频素材。' });
          close();
          return;
        }
        const message =
          rawMessage ||
          '请分析我附带的参考素材，并结合当前画布给出建议或挂载到合适节点。';

        const settings = await readProviderSettingsFromCookie();
        const engine: 'agy' | 'codex' =
          body.engine === 'codex' || body.engine === 'agy'
            ? body.engine
            : settings.runtimeMode === 'local-cli'
              ? settings.localCliProvider
              : 'agy';
        const creativeMode: 'fast' | 'autonomous' =
          body.creativeMode === 'autonomous' ? 'autonomous' : 'fast';

        if (engine === 'codex' && !resolveCodexCliPath(settings.codexCliPath)) {
          send('error', {
            message: '未检测到本机 Codex CLI，请先安装并执行 codex login。',
          });
          close();
          return;
        }
        if (engine === 'agy' && !resolveAgyCliPath(settings.agyCliPath)) {
          send('error', {
            message:
              '未检测到本机 Antigravity CLI（agy），请先在终端执行 agy login。',
          });
          close();
          return;
        }

        send('status', {
          stage: 'analyzing',
          text: '正在读取当前画布节点与产物目录上下文…',
        });

        const canvasDoc = await findLocalCanvasDocumentById(canvasId);
        const outputFolder =
          canvasDoc?.outputFolder?.trim() ||
          sanitizeOutputFolderName(
            body.canvasTitle || canvasDoc?.title || '未命名作品',
            canvasId
          );
        const outputDirAbs =
          creativeMode === 'autonomous' || settings.runtimeMode === 'local-cli'
            ? await ensureCanvasOutputDirs(outputFolder, settings.outputDirRoot)
            : undefined;

        const existingCharacters = Array.isArray(body.characters)
          ? body.characters.filter(
              (c): c is { entityId?: string | null; displayName: string } =>
                Boolean(
                  c && typeof c.displayName === 'string' && c.displayName.trim()
                )
            )
          : [];

        const model =
          engine === 'codex'
            ? String(body.model || settings.codexDefaultModel || 'gpt-6.2-sol').trim()
            : normalizeAgyModelForExecution(
                String(body.model || ''),
                settings.agyDefaultModel
              );

        const graph = body.graph || createEmptyCanvasGraph();
        const canvasContext = serializeCanvasContextForAgent(graph, {
          canvasTitle: body.canvasTitle,
          selectedNodeId: body.selectedNodeId,
          existingCharacters,
        });

        const resolvedAttachments: Array<{
          kind: 'image' | 'video';
          name: string;
          localPath: string | null;
          url: string;
          durationSec?: number | null;
        }> = [];
        const attachedImagePaths: string[] = [];

        for (const att of rawAttachments.slice(0, 6)) {
          const url = String(att.url || '').trim();
          const kind = att.kind === 'video' ? 'video' : 'image';
          const name = String(att.name || (kind === 'video' ? '参考视频' : '参考图片')).trim();
          const localPath = resolveLocalMediaPathFromUrl(url, settings.outputDirRoot);
          resolvedAttachments.push({
            kind,
            name,
            localPath,
            url,
            durationSec:
              typeof att.durationSec === 'number' ? att.durationSec : null,
          });
          if (!localPath || !existsSync(localPath)) continue;
          if (kind === 'image') {
            attachedImagePaths.push(localPath);
          } else {
            // Extract a compact 4-frame contact strip so vision models can inspect video content
            const tmpStrip = path.join(
              os.tmpdir(),
              `vs-chat-vid-${randomUUID().slice(0, 8)}.png`
            );
            try {
              const dur =
                typeof att.durationSec === 'number' && att.durationSec > 0
                  ? att.durationSec
                  : 8;
              const fps = (4 / Math.max(1, dur)).toFixed(4);
              await execFileAsync(
                'ffmpeg',
                [
                  '-y',
                  '-i',
                  localPath,
                  '-vf',
                  `fps=${fps},scale=320:-2,tile=4x1`,
                  '-frames:v',
                  '1',
                  tmpStrip,
                ],
                { timeout: 15_000 }
              );
              if (existsSync(tmpStrip)) {
                tempPreviewFiles.push(tmpStrip);
                attachedImagePaths.push(tmpStrip);
              }
            } catch {
              // Non-fatal: still pass the raw video localPath in prompt text
            }
          }
        }

        const prompt = buildCanvasAgentPrompt({
          message,
          history: Array.isArray(body.history) ? body.history : [],
          canvasContext,
          defaultVideoEngine: settings.videoEngine,
          runtimeMode: settings.runtimeMode,
          localImageProvider: settings.localImageProvider,
          creativeMode,
          outputDirAbs,
          attachments: resolvedAttachments,
        });

        send('status', {
          stage: 'thinking',
          text:
            engine === 'codex'
              ? creativeMode === 'autonomous'
                ? 'Codex 正在自由发挥创作（可直接生图并写入产物目录）…'
                : 'Codex 正在构思并生成画布指令…'
              : creativeMode === 'autonomous'
                ? 'Antigravity 正在自由发挥创作（可调用 image-generator 直出图片）…'
                : 'AI 导演正在构思并生成画布指令…',
          model,
          engine,
          creativeMode,
        });

        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': ping\n\n'));
          } catch {
            if (heartbeat) {
              clearInterval(heartbeat);
              heartbeat = null;
            }
          }
        }, 5000);

        const startedAtMs = Date.now();
        let responseText = '';
        let durationSeconds: number | null = null;

        if (engine === 'codex') {
          const res = await runCodexExecSync({
            cliPath: settings.codexCliPath,
            prompt,
            model,
            cwd: process.cwd(),
            addDirs: outputDirAbs
              ? [outputDirAbs, LOCAL_MEDIA_ROOT]
              : [LOCAL_MEDIA_ROOT],
            imagePaths: attachedImagePaths.length > 0 ? attachedImagePaths : undefined,
            sandboxMode:
              creativeMode === 'autonomous' ? 'danger-full-access' : 'read-only',
            timeoutSec:
              creativeMode === 'autonomous'
                ? Math.max(settings.codexTimeoutSec || 300, 360)
                : Math.max(settings.codexTimeoutSec || 180, 180),
            signal: request.signal,
            onStatus: (hint) => {
              send('status', { stage: 'thinking', text: hint, model, engine });
            },
          });
          responseText = res.text;
          durationSeconds = res.durationSeconds;
        } else if (creativeMode === 'autonomous') {
          const res = await runAgyImageSubagentSync({
            cliPath: settings.agyCliPath,
            prompt,
            model,
            addDirs: outputDirAbs
              ? [outputDirAbs, LOCAL_MEDIA_ROOT]
              : [LOCAL_MEDIA_ROOT],
            timeoutSec: Math.max(settings.agyTimeoutSec || 180, 360),
            signal: request.signal,
          });
          responseText = res.text;
          durationSeconds = res.durationSeconds;
        } else {
          const res = await runAgyPrintSync({
            cliPath: settings.agyCliPath,
            prompt,
            model,
            imageLocalPaths:
              attachedImagePaths.length > 0 ? attachedImagePaths : undefined,
            addDirs: outputDirAbs
              ? [outputDirAbs, LOCAL_MEDIA_ROOT]
              : [LOCAL_MEDIA_ROOT],
            timeoutSec: Math.max(settings.agyTimeoutSec || 180, 180),
            signal: request.signal,
          });
          responseText = res.text;
          durationSeconds = res.durationSeconds;
        }

        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }

        send('status', {
          stage: 'applying',
          text: '正在解析并同步挂载产物到画布…',
        });

        const defaultVideoModel =
          settings.runtimeMode === 'local-cli' || settings.videoEngine === 'comfyui'
            ? 'comfyui-video'
            : 'gflow-omni-1.2-flash';
        const defaultImageModel =
          settings.runtimeMode === 'local-cli'
            ? settings.localImageProvider === 'agy'
              ? 'agy-image'
              : 'codex-image'
            : 'gflow-nano-banana-3';
        const defaultAudioModel =
          settings.runtimeMode === 'local-cli'
            ? 'local-edge-tts'
            : 'gflow-edge-tts';

        const parsed = parseCanvasAgentResponse(responseText, {
          existingCharacters,
          defaultVideoModel,
          defaultImageModel,
          defaultAudioModel,
          runtimeMode: settings.runtimeMode,
          userMessage: message,
        });

        // Hydrate any local file paths emitted by autonomous Codex / AGY runs
        const hydratedActions: CanvasAgentAction[] = [];
        for (const action of parsed.actions) {
          if (action.type === 'add_node') {
            const next = { ...action };
            if (next.imagePath) {
              const m = await hydrateLocalMediaFromPath({
                rawPath: next.imagePath,
                outputFolder,
                customRoot: settings.outputDirRoot,
                category: 'images',
              });
              if (m) next.image = m;
            }
            if (next.avatarPath) {
              const m = await hydrateLocalMediaFromPath({
                rawPath: next.avatarPath,
                outputFolder,
                customRoot: settings.outputDirRoot,
                category: 'characters',
              });
              if (m) next.avatar = m;
            }
            if (next.videoPath) {
              const m = await hydrateLocalMediaFromPath({
                rawPath: next.videoPath,
                outputFolder,
                customRoot: settings.outputDirRoot,
                category: 'videos',
              });
              if (m) next.video = m;
            }
            if (next.audioPath) {
              const m = await hydrateLocalMediaFromPath({
                rawPath: next.audioPath,
                outputFolder,
                customRoot: settings.outputDirRoot,
                category: 'audio',
              });
              if (m) next.audio = m;
            }
            hydratedActions.push(next);
          } else if (action.type === 'update_node') {
            const nextPatch = { ...action.patch };
            if (nextPatch.imagePath) {
              const m = await hydrateLocalMediaFromPath({
                rawPath: nextPatch.imagePath,
                outputFolder,
                customRoot: settings.outputDirRoot,
                category: 'images',
              });
              if (m) nextPatch.image = m;
            }
            if (nextPatch.avatarPath) {
              const m = await hydrateLocalMediaFromPath({
                rawPath: nextPatch.avatarPath,
                outputFolder,
                customRoot: settings.outputDirRoot,
                category: 'characters',
              });
              if (m) nextPatch.avatar = m;
            }
            if (nextPatch.videoPath) {
              const m = await hydrateLocalMediaFromPath({
                rawPath: nextPatch.videoPath,
                outputFolder,
                customRoot: settings.outputDirRoot,
                category: 'videos',
              });
              if (m) nextPatch.video = m;
            }
            if (nextPatch.audioPath) {
              const m = await hydrateLocalMediaFromPath({
                rawPath: nextPatch.audioPath,
                outputFolder,
                customRoot: settings.outputDirRoot,
                category: 'audio',
              });
              if (m) nextPatch.audio = m;
            }
            hydratedActions.push({ ...action, patch: nextPatch });
          } else {
            hydratedActions.push(action);
          }
        }

        const createdFiles = outputDirAbs
          ? await scanCreatedOutputFiles(
              outputFolder,
              outputDirAbs,
              startedAtMs,
              settings.outputDirRoot
            )
          : [];

        send('result', {
          reply: parsed.reply,
          actions: hydratedActions,
          model,
          engine,
          creativeMode,
          durationSeconds,
          outputFolder,
          createdFiles,
        });
        send('done', {});
      } catch (error) {
        send('error', {
          message:
            error instanceof Error ? error.message : 'AI 导演处理失败，请重试。',
        });
      } finally {
        for (const tmp of tempPreviewFiles) {
          await unlink(tmp).catch(() => {});
        }
        close();
      }
    },
    cancel() {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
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
