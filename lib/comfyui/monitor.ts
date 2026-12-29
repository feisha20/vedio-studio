import { randomUUID } from 'node:crypto';

import {
  readComfyWorkflow,
  type ComfyApiWorkflow,
} from '@/lib/comfyui/workflow-store';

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
    updatedAt: new Date().toISOString(),
    error: null,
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
  ws: WebSocket | null;
  lastCrystoolsAt: number;
  lastEmitAt: number;
  emitTimer: ReturnType<typeof setTimeout> | null;
  fallbackTimer: ReturnType<typeof setInterval> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  shutdownTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
}

const globalForComfyMonitor = globalThis as typeof globalThis & {
  __vedioStudioComfyMonitorHubs?: Map<string, MonitorHub>;
};

function getHubMap(): Map<string, MonitorHub> {
  if (!globalForComfyMonitor.__vedioStudioComfyMonitorHubs) {
    globalForComfyMonitor.__vedioStudioComfyMonitorHubs = new Map();
  }
  return globalForComfyMonitor.__vedioStudioComfyMonitorHubs;
}

function broadcast(hub: MonitorHub, immediate = false) {
  const sendNow = () => {
    hub.lastEmitAt = Date.now();
    if (hub.emitTimer) {
      clearTimeout(hub.emitTimer);
      hub.emitTimer = null;
    }
    const copy = { ...hub.snapshot };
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
  if (onlyIfNoCrystools && Date.now() - hub.lastCrystoolsAt < 5_000) {
    return;
  }
  const headers: Record<string, string> = hub.authToken
    ? { Authorization: `Bearer ${hub.authToken}` }
    : {};
  try {
    const [statsRes, queueRes] = await Promise.all([
      fetch(`${hub.baseUrl}/system_stats`, {
        headers,
        signal: AbortSignal.timeout(4_000),
        cache: 'no-store',
      }),
      fetch(`${hub.baseUrl}/queue`, {
        headers,
        signal: AbortSignal.timeout(4_000),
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

    let queueRemaining = hub.snapshot.queueRemaining;
    if (queueRes?.ok) {
      const q = (await queueRes.json().catch(() => null)) as {
        queue_running?: unknown[];
        queue_pending?: unknown[];
      } | null;
      const runLen = Array.isArray(q?.queue_running) ? q.queue_running.length : 0;
      const pendLen = Array.isArray(q?.queue_pending) ? q.queue_pending.length : 0;
      queueRemaining = runLen + pendLen;
    }

    const useFallback = Date.now() - hub.lastCrystoolsAt >= 5_000;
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
      queueRemaining,
      error: null,
      updatedAt: new Date().toISOString(),
    };
    broadcast(hub, true);
  } catch (err) {
    if (hub.disposed) return;
    if (Date.now() - hub.lastCrystoolsAt >= 5_000) {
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
    parsed.searchParams.set('clientId', `vs-mon-${randomUUID().slice(0, 8)}`);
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
      if (msg.type === 'crystools.monitor') {
        hub.lastCrystoolsAt = Date.now();
      }
      const patch = parseComfyWsMessage(msg, hub.snapshot, hub.nodeLabelMap);
      if (!patch) return;
      hub.snapshot = { ...hub.snapshot, ...patch };
      const immediate = msg.type !== 'crystools.monitor';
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
    if (Date.now() - hub.lastCrystoolsAt >= 5_000) {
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
  const baseUrl = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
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
    }, 4_000);
  } else if (hub.shutdownTimer) {
    clearTimeout(hub.shutdownTimer);
    hub.shutdownTimer = null;
  }

  hub.listeners.add(onSnapshot);
  onSnapshot({ ...hub.snapshot });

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
