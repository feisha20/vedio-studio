import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

import {
  cacheCharacterThumbnailFromFile,
  findCachedCharacterThumbnail,
} from '@/lib/gflow/character-thumbnails';
import type {
  GflowAuthStatus,
  GflowCharacter,
  GflowConfig,
  GflowImageModel,
  GflowImageRequest,
  GflowJobPayload,
  GflowProjectSummary,
  GflowStartResult,
  GflowTaskPollResult,
  GflowVideoModel,
  GflowVideoRequest,
  GflowVoicePreset,
} from '@/lib/gflow/types';

export const FLOW_MCP_HOME = path.join(os.homedir(), '.flow-mcp');
export const FLOW_MCP_TOKEN_FILE = path.join(FLOW_MCP_HOME, 'token');
export const FLOW_MCP_OUTPUT_ROOT =
  process.env.FLOW_MCP_OUTPUT?.trim() || path.join(os.homedir(), 'flow-mcp-out');

const VALID_IMAGE_ASPECTS = new Set([
  '21:9',
  '16:9',
  '4:3',
  '3:2',
  '5:4',
  '4:1',
  '8:1',
  '9:16',
  '3:4',
  '2:3',
  '4:5',
  '1:4',
  '1:8',
  '1:1',
]);

export const FLOW_MCP_VOICES: GflowVoicePreset[] = [
  { name: 'Achernar', description: '女声 · 柔和清亮 · 高音区', sampleUrl: null },
  { name: 'Achird', description: '男声 · 亲切自然 · 中音区', sampleUrl: null },
  { name: 'Algenib', description: '男声 · 沙哑磁性 · 低音区', sampleUrl: null },
  { name: 'Algieba', description: '男声 · 轻松舒缓 · 中低音区', sampleUrl: null },
  { name: 'Alnilam', description: '男声 · 沉稳坚定 · 中低音区', sampleUrl: null },
  { name: 'Aoede', description: '女声 · 轻快流畅 · 中音区', sampleUrl: null },
  { name: 'Autonoe', description: '女声 · 明亮开朗 · 中音区', sampleUrl: null },
  { name: 'Callirrhoe', description: '女声 · 温和随性 · 中音区', sampleUrl: null },
  { name: 'Charon', description: '男声 · 清晰解说 · 低音区', sampleUrl: null },
  { name: 'Despina', description: '女声 · 顺滑细腻 · 中音区', sampleUrl: null },
  { name: 'Enceladus', description: '男声 · 气声柔和 · 低音区', sampleUrl: null },
  { name: 'Erinome', description: '女声 · 清澈准确 · 中音区', sampleUrl: null },
  { name: 'Fenrir', description: '男声 · 热血活力 · 偏年轻', sampleUrl: null },
  { name: 'Gacrux', description: '女声 · 成熟稳重 · 中音区', sampleUrl: null },
  { name: 'Iapetus', description: '男声 · 干净明朗 · 中低音区', sampleUrl: null },
];

export interface FlowMcpJobView {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  project?: string;
  scene?: string;
  prompt?: string;
  attempts?: number;
  credits?: number;
  progress?: string;
  files?: string[];
  note?: string;
  error?: string;
  failed_scenes?: number[];
}

interface FlowMcpStatusPayload {
  flow?: {
    url?: string;
    signedIn?: boolean;
    inProject?: boolean;
    plan?: string;
    credits_remaining?: number;
    composer?: string;
    hint?: string;
  };
  pacing?: string | null;
  output_root?: string;
  jobs?: FlowMcpJobView[];
}

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function getFlowMcpCandidateUrls(configuredUrl?: string): string[] {
  const envPort = process.env.FLOW_MCP_PORT?.trim();
  const raw = [
    configuredUrl || '',
    process.env.FLOW_MCP_URL || '',
    envPort ? `http://127.0.0.1:${envPort}` : '',
    'http://127.0.0.1:8788',
    'http://127.0.0.1:8787',
  ];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const cleaned = trimTrailingSlash(item);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

export function readFlowMcpToken(): string | null {
  const envToken = process.env.FLOW_MCP_TOKEN?.trim();
  if (envToken) return envToken;
  try {
    if (existsSync(FLOW_MCP_TOKEN_FILE)) {
      const token = readFileSync(FLOW_MCP_TOKEN_FILE, 'utf8').trim();
      return token || null;
    }
  } catch {
    // ignore read error
  }
  return null;
}

export function extractFlowProjectIdFromUrl(url?: string | null): string | null {
  if (!url) return null;
  const match = url.match(/\/project\/([0-9a-f-]{8,})/i);
  return match?.[1] || null;
}

export function toFlowMcpProjectFolder(
  projectId?: string | null,
  projectName?: string | null
): string {
  const sanitize = (raw: string) =>
    raw
      .trim()
      .replace(/[^\w.-]+/g, '_')
      .replace(/^[._]+|[._]+$/g, '');
  const idClean = projectId ? sanitize(projectId) : '';
  if (idClean && /[a-zA-Z0-9]/.test(idClean)) {
    return idClean.slice(0, 64);
  }
  const nameClean = projectName ? sanitize(projectName) : '';
  if (nameClean && /[a-zA-Z0-9]/.test(nameClean)) {
    return nameClean.slice(0, 64);
  }
  return 'studio-project';
}

export function mapGflowImageModelToFlowMcp(
  model: GflowImageModel
): string | undefined {
  if (model === 'nano2-lite') {
    return 'Nano Banana 2 Lite';
  }
  // Omit for nano3/nano2 so flow-mcp selects the newest Nano Banana automatically.
  return undefined;
}

export function mapGflowVideoModelToFlowMcp(model: GflowVideoModel): string {
  if (model === 'omni-1.2-flash') return 'Omni 1.2 Flash';
  if (model === 'omni-1.2') return 'Omni 1.2';
  return 'Veo 3.1 - Lite';
}

function normalizeAssetRefName(raw: string): string {
  const clean = raw.trim().replace(/^@+/, '').trim();
  return clean.startsWith('asset:') ? clean : `asset:${clean}`;
}

export function sanitizeFlowMcpPrompt(prompt: string): string {
  return prompt
    .replace(/\r\n/g, '\n')
    .replace(
      /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|@+/g,
      (match, email) => (email ? match : '')
    )
    .replace(/\s+\/\s+/g, '/')
    .replace(/(^|\s)\/+(?=\S)/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function stripCharacterBackdropClause(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) return '';
  const cleaned = trimmed
    .replace(/[；;，,。]?\s*纯白干净无杂物背景[^。\n]*[。]?/g, '')
    .replace(
      /[；;，,。]?\s*(?:专业柔和棚拍均匀布光|人物居中|无任何风景或多余背景元素|无复杂阴影或风景元素|画面中不要出现任何文字)(?:[，,、；;。]|\s)*/g,
      ''
    )
    .replace(/[；;，,。\s]+$/g, '')
    .trim();
  return cleaned || trimmed;
}

export function selectBalancedImageReferences(
  refPaths: string[],
  characterAssetRefs: string[],
  maxRefs = 3
): string[] {
  const uniquePaths = Array.from(
    new Set(refPaths.map((r) => r.trim()).filter(Boolean))
  );
  const uniqueChars = Array.from(
    new Set(characterAssetRefs.map((r) => r.trim()).filter(Boolean))
  );
  const selected: string[] = [];
  const push = (item: string) => {
    if (item && !selected.includes(item) && selected.length < maxRefs) {
      selected.push(item);
    }
  };
  if (uniquePaths.length > 0) {
    push(uniquePaths[0]);
  }
  for (const ch of uniqueChars.slice(0, 2)) {
    push(ch);
  }
  for (const img of uniquePaths.slice(1)) {
    push(img);
  }
  for (const ch of uniqueChars.slice(2)) {
    push(ch);
  }
  return selected;
}

export function buildFlowMcpGenerateScene(
  payload:
    | { kind: 'image'; req: GflowImageRequest }
    | { kind: 'video'; req: GflowVideoRequest },
  staged: {
    firstFrame?: string;
    lastFrame?: string;
    refPaths?: string[];
  } = {}
): Record<string, unknown> {
  if (payload.kind === 'image') {
    const req = payload.req;
    const aspect = VALID_IMAGE_ASPECTS.has(req.aspect) ? req.aspect : '16:9';
    const modelLabel = mapGflowImageModelToFlowMcp(req.model);
    const charAssetRefs: string[] = [];
    for (const name of req.referenceEntityNames || []) {
      const cleaned = name.trim().replace(/^@+/, '').trim();
      if (!cleaned) continue;
      const assetRef = normalizeAssetRefName(cleaned);
      if (!charAssetRefs.includes(assetRef)) charAssetRefs.push(assetRef);
    }
    const refs = selectBalancedImageReferences(
      staged.refPaths || [],
      charAssetRefs,
      3
    );
    return {
      type: 'image',
      prompt: sanitizeFlowMcpPrompt(req.prompt),
      ...(modelLabel ? { model: modelLabel } : {}),
      aspect_ratio: aspect,
      download_quality: req.resolution === '2k' ? 'upscaled' : 'original',
      ...(refs.length > 0 ? { reference_images: refs } : {}),
    };
  }

  const req = payload.req;
  const isOmni = req.model === 'omni-1.2-flash' || req.model === 'omni-1.2';
  const isVeo = !isOmni;
  const modelLabel = mapGflowVideoModelToFlowMcp(req.model);
  const aspect = req.aspect === '9:16' ? '9:16' : '16:9';
  const hasFirstFrame = Boolean(staged.firstFrame);
  const hasLastFrame = Boolean(staged.lastFrame && hasFirstFrame);

  let duration: number | undefined;
  if (typeof req.duration === 'number' && Number.isFinite(req.duration)) {
    const rounded = Math.round(req.duration);
    if (isVeo) {
      if (req.mode === 'r2v') {
        duration = 8;
      } else {
        duration = rounded <= 5 ? 4 : rounded <= 7 ? 6 : 8;
      }
    } else {
      const maxDur = hasLastFrame ? 10 : 15;
      duration = Math.max(3, Math.min(maxDur, rounded));
    }
  } else if (isVeo && req.mode === 'r2v') {
    duration = 8;
  }

  const isUpscaled1080 = req.resolution === '1080p';
  const flowResolution = isOmni
    ? req.resolution === '360p'
      ? '360p'
      : req.resolution
        ? '720p'
        : undefined
    : undefined;

  const scene: Record<string, unknown> = {
    type: 'video',
    prompt: sanitizeFlowMcpPrompt(req.prompt),
    model: modelLabel,
    aspect_ratio: aspect,
    ...(duration !== undefined ? { duration } : {}),
    ...(flowResolution ? { resolution: flowResolution } : {}),
    download_quality: isUpscaled1080 ? 'upscaled' : 'original',
    ...(typeof req.maxCredits === 'number' && Number.isFinite(req.maxCredits)
      ? { max_credits: Math.max(0, Math.floor(req.maxCredits)) }
      : {}),
  };

  // Flow's composer accepts first/last frames OR reference images, never both.
  if (req.mode === 'i2v' || (req.mode !== 'r2v' && hasFirstFrame)) {
    if (staged.firstFrame) scene.first_frame = staged.firstFrame;
    if (hasLastFrame && staged.lastFrame) scene.last_frame = staged.lastFrame;
  } else if (req.mode === 'r2v') {
    const refs: string[] = [];
    for (const r of staged.refPaths || []) {
      if (r && !refs.includes(r)) refs.push(r);
    }
    for (const name of req.referenceEntityNames || []) {
      const cleaned = name.trim().replace(/^@+/, '').trim();
      if (!cleaned) continue;
      const assetRef = normalizeAssetRefName(cleaned);
      if (!refs.includes(assetRef)) refs.push(assetRef);
    }
    if (refs.length > 0) {
      scene.reference_images = refs.slice(0, 3);
    }
  }

  return scene;
}

export async function resolveFlowMcpBaseUrl(
  configuredUrl?: string,
  timeoutMs = 1_500
): Promise<string | null> {
  const candidates = getFlowMcpCandidateUrls(configuredUrl);
  for (const baseUrl of candidates) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { name?: string };
      if (data?.name === 'flow-mcp') {
        return baseUrl;
      }
    } catch {
      // keep checking next candidate
    }
  }
  return null;
}

function postRawLongJson(
  urlStr: string,
  bodyStr: string,
  token: string,
  timeoutMs: number
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(urlStr);
    const isHttps = target.protocol === 'https:';
    const req = (isHttps ? https : http).request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-flow-token': token,
          'Content-Length': String(Buffer.byteLength(bodyStr, 'utf8')),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', reject);
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(
        new Error(`flow-mcp 请求超时（${Math.round(timeoutMs / 1000)}s）`)
      );
    });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}

export async function callFlowMcp<T>(
  baseUrl: string,
  method: string,
  body: unknown = {},
  timeoutMs = 30_000
): Promise<T> {
  const token = readFlowMcpToken();
  if (!token) {
    throw new Error(
      `未找到 flow-mcp 鉴权令牌（${FLOW_MCP_TOKEN_FILE}），请确认 flow-mcp 正在运行。`
    );
  }

  const url = `${trimTrailingSlash(baseUrl)}/api/${method}`;
  const bodyStr = JSON.stringify(body ?? {});

  let status = 0;
  let text = '';
  if (timeoutMs > 240_000) {
    const raw = await postRawLongJson(url, bodyStr, token, timeoutMs);
    status = raw.status;
    text = raw.text;
  } else {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-flow-token': token,
      },
      body: bodyStr,
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = res.status;
    text = await res.text();
  }

  let parsed: unknown = {};
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text.slice(0, 300) };
    }
  }

  if (status < 200 || status >= 300) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error?: unknown }).error || '')
        : '';
    throw new Error(errMsg || `flow-mcp HTTP ${status}`);
  }

  return parsed as T;
}

export async function uploadFileToFlowMcp(
  baseUrl: string,
  localAbsPath: string
): Promise<string> {
  if (!localAbsPath || !existsSync(localAbsPath)) {
    throw new Error(`参考文件不存在：${localAbsPath}`);
  }
  const token = readFlowMcpToken();
  if (!token) {
    throw new Error(`未找到 flow-mcp 鉴权令牌（${FLOW_MCP_TOKEN_FILE}）`);
  }
  const buf = readFileSync(localAbsPath);
  const name = path.basename(localAbsPath).replace(/[^\w.-]+/g, '_');
  const res = await fetch(
    `${trimTrailingSlash(baseUrl)}/api/upload?name=${encodeURIComponent(name)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'x-flow-token': token,
      },
      body: buf,
      signal: AbortSignal.timeout(60_000),
    }
  );
  const data = (await res.json().catch(() => ({}))) as {
    path?: string;
    error?: string;
  };
  if (!res.ok || !data.path) {
    throw new Error(data.error || `flow-mcp 上传文件失败（HTTP ${res.status}）`);
  }
  return data.path;
}

export function flowMcpThumbKey(name: string): string {
  const hash = createHash('sha1')
    .update(name.trim().toLowerCase())
    .digest('hex')
    .slice(0, 12);
  return `flowmcp_${hash}`;
}

export function appendMediaCacheBust(
  url: string,
  version: number = Date.now()
): string {
  if (!url) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}v=${version}`;
}

function findFlowMcpCastPortrait(name: string): string | null {
  const castDir = path.join(FLOW_MCP_OUTPUT_ROOT, '_cast');
  if (!existsSync(castDir)) return null;
  const target = name.trim().toLowerCase();
  const slug = target.replace(/[^\w.-]+/g, '_');
  const hasAsciiSlug = /[a-z0-9]/i.test(slug);
  try {
    const files = readdirSync(castDir);
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) continue;
      const base = path.basename(file, ext).toLowerCase();
      if (base === target || (hasAsciiSlug && base === slug)) {
        return path.join(castDir, file);
      }
    }
  } catch {
    // ignore read error
  }
  return null;
}

export async function flowMcpGetStatus(
  config: GflowConfig,
  includeCredits = false
): Promise<{
  reachable: boolean;
  baseUrl: string | null;
  auth: GflowAuthStatus;
  inProject: boolean;
  projectUrl: string | null;
  openProjectId: string | null;
  error: string | null;
}> {
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    return {
      reachable: false,
      baseUrl: null,
      auth: {
        authenticated: false,
        profile: 'flow-mcp',
        email: null,
        credits: null,
      },
      inProject: false,
      projectUrl: null,
      openProjectId: null,
      error:
        '未检测到运行中的 flow-mcp 服务（已探测 8788 / 8787）。请先启动 flow-mcp 并保持其专用 Chrome 打开。',
    };
  }

  try {
    const data = await callFlowMcp<FlowMcpStatusPayload>(
      baseUrl,
      'status',
      { detailed: includeCredits },
      includeCredits ? 25_000 : 12_000
    );
    const flow = data.flow || {};
    const signedIn = Boolean(flow.signedIn);
    const inProject = Boolean(flow.inProject);
    const projectUrl = inProject ? flow.url || null : null;
    const openProjectId = extractFlowProjectIdFromUrl(projectUrl);
    const credits =
      typeof flow.credits_remaining === 'number' ? flow.credits_remaining : null;

    let error: string | null = null;
    if (!signedIn) {
      error = 'flow-mcp 常驻 Chrome 尚未登录 Google Flow，请在该窗口完成登录。';
    } else if (!inProject) {
      error =
        '已连接 flow-mcp，但常驻 Chrome 尚未打开项目：请在顶部点击「绑定项目 → 新建」，或直接在 Flow Chrome 窗口打开一个项目。';
    }

    return {
      reachable: true,
      baseUrl,
      auth: {
        authenticated: signedIn,
        profile: openProjectId || 'flow-mcp',
        email: flow.plan ? `flow-mcp · ${flow.plan}` : 'flow-mcp 常驻 Chrome',
        credits,
        error: signedIn ? null : error,
      },
      inProject,
      projectUrl,
      openProjectId,
      error,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      reachable: true,
      baseUrl,
      auth: {
        authenticated: false,
        profile: 'flow-mcp',
        email: null,
        credits: null,
        error: msg,
      },
      inProject: false,
      projectUrl: null,
      openProjectId: null,
      error: msg,
    };
  }
}

function isFlowMcpEndpointNotFoundError(err: unknown): boolean {
  return err instanceof Error && /not found|http 404/i.test(err.message);
}

export async function flowMcpListProjectsDetailed(config: GflowConfig): Promise<{
  projects: GflowProjectSummary[];
  synced: boolean;
  note: string | null;
}> {
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    return {
      projects: [],
      synced: false,
      note: '未检测到运行中的 flow-mcp 服务',
    };
  }

  try {
    const rawList = await callFlowMcp<
      Array<{ id?: string; title?: string; url?: string; active?: boolean }>
    >(baseUrl, 'projects', {}, 25_000);
    const projects: GflowProjectSummary[] = (Array.isArray(rawList) ? rawList : [])
      .map((item): GflowProjectSummary | null => {
        const id = String(item?.id || '').trim();
        if (!id) return null;
        return {
          projectId: id,
          title: String(item?.title || '').trim() || '未命名项目',
          profile: item?.active ? 'flow-mcp-active' : 'flow-mcp',
          imageCount: 0,
          videoCount: 0,
          createdAt: null,
          url: item?.url || `https://flow.google.com/project/${id}`,
        };
      })
      .filter((p): p is GflowProjectSummary => Boolean(p));
    return { projects, synced: true, note: null };
  } catch (err) {
    if (isFlowMcpEndpointNotFoundError(err)) {
      const status = await flowMcpGetStatus(config, false);
      const fallback: GflowProjectSummary[] =
        status.reachable && status.inProject && status.openProjectId
          ? [
              {
                projectId: status.openProjectId,
                title: '常驻 Chrome 当前打开项目',
                profile: 'flow-mcp-active',
                imageCount: 0,
                videoCount: 0,
                createdAt: null,
                url: status.projectUrl,
              },
            ]
          : [];
      return {
        projects: fallback,
        synced: false,
        note: '当前运行中的 flow-mcp 尚未重启加载新接口，重启 flow-mcp 后可读取全部项目',
      };
    }
    throw err;
  }
}

export async function flowMcpListProjects(
  config: GflowConfig
): Promise<GflowProjectSummary[]> {
  const res = await flowMcpListProjectsDetailed(config);
  return res.projects;
}

export async function flowMcpOpenProject(
  config: GflowConfig,
  projectId: string
): Promise<{
  projectId: string;
  title: string;
  url: string;
  switched: boolean;
}> {
  const cleanId = projectId.trim();
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    throw new Error('未检测到运行中的 flow-mcp 服务，请先启动 flow-mcp。');
  }

  try {
    const res = await callFlowMcp<{
      id?: string;
      title?: string;
      url?: string;
      switched?: boolean;
    }>(baseUrl, 'open_project', { project_id: cleanId }, 45_000);
    return {
      projectId: String(res.id || cleanId).trim(),
      title: String(res.title || '').trim(),
      url: String(res.url || `https://flow.google.com/project/${cleanId}`),
      switched: Boolean(res.switched),
    };
  } catch (err) {
    if (isFlowMcpEndpointNotFoundError(err)) {
      const status = await flowMcpGetStatus(config, false);
      if (
        status.openProjectId &&
        status.openProjectId.toLowerCase() === cleanId.toLowerCase()
      ) {
        return {
          projectId: status.openProjectId,
          title: '',
          url:
            status.projectUrl ||
            `https://flow.google.com/project/${status.openProjectId}`,
          switched: false,
        };
      }
      throw new Error(
        '当前运行中的 flow-mcp 尚未重启加载切换接口，请先重启 flow-mcp 服务后再一键切换项目。'
      );
    }
    throw err;
  }
}

export async function flowMcpCreateProject(
  config: GflowConfig,
  title: string
): Promise<GflowProjectSummary> {
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    throw new Error('未检测到运行中的 flow-mcp 服务，请先启动 flow-mcp。');
  }
  const res = await callFlowMcp<{
    id?: string;
    url?: string;
    title?: string;
  }>(baseUrl, 'new_project', { title: title.slice(0, 80) }, 60_000);
  const projectId = res.id || extractFlowProjectIdFromUrl(res.url) || '';
  if (!projectId) {
    throw new Error('flow-mcp 创建项目未返回项目 ID。');
  }
  return {
    projectId,
    title: res.title || title,
    profile: 'flow-mcp',
    imageCount: 0,
    videoCount: 0,
    createdAt: new Date().toISOString(),
    url: res.url || null,
  };
}

export async function flowMcpListCharacters(
  config: GflowConfig,
  projectId: string
): Promise<GflowCharacter[]> {
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    throw new Error('未检测到运行中的 flow-mcp 服务。');
  }
  const list = await callFlowMcp<Array<{ name?: string; use_as?: string }>>(
    baseUrl,
    'characters',
    {},
    30_000
  );
  const safeProj = projectId.trim() || 'flow-mcp';
  const result: GflowCharacter[] = [];
  for (const item of Array.isArray(list) ? list : []) {
    const name = String(item?.name || '').trim();
    if (!name) continue;
    let thumbnailUrl: string | null = null;
    let thumbnailLocalPath: string | null = null;
    const thumbKey = flowMcpThumbKey(name);
    const cachedExisting = findCachedCharacterThumbnail(safeProj, thumbKey);
    if (cachedExisting) {
      thumbnailUrl = cachedExisting.url;
      thumbnailLocalPath = cachedExisting.localPath;
    } else {
      const portrait = findFlowMcpCastPortrait(name);
      if (portrait) {
        const cached = await cacheCharacterThumbnailFromFile(
          safeProj,
          thumbKey,
          portrait
        ).catch(() => null);
        if (cached) {
          thumbnailUrl = cached.url;
          thumbnailLocalPath = cached.localPath;
        }
      }
    }
    result.push({
      entityId: `flowmcp:${name}`,
      displayName: name,
      voice: null,
      personality: null,
      thumbnailMediaId: null,
      thumbnailUrl,
      thumbnailLocalPath,
      workflowIds: [],
    });
  }
  return result;
}

export async function flowMcpCreateCharacter(
  config: GflowConfig,
  params: {
    projectId: string;
    name: string;
    imagePath?: string | null;
    facePrompt?: string | null;
    bodyPrompt?: string | null;
    voice?: string | null;
    personality?: string | null;
  }
): Promise<GflowCharacter> {
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    throw new Error('未检测到运行中的 flow-mcp 服务。');
  }

  const body: Record<string, unknown> = {
    name: params.name.trim().slice(0, 60),
  };

  if (params.imagePath) {
    body.image = await uploadFileToFlowMcp(baseUrl, params.imagePath);
  } else {
    const combined = [params.facePrompt?.trim(), params.bodyPrompt?.trim()]
      .filter(Boolean)
      .join('. ');
    if (!combined) {
      throw new Error('请提供角色外观描述或定妆参考图。');
    }
    body.describe = sanitizeFlowMcpPrompt(combined).slice(0, 1200);
    body.aspect_ratio = '3:4';
  }
  if (params.personality?.trim()) {
    body.personality = sanitizeFlowMcpPrompt(params.personality).slice(0, 500);
  }
  if (params.voice?.trim()) {
    body.voice = params.voice.trim();
  }

  const res = await callFlowMcp<{
    name?: string;
    url?: string;
    portrait?: string;
  }>(baseUrl, 'character', body, 360_000);

  const displayName = String(res.name || params.name).trim();
  let thumbnailUrl: string | null = null;
  let thumbnailLocalPath: string | null = null;
  const candidateThumb =
    (res.portrait && existsSync(res.portrait) ? res.portrait : null) ||
    (params.imagePath && existsSync(params.imagePath) ? params.imagePath : null) ||
    findFlowMcpCastPortrait(displayName);
  if (candidateThumb) {
    const cached = await cacheCharacterThumbnailFromFile(
      params.projectId.trim() || 'flow-mcp',
      flowMcpThumbKey(displayName),
      candidateThumb
    ).catch(() => null);
    if (cached) {
      thumbnailUrl = appendMediaCacheBust(cached.url);
      thumbnailLocalPath = cached.localPath;
    }
  }

  return {
    entityId: `flowmcp:${displayName}`,
    displayName,
    voice: params.voice?.trim() || null,
    personality: params.personality?.trim() || null,
    thumbnailMediaId: null,
    thumbnailUrl,
    thumbnailLocalPath,
    workflowIds: [],
  };
}

export async function flowMcpEditCharacter(
  config: GflowConfig,
  params: {
    projectId: string;
    name: string;
    change: string;
    look?: string | null;
    voice?: string | null;
    personality?: string | null;
  }
): Promise<GflowCharacter> {
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    throw new Error('未检测到运行中的 flow-mcp 服务。');
  }
  const cleanName = params.name.trim().slice(0, 60);
  const cleanChange = sanitizeFlowMcpPrompt(params.change).slice(0, 600);
  if (!cleanChange) {
    throw new Error('请提供角色重绘的外观描述。');
  }
  const cleanLook = sanitizeFlowMcpPrompt(
    stripCharacterBackdropClause(params.look || params.change)
  ).slice(0, 1500);

  const res = await callFlowMcp<{
    name?: string;
    portrait?: string;
    note?: string;
  }>(
    baseUrl,
    'character_edit',
    {
      name: cleanName,
      change: cleanChange,
      look: cleanLook,
    },
    360_000
  );

  const displayName = String(res.name || cleanName).trim();
  let thumbnailUrl: string | null = null;
  let thumbnailLocalPath: string | null = null;
  const candidateThumb =
    (res.portrait && existsSync(res.portrait) ? res.portrait : null) ||
    findFlowMcpCastPortrait(displayName);
  if (candidateThumb) {
    const cached = await cacheCharacterThumbnailFromFile(
      params.projectId.trim() || 'flow-mcp',
      flowMcpThumbKey(displayName),
      candidateThumb
    ).catch(() => null);
    if (cached) {
      thumbnailUrl = appendMediaCacheBust(cached.url);
      thumbnailLocalPath = cached.localPath;
    }
  }

  return {
    entityId: `flowmcp:${displayName}`,
    displayName,
    voice: params.voice?.trim() || null,
    personality: params.personality?.trim() || null,
    thumbnailMediaId: null,
    thumbnailUrl,
    thumbnailLocalPath,
    workflowIds: [],
  };
}

function assetTitleFromSource(src: string): string {
  const trimmed = src.trim();
  if (trimmed.startsWith('asset:')) {
    return trimmed.slice('asset:'.length).trim();
  }
  if (path.isAbsolute(trimmed) || trimmed.includes(path.sep)) {
    return path.basename(trimmed, path.extname(trimmed));
  }
  return trimmed;
}

export interface FlowMcpAgentBatchStartResult {
  flowMcpJobId: string;
  sceneStartNumber: number;
  outputDir: string;
}

export interface FlowMcpAgentBatchPollResult {
  flowMcpJobId: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress?: string | null;
  note?: string | null;
  files: string[];
  failedScenes: number[];
  error?: string | null;
  projectId?: string | null;
}

const pacingSyncCache = new Map<string, string>();

export function matchAgentBatchFilesToScenes(
  files: string[],
  sceneStartNumber: number,
  sceneCount: number
): Map<number, string[]> {
  const mapped = new Map<number, string[]>();
  const startNum = Math.max(1, Math.floor(sceneStartNumber || 1));
  for (const file of files) {
    const base = path.basename(file);
    const m = base.match(/^scene-0*(\d+)(?:-v\d+)?\.[^.]+$/i);
    if (!m) continue;
    const num = Number(m[1]);
    if (!Number.isFinite(num)) continue;
    const idx = num - startNum;
    if (idx < 0 || idx >= sceneCount) continue;
    const list = mapped.get(idx) || [];
    list.push(file);
    mapped.set(idx, list);
  }
  return mapped;
}

export async function flowMcpSetPacing(
  config: GflowConfig,
  minSec?: number,
  maxSec?: number,
  force = false
): Promise<{ applied: boolean; minSeconds?: number; maxSeconds?: number }> {
  const targetMin =
    typeof minSec === 'number' && Number.isFinite(minSec)
      ? Math.max(0, Math.min(180, Math.round(minSec)))
      : typeof config.flowMcpPauseMinSec === 'number'
        ? Math.max(0, Math.min(180, Math.round(config.flowMcpPauseMinSec)))
        : 5;
  const rawMax =
    typeof maxSec === 'number' && Number.isFinite(maxSec)
      ? Math.max(0, Math.min(180, Math.round(maxSec)))
      : typeof config.flowMcpPauseMaxSec === 'number'
        ? Math.max(0, Math.min(180, Math.round(config.flowMcpPauseMaxSec)))
        : 15;
  const targetMax = Math.max(targetMin, rawMax);

  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) return { applied: false };

  const sig = `${targetMin}:${targetMax}`;
  if (!force && pacingSyncCache.get(baseUrl) === sig) {
    return { applied: true, minSeconds: targetMin, maxSeconds: targetMax };
  }

  try {
    const res = await callFlowMcp<{
      min_seconds?: number;
      max_seconds?: number;
    }>(
      baseUrl,
      'pacing',
      { min_seconds: targetMin, max_seconds: targetMax },
      4_000
    );
    pacingSyncCache.set(baseUrl, sig);
    return {
      applied: true,
      minSeconds:
        typeof res.min_seconds === 'number' ? res.min_seconds : targetMin,
      maxSeconds:
        typeof res.max_seconds === 'number' ? res.max_seconds : targetMax,
    };
  } catch {
    return { applied: false };
  }
}

export async function flowMcpStartAgentBatch(
  params: {
    projectId?: string | null;
    projectName?: string | null;
    aspectRatio: string;
    downloadQuality?: 'original' | 'upscaled';
    scenes: string[];
    references?: Array<{
      image: string;
      name: string;
      kind?: 'character' | 'place' | 'object';
    }>;
    sceneReferences?: string[][];
  },
  config: GflowConfig
): Promise<FlowMcpAgentBatchStartResult> {
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    throw new Error('未检测到运行中的 flow-mcp 服务，请先启动 flow-mcp。');
  }

  await flowMcpSetPacing(config).catch(() => undefined);

  const projectFolder = toFlowMcpProjectFolder(
    params.projectId,
    params.projectName
  );
  const aspect = VALID_IMAGE_ASPECTS.has(params.aspectRatio)
    ? params.aspectRatio
    : '16:9';

  const stagedReferences: Array<{
    image: string;
    name: string;
    kind?: 'character' | 'place' | 'object';
  }> = [];
  for (const ref of (params.references || []).slice(0, 10)) {
    const image = ref.image.trim();
    if (!image) continue;
    if (image.startsWith('asset:')) {
      stagedReferences.push({ ...ref, image });
    } else if (existsSync(image)) {
      const uploaded = await uploadFileToFlowMcp(baseUrl, image);
      stagedReferences.push({ ...ref, image: uploaded });
    }
  }

  const knownRefNames = new Set(
    stagedReferences.map((r) => r.name.toLowerCase())
  );
  const sceneRefs =
    stagedReferences.length > 0 && params.sceneReferences
      ? params.sceneReferences.map((list) =>
          list.filter((name) => knownRefNames.has(name.toLowerCase()))
        )
      : undefined;

  const res = await callFlowMcp<{
    output_dir?: string;
    jobs?: FlowMcpJobView[];
  }>(
    baseUrl,
    'agent',
    {
      project: projectFolder,
      scenes: params.scenes.map((prompt) => sanitizeFlowMcpPrompt(prompt)),
      aspect_ratio: aspect,
      ...(params.downloadQuality
        ? { download_quality: params.downloadQuality }
        : {}),
      ...(stagedReferences.length > 0
        ? { references: stagedReferences }
        : {}),
      ...(sceneRefs ? { scene_references: sceneRefs } : {}),
    },
    45_000
  );

  const job = res.jobs?.[0];
  if (!job?.id) {
    throw new Error('flow-mcp Agent 批量出图任务未返回任务 ID。');
  }
  const startMatch = String(job.scene || '').match(/(\d+)/);
  const sceneStartNumber = startMatch ? Math.max(1, Number(startMatch[1])) : 1;
  return {
    flowMcpJobId: job.id,
    sceneStartNumber,
    outputDir: String(res.output_dir || ''),
  };
}

export async function flowMcpPollAgentBatch(
  flowMcpJobId: string,
  config: GflowConfig
): Promise<FlowMcpAgentBatchPollResult> {
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    return {
      flowMcpJobId,
      status: 'failed',
      files: [],
      failedScenes: [],
      error: 'flow-mcp 服务已离线，请确认其仍在运行。',
    };
  }

  const data = await callFlowMcp<FlowMcpStatusPayload>(
    baseUrl,
    'status',
    { detailed: false },
    10_000
  );
  const job = (data.jobs || []).find((j) => j.id === flowMcpJobId);
  if (!job) {
    return {
      flowMcpJobId,
      status: 'failed',
      files: [],
      failedScenes: [],
      error: 'flow-mcp 批量任务记录已丢失（服务可能重启过），请检查 Flow 项目后重试。',
    };
  }

  if (job.status === 'queued') {
    return {
      flowMcpJobId,
      status: 'pending',
      progress: job.progress || '已在 flow-mcp 队列等待批量出图…',
      note: job.note || null,
      files: [],
      failedScenes: [],
    };
  }
  if (job.status === 'running') {
    return {
      flowMcpJobId,
      status: 'running',
      progress: job.progress || 'Flow Agent 正在并行渲染关键帧…',
      note: job.note || null,
      files: [],
      failedScenes: [],
    };
  }
  if (job.status === 'cancelled') {
    return {
      flowMcpJobId,
      status: 'cancelled',
      progress: '任务已取消',
      note: job.note || null,
      files: [],
      failedScenes: [],
    };
  }
  if (job.status === 'failed') {
    const rawError = job.error || job.note || 'flow-mcp 批量出图失败';
    return {
      flowMcpJobId,
      status: 'failed',
      progress: job.progress || null,
      note: job.note || null,
      files: Array.isArray(job.files) ? job.files.filter(Boolean) : [],
      failedScenes: Array.isArray(job.failed_scenes) ? job.failed_scenes : [],
      error: formatFlowMcpFailureMessage(rawError),
      projectId: extractFlowProjectIdFromUrl(data.flow?.url) || null,
    };
  }

  return {
    flowMcpJobId,
    status: 'completed',
    progress: job.progress || '批量出图完成',
    note: job.note || null,
    files: Array.isArray(job.files) ? job.files.filter(Boolean) : [],
    failedScenes: Array.isArray(job.failed_scenes) ? job.failed_scenes : [],
    projectId: extractFlowProjectIdFromUrl(data.flow?.url) || null,
  };
}

export async function flowMcpStartJob(
  payload: GflowJobPayload,
  config: GflowConfig
): Promise<GflowStartResult> {
  if (payload.kind === 'audio') {
    throw new Error('音频配音请走本地 Edge TTS 通道。');
  }
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    throw new Error('未检测到运行中的 flow-mcp 服务，请先启动 flow-mcp。');
  }

  await flowMcpSetPacing(config).catch(() => undefined);

  const projectFolder = toFlowMcpProjectFolder(
    payload.req.projectId,
    payload.req.projectName
  );

  if (payload.kind === 'video' && payload.req.mode === 'edit') {
    if (!payload.req.sourceVideo) {
      throw new Error('视频编辑模式需要上游视频输入。');
    }
    const res = await callFlowMcp<{ jobs?: FlowMcpJobView[] }>(
      baseUrl,
      'edit',
      {
        project: projectFolder,
        asset: assetTitleFromSource(payload.req.sourceVideo),
        prompt: sanitizeFlowMcpPrompt(payload.req.prompt),
        acknowledge_cost: true,
        download_quality: 'original',
      },
      30_000
    );
    const job = res.jobs?.[0];
    if (!job?.id) throw new Error('flow-mcp 编辑任务未返回任务 ID。');
    return {
      taskId: `flowmcp:${job.id}`,
      transport: 'flow-mcp',
      status: 'pending',
    };
  }

  if (payload.kind === 'video' && payload.req.mode === 'extend') {
    if (!payload.req.sourceVideo) {
      throw new Error('视频续写模式需要上游视频输入。');
    }
    const maxCredits =
      typeof payload.req.maxCredits === 'number'
        ? payload.req.maxCredits
        : config.maxCredits;
    const res = await callFlowMcp<{ jobs?: FlowMcpJobView[] }>(
      baseUrl,
      'extend',
      {
        project: projectFolder,
        asset: assetTitleFromSource(payload.req.sourceVideo),
        prompt: sanitizeFlowMcpPrompt(payload.req.prompt),
        seconds: Math.max(3, Math.min(10, Math.round(payload.req.duration || 8))),
        max_credits: Math.max(0, Math.floor(maxCredits)),
        download_quality: 'original',
      },
      30_000
    );
    const job = res.jobs?.[0];
    if (!job?.id) throw new Error('flow-mcp 续写任务未返回任务 ID。');
    return {
      taskId: `flowmcp:${job.id}`,
      transport: 'flow-mcp',
      status: 'pending',
    };
  }

  // Stage any local files through flow-mcp's /api/upload so macOS TCC never blocks reads from ~/Documents.
  let stagedFirstFrame: string | undefined;
  let stagedLastFrame: string | undefined;
  const stagedRefs: string[] = [];

  if (payload.kind === 'video') {
    if (payload.req.initialFrame) {
      stagedFirstFrame =
        payload.req.initialFrame.startsWith('asset:')
          ? payload.req.initialFrame
          : await uploadFileToFlowMcp(baseUrl, payload.req.initialFrame);
    }
    if (payload.req.endFrame) {
      stagedLastFrame =
        payload.req.endFrame.startsWith('asset:')
          ? payload.req.endFrame
          : await uploadFileToFlowMcp(baseUrl, payload.req.endFrame);
    }
  }

  const rawRefs =
    payload.kind === 'image'
      ? payload.req.referenceImages || []
      : payload.req.mode === 'r2v'
        ? payload.req.referenceImages || []
        : [];
  for (const ref of rawRefs.slice(0, 3)) {
    if (ref.startsWith('asset:')) {
      stagedRefs.push(ref);
    } else if (existsSync(ref)) {
      stagedRefs.push(await uploadFileToFlowMcp(baseUrl, ref));
    }
  }

  const scene = buildFlowMcpGenerateScene(payload, {
    firstFrame: stagedFirstFrame,
    lastFrame: stagedLastFrame,
    refPaths: stagedRefs,
  });

  const maxCredits =
    payload.kind === 'video'
      ? typeof payload.req.maxCredits === 'number'
        ? payload.req.maxCredits
        : config.maxCredits
      : 0;

  const res = await callFlowMcp<{ jobs?: FlowMcpJobView[] }>(
    baseUrl,
    'generate',
    {
      project: projectFolder,
      scenes: [scene],
      max_credits: Math.max(0, Math.floor(maxCredits)),
    },
    30_000
  );
  const job = res.jobs?.[0];
  if (!job?.id) {
    throw new Error('flow-mcp 生成任务未返回任务 ID。');
  }
  return {
    taskId: `flowmcp:${job.id}`,
    transport: 'flow-mcp',
    status: 'pending',
  };
}

export async function flowMcpPollTask(
  taskId: string,
  config: GflowConfig
): Promise<GflowTaskPollResult> {
  const jobId = taskId.startsWith('flowmcp:')
    ? taskId.slice('flowmcp:'.length)
    : taskId;
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) {
    return {
      taskId,
      transport: 'flow-mcp',
      status: 'failed',
      error: 'flow-mcp 服务已离线，请确认其仍在运行。',
    };
  }

  const data = await callFlowMcp<FlowMcpStatusPayload>(
    baseUrl,
    'status',
    { detailed: false },
    10_000
  );
  const job = (data.jobs || []).find((j) => j.id === jobId);
  if (!job) {
    return {
      taskId,
      transport: 'flow-mcp',
      status: 'failed',
      error: 'flow-mcp 任务记录已丢失（服务可能重启过），请检查 Flow 项目后重试。',
    };
  }

  if (job.status === 'queued') {
    return {
      taskId,
      transport: 'flow-mcp',
      status: 'pending',
      statusMessage: job.progress || '已在 flow-mcp 队列等待（常驻 Chrome）…',
    };
  }
  if (job.status === 'running') {
    return {
      taskId,
      transport: 'flow-mcp',
      status: 'running',
      statusMessage: job.progress || '正在常驻 Chrome (flow-mcp) 中生成…',
    };
  }
  if (job.status === 'cancelled') {
    return {
      taskId,
      transport: 'flow-mcp',
      status: 'cancelled',
      statusMessage: '任务已取消',
    };
  }
  if (job.status === 'failed') {
    const rawError = job.error || job.note || 'flow-mcp 生成失败';
    const error = formatFlowMcpFailureMessage(rawError);
    return {
      taskId,
      transport: 'flow-mcp',
      status: 'failed',
      error,
      statusMessage: job.progress || null,
    };
  }

  const files = Array.isArray(job.files) ? job.files.filter(Boolean) : [];
  if (files.length === 0) {
    return {
      taskId,
      transport: 'flow-mcp',
      status: 'failed',
      error: 'flow-mcp 任务完成，但未返回本地输出文件。',
    };
  }

  return {
    taskId,
    transport: 'flow-mcp',
    status: 'completed',
    output: {
      files,
      mediaIds: [],
      projectId: extractFlowProjectIdFromUrl(data.flow?.url) || null,
      workflowId: null,
      quotedCredits: typeof job.credits === 'number' ? job.credits : null,
      warnings: job.note ? [job.note] : [],
    },
    statusMessage: job.note || '生成完成',
  };
}

export function formatFlowMcpFailureMessage(rawError: string): string {
  const msg = String(rawError || '').trim() || 'flow-mcp 生成失败';
  if (/cdk-overlay-backdrop|intercepts pointer events/i.test(msg)) {
    return `${msg}\n（Flow 浏览器窗口被浮层/弹窗遮挡，请切到常驻 Chrome 的 Flow 页面按 Esc 或关闭弹窗后重试）`;
  }
  if (/minor in an unsafe context|include a minor/i.test(msg)) {
    return `Google Flow 安全审核拦截（未扣积分）：提示词或上游首帧中同时出现儿童/未成年人与“咆哮、拉扯、追打”等高冲突动作。请点击「AI 按错误调整提示词」改为轻松搞笑的漫画表达后重试（若上游关键帧画面本身含拉扯/贴脸怒吼，也建议同步柔化重画）。\n原始返回：${msg}`;
  }
  if (
    /blocked because|unsafe context|violates.*polic|safety filter|content policy|reword the prompt/i.test(
      msg
    )
  ) {
    return `Google Flow 内容安全审核拦截（未扣积分）：提示词或参考图触发平台安全策略，请点击「AI 按错误调整提示词」柔化动作与情绪词后重试。\n原始返回：${msg}`;
  }
  return msg;
}

export async function flowMcpCancelTask(
  taskId: string,
  config: GflowConfig
): Promise<void> {
  const jobId = taskId.startsWith('flowmcp:')
    ? taskId.slice('flowmcp:'.length)
    : taskId;
  const baseUrl = await resolveFlowMcpBaseUrl(config.flowMcpUrl);
  if (!baseUrl) return;
  await callFlowMcp(baseUrl, 'cancel', { job_id: jobId }, 10_000);
}
