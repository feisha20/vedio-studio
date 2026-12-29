import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type {
  AgyModelFamily,
  AgyModelInfo,
  AgyPrintResult,
  AgyTokenUsage,
} from '@/lib/agy/types';

const IDLE_SHUTDOWN_MS = 30 * 60 * 1000;
const MAX_IMAGE_BLOCKS = 6;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const DEFAULT_ACP_TIMEOUT_SEC = 180;
const DAEMON_VERSION = 1;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
};

type PendingRequest = {
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type ActiveSessionState = {
  chunks: string[];
  onTextDelta?: (delta: string) => void;
};

export type AgyAcpPromptBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export class AgyAcpError extends Error {
  readonly code: 'aborted' | 'timeout' | 'auth' | 'protocol' | 'unavailable';

  constructor(
    message: string,
    code: 'aborted' | 'timeout' | 'auth' | 'protocol' | 'unavailable'
  ) {
    super(message);
    this.name = 'AgyAcpError';
    this.code = code;
  }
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

function detectModelFamily(id: string, label: string): AgyModelFamily {
  const combined = `${id} ${label}`.toLowerCase();
  if (combined.includes('orchestrator')) return 'orchestrator';
  if (combined.includes('claude')) return 'claude';
  if (combined.includes('gemini')) return 'gemini';
  return 'other';
}

export function parseAgyAcpModels(raw: unknown): AgyModelInfo[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { availableModels?: unknown }).availableModels;
  if (!Array.isArray(list)) return [];

  const seen = new Set<string>();
  const out: AgyModelInfo[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { modelId?: unknown; id?: unknown; name?: unknown };
    const id = String(rec.modelId ?? rec.id ?? '').trim();
    const label = String(rec.name ?? id).trim();
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label,
      family: detectModelFamily(id, label),
    });
  }
  return out;
}

export function pickAgyAcpPermissionRejectResponse(options: unknown): {
  outcome:
    | { outcome: 'selected'; optionId: string }
    | { outcome: 'cancelled' };
} {
  if (Array.isArray(options)) {
    for (const item of options) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { optionId?: unknown; kind?: unknown };
      if (
        typeof rec.optionId === 'string' &&
        rec.optionId.trim() &&
        typeof rec.kind === 'string' &&
        /reject/i.test(rec.kind)
      ) {
        return {
          outcome: { outcome: 'selected', optionId: rec.optionId.trim() },
        };
      }
    }
  }
  return { outcome: { outcome: 'cancelled' } };
}

export function resolveAgyAcpModelId(
  requestedModel: string,
  effort: string | undefined,
  availableModels: AgyModelInfo[]
): string {
  const base = String(requestedModel || '').trim();
  const eff = String(effort || '').trim().toLowerCase();
  if (!base || !eff || availableModels.length === 0) {
    return base;
  }
  const known = new Set(availableModels.map((m) => m.id));
  const stripped = base.replace(/-(low|medium|high|xhigh|max)$/i, '');
  const replaced = `${stripped}-${eff}`;
  if (known.has(replaced)) return replaced;
  const appended = `${base}-${eff}`;
  if (known.has(appended)) return appended;
  return base;
}

export async function buildAgyAcpPromptBlocks(
  prompt: string,
  imageLocalPaths?: string[]
): Promise<AgyAcpPromptBlock[]> {
  const blocks: AgyAcpPromptBlock[] = [];
  if (Array.isArray(imageLocalPaths) && imageLocalPaths.length > 0) {
    for (const rawPath of imageLocalPaths) {
      if (blocks.length >= MAX_IMAGE_BLOCKS) break;
      const filePath = String(rawPath || '').trim();
      if (!filePath) continue;
      const ext = path.extname(filePath).toLowerCase();
      const mimeType = IMAGE_MIME_BY_EXT[ext];
      if (!mimeType) continue;
      try {
        const info = await stat(filePath);
        if (!info.isFile() || info.size <= 0 || info.size > MAX_IMAGE_BYTES) {
          continue;
        }
        const buf = await readFile(filePath);
        if (buf.byteLength === 0) continue;
        blocks.push({
          type: 'image',
          data: buf.toString('base64'),
          mimeType,
        });
      } catch {
        // ignore unreadable image file
      }
    }
  }
  blocks.push({ type: 'text', text: prompt });
  return blocks;
}

function mapAcpUsage(raw: unknown): AgyTokenUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const usage: AgyTokenUsage = {};
  if (typeof obj.inputTokens === 'number') usage.inputTokens = obj.inputTokens;
  if (typeof obj.outputTokens === 'number') {
    usage.outputTokens = obj.outputTokens;
  }
  if (typeof obj.thoughtTokens === 'number') {
    usage.thinkingTokens = obj.thoughtTokens;
  } else if (typeof obj.thinkingTokens === 'number') {
    usage.thinkingTokens = obj.thinkingTokens;
  }
  if (typeof obj.cachedReadTokens === 'number') {
    usage.cacheReadTokens = obj.cachedReadTokens;
  }
  if (typeof obj.totalTokens === 'number') usage.totalTokens = obj.totalTokens;
  return Object.keys(usage).length > 0 ? usage : null;
}

function isAuthErrorText(text: string): boolean {
  return /authentication required|not logged in|sign in|login required|not authenticated/i.test(
    text
  );
}

export class AgyAcpDaemon {
  readonly version = DAEMON_VERSION;
  readonly cliPath: string;
  private readonly spawnArgs: string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly onDispose?: () => void;

  private child: ChildProcess | null = null;
  private stdoutBuf = '';
  private nextId = 1;
  private readonly pendingRequests = new Map<number, PendingRequest>();
  private readonly activeSessions = new Map<string, ActiveSessionState>();
  private cachedModels: AgyModelInfo[] = [];
  private bootPromise: Promise<void> | null = null;
  private ready = false;
  private disposed = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stderrTail = '';

  constructor(options: {
    cliPath: string;
    spawnArgs?: string[];
    env?: NodeJS.ProcessEnv;
    onDispose?: () => void;
  }) {
    this.cliPath = options.cliPath;
    this.spawnArgs = options.spawnArgs ?? [
      'acp',
      '--stdio',
      '--include-default-customizations=false',
      '--disable-telemetry',
    ];
    this.env = options.env ?? buildSpawnEnv();
    this.onDispose = options.onDispose;
  }

  private touchIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => {
      if (this.activeSessions.size === 0 && this.pendingRequests.size === 0) {
        this.dispose('idle timeout');
      } else {
        this.touchIdleTimer();
      }
    }, IDLE_SHUTDOWN_MS);
    this.idleTimer.unref();
  }

  private writeJson(payload: Record<string, unknown>): boolean {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      return false;
    }
    try {
      stdin.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  private sendNotification(method: string, params: Record<string, unknown>) {
    this.writeJson({ jsonrpc: '2.0', method, params });
  }

  private sendRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<Record<string, unknown>> {
    if (this.disposed || !this.child) {
      return Promise.reject(
        new AgyAcpError('ACP 常驻进程未就绪', 'unavailable')
      );
    }
    const id = this.nextId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(
          new AgyAcpError(
            `ACP 请求 ${method} 超时（${Math.round(timeoutMs / 1000)}s）`,
            'timeout'
          )
        );
      }, timeoutMs);
      timer.unref();

      this.pendingRequests.set(id, { resolve, reject, timer });
      const ok = this.writeJson({ jsonrpc: '2.0', id, method, params });
      if (!ok) {
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        reject(new AgyAcpError('写入 ACP 进程管道失败', 'unavailable'));
      }
    });
  }

  private handleMessage(obj: JsonRpcMessage) {
    // Response to one of our outgoing requests
    if (obj.id !== undefined && obj.id !== null && !obj.method) {
      const numericId = Number(obj.id);
      const pending = this.pendingRequests.get(numericId);
      if (!pending) return;
      this.pendingRequests.delete(numericId);
      clearTimeout(pending.timer);
      if (obj.error) {
        const msg = String(obj.error.message || 'ACP 请求失败');
        pending.reject(
          new AgyAcpError(
            msg,
            isAuthErrorText(msg) ? 'auth' : 'protocol'
          )
        );
      } else {
        pending.resolve(obj.result || {});
      }
      return;
    }

    // Server-initiated request (must reply so the turn never hangs)
    if (obj.id !== undefined && obj.id !== null && typeof obj.method === 'string') {
      if (obj.method === 'session/request_permission') {
        const decision = pickAgyAcpPermissionRejectResponse(
          obj.params?.options
        );
        this.writeJson({
          jsonrpc: '2.0',
          id: obj.id,
          result: decision,
        });
      } else {
        this.writeJson({
          jsonrpc: '2.0',
          id: obj.id,
          error: { code: -32601, message: 'Method not supported' },
        });
      }
      return;
    }

    // Server notification
    if (obj.method === 'session/update') {
      const params = obj.params || {};
      const sessionId =
        typeof params.sessionId === 'string' ? params.sessionId : '';
      const update =
        params.update && typeof params.update === 'object'
          ? (params.update as Record<string, unknown>)
          : null;
      if (!sessionId || !update) return;
      if (update.sessionUpdate === 'agent_message_chunk') {
        const content =
          update.content && typeof update.content === 'object'
            ? (update.content as Record<string, unknown>)
            : null;
        const text = typeof content?.text === 'string' ? content.text : '';
        if (!text) return;
        const active = this.activeSessions.get(sessionId);
        if (active) {
          active.chunks.push(text);
          try {
            active.onTextDelta?.(text);
          } catch {
            // ignore listener error
          }
        }
      }
    }
  }

  private handleStdoutChunk(chunk: Buffer | string) {
    this.stdoutBuf += chunk.toString('utf8');
    let newlineIdx = this.stdoutBuf.indexOf('\n');
    while (newlineIdx !== -1) {
      const rawLine = this.stdoutBuf.slice(0, newlineIdx).trim();
      this.stdoutBuf = this.stdoutBuf.slice(newlineIdx + 1);
      newlineIdx = this.stdoutBuf.indexOf('\n');
      if (!rawLine) continue;
      try {
        const parsed = JSON.parse(rawLine) as JsonRpcMessage;
        if (parsed && typeof parsed === 'object') {
          this.handleMessage(parsed);
        }
      } catch {
        // ignore non-JSON diagnostic line
      }
    }
  }

  private spawnChild() {
    const child = spawn(this.cliPath, this.spawnArgs, {
      cwd: os.tmpdir(),
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.stdoutBuf = '';
    this.stderrTail = '';

    child.stdout?.on('data', (chunk: Buffer) => this.handleStdoutChunk(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      this.stderrTail = `${this.stderrTail}${text}`.slice(-1000);
    });
    child.on('error', (err) => {
      this.dispose(`spawn error: ${err.message}`);
    });
    child.on('close', (code) => {
      if (this.child === child) {
        this.dispose(
          `process exited (code=${code ?? 'null'})${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`
        );
      }
    });
  }

  async ensureReady(): Promise<void> {
    if (this.disposed) {
      throw new AgyAcpError('ACP 常驻进程已关闭', 'unavailable');
    }
    this.touchIdleTimer();
    if (this.ready && this.child && !this.child.killed) {
      return;
    }
    if (this.bootPromise) {
      return this.bootPromise;
    }

    this.bootPromise = (async () => {
      try {
        this.spawnChild();
        await this.sendRequest(
          'initialize',
          {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: { name: 'vedio-studio', version: '0.2.0' },
          },
          20_000
        );
        const probe = await this.sendRequest(
          'session/new',
          { cwd: os.tmpdir(), mcpServers: [] },
          45_000
        );
        const parsedModels = parseAgyAcpModels(probe.models);
        if (parsedModels.length > 0) {
          this.cachedModels = parsedModels;
        }
        const probeSid =
          typeof probe.sessionId === 'string' ? probe.sessionId : '';
        if (probeSid) {
          void this.sendRequest('session/close', { sessionId: probeSid }, 5_000).catch(
            () => undefined
          );
        }
        this.ready = true;
      } catch (err) {
        this.dispose(err instanceof Error ? err.message : 'boot failed');
        throw err;
      } finally {
        this.bootPromise = null;
      }
    })();

    return this.bootPromise;
  }

  async getModels(forceRefresh = false): Promise<AgyModelInfo[]> {
    await this.ensureReady();
    if (forceRefresh || this.cachedModels.length === 0) {
      const probe = await this.sendRequest(
        'session/new',
        { cwd: os.tmpdir(), mcpServers: [] },
        20_000
      );
      const parsed = parseAgyAcpModels(probe.models);
      if (parsed.length > 0) {
        this.cachedModels = parsed;
      }
      const probeSid =
        typeof probe.sessionId === 'string' ? probe.sessionId : '';
      if (probeSid) {
        void this.sendRequest('session/close', { sessionId: probeSid }, 5_000).catch(
          () => undefined
        );
      }
    }
    this.touchIdleTimer();
    return this.cachedModels;
  }

  async runPrompt(options: {
    prompt: string;
    model: string;
    effort?: string;
    timeoutSec?: number;
    imageLocalPaths?: string[];
    signal?: AbortSignal;
    onTextDelta?: (delta: string) => void;
  }): Promise<AgyPrintResult> {
    if (options.signal?.aborted) {
      throw new AgyAcpError('请求已取消', 'aborted');
    }

    await this.ensureReady();
    if (options.signal?.aborted) {
      throw new AgyAcpError('请求已取消', 'aborted');
    }

    const tStart = Date.now();
    const clampedTimeoutSec =
      typeof options.timeoutSec === 'number' && Number.isFinite(options.timeoutSec)
        ? Math.max(15, Math.min(600, Math.floor(options.timeoutSec)))
        : DEFAULT_ACP_TIMEOUT_SEC;

    const sessionRes = await this.sendRequest(
      'session/new',
      { cwd: os.tmpdir(), mcpServers: [] },
      20_000
    );
    const sessionId =
      typeof sessionRes.sessionId === 'string' ? sessionRes.sessionId : '';
    if (!sessionId) {
      throw new AgyAcpError('ACP session/new 未返回 sessionId', 'protocol');
    }

    const freshModels = parseAgyAcpModels(sessionRes.models);
    if (freshModels.length > 0) {
      this.cachedModels = freshModels;
    }

    const targetModelId = resolveAgyAcpModelId(
      options.model,
      options.effort,
      this.cachedModels
    );

    const contentBlocks = await buildAgyAcpPromptBlocks(
      options.prompt,
      options.imageLocalPaths
    );

    const state: ActiveSessionState = {
      chunks: [],
      onTextDelta: options.onTextDelta,
    };
    this.activeSessions.set(sessionId, state);
    this.touchIdleTimer();

    let canceled = false;
    const cancelSession = () => {
      if (canceled) return;
      canceled = true;
      this.sendNotification('session/cancel', { sessionId });
    };

    const onAbort = () => {
      cancelSession();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      if (targetModelId) {
        await this.sendRequest(
          'session/set_model',
          { sessionId, modelId: targetModelId },
          15_000
        );
      }

      if (options.signal?.aborted) {
        cancelSession();
        throw new AgyAcpError('请求已取消', 'aborted');
      }

      const promptPromise = this.sendRequest(
        'session/prompt',
        { sessionId, prompt: contentBlocks },
        clampedTimeoutSec * 1000
      );

      let abortReject: (() => void) | null = null;
      const abortPromise = options.signal
        ? new Promise<never>((_, reject) => {
            abortReject = () => reject(new AgyAcpError('请求已取消', 'aborted'));
            options.signal?.addEventListener('abort', abortReject, { once: true });
          })
        : null;

      let res: Record<string, unknown>;
      try {
        res = abortPromise
          ? await Promise.race([promptPromise, abortPromise])
          : await promptPromise;
      } catch (err) {
        if (err instanceof AgyAcpError && err.code === 'timeout') {
          cancelSession();
          throw new AgyAcpError(
            'Antigravity CLI 执行超时，可在「工作台设置」中调大单次超时时间或改用更轻量模型。',
            'timeout'
          );
        }
        throw err;
      } finally {
        if (abortReject) {
          options.signal?.removeEventListener('abort', abortReject);
        }
      }

      const text = state.chunks.join('').trim();
      if (!text) {
        throw new AgyAcpError(
          'Antigravity CLI 返回了空内容，请检查提示词或更换模型重试。',
          'protocol'
        );
      }
      if (text.startsWith('⚠')) {
        const cleanErr = text.replace(/^⚠\s*/, '').trim();
        if (isAuthErrorText(cleanErr)) {
          throw new AgyAcpError(
            '本机 Antigravity CLI 尚未登录，请先在终端执行 agy login 后重试。',
            'auth'
          );
        }
        throw new AgyAcpError(cleanErr || 'Antigravity CLI 执行失败', 'protocol');
      }

      const durationSeconds =
        Math.round(((Date.now() - tStart) / 1000) * 100) / 100;

      return {
        text,
        conversationId: sessionId,
        status: 'SUCCESS',
        durationSeconds,
        usage: mapAcpUsage(res.usage),
        rawPayload: res,
      };
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
      this.activeSessions.delete(sessionId);
      void this.sendRequest('session/close', { sessionId }, 5_000).catch(
        () => undefined
      );
      this.touchIdleTimer();
    }
  }

  dispose(reason?: string) {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    const err = new AgyAcpError(
      reason ? `ACP 常驻进程已退出：${reason}` : 'ACP 常驻进程已关闭',
      'unavailable'
    );
    for (const [id, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.pendingRequests.delete(id);
    }
    this.activeSessions.clear();

    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const forceTimer = setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 2_000);
      forceTimer.unref();
    }
    this.onDispose?.();
  }
}

const globalForAcp = globalThis as typeof globalThis & {
  __vedioStudioAgyAcpDaemons?: Map<string, AgyAcpDaemon>;
  __vedioStudioAgyAcpExitHook?: boolean;
};

function getDaemonMap(): Map<string, AgyAcpDaemon> {
  if (!globalForAcp.__vedioStudioAgyAcpDaemons) {
    globalForAcp.__vedioStudioAgyAcpDaemons = new Map();
  }
  if (!globalForAcp.__vedioStudioAgyAcpExitHook) {
    globalForAcp.__vedioStudioAgyAcpExitHook = true;
    process.once('exit', () => {
      disposeAllAgyAcpDaemons();
    });
  }
  return globalForAcp.__vedioStudioAgyAcpDaemons;
}

function getOrCreateDaemon(cliPath: string): AgyAcpDaemon {
  const map = getDaemonMap();
  const existing = map.get(cliPath);
  if (existing && existing.version === DAEMON_VERSION) {
    return existing;
  }
  if (existing) {
    existing.dispose('replaced by newer daemon version');
    map.delete(cliPath);
  }
  const daemon = new AgyAcpDaemon({
    cliPath,
    onDispose: () => {
      if (map.get(cliPath) === daemon) {
        map.delete(cliPath);
      }
    },
  });
  map.set(cliPath, daemon);
  return daemon;
}

export async function listAgyAcpModels(
  cliPath: string,
  forceRefresh = false
): Promise<AgyModelInfo[]> {
  return getOrCreateDaemon(cliPath).getModels(forceRefresh);
}

export async function runAgyAcpPrompt(options: {
  cliPath: string;
  prompt: string;
  model: string;
  effort?: string;
  timeoutSec?: number;
  imageLocalPaths?: string[];
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
}): Promise<AgyPrintResult> {
  return getOrCreateDaemon(options.cliPath).runPrompt(options);
}

export function disposeAllAgyAcpDaemons(): void {
  const map = globalForAcp.__vedioStudioAgyAcpDaemons;
  if (!map) return;
  for (const daemon of Array.from(map.values())) {
    daemon.dispose('shutdown');
  }
  map.clear();
}
