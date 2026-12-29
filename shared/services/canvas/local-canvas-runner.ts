import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

import {
  cancelAgyAsyncTask,
  composeAgyCanvasPrompt,
  normalizeAgyModelForExecution,
  pollAgyAsyncTask,
  resolveAgyCliPath,
  submitAgyAsyncTask,
} from '@/lib/agy/client';
import {
  createCyberbaraGeneration,
  queryCyberbaraTask,
  runCyberbaraText,
} from '@/lib/cyberbara';
import { GflowClient } from '@/lib/gflow/client';
import type {
  GflowCharacter,
  GflowImageModel,
  GflowJobPayload,
  GflowMediaOutput,
  GflowVideoMode,
  GflowVideoModel,
} from '@/lib/gflow/types';
import { runOpenRouterText } from '@/lib/openrouter';
import {
  importLocalFileIntoMediaDir,
  LOCAL_MEDIA_ROOT,
  resolveLocalMediaPathFromUrl,
  resolveSafeLocalMediaPath,
} from '@/lib/storage/local';
import type { ProviderSettings } from '@/lib/types';
import {
  buildCanvasNodeTaskDescriptor,
  type CanvasCharacterTaskDescriptor,
  type CanvasMediaTaskDescriptor,
  type CanvasTextTaskDescriptor,
  type ResolvedCanvasNodeInputs,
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
    | CanvasCharacterTaskDescriptor['inputs']
) {
  return {
    textInputs: inputs.textInputs.length,
    imageInputs: inputs.imageInputs.map((item) => item.url),
    styleReferenceInputs: inputs.styleReferenceInputs.map((item) => item.url),
    omniReferenceInputs: inputs.omniReferenceInputs.map((item) => item.url),
    videoInputs: inputs.videoInputs.map((item) => item.url),
    audioInputs: inputs.audioInputs.map((item) => item.url),
    characterInputs: inputs.characterInputs.map(
      (item) => item.entityId || item.characterName
    ),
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

const globalForGflowCaps = globalThis as typeof globalThis & {
  __vedioStudioGflowNoImageResolution?: boolean;
};

function isNoImageResolutionControlError(message: string): boolean {
  return /no image resolution control|Drop --resolution/i.test(message);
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
  omitImageResolution,
}: {
  canvasId: string;
  canvasTitle: string;
  canvasFlowProjectId: string | null | undefined;
  runId: string;
  descriptor: CanvasMediaTaskDescriptor;
  nodeData: ReturnType<typeof normalizeCanvasNodeData>;
  settings: ProviderSettings;
  maxCreditsOverride?: number | null;
  omitImageResolution?: boolean;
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
    const isAgentCentricComposer =
      (process.env.GFLOW_CLI_AGENT_CENTRIC_COMPOSER ?? '1') !== '0';
    const skipRes =
      isAgentCentricComposer ||
      Boolean(omitImageResolution) ||
      Boolean(globalForGflowCaps.__vedioStudioGflowNoImageResolution);
    const resolution =
      !skipRes && descriptor.model === 'nano3' && (rawRes === '1k' || rawRes === '2k')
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

export function matchMentionedCharacters(
  prompt: string,
  characters: GflowCharacter[]
): { referenceEntities: string[]; referenceEntityNames: string[] } {
  if (!prompt || characters.length === 0) {
    return { referenceEntities: [], referenceEntityNames: [] };
  }
  const referenceEntities: string[] = [];
  const referenceEntityNames: string[] = [];
  const seen = new Set<string>();

  for (const ch of characters) {
    const name = ch.displayName?.trim();
    const id = ch.entityId?.trim();
    if (!name || !id || seen.has(id)) continue;
    if (prompt.includes(`@${name}`)) {
      seen.add(id);
      referenceEntities.push(id);
      referenceEntityNames.push(name);
    }
  }

  return { referenceEntities, referenceEntityNames };
}

export function mergeCharacterEntityRefs({
  connectedCharacters,
  prompt,
  projectCharacters,
}: {
  connectedCharacters: ResolvedCanvasNodeInputs['characterInputs'];
  prompt: string;
  projectCharacters: GflowCharacter[];
}): { referenceEntities: string[]; referenceEntityNames: string[] } {
  const referenceEntities: string[] = [];
  const referenceEntityNames: string[] = [];
  const seen = new Set<string>();

  const pushRef = (entityId: string, displayName: string) => {
    const id = entityId.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    referenceEntities.push(id);
    referenceEntityNames.push(displayName.trim() || id);
  };

  for (const ch of connectedCharacters) {
    if (ch.entityId?.trim()) {
      pushRef(ch.entityId, ch.characterName || ch.entityId);
      continue;
    }
    const name = ch.characterName.trim();
    if (!name) continue;
    const found = projectCharacters.find((p) => p.displayName.trim() === name);
    if (found?.entityId) {
      pushRef(found.entityId, found.displayName);
    }
  }

  const mentioned = matchMentionedCharacters(prompt, projectCharacters);
  mentioned.referenceEntities.forEach((id, idx) => {
    pushRef(id, mentioned.referenceEntityNames[idx] || id);
  });

  return { referenceEntities, referenceEntityNames };
}

async function probeMediaDurationSec(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        filePath,
      ],
      { timeout: 10_000, maxBuffer: 512 * 1024 }
    );
    const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
    const value = Number(parsed.format?.duration || '0');
    return Number.isFinite(value) && value > 0
      ? Math.round(value * 100) / 100
      : null;
  } catch {
    return null;
  }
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
    const durationSec =
      run.nodeType === 'video' || run.nodeType === 'audio'
        ? await probeMediaDurationSec(imported.absPath)
        : null;
    mediaList.push(
      createGeneratedMedia(imported.url, run.nodeType as 'image' | 'video' | 'audio', {
        assetId: imported.key,
        mimeType: imported.mimeType,
        size: imported.size,
        durationSec,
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
  const resolveTextNodeProvider = (): 'agy' | 'openrouter' | 'cyberbara' => {
    if (
      settings.aiTextProvider === 'agy' ||
      settings.aiTextProvider === 'openrouter' ||
      settings.aiTextProvider === 'cyberbara'
    ) {
      return settings.aiTextProvider;
    }
    if (resolveAgyCliPath(settings.agyCliPath)) {
      return 'agy';
    }
    if (settings.openrouterApiKey.trim()) {
      return 'openrouter';
    }
    if (settings.cyberbaraApiKey.trim()) {
      return 'cyberbara';
    }
    return 'agy';
  };

  const providerName =
    descriptor.kind === 'text' ? resolveTextNodeProvider() : descriptor.provider;

  if (providerName === 'agy' && !resolveAgyCliPath(settings.agyCliPath)) {
    throw new Error(
      '未检测到本机 Antigravity CLI（agy），请先安装并执行 agy login，或在「工作台设置」中指定可执行路径/切换第三方密钥。'
    );
  }
  if (providerName === 'openrouter' && !settings.openrouterApiKey.trim()) {
    throw new Error(
      '已选择 OpenRouter 作为文本引擎，但未配置密钥。请在「工作台设置」中填写 OpenRouter 密钥，或切换为 Antigravity CLI。'
    );
  }
  if (providerName === 'cyberbara' && !settings.cyberbaraApiKey.trim()) {
    throw new Error(
      '该模型需要 Cyberbara 密钥；你也可以切换文本引擎为本地 Antigravity CLI（agy）零密钥使用。'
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
        : descriptor.kind === 'character'
          ? {
              model: descriptor.model,
              characterMode: descriptor.characterMode,
              characterName: descriptor.characterName,
              entityId: descriptor.entityId,
              prompt: descriptor.prompt,
              bodyPrompt: descriptor.bodyPrompt || undefined,
              voice: descriptor.voice || undefined,
              personality: descriptor.personality || undefined,
              avatarUrl: descriptor.avatarImage?.url || undefined,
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
    if (providerName === 'agy') {
      const resolvedModel = normalizeAgyModelForExecution(
        descriptor.model,
        settings.agyDefaultModel
      );
      const imageLocalPaths = descriptor.inputs.imageInputs
        .map(
          (item) => item.localPath || resolveLocalMediaPathFromUrl(item.url)
        )
        .filter((p): p is string => Boolean(p));

      const composedPrompt = composeAgyCanvasPrompt({
        prompt: descriptor.prompt,
        contextText: descriptor.inputs.textInputs.map((item) => item.text),
        imageLocalPaths,
      });

      const task = submitAgyAsyncTask({
        cliPath: settings.agyCliPath,
        prompt: composedPrompt,
        model: resolvedModel,
        timeoutSec: settings.agyTimeoutSec,
        addDirs: imageLocalPaths.length > 0 ? [LOCAL_MEDIA_ROOT] : undefined,
      });

      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'running',
        aiTaskId: task.taskId,
        responsePayload: {
          agyModel: resolvedModel,
          startedAt: task.startedAt,
        },
      });
      const nodePatch: CanvasNodePatch = {
        nodeId,
        status: 'running',
        errorMessage: null,
        lastRunId: run.id,
        lastScene: descriptor.scene,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return {
        run: nextRun || { ...run, status: 'running', aiTaskId: task.taskId },
        nodePatch,
        revision: updatedCanvas?.revision ?? canvas.revision,
      };
    }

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

  if (descriptor.kind === 'character') {
    const projectId =
      canvas.flowProjectId?.trim() ||
      settings.gflowDefaultProjectId?.trim() ||
      null;
    if (!projectId) {
      const message =
        '请先在顶部栏为当前画布绑定 Google Flow 项目，再执行角色节点。';
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'missing_project',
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
      throw new Error(message);
    }

    const client = new GflowClient(settings);
    try {
      let resolvedChar: GflowCharacter;
      if (descriptor.characterMode === 'existing') {
        const list = await client.listCharacters(projectId, {
          useCache: false,
          syncThumbnails: true,
        });
        const found = list.find(
          (ch) =>
            (descriptor.entityId && ch.entityId === descriptor.entityId) ||
            (descriptor.characterName &&
              ch.displayName.trim() === descriptor.characterName.trim())
        );
        if (!found) {
          throw new Error(
            '当前 Flow 项目中未找到该角色，请刷新角色库或切换到「新建角色」模式。'
          );
        }
        resolvedChar = found;
      } else {
        const imagePath =
          descriptor.avatarImage?.localPath ||
          (descriptor.avatarImage?.url
            ? resolveLocalMediaPathFromUrl(descriptor.avatarImage.url)
            : null) ||
          null;
        try {
          resolvedChar = await client.createCharacter({
            projectId,
            name: descriptor.characterName,
            imagePath,
            facePrompt: imagePath ? null : descriptor.prompt,
            bodyPrompt: imagePath ? null : descriptor.bodyPrompt || null,
            voice: descriptor.voice || null,
            personality: descriptor.personality || null,
          });
        } catch (createErr) {
          // Flow may have saved the entity before a slow browser cleanup/timeout.
          const list = await client
            .listCharacters(projectId, { useCache: false })
            .catch(() => [] as GflowCharacter[]);
          const recovered = list.find(
            (ch) => ch.displayName.trim() === descriptor.characterName.trim()
          );
          if (!recovered) {
            throw createErr;
          }
          resolvedChar = recovered;
        }
      }

      const completedAt = nowIso();
      const avatarMedia: CanvasNodeMedia | null =
        nodeData.nodeType === 'character' &&
        nodeData.avatar?.url &&
        nodeData.avatar.source === 'uploaded'
          ? nodeData.avatar
          : resolvedChar.thumbnailUrl
            ? createGeneratedMedia(resolvedChar.thumbnailUrl, 'image', {
                localPath: resolvedChar.thumbnailLocalPath || null,
              })
            : nodeData.nodeType === 'character' && nodeData.avatar?.url
              ? nodeData.avatar
              : descriptor.avatarImage?.url
                ? createGeneratedMedia(descriptor.avatarImage.url, 'image', {
                    localPath: descriptor.avatarImage.localPath || null,
                  })
                : null;

      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'success',
        costCredits: 0,
        finishedAt: completedAt,
        responsePayload: {
          character: resolvedChar,
          projectId,
          mode: descriptor.characterMode,
        },
      });

      const nodePatch: CanvasNodePatch = {
        nodeId,
        status: 'success',
        errorMessage: null,
        lastRunId: run.id,
        lastCompletedAt: completedAt,
        lastScene: 'character-create',
        costCredits: 0,
        characterMode: descriptor.characterMode,
        characterName: resolvedChar.displayName,
        entityId: resolvedChar.entityId,
        flowProjectId: projectId,
        thumbnailMediaId: resolvedChar.thumbnailMediaId,
        avatar: avatarMedia,
        voice: resolvedChar.voice || descriptor.voice,
        personality: resolvedChar.personality || descriptor.personality,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return {
        run: nextRun || { ...run, status: 'success', finishedAt: completedAt },
        nodePatch,
        revision: updatedCanvas?.revision ?? canvas.revision,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'character_failed',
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

    // Auto-resolve connected character nodes & `@Character` mentions against the bound Flow project.
    if (
      (payload.kind === 'image' || payload.kind === 'video') &&
      (descriptor.inputs.characterInputs.length > 0 ||
        (payload.req.projectId && payload.req.prompt.includes('@'))) &&
      !(payload.kind === 'video' && payload.req.mode === 'assemble')
    ) {
      try {
        const needsProjectLookup =
          Boolean(payload.req.projectId) &&
          (payload.req.prompt.includes('@') ||
            descriptor.inputs.characterInputs.some((c) => !c.entityId));
        const chars =
          needsProjectLookup && payload.req.projectId
            ? await client.listCharacters(payload.req.projectId, {
                useCache: true,
              })
            : [];
        const matched = mergeCharacterEntityRefs({
          connectedCharacters: descriptor.inputs.characterInputs,
          prompt: payload.req.prompt,
          projectCharacters: chars,
        });
        if (matched.referenceEntities.length > 0) {
          if (payload.kind === 'image') {
            payload.req.referenceEntities = matched.referenceEntities;
            payload.req.referenceEntityNames = matched.referenceEntityNames;
          } else if (
            payload.req.mode === 'r2v' ||
            (payload.req.mode === 't2v' &&
              nodeData.nodeType === 'video' &&
              nodeData.referenceMode === 'auto')
          ) {
            payload.req.mode = 'r2v';
            payload.req.referenceEntities = matched.referenceEntities;
            payload.req.referenceEntityNames = matched.referenceEntityNames;
          }
        }
      } catch {
        // Non-fatal: continue generation without entity lock if character lookup fails.
      }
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

  if (run.provider === 'agy') {
    const polled = pollAgyAsyncTask(run.aiTaskId);
    if (!polled) {
      const finishedAt = nowIso();
      const message = 'Antigravity CLI 任务记录已失效（可能服务已重启），请重新运行节点。';
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: 'failed',
        errorCode: 'task_not_found',
        errorMessage: message,
        finishedAt,
      });
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: 'error',
        errorMessage: message,
        lastRunId: run.id,
        lastCompletedAt: finishedAt,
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

    if (polled.status === 'running') {
      return {
        run,
        nodePatch: null,
        revision: null,
      };
    }

    if (polled.status === 'canceled') {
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

    if (polled.status === 'failed' || !polled.result) {
      const completedAt = nowIso();
      const message = polled.error || 'Antigravity CLI 执行失败';
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: 'failed',
        errorCode: 'generation_failed',
        errorMessage: message,
        finishedAt: completedAt,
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

    const completedAt = nowIso();
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId,
      status: 'success',
      finishedAt: completedAt,
      responsePayload: {
        ...(run.responsePayload || {}),
        conversationId: polled.result.conversationId,
        durationSeconds: polled.result.durationSeconds,
        usage: polled.result.usage,
        model: polled.model,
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
      plainText: polled.result.text,
    };
    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });
    return {
      run: nextRun || { ...run, status: 'success', finishedAt: completedAt },
      nodePatch,
      revision: updatedCanvas?.revision ?? null,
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

      // Migrated Flow accounts omit the image resolution row in Nano Banana 3 settings.
      // Cache this capability flag and retry once without --resolution (0 credits charged).
      if (
        run.nodeType === 'image' &&
        isNoImageResolutionControlError(message) &&
        !run.responsePayload?.retriedWithoutResolution
      ) {
        globalForGflowCaps.__vedioStudioGflowNoImageResolution = true;
        try {
          const canvas = await findLocalCanvasDocumentById(canvasId);
          const node = canvas ? getCanvasNodeById(canvas.graph, run.nodeId) : null;
          const descriptor = canvas
            ? buildCanvasNodeTaskDescriptor(canvas.graph, run.nodeId)
            : null;
          if (canvas && node && descriptor && 'kind' in descriptor && descriptor.kind === 'media') {
            const nodeData = normalizeCanvasNodeData(node.type, node.data);
            const retryPayload = buildGflowJobPayload({
              canvasId,
              canvasTitle: canvas.title,
              canvasFlowProjectId: canvas.flowProjectId,
              runId: run.id,
              descriptor,
              nodeData,
              settings,
              omitImageResolution: true,
            });
            if (
              retryPayload.kind === 'image' &&
              (descriptor.inputs.characterInputs.length > 0 ||
                (retryPayload.req.projectId &&
                  retryPayload.req.prompt.includes('@')))
            ) {
              try {
                const needsLookup =
                  Boolean(retryPayload.req.projectId) &&
                  (retryPayload.req.prompt.includes('@') ||
                    descriptor.inputs.characterInputs.some((c) => !c.entityId));
                const chars =
                  needsLookup && retryPayload.req.projectId
                    ? await client.listCharacters(retryPayload.req.projectId, {
                        useCache: true,
                      })
                    : [];
                const matched = mergeCharacterEntityRefs({
                  connectedCharacters: descriptor.inputs.characterInputs,
                  prompt: retryPayload.req.prompt,
                  projectCharacters: chars,
                });
                if (matched.referenceEntities.length > 0) {
                  retryPayload.req.referenceEntities = matched.referenceEntities;
                  retryPayload.req.referenceEntityNames = matched.referenceEntityNames;
                }
              } catch {
                // Best-effort entity lock
              }
            }
            const restarted = await client.startJob(retryPayload);
            const retriedRun = await updateLocalCanvasRun({
              canvasId,
              runId,
              status: 'running',
              aiTaskId: restarted.taskId,
              responsePayload: {
                ...(run.responsePayload || {}),
                gflowTransport: restarted.transport,
                taskId: restarted.taskId,
                retriedWithoutResolution: true,
                statusMessage: '检测到当前 Flow 账号无分辨率选项，已自动省略分辨率参数重试…',
              },
            });
            return {
              run: retriedRun || run,
              nodePatch: null,
              revision: null,
            };
          }
        } catch {
          // Fall through to report the original error cleanly
        }
      }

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

  if (run.provider === 'agy' && run.aiTaskId) {
    cancelAgyAsyncTask(run.aiTaskId);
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
