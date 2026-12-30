'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Clock3,
  FilePenLine,
  FolderKanban,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Type,
  Upload,
  Workflow,
} from 'lucide-react';
import { toast } from 'sonner';

import {
  ONBOARDING_LOCAL_STORAGE_KEY,
  OnboardingWizard,
  ProviderSettingsDialog,
  readProviderSettingsFromLocalStorage,
} from '@/components/provider-settings-dialog';
import { Link, useRouter } from '@/i18n/navigation';
import { importCanvasFromJsonFile } from '@/lib/canvas-json';
import type { GflowStatusSnapshot } from '@/lib/gflow/types';
import { LazyVideo } from '@/shared/blocks/common/lazy-video';
import { Button } from '@/shared/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/shared/components/ui/dropdown-menu';
import { Input } from '@/shared/components/ui/input';
import type {
  CanvasDocumentSummary,
  CanvasPreviewSummary,
} from '@/shared/lib/canvas/types';
import { getMediaDisplayUrl } from '@/shared/lib/media-url';

function formatRelativeDate(value: string | null) {
  if (!value) return '刚刚';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '刚刚';

  const diffMs = Date.now() - date.getTime();
  const min = 60 * 1000;
  const hour = 60 * min;
  const day = 24 * hour;

  if (diffMs < min) return '刚刚';
  if (diffMs < hour) return `${Math.max(1, Math.floor(diffMs / min))} 分钟前`;
  if (diffMs < day) return `${Math.max(1, Math.floor(diffMs / hour))} 小时前`;

  return date.toLocaleDateString('zh-CN', {
    month: 'short',
    day: 'numeric',
  });
}

function renderCanvasHero(canvas: {
  title: string;
  preview: CanvasPreviewSummary;
}) {
  if (
    canvas.preview.heroMedia?.url &&
    canvas.preview.heroNodeType === 'image'
  ) {
    return (
      <img
        src={getMediaDisplayUrl(
          canvas.preview.heroMedia.thumbnailUrl || canvas.preview.heroMedia.url
        )}
        alt={canvas.preview.heroTitle || canvas.title}
        className="h-full w-full object-cover"
      />
    );
  }

  if (
    canvas.preview.heroMedia?.url &&
    canvas.preview.heroNodeType === 'video'
  ) {
    return (
      <LazyVideo
        src={getMediaDisplayUrl(canvas.preview.heroMedia.url)}
        muted
        playsInline
        className="h-full w-full object-cover"
      />
    );
  }

  if (canvas.preview.textSnippet) {
    return (
      <div className="flex h-full flex-col justify-between bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:14px_14px] bg-slate-50 p-3.5 text-slate-700">
        <Type className="size-4 text-slate-400" aria-hidden="true" />
        <p className="line-clamp-3 rounded-md border border-slate-200 bg-white/90 px-2.5 py-2 text-[11px] leading-4 text-slate-700">
          {canvas.preview.textSnippet}
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:14px_14px] bg-slate-50 text-slate-400">
      <Workflow className="size-5" aria-hidden="true" />
      <span className="text-[11px] text-slate-500">空白工作流画布</span>
    </div>
  );
}

const BADGE_TONE_BY_ID: Record<string, string> = {
  't2v-quick': 'border-indigo-200 bg-indigo-50 text-indigo-700',
  'i2v-first-last': 'border-emerald-200 bg-emerald-50 text-emerald-700',
  'storyboard-film': 'border-amber-200 bg-amber-50 text-amber-800',
  'video-extend-edit': 'border-rose-200 bg-rose-50 text-rose-700',
  'viral-clone': 'border-fuchsia-200 bg-fuchsia-50 text-fuchsia-700',
};

export function CanvasListPage({
  initialCanvases,
}: {
  initialCanvases: CanvasDocumentSummary[];
}) {
  const router = useRouter();
  const [canvases, setCanvases] = useState(initialCanvases);
  const [query, setQuery] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [pendingIds, setPendingIds] = useState<Record<string, boolean>>({});
  const [isProviderDialogOpen, setIsProviderDialogOpen] = useState(false);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState(false);
  const [creatingTemplateId, setCreatingTemplateId] = useState<string | null>(
    null
  );
  const [status, setStatus] = useState<GflowStatusSnapshot | null>(null);
  const [runtimeMode, setRuntimeMode] = useState<'flow' | 'hybrid-comfyui' | 'local-cli'>('flow');
  const [localCliProvider, setLocalCliProvider] = useState<'codex' | 'agy'>('codex');
  const [localImageProvider, setLocalImageProvider] = useState<'flow' | 'codex' | 'agy'>('flow');
  const [templates, setTemplates] = useState<
    Array<{
      id: string;
      nameZh: string;
      nameEn: string;
      descriptionZh: string;
      descriptionEn: string;
      badge: string;
    }>
  >([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fetchTemplates = useCallback(async () => {
    try {
      const res = await fetch('/api/canvas/templates', { cache: 'no-store' });
      const json = await res.json();
      if (json.code === 0 && Array.isArray(json.data?.templates)) {
        setTemplates(json.data.templates);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const localSettings = readProviderSettingsFromLocalStorage();
    setRuntimeMode(localSettings.runtimeMode);
    setLocalCliProvider(localSettings.localCliProvider);
    setLocalImageProvider(localSettings.localImageProvider);
    void fetchTemplates();

    if (localSettings.runtimeMode !== 'local-cli' || localSettings.localImageProvider === 'flow') {
      void fetch('/api/gflow/status?includeCredits=0', { cache: 'no-store' })
        .then((res) => res.json())
        .then((json) => {
          if (json.code === 0 && json.data?.status) {
            setStatus(json.data.status as GflowStatusSnapshot);
          }
        })
        .catch(() => undefined);
    }
  }, [fetchTemplates]);

  useEffect(() => {
    const onboardingState = window.localStorage.getItem(
      ONBOARDING_LOCAL_STORAGE_KEY
    );
    const settings = readProviderSettingsFromLocalStorage();
    if (!onboardingState && !settings.gflowMcpUrl) {
      setIsOnboardingOpen(true);
    }
  }, []);

  const filteredCanvases = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return canvases;
    return canvases.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.flowProjectTitle || '').toLowerCase().includes(q)
    );
  }, [canvases, query]);

  const refreshCanvases = async () => {
    const response = await fetch('/api/canvas', { cache: 'no-store' });
    const json = await response.json();
    if (response.ok && json.code === 0 && json.data?.items) {
      setCanvases(json.data.items as CanvasDocumentSummary[]);
    }
  };

  const handleCreate = async () => {
    try {
      setIsCreating(true);
      const response = await fetch('/api/canvas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await response.json();
      if (!response.ok || json.code !== 0 || !json.data?.canvas) {
        throw new Error(json.message || '创建画布失败');
      }
      const nextCanvas = json.data.canvas as CanvasDocumentSummary;
      setCanvases((curr) => [nextCanvas, ...curr]);
      router.push(`/canvas/${nextCanvas.id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建画布失败');
    } finally {
      setIsCreating(false);
    }
  };

  const handleCreateFromTemplate = async (templateId: string) => {
    try {
      setCreatingTemplateId(templateId);
      const response = await fetch('/api/canvas/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId }),
      });
      const json = await response.json();
      if (!response.ok || json.code !== 0 || !json.data?.canvas) {
        throw new Error(json.message || '创建模板画布失败');
      }
      const nextCanvas = json.data.canvas as CanvasDocumentSummary;
      setCanvases((curr) => [nextCanvas, ...curr]);
      router.push(`/canvas/${nextCanvas.id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建模板画布失败');
    } finally {
      setCreatingTemplateId(null);
    }
  };

  const handleRename = async (canvas: CanvasDocumentSummary) => {
    const nextTitle = draftTitle.trim();
    if (!nextTitle) {
      toast.error('标题不能为空');
      return;
    }
    if (nextTitle === canvas.title) {
      setEditingId(null);
      return;
    }
    try {
      setPendingIds((c) => ({ ...c, [canvas.id]: true }));
      const response = await fetch(`/api/canvas/${canvas.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: nextTitle }),
      });
      const json = await response.json();
      if (!response.ok || json.code !== 0 || !json.data?.canvas) {
        throw new Error(json.message || '重命名失败');
      }
      const updated = json.data.canvas as CanvasDocumentSummary;
      setCanvases((curr) =>
        curr.map((item) => (item.id === updated.id ? updated : item))
      );
      setEditingId(null);
      toast.success('已重命名');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重命名失败');
    } finally {
      setPendingIds((c) => ({ ...c, [canvas.id]: false }));
    }
  };

  const handleDelete = async (canvas: CanvasDocumentSummary) => {
    if (!window.confirm(`确认删除画布「${canvas.title}」吗？`)) return;
    try {
      setPendingIds((c) => ({ ...c, [canvas.id]: true }));
      const response = await fetch(`/api/canvas/${canvas.id}`, {
        method: 'DELETE',
      });
      const json = await response.json();
      if (!response.ok || json.code !== 0) {
        throw new Error(json.message || '删除失败');
      }
      await refreshCanvases();
      toast.success('已删除');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除失败');
    } finally {
      setPendingIds((c) => ({ ...c, [canvas.id]: false }));
    }
  };

  const handleImportCanvas = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const result = await importCanvasFromJsonFile(file);
      await refreshCanvases();
      toast.success(`已导入「${result.title}」`);
      router.push(`/canvas/${result.canvasId}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导入失败');
    }
  };

  const statusDot =
    status?.activeTransport === 'flow-mcp'
      ? status.ok
        ? 'bg-emerald-500'
        : 'bg-amber-500'
      : status?.activeTransport === 'mcp' && status?.auth.authenticated
        ? 'bg-emerald-500'
        : status?.activeTransport === 'cli' && status?.auth.authenticated
          ? 'bg-sky-500'
          : 'bg-amber-500';

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={handleImportCanvas}
      />
      <ProviderSettingsDialog
        open={isProviderDialogOpen}
        onOpenChange={setIsProviderDialogOpen}
        onSaved={(saved) => {
          setRuntimeMode(saved.runtimeMode);
          setLocalCliProvider(saved.localCliProvider);
          void fetchTemplates();
        }}
      />
      <OnboardingWizard
        open={isOnboardingOpen}
        onOpenChange={setIsOnboardingOpen}
      />

      {/* Compact Sticky Light Top Header (44px) */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-11 max-w-6xl items-center justify-between gap-2.5 px-5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-white shadow-xs">
              <Sparkles className="size-3.5" aria-hidden="true" />
            </span>
            <h1 className="truncate text-[13px] font-semibold text-slate-900">
              Google Flow 视频工作台
            </h1>
            {runtimeMode === 'local-cli' && localImageProvider !== 'flow' ? (
              <span className="hidden items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800 sm:inline-flex">
                <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                纯本地模式 · {localCliProvider === 'codex' ? 'Codex' : 'AGY'} CLI + MiniMax H3
              </span>
            ) : status ? (
              <span className="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 sm:inline-flex">
                <span className={`size-1.5 rounded-full ${statusDot}`} aria-hidden="true" />
                {status.activeTransport === 'flow-mcp'
                  ? 'Flow MCP (常驻)'
                  : status.activeTransport === 'mcp'
                    ? 'gflow MCP'
                    : status.activeTransport === 'cli'
                      ? 'gflow CLI'
                      : '未连接'}
                {status.auth.email ? (
                  <span className="text-slate-400">· {status.auth.email}</span>
                ) : null}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              className="h-7 gap-1 border-slate-200 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50"
            >
              <Upload className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">导入 JSON</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setIsProviderDialogOpen(true)}
              className="h-7 gap-1 border-slate-200 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50"
            >
              <Settings className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">设置</span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleCreate}
              disabled={isCreating}
              className="h-7 gap-1 bg-indigo-600 px-2.5 text-xs font-medium text-white hover:bg-indigo-700"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              {isCreating ? '创建中…' : '新建画布'}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-7 px-5 py-6">
        {/* Section 1: Quick-Start Templates */}
        {templates.length > 0 ? (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
                快速开始 · 视频工作流模板
              </h2>
              <span className="text-[11px] text-slate-500">
                开箱即用 · 无需配置第三方密钥
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={creatingTemplateId !== null}
                  onClick={() => void handleCreateFromTemplate(tpl.id)}
                  className="group flex flex-col items-start justify-between rounded-xl border border-slate-200 bg-white p-3.5 text-left transition hover:border-indigo-300 hover:shadow-sm disabled:opacity-60"
                >
                  <div className="space-y-2">
                    <span
                      className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                        BADGE_TONE_BY_ID[tpl.id] ||
                        'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {tpl.badge}
                    </span>
                    <div className="text-sm font-semibold text-slate-900">
                      {tpl.nameZh}
                    </div>
                    <p className="line-clamp-2 text-[11px] leading-4 text-slate-600">
                      {tpl.descriptionZh}
                    </p>
                  </div>
                  <span className="mt-3 inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 group-hover:translate-x-0.5 transition">
                    {creatingTemplateId === tpl.id ? '创建中…' : '使用此模板'}
                    <ArrowRight className="size-3" aria-hidden="true" />
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {/* Section 2: Canvas List */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
                我的画布
              </h2>
              <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                {canvases.length}
              </span>
            </div>

            {canvases.length > 0 ? (
              <div className="relative w-full sm:w-56">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <Input
                  aria-label="搜索画布"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索画布或 Flow 项目…"
                  className="h-8 border-slate-200 bg-white pl-8 text-xs text-slate-900"
                />
              </div>
            ) : null}
          </div>

          {filteredCanvases.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
              <Workflow className="mx-auto size-7 text-slate-300" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium text-slate-800">
                {query ? '没有匹配的画布' : '还没有画布'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {query
                  ? '尝试更换关键词，或点击右上角新建。'
                  : '可以从上方模板一键开始，或创建一张空白画布。'}
              </p>
              {!query ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleCreate}
                  className="mt-4 bg-indigo-600 text-xs text-white hover:bg-indigo-700"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  新建空白画布
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredCanvases.map((canvas) => {
                const isPending = Boolean(pendingIds[canvas.id]);
                const isEditing = editingId === canvas.id;

                return (
                  <article
                    key={canvas.id}
                    className={`group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white transition hover:border-slate-300 hover:shadow-sm ${
                      isPending ? 'pointer-events-none opacity-60' : ''
                    }`}
                  >
                    <Link
                      href={`/canvas/${canvas.id}`}
                      aria-label={`打开画布 ${canvas.title}`}
                      className="block aspect-[16/9] overflow-hidden border-b border-slate-100 bg-slate-50"
                    >
                      {renderCanvasHero(canvas)}
                    </Link>

                    <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                      {isEditing ? (
                        <div className="space-y-2">
                          <Input
                            aria-label="编辑画布名称"
                            value={draftTitle}
                            onChange={(e) => setDraftTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleRename(canvas);
                              }
                              if (e.key === 'Escape') {
                                setEditingId(null);
                              }
                            }}
                            autoFocus
                            className="h-7 border-slate-300 bg-white text-xs text-slate-900"
                          />
                          <div className="flex gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => void handleRename(canvas)}
                              className="h-6 bg-indigo-600 px-2 text-[11px] text-white hover:bg-indigo-700"
                            >
                              保存
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setEditingId(null)}
                              className="h-6 border-slate-200 px-2 text-[11px] text-slate-600"
                            >
                              取消
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            href={`/canvas/${canvas.id}`}
                            className="min-w-0 flex-1"
                          >
                            <h3 className="truncate text-sm font-semibold text-slate-900 group-hover:text-indigo-700">
                              {canvas.title}
                            </h3>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                              <span className="inline-flex items-center gap-1">
                                <Clock3 className="size-3" aria-hidden="true" />
                                {formatRelativeDate(
                                  canvas.updatedAt || canvas.createdAt
                                )}
                              </span>
                              {canvas.flowProjectTitle ? (
                                <span className="inline-flex max-w-[130px] items-center gap-1 truncate rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                                  <FolderKanban className="size-2.5 shrink-0" aria-hidden="true" />
                                  <span className="truncate">
                                    {canvas.flowProjectTitle}
                                  </span>
                                </span>
                              ) : null}
                            </div>
                          </Link>

                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                aria-label={`更多操作 ${canvas.title}`}
                                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                              >
                                <MoreHorizontal className="size-4" aria-hidden="true" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                              align="end"
                              className="border-slate-200 bg-white text-slate-900"
                            >
                              <DropdownMenuItem
                                onClick={() => {
                                  setEditingId(canvas.id);
                                  setDraftTitle(canvas.title);
                                }}
                                className="text-xs"
                              >
                                <FilePenLine className="size-3.5" aria-hidden="true" />
                                重命名
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                variant="destructive"
                                onClick={() => void handleDelete(canvas)}
                                className="text-xs"
                              >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                                删除
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      )}

                      <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                        <span>
                          {canvas.preview.nodeCount} 节点
                          {canvas.preview.imageCount > 0
                            ? ` · ${canvas.preview.imageCount} 图`
                            : ''}
                          {canvas.preview.videoCount > 0
                            ? ` · ${canvas.preview.videoCount} 视频`
                            : ''}
                        </span>
                        <Link
                          href={`/canvas/${canvas.id}`}
                          className="inline-flex items-center gap-0.5 font-medium text-indigo-600 hover:text-indigo-700"
                        >
                          打开
                          <ArrowRight className="size-3" aria-hidden="true" />
                        </Link>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
