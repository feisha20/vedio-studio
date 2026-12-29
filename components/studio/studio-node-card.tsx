'use client';

import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  AlertCircle,
  AudioLines,
  CheckCircle2,
  Clock,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  LoaderCircle,
  Maximize2,
  Play,
  Square,
  StickyNote,
  UserRound,
  Video,
} from 'lucide-react';

import {
  getNodeFooterSummary,
  NODE_TYPE_META,
  noteHtmlToText,
} from '@/components/studio/studio-helpers';
import type { ComfyNodeProgress } from '@/lib/comfyui/monitor';
import type { CanvasNodeData, CanvasNodeType } from '@/shared/lib/canvas/types';
import { getMediaDisplayUrl } from '@/shared/lib/media-url';

export interface StudioNodeRuntimeData extends Record<string, unknown> {
  nodeData: CanvasNodeData;
  isExecuting: boolean;
  isHighlighted?: boolean;
  comfyProgress?: ComfyNodeProgress | null;
  onRunNode: (nodeId: string) => void;
  onCancelNode: (nodeId: string) => void;
  onGenerateTurnaround?: (nodeId: string) => void;
  onPreviewMedia: (media: {
    url: string;
    kind: 'image' | 'video';
    title: string;
  }) => void;
}

function NodeTypeIcon({
  nodeType,
  className,
}: {
  nodeType: CanvasNodeType;
  className?: string;
}) {
  switch (nodeType) {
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

export const StudioNodeCard = memo(function StudioNodeCard({
  id,
  data,
  selected,
}: NodeProps) {
  const runtime = data as StudioNodeRuntimeData;
  const nodeData = runtime.nodeData;
  const meta = NODE_TYPE_META[nodeData.nodeType];
  const isRunning =
    runtime.isExecuting ||
    nodeData.status === 'running' ||
    nodeData.status === 'queued';
  const isError = nodeData.status === 'error';
  const isSuccess = nodeData.status === 'success';
  const canRun = nodeData.nodeType !== 'note';
  const activeComfyProgress = isRunning ? (runtime.comfyProgress ?? null) : null;
  const showComfyPendingSubmit =
    isRunning &&
    nodeData.nodeType === 'video' &&
    nodeData.model === 'comfyui-video' &&
    !activeComfyProgress;

  return (
    <div
      className={`studio-node-card group w-[272px] rounded-xl border bg-white text-slate-900 transition-all duration-300 ${
        runtime.isHighlighted
          ? 'border-indigo-500 ring-4 ring-indigo-400/35 shadow-lg'
          : selected
            ? 'border-indigo-500 ring-2 ring-indigo-500/20 shadow-md'
            : isError
              ? 'border-red-300 shadow-xs'
              : 'border-slate-200 shadow-xs hover:border-slate-300 hover:shadow-sm'
      }`}
    >
      {nodeData.nodeType !== 'note' ? (
        <Handle
          type="target"
          position={Position.Left}
          id="left"
          className="!-left-[6px]"
        />
      ) : null}

      {/* Compact Header (32px) */}
      <div className="flex h-8 items-center justify-between gap-1.5 border-b border-slate-100 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`inline-flex size-5 shrink-0 items-center justify-center rounded-md ${meta.iconBg} ${meta.iconColor}`}
          >
            <NodeTypeIcon nodeType={nodeData.nodeType} className="size-3" />
          </span>
          <span className="truncate text-xs font-semibold text-slate-900">
            {nodeData.title || meta.label}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isRunning ? (
            activeComfyProgress?.state === 'running' ? (
              <span className="inline-flex items-center gap-1 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 tabular-nums">
                <LoaderCircle className="size-2.5 animate-spin" aria-hidden="true" />
                {activeComfyProgress.stepPercent != null
                  ? `${activeComfyProgress.stepPercent}%`
                  : '渲染中'}
              </span>
            ) : activeComfyProgress?.state === 'queued' ? (
              <span className="inline-flex items-center gap-1 rounded border border-amber-200/70 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 tabular-nums">
                <Clock className="size-2.5" aria-hidden="true" />
                排队 #{activeComfyProgress.queuePosition ?? 1}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                <LoaderCircle className="size-2.5 animate-spin" aria-hidden="true" />
                运行中
              </span>
            )
          ) : isError ? (
            <span className="inline-flex items-center gap-0.5 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
              <AlertCircle className="size-2.5" aria-hidden="true" />
              失败
            </span>
          ) : isSuccess ? (
            <CheckCircle2
              className="size-3.5 text-emerald-600"
              aria-label="已完成"
            />
          ) : null}

          {canRun ? (
            isRunning ? (
              <button
                type="button"
                aria-label={`取消 ${nodeData.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  runtime.onCancelNode(id);
                }}
                className="inline-flex size-6 items-center justify-center rounded-md text-red-600 transition hover:bg-red-50"
              >
                <Square className="size-3 fill-current" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                aria-label={`运行 ${nodeData.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  runtime.onRunNode(id);
                }}
                className="inline-flex size-6 items-center justify-center rounded-md text-slate-500 opacity-70 transition hover:bg-indigo-50 hover:text-indigo-600 group-hover:opacity-100 focus-visible:opacity-100"
              >
                <Play className="size-3 fill-current" aria-hidden="true" />
              </button>
            )
          ) : null}
        </div>
      </div>

      {/* Body */}
      <div className="p-2">
        {nodeData.nodeType === 'note' ? (
          <div className="min-h-[68px] rounded-lg border border-amber-200/80 bg-amber-50/70 p-2 text-[11px] leading-[1.45] text-amber-950">
            <p className="line-clamp-4 whitespace-pre-wrap">
              {noteHtmlToText(nodeData.noteHtml) || '点击右侧面板填写分镜说明…'}
            </p>
          </div>
        ) : nodeData.nodeType === 'text' ? (
          <div className="min-h-[68px] rounded-lg border border-slate-200/80 bg-slate-50 p-2 text-[11px] leading-[1.45] text-slate-700">
            <p className="line-clamp-4 whitespace-pre-wrap">
              {nodeData.plainText.trim() ||
                nodeData.prompt.trim() ||
                '点击右侧面板输入提示词或生成文案…'}
            </p>
          </div>
        ) : nodeData.nodeType === 'character' ? (
          nodeData.avatar?.url ? (
            <div className="space-y-1.5">
              <div
                role="button"
                tabIndex={0}
                aria-label={`放大查看 ${nodeData.characterName || nodeData.title} 定妆照`}
                onClick={(e) => {
                  e.stopPropagation();
                  runtime.onPreviewMedia({
                    url: getMediaDisplayUrl(nodeData.avatar!.url),
                    kind: 'image',
                    title:
                      nodeData.title || `@${nodeData.characterName || '角色'}`,
                  });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    runtime.onPreviewMedia({
                      url: getMediaDisplayUrl(nodeData.avatar!.url),
                      kind: 'image',
                      title:
                        nodeData.title || `@${nodeData.characterName || '角色'}`,
                    });
                  }
                }}
                className="relative aspect-[16/10] cursor-zoom-in overflow-hidden rounded-lg border border-violet-200 bg-slate-100"
              >
                <img
                  src={getMediaDisplayUrl(
                    nodeData.avatar.thumbnailUrl || nodeData.avatar.url
                  )}
                  alt={nodeData.characterName || nodeData.title || '角色缩略图'}
                  className="h-full w-full object-cover object-top transition duration-200 group-hover:scale-[1.02]"
                />
                <div className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-1">
                  <span className="rounded bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800 shadow-xs backdrop-blur">
                    @{nodeData.characterName || '未命名角色'}
                  </span>
                  <span
                    className={`rounded px-1 py-0.5 text-[9px] font-medium shadow-xs backdrop-blur ${
                      nodeData.entityId
                        ? 'bg-emerald-50/95 text-emerald-700'
                        : 'bg-amber-50/95 text-amber-700'
                    }`}
                  >
                    {nodeData.entityId ? '已入库' : '待入库'}
                  </span>
                </div>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex size-6 items-center justify-center rounded-md border border-slate-200 bg-white/90 text-slate-700 opacity-0 shadow-xs backdrop-blur transition group-hover:opacity-100"
                >
                  <Maximize2 className="size-3" />
                </span>
              </div>
              {nodeData.prompt.trim() || nodeData.personality.trim() ? (
                <p className="line-clamp-2 px-0.5 text-[10px] leading-[1.35] text-slate-600">
                  {nodeData.prompt.trim() || nodeData.personality.trim()}
                </p>
              ) : null}
              {runtime.onGenerateTurnaround ? (
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={(e) => {
                    e.stopPropagation();
                    runtime.onGenerateTurnaround?.(id);
                  }}
                  className="inline-flex h-6 w-full items-center justify-center gap-1 rounded-md border border-violet-200 bg-violet-50/80 px-2 text-[10px] font-medium text-violet-700 transition hover:bg-violet-100 disabled:opacity-50"
                >
                  <LayoutGrid className="size-3" aria-hidden="true" />
                  生成三视图（免积分）
                </button>
              ) : null}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="min-h-[68px] rounded-lg border border-violet-200/80 bg-violet-50/40 p-2">
                <div className="flex items-start gap-2">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-violet-200 bg-white text-violet-600">
                    <UserRound className="size-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1">
                      <span className="truncate rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800">
                        @{nodeData.characterName || '未命名角色'}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-medium ${
                          nodeData.entityId
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-amber-50 text-amber-700 border border-amber-200'
                        }`}
                      >
                        {nodeData.entityId ? '已入库' : '待入库'}
                      </span>
                    </div>
                    <p className="line-clamp-2 text-[10px] leading-[1.35] text-slate-600">
                      {nodeData.prompt.trim() ||
                        nodeData.personality.trim() ||
                        (nodeData.entityId
                          ? `已绑定实体 · ID: ${nodeData.entityId.slice(0, 8)}`
                          : '选中后在右侧选择已有角色或创建新角色…')}
                    </p>
                  </div>
                </div>
              </div>
              {runtime.onGenerateTurnaround ? (
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={(e) => {
                    e.stopPropagation();
                    runtime.onGenerateTurnaround?.(id);
                  }}
                  className="inline-flex h-6 w-full items-center justify-center gap-1 rounded-md border border-violet-200 bg-violet-50/80 px-2 text-[10px] font-medium text-violet-700 transition hover:bg-violet-100 disabled:opacity-50"
                >
                  <LayoutGrid className="size-3" aria-hidden="true" />
                  生成三视图（免积分）
                </button>
              ) : null}
            </div>
          )
        ) : nodeData.nodeType === 'image' ? (
          nodeData.image?.url ? (
            <div className="relative aspect-video overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
              <img
                src={getMediaDisplayUrl(
                  nodeData.image.thumbnailUrl || nodeData.image.url
                )}
                alt={nodeData.title || '图片预览'}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                aria-label="放大预览图片"
                onClick={(e) => {
                  e.stopPropagation();
                  runtime.onPreviewMedia({
                    url: getMediaDisplayUrl(nodeData.image!.url),
                    kind: 'image',
                    title: nodeData.title,
                  });
                }}
                className="absolute right-1.5 bottom-1.5 inline-flex size-6 items-center justify-center rounded-md border border-slate-200 bg-white/90 text-slate-700 opacity-0 shadow-xs backdrop-blur transition group-hover:opacity-100 focus-visible:opacity-100 hover:bg-white"
              >
                <Maximize2 className="size-3" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <div className="flex aspect-video flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 text-center">
              <ImageIcon className="size-5 text-slate-400" aria-hidden="true" />
              <p className="line-clamp-2 text-[11px] text-slate-500">
                {nodeData.prompt.trim() || '选中后在右侧生成或上传图片'}
              </p>
            </div>
          )
        ) : nodeData.nodeType === 'video' ? (
          nodeData.video?.url ? (
            <div className="relative aspect-video overflow-hidden rounded-lg border border-slate-200 bg-slate-900/5">
              <video
                src={getMediaDisplayUrl(nodeData.video.url)}
                muted
                playsInline
                preload="metadata"
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                aria-label="全屏播放视频"
                onClick={(e) => {
                  e.stopPropagation();
                  runtime.onPreviewMedia({
                    url: getMediaDisplayUrl(nodeData.video!.url),
                    kind: 'video',
                    title: nodeData.title,
                  });
                }}
                className="absolute inset-0 flex items-center justify-center bg-slate-900/10 transition hover:bg-slate-900/20"
              >
                <span className="inline-flex size-8 items-center justify-center rounded-full bg-white/95 text-indigo-600 shadow-sm">
                  <Play className="size-3.5 translate-x-[1px] fill-current" aria-hidden="true" />
                </span>
              </button>
            </div>
          ) : (
            <div className="flex aspect-video flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 text-center">
              <Video className="size-5 text-slate-400" aria-hidden="true" />
              <p className="line-clamp-2 text-[11px] text-slate-500">
                {nodeData.prompt.trim() || '选中后在右侧配置并生成视频'}
              </p>
            </div>
          )
        ) : nodeData.audio?.url ? (
          <div
            className="rounded-lg border border-rose-200/80 bg-rose-50/40 p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <audio
              controls
              preload="metadata"
              src={getMediaDisplayUrl(nodeData.audio.url)}
              className="h-8 w-full"
            />
          </div>
        ) : (
          <div className="flex h-[56px] flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 text-center">
            <AudioLines className="size-4 text-slate-400" aria-hidden="true" />
            <p className="line-clamp-1 text-[11px] text-slate-500">
              {nodeData.prompt.trim() || '输入配音文本或上传音频'}
            </p>
          </div>
        )}

        {nodeData.nodeType === 'video' && activeComfyProgress?.state === 'running' ? (
          <div className="mt-1.5 rounded-lg border border-sky-200/80 bg-sky-50/75 px-2 py-1.5">
            <div className="flex items-center justify-between gap-1.5 text-[10px]">
              <span className="flex min-w-0 items-center gap-1 font-medium text-slate-800">
                <LoaderCircle
                  className="size-2.5 shrink-0 animate-spin text-sky-600"
                  aria-hidden="true"
                />
                <span className="truncate">
                  {activeComfyProgress.executingLabel || 'GPU 渲染中'}
                </span>
              </span>
              <span className="shrink-0 font-semibold text-sky-700 tabular-nums">
                {activeComfyProgress.stepMax && activeComfyProgress.stepValue != null
                  ? `${activeComfyProgress.stepValue}/${activeComfyProgress.stepMax} 步 · ${activeComfyProgress.stepPercent ?? 0}%`
                  : '处理中…'}
              </span>
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-sky-100">
              {activeComfyProgress.stepPercent != null ? (
                <div
                  className="h-full rounded-full bg-sky-500 transition-all duration-300"
                  style={{ width: `${activeComfyProgress.stepPercent}%` }}
                />
              ) : (
                <div className="h-full w-2/5 animate-pulse rounded-full bg-sky-400/80" />
              )}
            </div>
          </div>
        ) : nodeData.nodeType === 'video' && activeComfyProgress?.state === 'queued' ? (
          <div className="mt-1.5 rounded-lg border border-amber-200/80 bg-amber-50/80 px-2 py-1.5">
            <div className="flex items-center justify-between gap-1.5 text-[10px]">
              <span className="flex min-w-0 items-center gap-1 font-medium text-amber-800">
                <Clock
                  className="size-2.5 shrink-0 text-amber-600"
                  aria-hidden="true"
                />
                <span className="truncate">排队等待 GPU</span>
              </span>
              <span className="shrink-0 font-semibold text-amber-800 tabular-nums">
                队列第 {activeComfyProgress.queuePosition ?? 1} 位
                {activeComfyProgress.queueTotal > 1
                  ? ` / 共 ${activeComfyProgress.queueTotal}`
                  : ''}
              </span>
            </div>
            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-amber-200/70">
              <div className="h-full w-1/6 rounded-full bg-amber-400/80" />
            </div>
          </div>
        ) : showComfyPendingSubmit ? (
          <div className="mt-1.5 rounded-lg border border-indigo-200/70 bg-indigo-50/60 px-2 py-1.5">
            <div className="flex items-center gap-1 text-[10px] font-medium text-indigo-700">
              <LoaderCircle className="size-2.5 shrink-0 animate-spin" aria-hidden="true" />
              <span>正在提交至 ComfyUI…</span>
            </div>
            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-indigo-100">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-indigo-400/75" />
            </div>
          </div>
        ) : null}

        {isError && nodeData.errorMessage ? (
          <p className="mt-1.5 line-clamp-2 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-[10px] leading-tight text-red-700">
            {nodeData.errorMessage}
          </p>
        ) : null}
      </div>

      {/* Compact Footer (26px) */}
      <div className="flex h-[26px] items-center justify-between gap-2 rounded-b-xl border-t border-slate-100 bg-slate-50 px-2.5 text-[10px] text-slate-600">
        <span className="truncate font-medium">
          {getNodeFooterSummary(nodeData)}
        </span>
        {typeof nodeData.costCredits === 'number' && nodeData.costCredits > 0 ? (
          <span className="shrink-0 rounded bg-amber-50 px-1 py-0.5 font-medium text-amber-800 border border-amber-200/70">
            {nodeData.costCredits}分
          </span>
        ) : null}
      </div>

      <Handle
        type="source"
        position={Position.Right}
        id="right"
        className="!-right-[6px]"
      />
    </div>
  );
});
