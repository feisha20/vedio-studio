'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Coins,
  Copy,
  Download,
  FastForward,
  FileJson,
  FolderKanban,
  LayoutGrid,
  LoaderCircle,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Redo2,
  RefreshCw,
  Settings,
  Sparkles,
  Terminal,
  Undo2,
  Upload,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';

import { ProviderSettingsDialog } from '@/components/provider-settings-dialog';
import { Link } from '@/i18n/navigation';
import type { ProviderSettings } from '@/lib/types';
import type {
  GflowCharacter,
  GflowProjectSummary,
  GflowStatusSnapshot,
  GflowVoicePreset,
} from '@/lib/gflow/types';
import { Button } from '@/shared/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/shared/components/ui/dropdown-menu';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select';
import { Textarea } from '@/shared/components/ui/textarea';
import { getMediaDisplayUrl } from '@/shared/lib/media-url';

interface StudioTopbarProps {
  canvasId: string;
  canvasTitle: string;
  saveState: 'saved' | 'saving' | 'dirty' | 'error';
  canUndo: boolean;
  canRedo: boolean;
  inspectorOpen: boolean;
  flowProjectId: string | null;
  flowProjectTitle: string | null;
  onRenameCanvas: (nextTitle: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onAutoLayout: () => void;
  onToggleInspector: () => void;
  onExportJson: () => void;
  onImportJsonClick: () => void;
  onProjectBound: (projectId: string | null, title: string | null) => void;
  onCharactersChange: (characters: GflowCharacter[]) => void;
  onAddCharacterToCanvas?: (character: GflowCharacter) => void;
  refreshCharactersTrigger?: number | { seq: number; syncThumbnails?: boolean };
  pipelineState?: {
    status: 'idle' | 'running' | 'paused' | 'completed' | 'error';
    completed: number;
    total: number;
  };
  pendingCount?: number;
  pendingEstimatedCredits?: number;
  onRunPipeline?: (mode: 'pending' | 'all') => void;
  onToggleQueuePanel?: () => void;
  aiPanelOpen?: boolean;
  onToggleAiPanel?: () => void;
  videoEngine?: 'gflow' | 'comfyui';
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli';
  localCliProvider?: 'codex' | 'agy';
  localImageProvider?: 'flow' | 'codex' | 'agy';
  outputFolder?: string | null;
  comfyuiQualityMode?: 'turbo' | 'high';
  onOpenOutputFolder?: () => void;
  onSwitchCanvasVideoEngine?: (engine: 'gflow' | 'comfyui') => void;
  onApplyLocalCliToCanvas?: () => void;
  onSettingsSaved?: (settings?: ProviderSettings) => void;
}

const STUDIO_STDIO_MCP_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      'google-flow-video-studio': {
        command: 'npm',
        args: ['run', 'mcp'],
        cwd: '/Users/linjt/Documents/projects/vedio-studio',
      },
    },
  },
  null,
  2
);

const STUDIO_HTTP_MCP_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      'google-flow-video-studio-http': {
        url: 'http://127.0.0.1:3000/api/mcp',
      },
    },
  },
  null,
  2
);

export function StudioTopbar({
  canvasId,
  canvasTitle,
  saveState,
  canUndo,
  canRedo,
  inspectorOpen,
  flowProjectId,
  flowProjectTitle,
  onRenameCanvas,
  onUndo,
  onRedo,
  onAutoLayout,
  onToggleInspector,
  onExportJson,
  onImportJsonClick,
  onProjectBound,
  onCharactersChange,
  onAddCharacterToCanvas,
  refreshCharactersTrigger,
  pipelineState,
  pendingCount = 0,
  pendingEstimatedCredits = 0,
  onRunPipeline,
  onToggleQueuePanel,
  aiPanelOpen = false,
  onToggleAiPanel,
  videoEngine = 'gflow',
  runtimeMode = 'flow',
  localCliProvider = 'codex',
  localImageProvider = 'flow',
  comfyuiQualityMode = 'turbo',
  outputFolder,
  onOpenOutputFolder,
  onSwitchCanvasVideoEngine,
  onApplyLocalCliToCanvas,
  onSettingsSaved,
}: StudioTopbarProps) {
  const [titleDraft, setTitleDraft] = useState(canvasTitle);
  const [status, setStatus] = useState<GflowStatusSnapshot | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);

  const [projects, setProjects] = useState<GflowProjectSummary[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [isProjectsOpen, setIsProjectsOpen] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [switchingProjectId, setSwitchingProjectId] = useState<string | null>(
    null
  );

  const [isCharsOpen, setIsCharsOpen] = useState(false);
  const [characters, setCharacters] = useState<GflowCharacter[]>([]);
  const [voices, setVoices] = useState<GflowVoicePreset[]>([]);
  const [loadingChars, setLoadingChars] = useState(false);
  const [creatingChar, setCreatingChar] = useState(false);
  const [charName, setCharName] = useState('');
  const [charPrompt, setCharPrompt] = useState('');
  const [charBodyPrompt, setCharBodyPrompt] = useState('');
  const [charVoice, setCharVoice] = useState('');
  const [charImageUrl, setCharImageUrl] = useState('');
  const [uploadingCharImage, setUploadingCharImage] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isMcpOpen, setIsMcpOpen] = useState(false);

  const flowProjectIdRef = useRef(flowProjectId);
  const flowProjectTitleRef = useRef(flowProjectTitle);
  const onProjectBoundRef = useRef(onProjectBound);
  const onCharactersChangeRef = useRef(onCharactersChange);
  const statusInFlightRef = useRef(false);
  const didInitFetchRef = useRef(false);

  flowProjectIdRef.current = flowProjectId;
  flowProjectTitleRef.current = flowProjectTitle;
  onProjectBoundRef.current = onProjectBound;
  onCharactersChangeRef.current = onCharactersChange;

  useEffect(() => {
    setTitleDraft(canvasTitle);
  }, [canvasTitle]);

  const fetchStatus = useCallback(
    async (includeCredits = false, force = false) => {
      if (!force && !includeCredits && statusInFlightRef.current) {
        return;
      }
      statusInFlightRef.current = true;
      try {
        setLoadingStatus(true);
        const query = `includeCredits=${includeCredits ? '1' : '0'}${
          force ? '&force=1' : ''
        }`;
        const res = await fetch(`/api/gflow/status?${query}`, {
          cache: 'no-store',
        });
        const json = await res.json();
        if (json.code === 0 && json.data?.status) {
          setStatus((prev) => {
            const next = json.data.status as GflowStatusSnapshot;
            if (
              !includeCredits &&
              prev?.auth?.credits != null &&
              next.auth.credits == null
            ) {
              return {
                ...next,
                auth: { ...next.auth, credits: prev.auth.credits },
              };
            }
            return next;
          });
        }
      } catch {
        // silent
      } finally {
        statusInFlightRef.current = false;
        setLoadingStatus(false);
      }
    },
    []
  );

  const fetchProjects = useCallback(
    async (options?: { refresh?: boolean; notify?: boolean }) => {
      try {
        setLoadingProjects(true);
        const query = options?.refresh ? '?refresh=1' : '';
        const res = await fetch(`/api/gflow/projects${query}`, {
          cache: 'no-store',
        });
        const json = await res.json();
        if (json.code === 0 && Array.isArray(json.data?.projects)) {
          const list = json.data.projects as GflowProjectSummary[];
          setProjects(list);
          const currentPid = flowProjectIdRef.current;
          const currentTitle = flowProjectTitleRef.current;
          if (currentPid) {
            const matched = list.find((item) => item.projectId === currentPid);
            if (matched && matched.title !== currentTitle) {
              onProjectBoundRef.current(currentPid, matched.title);
            }
          }
          if (options?.notify) {
            if (json.data.synced) {
              const added = Number(json.data.added || 0);
              toast.success(
                added > 0
                  ? `已同步 Google Flow：共 ${list.length} 个项目（新增 ${added} 个）`
                  : `已同步 Google Flow：共 ${list.length} 个项目`
              );
            } else {
              const note = json.data.syncNote ? `（${json.data.syncNote}）` : '';
              toast.info(
                `已重新载入本地 ${list.length} 个项目，远端同步未完成${note}`
              );
            }
          }
        } else if (options?.notify) {
          toast.error(json.message || '重新载入 Flow 项目列表失败');
        }
      } catch (error) {
        if (options?.notify) {
          toast.error(
            error instanceof Error ? error.message : '重新载入 Flow 项目列表失败'
          );
        }
      } finally {
        setLoadingProjects(false);
      }
    },
    []
  );

  const fetchCharacters = useCallback(
    async (pid: string, openToast = false, syncThumbnails = false) => {
      if (!pid) return;
      try {
        setLoadingChars(true);
        const charQuery = `/api/gflow/characters?projectId=${encodeURIComponent(pid)}${
          syncThumbnails ? '&syncThumbnails=1' : ''
        }`;
        const [charRes, voiceRes] = await Promise.all([
          fetch(charQuery, {
            cache: 'no-store',
          }),
          fetch('/api/gflow/characters?voices=1'),
        ]);
        const charJson = await charRes.json();
        if (charJson.code === 0 && Array.isArray(charJson.data?.characters)) {
          const list = charJson.data.characters as GflowCharacter[];
          setCharacters(list);
          onCharactersChangeRef.current(list);
          if (openToast && syncThumbnails) {
            const withThumb = list.filter((c) => Boolean(c.thumbnailUrl)).length;
            toast.success(
              `已刷新 ${list.length} 个角色（${withThumb} 个已同步缩略图）`
            );
          }
        } else if (openToast) {
          toast.error(charJson.message || '读取角色列表失败');
        }
        const voiceJson = await voiceRes.json();
        if (voiceJson.code === 0 && Array.isArray(voiceJson.data?.voices)) {
          setVoices(voiceJson.data.voices as GflowVoicePreset[]);
        }
      } catch (error) {
        if (openToast) {
          toast.error(error instanceof Error ? error.message : '读取角色失败');
        }
      } finally {
        setLoadingChars(false);
      }
    },
    []
  );

  useEffect(() => {
    if (runtimeMode === 'local-cli' && localImageProvider !== 'flow') return;
    if (didInitFetchRef.current && runtimeMode === 'local-cli') {
      if (!status) {
        void fetchStatus(false, false);
        void fetchProjects();
      }
      return;
    }
    if (didInitFetchRef.current) return;
    didInitFetchRef.current = true;
    void fetchStatus(false, false);
    void fetchProjects();
  }, [fetchProjects, fetchStatus, localImageProvider, runtimeMode, status]);

  useEffect(() => {
    if (!flowProjectId) return;
    const isSyncReq =
      typeof refreshCharactersTrigger === 'object' &&
      refreshCharactersTrigger !== null &&
      refreshCharactersTrigger.seq > 0 &&
      Boolean(refreshCharactersTrigger.syncThumbnails);
    void fetchCharacters(flowProjectId, isSyncReq, isSyncReq);
  }, [flowProjectId, fetchCharacters, refreshCharactersTrigger]);

  const bindProject = async (
    projectId: string | null,
    title: string | null
  ): Promise<boolean> => {
    try {
      setSwitchingProjectId(projectId || '__unbind__');
      const res = await fetch(`/api/canvas/${canvasId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flowProjectId: projectId,
          flowProjectTitle: title,
        }),
      });
      const json = await res.json();
      if (json.code !== 0) {
        throw new Error(json.message || '绑定项目失败');
      }
      const nextTitle =
        (json.data?.canvas?.flowProjectTitle as string | null | undefined) ||
        title;
      const switched = Boolean(json.data?.switched);
      onProjectBound(projectId, nextTitle);
      setCharacters([]);
      onCharactersChange([]);
      if (status?.activeTransport === 'flow-mcp' && projectId) {
        void fetchStatus(false, true);
        void fetchProjects();
      }
      toast.success(
        !projectId
          ? '已解除项目绑定'
          : switched
            ? `已在常驻 Chrome 中切换并绑定：${nextTitle || projectId}`
            : `已绑定 Flow 项目：${nextTitle || projectId}`
      );
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '绑定失败');
      return false;
    } finally {
      setSwitchingProjectId(null);
    }
  };

  const handleCreateProject = async () => {
    const title = newProjectTitle.trim();
    if (!title) {
      toast.error('请输入 Flow 项目名称');
      return;
    }
    try {
      setCreatingProject(true);
      const res = await fetch('/api/gflow/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, canvasId }),
      });
      const json = await res.json();
      if (json.code !== 0 || !json.data?.project) {
        throw new Error(json.message || '创建 Flow 项目失败');
      }
      const created = json.data.project as GflowProjectSummary;
      setProjects((prev) => [created, ...prev]);
      onProjectBound(created.projectId, created.title);
      setNewProjectTitle('');
      toast.success(`已创建并绑定：${created.title}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建失败');
    } finally {
      setCreatingProject(false);
    }
  };

  const handleUploadCharImage = async (file: File) => {
    try {
      setUploadingCharImage(true);
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/canvas/uploads/images', {
        method: 'POST',
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || json.code !== 0 || !json.data?.media?.url) {
        throw new Error(json.message || '上传角色参考图失败');
      }
      setCharImageUrl(String(json.data.media.url));
      toast.success(`已上传角色头像：${file.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '上传角色参考图失败');
    } finally {
      setUploadingCharImage(false);
    }
  };

  const handleCreateCharacter = async () => {
    if (!flowProjectId) {
      toast.error('请先绑定一个 Google Flow 项目');
      return;
    }
    const trimmedName = charName.trim();
    if (!trimmedName) {
      toast.error('请填写角色名称');
      return;
    }
    if (!charImageUrl && !charPrompt.trim()) {
      toast.error('请填写外观描述，或上传一张本地角色头像');
      return;
    }
    try {
      setCreatingChar(true);
      toast.info(
        charImageUrl
          ? '正在上传并创建角色…'
          : '正在通过 Google Flow 生成角色，约需 30–120 秒，请勿关闭页面…'
      );
      const res = await fetch('/api/gflow/characters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: flowProjectId,
          name: trimmedName,
          imageUrl: charImageUrl || undefined,
          facePrompt: charImageUrl ? undefined : charPrompt.trim(),
          bodyPrompt: charImageUrl ? undefined : charBodyPrompt.trim() || undefined,
          voice: charVoice || undefined,
        }),
      });
      const json = await res.json();
      if (json.code !== 0 || !json.data?.character) {
        throw new Error(json.message || '创建角色失败');
      }
      const created = json.data.character as GflowCharacter;
      const nextList = [
        created,
        ...characters.filter((c) => c.displayName !== created.displayName),
      ];
      setCharacters(nextList);
      onCharactersChange(nextList);
      setCharName('');
      setCharPrompt('');
      setCharBodyPrompt('');
      setCharImageUrl('');
      toast.success(`角色 @${created.displayName} 已创建`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '创建角色失败';
      // Flow may have actually saved the character right before a slow browser/timeout response.
      try {
        const checkRes = await fetch(
          `/api/gflow/characters?projectId=${encodeURIComponent(flowProjectId)}`,
          { cache: 'no-store' }
        );
        const checkJson = await checkRes.json();
        if (
          checkJson.code === 0 &&
          Array.isArray(checkJson.data?.characters)
        ) {
          const list = checkJson.data.characters as GflowCharacter[];
          setCharacters(list);
          onCharactersChange(list);
          if (list.some((c) => c.displayName === trimmedName)) {
            toast.success(
              `检测到角色 @${trimmedName} 已成功写入 Flow，已为你自动刷新列表`
            );
            setCharName('');
            setCharPrompt('');
            setCharBodyPrompt('');
            setCharImageUrl('');
            return;
          }
        }
      } catch {
        // fall through to show original error
      }
      toast.error(msg);
    } finally {
      setCreatingChar(false);
    }
  };

  const copyText = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      toast.success('已复制到剪贴板');
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1500);
    } catch {
      toast.error('复制失败');
    }
  };

  const dotColor =
    status?.activeTransport === 'flow-mcp'
      ? status.ok
        ? 'bg-emerald-500'
        : 'bg-amber-500'
      : status?.activeTransport === 'mcp' && status?.auth.authenticated
        ? 'bg-emerald-500'
        : status?.activeTransport === 'cli' && status?.auth.authenticated
          ? 'bg-sky-500'
          : 'bg-amber-500';

  const transportText =
    status?.activeTransport === 'flow-mcp'
      ? 'Flow MCP (常驻)'
      : status?.activeTransport === 'mcp'
        ? 'gflow MCP'
        : status?.activeTransport === 'cli'
          ? 'Flow CLI'
          : '离线';

  const saveLabel =
    saveState === 'saving'
      ? '保存中…'
      : saveState === 'dirty'
        ? '待保存'
        : saveState === 'error'
          ? '保存失败'
          : '已保存';

  const saveDotColor =
    saveState === 'error'
      ? 'bg-red-500'
      : saveState === 'saving' || saveState === 'dirty'
        ? 'bg-amber-500'
        : 'bg-emerald-500';

  return (
    <>
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-2">
        {/* Left: Back + Canvas Title + Save Status + Undo/Redo */}
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <Link
            href="/canvas"
            aria-label="返回画布列表"
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">工作台</span>
          </Link>

          <span className="h-3.5 w-px shrink-0 bg-slate-200" aria-hidden="true" />

          <input
            aria-label="画布标题"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => {
              const trimmed = titleDraft.trim();
              if (trimmed && trimmed !== canvasTitle) {
                onRenameCanvas(trimmed);
              } else {
                setTitleDraft(canvasTitle);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                (e.target as HTMLInputElement).blur();
              }
            }}
            className="h-7 min-w-[130px] max-w-[260px] flex-1 truncate rounded px-1.5 text-xs font-semibold text-slate-900 transition hover:bg-slate-100/80 focus:bg-slate-50 focus:outline-none sm:w-[210px] lg:w-[250px]"
          />

          <span
            className={`hidden shrink-0 items-center gap-1 text-[11px] md:inline-flex ${
              saveState === 'error'
                ? 'text-red-600'
                : saveState === 'saving' || saveState === 'dirty'
                  ? 'text-amber-600'
                  : 'text-slate-400'
            }`}
          >
            <span className={`size-1.5 rounded-full ${saveDotColor}`} aria-hidden="true" />
            {saveLabel}
          </span>

          <span className="mx-0.5 hidden h-3.5 w-px shrink-0 bg-slate-200 lg:block" aria-hidden="true" />

          <div className="hidden shrink-0 items-center gap-0.5 lg:flex">
            <button
              type="button"
              aria-label="撤销"
              title="撤销"
              disabled={!canUndo}
              onClick={onUndo}
              className="inline-flex size-6 items-center justify-center rounded text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35"
            >
              <Undo2 className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="重做"
              title="重做"
              disabled={!canRedo}
              onClick={onRedo}
              className="inline-flex size-6 items-center justify-center rounded text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35"
            >
              <Redo2 className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="自动整理节点布局"
              onClick={onAutoLayout}
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
            >
              <LayoutGrid className="size-3" aria-hidden="true" />
              整理
            </button>
            {onToggleAiPanel ? (
              <button
                type="button"
                aria-label="切换 AI 导演面板"
                aria-pressed={aiPanelOpen}
                onClick={onToggleAiPanel}
                className={`inline-flex h-6 items-center gap-1 rounded px-1.5 text-xs font-medium transition ${
                  aiPanelOpen
                    ? 'bg-indigo-100 text-indigo-800'
                    : 'text-indigo-600 hover:bg-indigo-50 hover:text-indigo-700'
                }`}
              >
                <Sparkles className="size-3" aria-hidden="true" />
                AI 导演
              </button>
            ) : null}
          </div>
        </div>

        {/* Center: Pure Local CLI Pill OR Unified Flow / Hybrid Pill */}
        {runtimeMode === 'local-cli' && localImageProvider !== 'flow' ? (
          <div className="flex shrink-0 items-center rounded-md border border-emerald-200 bg-emerald-50/80 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              title="当前为纯本地模式（不依赖 Google Flow）：AI/生图走 Codex/AGY CLI，视频走 ComfyUI MiniMax H3"
              className="inline-flex h-6 items-center gap-1.5 rounded-[5px] px-2 text-xs font-semibold text-emerald-800 transition hover:bg-white"
            >
              <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              纯本地 · {localCliProvider === 'codex' ? 'Codex' : 'AGY'} / {localImageProvider === 'agy' ? 'AGY生图' : 'Codex生图'}
            </button>
            <span className="mx-0.5 h-3.5 w-px bg-emerald-200" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="inline-flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium text-cyan-800 transition hover:bg-white"
            >
              <span className="size-1.5 rounded-full bg-cyan-500" aria-hidden="true" />
              {comfyuiQualityMode === 'high' ? 'MiniMax H3 · 20步高精' : 'MiniMax H3'}
            </button>
            {onApplyLocalCliToCanvas ? (
              <button
                type="button"
                title="把画布内所有图片/视频/音频节点一键切换为纯本地 CLI + ComfyUI MiniMax H3"
                onClick={onApplyLocalCliToCanvas}
                className="inline-flex h-6 items-center rounded-[5px] px-1.5 text-[10px] font-medium text-emerald-700 transition hover:bg-white"
              >
                套用画布
              </button>
            ) : null}
            <span className="mx-0.5 h-3.5 w-px bg-emerald-200" aria-hidden="true" />
            <button
              type="button"
              onClick={() => onOpenOutputFolder?.()}
              title={`在访达中打开产物目录：output/${outputFolder || ''}`}
              className="inline-flex h-6 max-w-[160px] items-center gap-1 rounded-[5px] px-2 text-[11px] font-medium text-slate-700 transition hover:bg-white hover:text-emerald-800"
            >
              <FolderKanban className="size-3 shrink-0 text-emerald-600" aria-hidden="true" />
              <span className="truncate">output/{outputFolder || '作品目录'}</span>
            </button>
          </div>
        ) : (
        <div className="flex shrink-0 items-center rounded-md border border-slate-200/90 bg-slate-50/90 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => void fetchStatus(true, true)}
            aria-label="刷新 gflow 状态与积分"
            className="inline-flex h-6 items-center gap-1.5 rounded-[5px] px-2 text-xs text-slate-700 transition hover:bg-white hover:shadow-xs"
          >
            <span className={`size-1.5 rounded-full ${dotColor}`} aria-hidden="true" />
            <span className="font-semibold text-slate-800">{transportText}</span>
            {status?.auth.credits != null ? (
              <span className="inline-flex items-center gap-0.5 rounded bg-amber-100/80 px-1 py-px text-[10px] font-semibold tabular-nums text-amber-800">
                <Coins className="size-2.5" aria-hidden="true" />
                {status.auth.credits}
              </span>
            ) : null}
            {loadingStatus ? (
              <LoaderCircle className="size-2.5 animate-spin text-slate-400" aria-hidden="true" />
            ) : (
              <RefreshCw className="size-2.5 text-slate-400" aria-hidden="true" />
            )}
          </button>

          {runtimeMode === 'local-cli' || videoEngine === 'comfyui' ? (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-slate-200" aria-hidden="true" />
              <button
                type="button"
                title={
                  runtimeMode === 'local-cli'
                    ? '当前为 CLI + Flow MCP 生图 + MiniMax H3 混跑模式。点击打开设置'
                    : '当前为混跑模式（Flow 生图 + ComfyUI 隧道视频）。点击打开设置'
                }
                onClick={() => setIsSettingsOpen(true)}
                className="inline-flex h-6 items-center gap-1 rounded-[5px] bg-cyan-50 px-1.5 text-[11px] font-medium text-cyan-800 transition hover:bg-cyan-100"
              >
                <span className="size-1.5 rounded-full bg-cyan-500" aria-hidden="true" />
                {comfyuiQualityMode === 'high' ? 'MiniMax H3 · 20步高精' : 'MiniMax H3'}
              </button>
              {runtimeMode === 'local-cli' && onApplyLocalCliToCanvas ? (
                <button
                  type="button"
                  title="把当前画布内图片切为 Flow MCP（Nano Banana 3）、视频切为 MiniMax H3、音频切为本地 Edge TTS"
                  onClick={onApplyLocalCliToCanvas}
                  className="inline-flex h-6 items-center rounded-[5px] px-1.5 text-[10px] font-medium text-emerald-700 transition hover:bg-white"
                >
                  套用画布
                </button>
              ) : onSwitchCanvasVideoEngine ? (
                <button
                  type="button"
                  title="把当前画布内所有 AI 视频节点一键切换为 ComfyUI 视频"
                  onClick={() => onSwitchCanvasVideoEngine('comfyui')}
                  className="inline-flex h-6 items-center rounded-[5px] px-1.5 text-[10px] font-medium text-slate-500 transition hover:bg-white hover:text-cyan-700"
                >
                  套用画布
                </button>
              ) : null}
            </>
          ) : null}

          <span className="mx-0.5 h-3.5 w-px bg-slate-200" aria-hidden="true" />

          <button
            type="button"
            onClick={() => {
              setIsProjectsOpen(true);
              void fetchProjects();
            }}
            className="inline-flex h-6 max-w-[148px] items-center gap-1 rounded-[5px] px-2 text-xs font-medium text-slate-700 transition hover:bg-white hover:text-slate-900 hover:shadow-xs"
          >
            <FolderKanban className="size-3 shrink-0 text-indigo-600" aria-hidden="true" />
            <span className="truncate">
              {flowProjectTitle ||
                (flowProjectId ? flowProjectId.slice(0, 8) : '绑定项目')}
            </span>
            <ChevronDown className="size-3 shrink-0 text-slate-400" aria-hidden="true" />
          </button>

          <span className="mx-0.5 h-3.5 w-px bg-slate-200" aria-hidden="true" />

          <button
            type="button"
            onClick={() => {
              setIsCharsOpen(true);
              if (flowProjectId) {
                void fetchCharacters(flowProjectId, true);
              }
            }}
            className="inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-xs font-medium text-slate-700 transition hover:bg-white hover:text-slate-900 hover:shadow-xs"
          >
            <Users className="size-3 text-slate-500" aria-hidden="true" />
            <span className="hidden sm:inline">@角色</span>
            {characters.length > 0 ? (
              <span className="text-[10px] tabular-nums text-slate-400">
                {characters.length}
              </span>
            ) : null}
          </button>

          {runtimeMode === 'local-cli' ? (
            <>
              <span className="mx-0.5 h-3.5 w-px bg-slate-200" aria-hidden="true" />
              <button
                type="button"
                onClick={() => onOpenOutputFolder?.()}
                title={`在访达中打开产物目录：output/${outputFolder || ''}`}
                className="inline-flex h-6 max-w-[140px] items-center gap-1 rounded-[5px] px-2 text-[11px] font-medium text-slate-700 transition hover:bg-white hover:text-emerald-800"
              >
                <FolderKanban className="size-3 shrink-0 text-emerald-600" aria-hidden="true" />
                <span className="truncate">output/{outputFolder || '作品目录'}</span>
              </button>
            </>
          ) : null}
        </div>
        )}

        {/* Right: Pipeline Run, File Menu, Studio MCP Integration, Settings, Inspector Toggle */}
        <div className="flex shrink-0 items-center gap-0.5">
          {onRunPipeline && onToggleQueuePanel ? (
            pipelineState?.status === 'running' ? (
              <button
                type="button"
                onClick={onToggleQueuePanel}
                className="mr-0.5 inline-flex h-7 items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 tabular-nums"
              >
                <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                顺跑 {pipelineState.completed}/{pipelineState.total}
              </button>
            ) : pipelineState?.status === 'paused' ||
              pipelineState?.status === 'error' ? (
              <button
                type="button"
                onClick={onToggleQueuePanel}
                className={`mr-0.5 inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-semibold transition tabular-nums ${
                  pipelineState.status === 'error'
                    ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                    : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                }`}
              >
                <FastForward className="size-3" aria-hidden="true" />
                已暂停 {pipelineState.completed}/{pipelineState.total}
              </button>
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="mr-0.5 h-7 gap-1 border border-indigo-200/80 bg-indigo-50/70 px-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 hover:text-indigo-800"
                  >
                    <FastForward className="size-3" aria-hidden="true" />
                    <span className="hidden sm:inline">顺跑</span>
                    {pendingCount > 0 ? (
                      <span className="rounded bg-indigo-600/10 px-1 text-[10px] tabular-nums">
                        {pendingCount}
                      </span>
                    ) : null}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="min-w-[216px] border-slate-200 bg-white p-1 text-slate-900"
                >
                  <DropdownMenuItem
                    disabled={pendingCount === 0}
                    onClick={() => onRunPipeline('pending')}
                    className="flex flex-col items-start gap-0.5 py-1.5 text-xs"
                  >
                    <span className="font-medium text-slate-900">
                      运行待完成节点（{pendingCount} 个）
                    </span>
                    <span className="text-[10px] text-slate-500 tabular-nums">
                      {pendingEstimatedCredits > 0
                        ? `视频积分上限预估 ≤${pendingEstimatedCredits} 分`
                        : '全部免积分或已上传'}
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => onRunPipeline('all')}
                    className="py-1.5 text-xs text-slate-700"
                  >
                    从头运行整条画布
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={onToggleQueuePanel}
                    className="py-1.5 text-xs text-slate-600"
                  >
                    打开顺跑队列面板
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )
          ) : null}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 gap-1 px-2 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                <FileJson className="size-3.5" aria-hidden="true" />
                <span className="hidden md:inline">文件</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="min-w-[124px] border-slate-200 bg-white p-1 text-slate-900"
            >
              <DropdownMenuItem onClick={onImportJsonClick} className="gap-1.5 py-1.5 text-xs">
                <Upload className="size-3.5" aria-hidden="true" />
                导入 JSON
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onExportJson} className="gap-1.5 py-1.5 text-xs">
                <Download className="size-3.5" aria-hidden="true" />
                导出 JSON
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label="MCP 接入配置"
            onClick={() => setIsMcpOpen(true)}
            className="h-7 gap-1 px-2 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <Terminal className="size-3.5" aria-hidden="true" />
            <span className="hidden md:inline">接入</span>
          </Button>

          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="打开设置"
            onClick={() => setIsSettingsOpen(true)}
            className="size-7 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <Settings className="size-3.5" aria-hidden="true" />
          </Button>

          <span className="mx-0.5 h-3.5 w-px bg-slate-200" aria-hidden="true" />

          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={inspectorOpen ? '收起右侧属性面板' : '展开右侧属性面板'}
            onClick={onToggleInspector}
            className={
              inspectorOpen
                ? 'size-7 bg-indigo-50 text-indigo-600 hover:bg-indigo-100/80 hover:text-indigo-700'
                : 'size-7 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }
          >
            {inspectorOpen ? (
              <PanelRightClose className="size-3.5" aria-hidden="true" />
            ) : (
              <PanelRightOpen className="size-3.5" aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>

      {/* Flow Project Selector Dialog (Compact Light Mode) */}
      <Dialog open={isProjectsOpen} onOpenChange={setIsProjectsOpen}>
        <DialogContent className="gap-0 overflow-hidden border-slate-200 bg-white p-0 text-slate-900 sm:max-w-[420px]">
          <DialogHeader className="gap-0.5 border-b border-slate-100 px-4 py-2.5 pr-10 text-left">
            <DialogTitle className="text-[13px] font-semibold text-slate-900">
              绑定 Google Flow 项目
            </DialogTitle>
            <DialogDescription className="text-[11px] leading-4 text-slate-500">
              {status?.activeTransport === 'flow-mcp'
                ? '点击下方任意项目即可在常驻 Chrome 中自动切换并绑定；也可以直接新建项目。'
                : '同一画布内的图片、视频与 @角色 共享该 Flow 项目上下文。'}
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-center gap-1.5 border-b border-slate-100 bg-slate-50/70 px-3.5 py-2">
            <Input
              value={newProjectTitle}
              onChange={(e) => setNewProjectTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !creatingProject) {
                  e.preventDefault();
                  void handleCreateProject();
                }
              }}
              placeholder="新建 Flow 项目名称（例如：品牌宣传片）"
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
            <Button
              type="button"
              size="sm"
              onClick={() => void handleCreateProject()}
              disabled={creatingProject}
              className="h-7 shrink-0 gap-1 bg-indigo-600 px-2.5 text-xs text-white hover:bg-indigo-700"
            >
              {creatingProject ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="size-3.5" aria-hidden="true" />
              )}
              新建
            </Button>
          </div>

          <div className="flex items-center justify-between px-3.5 pt-2 pb-1">
            <span className="text-[11px] font-medium text-slate-500">
              已有项目（{projects.length}）
            </span>
            <button
              type="button"
              disabled={loadingProjects}
              onClick={() => void fetchProjects({ refresh: true, notify: true })}
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw
                className={`size-3 ${loadingProjects ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {loadingProjects ? '同步中…' : '刷新'}
            </button>
          </div>

          <div className="studio-scroll max-h-[272px] space-y-0.5 overflow-y-auto px-2 pb-2">
            {loadingProjects && projects.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                正在载入 Flow 项目列表…
              </p>
            ) : projects.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                暂未读取到 Flow 项目（可在上方直接新建）
              </p>
            ) : (
              projects.map((p) => {
                const active = p.projectId === flowProjectId;
                const isFlowMcp = Boolean(p.profile?.startsWith('flow-mcp'));
                const isChromeCurrent = p.profile === 'flow-mcp-active';
                const isSwitching = switchingProjectId === p.projectId;
                return (
                  <button
                    key={p.projectId}
                    type="button"
                    disabled={switchingProjectId !== null}
                    onClick={() => {
                      void bindProject(p.projectId, p.title).then((ok) => {
                        if (ok) setIsProjectsOpen(false);
                      });
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left transition disabled:opacity-60 ${
                      active
                        ? 'bg-indigo-50/90 ring-1 ring-inset ring-indigo-200'
                        : 'hover:bg-slate-100/80'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-slate-900">
                          {p.title}
                        </span>
                        {isChromeCurrent ? (
                          <span className="shrink-0 rounded bg-emerald-50 px-1 py-px text-[10px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200/80">
                            Chrome 当前
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1.5 text-[10px] tabular-nums text-slate-500">
                        <span>
                          {isFlowMcp
                            ? 'Flow 项目'
                            : `${p.imageCount} 图 · ${p.videoCount} 视频`}
                        </span>
                        <span className="font-mono text-slate-400">
                          {p.projectId.slice(0, 8)}
                        </span>
                      </div>
                    </div>
                    {isSwitching ? (
                      <LoaderCircle
                        className="size-3.5 shrink-0 animate-spin text-indigo-600"
                        aria-hidden="true"
                      />
                    ) : active ? (
                      <Check className="size-3.5 shrink-0 text-indigo-600" aria-hidden="true" />
                    ) : null}
                  </button>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-3.5 py-2">
            {flowProjectId ? (
              <button
                type="button"
                onClick={() => void bindProject(null, null)}
                className="inline-flex h-6 items-center rounded px-2 text-[11px] font-medium text-slate-500 transition hover:bg-red-50 hover:text-red-600"
              >
                解除绑定
              </button>
            ) : (
              <span className="text-[11px] text-slate-400">点击项目即绑定</span>
            )}
            <button
              type="button"
              onClick={() => setIsProjectsOpen(false)}
              className="inline-flex h-6 items-center rounded px-2 text-[11px] font-medium text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900"
            >
              关闭
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Characters Library Dialog (Compact Light Mode) */}
      <Dialog open={isCharsOpen} onOpenChange={setIsCharsOpen}>
        <DialogContent className="gap-0 overflow-hidden border-slate-200 bg-white p-0 text-slate-900 sm:max-w-[460px]">
          <DialogHeader className="gap-0.5 border-b border-slate-100 px-4 py-2.5 pr-10 text-left">
            <DialogTitle className="text-[13px] font-semibold text-slate-900">
              @角色库（人物一致性实体）
            </DialogTitle>
            <DialogDescription className="text-[11px] leading-4 text-slate-500">
              创建或刷新角色后，在右侧检查器提示词上方即可一键插入 @角色名。
            </DialogDescription>
          </DialogHeader>

          <div className="studio-scroll max-h-[72dvh] space-y-3 overflow-y-auto p-3.5">
            {!flowProjectId ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                请先点击顶部「绑定项目」选择或创建一个 Google Flow 项目后再管理角色。
              </div>
            ) : (
              <>
                <div className="space-y-2 rounded-lg border border-slate-200/90 bg-slate-50/70 p-2.5">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor="char-name" className="text-[11px] font-medium text-slate-600">
                        角色名称
                      </Label>
                      <Input
                        id="char-name"
                        value={charName}
                        onChange={(e) => setCharName(e.target.value)}
                        placeholder="例如：LinMei"
                        className="h-7 border-slate-200 bg-white text-xs text-slate-900"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="char-voice" className="text-[11px] font-medium text-slate-600">
                        预设声线（可选）
                      </Label>
                      <Select value={charVoice} onValueChange={setCharVoice}>
                        <SelectTrigger
                          id="char-voice"
                          size="sm"
                          className="h-7 w-full border-slate-200 bg-white text-xs text-slate-900"
                        >
                          <SelectValue placeholder="不指定" />
                        </SelectTrigger>
                        <SelectContent className="max-h-56 border-slate-200 bg-white text-slate-900">
                          {voices.map((v) => (
                            <SelectItem key={v.name} value={v.name} className="text-xs">
                              {v.name} · {v.description}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="char-prompt" className="text-[11px] font-medium text-slate-600">
                        外观描述（或上传本地头像）
                      </Label>
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 transition hover:bg-indigo-50">
                        <Upload className="size-2.5" aria-hidden="true" />
                        {uploadingCharImage
                          ? '上传中…'
                          : charImageUrl
                            ? '更换头像'
                            : '上传本地头像'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (f) void handleUploadCharImage(f);
                          }}
                        />
                      </label>
                    </div>
                    {charImageUrl ? (
                      <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[11px] text-emerald-800">
                        <span className="truncate">已选择本地头像（零图片配额）</span>
                        <button
                          type="button"
                          onClick={() => setCharImageUrl('')}
                          className="shrink-0 text-[10px] text-slate-500 hover:text-red-600"
                        >
                          清除
                        </button>
                      </div>
                    ) : (
                      <>
                        <Textarea
                          id="char-prompt"
                          value={charPrompt}
                          onChange={(e) => setCharPrompt(e.target.value)}
                          placeholder="例如：东亚年轻女建筑师，利落短发，穿极简深色西装外套，自然棚拍光影"
                          className="min-h-[52px] border-slate-200 bg-white text-xs text-slate-900"
                        />
                        <Input
                          aria-label="服装与体型描述（可选）"
                          value={charBodyPrompt}
                          onChange={(e) => setCharBodyPrompt(e.target.value)}
                          placeholder="服装/体型描述（可选，用于生成三视图）"
                          className="h-7 border-slate-200 bg-white text-xs text-slate-900"
                        />
                      </>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-[10px] text-slate-400">
                      生图免费（使用图片配额）
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleCreateCharacter()}
                      disabled={creatingChar}
                      className="h-7 gap-1 bg-indigo-600 px-2.5 text-xs text-white hover:bg-indigo-700"
                    >
                      {creatingChar ? (
                        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Plus className="size-3.5" aria-hidden="true" />
                      )}
                      创建角色
                    </Button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-slate-500">
                      当前项目角色（{characters.length}）
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void fetchCharacters(flowProjectId, true, true)
                      }
                      className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                    >
                      <RefreshCw
                        className={`size-3 ${loadingChars ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      刷新
                    </button>
                  </div>

                  {loadingChars ? (
                    <p className="py-5 text-center text-xs text-slate-500">
                      正在读取 Flow 角色列表…
                    </p>
                  ) : characters.length === 0 ? (
                    <div className="rounded-md border border-dashed border-slate-200 py-5 text-center text-xs text-slate-500">
                      该项目下还没有角色
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {characters.map((ch) => (
                        <div
                          key={ch.entityId || ch.displayName}
                          className="flex items-center justify-between gap-2 rounded-md border border-slate-200/80 bg-white px-2.5 py-1.5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {ch.thumbnailUrl ? (
                              <img
                                src={getMediaDisplayUrl(ch.thumbnailUrl)}
                                alt={ch.displayName}
                                className="size-9 shrink-0 rounded-md border border-slate-200 bg-slate-100 object-cover object-top"
                              />
                            ) : (
                              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-violet-200 bg-violet-50 text-violet-600">
                                <Users className="size-4" aria-hidden="true" />
                              </span>
                            )}
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-slate-900">
                                @{ch.displayName}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {ch.voice ? `声线: ${ch.voice}` : '默认声线'}
                                {ch.entityId ? ` · ID: ${ch.entityId.slice(0, 8)}` : ''}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {onAddCharacterToCanvas ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  onAddCharacterToCanvas(ch);
                                  setIsCharsOpen(false);
                                }}
                                className="h-6 shrink-0 gap-1 border-violet-200 bg-violet-50 px-2 text-[11px] text-violet-700 hover:bg-violet-100"
                              >
                                <Plus className="size-3" aria-hidden="true" />
                                上画布
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                void copyText(
                                  `@${ch.displayName}`,
                                  ch.entityId || ch.displayName
                                )
                              }
                              className="h-6 shrink-0 gap-1 border-slate-200 px-2 text-[11px] text-slate-700 hover:bg-slate-50"
                            >
                              {copiedId === (ch.entityId || ch.displayName) ? (
                                <Check className="size-3 text-emerald-600" aria-hidden="true" />
                              ) : (
                                <Copy className="size-3" aria-hidden="true" />
                              )}
                              复制
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* MCP Integration Dialog (Compact Light Mode) */}
      <Dialog open={isMcpOpen} onOpenChange={setIsMcpOpen}>
        <DialogContent className="gap-0 overflow-hidden border-slate-200 bg-white p-0 text-slate-900 sm:max-w-[500px]">
          <DialogHeader className="gap-0.5 border-b border-slate-100 px-4 py-2.5 pr-10 text-left">
            <DialogTitle className="text-[13px] font-semibold text-slate-900">
              MCP 接入与守护进程
            </DialogTitle>
            <DialogDescription className="text-[11px] leading-4 text-slate-500">
              可让 Antigravity、Claude Code、Cursor 或 Codex 直接操作本画布创建分镜并调用 Google Flow 出片。
            </DialogDescription>
          </DialogHeader>

          <div className="studio-scroll max-h-[72dvh] space-y-2.5 overflow-y-auto p-3.5 text-xs">
            {[
              {
                id: 'cmd-serve',
                title: '1. 启动 gflow MCP 守护进程（推荐）',
                code: 'npm run gflow:serve',
              },
              {
                id: 'mcp-stdio',
                title: '2. 工作台 MCP 服务（本地 stdio 模式）',
                code: STUDIO_STDIO_MCP_SNIPPET,
              },
              {
                id: 'mcp-http',
                title: '3. 工作台 MCP 服务（HTTP 模式）',
                code: STUDIO_HTTP_MCP_SNIPPET,
              },
            ].map((item) => (
              <div
                key={item.id}
                className="space-y-1.5 rounded-lg border border-slate-200/90 bg-slate-50/70 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-800">{item.title}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 gap-1 border-slate-200 bg-white px-2 text-[10px] text-slate-700 hover:bg-slate-100"
                    onClick={() => void copyText(item.code, item.id)}
                  >
                    {copiedId === item.id ? (
                      <Check className="size-3 text-emerald-600" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3" aria-hidden="true" />
                    )}
                    复制
                  </Button>
                </div>
                <pre className="studio-scroll overflow-x-auto rounded-md border border-slate-200/80 bg-white p-2 font-mono text-[11px] leading-4 text-slate-800">
                  {item.code}
                </pre>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <ProviderSettingsDialog
        open={isSettingsOpen}
        onOpenChange={setIsSettingsOpen}
        onSaved={(saved) => {
          void fetchStatus(false, true);
          onSettingsSaved?.(saved);
        }}
      />
    </>
  );
}
