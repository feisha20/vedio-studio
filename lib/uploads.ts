import { createHash } from 'node:crypto';

import { uploadCyberbaraMedia } from '@/lib/cyberbara';
import {
  normalizeProviderSettings,
  validateProviderSettings,
} from '@/lib/provider-settings';
import { getStorageManagerFromSettings, saveLocalMediaBuffer } from '@/lib/storage';
import type { ProviderSettings, StorageProviderKind } from '@/lib/types';

export interface UploadedMediaPayload {
  url: string;
  key: string;
  contentType: string;
  size: number;
  deduped: boolean;
  durationSec?: number | null;
  localPath?: string;
}

const IMAGE_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

const VIDEO_MIME_TO_EXT: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-m4v': 'mp4',
  'video/m4v': 'mp4',
  'video/x-matroska': 'mkv',
  'video/mpeg': 'mp4',
};

const ALLOWED_EXT_BY_TYPE: Record<'image' | 'video' | 'audio', Record<string, string>> = {
  image: {
    jpg: 'jpg',
    jpeg: 'jpg',
    png: 'png',
    webp: 'webp',
    gif: 'gif',
    svg: 'svg',
    avif: 'avif',
    heic: 'heic',
    heif: 'heif',
  },
  video: {
    mp4: 'mp4',
    mov: 'mov',
    webm: 'webm',
    m4v: 'mp4',
    mkv: 'mkv',
  },
  audio: {
    mp3: 'mp3',
    wav: 'wav',
    m4a: 'm4a',
    aac: 'aac',
    ogg: 'ogg',
    flac: 'flac',
    webm: 'webm',
  },
};

const EXT_TO_FALLBACK_MIME: Record<'image' | 'video' | 'audio', Record<string, string>> = {
  image: {
    jpg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    avif: 'image/avif',
    heic: 'image/heic',
    heif: 'image/heif',
  },
  video: {
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    mkv: 'video/x-matroska',
  },
  audio: {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    webm: 'audio/webm',
  },
};

const AUDIO_MIME_TO_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/webm': 'webm',
};

function normalizeExtFromFilename(filename: string) {
  const ext = String(filename || '')
    .split('.')
    .pop()
    ?.trim()
    .toLowerCase();

  if (!ext || !/^[a-z0-9]{1,10}$/.test(ext)) {
    return 'bin';
  }

  return ext;
}

function toFiles(formData: FormData): File[] {
  const files = formData.getAll('files');
  const singleFile = formData.get('file');

  return [...files, ...(singleFile ? [singleFile] : [])].filter(
    (item): item is File => item instanceof File
  );
}

function getDigest(body: Uint8Array) {
  return createHash('md5').update(body).digest('hex');
}

export async function uploadCanvasMedia({
  request,
  mediaType,
  maxSizeBytes,
  settingsOverride,
}: {
  request: Request;
  mediaType: 'image' | 'video' | 'audio';
  maxSizeBytes: number;
  settingsOverride?: ProviderSettings | null;
}): Promise<UploadedMediaPayload> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch (err) {
    console.error(`[uploadCanvasMedia:${mediaType}] formData parse failed:`, err);
    throw new Error(
      '上传数据解析失败（可能是文件过大或传输中断），请确认文件未超过大小上限后重试。'
    );
  }

  const rawDurationSec = Number(formData.get('durationSec'));
  const durationSec =
    Number.isFinite(rawDurationSec) && rawDurationSec > 0
      ? Math.round(rawDurationSec * 100) / 100
      : null;

  const settings = normalizeProviderSettings(
    settingsOverride || {
      cyberbaraApiKey: String(formData.get('cyberbaraApiKey') || ''),
      cyberbaraBaseUrl: String(formData.get('cyberbaraBaseUrl') || ''),
      storageProvider: (String(formData.get('storageProvider') || '') ||
        'local') as StorageProviderKind,
      storageS3Endpoint: String(formData.get('storageS3Endpoint') || ''),
      storageS3Region: String(formData.get('storageS3Region') || ''),
      storageS3AccessKeyId: String(formData.get('storageS3AccessKeyId') || ''),
      storageS3SecretAccessKey: String(
        formData.get('storageS3SecretAccessKey') || ''
      ),
      storageS3Bucket: String(formData.get('storageS3Bucket') || ''),
      storageS3PublicDomain: String(
        formData.get('storageS3PublicDomain') || ''
      ),
      storageS3PathPrefix: String(formData.get('storageS3PathPrefix') || ''),
    }
  );

  const validation = validateProviderSettings(settings);
  if (!validation.success) {
    const storageIssue = validation.error.issues.find(
      (issue) =>
        typeof issue.path[0] === 'string' &&
        ['storage', 'cyberbara'].some((prefix) =>
          String(issue.path[0]).startsWith(prefix)
        )
    );
    if (storageIssue) {
      throw new Error(storageIssue.message);
    }
  }

  const [file] = toFiles(formData);
  if (!file) {
    throw new Error(`${mediaType} file is required`);
  }

  const contentType = String(file.type || '')
    .trim()
    .toLowerCase();
  const extMap =
    mediaType === 'image'
      ? IMAGE_MIME_TO_EXT
      : mediaType === 'video'
        ? VIDEO_MIME_TO_EXT
        : AUDIO_MIME_TO_EXT;
  const allowedExtMap = ALLOWED_EXT_BY_TYPE[mediaType];
  const rawExt = normalizeExtFromFilename(file.name);
  const mappedMimeExt = contentType && Object.prototype.hasOwnProperty.call(extMap, contentType)
    ? extMap[contentType]
    : '';
  const fallbackExt =
    !mappedMimeExt && (!contentType || contentType === 'application/octet-stream')
      ? allowedExtMap[rawExt] || ''
      : '';

  if (!mappedMimeExt && !fallbackExt) {
    const label = mediaType === 'video' ? '视频' : mediaType === 'image' ? '图片' : '音频';
    const detail =
      contentType && contentType !== 'application/octet-stream'
        ? contentType
        : file.name || '未知格式';
    throw new Error(`不支持的${label}格式：${detail}`);
  }

  const ext = mappedMimeExt || fallbackExt;
  const resolvedContentType =
    mappedMimeExt
      ? contentType
      : EXT_TO_FALLBACK_MIME[mediaType][ext] || `${mediaType}/${ext}`;

  if (file.size <= 0) {
    throw new Error(`${mediaType} file is empty`);
  }

  if (file.size > maxSizeBytes) {
    throw new Error(
      `文件大小超过上限（最大 ${Math.round(maxSizeBytes / (1024 * 1024))} MB，当前 ${(file.size / (1024 * 1024)).toFixed(1)} MB）。`
    );
  }

  const body = new Uint8Array(await file.arrayBuffer());

  if (settings.storageProvider === 'local') {
    const category =
      mediaType === 'image'
        ? 'images'
        : mediaType === 'video'
          ? 'videos'
          : 'audios';
    const saved = await saveLocalMediaBuffer({
      buffer: body,
      category,
      ext,
    });
    return {
      url: saved.url,
      key: saved.key,
      contentType: resolvedContentType,
      size: file.size,
      deduped: saved.deduped,
      durationSec,
      localPath: saved.absPath,
    };
  }

  if (settings.storageProvider === 'cyberbara') {
    if (mediaType === 'audio') {
      const saved = await saveLocalMediaBuffer({
        buffer: body,
        category: 'audios',
        ext,
      });
      return {
        url: saved.url,
        key: saved.key,
        contentType: resolvedContentType,
        size: file.size,
        deduped: saved.deduped,
        durationSec,
        localPath: saved.absPath,
      };
    }

    const uploaded = await uploadCyberbaraMedia({
      apiKey: settings.cyberbaraApiKey,
      baseUrl: settings.cyberbaraBaseUrl,
      mediaType,
      file,
    });
    return {
      ...uploaded,
      durationSec,
    };
  }

  const storageManager = getStorageManagerFromSettings(settings);
  if (!storageManager.hasProviders()) {
    throw new Error(
      'Storage provider is not configured. Switch storage to Local Disk (data/media) or configure S3.'
    );
  }

  const digest = getDigest(body);
  const key = `canvas/uploads/${mediaType}s/${digest}.${ext}`;

  const exists = await storageManager.exists({ key });
  if (exists) {
    const publicUrl = storageManager.getPublicUrl({ key });
    if (!publicUrl) {
      throw new Error('Stored object exists but has no public URL');
    }

    return {
      url: publicUrl,
      key,
      contentType: resolvedContentType,
      size: file.size,
      deduped: true,
      durationSec,
    };
  }

  const result = await storageManager.uploadFile({
    body,
    key,
    contentType: resolvedContentType,
    disposition: 'inline',
  });

  if (!result.success || !result.url || !result.key) {
    throw new Error(result.error || `${mediaType} upload failed`);
  }

  return {
    url: result.url,
    key: result.key,
    contentType: resolvedContentType,
    size: file.size,
    deduped: false,
    durationSec,
  };
}
