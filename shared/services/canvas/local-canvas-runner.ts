import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

import { pruneFinishedMapEntries } from '@/lib/memory-prune';
import {
  cancelCodexAsyncTask,
  pollCodexAsyncTask,
  resolveCodexCliPath,
  submitCodexAsyncTask,
} from '@/lib/codex/client';
import {
  cancelCliImageAsyncTask,
  pollCliImageAsyncTask,
  submitCliImageAsyncTask,
  type CliImageReference,
} from '@/lib/local-cli/image-tasks';
import { synthesizeLocalTts } from '@/lib/audio/local-tts';
import {
  assembleVideosWithFfmpeg,
  computeShotTimeline,
  probeVideoDuration,
  splitNarrationAcrossShots,
  type VoiceLineInput,
} from '@/lib/gflow/ffmpeg-assemble';

export function appendSceneContinuityDirectiveIfNeeded(
  prompt: string,
  hasSceneRefImage: boolean
): string {
  const trimmed = prompt.trim();
  if (!hasSceneRefImage || !trimmed) return trimmed;
  if (/三视图|turnaround|character\s+sheet/i.test(trimmed)) return trimmed;
  if (/参考场景|空间布局|保持.*一致/i.test(trimmed)) return trimmed;
  const base = trimmed.replace(/[。；;，,]+$/, '');
  return `${base}；保持与参考场景图完全相同的空间布局、装修陈设、固定道具、光影色调与人物服装，仅按当前镜头描述调整机位、景别与人物动作姿态`;
}

async function extractLastStableFrameFromVideo(
  videoAbsPath: string
): Promise<string> {
  const tmpPng = path.join(
    os.tmpdir(),
    `vs-lastframe-${randomUUID().slice(0, 8)}.png`
  );
  const offsets = ['-0.12', '-0.04'];
  let lastErr: unknown = null;
  for (const offset of offsets) {
    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-sseof',
        offset,
        '-i',
        videoAbsPath,
        '-frames:v',
        '1',
        '-q:v',
        '2',
        tmpPng,
      ]);
      return tmpPng;
    } catch (err) {
      lastErr = err;
    }
  }
  await unlink(tmpPng).catch(() => {});
  throw new Error(
    `提取上游视频尾帧失败：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
  );
}

import {
  cancelAgyAsyncTask,
  composeAgyCanvasPrompt,
  normalizeAgyModelForExecution,
  pollAgyAsyncTask,
  resolveAgyCliPath,
  submitAgyAsyncTask,
} from '@/lib/agy/client';
import {
  cancelComfyPrompt,
  downloadComfyOutput,
  injectComfyWorkflowInputs,
  isTransientComfyNetworkError,
  pollComfyPrompt,
  prepareComfyVideoPrompt,
  submitComfyPrompt,
  uploadImageToComfy,
} from '@/lib/comfyui/client';
import {
  registerComfyPromptTask,
  unregisterComfyPromptTask,
} from '@/lib/comfyui/monitor';
import { readComfyWorkflow } from '@/lib/comfyui/workflow-store';
import {
  createCyberbaraGeneration,
  queryCyberbaraTask,
  runCyberbaraText,
} from '@/lib/cyberbara';
import {
  cancelCharacterAsyncTask,
  pollCharacterAsyncTask,
  startCharacterAsyncTask,
} from '@/lib/gflow/character-tasks';
import { GflowClient } from '@/lib/gflow/client';
import {
  selectBalancedImageReferences,
  stripCharacterBackdropClause,
} from '@/lib/gflow/flow-mcp-client';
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
  buildCanvasOutputRelativePath,
  importLocalFileIntoMediaDir,
  LOCAL_MEDIA_ROOT,
  resolveLocalMediaPathFromUrl,
  resolveOutputRoot,
  resolveSafeLocalMediaPath,
  resolveSafeOutputMediaPath,
  sanitizeOutputFolderName,
  saveLocalMediaBuffer,
  type CanvasOutputCategory,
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
  normalizeCanvasAssembleOptions,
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

export function createGeneratedMedia(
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

export function resolveUpstreamInputRef(
  item: {
    url: string;
    localPath?: string | null;
    flowMediaId?: string | null;
  },
  customOutputRoot?: string | null
): string {
  if (item.localPath && path.isAbsolute(item.localPath)) {
    return item.localPath;
  }
  const resolvedLocal = resolveLocalMediaPathFromUrl(item.url, customOutputRoot);
  if (resolvedLocal) {
    return resolvedLocal;
  }
  if (item.flowMediaId) {
    return item.flowMediaId;
  }
  return item.url;
}

function resolveCanvasTargetMediaPath({
  canvas,
  settings,
  category,
  label,
  runId,
  ext,
}: {
  canvas: { id: string; title: string; outputFolder?: string | null };
  settings: ProviderSettings;
  category: CanvasOutputCategory;
  label: string;
  runId: string;
  ext: string;
}) {
  const folder =
    canvas.outputFolder?.trim() ||
    sanitizeOutputFolderName(canvas.title, canvas.id);
  const rel = buildCanvasOutputRelativePath({
    outputFolder: folder,
    category,
    label,
    runId,
    ext,
  });
  return resolveSafeOutputMediaPath(rel, settings.outputDirRoot);
}

interface LocalAssembleTaskRecord {
  status: 'running' | 'completed' | 'failed';
  absPath: string;
  url: string;
  key: string;
  statusMessage: string;
  error: string | null;
  durationSec?: number;
  size?: number;
}

const globalForLocalAssemble = globalThis as typeof globalThis & {
  __localAssembleTasks?: Map<string, LocalAssembleTaskRecord>;
};

function getLocalAssembleRegistry() {
  if (!globalForLocalAssemble.__localAssembleTasks) {
    globalForLocalAssemble.__localAssembleTasks = new Map();
  }
  return globalForLocalAssemble.__localAssembleTasks;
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
    const rawImgRefs = [
      ...descriptor.inputs.imageInputs,
      ...descriptor.inputs.styleReferenceInputs,
      ...descriptor.inputs.omniReferenceInputs,
    ]
      .map((item) => resolveUpstreamInputRef(item, settings.outputDirRoot))
      .filter(Boolean);
    const localCharRefs: string[] = [];
    for (const ch of descriptor.inputs.characterInputs) {
      const eid = ch.entityId?.trim() || '';
      if (!eid || eid.startsWith('local:')) {
        const charPath =
          ch.avatarLocalPath ||
          (ch.avatarUrl
            ? resolveLocalMediaPathFromUrl(ch.avatarUrl, settings.outputDirRoot)
            : null);
        if (charPath && existsSync(charPath)) {
          localCharRefs.push(charPath);
        }
      }
    }
    const refImgs =
      localCharRefs.length > 0
        ? selectBalancedImageReferences(rawImgRefs, localCharRefs, 3)
        : rawImgRefs;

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
        prompt: appendSceneContinuityDirectiveIfNeeded(
          descriptor.prompt,
          refImgs.length > 0
        ),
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
    rawRes === '360p' || rawRes === '720p' || rawRes === '1080p'
      ? (rawRes as '360p' | '720p' | '1080p')
      : null;
  const aspect: '16:9' | '9:16' =
    videoNode.aspectRatio === '9:16' ? '9:16' : '16:9';
  const maxCredits =
    typeof maxCreditsOverride === 'number'
      ? maxCreditsOverride
      : typeof videoNode.maxCredits === 'number'
        ? videoNode.maxCredits
        : settings.gflowMaxCredits;

  const images = descriptor.inputs.imageInputs.map((item) =>
    resolveUpstreamInputRef(item, settings.outputDirRoot)
  );
  const videos = descriptor.inputs.videoInputs.map((item) =>
    resolveUpstreamInputRef(item, settings.outputDirRoot)
  );
  const audioItems = descriptor.inputs.audioInputs;

  let voiceoverRef: string | null = null;
  let musicRef: string | null = null;
  let assembleOpts = undefined;

  let voiceoverText: string | null = null;
  let voiceoverVoice: string | null = null;
  let voiceoverRate: string | null = null;
  let voiceoverPitch: string | null = null;

  if (mode === 'assemble') {
    assembleOpts = normalizeCanvasAssembleOptions(videoNode.assembleOptions);
    const dialogueMode = assembleOpts.mixPreset === 'dialogue_original';
    const voItem =
      audioItems.find((a) => a.inputMode === 'generate' && a.prompt?.trim()) ||
      audioItems.find((a) => Boolean(a.prompt?.trim())) ||
      audioItems[0] ||
      null;
    voiceoverRef = !dialogueMode && voItem ? resolveUpstreamInputRef(voItem, settings.outputDirRoot) : null;
    if (assembleOpts.musicUrl) {
      musicRef = path.isAbsolute(assembleOpts.musicUrl)
        ? assembleOpts.musicUrl
        : resolveLocalMediaPathFromUrl(assembleOpts.musicUrl, settings.outputDirRoot) || null;
    } else {
      const musicItem =
        audioItems.find((a) => (dialogueMode ? true : a !== voItem)) || null;
      musicRef = musicItem ? resolveUpstreamInputRef(musicItem, settings.outputDirRoot) : null;
    }
    voiceoverText = dialogueMode
      ? null
      : voItem?.prompt?.trim() ||
        descriptor.inputs.textInputs[0]?.text?.trim() ||
        null;
    voiceoverVoice = dialogueMode ? null : voItem?.voice || null;
    voiceoverRate = dialogueMode ? null : voItem?.speechRate || null;
    voiceoverPitch = dialogueMode ? null : voItem?.speechPitch || null;
  }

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
      voiceover: mode === 'assemble' ? voiceoverRef : null,
      music: mode === 'assemble' ? musicRef : null,
      duck: true,
      ...(mode === 'assemble' && assembleOpts
        ? {
            mixPreset: assembleOpts.mixPreset,
            transition: assembleOpts.transition,
            transitionDuration: assembleOpts.transitionDuration,
            motionPreset: assembleOpts.motionPreset,
            voiceoverSync: assembleOpts.voiceoverSync,
            voiceoverText,
            voiceoverVoice,
            voiceoverRate,
            voiceoverPitch,
            subtitleStyle: assembleOpts.subtitleStyle,
            clipVolume: assembleOpts.clipVolume,
            musicVolume: assembleOpts.musicVolume,
            normalizeLoudness: assembleOpts.normalizeLoudness,
            removeWatermark: assembleOpts.removeWatermark,
            trimHeadSec: assembleOpts.trimHeadSec,
            trimTailSec: assembleOpts.trimTailSec,
            endHoldSec: assembleOpts.endHoldSec,
          }
        : {}),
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
    const eid = ch.entityId?.trim() || '';
    if (eid && !eid.startsWith('local:')) {
      pushRef(eid, ch.characterName || eid);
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
  settings,
}: {
  canvasId: string;
  run: CanvasNodeRunRecord;
  output: GflowMediaOutput;
  scene: CanvasNodeRunRecord['scene'];
  statusMessage?: string | null;
  settings?: ProviderSettings;
}) {
  const completedAt = nowIso();
  const srcExt = output.files[0]
    ? path.extname(output.files[0]).toLowerCase().replace(/^\./, '')
    : '';
  const imageExt = ['png', 'jpg', 'jpeg', 'webp'].includes(srcExt)
    ? srcExt
    : 'png';
  const ext =
    run.nodeType === 'image' ? imageExt : run.nodeType === 'audio' ? 'mp3' : 'mp4';

  const mediaList: CanvasNodeMedia[] = [];
  const shouldArchiveToOutput =
    settings?.runtimeMode === 'local-cli' ||
    run.responsePayload?.runtimeMode === 'local-cli';
  const canvasForArchive = shouldArchiveToOutput
    ? await findLocalCanvasDocumentById(canvasId)
    : null;
  const targetNodeForArchive =
    canvasForArchive ? getCanvasNodeById(canvasForArchive.graph, run.nodeId) : null;
  const targetTitleForArchive = targetNodeForArchive
    ? normalizeCanvasNodeData(targetNodeForArchive.type, targetNodeForArchive.data).title
    : run.nodeType === 'image'
      ? '关键帧'
      : run.nodeType === 'audio'
        ? '音频'
        : '分镜视频';
  for (let i = 0; i < output.files.length; i++) {
    const srcPath = output.files[i];
    if (shouldArchiveToOutput && settings) {
      const target = resolveCanvasTargetMediaPath({
        canvas: canvasForArchive || { id: canvasId, title: canvasId },
        settings,
        category:
          run.nodeType === 'image'
            ? 'images'
            : run.nodeType === 'audio'
              ? 'audio'
              : 'videos',
        label: i === 0 ? targetTitleForArchive : `${targetTitleForArchive}-${i + 1}`,
        runId: run.id,
        ext: `.${ext}`,
      });
      await mkdir(path.dirname(target.absPath), { recursive: true });
      await copyFile(srcPath, target.absPath);
      const fileStat = await stat(target.absPath);
      const mimeType =
        run.nodeType === 'image'
          ? ext === 'webp'
            ? 'image/webp'
            : ext === 'jpg' || ext === 'jpeg'
              ? 'image/jpeg'
              : 'image/png'
          : run.nodeType === 'audio'
            ? 'audio/mpeg'
            : 'video/mp4';
      const durationSec =
        run.nodeType === 'video' || run.nodeType === 'audio'
          ? await probeMediaDurationSec(target.absPath)
          : null;
      mediaList.push(
        createGeneratedMedia(target.url, run.nodeType as 'image' | 'video' | 'audio', {
          assetId: target.key,
          mimeType,
          size: fileStat.size,
          durationSec,
          flowMediaId: output.mediaIds[i] || output.mediaIds[0] || null,
          flowProjectId: output.projectId || null,
          localPath: target.absPath,
        })
      );
      continue;
    }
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
  const resolveTextNodeProvider = (): 'agy' | 'codex' | 'openrouter' | 'cyberbara' => {
    if (
      settings.aiTextProvider === 'agy' ||
      settings.aiTextProvider === 'codex' ||
      settings.aiTextProvider === 'openrouter' ||
      settings.aiTextProvider === 'cyberbara'
    ) {
      return settings.aiTextProvider;
    }
    if (settings.runtimeMode === 'local-cli') {
      if (settings.localCliProvider === 'codex' && resolveCodexCliPath(settings.codexCliPath)) {
        return 'codex';
      }
      if (resolveAgyCliPath(settings.agyCliPath)) {
        return 'agy';
      }
      if (resolveCodexCliPath(settings.codexCliPath)) {
        return 'codex';
      }
    }
    if (resolveAgyCliPath(settings.agyCliPath)) {
      return 'agy';
    }
    if (resolveCodexCliPath(settings.codexCliPath)) {
      return 'codex';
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

  if (providerName === 'codex' && !resolveCodexCliPath(settings.codexCliPath)) {
    throw new Error(
      '未检测到本机 Codex CLI，请先安装 @openai/codex 并执行 codex login，或在设置中指定路径。'
    );
  }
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
    if (providerName === 'codex') {
      const imageLocalPaths = descriptor.inputs.imageInputs
        .map(
          (item) =>
            item.localPath ||
            resolveLocalMediaPathFromUrl(item.url, settings.outputDirRoot)
        )
        .filter((p): p is string => Boolean(p));

      const composedPrompt = composeAgyCanvasPrompt({
        prompt: descriptor.prompt,
        contextText: descriptor.inputs.textInputs.map((item) => item.text),
        imageLocalPaths,
      });

      const task = submitCodexAsyncTask({
        cliPath: settings.codexCliPath,
        prompt: composedPrompt,
        model: settings.codexDefaultModel,
        cwd: process.cwd(),
        addDirs: [resolveOutputRoot(settings.outputDirRoot), LOCAL_MEDIA_ROOT],
        imagePaths: imageLocalPaths,
        sandboxMode: 'read-only',
        timeoutSec: settings.codexTimeoutSec,
      });

      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'running',
        aiTaskId: task.taskId,
        responsePayload: {
          codexModel: task.model,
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
        imageLocalPaths,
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
    // Pure local CLI mode (when localImageProvider is codex/agy): generate portrait directly without Flow dependency
    if (settings.runtimeMode === 'local-cli' && settings.localImageProvider !== 'flow') {
      const existingAvatar =
        nodeData.nodeType === 'character' ? nodeData.avatar : null;
      const fallbackAvatar = descriptor.avatarImage;
      const characterName = descriptor.characterName || '未命名角色';
      if (descriptor.characterMode === 'existing' && (existingAvatar?.url || fallbackAvatar?.url)) {
        const completedAt = nowIso();
        const chosen = existingAvatar?.url ? existingAvatar : fallbackAvatar!;
        const nodePatch: CanvasNodePatch = {
          nodeId,
          status: 'success',
          errorMessage: null,
          lastRunId: run.id,
          lastCompletedAt: completedAt,
          lastScene: descriptor.scene,
          costCredits: 0,
          characterMode: 'existing',
          characterName,
          entityId: descriptor.entityId || `local:${characterName}`,
          avatar: {
            url: chosen.url,
            source: 'generated',
            localPath: chosen.localPath || null,
          },
        };
        const updatedRun = await updateLocalCanvasRun({
          canvasId,
          runId: run.id,
          status: 'success',
          costCredits: 0,
          finishedAt: completedAt,
          responsePayload: { localCharacter: true, characterName },
        });
        const updatedCanvas = await applyLocalCanvasNodePatch({
          canvasId,
          patch: nodePatch,
        });
        return {
          run: updatedRun || run,
          nodePatch,
          revision: updatedCanvas?.revision ?? canvas.revision,
        };
      }

      const cliProvider: 'codex' | 'agy' =
        settings.localImageProvider === 'agy' ? 'agy' : 'codex';
      const target = resolveCanvasTargetMediaPath({
        canvas,
        settings,
        category: 'characters',
        label: characterName,
        runId: run.id,
        ext: '.png',
      });
      const charRefs: CliImageReference[] = [];
      const seedAvatarPath =
        fallbackAvatar?.localPath ||
        (fallbackAvatar?.url
          ? resolveLocalMediaPathFromUrl(fallbackAvatar.url, settings.outputDirRoot)
          : null);
      if (seedAvatarPath && existsSync(seedAvatarPath)) {
        charRefs.push({
          absPath: seedAvatarPath,
          role: 'character',
          label: characterName,
        });
      }
      const portraitPrompt = descriptor.bodyPrompt
        ? `${descriptor.prompt}\n角色三视图与全身补充：${descriptor.bodyPrompt}`
        : descriptor.prompt;
      const task = submitCliImageAsyncTask({
        provider: cliProvider,
        prompt: portraitPrompt,
        aspectRatio: descriptor.bodyPrompt ? '16:9' : '1:1',
        resolution: '1K',
        referenceImages: charRefs,
        targetAbsPath: target.absPath,
        isCharacterPortrait: true,
        codexCliPath: settings.codexCliPath,
        codexModel: settings.codexDefaultModel,
        codexTimeoutSec: settings.codexTimeoutSec,
        agyCliPath: settings.agyCliPath,
        agyModel: settings.agyDefaultModel,
        agyTimeoutSec: settings.agyTimeoutSec,
        outputRoot: settings.outputDirRoot,
      });
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'running',
        aiTaskId: task.taskId,
        responsePayload: {
          cliProvider,
          targetAbsPath: target.absPath,
          targetUrl: target.url,
          targetKey: target.key,
          characterName,
          statusMessage: task.statusMessage,
        },
      });
      const nodePatch: CanvasNodePatch = {
        nodeId,
        status: 'running',
        errorMessage: null,
        lastRunId: run.id,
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

    const projectId =
      canvas.flowProjectId?.trim() ||
      settings.gflowDefaultProjectId?.trim() ||
      (settings.gflowTransport === 'flow-mcp' ? 'flow-mcp-active' : null);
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

    const existingAvatar =
      nodeData.nodeType === 'character' ? nodeData.avatar : null;
    const fallbackAvatar = descriptor.avatarImage;
    const fallbackVoice = descriptor.voice;
    const fallbackPersonality = descriptor.personality;
    const characterMode = descriptor.characterMode;
    const characterName = descriptor.characterName;
    const entityId = descriptor.entityId;
    const facePrompt = descriptor.prompt;
    const bodyPrompt = descriptor.bodyPrompt;

    const persistCharacterSuccess = async (resolvedChar: GflowCharacter) => {
      const latest = await findLocalCanvasRun({ canvasId, runId: run.id });
      if (!latest || latest.status !== 'running') {
        return;
      }
      const completedAt = nowIso();
      const nodePatch = buildCharacterCompletionPatch({
        nodeId,
        runId: run.id,
        completedAt,
        projectId,
        characterMode,
        resolvedChar,
        existingAvatar,
        fallbackAvatar,
        fallbackVoice,
        fallbackPersonality,
      });
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'success',
        costCredits: 0,
        finishedAt: completedAt,
        responsePayload: {
          character: resolvedChar,
          projectId,
          mode: characterMode,
          characterName,
          nodePatch,
        },
      });
      await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
    };

    const persistCharacterFailure = async (message: string) => {
      const latest = await findLocalCanvasRun({ canvasId, runId: run.id });
      if (!latest || latest.status !== 'running') {
        return;
      }
      const finishedAt = nowIso();
      const nodePatch: CanvasNodePatch = {
        nodeId,
        status: 'error',
        errorMessage: message,
        lastRunId: run.id,
      };
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'character_failed',
        errorMessage: message,
        finishedAt,
        responsePayload: {
          projectId,
          mode: characterMode,
          characterName,
          nodePatch,
        },
      });
      await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
    };

    const { taskId } = startCharacterAsyncTask(
      async ({ isCanceled, setStatusMessage }) => {
        const client = new GflowClient(settings);
        let resolvedChar: GflowCharacter;

        try {
          if (characterMode === 'existing') {
            setStatusMessage('正在读取项目角色并同步缩略图…');
            const list = await client.listCharacters(projectId, {
              useCache: false,
              syncThumbnails: true,
            });
            const found = findMatchingCharacter(list, {
              entityId,
              characterName,
            });
            if (!found) {
              throw new Error(
                '当前 Flow 项目中未找到该角色，请刷新角色库或切换到「新建角色」模式。'
              );
            }
            resolvedChar = found;
          } else {
            const imagePath =
              fallbackAvatar?.localPath ||
              (fallbackAvatar?.url
                ? resolveLocalMediaPathFromUrl(fallbackAvatar.url)
                : null) ||
              null;

            if (settings.gflowTransport === 'flow-mcp' && !imagePath) {
              setStatusMessage('正在检查项目内是否已有同名角色…');
              const existingList = await client
                .listCharacters(projectId, { useCache: false })
                .catch(() => [] as GflowCharacter[]);
              const matchedExisting = findMatchingCharacter(existingList, {
                characterName,
              });

              if (matchedExisting) {
                setStatusMessage(
                  `正在 Google Flow 原地重绘 @${matchedExisting.displayName} 定妆照…`
                );
                const cleanLook = [
                  stripCharacterBackdropClause(facePrompt),
                  bodyPrompt ? stripCharacterBackdropClause(bodyPrompt) : '',
                ]
                  .filter(Boolean)
                  .join('. ');
                resolvedChar = await client.editCharacter({
                  projectId,
                  name: matchedExisting.displayName,
                  change: facePrompt,
                  look: cleanLook || facePrompt,
                  voice: fallbackVoice || null,
                  personality: fallbackPersonality || null,
                });
              } else {
                setStatusMessage('正在 Google Flow 创建新角色定妆照…');
                resolvedChar = await client.createCharacter({
                  projectId,
                  name: characterName,
                  imagePath: null,
                  facePrompt,
                  bodyPrompt: bodyPrompt || null,
                  voice: fallbackVoice || null,
                  personality: fallbackPersonality || null,
                });
              }
            } else {
              const existingList = await client
                .listCharacters(projectId, { useCache: false })
                .catch(() => [] as GflowCharacter[]);
              const existedBefore = Boolean(
                findMatchingCharacter(existingList, { characterName })
              );
              setStatusMessage(
                bodyPrompt && !imagePath
                  ? '正在 Google Flow 创建角色与三视图（约需 3–6 分钟）…'
                  : '正在 Google Flow 创建角色（约需 1–3 分钟）…'
              );
              try {
                resolvedChar = await client.createCharacter({
                  projectId,
                  name: characterName,
                  imagePath,
                  facePrompt: imagePath ? null : facePrompt,
                  bodyPrompt: imagePath ? null : bodyPrompt || null,
                  voice: fallbackVoice || null,
                  personality: fallbackPersonality || null,
                });
              } catch (createErr) {
                if (existedBefore) {
                  throw createErr;
                }
                // Flow may have saved the new entity before a slow browser cleanup/timeout.
                const list = await client
                  .listCharacters(projectId, { useCache: false })
                  .catch(() => [] as GflowCharacter[]);
                const recovered = findMatchingCharacter(list, {
                  characterName,
                });
                if (!recovered) {
                  throw createErr;
                }
                if (!recovered.thumbnailUrl) {
                  const syncedList = await client
                    .listCharacters(projectId, {
                      useCache: false,
                      syncThumbnails: true,
                    })
                    .catch(() => [] as GflowCharacter[]);
                  resolvedChar =
                    findMatchingCharacter(syncedList, {
                      entityId: recovered.entityId,
                      characterName: recovered.displayName,
                    }) || recovered;
                } else {
                  resolvedChar = recovered;
                }
              }
            }
          }

          if (!isCanceled()) {
            await persistCharacterSuccess(resolvedChar);
          }
          return resolvedChar;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!isCanceled()) {
            await persistCharacterFailure(message);
          }
          throw err;
        }
      }
    );

    const runningRun = await updateLocalCanvasRun({
      canvasId,
      runId: run.id,
      status: 'running',
      aiTaskId: taskId,
      responsePayload: {
        projectId,
        mode: characterMode,
        characterName,
        entityId,
        voice: fallbackVoice,
        personality: fallbackPersonality,
        avatar: existingAvatar,
        fallbackAvatar,
        statusMessage: '正在启动角色任务…',
      },
    });
    const nodePatch: CanvasNodePatch = {
      nodeId,
      status: 'running',
      errorMessage: null,
      lastRunId: run.id,
    };
    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });
    return {
      run: runningRun || { ...run, status: 'running', aiTaskId: taskId },
      nodePatch,
      revision: updatedCanvas?.revision ?? canvas.revision,
    };
  }

  // Pure local CLI image generation (Codex image_gen / Antigravity image-generator)
  if (
    nodeData.nodeType === 'image' &&
    (descriptor.provider === 'codex' ||
      descriptor.provider === 'agy' ||
      (settings.runtimeMode === 'local-cli' &&
        settings.localImageProvider !== 'flow' &&
        descriptor.provider !== 'gflow'))
  ) {
    const mediaDescriptor = descriptor as CanvasMediaTaskDescriptor;
    const cliProvider: 'codex' | 'agy' =
      descriptor.provider === 'codex'
        ? 'codex'
        : descriptor.provider === 'agy'
          ? 'agy'
          : settings.localImageProvider === 'agy'
            ? 'agy'
            : 'codex';
    const target = resolveCanvasTargetMediaPath({
      canvas,
      settings,
      category: 'images',
      label: nodeData.title || '关键帧',
      runId: run.id,
      ext: '.png',
    });

    const rawImgPaths = [
      ...mediaDescriptor.inputs.imageInputs,
      ...mediaDescriptor.inputs.styleReferenceInputs,
      ...mediaDescriptor.inputs.omniReferenceInputs,
    ]
      .map((item) => resolveUpstreamInputRef(item, settings.outputDirRoot))
      .filter((p) => path.isAbsolute(p) && existsSync(p));

    const charByPath = new Map<string, string>();
    const rawCharPaths: string[] = [];
    for (const ch of mediaDescriptor.inputs.characterInputs) {
      const p =
        ch.avatarLocalPath ||
        (ch.avatarUrl
          ? resolveLocalMediaPathFromUrl(ch.avatarUrl, settings.outputDirRoot)
          : null);
      if (p && existsSync(p)) {
        rawCharPaths.push(p);
        charByPath.set(p, ch.characterName);
      }
    }

    const balancedPaths = selectBalancedImageReferences(
      rawImgPaths,
      rawCharPaths,
      3
    );
    const referenceImages: CliImageReference[] = balancedPaths.map((absPath) => {
      const charName = charByPath.get(absPath);
      if (charName) {
        return { absPath, role: 'character', label: charName };
      }
      if (rawImgPaths[0] === absPath) {
        return { absPath, role: 'scene' };
      }
      return { absPath, role: 'reference' };
    });

    const effectivePrompt = appendSceneContinuityDirectiveIfNeeded(
      mediaDescriptor.prompt,
      rawImgPaths.length > 0
    );

    const task = submitCliImageAsyncTask({
      provider: cliProvider,
      prompt: effectivePrompt,
      aspectRatio: nodeData.aspectRatio || '16:9',
      resolution: String(nodeData.resolution || '1K'),
      referenceImages,
      targetAbsPath: target.absPath,
      codexCliPath: settings.codexCliPath,
      codexModel: settings.codexDefaultModel,
      codexTimeoutSec: settings.codexTimeoutSec,
      agyCliPath: settings.agyCliPath,
      agyModel: settings.agyDefaultModel,
      agyTimeoutSec: settings.agyTimeoutSec,
      outputRoot: settings.outputDirRoot,
    });

    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId: run.id,
      status: 'running',
      aiTaskId: task.taskId,
      responsePayload: {
        cliProvider,
        targetAbsPath: target.absPath,
        targetUrl: target.url,
        targetKey: target.key,
        referenceCount: referenceImages.length,
        statusMessage: task.statusMessage,
      },
    });
    const nodePatch: CanvasNodePatch = {
      nodeId,
      status: 'running',
      errorMessage: null,
      lastRunId: run.id,
      lastScene: mediaDescriptor.scene,
      costCredits: 0,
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

  // Standalone local TTS (zero Google Flow / gflow CLI dependency)
  if (
    nodeData.nodeType === 'audio' &&
    (descriptor.provider === 'local' || settings.runtimeMode === 'local-cli')
  ) {
    const mediaDescriptor = descriptor as CanvasMediaTaskDescriptor;
    const target = resolveCanvasTargetMediaPath({
      canvas,
      settings,
      category: 'audio',
      label: nodeData.title || '旁白配音',
      runId: run.id,
      ext: '.mp3',
    });
    try {
      const ttsRes = await synthesizeLocalTts({
        text: mediaDescriptor.prompt,
        voice: nodeData.voice || 'zh-CN-XiaoxiaoNeural',
        rate: nodeData.speechRate || '+0%',
        pitch: nodeData.speechPitch || '+0Hz',
        outFileAbs: target.absPath,
      });
      const info = await stat(target.absPath);
      const durationSec = await probeMediaDurationSec(target.absPath);
      const media = createGeneratedMedia(target.url, 'audio', {
        assetId: target.key,
        mimeType: 'audio/mpeg',
        size: info.size,
        durationSec,
        localPath: target.absPath,
      });
      const completedAt = nowIso();
      const updatedRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'success',
        outputAsset: media,
        costCredits: 0,
        finishedAt: completedAt,
        responsePayload: { ttsEngine: ttsRes.engine, statusMessage: '本地配音完成' },
      });
      const nodePatch: CanvasNodePatch = {
        nodeId,
        status: 'success',
        errorMessage: null,
        lastRunId: run.id,
        lastCompletedAt: completedAt,
        lastScene: mediaDescriptor.scene,
        costCredits: 0,
        audio: media,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return {
        run: updatedRun || { ...run, status: 'success', finishedAt: completedAt },
        nodePatch,
        revision: updatedCanvas?.revision ?? canvas.revision,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'local_tts_failed',
        errorMessage: msg,
        finishedAt: nowIso(),
      });
      await applyLocalCanvasNodePatch({
        canvasId,
        patch: { nodeId, status: 'error', errorMessage: msg, lastRunId: run.id },
      });
      throw err;
    }
  }

  // Standalone local FFmpeg video assembly in local-cli mode (zero Google Flow / gflow CLI dependency)
  if (
    settings.runtimeMode === 'local-cli' &&
    nodeData.nodeType === 'video' &&
    (descriptor.publicModel === 'gflow-video-assemble' ||
      nodeData.referenceMode === 'video_assemble')
  ) {
    const mediaDescriptor = descriptor as CanvasMediaTaskDescriptor;
    const videoNode = nodeData as CanvasVideoNodeData;
    const clips = mediaDescriptor.inputs.videoInputs
      .map((item) => resolveUpstreamInputRef(item, settings.outputDirRoot))
      .filter((p) => path.isAbsolute(p) && existsSync(p));
    if (clips.length === 0) {
      throw new Error('请先连接至少一段已生成的上游视频再进行拼接。');
    }

    const target = resolveCanvasTargetMediaPath({
      canvas,
      settings,
      category: 'final',
      label: nodeData.title || '最终成片',
      runId: run.id,
      ext: '.mp4',
    });
    const assembleOpts = normalizeCanvasAssembleOptions(videoNode.assembleOptions);
    const firstAudio = mediaDescriptor.inputs.audioInputs[0];
    const voiceoverAbs = firstAudio
      ? resolveUpstreamInputRef(firstAudio, settings.outputDirRoot)
      : null;
    const voiceoverText =
      (typeof firstAudio?.prompt === 'string' && firstAudio.prompt.trim()) || '';
    const musicAbs = assembleOpts.musicUrl
      ? resolveLocalMediaPathFromUrl(assembleOpts.musicUrl, settings.outputDirRoot)
      : null;

    const taskId = `localasm-${randomUUID()}`;
    const rec: LocalAssembleTaskRecord = {
      status: 'running',
      absPath: target.absPath,
      url: target.url,
      key: target.key,
      statusMessage: '正在执行本地 FFmpeg 剪辑拼接（免 Flow）…',
      error: null,
    };
    const asmReg = getLocalAssembleRegistry();
    pruneFinishedMapEntries(asmReg, { maxFinished: 20, ttlMs: 30 * 60 * 1000 });
    asmReg.set(taskId, rec);

    void (async () => {
      let ttsDir: string | null = null;
      try {
        await mkdir(path.dirname(target.absPath), { recursive: true });
        const muteVoiceover = assembleOpts.mixPreset === 'dialogue_original';
        let voiceLines: VoiceLineInput[] = [];
        if (
          !muteVoiceover &&
          assembleOpts.voiceoverSync !== 'whole' &&
          voiceoverText &&
          clips.length >= 2
        ) {
          try {
            const rawDurations = await Promise.all(
              clips.map((c) => probeVideoDuration(c))
            );
            const keptDurations = rawDurations.map((d) => {
              const raw = Math.max(0.1, d || 1);
              const canTrim =
                raw > assembleOpts.trimHeadSec + assembleOpts.trimTailSec + 0.8;
              return canTrim
                ? raw - assembleOpts.trimHeadSec - assembleOpts.trimTailSec
                : raw;
            });
            const timeline = computeShotTimeline(
              keptDurations,
              assembleOpts.transition,
              assembleOpts.transitionDuration
            );
            const lines = splitNarrationAcrossShots(voiceoverText, clips.length);
            if (lines.some(Boolean)) {
              ttsDir = await mkdtemp(path.join(os.tmpdir(), 'vs-localvo-'));
              const built: VoiceLineInput[] = [];
              for (let i = 0; i < lines.length; i++) {
                const line = lines[i]?.trim();
                if (!line) continue;
                rec.statusMessage = `正在本地合成第 ${i + 1}/${lines.length} 镜旁白…`;
                const outAudio = path.join(ttsDir, `line-${i}.mp3`);
                await synthesizeLocalTts({
                  text: line,
                  voice: firstAudio?.voice || 'zh-CN-XiaoxiaoNeural',
                  rate: firstAudio?.speechRate || '+0%',
                  pitch: firstAudio?.speechPitch || '+0Hz',
                  outFileAbs: outAudio,
                });
                const win = timeline.windows[i];
                const startSec = win.soloStart + (i === 0 ? 0.35 : 0.2);
                const maxDurationSec = Math.max(1.2, win.soloEnd - startSec - 0.15);
                built.push({ file: outAudio, startSec, maxDurationSec, text: line });
              }
              voiceLines = built;
            }
          } catch {
            voiceLines = [];
          }
        }

        rec.statusMessage = '正在合成视频转场、字幕与响度…';
        const assembled = await assembleVideosWithFfmpeg({
          clips,
          outFile: target.absPath,
          music: musicAbs && existsSync(musicAbs) ? musicAbs : null,
          voiceover:
            muteVoiceover || voiceLines.length > 0
              ? null
              : voiceoverAbs && existsSync(voiceoverAbs)
                ? voiceoverAbs
                : null,
          voiceLines:
            !muteVoiceover && voiceLines.length > 0 ? voiceLines : undefined,
          voiceoverText: muteVoiceover ? null : voiceoverText || null,
          subtitleStyle: muteVoiceover ? 'none' : assembleOpts.subtitleStyle,
          transition: assembleOpts.transition,
          transitionDuration: assembleOpts.transitionDuration,
          motionPreset: assembleOpts.motionPreset,
          clipVolume: assembleOpts.clipVolume,
          musicVolume: assembleOpts.musicVolume,
          normalizeLoudness: assembleOpts.normalizeLoudness,
          removeWatermark: false,
          trimHeadSec: assembleOpts.trimHeadSec,
          trimTailSec: assembleOpts.trimTailSec,
          endHoldSec: assembleOpts.endHoldSec,
        });
        const info = await stat(assembled.outputFile);
        rec.durationSec = assembled.durationSec;
        rec.size = info.size;
        rec.status = 'completed';
        rec.statusMessage = `成片剪辑完成（${assembled.durationSec.toFixed(1)}s）`;
      } catch (err) {
        rec.status = 'failed';
        rec.error = err instanceof Error ? err.message : String(err);
        rec.statusMessage = rec.error;
      } finally {
        if (ttsDir) await rm(ttsDir, { recursive: true, force: true }).catch(() => {});
      }
    })();

    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId: run.id,
      status: 'running',
      aiTaskId: taskId,
      responsePayload: { statusMessage: rec.statusMessage },
    });
    const nodePatch: CanvasNodePatch = {
      nodeId,
      status: 'running',
      errorMessage: null,
      lastRunId: run.id,
      lastScene: mediaDescriptor.scene,
      costCredits: 0,
    };
    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });
    return {
      run: nextRun || { ...run, status: 'running', aiTaskId: taskId },
      nodePatch,
      revision: updatedCanvas?.revision ?? canvas.revision,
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
        settings,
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
        runtimeMode: settings.runtimeMode,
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

  // ComfyUI native API (local SSH tunnel / Colab MiniMax H3) execution path
  if (descriptor.provider === 'comfyui') {
    const mediaDescriptor = descriptor as CanvasMediaTaskDescriptor;
    const baseUrl = settings.comfyuiBaseUrl?.trim();
    if (!baseUrl) {
      const msg =
        '尚未配置 ComfyUI 隧道地址，请先在「设置 → 视频生成引擎」填写地址（如 http://127.0.0.1:8188）。';
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'comfyui_missing_url',
        errorMessage: msg,
        finishedAt: nowIso(),
      });
      await applyLocalCanvasNodePatch({
        canvasId,
        patch: { nodeId, status: 'error', errorMessage: msg, lastRunId: run.id },
      });
      throw new Error(msg);
    }

    let extractedLastFramePath: string | null = null;
    try {
      const videoNode = nodeData as CanvasVideoNodeData;
      const hasUpstreamImages = mediaDescriptor.inputs.imageInputs.length > 0;
      const hasUpstreamVideos = mediaDescriptor.inputs.videoInputs.length > 0;
      const shouldChainFromVideo = !hasUpstreamImages && hasUpstreamVideos;
      const useI2vWorkflow = hasUpstreamImages || shouldChainFromVideo;
      const preferredKind = useI2vWorkflow ? 'i2v' : 't2v';
      const workflow = await readComfyWorkflow(preferredKind);
      if (!workflow) {
        const hasOther = Boolean(
          await readComfyWorkflow(useI2vWorkflow ? 't2v' : 'i2v')
        );
        const msg = hasOther
          ? useI2vWorkflow
            ? '当前节点连接了首帧图或上游视频，但尚未上传 ComfyUI 图生视频（I2V）API 工作流 JSON。请在「设置 → 视频生成引擎 → ComfyUI」上传 I2V 工作流。'
            : '当前节点未连接首帧图，且尚未上传 ComfyUI 文生视频（T2V）API 工作流 JSON。请在设置中上传 T2V 工作流，或先连接上游关键帧图片节点。'
          : '尚未上传 ComfyUI API 工作流 JSON，请先打开「设置 → 视频生成引擎 → ComfyUI」上传从 ComfyUI 导出的 API 格式工作流。';
        throw new Error(msg);
      }

      let firstFrameName: string | null = null;
      let lastFrameName: string | null = null;
      if (hasUpstreamImages) {
        const firstRef = resolveUpstreamInputRef(
          mediaDescriptor.inputs.imageInputs[0],
          settings.outputDirRoot
        );
        if (firstRef) {
          firstFrameName = await uploadImageToComfy(
            baseUrl,
            settings.comfyuiAuthToken,
            firstRef
          );
        }
        if (
          mediaDescriptor.inputs.imageInputs.length >= 2 &&
          videoNode.referenceMode !== 'first_frame'
        ) {
          const lastRef = resolveUpstreamInputRef(
            mediaDescriptor.inputs.imageInputs[1],
            settings.outputDirRoot
          );
          if (lastRef) {
            lastFrameName = await uploadImageToComfy(
              baseUrl,
              settings.comfyuiAuthToken,
              lastRef
            );
          }
        }
      } else if (shouldChainFromVideo) {
        const prevVideo =
          mediaDescriptor.inputs.videoInputs[
            mediaDescriptor.inputs.videoInputs.length - 1
          ];
        const prevVideoRef = resolveUpstreamInputRef(
          prevVideo,
          settings.outputDirRoot
        );
        if (prevVideoRef && path.isAbsolute(prevVideoRef)) {
          extractedLastFramePath =
            await extractLastStableFrameFromVideo(prevVideoRef);
          firstFrameName = await uploadImageToComfy(
            baseUrl,
            settings.comfyuiAuthToken,
            extractedLastFramePath
          );
        }
      }

      const parsedDur = Number(videoNode.duration);
      const durationSec =
        Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : null;
      const submittedPrompt = prepareComfyVideoPrompt({
        rawPrompt: mediaDescriptor.prompt,
        nodePrompt: videoNode.prompt,
        workflow,
        hasFirstFrame: Boolean(firstFrameName),
        hasLastFrame: Boolean(lastFrameName),
        durationSec,
      });
      const injected = injectComfyWorkflowInputs(workflow, {
        prompt: submittedPrompt,
        negativePrompt: settings.comfyuiNegativePrompt,
        firstFrameName,
        lastFrameName,
        aspectRatio: videoNode.aspectRatio || '16:9',
        durationSec,
        resolution: videoNode.resolution || null,
        qualityMode: settings.comfyuiQualityMode,
        promptNodeId: settings.comfyuiPromptNodeId || null,
        imageNodeId: settings.comfyuiImageNodeId || null,
        endImageNodeId: settings.comfyuiEndImageNodeId || null,
      });

      const { promptId } = await submitComfyPrompt(
        baseUrl,
        settings.comfyuiAuthToken,
        injected
      );

      registerComfyPromptTask({
        baseUrl,
        authToken: settings.comfyuiAuthToken,
        promptId,
        canvasId,
        nodeId,
        nodeTitle: videoNode.title || '视频节点',
      });

      const updatedRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'running',
        aiTaskId: `comfyui:${promptId}`,
        responsePayload: {
          comfyuiBaseUrl: baseUrl,
          comfyuiQualityMode: settings.comfyuiQualityMode,
          workflowKind: preferredKind,
          promptId,
          submittedPrompt,
          statusMessage:
            settings.comfyuiQualityMode === 'high'
              ? '已提交至 ComfyUI（20步高精），等待 GPU 渲染…'
              : '已提交至 ComfyUI，等待 GPU 渲染…',
        },
      });
      const nodePatch: CanvasNodePatch = {
        nodeId,
        status: 'running',
        errorMessage: null,
        lastRunId: run.id,
        lastScene: mediaDescriptor.scene,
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'comfyui_start_failed',
        errorMessage: msg,
        finishedAt: nowIso(),
      });
      await applyLocalCanvasNodePatch({
        canvasId,
        patch: { nodeId, status: 'error', errorMessage: msg, lastRunId: run.id },
      });
      throw err;
    } finally {
      if (extractedLastFramePath) {
        await unlink(extractedLastFramePath).catch(() => {});
      }
    }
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
    const persistedPatch =
      (run.status === 'success' || run.status === 'failed') &&
      run.responsePayload?.nodePatch &&
      typeof run.responsePayload.nodePatch === 'object'
        ? (run.responsePayload.nodePatch as CanvasNodePatch)
        : null;
    const latestCanvas = await findLocalCanvasDocumentById(canvasId);
    return {
      run,
      nodePatch: persistedPatch,
      revision: latestCanvas?.revision ?? null,
    };
  }

  if (run.provider === 'comfyui' && run.aiTaskId.startsWith('comfyui:')) {
    const promptId = run.aiTaskId.slice('comfyui:'.length);
    const baseUrl =
      typeof run.responsePayload?.comfyuiBaseUrl === 'string' &&
      run.responsePayload.comfyuiBaseUrl.trim()
        ? run.responsePayload.comfyuiBaseUrl.trim()
        : settings.comfyuiBaseUrl;

    try {
      const polled = await pollComfyPrompt(
        baseUrl,
        settings.comfyuiAuthToken,
        promptId
      );

      if (polled.status === 'failed') {
        unregisterComfyPromptTask(promptId);
        const finishedAt = nowIso();
        const nextRun = await updateLocalCanvasRun({
          canvasId,
          runId: run.id,
          status: 'failed',
          errorCode: 'comfyui_render_failed',
          errorMessage: polled.error,
          finishedAt,
        });
        const nodePatch: CanvasNodePatch = {
          nodeId: run.nodeId,
          status: 'error',
          errorMessage: polled.error,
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

      if (polled.status !== 'completed') {
        const nextRun = await updateLocalCanvasRun({
          canvasId,
          runId: run.id,
          status: 'running',
          responsePayload: {
            ...(run.responsePayload || {}),
            consecutivePollErrors: 0,
            firstPollErrorAt: null,
            statusMessage: polled.statusMessage,
          },
        });
        const latestCanvas = await findLocalCanvasDocumentById(canvasId);
        return {
          run: nextRun || run,
          nodePatch: null,
          revision: latestCanvas?.revision ?? null,
        };
      }

      const downloaded = await downloadComfyOutput(
        baseUrl,
        settings.comfyuiAuthToken,
        polled.outputFile
      );
      let savedUrl: string;
      let savedKey: string;
      let savedAbsPath: string;
      if (settings.runtimeMode === 'local-cli') {
        const latestCanvasForPath = await findLocalCanvasDocumentById(canvasId);
        const targetNode = latestCanvasForPath
          ? getCanvasNodeById(latestCanvasForPath.graph, run.nodeId)
          : null;
        const targetTitle = targetNode
          ? normalizeCanvasNodeData(targetNode.type, targetNode.data).title
          : '分镜视频';
        const target = resolveCanvasTargetMediaPath({
          canvas: latestCanvasForPath || { id: canvasId, title: canvasId },
          settings,
          category: 'videos',
          label: targetTitle || '分镜视频',
          runId: run.id,
          ext: downloaded.ext,
        });
        await mkdir(path.dirname(target.absPath), { recursive: true });
        await writeFile(target.absPath, new Uint8Array(downloaded.buffer));
        savedUrl = target.url;
        savedKey = target.key;
        savedAbsPath = target.absPath;
      } else {
        const saved = await saveLocalMediaBuffer({
          buffer: new Uint8Array(downloaded.buffer),
          category: 'videos',
          ext: downloaded.ext,
        });
        savedUrl = saved.url;
        savedKey = saved.key;
        savedAbsPath = saved.absPath;
      }
      const durationSec = await probeMediaDurationSec(savedAbsPath);
      const media = createGeneratedMedia(savedUrl, 'video', {
        assetId: savedKey,
        mimeType:
          downloaded.ext === 'webm'
            ? 'video/webm'
            : downloaded.ext === 'mov'
              ? 'video/quicktime'
              : 'video/mp4',
        size: downloaded.buffer.byteLength,
        durationSec,
        localPath: savedAbsPath,
      });
      const completedAt = nowIso();
      unregisterComfyPromptTask(promptId);
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'success',
        outputAsset: media,
        costCredits: 0,
        finishedAt: completedAt,
        responsePayload: {
          ...(run.responsePayload || {}),
          outputFile: polled.outputFile,
          statusMessage: 'ComfyUI 视频生成完成',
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
        video: media,
        videoHistory: [media],
        selectedVideoIndex: 0,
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
    } catch (err) {
      const prevPayload = (run.responsePayload || {}) as Record<string, unknown>;
      const prevCount =
        typeof prevPayload.consecutivePollErrors === 'number' &&
        Number.isFinite(prevPayload.consecutivePollErrors)
          ? prevPayload.consecutivePollErrors
          : 0;
      const firstErrAt =
        typeof prevPayload.firstPollErrorAt === 'number' &&
        Number.isFinite(prevPayload.firstPollErrorAt)
          ? prevPayload.firstPollErrorAt
          : Date.now();
      const nextCount = prevCount + 1;
      const elapsedMs = Date.now() - firstErrAt;

      if (
        isTransientComfyNetworkError(err) &&
        nextCount < 30 &&
        elapsedMs < 240_000
      ) {
        const nextRun = await updateLocalCanvasRun({
          canvasId,
          runId: run.id,
          status: 'running',
          responsePayload: {
            ...prevPayload,
            consecutivePollErrors: nextCount,
            firstPollErrorAt: firstErrAt,
            statusMessage: `ComfyUI 隧道短暂波动，正在等待重连恢复（第 ${nextCount} 次重试，云端继续渲染中）…`,
          },
        });
        const latestCanvas = await findLocalCanvasDocumentById(canvasId);
        return {
          run: nextRun || run,
          nodePatch: null,
          revision: latestCanvas?.revision ?? null,
        };
      }

      unregisterComfyPromptTask(promptId);
      const msg = err instanceof Error ? err.message : String(err);
      const finishedAt = nowIso();
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'comfyui_poll_failed',
        errorMessage: msg,
        finishedAt,
      });
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: 'error',
        errorMessage: msg,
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
  }

  if (run.aiTaskId.startsWith('char-')) {
    const payload = (run.responsePayload || {}) as Record<string, unknown>;
    const projectId =
      typeof payload.projectId === 'string' ? payload.projectId : '';
    const characterMode =
      payload.mode === 'existing' ? 'existing' : 'create';
    const characterName =
      typeof payload.characterName === 'string' ? payload.characterName : '';
    const existingAvatar =
      payload.avatar && typeof payload.avatar === 'object'
        ? (payload.avatar as CanvasNodeMedia)
        : null;
    const fallbackAvatar =
      payload.fallbackAvatar && typeof payload.fallbackAvatar === 'object'
        ? (payload.fallbackAvatar as { url: string; localPath?: string | null })
        : null;
    const fallbackVoice =
      typeof payload.voice === 'string' ? payload.voice : '';
    const fallbackPersonality =
      typeof payload.personality === 'string' ? payload.personality : '';

    const polled = pollCharacterAsyncTask(run.aiTaskId);
    if (!polled) {
      if (projectId && characterName) {
        const client = new GflowClient(settings);
        const list = await client
          .listCharacters(projectId, { useCache: false, syncThumbnails: true })
          .catch(() => [] as GflowCharacter[]);
        const recovered = findMatchingCharacter(list, { characterName });
        if (recovered) {
          const completedAt = nowIso();
          const nodePatch = buildCharacterCompletionPatch({
            nodeId: run.nodeId,
            runId: run.id,
            completedAt,
            projectId,
            characterMode,
            resolvedChar: recovered,
            existingAvatar,
            fallbackAvatar,
            fallbackVoice,
            fallbackPersonality,
          });
          const nextRun = await updateLocalCanvasRun({
            canvasId,
            runId: run.id,
            status: 'success',
            costCredits: 0,
            finishedAt: completedAt,
            responsePayload: {
              ...payload,
              character: recovered,
              nodePatch,
            },
          });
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
      }
      const finishedAt = nowIso();
      const message = '角色任务记录已失效（可能服务已重启），请重新运行节点。';
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: 'error',
        errorMessage: message,
        lastRunId: run.id,
      };
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'task_not_found',
        errorMessage: message,
        finishedAt,
        responsePayload: { ...payload, nodePatch },
      });
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return {
        run: nextRun || { ...run, status: 'failed', errorMessage: message, finishedAt },
        nodePatch,
        revision: updatedCanvas?.revision ?? null,
      };
    }

    if (polled.status === 'running') {
      return {
        run: {
          ...run,
          responsePayload: {
            ...payload,
            statusMessage: polled.statusMessage,
          },
        },
        nodePatch: null,
        revision: null,
      };
    }

    if (polled.status === 'canceled') {
      const finishedAt = nowIso();
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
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

    if (polled.status === 'failed' || !polled.character) {
      const fresh = await findLocalCanvasRun({ canvasId, runId: run.id });
      if (fresh && fresh.status !== 'running') {
        const persistedPatch =
          fresh.responsePayload?.nodePatch &&
          typeof fresh.responsePayload.nodePatch === 'object'
            ? (fresh.responsePayload.nodePatch as CanvasNodePatch)
            : null;
        const latestCanvas = await findLocalCanvasDocumentById(canvasId);
        return {
          run: fresh,
          nodePatch: persistedPatch,
          revision: latestCanvas?.revision ?? null,
        };
      }
      const finishedAt = nowIso();
      const message = polled.error || '角色创建失败';
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: 'error',
        errorMessage: message,
        lastRunId: run.id,
      };
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId: run.id,
        status: 'failed',
        errorCode: 'character_failed',
        errorMessage: message,
        finishedAt,
        responsePayload: { ...payload, nodePatch },
      });
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return {
        run: nextRun || { ...run, status: 'failed', errorMessage: message, finishedAt },
        nodePatch,
        revision: updatedCanvas?.revision ?? null,
      };
    }

    const fresh = await findLocalCanvasRun({ canvasId, runId: run.id });
    if (fresh && fresh.status === 'success') {
      const persistedPatch =
        fresh.responsePayload?.nodePatch &&
        typeof fresh.responsePayload.nodePatch === 'object'
          ? (fresh.responsePayload.nodePatch as CanvasNodePatch)
          : null;
      const latestCanvas = await findLocalCanvasDocumentById(canvasId);
      return {
        run: fresh,
        nodePatch: persistedPatch,
        revision: latestCanvas?.revision ?? null,
      };
    }

    const completedAt = nowIso();
    const nodePatch = buildCharacterCompletionPatch({
      nodeId: run.nodeId,
      runId: run.id,
      completedAt,
      projectId,
      characterMode,
      resolvedChar: polled.character,
      existingAvatar,
      fallbackAvatar,
      fallbackVoice,
      fallbackPersonality,
    });
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId: run.id,
      status: 'success',
      costCredits: 0,
      finishedAt: completedAt,
      responsePayload: {
        ...payload,
        character: polled.character,
        nodePatch,
      },
    });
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

  if (run.aiTaskId?.startsWith('cliimg-')) {
    const polled = pollCliImageAsyncTask(run.aiTaskId);
    const payload = (run.responsePayload || {}) as Record<string, unknown>;
    if (!polled) {
      const finishedAt = nowIso();
      const message = '本地 CLI 生图任务记录已失效（可能服务已重启），请重新运行节点。';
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
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return { run: nextRun || run, nodePatch, revision: updatedCanvas?.revision ?? null };
    }
    if (polled.status === 'running') {
      return {
        run: {
          ...run,
          responsePayload: { ...payload, statusMessage: polled.statusMessage },
        },
        nodePatch: null,
        revision: null,
      };
    }
    const finishedAt = polled.finishedAt || nowIso();
    if (polled.status !== 'completed' || !polled.savedPath) {
      const msg = polled.error || '本地 CLI 生图失败';
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: polled.status === 'canceled' ? 'canceled' : 'failed',
        errorCode: polled.status === 'canceled' ? 'canceled' : 'cli_image_failed',
        errorMessage: msg,
        finishedAt,
      });
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: polled.status === 'canceled' ? 'idle' : 'error',
        errorMessage: polled.status === 'canceled' ? null : msg,
        lastRunId: run.id,
        lastCompletedAt: finishedAt,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return { run: nextRun || run, nodePatch, revision: updatedCanvas?.revision ?? null };
    }
    const info = await stat(polled.savedPath).catch(() => null);
    const mediaUrl = String(payload.targetUrl || '');
    const mediaKey = String(payload.targetKey || '');
    const media = createGeneratedMedia(mediaUrl, 'image', {
      assetId: mediaKey || undefined,
      size: info?.size,
      localPath: polled.savedPath,
    });
    const isCharRun = run.nodeType === 'character';
    const charName = String(payload.characterName || '角色');
    const nodePatch: CanvasNodePatch = isCharRun
      ? {
          nodeId: run.nodeId,
          status: 'success',
          errorMessage: null,
          lastRunId: run.id,
          lastCompletedAt: finishedAt,
          lastScene: run.scene,
          costCredits: 0,
          characterMode: 'existing',
          characterName: charName,
          entityId: `local:${charName}`,
          avatar: media,
        }
      : {
          nodeId: run.nodeId,
          status: 'success',
          errorMessage: null,
          lastRunId: run.id,
          lastCompletedAt: finishedAt,
          lastScene: run.scene,
          costCredits: 0,
          image: media,
          imageOutputs: [media],
          selectedImageIndex: 0,
        };
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId,
      status: 'success',
      outputAsset: media,
      costCredits: 0,
      finishedAt,
      responsePayload: { ...payload, durationSeconds: polled.durationSeconds, statusMessage: '生成完成' },
    });
    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });
    return { run: nextRun || run, nodePatch, revision: updatedCanvas?.revision ?? null };
  }

  if (run.aiTaskId?.startsWith('localasm-')) {
    const rec = getLocalAssembleRegistry().get(run.aiTaskId);
    if (!rec) {
      const finishedAt = nowIso();
      const msg = '本地剪辑任务记录已失效，请重试。';
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: 'failed',
        errorCode: 'task_not_found',
        errorMessage: msg,
        finishedAt,
      });
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: 'error',
        errorMessage: msg,
        lastRunId: run.id,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return { run: nextRun || run, nodePatch, revision: updatedCanvas?.revision ?? null };
    }
    if (rec.status === 'running') {
      return {
        run: {
          ...run,
          responsePayload: { ...(run.responsePayload || {}), statusMessage: rec.statusMessage },
        },
        nodePatch: null,
        revision: null,
      };
    }
    const finishedAt = nowIso();
    if (rec.status === 'failed') {
      const msg = rec.error || '本地剪辑失败';
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: 'failed',
        errorCode: 'local_assemble_failed',
        errorMessage: msg,
        finishedAt,
      });
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: 'error',
        errorMessage: msg,
        lastRunId: run.id,
      };
      const updatedCanvas = await applyLocalCanvasNodePatch({
        canvasId,
        patch: nodePatch,
      });
      return { run: nextRun || run, nodePatch, revision: updatedCanvas?.revision ?? null };
    }
    const media = createGeneratedMedia(rec.url, 'video', {
      assetId: rec.key,
      mimeType: 'video/mp4',
      size: rec.size,
      durationSec: rec.durationSec,
      localPath: rec.absPath,
    });
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId,
      status: 'success',
      outputAsset: media,
      costCredits: 0,
      finishedAt,
      responsePayload: { ...(run.responsePayload || {}), statusMessage: rec.statusMessage },
    });
    const nodePatch: CanvasNodePatch = {
      nodeId: run.nodeId,
      status: 'success',
      errorMessage: null,
      lastRunId: run.id,
      lastCompletedAt: finishedAt,
      lastScene: run.scene,
      costCredits: 0,
      video: media,
      videoHistory: [media],
      selectedVideoIndex: 0,
    };
    const updatedCanvas = await applyLocalCanvasNodePatch({
      canvasId,
      patch: nodePatch,
    });
    return { run: nextRun || run, nodePatch, revision: updatedCanvas?.revision ?? null };
  }

  if (run.provider === 'codex' && run.aiTaskId?.startsWith('codex-')) {
    const polled = pollCodexAsyncTask(run.aiTaskId);
    if (!polled) {
      const finishedAt = nowIso();
      const message = 'Codex CLI 任务记录已失效（可能服务已重启），请重新运行节点。';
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
        run: {
          ...run,
          responsePayload: {
            ...(run.responsePayload || {}),
            statusMessage: polled.statusMessage,
          },
        },
        nodePatch: null,
        revision: null,
      };
    }
    const finishedAt = polled.finishedAt || nowIso();
    if (polled.status !== 'completed' || !polled.text) {
      const msg = polled.error || 'Codex CLI 执行失败';
      const nextRun = await updateLocalCanvasRun({
        canvasId,
        runId,
        status: polled.status === 'canceled' ? 'canceled' : 'failed',
        errorCode: polled.status === 'canceled' ? 'canceled' : 'codex_failed',
        errorMessage: msg,
        finishedAt,
      });
      const nodePatch: CanvasNodePatch = {
        nodeId: run.nodeId,
        status: polled.status === 'canceled' ? 'idle' : 'error',
        errorMessage: polled.status === 'canceled' ? null : msg,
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
    const nextRun = await updateLocalCanvasRun({
      canvasId,
      runId,
      status: 'success',
      costCredits: 0,
      finishedAt,
      responsePayload: {
        ...(run.responsePayload || {}),
        usage: polled.usage,
        durationSeconds: polled.durationSeconds,
      },
    });
    const nodePatch: CanvasNodePatch = {
      nodeId: run.nodeId,
      status: 'success',
      errorMessage: null,
      lastRunId: run.id,
      lastCompletedAt: finishedAt,
      lastScene: run.scene,
      costCredits: 0,
      plainText: polled.text,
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

  if (run.provider === 'agy' && !run.aiTaskId?.startsWith('cliimg-')) {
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
      (run.responsePayload?.gflowTransport as 'flow-mcp' | 'mcp' | 'cli' | undefined) ||
      (run.aiTaskId.startsWith('flowmcp:')
        ? 'flow-mcp'
        : run.aiTaskId.startsWith('cli-')
          ? 'cli'
          : 'mcp');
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
      settings,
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

function buildCharacterCompletionPatch({
  nodeId,
  runId,
  completedAt,
  projectId,
  characterMode,
  resolvedChar,
  existingAvatar,
  fallbackAvatar,
  fallbackVoice,
  fallbackPersonality,
}: {
  nodeId: string;
  runId: string;
  completedAt: string;
  projectId: string;
  characterMode: 'existing' | 'create';
  resolvedChar: GflowCharacter;
  existingAvatar?: CanvasNodeMedia | null;
  fallbackAvatar?: { url: string; localPath?: string | null } | null;
  fallbackVoice?: string;
  fallbackPersonality?: string;
}): CanvasNodePatch {
  const avatarMedia: CanvasNodeMedia | null =
    existingAvatar?.url && existingAvatar.source === 'uploaded'
      ? existingAvatar
      : resolvedChar.thumbnailUrl
        ? createGeneratedMedia(resolvedChar.thumbnailUrl, 'image', {
            localPath: resolvedChar.thumbnailLocalPath || null,
          })
        : existingAvatar?.url
          ? existingAvatar
          : fallbackAvatar?.url
            ? createGeneratedMedia(fallbackAvatar.url, 'image', {
                localPath: fallbackAvatar.localPath || null,
              })
            : null;

  return {
    nodeId,
    status: 'success',
    errorMessage: null,
    lastRunId: runId,
    lastCompletedAt: completedAt,
    lastScene: 'character-create',
    costCredits: 0,
    characterMode,
    characterName: resolvedChar.displayName,
    entityId: resolvedChar.entityId,
    flowProjectId: projectId,
    thumbnailMediaId: resolvedChar.thumbnailMediaId,
    avatar: avatarMedia,
    voice: resolvedChar.voice || fallbackVoice || '',
    personality: resolvedChar.personality || fallbackPersonality || '',
  };
}

function findMatchingCharacter(
  list: GflowCharacter[],
  params: { entityId?: string | null; characterName?: string | null }
): GflowCharacter | undefined {
  const wantId = (params.entityId || '').trim();
  const wantName = (params.characterName || '').trim().toLowerCase();
  return list.find(
    (ch) =>
      (wantId && ch.entityId === wantId) ||
      (wantName && ch.displayName.trim().toLowerCase() === wantName)
  );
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
    const latestCanvas = await findLocalCanvasDocumentById(canvasId);
    return {
      run,
      nodePatch: null,
      revision: latestCanvas?.revision ?? null,
    };
  }

  if (run.aiTaskId?.startsWith('cliimg-')) {
    cancelCliImageAsyncTask(run.aiTaskId);
  } else if (run.provider === 'agy' && run.aiTaskId) {
    cancelAgyAsyncTask(run.aiTaskId);
  } else if (run.provider === 'codex' && run.aiTaskId?.startsWith('codex-')) {
    cancelCodexAsyncTask(run.aiTaskId);
  }

  if (run.provider === 'comfyui' && run.aiTaskId?.startsWith('comfyui:')) {
    const promptId = run.aiTaskId.slice('comfyui:'.length);
    const baseUrl =
      typeof run.responsePayload?.comfyuiBaseUrl === 'string' &&
      run.responsePayload.comfyuiBaseUrl.trim()
        ? run.responsePayload.comfyuiBaseUrl.trim()
        : settings.comfyuiBaseUrl;
    if (baseUrl) {
      await cancelComfyPrompt(baseUrl, settings.comfyuiAuthToken, promptId).catch(
        () => undefined
      );
    }
    unregisterComfyPromptTask(promptId);
  } else if (run.aiTaskId?.startsWith('char-')) {
    cancelCharacterAsyncTask(run.aiTaskId);
  } else if (run.provider === 'gflow' && run.aiTaskId) {
    const client = new GflowClient(settings);
    const transport =
      (run.responsePayload?.gflowTransport as 'flow-mcp' | 'mcp' | 'cli' | undefined) ||
      (run.aiTaskId.startsWith('flowmcp:')
        ? 'flow-mcp'
        : run.aiTaskId.startsWith('cli-')
          ? 'cli'
          : 'mcp');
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
