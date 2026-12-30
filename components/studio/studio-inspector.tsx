'use client';

import { useRef, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  Copy,
  Download,
  FastForward,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  LoaderCircle,
  Maximize2,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Upload,
  UserRound,
  Video,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import {
  EDGE_TTS_RATES,
  EDGE_TTS_VOICES,
  NODE_TYPE_META,
  noteHtmlToText,
  textToNoteHtml,
  VIDEO_MODE_OPTIONS,
  type UpstreamInputBadge,
} from '@/components/studio/studio-helpers';
import { AIMediaType } from '@/extensions/ai/types';
import type { AgyModelInfo } from '@/lib/agy/types';
import type { GflowCharacter } from '@/lib/gflow/types';
import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { Progress } from '@/shared/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';
import {
  getCanvasImageAspectRatioOptions,
  getCanvasVideoAspectRatioOptions,
  getCanvasVideoDurationOptions,
  getCanvasVideoResolutionOptions,
  normalizeCanvasImageSettingsForModel,
  normalizeCanvasVideoSettingsForModel,
  syncVideoTextForEngine,
} from '@/shared/lib/canvas/model-options';
import type {
  ViralBreakdownAnalysis,
} from '@/lib/video/viral-analyzer';
import type { StoryboardPlan } from '@/shared/lib/canvas/storyboard';
import {
  normalizeCanvasAssembleOptions,
  normalizeCanvasDirectorSpec,
  type CanvasAssembleOptions,
  type CanvasAudioNodeData,
  type CanvasCharacterNodeData,
  type CanvasDirectorSpec,
  type CanvasImageNodeData,
  type CanvasNodeData,
  type CanvasNodeMedia,
  type CanvasNodeType,
  type CanvasVideoNodeData,
} from '@/shared/lib/canvas/types';
import { getMediaDisplayUrl } from '@/shared/lib/media-url';
import {
  getPublicModelLabel,
  listPublicModels,
} from '@/shared/services/public-ai-models';

const IMAGE_MODELS = listPublicModels({ mediaType: AIMediaType.IMAGE });
const VIDEO_MODELS = listPublicModels({ mediaType: AIMediaType.VIDEO }).filter(
  (m) =>
    ![
      'sora-2',
      'seedance-2',
      'seedance-2-fast',
      'seedance-2-preview',
      'seedance-2-fast-preview',
      'seedance-2-watermark-remover',
      'kling-video-o1',
    ].includes(m.model)
);
const AUDIO_MODELS = listPublicModels({ mediaType: AIMediaType.AUDIO });

interface StudioInspectorProps {
  selectedNodeId: string | null;
  selectedNodeData: CanvasNodeData | null;
  upstreamBadges: UpstreamInputBadge[];
  characters: GflowCharacter[];
  agyModels: AgyModelInfo[];
  agyAvailable: boolean;
  agyDefaultModel: string;
  agyLoading: boolean;
  onRefreshAgyModels: () => void;
  nodeCounts: Record<CanvasNodeType, number>;
  flowProjectId?: string | null;
  flowProjectTitle: string | null;
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli';
  localImageProvider?: 'flow' | 'codex' | 'agy';
  onRefreshCharacters?: (syncThumbnails?: boolean) => void;
  downstreamCount?: number;
  isPipelineRunning?: boolean;
  onRunDownstream?: (nodeId: string) => void;
  onGenerateCharacterTurnaround?: (nodeId: string) => void;
  onOpenStoryboardForNode?: (nodeId: string, initialText: string) => void;
  onOpenStoryboardDialog?: () => void;
  onApplyDirectorSpec?: (noteNodeId: string, spec: CanvasDirectorSpec) => void;
  onApplyViralClone?: (
    sourceVideoNodeId: string,
    payload: {
      analysis: ViralBreakdownAnalysis;
      plan: StoryboardPlan;
      strategyNoteHtml: string;
      breakdownText: string;
      directorSpec: CanvasDirectorSpec;
    }
  ) => void;
  isExecuting: boolean;
  repairingNodeId?: string | null;
  onRepairNodePrompt?: (
    nodeId: string,
    options?: { retryMode?: 'node' | 'queue' }
  ) => void;
  onUpdateNode: (nodeId: string, patch: Partial<CanvasNodeData>) => void;
  onDeleteNode: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onAddNode: (type: CanvasNodeType) => void;
  onSelectNode: (nodeId: string | null) => void;
  onRunNode: (nodeId: string) => void;
  onCancelNode: (nodeId: string) => void;
  onPreviewMedia: (media: {
    url: string;
    kind: 'image' | 'video';
    title: string;
  }) => void;
}

function TypeIcon({
  type,
  className = 'size-3.5',
}: {
  type: CanvasNodeType;
  className?: string;
}) {
  switch (type) {
    case 'note':
      return <StickyNote className={className} aria-hidden="true" />;
    case 'text':
      return <FileText className={className} aria-hidden="true" />;
    case 'character':
      return <UserRound className={className} aria-hidden="true" />;
    case 'image':
      return <ImageIcon className={className} aria-hidden="true" />;
    case 'video':
      return <Video className={className} aria-hidden="true" />;
    case 'audio':
      return <AudioLines className={className} aria-hidden="true" />;
  }
}

export function StudioInspector({
  selectedNodeId,
  selectedNodeData,
  upstreamBadges,
  characters,
  agyModels,
  agyAvailable,
  agyDefaultModel,
  agyLoading,
  onRefreshAgyModels,
  nodeCounts,
  flowProjectId,
  flowProjectTitle,
  runtimeMode = 'flow',
  localImageProvider = 'flow',
  onRefreshCharacters,
  downstreamCount = 0,
  isPipelineRunning = false,
  onRunDownstream,
  onGenerateCharacterTurnaround,
  onOpenStoryboardForNode,
  onOpenStoryboardDialog,
  onApplyDirectorSpec,
  onApplyViralClone,
  isExecuting,
  repairingNodeId = null,
  onRepairNodePrompt,
  onUpdateNode,
  onDeleteNode,
  onDuplicateNode,
  onAddNode,
  onSelectNode,
  onRunNode,
  onCancelNode,
  onPreviewMedia,
}: StudioInspectorProps) {
  const [uploading, setUploading] = useState(false);
  const [uploadingBgm, setUploadingBgm] = useState(false);
  const [videoUrlInput, setVideoUrlInput] = useState('');
  const [importingVideoUrl, setImportingVideoUrl] = useState(false);
  const [viralAdaptPrompt, setViralAdaptPrompt] = useState('');
  const [viralShotCount, setViralShotCount] = useState<string>('auto');
  const [viralQuality, setViralQuality] = useState<'draft' | 'hq'>('draft');
  const [analyzingViral, setAnalyzingViral] = useState(false);
  const [viralStatusText, setViralStatusText] = useState('');
  const [polishing, setPolishing] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bgmInputRef = useRef<HTMLInputElement | null>(null);

  if (!selectedNodeId || !selectedNodeData) {
    const total = Object.values(nodeCounts).reduce((a, b) => a + b, 0);
    return (
      <aside
        aria-label="画布概览与节点面板"
        className="flex h-full w-[332px] shrink-0 flex-col border-l border-slate-200 bg-white"
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-slate-200 px-3">
          <span className="text-[13px] font-semibold text-slate-900">画布概览</span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
            {total} 个节点
          </span>
        </div>

        <div className="studio-scroll flex-1 space-y-4 overflow-y-auto p-3">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <div className="text-slate-500">当前绑定 Flow 项目</div>
            <div className="mt-1 font-semibold text-slate-900">
              {flowProjectTitle || '尚未绑定（可在顶部栏选择）'}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px] text-slate-600">
              <span className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-violet-800">
                角色 {nodeCounts.character}
              </span>
              <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5">
                图片 {nodeCounts.image}
              </span>
              <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5">
                视频 {nodeCounts.video}
              </span>
              <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5">
                音频 {nodeCounts.audio}
              </span>
              <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5">
                文本/笔记 {nodeCounts.text + nodeCounts.note}
              </span>
            </div>
          </div>

          {onOpenStoryboardDialog ? (
            <button
              type="button"
              onClick={onOpenStoryboardDialog}
              className="flex w-full items-start gap-2.5 rounded-lg border border-indigo-200 bg-gradient-to-br from-indigo-50/90 to-violet-50/70 p-2.5 text-left transition hover:border-indigo-300 hover:shadow-xs"
            >
              <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-white shadow-xs">
                <Sparkles className="size-3.5" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-indigo-950">
                  打开 AI 导演对话建流
                </span>
                <span className="mt-0.5 block text-[10px] leading-4 text-indigo-700/80">
                  左侧对话实时操控画布：拆镜、建角、改参数、整理并顺跑
                </span>
              </span>
            </button>
          ) : null}

          <div className="space-y-2">
            <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
              添加节点
            </h2>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  'character',
                  'image',
                  'video',
                  'audio',
                  'text',
                  'note',
                ] as CanvasNodeType[]
              ).map(
                (type) => {
                  const meta = NODE_TYPE_META[type];
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => onAddNode(type)}
                      className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white p-2.5 text-left transition hover:border-indigo-300 hover:bg-indigo-50/40"
                    >
                      <span
                        className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md ${meta.iconBg} ${meta.iconColor}`}
                      >
                        <TypeIcon type={type} className="size-3.5" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-slate-900">
                          {meta.shortLabel}
                        </span>
                        <span className="mt-0.5 block truncate text-[10px] text-slate-500">
                          {meta.description}
                        </span>
                      </span>
                    </button>
                  );
                }
              )}
            </div>
          </div>

          <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
            <div className="font-semibold text-slate-800">快捷操作</div>
            <div className="flex justify-between">
              <span>选中节点后直接运行</span>
              <kbd className="rounded border border-slate-300 bg-white px-1 font-mono text-[10px] text-slate-700">
                ⌘↵
              </kbd>
            </div>
            <div className="flex justify-between">
              <span>撤销 / 重做</span>
              <kbd className="rounded border border-slate-300 bg-white px-1 font-mono text-[10px] text-slate-700">
                ⌘Z / ⌘⇧Z
              </kbd>
            </div>
            <div className="flex justify-between">
              <span>删除选中节点或连线</span>
              <kbd className="rounded border border-slate-300 bg-white px-1 font-mono text-[10px] text-slate-700">
                Delete
              </kbd>
            </div>
            <p className="pt-1 text-[10px] leading-4 text-slate-500">
              从节点右侧圆点拖到另一节点左侧圆点，即可将角色、首帧、尾帧、源视频或旁白传入下游。
            </p>
          </div>
        </div>
      </aside>
    );
  }

  const meta = NODE_TYPE_META[selectedNodeData.nodeType];
  const isRunning =
    isExecuting ||
    selectedNodeData.status === 'running' ||
    selectedNodeData.status === 'queued';

  const handleImportVideoUrl = async () => {
    if (selectedNodeData.nodeType !== 'video') return;
    const rawUrl = (videoUrlInput || selectedNodeData.sourceUrl || '').trim();
    if (!rawUrl) {
      toast.error('请先粘贴视频链接 URL');
      return;
    }
    try {
      setImportingVideoUrl(true);
      const res = await fetch('/api/canvas/uploads/video-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: rawUrl }),
      });
      const json = await res.json();
      if (!res.ok || json.code !== 0 || !json.data?.media?.url) {
        throw new Error(json.message || '拉取视频链接失败');
      }
      const media = json.data.media as CanvasNodeMedia;
      const meta = (json.data.meta || {}) as {
        sourceUrl?: string;
        title?: string | null;
        subtitleText?: string | null;
        aspectRatio?: '16:9' | '9:16';
      };
      onUpdateNode(selectedNodeId, {
        video: media,
        videoHistory: [
          media,
          ...selectedNodeData.videoHistory.filter((i) => i.url !== media.url),
        ],
        selectedVideoIndex: 0,
        inputMode: 'upload',
        aspectRatio: meta.aspectRatio || selectedNodeData.aspectRatio,
        sourceUrl: meta.sourceUrl || rawUrl,
        sourceTitle: meta.title || null,
        sourceSubtitle: meta.subtitleText || null,
        status: 'success',
        errorMessage: null,
      } as Partial<CanvasNodeData>);
      setVideoUrlInput(meta.sourceUrl || rawUrl);
      toast.success(
        meta.title
          ? `已拉取参考视频：${meta.title.slice(0, 28)}`
          : '已成功拉取并导入参考视频'
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '拉取视频链接失败');
    } finally {
      setImportingVideoUrl(false);
    }
  };

  const handleAnalyzeViralVideo = async () => {
    if (selectedNodeData.nodeType !== 'video' || !selectedNodeData.video?.url) {
      toast.error('请先导入或生成一个参考视频');
      return;
    }
    if (!onApplyViralClone) return;
    try {
      setAnalyzingViral(true);
      setViralStatusText('正在准备参考视频与抽帧环境…');
      const imageResolution: '1K' | '2K' = viralQuality === 'hq' ? '2K' : '1K';
      const videoResolution: '360p' | '720p' | '1080p' =
        viralQuality === 'hq' ? '720p' : '360p';
      const res = await fetch('/api/canvas/viral-clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoUrl: selectedNodeData.video.url,
          videoLocalPath: selectedNodeData.video.localPath || null,
          sourceUrl: selectedNodeData.sourceUrl || null,
          sourceTitle: selectedNodeData.sourceTitle || null,
          sourceSubtitle: selectedNodeData.sourceSubtitle || null,
          adaptPrompt: viralAdaptPrompt.trim() || null,
          targetShotCount:
            viralShotCount === 'auto' ? 'auto' : Number(viralShotCount),
          imageResolution,
          videoResolution,
          existingCharacters: characters.map((c) => ({
            entityId: c.entityId,
            displayName: c.displayName,
          })),
          model: agyDefaultModel || undefined,
        }),
      });
      if (!res.ok || !res.body) {
        throw new Error('无法连接爆款拆解接口');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let gotResult = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';
        for (const block of blocks) {
          const lines = block.split('\n');
          let eventName = 'message';
          let dataLine = '';
          for (const line of lines) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
          }
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine) as {
            text?: string;
            message?: string;
            analysis?: ViralBreakdownAnalysis;
            plan?: StoryboardPlan;
            meta?: { aspectRatio?: '16:9' | '9:16' };
            strategyNoteHtml?: string;
            breakdownText?: string;
          };
          if (eventName === 'status' && payload.text) {
            setViralStatusText(payload.text);
          } else if (eventName === 'error') {
            throw new Error(payload.message || '爆款拆解失败');
          } else if (
            eventName === 'result' &&
            payload.analysis &&
            payload.plan &&
            payload.strategyNoteHtml &&
            payload.breakdownText
          ) {
            gotResult = true;
            onApplyViralClone(selectedNodeId, {
              analysis: payload.analysis,
              plan: payload.plan,
              strategyNoteHtml: payload.strategyNoteHtml,
              breakdownText: payload.breakdownText,
              directorSpec: {
                aspectRatio:
                  payload.meta?.aspectRatio ||
                  (selectedNodeData.aspectRatio === '9:16' ? '9:16' : '16:9'),
                imageResolution,
                videoResolution,
              },
            });
          }
        }
      }

      if (!gotResult) {
        throw new Error('拆解流已结束但未返回结果，请重试');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '爆款视频拆解失败');
    } finally {
      setAnalyzingViral(false);
      setViralStatusText('');
    }
  };

  const handleUploadBgm = async (file: File) => {
    if (selectedNodeData.nodeType !== 'video') return;
    try {
      setUploadingBgm(true);
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/storage/upload-audio', {
        method: 'POST',
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || json.code !== 0 || !json.data?.media?.url) {
        throw new Error(json.message || 'BGM 上传失败');
      }
      const prevOpts = normalizeCanvasAssembleOptions(
        selectedNodeData.assembleOptions
      );
      onUpdateNode(selectedNodeId, {
        assembleOptions: {
          ...prevOpts,
          musicUrl: String(json.data.media.url),
          musicName: file.name,
        },
      } as Partial<CanvasNodeData>);
      toast.success(`已添加 BGM：${file.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'BGM 上传失败');
    } finally {
      setUploadingBgm(false);
    }
  };

  const handleUploadFile = async (file: File) => {
    const nodeType = selectedNodeData.nodeType;
    if (
      nodeType !== 'image' &&
      nodeType !== 'video' &&
      nodeType !== 'audio' &&
      nodeType !== 'character'
    ) {
      return;
    }

    if (nodeType === 'video' && file.size > 100 * 1024 * 1024) {
      toast.error('视频文件不能超过 100 MB');
      return;
    }

    const endpoint =
      nodeType === 'image' || nodeType === 'character'
        ? '/api/canvas/uploads/images'
        : nodeType === 'video'
          ? '/api/canvas/uploads/videos'
          : '/api/storage/upload-audio';

    try {
      setUploading(true);
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(endpoint, { method: 'POST', body: formData });
      const rawText = await res.text();
      let json: { code?: number; message?: string; data?: { media?: CanvasNodeMedia } } = {};
      try {
        json = rawText ? (JSON.parse(rawText) as typeof json) : {};
      } catch {
        throw new Error(res.ok ? '上传响应格式异常，请重试。' : `上传失败（HTTP ${res.status}）`);
      }
      if (!res.ok || json.code !== 0) {
        throw new Error(json.message || '上传失败');
      }
      const media = json.data?.media as CanvasNodeMedia | undefined;
      if (!media?.url) {
        throw new Error('上传成功但未返回地址');
      }

      if (nodeType === 'character') {
        onUpdateNode(selectedNodeId, {
          avatar: media,
        } as Partial<CanvasNodeData>);
      } else if (nodeType === 'image') {
        const img = selectedNodeData as CanvasImageNodeData;
        onUpdateNode(selectedNodeId, {
          image: media,
          imageOutputs: [media, ...img.imageOutputs.filter((i) => i.url !== media.url)],
          selectedImageIndex: 0,
          inputMode: 'upload',
          status: 'success',
          errorMessage: null,
        } as Partial<CanvasNodeData>);
      } else if (nodeType === 'video') {
        const vid = selectedNodeData as CanvasVideoNodeData;
        onUpdateNode(selectedNodeId, {
          video: media,
          videoHistory: [media, ...vid.videoHistory.filter((i) => i.url !== media.url)],
          selectedVideoIndex: 0,
          inputMode: 'upload',
          status: 'success',
          errorMessage: null,
        } as Partial<CanvasNodeData>);
      } else {
        onUpdateNode(selectedNodeId, {
          audio: media,
          inputMode: 'upload',
          status: 'success',
          errorMessage: null,
        } as Partial<CanvasNodeData>);
      }
      toast.success(`已上传：${file.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '上传失败');
    } finally {
      setUploading(false);
    }
  };

  const insertCharacterMention = (displayName: string) => {
    const tag = `@${displayName}`;
    const curr = selectedNodeData.prompt || '';
    if (curr.includes(tag)) {
      toast.info(`提示词中已包含 ${tag}`);
      return;
    }
    const next = curr.trim() ? `${curr.trim()} ${tag} ` : `${tag} `;
    onUpdateNode(selectedNodeId, { prompt: next } as Partial<CanvasNodeData>);
  };

  const isVideoAssemble =
    selectedNodeData.nodeType === 'video' &&
    (selectedNodeData.model === 'gflow-video-assemble' ||
      selectedNodeData.referenceMode === 'video_assemble');

  const handlePolishPrompt = async () => {
    if (!selectedNodeId || !selectedNodeData) return;
    const rawPrompt = selectedNodeData.prompt.trim();
    if (!rawPrompt) {
      toast.error('请先输入一段基础描述或草稿');
      return;
    }
    try {
      setPolishing(true);
      const kindLabel =
        selectedNodeData.nodeType === 'character'
          ? '角色外观设定'
          : selectedNodeData.nodeType === 'image'
            ? '静态关键帧生图'
            : selectedNodeData.nodeType === 'video'
              ? '视频分镜生成'
              : '配音旁白台词';
      const instruction =
        selectedNodeData.nodeType === 'audio'
          ? `请润色以下配音旁白文案，让语气自然流畅、适合中文口播朗读，直接输出最终文案：\n\n${rawPrompt}`
          : selectedNodeData.nodeType === 'character'
            ? `请将以下角色外观描述润色为适合 Google Flow 角色实体创建的【简体中文】细致定妆照描述（含画风比例、脸型神态、发型头饰、服饰材质与光影），必须明确要求「纯白干净无杂物背景、专业柔和棚拍均匀布光、人物居中、无任何风景或多余背景元素、画面中不要出现任何文字」，直接输出最终中文描述：\n\n${rawPrompt}`
            : `请将以下${kindLabel}提示词润色为画面感强、运镜与光影具体的【简体中文】专业提示词（保留原意，必须以「画面中不要出现任何文字：」开头），直接输出最终中文提示词正文：\n\n${rawPrompt}`;

      const res = await fetch('/api/agy/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: instruction,
          model: agyDefaultModel || undefined,
          contextText: upstreamBadges
            .filter((b) => b.nodeType === 'note' || b.nodeType === 'text')
            .map((b) => `上游${b.roleLabel}：${b.title}`),
        }),
      });
      const json = await res.json();
      if (!res.ok || json.code !== 0 || !json.data?.text) {
        throw new Error(json.message || 'AI 润色失败');
      }
      onUpdateNode(selectedNodeId, {
        prompt: String(json.data.text).trim(),
      } as Partial<CanvasNodeData>);
      toast.success('已通过 Antigravity CLI 润色提示词');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'AI 润色失败');
    } finally {
      setPolishing(false);
    }
  };

  const runButtonLabel =
    selectedNodeData.nodeType === 'character'
      ? selectedNodeData.characterMode === 'existing'
        ? '同步角色状态'
        : selectedNodeData.entityId
          ? '重新生成角色（重绘）'
          : '创建并入库角色'
      : selectedNodeData.nodeType === 'audio' &&
          selectedNodeData.model === 'gflow-edge-tts'
        ? '合成配音（免费）'
        : isVideoAssemble
          ? '开始拼接（免积分）'
          : selectedNodeData.nodeType === 'text'
            ? '运行 AI 处理'
            : selectedNodeData.nodeType === 'image'
              ? '生成图片'
              : selectedNodeData.nodeType === 'video'
                ? selectedNodeData.model === 'comfyui-video'
                  ? '生成视频（ComfyUI）'
                  : '生成视频'
                : '执行节点';

  const currentAccept =
    selectedNodeData.nodeType === 'image' ||
    selectedNodeData.nodeType === 'character'
      ? 'image/png,image/jpeg,image/webp,image/gif'
      : selectedNodeData.nodeType === 'video'
        ? 'video/mp4,video/quicktime,video/webm'
        : 'audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/aac';

  return (
    <aside
      aria-label="节点属性检查器"
      className="flex h-full w-[332px] shrink-0 flex-col border-l border-slate-200 bg-white"
    >
      {/* Inspector Header (40px) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            className={`inline-flex size-6 shrink-0 items-center justify-center rounded-md ${meta.iconBg} ${meta.iconColor}`}
          >
            <TypeIcon type={selectedNodeData.nodeType} className="size-3.5" />
          </span>
          <input
            aria-label="节点名称"
            value={selectedNodeData.title}
            onChange={(e) =>
              onUpdateNode(selectedNodeId, {
                title: e.target.value,
              } as Partial<CanvasNodeData>)
            }
            className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-[13px] font-semibold text-slate-900 hover:bg-slate-100 focus:bg-white focus:outline-none"
          />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label="复制节点"
            onClick={() => onDuplicateNode(selectedNodeId)}
            className="inline-flex size-7 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
          >
            <Copy className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="删除节点"
            onClick={() => onDeleteNode(selectedNodeId)}
            className="inline-flex size-7 items-center justify-center rounded-md text-slate-500 transition hover:bg-red-50 hover:text-red-600"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="取消选中"
            onClick={() => onSelectNode(null)}
            className="inline-flex size-7 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Scrollable Inspector Body */}
      <div className="studio-scroll flex-1 space-y-3 overflow-y-auto p-3">
        {/* Upstream Connected Inputs */}
        {upstreamBadges.length > 0 ? (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-slate-500">
              已接入上游（{upstreamBadges.length}）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {upstreamBadges.map((b) => (
                <button
                  key={`${b.nodeId}-${b.roleLabel}`}
                  type="button"
                  onClick={() => onSelectNode(b.nodeId)}
                  className="inline-flex max-w-full items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50"
                >
                  <span className="font-semibold text-indigo-700">
                    {b.roleLabel}
                  </span>
                  <span className="truncate text-slate-600">{b.title}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* NOTE */}
        {selectedNodeData.nodeType === 'note' ? (
          <div className="space-y-2.5">
            <div className="space-y-1.5">
              <Label htmlFor="ins-note" className="text-[11px] font-medium text-slate-600">
                备注内容（连线到下游可作为提示词上下文）
              </Label>
              <Textarea
                id="ins-note"
                value={noteHtmlToText(selectedNodeData.noteHtml)}
                onChange={(e) =>
                  onUpdateNode(selectedNodeId, {
                    noteHtml: textToNoteHtml(e.target.value),
                  } as Partial<CanvasNodeData>)
                }
                placeholder="写下镜头要求、风格参考、禁止项等…"
                className="studio-scroll min-h-[150px] resize-y border-amber-200 bg-amber-50/40 text-xs leading-5 text-slate-900 placeholder:text-slate-400"
              />
            </div>

            {(() => {
              const spec = normalizeCanvasDirectorSpec(
                selectedNodeData.directorSpec
              );
              const updateSpec = (patch: Partial<CanvasDirectorSpec>) => {
                onUpdateNode(selectedNodeId, {
                  directorSpec: { ...spec, ...patch },
                } as Partial<CanvasNodeData>);
              };
              const applyPreset = (patch: Partial<CanvasDirectorSpec>) => {
                const next = { ...spec, ...patch };
                if (onApplyDirectorSpec) {
                  onApplyDirectorSpec(selectedNodeId, next);
                } else {
                  updateSpec(patch);
                }
              };
              return (
                <div className="space-y-2 rounded-lg border border-amber-200/90 bg-amber-50/50 p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-amber-950">
                      全局画幅与清晰度
                    </span>
                    <span className="text-[10px] text-amber-700/90">
                      单节点可独立微调
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        applyPreset({
                          imageResolution: '1K',
                          videoResolution: '360p',
                        })
                      }
                      className="inline-flex h-7 items-center justify-center rounded-md border border-slate-300 bg-white px-2 text-[11px] font-medium text-slate-700 transition hover:border-amber-400 hover:bg-amber-50"
                    >
                      试跑省分 · 1K/360p
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        applyPreset({
                          imageResolution: '2K',
                          videoResolution: '1080p',
                        })
                      }
                      className="inline-flex h-7 items-center justify-center rounded-md border border-indigo-200 bg-indigo-50 px-2 text-[11px] font-medium text-indigo-700 transition hover:bg-indigo-100"
                    >
                      精出高清 · 2K/1080p
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    <div className="space-y-1">
                      <Label className="text-[10px] font-medium text-slate-600">
                        画幅
                      </Label>
                      <Select
                        value={spec.aspectRatio}
                        onValueChange={(value) =>
                          updateSpec({
                            aspectRatio: value as '16:9' | '9:16',
                          })
                        }
                      >
                        <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="border-slate-200 bg-white text-slate-900">
                          <SelectItem value="16:9" className="text-xs">16:9 横屏</SelectItem>
                          <SelectItem value="9:16" className="text-xs">9:16 竖屏</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] font-medium text-slate-600">
                        关键帧
                      </Label>
                      <Select
                        value={spec.imageResolution}
                        onValueChange={(value) =>
                          updateSpec({
                            imageResolution: value as '1K' | '2K',
                          })
                        }
                      >
                        <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="border-slate-200 bg-white text-slate-900">
                          <SelectItem value="1K" className="text-xs">1K 试跑</SelectItem>
                          <SelectItem value="2K" className="text-xs">2K 高清</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] font-medium text-slate-600">
                        视频
                      </Label>
                      <Select
                        value={spec.videoResolution}
                        onValueChange={(value) =>
                          updateSpec({
                            videoResolution: value as '360p' | '720p' | '1080p',
                          })
                        }
                      >
                        <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="border-slate-200 bg-white text-slate-900">
                          <SelectItem value="360p" className="text-xs">360p 试跑</SelectItem>
                          <SelectItem value="720p" className="text-xs">720p 标准</SelectItem>
                          <SelectItem value="1080p" className="text-xs">1080p 超分</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {onApplyDirectorSpec ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onApplyDirectorSpec(selectedNodeId, spec)}
                      className="h-7 w-full border-amber-300 bg-white text-[11px] font-medium text-amber-900 hover:bg-amber-100/70"
                    >
                      同步到全画布分镜节点
                    </Button>
                  ) : null}
                </div>
              );
            })()}

            {onOpenStoryboardForNode ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  onOpenStoryboardForNode(
                    selectedNodeId,
                    noteHtmlToText(selectedNodeData.noteHtml)
                  )
                }
                className="h-8 w-full gap-1.5 border-indigo-200 bg-indigo-50/70 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
              >
                <Sparkles className="size-3.5" aria-hidden="true" />
                交给 AI 实时拆解为分镜
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* TEXT */}
        {selectedNodeData.nodeType === 'text' ? (
          <div className="space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <Label htmlFor="ins-text-model" className="text-[11px] font-medium text-slate-600">
                  文本模型
                </Label>
                <div className="flex items-center gap-1">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      agyAvailable && agyModels.length > 0
                        ? 'bg-emerald-50 text-emerald-700'
                        : agyLoading
                          ? 'bg-slate-100 text-slate-600'
                          : 'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {agyAvailable && agyModels.length > 0
                      ? `Antigravity · ${agyModels.length}`
                      : agyLoading
                        ? '读取中…'
                        : '未检测到 agy'}
                  </span>
                  <button
                    type="button"
                    aria-label="刷新 Antigravity CLI 模型列表"
                    disabled={agyLoading}
                    onClick={onRefreshAgyModels}
                    className="inline-flex h-5 items-center gap-0.5 rounded px-1 text-[10px] text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`size-2.5 ${agyLoading ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    刷新
                  </button>
                </div>
              </div>

              {agyModels.length > 0 && !customModelMode ? (
                <Select
                  value={
                    agyModels.some((m) => m.id === selectedNodeData.model)
                      ? selectedNodeData.model
                      : agyModels.some((m) => m.id === agyDefaultModel)
                        ? agyDefaultModel
                        : agyModels[0].id
                  }
                  onValueChange={(value) => {
                    if (value === '__custom__') {
                      setCustomModelMode(true);
                      return;
                    }
                    onUpdateNode(selectedNodeId, {
                      model: value,
                    } as Partial<CanvasNodeData>);
                  }}
                >
                  <SelectTrigger
                    id="ins-text-model"
                    size="sm"
                    className="h-7 w-full border-slate-300 bg-white text-xs text-slate-900"
                  >
                    <SelectValue placeholder="选择 Antigravity 模型" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72 border-slate-200 bg-white text-slate-900">
                    {agyModels.map((m) => (
                      <SelectItem key={m.id} value={m.id} className="text-xs">
                        {m.label}
                      </SelectItem>
                    ))}
                    <SelectItem value="__custom__" className="text-xs text-slate-500">
                      自定义模型 ID…
                    </SelectItem>
                  </SelectContent>
                </Select>
              ) : (
                <div className="space-y-1">
                  <Input
                    id="ins-text-model"
                    value={selectedNodeData.model}
                    onChange={(e) =>
                      onUpdateNode(selectedNodeId, {
                        model: e.target.value,
                      } as Partial<CanvasNodeData>)
                    }
                    placeholder={agyDefaultModel || 'gemini-4-hydrogen-medium'}
                    className="h-7 border-slate-300 bg-white text-xs text-slate-900"
                  />
                  {agyModels.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setCustomModelMode(false)}
                      className="text-[10px] text-indigo-600 hover:underline"
                    >
                      返回 Antigravity 模型下拉
                    </button>
                  ) : null}
                </div>
              )}
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="ins-text-prompt" className="text-[11px] font-medium text-slate-600">
                  指令提示词
                </Label>
                <span className="text-[10px] text-slate-400">
                  {selectedNodeData.prompt.length} 字
                </span>
              </div>
              <div className="flex flex-wrap gap-1 pb-0.5">
                {[
                  {
                    label: '扩写分镜',
                    tpl: '请根据上游内容扩写为画面感强、包含景别/运镜/光影细节的视频分镜提示词（注明画面中不要出现文字）。',
                  },
                  {
                    label: '生成旁白',
                    tpl: '请根据上游主题撰写一段自然流畅、约 60–90 字的中文短视频旁白解说词。',
                  },
                  {
                    label: '拆解多镜头',
                    tpl: '请将上游创意拆解为 3 个连贯的短视频分镜，每个镜头包含画面描述、运镜方式与建议时长。',
                  },
                  {
                    label: '转英文提示词',
                    tpl: '请将上游分镜说明改写为适合 Google Flow / Veo 使用的高质量英文视频生成提示词，保留原意并强调 NO TEXT IN THE IMAGE。',
                  },
                ].map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() =>
                      onUpdateNode(selectedNodeId, {
                        prompt: chip.tpl,
                      } as Partial<CanvasNodeData>)
                    }
                    className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 transition hover:bg-indigo-100"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
              <Textarea
                id="ins-text-prompt"
                value={selectedNodeData.prompt}
                onChange={(e) =>
                  onUpdateNode(selectedNodeId, {
                    prompt: e.target.value,
                  } as Partial<CanvasNodeData>)
                }
                placeholder="例如：将上游分镜说明润色为更详细的视频分镜提示词…"
                className="studio-scroll min-h-[100px] border-slate-300 bg-white text-xs leading-5 text-slate-900"
              />
            </div>

            {selectedNodeData.status === 'error' &&
            selectedNodeData.errorMessage ? (
              <div
                role="alert"
                className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] leading-4 text-red-800"
              >
                <div className="flex gap-2">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" aria-hidden="true" />
                  <span className="whitespace-pre-line break-words">{selectedNodeData.errorMessage}</span>
                </div>
                {onRepairNodePrompt && selectedNodeData.prompt.trim() ? (
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={repairingNodeId === selectedNodeId || isExecuting}
                      onClick={() => onRepairNodePrompt(selectedNodeId)}
                      className="h-6 flex-1 gap-1 border-red-200 bg-white px-2 text-[11px] font-medium text-red-700 hover:bg-red-100/70"
                    >
                      {repairingNodeId === selectedNodeId ? (
                        <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Sparkles className="size-3" aria-hidden="true" />
                      )}
                      {repairingNodeId === selectedNodeId
                        ? 'AI 调整中…'
                        : 'AI 按错误调整提示词（免费）'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={repairingNodeId === selectedNodeId || isExecuting}
                      onClick={() =>
                        onRepairNodePrompt(selectedNodeId, { retryMode: 'node' })
                      }
                      className="h-6 shrink-0 gap-1 border-indigo-200 bg-white px-2 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50"
                    >
                      调整并重试
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="ins-text-out" className="text-[11px] font-medium text-slate-600">
                  输出文本（可直接编辑）
                </Label>
                {selectedNodeData.plainText ? (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(selectedNodeData.plainText);
                      toast.success('已复制文本');
                    }}
                    className="text-[11px] text-indigo-600 hover:underline"
                  >
                    复制
                  </button>
                ) : null}
              </div>
              <Textarea
                id="ins-text-out"
                value={selectedNodeData.plainText}
                onChange={(e) =>
                  onUpdateNode(selectedNodeId, {
                    plainText: e.target.value,
                  } as Partial<CanvasNodeData>)
                }
                placeholder="执行后输出结果将显示在这里，也可直接粘贴文本…"
                className="studio-scroll min-h-[120px] border-slate-300 bg-slate-50 text-xs leading-5 text-slate-900"
              />
            </div>
            {onOpenStoryboardForNode ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  onOpenStoryboardForNode(
                    selectedNodeId,
                    selectedNodeData.plainText.trim() ||
                      selectedNodeData.prompt.trim()
                  )
                }
                className="h-8 w-full gap-1.5 border-indigo-200 bg-indigo-50/70 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
              >
                <Sparkles className="size-3.5" aria-hidden="true" />
                交给 AI 实时拆解为分镜
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* CHARACTER */}
        {selectedNodeData.nodeType === 'character'
          ? (() => {
              const charData = selectedNodeData as CanvasCharacterNodeData;
              const upstreamAvatar = upstreamBadges.find(
                (b) => b.nodeType === 'image'
              );
              const upstreamDesc = upstreamBadges.find(
                (b) => b.nodeType === 'text' || b.nodeType === 'note'
              );
              return (
                <div className="space-y-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void handleUploadFile(file);
                    }}
                  />

                  {/* Mode Switch */}
                  <div
                    role="tablist"
                    aria-label="角色来源"
                    className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-0.5"
                  >
                    {(
                      [
                        { id: 'existing', label: '引用已有角色' },
                        { id: 'create', label: '新建 Flow 角色' },
                      ] as const
                    ).map((tab) => {
                      const active = charData.characterMode === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() =>
                            onUpdateNode(selectedNodeId, {
                              characterMode: tab.id,
                            } as Partial<CanvasNodeData>)
                          }
                          className={`h-7 rounded-md text-xs font-medium transition ${
                            active
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  {!flowProjectId ? (
                    runtimeMode === 'local-cli' && localImageProvider !== 'flow' ? (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-[11px] text-emerald-900">
                        纯本地模式：角色定妆照直接由 Codex / Antigravity CLI 原生生成并保存到 <code>output/characters/</code>，无需绑定 Flow 项目。
                      </div>
                    ) : (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                        请先在顶部栏绑定一个 Google Flow 项目后再创建或引用角色。
                      </div>
                    )
                  ) : null}

                  {charData.characterMode === 'existing' ? (
                    <div className="space-y-2.5">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-medium text-slate-600">
                            当前项目角色（{characters.length}）
                          </span>
                          <button
                            type="button"
                            onClick={() => onRefreshCharacters?.(true)}
                            className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                          >
                            <RefreshCw className="size-3" aria-hidden="true" />
                            刷新
                          </button>
                        </div>

                        {characters.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-4 text-center text-[11px] text-slate-500">
                            当前项目暂无已入库角色，可切换到「新建 Flow 角色」创建。
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {characters.map((ch) => {
                              const active =
                                Boolean(charData.entityId) &&
                                charData.entityId === ch.entityId;
                              return (
                                <button
                                  key={ch.entityId || ch.displayName}
                                  type="button"
                                  onClick={() =>
                                    onUpdateNode(selectedNodeId, {
                                      characterMode: 'existing',
                                      characterName: ch.displayName,
                                      title: `@${ch.displayName}`,
                                      entityId: ch.entityId,
                                      flowProjectId: flowProjectId || null,
                                      thumbnailMediaId: ch.thumbnailMediaId,
                                      avatar: ch.thumbnailUrl
                                        ? {
                                            url: ch.thumbnailUrl,
                                            source: 'generated',
                                            localPath:
                                              ch.thumbnailLocalPath || null,
                                          }
                                        : charData.avatar,
                                      voice: ch.voice || '',
                                      personality:
                                        ch.personality || charData.personality,
                                      status: 'success',
                                      errorMessage: null,
                                    } as Partial<CanvasNodeData>)
                                  }
                                  className={`flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left transition ${
                                    active
                                      ? 'border-violet-400 bg-violet-50 ring-1 ring-inset ring-violet-200'
                                      : 'border-slate-200 bg-white hover:bg-slate-50'
                                  }`}
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    {ch.thumbnailUrl ? (
                                      <img
                                        src={getMediaDisplayUrl(ch.thumbnailUrl)}
                                        alt={ch.displayName}
                                        className="size-8 shrink-0 rounded-md border border-slate-200 bg-slate-100 object-cover object-top"
                                      />
                                    ) : (
                                      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-violet-200 bg-violet-50 text-violet-600">
                                        <UserRound className="size-3.5" aria-hidden="true" />
                                      </span>
                                    )}
                                    <div className="min-w-0">
                                      <div className="truncate text-xs font-semibold text-slate-900">
                                        @{ch.displayName}
                                      </div>
                                      <div className="text-[10px] text-slate-500">
                                        {ch.voice ? `声线: ${ch.voice}` : '默认声线'}
                                        {ch.entityId
                                          ? ` · ID: ${ch.entityId.slice(0, 8)}`
                                          : ''}
                                      </div>
                                    </div>
                                  </div>
                                  {active ? (
                                    <span className="shrink-0 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium text-violet-800">
                                      已绑定
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <Label className="text-[11px] font-medium text-slate-600">
                            定妆照预览
                          </Label>
                          <div className="flex items-center gap-1.5">
                            {charData.avatar?.url ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onPreviewMedia({
                                    url: getMediaDisplayUrl(charData.avatar!.url),
                                    kind: 'image',
                                    title:
                                      charData.title ||
                                      `@${charData.characterName || '角色'}`,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 hover:text-indigo-600"
                              >
                                <Maximize2 className="size-2.5" aria-hidden="true" />
                                放大
                              </button>
                            ) : null}
                            <button
                              type="button"
                              disabled={uploading}
                              onClick={() => fileInputRef.current?.click()}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-violet-700 hover:bg-violet-50"
                            >
                              <Upload className="size-2.5" aria-hidden="true" />
                              {uploading
                                ? '上传中…'
                                : charData.avatar?.url
                                  ? '更换'
                                  : '上传头像'}
                            </button>
                            {charData.avatar?.url ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onUpdateNode(selectedNodeId, {
                                    avatar: null,
                                  } as Partial<CanvasNodeData>)
                                }
                                className="text-[10px] text-slate-500 hover:text-red-600"
                              >
                                清除
                              </button>
                            ) : null}
                          </div>
                        </div>
                        {charData.avatar?.url ? (
                          <button
                            type="button"
                            onClick={() =>
                              onPreviewMedia({
                                url: getMediaDisplayUrl(charData.avatar!.url),
                                kind: 'image',
                                title:
                                  charData.title ||
                                  `@${charData.characterName || '角色'}`,
                              })
                            }
                            className="group relative block aspect-[16/10] w-full cursor-zoom-in overflow-hidden rounded-lg border border-violet-200 bg-slate-100"
                          >
                            <img
                              src={getMediaDisplayUrl(charData.avatar.url)}
                              alt={charData.characterName || '角色头像'}
                              className="h-full w-full object-cover object-top transition duration-200 group-hover:scale-[1.02]"
                            />
                            <span
                              aria-hidden="true"
                              className="absolute right-1.5 bottom-1.5 inline-flex size-6 items-center justify-center rounded-md border border-slate-200 bg-white/90 text-slate-700 opacity-0 shadow-xs transition group-hover:opacity-100"
                            >
                              <Maximize2 className="size-3" />
                            </span>
                          </button>
                        ) : null}
                      </div>

                      <div className="space-y-1">
                        <Label
                          htmlFor="ins-char-existing-desc"
                          className="text-[11px] font-medium text-slate-600"
                        >
                          人设备注（连线到文本节点时自动传递）
                        </Label>
                        <Textarea
                          id="ins-char-existing-desc"
                          value={charData.prompt}
                          onChange={(e) =>
                            onUpdateNode(selectedNodeId, {
                              prompt: e.target.value,
                            } as Partial<CanvasNodeData>)
                          }
                          placeholder="简述角色外形、服装或性格特征…"
                          className="min-h-[60px] border-slate-300 bg-white text-xs text-slate-900"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {charData.entityId ? (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] text-emerald-800">
                          <span className="truncate font-medium">
                            已入库 Flow · ID: {charData.entityId.slice(0, 8)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateNode(selectedNodeId, {
                                entityId: null,
                                thumbnailMediaId: null,
                                avatar: null,
                                status: 'idle',
                                errorMessage: null,
                              } as Partial<CanvasNodeData>)
                            }
                            className="shrink-0 text-[10px] underline hover:text-emerald-950"
                          >
                            解绑新建
                          </button>
                        </div>
                      ) : null}

                      <div className="space-y-1">
                        <Label
                          htmlFor="ins-char-name"
                          className="text-[11px] font-medium text-slate-600"
                        >
                          角色名称
                        </Label>
                        <Input
                          id="ins-char-name"
                          value={charData.characterName}
                          onChange={(e) => {
                            const nextName = e.target.value;
                            onUpdateNode(selectedNodeId, {
                              characterName: nextName,
                              ...(nextName.trim()
                                ? { title: `@${nextName.trim()}` }
                                : {}),
                            } as Partial<CanvasNodeData>);
                          }}
                          placeholder="例如：诸葛亮 / LinMei"
                          className="h-8 border-slate-300 bg-white text-xs text-slate-900"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <Label
                            htmlFor="ins-char-prompt"
                            className="text-[11px] font-medium text-slate-600"
                          >
                            外观描述（facePrompt）
                          </Label>
                          <button
                            type="button"
                            disabled={polishing}
                            onClick={() => void handlePolishPrompt()}
                            className="inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10px] font-medium text-indigo-600 transition hover:bg-indigo-50 disabled:opacity-50"
                          >
                            {polishing ? (
                              <LoaderCircle className="size-2.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Sparkles className="size-2.5" aria-hidden="true" />
                            )}
                            AI 润色
                          </button>
                        </div>
                        <Textarea
                          id="ins-char-prompt"
                          value={charData.prompt}
                          onChange={(e) =>
                            onUpdateNode(selectedNodeId, {
                              prompt: e.target.value,
                            } as Partial<CanvasNodeData>)
                          }
                          placeholder={
                            upstreamDesc
                              ? `已接入上游「${upstreamDesc.title}」，可补充细节或留空直接使用…`
                              : '描述画风、脸型、发型、服饰与光影…'
                          }
                          className="min-h-[76px] border-slate-300 bg-white text-xs leading-5 text-slate-900"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label
                          htmlFor="ins-char-body"
                          className="text-[11px] font-medium text-slate-600"
                        >
                          服装与体型（可选，用于三视图）
                        </Label>
                        <Input
                          id="ins-char-body"
                          value={charData.bodyPrompt}
                          onChange={(e) =>
                            onUpdateNode(selectedNodeId, {
                              bodyPrompt: e.target.value,
                            } as Partial<CanvasNodeData>)
                          }
                          placeholder="例如：绯红镶金东吴战甲，披风，腰佩长剑"
                          className="h-8 border-slate-300 bg-white text-xs text-slate-900"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label
                          htmlFor="ins-char-voice"
                          className="text-[11px] font-medium text-slate-600"
                        >
                          预设声线（可选）
                        </Label>
                        <Input
                          id="ins-char-voice"
                          value={charData.voice}
                          onChange={(e) =>
                            onUpdateNode(selectedNodeId, {
                              voice: e.target.value,
                            } as Partial<CanvasNodeData>)
                          }
                          placeholder="例如：Aoede / Puck / Kore（留空用默认）"
                          className="h-8 border-slate-300 bg-white text-xs text-slate-900"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <Label className="text-[11px] font-medium text-slate-600">
                            定妆参考图（可选，上传则零图片配额）
                          </Label>
                          <button
                            type="button"
                            disabled={uploading}
                            onClick={() => fileInputRef.current?.click()}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-violet-700 hover:bg-violet-50"
                          >
                            <Upload className="size-2.5" aria-hidden="true" />
                            {uploading
                              ? '上传中…'
                              : charData.avatar?.url
                                ? '更换'
                                : '上传本地头像'}
                          </button>
                        </div>
                        {charData.avatar?.url ? (
                          <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                onPreviewMedia({
                                  url: getMediaDisplayUrl(charData.avatar!.url),
                                  kind: 'image',
                                  title:
                                    charData.title ||
                                    `@${charData.characterName || '角色'}`,
                                })
                              }
                              className="flex min-w-0 cursor-zoom-in items-center gap-2 text-left"
                            >
                              <img
                                src={getMediaDisplayUrl(charData.avatar.url)}
                                alt="定妆照"
                                className="size-10 shrink-0 rounded object-cover object-top"
                              />
                              <span className="truncate text-[11px] text-emerald-800 underline-offset-2 hover:underline">
                                已绑定定妆照（点击放大）
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateNode(selectedNodeId, {
                                  avatar: null,
                                } as Partial<CanvasNodeData>)
                              }
                              className="shrink-0 text-[10px] text-slate-500 hover:text-red-600"
                            >
                              清除
                            </button>
                          </div>
                        ) : upstreamAvatar ? (
                          <div className="rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[11px] text-violet-800">
                            将自动使用上游图片「{upstreamAvatar.title}」作为定妆照入库。
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {charData.status === 'error' && charData.errorMessage ? (
                    <div
                      role="alert"
                      className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] leading-4 text-red-800"
                    >
                      <div className="flex gap-2">
                        <AlertCircle
                          className="mt-0.5 size-3.5 shrink-0 text-red-600"
                          aria-hidden="true"
                        />
                        <span className="whitespace-pre-line break-words">{charData.errorMessage}</span>
                      </div>
                      {onRepairNodePrompt && charData.prompt.trim() ? (
                        <div className="flex items-center gap-1.5 pt-0.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={repairingNodeId === selectedNodeId || isExecuting}
                            onClick={() => onRepairNodePrompt(selectedNodeId)}
                            className="h-6 flex-1 gap-1 border-red-200 bg-white px-2 text-[11px] font-medium text-red-700 hover:bg-red-100/70"
                          >
                            {repairingNodeId === selectedNodeId ? (
                              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Sparkles className="size-3" aria-hidden="true" />
                            )}
                            {repairingNodeId === selectedNodeId
                              ? 'AI 调整中…'
                              : 'AI 按错误调整提示词（免费）'}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={repairingNodeId === selectedNodeId || isExecuting}
                            onClick={() =>
                              onRepairNodePrompt(selectedNodeId, { retryMode: 'node' })
                            }
                            className="h-6 shrink-0 gap-1 border-indigo-200 bg-white px-2 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50"
                          >
                            调整并重试
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <p className="rounded-md border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-[10px] leading-4 text-slate-500">
                    连线到下游「图片」或「视频（参考图 / 自动）」节点后，自动注入该角色实体锁定人物一致性；同时兼容在提示词中直接写{' '}
                    <code className="rounded bg-white px-1 text-violet-700">
                      @{charData.characterName || '角色名'}
                    </code>
                    。
                  </p>
                </div>
              );
            })()
          : null}

        {/* IMAGE / VIDEO / AUDIO */}
        {selectedNodeData.nodeType === 'image' ||
        selectedNodeData.nodeType === 'video' ||
        selectedNodeData.nodeType === 'audio' ? (
          <>
            {/* Segmented Mode Toggle */}
            <div
              role="tablist"
              aria-label="输入方式"
              className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-0.5"
            >
              {(
                [
                  { id: 'generate', label: 'AI 生成' },
                  { id: 'upload', label: '本地上传' },
                ] as const
              ).map((tab) => {
                const active = selectedNodeData.inputMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() =>
                      onUpdateNode(selectedNodeId, {
                        inputMode: tab.id,
                      } as Partial<CanvasNodeData>)
                    }
                    className={`h-7 rounded-md text-xs font-medium transition ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {selectedNodeData.inputMode === 'upload' ? (
              <div className="space-y-2.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={currentAccept}
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleUploadFile(file);
                  }}
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center transition hover:border-indigo-400 hover:bg-indigo-50/40 disabled:opacity-60"
                >
                  {uploading ? (
                    <LoaderCircle className="size-6 animate-spin text-indigo-600" />
                  ) : (
                    <Upload className="size-6 text-slate-400" aria-hidden="true" />
                  )}
                  <div className="text-xs font-medium text-slate-800">
                    {uploading ? '上传中…' : '点击选择本地文件'}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    保存在 data/media/，支持零配置流式播放
                  </div>
                </button>

                {selectedNodeData.nodeType === 'video' ? (
                  <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                    <Label
                      htmlFor="ins-video-url"
                      className="text-[11px] font-medium text-slate-700"
                    >
                      或粘贴视频 URL 一键拉取
                    </Label>
                    <div className="flex items-center gap-1.5">
                      <Input
                        id="ins-video-url"
                        value={videoUrlInput || selectedNodeData.sourceUrl || ''}
                        onChange={(e) => setVideoUrlInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !importingVideoUrl) {
                            e.preventDefault();
                            void handleImportVideoUrl();
                          }
                        }}
                        placeholder="https://... (MP4 直链或主流平台链接)"
                        className="h-7 border-slate-300 bg-white text-[11px] text-slate-900"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={importingVideoUrl}
                        onClick={() => void handleImportVideoUrl()}
                        className="h-7 shrink-0 bg-indigo-600 px-2.5 text-[11px] text-white hover:bg-indigo-700"
                      >
                        {importingVideoUrl ? (
                          <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                        ) : (
                          '拉取'
                        )}
                      </Button>
                    </div>
                    {selectedNodeData.sourceTitle ? (
                      <p className="truncate text-[10px] text-slate-500">
                        已导入：{selectedNodeData.sourceTitle}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-3">
                {/* Model Picker */}
                <div className="space-y-1">
                  <Label htmlFor="ins-model" className="text-[11px] font-medium text-slate-600">
                    模型
                  </Label>
                  <Select
                    value={selectedNodeData.model}
                    onValueChange={(value) => {
                      if (selectedNodeData.nodeType === 'image') {
                        const normalized = normalizeCanvasImageSettingsForModel({
                          model: value,
                          aspectRatio: selectedNodeData.aspectRatio,
                          resolution: selectedNodeData.resolution,
                        });
                        onUpdateNode(selectedNodeId, {
                          model: value,
                          ...normalized,
                        } as Partial<CanvasNodeData>);
                      } else if (selectedNodeData.nodeType === 'video') {
                        const normalized = normalizeCanvasVideoSettingsForModel({
                          model: value,
                          aspectRatio: selectedNodeData.aspectRatio,
                          resolution: selectedNodeData.resolution,
                          duration: selectedNodeData.duration,
                        });
                        const textTarget: 'gflow' | 'comfyui' | null =
                          value === 'comfyui-video'
                            ? 'comfyui'
                            : value.startsWith('gflow-') &&
                                value !== 'gflow-video-assemble'
                              ? 'gflow'
                              : null;
                        const nextTitle = textTarget
                          ? syncVideoTextForEngine(
                              selectedNodeData.title,
                              textTarget
                            )
                          : selectedNodeData.title;
                        const nextSubtitle = textTarget
                          ? syncVideoTextForEngine(
                              selectedNodeData.subtitle,
                              textTarget
                            )
                          : selectedNodeData.subtitle;
                        onUpdateNode(selectedNodeId, {
                          model: value,
                          ...normalized,
                          ...(nextTitle !== selectedNodeData.title
                            ? { title: nextTitle }
                            : {}),
                          ...(nextSubtitle !== selectedNodeData.subtitle
                            ? { subtitle: nextSubtitle }
                            : {}),
                          ...(value === 'comfyui-video'
                            ? { maxCredits: 0 }
                            : {}),
                          ...(value === 'gflow-video-assemble'
                            ? { referenceMode: 'video_assemble' as const }
                            : {}),
                        } as Partial<CanvasNodeData>);
                      } else {
                        onUpdateNode(selectedNodeId, {
                          model: value,
                        } as Partial<CanvasNodeData>);
                      }
                    }}
                  >
                    <SelectTrigger
                      id="ins-model"
                      className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="border-slate-200 bg-white text-slate-900">
                      {(selectedNodeData.nodeType === 'image'
                        ? IMAGE_MODELS
                        : selectedNodeData.nodeType === 'video'
                          ? VIDEO_MODELS
                          : AUDIO_MODELS
                      ).map((item) => (
                        <SelectItem
                          key={item.model}
                          value={item.model}
                          className="text-xs"
                        >
                          {getPublicModelLabel(item.model)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Prompt + @Character Quick Insert */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="ins-prompt" className="text-[11px] font-medium text-slate-600">
                      {selectedNodeData.nodeType === 'audio'
                        ? '配音台词文本'
                        : isVideoAssemble
                          ? '拼接说明（可选）'
                          : '提示词'}
                    </Label>
                    <div className="flex items-center gap-1.5">
                      {!isVideoAssemble && agyAvailable ? (
                        <button
                          type="button"
                          disabled={polishing}
                          onClick={() => void handlePolishPrompt()}
                          className="inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10px] font-medium text-indigo-600 transition hover:bg-indigo-50 disabled:opacity-50"
                        >
                          {polishing ? (
                            <LoaderCircle className="size-2.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Sparkles className="size-2.5" aria-hidden="true" />
                          )}
                          {polishing ? '润色中…' : 'AI 润色'}
                        </button>
                      ) : null}
                      <span className="text-[10px] text-slate-400">
                        {selectedNodeData.prompt.length} 字
                      </span>
                    </div>
                  </div>
                  {characters.length > 0 && selectedNodeData.nodeType !== 'audio' ? (
                    <div className="flex flex-wrap gap-1 pb-0.5">
                      {characters.map((ch) => (
                        <button
                          key={ch.entityId || ch.displayName}
                          type="button"
                          onClick={() => insertCharacterMention(ch.displayName)}
                          className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 transition hover:bg-indigo-100"
                        >
                          +@{ch.displayName}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <Textarea
                    id="ins-prompt"
                    value={selectedNodeData.prompt}
                    onChange={(e) =>
                      onUpdateNode(selectedNodeId, {
                        prompt: e.target.value,
                      } as Partial<CanvasNodeData>)
                    }
                    placeholder={
                      selectedNodeData.nodeType === 'audio'
                        ? '输入需要合成的中文或英文旁白…'
                        : isVideoAssemble
                          ? '留空即可自动按顺序拼接上游视频并混入旁白…'
                          : '描述画面主体、运镜方式、光影与氛围（建议注明「画面不要出现文字」）…'
                    }
                    className="studio-scroll min-h-[112px] resize-y border-slate-300 bg-white text-xs leading-5 text-slate-900 placeholder:text-slate-400"
                  />
                </div>

                {/* Compact 2-Column Parameter Grid */}
                {selectedNodeData.nodeType === 'image' ? (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label htmlFor="ins-img-scene" className="text-[11px] font-medium text-slate-600">
                        生成模式
                      </Label>
                      <Select
                        value={selectedNodeData.sceneMode}
                        onValueChange={(value) =>
                          onUpdateNode(selectedNodeId, {
                            sceneMode: value,
                          } as Partial<CanvasNodeData>)
                        }
                      >
                        <SelectTrigger
                          id="ins-img-scene"
                          className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="border-slate-200 bg-white text-slate-900">
                          <SelectItem value="auto" className="text-xs">自动推断</SelectItem>
                          <SelectItem value="text-to-image" className="text-xs">文生图</SelectItem>
                          <SelectItem value="image-to-image" className="text-xs">图生图</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor="ins-img-ar" className="text-[11px] font-medium text-slate-600">
                        画幅比例
                      </Label>
                      <Select
                        value={selectedNodeData.aspectRatio}
                        onValueChange={(value) =>
                          onUpdateNode(selectedNodeId, {
                            aspectRatio: value,
                          } as Partial<CanvasNodeData>)
                        }
                      >
                        <SelectTrigger
                          id="ins-img-ar"
                          className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="border-slate-200 bg-white text-slate-900">
                          {getCanvasImageAspectRatioOptions(selectedNodeData.model).map(
                            (ratio) => (
                              <SelectItem key={ratio} value={ratio} className="text-xs">
                                {ratio}
                              </SelectItem>
                            )
                          )}
                        </SelectContent>
                      </Select>
                    </div>

                    {selectedNodeData.model === 'gflow-nano-banana-3' ? (
                      <div className="space-y-1">
                        <Label htmlFor="ins-img-res" className="text-[11px] font-medium text-slate-600">
                          分辨率
                        </Label>
                        <Select
                          value={selectedNodeData.resolution || '2K'}
                          onValueChange={(value) =>
                            onUpdateNode(selectedNodeId, {
                              resolution: value,
                            } as Partial<CanvasNodeData>)
                          }
                        >
                          <SelectTrigger
                            id="ins-img-res"
                            className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="border-slate-200 bg-white text-slate-900">
                            <SelectItem value="1K" className="text-xs">1K</SelectItem>
                            <SelectItem value="2K" className="text-xs">2K</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {selectedNodeData.nodeType === 'video' ? (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="col-span-2 space-y-1">
                      <Label htmlFor="ins-vid-mode" className="text-[11px] font-medium text-slate-600">
                        视频模式
                      </Label>
                      <Select
                        value={selectedNodeData.referenceMode}
                        onValueChange={(value) =>
                          onUpdateNode(selectedNodeId, {
                            referenceMode: value,
                          } as Partial<CanvasNodeData>)
                        }
                      >
                        <SelectTrigger
                          id="ins-vid-mode"
                          className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="border-slate-200 bg-white text-slate-900">
                          {VIDEO_MODE_OPTIONS.map((opt) => (
                            <SelectItem
                              key={opt.value}
                              value={opt.value}
                              className="text-xs"
                            >
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {!isVideoAssemble ? (
                      <>
                        {getCanvasVideoAspectRatioOptions(selectedNodeData.model).length >
                        0 ? (
                          <div className="space-y-1">
                            <Label htmlFor="ins-vid-ar" className="text-[11px] font-medium text-slate-600">
                              画幅比例
                            </Label>
                            <Select
                              value={selectedNodeData.aspectRatio}
                              onValueChange={(value) =>
                                onUpdateNode(selectedNodeId, {
                                  aspectRatio: value,
                                } as Partial<CanvasNodeData>)
                              }
                            >
                              <SelectTrigger
                                id="ins-vid-ar"
                                className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="border-slate-200 bg-white text-slate-900">
                                {getCanvasVideoAspectRatioOptions(
                                  selectedNodeData.model
                                ).map((item) => (
                                  <SelectItem key={item} value={item} className="text-xs">
                                    {item}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        ) : null}

                        {getCanvasVideoResolutionOptions(selectedNodeData.model).length >
                        0 ? (
                          <div className="space-y-1">
                            <Label htmlFor="ins-vid-res" className="text-[11px] font-medium text-slate-600">
                              清晰度
                            </Label>
                            <Select
                              value={selectedNodeData.resolution}
                              onValueChange={(value) =>
                                onUpdateNode(selectedNodeId, {
                                  resolution: value,
                                } as Partial<CanvasNodeData>)
                              }
                            >
                              <SelectTrigger
                                id="ins-vid-res"
                                className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="border-slate-200 bg-white text-slate-900">
                                {getCanvasVideoResolutionOptions(
                                  selectedNodeData.model
                                ).map((item) => (
                                  <SelectItem key={item} value={item} className="text-xs">
                                    {item === '360p'
                                      ? '360p（试跑 · 1分/秒）'
                                      : item === '720p'
                                        ? '720p（标准 · 3分/秒）'
                                        : item === '1080p' &&
                                            selectedNodeData.model.startsWith('gflow-')
                                          ? '1080p（免费超分）'
                                          : item}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        ) : null}

                        {getCanvasVideoDurationOptions(selectedNodeData.model).length >
                        0 ? (
                          <div className="space-y-1">
                            <Label htmlFor="ins-vid-dur" className="text-[11px] font-medium text-slate-600">
                              时长
                            </Label>
                            <Select
                              value={selectedNodeData.duration}
                              onValueChange={(value) =>
                                onUpdateNode(selectedNodeId, {
                                  duration: value,
                                } as Partial<CanvasNodeData>)
                              }
                            >
                              <SelectTrigger
                                id="ins-vid-dur"
                                className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="max-h-56 border-slate-200 bg-white text-slate-900">
                                {getCanvasVideoDurationOptions(
                                  selectedNodeData.model
                                ).map((item) => (
                                  <SelectItem key={item} value={item} className="text-xs">
                                    {item} 秒
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        ) : null}

                        {selectedNodeData.model === 'comfyui-video' ? (
                          <div className="col-span-2 rounded-md border border-cyan-200/80 bg-cyan-50/70 px-2.5 py-1.5 text-[10px] leading-4 text-cyan-900">
                            通过本地 SSH 隧道 ComfyUI 生成（0 Flow 积分，请在顶部「设置 → 视频生成引擎」配置 API 工作流）。
                          </div>
                        ) : null}

                        {selectedNodeData.model.startsWith('gflow-') ? (
                          <div className="space-y-1">
                            <Label htmlFor="ins-vid-cap" className="text-[11px] font-medium text-slate-600">
                              积分上限
                            </Label>
                            <Input
                              id="ins-vid-cap"
                              type="number"
                              min={0}
                              max={500}
                              value={
                                typeof selectedNodeData.maxCredits === 'number'
                                  ? String(selectedNodeData.maxCredits)
                                  : ''
                              }
                              onChange={(e) => {
                                const raw = e.target.value.trim();
                                onUpdateNode(selectedNodeId, {
                                  maxCredits:
                                    raw === ''
                                      ? null
                                      : Math.max(0, Math.min(500, Number(raw))),
                                } as Partial<CanvasNodeData>);
                              }}
                              placeholder="全局默认"
                              className="h-8 border-slate-300 bg-white text-xs text-slate-900"
                            />
                          </div>
                        ) : null}
                      </>
                    ) : (
                      (() => {
                        const opts = normalizeCanvasAssembleOptions(
                          selectedNodeData.assembleOptions
                        );
                        const updateAssemble = (
                          patch: Partial<CanvasAssembleOptions>
                        ) => {
                          onUpdateNode(selectedNodeId, {
                            assembleOptions: {
                              ...opts,
                              ...patch,
                            },
                          } as Partial<CanvasNodeData>);
                        };
                        return (
                          <div className="col-span-2 space-y-2 rounded-lg border border-emerald-200/90 bg-emerald-50/40 p-2.5">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] font-semibold text-emerald-900">
                                专业成片剪辑参数
                              </span>
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                                免积分
                              </span>
                            </div>

                            <div className="space-y-1">
                              <Label className="text-[10px] font-medium text-slate-600">
                                混音预设（防止人声重叠）
                              </Label>
                              <div className="grid grid-cols-3 gap-1">
                                {(
                                  [
                                    {
                                      id: 'vo_mute_clips',
                                      label: '旁白·静音原声',
                                      clipVolume: 0,
                                    },
                                    {
                                      id: 'vo_light_ambience',
                                      label: '旁白+环境音',
                                      clipVolume: 0.2,
                                    },
                                    {
                                      id: 'dialogue_original',
                                      label: '角色原声对白',
                                      clipVolume: 1,
                                    },
                                  ] as const
                                ).map((preset) => {
                                  const active = opts.mixPreset === preset.id;
                                  return (
                                    <button
                                      key={preset.id}
                                      type="button"
                                      onClick={() =>
                                        updateAssemble({
                                          mixPreset: preset.id,
                                          clipVolume: preset.clipVolume,
                                        })
                                      }
                                      className={`rounded-md border px-1 py-1 text-[10px] font-medium transition ${
                                        active
                                          ? 'border-emerald-500 bg-emerald-600 text-white'
                                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      {preset.label}
                                    </button>
                                  );
                                })}
                              </div>
                              {opts.mixPreset === 'dialogue_original' ? (
                                <p className="text-[10px] leading-3.5 text-emerald-800">
                                  保留分镜原声并自动屏蔽全局旁白，避免人声重叠。
                                </p>
                              ) : null}
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <Label className="text-[10px] font-medium text-slate-600">
                                  镜头转场
                                </Label>
                                <Select
                                  value={opts.transition}
                                  onValueChange={(value) =>
                                    updateAssemble({
                                      transition:
                                        value as CanvasAssembleOptions['transition'],
                                    })
                                  }
                                >
                                  <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent className="border-slate-200 bg-white text-slate-900">
                                    <SelectItem value="dissolve" className="text-xs">柔和叠化</SelectItem>
                                    <SelectItem value="fade" className="text-xs">淡入淡出</SelectItem>
                                    <SelectItem value="fadeblack" className="text-xs">黑场过渡</SelectItem>
                                    <SelectItem value="fadewhite" className="text-xs">闪白冲击</SelectItem>
                                    <SelectItem value="wipeleft" className="text-xs">极速甩镜</SelectItem>
                                    <SelectItem value="slideleft" className="text-xs">疾速推切</SelectItem>
                                    <SelectItem value="zoomin" className="text-xs">冲击拉近</SelectItem>
                                    <SelectItem value="smoothleft" className="text-xs">丝滑横推</SelectItem>
                                    <SelectItem value="none" className="text-xs">硬切（无转场）</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>

                              <div className="space-y-1">
                                <Label className="text-[10px] font-medium text-slate-600">
                                  转场时长
                                </Label>
                                <Select
                                  value={String(opts.transitionDuration)}
                                  disabled={opts.transition === 'none'}
                                  onValueChange={(value) =>
                                    updateAssemble({
                                      transitionDuration: Number(value),
                                    })
                                  }
                                >
                                  <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900 disabled:opacity-50">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent className="border-slate-200 bg-white text-slate-900">
                                    <SelectItem value="0.15" className="text-xs">0.15 秒（冲击快切）</SelectItem>
                                    <SelectItem value="0.18" className="text-xs">0.18 秒</SelectItem>
                                    <SelectItem value="0.2" className="text-xs">0.2 秒</SelectItem>
                                    <SelectItem value="0.3" className="text-xs">0.3 秒</SelectItem>
                                    <SelectItem value="0.5" className="text-xs">0.5 秒</SelectItem>
                                    <SelectItem value="0.6" className="text-xs">0.6 秒（推荐）</SelectItem>
                                    <SelectItem value="0.8" className="text-xs">0.8 秒</SelectItem>
                                    <SelectItem value="1" className="text-xs">1.0 秒</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>

                              <div className="col-span-2 space-y-1">
                                <Label className="text-[10px] font-medium text-slate-600">
                                  运镜节奏 / 特效
                                </Label>
                                <div className="grid grid-cols-3 gap-1">
                                  {(
                                    [
                                      { id: 'none', label: '标准原速' },
                                      { id: 'dynamic_action', label: '动感变速' },
                                      { id: 'bullet_time_climax', label: '热血高潮·子弹时间' },
                                    ] as const
                                  ).map((preset) => {
                                    const active = (opts.motionPreset ?? 'none') === preset.id;
                                    return (
                                      <button
                                        key={preset.id}
                                        type="button"
                                        onClick={() =>
                                          updateAssemble({ motionPreset: preset.id })
                                        }
                                        className={`rounded-md border px-1 py-1 text-[10px] font-medium transition ${
                                          active
                                            ? 'border-emerald-500 bg-emerald-600 text-white'
                                            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                        }`}
                                      >
                                        {preset.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              <div className="space-y-1">
                                <Label className="text-[10px] font-medium text-slate-600">
                                  旁白对时
                                </Label>
                                <Select
                                  value={opts.voiceoverSync}
                                  onValueChange={(value) =>
                                    updateAssemble({
                                      voiceoverSync:
                                        value as CanvasAssembleOptions['voiceoverSync'],
                                    })
                                  }
                                >
                                  <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent className="border-slate-200 bg-white text-slate-900">
                                    <SelectItem value="per_shot" className="text-xs">按分镜自动对时</SelectItem>
                                    <SelectItem value="whole" className="text-xs">整段连续播</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>

                              <div className="space-y-1">
                                <Label className="text-[10px] font-medium text-slate-600">
                                  中文字幕
                                </Label>
                                <Select
                                  value={opts.subtitleStyle}
                                  onValueChange={(value) =>
                                    updateAssemble({
                                      subtitleStyle:
                                        value as CanvasAssembleOptions['subtitleStyle'],
                                    })
                                  }
                                >
                                  <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent className="border-slate-200 bg-white text-slate-900">
                                    <SelectItem value="cinema" className="text-xs">国风宋体</SelectItem>
                                    <SelectItem value="modern" className="text-xs">现代黑体</SelectItem>
                                    <SelectItem value="none" className="text-xs">不加字幕</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>

                              <div className="space-y-1">
                                <Label className="text-[10px] font-medium text-slate-600">
                                  原片环境音
                                </Label>
                                <Select
                                  value={String(opts.clipVolume)}
                                  onValueChange={(value) =>
                                    updateAssemble({ clipVolume: Number(value) })
                                  }
                                >
                                  <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent className="border-slate-200 bg-white text-slate-900">
                                    <SelectItem value="0" className="text-xs">0% 静音</SelectItem>
                                    <SelectItem value="0.2" className="text-xs">20%</SelectItem>
                                    <SelectItem value="0.35" className="text-xs">35%（推荐）</SelectItem>
                                    <SelectItem value="0.6" className="text-xs">60%</SelectItem>
                                    <SelectItem value="1" className="text-xs">100%</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>

                              <div className="space-y-1">
                                <Label className="text-[10px] font-medium text-slate-600">
                                  首尾微裁
                                </Label>
                                <Select
                                  value={String(opts.trimHeadSec)}
                                  onValueChange={(value) => {
                                    const sec = Number(value);
                                    updateAssemble({
                                      trimHeadSec: sec,
                                      trimTailSec: sec,
                                    });
                                  }}
                                >
                                  <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent className="border-slate-200 bg-white text-slate-900">
                                    <SelectItem value="0" className="text-xs">不裁切</SelectItem>
                                    <SelectItem value="0.2" className="text-xs">首尾各 0.2s</SelectItem>
                                    <SelectItem value="0.4" className="text-xs">首尾各 0.4s</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>

                            {/* BGM Row */}
                            <div className="space-y-1 border-t border-emerald-200/70 pt-2">
                              <div className="flex items-center justify-between gap-2">
                                <Label className="text-[10px] font-medium text-slate-600">
                                  BGM 背景配乐
                                </Label>
                                <Select
                                  value={String(opts.musicVolume)}
                                  onValueChange={(value) =>
                                    updateAssemble({ musicVolume: Number(value) })
                                  }
                                >
                                  <SelectTrigger className="h-6 w-[74px] border-slate-300 bg-white text-[10px] text-slate-900">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent className="border-slate-200 bg-white text-slate-900">
                                    <SelectItem value="0.15" className="text-xs">15%</SelectItem>
                                    <SelectItem value="0.22" className="text-xs">22%</SelectItem>
                                    <SelectItem value="0.3" className="text-xs">30%</SelectItem>
                                    <SelectItem value="0.45" className="text-xs">45%</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <input
                                  ref={bgmInputRef}
                                  type="file"
                                  accept="audio/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) void handleUploadBgm(file);
                                    e.target.value = '';
                                  }}
                                />
                                <button
                                  type="button"
                                  disabled={uploadingBgm}
                                  onClick={() => bgmInputRef.current?.click()}
                                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                                >
                                  {uploadingBgm ? (
                                    <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                                  ) : (
                                    <Upload className="size-3" aria-hidden="true" />
                                  )}
                                  {opts.musicUrl ? '更换' : '上传 BGM'}
                                </button>
                                {opts.musicUrl ? (
                                  <div className="flex min-w-0 flex-1 items-center justify-between gap-1 rounded-md border border-emerald-200 bg-white px-2 py-1 text-[10px] text-slate-700">
                                    <span className="truncate">
                                      {opts.musicName || '已上传配乐'}
                                    </span>
                                    <button
                                      type="button"
                                      aria-label="移除 BGM"
                                      onClick={() =>
                                        updateAssemble({
                                          musicUrl: null,
                                          musicName: null,
                                        })
                                      }
                                      className="shrink-0 text-slate-400 hover:text-red-500"
                                    >
                                      <X className="size-3" aria-hidden="true" />
                                    </button>
                                  </div>
                                ) : (
                                  <span className="truncate text-[10px] text-slate-400">
                                    也可连入第 2 个音频节点作为 BGM
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Enhancement Toggles */}
                            <div className="flex flex-wrap gap-x-3 gap-y-1.5 border-t border-emerald-200/70 pt-2 text-[11px] text-slate-700">
                              <label className="inline-flex cursor-pointer items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={opts.normalizeLoudness}
                                  onChange={(e) =>
                                    updateAssemble({
                                      normalizeLoudness: e.target.checked,
                                    })
                                  }
                                  className="size-3.5 rounded border-slate-300 text-indigo-600"
                                />
                                <span>响度统一 (-14 LUFS)</span>
                              </label>
                              <label className="inline-flex cursor-pointer items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={opts.removeWatermark}
                                  onChange={(e) =>
                                    updateAssemble({
                                      removeWatermark: e.target.checked,
                                    })
                                  }
                                  className="size-3.5 rounded border-slate-300 text-indigo-600"
                                />
                                <span>自动去 AI 水印</span>
                              </label>
                              <label className="inline-flex cursor-pointer items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={opts.endHoldSec > 0}
                                  onChange={(e) =>
                                    updateAssemble({
                                      endHoldSec: e.target.checked ? 0.8 : 0,
                                    })
                                  }
                                  className="size-3.5 rounded border-slate-300 text-indigo-600"
                                />
                                <span>片尾定格渐黑</span>
                              </label>
                            </div>
                          </div>
                        );
                      })()
                    )}
                  </div>
                ) : null}

                {selectedNodeData.nodeType === 'audio' ? (
                  <div className="grid grid-cols-2 gap-2">
                    {selectedNodeData.model === 'gflow-edge-tts' ? (
                      <>
                        <div className="col-span-2 space-y-1">
                          <Label htmlFor="ins-aud-voice" className="text-[11px] font-medium text-slate-600">
                            配音音色（免费）
                          </Label>
                          <Select
                            value={
                              (selectedNodeData as CanvasAudioNodeData).voice ||
                              'zh-CN-XiaoxiaoNeural'
                            }
                            onValueChange={(value) =>
                              onUpdateNode(selectedNodeId, {
                                voice: value,
                              } as Partial<CanvasNodeData>)
                            }
                          >
                            <SelectTrigger
                              id="ins-aud-voice"
                              className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="border-slate-200 bg-white text-slate-900">
                              {EDGE_TTS_VOICES.map((v) => (
                                <SelectItem
                                  key={v.value}
                                  value={v.value}
                                  className="text-xs"
                                >
                                  {v.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="col-span-2 space-y-1">
                          <Label htmlFor="ins-aud-rate" className="text-[11px] font-medium text-slate-600">
                            语速
                          </Label>
                          <Select
                            value={
                              (selectedNodeData as CanvasAudioNodeData)
                                .speechRate || '+0%'
                            }
                            onValueChange={(value) =>
                              onUpdateNode(selectedNodeId, {
                                speechRate: value,
                              } as Partial<CanvasNodeData>)
                            }
                          >
                            <SelectTrigger
                              id="ins-aud-rate"
                              className="h-8 w-full border-slate-300 bg-white text-xs text-slate-900"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="border-slate-200 bg-white text-slate-900">
                              {EDGE_TTS_RATES.map((r) => (
                                <SelectItem
                                  key={r.value}
                                  value={r.value}
                                  className="text-xs"
                                >
                                  {r.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}

            {/* Error Alert */}
            {selectedNodeData.status === 'error' &&
            selectedNodeData.errorMessage ? (
              <div
                role="alert"
                className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] leading-4 text-red-800"
              >
                <div className="flex gap-2">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" aria-hidden="true" />
                  <span className="whitespace-pre-line break-words">{selectedNodeData.errorMessage}</span>
                </div>
                {onRepairNodePrompt &&
                !isVideoAssemble &&
                selectedNodeData.prompt.trim() ? (
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={repairingNodeId === selectedNodeId || isExecuting}
                      onClick={() => onRepairNodePrompt(selectedNodeId)}
                      className="h-6 flex-1 gap-1 border-red-200 bg-white px-2 text-[11px] font-medium text-red-700 hover:bg-red-100/70"
                    >
                      {repairingNodeId === selectedNodeId ? (
                        <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Sparkles className="size-3" aria-hidden="true" />
                      )}
                      {repairingNodeId === selectedNodeId
                        ? 'AI 调整中…'
                        : 'AI 按错误调整提示词（免费）'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={repairingNodeId === selectedNodeId || isExecuting}
                      onClick={() =>
                        onRepairNodePrompt(selectedNodeId, { retryMode: 'node' })
                      }
                      className="h-6 shrink-0 gap-1 border-indigo-200 bg-white px-2 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50"
                    >
                      调整并重试
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Viral Clone Breakdown Action (for any video node with media) */}
            {selectedNodeData.nodeType === 'video' &&
            selectedNodeData.video?.url &&
            !isVideoAssemble &&
            onApplyViralClone ? (
              <div className="space-y-2 rounded-lg border border-fuchsia-200/90 bg-fuchsia-50/50 p-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-fuchsia-950">
                    复制爆款 · AI 拆解复刻
                  </span>
                  <span className="rounded bg-fuchsia-100 px-1.5 py-0.5 text-[10px] font-medium text-fuchsia-700">
                    0 积分
                  </span>
                </div>
                <Textarea
                  value={viralAdaptPrompt}
                  onChange={(e) => setViralAdaptPrompt(e.target.value)}
                  placeholder="可选：填写替换主题/主角/卖点（留空则按原爆款结构复刻）"
                  className="min-h-[54px] resize-y border-fuchsia-200 bg-white text-[11px] leading-4 text-slate-900 placeholder:text-slate-400"
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <div className="space-y-0.5">
                    <Label className="text-[10px] text-slate-600">镜头数</Label>
                    <Select
                      value={viralShotCount}
                      onValueChange={setViralShotCount}
                    >
                      <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="border-slate-200 bg-white text-slate-900">
                        <SelectItem value="auto" className="text-xs">自动匹配原片</SelectItem>
                        <SelectItem value="3" className="text-xs">3 镜头</SelectItem>
                        <SelectItem value="4" className="text-xs">4 镜头</SelectItem>
                        <SelectItem value="6" className="text-xs">6 镜头</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-0.5">
                    <Label className="text-[10px] text-slate-600">复刻规格</Label>
                    <Select
                      value={viralQuality}
                      onValueChange={(v) => setViralQuality(v as 'draft' | 'hq')}
                    >
                      <SelectTrigger className="h-7 w-full border-slate-300 bg-white text-[11px] text-slate-900">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="border-slate-200 bg-white text-slate-900">
                        <SelectItem value="draft" className="text-xs">试跑 1K / 360p</SelectItem>
                        <SelectItem value="hq" className="text-xs">高清 2K / 720p</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={analyzingViral}
                  onClick={() => void handleAnalyzeViralVideo()}
                  className="h-8 w-full gap-1.5 bg-fuchsia-600 text-xs font-medium text-white hover:bg-fuchsia-700"
                >
                  {analyzingViral ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="size-3.5" aria-hidden="true" />
                  )}
                  {analyzingViral
                    ? 'AI 正在拆解视频…'
                    : 'AI 拆解并生成复制爆款工作流'}
                </Button>
                {viralStatusText ? (
                  <p className="text-[10px] leading-4 text-fuchsia-800">
                    {viralStatusText}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* Output Preview & History */}
            {selectedNodeData.nodeType === 'image' &&
            selectedNodeData.image?.url ? (
              <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-slate-600">当前结果</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onPreviewMedia({
                          url: getMediaDisplayUrl(selectedNodeData.image!.url),
                          kind: 'image',
                          title: selectedNodeData.title,
                        })
                      }
                      className="inline-flex items-center gap-1 text-slate-600 hover:text-indigo-600"
                    >
                      <Maximize2 className="size-3" aria-hidden="true" />
                      放大
                    </button>
                    <a
                      href={getMediaDisplayUrl(selectedNodeData.image.url)}
                      download
                      className="inline-flex items-center gap-1 text-slate-600 hover:text-indigo-600"
                    >
                      <Download className="size-3" aria-hidden="true" />
                      下载
                    </a>
                  </div>
                </div>
                {selectedNodeData.imageOutputs.length > 1 ? (
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {selectedNodeData.imageOutputs.map((out, idx) => (
                      <button
                        key={out.url}
                        type="button"
                        onClick={() =>
                          onUpdateNode(selectedNodeId, {
                            image: out,
                            selectedImageIndex: idx,
                          } as Partial<CanvasNodeData>)
                        }
                        className={`size-11 shrink-0 overflow-hidden rounded-md border ${
                          idx === selectedNodeData.selectedImageIndex
                            ? 'border-indigo-500 ring-2 ring-indigo-500/20'
                            : 'border-slate-200'
                        }`}
                      >
                        <img
                          src={getMediaDisplayUrl(out.thumbnailUrl || out.url)}
                          alt={`历史图片 ${idx + 1}`}
                          className="h-full w-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {selectedNodeData.nodeType === 'video' &&
            selectedNodeData.video?.url ? (
              <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-slate-600">当前成片</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onPreviewMedia({
                          url: getMediaDisplayUrl(selectedNodeData.video!.url),
                          kind: 'video',
                          title: selectedNodeData.title,
                        })
                      }
                      className="inline-flex items-center gap-1 text-slate-600 hover:text-indigo-600"
                    >
                      <Play className="size-3" aria-hidden="true" />
                      播放
                    </button>
                    <a
                      href={getMediaDisplayUrl(selectedNodeData.video.url)}
                      download
                      className="inline-flex items-center gap-1 text-slate-600 hover:text-indigo-600"
                    >
                      <Download className="size-3" aria-hidden="true" />
                      下载
                    </a>
                  </div>
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      {/* Sticky Footer Action Bar */}
      {selectedNodeData.nodeType !== 'note' ||
      (onRunDownstream && downstreamCount > 0) ? (
        <div className="shrink-0 space-y-1.5 border-t border-slate-200 bg-slate-50 p-3">
          {selectedNodeData.nodeType !== 'note' ? (
            isRunning ? (
              <div className="space-y-2">
                <Progress
                  value={selectedNodeData.status === 'queued' ? 35 : 70}
                  className="h-1.5 bg-slate-200 [&>[data-slot=progress-indicator]]:bg-indigo-600"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onCancelNode(selectedNodeId)}
                  className="h-9 w-full border-red-300 bg-white text-xs font-medium text-red-700 hover:bg-red-50"
                >
                  <Square className="size-3.5 fill-current" aria-hidden="true" />
                  取消当前运行
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                onClick={() => onRunNode(selectedNodeId)}
                className="h-9 w-full justify-between bg-indigo-600 px-3 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  {runButtonLabel}
                </span>
                <kbd className="rounded bg-indigo-500/50 px-1.5 py-0.5 font-mono text-[10px] font-normal text-white">
                  ⌘↵
                </kbd>
              </Button>
            )
          ) : null}

          {selectedNodeData.nodeType === 'character' &&
          onGenerateCharacterTurnaround &&
          !isRunning ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onGenerateCharacterTurnaround(selectedNodeId)}
              className="h-7 w-full gap-1.5 border-violet-200 bg-violet-50/70 text-[11px] font-medium text-violet-700 hover:bg-violet-100"
            >
              <LayoutGrid className="size-3" aria-hidden="true" />
              生成角色三视图（免积分）
            </Button>
          ) : null}

          {onRunDownstream && downstreamCount > 0 && !isRunning ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isPipelineRunning}
              onClick={() => onRunDownstream(selectedNodeId)}
              className="h-7 w-full gap-1.5 border-slate-300 bg-white text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
            >
              <FastForward className="size-3" aria-hidden="true" />
              顺跑此节点及下游（{downstreamCount} 个）
            </Button>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
