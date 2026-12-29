import { AIMediaType, AITaskStatus } from '@/extensions/ai/types';
import type { AICreditScene } from '@/shared/lib/ai-credit-rules';
import {
  shouldSendCanvasVideoAspectRatio,
  shouldSendCanvasVideoDuration,
  shouldSendCanvasVideoResolution,
} from '@/shared/lib/canvas/model-options';
import {
  CanvasAudioNodeData,
  CanvasCharacterInputMode,
  CanvasCharacterNodeData,
  CanvasCharacterScene,
  CanvasExecutionScene,
  CanvasImageNodeData,
  CanvasNodeData,
  CanvasNodeStatus,
  CanvasNodeType,
  CanvasNoteNodeData,
  CanvasRunStatus,
  CanvasTextNodeData,
  CanvasTextScene,
  CanvasVideoNodeData,
  getCanvasNodeById,
  normalizeCanvasNodeData,
  SerializedCanvasGraph,
} from '@/shared/lib/canvas/types';
import { resolvePublicModelRoute } from '@/shared/services/public-ai-models';

export interface ResolvedCanvasNodeInputs {
  textInputs: Array<{
    nodeId: string;
    text: string;
  }>;
  imageInputs: Array<{
    nodeId: string;
    url: string;
    flowMediaId?: string | null;
    flowProjectId?: string | null;
    localPath?: string | null;
  }>;
  styleReferenceInputs: Array<{
    nodeId: string;
    url: string;
    flowMediaId?: string | null;
    flowProjectId?: string | null;
    localPath?: string | null;
  }>;
  omniReferenceInputs: Array<{
    nodeId: string;
    url: string;
    flowMediaId?: string | null;
    flowProjectId?: string | null;
    localPath?: string | null;
  }>;
  videoInputs: Array<{
    nodeId: string;
    title?: string;
    url: string;
    durationSec?: number;
    flowMediaId?: string | null;
    flowProjectId?: string | null;
    localPath?: string | null;
  }>;
  audioInputs: Array<{
    nodeId: string;
    title?: string;
    url: string;
    durationSec?: number;
    localPath?: string | null;
    prompt?: string | null;
    voice?: string | null;
    speechRate?: string | null;
    speechPitch?: string | null;
    inputMode?: 'generate' | 'upload';
  }>;
  characterInputs: Array<{
    nodeId: string;
    characterName: string;
    entityId: string | null;
    flowProjectId?: string | null;
    avatarUrl?: string | null;
    avatarLocalPath?: string | null;
    description?: string | null;
  }>;
}

type CanvasExecutionBuildErrorCode =
  | 'node_not_found'
  | 'unsupported_input_type'
  | 'prompt_required'
  | 'invalid_model'
  | 'scene_not_supported'
  | 'invalid_scene';

type CanvasExecutionBuildError = {
  ok: false;
  code: CanvasExecutionBuildErrorCode;
  message: string;
};

export type CanvasMediaTaskDescriptor = {
  kind: 'media';
  mediaType: AIMediaType.IMAGE | AIMediaType.VIDEO | AIMediaType.AUDIO;
  publicModel: string;
  provider: string;
  model: string;
  scene: AICreditScene;
  prompt: string;
  options: Record<string, unknown>;
  inputs: ResolvedCanvasNodeInputs;
};

function isMidjourneyCanvasImageModel(model: string): boolean {
  return model === 'midjourney-v7';
}

function isArkCanvasVideoModel(model: string): boolean {
  return (
    model === 'seedance-2-ark' ||
    model === 'seedance-2-fast-ark' ||
    model === 'seedance-2-mini-ark'
  );
}

function isKieSeedanceCanvasVideoModel(model: string): boolean {
  return model === 'seedance-2-stable' || model === 'seedance-2-fast-stable';
}

function isGeminiOmniCanvasVideoModel(model: string): boolean {
  return model === 'gemini-omni-video';
}

export function isGflowCanvasModel(model: string): boolean {
  return model.startsWith('gflow-');
}

function isGflowVideoAssembleNode(
  nodeData: CanvasImageNodeData | CanvasVideoNodeData | CanvasAudioNodeData
): boolean {
  return (
    nodeData.nodeType === 'video' &&
    (nodeData.model === 'gflow-video-assemble' ||
      nodeData.referenceMode === 'video_assemble')
  );
}

function isSeedanceCanvasReferenceModeModel(model: string): boolean {
  return isArkCanvasVideoModel(model) || isKieSeedanceCanvasVideoModel(model);
}

function normalizeCanvasImageHandle(
  handle?: string
): 'left' | 'style' | 'omni' {
  if (handle === 'style-reference') {
    return 'style';
  }

  if (handle === 'omni-reference') {
    return 'omni';
  }

  return 'left';
}

export type CanvasTextTaskDescriptor = {
  kind: 'text';
  model: string;
  scene: CanvasTextScene;
  prompt: string;
  userMessage: string;
  inputs: ResolvedCanvasNodeInputs;
};

export type CanvasCharacterTaskDescriptor = {
  kind: 'character';
  scene: CanvasCharacterScene;
  provider: 'gflow';
  model: string;
  characterMode: CanvasCharacterInputMode;
  characterName: string;
  entityId: string | null;
  prompt: string;
  bodyPrompt: string;
  voice: string;
  personality: string;
  avatarImage: {
    url: string;
    localPath?: string | null;
  } | null;
  inputs: ResolvedCanvasNodeInputs;
};

function collectTextContext(inputs: ResolvedCanvasNodeInputs): string {
  return inputs.textInputs
    .map((item, index) => `[Text ${index + 1}] ${item.text}`)
    .join('\n\n');
}

export function getCanvasNodeOutputText(
  nodeData: CanvasNodeData
): string | null {
  if (nodeData.nodeType === 'note') {
    const value = nodeData.noteHtml
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return value ? value : null;
  }

  if (nodeData.nodeType !== 'text') {
    return null;
  }

  const value = nodeData.plainText.trim();
  return value ? value : null;
}

export function getCanvasNodeOutputImage(
  nodeData: CanvasNodeData
): string | null {
  if (nodeData.nodeType !== 'image') {
    return null;
  }

  return nodeData.image?.url?.trim() || null;
}

export function getCanvasNodeOutputVideo(nodeData: CanvasNodeData): {
  url: string;
  durationSec?: number;
} | null {
  if (nodeData.nodeType !== 'video' || !nodeData.video?.url?.trim()) {
    return null;
  }

  return {
    url: nodeData.video.url.trim(),
    durationSec: nodeData.video.durationSec || undefined,
  };
}

export function getCanvasNodeOutputAudio(nodeData: CanvasNodeData): {
  url: string;
  durationSec?: number;
} | null {
  if (nodeData.nodeType !== 'audio' || !nodeData.audio?.url?.trim()) {
    return null;
  }

  return {
    url: nodeData.audio.url.trim(),
    durationSec: nodeData.audio.durationSec || undefined,
  };
}

export function resolveCanvasNodeInputs(
  graph: SerializedCanvasGraph,
  nodeId: string
): ResolvedCanvasNodeInputs {
  const incomingEdges = graph.edges.filter((edge) => edge.target === nodeId);
  const targetNode = getCanvasNodeById(graph, nodeId);
  const targetNodeData = targetNode
    ? normalizeCanvasNodeData(targetNode.type, targetNode.data)
    : null;
  const usesMidjourneyInputSemantics =
    targetNodeData?.nodeType === 'image' &&
    isMidjourneyCanvasImageModel(targetNodeData.model);
  const textInputs: ResolvedCanvasNodeInputs['textInputs'] = [];
  const imageInputs: ResolvedCanvasNodeInputs['imageInputs'] = [];
  const styleReferenceInputs: ResolvedCanvasNodeInputs['styleReferenceInputs'] =
    [];
  const omniReferenceInputs: ResolvedCanvasNodeInputs['omniReferenceInputs'] =
    [];
  const videoInputs: ResolvedCanvasNodeInputs['videoInputs'] = [];
  const audioInputs: ResolvedCanvasNodeInputs['audioInputs'] = [];
  const characterInputs: ResolvedCanvasNodeInputs['characterInputs'] = [];

  for (const edge of incomingEdges) {
    const sourceNode = getCanvasNodeById(graph, edge.source);
    if (!sourceNode) {
      continue;
    }

    const sourceData = normalizeCanvasNodeData(
      sourceNode.type,
      sourceNode.data
    );
    const textValue = getCanvasNodeOutputText(sourceData);
    const imageValue = getCanvasNodeOutputImage(sourceData);
    const videoValue = getCanvasNodeOutputVideo(sourceData);
    const audioValue = getCanvasNodeOutputAudio(sourceData);

    if (textValue) {
      textInputs.push({
        nodeId: sourceNode.id,
        text: textValue,
      });
    }

    if (imageValue && sourceData.nodeType === 'image') {
      const normalizedHandle = normalizeCanvasImageHandle(edge.targetHandle);
      const imageEntry = {
        nodeId: sourceNode.id,
        url: imageValue,
        flowMediaId: sourceData.image?.flowMediaId || null,
        flowProjectId: sourceData.image?.flowProjectId || null,
        localPath: sourceData.image?.localPath || null,
      };

      if (usesMidjourneyInputSemantics && normalizedHandle === 'style') {
        styleReferenceInputs.push(imageEntry);
      } else if (usesMidjourneyInputSemantics && normalizedHandle === 'omni') {
        omniReferenceInputs.push(imageEntry);
      } else {
        imageInputs.push(imageEntry);
      }
    }

    if (videoValue && sourceData.nodeType === 'video') {
      videoInputs.push({
        nodeId: sourceNode.id,
        title: sourceData.title,
        url: videoValue.url,
        durationSec: videoValue.durationSec,
        flowMediaId: sourceData.video?.flowMediaId || null,
        flowProjectId: sourceData.video?.flowProjectId || null,
        localPath: sourceData.video?.localPath || null,
      });
    }

    if (audioValue && sourceData.nodeType === 'audio') {
      audioInputs.push({
        nodeId: sourceNode.id,
        title: sourceData.title,
        url: audioValue.url,
        durationSec: audioValue.durationSec,
        localPath: sourceData.audio?.localPath || null,
        prompt: sourceData.prompt || null,
        voice: sourceData.voice || null,
        speechRate: sourceData.speechRate || null,
        speechPitch: sourceData.speechPitch || null,
        inputMode: sourceData.inputMode,
      });
    }

    if (sourceData.nodeType === 'character') {
      const charName = sourceData.characterName.trim();
      const description =
        [
          sourceData.prompt.trim(),
          sourceData.bodyPrompt.trim(),
          sourceData.personality.trim(),
        ]
          .filter(Boolean)
          .join('；') || null;
      if (charName || sourceData.entityId) {
        characterInputs.push({
          nodeId: sourceNode.id,
          characterName: charName || sourceData.title.replace(/^@/, '').trim(),
          entityId: sourceData.entityId || null,
          flowProjectId: sourceData.flowProjectId || null,
          avatarUrl: sourceData.avatar?.url || null,
          avatarLocalPath: sourceData.avatar?.localPath || null,
          description,
        });
      }
      // If a character node has an uploaded/local portrait but no Flow entityId yet,
      // also pass its portrait as an image reference so downstream 3-view/image nodes keep likeness.
      if (
        !sourceData.entityId &&
        sourceData.avatar?.url &&
        (targetNodeData?.nodeType === 'image' ||
          targetNodeData?.nodeType === 'video')
      ) {
        imageInputs.push({
          nodeId: sourceNode.id,
          url: sourceData.avatar.url,
          flowMediaId: null,
          flowProjectId: sourceData.flowProjectId || null,
          localPath: sourceData.avatar.localPath || null,
        });
      }
      if (targetNodeData?.nodeType === 'text' && (charName || description)) {
        const display = charName || sourceData.title.replace(/^@/, '').trim();
        textInputs.push({
          nodeId: sourceNode.id,
          text: `角色 @${display}${description ? `：${description}` : ''}`,
        });
      }
    }
  }

  return {
    textInputs,
    imageInputs,
    styleReferenceInputs,
    omniReferenceInputs,
    videoInputs,
    audioInputs,
    characterInputs,
  };
}

export function inferCanvasExecutionScene(
  nodeType: CanvasNodeType,
  inputs: ResolvedCanvasNodeInputs,
  nodeData?: CanvasNodeData
): CanvasExecutionScene {
  if (nodeType === 'text') {
    return inputs.imageInputs.length > 0 ? 'image-to-text' : 'text-to-text';
  }

  if (nodeType === 'note') {
    return 'text-to-text';
  }

  if (nodeType === 'character') {
    return 'character-create';
  }

  if (nodeType === 'image') {
    if (nodeData?.nodeType === 'image' && nodeData.sceneMode !== 'auto') {
      return nodeData.sceneMode;
    }

    return inputs.imageInputs.length > 0 ? 'image-to-image' : 'text-to-image';
  }

  if (nodeType === 'audio') {
    return 'text-to-audio';
  }

  if (
    nodeData?.nodeType === 'video' &&
    (nodeData.model === 'gflow-video-assemble' ||
      nodeData.referenceMode === 'video_assemble' ||
      nodeData.referenceMode === 'video_edit' ||
      nodeData.referenceMode === 'video_extend')
  ) {
    return 'video-to-video';
  }

  if (inputs.videoInputs.length > 0) {
    return 'video-to-video';
  }

  return inputs.imageInputs.length > 0 ? 'image-to-video' : 'text-to-video';
}

export function getCanvasUnsupportedInputMessage(
  nodeType: CanvasNodeType,
  inputs: ResolvedCanvasNodeInputs
): string | null {
  if (nodeType === 'text' && inputs.videoInputs.length > 0) {
    return '文本节点不支持直接接入视频输入。';
  }

  if (nodeType === 'text' && inputs.audioInputs.length > 0) {
    return '文本节点不支持直接接入音频输入。';
  }

  if (nodeType === 'image' && inputs.videoInputs.length > 0) {
    return '图片节点不支持直接接入视频输入。';
  }

  if (nodeType === 'image' && inputs.audioInputs.length > 0) {
    return '图片节点不支持直接接入音频输入。';
  }

  if (nodeType === 'character') {
    if (inputs.videoInputs.length > 0) {
      return '角色节点不支持接入视频输入，请连接文本/笔记或定妆图片。';
    }
    if (inputs.audioInputs.length > 0) {
      return '角色节点不支持接入音频输入。';
    }
  }

  if (nodeType === 'audio') {
    if (inputs.imageInputs.length > 0 || inputs.videoInputs.length > 0) {
      return '音频节点目前只支持文本上下文输入。';
    }
    if (inputs.audioInputs.length > 0) {
      return '音频节点不支持直接接入音频输入。';
    }
  }

  return null;
}

export function composeCanvasPrompt({
  prompt,
  inputs,
}: {
  prompt: string;
  inputs: ResolvedCanvasNodeInputs;
}): string {
  const trimmedPrompt = prompt.trim();
  const textContext = collectTextContext(inputs);

  if (trimmedPrompt && textContext) {
    return `Context from connected text nodes:\n${textContext}\n\nUser request:\n${trimmedPrompt}`;
  }

  return trimmedPrompt || textContext;
}

export function buildCanvasTextUserMessage({
  prompt,
  inputs,
}: {
  prompt: string;
  inputs: ResolvedCanvasNodeInputs;
}): string {
  const sections: string[] = [];
  const textContext = collectTextContext(inputs);

  if (textContext) {
    sections.push(`Connected text context:\n${textContext}`);
  }

  if (prompt.trim()) {
    sections.push(`Instruction:\n${prompt.trim()}`);
  } else if (textContext) {
    sections.push(
      'Use the connected text context as the primary material and respond directly.'
    );
  }

  if (inputs.imageInputs.length > 0) {
    sections.push(
      'Use the attached image references when they are relevant to the instruction.'
    );
  }

  return sections.join('\n\n').trim();
}

export function buildCanvasTextTaskDescriptor(
  nodeData: CanvasTextNodeData | CanvasNoteNodeData,
  inputs: ResolvedCanvasNodeInputs
): CanvasTextTaskDescriptor | CanvasExecutionBuildError {
  if (nodeData.nodeType === 'note') {
    return {
      ok: false,
      code: 'invalid_scene',
      message: 'Note 节点仅用于说明，不支持执行。',
    };
  }

  const unsupportedMessage = getCanvasUnsupportedInputMessage(
    nodeData.nodeType,
    inputs
  );
  if (unsupportedMessage) {
    return {
      ok: false,
      code: 'unsupported_input_type',
      message: unsupportedMessage,
    };
  }

  const prompt = composeCanvasPrompt({
    prompt: nodeData.prompt,
    inputs,
  });
  if (!prompt) {
    return {
      ok: false,
      code: 'prompt_required',
      message: '需要填写提示词，或至少连接一个文本上下文。',
    };
  }

  const scene = inferCanvasExecutionScene(
    nodeData.nodeType,
    inputs,
    nodeData
  ) as CanvasTextScene;

  return {
    kind: 'text',
    model: nodeData.model,
    scene,
    prompt,
    userMessage: buildCanvasTextUserMessage({
      prompt: nodeData.prompt,
      inputs,
    }),
    inputs,
  };
}

export function buildCanvasMediaTaskDescriptor(
  nodeData: CanvasImageNodeData | CanvasVideoNodeData | CanvasAudioNodeData,
  inputs: ResolvedCanvasNodeInputs
): CanvasMediaTaskDescriptor | CanvasExecutionBuildError {
  const unsupportedMessage = getCanvasUnsupportedInputMessage(
    nodeData.nodeType,
    inputs
  );
  if (unsupportedMessage) {
    return {
      ok: false,
      code: 'unsupported_input_type',
      message: unsupportedMessage,
    };
  }

  const isAssemble = isGflowVideoAssembleNode(nodeData);
  const rawPrompt = composeCanvasPrompt({
    prompt: nodeData.prompt,
    inputs,
  });
  const prompt = rawPrompt || (isAssemble ? 'Assemble connected clips' : '');
  if (!prompt) {
    return {
      ok: false,
      code: 'prompt_required',
      message: '需要填写提示词，或至少连接一个文本上下文。',
    };
  }

  const mediaType =
    nodeData.nodeType === 'image'
      ? AIMediaType.IMAGE
      : nodeData.nodeType === 'audio'
        ? AIMediaType.AUDIO
        : AIMediaType.VIDEO;
  const scene = inferCanvasExecutionScene(
    nodeData.nodeType,
    inputs,
    nodeData
  ) as AICreditScene;
  const options: Record<string, unknown> =
    nodeData.nodeType === 'image'
      ? isMidjourneyCanvasImageModel(nodeData.model)
        ? {
            aspect_ratio: nodeData.aspectRatio,
            image_input: inputs.imageInputs.map((item) => item.url),
            style_reference_input: inputs.styleReferenceInputs.map(
              (item) => item.url
            ),
            omni_reference_input: inputs.omniReferenceInputs.map(
              (item) => item.url
            ),
            image_weight: nodeData.imageWeight,
            style_reference_weight: nodeData.styleReferenceWeight,
            omni_reference_weight: nodeData.omniReferenceWeight,
          }
        : {
            aspect_ratio: nodeData.aspectRatio,
            resolution: nodeData.resolution,
            thinking_level: nodeData.thinkingLevel || undefined,
            image_input: [
              ...inputs.imageInputs,
              ...inputs.styleReferenceInputs,
              ...inputs.omniReferenceInputs,
            ].map((item) => item.url),
          }
      : nodeData.nodeType === 'audio'
        ? {
            soundLoop: nodeData.soundLoop,
            soundTempo: nodeData.soundTempo,
            soundKey: nodeData.soundKey,
            voice: nodeData.voice || undefined,
            speechRate: nodeData.speechRate || undefined,
            speechPitch: nodeData.speechPitch || undefined,
          }
        : {
            aspect_ratio: shouldSendCanvasVideoAspectRatio(
              nodeData.model,
              scene
            )
              ? nodeData.aspectRatio
              : undefined,
            resolution: shouldSendCanvasVideoResolution(nodeData.model, scene)
              ? nodeData.resolution
              : undefined,
            duration: shouldSendCanvasVideoDuration(nodeData.model, scene)
              ? nodeData.duration
              : undefined,
            reference_mode: nodeData.referenceMode,
            max_credits:
              typeof nodeData.maxCredits === 'number'
                ? nodeData.maxCredits
                : undefined,
            seedance_mode:
              scene === 'image-to-video' &&
              isKieSeedanceCanvasVideoModel(nodeData.model)
                ? nodeData.referenceMode
                : undefined,
            ark_mode:
              scene === 'image-to-video' &&
              isArkCanvasVideoModel(nodeData.model)
                ? nodeData.referenceMode
                : undefined,
            image_input: inputs.imageInputs.map((item) => item.url),
            video_input: inputs.videoInputs.map((item) => item.url),
            audio_input: inputs.audioInputs.map((item) => item.url),
          };

  if (
    nodeData.nodeType === 'video' &&
    isGeminiOmniCanvasVideoModel(nodeData.model) &&
    scene === 'video-to-video'
  ) {
    const primaryVideoDuration = inputs.videoInputs[0]?.durationSec;
    if (
      typeof primaryVideoDuration === 'number' &&
      Number.isFinite(primaryVideoDuration) &&
      primaryVideoDuration > 0
    ) {
      options.input_video_duration = Number(
        Math.min(primaryVideoDuration, 10).toFixed(2)
      );
    }
  }

  if (!Array.isArray(options.image_input) || options.image_input.length === 0) {
    delete options.image_input;
  }
  if (typeof options.aspect_ratio !== 'string') {
    delete options.aspect_ratio;
  }
  if (typeof options.resolution !== 'string') {
    delete options.resolution;
  }
  if (typeof options.duration !== 'string') {
    delete options.duration;
  }
  if ('style_reference_input' in options) {
    const styleReferenceInput = options.style_reference_input;
    if (
      !Array.isArray(styleReferenceInput) ||
      styleReferenceInput.length === 0
    ) {
      delete options.style_reference_input;
      delete options.style_reference_weight;
    }
  }
  if ('omni_reference_input' in options) {
    const omniReferenceInput = options.omni_reference_input;
    if (!Array.isArray(omniReferenceInput) || omniReferenceInput.length === 0) {
      delete options.omni_reference_input;
      delete options.omni_reference_weight;
    }
  }
  if (
    typeof options.image_weight !== 'string' ||
    options.image_weight.trim().length === 0
  ) {
    delete options.image_weight;
  }
  if (
    typeof options.style_reference_weight !== 'string' ||
    options.style_reference_weight.trim().length === 0
  ) {
    delete options.style_reference_weight;
  }
  if (
    typeof options.omni_reference_weight !== 'string' ||
    options.omni_reference_weight.trim().length === 0
  ) {
    delete options.omni_reference_weight;
  }
  if ('video_input' in options) {
    const videoInput = options.video_input;
    if (!Array.isArray(videoInput) || videoInput.length === 0) {
      delete options.video_input;
    }
  }
  if (
    typeof options.seedance_mode !== 'string' ||
    options.seedance_mode.trim().length === 0
  ) {
    delete options.seedance_mode;
  }
  if (
    typeof options.ark_mode !== 'string' ||
    options.ark_mode.trim().length === 0
  ) {
    delete options.ark_mode;
  }
  if ('audio_input' in options) {
    const audioInput = options.audio_input;
    if (!Array.isArray(audioInput) || audioInput.length === 0) {
      delete options.audio_input;
    } else if (
      nodeData.nodeType === 'video' &&
      !isGflowVideoAssembleNode(nodeData) &&
      nodeData.model !== 'seedance-2-stable' &&
      nodeData.model !== 'seedance-2-fast-stable' &&
      nodeData.model !== 'seedance-2-ark' &&
      nodeData.model !== 'seedance-2-fast-ark' &&
      nodeData.model !== 'seedance-2-mini-ark'
    ) {
      return {
        ok: false,
        code: 'unsupported_input_type',
        message: '当前只有「视频拼接 (FFmpeg)」或 Seedance 2 系列支持接入音频输入。',
      };
    } else if (
      nodeData.nodeType === 'video' &&
      inputs.imageInputs.length === 0 &&
      inputs.videoInputs.length === 0
    ) {
      return {
        ok: false,
        code: 'unsupported_input_type',
        message: '使用音频输入时，至少还需要连接一张图片或一个视频参考。',
      };
    }
  }

  if (
    nodeData.nodeType === 'video' &&
    isGflowVideoAssembleNode(nodeData) &&
    inputs.videoInputs.length < 1
  ) {
    return {
      ok: false,
      code: 'unsupported_input_type',
      message: '视频拼接节点至少需要连接 1 个上游视频（通常 2 个及以上）。',
    };
  }

  if (
    nodeData.nodeType === 'video' &&
    isGflowCanvasModel(nodeData.model) &&
    (nodeData.referenceMode === 'video_edit' ||
      nodeData.referenceMode === 'video_extend') &&
    inputs.videoInputs.length < 1
  ) {
    return {
      ok: false,
      code: 'unsupported_input_type',
      message:
        nodeData.referenceMode === 'video_edit'
          ? '视频编辑模式需要连接 1 个上游视频。'
          : '视频续写模式需要连接 1 个上游视频。',
    };
  }

  if (
    nodeData.nodeType === 'video' &&
    isGflowCanvasModel(nodeData.model) &&
    nodeData.referenceMode === 'first_last_frames' &&
    inputs.imageInputs.length < 2
  ) {
    return {
      ok: false,
      code: 'unsupported_input_type',
      message: '首尾帧模式需要连接 2 张上游图片（第 1 张为首帧，第 2 张为尾帧）。',
    };
  }

  if (
    nodeData.nodeType === 'video' &&
    isGeminiOmniCanvasVideoModel(nodeData.model)
  ) {
    if (scene === 'image-to-video' && inputs.imageInputs.length > 7) {
      return {
        ok: false,
        code: 'unsupported_input_type',
        message: 'Gemini Omni Video 最多支持 7 张参考图。',
      };
    }

    if (scene === 'video-to-video') {
      if (inputs.videoInputs.length !== 1) {
        return {
          ok: false,
          code: 'unsupported_input_type',
          message:
            'Gemini Omni Video 的视频编辑模式必须且只能连接 1 个视频输入。',
        };
      }

      if (inputs.imageInputs.length > 5) {
        return {
          ok: false,
          code: 'unsupported_input_type',
          message: 'Gemini Omni Video 的视频编辑模式最多支持 5 张参考图。',
        };
      }

      const videoDuration = inputs.videoInputs[0]?.durationSec;
      if (
        typeof videoDuration === 'number' &&
        Number.isFinite(videoDuration) &&
        videoDuration > 10
      ) {
        return {
          ok: false,
          code: 'unsupported_input_type',
          message: 'Gemini Omni Video 的输入视频需在 10 秒以内。',
        };
      }
    }
  }

  if (
    nodeData.nodeType === 'video' &&
    !isGflowCanvasModel(nodeData.model) &&
    isSeedanceCanvasReferenceModeModel(nodeData.model) &&
    scene === 'image-to-video'
  ) {
    if (
      nodeData.referenceMode === 'first_frame' &&
      inputs.imageInputs.length !== 1
    ) {
      return {
        ok: false,
        code: 'unsupported_input_type',
        message: '首帧模式必须且只能连接 1 张参考图。',
      };
    }

    if (
      nodeData.referenceMode === 'first_last_frames' &&
      (inputs.imageInputs.length < 1 || inputs.imageInputs.length > 2)
    ) {
      return {
        ok: false,
        code: 'unsupported_input_type',
        message: '首尾帧模式需要连接 1 到 2 张参考图。',
      };
    }

    if (
      (nodeData.referenceMode === 'first_frame' ||
        nodeData.referenceMode === 'first_last_frames') &&
      (inputs.videoInputs.length > 0 || inputs.audioInputs.length > 0)
    ) {
      return {
        ok: false,
        code: 'unsupported_input_type',
        message: '首帧和首尾帧模式不支持音频或视频参考。',
      };
    }
  }

  if (
    nodeData.nodeType === 'image' &&
    isMidjourneyCanvasImageModel(nodeData.model) &&
    scene === 'image-to-image' &&
    !Array.isArray(options.image_input)
  ) {
    return {
      ok: false,
      code: 'unsupported_input_type',
      message: 'Midjourney 的图生图模式至少需要一个“图片提示”参考。',
    };
  }

  const route =
    nodeData.nodeType === 'video' &&
    isGflowVideoAssembleNode(nodeData) &&
    nodeData.model !== 'gflow-video-assemble'
      ? {
          ok: true as const,
          publicModel: 'gflow-video-assemble',
          mediaType,
          scene: 'video-to-video' as AICreditScene,
          provider: 'gflow',
          model: 'assemble',
          supportedScenes: ['video-to-video' as AICreditScene],
          options,
        }
      : resolvePublicModelRoute({
          publicModel: nodeData.model,
          mediaType,
          scene,
          options,
        });
  if (!route.ok) {
    return {
      ok: false,
      code:
        route.code === 'invalid_model'
          ? 'invalid_model'
          : route.code === 'scene_not_supported'
            ? 'scene_not_supported'
            : 'invalid_scene',
      message: route.message,
    };
  }

  return {
    kind: 'media',
    mediaType,
    publicModel: route.publicModel,
    provider: route.provider,
    model: route.model,
    scene: route.scene,
    prompt,
    options: route.options,
    inputs,
  };
}

const CLEAN_BG_RE =
  /(纯白|纯色|干净背景|素色背景|白底|无背景|棚拍背景|solid white|white background|clean background|plain background|studio backdrop)/i;

export function ensureCleanCharacterPrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) return '';
  if (CLEAN_BG_RE.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed.replace(/[。；;，,]+$/, '')}；纯白干净无杂物背景，专业柔和棚拍均匀布光，人物居中，无任何风景或多余背景元素，画面中不要出现任何文字。`;
}

export function buildCharacterTurnaroundPrompt(
  data: Pick<
    CanvasCharacterNodeData,
    'characterName' | 'prompt' | 'bodyPrompt' | 'personality'
  >
): string {
  const cleanName = data.characterName.trim().replace(/^@+/, '');
  const parts = [
    '画面中不要出现任何文字：角色设定三视图（正面全身、侧面45度全身、背面全身并排横向展示），三视角人物脸型、五官、发型、体型比例与服装配饰严格一致。',
    cleanName ? `角色：@${cleanName}。` : '',
    data.prompt.trim() ? `外观特征：${data.prompt.trim().replace(/[。]+$/, '')}。` : '',
    data.bodyPrompt.trim()
      ? `全身服装与体型：${data.bodyPrompt.trim().replace(/[。]+$/, '')}。`
      : '',
    data.personality.trim()
      ? `神态气质：${data.personality.trim().replace(/[。]+$/, '')}。`
      : '',
    '纯白干净无杂物背景，专业柔和棚拍均匀布光，无复杂阴影或风景元素，高清角色设定原画。',
  ].filter(Boolean);
  return parts.join('');
}

export function buildCanvasCharacterTaskDescriptor(
  nodeData: CanvasCharacterNodeData,
  inputs: ResolvedCanvasNodeInputs
): CanvasCharacterTaskDescriptor | CanvasExecutionBuildError {
  const unsupportedMessage = getCanvasUnsupportedInputMessage(
    nodeData.nodeType,
    inputs
  );
  if (unsupportedMessage) {
    return {
      ok: false,
      code: 'unsupported_input_type',
      message: unsupportedMessage,
    };
  }

  const rawTitle = nodeData.title.replace(/^@/, '').trim();
  const isDefaultTitle =
    !rawTitle || rawTitle === '角色节点' || rawTitle === 'Character Node';
  const characterName =
    nodeData.characterName.trim() || (!isDefaultTitle ? rawTitle : '');

  const avatarImage = nodeData.avatar?.url
    ? {
        url: nodeData.avatar.url,
        localPath: nodeData.avatar.localPath || null,
      }
    : inputs.imageInputs[0]
      ? {
          url: inputs.imageInputs[0].url,
          localPath: inputs.imageInputs[0].localPath || null,
        }
      : null;

  const ownPrompt = nodeData.prompt.trim();
  const basePrompt = ownPrompt
    ? ownPrompt
    : inputs.textInputs
        .map((item) => item.text.trim())
        .filter(Boolean)
        .join('\n');
  const prompt =
    nodeData.characterMode === 'create' && !avatarImage && basePrompt
      ? ensureCleanCharacterPrompt(basePrompt)
      : basePrompt;

  if (nodeData.characterMode === 'existing') {
    if (!nodeData.entityId && !characterName) {
      return {
        ok: false,
        code: 'prompt_required',
        message: '请先在右侧选择一个已有的 Flow 角色，或切换到「新建角色」模式。',
      };
    }
  } else {
    if (!characterName) {
      return {
        ok: false,
        code: 'prompt_required',
        message: '请填写角色名称（例如：诸葛亮）。',
      };
    }
    if (!avatarImage && !prompt) {
      return {
        ok: false,
        code: 'prompt_required',
        message: '请填写角色外观描述、上传定妆照，或连接上游文本/图片节点。',
      };
    }
  }

  return {
    kind: 'character',
    scene: 'character-create',
    provider: 'gflow',
    model: nodeData.model || 'gflow-character',
    characterMode: nodeData.characterMode,
    characterName,
    entityId: nodeData.entityId || null,
    prompt,
    bodyPrompt: nodeData.bodyPrompt.trim(),
    voice: nodeData.voice.trim(),
    personality: nodeData.personality.trim(),
    avatarImage,
    inputs,
  };
}

export function buildCanvasNodeTaskDescriptor(
  graph: SerializedCanvasGraph,
  nodeId: string
):
  | CanvasTextTaskDescriptor
  | CanvasMediaTaskDescriptor
  | CanvasCharacterTaskDescriptor
  | CanvasExecutionBuildError {
  const node = getCanvasNodeById(graph, nodeId);
  if (!node) {
    return {
      ok: false,
      code: 'node_not_found',
      message: '未找到对应的画布节点。',
    };
  }

  const nodeData = normalizeCanvasNodeData(node.type, node.data);
  const inputs = resolveCanvasNodeInputs(graph, nodeId);

  if (nodeData.nodeType === 'text' || nodeData.nodeType === 'note') {
    return buildCanvasTextTaskDescriptor(nodeData, inputs);
  }

  if (nodeData.nodeType === 'character') {
    return buildCanvasCharacterTaskDescriptor(nodeData, inputs);
  }

  return buildCanvasMediaTaskDescriptor(nodeData, inputs);
}

export function mapAITaskStatusToCanvasRunStatus(
  status: string
): CanvasRunStatus {
  if (status === AITaskStatus.SUCCESS) {
    return 'success';
  }

  if (status === AITaskStatus.FAILED) {
    return 'failed';
  }

  if (status === AITaskStatus.CANCELED) {
    return 'canceled';
  }

  return status === AITaskStatus.PROCESSING ? 'running' : 'pending';
}

export function mapCanvasRunStatusToNodeStatus(
  status: CanvasRunStatus
): CanvasNodeStatus {
  if (status === 'success') {
    return 'success';
  }

  if (status === 'failed' || status === 'canceled') {
    return 'error';
  }

  return status === 'running' ? 'running' : 'queued';
}

export function isFinalCanvasRunStatus(status: CanvasRunStatus): boolean {
  return status === 'success' || status === 'failed' || status === 'canceled';
}
