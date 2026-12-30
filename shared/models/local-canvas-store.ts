import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  LOCAL_OUTPUT_ROOT,
  sanitizeOutputFolderName,
} from '@/lib/storage/local';
import {
  applyCanvasNodePatch,
  createEmptyCanvasGraph,
  normalizeCanvasGraph,
  summarizeCanvasGraph,
  type CanvasDocumentRecord,
  type CanvasDocumentSummary,
  type CanvasNodePatch,
  type CanvasNodeRunRecord,
  type CanvasRunStatus,
  type SerializedCanvasGraph,
} from '@/shared/lib/canvas/types';

type LocalCanvasDatabase = {
  version: 1;
  canvases: CanvasDocumentRecord[];
  runs: CanvasNodeRunRecord[];
};

const DATA_DIR = path.join(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'open-canvas-db.json');

const globalForDb = globalThis as typeof globalThis & {
  __vedioStudioDbQueue?: Promise<unknown>;
};

function getDbQueue(): Promise<unknown> {
  if (!globalForDb.__vedioStudioDbQueue) {
    globalForDb.__vedioStudioDbQueue = Promise.resolve();
  }
  return globalForDb.__vedioStudioDbQueue;
}

function withDbLock<T>(task: () => Promise<T>): Promise<T> {
  const prev = getDbQueue();
  const next = prev.then(task, task);
  globalForDb.__vedioStudioDbQueue = next.catch(() => undefined);
  return next;
}

function nowIso() {
  return new Date().toISOString();
}

function createCanvasTitle() {
  return '未命名画布';
}

function createCanvasDocument({
  title = createCanvasTitle(),
  graph = createEmptyCanvasGraph(),
  flowProjectId = null,
  flowProjectTitle = null,
  outputFolder = null,
}: {
  title?: string;
  graph?: SerializedCanvasGraph;
  flowProjectId?: string | null;
  flowProjectTitle?: string | null;
  outputFolder?: string | null;
} = {}): CanvasDocumentRecord {
  const now = nowIso();
  const id = randomUUID();
  const normalizedGraph = normalizeCanvasGraph(graph);
  const resolvedFolder =
    outputFolder && outputFolder.trim()
      ? outputFolder.trim()
      : sanitizeOutputFolderName(title, id);

  return {
    id,
    title,
    status: 'active',
    revision: 1,
    preview: summarizeCanvasGraph(normalizedGraph),
    flowProjectId: flowProjectId || null,
    flowProjectTitle: flowProjectTitle || null,
    outputFolder: resolvedFolder,
    lastOpenedAt: now,
    createdAt: now,
    updatedAt: now,
    graph: normalizedGraph,
  };
}

function createEmptyDb(): LocalCanvasDatabase {
  return {
    version: 1,
    canvases: [],
    runs: [],
  };
}

function normalizeDb(
  parsed: Partial<LocalCanvasDatabase> | null | undefined
): LocalCanvasDatabase {
  const canvases = Array.isArray(parsed?.canvases)
    ? parsed.canvases.map((canvas) => {
        const graph = normalizeCanvasGraph(canvas.graph);
        return {
          ...canvas,
          flowProjectId:
            typeof canvas.flowProjectId === 'string' && canvas.flowProjectId.trim()
              ? canvas.flowProjectId.trim()
              : null,
          flowProjectTitle:
            typeof canvas.flowProjectTitle === 'string' &&
            canvas.flowProjectTitle.trim()
              ? canvas.flowProjectTitle.trim()
              : null,
          outputFolder:
            typeof canvas.outputFolder === 'string' &&
            canvas.outputFolder.trim()
              ? canvas.outputFolder.trim()
              : sanitizeOutputFolderName(canvas.title || '未命名画布', canvas.id),
          graph,
          preview: summarizeCanvasGraph(graph),
        };
      })
    : [];

  return {
    version: 1,
    canvases,
    runs: Array.isArray(parsed?.runs) ? parsed.runs : [],
  };
}

async function ensureDbFile() {
  try {
    await mkdir(DATA_DIR, { recursive: true });
    await readFile(DB_FILE, 'utf8');
  } catch {
    await writeDbUnsafe(createEmptyDb());
  }
}

async function readDbUnsafe(): Promise<LocalCanvasDatabase> {
  try {
    await ensureDbFile();
    const raw = await readFile(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LocalCanvasDatabase>;
    return normalizeDb(parsed);
  } catch {
    return createEmptyDb();
  }
}

async function writeDbUnsafe(db: LocalCanvasDatabase) {
  await mkdir(DATA_DIR, { recursive: true });
  const tempFile = `${DB_FILE}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`;
  await writeFile(tempFile, JSON.stringify(db, null, 2), 'utf8');
  await rename(tempFile, DB_FILE);
}

async function readDb(): Promise<LocalCanvasDatabase> {
  return readDbUnsafe();
}

async function updateDb<T>(updater: (db: LocalCanvasDatabase) => T | Promise<T>) {
  return withDbLock(async () => {
    const db = await readDbUnsafe();
    const result = await updater(db);
    await writeDbUnsafe(db);
    return result;
  });
}

function sortCanvases(canvases: CanvasDocumentSummary[]) {
  return [...canvases].sort((a, b) => {
    const left = new Date(b.updatedAt || b.createdAt || 0).getTime();
    const right = new Date(a.updatedAt || a.createdAt || 0).getTime();
    return left - right;
  });
}

export async function ensureLocalCanvasDocument() {
  return updateDb((db) => {
    if (db.canvases.length > 0) {
      return sortCanvases(db.canvases)[0] as CanvasDocumentRecord;
    }

    const canvas = createCanvasDocument();
    db.canvases.push(canvas);
    return canvas;
  });
}

export async function listLocalCanvasDocuments() {
  const db = await readDb();
  return sortCanvases(db.canvases);
}

export async function createLocalCanvasDocument(
  title?: string,
  options?: {
    graph?: SerializedCanvasGraph;
    flowProjectId?: string | null;
    flowProjectTitle?: string | null;
    outputFolder?: string | null;
  }
) {
  return updateDb((db) => {
    const canvas = createCanvasDocument({
      title: title?.trim() || createCanvasTitle(),
      graph: options?.graph,
      flowProjectId: options?.flowProjectId,
      flowProjectTitle: options?.flowProjectTitle,
      outputFolder: options?.outputFolder,
    });
    db.canvases.unshift(canvas);
    return canvas;
  });
}

export async function findLocalCanvasDocumentById(id: string) {
  const db = await readDb();
  return db.canvases.find((item) => item.id === id) || null;
}

export async function touchLocalCanvasDocumentOpenedAt(id: string) {
  return updateDb((db) => {
    const canvas = db.canvases.find((item) => item.id === id) || null;
    if (!canvas) {
      return null;
    }

    canvas.lastOpenedAt = nowIso();
    return canvas;
  });
}

function hasAnyFileInDir(dir: string, depth = 0): boolean {
  if (depth > 2 || !existsSync(dir)) return false;
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isFile()) return true;
      if (entry.isDirectory() && hasAnyFileInDir(path.join(dir, entry.name), depth + 1)) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

function maybeRefreshPlaceholderOutputFolder(
  canvas: CanvasDocumentRecord,
  nextTitle: string
) {
  const cleanTitle = nextTitle.trim();
  if (!cleanTitle || cleanTitle === '未命名画布' || cleanTitle === '未命名作品') {
    return;
  }
  const currentFolder = (canvas.outputFolder || '').trim();
  const isPlaceholder =
    !currentFolder ||
    currentFolder.startsWith('未命名画布-') ||
    currentFolder.startsWith('未命名作品-');
  if (!isPlaceholder) return;

  if (currentFolder) {
    const encoded = encodeURIComponent(currentFolder);
    const graphStr = JSON.stringify(canvas.graph || {});
    if (graphStr.includes(currentFolder) || graphStr.includes(encoded)) {
      return;
    }
    const oldAbsDir = path.join(LOCAL_OUTPUT_ROOT, currentFolder);
    if (hasAnyFileInDir(oldAbsDir)) {
      return;
    }
  }
  canvas.outputFolder = sanitizeOutputFolderName(cleanTitle, canvas.id);
}

export async function renameLocalCanvasDocument(id: string, title: string) {
  return updateDb((db) => {
    const canvas = db.canvases.find((item) => item.id === id) || null;
    if (!canvas) {
      return null;
    }

    canvas.title = title.trim();
    maybeRefreshPlaceholderOutputFolder(canvas, canvas.title);
    canvas.updatedAt = nowIso();
    return canvas;
  });
}

export async function updateLocalCanvasDocumentMeta(
  id: string,
  meta: {
    title?: string;
    flowProjectId?: string | null;
    flowProjectTitle?: string | null;
    outputFolder?: string | null;
  }
) {
  return updateDb((db) => {
    const canvas = db.canvases.find((item) => item.id === id) || null;
    if (!canvas) {
      return null;
    }

    if (meta.title !== undefined && meta.title.trim()) {
      canvas.title = meta.title.trim();
      if (meta.outputFolder === undefined) {
        maybeRefreshPlaceholderOutputFolder(canvas, canvas.title);
      }
    }
    if (meta.flowProjectId !== undefined) {
      canvas.flowProjectId = meta.flowProjectId?.trim() || null;
    }
    if (meta.flowProjectTitle !== undefined) {
      canvas.flowProjectTitle = meta.flowProjectTitle?.trim() || null;
    }
    if (meta.outputFolder !== undefined && meta.outputFolder?.trim()) {
      canvas.outputFolder = meta.outputFolder.trim();
    }
    canvas.updatedAt = nowIso();
    return canvas;
  });
}

export async function deleteLocalCanvasDocument(id: string) {
  return updateDb((db) => {
    const nextCanvases = db.canvases.filter((item) => item.id !== id);
    const deleted = nextCanvases.length !== db.canvases.length;
    if (!deleted) {
      return false;
    }

    db.canvases = nextCanvases;
    db.runs = db.runs.filter((item) => item.canvasId !== id);
    if (db.canvases.length === 0) {
      db.canvases.push(createCanvasDocument());
    }
    return true;
  });
}

export async function updateLocalCanvasDocumentGraph({
  id,
  revision,
  graph,
}: {
  id: string;
  revision: number;
  graph: SerializedCanvasGraph;
}) {
  return updateDb((db) => {
    const canvas = db.canvases.find((item) => item.id === id) || null;
    if (!canvas) {
      return null;
    }

    if (canvas.revision !== revision) {
      return {
        ok: false as const,
        canvas,
      };
    }

    const nextUpdatedAt = nowIso();
    canvas.graph = graph;
    canvas.preview = summarizeCanvasGraph(graph);
    canvas.revision += 1;
    canvas.updatedAt = nextUpdatedAt;

    return {
      ok: true as const,
      canvas,
    };
  });
}

export async function applyLocalCanvasNodePatch({
  canvasId,
  patch,
}: {
  canvasId: string;
  patch: CanvasNodePatch;
}) {
  return updateDb((db) => {
    const canvas = db.canvases.find((item) => item.id === canvasId) || null;
    if (!canvas) {
      return null;
    }

    const nextGraph = applyCanvasNodePatch(canvas.graph, patch);
    if (!nextGraph) {
      return null;
    }

    canvas.graph = nextGraph;
    canvas.preview = summarizeCanvasGraph(nextGraph);
    canvas.revision += 1;
    canvas.updatedAt = nowIso();

    return canvas;
  });
}

export async function createLocalCanvasRun(
  run: Omit<CanvasNodeRunRecord, 'id' | 'createdAt' | 'updatedAt'>
) {
  return updateDb((db) => {
    const now = nowIso();
    const nextRun: CanvasNodeRunRecord = {
      ...run,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    db.runs.unshift(nextRun);
    return nextRun;
  });
}

export async function findLocalCanvasRun({
  canvasId,
  runId,
}: {
  canvasId: string;
  runId: string;
}) {
  const db = await readDb();
  return (
    db.runs.find((item) => item.canvasId === canvasId && item.id === runId) ||
    null
  );
}

export async function updateLocalCanvasRun({
  canvasId,
  runId,
  status,
  aiTaskId,
  responsePayload,
  outputAsset,
  errorCode,
  errorMessage,
  finishedAt,
  costCredits,
}: {
  canvasId: string;
  runId: string;
  status?: CanvasRunStatus;
  aiTaskId?: string | null;
  responsePayload?: Record<string, unknown> | null;
  outputAsset?: CanvasNodeRunRecord['outputAsset'];
  errorCode?: string | null;
  errorMessage?: string | null;
  finishedAt?: string | null;
  costCredits?: number;
}) {
  return updateDb((db) => {
    const run =
      db.runs.find((item) => item.canvasId === canvasId && item.id === runId) ||
      null;
    if (!run) {
      return null;
    }

    if (status) {
      run.status = status;
    }
    if (aiTaskId !== undefined) {
      run.aiTaskId = aiTaskId;
    }
    if (responsePayload !== undefined) {
      run.responsePayload = responsePayload;
    }
    if (outputAsset !== undefined) {
      run.outputAsset = outputAsset;
    }
    if (errorCode !== undefined) {
      run.errorCode = errorCode;
    }
    if (errorMessage !== undefined) {
      run.errorMessage = errorMessage;
    }
    if (finishedAt !== undefined) {
      run.finishedAt = finishedAt;
    }
    if (costCredits !== undefined) {
      run.costCredits = costCredits;
    }
    run.updatedAt = nowIso();
    return run;
  });
}

export async function listActiveComfyRunsForCanvas(canvasId: string): Promise<
  Array<{
    promptId: string;
    canvasId: string;
    nodeId: string;
    nodeTitle: string;
    baseUrl: string;
  }>
> {
  const db = await readDb();
  const canvas = db.canvases.find((c) => c.id === canvasId) || null;
  const titleMap = new Map<string, string>();
  if (canvas?.graph?.nodes) {
    for (const node of canvas.graph.nodes) {
      const title =
        node.data && typeof node.data.title === 'string' && node.data.title.trim()
          ? node.data.title.trim()
          : '视频节点';
      titleMap.set(node.id, title);
    }
  }

  const out: Array<{
    promptId: string;
    canvasId: string;
    nodeId: string;
    nodeTitle: string;
    baseUrl: string;
  }> = [];
  for (const r of db.runs) {
    if (
      r.canvasId === canvasId &&
      r.provider === 'comfyui' &&
      (r.status === 'running' || r.status === 'pending') &&
      typeof r.aiTaskId === 'string' &&
      r.aiTaskId.startsWith('comfyui:')
    ) {
      const promptId = r.aiTaskId.slice('comfyui:'.length).trim();
      if (!promptId) continue;
      const baseUrl =
        typeof r.responsePayload?.comfyuiBaseUrl === 'string'
          ? r.responsePayload.comfyuiBaseUrl.trim()
          : '';
      out.push({
        promptId,
        canvasId,
        nodeId: r.nodeId,
        nodeTitle: titleMap.get(r.nodeId) || '视频节点',
        baseUrl,
      });
    }
  }
  return out;
}
