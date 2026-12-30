import { z } from 'zod';

import type { ProviderSettings } from '@/lib/types';

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  runtimeMode: 'flow',
  localCliProvider: 'codex',
  localImageProvider: 'flow',
  outputDirRoot: '',

  gflowTransport: 'auto',
  flowMcpUrl: '',
  flowMcpPauseMinSec: 5,
  flowMcpPauseMaxSec: 15,
  flowMcpBatchImages: false,
  gflowMcpUrl: 'http://127.0.0.1:8000/mcp',
  gflowDaemonToken: '',
  gflowCliPath: '',
  gflowProfile: '',
  gflowDefaultProjectId: '',
  gflowMaxCredits: 35,
  gflowBrowserVisibility: 'auto',

  videoEngine: 'gflow',
  comfyuiBaseUrl: 'http://127.0.0.1:8188',
  comfyuiQualityMode: 'turbo',
  comfyuiAuthToken: '',
  comfyuiPromptNodeId: '',
  comfyuiImageNodeId: '',
  comfyuiEndImageNodeId: '',
  comfyuiNegativePrompt: '',

  aiTextProvider: 'auto',
  agyCliPath: '',
  agyDefaultModel: 'gemini-4-hydrogen-medium',
  agyTimeoutSec: 180,

  codexCliPath: '',
  codexDefaultModel: 'gpt-6.2-sol',
  codexTimeoutSec: 300,

  openrouterApiKey: '',
  openrouterBaseUrl: 'https://openrouter.ai/api/v1',
  replicateApiToken: '',
  cyberbaraApiKey: '',
  cyberbaraBaseUrl: 'https://cyberbara.com',

  storageProvider: 'local',
  storageS3Endpoint: '',
  storageS3Region: 'auto',
  storageS3AccessKeyId: '',
  storageS3SecretAccessKey: '',
  storageS3Bucket: '',
  storageS3PublicDomain: '',
  storageS3PathPrefix: 'uploads',
};

const baseSchema = z.object({
  runtimeMode: z.enum(['flow', 'hybrid-comfyui', 'local-cli']),
  localCliProvider: z.enum(['codex', 'agy']),
  localImageProvider: z.enum(['flow', 'codex', 'agy']),
  outputDirRoot: z.string(),

  gflowTransport: z.enum(['auto', 'flow-mcp', 'mcp', 'cli']),
  flowMcpUrl: z.string(),
  flowMcpPauseMinSec: z.number().int().min(0).max(180),
  flowMcpPauseMaxSec: z.number().int().min(0).max(180),
  flowMcpBatchImages: z.boolean(),
  gflowMcpUrl: z.string(),
  gflowDaemonToken: z.string(),
  gflowCliPath: z.string(),
  gflowProfile: z.string(),
  gflowDefaultProjectId: z.string(),
  gflowMaxCredits: z.number().int().min(0).max(500),
  gflowBrowserVisibility: z.enum(['auto', 'headless', 'headed']),

  videoEngine: z.enum(['gflow', 'comfyui']),
  comfyuiBaseUrl: z.string(),
  comfyuiQualityMode: z.enum(['turbo', 'high']),
  comfyuiAuthToken: z.string(),
  comfyuiPromptNodeId: z.string(),
  comfyuiImageNodeId: z.string(),
  comfyuiEndImageNodeId: z.string(),
  comfyuiNegativePrompt: z.string(),

  aiTextProvider: z.enum(['auto', 'agy', 'codex', 'openrouter', 'cyberbara']),
  agyCliPath: z.string(),
  agyDefaultModel: z.string(),
  agyTimeoutSec: z.number().int().min(15).max(600),

  codexCliPath: z.string(),
  codexDefaultModel: z.string(),
  codexTimeoutSec: z.number().int().min(30).max(900),

  openrouterApiKey: z.string(),
  openrouterBaseUrl: z.string(),
  replicateApiToken: z.string(),
  cyberbaraApiKey: z.string(),
  cyberbaraBaseUrl: z.string(),

  storageProvider: z.enum(['local', 'disabled', 's3-compatible', 'cyberbara']),
  storageS3Endpoint: z.string(),
  storageS3Region: z.string(),
  storageS3AccessKeyId: z.string(),
  storageS3SecretAccessKey: z.string(),
  storageS3Bucket: z.string(),
  storageS3PublicDomain: z.string(),
  storageS3PathPrefix: z.string(),
});

export const providerSettingsSchema = baseSchema.superRefine((value, ctx) => {
  if (
    value.flowMcpUrl.trim() &&
    !z.url().safeParse(value.flowMcpUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['flowMcpUrl'],
      message: 'Flow MCP 服务地址格式不正确，请填写完整网址。',
    });
  }

  if (
    value.gflowMcpUrl.trim() &&
    !z.url().safeParse(value.gflowMcpUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['gflowMcpUrl'],
      message: 'gflow MCP 服务地址格式不正确，请填写完整网址。',
    });
  }

  if (
    value.comfyuiBaseUrl.trim() &&
    !z.url().safeParse(value.comfyuiBaseUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['comfyuiBaseUrl'],
      message: 'ComfyUI 服务地址格式不正确，请填写完整网址（如 http://127.0.0.1:8188）。',
    });
  }

  if (
    value.outputDirRoot.trim() &&
    !/^(?:\/|[a-zA-Z]:[\\/])/.test(value.outputDirRoot.trim())
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['outputDirRoot'],
      message: '产物根目录必须是绝对路径（例如 /Users/linjt/Documents/projects/vedio-studio/output）。',
    });
  }

  if (
    value.openrouterBaseUrl.trim() &&
    !z.url().safeParse(value.openrouterBaseUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['openrouterBaseUrl'],
      message: 'OpenRouter 接口地址格式不正确，请填写完整网址。',
    });
  }

  if (
    value.cyberbaraBaseUrl.trim() &&
    !z.url().safeParse(value.cyberbaraBaseUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cyberbaraBaseUrl'],
      message: 'Cyberbara 接口地址格式不正确，请填写完整网址。',
    });
  }

  if (
    value.storageProvider === 'cyberbara' &&
    !value.cyberbaraApiKey.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cyberbaraApiKey'],
      message: '请填写 Cyberbara 密钥。',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3Endpoint.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3Endpoint'],
      message: '请填写 S3 接口地址。',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    value.storageS3Endpoint.trim() &&
    !z.url().safeParse(value.storageS3Endpoint.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3Endpoint'],
      message: 'S3 接口地址格式不正确，请填写完整网址。',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3AccessKeyId.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3AccessKeyId'],
      message: '请填写 S3 访问密钥 ID。',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3SecretAccessKey.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3SecretAccessKey'],
      message: '请填写 S3 访问密钥 Secret。',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3Bucket.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3Bucket'],
      message: '请填写 S3 存储桶名称。',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    value.storageS3PublicDomain.trim() &&
    !z.url().safeParse(value.storageS3PublicDomain.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3PublicDomain'],
      message: '公开访问域名格式不正确，请填写完整网址。',
    });
  }
});

export function normalizeProviderSettings(
  raw: Partial<ProviderSettings> | null | undefined
): ProviderSettings {
  const input = (raw || {}) as Partial<ProviderSettings>;
  const rawMaxCredits = Number(input.gflowMaxCredits);
  const gflowMaxCredits =
    Number.isFinite(rawMaxCredits) && rawMaxCredits >= 0
      ? Math.min(500, Math.floor(rawMaxCredits))
      : DEFAULT_PROVIDER_SETTINGS.gflowMaxCredits;

  const rawPauseMin = Number(input.flowMcpPauseMinSec);
  const flowMcpPauseMinSec = Number.isFinite(rawPauseMin)
    ? Math.max(0, Math.min(180, Math.round(rawPauseMin)))
    : DEFAULT_PROVIDER_SETTINGS.flowMcpPauseMinSec;

  const rawPauseMax = Number(input.flowMcpPauseMaxSec);
  const parsedPauseMax = Number.isFinite(rawPauseMax)
    ? Math.max(0, Math.min(180, Math.round(rawPauseMax)))
    : DEFAULT_PROVIDER_SETTINGS.flowMcpPauseMaxSec;
  const flowMcpPauseMaxSec = Math.max(flowMcpPauseMinSec, parsedPauseMax);

  const flowMcpBatchImages =
    typeof input.flowMcpBatchImages === 'boolean'
      ? input.flowMcpBatchImages
      : DEFAULT_PROVIDER_SETTINGS.flowMcpBatchImages;

  const gflowTransport =
    input.gflowTransport === 'flow-mcp' ||
    input.gflowTransport === 'mcp' ||
    input.gflowTransport === 'cli'
      ? input.gflowTransport
      : 'auto';

  const hasExplicitRuntimeMode =
    input.runtimeMode === 'flow' ||
    input.runtimeMode === 'hybrid-comfyui' ||
    input.runtimeMode === 'local-cli';
  const inferredVideoEngine =
    input.videoEngine === 'comfyui' ? 'comfyui' : 'gflow';
  const runtimeMode: ProviderSettings['runtimeMode'] = hasExplicitRuntimeMode
    ? input.runtimeMode!
    : inferredVideoEngine === 'comfyui'
      ? 'hybrid-comfyui'
      : 'flow';
  const videoEngine: ProviderSettings['videoEngine'] =
    runtimeMode === 'flow' ? 'gflow' : 'comfyui';
  const localCliProvider: ProviderSettings['localCliProvider'] =
    input.localCliProvider === 'agy' ? 'agy' : 'codex';
  const localImageProvider: ProviderSettings['localImageProvider'] =
    input.localImageProvider === 'codex' || input.localImageProvider === 'agy'
      ? input.localImageProvider
      : 'flow';

  const gflowBrowserVisibility =
    input.gflowBrowserVisibility === 'headless' ||
    input.gflowBrowserVisibility === 'headed'
      ? input.gflowBrowserVisibility
      : 'auto';

  const rawAgyTimeout = Number(input.agyTimeoutSec);
  const agyTimeoutSec =
    Number.isFinite(rawAgyTimeout) && rawAgyTimeout >= 15
      ? Math.min(600, Math.floor(rawAgyTimeout))
      : DEFAULT_PROVIDER_SETTINGS.agyTimeoutSec;

  const rawCodexTimeout = Number(input.codexTimeoutSec);
  const codexTimeoutSec =
    Number.isFinite(rawCodexTimeout) && rawCodexTimeout >= 30
      ? Math.min(900, Math.floor(rawCodexTimeout))
      : DEFAULT_PROVIDER_SETTINGS.codexTimeoutSec;

  const aiTextProvider =
    input.aiTextProvider === 'agy' ||
    input.aiTextProvider === 'codex' ||
    input.aiTextProvider === 'openrouter' ||
    input.aiTextProvider === 'cyberbara'
      ? input.aiTextProvider
      : 'auto';

  const storageProvider =
    input.storageProvider === 'local' ||
    input.storageProvider === 'disabled' ||
    input.storageProvider === 's3-compatible' ||
    input.storageProvider === 'cyberbara'
      ? input.storageProvider
      : DEFAULT_PROVIDER_SETTINGS.storageProvider;

  return {
    ...DEFAULT_PROVIDER_SETTINGS,
    ...input,
    runtimeMode,
    localCliProvider,
    localImageProvider,
    outputDirRoot:
      typeof input.outputDirRoot === 'string'
        ? input.outputDirRoot.trim().replace(/\/+$/, '')
        : '',
    gflowTransport,
    flowMcpUrl:
      typeof input.flowMcpUrl === 'string' ? input.flowMcpUrl.trim() : '',
    flowMcpPauseMinSec,
    flowMcpPauseMaxSec,
    flowMcpBatchImages,
    gflowMcpUrl:
      typeof input.gflowMcpUrl === 'string' && input.gflowMcpUrl.trim()
        ? input.gflowMcpUrl.trim()
        : DEFAULT_PROVIDER_SETTINGS.gflowMcpUrl,
    gflowDaemonToken:
      typeof input.gflowDaemonToken === 'string' ? input.gflowDaemonToken : '',
    gflowCliPath:
      typeof input.gflowCliPath === 'string' ? input.gflowCliPath.trim() : '',
    gflowProfile:
      typeof input.gflowProfile === 'string' ? input.gflowProfile.trim() : '',
    gflowDefaultProjectId:
      typeof input.gflowDefaultProjectId === 'string'
        ? input.gflowDefaultProjectId.trim()
        : '',
    gflowMaxCredits,
    gflowBrowserVisibility,
    videoEngine,
    comfyuiBaseUrl:
      typeof input.comfyuiBaseUrl === 'string' && input.comfyuiBaseUrl.trim()
        ? input.comfyuiBaseUrl.trim().replace(/\/+$/, '')
        : DEFAULT_PROVIDER_SETTINGS.comfyuiBaseUrl,
    comfyuiQualityMode: input.comfyuiQualityMode === 'high' ? 'high' : 'turbo',
    comfyuiAuthToken:
      typeof input.comfyuiAuthToken === 'string' ? input.comfyuiAuthToken.trim() : '',
    comfyuiPromptNodeId:
      typeof input.comfyuiPromptNodeId === 'string' ? input.comfyuiPromptNodeId.trim() : '',
    comfyuiImageNodeId:
      typeof input.comfyuiImageNodeId === 'string' ? input.comfyuiImageNodeId.trim() : '',
    comfyuiEndImageNodeId:
      typeof input.comfyuiEndImageNodeId === 'string' ? input.comfyuiEndImageNodeId.trim() : '',
    comfyuiNegativePrompt:
      typeof input.comfyuiNegativePrompt === 'string'
        ? input.comfyuiNegativePrompt.trim().slice(0, 300)
        : '',
    aiTextProvider,
    agyCliPath:
      typeof input.agyCliPath === 'string' ? input.agyCliPath.trim() : '',
    agyDefaultModel:
      typeof input.agyDefaultModel === 'string' && input.agyDefaultModel.trim()
        ? input.agyDefaultModel.trim()
        : DEFAULT_PROVIDER_SETTINGS.agyDefaultModel,
    agyTimeoutSec,
    codexCliPath:
      typeof input.codexCliPath === 'string' ? input.codexCliPath.trim() : '',
    codexDefaultModel:
      typeof input.codexDefaultModel === 'string' &&
      input.codexDefaultModel.trim()
        ? input.codexDefaultModel.trim()
        : DEFAULT_PROVIDER_SETTINGS.codexDefaultModel,
    codexTimeoutSec,
    storageProvider,
  };
}

export function validateProviderSettings(settings: ProviderSettings) {
  return providerSettingsSchema.safeParse(settings);
}

export function providerSettingsToErrorMap(settings: ProviderSettings) {
  const result = validateProviderSettings(settings);
  if (result.success) {
    return {} as Partial<Record<keyof ProviderSettings, string>>;
  }

  const next: Partial<Record<keyof ProviderSettings, string>> = {};
  for (const issue of result.error.issues) {
    const key = issue.path[0];
    if (typeof key === 'string' && !(key in next)) {
      next[key as keyof ProviderSettings] = issue.message;
    }
  }
  return next;
}
