import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parseAgyPrintJsonOutput, resolveAgyCliPath } from '@/lib/agy/client';
import { runCodexExecSync } from '@/lib/codex/client';
import { pruneFinishedMapEntries } from '@/lib/memory-prune';
import { LOCAL_MEDIA_ROOT, resolveOutputRoot } from '@/lib/storage/local';
import type { LocalCliProvider } from '@/lib/types';

export interface CliImageReference {
  absPath: string;
  role: 'scene' | 'character' | 'reference';
  label?: string;
}

export interface CliImageTaskSnapshot {
  taskId: string;
  provider: LocalCliProvider;
  status: 'running' | 'completed' | 'failed' | 'canceled';
  targetAbsPath: string;
  savedPath: string | null;
  statusMessage: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationSeconds: number | null;
}

interface CliImageTaskRecord extends CliImageTaskSnapshot {
  abortController?: AbortController;
}

const globalForCliImg = globalThis as typeof globalThis & {
  __localCliImageTasks?: Map<string, CliImageTaskRecord>;
};

function getRegistry(): Map<string, CliImageTaskRecord> {
  if (!globalForCliImg.__localCliImageTasks) {
    globalForCliImg.__localCliImageTasks = new Map();
  }
  return globalForCliImg.__localCliImageTasks;
}

export interface ClassifiedCliImageFailure {
  isTransient: boolean;
  message: string;
}

export function classifyCliImageFailure(
  text: string,
  provider: LocalCliProvider
): ClassifiedCliImageFailure | null {
  const raw = String(text || '').trim();
  if (!raw) return null;

  const isCapacityOrTransient =
    /\b(?:503|429)\b|UNAVAILABLE|No capacity available|RESOURCE_EXHAUSTED|rate[\s_-]*limit|overloaded|temporarily unavailable|ECONNRESET|ETIMEDOUT/i.test(
      raw
    );
  if (!isCapacityOrTransient) return null;

  const modelMatch = raw.match(/model\s+([a-zA-Z0-9._-]+)/i);
  const modelHint = modelMatch?.[1] ? `（${modelMatch[1]}）` : '';
  const codeHint = /\b429\b|RESOURCE_EXHAUSTED|rate[\s_-]*limit/i.test(raw)
    ? 'HTTP 429 限流'
    : 'HTTP 503 容量紧张';

  const providerLabel =
    provider === 'agy' ? 'Antigravity 生图服务' : 'Codex 生图服务';
  const altLabel =
    provider === 'agy'
      ? '「Codex CLI · 原生生图」'
      : '「Antigravity CLI · 原生生图」';

  return {
    isTransient: true,
    message: `${providerLabel}${modelHint}当前${codeHint}，已自动重试仍无空闲算力；请稍后重试，或在右侧将模型切换为${altLabel}继续生成。`,
  };
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('已取消'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('已取消'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function extractSavedImagePathFromText(text: string): string | null {
  const raw = String(text || '').trim();
  if (!raw) return null;

  // Try JSON savedPath first
  const jsonMatch = raw.match(/\{[\s\S]*?"savedPath"\s*:\s*"([^"]+)"[\s\S]*?\}/);
  if (jsonMatch?.[1]) {
    return jsonMatch[1].trim();
  }

  // Fallback: absolute image file path mentioned in text
  const pathMatches = raw.match(
    /(\/(?:Users|tmp|var|private|home|opt)[^\s"'`<>()]*?\.(?:png|jpe?g|webp))/gi
  );
  if (pathMatches && pathMatches.length > 0) {
    for (let i = pathMatches.length - 1; i >= 0; i--) {
      if (existsSync(pathMatches[i])) {
        return pathMatches[i];
      }
    }
    return pathMatches[pathMatches.length - 1];
  }

  return null;
}

export function buildCliImageGenerationPrompt({
  provider,
  prompt,
  aspectRatio = '16:9',
  resolution = '1K',
  referenceImages = [],
  targetAbsPath,
  isCharacterPortrait = false,
}: {
  provider: LocalCliProvider;
  prompt: string;
  aspectRatio?: string;
  resolution?: string;
  referenceImages?: CliImageReference[];
  targetAbsPath: string;
  isCharacterPortrait?: boolean;
}): string {
  const refLines = referenceImages
    .map((ref, idx) => {
      const roleLabel =
        ref.role === 'scene'
          ? '场景主锚点参考图（保持相同空间布局、装修陈设、固定道具与光影色调）'
          : ref.role === 'character'
            ? `角色一致性参考图${ref.label ? `（@${ref.label}，严格保持五官、发型与服装一致）` : ''}`
            : '视觉参考图';
      return `- 参考图 ${idx + 1} [${roleLabel}]：${ref.absPath}`;
    })
    .join('\n');

  const toolInstruction =
    provider === 'codex'
      ? `【必须调用的生图工具】
- 请直接调用 Codex 内置的 \`image_gen\`（\`image_gen.imagegen\`）工具生成真实位图图片，严禁用 SVG/HTML/Canvas/Python 脚本手绘占位图！
- 若提供了本地参考图，请先结合参考图（已通过 -i 附上或用 view_image 查看）再调用 \`image_gen\` 生成新画面，保持人物与场景高度一致。
- 生成完成后，将最终选定的图片复制或移动到精确目标路径：\`${targetAbsPath}\`（如目录不存在请先 mkdir -p），不要仅留在 \`$CODEX_HOME/generated_images\`。`
      : `【必须调用的生图工具】
- 请直接调用 Antigravity CLI 内置的 \`image-generator\` 子代理（Nano Banana）生成真实位图图片。
- 严禁调用任何 Google Flow MCP（\`flow_*\`）工具，严禁用 SVG/HTML/Canvas/Python 脚本手绘占位图！
- 生成完成后，将最终图片文件复制或移动到精确目标路径：\`${targetAbsPath}\`（如目录不存在请先 mkdir -p）。`;

  const qualityLine = `画幅比例：${aspectRatio || '16:9'}；清晰度目标：${resolution || '1K'}${
    isCharacterPortrait
      ? '；角色定妆照要求：纯白干净无杂物背景、棚拍均匀布光、人物居中、无文字水印'
      : '；画面中严禁出现任何文字、字幕、水印或边框'
  }。`;

  return `${toolInstruction}

【创作要求】
${qualityLine}
${refLines ? `\n【参考图清单】\n${refLines}\n` : ''}
【画面提示词】
${prompt.trim()}

【输出格式要求】
图片成功保存到 \`${targetAbsPath}\` 并确认文件存在且非空后，最后一行请仅输出严格 JSON：
{"savedPath":"${targetAbsPath}"}`;
}

async function findNewestImageSince(
  dirs: string[],
  sinceMs: number
): Promise<string | null> {
  let bestPath: string | null = null;
  let bestMtime = 0;

  async function scanDir(dir: string, depth: number) {
    if (depth > 3 || !existsSync(dir)) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await scanDir(full, depth + 1);
      } else if (/\.(png|jpe?g|webp)$/i.test(entry.name)) {
        const info = await stat(full).catch(() => null);
        if (info && info.isFile() && info.size > 512 && info.mtimeMs >= sinceMs - 2000) {
          if (info.mtimeMs > bestMtime) {
            bestMtime = info.mtimeMs;
            bestPath = full;
          }
        }
      }
    }
  }

  for (const dir of dirs) {
    await scanDir(dir, 0);
  }
  return bestPath;
}

export async function resolveGeneratedImageOutput({
  targetAbsPath,
  responseText,
  startedAtMs,
  extraScanDirs = [],
}: {
  targetAbsPath: string;
  responseText: string;
  startedAtMs: number;
  extraScanDirs?: string[];
}): Promise<string> {
  await mkdir(path.dirname(targetAbsPath), { recursive: true });

  const checkValid = async (p: string) => {
    const info = await stat(p).catch(() => null);
    return Boolean(info && info.isFile() && info.size > 512);
  };

  if (await checkValid(targetAbsPath)) {
    return targetAbsPath;
  }

  const extracted = extractSavedImagePathFromText(responseText);
  if (extracted && (await checkValid(extracted))) {
    if (path.resolve(extracted) !== path.resolve(targetAbsPath)) {
      await copyFile(extracted, targetAbsPath);
    }
    if (await checkValid(targetAbsPath)) {
      return targetAbsPath;
    }
  }

  const newest = await findNewestImageSince(
    [path.dirname(targetAbsPath), ...extraScanDirs],
    startedAtMs
  );
  if (newest && (await checkValid(newest))) {
    if (path.resolve(newest) !== path.resolve(targetAbsPath)) {
      await copyFile(newest, targetAbsPath);
    }
    if (await checkValid(targetAbsPath)) {
      return targetAbsPath;
    }
  }

  throw new Error(
    `CLI 生图完成但未在目标路径检测到有效图片（${targetAbsPath}）。模型返回摘要：${responseText.slice(0, 220)}`
  );
}

export async function runAgyImageSubagentSync({
  cliPath,
  prompt,
  model,
  addDirs,
  timeoutSec = 300,
  signal,
}: {
  cliPath?: string;
  prompt: string;
  model?: string;
  addDirs?: string[];
  timeoutSec?: number;
  signal?: AbortSignal;
}): Promise<{ text: string; durationSeconds: number }> {
  const bin = resolveAgyCliPath(cliPath);
  if (!bin) {
    throw new Error('未检测到本机 Antigravity CLI（agy），请先执行 agy login。');
  }
  const clampedSec = Math.max(30, Math.min(900, Math.floor(timeoutSec)));
  const args: string[] = [
    '--mode',
    'auto',
    '--dangerously-skip-permissions',
    '--disable-slash-commands',
  ];
  if (model?.trim()) {
    args.push('--model', model.trim());
  }
  if (Array.isArray(addDirs)) {
    for (const dir of addDirs) {
      if (dir?.trim()) {
        args.push('--add-dir', dir.trim());
      }
    }
  }
  args.push(
    '--output-format',
    'json',
    '--print-timeout',
    `${clampedSec}s`,
    `--print=${prompt}`
  );

  const startedAt = Date.now();
  const home = os.homedir();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: process.env.HOME || home,
    PATH: Array.from(
      new Set([
        path.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        ...(process.env.PATH || '').split(':').filter(Boolean),
      ])
    ).join(':'),
    NO_COLOR: '1',
  };

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const terminate = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2_000);
    };

    const timeoutTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        terminate();
        reject(new Error(`Antigravity CLI 生图超时（超过 ${clampedSec} 秒）`));
      }
    }, clampedSec * 1000);

    const onAbort = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timeoutTimer);
        terminate();
        reject(new Error('已取消 Antigravity CLI 生图'));
      }
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`启动 Antigravity CLI 失败：${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      const durationSeconds = Math.round(((Date.now() - startedAt) / 1000) * 10) / 10;
      try {
        const parsed = parseAgyPrintJsonOutput(stdout, stderr, code ?? 1);
        resolve({ text: parsed.text, durationSeconds });
      } catch (err) {
        if (stdout.trim()) {
          resolve({ text: stdout.trim(), durationSeconds });
          return;
        }
        reject(err);
      }
    });
  });
}

export function submitCliImageAsyncTask({
  provider,
  prompt,
  aspectRatio,
  resolution,
  referenceImages = [],
  targetAbsPath,
  isCharacterPortrait = false,
  codexCliPath,
  codexModel,
  codexTimeoutSec = 300,
  agyCliPath,
  agyModel,
  agyTimeoutSec = 300,
  outputRoot,
}: {
  provider: LocalCliProvider;
  prompt: string;
  aspectRatio?: string;
  resolution?: string;
  referenceImages?: CliImageReference[];
  targetAbsPath: string;
  isCharacterPortrait?: boolean;
  codexCliPath?: string;
  codexModel?: string;
  codexTimeoutSec?: number;
  agyCliPath?: string;
  agyModel?: string;
  agyTimeoutSec?: number;
  outputRoot?: string | null;
}): CliImageTaskSnapshot {
  const taskId = `cliimg-${provider}-${randomUUID()}`;
  const abortController = new AbortController();
  const startedAtMs = Date.now();
  const record: CliImageTaskRecord = {
    taskId,
    provider,
    status: 'running',
    targetAbsPath,
    savedPath: null,
    statusMessage:
      provider === 'codex'
        ? '正在通过 Codex CLI（image_gen）生成图片…'
        : '正在通过 Antigravity CLI（image-generator）生成图片…',
    error: null,
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: null,
    durationSeconds: null,
    abortController,
  };
  const reg = getRegistry();
  pruneFinishedMapEntries(reg, { maxFinished: 40, ttlMs: 30 * 60 * 1000 });
  reg.set(taskId, record);

  const effectiveOutputRoot = resolveOutputRoot(outputRoot);
  const fullPrompt = buildCliImageGenerationPrompt({
    provider,
    prompt,
    aspectRatio,
    resolution,
    referenceImages,
    targetAbsPath,
    isCharacterPortrait,
  });

  const runPromise = (async () => {
    await mkdir(path.dirname(targetAbsPath), { recursive: true });
    const codexGenDir = path.join(os.homedir(), '.codex', 'generated_images');
    const agyBrainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    const retryDelaysMs = [6_000, 14_000];
    const maxAttempts = retryDelaysMs.length + 1;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let responseText = '';
      try {
        if (provider === 'codex') {
          const res = await runCodexExecSync({
            cliPath: codexCliPath,
            prompt: fullPrompt,
            model: codexModel,
            cwd: process.cwd(),
            addDirs: [effectiveOutputRoot, LOCAL_MEDIA_ROOT],
            imagePaths: referenceImages.map((r) => r.absPath),
            sandboxMode: 'danger-full-access',
            timeoutSec: Math.max(codexTimeoutSec || 300, 180),
            signal: abortController.signal,
            onStatus: (hint) => {
              if (record.status === 'running') {
                record.statusMessage = hint;
              }
            },
          });
          responseText = res.text;
        } else {
          const res = await runAgyImageSubagentSync({
            cliPath: agyCliPath,
            prompt: fullPrompt,
            model: agyModel,
            addDirs: [effectiveOutputRoot, LOCAL_MEDIA_ROOT],
            timeoutSec: Math.max(agyTimeoutSec || 300, 180),
            signal: abortController.signal,
          });
          responseText = res.text;
        }

        const classified = classifyCliImageFailure(responseText, provider);
        if (classified) {
          throw Object.assign(new Error(classified.message), {
            __isTransient: classified.isTransient,
          });
        }

        const saved = await resolveGeneratedImageOutput({
          targetAbsPath,
          responseText,
          startedAtMs,
          extraScanDirs:
            provider === 'codex'
              ? [codexGenDir]
              : [agyBrainDir],
        });
        return saved;
      } catch (err) {
        if (abortController.signal.aborted) {
          throw err;
        }
        const rawErrMsg = err instanceof Error ? err.message : String(err);
        const classified = classifyCliImageFailure(rawErrMsg, provider);
        const isTransient = Boolean(
          (err as { __isTransient?: boolean } | null)?.__isTransient ||
            classified?.isTransient
        );
        lastError = classified
          ? new Error(classified.message)
          : err instanceof Error
            ? err
            : new Error(rawErrMsg);

        if (isTransient && attempt < maxAttempts) {
          const waitMs = retryDelaysMs[attempt - 1];
          const waitSec = Math.round(waitMs / 1000);
          record.statusMessage = `服务端容量紧张，${waitSec} 秒后自动第 ${attempt + 1}/${maxAttempts} 次重试…`;
          await sleepWithAbort(waitMs, abortController.signal);
          record.statusMessage =
            provider === 'codex'
              ? `正在第 ${attempt + 1}/${maxAttempts} 次重试 Codex CLI（image_gen）…`
              : `正在第 ${attempt + 1}/${maxAttempts} 次重试 Antigravity CLI（image-generator）…`;
          continue;
        }
        throw lastError;
      }
    }

    throw lastError || new Error('CLI 生图失败');
  })();

  void runPromise
    .then((savedPath) => {
      if (record.status !== 'running') return;
      record.status = 'completed';
      record.savedPath = savedPath;
      record.finishedAt = new Date().toISOString();
      record.durationSeconds = Math.round(((Date.now() - startedAtMs) / 1000) * 10) / 10;
      record.statusMessage = '图片生成完成';
    })
    .catch((err) => {
      if (record.status !== 'running') return;
      record.status = abortController.signal.aborted ? 'canceled' : 'failed';
      record.finishedAt = new Date().toISOString();
      record.durationSeconds = Math.round(((Date.now() - startedAtMs) / 1000) * 10) / 10;
      record.error = err instanceof Error ? err.message : String(err);
      record.statusMessage = record.error;
    });

  return {
    taskId: record.taskId,
    provider: record.provider,
    status: record.status,
    targetAbsPath: record.targetAbsPath,
    savedPath: null,
    statusMessage: record.statusMessage,
    error: null,
    startedAt: record.startedAt,
    finishedAt: null,
    durationSeconds: null,
  };
}

export function pollCliImageAsyncTask(
  taskId: string | null | undefined
): CliImageTaskSnapshot | null {
  if (!taskId) return null;
  const record = getRegistry().get(taskId);
  if (!record) return null;
  return {
    taskId: record.taskId,
    provider: record.provider,
    status: record.status,
    targetAbsPath: record.targetAbsPath,
    savedPath: record.savedPath,
    statusMessage: record.statusMessage,
    error: record.error,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    durationSeconds: record.durationSeconds,
  };
}

export function cancelCliImageAsyncTask(
  taskId: string | null | undefined
): boolean {
  if (!taskId) return false;
  const record = getRegistry().get(taskId);
  if (!record || record.status !== 'running') return false;
  record.status = 'canceled';
  record.finishedAt = new Date().toISOString();
  record.error = '用户已取消';
  record.abortController?.abort();
  return true;
}
