'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronUp, Cpu, LoaderCircle, RefreshCw } from 'lucide-react';

import type { ComfyHardwareSnapshot } from '@/lib/comfyui/monitor';

interface StudioComfyHudProps {
  enabled: boolean;
  canvasId?: string;
  reconnectKey?: number;
  onSnapshotChange?: (snapshot: ComfyHardwareSnapshot | null) => void;
}

function MeterPill({
  label,
  valueText,
  percent,
  barClass,
  title,
}: {
  label: string;
  valueText: string;
  percent: number | null;
  barClass: string;
  title?: string;
}) {
  const fillWidth = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div
      title={title}
      className="relative flex h-6 min-w-[62px] items-center justify-between gap-1.5 overflow-hidden rounded-[5px] border border-slate-200/90 bg-slate-100/90 px-1.5 text-[10px] select-none"
    >
      <div
        className={`pointer-events-none absolute inset-y-0 left-0 transition-all duration-300 ${barClass}`}
        style={{ width: `${fillWidth}%` }}
        aria-hidden="true"
      />
      <span className="relative z-10 font-medium text-slate-600">{label}</span>
      <span className="relative z-10 font-semibold text-slate-900 tabular-nums">
        {valueText}
      </span>
    </div>
  );
}

export function StudioComfyHud({
  enabled,
  canvasId,
  reconnectKey = 0,
  onSnapshotChange,
}: StudioComfyHudProps) {
  const [snapshot, setSnapshot] = useState<ComfyHardwareSnapshot | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [manualRetry, setManualRetry] = useState(0);
  const onSnapshotChangeRef = useRef(onSnapshotChange);

  useEffect(() => {
    onSnapshotChangeRef.current = onSnapshotChange;
  }, [onSnapshotChange]);

  useEffect(() => {
    if (!enabled) {
      onSnapshotChangeRef.current?.(null);
      return;
    }
    const url = canvasId
      ? `/api/comfyui/monitor?canvasId=${encodeURIComponent(canvasId)}`
      : '/api/comfyui/monitor';
    const es = new EventSource(url);

    const handleSnapshot = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(ev.data) as ComfyHardwareSnapshot;
        setSnapshot(parsed);
        onSnapshotChangeRef.current?.(parsed);
      } catch {
        // ignore bad frame
      }
    };

    es.addEventListener('snapshot', handleSnapshot as EventListener);
    es.onerror = () => {
      onSnapshotChangeRef.current?.(null);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              connected: false,
              source: 'offline',
              activePromptId: null,
              activeNodeId: null,
              activeNodeTitle: null,
              nodeProgress: {},
            }
          : {
              connected: false,
              source: 'offline',
              baseUrl: '',
              gpuName: null,
              comfyuiVersion: null,
              cpuPercent: null,
              ramPercent: null,
              ramUsedGb: null,
              ramTotalGb: null,
              gpuPercent: null,
              vramPercent: null,
              vramUsedGb: null,
              vramTotalGb: null,
              tempC: null,
              queueRemaining: 0,
              executingNodeId: null,
              executingLabel: null,
              stepValue: null,
              stepMax: null,
              stepPercent: null,
              activePromptId: null,
              activeNodeId: null,
              activeNodeTitle: null,
              nodeProgress: {},
              updatedAt: new Date().toISOString(),
              error: '监控通道断开，重连中…',
            }
      );
    };

    return () => {
      es.removeEventListener('snapshot', handleSnapshot as EventListener);
      es.close();
      onSnapshotChangeRef.current?.(null);
    };
  }, [enabled, canvasId, reconnectKey, manualRetry]);

  if (!enabled) return null;

  const connected = Boolean(snapshot?.connected);
  const isBusy =
    connected &&
    Boolean(
      snapshot?.executingLabel ||
        snapshot?.stepPercent !== null && snapshot?.stepPercent !== undefined ||
        (snapshot?.queueRemaining ?? 0) > 0
    );

  const gpuTooltip = snapshot?.gpuName
    ? `${snapshot.gpuName}${snapshot.comfyuiVersion ? ` · ComfyUI v${snapshot.comfyuiVersion}` : ''}`
    : snapshot?.baseUrl || 'ComfyUI GPU';
  const ramTooltip =
    snapshot?.ramUsedGb != null && snapshot?.ramTotalGb != null
      ? `RAM：${snapshot.ramUsedGb} / ${snapshot.ramTotalGb} GB`
      : '系统内存';
  const vramTooltip =
    snapshot?.vramUsedGb != null && snapshot?.vramTotalGb != null
      ? `VRAM：${snapshot.vramUsedGb} / ${snapshot.vramTotalGb} GB`
      : 'GPU 显存';

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        title="展开 ComfyUI 实时硬件与队列监控"
        className="pointer-events-auto absolute top-2.5 left-1/2 z-20 inline-flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full border border-slate-200/90 bg-white/95 px-2.5 text-[11px] font-medium text-slate-700 shadow-sm backdrop-blur transition hover:bg-white"
      >
        <span
          className={`size-2 rounded-full ${
            !connected
              ? 'bg-red-500'
              : isBusy
                ? 'animate-pulse bg-sky-500'
                : 'bg-emerald-500'
          }`}
          aria-hidden="true"
        />
        <Cpu className="size-3 text-slate-500" aria-hidden="true" />
        {!connected ? (
          <span>ComfyUI 离线</span>
        ) : (
          <span className="tabular-nums">
            {snapshot?.gpuPercent != null ? `GPU ${snapshot.gpuPercent}%` : 'ComfyUI'}
            {snapshot?.vramPercent != null ? ` · VRAM ${snapshot.vramPercent}%` : ''}
            {isBusy && snapshot?.stepPercent != null
              ? ` · ${snapshot.stepPercent}%`
              : ` · 队列 ${snapshot?.queueRemaining ?? 0}`}
          </span>
        )}
      </button>
    );
  }

  const vramBar =
    (snapshot?.vramPercent ?? 0) >= 90
      ? 'bg-rose-400/50'
      : 'bg-indigo-400/40';
  const tempBar =
    (snapshot?.tempC ?? 0) >= 80
      ? 'bg-rose-400/50'
      : 'bg-amber-400/45';

  return (
    <section
      aria-label="ComfyUI 实时硬件与队列监控"
      className="pointer-events-auto absolute top-2.5 left-1/2 z-20 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 overflow-x-auto rounded-lg border border-slate-200/90 bg-white/92 px-2 py-1 shadow-sm backdrop-blur"
    >
      {/* Hardware mini-meters */}
      <div className="flex shrink-0 items-center gap-1">
        {snapshot?.source === 'crystools' || snapshot?.cpuPercent != null ? (
          <MeterPill
            label="CPU"
            valueText={snapshot?.cpuPercent != null ? `${snapshot.cpuPercent}%` : '--'}
            percent={snapshot?.cpuPercent ?? null}
            barClass="bg-emerald-400/40"
            title="Colab CPU 利用率"
          />
        ) : null}

        <MeterPill
          label="RAM"
          valueText={snapshot?.ramPercent != null ? `${snapshot.ramPercent}%` : '--'}
          percent={snapshot?.ramPercent ?? null}
          barClass="bg-teal-400/40"
          title={ramTooltip}
        />

        {snapshot?.source === 'crystools' || snapshot?.gpuPercent != null ? (
          <MeterPill
            label="GPU"
            valueText={snapshot?.gpuPercent != null ? `${snapshot.gpuPercent}%` : '--'}
            percent={snapshot?.gpuPercent ?? null}
            barClass="bg-sky-400/45"
            title={gpuTooltip}
          />
        ) : null}

        <MeterPill
          label="VRAM"
          valueText={snapshot?.vramPercent != null ? `${snapshot.vramPercent}%` : '--'}
          percent={snapshot?.vramPercent ?? null}
          barClass={vramBar}
          title={vramTooltip}
        />

        {snapshot?.tempC != null ? (
          <MeterPill
            label="Temp"
            valueText={`${snapshot.tempC}°`}
            percent={Math.min(100, Math.round((snapshot.tempC / 95) * 100))}
            barClass={tempBar}
            title={`GPU 温度：${snapshot.tempC}°C`}
          />
        ) : null}
      </div>

      <span className="h-4 w-px shrink-0 bg-slate-200" aria-hidden="true" />

      {/* Queue & Rendering Step Progress */}
      <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
        {!connected ? (
          <>
            <span className="size-2 shrink-0 rounded-full bg-red-500" aria-hidden="true" />
            <span className="whitespace-nowrap font-medium text-red-700">
              ComfyUI 离线
            </span>
            <button
              type="button"
              aria-label="重新连接 ComfyUI 监控"
              onClick={() => setManualRetry((n) => n + 1)}
              className="inline-flex size-5 items-center justify-center rounded text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
            >
              <RefreshCw className="size-3" aria-hidden="true" />
            </button>
          </>
        ) : isBusy ? (
          <>
            <LoaderCircle
              className="size-3 shrink-0 animate-spin text-sky-600"
              aria-hidden="true"
            />
            {snapshot?.activeNodeTitle ? (
              <span
                title={snapshot.activeNodeTitle}
                className="max-w-[120px] truncate font-medium text-slate-700"
              >
                {snapshot.activeNodeTitle}
                <span className="mx-1 text-slate-300">·</span>
              </span>
            ) : null}
            <span className="whitespace-nowrap font-medium text-slate-800">
              {snapshot?.executingLabel || '渲染中'}
            </span>
            {snapshot?.stepMax && snapshot?.stepValue != null ? (
              <div className="flex items-center gap-1.5">
                <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full bg-sky-500 transition-all duration-200"
                    style={{ width: `${snapshot.stepPercent ?? 0}%` }}
                  />
                </div>
                <span className="whitespace-nowrap text-[10px] font-semibold text-sky-700 tabular-nums">
                  {snapshot.stepValue}/{snapshot.stepMax} ({snapshot.stepPercent ?? 0}%)
                </span>
              </div>
            ) : null}
            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-sky-700 tabular-nums">
              队列 {snapshot?.queueRemaining ?? 0}
            </span>
          </>
        ) : (
          <>
            <span className="size-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
            <span className="whitespace-nowrap font-medium text-slate-700 tabular-nums">
              就绪 · 队列 {snapshot?.queueRemaining ?? 0}
            </span>
          </>
        )}
      </div>

      <button
        type="button"
        aria-label="收起 ComfyUI 监控条"
        onClick={() => setCollapsed(true)}
        className="ml-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
      >
        <ChevronUp className="size-3.5" aria-hidden="true" />
      </button>
    </section>
  );
}
