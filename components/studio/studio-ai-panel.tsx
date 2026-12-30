'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FastForward,
  LoaderCircle,
  PanelLeftClose,
  RotateCcw,
  SendHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import type { AgyModelInfo } from '@/lib/agy/types';
import type { CodexModelInfo } from '@/lib/codex/types';
import type { GflowCharacter } from '@/lib/gflow/types';
import { Button } from '@/shared/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';
import type {
  CanvasAgentAction,
  CanvasAgentActionSummary,
  CanvasAgentHistoryMessage,
} from '@/shared/lib/canvas/agent-actions';
import type { SerializedCanvasGraph } from '@/shared/lib/canvas/types';

export interface StudioAiCreatedFile {
  name: string;
  category: string;
  url: string;
  absPath: string;
  size: number;
  mimeType: string;
}

export interface StudioAiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  actionSummaries?: CanvasAgentActionSummary[];
  createdFiles?: StudioAiCreatedFile[];
  didMutateCanvas?: boolean;
  durationSec?: number | null;
  engine?: 'agy' | 'codex';
  creativeMode?: 'fast' | 'autonomous';
  error?: boolean;
}

interface StudioAiPanelProps {
  open: boolean;
  canvasId: string;
  canvasTitle: string;
  selectedNodeId: string | null;
  selectedNodeTitle: string | null;
  characters: GflowCharacter[];
  agyModels: AgyModelInfo[];
  agyDefaultModel: string;
  codexModels?: CodexModelInfo[];
  codexDefaultModel?: string;
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli';
  localCliProvider?: 'codex' | 'agy';
  outputFolder?: string | null;
  onOpenOutputFolder?: () => void;
  pendingCount: number;
  queuedPrompt?: { id: number; text: string; autoSend?: boolean } | null;
  getCurrentGraph: () => SerializedCanvasGraph;
  onExecuteActions: (
    actions: CanvasAgentAction[]
  ) => Promise<CanvasAgentActionSummary[]>;
  onSelectNode: (nodeId: string) => void;
  onRunPending: () => void;
  onUndo: () => void;
  onClose: () => void;
}

const STARTER_CHIPS = [
  {
    label: '拆解一部新短片',
    prompt:
      '帮我创作一部 4 镜头、3D 国风 Q 版动画风格的 28 秒短片：小狐狸在月下竹林发现会发光的灯笼，含角色、关键帧、视频、旁白和拼接，先不要运行。',
  },
  {
    label: '润色当前镜头',
    prompt:
      '把当前选中节点的提示词润色得更具电影感、光影和运镜更具体，保留角色 @名称 且注明画面不要出现文字，先不要运行。',
  },
  {
    label: '统一调整时长',
    prompt: '把画布里所有分镜视频节点的时长统一改成 6 秒，先不要运行。',
  },
  {
    label: '整理画布并顺跑',
    prompt: '帮我自动整理画布布局，然后顺跑所有待完成节点。',
  },
] as const;

function parseSseBuffer(buffer: string): {
  events: Array<{ event: string; data: string }>;
  rest: string;
} {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() || '';
  const events: Array<{ event: string; data: string }> = [];

  for (const block of blocks) {
    if (!block.trim() || block.trim().startsWith(':')) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trim());
      }
    }
    if (dataLines.length > 0) {
      events.push({ event, data: dataLines.join('\n') });
    }
  }
  return { events, rest };
}

export function StudioAiPanel({
  open,
  canvasId,
  canvasTitle,
  selectedNodeId,
  selectedNodeTitle,
  characters,
  agyModels,
  agyDefaultModel,
  codexModels = [],
  codexDefaultModel = 'gpt-6.2-sol',
  runtimeMode = 'flow',
  localCliProvider = 'codex',
  outputFolder,
  onOpenOutputFolder,
  pendingCount,
  queuedPrompt,
  getCurrentGraph,
  onExecuteActions,
  onSelectNode,
  onRunPending,
  onUndo,
  onClose,
}: StudioAiPanelProps) {
  const storageKey = `studio-ai-chat:${canvasId}`;
  const [messages, setMessages] = useState<StudioAiChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [engine, setEngine] = useState<'codex' | 'agy'>(
    runtimeMode === 'local-cli' ? localCliProvider : 'agy'
  );
  const [creativeMode, setCreativeMode] = useState<'fast' | 'autonomous'>(
    runtimeMode === 'local-cli' ? 'autonomous' : 'fast'
  );
  const [selectedAgyModel, setSelectedAgyModel] = useState(
    agyDefaultModel || 'gemini-4-hydrogen-medium'
  );
  const [selectedCodexModel, setSelectedCodexModel] = useState(
    codexDefaultModel || 'gpt-6.2-sol'
  );
  const activeModels = engine === 'codex' ? codexModels : agyModels;
  const selectedModel =
    engine === 'codex' ? selectedCodexModel : selectedAgyModel;
  const setSelectedModel = (next: string) => {
    if (engine === 'codex') setSelectedCodexModel(next);
    else setSelectedAgyModel(next);
  };
  const [ignoreSelection, setIgnoreSelection] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const handledQueuedIdRef = useRef<number | null>(null);
  const loadedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (runtimeMode === 'local-cli') {
      setEngine(localCliProvider);
    }
  }, [runtimeMode, localCliProvider]);

  useEffect(() => {
    if (agyDefaultModel && !selectedAgyModel) {
      setSelectedAgyModel(agyDefaultModel);
    }
  }, [agyDefaultModel, selectedAgyModel]);

  useEffect(() => {
    if (codexDefaultModel && !selectedCodexModel) {
      setSelectedCodexModel(codexDefaultModel);
    }
  }, [codexDefaultModel, selectedCodexModel]);

  useEffect(() => {
    setIgnoreSelection(false);
  }, [selectedNodeId]);

  useEffect(() => {
    if (loadedKeyRef.current === storageKey) return;
    loadedKeyRef.current = storageKey;
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as StudioAiChatMessage[];
        if (Array.isArray(parsed)) {
          setMessages(parsed.slice(-30));
        }
      }
    } catch {
      // ignore invalid storage
    }
  }, [storageKey]);

  useEffect(() => {
    if (loadedKeyRef.current !== storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(messages.slice(-30)));
    } catch {
      // ignore quota error
    }
  }, [messages, storageKey]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, streaming, statusText]);

  useEffect(() => {
    if (!streaming) {
      setElapsedSec(0);
      return;
    }
    const t0 = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.round((Date.now() - t0) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [streaming]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || streaming || sendingRef.current) return;
      sendingRef.current = true;

      const userMsg: StudioAiChatMessage = {
        id: `u-${Date.now().toString(36)}`,
        role: 'user',
        content: text,
        createdAt: Date.now(),
      };

      const historyPayload: CanvasAgentHistoryMessage[] = messages
        .slice(-8)
        .filter((m) => !m.error)
        .map((m) => ({ role: m.role, content: m.content }));

      setMessages((prev) => [...prev, userMsg]);
      setInput('');
      setStreaming(true);
      setStatusText('正在连接 AI 导演…');

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await fetch(`/api/canvas/${canvasId}/assistant`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: text,
            history: historyPayload,
            graph: getCurrentGraph(),
            canvasTitle,
            selectedNodeId: ignoreSelection ? null : selectedNodeId,
            characters: characters.map((c) => ({
              entityId: c.entityId,
              displayName: c.displayName,
            })),
            model: selectedModel || undefined,
            engine,
            creativeMode,
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          throw new Error(`请求失败（HTTP ${res.status}）`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let gotResult = false;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const { events, rest } = parseSseBuffer(buffer);
          buffer = rest;

          for (const evt of events) {
            let payload: Record<string, unknown> = {};
            try {
              payload = JSON.parse(evt.data) as Record<string, unknown>;
            } catch {
              continue;
            }

            if (evt.event === 'status') {
              setStatusText(String(payload.text || '正在处理…'));
            } else if (evt.event === 'error') {
              throw new Error(String(payload.message || 'AI 导演处理失败'));
            } else if (evt.event === 'result') {
              gotResult = true;
              const reply = String(payload.reply || '已更新画布。');
              const actions = Array.isArray(payload.actions)
                ? (payload.actions as CanvasAgentAction[])
                : [];
              const createdFiles = Array.isArray(payload.createdFiles)
                ? (payload.createdFiles as StudioAiCreatedFile[])
                : [];
              const durationSec =
                typeof payload.durationSeconds === 'number'
                  ? payload.durationSeconds
                  : null;

              setStatusText('正在实时渲染画布…');
              const summaries =
                actions.length > 0 ? await onExecuteActions(actions) : [];
              const didMutate = actions.some((a) =>
                [
                  'expand_storyboard',
                  'add_node',
                  'update_node',
                  'delete_nodes',
                  'connect',
                  'disconnect',
                  'auto_layout',
                  'rename_canvas',
                ].includes(a.type)
              );

              setMessages((prev) => [
                ...prev,
                {
                  id: `a-${Date.now().toString(36)}`,
                  role: 'assistant',
                  content: reply,
                  createdAt: Date.now(),
                  actionSummaries: summaries,
                  createdFiles,
                  didMutateCanvas: didMutate,
                  durationSec,
                  engine,
                  creativeMode,
                },
              ]);
            }
          }
        }

        if (!gotResult && !controller.signal.aborted) {
          throw new Error('AI 导演未返回有效结果，请重试。');
        }
      } catch (error) {
        if (controller.signal.aborted) {
          setMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now().toString(36)}`,
              role: 'assistant',
              content: '已取消本轮指令。',
              createdAt: Date.now(),
              error: true,
            },
          ]);
        } else {
          const msg =
            error instanceof Error ? error.message : 'AI 导演处理失败';
          setMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now().toString(36)}`,
              role: 'assistant',
              content: msg,
              createdAt: Date.now(),
              error: true,
            },
          ]);
          toast.error(msg);
        }
      } finally {
        sendingRef.current = false;
        setStreaming(false);
        setStatusText('');
        abortRef.current = null;
      }
    },
    [
      canvasId,
      canvasTitle,
      characters,
      creativeMode,
      engine,
      getCurrentGraph,
      ignoreSelection,
      messages,
      onExecuteActions,
      selectedModel,
      selectedNodeId,
      streaming,
    ]
  );

  useEffect(() => {
    if (!queuedPrompt || queuedPrompt.id === handledQueuedIdRef.current) {
      return;
    }
    handledQueuedIdRef.current = queuedPrompt.id;
    if (queuedPrompt.autoSend) {
      void sendMessage(queuedPrompt.text);
    } else {
      setInput(queuedPrompt.text);
      setTimeout(() => textareaRef.current?.focus(), 60);
    }
  }, [queuedPrompt, sendMessage]);

  if (!open) return null;

  const lastMutatingIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant' && messages[i].didMutateCanvas) {
        return i;
      }
    }
    return -1;
  })();

  return (
    <aside
      aria-label="AI 导演对话助手"
      className="flex h-full w-[328px] shrink-0 flex-col border-r border-slate-200 bg-white"
    >
      {/* Header (40px, symmetrical to Right Inspector) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-b border-slate-200 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-white shadow-xs">
            <Sparkles className="size-3.5" aria-hidden="true" />
          </span>
          <span className="shrink-0 text-[13px] font-semibold text-slate-900">
            AI 导演
          </span>
          {activeModels.length > 0 ? (
            <Select value={selectedModel} onValueChange={setSelectedModel}>
              <SelectTrigger
                aria-label="AI 导演模型"
                size="sm"
                className="h-6 max-w-[128px] border-slate-200 bg-slate-50 px-1.5 text-[10px] text-slate-700"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-60 border-slate-200 bg-white text-slate-900">
                {activeModels.map((m) => (
                  <SelectItem key={m.id} value={m.id} className="text-xs">
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {messages.length > 0 ? (
            <button
              type="button"
              aria-label="清空对话记录"
              title="清空对话"
              disabled={streaming}
              onClick={() => {
                setMessages([]);
                toast.success('已清空 AI 导演对话');
              }}
              className="inline-flex size-7 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            aria-label="收起 AI 导演面板"
            title="收起 AI 导演面板"
            onClick={onClose}
            className="inline-flex size-7 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <PanelLeftClose className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Dual Engine + Autonomous Mode Bar */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-slate-100 bg-slate-50/70 px-2.5 py-1.5">
        <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-[10px]">
          <button
            type="button"
            onClick={() => setEngine('codex')}
            className={`rounded px-2 py-0.5 font-medium transition ${
              engine === 'codex'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Codex
          </button>
          <button
            type="button"
            onClick={() => setEngine('agy')}
            className={`rounded px-2 py-0.5 font-medium transition ${
              engine === 'agy'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            AGY
          </button>
        </div>

        <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-[10px]">
          <button
            type="button"
            onClick={() => setCreativeMode('fast')}
            title="仅输出结构化画布指令，响应更快"
            className={`rounded px-2 py-0.5 font-medium transition ${
              creativeMode === 'fast'
                ? 'bg-slate-800 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            快捷编排
          </button>
          <button
            type="button"
            onClick={() => setCreativeMode('autonomous')}
            title="允许 Codex/AGY 直接调用原生生图工具并写入 output/ 产物目录，再挂载回画布"
            className={`rounded px-2 py-0.5 font-medium transition ${
              creativeMode === 'autonomous'
                ? 'bg-violet-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            自由发挥
          </button>
        </div>
      </div>

      {/* Chat Messages */}
      <div className="studio-scroll flex-1 space-y-3 overflow-y-auto p-3">
        {messages.length === 0 && !streaming ? (
          <div className="space-y-3 pt-2">
            <div className="rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50/80 to-violet-50/50 p-3">
              <p className="text-xs font-semibold text-indigo-950">
                用对话直接驱动整个画布
              </p>
              <p className="mt-1 text-[11px] leading-4 text-slate-600">
                说一句创意即可实时铺开角色、关键帧、视频、旁白与拼接；也可以直接让我修改任意节点、调整时长、整理连线或触发顺跑（全程 Antigravity CLI 零积分）。
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                快捷指令
              </div>
              {STARTER_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    setInput(chip.prompt);
                    setTimeout(() => textareaRef.current?.focus(), 40);
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left text-xs text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-800"
                >
                  <span className="truncate font-medium">{chip.label}</span>
                  <span className="shrink-0 text-[10px] text-slate-400">
                    填入
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {messages.map((msg, idx) =>
          msg.role === 'user' ? (
            <div key={msg.id} className="flex justify-end">
              <div className="max-w-[88%] rounded-2xl rounded-tr-sm bg-indigo-600 px-3 py-2 text-xs leading-5 text-white shadow-xs whitespace-pre-wrap break-words">
                {msg.content}
              </div>
            </div>
          ) : (
            <div key={msg.id} className="flex justify-start">
              <div
                className={`w-full rounded-xl border p-2.5 text-xs leading-5 ${
                  msg.error
                    ? 'border-red-200 bg-red-50/80 text-red-800'
                    : 'border-slate-200 bg-slate-50/80 text-slate-800'
                }`}
              >
                <p className="whitespace-pre-wrap break-words">{msg.content}</p>

                {msg.actionSummaries && msg.actionSummaries.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1 border-t border-slate-200/70 pt-2">
                    {msg.actionSummaries.map((s, sIdx) =>
                      s.nodeId ? (
                        <button
                          key={`${msg.id}-act-${sIdx}`}
                          type="button"
                          onClick={() => onSelectNode(s.nodeId!)}
                          className="inline-flex max-w-full items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 transition hover:bg-emerald-100"
                        >
                          <CheckCircle2
                            className="size-2.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">{s.label}</span>
                        </button>
                      ) : (
                        <span
                          key={`${msg.id}-act-${sIdx}`}
                          className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800"
                        >
                          <CheckCircle2
                            className="size-2.5 shrink-0"
                            aria-hidden="true"
                          />
                          {s.label}
                        </span>
                      )
                    )}
                  </div>
                ) : null}

                {idx === lastMutatingIdx && !streaming ? (
                  <div className="mt-2 flex items-center gap-1.5 pt-0.5">
                    {pendingCount > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        onClick={onRunPending}
                        className="h-6 gap-1 bg-indigo-600 px-2 text-[10px] font-semibold text-white hover:bg-indigo-700"
                      >
                        <FastForward className="size-2.5" aria-hidden="true" />
                        顺跑待完成（{pendingCount}）
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={onUndo}
                      className="h-6 gap-1 border-slate-200 bg-white px-2 text-[10px] text-slate-600 hover:bg-slate-100"
                    >
                      <RotateCcw className="size-2.5" aria-hidden="true" />
                      撤销改动
                    </Button>
                  </div>
                ) : null}

                {msg.createdFiles && msg.createdFiles.length > 0 ? (
                  <div className="mt-2 space-y-1.5 border-t border-slate-200/70 pt-2">
                    <div className="flex items-center justify-between text-[10px] font-medium text-slate-500">
                      <span>已写入 output/{outputFolder || ''}（{msg.createdFiles.length} 个文件）</span>
                      {onOpenOutputFolder ? (
                        <button
                          type="button"
                          onClick={onOpenOutputFolder}
                          className="text-emerald-700 hover:underline"
                        >
                          打开目录
                        </button>
                      ) : null}
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {msg.createdFiles
                        .filter((f) => f.mimeType.startsWith('image/'))
                        .slice(0, 6)
                        .map((f) => (
                          <img
                            key={f.url}
                            src={f.url}
                            alt={f.name}
                            title={f.name}
                            className="h-14 w-full rounded border border-slate-200 object-cover"
                          />
                        ))}
                    </div>
                  </div>
                ) : null}

                {typeof msg.durationSec === 'number' ? (
                  <div className="mt-1.5 text-[10px] text-slate-400 tabular-nums">
                    {msg.engine === 'codex' ? 'Codex' : 'AGY'}
                    {msg.creativeMode === 'autonomous' ? ' · 自由发挥' : ''} · 耗时 {msg.durationSec.toFixed(1)}s · 0 积分
                  </div>
                ) : null}
              </div>
            </div>
          )
        )}

        {streaming ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-[11px] text-indigo-800">
            <div className="flex min-w-0 items-center gap-2">
              <LoaderCircle
                className="size-3.5 shrink-0 animate-spin"
                aria-hidden="true"
              />
              <span className="truncate">{statusText || '正在思考…'}</span>
            </div>
            <span className="shrink-0 font-mono text-[10px] text-indigo-600 tabular-nums">
              {elapsedSec}s
            </span>
          </div>
        ) : null}

        <div ref={scrollEndRef} />
      </div>

      {/* Composer */}
      <div className="shrink-0 space-y-2 border-t border-slate-200 bg-slate-50/80 p-2.5">
        {selectedNodeId && selectedNodeTitle && !ignoreSelection ? (
          <div className="flex items-center justify-between gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] text-indigo-800">
            <span className="truncate">
              聚焦节点：<strong className="font-semibold">{selectedNodeTitle}</strong>
            </span>
            <button
              type="button"
              aria-label="取消节点聚焦"
              onClick={() => setIgnoreSelection(true)}
              className="shrink-0 rounded p-0.5 text-indigo-500 hover:bg-indigo-100 hover:text-indigo-800"
            >
              <X className="size-2.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {characters.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {characters.slice(0, 6).map((ch) => (
              <button
                key={ch.entityId || ch.displayName}
                type="button"
                onClick={() =>
                  setInput((prev) =>
                    prev.includes(`@${ch.displayName}`)
                      ? prev
                      : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${ch.displayName} `
                  )
                }
                className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 transition hover:bg-violet-100"
              >
                +@{ch.displayName}
              </button>
            ))}
          </div>
        ) : null}

        <div className="relative flex items-end gap-1.5">
          <Textarea
            ref={textareaRef}
            aria-label="AI 导演指令输入"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                void sendMessage(input);
              }
            }}
            placeholder="告诉我你要怎么创作或修改画布…（Enter 发送，Shift+Enter 换行）"
            className="studio-scroll min-h-[58px] max-h-[132px] flex-1 resize-none border-slate-300 bg-white pr-2 text-xs leading-5 text-slate-900"
          />
          {streaming ? (
            <Button
              type="button"
              size="icon"
              aria-label="停止生成"
              onClick={() => abortRef.current?.abort()}
              className="size-9 shrink-0 bg-red-600 text-white hover:bg-red-700"
            >
              <Square className="size-3.5 fill-current" aria-hidden="true" />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon"
              aria-label="发送指令"
              disabled={!input.trim()}
              onClick={() => void sendMessage(input)}
              className="size-9 shrink-0 bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40"
            >
              <SendHorizontal className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}
