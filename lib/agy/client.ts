import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

import {
  AgyAcpError,
  listAgyAcpModels,
  runAgyAcpPrompt,
} from '@/lib/agy/acp-daemon';
import type {
  AgyAsyncTaskSnapshot,
  AgyModelFamily,
  AgyModelInfo,
  AgyPrintResult,
  AgyStatusSnapshot,
  AgyTokenUsage,
  AgyUsageEntry,
} from '@/lib/agy/types';

const execFileAsync = promisify(execFile);

const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_AGY_MODEL = 'gemini-4-hydrogen-medium';
const DEFAULT_TIMEOUT_SEC = 180;
const LEGACY_TEXT_MODELS = new Set(['gemini-3-flash']);

interface AgyModelsCacheEntry {
  cliPath: string;
  version: string | null;
  models: AgyModelInfo[];
  cachedAt: string;
  expiresAt: number;
}

interface AgyAsyncTaskRecord extends AgyAsyncTaskSnapshot {
  process?: ChildProcess;
  abortController?: AbortController;
  killTimer?: ReturnType<typeof setTimeout>;
  timeoutTimer?: ReturnType<typeof setTimeout>;
}

const globalForAgy = globalThis as typeof globalThis & {
  __agyModelsCache?: AgyModelsCacheEntry;
  __agyTaskRegistry?: Map<string, AgyAsyncTaskRecord>;
};

function getTaskRegistry(): Map<string, AgyAsyncTaskRecord> {
  if (!globalForAgy.__agyTaskRegistry) {
    globalForAgy.__agyTaskRegistry = new Map();
  }
  return globalForAgy.__agyTaskRegistry;
}

function buildSpawnEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extraPaths = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  const currentPath = process.env.PATH || '';
  const merged = Array.from(
    new Set([...extraPaths, ...currentPath.split(':').filter(Boolean)])
  ).join(':');

  return {
    ...process.env,
    HOME: process.env.HOME || home,
    PATH: merged,
    NO_COLOR: '1',
  };
}

export function resolveAgyCliPath(customPath?: string): string | null {
  const candidates: string[] = [];
  if (customPath?.trim()) {
    candidates.push(customPath.trim());
  }
  if (process.env.AGY_CLI_PATH?.trim()) {
    candidates.push(process.env.AGY_CLI_PATH.trim());
  }
  const home = os.homedir();
  candidates.push(
    path.join(home, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy'
  );

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }

  try {
    const resolved = execFileSync('which', ['agy'], {
      env: buildSpawnEnv(),
      encoding: 'utf8',
      timeout: 3_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (resolved && existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // ignore
  }

  return null;
}

export function stripAnsiAndCarriage(text: string): string {
  return String(text || '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '\n');
}

function detectModelFamily(id: string, label: string): AgyModelFamily {
  const combined = `${id} ${label}`.toLowerCase();
  if (combined.includes('orchestrator')) return 'orchestrator';
  if (combined.includes('claude')) return 'claude';
  if (combined.includes('gemini')) return 'gemini';
  return 'other';
}

export function parseAgyModelsOutput(stdout: string): AgyModelInfo[] {
  const cleaned = stripAnsiAndCarriage(stdout);
  const seen = new Set<string>();
  const models: AgyModelInfo[] = [];

  for (const rawLine of cleaned.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/fetching available models/i.test(line)) continue;
    const match = line.match(/^([a-zA-Z0-9._:/-]+)(?:\t+|\s{2,})(.+)$/);
    if (!match) continue;
    const id = match[1].trim();
    const label = match[2].trim();
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      label,
      family: detectModelFamily(id, label),
    });
  }

  return models;
}

export function parseAgyUsageOutput(stdout: string): AgyUsageEntry[] {
  const cleaned = stripAnsiAndCarriage(stdout);
  const entries: AgyUsageEntry[] = [];

  for (const rawLine of cleaned.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('\t').map((p) => p.trim());
    if (parts.length < 3) continue;
    entries.push({
      group: parts[0],
      metric: parts[1],
      remaining: parts[2],
      resetAt: parts[3] || null,
    });
  }

  return entries;
}

export function normalizeAgyModelForExecution(
  requestedModel: string,
  fallbackModel?: string,
  knownModels?: AgyModelInfo[]
): string {
  const trimmed = String(requestedModel || '').trim();
  const fallback =
    fallbackModel?.trim() || knownModels?.[0]?.id || DEFAULT_AGY_MODEL;

  if (!trimmed || LEGACY_TEXT_MODELS.has(trimmed)) {
    return fallback;
  }

  return trimmed;
}

export function buildAgyPrintArgs({
  prompt,
  model,
  effort,
  timeoutSec,
  disableSlashCommands = true,
  addDirs,
  jsonSchema,
}: {
  prompt: string;
  model?: string;
  effort?: string;
  timeoutSec?: number;
  disableSlashCommands?: boolean;
  addDirs?: string[];
  jsonSchema?: string;
}): string[] {
  const args: string[] = [];

  if (disableSlashCommands) {
    args.push('--disable-slash-commands');
  }
  if (model?.trim()) {
    args.push('--model', model.trim());
  }
  if (effort?.trim()) {
    args.push('--effort', effort.trim());
  }
  if (Array.isArray(addDirs)) {
    for (const dir of addDirs) {
      if (dir?.trim()) {
        args.push('--add-dir', dir.trim());
      }
    }
  }
  if (jsonSchema?.trim()) {
    args.push('--json-schema', jsonSchema.trim());
  }
  args.push('--output-format', 'json');
  const clampedTimeout =
    typeof timeoutSec === 'number' && Number.isFinite(timeoutSec)
      ? Math.max(15, Math.min(600, Math.floor(timeoutSec)))
      : DEFAULT_TIMEOUT_SEC;
  args.push('--print-timeout', `${clampedTimeout}s`);
  // Always attach prompt with `--print=` as the final argument so flags and leading `-` prompts never collide.
  args.push(`--print=${prompt}`);

  return args;
}

function mapUsage(raw: unknown): AgyTokenUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const usage: AgyTokenUsage = {};
  if (typeof obj.input_tokens === 'number') usage.inputTokens = obj.input_tokens;
  if (typeof obj.output_tokens === 'number') usage.outputTokens = obj.output_tokens;
  if (typeof obj.thinking_tokens === 'number') {
    usage.thinkingTokens = obj.thinking_tokens;
  }
  if (typeof obj.cache_read_tokens === 'number') {
    usage.cacheReadTokens = obj.cache_read_tokens;
  }
  if (typeof obj.total_tokens === 'number') usage.totalTokens = obj.total_tokens;
  return Object.keys(usage).length > 0 ? usage : null;
}

function normalizeAgyErrorMessage(raw: string): string {
  const cleaned = stripAnsiAndCarriage(raw).trim();
  if (/authentication required|not logged in|sign in|login required/i.test(cleaned)) {
    return '本机 Antigravity CLI 尚未登录，请先在终端执行 agy login 后重试。';
  }
  if (/timed? ?out|deadline exceeded/i.test(cleaned)) {
    return 'Antigravity CLI 执行超时，可在「工作台设置」中调大单次超时时间或改用更轻量模型。';
  }
  return cleaned || 'Antigravity CLI 执行失败';
}

function extractLastJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = stripAnsiAndCarriage(text).trim();
  if (!cleaned) return null;

  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall back to scanning lines from the end
  }

  const lines = cleaned.split('\n').reverse();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      continue;
    }
  }

  return null;
}

export function parseAgyPrintJsonOutput(
  stdout: string,
  stderr: string,
  exitCode: number
): AgyPrintResult {
  const envelope = extractLastJsonObject(stdout);

  if (envelope) {
    const status = String(envelope.status || '').toUpperCase();
    const errorStr =
      typeof envelope.error === 'string' ? envelope.error.trim() : '';
    const responseText =
      typeof envelope.response === 'string' ? envelope.response.trim() : '';

    if (status && status !== 'SUCCESS') {
      throw new Error(normalizeAgyErrorMessage(errorStr || stderr || status));
    }

    if (exitCode !== 0 && !responseText) {
      throw new Error(
        normalizeAgyErrorMessage(errorStr || stderr || `退出码 ${exitCode}`)
      );
    }

    if (!responseText) {
      throw new Error('Antigravity CLI 返回了空内容，请检查提示词或更换模型重试。');
    }

    return {
      text: responseText,
      conversationId:
        typeof envelope.conversation_id === 'string' &&
        envelope.conversation_id.trim()
          ? envelope.conversation_id.trim()
          : null,
      status: status || 'SUCCESS',
      durationSeconds:
        typeof envelope.duration_seconds === 'number'
          ? envelope.duration_seconds
          : null,
      usage: mapUsage(envelope.usage),
      rawPayload: envelope,
    };
  }

  if (exitCode !== 0) {
    throw new Error(
      normalizeAgyErrorMessage(stderr || stdout || `退出码 ${exitCode}`)
    );
  }

  const fallbackText = stripAnsiAndCarriage(stdout).trim();
  if (!fallbackText) {
    throw new Error('Antigravity CLI 未返回有效内容。');
  }

  return {
    text: fallbackText,
    conversationId: null,
    status: 'SUCCESS',
    durationSeconds: null,
    usage: null,
    rawPayload: null,
  };
}

export function composeAgyCanvasPrompt({
  prompt,
  contextText,
  imageLocalPaths,
  systemHint,
}: {
  prompt: string;
  contextText?: string[];
  imageLocalPaths?: string[];
  systemHint?: string;
}): string {
  const sections: string[] = [
    systemHint?.trim() ||
      '你是「Google Flow 视频工作台」的内置 AI 助手，负责帮助创作者处理分镜策划、提示词润色、旁白文案与文本推理任务。请直接输出最终结果正文，不要寒暄或添加多余解释，也不要修改任何工作区文件或执行破坏性命令。',
  ];

  const validContext = (contextText || [])
    .map((item) => item.trim())
    .filter(Boolean);
  if (validContext.length > 0) {
    sections.push(
      `【上游文本上下文】\n${validContext
        .map((txt, idx) => `(${idx + 1}) ${txt}`)
        .join('\n\n')}`
    );
  }

  const validImages = (imageLocalPaths || [])
    .map((p) => p.trim())
    .filter(Boolean);
  if (validImages.length > 0) {
    sections.push(
      `【上游参考图片本地路径】\n${validImages
        .map((p, idx) => `${idx + 1}. ${p}`)
        .join('\n')}\n如任务需要，请读取上述图片后作答。`
    );
  }

  sections.push(`【当前任务】\n${prompt.trim()}`);
  return sections.join('\n\n');
}

export async function getAgyVersion(cliPath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(cliPath, ['--version'], {
      env: buildSpawnEnv(),
      timeout: 5_000,
    });
    const cleaned = stripAnsiAndCarriage(stdout).trim().split('\n')[0];
    return cleaned || null;
  } catch {
    return null;
  }
}

export async function listAgyModels(options?: {
  cliPath?: string;
  forceRefresh?: boolean;
}): Promise<{
  available: boolean;
  cliPath: string | null;
  version: string | null;
  models: AgyModelInfo[];
  cachedAt: string;
  error?: string;
}> {
  const cliPath = resolveAgyCliPath(options?.cliPath);
  if (!cliPath) {
    return {
      available: false,
      cliPath: null,
      version: null,
      models: [],
      cachedAt: new Date().toISOString(),
      error: '未检测到本机 Antigravity CLI（agy），请确认已安装并在 PATH 中可用。',
    };
  }

  const cached = globalForAgy.__agyModelsCache;
  if (
    !options?.forceRefresh &&
    cached &&
    cached.cliPath === cliPath &&
    Date.now() < cached.expiresAt
  ) {
    return {
      available: true,
      cliPath: cached.cliPath,
      version: cached.version,
      models: cached.models,
      cachedAt: cached.cachedAt,
    };
  }

  try {
    // Prefer persistent isolated ACP daemon (also pre-warms it on workspace load)
    const [version, acpModels] = await Promise.all([
      getAgyVersion(cliPath),
      listAgyAcpModels(cliPath, options?.forceRefresh).catch(() => [] as AgyModelInfo[]),
    ]);

    let models = acpModels;
    if (models.length === 0) {
      const modelsRes = await execFileAsync(cliPath, ['models'], {
        env: buildSpawnEnv(),
        timeout: 20_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      models = parseAgyModelsOutput(modelsRes.stdout);
    }

    const cachedAt = new Date().toISOString();
    if (models.length > 0) {
      globalForAgy.__agyModelsCache = {
        cliPath,
        version,
        models,
        cachedAt,
        expiresAt: Date.now() + MODELS_CACHE_TTL_MS,
      };
    }

    return {
      available: true,
      cliPath,
      version,
      models,
      cachedAt,
      ...(models.length === 0
        ? { error: '未解析到可用模型，请确认已执行 agy login 登录。' }
        : {}),
    };
  } catch (error) {
    const raw =
      error instanceof Error
        ? `${error.message} ${String((error as { stderr?: string }).stderr || '')}`
        : String(error);
    return {
      available: true,
      cliPath,
      version: await getAgyVersion(cliPath),
      models: [],
      cachedAt: new Date().toISOString(),
      error: normalizeAgyErrorMessage(raw),
    };
  }
}

export async function getAgyStatus(options?: {
  cliPath?: string;
  includeUsage?: boolean;
  forceRefresh?: boolean;
}): Promise<AgyStatusSnapshot> {
  const listed = await listAgyModels({
    cliPath: options?.cliPath,
    forceRefresh: options?.forceRefresh,
  });

  if (!listed.available || !listed.cliPath) {
    return {
      ok: false,
      available: false,
      cliPath: null,
      version: null,
      modelsCount: 0,
      error: listed.error,
    };
  }

  let usage: AgyUsageEntry[] | undefined;
  if (options?.includeUsage) {
    try {
      const res = await execFileAsync(listed.cliPath, ['usage'], {
        env: buildSpawnEnv(),
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
      });
      usage = parseAgyUsageOutput(res.stdout);
    } catch {
      usage = undefined;
    }
  }

  return {
    ok: listed.models.length > 0,
    available: true,
    cliPath: listed.cliPath,
    version: listed.version,
    modelsCount: listed.models.length,
    ...(usage ? { usage } : {}),
    ...(listed.error ? { error: listed.error } : {}),
  };
}

async function runAgyPrintLegacy({
  cliPath,
  prompt,
  model,
  effort,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  addDirs,
  jsonSchema,
  signal,
}: {
  cliPath: string;
  prompt: string;
  model: string;
  effort?: string;
  timeoutSec?: number;
  addDirs?: string[];
  jsonSchema?: string;
  signal?: AbortSignal;
}): Promise<AgyPrintResult> {
  if (signal?.aborted) {
    throw new Error('请求已取消');
  }

  const args = buildAgyPrintArgs({
    prompt,
    model,
    effort,
    timeoutSec,
    addDirs,
    jsonSchema,
  });

  return new Promise<AgyPrintResult>((resolve, reject) => {
    const child = spawn(cliPath, args, {
      env: buildSpawnEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 2_000).unref();
      reject(new Error('请求已取消'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 2_000).unref();
      reject(
        new Error(
          'Antigravity CLI 执行超时，可在「工作台设置」中调大单次超时时间或改用更轻量模型。'
        )
      );
    }, (Math.max(15, Math.min(600, timeoutSec)) + 15) * 1000);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`无法启动 Antigravity CLI：${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        resolve(parseAgyPrintJsonOutput(stdout, stderr, code ?? 1));
      } catch (err) {
        reject(err);
      }
    });
  });
}

export async function runAgyPrintSync({
  cliPath: customCliPath,
  prompt,
  model,
  effort,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  addDirs,
  jsonSchema,
  imageLocalPaths,
  signal,
  onTextDelta,
}: {
  cliPath?: string;
  prompt: string;
  model?: string;
  effort?: string;
  timeoutSec?: number;
  addDirs?: string[];
  jsonSchema?: string;
  imageLocalPaths?: string[];
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
}): Promise<AgyPrintResult> {
  const cliPath = resolveAgyCliPath(customCliPath);
  if (!cliPath) {
    throw new Error(
      '未检测到本机 Antigravity CLI（agy），请先安装并执行 agy login，或在「工作台设置」中指定可执行路径。'
    );
  }

  const resolvedModel = normalizeAgyModelForExecution(model || '');

  // Prefer persistent isolated ACP daemon when no --json-schema is required
  if (!jsonSchema?.trim()) {
    try {
      return await runAgyAcpPrompt({
        cliPath,
        prompt,
        model: resolvedModel,
        effort,
        timeoutSec,
        imageLocalPaths,
        signal,
        onTextDelta,
      });
    } catch (err) {
      if (signal?.aborted) {
        throw new Error('请求已取消');
      }
      if (
        err instanceof AgyAcpError &&
        (err.code === 'aborted' || err.code === 'auth' || err.code === 'timeout')
      ) {
        throw err;
      }
      if (
        err instanceof Error &&
        /agy login|已取消|执行超时/i.test(err.message)
      ) {
        throw err;
      }
      // Fall back to legacy --print if ACP is unsupported/unavailable
    }
  }

  return runAgyPrintLegacy({
    cliPath,
    prompt,
    model: resolvedModel,
    effort,
    timeoutSec,
    addDirs,
    jsonSchema,
    signal,
  });
}

function toPublicSnapshot(record: AgyAsyncTaskRecord): AgyAsyncTaskSnapshot {
  return {
    taskId: record.taskId,
    status: record.status,
    model: record.model,
    ...(record.result ? { result: record.result } : {}),
    ...(record.error ? { error: record.error } : {}),
    startedAt: record.startedAt,
    ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}),
  };
}

function pruneOldTasks(registry: Map<string, AgyAsyncTaskRecord>) {
  if (registry.size <= 100) return;
  const now = Date.now();
  for (const [id, rec] of registry.entries()) {
    if (rec.status !== 'running' && rec.finishedAt) {
      if (now - new Date(rec.finishedAt).getTime() > 30 * 60 * 1000) {
        registry.delete(id);
      }
    }
  }
}

export function submitAgyAsyncTask({
  cliPath: customCliPath,
  prompt,
  model,
  effort,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  addDirs,
  jsonSchema,
  imageLocalPaths,
}: {
  cliPath?: string;
  prompt: string;
  model?: string;
  effort?: string;
  timeoutSec?: number;
  addDirs?: string[];
  jsonSchema?: string;
  imageLocalPaths?: string[];
}): AgyAsyncTaskSnapshot {
  const cliPath = resolveAgyCliPath(customCliPath);
  if (!cliPath) {
    throw new Error(
      '未检测到本机 Antigravity CLI（agy），请先安装并执行 agy login，或在「工作台设置」中指定可执行路径。'
    );
  }

  const resolvedModel = normalizeAgyModelForExecution(model || '');
  const taskId = `agy-${randomUUID()}`;
  const registry = getTaskRegistry();
  pruneOldTasks(registry);

  const abortController = new AbortController();
  const record: AgyAsyncTaskRecord = {
    taskId,
    status: 'running',
    model: resolvedModel,
    startedAt: new Date().toISOString(),
    abortController,
  };
  registry.set(taskId, record);

  const clearTimers = () => {
    if (record.timeoutTimer) {
      clearTimeout(record.timeoutTimer);
      record.timeoutTimer = undefined;
    }
    if (record.killTimer) {
      clearTimeout(record.killTimer);
      record.killTimer = undefined;
    }
  };

  record.timeoutTimer = setTimeout(() => {
    if (record.status !== 'running') return;
    record.status = 'failed';
    record.error =
      'Antigravity CLI 执行超时，可在「工作台设置」中调大单次超时时间或改用更轻量模型。';
    record.finishedAt = new Date().toISOString();
    abortController.abort();
  }, (Math.max(15, Math.min(600, timeoutSec)) + 15) * 1000);
  record.timeoutTimer.unref();

  void runAgyPrintSync({
    cliPath,
    prompt,
    model: resolvedModel,
    effort,
    timeoutSec,
    addDirs,
    jsonSchema,
    imageLocalPaths,
    signal: abortController.signal,
  })
    .then((result) => {
      clearTimers();
      if (record.status !== 'running') return;
      record.result = result;
      record.status = 'completed';
      record.finishedAt = new Date().toISOString();
      record.abortController = undefined;
    })
    .catch((err) => {
      clearTimers();
      if (record.status !== 'running') return;
      record.status = 'failed';
      record.error = err instanceof Error ? err.message : String(err);
      record.finishedAt = new Date().toISOString();
      record.abortController = undefined;
    });

  return toPublicSnapshot(record);
}

export function pollAgyAsyncTask(taskId: string): AgyAsyncTaskSnapshot | null {
  const record = getTaskRegistry().get(taskId);
  if (!record) return null;
  return toPublicSnapshot(record);
}

export function cancelAgyAsyncTask(taskId: string): boolean {
  const record = getTaskRegistry().get(taskId);
  if (!record) return false;
  if (record.status !== 'running') return false;

  record.status = 'canceled';
  record.finishedAt = new Date().toISOString();
  if (record.timeoutTimer) {
    clearTimeout(record.timeoutTimer);
    record.timeoutTimer = undefined;
  }

  if (record.abortController) {
    record.abortController.abort();
    record.abortController = undefined;
  }

  const proc = record.process;
  if (proc && !proc.killed) {
    proc.kill('SIGTERM');
    record.killTimer = setTimeout(() => {
      if (!proc.killed) proc.kill('SIGKILL');
    }, 2_000);
    record.killTimer.unref();
  }
  record.process = undefined;
  return true;
}
