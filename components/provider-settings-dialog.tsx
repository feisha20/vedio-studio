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
      const res = await fetch('/api/gflow/status?includeCredits=1', {
        cache: 'no-store',
      });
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
    <div className="space-y-2.5">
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
                自动 (MCP 优先)
              </SelectItem>
              <SelectItem value="mcp" className="text-xs">
                仅 MCP (HTTP)
              </SelectItem>
              <SelectItem value="cli" className="text-xs">
                仅 CLI 子进程
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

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
          使用 Google Flow（<code>gflow-*</code>）节点无需填写以下任何第三方密钥。
          仅当你希望让 <strong>文本节点</strong> 调用 OpenRouter，或回退使用 Cyberbara/Replicate 时才需配置。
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
      <DialogContent className="gap-0 overflow-hidden border-slate-200 bg-white p-0 text-slate-900 sm:max-w-[500px]">
        <DialogHeader className="border-b border-slate-100 px-4 py-2.5 pr-10 text-left">
          <DialogTitle className="text-[13px] font-semibold text-slate-900">
            工作台设置
          </DialogTitle>
        </DialogHeader>

        <div className="studio-scroll max-h-[70dvh] space-y-3 overflow-y-auto p-3.5">
          <Tabs defaultValue="gflow" className="w-full">
            <TabsList className="grid h-8 w-full grid-cols-3 rounded-md border-slate-200 bg-slate-100 p-0.5">
              <TabsTrigger value="gflow" className="h-7 text-xs">
                Google Flow
              </TabsTrigger>
              <TabsTrigger value="storage" className="h-7 text-xs">
                本地存储
              </TabsTrigger>
              <TabsTrigger value="external" className="h-7 text-xs">
                可选第三方密钥
              </TabsTrigger>
            </TabsList>

            <TabsContent value="gflow" className="mt-3">
              <GflowSettingsFields
                settings={settings}
                fieldErrors={fieldErrors}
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
