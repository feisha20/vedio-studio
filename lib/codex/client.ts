import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { pruneFinishedMapEntries } from '@/lib/memory-prune';
import type {
  CodexAsyncTaskSnapshot,
  CodexExecResult,
  CodexModelInfo,
  CodexStatusSnapshot,
  CodexTokenUsage,
} from '@/lib/codex/types';

const execFileAsync = promisify(execFile);

const DEFAULT_CODEX_MODEL = 'gpt-6.2-sol';
const DEFAULT_CODEX_TIMEOUT_SEC = 300;

const CURATED_FALLBACK_MODELS: CodexModelInfo[] = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
];

interface CodexAsyncTaskRecord extends CodexAsyncTaskSnapshot {
  process?: ChildProcess;
  abortController?: AbortController;
  killTimer?: ReturnType<typeof setTimeout>;
  timeoutTimer?: ReturnType<typeof setTimeout>;
}

const globalForCodex = globalThis as typeof globalThis & {
  __codexTaskRegistry?: Map<string, CodexAsyncTaskRecord>;
};

function getTaskRegistry(): Map<string, CodexAsyncTaskRecord> {
  if (!globalForCodex.__codexTaskRegistry) {
    globalForCodex.__codexTaskRegistry = new Map();
  }
  return globalForCodex.__codexTaskRegistry;
}

function buildCodexSpawnEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const extraPaths = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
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

export function resolveCodexCliPath(customPath?: string): string | null {
  const candidates: string[] = [];
  if (customPath?.trim()) {
    candidates.push(customPath.trim());
  }
  if (process.env.CODEX_CLI_PATH?.trim()) {
    candidates.push(process.env.CODEX_CLI_PATH.trim());
  }
  const home = os.homedir();
  candidates.push(
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    path.join(home, '.local', 'bin', 'codex')
  );

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }

  try {
    const resolved = execFileSync('which', ['codex'], {
      env: buildCodexSpawnEnv(),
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

export function hasCodexAuthConfigured(): boolean {
  if (process.env.OPENAI_API_KEY?.trim()) return true;
  const authPath = path.join(os.homedir(), '.codex', 'auth.json');
  return existsSync(authPath);
}

export async function readCodexConfigDefaultModel(): Promise<string> {
  try {
    const cfgPath = path.join(os.homedir(), '.codex', 'config.toml');
    const content = await readFile(cfgPath, 'utf8');
    const match = content.match(/^\s*model\s*=\s*"([^"]+)"/m);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  } catch {
    // ignore
  }
  return DEFAULT_CODEX_MODEL;
}

export async function listCodexModels(): Promise<{
  models: CodexModelInfo[];
  defaultModel: string;
}> {
  const defaultModel = await readCodexConfigDefaultModel();
  try {
    const cachePath = path.join(os.homedir(), '.codex', 'models_cache.json');
    const raw = await readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as
      | { models?: Array<Record<string, unknown>> }
      | Array<Record<string, unknown>>;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.models)
        ? parsed.models
        : [];
    const seen = new Set<string>();
    const models: CodexModelInfo[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (String(item.visibility || '').toLowerCase() === 'hide') continue;
      const id = String(item.slug || item.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label = String(item.display_name || item.name || id).trim();
      const description =
        typeof item.description === 'string' && item.description.trim()
          ? item.description.trim()
          : undefined;
      models.push({ id, label, ...(description ? { description } : {}) });
    }
    if (models.length > 0) {
      return { models, defaultModel };
    }
  } catch {
    // fallback below
  }
  return { models: [...CURATED_FALLBACK_MODELS], defaultModel };
}

export async function getCodexStatus({
  cliPath,
}: {
  cliPath?: string;
} = {}): Promise<CodexStatusSnapshot> {
  const resolved = resolveCodexCliPath(cliPath);
  const { models, defaultModel } = await listCodexModels();
  const hasAuth = hasCodexAuthConfigured();

  if (!resolved) {
    return {
      ok: false,
      available: false,
      cliPath: null,
      version: null,
      defaultModel,
      modelsCount: models.length,
      hasAuth,
      error: '未检测到本机 Codex CLI，请先安装 @openai/codex 或在设置中指定可执行路径。',
    };
  }

  let version: string | null = null;
  try {
    const { stdout } = await execFileAsync(resolved, ['--version'], {
      env: buildCodexSpawnEnv(),
      timeout: 5_000,
    });
    version = String(stdout || '').trim() || null;
  } catch {
    // ignore version error
  }

  if (!hasAuth) {
    return {
      ok: false,
      available: true,
      cliPath: resolved,
      version,
      defaultModel,
      modelsCount: models.length,
      hasAuth: false,
      error: '未检测到 Codex 登录态（~/.codex/auth.json），请在终端执行 codex login。',
    };
  }

  return {
    ok: true,
    available: true,
    cliPath: resolved,
    version,
    defaultModel,
    modelsCount: models.length,
    hasAuth: true,
  };
}

export interface ParsedCodexEvents {
  threadId: string | null;
  lastAgentMessage: string;
  lastStatusHint: string | null;
  usage: CodexTokenUsage | null;
  errorMessage: string | null;
}

export function parseCodexJsonlEvents(raw: string): ParsedCodexEvents {
  let threadId: string | null = null;
  let lastAgentMessage = '';
  let lastStatusHint: string | null = null;
  let usage: CodexTokenUsage | null = null;
  let errorMessage: string | null = null;

  for (const rawLine of String(raw || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = String(obj.type || '');
    if (type === 'thread.started' && typeof obj.thread_id === 'string') {
      threadId = obj.thread_id;
    } else if (type === 'turn.completed' && obj.usage && typeof obj.usage === 'object') {
      const u = obj.usage as Record<string, unknown>;
      usage = {
        ...(typeof u.input_tokens === 'number' ? { inputTokens: u.input_tokens } : {}),
        ...(typeof u.output_tokens === 'number' ? { outputTokens: u.output_tokens } : {}),
        ...(typeof u.cached_input_tokens === 'number'
          ? { cachedInputTokens: u.cached_input_tokens }
          : {}),
      };
    } else if (type === 'turn.failed' || type === 'error') {
      const errObj = obj.error as Record<string, unknown> | string | undefined;
      if (typeof errObj === 'string' && errObj.trim()) {
        errorMessage = errObj.trim();
      } else if (errObj && typeof errObj === 'object' && typeof errObj.message === 'string') {
        errorMessage = errObj.message.trim();
      } else if (typeof obj.message === 'string' && obj.message.trim()) {
        errorMessage = obj.message.trim();
      }
    } else if (
      (type === 'item.completed' || type === 'item.started') &&
      obj.item &&
      typeof obj.item === 'object'
    ) {
      const item = obj.item as Record<string, unknown>;
      const itemType = String(item.type || '');
      if (itemType === 'agent_message' && typeof item.text === 'string' && item.text.trim()) {
        lastAgentMessage = item.text.trim();
      } else if (itemType === 'reasoning') {
        lastStatusHint = 'Codex 正在思考与规划…';
      } else if (itemType === 'command_execution') {
        lastStatusHint = 'Codex 正在执行本地工具命令…';
      } else if (itemType === 'mcp_tool_call' || itemType === 'tool_call') {
        const name = String(item.tool || item.name || '').toLowerCase();
        if (name.includes('image')) {
          lastStatusHint = 'Codex 正在调用原生 image_gen 生成图片…';
        } else {
          lastStatusHint = 'Codex 正在调用工具…';
        }
      } else if (itemType === 'error' && typeof item.message === 'string') {
        // Skip non-fatal warnings like duplicate hooks config
        if (String(item.severity || '').toLowerCase() !== 'warning') {
          errorMessage = item.message.trim();
        }
      }
    }
  }

  return {
    threadId,
    lastAgentMessage,
    lastStatusHint,
    usage,
    errorMessage,
  };
}

export function buildCodexExecArgs({
  model,
  cwd,
  addDirs,
  imagePaths,
  sandboxMode = 'read-only',
  outputFile,
}: {
  model?: string;
  cwd?: string;
  addDirs?: string[];
  imagePaths?: string[];
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  outputFile: string;
}): string[] {
  const args: string[] = [
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--json',
    '-c',
    'approval_policy="never"',
    '-s',
    sandboxMode,
    '-C',
    cwd || process.cwd(),
  ];

  if (model?.trim()) {
    args.push('-m', model.trim());
  }
  if (Array.isArray(addDirs)) {
    for (const dir of addDirs) {
      if (dir?.trim()) {
        args.push('--add-dir', dir.trim());
      }
    }
  }
  if (Array.isArray(imagePaths)) {
    for (const imgPath of imagePaths) {
      if (imgPath?.trim() && existsSync(imgPath.trim())) {
        args.push('-i', imgPath.trim());
      }
    }
  }
  args.push('-o', outputFile, '-');
  return args;
}

export async function runCodexExecSync({
  cliPath,
  prompt,
  model,
  cwd,
  addDirs,
  imagePaths,
  sandboxMode = 'read-only',
  timeoutSec = DEFAULT_CODEX_TIMEOUT_SEC,
  signal,
  onStatus,
}: {
  cliPath?: string;
  prompt: string;
  model?: string;
  cwd?: string;
  addDirs?: string[];
  imagePaths?: string[];
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  timeoutSec?: number;
  signal?: AbortSignal;
  onStatus?: (hint: string) => void;
}): Promise<CodexExecResult> {
  const bin = resolveCodexCliPath(cliPath);
  if (!bin) {
    throw new Error('未检测到本机 Codex CLI，请先安装 @openai/codex 并执行 codex login。');
  }

  const tmpOut = path.join(
    os.tmpdir(),
    `vs-codex-last-${randomUUID().slice(0, 8)}.txt`
  );
  const args = buildCodexExecArgs({
    model,
    cwd,
    addDirs,
    imagePaths,
    sandboxMode,
    outputFile: tmpOut,
  });

  const startedAt = Date.now();
  const clampedMs = Math.max(30, Math.min(900, Math.floor(timeoutSec))) * 1000;

  try {
    const result = await new Promise<CodexExecResult>((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: cwd || process.cwd(),
        env: buildCodexSpawnEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdoutBuf = '';
      let stderrBuf = '';
      let lineRemainder = '';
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
          reject(new Error(`Codex CLI 执行超时（超过 ${Math.round(clampedMs / 1000)} 秒）`));
        }
      }, clampedMs);

      const onAbort = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutTimer);
          terminate();
          reject(new Error('已取消 Codex CLI 执行'));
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
        const str = chunk.toString('utf8');
        stdoutBuf += str;
        if (onStatus) {
          lineRemainder += str;
          const lines = lineRemainder.split(/\r?\n/);
          lineRemainder = lines.pop() || '';
          for (const line of lines) {
            const parsed = parseCodexJsonlEvents(line);
            if (parsed.lastStatusHint) {
              onStatus(parsed.lastStatusHint);
            }
          }
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`启动 Codex CLI 失败：${err.message}`));
      });

      child.on('close', async (code) => {
        if (settled) return;
        settled = true;
        cleanup();

        const parsed = parseCodexJsonlEvents(stdoutBuf);
        let fileText = '';
        try {
          fileText = (await readFile(tmpOut, 'utf8')).trim();
        } catch {
          // ignore missing file
        }
        const finalText = fileText || parsed.lastAgentMessage || '';
        const durationSeconds = Math.round(((Date.now() - startedAt) / 1000) * 10) / 10;

        if (code !== 0 && !finalText) {
          const hint =
            parsed.errorMessage ||
            stderrBuf.trim().slice(-400) ||
            `退出码 ${code}`;
          reject(new Error(`Codex CLI 执行失败：${hint}`));
          return;
        }
        if (!finalText) {
          reject(
            new Error(
              parsed.errorMessage || 'Codex CLI 未返回有效内容，请检查登录态或模型配置。'
            )
          );
          return;
        }
        resolve({
          text: finalText,
          threadId: parsed.threadId,
          durationSeconds,
          usage: parsed.usage,
        });
      });

      child.stdin.write(prompt);
      child.stdin.end();
    });
    return result;
  } finally {
    await unlink(tmpOut).catch(() => {});
  }
}

export function submitCodexAsyncTask({
  cliPath,
  prompt,
  model,
  cwd,
  addDirs,
  imagePaths,
  sandboxMode = 'read-only',
  timeoutSec = DEFAULT_CODEX_TIMEOUT_SEC,
}: {
  cliPath?: string;
  prompt: string;
  model?: string;
  cwd?: string;
  addDirs?: string[];
  imagePaths?: string[];
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  timeoutSec?: number;
}): CodexAsyncTaskSnapshot {
  const taskId = `codex-${randomUUID()}`;
  const abortController = new AbortController();
  const startedAt = new Date().toISOString();
  const resolvedModel = model?.trim() || DEFAULT_CODEX_MODEL;

  const record: CodexAsyncTaskRecord = {
    taskId,
    status: 'running',
    model: resolvedModel,
    startedAt,
    finishedAt: null,
    text: null,
    error: null,
    statusMessage: '正在调用 Codex CLI 处理…',
    usage: null,
    durationSeconds: null,
    abortController,
  };
  const reg = getTaskRegistry();
  pruneFinishedMapEntries(reg, { maxFinished: 40, ttlMs: 30 * 60 * 1000 });
  reg.set(taskId, record);

  void runCodexExecSync({
    cliPath,
    prompt,
    model: resolvedModel,
    cwd,
    addDirs,
    imagePaths,
    sandboxMode,
    timeoutSec,
    signal: abortController.signal,
    onStatus: (hint) => {
      if (record.status === 'running') {
        record.statusMessage = hint;
      }
    },
  })
    .then((res) => {
      if (record.status !== 'running') return;
      record.status = 'completed';
      record.finishedAt = new Date().toISOString();
      record.text = res.text;
      record.usage = res.usage;
      record.durationSeconds = res.durationSeconds;
      record.statusMessage = '已完成';
    })
    .catch((err) => {
      if (record.status !== 'running') return;
      record.status = abortController.signal.aborted ? 'canceled' : 'failed';
      record.finishedAt = new Date().toISOString();
      record.error = err instanceof Error ? err.message : String(err);
      record.statusMessage = record.error;
    });

  return {
    taskId: record.taskId,
    status: record.status,
    model: record.model,
    startedAt: record.startedAt,
    finishedAt: null,
    text: null,
    error: null,
    statusMessage: record.statusMessage,
    usage: null,
    durationSeconds: null,
  };
}

export function pollCodexAsyncTask(
  taskId: string | null | undefined
): CodexAsyncTaskSnapshot | null {
  if (!taskId) return null;
  const record = getTaskRegistry().get(taskId);
  if (!record) return null;
  return {
    taskId: record.taskId,
    status: record.status,
    model: record.model,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    text: record.text,
    error: record.error,
    statusMessage: record.statusMessage,
    usage: record.usage,
    durationSeconds: record.durationSeconds,
  };
}

export function cancelCodexAsyncTask(taskId: string | null | undefined): boolean {
  if (!taskId) return false;
  const record = getTaskRegistry().get(taskId);
  if (!record || record.status !== 'running') return false;
  record.status = 'canceled';
  record.finishedAt = new Date().toISOString();
  record.error = '用户已取消';
  record.abortController?.abort();
  return true;
}
