import { z } from 'zod';

import type { ProviderSettings } from '@/lib/types';

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  gflowTransport: 'auto',
  gflowMcpUrl: 'http://127.0.0.1:8000/mcp',
  gflowDaemonToken: '',
  gflowCliPath: '',
  gflowProfile: '',
  gflowDefaultProjectId: '',
  gflowMaxCredits: 35,
  gflowBrowserVisibility: 'auto',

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
  gflowTransport: z.enum(['auto', 'mcp', 'cli']),
  gflowMcpUrl: z.string(),
  gflowDaemonToken: z.string(),
  gflowCliPath: z.string(),
  gflowProfile: z.string(),
  gflowDefaultProjectId: z.string(),
  gflowMaxCredits: z.number().int().min(0).max(500),
  gflowBrowserVisibility: z.enum(['auto', 'headless', 'headed']),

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
    value.gflowMcpUrl.trim() &&
    !z.url().safeParse(value.gflowMcpUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['gflowMcpUrl'],
      message: 'gflow MCP URL must be a valid URL.',
    });
  }

  if (
    value.openrouterBaseUrl.trim() &&
    !z.url().safeParse(value.openrouterBaseUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['openrouterBaseUrl'],
      message: 'OpenRouter base URL must be a valid URL.',
    });
  }

  if (
    value.cyberbaraBaseUrl.trim() &&
    !z.url().safeParse(value.cyberbaraBaseUrl.trim()).success
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cyberbaraBaseUrl'],
      message: 'Cyberbara base URL must be a valid URL.',
    });
  }

  if (
    value.storageProvider === 'cyberbara' &&
    !value.cyberbaraApiKey.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cyberbaraApiKey'],
      message: 'Cyberbara API key is required.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3Endpoint.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3Endpoint'],
      message: 'S3 endpoint is required.',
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
      message: 'S3 endpoint must be a valid URL.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3AccessKeyId.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3AccessKeyId'],
      message: 'S3 access key is required.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3SecretAccessKey.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3SecretAccessKey'],
      message: 'S3 secret key is required.',
    });
  }

  if (
    value.storageProvider === 's3-compatible' &&
    !value.storageS3Bucket.trim()
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['storageS3Bucket'],
      message: 'S3 bucket is required.',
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
      message: 'Public domain must be a valid URL.',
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

  const gflowTransport =
    input.gflowTransport === 'mcp' || input.gflowTransport === 'cli'
      ? input.gflowTransport
      : 'auto';

  const gflowBrowserVisibility =
    input.gflowBrowserVisibility === 'headless' ||
    input.gflowBrowserVisibility === 'headed'
      ? input.gflowBrowserVisibility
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
    gflowTransport,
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
