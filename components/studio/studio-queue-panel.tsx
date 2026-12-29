'use client';

import {
  AlertCircle,
  CheckCircle2,
  FastForward,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Sparkles,
  Square,
  X,
} from 'lucide-react';

import { NODE_TYPE_META } from '@/components/studio/studio-helpers';
import { Button } from '@/shared/components/ui/button';
import { Progress } from '@/shared/components/ui/progress';
import type { CanvasNodeType } from '@/shared/lib/canvas/types';

export type QueueRunStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'completed'
  | 'error';

export type QueueItemStatus =
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'skipped'
  | 'canceled';

export interface StudioQueueItem {
  nodeId: string;
  nodeType: CanvasNodeType;
  title: string;
  status: QueueItemStatus;
  skipReason?: string;
  errorMessage?: string;
  estimatedMaxCredits: number;
  dependsOn?: string[];
  executionLane?: 'local' | 'flow' | 'comfyui';
  isFlowImage?: boolean;
  aspectRatio?: string;
  statusHint?: string;
}

interface StudioQueuePanelProps {
  open: boolean;
  status: QueueRunStatus;
  items: StudioQueueItem[];
  currentIndex: number;
  onClose: () => void;
  onPause: () => void;
  onResume: () => void;
  onRetryCurrent: () => void;
  onSkipCurrent: () => void;
  onStop: () => void;
  onRunPending: () => void;
  onSelectNode: (nodeId: string) => void;
  repairingNodeId?: string | null;
  onRepairCurrentPrompt?: (nodeId: string, autoRetry: boolean) => void;
}

export function StudioQueuePanel({
  open,
  status,
  items,
  currentIndex,
  onClose,
  onPause,
  onResume,
  onRetryCurrent,
  onSkipCurrent,
  onStop,
  onRunPending,
  onSelectNode,
  repairingNodeId = null,
  onRepairCurrentPrompt,
}: StudioQueuePanelProps) {
  if (!open) return null;

  const runnableItems = items.filter((it) => it.status !== 'skipped');
  const completedCount = runnableItems.filter(
    (it) => it.status === 'success'
  ).length;
  const totalCount = runnableItems.length;
  const progressValue =
    totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
  const remainingCredits = runnableItems
    .filter((it) => it.status === 'pending' || it.status === 'running')
    .reduce((sum, it) => sum + it.estimatedMaxCredits, 0);

  const errorItem =
    status === 'error'
      ? (items[currentIndex]?.status === 'failed'
          ? items[currentIndex]
          : items.find((it) => it.status === 'failed') || null)
      : null;

  const dotClass =
    status === 'running'
      ? 'bg-indigo-500 animate-pulse'
      : status === 'paused'
        ? 'bg-amber-500'
        : status === 'error'
          ? 'bg-red-500'
          : status === 'completed'
            ? 'bg-emerald-500'
            : 'bg-slate-400';

  const statusLabel =
    status === 'running'
      ? '执行中'
      : status === 'paused'
        ? '已暂停'
        : status === 'error'
          ? '异常暂停'
          : status === 'completed'
            ? '全部完成'
            : '队列就绪';

  return (
    <section
      aria-label="一键顺跑队列"
      className="pointer-events-auto absolute right-3 bottom-3 z-20 w-[328px] overflow-hidden rounded-xl border border-slate-200 bg-white/95 shadow-lg backdrop-blur"
    >
      {/* Header */}
      <div className="flex h-9 items-center justify-between gap-2 border-b border-slate-100 px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={`size-2 shrink-0 rounded-full ${dotClass}`} />
          <span className="truncate text-xs font-semibold text-slate-900">
            一键顺跑队列
          </span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 tabular-nums">
            {statusLabel}
          </span>
        </div>

        <button
          type="button"
          aria-label="关闭队列面板"
          onClick={onClose}
          className="inline-flex size-6 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Progress & Controls */}
      <div className="space-y-2 border-b border-slate-100 bg-slate-50/70 px-3 py-2">
        <div className="flex items-center justify-between text-[11px] text-slate-600">
          <span className="tabular-nums">
            进度 <strong className="text-slate-900">{completedCount}</strong> /{' '}
            {totalCount}
          </span>
          <span className="text-[10px] text-slate-500 tabular-nums">
            {remainingCredits > 0 ? `剩余预估 ≤${remainingCredits}分` : '免积分 / 无剩余'}
          </span>
        </div>

        <Progress
          value={progressValue}
          className="h-1.5 bg-slate-200 [&>[data-slot=progress-indicator]]:bg-indigo-600"
        />

        <div className="flex items-center gap-1.5 pt-0.5">
          {status === 'running' ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onPause}
                className="h-6 flex-1 gap-1 border-slate-200 bg-white text-[11px] text-slate-700 hover:bg-slate-100"
              >
                <Pause className="size-3" aria-hidden="true" />
                暂停
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onStop}
                className="h-6 flex-1 gap-1 border-red-200 bg-white text-[11px] text-red-700 hover:bg-red-50"
              >
                <Square className="size-3 fill-current" aria-hidden="true" />
                停止
              </Button>
            </>
          ) : status === 'paused' ? (
            <>
              <Button
                type="button"
                size="sm"
                onClick={onResume}
                className="h-6 flex-1 gap-1 bg-indigo-600 text-[11px] text-white hover:bg-indigo-700"
              >
                <Play className="size-3 fill-current" aria-hidden="true" />
                继续运行
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onStop}
                className="h-6 gap-1 border-slate-200 bg-white px-2.5 text-[11px] text-slate-600 hover:bg-slate-100"
              >
                结束
              </Button>
            </>
          ) : status === 'error' ? (
            <>
              <Button
                type="button"
                size="sm"
                onClick={onRetryCurrent}
                className="h-6 flex-1 gap-1 bg-indigo-600 text-[11px] text-white hover:bg-indigo-700"
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                重试当前
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onSkipCurrent}
                className="h-6 gap-1 border-slate-200 bg-white px-2 text-[11px] text-slate-700 hover:bg-slate-100"
              >
                <SkipForward className="size-3" aria-hidden="true" />
                跳过
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onStop}
                className="h-6 gap-1 border-red-200 bg-white px-2 text-[11px] text-red-700 hover:bg-red-50"
              >
                停止
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={onRunPending}
              className="h-6 flex-1 gap-1 bg-indigo-600 text-[11px] text-white hover:bg-indigo-700"
            >
              <FastForward className="size-3" aria-hidden="true" />
              运行待完成节点
            </Button>
          )}
        </div>

        {errorItem?.errorMessage ? (
          <div className="space-y-1.5 rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[10px] leading-4 text-red-800">
            <div className="flex items-start gap-1.5">
              <AlertCircle
                className="mt-0.5 size-3 shrink-0 text-red-600"
                aria-hidden="true"
              />
              <span className="line-clamp-4 break-words">
                {errorItem.title}：{errorItem.errorMessage}
              </span>
            </div>
            {onRepairCurrentPrompt &&
            (errorItem.nodeType === 'video' ||
              errorItem.nodeType === 'image' ||
              errorItem.nodeType === 'character') ? (
              <div className="flex items-center gap-1.5 pt-0.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={repairingNodeId === errorItem.nodeId}
                  onClick={() => onRepairCurrentPrompt(errorItem.nodeId, false)}
                  className="h-5 flex-1 gap-1 border-red-200 bg-white px-2 text-[10px] font-medium text-red-700 hover:bg-red-100/70"
                >
                  {repairingNodeId === errorItem.nodeId ? (
                    <LoaderCircle className="size-2.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="size-2.5" aria-hidden="true" />
                  )}
                  {repairingNodeId === errorItem.nodeId
                    ? 'AI 调整中…'
                    : 'AI 调整提示词（免费）'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={repairingNodeId === errorItem.nodeId}
                  onClick={() => onRepairCurrentPrompt(errorItem.nodeId, true)}
                  className="h-5 shrink-0 gap-1 border-indigo-200 bg-white px-2 text-[10px] font-medium text-indigo-700 hover:bg-indigo-50"
                >
                  调整并重试
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Step List */}
      <div className="studio-scroll max-h-[210px] divide-y divide-slate-100 overflow-y-auto">
        {items.length === 0 ? (
          <p className="py-5 text-center text-[11px] text-slate-500">
            当前没有可执行节点。
          </p>
        ) : (
          items.map((item, idx) => {
            const meta = NODE_TYPE_META[item.nodeType];
            const isCurrent =
              item.status === 'running' ||
              ((status === 'paused' || status === 'error') && idx === currentIndex);
            return (
              <button
                key={item.nodeId}
                type="button"
                onClick={() => onSelectNode(item.nodeId)}
                className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left transition hover:bg-slate-50 ${
                  isCurrent ? 'bg-indigo-50/60' : ''
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="w-4 shrink-0 text-center text-[10px] text-slate-400 tabular-nums">
                    {idx + 1}
                  </span>
                  <span
                    className={`size-2 shrink-0 rounded-full ${meta.accentDot}`}
                    aria-hidden="true"
                  />
                  <span
                    className={`truncate text-[11px] ${
                      item.status === 'skipped'
                        ? 'text-slate-400 line-through'
                        : 'font-medium text-slate-800'
                    }`}
                  >
                    {item.title}
                  </span>
                </div>

                <span className="shrink-0 text-[10px] font-medium">
                  {item.status === 'running' ? (
                    <span className="inline-flex max-w-[110px] items-center gap-0.5 truncate text-indigo-700">
                      <LoaderCircle className="size-2.5 shrink-0 animate-spin" aria-hidden="true" />
                      <span className="truncate">{item.statusHint || '运行中'}</span>
                    </span>
                  ) : item.status === 'success' ? (
                    <span className="inline-flex items-center gap-0.5 text-emerald-700">
                      <CheckCircle2 className="size-2.5" aria-hidden="true" />
                      完成
                    </span>
                  ) : item.status === 'failed' ? (
                    <span className="text-red-600">失败</span>
                  ) : item.status === 'skipped' ? (
                    <span className="text-slate-400">
                      {item.skipReason || '跳过'}
                    </span>
                  ) : item.status === 'canceled' ? (
                    <span className="text-slate-400">已取消</span>
                  ) : (
                    <span className="text-slate-400">
                      {item.estimatedMaxCredits > 0
                        ? `≤${item.estimatedMaxCredits}分`
                        : '等待'}
                    </span>
                  )}
                </span>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
