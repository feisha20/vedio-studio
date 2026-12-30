import {
  normalizeCanvasNodeData,
  type CanvasNodeType,
  type SerializedCanvasGraph,
  type SerializedCanvasNode,
} from '@/shared/lib/canvas/types';

export type PipelineRunMode =
  | 'all'
  | 'pending'
  | 'downstream'
  | 'downstream_pending';

export type PipelineExecutionLane = 'local' | 'flow' | 'comfyui';

export interface PipelinePlanItem {
  nodeId: string;
  nodeType: CanvasNodeType;
  title: string;
  skipped: boolean;
  skipReason?: string;
  estimatedMaxCredits: number;
  dependsOn: string[];
  executionLane: PipelineExecutionLane;
  isFlowImage: boolean;
  aspectRatio?: string;
}

export interface PipelineDispatchItem {
  nodeId: string;
  nodeType: CanvasNodeType;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped' | 'canceled';
  dependsOn?: string[];
  executionLane?: PipelineExecutionLane;
  isFlowImage?: boolean;
  aspectRatio?: string;
}

export type PipelineDispatchDecision =
  | { kind: 'local'; nodeIds: string[] }
  | { kind: 'flow_single'; nodeId: string }
  | { kind: 'flow_image_batch'; nodeIds: string[]; aspectRatio: string }
  | { kind: 'comfyui_single'; nodeId: string };

export function selectNextPipelineDispatch(
  items: PipelineDispatchItem[],
  options?: {
    flowLaneBusy?: boolean;
    comfyLaneBusy?: boolean;
    localRunningCount?: number;
    maxLocalConcurrency?: number;
    enableFlowImageBatch?: boolean;
    maxImageBatchSize?: number;
  }
): PipelineDispatchDecision[] {
  const flowLaneBusy = Boolean(options?.flowLaneBusy);
  const comfyLaneBusy = Boolean(options?.comfyLaneBusy);
  const localRunningCount = options?.localRunningCount ?? 0;
  const maxLocalConcurrency = options?.maxLocalConcurrency ?? 2;
  const enableFlowImageBatch = Boolean(options?.enableFlowImageBatch);
  const maxImageBatchSize = options?.maxImageBatchSize ?? 12;

  const byId = new Map<string, PipelineDispatchItem>();
  for (const item of items) byId.set(item.nodeId, item);

  const isReady = (item: PipelineDispatchItem) => {
    if (item.status !== 'pending') return false;
    const deps = item.dependsOn || [];
    for (const depId of deps) {
      const dep = byId.get(depId);
      if (!dep) continue;
      if (dep.status !== 'success' && dep.status !== 'skipped') {
        return false;
      }
    }
    return true;
  };

  const ready = items.filter(isReady);
  const decisions: PipelineDispatchDecision[] = [];

  const localSlots = Math.max(0, maxLocalConcurrency - localRunningCount);
  if (localSlots > 0) {
    let hasRunningCliImage = items.some(
      (item) =>
        item.status === 'running' &&
        item.executionLane === 'local' &&
        (item.nodeType === 'image' || item.nodeType === 'character')
    );
    const localIds: string[] = [];
    for (const item of ready) {
      if (item.executionLane !== 'local') continue;
      if (localIds.length >= localSlots) break;
      const isHeavyCliImage =
        item.nodeType === 'image' || item.nodeType === 'character';
      if (isHeavyCliImage) {
        if (hasRunningCliImage) continue;
        hasRunningCliImage = true;
      }
      localIds.push(item.nodeId);
    }
    if (localIds.length > 0) {
      decisions.push({ kind: 'local', nodeIds: localIds });
    }
  }

  if (!comfyLaneBusy) {
    const readyComfy = ready.find((item) => item.executionLane === 'comfyui');
    if (readyComfy) {
      decisions.push({ kind: 'comfyui_single', nodeId: readyComfy.nodeId });
    }
  }

  if (!flowLaneBusy) {
    const readyFlow = ready.filter((item) => item.executionLane === 'flow' || !item.executionLane);
    if (readyFlow.length > 0) {
      if (enableFlowImageBatch) {
        const groups = new Map<string, string[]>();
        for (const item of readyFlow) {
          if (!item.isFlowImage) continue;
          const ar = item.aspectRatio || '16:9';
          const list = groups.get(ar) || [];
          list.push(item.nodeId);
          groups.set(ar, list);
        }
        let bestAspect = '';
        let bestIds: string[] = [];
        for (const [ar, ids] of groups.entries()) {
          if (ids.length >= 2 && ids.length > bestIds.length) {
            bestAspect = ar;
            bestIds = ids;
          }
        }
        if (bestIds.length >= 2) {
          decisions.push({
            kind: 'flow_image_batch',
            nodeIds: bestIds.slice(0, maxImageBatchSize),
            aspectRatio: bestAspect,
          });
          return decisions;
        }
      }
      decisions.push({ kind: 'flow_single', nodeId: readyFlow[0].nodeId });
    }
  }

  return decisions;
}

export interface PipelineExecutionPlan {
  orderedNodeIds: string[];
  items: PipelinePlanItem[];
  totalRunnable: number;
  skippedCount: number;
  estimatedMaxCredits: number;
  hasCycle: boolean;
}

function getStagePriority(node: SerializedCanvasNode): number {
  if (node.type === 'note') return 0;
  if (node.type === 'text') return 1;
  if (node.type === 'character') return 2;
  if (node.type === 'image') return 3;
  if (node.type === 'audio') return 5;
  const data = normalizeCanvasNodeData(node.type, node.data);
  if (
    data.nodeType === 'video' &&
    (data.model === 'gflow-video-assemble' ||
      data.referenceMode === 'video_assemble')
  ) {
    return 6;
  }
  return 4;
}

function compareReadyNodes(a: SerializedCanvasNode, b: SerializedCanvasNode): number {
  const stageDiff = getStagePriority(a) - getStagePriority(b);
  if (stageDiff !== 0) return stageDiff;
  const yDiff = (a.position?.y || 0) - (b.position?.y || 0);
  if (yDiff !== 0) return yDiff;
  const xDiff = (a.position?.x || 0) - (b.position?.x || 0);
  if (xDiff !== 0) return xDiff;
  return a.id.localeCompare(b.id);
}

export function computePipelineExecutionPlan(
  graph: SerializedCanvasGraph,
  options?: {
    mode?: PipelineRunMode;
    startNodeId?: string | null;
    defaultVideoMaxCredits?: number;
    runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli';
    localImageProvider?: 'flow' | 'codex' | 'agy';
  }
): PipelineExecutionPlan {
  const mode: PipelineRunMode = options?.mode || 'pending';
  const startNodeId = options?.startNodeId?.trim() || null;
  const runtimeMode = options?.runtimeMode;
  const isLocalCliMode = runtimeMode === 'local-cli';
  const useFlowImagesInLocalCli = options?.localImageProvider === 'flow';
  const defaultVideoMaxCredits =
    typeof options?.defaultVideoMaxCredits === 'number' &&
    Number.isFinite(options.defaultVideoMaxCredits)
      ? Math.max(0, options.defaultVideoMaxCredits)
      : 30;

  const byId = new Map<string, SerializedCanvasNode>();
  const adj = new Map<string, string[]>();
  const revAdj = new Map<string, string[]>();
  for (const node of graph.nodes) {
    byId.set(node.id, node);
    adj.set(node.id, []);
    revAdj.set(node.id, []);
  }

  for (const edge of graph.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    if (edge.source === edge.target) continue;
    adj.get(edge.source)!.push(edge.target);
    revAdj.get(edge.target)!.push(edge.source);
  }

  const scopeIds = new Set<string>();
  if (
    (mode === 'downstream' || mode === 'downstream_pending') &&
    startNodeId &&
    byId.has(startNodeId)
  ) {
    const queue = [startNodeId];
    scopeIds.add(startNodeId);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const next of adj.get(curr) || []) {
        if (!scopeIds.has(next)) {
          scopeIds.add(next);
          queue.push(next);
        }
      }
    }
  } else {
    for (const node of graph.nodes) {
      scopeIds.add(node.id);
    }
  }

  const inDegree = new Map<string, number>();
  for (const id of scopeIds) {
    inDegree.set(id, 0);
  }
  for (const id of scopeIds) {
    for (const next of adj.get(id) || []) {
      if (scopeIds.has(next)) {
        inDegree.set(next, (inDegree.get(next) || 0) + 1);
      }
    }
  }

  const ready: SerializedCanvasNode[] = [];
  for (const id of scopeIds) {
    if ((inDegree.get(id) || 0) === 0) {
      ready.push(byId.get(id)!);
    }
  }
  ready.sort(compareReadyNodes);

  const sortedNodes: SerializedCanvasNode[] = [];
  while (ready.length > 0) {
    const curr = ready.shift()!;
    sortedNodes.push(curr);
    let added = false;
    for (const nextId of adj.get(curr.id) || []) {
      if (!scopeIds.has(nextId)) continue;
      const deg = (inDegree.get(nextId) || 0) - 1;
      inDegree.set(nextId, deg);
      if (deg === 0) {
        ready.push(byId.get(nextId)!);
        added = true;
      }
    }
    if (added) {
      ready.sort(compareReadyNodes);
    }
  }

  const hasCycle = sortedNodes.length < scopeIds.size;
  const items: PipelinePlanItem[] = [];
  const orderedNodeIds: string[] = [];
  let estimatedMaxCredits = 0;
  let skippedCount = 0;

  for (const node of sortedNodes) {
    if (node.type === 'note') {
      continue;
    }

    const data = normalizeCanvasNodeData(node.type, node.data);
    let skipped = false;
    let skipReason: string | undefined;

    const isUploadedReady =
      (data.nodeType === 'image' &&
        data.inputMode === 'upload' &&
        Boolean(data.image?.url)) ||
      (data.nodeType === 'video' &&
        data.inputMode === 'upload' &&
        Boolean(data.video?.url)) ||
      (data.nodeType === 'audio' &&
        data.inputMode === 'upload' &&
        Boolean(data.audio?.url));

    if (isUploadedReady) {
      skipped = true;
      skipReason = '本地上传素材';
    } else if (
      data.status === 'success' &&
      (mode === 'pending' ||
        (mode === 'downstream_pending' && node.id !== startNodeId))
    ) {
      skipped = true;
      skipReason = '已完成';
    }

    let nodeCredits = 0;
    if (!skipped && data.nodeType === 'video' && !isLocalCliMode) {
      const isAssemble =
        data.model === 'gflow-video-assemble' ||
        data.referenceMode === 'video_assemble';
      const isComfyVideo = data.model === 'comfyui-video';
      if (data.inputMode !== 'upload' && !isAssemble && !isComfyVideo) {
        nodeCredits =
          typeof data.maxCredits === 'number' &&
          Number.isFinite(data.maxCredits) &&
          data.maxCredits >= 0
            ? data.maxCredits
            : defaultVideoMaxCredits;
      }
    }

    if (skipped) {
      skippedCount += 1;
    } else {
      orderedNodeIds.push(node.id);
      estimatedMaxCredits += nodeCredits;
    }

    const dependsOn = (revAdj.get(node.id) || []).filter((srcId) => {
      if (!scopeIds.has(srcId)) return false;
      const src = byId.get(srcId);
      return Boolean(src && src.type !== 'note');
    });
    const isAssembleVideo =
      data.nodeType === 'video' &&
      (data.model === 'gflow-video-assemble' ||
        data.referenceMode === 'video_assemble');
    const isComfyVideo =
      data.nodeType === 'video' &&
      data.model === 'comfyui-video' &&
      data.inputMode !== 'upload';
    const isLocalCliImage =
      data.nodeType === 'image' &&
      (data.model === 'codex-image' ||
        data.model === 'agy-image' ||
        (isLocalCliMode &&
          !useFlowImagesInLocalCli &&
          !data.model?.startsWith('gflow-')));
    const isLocalCharacter =
      data.nodeType === 'character' &&
      isLocalCliMode &&
      !useFlowImagesInLocalCli;
    const executionLane: PipelineExecutionLane =
      data.nodeType === 'text' ||
      data.nodeType === 'audio' ||
      isAssembleVideo ||
      isLocalCliImage ||
      isLocalCharacter
        ? 'local'
        : isComfyVideo
          ? 'comfyui'
          : isLocalCliMode && data.nodeType === 'video'
            ? 'comfyui'
            : 'flow';
    const isFlowImage =
      !skipped &&
      data.nodeType === 'image' &&
      data.inputMode !== 'upload' &&
      !isLocalCliImage;
    const aspectRatio =
      data.nodeType === 'image' || data.nodeType === 'video'
        ? data.aspectRatio || '16:9'
        : undefined;

    items.push({
      nodeId: node.id,
      nodeType: node.type,
      title: data.title || node.id,
      skipped,
      skipReason,
      estimatedMaxCredits: nodeCredits,
      dependsOn: [...new Set(dependsOn)],
      executionLane,
      isFlowImage,
      aspectRatio,
    });
  }

  return {
    orderedNodeIds,
    items,
    totalRunnable: orderedNodeIds.length,
    skippedCount,
    estimatedMaxCredits,
    hasCycle,
  };
}

export function countDownstreamRunnableNodes(
  graph: SerializedCanvasGraph,
  startNodeId: string
): number {
  const plan = computePipelineExecutionPlan(graph, {
    mode: 'downstream',
    startNodeId,
  });
  return plan.totalRunnable;
}
