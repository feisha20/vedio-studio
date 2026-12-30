'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  CheckCircle2,
  FastForward,
  Film,
  LoaderCircle,
  PanelLeftClose,
  Paperclip,
  RotateCcw,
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

export interface StudioAiAttachment {
  id: string;
  kind: 'image' | 'video';
  name: string;
  url: string;
  mimeType?: string;
  size?: number;
  durationSec?: number | null;
  uploading?: boolean;
  previewUrl?: string;
}

export interface StudioAiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  attachments?: StudioAiAttachment[];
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
  const [attachments, setAttachments] = useState<StudioAiAttachment[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const handledQueuedIdRef = useRef<number | null>(null);
  const loadedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const urls = blobUrlsRef.current;
    return () => {
      for (const u of urls) {
        URL.revokeObjectURL(u);
      }
      urls.clear();
    };
  }, []);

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
      const sanitized = messages.slice(-30).map((m) =>
        m.attachments
          ? {
              ...m,
              attachments: m.attachments.map(
                ({ previewUrl: _p, uploading: _u, ...rest }) => rest
              ),
            }
          : m
      );
      localStorage.setItem(storageKey, JSON.stringify(sanitized));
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

  const uploadFiles = useCallback(async (rawFiles: File[]) => {
    if (!rawFiles || rawFiles.length === 0) return;
    const valid = rawFiles.filter((file) => {
      const isImg =
        file.type.startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name);
      const isVid =
        file.type.startsWith('video/') ||
        /\.(mp4|mov|webm|m4v)$/i.test(file.name);
      if (!isImg && !isVid) {
        toast.error(`暂不支持的文件类型：${file.name || file.type}`);
        return false;
      }
      if (isImg && file.size > 10 * 1024 * 1024) {
        toast.error(`图片过大（上限 10MB）：${file.name}`);
        return false;
      }
      if (isVid && file.size > 100 * 1024 * 1024) {
        toast.error(`视频过大（上限 100MB）：${file.name}`);
        return false;
      }
      return true;
    });

    if (valid.length === 0) return;
    const remaining = Math.max(0, 6 - attachments.length);
    if (remaining === 0) {
      toast.error('单条消息最多附带 6 个图片或视频素材');
      return;
    }
    const batch = valid.slice(0, remaining);

    for (const file of batch) {
      const isVideo =
        file.type.startsWith('video/') ||
        /\.(mp4|mov|webm|m4v)$/i.test(file.name);
      const kind: 'image' | 'video' = isVideo ? 'video' : 'image';
      const id = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const safeName =
        file.name && file.name !== 'image.png'
          ? file.name
          : isVideo
            ? `pasted-video-${Date.now().toString(36)}.mp4`
            : `pasted-image-${Date.now().toString(36)}.png`;
      const previewUrl = kind === 'image' ? URL.createObjectURL(file) : undefined;
      if (previewUrl) blobUrlsRef.current.add(previewUrl);

      setAttachments((prev) => [
        ...prev,
        {
          id,
          kind,
          name: safeName,
          url: '',
          mimeType: file.type || (isVideo ? 'video/mp4' : 'image/png'),
          size: file.size,
          uploading: true,
          previewUrl,
        },
      ]);

      try {
        const fd = new FormData();
        fd.append('file', file, safeName);
        const endpoint = isVideo
          ? '/api/canvas/uploads/videos'
          : '/api/canvas/uploads/images';
        const res = await fetch(endpoint, { method: 'POST', body: fd });
        const json = await res.json();
        if (!res.ok || json.code !== 0 || !json.data?.media?.url) {
          throw new Error(json.message || '上传失败');
        }
        const media = json.data.media as {
          url: string;
          mimeType?: string;
          size?: number;
          durationSec?: number | null;
        };
        setAttachments((prev) =>
          prev.map((att) =>
            att.id === id
              ? {
                  ...att,
                  url: media.url,
                  mimeType: media.mimeType || att.mimeType,
                  size: media.size ?? att.size,
                  durationSec: media.durationSec ?? null,
                  uploading: false,
                }
              : att
          )
        );
      } catch (err) {
        if (previewUrl) {
          URL.revokeObjectURL(previewUrl);
          blobUrlsRef.current.delete(previewUrl);
        }
        setAttachments((prev) => prev.filter((att) => att.id !== id));
        toast.error(
          `${safeName} 上传失败：${err instanceof Error ? err.message : '网络错误'}`
        );
      }
    }
  }, [attachments.length]);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
        blobUrlsRef.current.delete(target.previewUrl);
      }
      return prev.filter((a) => a.id !== id);
    });
  }, []);

  const readyAttachments = attachments.filter((a) => !a.uploading && a.url);
  const hasUploading = attachments.some((a) => a.uploading);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      const outgoingAttachments = attachments
        .filter((a) => !a.uploading && a.url)
        .map(({ previewUrl: _p, uploading: _u, ...rest }) => rest);

      if ((!text && outgoingAttachments.length === 0) || streaming || hasUploading || sendingRef.current) {
        return;
      }
      sendingRef.current = true;

      const userMsg: StudioAiChatMessage = {
        id: `u-${Date.now().toString(36)}`,
        role: 'user',
        content: text || '请分析我附带的参考素材，并结合当前画布给出建议或挂载到合适节点。',
        createdAt: Date.now(),
        ...(outgoingAttachments.length > 0
          ? { attachments: outgoingAttachments }
          : {}),
      };

      const historyPayload: CanvasAgentHistoryMessage[] = messages
        .slice(-8)
        .filter((m) => !m.error)
        .map((m) => ({ role: m.role, content: m.content }));

      setMessages((prev) => [...prev, userMsg]);
      setInput('');
      setAttachments((prev) => {
        for (const a of prev) {
          if (a.previewUrl) {
            URL.revokeObjectURL(a.previewUrl);
            blobUrlsRef.current.delete(a.previewUrl);
          }
        }
        return [];
      });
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
            ...(outgoingAttachments.length > 0
              ? { attachments: outgoingAttachments }
              : {}),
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
      attachments,
      canvasId,
      canvasTitle,
      characters,
      creativeMode,
      engine,
      getCurrentGraph,
      hasUploading,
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
                说一句创意即可实时铺开角色、关键帧、视频、旁白与拼接；也可以直接粘贴图片或上传参考视频让 AI 分析、拆解或挂载到画布（Codex / Antigravity CLI 零积分）。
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
              <div className="max-w-[88%] space-y-1.5 rounded-2xl rounded-tr-sm bg-indigo-600 px-3 py-2 text-xs leading-5 text-white shadow-xs whitespace-pre-wrap break-words">
                {msg.attachments && msg.attachments.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {msg.attachments.map((att) =>
                      att.kind === 'image' ? (
                        <img
                          key={att.id}
                          src={att.url}
                          alt={att.name}
                          title={att.name}
                          className="size-16 rounded-lg border border-white/25 object-cover"
                        />
                      ) : (
                        <div
                          key={att.id}
                          title={att.name}
                          className="inline-flex max-w-[180px] items-center gap-1 rounded-md border border-white/25 bg-white/15 px-2 py-1 text-[10px] text-white"
                        >
                          <Film className="size-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{att.name}</span>
                          {typeof att.durationSec === 'number' ? (
                            <span className="shrink-0 opacity-80">
                              {att.durationSec.toFixed(1)}s
                            </span>
                          ) : null}
                        </div>
                      )
                    )}
                  </div>
                ) : null}
                <div>{msg.content}</div>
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

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = Array.from(e.target.files || []);
            e.target.value = '';
            if (list.length > 0) void uploadFiles(list);
          }}
        />

        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDraggingFiles) setIsDraggingFiles(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDraggingFiles(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingFiles(false);
            const dropped = Array.from(e.dataTransfer.files || []);
            if (dropped.length > 0) void uploadFiles(dropped);
          }}
          className={`rounded-xl border bg-white shadow-xs transition ${
            isDraggingFiles
              ? 'border-dashed border-indigo-500 bg-indigo-50/40 ring-2 ring-indigo-200'
              : 'border-slate-200/90 focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-100'
          }`}
        >
          {attachments.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 px-2.5 pt-2.5">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  title={att.name}
                  className="group relative size-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100"
                >
                  {att.kind === 'image' ? (
                    <img
                      src={att.previewUrl || att.url}
                      alt={att.name}
                      className="size-full object-cover"
                    />
                  ) : (
                    <div className="flex size-full flex-col items-center justify-center gap-0.5 bg-slate-800 px-1 text-white">
                      <Film className="size-4 text-indigo-300" aria-hidden="true" />
                      <span className="truncate text-[9px] text-slate-200">
                        {typeof att.durationSec === 'number'
                          ? `${att.durationSec.toFixed(1)}s`
                          : '视频'}
                      </span>
                    </div>
                  )}
                  {att.uploading ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-slate-900/45 text-white">
                      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                    </div>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`移除 ${att.name}`}
                    onClick={() => removeAttachment(att.id)}
                    className="absolute top-0.5 right-0.5 inline-flex size-4 items-center justify-center rounded-full bg-slate-900/75 text-white opacity-90 transition hover:bg-rose-600"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <Textarea
            ref={textareaRef}
            aria-label="AI 导演指令输入"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const mediaFiles: File[] = [];
              const items = Array.from(e.clipboardData?.items || []);
              for (const item of items) {
                if (item.kind === 'file' && (item.type.startsWith('image/') || item.type.startsWith('video/'))) {
                  const f = item.getAsFile();
                  if (f) mediaFiles.push(f);
                }
              }
              if (mediaFiles.length === 0) {
                for (const f of Array.from(e.clipboardData?.files || [])) {
                  if (f.type.startsWith('image/') || f.type.startsWith('video/')) {
                    mediaFiles.push(f);
                  }
                }
              }
              if (mediaFiles.length > 0) {
                const plainText = e.clipboardData?.getData('text/plain');
                if (!plainText) {
                  e.preventDefault();
                }
                void uploadFiles(mediaFiles);
              }
            }}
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
            placeholder={
              isDraggingFiles
                ? '松开即可上传图片或视频…'
                : '描述你的想法，支持 Cmd+V 粘贴图片或上传图/视频…'
            }
            className="studio-scroll min-h-[46px] max-h-[128px] w-full resize-none border-0 bg-transparent px-3 pt-2.5 pb-1 text-xs leading-5 text-slate-900 shadow-none focus-visible:ring-0"
          />

          <div className="flex items-center justify-between gap-2 px-2 pb-2 pt-1">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="上传图片或视频"
                title="上传图片或视频（支持多选、拖拽或 Cmd+V 粘贴图片）"
                disabled={streaming || attachments.length >= 6}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex size-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-indigo-600 disabled:opacity-40"
              >
                <Paperclip className="size-3.5" aria-hidden="true" />
              </button>
              <span className="text-[10px] text-slate-400 select-none">
                {hasUploading
                  ? '素材上传中…'
                  : readyAttachments.length > 0
                    ? `已附带 ${readyAttachments.length} 个素材`
                    : '⌘V 贴图 · Enter 发送'}
              </span>
            </div>

            {streaming ? (
              <button
                type="button"
                aria-label="停止生成"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-[11px] font-medium text-rose-600 shadow-2xs transition hover:border-rose-500 hover:bg-rose-600 hover:text-white active:scale-95"
              >
                <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden="true" />
                <Square className="size-2.5 fill-current" aria-hidden="true" />
                停止
              </button>
            ) : (
              <button
                type="button"
                aria-label="发送指令"
                disabled={(!input.trim() && readyAttachments.length === 0) || hasUploading}
                onClick={() => void sendMessage(input)}
                className={`inline-flex size-7 items-center justify-center rounded-lg transition-all ${
                  (input.trim() || readyAttachments.length > 0) && !hasUploading
                    ? 'bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-xs hover:brightness-110 active:scale-95'
                    : 'cursor-not-allowed bg-slate-100 text-slate-400'
                }`}
              >
                <ArrowUp className="size-4 stroke-[2.25]" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
