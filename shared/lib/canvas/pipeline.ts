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

export interface PipelinePlanItem {
  nodeId: string;
  nodeType: CanvasNodeType;
  title: string;
  skipped: boolean;
  skipReason?: string;
  estimatedMaxCredits: number;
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
  }
): PipelineExecutionPlan {
  const mode: PipelineRunMode = options?.mode || 'pending';
  const startNodeId = options?.startNodeId?.trim() || null;
  const defaultVideoMaxCredits =
    typeof options?.defaultVideoMaxCredits === 'number' &&
    Number.isFinite(options.defaultVideoMaxCredits)
      ? Math.max(0, options.defaultVideoMaxCredits)
      : 30;

  const byId = new Map<string, SerializedCanvasNode>();
  const adj = new Map<string, string[]>();
  for (const node of graph.nodes) {
    byId.set(node.id, node);
    adj.set(node.id, []);
  }

  for (const edge of graph.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    if (edge.source === edge.target) continue;
    adj.get(edge.source)!.push(edge.target);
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
    if (!skipped && data.nodeType === 'video') {
      const isAssemble =
        data.model === 'gflow-video-assemble' ||
        data.referenceMode === 'video_assemble';
      if (data.inputMode !== 'upload' && !isAssemble) {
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

    items.push({
      nodeId: node.id,
      nodeType: node.type,
      title: data.title || node.id,
      skipped,
      skipReason,
      estimatedMaxCredits: nodeCredits,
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
