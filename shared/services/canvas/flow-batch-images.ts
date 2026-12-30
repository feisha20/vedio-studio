import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { GflowClient, providerSettingsToGflowConfig } from '@/lib/gflow/client';
import {
  flowMcpCancelTask,
  flowMcpPollAgentBatch,
  flowMcpStartAgentBatch,
  matchAgentBatchFilesToScenes,
  resolveFlowMcpBaseUrl,
} from '@/lib/gflow/flow-mcp-client';
import {
  applyLocalCanvasNodePatch,
  createLocalCanvasRun,
  findLocalCanvasDocumentById,
  updateLocalCanvasDocumentMeta,
  updateLocalCanvasRun,
} from '@/shared/models/local-canvas-store';
import { importLocalFileIntoMediaDir } from '@/lib/storage/local';
import type { ProviderSettings } from '@/lib/types';
import { buildCanvasNodeTaskDescriptor } from '@/shared/lib/canvas/execution';
import {
  getCanvasNodeById,
  normalizeCanvasNodeData,
  type CanvasNodeMedia,
  type CanvasNodePatch,
  type CanvasNodeRunRecord,
} from '@/shared/lib/canvas/types';
import {
  createGeneratedMedia,
  mergeCharacterEntityRefs,
  resolveUpstreamInputRef,
} from '@/shared/services/canvas/local-canvas-runner';

interface ActiveFlowImageBatchItem {
  nodeId: string;
  runId: string;
  sceneIndex: number;
  sceneNumber: number;
  scene: CanvasNodeRunRecord['scene'];
}

interface ActiveFlowImageBatch {
  batchId: string;
  canvasId: string;
  flowMcpJobId: string;
  sceneStartNumber: number;
  items: ActiveFlowImageBatchItem[];
  createdAt: number;
}

const globalForFlowImageBatches = globalThis as typeof globalThis & {
  __vedioStudioFlowImageBatches?: Map<string, ActiveFlowImageBatch>;
};

function getBatchStore(): Map<string, ActiveFlowImageBatch> {
  if (!globalForFlowImageBatches.__vedioStudioFlowImageBatches) {
    globalForFlowImageBatches.__vedioStudioFlowImageBatches = new Map();
  }
  return globalForFlowImageBatches.__vedioStudioFlowImageBatches;
}

function isAgentStartupFallbackError(error?: string | null): boolean {
  return /could not run this batch|could not switch agent mode|did not accept the script|not found|未检测到运行中的 flow-mcp|404/i.test(
    String(error || '')
  );
}

export async function startFlowAgentImageBatch({
  canvasId,
  nodeIds,
  revision,
  settings,
}: {
  canvasId: string;
  nodeIds: string[];
  revision: number;
  settings: ProviderSettings;
}): Promise<
  | { fallbackToSingle: true; reason: string }
  | {
      fallbackToSingle: false;
      batchId: string;
      flowMcpJobId: string;
      sceneStartNumber: number;
      nodePatches: CanvasNodePatch[];
      revision: number | null;
    }
> {
  if (settings.flowMcpBatchImages === false) {
    return { fallbackToSingle: true, reason: 'batch_images_disabled' };
  }
  if (settings.gflowTransport === 'mcp' || settings.gflowTransport === 'cli') {
    return { fallbackToSingle: true, reason: 'transport_not_flow_mcp' };
  }

  const uniqueNodeIds = [...new Set(nodeIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueNodeIds.length < 2) {
    return { fallbackToSingle: true, reason: 'less_than_two_images' };
  }

  const gflowConfig = providerSettingsToGflowConfig(settings);
  const baseUrl = await resolveFlowMcpBaseUrl(gflowConfig.flowMcpUrl);
  if (!baseUrl) {
    return { fallbackToSingle: true, reason: 'flow_mcp_offline' };
  }

  const canvas = await findLocalCanvasDocumentById(canvasId);
  if (!canvas) {
    throw new Error('canvas not found');
  }
  if (canvas.revision !== revision) {
    throw new Error('revision_conflict');
  }

  const client = new GflowClient(settings);
  const projectId =
    canvas.flowProjectId?.trim() || settings.gflowDefaultProjectId?.trim() || null;

  const projectCharacters = projectId
    ? await client.listCharacters(projectId, { useCache: true }).catch(() => [])
    : [];

  const prepared: Array<{
    nodeId: string;
    prompt: string;
    publicModel: string;
    model: string;
    options: Record<string, unknown>;
    scene: CanvasNodeRunRecord['scene'];
    aspectRatio: string;
    resolution: string;
    refNames: string[];
  }> = [];

  const refsByKey = new Map<
    string,
    { image: string; name: string; kind: 'character' | 'place' | 'object' }
  >();
  let refLimitExceeded = false;

  for (const nodeId of uniqueNodeIds) {
    const node = getCanvasNodeById(canvas.graph, nodeId);
    if (!node || node.type !== 'image') {
      return { fallbackToSingle: true, reason: 'non_image_node_in_batch' };
    }
    const descriptor = buildCanvasNodeTaskDescriptor(canvas.graph, nodeId);
    if (
      !('kind' in descriptor) ||
      descriptor.kind !== 'media' ||
      descriptor.mediaType !== 'image'
    ) {
      return { fallbackToSingle: true, reason: 'invalid_image_descriptor' };
    }
    if (descriptor.provider !== 'gflow') {
      return { fallbackToSingle: true, reason: 'non_gflow_image_node' };
    }
    const data = normalizeCanvasNodeData(node.type, node.data);
    if (data.nodeType !== 'image' || data.inputMode === 'upload') {
      return { fallbackToSingle: true, reason: 'upload_image_node' };
    }

    const refNames: string[] = [];
    const matchedChars = mergeCharacterEntityRefs({
      connectedCharacters: descriptor.inputs.characterInputs,
      prompt: descriptor.prompt,
      projectCharacters,
    });
    for (const rawName of matchedChars.referenceEntityNames) {
      const cleanName = rawName.trim().replace(/^@+/, '').trim();
      if (!cleanName) continue;
      const key = `char:${cleanName.toLowerCase()}`;
      if (!refsByKey.has(key)) {
        if (refsByKey.size >= 10) {
          refLimitExceeded = true;
          break;
        }
        refsByKey.set(key, {
          image: `asset:${cleanName}`,
          name: cleanName,
          kind: 'character',
        });
      }
      if (!refNames.includes(cleanName)) refNames.push(cleanName);
    }

    const imgInputs = [
      ...descriptor.inputs.imageInputs,
      ...descriptor.inputs.styleReferenceInputs,
      ...descriptor.inputs.omniReferenceInputs,
    ];
    for (const item of imgInputs) {
      const resolved = resolveUpstreamInputRef(item);
      if (!resolved) continue;
      const refNode = getCanvasNodeById(canvas.graph, item.nodeId);
      const refNodeTitle = refNode
        ? normalizeCanvasNodeData(refNode.type, refNode.data).title?.trim()
        : '';
      const label =
        refNodeTitle?.slice(0, 24) || `ref-${refsByKey.size + 1}`;
      const key = `img:${resolved}`;
      if (!refsByKey.has(key)) {
        if (refsByKey.size >= 10) {
          refLimitExceeded = true;
          break;
        }
        refsByKey.set(key, {
          image: resolved,
          name: label,
          kind: /道具|物品|物体|object/i.test(label) ? 'object' : 'place',
        });
      }
      const existingName = refsByKey.get(key)!.name;
      if (!refNames.includes(existingName)) refNames.push(existingName);
    }

    prepared.push({
      nodeId,
      prompt: descriptor.prompt,
      publicModel: descriptor.publicModel,
      model: descriptor.model,
      options: descriptor.options,
      scene: descriptor.scene,
      aspectRatio: data.aspectRatio || '16:9',
      resolution: String(data.resolution || '').toLowerCase(),
      refNames,
    });
  }

  if (refLimitExceeded) {
    return { fallbackToSingle: true, reason: 'too_many_batch_references' };
  }

  const targetAspect = prepared[0].aspectRatio;
  if (prepared.some((item) => item.aspectRatio !== targetAspect)) {
    return { fallbackToSingle: true, reason: 'mixed_aspect_ratios' };
  }
  const hasUpscaled = prepared.some((item) => item.resolution === '2k');

  let started;
  try {
    started = await flowMcpStartAgentBatch(
      {
        projectId,
        projectName: projectId ? null : canvas.title,
        aspectRatio: targetAspect,
        downloadQuality: hasUpscaled ? 'upscaled' : 'original',
        scenes: prepared.map((item) => item.prompt),
        references: [...refsByKey.values()],
        sceneReferences: prepared.map((item) => item.refNames),
      },
      gflowConfig
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { fallbackToSingle: true, reason: msg };
  }

  const batchId = `batch-${randomUUID().slice(0, 10)}`;
  const items: ActiveFlowImageBatchItem[] = [];
  const nodePatches: CanvasNodePatch[] = [];
  let latestRevision: number | null = canvas.revision;

  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    const run = await createLocalCanvasRun({
      canvasId,
      userId: 'local-user',
      nodeId: item.nodeId,
      nodeType: 'image',
      status: 'running',
      triggerType: 'manual',
      scene: item.scene,
      provider: 'gflow',
      model: item.model,
      prompt: item.prompt,
      aiTaskId: `flowmcp:${started.flowMcpJobId}`,
      costCredits: 0,
      inputSummary: { batchId, sceneIndex: i, sceneNumber: started.sceneStartNumber + i },
      requestPayload: {
        model: item.publicModel,
        prompt: item.prompt,
        options: item.options,
        scene: item.scene,
        agentBatch: true,
        batchId,
      },
      responsePayload: null,
      outputAsset: null,
      errorCode: null,
      errorMessage: null,
      finishedAt: null,
    });

    const patch: CanvasNodePatch = {
      nodeId: item.nodeId,
      status: 'running',
      errorMessage: null,
      lastRunId: run.id,
      lastScene: item.scene,
    };
    const updated = await applyLocalCanvasNodePatch({ canvasId, patch });
    if (updated?.revision) latestRevision = updated.revision;
    nodePatches.push(patch);

    items.push({
      nodeId: item.nodeId,
      runId: run.id,
      sceneIndex: i,
      sceneNumber: started.sceneStartNumber + i,
      scene: item.scene,
    });
  }

  getBatchStore().set(batchId, {
    batchId,
    canvasId,
    flowMcpJobId: started.flowMcpJobId,
    sceneStartNumber: started.sceneStartNumber,
    items,
    createdAt: Date.now(),
  });

  return {
    fallbackToSingle: false,
    batchId,
    flowMcpJobId: started.flowMcpJobId,
    sceneStartNumber: started.sceneStartNumber,
    nodePatches,
    revision: latestRevision,
  };
}

export async function pollFlowAgentImageBatch({
  canvasId,
  batchId,
  settings,
}: {
  canvasId: string;
  batchId: string;
  settings: ProviderSettings;
}) {
  const store = getBatchStore();
  const batch = store.get(batchId);
  if (!batch || batch.canvasId !== canvasId) {
    return {
      status: 'failed' as const,
      error: '批量生图任务记录已失效（服务可能已重启），请重试。',
      nodePatches: [] as CanvasNodePatch[],
      succeededNodeIds: [] as string[],
      failedNodeIds: [] as string[],
      revision: null as number | null,
      progress: null as string | null,
      note: null as string | null,
    };
  }

  const gflowConfig = providerSettingsToGflowConfig(settings);
  const poll = await flowMcpPollAgentBatch(batch.flowMcpJobId, gflowConfig);

  if (poll.status === 'pending' || poll.status === 'running') {
    return {
      status: 'running' as const,
      progress: poll.progress || 'Flow Agent 正在并行渲染关键帧…',
      note: poll.note || null,
      nodePatches: [] as CanvasNodePatch[],
      succeededNodeIds: [] as string[],
      failedNodeIds: [] as string[],
      revision: null as number | null,
    };
  }

  store.delete(batchId);
  const finishedAt = new Date().toISOString();
  const nodePatches: CanvasNodePatch[] = [];
  const succeededNodeIds: string[] = [];
  const failedNodeIds: string[] = [];
  let latestRevision: number | null = null;

  if (poll.status === 'cancelled') {
    for (const item of batch.items) {
      await updateLocalCanvasRun({
        canvasId,
        runId: item.runId,
        status: 'canceled',
        finishedAt,
      });
      const patch: CanvasNodePatch = {
        nodeId: item.nodeId,
        status: 'idle',
        errorMessage: null,
        lastRunId: item.runId,
      };
      const updated = await applyLocalCanvasNodePatch({ canvasId, patch });
      if (updated?.revision) latestRevision = updated.revision;
      nodePatches.push(patch);
    }
    return {
      status: 'cancelled' as const,
      progress: '已取消',
      note: poll.note || null,
      nodePatches,
      succeededNodeIds,
      failedNodeIds,
      revision: latestRevision,
    };
  }

  if (
    poll.status === 'failed' &&
    poll.files.length === 0 &&
    isAgentStartupFallbackError(poll.error)
  ) {
    for (const item of batch.items) {
      await updateLocalCanvasRun({
        canvasId,
        runId: item.runId,
        status: 'canceled',
        errorCode: 'agent_batch_fallback',
        errorMessage: poll.error || 'Agent 批量模式不可用，回退单张生成',
        finishedAt,
      });
      const patch: CanvasNodePatch = {
        nodeId: item.nodeId,
        status: 'idle',
        errorMessage: null,
        lastRunId: item.runId,
      };
      const updated = await applyLocalCanvasNodePatch({ canvasId, patch });
      if (updated?.revision) latestRevision = updated.revision;
      nodePatches.push(patch);
    }
    return {
      status: 'fallback' as const,
      error: poll.error || 'Agent 批量模式不可用',
      progress: null,
      note: poll.note || null,
      nodePatches,
      succeededNodeIds,
      failedNodeIds,
      revision: latestRevision,
    };
  }

  if (poll.status === 'failed' && poll.files.length === 0) {
    const errMsg = poll.error || 'Flow Agent 批量出图失败';
    for (const item of batch.items) {
      await updateLocalCanvasRun({
        canvasId,
        runId: item.runId,
        status: 'failed',
        errorCode: 'agent_batch_failed',
        errorMessage: errMsg,
        finishedAt,
      });
      const patch: CanvasNodePatch = {
        nodeId: item.nodeId,
        status: 'error',
        errorMessage: errMsg,
        lastRunId: item.runId,
      };
      const updated = await applyLocalCanvasNodePatch({ canvasId, patch });
      if (updated?.revision) latestRevision = updated.revision;
      nodePatches.push(patch);
      failedNodeIds.push(item.nodeId);
    }
    return {
      status: 'failed' as const,
      error: errMsg,
      progress: null,
      note: poll.note || null,
      nodePatches,
      succeededNodeIds,
      failedNodeIds,
      revision: latestRevision,
    };
  }

  // Completed (or partial files returned): map scene-NN files back to their exact canvas nodes.
  if (poll.projectId) {
    const canvas = await findLocalCanvasDocumentById(canvasId);
    if (canvas && !canvas.flowProjectId) {
      await updateLocalCanvasDocumentMeta(canvasId, {
        flowProjectId: poll.projectId,
      });
    }
  }

  const matched = matchAgentBatchFilesToScenes(
    poll.files,
    batch.sceneStartNumber,
    batch.items.length
  );

  for (const item of batch.items) {
    const sceneFiles = matched.get(item.sceneIndex) || [];
    if (sceneFiles.length === 0) {
      const msg =
        poll.error ||
        `Flow Agent 批量出图未返回该镜画面（场景 #${item.sceneNumber}），请重试该节点。`;
      await updateLocalCanvasRun({
        canvasId,
        runId: item.runId,
        status: 'failed',
        errorCode: 'agent_scene_missing',
        errorMessage: msg,
        finishedAt,
      });
      const patch: CanvasNodePatch = {
        nodeId: item.nodeId,
        status: 'error',
        errorMessage: msg,
        lastRunId: item.runId,
      };
      const updated = await applyLocalCanvasNodePatch({ canvasId, patch });
      if (updated?.revision) latestRevision = updated.revision;
      nodePatches.push(patch);
      failedNodeIds.push(item.nodeId);
      continue;
    }

    const mediaList: CanvasNodeMedia[] = [];
    for (let v = 0; v < sceneFiles.length; v++) {
      const srcPath = sceneFiles[v];
      const srcExt = path.extname(srcPath).toLowerCase().replace(/^\./, '');
      const ext = ['png', 'jpg', 'jpeg', 'webp'].includes(srcExt) ? srcExt : 'png';
      const targetRel =
        v === 0
          ? `generated/${canvasId}/${item.runId}.${ext}`
          : `generated/${canvasId}/${item.runId}-${v + 1}.${ext}`;
      const imported = await importLocalFileIntoMediaDir(srcPath, targetRel);
      mediaList.push(
        createGeneratedMedia(imported.url, 'image', {
          assetId: imported.key,
          mimeType: imported.mimeType,
          size: imported.size,
          flowProjectId: poll.projectId || null,
          localPath: imported.absPath,
        })
      );
    }

    const primary = mediaList[0];
    await updateLocalCanvasRun({
      canvasId,
      runId: item.runId,
      status: 'success',
      outputAsset: primary,
      costCredits: 0,
      finishedAt,
      responsePayload: {
        files: sceneFiles,
        projectId: poll.projectId || null,
        agentBatch: true,
        note: poll.note || null,
      },
    });

    const patch: CanvasNodePatch = {
      nodeId: item.nodeId,
      status: 'success',
      errorMessage: null,
      lastRunId: item.runId,
      lastCompletedAt: finishedAt,
      lastScene: item.scene,
      costCredits: 0,
      image: primary,
      imageOutputs: mediaList,
      selectedImageIndex: 0,
    };
    const updated = await applyLocalCanvasNodePatch({ canvasId, patch });
    if (updated?.revision) latestRevision = updated.revision;
    nodePatches.push(patch);
    succeededNodeIds.push(item.nodeId);
  }

  return {
    status: 'completed' as const,
    progress: '批量出图完成',
    note: poll.note || null,
    error: failedNodeIds.length > 0 ? poll.error || null : null,
    nodePatches,
    succeededNodeIds,
    failedNodeIds,
    revision: latestRevision,
  };
}

export async function cancelFlowAgentImageBatch({
  canvasId,
  batchId,
  settings,
}: {
  canvasId: string;
  batchId: string;
  settings: ProviderSettings;
}) {
  const store = getBatchStore();
  const batch = store.get(batchId);
  if (!batch || batch.canvasId !== canvasId) {
    return { canceled: false, nodePatches: [] as CanvasNodePatch[], revision: null as number | null };
  }
  store.delete(batchId);

  const gflowConfig = providerSettingsToGflowConfig(settings);
  await flowMcpCancelTask(`flowmcp:${batch.flowMcpJobId}`, gflowConfig).catch(
    () => undefined
  );

  const finishedAt = new Date().toISOString();
  const nodePatches: CanvasNodePatch[] = [];
  let latestRevision: number | null = null;
  for (const item of batch.items) {
    await updateLocalCanvasRun({
      canvasId,
      runId: item.runId,
      status: 'canceled',
      finishedAt,
    });
    const patch: CanvasNodePatch = {
      nodeId: item.nodeId,
      status: 'idle',
      errorMessage: null,
      lastRunId: item.runId,
    };
    const updated = await applyLocalCanvasNodePatch({ canvasId, patch });
    if (updated?.revision) latestRevision = updated.revision;
    nodePatches.push(patch);
  }

  return { canceled: true, nodePatches, revision: latestRevision };
}
