'use client';

import { useRef, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  Maximize2,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Upload,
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
} from '@/shared/lib/canvas/model-options';
import type {
  CanvasAudioNodeData,
  CanvasImageNodeData,
  CanvasNodeData,
  CanvasNodeMedia,
  CanvasNodeType,
  CanvasVideoNodeData,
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
  flowProjectTitle: string | null;
  isExecuting: boolean;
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
  flowProjectTitle,
  isExecuting,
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
  const [polishing, setPolishing] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

          <div className="space-y-2">
            <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
              添加节点
            </h2>
            <div className="grid grid-cols-2 gap-2">
              {(['image', 'video', 'audio', 'text', 'note'] as CanvasNodeType[]).map(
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
              从节点右侧圆点拖到另一节点左侧圆点，即可将首帧、尾帧、源视频或旁白传入下游。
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

  const handleUploadFile = async (file: File) => {
    const nodeType = selectedNodeData.nodeType;
    if (nodeType !== 'image' && nodeType !== 'video' && nodeType !== 'audio') {
      return;
    }

    const endpoint =
      nodeType === 'image'
        ? '/api/canvas/uploads/images'
        : nodeType === 'video'
          ? '/api/canvas/uploads/videos'
          : '/api/storage/upload-audio';

    try {
      setUploading(true);
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(endpoint, { method: 'POST', body: formData });
      const json = await res.json();
      if (!res.ok || json.code !== 0) {
        throw new Error(json.message || '上传失败');
      }
      const media = json.data?.media as CanvasNodeMedia | undefined;
      if (!media?.url) {
        throw new Error('上传成功但未返回地址');
      }

      if (nodeType === 'image') {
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
        selectedNodeData.nodeType === 'image'
          ? '静态关键帧生图'
          : selectedNodeData.nodeType === 'video'
            ? '视频分镜生成'
            : '配音旁白台词';
      const instruction =
        selectedNodeData.nodeType === 'audio'
          ? `请润色以下配音旁白文案，让语气自然流畅、适合中文口播朗读，直接输出最终文案：\n\n${rawPrompt}`
          : `请将以下${kindLabel}提示词润色为画面感强、运镜与光影具体的专业提示词（保留原意，强调画面中不要出现乱码文字），直接输出最终提示词正文：\n\n${rawPrompt}`;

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
    selectedNodeData.nodeType === 'audio' &&
    selectedNodeData.model === 'gflow-edge-tts'
      ? '合成配音（免费）'
      : isVideoAssemble
        ? '开始拼接（免积分）'
        : selectedNodeData.nodeType === 'text'
          ? '运行 AI 处理'
          : selectedNodeData.nodeType === 'image'
            ? '生成图片'
            : selectedNodeData.nodeType === 'video'
              ? '生成视频'
              : '执行节点';

  const currentAccept =
    selectedNodeData.nodeType === 'image'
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
              className="studio-scroll min-h-[180px] resize-y border-amber-200 bg-amber-50/40 text-xs leading-5 text-slate-900 placeholder:text-slate-400"
            />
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
                className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] leading-4 text-red-800"
              >
                <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" aria-hidden="true" />
                <span className="break-words">{selectedNodeData.errorMessage}</span>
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
          </div>
        ) : null}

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
                        onUpdateNode(selectedNodeId, {
                          model: value,
                          ...normalized,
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
                                    {item}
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
                      <div className="col-span-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] leading-4 text-emerald-800">
                        将按连线顺序拼接上游视频，若有上游音频将自动混音并压低环境音（本地 FFmpeg，0 积分）。
                      </div>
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
                className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] leading-4 text-red-800"
              >
                <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" aria-hidden="true" />
                <span className="break-words">{selectedNodeData.errorMessage}</span>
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
      {selectedNodeData.nodeType !== 'note' ? (
        <div className="shrink-0 border-t border-slate-200 bg-slate-50 p-3">
          {isRunning ? (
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
          )}
        </div>
      ) : null}
    </aside>
  );
}
