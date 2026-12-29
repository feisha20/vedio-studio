'use client';

import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  HardDrive,
  KeyRound,
  LoaderCircle,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';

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
    throw new Error(json.error || 'Failed to save provider settings');
  }

  window.localStorage.setItem(
    PROVIDER_SETTINGS_LOCAL_STORAGE_KEY,
    JSON.stringify(settings)
  );
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="text-xs text-red-400">{message}</p>;
}

function GflowSettingsFields({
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
  const [testResult, setTestResult] = useState<GflowStatusSnapshot | null>(null);

  const handleTest = async () => {
    try {
      setTesting(true);
      await saveProviderSettings(settings);
      const res = await fetch('/api/gflow/status?includeCredits=1');
      const json = await res.json();
      if (json.code === 0 && json.data?.status) {
        const snap = json.data.status as GflowStatusSnapshot;
        setTestResult(snap);
        if (snap.ok) {
          toast.success(
            `连接成功 (${snap.activeTransport.toUpperCase()})：${snap.auth.email || ''}`
          );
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
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label>执行通道 (Transport)</Label>
          <Select
            value={settings.gflowTransport}
            onValueChange={(value) =>
              onChange(
                'gflowTransport',
                value as ProviderSettings['gflowTransport']
              )
            }
          >
            <SelectTrigger className="border-white/10 bg-black/40 text-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-white/10 bg-[#0f1115] text-white">
              <SelectItem value="auto">自动（优先 MCP 守护进程，回退 CLI）</SelectItem>
              <SelectItem value="mcp">仅 MCP HTTP (gflow serve)</SelectItem>
              <SelectItem value="cli">仅 CLI 子进程 (gflow)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="grid gap-2">
          <Label>浏览器模式</Label>
          <Select
            value={settings.gflowBrowserVisibility}
            onValueChange={(value) =>
              onChange(
                'gflowBrowserVisibility',
                value as ProviderSettings['gflowBrowserVisibility']
              )
            }
          >
            <SelectTrigger className="border-white/10 bg-black/40 text-white">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-white/10 bg-[#0f1115] text-white">
              <SelectItem value="auto">自动 (推荐)</SelectItem>
              <SelectItem value="headless">无头 (headless)</SelectItem>
              <SelectItem value="headed">可见窗口 (headed)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="grid gap-2 sm:col-span-2">
          <Label htmlFor="gflowMcpUrl">gflow MCP HTTP 地址</Label>
          <Input
            id="gflowMcpUrl"
            value={settings.gflowMcpUrl}
            onChange={(e) => onChange('gflowMcpUrl', e.target.value)}
            placeholder="http://127.0.0.1:8000/mcp"
            className="border-white/10 bg-black/40 text-white"
          />
          <FieldError message={fieldErrors.gflowMcpUrl} />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="gflowMaxCredits">单次视频最大积分上限 (0 = 仅询价)</Label>
          <Input
            id="gflowMaxCredits"
            type="number"
            min={0}
            max={500}
            value={settings.gflowMaxCredits}
            onChange={(e) =>
              onChange('gflowMaxCredits', Math.max(0, Number(e.target.value || 0)))
            }
            className="border-white/10 bg-black/40 text-white"
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="gflowProfile">Profile 名称（留空用默认）</Label>
          <Input
            id="gflowProfile"
            value={settings.gflowProfile}
            onChange={(e) => onChange('gflowProfile', e.target.value)}
            placeholder="miska-feisha20"
            className="border-white/10 bg-black/40 text-white"
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="gflowDaemonToken">Daemon Token（可选）</Label>
          <Input
            id="gflowDaemonToken"
            type="password"
            value={settings.gflowDaemonToken}
            onChange={(e) => onChange('gflowDaemonToken', e.target.value)}
            placeholder="如设置 GFLOW_DAEMON_TOKEN"
            className="border-white/10 bg-black/40 text-white"
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="gflowCliPath">gflow 可执行路径（留空自动查找）</Label>
          <Input
            id="gflowCliPath"
            value={settings.gflowCliPath}
            onChange={(e) => onChange('gflowCliPath', e.target.value)}
            placeholder="/Users/linjt/.local/bin/gflow"
            className="border-white/10 bg-black/40 text-white"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/35 p-3">
        <div className="text-xs text-white/70">
          {testResult ? (
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`size-4 ${testResult.ok ? 'text-emerald-400' : 'text-amber-400'}`}
              />
              <span>
                通道: <strong>{testResult.activeTransport.toUpperCase()}</strong>
                {testResult.cliVersion ? ` · ${testResult.cliVersion}` : ''}
                {testResult.auth.email ? ` · ${testResult.auth.email}` : ''}
                {testResult.auth.credits != null
                  ? ` · 积分: ${testResult.auth.credits}`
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
          className="border-white/15 bg-white/5 text-white hover:bg-white/10"
        >
          {testing ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Zap className="size-3.5" />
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
    <div className="space-y-4">
      <div className="grid gap-2">
        <Label>媒体上传与生成存储位置</Label>
        <Select
          value={settings.storageProvider}
          onValueChange={(value) =>
            onChange(
              'storageProvider',
              value as ProviderSettings['storageProvider']
            )
          }
        >
          <SelectTrigger className="border-white/10 bg-black/40 text-white">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="border-white/10 bg-[#0f1115] text-white">
            <SelectItem value="local">本地磁盘 data/media（推荐，零配置开箱即用）</SelectItem>
            <SelectItem value="s3-compatible">S3 兼容对象存储</SelectItem>
            <SelectItem value="cyberbara">Cyberbara 存储</SelectItem>
            <SelectItem value="disabled">禁用上传</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {settings.storageProvider === 'local' ? (
        <div className="flex gap-3 rounded-lg border border-emerald-400/20 bg-emerald-500/10 p-3 text-xs leading-5 text-emerald-100">
          <HardDrive className="mt-0.5 size-4 shrink-0" />
          <p>
            上传和生成的图片/视频/音频均保存在本机 <code>data/media/</code>，并通过
            <code>/api/media/local/...</code> 支持视频进度条 Range 流式播放，同时与
            <code>npm run gflow:serve</code> 路径沙箱自动对齐。
          </p>
        </div>
      ) : null}

      {settings.storageProvider === 's3-compatible' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="storageS3Endpoint">S3 Endpoint</Label>
            <Input
              id="storageS3Endpoint"
              value={settings.storageS3Endpoint}
              onChange={(e) => onChange('storageS3Endpoint', e.target.value)}
              className="border-white/10 bg-black/40 text-white"
            />
            <FieldError message={fieldErrors.storageS3Endpoint} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="storageS3Region">Region</Label>
            <Input
              id="storageS3Region"
              value={settings.storageS3Region}
              onChange={(e) => onChange('storageS3Region', e.target.value)}
              className="border-white/10 bg-black/40 text-white"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="storageS3Bucket">Bucket</Label>
            <Input
              id="storageS3Bucket"
              value={settings.storageS3Bucket}
              onChange={(e) => onChange('storageS3Bucket', e.target.value)}
              className="border-white/10 bg-black/40 text-white"
            />
            <FieldError message={fieldErrors.storageS3Bucket} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="storageS3AccessKeyId">Access Key</Label>
            <Input
              id="storageS3AccessKeyId"
              value={settings.storageS3AccessKeyId}
              onChange={(e) => onChange('storageS3AccessKeyId', e.target.value)}
              className="border-white/10 bg-black/40 text-white"
            />
            <FieldError message={fieldErrors.storageS3AccessKeyId} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="storageS3SecretAccessKey">Secret Key</Label>
            <Input
              id="storageS3SecretAccessKey"
              type="password"
              value={settings.storageS3SecretAccessKey}
              onChange={(e) =>
                onChange('storageS3SecretAccessKey', e.target.value)
              }
              className="border-white/10 bg-black/40 text-white"
            />
            <FieldError message={fieldErrors.storageS3SecretAccessKey} />
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="storageS3PublicDomain">Public Domain (可选)</Label>
            <Input
              id="storageS3PublicDomain"
              value={settings.storageS3PublicDomain}
              onChange={(e) => onChange('storageS3PublicDomain', e.target.value)}
              className="border-white/10 bg-black/40 text-white"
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
    <div className="space-y-4">
      <div className="flex gap-3 rounded-lg border border-white/10 bg-white/[0.03] p-3 text-xs leading-5 text-zinc-300">
        <KeyRound className="mt-0.5 size-4 shrink-0 text-white/70" />
        <p>
          使用 Google Flow（<code>gflow-*</code>）节点完全不需要填写以下任何 API Key。
          仅当你希望让 <strong>Text 节点</strong> 调用 OpenRouter，或回退使用 Cyberbara/Replicate 时才需配置。
        </p>
      </div>
      <div className="grid gap-3">
        <div className="grid gap-2">
          <Label htmlFor="openrouterApiKey">OpenRouter API Key（可选，用于 Text 节点）</Label>
          <Input
            id="openrouterApiKey"
            type="password"
            value={settings.openrouterApiKey}
            onChange={(e) => onChange('openrouterApiKey', e.target.value)}
            placeholder="sk-or-..."
            className="border-white/10 bg-black/40 text-white"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="openrouterBaseUrl">OpenRouter Base URL</Label>
          <Input
            id="openrouterBaseUrl"
            value={settings.openrouterBaseUrl}
            onChange={(e) => onChange('openrouterBaseUrl', e.target.value)}
            className="border-white/10 bg-black/40 text-white"
          />
          <FieldError message={fieldErrors.openrouterBaseUrl} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cyberbaraApiKey">Cyberbara API Key（可选）</Label>
          <Input
            id="cyberbaraApiKey"
            type="password"
            value={settings.cyberbaraApiKey}
            onChange={(e) => onChange('cyberbaraApiKey', e.target.value)}
            placeholder="sk-..."
            className="border-white/10 bg-black/40 text-white"
          />
          <FieldError message={fieldErrors.cyberbaraApiKey} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="replicateApiToken">Replicate API Token（可选）</Label>
          <Input
            id="replicateApiToken"
            type="password"
            value={settings.replicateApiToken}
            onChange={(e) => onChange('replicateApiToken', e.target.value)}
            placeholder="r8_..."
            className="border-white/10 bg-black/40 text-white"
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
      <DialogContent className="max-h-[88dvh] max-w-2xl overflow-y-auto border-white/10 bg-[#0f1115] text-white">
        <DialogHeader>
          <DialogTitle>Google Flow Video Studio 设置</DialogTitle>
        </DialogHeader>

        <Tabs defaultValue="gflow" className="w-full">
          <TabsList className="grid w-full grid-cols-3 bg-white/[0.06]">
            <TabsTrigger value="gflow">Google Flow (gflow)</TabsTrigger>
            <TabsTrigger value="storage">本地存储</TabsTrigger>
            <TabsTrigger value="external">可选第三方 Key</TabsTrigger>
          </TabsList>

          <TabsContent value="gflow" className="mt-4">
            <GflowSettingsFields
              settings={settings}
              fieldErrors={fieldErrors}
              onChange={handleChange}
            />
          </TabsContent>

          <TabsContent value="storage" className="mt-4">
            <StorageSettingsFields
              settings={settings}
              fieldErrors={fieldErrors}
              onChange={handleChange}
            />
          </TabsContent>

          <TabsContent value="external" className="mt-4">
            <ExternalKeyFields
              settings={settings}
              fieldErrors={fieldErrors}
              onChange={handleChange}
            />
          </TabsContent>
        </Tabs>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="border-white/10 bg-transparent text-white hover:bg-white/10"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="bg-white text-black hover:bg-zinc-200"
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
      <DialogContent className="max-h-[88dvh] max-w-2xl overflow-y-auto border-white/10 bg-[#0f1115] text-white">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-emerald-400" />
            欢迎使用 Google Flow Video Studio
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-lg border border-white/10 bg-white/[0.03] p-4 text-sm leading-6 text-zinc-300">
            本工作台基于 <strong>Open Canvas</strong> + <strong>gflow CLI &amp; MCP</strong> 构建。
            默认使用本机 <code>gflow</code> 登录态与 <code>data/media/</code> 本地磁盘存储，
            <strong>无需填写任何第三方 API Key</strong>。
          </div>

          <GflowSettingsFields
            settings={settings}
            fieldErrors={fieldErrors}
            onChange={handleChange}
          />

          <div className="flex items-start gap-2.5 rounded-lg border border-white/10 bg-black/40 p-3 text-xs text-white/65">
            <Terminal className="mt-0.5 size-4 shrink-0 text-emerald-400" />
            <div>
              推荐同时启动守护进程获得更快的响应与 MCP 并发管理：
              <code className="ml-1 rounded bg-white/10 px-1.5 py-0.5 text-emerald-300">
                npm run gflow:serve
              </code>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="border-white/10 bg-transparent text-white hover:bg-white/10"
            onClick={closeWizard}
          >
            稍后配置
          </Button>
          <Button
            type="button"
            onClick={completeWizard}
            disabled={isSaving}
            className="bg-white text-black hover:bg-zinc-200"
          >
            {isSaving ? '保存中…' : '保存并开始创作'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
