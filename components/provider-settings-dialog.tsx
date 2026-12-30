'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  KeyRound,
  LoaderCircle,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';

import type { AgyModelInfo, AgyStatusSnapshot } from '@/lib/agy/types';
import type { CodexModelInfo, CodexStatusSnapshot } from '@/lib/codex/types';
import type { GflowStatusSnapshot } from '@/lib/gflow/types';
import {
  DEFAULT_PROVIDER_SETTINGS,
  normalizeProviderSettings,
  providerSettingsToErrorMap,
} from '@/lib/provider-settings';
import type { ProviderSettings } from '@/lib/types';
import { Button } from '@/shared/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/shared/components/ui/tabs';

export const PROVIDER_SETTINGS_LOCAL_STORAGE_KEY =
  'open-canvas/provider-settings/v1';
export const ONBOARDING_LOCAL_STORAGE_KEY = 'open-canvas/onboarding/v1';

export function readProviderSettingsFromLocalStorage() {
  if (typeof window === 'undefined') {
    return DEFAULT_PROVIDER_SETTINGS;
  }

  try {
    const raw = window.localStorage.getItem(PROVIDER_SETTINGS_LOCAL_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_PROVIDER_SETTINGS;
    }

    return normalizeProviderSettings(
      JSON.parse(raw) as Partial<ProviderSettings>
    );
  } catch {
    return DEFAULT_PROVIDER_SETTINGS;
  }
}

async function saveProviderSettings(settings: ProviderSettings) {
  const response = await fetch('/api/provider-settings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(settings),
  });

  const json = await response.json();
  if (!response.ok || !json.ok) {
    throw new Error(json.error || '保存设置失败');
  }

  window.localStorage.setItem(
    PROVIDER_SETTINGS_LOCAL_STORAGE_KEY,
    JSON.stringify(settings)
  );
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="text-xs text-red-600">{message}</p>;
}

function GflowSettingsFields({
  settings,
  fieldErrors,
  onChange,
  onOpenComfyTab,
}: {
  settings: ProviderSettings;
  fieldErrors: Partial<Record<keyof ProviderSettings, string>>;
  onChange: <K extends keyof ProviderSettings>(
    key: K,
    value: ProviderSettings[K]
  ) => void;
  onOpenComfyTab?: () => void;
}) {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<GflowStatusSnapshot | null>(null);

  const handleTest = async () => {
    try {
      setTesting(true);
      await saveProviderSettings(settings);
      const res = await fetch('/api/gflow/status?includeCredits=1', {
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.code === 0 && json.data?.status) {
        const snap = json.data.status as GflowStatusSnapshot;
        setTestResult(snap);
        if (snap.ok) {
          const label =
            snap.activeTransport === 'flow-mcp'
              ? 'Flow MCP (常驻 Chrome)'
              : snap.activeTransport.toUpperCase();
          toast.success(`连接成功 (${label})：${snap.auth.email || ''}`);
        } else {
          toast.error(snap.error || snap.auth.error || '未能验证 Google Flow 登录态');
        }
      } else {
        throw new Error(json.message || '检测失败');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '检测失败');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {/* Visible above the fold: Runtime Mode selector */}
      <div className="space-y-1.5 rounded-lg border border-cyan-200/80 bg-cyan-50/50 p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="set-runtime-mode-top" className="text-[11px] font-semibold text-slate-800">
            运行模式（全局）
          </Label>
          {settings.runtimeMode !== 'flow' && onOpenComfyTab ? (
            <button
              type="button"
              onClick={onOpenComfyTab}
              className="text-[10px] font-medium text-cyan-700 hover:underline"
            >
              去配置 ComfyUI 隧道与工作流 →
            </button>
          ) : null}
        </div>
        <Select
          value={settings.runtimeMode}
          onValueChange={(value) => {
            const next = value as ProviderSettings['runtimeMode'];
            onChange('runtimeMode', next);
            onChange('videoEngine', next === 'flow' ? 'gflow' : 'comfyui');
          }}
        >
          <SelectTrigger
            id="set-runtime-mode-top"
            size="sm"
            className="h-7 w-full border-slate-200 bg-white text-xs text-slate-900"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="border-slate-200 bg-white text-slate-900">
            <SelectItem value="flow" className="text-xs">
              Google Flow 全流程（Flow 生图 + Omni / Veo）
            </SelectItem>
            <SelectItem value="hybrid-comfyui" className="text-xs">
              混跑模式：Flow 生图 + ComfyUI 隧道视频（MiniMax H3）
            </SelectItem>
            <SelectItem value="local-cli" className="text-xs">
              自由创作混跑：Codex / Antigravity CLI（AI 导演）+ Flow MCP 生图 + MiniMax H3
            </SelectItem>
          </SelectContent>
        </Select>
        {settings.runtimeMode === 'local-cli' ? (
          settings.localImageProvider === 'flow' ? (
            <p className="text-[10px] leading-4 text-emerald-800">
              当前为混跑创作模式：<strong>AI 导演走 Codex / Antigravity CLI，生图与角色走 Google Flow MCP（稳定推荐）</strong>，配音与拼接走本地，视频走 ComfyUI MiniMax H3，产物自动按画布分目录保存在 <code>output/</code>。
            </p>
          ) : (
            <p className="text-[10px] leading-4 text-emerald-800">
              当前为纯本地模式：<strong>不依赖 Google Flow</strong>。AI 导演、生图与角色定妆全走 Codex / Antigravity CLI，配音走本地 Edge TTS，视频走 ComfyUI MiniMax H3，产物按画布名称分目录保存在 <code>output/</code>。
            </p>
          )
        ) : null}
      </div>

      {settings.runtimeMode === 'local-cli' ? (
        <LocalCliModeSettingsCard
          settings={settings}
          fieldErrors={fieldErrors}
          onChange={onChange}
        />
      ) : null}

      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="set-transport" className="text-[11px] font-medium text-slate-600">
            执行通道
          </Label>
          <Select
            value={settings.gflowTransport}
            onValueChange={(value) =>
              onChange(
                'gflowTransport',
                value as ProviderSettings['gflowTransport']
              )
            }
          >
            <SelectTrigger
              id="set-transport"
              size="sm"
              className="h-7 w-full border-slate-200 bg-white text-xs text-slate-900"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-slate-200 bg-white text-slate-900">
              <SelectItem value="auto" className="text-xs">
                自动 (gflow MCP 优先)
              </SelectItem>
              <SelectItem value="flow-mcp" className="text-xs">
                Flow MCP（常驻 Chrome · 无闪屏）
              </SelectItem>
              <SelectItem value="mcp" className="text-xs">
                仅 gflow MCP (HTTP)
              </SelectItem>
              <SelectItem value="cli" className="text-xs">
                仅 gflow CLI 子进程
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {settings.gflowTransport === 'flow-mcp' ? (
          <div className="grid gap-1">
            <Label htmlFor="gflowMaxCredits" className="text-[11px] font-medium text-slate-600">
              单次视频积分上限（0 = 仅询价）
            </Label>
            <Input
              id="gflowMaxCredits"
              type="number"
              min={0}
              max={500}
              value={settings.gflowMaxCredits}
              onChange={(e) =>
                onChange('gflowMaxCredits', Math.max(0, Number(e.target.value || 0)))
              }
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
          </div>
        ) : (
          <div className="grid gap-1">
            <Label htmlFor="set-browser" className="text-[11px] font-medium text-slate-600">
              浏览器模式
            </Label>
            <Select
              value={settings.gflowBrowserVisibility}
              onValueChange={(value) =>
                onChange(
                  'gflowBrowserVisibility',
                  value as ProviderSettings['gflowBrowserVisibility']
                )
              }
            >
              <SelectTrigger
                id="set-browser"
                size="sm"
                className="h-7 w-full border-slate-200 bg-white text-xs text-slate-900"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="border-slate-200 bg-white text-slate-900">
                <SelectItem value="auto" className="text-xs">自动（推荐）</SelectItem>
                <SelectItem value="headless" className="text-xs">无头模式（后台静默）</SelectItem>
                <SelectItem value="headed" className="text-xs">可见窗口模式</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}

        {settings.gflowTransport === 'flow-mcp' || settings.gflowTransport === 'auto' ? (
          <div className="grid gap-2 rounded-lg border border-indigo-200/70 bg-indigo-50/50 p-2.5 sm:col-span-2 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label htmlFor="flowMcpPauseMinSec" className="text-[11px] font-medium text-slate-700">
                Flow MCP 任务最小间隔（秒）
              </Label>
              <Input
                id="flowMcpPauseMinSec"
                type="number"
                min={0}
                max={180}
                value={settings.flowMcpPauseMinSec}
                onChange={(e) => {
                  const nextMin = Math.max(0, Math.min(180, Number(e.target.value || 0)));
                  onChange('flowMcpPauseMinSec', nextMin);
                  if (settings.flowMcpPauseMaxSec < nextMin) {
                    onChange('flowMcpPauseMaxSec', nextMin);
                  }
                }}
                className="h-7 border-slate-200 bg-white text-xs text-slate-900"
              />
            </div>

            <div className="grid gap-1">
              <Label htmlFor="flowMcpPauseMaxSec" className="text-[11px] font-medium text-slate-700">
                Flow MCP 任务最大间隔（秒）
              </Label>
              <Input
                id="flowMcpPauseMaxSec"
                type="number"
                min={0}
                max={180}
                value={settings.flowMcpPauseMaxSec}
                onChange={(e) => {
                  const nextMax = Math.max(0, Math.min(180, Number(e.target.value || 0)));
                  onChange('flowMcpPauseMaxSec', Math.max(settings.flowMcpPauseMinSec, nextMax));
                }}
                className="h-7 border-slate-200 bg-white text-xs text-slate-900"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-slate-700 sm:col-span-2">
              <input
                type="checkbox"
                checked={settings.flowMcpBatchImages}
                onChange={(e) => onChange('flowMcpBatchImages', e.target.checked)}
                className="size-3.5 rounded border-slate-300 accent-indigo-600"
              />
              <span>顺跑关键帧合并批量出图（Flow Agent 模式；默认关闭走单张直出，场景一致性更稳）</span>
            </label>

            <p className="text-[10px] leading-4 text-indigo-900/80 sm:col-span-2">
              Flow MCP 默认随机冷却 25–70 秒，调至 5–15 秒可兼顾提速与防风控。保存后会自动同步至运行中的 Flow MCP（若旧进程尚未加载新版本，重载一次 <code className="rounded bg-white px-1">flow</code> MCP 即可生效）。
            </p>
          </div>
        ) : null}

        {settings.gflowTransport === 'flow-mcp' ? (
          <>
            <div className="grid gap-1 sm:col-span-2">
              <Label htmlFor="flowMcpUrl" className="text-[11px] font-medium text-slate-600">
                Flow MCP 本地服务地址（留空自动探测 8788 / 8787）
              </Label>
              <Input
                id="flowMcpUrl"
                value={settings.flowMcpUrl}
                onChange={(e) => onChange('flowMcpUrl', e.target.value)}
                placeholder="留空自动探测（如 http://127.0.0.1:8788）"
                className="h-7 border-slate-200 bg-white text-xs text-slate-900"
              />
              <FieldError message={fieldErrors.flowMcpUrl} />
            </div>
            <div className="rounded-lg border border-indigo-200/70 bg-indigo-50/70 px-2.5 py-2 text-[11px] leading-4 text-indigo-900 sm:col-span-2">
              复用常驻打开的 Flow 专用 Chrome 窗口（CDP 9333），全程不会反复弹出新窗口。使用前请保持该窗口打开一个项目（或在顶部栏「绑定项目 → 新建」自动创建）。配音与成片拼接仍走本地零积分 Edge TTS / FFmpeg。
            </div>
          </>
        ) : (
          <>
            <div className="grid gap-1 sm:col-span-2">
              <Label htmlFor="gflowMcpUrl" className="text-[11px] font-medium text-slate-600">
                gflow MCP 服务地址
              </Label>
              <Input
                id="gflowMcpUrl"
                value={settings.gflowMcpUrl}
                onChange={(e) => onChange('gflowMcpUrl', e.target.value)}
                placeholder="http://127.0.0.1:8000/mcp"
                className="h-7 border-slate-200 bg-white text-xs text-slate-900"
              />
              <FieldError message={fieldErrors.gflowMcpUrl} />
            </div>

            <div className="grid gap-1">
              <Label htmlFor="gflowMaxCredits" className="text-[11px] font-medium text-slate-600">
                单次视频积分上限（0 = 仅询价）
              </Label>
              <Input
                id="gflowMaxCredits"
                type="number"
                min={0}
                max={500}
                value={settings.gflowMaxCredits}
                onChange={(e) =>
                  onChange('gflowMaxCredits', Math.max(0, Number(e.target.value || 0)))
                }
                className="h-7 border-slate-200 bg-white text-xs text-slate-900"
              />
            </div>

            <div className="grid gap-1">
              <Label htmlFor="gflowProfile" className="text-[11px] font-medium text-slate-600">
                账号配置名（留空用默认）
              </Label>
              <Input
                id="gflowProfile"
                value={settings.gflowProfile}
                onChange={(e) => onChange('gflowProfile', e.target.value)}
                placeholder="miska-feisha20"
                className="h-7 border-slate-200 bg-white text-xs text-slate-900"
              />
            </div>

            <div className="grid gap-1">
              <Label htmlFor="gflowDaemonToken" className="text-[11px] font-medium text-slate-600">
                守护进程令牌（可选）
              </Label>
              <Input
                id="gflowDaemonToken"
                type="password"
                value={settings.gflowDaemonToken}
                onChange={(e) => onChange('gflowDaemonToken', e.target.value)}
                placeholder="留空不校验"
                className="h-7 border-slate-200 bg-white text-xs text-slate-900"
              />
            </div>

            <div className="grid gap-1">
              <Label htmlFor="gflowCliPath" className="text-[11px] font-medium text-slate-600">
                gflow 可执行路径（留空自动查找）
              </Label>
              <Input
                id="gflowCliPath"
                value={settings.gflowCliPath}
                onChange={(e) => onChange('gflowCliPath', e.target.value)}
                placeholder="/Users/linjt/.local/bin/gflow"
                className="h-7 border-slate-200 bg-white text-xs text-slate-900"
              />
            </div>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-2">
        <div className="text-[11px] text-slate-600">
          {testResult ? (
            <div className="flex items-center gap-1.5">
              <CheckCircle2
                className={`size-3.5 shrink-0 ${
                  testResult.ok ? 'text-emerald-600' : 'text-amber-600'
                }`}
                aria-hidden="true"
              />
              <span>
                通道:{' '}
                <strong>
                  {testResult.activeTransport === 'flow-mcp'
                    ? 'Flow MCP (常驻 Chrome)'
                    : testResult.activeTransport.toUpperCase()}
                </strong>
                {testResult.cliVersion ? ` · ${testResult.cliVersion}` : ''}
                {testResult.auth.email ? ` · ${testResult.auth.email}` : ''}
                {testResult.auth.credits != null
                  ? ` · 积分: ${testResult.auth.credits}`
                  : ''}
                {testResult.activeTransport === 'flow-mcp' &&
                testResult.flowMcpInProject === false
                  ? ' · 未打开项目'
                  : ''}
              </span>
            </div>
          ) : (
            <span>保存并检测当前本机 gflow CLI / MCP 登录态与积分余额</span>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void handleTest()}
          disabled={testing}
          className="h-7 gap-1 border-slate-200 bg-white px-2.5 text-xs text-slate-800 hover:bg-slate-100"
        >
          {testing ? (
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
          ) : (
            <Zap className="size-3 text-indigo-600" aria-hidden="true" />
          )}
          测试连接
        </Button>
      </div>
    </div>
  );
}

function LocalCliModeSettingsCard({
  settings,
  fieldErrors,
  onChange,
}: {
  settings: ProviderSettings;
  fieldErrors: Partial<Record<keyof ProviderSettings, string>>;
  onChange: <K extends keyof ProviderSettings>(
    key: K,
    value: ProviderSettings[K]
  ) => void;
}) {
  const [codexModels, setCodexModels] = useState<CodexModelInfo[]>([]);
  const [codexStatus, setCodexStatus] = useState<CodexStatusSnapshot | null>(null);
  const [testingCodex, setTestingCodex] = useState(false);

  useEffect(() => {
    void fetch('/api/codex/models', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (j.code === 0 && Array.isArray(j.data?.models)) {
          setCodexModels(j.data.models as CodexModelInfo[]);
        }
      })
      .catch(() => undefined);
  }, []);

  const handleTestCodex = async () => {
    try {
      setTestingCodex(true);
      await saveProviderSettings(settings);
      const res = await fetch('/api/codex/status', { cache: 'no-store' });
      const json = await res.json();
      if (json.code === 0 && json.data?.status) {
        const snap = json.data.status as CodexStatusSnapshot;
        setCodexStatus(snap);
        if (snap.ok) {
          toast.success(`Codex CLI 就绪：${snap.version || ''} · ${snap.modelsCount} 个模型`);
        } else {
          toast.error(snap.error || 'Codex CLI 不可用');
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '检测 Codex 失败');
    } finally {
      setTestingCodex(false);
    }
  };

  return (
    <div className="space-y-2.5 rounded-lg border border-emerald-200 bg-emerald-50/50 p-2.5">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="set-local-cli-provider" className="text-[11px] font-medium text-slate-700">
            默认 AI 导演 / 文本引擎
          </Label>
          <Select
            value={settings.localCliProvider}
            onValueChange={(value) =>
              onChange('localCliProvider', value as ProviderSettings['localCliProvider'])
            }
          >
            <SelectTrigger id="set-local-cli-provider" size="sm" className="h-7 border-slate-200 bg-white text-xs text-slate-900">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-slate-200 bg-white text-slate-900">
              <SelectItem value="codex" className="text-xs">Codex CLI</SelectItem>
              <SelectItem value="agy" className="text-xs">Antigravity CLI</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="grid gap-1">
          <Label htmlFor="set-local-img-provider" className="text-[11px] font-medium text-slate-700">
            生图与角色引擎
          </Label>
          <Select
            value={settings.localImageProvider}
            onValueChange={(value) =>
              onChange('localImageProvider', value as ProviderSettings['localImageProvider'])
            }
          >
            <SelectTrigger id="set-local-img-provider" size="sm" className="h-7 border-slate-200 bg-white text-xs text-slate-900">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-slate-200 bg-white text-slate-900">
              <SelectItem value="flow" className="text-xs">Google Flow MCP 生图（推荐 · 稳定 · 支持角色库）</SelectItem>
              <SelectItem value="codex" className="text-xs">Codex 原生生图（image_gen · 免 Flow）</SelectItem>
              <SelectItem value="agy" className="text-xs">Antigravity 原生生图（Nano Banana · 免 Flow）</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="grid gap-1">
          <Label htmlFor="set-codex-model" className="text-[11px] font-medium text-slate-700">
            Codex 默认模型
          </Label>
          {codexModels.length > 0 ? (
            <Select
              value={
                codexModels.some((m) => m.id === settings.codexDefaultModel)
                  ? settings.codexDefaultModel
                  : codexModels[0].id
              }
              onValueChange={(v) => onChange('codexDefaultModel', v)}
            >
              <SelectTrigger id="set-codex-model" size="sm" className="h-7 border-slate-200 bg-white text-xs text-slate-900">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-60 border-slate-200 bg-white text-slate-900">
                {codexModels.map((m) => (
                  <SelectItem key={m.id} value={m.id} className="text-xs">
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              id="set-codex-model"
              value={settings.codexDefaultModel}
              onChange={(e) => onChange('codexDefaultModel', e.target.value)}
              placeholder="gpt-6.2-sol"
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
          )}
        </div>

        <div className="grid gap-1">
          <Label htmlFor="set-codex-timeout" className="text-[11px] font-medium text-slate-700">
            Codex 单次超时（秒）
          </Label>
          <Input
            id="set-codex-timeout"
            type="number"
            min={30}
            max={900}
            value={settings.codexTimeoutSec}
            onChange={(e) =>
              onChange('codexTimeoutSec', Math.max(30, Math.min(900, Number(e.target.value || 300))))
            }
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
        </div>

        <div className="grid gap-1 sm:col-span-2">
          <Label htmlFor="outputDirRoot" className="text-[11px] font-medium text-slate-700">
            产物输出根目录（每个画布自动按名称创建独立子文件夹）
          </Label>
          <Input
            id="outputDirRoot"
            value={settings.outputDirRoot}
            onChange={(e) => onChange('outputDirRoot', e.target.value)}
            placeholder="/Users/linjt/Documents/projects/vedio-studio/output"
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
          <FieldError message={fieldErrors.outputDirRoot} />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-200/70 bg-white px-2 py-1.5 text-[11px] text-slate-600">
        <span>
          {codexStatus
            ? codexStatus.ok
              ? `Codex ${codexStatus.version || ''} · 就绪（${codexStatus.modelsCount} 模型）`
              : codexStatus.error || 'Codex 不可用'
            : '检测本机 Codex CLI 登录态与模型缓存'}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={testingCodex}
          onClick={() => void handleTestCodex()}
          className="h-6 gap-1 border-slate-200 bg-white px-2 text-[11px] text-slate-800 hover:bg-slate-50"
        >
          {testingCodex ? <LoaderCircle className="size-3 animate-spin" aria-hidden="true" /> : <Zap className="size-3 text-emerald-600" aria-hidden="true" />}
          测试 Codex
        </Button>
      </div>
    </div>
  );
}

interface ComfyWorkflowOverviewLite {
  i2v: {
    exists: boolean;
    sizeBytes: number;
    summary: {
      nodeCount: number;
      promptNodeIds: string[];
      negativePromptNodeIds: string[];
      loadImageNodeIds: string[];
      resolutionNodeIds: string[];
      saveVideoNodeIds: string[];
      hasPlaceholders: boolean;
    } | null;
  };
  t2v: {
    exists: boolean;
    sizeBytes: number;
    summary: {
      nodeCount: number;
      promptNodeIds: string[];
      negativePromptNodeIds: string[];
      loadImageNodeIds: string[];
      resolutionNodeIds: string[];
      saveVideoNodeIds: string[];
      hasPlaceholders: boolean;
    } | null;
  };
}

function ComfyUiVideoSettingsBlock({
  settings,
  fieldErrors,
  onChange,
}: {
  settings: ProviderSettings;
  fieldErrors: Partial<Record<keyof ProviderSettings, string>>;
  onChange: <K extends keyof ProviderSettings>(
    key: K,
    value: ProviderSettings[K]
  ) => void;
}) {
  const [testing, setTesting] = useState(false);
  const [connInfo, setConnInfo] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [overview, setOverview] = useState<ComfyWorkflowOverviewLite | null>(null);
  const [uploadingKind, setUploadingKind] = useState<'i2v' | 't2v' | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const i2vInputRef = useRef<HTMLInputElement | null>(null);
  const t2vInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void fetch('/api/comfyui/workflow', { cache: 'no-store' })
      .then((r) => r.json())
      .then((json) => {
        if (json.code === 0 && json.data) {
          setOverview(json.data as ComfyWorkflowOverviewLite);
        }
      })
      .catch(() => undefined);
  }, []);

  const handleTestComfy = async () => {
    try {
      setTesting(true);
      setConnInfo(null);
      const res = await fetch('/api/comfyui/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: settings.comfyuiBaseUrl,
          authToken: settings.comfyuiAuthToken,
        }),
      });
      const json = await res.json();
      if (!res.ok || json.code !== 0) {
        setConnInfo({ ok: false, message: json.message || '连接失败' });
        toast.error(json.message || 'ComfyUI 连接失败');
        return;
      }
      const d = json.data as {
        comfyuiVersion?: string | null;
        devices?: Array<{ name: string; vramTotalGb: number | null; vramFreeGb: number | null }>;
        queueRunning?: number;
        queuePending?: number;
      };
      const gpu = d.devices?.[0];
      const gpuLabel = gpu
        ? `${gpu.name}${gpu.vramFreeGb != null && gpu.vramTotalGb != null ? `（空闲 ${gpu.vramFreeGb}/${gpu.vramTotalGb} GB）` : ''}`
        : '已连接';
      const msg = `${d.comfyuiVersion ? `v${d.comfyuiVersion} · ` : ''}${gpuLabel} · 运行 ${d.queueRunning ?? 0} / 排队 ${d.queuePending ?? 0}`;
      setConnInfo({ ok: true, message: msg });
      toast.success('ComfyUI 隧道连通成功');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接失败';
      setConnInfo({ ok: false, message: msg });
      toast.error(msg);
    } finally {
      setTesting(false);
    }
  };

  const handleUploadWorkflow = async (kind: 'i2v' | 't2v', file: File) => {
    try {
      setUploadingKind(kind);
      const text = await file.text();
      const res = await fetch('/api/comfyui/workflow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, workflowJson: text }),
      });
      const json = await res.json();
      if (!res.ok || json.code !== 0) {
        throw new Error(json.message || '上传工作流失败');
      }
      setOverview(json.data.overview as ComfyWorkflowOverviewLite);
      toast.success(`已上传 ComfyUI ${kind === 'i2v' ? '图生视频 (I2V)' : '文生视频 (T2V)'} 工作流`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '上传工作流失败');
    } finally {
      setUploadingKind(null);
    }
  };

  const handleDeleteWorkflow = async (kind: 'i2v' | 't2v') => {
    try {
      const res = await fetch(`/api/comfyui/workflow?kind=${kind}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (json.code === 0 && json.data?.overview) {
        setOverview(json.data.overview as ComfyWorkflowOverviewLite);
        toast.success(`已移除 ${kind.toUpperCase()} 工作流`);
      }
    } catch {
      toast.error('移除工作流失败');
    }
  };

  const renderSummary = (info?: ComfyWorkflowOverviewLite['i2v']) => {
    if (!info?.exists || !info.summary) return '未上传';
    const s = info.summary;
    const parts = [`${s.nodeCount}节点`];
    if (s.promptNodeIds.length) parts.push(`词:#${s.promptNodeIds[0]}`);
    if (s.loadImageNodeIds.length) parts.push(`图:#${s.loadImageNodeIds.join(',')}`);
    if (s.resolutionNodeIds.length) parts.push(`尺寸:#${s.resolutionNodeIds[0]}`);
    if (s.saveVideoNodeIds.length) parts.push(`输出:#${s.saveVideoNodeIds[0]}`);
    if (s.hasPlaceholders) parts.push('含占位符');
    return parts.join(' · ');
  };

  return (
    <div className="space-y-2 border-t border-slate-200/80 pt-2">
      <div className="flex items-end gap-1.5">
        <div className="grid flex-1 gap-1">
          <Label htmlFor="comfyuiBaseUrl" className="text-[11px] font-medium text-slate-600">
            ComfyUI 隧道地址（本地端口转发）
          </Label>
          <Input
            id="comfyuiBaseUrl"
            value={settings.comfyuiBaseUrl}
            onChange={(e) => onChange('comfyuiBaseUrl', e.target.value)}
            placeholder="http://127.0.0.1:8188"
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={testing}
          onClick={() => void handleTestComfy()}
          className="h-7 shrink-0 gap-1 border-slate-200 bg-white px-2 text-xs text-slate-800 hover:bg-slate-100"
        >
          {testing ? (
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
          ) : (
            <Cpu className="size-3 text-cyan-600" aria-hidden="true" />
          )}
          测连通性
        </Button>
      </div>
      <FieldError message={fieldErrors.comfyuiBaseUrl} />

      {connInfo ? (
        <div
          className={`rounded-md border px-2 py-1 text-[10px] leading-4 ${
            connInfo.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {connInfo.message}
        </div>
      ) : null}

      {/* MiniMax H3 Quality / Step Mode */}
      <div className="space-y-1">
        <div className="text-[11px] font-medium text-slate-600">
          MiniMax H3 生成质量（步数与音画精度）
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => onChange('comfyuiQualityMode', 'turbo')}
            className={`rounded-md border px-2 py-1.5 text-left transition ${
              settings.comfyuiQualityMode !== 'high'
                ? 'border-cyan-500 bg-cyan-50/80 text-cyan-950 shadow-xs'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <div className="text-[11px] font-semibold">8 步极速 (Turbo)</div>
            <div className="text-[10px] text-slate-500">约 2 分钟/镜头，适合快速试跑</div>
          </button>
          <button
            type="button"
            onClick={() => onChange('comfyuiQualityMode', 'high')}
            className={`rounded-md border px-2 py-1.5 text-left transition ${
              settings.comfyuiQualityMode === 'high'
                ? 'border-indigo-500 bg-indigo-50/80 text-indigo-950 shadow-xs'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <div className="text-[11px] font-semibold">20 步高精 (原生无 LoRA)</div>
            <div className="text-[10px] text-slate-500">约 4–5 分钟/镜头，音画更准、减少爆音抢拍</div>
          </button>
        </div>
      </div>

      {/* I2V / T2V API Workflow Uploaders */}
      <div className="space-y-1.5">
        {(['i2v', 't2v'] as const).map((kind) => {
          const info = overview?.[kind];
          const inputRef = kind === 'i2v' ? i2vInputRef : t2vInputRef;
          return (
            <div
              key={kind}
              className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2 py-1.5"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-slate-800">
                  {kind === 'i2v'
                    ? '首帧图生视频 (I2V) API JSON'
                    : '文生视频 (T2V) API JSON（可选）'}
                </div>
                <div className="truncate text-[10px] text-slate-500">
                  {renderSummary(info)}
                </div>
              </div>
              <input
                ref={inputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void handleUploadWorkflow(kind, file);
                }}
              />
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={uploadingKind === kind}
                  onClick={() => inputRef.current?.click()}
                  className="h-6 gap-1 border-slate-200 bg-white px-2 text-[10px] text-slate-700 hover:bg-slate-100"
                >
                  {uploadingKind === kind ? (
                    <LoaderCircle className="size-2.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="size-2.5" aria-hidden="true" />
                  )}
                  {info?.exists ? '替换' : '上传'}
                </Button>
                {info?.exists ? (
                  <button
                    type="button"
                    aria-label={`移除 ${kind} 工作流`}
                    onClick={() => void handleDeleteWorkflow(kind)}
                    className="inline-flex size-6 items-center justify-center rounded border border-transparent text-slate-400 hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {/* Collapsible Advanced Overrides */}
      <button
        type="button"
        onClick={() => setShowAdvanced((v) => !v)}
        className="text-[10px] font-medium text-indigo-600 hover:underline"
      >
        {showAdvanced ? '收起高级节点覆盖与鉴权' : '展开高级节点覆盖与鉴权（可选）'}
      </button>

      {showAdvanced ? (
        <div className="grid gap-1.5 rounded-md border border-slate-200 bg-white p-2 sm:grid-cols-3">
          <div className="grid gap-0.5">
            <Label htmlFor="comfyPromptId" className="text-[10px] text-slate-500">
              提示词节点 ID
            </Label>
            <Input
              id="comfyPromptId"
              value={settings.comfyuiPromptNodeId}
              onChange={(e) => onChange('comfyuiPromptNodeId', e.target.value)}
              placeholder="留空自动识别"
              className="h-6 border-slate-200 text-[11px]"
            />
          </div>
          <div className="grid gap-0.5">
            <Label htmlFor="comfyImgId" className="text-[10px] text-slate-500">
              首帧 LoadImage ID
            </Label>
            <Input
              id="comfyImgId"
              value={settings.comfyuiImageNodeId}
              onChange={(e) => onChange('comfyuiImageNodeId', e.target.value)}
              placeholder="如 114"
              className="h-6 border-slate-200 text-[11px]"
            />
          </div>
          <div className="grid gap-0.5">
            <Label htmlFor="comfyEndImgId" className="text-[10px] text-slate-500">
              尾帧 LoadImage ID
            </Label>
            <Input
              id="comfyEndImgId"
              value={settings.comfyuiEndImageNodeId}
              onChange={(e) => onChange('comfyuiEndImageNodeId', e.target.value)}
              placeholder="可选"
              className="h-6 border-slate-200 text-[11px]"
            />
          </div>
          <div className="grid gap-0.5 sm:col-span-2">
            <Label htmlFor="comfyNeg" className="text-[10px] text-slate-500">
              反向提示词（可选）
            </Label>
            <Input
              id="comfyNeg"
              value={settings.comfyuiNegativePrompt}
              onChange={(e) => onChange('comfyuiNegativePrompt', e.target.value)}
              placeholder="low quality, blurry, watermark..."
              className="h-6 border-slate-200 text-[11px]"
            />
          </div>
          <div className="grid gap-0.5">
            <Label htmlFor="comfyToken" className="text-[10px] text-slate-500">
              Bearer Token
            </Label>
            <Input
              id="comfyToken"
              type="password"
              value={settings.comfyuiAuthToken}
              onChange={(e) => onChange('comfyuiAuthToken', e.target.value)}
              placeholder="可选"
              className="h-6 border-slate-200 text-[11px]"
            />
          </div>
        </div>
      ) : null}

      <p className="text-[10px] leading-4 text-slate-500">
        Colab SSH 隧道示例：<code className="rounded bg-white px-1">ssh -N -L 8188:127.0.0.1:8188 &lt;colab-host&gt;</code>。请在 ComfyUI 设置开启 Dev Mode，点击「Save (API Format)」导出工作流（适配 <code className="rounded bg-white px-1">Comfy-Org/MiniMax-H3</code>，不扣 Flow 积分）。
      </p>
    </div>
  );
}

function AgySettingsFields({
  settings,
  onChange,
}: {
  settings: ProviderSettings;
  onChange: <K extends keyof ProviderSettings>(
    key: K,
    value: ProviderSettings[K]
  ) => void;
}) {
  const [models, setModels] = useState<AgyModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusSnap, setStatusSnap] = useState<AgyStatusSnapshot | null>(null);

  const loadModels = async (refresh = false) => {
    try {
      setLoadingModels(true);
      if (refresh) {
        await saveProviderSettings(settings);
      }
      const res = await fetch(
        `/api/agy/models${refresh ? '?refresh=1' : ''}`,
        { cache: 'no-store' }
      );
      const json = await res.json();
      if (json.code === 0 && Array.isArray(json.data?.models)) {
        setModels(json.data.models as AgyModelInfo[]);
        if (refresh) {
          toast.success(`已读取 ${json.data.models.length} 个 Antigravity 模型`);
        }
      } else if (refresh) {
        toast.error(json.message || '读取模型失败');
      }
    } catch (error) {
      if (refresh) {
        toast.error(error instanceof Error ? error.message : '读取模型失败');
      }
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    void loadModels(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTest = async () => {
    try {
      setTesting(true);
      await saveProviderSettings(settings);
      const res = await fetch('/api/agy/status?includeUsage=1&refresh=1', {
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.code === 0 && json.data?.status) {
        const snap = json.data.status as AgyStatusSnapshot;
        setStatusSnap(snap);
        await loadModels(false);
        if (snap.ok) {
          toast.success(
            `Antigravity CLI 就绪（${snap.version || '未知版本'}，${snap.modelsCount} 个模型）`
          );
        } else {
          toast.error(snap.error || '未能连接 Antigravity CLI');
        }
      } else {
        throw new Error(json.message || '检测失败');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '检测失败');
    } finally {
      setTesting(false);
    }
  };

  const quotaSummary =
    statusSnap?.usage && statusSnap.usage.length > 0
      ? statusSnap.usage
          .filter((u) => /gemini/i.test(u.group))
          .map((u) =>
            `${/five hour/i.test(u.metric) ? '5小时' : '周'}余量 ${u.remaining}`
          )
          .join(' · ')
      : '';

  return (
    <div className="space-y-2.5">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="set-ai-provider" className="text-[11px] font-medium text-slate-600">
            文本 AI 引擎
          </Label>
          <Select
            value={settings.aiTextProvider}
            onValueChange={(value) =>
              onChange(
                'aiTextProvider',
                value as ProviderSettings['aiTextProvider']
              )
            }
          >
            <SelectTrigger
              id="set-ai-provider"
              size="sm"
              className="h-7 w-full border-slate-200 bg-white text-xs text-slate-900"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-slate-200 bg-white text-slate-900">
              <SelectItem value="auto" className="text-xs">自动（按当前运行模式）</SelectItem>
              <SelectItem value="codex" className="text-xs">仅 Codex CLI</SelectItem>
              <SelectItem value="agy" className="text-xs">仅 Antigravity CLI</SelectItem>
              <SelectItem value="openrouter" className="text-xs">仅 OpenRouter</SelectItem>
              <SelectItem value="cyberbara" className="text-xs">仅 Cyberbara</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="grid gap-1">
          <div className="flex items-center justify-between">
            <Label htmlFor="set-agy-model" className="text-[11px] font-medium text-slate-600">
              默认模型
            </Label>
            <button
              type="button"
              disabled={loadingModels}
              onClick={() => void loadModels(true)}
              className="inline-flex items-center gap-0.5 text-[10px] text-slate-500 hover:text-indigo-600 disabled:opacity-50"
            >
              <RefreshCw
                className={`size-2.5 ${loadingModels ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              刷新
            </button>
          </div>
          {models.length > 0 ? (
            <Select
              value={
                models.some((m) => m.id === settings.agyDefaultModel)
                  ? settings.agyDefaultModel
                  : models[0].id
              }
              onValueChange={(value) => onChange('agyDefaultModel', value)}
            >
              <SelectTrigger
                id="set-agy-model"
                size="sm"
                className="h-7 w-full border-slate-200 bg-white text-xs text-slate-900"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-64 border-slate-200 bg-white text-slate-900">
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id} className="text-xs">
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              id="set-agy-model"
              value={settings.agyDefaultModel}
              onChange={(e) => onChange('agyDefaultModel', e.target.value)}
              placeholder="gemini-4-hydrogen-medium"
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
          )}
        </div>

        <div className="grid gap-1">
          <Label htmlFor="agyCliPath" className="text-[11px] font-medium text-slate-600">
            agy 可执行路径（留空自动查找）
          </Label>
          <Input
            id="agyCliPath"
            value={settings.agyCliPath}
            onChange={(e) => onChange('agyCliPath', e.target.value)}
            placeholder="/Users/linjt/.local/bin/agy"
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
        </div>

        <div className="grid gap-1">
          <Label htmlFor="agyTimeoutSec" className="text-[11px] font-medium text-slate-600">
            单次超时（秒）
          </Label>
          <Input
            id="agyTimeoutSec"
            type="number"
            min={15}
            max={600}
            value={settings.agyTimeoutSec}
            onChange={(e) =>
              onChange(
                'agyTimeoutSec',
                Math.max(15, Math.min(600, Number(e.target.value || 180)))
              )
            }
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-2">
        <div className="text-[11px] text-slate-600">
          {statusSnap ? (
            <div className="flex items-center gap-1.5">
              <CheckCircle2
                className={`size-3.5 shrink-0 ${
                  statusSnap.ok ? 'text-emerald-600' : 'text-amber-600'
                }`}
                aria-hidden="true"
              />
              <span>
                {statusSnap.ok ? (
                  <>
                    版本 <strong>{statusSnap.version || '未知'}</strong> ·{' '}
                    {statusSnap.modelsCount} 个模型
                    {quotaSummary ? ` · Gemini ${quotaSummary}` : ''}
                  </>
                ) : (
                  statusSnap.error || '未连接'
                )}
              </span>
            </div>
          ) : (
            <span>保存并检测本机官方 Antigravity CLI（agy）登录态、模型与配额</span>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void handleTest()}
          disabled={testing}
          className="h-7 gap-1 border-slate-200 bg-white px-2.5 text-xs text-slate-800 hover:bg-slate-100"
        >
          {testing ? (
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
          ) : (
            <Zap className="size-3 text-indigo-600" aria-hidden="true" />
          )}
          测试连接
        </Button>
      </div>
    </div>
  );
}

function StorageSettingsFields({
  settings,
  fieldErrors,
  onChange,
}: {
  settings: ProviderSettings;
  fieldErrors: Partial<Record<keyof ProviderSettings, string>>;
  onChange: <K extends keyof ProviderSettings>(
    key: K,
    value: ProviderSettings[K]
  ) => void;
}) {
  return (
    <div className="space-y-2.5">
      <div className="grid gap-1">
        <Label htmlFor="set-storage" className="text-[11px] font-medium text-slate-600">
          媒体上传与生成存储位置
        </Label>
        <Select
          value={settings.storageProvider}
          onValueChange={(value) =>
            onChange(
              'storageProvider',
              value as ProviderSettings['storageProvider']
            )
          }
        >
          <SelectTrigger
            id="set-storage"
            size="sm"
            className="h-7 w-full border-slate-200 bg-white text-xs text-slate-900"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="border-slate-200 bg-white text-slate-900">
            <SelectItem value="local" className="text-xs">
              本地磁盘 data/media（推荐，零配置）
            </SelectItem>
            <SelectItem value="s3-compatible" className="text-xs">
              S3 兼容对象存储
            </SelectItem>
            <SelectItem value="cyberbara" className="text-xs">
              Cyberbara 存储
            </SelectItem>
            <SelectItem value="disabled" className="text-xs">
              禁用上传
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      {settings.storageProvider === 'local' ? (
        <div className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-[11px] leading-4 text-emerald-900">
          <HardDrive className="mt-0.5 size-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
          <p>
            上传和生成的图片/视频/音频均保存在本机 <code>data/media/</code>，通过{' '}
            <code>/api/media/local/...</code> 支持视频 Range 流式拖拽播放，并与{' '}
            <code>npm run gflow:serve</code> 路径沙箱自动对齐。
          </p>
        </div>
      ) : null}

      {settings.storageProvider === 's3-compatible' ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="grid gap-1 sm:col-span-2">
            <Label htmlFor="storageS3Endpoint" className="text-[11px] font-medium text-slate-600">
              S3 接口地址
            </Label>
            <Input
              id="storageS3Endpoint"
              value={settings.storageS3Endpoint}
              onChange={(e) => onChange('storageS3Endpoint', e.target.value)}
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
            <FieldError message={fieldErrors.storageS3Endpoint} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="storageS3Region" className="text-[11px] font-medium text-slate-600">
              存储区域
            </Label>
            <Input
              id="storageS3Region"
              value={settings.storageS3Region}
              onChange={(e) => onChange('storageS3Region', e.target.value)}
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="storageS3Bucket" className="text-[11px] font-medium text-slate-600">
              存储桶名称
            </Label>
            <Input
              id="storageS3Bucket"
              value={settings.storageS3Bucket}
              onChange={(e) => onChange('storageS3Bucket', e.target.value)}
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
            <FieldError message={fieldErrors.storageS3Bucket} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="storageS3AccessKeyId" className="text-[11px] font-medium text-slate-600">
              访问密钥 ID
            </Label>
            <Input
              id="storageS3AccessKeyId"
              value={settings.storageS3AccessKeyId}
              onChange={(e) => onChange('storageS3AccessKeyId', e.target.value)}
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
            <FieldError message={fieldErrors.storageS3AccessKeyId} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="storageS3SecretAccessKey" className="text-[11px] font-medium text-slate-600">
              访问密钥 Secret
            </Label>
            <Input
              id="storageS3SecretAccessKey"
              type="password"
              value={settings.storageS3SecretAccessKey}
              onChange={(e) =>
                onChange('storageS3SecretAccessKey', e.target.value)
              }
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
            <FieldError message={fieldErrors.storageS3SecretAccessKey} />
          </div>
          <div className="grid gap-1 sm:col-span-2">
            <Label htmlFor="storageS3PublicDomain" className="text-[11px] font-medium text-slate-600">
              公开访问域名（可选）
            </Label>
            <Input
              id="storageS3PublicDomain"
              value={settings.storageS3PublicDomain}
              onChange={(e) => onChange('storageS3PublicDomain', e.target.value)}
              className="h-7 border-slate-200 bg-white text-xs text-slate-900"
            />
            <FieldError message={fieldErrors.storageS3PublicDomain} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ExternalKeyFields({
  settings,
  fieldErrors,
  onChange,
}: {
  settings: ProviderSettings;
  fieldErrors: Partial<Record<keyof ProviderSettings, string>>;
  onChange: <K extends keyof ProviderSettings>(
    key: K,
    value: ProviderSettings[K]
  ) => void;
}) {
  return (
    <div className="space-y-2.5">
      <div className="flex gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] leading-4 text-slate-600">
        <KeyRound className="mt-0.5 size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
        <p>
          文本节点与「AI 润色」默认使用本机官方 <strong>Antigravity CLI（agy）</strong>，Google Flow（<code>gflow-*</code>）节点无需填写以下任何第三方密钥。
          仅当你希望切换为 OpenRouter / Cyberbara / Replicate 时才需配置。
        </p>
      </div>
      <div className="grid gap-2">
        <div className="grid gap-1">
          <Label htmlFor="openrouterApiKey" className="text-[11px] font-medium text-slate-600">
            OpenRouter 密钥（可选，用于文本节点）
          </Label>
          <Input
            id="openrouterApiKey"
            type="password"
            value={settings.openrouterApiKey}
            onChange={(e) => onChange('openrouterApiKey', e.target.value)}
            placeholder="sk-or-..."
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="openrouterBaseUrl" className="text-[11px] font-medium text-slate-600">
            OpenRouter 接口地址
          </Label>
          <Input
            id="openrouterBaseUrl"
            value={settings.openrouterBaseUrl}
            onChange={(e) => onChange('openrouterBaseUrl', e.target.value)}
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
          <FieldError message={fieldErrors.openrouterBaseUrl} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="cyberbaraApiKey" className="text-[11px] font-medium text-slate-600">
            Cyberbara 密钥（可选）
          </Label>
          <Input
            id="cyberbaraApiKey"
            type="password"
            value={settings.cyberbaraApiKey}
            onChange={(e) => onChange('cyberbaraApiKey', e.target.value)}
            placeholder="sk-..."
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
          <FieldError message={fieldErrors.cyberbaraApiKey} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="replicateApiToken" className="text-[11px] font-medium text-slate-600">
            Replicate 令牌（可选）
          </Label>
          <Input
            id="replicateApiToken"
            type="password"
            value={settings.replicateApiToken}
            onChange={(e) => onChange('replicateApiToken', e.target.value)}
            placeholder="r8_..."
            className="h-7 border-slate-200 bg-white text-xs text-slate-900"
          />
        </div>
      </div>
    </div>
  );
}

export function ProviderSettingsDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (settings: ProviderSettings) => void;
}) {
  const [settings, setSettings] = useState<ProviderSettings>(() =>
    readProviderSettingsFromLocalStorage()
  );
  const [activeTab, setActiveTab] = useState('gflow');
  const [isSaving, setIsSaving] = useState(false);
  const fieldErrors = useMemo(
    () => providerSettingsToErrorMap(settings),
    [settings]
  );

  const handleChange = <K extends keyof ProviderSettings>(
    key: K,
    value: ProviderSettings[K]
  ) => {
    setSettings((current) => ({ ...current, [key]: value }));
  };

  const handleSave = async () => {
    const nextErrors = providerSettingsToErrorMap(settings);
    if (Object.keys(nextErrors).length > 0) {
      toast.error('请先修正标红的配置项。');
      return;
    }
    try {
      setIsSaving(true);
      await saveProviderSettings(settings);
      toast.success('设置已保存');
      onSaved?.(settings);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden border-slate-200 bg-white p-0 text-slate-900 sm:max-w-[540px]">
        <DialogHeader className="border-b border-slate-100 px-4 py-2.5 pr-10 text-left">
          <DialogTitle className="text-[13px] font-semibold text-slate-900">
            工作台设置
          </DialogTitle>
        </DialogHeader>

        <div className="studio-scroll max-h-[70dvh] space-y-3 overflow-y-auto p-3.5">
          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <TabsList className="grid h-8 w-full grid-cols-5 rounded-md border-slate-200 bg-slate-100 p-0.5">
              <TabsTrigger value="gflow" className="h-7 px-1.5 text-[11px] whitespace-nowrap">
                Google Flow
              </TabsTrigger>
              <TabsTrigger value="comfyui" className="h-7 gap-1 px-1.5 text-[11px] whitespace-nowrap">
                {settings.videoEngine === 'comfyui' ? (
                  <span className="size-1.5 shrink-0 rounded-full bg-cyan-500" aria-hidden="true" />
                ) : null}
                ComfyUI 视频
              </TabsTrigger>
              <TabsTrigger value="agy" className="h-7 px-1.5 text-[11px] whitespace-nowrap">
                Antigravity
              </TabsTrigger>
              <TabsTrigger value="storage" className="h-7 px-1.5 text-[11px] whitespace-nowrap">
                本地存储
              </TabsTrigger>
              <TabsTrigger value="external" className="h-7 px-1.5 text-[11px] whitespace-nowrap">
                第三方密钥
              </TabsTrigger>
            </TabsList>

            <TabsContent value="gflow" className="mt-3">
              <GflowSettingsFields
                settings={settings}
                fieldErrors={fieldErrors}
                onChange={handleChange}
                onOpenComfyTab={() => setActiveTab('comfyui')}
              />
            </TabsContent>

            <TabsContent value="comfyui" className="mt-3 space-y-2.5">
              <div className="grid gap-1 rounded-lg border border-cyan-200/80 bg-cyan-50/50 p-2.5">
                <Label htmlFor="set-video-engine-tab" className="text-[11px] font-semibold text-slate-800">
                  运行模式（全局）
                </Label>
                <Select
                  value={settings.runtimeMode}
                  onValueChange={(value) => {
                    const next = value as ProviderSettings['runtimeMode'];
                    handleChange('runtimeMode', next);
                    handleChange('videoEngine', next === 'flow' ? 'gflow' : 'comfyui');
                  }}
                >
                  <SelectTrigger
                    id="set-video-engine-tab"
                    size="sm"
                    className="h-7 w-full border-slate-200 bg-white text-xs text-slate-900"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="border-slate-200 bg-white text-slate-900">
                    <SelectItem value="flow" className="text-xs">
                      Google Flow 全流程（Flow 生图 + Omni / Veo）
                    </SelectItem>
                    <SelectItem value="hybrid-comfyui" className="text-xs">
                      混跑模式：Flow 生图 + ComfyUI 隧道视频（MiniMax H3）
                    </SelectItem>
                    <SelectItem value="local-cli" className="text-xs">
                      自由创作混跑：Codex / Antigravity CLI（AI 导演）+ Flow MCP 生图 + MiniMax H3
                    </SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-[10px] leading-4 text-slate-600">
                  切换为混跑模式后，仍用 Flow 免费生图 + Antigravity CLI 拆镜与配音，视频节点改走本地 SSH 隧道的 Colab MiniMax H3（ComfyUI）。
                </p>
              </div>
              <ComfyUiVideoSettingsBlock
                settings={settings}
                fieldErrors={fieldErrors}
                onChange={handleChange}
              />
            </TabsContent>

            <TabsContent value="agy" className="mt-3 space-y-3">
              <LocalCliModeSettingsCard
                settings={settings}
                fieldErrors={fieldErrors}
                onChange={handleChange}
              />
              <AgySettingsFields
                settings={settings}
                onChange={handleChange}
              />
            </TabsContent>

            <TabsContent value="storage" className="mt-3">
              <StorageSettingsFields
                settings={settings}
                fieldErrors={fieldErrors}
                onChange={handleChange}
              />
            </TabsContent>

            <TabsContent value="external" className="mt-3">
              <ExternalKeyFields
                settings={settings}
                fieldErrors={fieldErrors}
                onChange={handleChange}
              />
            </TabsContent>
          </Tabs>
        </div>

        <DialogFooter className="flex flex-row justify-end gap-1.5 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 border-slate-200 bg-white px-3 text-xs text-slate-700 hover:bg-slate-50"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleSave}
            disabled={isSaving}
            className="h-7 bg-indigo-600 px-3 text-xs text-white hover:bg-indigo-700"
          >
            {isSaving ? '保存中…' : '保存设置'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function OnboardingWizard({
  open,
  onOpenChange,
  onComplete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete?: (settings: ProviderSettings) => void;
}) {
  const [settings, setSettings] = useState<ProviderSettings>(() =>
    readProviderSettingsFromLocalStorage()
  );
  const [isSaving, setIsSaving] = useState(false);
  const fieldErrors = useMemo(
    () => providerSettingsToErrorMap(settings),
    [settings]
  );

  const handleChange = <K extends keyof ProviderSettings>(
    key: K,
    value: ProviderSettings[K]
  ) => {
    setSettings((current) => ({ ...current, [key]: value }));
  };

  const closeWizard = () => {
    window.localStorage.setItem(ONBOARDING_LOCAL_STORAGE_KEY, 'done');
    onOpenChange(false);
  };

  const completeWizard = async () => {
    try {
      setIsSaving(true);
      await saveProviderSettings(settings);
      window.localStorage.setItem(ONBOARDING_LOCAL_STORAGE_KEY, 'done');
      toast.success('Google Flow Video Studio 已就绪');
      onComplete?.(settings);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden border-slate-200 bg-white p-0 text-slate-900 sm:max-w-[500px]">
        <DialogHeader className="border-b border-slate-100 px-4 py-2.5 pr-10 text-left">
          <DialogTitle className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
            <Sparkles className="size-3.5 text-indigo-600" aria-hidden="true" />
            欢迎使用 Google Flow 视频工作台
          </DialogTitle>
        </DialogHeader>

        <div className="studio-scroll max-h-[70dvh] space-y-2.5 overflow-y-auto p-3.5">
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5 text-[11px] leading-4 text-slate-700">
            本工作台默认使用本机 <code>gflow</code> 登录态与 <code>data/media/</code>{' '}
            本地磁盘存储，<strong>无需填写任何第三方密钥</strong>。
          </div>

          <GflowSettingsFields
            settings={settings}
            fieldErrors={fieldErrors}
            onChange={handleChange}
          />

          <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] leading-4 text-slate-600">
            <Terminal className="mt-0.5 size-3.5 shrink-0 text-indigo-600" aria-hidden="true" />
            <div>
              推荐同时启动守护进程以获得更快的响应与异步任务队列：
              <code className="ml-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-indigo-700">
                npm run gflow:serve
              </code>
            </div>
          </div>
        </div>

        <DialogFooter className="flex flex-row justify-end gap-1.5 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 border-slate-200 bg-white px-3 text-xs text-slate-700 hover:bg-slate-50"
            onClick={closeWizard}
          >
            稍后配置
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={completeWizard}
            disabled={isSaving}
            className="h-7 bg-indigo-600 px-3 text-xs text-white hover:bg-indigo-700"
          >
            {isSaving ? '保存中…' : '保存并开始创作'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
