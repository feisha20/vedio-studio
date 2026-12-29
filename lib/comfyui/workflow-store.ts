import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface ComfyApiNode {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: {
    title?: string;
    [key: string]: unknown;
  };
}

export type ComfyApiWorkflow = Record<string, ComfyApiNode>;

export type ComfyWorkflowKind = 'i2v' | 't2v';

export interface ComfyWorkflowSummary {
  nodeCount: number;
  promptNodeIds: string[];
  negativePromptNodeIds: string[];
  loadImageNodeIds: string[];
  resolutionNodeIds: string[];
  saveVideoNodeIds: string[];
  hasPlaceholders: boolean;
}

export interface ComfyWorkflowInfo {
  kind: ComfyWorkflowKind;
  exists: boolean;
  updatedAt: string | null;
  sizeBytes: number;
  summary: ComfyWorkflowSummary | null;
}

export const COMFY_WORKFLOW_DIR = path.join(process.cwd(), 'data', 'comfyui');

function getWorkflowFilePath(kind: ComfyWorkflowKind): string {
  return path.join(COMFY_WORKFLOW_DIR, `workflow-${kind}.json`);
}

const TEXT_INPUT_KEYS = ['text', 'prompt', 'positive_prompt', 'string', 'value'];
const PLACEHOLDER_REGEX = /\{\{(PROMPT|NEGATIVE_PROMPT|IMAGE|FIRST_FRAME|LAST_FRAME|ASPECT_RATIO|DURATION|SEED)\}\}/;

export function isUiFormatWorkflow(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return Array.isArray(obj.nodes) && ('links' in obj || 'last_node_id' in obj);
}

export function validateComfyApiWorkflow(raw: unknown): ComfyApiWorkflow {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error('工作流 JSON 不能为空。');
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('工作流文件不是合法的 JSON 格式，请检查后重试。');
    }
  }

  if (isUiFormatWorkflow(parsed)) {
    throw new Error(
      '检测到这是 ComfyUI 界面编辑格式（含 nodes/links），请在 ComfyUI 设置中开启 Dev Mode 后点击「Save (API Format)」导出 API JSON 再上传。'
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ComfyUI API 工作流必须是节点 ID 映射对象。');
  }

  const record = parsed as Record<string, unknown>;
  const out: ComfyApiWorkflow = {};
  for (const [id, node] of Object.entries(record)) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      continue;
    }
    const n = node as Record<string, unknown>;
    if (typeof n.class_type !== 'string' || !n.class_type.trim()) {
      continue;
    }
    if (!n.inputs || typeof n.inputs !== 'object' || Array.isArray(n.inputs)) {
      continue;
    }
    out[id] = JSON.parse(JSON.stringify(n)) as ComfyApiNode;
  }

  if (Object.keys(out).length === 0) {
    throw new Error(
      '未在 JSON 中找到有效的 ComfyUI API 节点（需包含 class_type 和 inputs 字段）。'
    );
  }

  return out;
}

function getStringInputKey(node: ComfyApiNode): string | null {
  for (const key of TEXT_INPUT_KEYS) {
    if (typeof node.inputs[key] === 'string') return key;
  }
  return null;
}

function collectNegativeRefIds(workflow: ComfyApiWorkflow): Set<string> {
  const negIds = new Set<string>();
  for (const node of Object.values(workflow)) {
    for (const [k, v] of Object.entries(node.inputs)) {
      if (
        /negative/i.test(k) &&
        Array.isArray(v) &&
        v.length >= 1 &&
        (typeof v[0] === 'string' || typeof v[0] === 'number')
      ) {
        negIds.add(String(v[0]));
      }
    }
  }
  return negIds;
}

export function isNegativePromptNode(
  nodeId: string,
  node: ComfyApiNode,
  negativeRefIds: Set<string>
): boolean {
  if (negativeRefIds.has(nodeId)) return true;
  const title = String(node._meta?.title || '');
  return /negative|负面|反向/i.test(title);
}

export function summarizeComfyWorkflow(
  workflow: ComfyApiWorkflow
): ComfyWorkflowSummary {
  const entries = Object.entries(workflow);
  const negativeRefIds = collectNegativeRefIds(workflow);

  const promptNodeIds: string[] = [];
  const negativePromptNodeIds: string[] = [];
  const loadImageNodeIds: string[] = [];
  const resolutionNodeIds: string[] = [];
  const saveVideoNodeIds: string[] = [];
  let hasPlaceholders = false;

  for (const [id, node] of entries) {
    const ct = node.class_type || '';
    for (const val of Object.values(node.inputs)) {
      if (typeof val === 'string' && PLACEHOLDER_REGEX.test(val)) {
        hasPlaceholders = true;
      }
    }

    if (ct === 'LoadImage') {
      loadImageNodeIds.push(id);
    }
    if (/ResolutionSelector/i.test(ct)) {
      resolutionNodeIds.push(id);
    }
    if (/SaveVideo|VHS_VideoCombine|SaveAnimatedWEBP|SaveAnimatedPNG/i.test(ct)) {
      saveVideoNodeIds.push(id);
    }
    if (
      /CLIPTextEncode|Prompt|String|Text/i.test(ct) &&
      getStringInputKey(node) !== null
    ) {
      if (isNegativePromptNode(id, node, negativeRefIds)) {
        negativePromptNodeIds.push(id);
      } else {
        promptNodeIds.push(id);
      }
    }
  }

  return {
    nodeCount: entries.length,
    promptNodeIds,
    negativePromptNodeIds,
    loadImageNodeIds,
    resolutionNodeIds,
    saveVideoNodeIds,
    hasPlaceholders,
  };
}

export async function readComfyWorkflow(
  kind: ComfyWorkflowKind
): Promise<ComfyApiWorkflow | null> {
  const filePath = getWorkflowFilePath(kind);
  if (!existsSync(filePath)) return null;
  try {
    const raw = await readFile(filePath, 'utf8');
    return validateComfyApiWorkflow(raw);
  } catch {
    return null;
  }
}

export async function saveComfyWorkflow(
  kind: ComfyWorkflowKind,
  raw: unknown
): Promise<ComfyWorkflowInfo> {
  const workflow = validateComfyApiWorkflow(raw);
  await mkdir(COMFY_WORKFLOW_DIR, { recursive: true });
  const filePath = getWorkflowFilePath(kind);
  const serialized = JSON.stringify(workflow, null, 2);
  await writeFile(filePath, serialized, 'utf8');
  const fileStat = await stat(filePath);
  return {
    kind,
    exists: true,
    updatedAt: fileStat.mtime.toISOString(),
    sizeBytes: fileStat.size,
    summary: summarizeComfyWorkflow(workflow),
  };
}

export async function deleteComfyWorkflow(
  kind: ComfyWorkflowKind
): Promise<void> {
  const filePath = getWorkflowFilePath(kind);
  await rm(filePath, { force: true }).catch(() => undefined);
}

async function getWorkflowInfo(
  kind: ComfyWorkflowKind
): Promise<ComfyWorkflowInfo> {
  const filePath = getWorkflowFilePath(kind);
  if (!existsSync(filePath)) {
    return {
      kind,
      exists: false,
      updatedAt: null,
      sizeBytes: 0,
      summary: null,
    };
  }
  try {
    const [raw, fileStat] = await Promise.all([
      readFile(filePath, 'utf8'),
      stat(filePath),
    ]);
    const wf = validateComfyApiWorkflow(raw);
    return {
      kind,
      exists: true,
      updatedAt: fileStat.mtime.toISOString(),
      sizeBytes: fileStat.size,
      summary: summarizeComfyWorkflow(wf),
    };
  } catch {
    return {
      kind,
      exists: false,
      updatedAt: null,
      sizeBytes: 0,
      summary: null,
    };
  }
}

export async function getComfyWorkflowOverview(): Promise<{
  i2v: ComfyWorkflowInfo;
  t2v: ComfyWorkflowInfo;
}> {
  const [i2v, t2v] = await Promise.all([
    getWorkflowInfo('i2v'),
    getWorkflowInfo('t2v'),
  ]);
  return { i2v, t2v };
}
