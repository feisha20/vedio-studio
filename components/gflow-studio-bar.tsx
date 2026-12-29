'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Coins,
  Copy,
  FolderKanban,
  LoaderCircle,
  Plus,
  RefreshCw,
  Settings,
  Terminal,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';

import { ProviderSettingsDialog } from '@/components/provider-settings-dialog';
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

interface GflowStudioBarProps {
  canvasId: string;
  initialFlowProjectId?: string | null;
  initialFlowProjectTitle?: string | null;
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

export function GflowStudioBar({
  canvasId,
  initialFlowProjectId = null,
  initialFlowProjectTitle = null,
}: GflowStudioBarProps) {
  const [status, setStatus] = useState<GflowStatusSnapshot | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [loadingCredits, setLoadingCredits] = useState(false);

  const [projects, setProjects] = useState<GflowProjectSummary[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [flowProjectId, setFlowProjectId] = useState<string>(
    initialFlowProjectId || ''
  );
  const [flowProjectTitle, setFlowProjectTitle] = useState<string>(
    initialFlowProjectTitle || ''
  );
  const [isProjectsOpen, setIsProjectsOpen] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);

  const [isCharsOpen, setIsCharsOpen] = useState(false);
  const [characters, setCharacters] = useState<GflowCharacter[]>([]);
  const [voices, setVoices] = useState<GflowVoicePreset[]>([]);
  const [loadingChars, setLoadingChars] = useState(false);
  const [creatingChar, setCreatingChar] = useState(false);
  const [charName, setCharName] = useState('');
  const [charPrompt, setCharPrompt] = useState('');
  const [charVoice, setCharVoice] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isMcpOpen, setIsMcpOpen] = useState(false);

  const fetchStatus = useCallback(async (includeCredits = false) => {
    try {
      if (includeCredits) {
        setLoadingCredits(true);
      } else {
        setLoadingStatus(true);
      }
      const res = await fetch(
        `/api/gflow/status?includeCredits=${includeCredits ? '1' : '0'}`
      );
      const json = await res.json();
      if (json.code === 0 && json.data?.status) {
        setStatus((prev) => {
          const next = json.data.status as GflowStatusSnapshot;
          if (!includeCredits && prev?.auth?.credits != null && next.auth.credits == null) {
            return { ...next, auth: { ...next.auth, credits: prev.auth.credits } };
          }
          return next;
        });
      }
    } catch {
      // keep silent in floating bar
    } finally {
      setLoadingStatus(false);
      setLoadingCredits(false);
    }
  }, []);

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
          if (flowProjectId) {
            const matched = list.find((item) => item.projectId === flowProjectId);
            if (matched && matched.title !== flowProjectTitle) {
              setFlowProjectTitle(matched.title);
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
    [flowProjectId, flowProjectTitle]
  );

  const fetchCharacters = useCallback(async (pid: string) => {
    if (!pid) return;
    try {
      setLoadingChars(true);
      const [charRes, voiceRes] = await Promise.all([
        fetch(`/api/gflow/characters?projectId=${encodeURIComponent(pid)}`),
        fetch('/api/gflow/characters?voices=1'),
      ]);
      const charJson = await charRes.json();
      if (charJson.code === 0 && Array.isArray(charJson.data?.characters)) {
        setCharacters(charJson.data.characters as GflowCharacter[]);
      } else {
        toast.error(charJson.message || '读取角色列表失败');
      }
      const voiceJson = await voiceRes.json();
      if (voiceJson.code === 0 && Array.isArray(voiceJson.data?.voices)) {
        setVoices(voiceJson.data.voices as GflowVoicePreset[]);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '读取角色失败');
    } finally {
      setLoadingChars(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus(false);
    void fetchProjects();
  }, [fetchProjects, fetchStatus]);

  const bindProject = async (projectId: string | null, title: string | null) => {
    try {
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
      setFlowProjectId(projectId || '');
      setFlowProjectTitle(nextTitle || '');
      toast.success(
        !projectId
          ? '已解除项目绑定'
          : switched
            ? `已在常驻 Chrome 中切换并绑定：${nextTitle || projectId}`
            : `已绑定 Flow 项目：${nextTitle || projectId}`
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '绑定失败');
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
      setFlowProjectId(created.projectId);
      setFlowProjectTitle(created.title);
      setNewProjectTitle('');
      toast.success(`已创建并绑定：${created.title}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建失败');
    } finally {
      setCreatingProject(false);
    }
  };

  const handleCreateCharacter = async () => {
    if (!flowProjectId) {
      toast.error('请先绑定一个 Google Flow 项目');
      return;
    }
    if (!charName.trim() || !charPrompt.trim()) {
      toast.error('请填写角色名称和外观描述');
      return;
    }
    try {
      setCreatingChar(true);
      const res = await fetch('/api/gflow/characters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: flowProjectId,
          name: charName.trim(),
          facePrompt: charPrompt.trim(),
          voice: charVoice || undefined,
        }),
      });
      const json = await res.json();
      if (json.code !== 0 || !json.data?.character) {
        throw new Error(json.message || '创建角色失败');
      }
      const created = json.data.character as GflowCharacter;
      setCharacters((prev) => [created, ...prev]);
      setCharName('');
      setCharPrompt('');
      toast.success(`角色 @${created.displayName} 已创建`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建角色失败');
    } finally {
      setCreatingChar(false);
    }
  };

  const copyText = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      toast.success('已复制到剪贴板');
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1500);
    } catch {
      toast.error('复制失败');
    }
  };

  const dotColor =
    status?.activeTransport === 'mcp' && status?.auth.authenticated
      ? 'bg-emerald-400'
      : status?.activeTransport === 'cli' && status?.auth.authenticated
        ? 'bg-sky-400'
        : 'bg-amber-400';

  const transportLabel =
    status?.activeTransport === 'mcp'
      ? 'gflow MCP'
      : status?.activeTransport === 'cli'
        ? 'gflow CLI'
        : 'gflow 离线';

  return (
    <>
      <div className="fixed left-28 top-4 z-[120] flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void fetchStatus(true)}
          title="点击刷新 gflow 状态与 Google Flow 积分余额"
          className="inline-flex h-9 items-center gap-2 rounded-md border border-white/10 bg-black/80 px-3 text-xs text-white/90 backdrop-blur transition hover:bg-black"
        >
          <span className={`size-2 rounded-full ${dotColor}`} />
          <span className="font-medium">{transportLabel}</span>
          {status?.auth.email ? (
            <span className="hidden max-w-[140px] truncate text-white/55 md:inline">
              {status.auth.email}
            </span>
          ) : null}
          {status?.auth.credits != null ? (
            <span className="inline-flex items-center gap-1 rounded bg-white/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-200">
              <Coins className="size-3" />
              {status.auth.credits}
            </span>
          ) : null}
          {loadingStatus || loadingCredits ? (
            <LoaderCircle className="size-3 animate-spin text-white/60" />
          ) : (
            <RefreshCw className="size-3 text-white/50" />
          )}
        </button>

        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setIsProjectsOpen(true);
            void fetchProjects();
          }}
          className="h-9 border-white/10 bg-black/80 text-xs text-white backdrop-blur hover:bg-black"
        >
          <FolderKanban className="size-3.5" />
          <span className="max-w-[130px] truncate">
            {flowProjectTitle || (flowProjectId ? flowProjectId.slice(0, 8) : '绑定 Flow 项目')}
          </span>
        </Button>

        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setIsCharsOpen(true);
            if (flowProjectId) {
              void fetchCharacters(flowProjectId);
            }
          }}
          className="h-9 border-white/10 bg-black/80 text-xs text-white backdrop-blur hover:bg-black"
        >
          <Users className="size-3.5" />
          @角色库
        </Button>

        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setIsMcpOpen(true)}
          className="h-9 border-white/10 bg-black/80 text-xs text-white backdrop-blur hover:bg-black"
        >
          <Terminal className="size-3.5" />
          MCP
        </Button>

        <Button
          type="button"
          size="icon"
          variant="outline"
          onClick={() => setIsSettingsOpen(true)}
          title="gflow 与模型设置"
          className="size-9 border-white/10 bg-black/80 text-white backdrop-blur hover:bg-black"
        >
          <Settings className="size-3.5" />
        </Button>
      </div>

      {/* Flow Project Selector Dialog */}
      <Dialog open={isProjectsOpen} onOpenChange={setIsProjectsOpen}>
        <DialogContent className="max-w-lg border-white/10 bg-[#0f1115] text-white">
          <DialogHeader>
            <DialogTitle>绑定 Google Flow 项目</DialogTitle>
            <DialogDescription className="text-white/55">
              同一画布内的图片、视频与 @角色 将共享同一个 Flow 项目上下文。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="flex gap-2">
              <Input
                value={newProjectTitle}
                onChange={(e) => setNewProjectTitle(e.target.value)}
                placeholder="新建 Flow 项目名称（例如：品牌宣传片）"
                className="border-white/10 bg-black/40 text-white"
              />
              <Button
                type="button"
                onClick={() => void handleCreateProject()}
                disabled={creatingProject}
                className="shrink-0 bg-white text-black hover:bg-zinc-200"
              >
                {creatingProject ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Plus className="size-4" />
                )}
                新建
              </Button>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-xs text-white/60">
                已有 Flow 项目（{projects.length}）
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={loadingProjects}
                onClick={() => void fetchProjects({ refresh: true, notify: true })}
                className="h-7 px-2 text-xs text-white/60 hover:text-white"
              >
                <RefreshCw
                  className={`size-3 ${loadingProjects ? 'animate-spin' : ''}`}
                />
                {loadingProjects ? '同步中…' : '刷新'}
              </Button>
            </div>

            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {loadingProjects && projects.length === 0 ? (
                <p className="py-6 text-center text-xs text-white/45">
                  正在载入 Flow 项目列表…
                </p>
              ) : projects.length === 0 ? (
                <p className="py-6 text-center text-xs text-white/45">
                  暂未读取到 Flow 项目（可在上方直接新建）
                </p>
              ) : (
                projects.map((p) => {
                  const active = p.projectId === flowProjectId;
                  return (
                    <button
                      key={p.projectId}
                      type="button"
                      onClick={() => {
                        void bindProject(p.projectId, p.title);
                        setIsProjectsOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg border px-3 py-2.5 text-left transition ${
                        active
                          ? 'border-emerald-400/60 bg-emerald-500/10'
                          : 'border-white/10 bg-black/30 hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-white">
                          {p.title}
                        </div>
                        <div className="text-[11px] text-white/45">
                          {p.imageCount} 图 · {p.videoCount} 视频 · {p.projectId.slice(0, 8)}
                        </div>
                      </div>
                      {active ? (
                        <Check className="size-4 shrink-0 text-emerald-400" />
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>

            {flowProjectId ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void bindProject(null, null)}
                className="border-white/10 bg-transparent text-white/70 hover:bg-white/10"
              >
                解除当前项目绑定
              </Button>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      {/* Characters Drawer Dialog */}
      <Dialog open={isCharsOpen} onOpenChange={setIsCharsOpen}>
        <DialogContent className="max-h-[85dvh] max-w-xl overflow-y-auto border-white/10 bg-[#0f1115] text-white">
          <DialogHeader>
            <DialogTitle>@角色库（Flow Character 实体）</DialogTitle>
            <DialogDescription className="text-white/55">
              点击复制 @角色名 后粘贴进图片或视频提示词，即可保持人物外观与声音一致。
            </DialogDescription>
          </DialogHeader>

          {!flowProjectId ? (
            <div className="rounded-lg border border-amber-400/25 bg-amber-400/10 p-4 text-sm text-amber-100">
              请先点击顶部「绑定 Flow 项目」选择或创建一个项目后再管理角色。
            </div>
          ) : (
            <div className="space-y-5">
              <div className="space-y-3 rounded-lg border border-white/10 bg-black/30 p-4">
                <div className="text-xs font-medium text-white/70">新建角色（生图免费，使用账号图片配额）</div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label className="text-xs text-white/60">角色名称</Label>
                    <Input
                      value={charName}
                      onChange={(e) => setCharName(e.target.value)}
                      placeholder="例如：LinMei"
                      className="border-white/10 bg-black/50 text-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs text-white/60">预设声线（可选）</Label>
                    <Select value={charVoice} onValueChange={setCharVoice}>
                      <SelectTrigger className="border-white/10 bg-black/50 text-white">
                        <SelectValue placeholder="不指定" />
                      </SelectTrigger>
                      <SelectContent className="max-h-56 border-white/10 bg-[#0f1115] text-white">
                        {voices.map((v) => (
                          <SelectItem key={v.name} value={v.name}>
                            {v.name} · {v.description}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-white/60">外观描述 (Face Prompt)</Label>
                  <Textarea
                    value={charPrompt}
                    onChange={(e) => setCharPrompt(e.target.value)}
                    placeholder="Young East Asian female architect, short bob haircut, minimalist dark blazer, natural studio lighting"
                    className="min-h-20 border-white/10 bg-black/50 text-white"
                  />
                </div>
                <Button
                  type="button"
                  onClick={() => void handleCreateCharacter()}
                  disabled={creatingChar}
                  className="bg-white text-black hover:bg-zinc-200"
                >
                  {creatingChar ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <Plus className="size-4" />
                  )}
                  创建角色
                </Button>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-white/60">
                    当前项目角色（{characters.length}）
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void fetchCharacters(flowProjectId)}
                    className="h-7 px-2 text-xs text-white/60 hover:text-white"
                  >
                    <RefreshCw className={`size-3 ${loadingChars ? 'animate-spin' : ''}`} />
                    刷新
                  </Button>
                </div>

                {loadingChars ? (
                  <div className="py-6 text-center text-xs text-white/45">
                    正在读取 Flow 角色列表…
                  </div>
                ) : characters.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-white/10 py-6 text-center text-xs text-white/45">
                    该项目下还没有角色
                  </div>
                ) : (
                  <div className="grid gap-2">
                    {characters.map((ch) => (
                      <div
                        key={ch.entityId || ch.displayName}
                        className="flex items-center justify-between rounded-lg border border-white/10 bg-black/40 px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-white">
                            @{ch.displayName}
                          </div>
                          <div className="text-[11px] text-white/45">
                            {ch.voice ? `声线: ${ch.voice}` : '默认声线'}
                            {ch.entityId ? ` · ID: ${ch.entityId.slice(0, 8)}` : ''}
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            void copyText(`@${ch.displayName}`, ch.entityId || ch.displayName)
                          }
                          className="h-7 border-white/10 bg-transparent text-xs text-white hover:bg-white/10"
                        >
                          {copiedId === (ch.entityId || ch.displayName) ? (
                            <Check className="size-3" />
                          ) : (
                            <Copy className="size-3" />
                          )}
                          复制
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* MCP Integration Dialog */}
      <Dialog open={isMcpOpen} onOpenChange={setIsMcpOpen}>
        <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto border-white/10 bg-[#0f1115] text-white">
          <DialogHeader>
            <DialogTitle>MCP 接入与 gflow 守护进程</DialogTitle>
            <DialogDescription className="text-white/55">
              你可以让 Antigravity、Claude Code、Cursor 或 Codex 直接操作本画布创建分镜并调用 Google Flow 出片。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-xs">
            <div className="space-y-2 rounded-lg border border-white/10 bg-black/35 p-3">
              <div className="flex items-center justify-between">
                <span className="font-medium text-white">1. 启动 gflow HTTP MCP 守护进程（推荐）</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-white/70 hover:text-white"
                  onClick={() => void copyText('npm run gflow:serve', 'cmd-serve')}
                >
                  {copiedId === 'cmd-serve' ? <Check className="size-3" /> : <Copy className="size-3" />}
                  复制
                </Button>
              </div>
              <pre className="overflow-x-auto rounded bg-black/60 p-2.5 text-emerald-300">
                npm run gflow:serve
              </pre>
            </div>

            <div className="space-y-2 rounded-lg border border-white/10 bg-black/35 p-3">
              <div className="flex items-center justify-between">
                <span className="font-medium text-white">2. Studio MCP Server（stdio 模式）</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-white/70 hover:text-white"
                  onClick={() => void copyText(STUDIO_STDIO_MCP_SNIPPET, 'mcp-stdio')}
                >
                  {copiedId === 'mcp-stdio' ? <Check className="size-3" /> : <Copy className="size-3" />}
                  复制
                </Button>
              </div>
              <pre className="overflow-x-auto rounded bg-black/60 p-2.5 text-white/80">
                {STUDIO_STDIO_MCP_SNIPPET}
              </pre>
            </div>

            <div className="space-y-2 rounded-lg border border-white/10 bg-black/35 p-3">
              <div className="flex items-center justify-between">
                <span className="font-medium text-white">3. Studio MCP Server（Streamable HTTP 模式）</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-white/70 hover:text-white"
                  onClick={() => void copyText(STUDIO_HTTP_MCP_SNIPPET, 'mcp-http')}
                >
                  {copiedId === 'mcp-http' ? <Check className="size-3" /> : <Copy className="size-3" />}
                  复制
                </Button>
              </div>
              <pre className="overflow-x-auto rounded bg-black/60 p-2.5 text-white/80">
                {STUDIO_HTTP_MCP_SNIPPET}
              </pre>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ProviderSettingsDialog
        open={isSettingsOpen}
        onOpenChange={setIsSettingsOpen}
        onSaved={() => void fetchStatus(false)}
      />
    </>
  );
}
