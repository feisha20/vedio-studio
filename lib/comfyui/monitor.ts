import { COMFY_STUDIO_CLIENT_ID } from '@/lib/comfyui/client';
import {
  readComfyWorkflow,
  type ComfyApiWorkflow,
} from '@/lib/comfyui/workflow-store';

export interface ComfyNodeProgress {
  nodeId: string;
  canvasId: string;
  nodeTitle: string;
  promptId: string;
  state: 'queued' | 'running';
  queuePosition: number | null;
  queueTotal: number;
  executingNodeId: string | null;
  executingLabel: string | null;
  stepValue: number | null;
  stepMax: number | null;
  stepPercent: number | null;
  updatedAt: string;
}

export interface ComfyPromptBinding {
  promptId: string;
  canvasId: string;
  nodeId: string;
  nodeTitle: string;
  baseUrl: string;
  registeredAt: number;
}

export interface PromptExecState {
  executingNodeId: string | null;
  executingLabel: string | null;
  stepValue: number | null;
  stepMax: number | null;
  stepPercent: number | null;
  updatedAt: string;
}

export interface ComfyHardwareSnapshot {
  connected: boolean;
  source: 'crystools' | 'system_stats' | 'offline';
  baseUrl: string;
  gpuName: string | null;
  comfyuiVersion: string | null;
  cpuPercent: number | null;
  ramPercent: number | null;
  ramUsedGb: number | null;
  ramTotalGb: number | null;
  gpuPercent: number | null;
  vramPercent: number | null;
  vramUsedGb: number | null;
  vramTotalGb: number | null;
  tempC: number | null;
  queueRemaining: number;
  executingNodeId: string | null;
  executingLabel: string | null;
  stepValue: number | null;
  stepMax: number | null;
  stepPercent: number | null;
  activePromptId: string | null;
  activeNodeId: string | null;
  activeNodeTitle: string | null;
  nodeProgress: Record<string, ComfyNodeProgress>;
  updatedAt: string;
  error: string | null;
}

const BYTES_PER_GB = 1024 ** 3;

function toGb(bytes: unknown): number | null {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round((n / BYTES_PER_GB) * 10) / 10;
}

function toPct(val: unknown): number | null {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function mapComfyNodeClassToChineseLabel(
  classType?: string,
  metaTitle?: string
): string {
  const ct = String(classType || '').trim();
  if (/SamplerCustomAdvanced|KSampler|MiniMaxH3Sampler|Sampler/i.test(ct)) {
    return '采样渲染';
  }
  if (/VAEDecodeAudio/i.test(ct)) return '解码音频';
  if (/VAEDecode/i.test(ct)) return '解码视频';
  if (/CreateVideo/i.test(ct)) return '封装视频';
  if (/SaveVideo|VHS_VideoCombine|SaveAnimated/i.test(ct)) return '保存视频';
  if (/MiniMaxH3ImageToVideo|CLIPTextEncode|Prompt/i.test(ct)) {
    return '编码提示词';
  }
  if (/UNETLoader|CLIPLoader|VAELoader|LoraLoader|CheckpointLoader/i.test(ct)) {
    return '加载模型';
  }
  if (/LoadImage|ImageScale|GetImageSize/i.test(ct)) return '处理首帧';
  if (metaTitle && metaTitle.trim()) {
    return metaTitle.trim().slice(0, 14);
  }
  return ct ? ct.slice(0, 14) : '执行中';
}

export function buildNodeLabelMapFromWorkflows(
  workflows: Array<ComfyApiWorkflow | null | undefined>
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const wf of workflows) {
    if (!wf) continue;
    for (const [nodeId, node] of Object.entries(wf)) {
      if (!node || typeof node.class_type !== 'string') continue;
      map[nodeId] = mapComfyNodeClassToChineseLabel(
        node.class_type,
        typeof node._meta?.title === 'string' ? node._meta.title : undefined
      );
    }
  }
  return map;
}

export function createInitialComfySnapshot(
  baseUrl: string
): ComfyHardwareSnapshot {
  return {
    connected: false,
    source: 'offline',
    baseUrl,
    gpuName: null,
    comfyuiVersion: null,
    cpuPercent: null,
    ramPercent: null,
    ramUsedGb: null,
    ramTotalGb: null,
    gpuPercent: null,
    vramPercent: null,
    vramUsedGb: null,
    vramTotalGb: null,
    tempC: null,
    queueRemaining: 0,
    executingNodeId: null,
    executingLabel: null,
    stepValue: null,
    stepMax: null,
    stepPercent: null,
    activePromptId: null,
    activeNodeId: null,
    activeNodeTitle: null,
    nodeProgress: {},
    updatedAt: new Date().toISOString(),
    error: null,
  };
}

export function buildComfyNodeProgressMap(params: {
  bindings: ComfyPromptBinding[];
  queueRunningIds: string[];
  queuePendingIds: string[];
  activePromptId: string | null;
  promptExecState: Map<string, PromptExecState>;
  nowMs?: number;
}): {
  nodeProgress: Record<string, ComfyNodeProgress>;
  activePromptId: string | null;
  activeNodeId: string | null;
  activeNodeTitle: string | null;
} {
  const {
    bindings,
    queueRunningIds,
    queuePendingIds,
    activePromptId,
    promptExecState,
  } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const queueTotal = queueRunningIds.length + queuePendingIds.length;
  const runningSet = new Set(queueRunningIds);

  // Deduplicate bindings by nodeId keeping the most recently registered one
  const latestByNodeId = new Map<string, ComfyPromptBinding>();
  const bindingByPromptId = new Map<string, ComfyPromptBinding>();
  for (const b of bindings) {
    bindingByPromptId.set(b.promptId, b);
    const existing = latestByNodeId.get(b.nodeId);
    if (!existing || b.registeredAt >= existing.registeredAt) {
      latestByNodeId.set(b.nodeId, b);
    }
  }

  const nodeProgress: Record<string, ComfyNodeProgress> = {};
  for (const b of latestByNodeId.values()) {
    const isRunning = runningSet.has(b.promptId) || b.promptId === activePromptId;
    if (isRunning) {
      const exec = promptExecState.get(b.promptId);
      nodeProgress[b.nodeId] = {
        nodeId: b.nodeId,
        canvasId: b.canvasId,
        nodeTitle: b.nodeTitle,
        promptId: b.promptId,
        state: 'running',
        queuePosition: null,
        queueTotal,
        executingNodeId: exec?.executingNodeId ?? null,
        executingLabel: exec?.executingLabel ?? '准备渲染',
        stepValue: exec?.stepValue ?? null,
        stepMax: exec?.stepMax ?? null,
        stepPercent: exec?.stepPercent ?? null,
        updatedAt: exec?.updatedAt ?? nowIso,
      };
      continue;
    }

    const pendingIdx = queuePendingIds.indexOf(b.promptId);
    if (pendingIdx >= 0) {
      nodeProgress[b.nodeId] = {
        nodeId: b.nodeId,
        canvasId: b.canvasId,
        nodeTitle: b.nodeTitle,
        promptId: b.promptId,
        state: 'queued',
        queuePosition: pendingIdx + 1,
        queueTotal,
        executingNodeId: null,
        executingLabel: null,
        stepValue: null,
        stepMax: null,
        stepPercent: null,
        updatedAt: nowIso,
      };
      continue;
    }

    if (nowMs - b.registeredAt < 8_000) {
      const queueEmpty = queueTotal === 0;
      nodeProgress[b.nodeId] = {
        nodeId: b.nodeId,
        canvasId: b.canvasId,
        nodeTitle: b.nodeTitle,
        promptId: b.promptId,
        state: queueEmpty ? 'running' : 'queued',
        queuePosition: queueEmpty ? null : queuePendingIds.length + 1,
        queueTotal: Math.max(queueTotal, 1),
        executingNodeId: null,
        executingLabel: queueEmpty ? '准备渲染' : null,
        stepValue: null,
        stepMax: null,
        stepPercent: null,
        updatedAt: nowIso,
      };
    }
  }

  const activePromptIdResolved = activePromptId || queueRunningIds[0] || null;
  const activeBinding = activePromptIdResolved
    ? bindingByPromptId.get(activePromptIdResolved) || null
    : null;

  return {
    nodeProgress,
    activePromptId: activePromptIdResolved,
    activeNodeId: activeBinding?.nodeId ?? null,
    activeNodeTitle: activeBinding?.nodeTitle ?? null,
  };
}

export function filterComfySnapshotForCanvas(
  snapshot: ComfyHardwareSnapshot,
  canvasId?: string | null
): ComfyHardwareSnapshot {
  const cleanCanvasId = String(canvasId || '').trim();
  if (!cleanCanvasId) {
    return snapshot;
  }
  const filtered: Record<string, ComfyNodeProgress> = {};
  for (const [nodeId, entry] of Object.entries(snapshot.nodeProgress || {})) {
    if (entry.canvasId === cleanCanvasId) {
      filtered[nodeId] = entry;
    }
  }
  const activeOnOtherCanvas =
    Boolean(snapshot.activeNodeTitle) &&
    !(snapshot.activeNodeId && Object.prototype.hasOwnProperty.call(filtered, snapshot.activeNodeId));

  return {
    ...snapshot,
    nodeProgress: filtered,
    activeNodeId: activeOnOtherCanvas ? null : snapshot.activeNodeId,
    activeNodeTitle: activeOnOtherCanvas
      ? `其他画布 · ${snapshot.activeNodeTitle}`
      : snapshot.activeNodeTitle,
  };
}

export function parseComfyWsMessage(
  msg: { type?: string; data?: Record<string, unknown> },
  prev: ComfyHardwareSnapshot,
  nodeLabelMap: Record<string, string> = {}
): Partial<ComfyHardwareSnapshot> | null {
  const type = String(msg?.type || '');
  const data = (msg?.data || {}) as Record<string, unknown>;
  const now = new Date().toISOString();

  if (type === 'crystools.monitor') {
    const gpus = Array.isArray(data.gpus) ? data.gpus : [];
    const gpu0 =
      gpus[0] && typeof gpus[0] === 'object'
        ? (gpus[0] as Record<string, unknown>)
        : null;
    const ramTotalGb = toGb(data.ram_total);
    const ramUsedGb = toGb(data.ram_used);
    const ramPercent =
      toPct(data.ram_used_percent) ??
      (ramTotalGb && ramUsedGb !== null && ramTotalGb > 0
        ? toPct((ramUsedGb / ramTotalGb) * 100)
        : prev.ramPercent);

    const vramTotalGb = gpu0 ? toGb(gpu0.vram_total) : prev.vramTotalGb;
    const vramUsedGb = gpu0 ? toGb(gpu0.vram_used) : prev.vramUsedGb;
    const vramPercent = gpu0
      ? (toPct(gpu0.vram_used_percent) ??
        (vramTotalGb && vramUsedGb !== null && vramTotalGb > 0
          ? toPct((vramUsedGb / vramTotalGb) * 100)
          : prev.vramPercent))
      : prev.vramPercent;

    return {
      connected: true,
      source: 'crystools',
      cpuPercent: toPct(data.cpu_utilization),
      ramPercent,
      ramUsedGb,
      ramTotalGb,
      gpuPercent: gpu0 ? toPct(gpu0.gpu_utilization) : prev.gpuPercent,
      vramPercent,
      vramUsedGb,
      vramTotalGb,
      tempC:
        gpu0 && Number.isFinite(Number(gpu0.gpu_temperature))
          ? Math.round(Number(gpu0.gpu_temperature))
          : prev.tempC,
      error: null,
      updatedAt: now,
    };
  }

  if (type === 'status') {
    const statusObj =
      data.status && typeof data.status === 'object'
        ? (data.status as Record<string, unknown>)
        : null;
    const execInfo =
      statusObj?.exec_info && typeof statusObj.exec_info === 'object'
        ? (statusObj.exec_info as Record<string, unknown>)
        : null;
    const rawRem = Number(execInfo?.queue_remaining);
    const queueRemaining = Number.isFinite(rawRem) ? Math.max(0, Math.floor(rawRem)) : prev.queueRemaining;
    return {
      connected: true,
      queueRemaining,
      ...(queueRemaining === 0
        ? {
            executingNodeId: null,
            executingLabel: null,
            stepValue: null,
            stepMax: null,
            stepPercent: null,
          }
        : {}),
      updatedAt: now,
      error: null,
    };
  }

  if (type === 'execution_start') {
    return {
      connected: true,
      stepValue: null,
      stepMax: null,
      stepPercent: null,
      error: null,
      updatedAt: now,
    };
  }

  if (type === 'executing') {
    const rawNode = data.node;
    if (rawNode === null || rawNode === undefined || rawNode === '') {
      return {
        connected: true,
        executingNodeId: null,
        executingLabel: null,
        stepValue: null,
        stepMax: null,
        stepPercent: null,
        updatedAt: now,
      };
    }
    const nodeId = String(rawNode);
    return {
      connected: true,
      executingNodeId: nodeId,
      executingLabel: nodeLabelMap[nodeId] || `节点 #${nodeId}`,
      stepValue: null,
      stepMax: null,
      stepPercent: null,
      updatedAt: now,
    };
  }

  if (type === 'progress') {
    const value = Number(data.value);
    const max = Number(data.max);
    if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) {
      return null;
    }
    const nodeId = data.node ? String(data.node) : prev.executingNodeId;
    return {
      connected: true,
      executingNodeId: nodeId,
      executingLabel:
        (nodeId ? nodeLabelMap[nodeId] : null) || prev.executingLabel || '采样渲染',
      stepValue: Math.max(0, Math.round(value)),
      stepMax: Math.max(1, Math.round(max)),
      stepPercent: Math.max(0, Math.min(100, Math.round((value / max) * 100))),
      updatedAt: now,
    };
  }

  if (type === 'progress_state' && data.nodes && typeof data.nodes === 'object') {
    const nodes = data.nodes as Record<string, Record<string, unknown>>;
    for (const [nodeId, info] of Object.entries(nodes)) {
      if (!info || info.state !== 'running') continue;
      const value = Number(info.value);
      const max = Number(info.max);
      if (Number.isFinite(value) && Number.isFinite(max) && max > 0) {
        return {
          connected: true,
          executingNodeId: nodeId,
          executingLabel: nodeLabelMap[nodeId] || `节点 #${nodeId}`,
          stepValue: Math.max(0, Math.round(value)),
          stepMax: Math.max(1, Math.round(max)),
          stepPercent: Math.max(0, Math.min(100, Math.round((value / max) * 100))),
          updatedAt: now,
        };
      }
      return {
        connected: true,
        executingNodeId: nodeId,
        executingLabel: nodeLabelMap[nodeId] || `节点 #${nodeId}`,
        updatedAt: now,
      };
    }
  }

  if (
    type === 'execution_success' ||
    type === 'execution_error' ||
    type === 'execution_interrupted'
  ) {
    return {
      connected: true,
      executingNodeId: null,
      executingLabel: null,
      stepValue: null,
      stepMax: null,
      stepPercent: null,
      updatedAt: now,
    };
  }

  return null;
}

type MonitorListener = (snap: ComfyHardwareSnapshot) => void;

interface MonitorHub {
  key: string;
  baseUrl: string;
  authToken: string;
  snapshot: ComfyHardwareSnapshot;
  listeners: Set<MonitorListener>;
  nodeLabelMap: Record<string, string>;
  queueRunningPromptIds: string[];
  queuePendingPromptIds: string[];
  activePromptId: string | null;
  promptExecState: Map<string, PromptExecState>;
  queuePollInFlight: boolean;
  consecutivePollFailures: number;
  ws: WebSocket | null;
  lastCrystoolsAt: number;
  lastEmitAt: number;
  emitTimer: ReturnType<typeof setTimeout> | null;
  fallbackTimer: ReturnType<typeof setInterval> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  shutdownTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
}

const PROMPT_BINDING_TTL_MS = 6 * 60 * 60 * 1000;

const globalForComfyMonitor = globalThis as typeof globalThis & {
  __vedioStudioComfyMonitorHubs?: Map<string, MonitorHub>;
  __vedioStudioComfyPromptRegistry?: Map<string, ComfyPromptBinding>;
};

function getHubMap(): Map<string, MonitorHub> {
  if (!globalForComfyMonitor.__vedioStudioComfyMonitorHubs) {
    globalForComfyMonitor.__vedioStudioComfyMonitorHubs = new Map();
  }
  return globalForComfyMonitor.__vedioStudioComfyMonitorHubs;
}

function getPromptRegistry(): Map<string, ComfyPromptBinding> {
  if (!globalForComfyMonitor.__vedioStudioComfyPromptRegistry) {
    globalForComfyMonitor.__vedioStudioComfyPromptRegistry = new Map();
  }
  return globalForComfyMonitor.__vedioStudioComfyPromptRegistry;
}

function normalizeBaseUrl(rawBaseUrl: string): string {
  return String(rawBaseUrl || '').trim().replace(/\/+$/, '');
}

function pruneStaleBindings(nowMs = Date.now()) {
  const reg = getPromptRegistry();
  for (const [pid, binding] of reg.entries()) {
    if (nowMs - binding.registeredAt > PROMPT_BINDING_TTL_MS) {
      reg.delete(pid);
    }
  }
}

function getBindingsForBase(baseUrl: string): ComfyPromptBinding[] {
  pruneStaleBindings();
  const clean = normalizeBaseUrl(baseUrl);
  const out: ComfyPromptBinding[] = [];
  for (const binding of getPromptRegistry().values()) {
    if (binding.baseUrl === clean) {
      out.push(binding);
    }
  }
  return out;
}

function hasBindingsForBase(baseUrl: string): boolean {
  const clean = normalizeBaseUrl(baseUrl);
  for (const binding of getPromptRegistry().values()) {
    if (binding.baseUrl === clean) return true;
  }
  return false;
}

function recomputeNodeProgress(hub: MonitorHub) {
  const result = buildComfyNodeProgressMap({
    bindings: getBindingsForBase(hub.baseUrl),
    queueRunningIds: hub.queueRunningPromptIds,
    queuePendingIds: hub.queuePendingPromptIds,
    activePromptId: hub.activePromptId,
    promptExecState: hub.promptExecState,
  });
  hub.snapshot = {
    ...hub.snapshot,
    activePromptId: result.activePromptId,
    activeNodeId: result.activeNodeId,
    activeNodeTitle: result.activeNodeTitle,
    nodeProgress: result.nodeProgress,
  };
}

function cloneSnapshot(snap: ComfyHardwareSnapshot): ComfyHardwareSnapshot {
  const nextProgress: Record<string, ComfyNodeProgress> = {};
  for (const [k, v] of Object.entries(snap.nodeProgress || {})) {
    nextProgress[k] = { ...v };
  }
  return {
    ...snap,
    nodeProgress: nextProgress,
  };
}

function broadcast(hub: MonitorHub, immediate = false) {
  const sendNow = () => {
    hub.lastEmitAt = Date.now();
    if (hub.emitTimer) {
      clearTimeout(hub.emitTimer);
      hub.emitTimer = null;
    }
    const copy = cloneSnapshot(hub.snapshot);
    for (const listener of hub.listeners) {
      try {
        listener(copy);
      } catch {
        // ignore broken listener
      }
    }
  };

  if (immediate || Date.now() - hub.lastEmitAt >= 900) {
    sendNow();
    return;
  }
  if (!hub.emitTimer) {
    const wait = Math.max(100, 900 - (Date.now() - hub.lastEmitAt));
    hub.emitTimer = setTimeout(sendNow, wait);
  }
}

function extractQueuePromptIds(queueData: unknown): {
  runningIds: string[];
  pendingIds: string[];
} {
  const q = queueData as {
    queue_running?: unknown[][];
    queue_pending?: unknown[][];
  } | null;
  const runningIds = Array.isArray(q?.queue_running)
    ? q.queue_running.map((row) => String(row?.[1] || '')).filter(Boolean)
    : [];
  const pendingIds = Array.isArray(q?.queue_pending)
    ? q.queue_pending.map((row) => String(row?.[1] || '')).filter(Boolean)
    : [];
  return { runningIds, pendingIds };
}

function applyQueueIdsToHub(
  hub: MonitorHub,
  runningIds: string[],
  pendingIds: string[]
): boolean {
  const prevSig = JSON.stringify({
    r: hub.queueRunningPromptIds,
    p: hub.queuePendingPromptIds,
    np: hub.snapshot.nodeProgress,
    q: hub.snapshot.queueRemaining,
  });

  hub.queueRunningPromptIds = runningIds;
  hub.queuePendingPromptIds = pendingIds;
  const queueRemaining = runningIds.length + pendingIds.length;
  const aliveIds = new Set([...runningIds, ...pendingIds]);

  for (const pid of hub.promptExecState.keys()) {
    if (!aliveIds.has(pid)) {
      hub.promptExecState.delete(pid);
    }
  }
  if (hub.activePromptId && !aliveIds.has(hub.activePromptId)) {
    hub.activePromptId = runningIds[0] || null;
  } else if (!hub.activePromptId && runningIds.length > 0) {
    hub.activePromptId = runningIds[0];
  }

  hub.snapshot = {
    ...hub.snapshot,
    queueRemaining,
    ...(queueRemaining === 0
      ? {
          executingNodeId: null,
          executingLabel: null,
          stepValue: null,
          stepMax: null,
          stepPercent: null,
        }
      : {}),
  };
  recomputeNodeProgress(hub);

  const nextSig = JSON.stringify({
    r: hub.queueRunningPromptIds,
    p: hub.queuePendingPromptIds,
    np: hub.snapshot.nodeProgress,
    q: hub.snapshot.queueRemaining,
  });
  return nextSig !== prevSig;
}

async function pollQueueOnly(hub: MonitorHub) {
  if (hub.disposed || hub.queuePollInFlight) return;
  hub.queuePollInFlight = true;
  const headers: Record<string, string> = hub.authToken
    ? { Authorization: `Bearer ${hub.authToken}` }
    : {};
  try {
    const queueRes = await fetch(`${hub.baseUrl}/queue`, {
      headers,
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    });
    if (!queueRes.ok) return;
    const q = await queueRes.json().catch(() => null);
    if (!q || hub.disposed) return;
    const { runningIds, pendingIds } = extractQueuePromptIds(q);
    const changed = applyQueueIdsToHub(hub, runningIds, pendingIds);
    if (changed) {
      hub.snapshot = {
        ...hub.snapshot,
        updatedAt: new Date().toISOString(),
      };
      broadcast(hub, true);
    }
  } catch {
    // ignore transient queue poll error
  } finally {
    hub.queuePollInFlight = false;
  }
}

export function registerComfyPromptTask(input: {
  baseUrl: string;
  authToken?: string | null;
  promptId: string;
  canvasId: string;
  nodeId: string;
  nodeTitle: string;
}): void {
  const promptId = String(input.promptId || '').trim();
  const canvasId = String(input.canvasId || '').trim();
  const nodeId = String(input.nodeId || '').trim();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  if (!promptId || !canvasId || !nodeId || !baseUrl) return;

  pruneStaleBindings();
  const reg = getPromptRegistry();
  for (const [existingPid, existing] of reg.entries()) {
    if (
      existingPid !== promptId &&
      existing.canvasId === canvasId &&
      existing.nodeId === nodeId
    ) {
      reg.delete(existingPid);
    }
  }

  reg.set(promptId, {
    promptId,
    canvasId,
    nodeId,
    nodeTitle: String(input.nodeTitle || '').trim() || '视频节点',
    baseUrl,
    registeredAt: Date.now(),
  });

  for (const hub of getHubMap().values()) {
    if (!hub.disposed && hub.baseUrl === baseUrl) {
      recomputeNodeProgress(hub);
      broadcast(hub, true);
      void pollQueueOnly(hub);
    }
  }
}

export function unregisterComfyPromptTask(promptId: string): void {
  const pid = String(promptId || '').trim();
  if (!pid) return;
  getPromptRegistry().delete(pid);
  for (const hub of getHubMap().values()) {
    if (hub.disposed) continue;
    hub.promptExecState.delete(pid);
    if (hub.activePromptId === pid) {
      hub.activePromptId = hub.queueRunningPromptIds.find((id) => id !== pid) || null;
    }
    recomputeNodeProgress(hub);
    broadcast(hub, true);
    void pollQueueOnly(hub);
  }
}

export function hydrateComfyPromptTasks(
  tasks: Array<{
    promptId: string;
    canvasId: string;
    nodeId: string;
    nodeTitle: string;
    baseUrl: string;
  }>
): void {
  if (!Array.isArray(tasks) || tasks.length === 0) return;
  pruneStaleBindings();
  const reg = getPromptRegistry();
  const touchedBases = new Set<string>();
  const now = Date.now();
  for (const t of tasks) {
    const promptId = String(t.promptId || '').trim();
    const canvasId = String(t.canvasId || '').trim();
    const nodeId = String(t.nodeId || '').trim();
    const baseUrl = normalizeBaseUrl(t.baseUrl);
    if (!promptId || !canvasId || !nodeId || !baseUrl) continue;
    if (!reg.has(promptId)) {
      reg.set(promptId, {
        promptId,
        canvasId,
        nodeId,
        nodeTitle: String(t.nodeTitle || '').trim() || '视频节点',
        baseUrl,
        registeredAt: now - 10_000, // don't show optimistic state before /queue confirms
      });
      touchedBases.add(baseUrl);
    }
  }
  if (touchedBases.size === 0) return;
  for (const hub of getHubMap().values()) {
    if (!hub.disposed && touchedBases.has(hub.baseUrl)) {
      recomputeNodeProgress(hub);
      broadcast(hub, true);
      void pollQueueOnly(hub);
    }
  }
}

async function refreshWorkflowLabels(hub: MonitorHub) {
  try {
    const [i2v, t2v] = await Promise.all([
      readComfyWorkflow('i2v'),
      readComfyWorkflow('t2v'),
    ]);
    hub.nodeLabelMap = buildNodeLabelMapFromWorkflows([i2v, t2v]);
  } catch {
    // ignore
  }
}

async function pollSystemStats(hub: MonitorHub, onlyIfNoCrystools: boolean) {
  if (hub.disposed) return;
  if (onlyIfNoCrystools && Date.now() - hub.lastCrystoolsAt < 12_000) {
    return;
  }
  const headers: Record<string, string> = hub.authToken
    ? { Authorization: `Bearer ${hub.authToken}` }
    : {};
  try {
    const [statsRes, queueRes] = await Promise.all([
      fetch(`${hub.baseUrl}/system_stats`, {
        headers,
        signal: AbortSignal.timeout(10_000),
        cache: 'no-store',
      }),
      fetch(`${hub.baseUrl}/queue`, {
        headers,
        signal: AbortSignal.timeout(10_000),
        cache: 'no-store',
      }).catch(() => null),
    ]);
    if (!statsRes.ok) {
      throw new Error(`HTTP ${statsRes.status}`);
    }
    const stats = (await statsRes.json()) as {
      system?: {
        comfyui_version?: string;
        ram_total?: number;
        ram_free?: number;
      };
      devices?: Array<{
        name?: string;
        vram_total?: number;
        vram_free?: number;
      }>;
    };
    const dev = stats.devices?.[0];
    const ramTotalGb = toGb(stats.system?.ram_total);
    const ramFreeGb = toGb(stats.system?.ram_free);
    const ramUsedGb =
      ramTotalGb !== null && ramFreeGb !== null
        ? Math.max(0, Math.round((ramTotalGb - ramFreeGb) * 10) / 10)
        : hub.snapshot.ramUsedGb;
    const vramTotalGb = toGb(dev?.vram_total);
    const vramFreeGb = toGb(dev?.vram_free);
    const vramUsedGb =
      vramTotalGb !== null && vramFreeGb !== null
        ? Math.max(0, Math.round((vramTotalGb - vramFreeGb) * 10) / 10)
        : hub.snapshot.vramUsedGb;

    if (queueRes?.ok) {
      const q = await queueRes.json().catch(() => null);
      if (q) {
        const { runningIds, pendingIds } = extractQueuePromptIds(q);
        applyQueueIdsToHub(hub, runningIds, pendingIds);
      }
    } else {
      recomputeNodeProgress(hub);
    }

    const useFallback = Date.now() - hub.lastCrystoolsAt >= 12_000;
    hub.consecutivePollFailures = 0;
    hub.snapshot = {
      ...hub.snapshot,
      connected: true,
      source: useFallback ? 'system_stats' : 'crystools',
      gpuName: typeof dev?.name === 'string' ? dev.name : hub.snapshot.gpuName,
      comfyuiVersion:
        typeof stats.system?.comfyui_version === 'string'
          ? stats.system.comfyui_version
          : hub.snapshot.comfyuiVersion,
      ...(useFallback
        ? {
            ramTotalGb,
            ramUsedGb,
            ramPercent:
              ramTotalGb && ramUsedGb !== null && ramTotalGb > 0
                ? toPct((ramUsedGb / ramTotalGb) * 100)
                : null,
            vramTotalGb,
            vramUsedGb,
            vramPercent:
              vramTotalGb && vramUsedGb !== null && vramTotalGb > 0
                ? toPct((vramUsedGb / vramTotalGb) * 100)
                : null,
          }
        : {}),
      error: null,
      updatedAt: new Date().toISOString(),
    };
    broadcast(hub, true);
  } catch (err) {
    if (hub.disposed) return;
    hub.consecutivePollFailures += 1;
    if (
      Date.now() - hub.lastCrystoolsAt >= 12_000 &&
      hub.consecutivePollFailures >= 2
    ) {
      hub.snapshot = {
        ...hub.snapshot,
        connected: false,
        source: 'offline',
        executingNodeId: null,
        executingLabel: null,
        stepValue: null,
        stepMax: null,
        stepPercent: null,
        error: err instanceof Error ? err.message : '连接已断开',
        updatedAt: new Date().toISOString(),
      };
      broadcast(hub, true);
    }
  }
}

function connectWs(hub: MonitorHub) {
  if (hub.disposed || hub.ws) return;
  if (typeof globalThis.WebSocket !== 'function') return;

  let wsUrl: string;
  try {
    const parsed = new URL(hub.baseUrl);
    parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/ws`;
    parsed.searchParams.set('clientId', COMFY_STUDIO_CLIENT_ID);
    if (hub.authToken) {
      parsed.searchParams.set('token', hub.authToken);
    }
    wsUrl = parsed.toString();
  } catch {
    return;
  }

  let ws: WebSocket;
  try {
    ws = new globalThis.WebSocket(wsUrl);
  } catch {
    scheduleReconnect(hub);
    return;
  }

  hub.ws = ws;

  ws.onopen = () => {
    if (hub.disposed) {
      ws.close();
      return;
    }
    void refreshWorkflowLabels(hub);
    void pollSystemStats(hub, false);
  };

  ws.onmessage = (event) => {
    if (hub.disposed || typeof event.data !== 'string') return;
    try {
      const msg = JSON.parse(event.data) as {
        type?: string;
        data?: Record<string, unknown>;
      };
      const type = String(msg?.type || '');
      const data = (msg?.data || {}) as Record<string, unknown>;
      const now = new Date().toISOString();

      if (type === 'crystools.monitor') {
        hub.lastCrystoolsAt = Date.now();
      }

      const prevQueueRemaining = hub.snapshot.queueRemaining;
      const patch = parseComfyWsMessage(msg, hub.snapshot, hub.nodeLabelMap);
      if (!patch) return;
      hub.snapshot = { ...hub.snapshot, ...patch };

      const eventPromptId =
        typeof data.prompt_id === 'string' && data.prompt_id.trim()
          ? data.prompt_id.trim()
          : '';
      const targetPromptId =
        eventPromptId || hub.activePromptId || hub.queueRunningPromptIds[0] || '';

      if (type === 'status') {
        if (hub.snapshot.queueRemaining === 0) {
          hub.queueRunningPromptIds = [];
          hub.queuePendingPromptIds = [];
          hub.activePromptId = null;
          hub.promptExecState.clear();
        } else if (hub.snapshot.queueRemaining !== prevQueueRemaining) {
          void pollQueueOnly(hub);
        }
      } else if (type === 'execution_start' && targetPromptId) {
        hub.activePromptId = targetPromptId;
        hub.promptExecState.set(targetPromptId, {
          executingNodeId: null,
          executingLabel: '准备渲染',
          stepValue: null,
          stepMax: null,
          stepPercent: null,
          updatedAt: now,
        });
        void pollQueueOnly(hub);
      } else if (type === 'executing' && targetPromptId) {
        const rawNode = data.node;
        if (rawNode === null || rawNode === undefined || rawNode === '') {
          hub.promptExecState.delete(targetPromptId);
          if (hub.activePromptId === targetPromptId) {
            hub.activePromptId =
              hub.queueRunningPromptIds.find((id) => id !== targetPromptId) || null;
          }
          void pollQueueOnly(hub);
        } else {
          hub.activePromptId = targetPromptId;
          hub.promptExecState.set(targetPromptId, {
            executingNodeId: patch.executingNodeId ?? String(rawNode),
            executingLabel: patch.executingLabel ?? '执行中',
            stepValue: null,
            stepMax: null,
            stepPercent: null,
            updatedAt: now,
          });
        }
      } else if ((type === 'progress' || type === 'progress_state') && targetPromptId) {
        hub.activePromptId = targetPromptId;
        const prevExec = hub.promptExecState.get(targetPromptId);
        hub.promptExecState.set(targetPromptId, {
          executingNodeId: patch.executingNodeId ?? prevExec?.executingNodeId ?? null,
          executingLabel: patch.executingLabel ?? prevExec?.executingLabel ?? '采样渲染',
          stepValue: patch.stepValue ?? prevExec?.stepValue ?? null,
          stepMax: patch.stepMax ?? prevExec?.stepMax ?? null,
          stepPercent: patch.stepPercent ?? prevExec?.stepPercent ?? null,
          updatedAt: now,
        });
      } else if (
        (type === 'execution_success' ||
          type === 'execution_error' ||
          type === 'execution_interrupted') &&
        targetPromptId
      ) {
        hub.promptExecState.delete(targetPromptId);
        if (hub.activePromptId === targetPromptId) {
          hub.activePromptId =
            hub.queueRunningPromptIds.find((id) => id !== targetPromptId) || null;
        }
        void pollQueueOnly(hub);
      }

      if (type !== 'crystools.monitor') {
        recomputeNodeProgress(hub);
      }
      const immediate = type !== 'crystools.monitor';
      broadcast(hub, immediate);
    } catch {
      // ignore non-JSON frames
    }
  };

  ws.onerror = () => {
    // onclose will handle cleanup and reconnect
  };

  ws.onclose = () => {
    if (hub.ws === ws) hub.ws = null;
    if (hub.disposed) return;
    if (Date.now() - hub.lastCrystoolsAt >= 12_000) {
      hub.snapshot = {
        ...hub.snapshot,
        connected: false,
        source: 'offline',
        executingNodeId: null,
        executingLabel: null,
        stepValue: null,
        stepMax: null,
        stepPercent: null,
        error: 'ComfyUI 连接已断开，正在重连…',
        updatedAt: new Date().toISOString(),
      };
      broadcast(hub, true);
    }
    scheduleReconnect(hub);
  };
}

function scheduleReconnect(hub: MonitorHub) {
  if (hub.disposed || hub.reconnectTimer || hub.listeners.size === 0) return;
  hub.reconnectTimer = setTimeout(() => {
    hub.reconnectTimer = null;
    if (!hub.disposed && hub.listeners.size > 0) {
      connectWs(hub);
    }
  }, 3_000);
}

function disposeHub(hub: MonitorHub) {
  hub.disposed = true;
  if (hub.emitTimer) clearTimeout(hub.emitTimer);
  if (hub.fallbackTimer) clearInterval(hub.fallbackTimer);
  if (hub.reconnectTimer) clearTimeout(hub.reconnectTimer);
  if (hub.shutdownTimer) clearTimeout(hub.shutdownTimer);
  if (hub.ws) {
    try {
      hub.ws.close();
    } catch {
      // ignore
    }
    hub.ws = null;
  }
  getHubMap().delete(hub.key);
}

export function subscribeComfyMonitor(
  rawBaseUrl: string,
  authToken: string | undefined,
  onSnapshot: MonitorListener
): () => void {
  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const token = String(authToken || '').trim();
  if (!baseUrl) {
    onSnapshot({
      ...createInitialComfySnapshot(''),
      error: '尚未配置 ComfyUI 隧道地址',
    });
    return () => {};
  }

  const key = `${baseUrl}|${token}`;
  const hubs = getHubMap();
  let hub = hubs.get(key);
  if (!hub || hub.disposed) {
    hub = {
      key,
      baseUrl,
      authToken: token,
      snapshot: createInitialComfySnapshot(baseUrl),
      listeners: new Set(),
      nodeLabelMap: {},
      queueRunningPromptIds: [],
      queuePendingPromptIds: [],
      activePromptId: null,
      promptExecState: new Map(),
      queuePollInFlight: false,
      consecutivePollFailures: 0,
      ws: null,
      lastCrystoolsAt: 0,
      lastEmitAt: 0,
      emitTimer: null,
      fallbackTimer: null,
      reconnectTimer: null,
      shutdownTimer: null,
      disposed: false,
    };
    hubs.set(key, hub);
    void refreshWorkflowLabels(hub);
    void pollSystemStats(hub, false);
    connectWs(hub);
    const activeHub = hub;
    hub.fallbackTimer = setInterval(() => {
      void pollSystemStats(activeHub, true);
      if (activeHub.snapshot.queueRemaining > 0 || hasBindingsForBase(activeHub.baseUrl)) {
        void pollQueueOnly(activeHub);
      }
    }, 4_000);
  } else if (hub.shutdownTimer) {
    clearTimeout(hub.shutdownTimer);
    hub.shutdownTimer = null;
  }

  recomputeNodeProgress(hub);
  hub.listeners.add(onSnapshot);
  onSnapshot(cloneSnapshot(hub.snapshot));

  const capturedHub = hub;
  return () => {
    capturedHub.listeners.delete(onSnapshot);
    if (capturedHub.listeners.size === 0 && !capturedHub.shutdownTimer) {
      capturedHub.shutdownTimer = setTimeout(() => {
        if (capturedHub.listeners.size === 0) {
          disposeHub(capturedHub);
        }
      }, 2_000);
    }
  };
}
