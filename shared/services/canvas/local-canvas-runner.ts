import path from 'node:path';

import {
  createCyberbaraGeneration,
  queryCyberbaraTask,
  runCyberbaraText,
} from '@/lib/cyberbara';
import { GflowClient } from '@/lib/gflow/client';
import type {
  GflowImageModel,
  GflowJobPayload,
  GflowMediaOutput,
  GflowVideoMode,
  GflowVideoModel,
} from '@/lib/gflow/types';
import { runOpenRouterText } from '@/lib/openrouter';
import {
  importLocalFileIntoMediaDir,
  resolveLocalMediaPathFromUrl,
  resolveSafeLocalMediaPath,
} from '@/lib/storage/local';
import type { ProviderSettings } from '@/lib/types';
import {
  buildCanvasNodeTaskDescriptor,
  type CanvasMediaTaskDescriptor,
  type CanvasTextTaskDescriptor,
} from '@/shared/lib/canvas/execution';
import {
  getCanvasNodeById,
  normalizeCanvasNodeData,
  type CanvasNodeMedia,
  type CanvasNodePatch,
  type CanvasNodeRunRecord,
  type CanvasVideoNodeData,
} from '@/shared/lib/canvas/types';
import {
  applyLocalCanvasNodePatch,
  createLocalCanvasRun,
  findLocalCanvasDocumentById,
  findLocalCanvasRun,
  updateLocalCanvasDocumentMeta,
  updateLocalCanvasRun,
} from '@/shared/models/local-canvas-store';

function nowIso() {
  return new Date().toISOString();
}

function buildInputSummary(
  inputs:
    | CanvasMediaTaskDescriptor['inputs']
    | CanvasTextTaskDescriptor['inputs']
) {
  return {
    textInputs: inputs.textInputs.length,
    imageInputs: inputs.imageInputs.map((item) => item.url),
    styleReferenceInputs: inputs.styleReferenceInputs.map((item) => item.url),
    omniReferenceInputs: inputs.omniReferenceInputs.map((item) => item.url),
    videoInputs: inputs.videoInputs.map((item) => item.url),
    audioInputs: inputs.audioInputs.map((item) => item.url),
  };
}

function createGeneratedMedia(
  url: string,
  nodeType: 'image' | 'video' | 'audio',
  extra?: Partial<CanvasNodeMedia>
): CanvasNodeMedia {
  return {
    url,
    source: 'generated',
    mimeType:
      nodeType === 'image'
        ? 'image/png'
        : nodeType === 'audio'
          ? 'audio/mpeg'
          : 'video/mp4',
    ...extra,
  };
}

function getPrimaryMediaInput(descriptor: CanvasMediaTaskDescriptor) {
  if (descriptor.inputs.videoInputs[0]?.url) {
    return {
      mediaUrl: descriptor.inputs.videoInputs[0].url,
      mediaKind: 'video' as const,
    };
  }
  if (descriptor.inputs.imageInputs[0]?.url) {
    return {
      mediaUrl: descriptor.inputs.imageInputs[0].url,
      mediaKind: 'image' as const,
    };
  }
  if (descriptor.inputs.styleReferenceInputs[0]?.url) {
    return {
      mediaUrl: descriptor.inputs.styleReferenceInputs[0].url,
      mediaKind: 'image' as const,
    };
  }
  if (descriptor.inputs.omniReferenceInputs[0]?.url) {
    return {
      mediaUrl: descriptor.inputs.omniReferenceInputs[0].url,
      mediaKind: 'image' as const,
    };
  }
  return { mediaUrl: null, mediaKind: null };
}

function resolveUpstreamInputRef(item: {
  url: string;
  localPath?: string | null;
  flowMediaId?: string | null;
}): string {
  if (item.localPath && path.isAbsolute(item.localPath)) {
    return item.localPath;
  }
  const resolvedLocal = resolveLocalMediaPathFromUrl(item.url);
  if (resolvedLocal) {
    return resolvedLocal;
  }
  if (item.flowMediaId) {
    return item.flowMediaId;
  }
  return item.url;
}

function inferGflowVideoMode({
  descriptor,
  nodeData,
}: {
  descriptor: CanvasMediaTaskDescriptor;
  nodeData: CanvasVideoNodeData;
}): GflowVideoMode {
  if (
    descriptor.publicModel === 'gflow-video-assemble' ||
    nodeData.referenceMode === 'video_assemble'
  ) {
    return 'assemble';
  }
  if (nodeData.referenceMode === 'video_extend') {
    return 'extend';
  }
  if (nodeData.referenceMode === 'video_edit') {
    return 'edit';
  }
  if (descriptor.inputs.videoInputs.length >= 2) {
    return 'assemble';
  }
  if (descriptor.inputs.videoInputs.length === 1) {
    return 'edit';
  }

  const imageCount = descriptor.inputs.imageInputs.length;
  if (imageCount === 0) {
    return 't2v';
  }
  if (nodeData.referenceMode === 'first_frame') {
    return 'i2v';
  }
  if (nodeData.referenceMode === 'first_last_frames') {
    return 'i2v';
  }
  if (nodeData.referenceMode === 'omni_reference') {
    return 'r2v';
  }
  // auto
  if (imageCount === 1 || imageCount === 2) {
    return 'i2v';
  }
  return 'r2v';
}

function buildGflowJobPayload({
  canvasId,
  canvasTitle,
  canvasFlowProjectId,
  runId,
  descriptor,
  nodeData,
  settings,
  maxCreditsOverride,
}: {
  canvasId: string;
  canvasTitle: string;
  canvasFlowProjectId: string | null | undefined;
  runId: string;
  descriptor: CanvasMediaTaskDescriptor;
  nodeData: ReturnType<typeof normalizeCanvasNodeData>;
  settings: ProviderSettings;
  maxCreditsOverride?: number | null;
}): GflowJobPayload {
  const projectId =
    canvasFlowProjectId?.trim() ||
    settings.gflowDefaultProjectId?.trim() ||
    null;

  if (nodeData.nodeType === 'image') {
    const ext = '.png';
    const rel = `generated/${canvasId}/${runId}${ext}`;
    const safe = resolveSafeLocalMediaPath(rel);
    const refImgs = [
      ...descriptor.inputs.imageInputs,
      ...descriptor.inputs.styleReferenceInputs,
      ...descriptor.inputs.omniReferenceInputs,
    ].map(resolveUpstreamInputRef);

    const rawRes = String(nodeData.resolution || '').toLowerCase();
    const resolution =
      descriptor.model === 'nano3' && (rawRes === '1k' || rawRes === '2k')
        ? (rawRes as '1k' | '2k')
        : null;
    const rawThink = String(nodeData.thinkingLevel || '').toLowerCase();
    const thinkingLevel =
      rawThink === 'low' || rawThink === 'medium' || rawThink === 'high'
        ? (rawThink as 'low' | 'medium' | 'high')
        : null;

    return {
      kind: 'image',
      req: {
        prompt: descriptor.prompt,
        model: descriptor.model as GflowImageModel,
        aspect: nodeData.aspectRatio || '16:9',
        resolution,
        thinkingLevel,
        referenceImages: refImgs,
        projectId,
        projectName: projectId ? null : canvasTitle,
        outFileRelative: rel,
        outFileAbs: safe.absPath,
      },
    };
  }

  if (nodeData.nodeType === 'audio') {
    const rel = `generated/${canvasId}/${runId}.mp3`;
    const safe = resolveSafeLocalMediaPath(rel);
    return {
      kind: 'audio',
      req: {
        text: descriptor.prompt,
        provider: descriptor.model === 'gemini' ? 'gemini' : 'edge',
        voice: nodeData.voice || 'zh-CN-XiaoxiaoNeural',
        rate: nodeData.speechRate || '+0%',
        pitch: nodeData.speechPitch || '+0Hz',
        outFileRelative: rel,
        outFileAbs: safe.absPath,
      },
    };
  }

  const videoNode = nodeData as CanvasVideoNodeData;
  const rel = `generated/${canvasId}/${runId}.mp4`;
  const safe = resolveSafeLocalMediaPath(rel);
  const mode = inferGflowVideoMode({ descriptor, nodeData: videoNode });
  const parsedDuration = Number(videoNode.duration);
  const duration =
    Number.isFinite(parsedDuration) && parsedDuration > 0
      ? parsedDuration
      : null;
  const rawRes = String(videoNode.resolution || '').toLowerCase();
  const resolution =
    rawRes === '360p' || rawRes === '720p' ? (rawRes as '360p' | '720p') : null;
  const aspect: '16:9' | '9:16' =
    videoNode.aspectRatio === '9:16' ? '9:16' : '16:9';
  const maxCredits =
    typeof maxCreditsOverride === 'number'
      ? maxCreditsOverride
      : typeof videoNode.maxCredits === 'number'
        ? videoNode.maxCredits
        : settings.gflowMaxCredits;

  const images = descriptor.inputs.imageInputs.map(resolveUpstreamInputRef);
  const videos = descriptor.inputs.videoInputs.map(resolveUpstreamInputRef);
  const audios = descriptor.inputs.audioInputs.map(resolveUpstreamInputRef);

  return {
    kind: 'video',
    req: {
      mode,
      prompt: descriptor.prompt,
      model:
        descriptor.model === 'assemble'
          ? 'omni-1.2-flash'
          : (descriptor.model as GflowVideoModel),
      aspect,
      duration,
      resolution,
      initialFrame: mode === 'i2v' ? images[0] || null : null,
      endFrame:
        mode === 'i2v' &&
        (videoNode.referenceMode === 'first_last_frames' || images.length >= 2)
          ? images[1] || null
          : null,
      referenceImages:
        mode === 'r2v' || mode === 'edit' || mode === 'extend' ? images : [],
      sourceVideo: mode === 'edit' || mode === 'extend' ? videos[0] || null : null,
      clips: mode === 'assemble' ? videos : [],
      voiceover: mode === 'assemble' ? audios[0] || null : null,
      music: mode === 'assemble' ? audios[1] || null : null,
      duck: true,
      maxCredits,
      projectId,
      projectName: projectId ? null : canvasTitle,
      outFileRelative: rel,
      outFileAbs: safe.absPath,
    },
  };
}

async function finalizeGflowOutput({
  canvasId,
  run,
  output,
  scene,
  statusMessage,
}: {
  canvasId: string;
  run: CanvasNodeRunRecord;
  output: GflowMediaOutput;
  scene: CanvasNodeRunRecord['scene'];
  statusMessage?: string | null;
}) {
  const completedAt = nowIso();
  const ext =
    run.nodeType === 'image' ? 'png' : run.nodeType === 'audio' ? 'mp3' : 'mp4';

  const mediaList: CanvasNodeMedia[] = [];
  for (let i = 0; i < output.files.length; i++) {
    const srcPath = output.files[i];
    const targetRel =
      i === 0
        ? `generated/${canvasId}/${run.id}.${ext}`
        : `generated/${canvasId}/${run.id}-${i + 1}.${ext}`;
    const imported = await importLocalFileIntoMediaDir(srcPath, targetRel);
    mediaList.push(
      createGeneratedMedia(imported.url, run.nodeType as 'image' | 'video' | 'audio', {
        assetId: imported.key,
        mimeType: imported.mimeType,
        size: imported.size,
        flowMediaId: output.mediaIds[i] || output.mediaIds[0] || null,
        flowProjectId: output.projectId || null,
        localPath: imported.absPath,
      })
    );
  }

  const primary = mediaList[0] || null;
  const costCredits =
    typeof output.quotedCredits === 'number' ? output.quotedCredits : 0;

  if (output.projectId) {
    const canvas = await findLocalCanvasDocumentById(canvasId);
    if (canvas && !canvas.flowProjectId) {
      await updateLocalCanvasDocumentMeta(canvasId, {
        flowProjectId: output.projectId,
      });
    }
  }

  const nextRun = await updateLocalCanvasRun({
    canvasId,
    runId: run.id,
    status: 'success',
    outputAsset: primary,
    costCredits,
    finishedAt: completedAt,
    responsePayload: {
      ...(run.responsePayload || {}),
      files: output.files,
      mediaIds: output.mediaIds,
      projectId: output.projectId,
      workflowId: output.workflowId,
      quotedCredits: output.quotedCredits,
      warnings: output.warnings,
      statusMessage: statusMessage || null,
    },
  });

  const nodePatch: CanvasNodePatch = {
    nodeId: run.nodeId,
    status: 'success',
    errorMessage: null,
    lastRunId: run.id,
    lastCompletedAt: completedAt,
    lastScene: scene,
    costCredits,
  };

  if (primary) {
    if (run.nodeType === 'image') {
      nodePatch.image = primary;
      nodePatch.imageOutputs = mediaList;
      nodePatch.selectedImageIndex = 0;
    } else if (run.nodeType === 'video') {
      nodePatch.video = primary;
      nodePatch.videoHistory = mediaList;
      nodePatch.selectedVideoIndex = 0;
    } else if (run.nodeType === 'audio') {
      nodePatch.audio = primary;
    }
  }

  const updatedCanvas = await applyLocalCanvasNodePatch({
    canvasId,
    patch: nodePatch,
  });

  return {
    run: nextRun || run,
    nodePatch,
    revision: updatedCanvas?.revision ?? null,
  };
}

export async function executeLocalCanvasNode({
  canvasId,
  nodeId,
  revision,
  triggerType,
  settings,
  maxCreditsOverride,
}: {
  canvasId: string;
  nodeId: string;
  revision: number;
  triggerType: 'manual' | 'retry';
  settings: ProviderSettings;
  maxCreditsOverride?: number | null;
}) {
  const canvas = await findLocalCanvasDocumentById(canvasId);
  if (!canvas) {
    throw new Error('canvas not found');
  }

  if (canvas.revision !== revision) {
    throw new Error('revision_conflict');
  }

  const node = getCanvasNodeById(canvas.graph, nodeId);
  if (!node) {
    throw new Error('node_not_found');
  }

  const descriptor = buildCanvasNodeTaskDescriptor(canvas.graph, nodeId);
  if ('kind' in descriptor === false) {
    throw new Error(descriptor.message);
  }

  const nodeData = normalizeCanvasNodeData(node.type, node.data);
  const providerName =
    descriptor.kind === 'text'
      ? settings.openrouterApiKey.trim()
        ? 'openrouter'
        : 'cyberbara'
      : descriptor.provider;

  if (providerName === 'openrouter' && !settings.openrouterApiKey.trim()) {
    throw new Error(
      'OpenRouter API key is required for text generation. Open Settings to configure OpenRouter or Cyberbara.'
    );
  }
  if (providerName === 'cyberbara' && !settings.cyberbaraApiKey.trim()) {
    throw new Error(
      '该模型需要 Cyberbara API Key；你也可以切换节点模型为 Google Flow (gflow-*) 零 Key 本地使用。'
    );
  }

  const run = await createLocalCanvasRun({
    canvasId,
    userId: 'local-user',
    nodeId,
    nodeType: nodeData.nodeType,
    status: 'running',
    triggerType,
    scene: descriptor.scene,
    provider: providerName,
    model: descriptor.model,
    prompt: descriptor.prompt,
    aiTaskId: null,
    costCredits: 0,
    inputSummary: buildInputSummary(descriptor.inputs),
    requestPayload:
      descriptor.kind === 'text'
        ? {
            model: descriptor.model,
            prompt: descriptor.prompt,
          }
        : {
            model: descriptor.publicModel,
            prompt: descriptor.prompt,
            options: descriptor.options,
            scene: descriptor.scene,
          },
    responsePayload: null,
    outputAsset: null,
    errorCode: null,
    errorMessage: null,
    finishedAt: null,
  });

  if (descriptor.kind === 'text') {
    const textResult =
      providerName === 'openrouter'
        ? await runOpenRouterText({
            apiKey: settings.openrouterApiKey,
            baseUrl: settings.openrouterBaseUrl,
            model: descriptor.model,
            prompt: descriptor.userMessage,
            contextText: [],
          })
        : await runCyberbaraText({
            apiKey: settings.cyberbaraApiKey,
            model: descriptor.model,
            prompt: descriptor.userMessage,
            contextText: [],
            imageUrls: descriptor.inputs.imageInputs.map((item) => item.url),
          });

    const completedAt = nowIso();
    await updateLocalCanvasRun({
      canvasId,
      runId: run.id,
      status: 'success',
      responsePayload:
        textResult.payload && typeof textResult.payload === 'object'
          ? (textResult.payload as Record<string, unknown>)
          : null,
      finishedAt: completedAt,
    });

    const nodePatch: CanvasNodePatch = {
      nodeId,
      status: 'success',
      errorMessage: null,
      lastRunId: run.id,
      lastCompletedAt: completedAt,
      lastScene: descriptor.scene,
      costCredits: 0,
      plainText: textResult.text,
    };
    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });
    if (!updatedCanvas) {
      throw new Error('canvas patch failed');
    }

    const completedRun = await findLocalCanvasRun({ canvasId, runId: run.id });
    return {
      run: completedRun || { ...run, status: 'success', finishedAt: completedAt },
      nodePatch,
      revision: updatedCanvas.revision,
    };
  }

  // Google Flow (gflow CLI & MCP) execution path
  if (descriptor.provider === 'gflow') {
    const client = new GflowClient(settings);
    let payload: GflowJobPayload;
    try {
      payload = buildGflowJobPayload({
        canvasId,
        canvasTitle: canvas.title,
        canvasFlowProjectId: canvas.flowProjectId,
        runId: run.id,
        descriptor,
        nodeData,
        settings,
        maxCreditsOverride,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'invalid_input',
        errorMessage: message,
        finishedAt: nowIso(),
      });
      await applyLocalCanvasNodePatch({
        canvasId,
        patch: {
          nodeId,
          status: 'error',
          errorMessage: message,
          lastRunId: run.id,
        },
      });
      throw err;
    }

    let started;
    try {
      started = await client.startJob(payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'gflow_start_failed',
        errorMessage: message,
        finishedAt: nowIso(),
      });
      await applyLocalCanvasNodePatch({
        canvasId,
        patch: {
          nodeId,
          status: 'error',
          errorMessage: message,
          lastRunId: run.id,
        },
      });
      throw err;
    }

    if (started.status === 'completed' && started.output) {
      return finalizeGflowOutput({
        canvasId,
        run,
        output: started.output,
        scene: descriptor.scene,
      });
    }

    const updatedRun = await updateLocalCanvasRun({
      canvasId,
      runId: run.id,
      status: 'running',
      aiTaskId: started.taskId,
      responsePayload: {
        gflowTransport: started.transport,
        taskId: started.taskId,
        mode: payload.kind === 'video' ? payload.req.mode : payload.kind,
      },
    });

    const nodePatch: CanvasNodePatch = {
      nodeId,
      status: 'running',
      errorMessage: null,
      lastRunId: run.id,
      lastScene: descriptor.scene,
      costCredits: 0,
    };
    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });
    if (!updatedCanvas) {
      throw new Error('canvas patch failed');
    }

    return {
      run: updatedRun || run,
      nodePatch,
      revision: updatedCanvas.revision,
    };
  }

  if (nodeData.nodeType === 'audio') {
    throw new Error(
      '请选择 Google Flow · Edge TTS 配音 (免费) 或上传本地音频文件。'
    );
  }

  // Optional Cyberbara fallback for non-gflow models
  const mediaDescriptor = descriptor as CanvasMediaTaskDescriptor;
  const { mediaUrl, mediaKind } = getPrimaryMediaInput(mediaDescriptor);
  const result = await createCyberbaraGeneration({
    apiKey: settings.cyberbaraApiKey,
    baseUrl: settings.cyberbaraBaseUrl,
    nodeType: nodeData.nodeType === 'image' ? 'image' : 'video',
    model: mediaDescriptor.publicModel,
    prompt: mediaDescriptor.prompt,
    inputJson: JSON.stringify(mediaDescriptor.options),
    mediaUrl,
    mediaKind,
  });

  const nodePatch: CanvasNodePatch = {
    nodeId,
    status: result.status === 'success' ? 'success' : 'running',
    errorMessage: null,
    lastRunId: run.id,
    lastCompletedAt: result.status === 'success' ? nowIso() : null,
    lastScene: mediaDescriptor.scene,
    costCredits: 0,
  };

  if (result.status === 'success' && result.outputMediaUrl) {
    const media = createGeneratedMedia(
      result.outputMediaUrl,
      nodeData.nodeType === 'image' ? 'image' : 'video'
    );
    if (nodeData.nodeType === 'image') {
      nodePatch.image = media;
      nodePatch.imageOutputs = [media];
      nodePatch.selectedImageIndex = 0;
    } else {
      nodePatch.video = media;
      nodePatch.videoHistory = [media];
      nodePatch.selectedVideoIndex = 0;
    }
  }

  await updateLocalCanvasRun({
    canvasId,
    runId: run.id,
    status: result.status === 'success' ? 'success' : 'running',
    aiTaskId: result.predictionId,
    responsePayload: {
      predictionId: result.predictionId,
      outputMediaUrl: result.outputMediaUrl,
    },
    outputAsset:
      result.status === 'success' && result.outputMediaUrl
        ? createGeneratedMedia(
            result.outputMediaUrl,
            nodeData.nodeType === 'image' ? 'image' : 'video'
          )
        : null,
    finishedAt: result.status === 'success' ? nowIso() : null,
  });

  const updatedCanvas = await applyLocalCanvasNodePatch({
    canvasId,
    patch: nodePatch,
  });
  if (!updatedCanvas) {
    throw new Error('canvas patch failed');
  }

  const currentRun = await findLocalCanvasRun({ canvasId, runId: run.id });
  return {
    run: currentRun || run,
    nodePatch,
    revision: updatedCanvas.revision,
  };
}

export async function queryLocalCanvasNodeRun({
  canvasId,
  runId,
  settings,
}: {
  canvasId: string;
  runId: string;
  settings: ProviderSettings;
}) {
  const run = await findLocalCanvasRun({ canvasId, runId });
  if (!run) {
    throw new Error('run not found');
  }

  if (
    run.status === 'success' ||
    run.status === 'failed' ||
    run.status === 'canceled' ||
    !run.aiTaskId
  ) {
    return {
      run,
      nodePatch: null,
      revision: null,
    };
  }

  if (run.provider === 'gflow') {
    const client = new GflowClient(settings);
    const transport =
      (run.responsePayload?.gflowTransport as 'mcp' | 'cli' | undefined) ||
      (run.aiTaskId.startsWith('cli-') ? 'cli' : 'mcp');
    const polled = await client.pollTask(run.aiTaskId, transport);

    if (polled.status === 'pending' || polled.status === 'running') {
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: 'running',
        responsePayload: {
          ...(run.responsePayload || {}),
          statusMessage: polled.statusMessage || null,
          logs: polled.logs || undefined,
        },
      });
      return {
        run: nextRun || run,
        nodePatch: null,
        revision: null,
      };
    }

    if (polled.status === 'cancelled') {
      const finishedAt = nowIso();
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: 'canceled',
        errorCode: 'canceled',
        errorMessage: polled.statusMessage || '已取消',
        finishedAt,
      });
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: 'idle',
        errorMessage: null,
        lastRunId: run.id,
        lastCompletedAt: finishedAt,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return {
        run: nextRun || run,
        nodePatch,
        revision: updatedCanvas?.revision ?? null,
      };
    }

    if (polled.status === 'failed' || !polled.output) {
      const completedAt = nowIso();
      const message = polled.error || 'Google Flow 生成失败';
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: 'failed',
        errorCode: 'generation_failed',
        errorMessage: message,
        finishedAt: completedAt,
        responsePayload: {
          ...(run.responsePayload || {}),
          statusMessage: polled.statusMessage || null,
          logs: polled.logs || undefined,
        },
      });
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: 'error',
        errorMessage: message,
        lastRunId: run.id,
        lastCompletedAt: completedAt,
        lastScene: run.scene,
        costCredits: 0,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return {
        run: nextRun || run,
        nodePatch,
        revision: updatedCanvas?.revision ?? null,
      };
    }

    return finalizeGflowOutput({
      canvasId,
      run,
      output: polled.output,
      scene: run.scene,
      statusMessage: polled.statusMessage,
    });
  }

  if (!settings.cyberbaraApiKey.trim()) {
    throw new Error('Cyberbara API key is required to poll this task.');
  }

  const task = await queryCyberbaraTask({
    apiKey: settings.cyberbaraApiKey,
    baseUrl: settings.cyberbaraBaseUrl,
    taskId: run.aiTaskId,
  });

  if (task.status === 'running') {
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId,
      status: 'running',
      responsePayload: {
        predictionId: task.predictionId,
        outputMediaUrl: task.outputMediaUrl,
      },
    });

    return {
      run: nextRun || run,
      nodePatch: null,
      revision: null,
    };
  }

  if (task.status === 'error') {
    const completedAt = nowIso();
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId,
      status: 'failed',
      errorCode: 'generation_failed',
      errorMessage: 'Generation failed',
      finishedAt: completedAt,
      responsePayload: {
        predictionId: task.predictionId,
      },
    });
    const nodePatch: CanvasNodePatch = {
      nodeId: run.nodeId,
      status: 'error',
      errorMessage: 'Generation failed',
      lastRunId: run.id,
      lastCompletedAt: completedAt,
      lastScene: run.scene,
      costCredits: 0,
    };
    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });

    return {
      run: nextRun || run,
      nodePatch,
      revision: updatedCanvas?.revision ?? null,
    };
  }

  const completedAt = nowIso();
  const media = createGeneratedMedia(
    task.outputMediaUrl,
    run.nodeType === 'image' ? 'image' : 'video'
  );
  const nextRun = await updateLocalCanvasRun({
    canvasId,
    runId,
    status: 'success',
    outputAsset: media,
    finishedAt: completedAt,
    responsePayload: {
      predictionId: task.predictionId,
      outputMediaUrl: task.outputMediaUrl,
    },
  });

  const nodePatch: CanvasNodePatch = {
    nodeId: run.nodeId,
    status: 'success',
    errorMessage: null,
    lastRunId: run.id,
    lastCompletedAt: completedAt,
    lastScene: run.scene,
    costCredits: 0,
  };

  if (run.nodeType === 'image') {
    nodePatch.image = media;
    nodePatch.imageOutputs = [media];
    nodePatch.selectedImageIndex = 0;
  } else if (run.nodeType === 'video') {
    nodePatch.video = media;
    nodePatch.videoHistory = [media];
    nodePatch.selectedVideoIndex = 0;
  }

  const updatedCanvas = await applyLocalCanvasNodePatch({
    canvasId,
    patch: nodePatch,
  });

  return {
    run: nextRun || run,
    nodePatch,
    revision: updatedCanvas?.revision ?? null,
  };
}

export async function cancelLocalCanvasNodeRun({
  canvasId,
  runId,
  settings,
}: {
  canvasId: string;
  runId: string;
  settings: ProviderSettings;
}) {
  const run = await findLocalCanvasRun({ canvasId, runId });
  if (!run) {
    throw new Error('run not found');
  }

  if (
    run.status === 'success' ||
    run.status === 'failed' ||
    run.status === 'canceled'
  ) {
    return { run, nodePatch: null, revision: null };
  }

  if (run.provider === 'gflow' && run.aiTaskId) {
    const client = new GflowClient(settings);
    const transport =
      (run.responsePayload?.gflowTransport as 'mcp' | 'cli' | undefined) ||
      (run.aiTaskId.startsWith('cli-') ? 'cli' : 'mcp');
    await client.cancelTask(run.aiTaskId, transport).catch(() => undefined);
  }

  const finishedAt = nowIso();
  const nextRun = await updateLocalCanvasRun({
    canvasId,
    runId,
    status: 'canceled',
    errorCode: 'canceled',
    errorMessage: '用户已取消',
    finishedAt,
  });
  const nodePatch: CanvasNodePatch = {
    nodeId: run.nodeId,
    status: 'idle',
    errorMessage: null,
    lastRunId: run.id,
    lastCompletedAt: finishedAt,
  };
  const updatedCanvas = await applyLocalCanvasNodePatch({
    canvasId,
    patch: nodePatch,
  });

  return {
    run: nextRun || run,
    nodePatch,
    revision: updatedCanvas?.revision ?? null,
  };
}
