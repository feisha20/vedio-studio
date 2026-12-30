import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  isNegativePromptNode,
  summarizeComfyWorkflow,
  type ComfyApiWorkflow,
} from '@/lib/comfyui/workflow-store';

export interface ComfyDeviceInfo {
  name: string;
  vramTotalGb: number | null;
  vramFreeGb: number | null;
}

export interface ComfyConnectionResult {
  ok: boolean;
  baseUrl: string;
  comfyuiVersion: string | null;
  devices: ComfyDeviceInfo[];
  queueRunning: number;
  queuePending: number;
  error?: string;
}

export interface ComfyOutputFile {
  filename: string;
  subfolder: string;
  type: string;
}

export type ComfyPollResult =
  | {
      status: 'running' | 'pending';
      statusMessage: string;
    }
  | {
      status: 'completed';
      outputFile: ComfyOutputFile;
    }
  | {
      status: 'failed';
      error: string;
    };

export interface InjectComfyWorkflowParams {
  prompt: string;
  negativePrompt?: string;
  firstFrameName?: string | null;
  lastFrameName?: string | null;
  aspectRatio?: string | null;
  durationSec?: number | null;
  resolution?: string | null;
  promptNodeId?: string | null;
  imageNodeId?: string | null;
  endImageNodeId?: string | null;
  seed?: number;
}

const TEXT_INPUT_KEYS = ['text', 'prompt', 'positive_prompt', 'string', 'value'];

export const COMFY_STUDIO_CLIENT_ID = 'vedio-studio-comfy-client';

const ASPECT_RATIO_LABEL_MAP: Record<string, string> = {
  '16:9': '16:9 (Widescreen)',
  '9:16': '9:16 (Vertical)',
  '1:1': '1:1 (Square)',
  '4:3': '4:3 (Standard)',
  '3:4': '3:4 (Portrait)',
};

function trimBaseUrl(rawUrl: string): string {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) {
    throw new Error('请先配置 ComfyUI 隧道地址（例如 http://127.0.0.1:8188）。');
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('ComfyUI 服务地址格式不正确，请填写完整的 http/https URL。');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('ComfyUI 服务地址仅支持 http:// 或 https:// 协议。');
  }
  return cleaned;
}

function buildAuthHeaders(authToken?: string | null): Record<string, string> {
  const token = String(authToken || '').trim();
  if (!token) return {};
  return { Authorization: `Bearer ${token}` };
}

function pickStringInputKey(inputs: Record<string, unknown>): string | null {
  for (const key of TEXT_INPUT_KEYS) {
    if (typeof inputs[key] === 'string') return key;
  }
  return null;
}

function replacePlaceholders(
  value: unknown,
  replacements: Record<string, string>
): { value: unknown; matched: Set<string> } {
  const matched = new Set<string>();
  if (typeof value === 'string') {
    const replaced = value.replace(
      /\{\{(PROMPT|NEGATIVE_PROMPT|IMAGE|FIRST_FRAME|LAST_FRAME|ASPECT_RATIO|DURATION|SEED)\}\}/g,
      (full, token: string) => {
        if (Object.prototype.hasOwnProperty.call(replacements, token)) {
          matched.add(token);
          return replacements[token];
        }
        return full;
      }
    );
    return { value: replaced, matched };
  }
  if (Array.isArray(value)) {
    const next = value.map((item) => {
      const res = replacePlaceholders(item, replacements);
      for (const m of res.matched) matched.add(m);
      return res.value;
    });
    return { value: next, matched };
  }
  if (value && typeof value === 'object') {
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const res = replacePlaceholders(v, replacements);
      for (const m of res.matched) matched.add(m);
      next[k] = res.value;
    }
    return { value: next, matched };
  }
  return { value, matched };
}

export function sanitizePromptForComfyVideo(rawPrompt: string): string {
  let text = String(rawPrompt || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  const userReqMatch = text.match(/User request:\s*\n([\s\S]+)$/i);
  if (userReqMatch && userReqMatch[1].trim()) {
    text = userReqMatch[1].trim();
  } else {
    text = text
      .replace(/^Context from connected text nodes:\s*\n?/i, '')
      .replace(/^\[Text\s+\d+\]\s*/gim, '')
      .replace(/^User request:\s*\n?/gim, '')
      .trim();
  }

  text = text
    .replace(/^(?:NO TEXT IN THE IMAGE:|画面中不要出现任何文字[：:]|无文字[：:])\s*/i, '')
    .replace(
      /[；;，,。]?\s*仅保留轻柔自然环境拟音[，,]?\s*严禁人物开口说话[、,，]?\s*严禁旁白与背景音乐[。]?/g,
      ''
    )
    .replace(
      /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|@+/g,
      (match, email) => (email ? match : '')
    )
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[。；;，,\s]+$/g, '')
    .trim();

  return text;
}

export function isMiniMaxH3Workflow(workflow: ComfyApiWorkflow): boolean {
  for (const node of Object.values(workflow)) {
    if (!node) continue;
    if (/minimax/i.test(node.class_type || '')) return true;
    const inputs = node.inputs || {};
    if (typeof inputs.type === 'string' && /minimax/i.test(inputs.type)) {
      return true;
    }
    for (const val of Object.values(inputs)) {
      if (typeof val === 'string' && /minimax_h3/i.test(val)) {
        return true;
      }
    }
  }
  return false;
}

export function prepareComfyVideoPrompt(params: {
  rawPrompt: string;
  nodePrompt?: string | null;
  workflow: ComfyApiWorkflow;
  hasFirstFrame?: boolean;
  hasLastFrame?: boolean;
  durationSec?: number | null;
}): string {
  const source =
    typeof params.nodePrompt === 'string' && params.nodePrompt.trim()
      ? params.nodePrompt
      : params.rawPrompt;
  const cleanPrompt = sanitizePromptForComfyVideo(source);
  if (!cleanPrompt) return '';

  if (!isMiniMaxH3Workflow(params.workflow)) {
    return cleanPrompt;
  }

  if (/integrated_multimodal_description\s*:/i.test(cleanPrompt)) {
    return cleanPrompt;
  }

  const dur =
    typeof params.durationSec === 'number' && Number.isFinite(params.durationSec) && params.durationSec > 0
      ? Math.max(3, Math.min(10, params.durationSec))
      : 6;

  let header = '';
  if (params.hasFirstFrame && params.hasLastFrame) {
    header = `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the ${dur.toFixed(2)}-second mark of the target video.\n\n`;
  } else if (params.hasFirstFrame) {
    header = `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\n`;
  }

  const hasDialogueTags = /<d>[\s\S]*?<\/d>/i.test(cleanPrompt);
  if (hasDialogueTags) {
    return `${header}integrated_multimodal_description: [Shot 1] ${cleanPrompt}\noverall_soundscape: Realistic natural environmental ambience matching the visual scene.\nnon_diegetic_music: N/A`;
  }

  return `${header}integrated_multimodal_description: [Shot 1] ${cleanPrompt}. Strictly visual scene only; no dialogue, no voiceover, no narration, no speech, and no on-screen text; all characters keep their lips closed.\noverall_soundscape: Realistic quiet natural ambient sound and subtle environmental foley matching the visual scene only; strictly zero human voice, zero speech, and zero narration.\nnon_diegetic_music: N/A`;
}

export function injectComfyWorkflowInputs(
  workflow: ComfyApiWorkflow,
  params: InjectComfyWorkflowParams
): ComfyApiWorkflow {
  const next = JSON.parse(JSON.stringify(workflow)) as ComfyApiWorkflow;
  const seed =
    typeof params.seed === 'number' && Number.isFinite(params.seed)
      ? Math.max(1, Math.floor(params.seed))
      : Math.floor(Math.random() * 2_000_000_000) + 1;

  const cleanPrompt = String(params.prompt || '').trim();
  const cleanNegative = String(params.negativePrompt || '').trim();
  const clampedDuration =
    typeof params.durationSec === 'number' && Number.isFinite(params.durationSec)
      ? Math.max(3, Math.min(10, Math.round(params.durationSec)))
      : null;

  const replacements: Record<string, string> = {
    PROMPT: cleanPrompt,
    NEGATIVE_PROMPT: cleanNegative,
    SEED: String(seed),
  };
  if (params.firstFrameName) {
    replacements.IMAGE = params.firstFrameName;
    replacements.FIRST_FRAME = params.firstFrameName;
  }
  if (params.lastFrameName) {
    replacements.LAST_FRAME = params.lastFrameName;
  }
  if (params.aspectRatio) {
    replacements.ASPECT_RATIO = params.aspectRatio;
  }
  if (clampedDuration !== null) {
    replacements.DURATION = String(clampedDuration);
  }

  // 1. Placeholder replacement
  const matchedTokens = new Set<string>();
  for (const node of Object.values(next)) {
    const res = replacePlaceholders(node.inputs, replacements);
    node.inputs = res.value as Record<string, unknown>;
    for (const m of res.matched) matchedTokens.add(m);
  }

  const summary = summarizeComfyWorkflow(next);

  // 2. Prompt injection (if not already satisfied via {{PROMPT}})
  if (!matchedTokens.has('PROMPT') && cleanPrompt) {
    const explicitPromptId = String(params.promptNodeId || '').trim();
    const targetPromptId =
      explicitPromptId && next[explicitPromptId]
        ? explicitPromptId
        : summary.promptNodeIds[0] || '';
    if (targetPromptId && next[targetPromptId]) {
      const key = pickStringInputKey(next[targetPromptId].inputs);
      if (key) {
        next[targetPromptId].inputs[key] = cleanPrompt;
      }
    }
  }

  // Negative prompt injection
  if (!matchedTokens.has('NEGATIVE_PROMPT') && cleanNegative) {
    const negId = summary.negativePromptNodeIds[0];
    if (negId && next[negId]) {
      const key = pickStringInputKey(next[negId].inputs);
      if (key) {
        next[negId].inputs[key] = cleanNegative;
      }
    }
  }

  // 3. First/last frame LoadImage injection
  let lastFrameInjected = matchedTokens.has('LAST_FRAME');
  if (
    !matchedTokens.has('IMAGE') &&
    !matchedTokens.has('FIRST_FRAME') &&
    params.firstFrameName
  ) {
    const explicitImgId = String(params.imageNodeId || '').trim();
    const explicitEndId = String(params.endImageNodeId || '').trim();

    if (explicitImgId && next[explicitImgId]) {
      next[explicitImgId].inputs.image = params.firstFrameName;
    } else if (summary.loadImageNodeIds.length === 1) {
      const onlyId = summary.loadImageNodeIds[0];
      next[onlyId].inputs.image = params.firstFrameName;
    } else if (summary.loadImageNodeIds.length >= 2) {
      let endId =
        explicitEndId && next[explicitEndId] ? explicitEndId : '';
      if (!endId) {
        endId =
          summary.loadImageNodeIds.find((id) =>
            /end|last|tail|尾帧/i.test(String(next[id]?._meta?.title || ''))
          ) || '';
      }
      const firstId =
        summary.loadImageNodeIds.find((id) => id !== endId) ||
        summary.loadImageNodeIds[0];
      if (firstId && next[firstId]) {
        next[firstId].inputs.image = params.firstFrameName;
      }
      if (endId && endId !== firstId && params.lastFrameName && next[endId]) {
        next[endId].inputs.image = params.lastFrameName;
        lastFrameInjected = true;
      }
    }

    if (
      explicitEndId &&
      next[explicitEndId] &&
      params.lastFrameName &&
      !lastFrameInjected
    ) {
      next[explicitEndId].inputs.image = params.lastFrameName;
      lastFrameInjected = true;
    }
  }

  // 3b. Auto-synthesize FL2V last_frame nodes for MiniMaxH3ImageToVideo workflows
  if (params.lastFrameName && !lastFrameInjected) {
    const h3Entry = Object.entries(next).find(
      ([, node]) =>
        node.class_type === 'MiniMaxH3ImageToVideo' &&
        node.inputs &&
        node.inputs.last_frame === undefined
    );
    if (h3Entry) {
      const [, h3Node] = h3Entry;
      let loadId = 'vs_last_frame_load';
      let suffix = 1;
      while (next[loadId]) {
        loadId = `vs_last_frame_load_${suffix++}`;
      }
      let scaleId = 'vs_last_frame_scale';
      suffix = 1;
      while (next[scaleId] || scaleId === loadId) {
        scaleId = `vs_last_frame_scale_${suffix++}`;
      }

      next[loadId] = {
        class_type: 'LoadImage',
        inputs: {
          image: params.lastFrameName,
          upload: 'image',
        },
        _meta: { title: 'Auto Last Frame (FL2V)' },
      };
      next[scaleId] = {
        class_type: 'ImageScale',
        inputs: {
          image: [loadId, 0],
          upscale_method: 'lanczos',
          width: h3Node.inputs.width,
          height: h3Node.inputs.height,
          crop: 'center',
        },
        _meta: { title: 'Scale Last Frame (FL2V)' },
      };
      h3Node.inputs.last_frame = [scaleId, 0];
    }
  }

  // 4. Best-effort aspect ratio, resolution, duration, and seed updates
  const negativeRefSet = new Set(summary.negativePromptNodeIds);
  for (const [id, node] of Object.entries(next)) {
    const inputs = node.inputs;

    // ResolutionSelector (e.g., Comfy-Org/MiniMax-H3 node #115)
    if (
      /ResolutionSelector/i.test(node.class_type) &&
      params.aspectRatio &&
      typeof inputs.aspect_ratio === 'string' &&
      !matchedTokens.has('ASPECT_RATIO')
    ) {
      const original = inputs.aspect_ratio;
      if (/\([^)]+\)/.test(original) && ASPECT_RATIO_LABEL_MAP[params.aspectRatio]) {
        inputs.aspect_ratio = ASPECT_RATIO_LABEL_MAP[params.aspectRatio];
      } else {
        inputs.aspect_ratio = params.aspectRatio;
      }
    }

    // Numeric seed / noise_seed
    if (!matchedTokens.has('SEED')) {
      for (const seedKey of ['seed', 'noise_seed']) {
        if (typeof inputs[seedKey] === 'number') {
          inputs[seedKey] = seed;
        }
      }
    }

    // Numeric seconds / duration (avoid touching negative/unrelated nodes)
    if (
      clampedDuration !== null &&
      !matchedTokens.has('DURATION') &&
      !isNegativePromptNode(id, node, negativeRefSet)
    ) {
      for (const durKey of ['seconds', 'duration']) {
        if (typeof inputs[durKey] === 'number') {
          inputs[durKey] = clampedDuration;
        }
      }
    }
  }

  return next;
}

export async function testComfyConnection(
  baseUrl: string,
  authToken?: string | null
): Promise<ComfyConnectionResult> {
  let cleanBase: string;
  try {
    cleanBase = trimBaseUrl(baseUrl);
  } catch (err) {
    return {
      ok: false,
      baseUrl: String(baseUrl || '').trim(),
      comfyuiVersion: null,
      devices: [],
      queueRunning: 0,
      queuePending: 0,
      error: err instanceof Error ? err.message : '地址格式错误',
    };
  }

  const headers = buildAuthHeaders(authToken);
  try {
    const [statsRes, queueRes] = await Promise.all([
      fetch(`${cleanBase}/system_stats`, {
        headers,
        signal: AbortSignal.timeout(5_000),
        cache: 'no-store',
      }),
      fetch(`${cleanBase}/queue`, {
        headers,
        signal: AbortSignal.timeout(5_000),
        cache: 'no-store',
      }).catch(() => null),
    ]);

    if (!statsRes.ok) {
      const hint =
        statsRes.status === 401 || statsRes.status === 403
          ? '鉴权失败，请检查 Bearer Token 配置'
          : `HTTP ${statsRes.status}`;
      return {
        ok: false,
        baseUrl: cleanBase,
        comfyuiVersion: null,
        devices: [],
        queueRunning: 0,
        queuePending: 0,
        error: `无法连接 ComfyUI：${hint}`,
      };
    }

    const stats = (await statsRes.json()) as {
      system?: { comfyui_version?: string };
      devices?: Array<{
        name?: string;
        vram_total?: number;
        vram_free?: number;
      }>;
    };

    let queueRunning = 0;
    let queuePending = 0;
    if (queueRes?.ok) {
      const queueData = (await queueRes.json().catch(() => null)) as {
        queue_running?: unknown[];
        queue_pending?: unknown[];
      } | null;
      queueRunning = Array.isArray(queueData?.queue_running)
        ? queueData.queue_running.length
        : 0;
      queuePending = Array.isArray(queueData?.queue_pending)
        ? queueData.queue_pending.length
        : 0;
    }

    const devices: ComfyDeviceInfo[] = Array.isArray(stats.devices)
      ? stats.devices.map((d) => ({
          name: String(d.name || 'GPU'),
          vramTotalGb:
            typeof d.vram_total === 'number' && d.vram_total > 0
              ? Math.round((d.vram_total / (1024 ** 3)) * 10) / 10
              : null,
          vramFreeGb:
            typeof d.vram_free === 'number' && d.vram_free >= 0
              ? Math.round((d.vram_free / (1024 ** 3)) * 10) / 10
              : null,
        }))
      : [];

    return {
      ok: true,
      baseUrl: cleanBase,
      comfyuiVersion:
        typeof stats.system?.comfyui_version === 'string'
          ? stats.system.comfyui_version
          : null,
      devices,
      queueRunning,
      queuePending,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      baseUrl: cleanBase,
      comfyuiVersion: null,
      devices: [],
      queueRunning: 0,
      queuePending: 0,
      error: `无法连接 ComfyUI（${cleanBase}）：请确认 SSH 隧道与 Colab ComfyUI 已启动。(${msg})`,
    };
  }
}

export async function uploadImageToComfy(
  baseUrl: string,
  authToken: string | null | undefined,
  localFilePath: string
): Promise<string> {
  const cleanBase = trimBaseUrl(baseUrl);
  const buffer = await readFile(localFilePath);
  const ext = path.extname(localFilePath).toLowerCase() || '.png';
  const mime =
    ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
        ? 'image/webp'
        : 'image/png';
  const uploadName = `vs-${randomUUID().slice(0, 8)}${ext}`;

  const form = new FormData();
  form.append('image', new Blob([buffer], { type: mime }), uploadName);
  form.append('overwrite', 'true');

  const res = await fetch(`${cleanBase}/upload/image`, {
    method: 'POST',
    headers: buildAuthHeaders(authToken),
    body: form,
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `上传首帧图到 ComfyUI 失败（HTTP ${res.status}）：${errText.slice(0, 160)}`
    );
  }

  const data = (await res.json()) as { name?: string; subfolder?: string };
  const name = String(data.name || uploadName).trim();
  const subfolder = String(data.subfolder || '').trim();
  return subfolder ? `${subfolder}/${name}` : name;
}

export async function submitComfyPrompt(
  baseUrl: string,
  authToken: string | null | undefined,
  workflowGraph: ComfyApiWorkflow
): Promise<{ promptId: string }> {
  const cleanBase = trimBaseUrl(baseUrl);

  const res = await fetch(`${cleanBase}/prompt`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildAuthHeaders(authToken),
    },
    body: JSON.stringify({
      prompt: workflowGraph,
      client_id: COMFY_STUDIO_CLIENT_ID,
    }),
    signal: AbortSignal.timeout(25_000),
  });

  const text = await res.text().catch(() => '');
  let data: {
    prompt_id?: string;
    error?: { message?: string; details?: string } | string;
    node_errors?: Record<string, unknown>;
  } = {};
  try {
    data = text ? (JSON.parse(text) as typeof data) : {};
  } catch {
    throw new Error(`ComfyUI /prompt 响应异常（HTTP ${res.status}）：${text.slice(0, 160)}`);
  }

  if (!res.ok) {
    const errMsg =
      typeof data.error === 'string'
        ? data.error
        : data.error?.message || data.error?.details || `HTTP ${res.status}`;
    throw new Error(`提交 ComfyUI 任务失败：${errMsg}`);
  }

  const nodeErrCount = data.node_errors ? Object.keys(data.node_errors).length : 0;
  if (nodeErrCount > 0) {
    throw new Error(
      `ComfyUI 工作流校验报错（${nodeErrCount} 个节点）：${JSON.stringify(data.node_errors).slice(0, 260)}`
    );
  }

  const promptId = String(data.prompt_id || '').trim();
  if (!promptId) {
    throw new Error('ComfyUI /prompt 未返回有效的 prompt_id。');
  }
  return { promptId };
}

function pickVideoOutputFromHistory(
  outputs: Record<string, Record<string, unknown>>
): ComfyOutputFile | null {
  const candidates: ComfyOutputFile[] = [];
  for (const nodeOut of Object.values(outputs)) {
    if (!nodeOut || typeof nodeOut !== 'object') continue;
    for (const key of ['videos', 'gifs', 'images']) {
      const list = nodeOut[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.filename !== 'string' || !rec.filename.trim()) continue;
        candidates.push({
          filename: rec.filename.trim(),
          subfolder: typeof rec.subfolder === 'string' ? rec.subfolder : '',
          type: typeof rec.type === 'string' && rec.type ? rec.type : 'output',
        });
      }
    }
  }

  const videoExt = /\.(mp4|webm|mov|mkv)$/i;
  return candidates.find((c) => videoExt.test(c.filename)) || null;
}

const TRANSIENT_COMFY_ERROR_RE =
  /timeout|aborted|fetch failed|econnrefused|econnreset|epipe|etimedout|socket|und_err|network|other side closed/i;

const TRANSIENT_NODE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

export function isTransientComfyNetworkError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && TRANSIENT_COMFY_ERROR_RE.test(err);
  }
  const rec = err as {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    cause?: unknown;
  };
  if (rec.name === 'TimeoutError' || rec.name === 'AbortError') {
    return true;
  }
  if (typeof rec.code === 'string' && TRANSIENT_NODE_CODES.has(rec.code)) {
    return true;
  }
  if (typeof rec.message === 'string' && TRANSIENT_COMFY_ERROR_RE.test(rec.message)) {
    return true;
  }
  if (rec.cause && rec.cause !== err) {
    return isTransientComfyNetworkError(rec.cause);
  }
  return false;
}

export async function pollComfyPrompt(
  baseUrl: string,
  authToken: string | null | undefined,
  promptId: string
): Promise<ComfyPollResult> {
  const cleanBase = trimBaseUrl(baseUrl);
  const headers = buildAuthHeaders(authToken);

  const histRes = await fetch(
    `${cleanBase}/history/${encodeURIComponent(promptId)}`,
    { headers, signal: AbortSignal.timeout(20_000), cache: 'no-store' }
  );

  if (histRes.ok) {
    const histData = (await histRes.json().catch(() => ({}))) as Record<
      string,
      {
        outputs?: Record<string, Record<string, unknown>>;
        status?: {
          status_str?: string;
          completed?: boolean;
          messages?: Array<[string, Record<string, unknown>]>;
        };
      }
    >;
    const entry = histData[promptId];
    if (entry) {
      if (entry.status?.status_str === 'error') {
        const errMsgTuple = (entry.status.messages || []).find(
          (m) => Array.isArray(m) && m[0] === 'execution_error'
        );
        const detail = errMsgTuple?.[1];
        const msg =
          typeof detail?.exception_message === 'string'
            ? detail.exception_message
            : 'ComfyUI 执行出错，请查看 Colab 日志。';
        return { status: 'failed', error: `ComfyUI 渲染失败：${msg.slice(0, 260)}` };
      }

      const outFile = pickVideoOutputFromHistory(entry.outputs || {});
      if (outFile) {
        return { status: 'completed', outputFile: outFile };
      }
      if (entry.status?.completed || entry.status?.status_str === 'success') {
        return {
          status: 'failed',
          error:
            'ComfyUI 工作流已运行结束，但未找到视频输出节点（如 SaveVideo / VHS_VideoCombine）。',
        };
      }
    }
  }

  // Not yet in history — inspect queue
  const queueRes = await fetch(`${cleanBase}/queue`, {
    headers,
    signal: AbortSignal.timeout(12_000),
    cache: 'no-store',
  }).catch(() => null);

  if (queueRes?.ok) {
    const q = (await queueRes.json().catch(() => null)) as {
      queue_running?: unknown[][];
      queue_pending?: unknown[][];
    } | null;
    const runningIds = (q?.queue_running || []).map((row) => String(row?.[1] || ''));
    if (runningIds.includes(promptId)) {
      return { status: 'running', statusMessage: 'ComfyUI 正在 GPU 渲染视频中…' };
    }
    const pendingIds = (q?.queue_pending || []).map((row) => String(row?.[1] || ''));
    const pos = pendingIds.indexOf(promptId);
    if (pos >= 0) {
      return {
        status: 'pending',
        statusMessage: `ComfyUI 排队中，前方还有 ${pos} 个任务…`,
      };
    }
  }

  return { status: 'running', statusMessage: '正在等待 ComfyUI 响应…' };
}

export async function downloadComfyOutput(
  baseUrl: string,
  authToken: string | null | undefined,
  file: ComfyOutputFile,
  options?: {
    maxAttempts?: number;
    retryDelayMs?: number;
    timeoutMs?: number;
  }
): Promise<{ buffer: Buffer; ext: string }> {
  const cleanBase = trimBaseUrl(baseUrl);
  const url = new URL(`${cleanBase}/view`);
  url.searchParams.set('filename', file.filename);
  if (file.subfolder) url.searchParams.set('subfolder', file.subfolder);
  url.searchParams.set('type', file.type || 'output');

  const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);
  const retryDelayMs = Math.max(0, options?.retryDelayMs ?? 2_000);
  const timeoutMs = Math.max(1_000, options?.timeoutMs ?? 180_000);
  const extRaw = path.extname(file.filename).replace(/^\./, '').toLowerCase();
  const ext = ['mp4', 'webm', 'mov', 'mkv'].includes(extRaw) ? extRaw : 'mp4';

  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url.toString(), {
        headers: buildAuthHeaders(authToken),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const err = new Error(`从 ComfyUI 下载生成视频失败（HTTP ${res.status}）。`);
        if (res.status >= 500 && attempt < maxAttempts) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
          continue;
        }
        throw err;
      }
      const arr = new Uint8Array(await res.arrayBuffer());
      if (arr.byteLength === 0) {
        const err = new Error('从 ComfyUI 下载的视频文件为空。');
        if (attempt < maxAttempts) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
          continue;
        }
        throw err;
      }
      return { buffer: Buffer.from(arr), ext };
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isTransientComfyNetworkError(err)) {
        await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error('从 ComfyUI 下载生成视频失败。');
}

export async function cancelComfyPrompt(
  baseUrl: string,
  authToken: string | null | undefined,
  promptId: string
): Promise<void> {
  const cleanBase = trimBaseUrl(baseUrl);
  const headers = {
    'Content-Type': 'application/json',
    ...buildAuthHeaders(authToken),
  };

  await fetch(`${cleanBase}/queue`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ delete: [promptId] }),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined);

  const qRes = await fetch(`${cleanBase}/queue`, {
    headers: buildAuthHeaders(authToken),
    signal: AbortSignal.timeout(5_000),
    cache: 'no-store',
  }).catch(() => null);
  if (qRes?.ok) {
    const q = (await qRes.json().catch(() => null)) as {
      queue_running?: unknown[][];
    } | null;
    const isRunning = (q?.queue_running || []).some(
      (row) => String(row?.[1] || '') === promptId
    );
    if (isRunning) {
      await fetch(`${cleanBase}/interrupt`, {
        method: 'POST',
        headers: buildAuthHeaders(authToken),
        signal: AbortSignal.timeout(5_000),
      }).catch(() => undefined);
    }
  }
}
