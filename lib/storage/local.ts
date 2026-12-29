import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const LOCAL_MEDIA_URL_PREFIX = '/api/media/local/';
export const LOCAL_MEDIA_ROOT = path.resolve(process.cwd(), 'data', 'media');

function normalizeRelativeSegments(relativePath: string): string[] {
  const cleaned = relativePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean);

  if (cleaned.length === 0) {
    throw new Error('Media path cannot be empty.');
  }

  for (const segment of cleaned) {
    if (segment === '.' || segment === '..' || segment.includes('\0')) {
      throw new Error(`Invalid media path segment: ${segment}`);
    }
  }

  return cleaned;
}

export function resolveSafeLocalMediaPath(relativePath: string): {
  absPath: string;
  key: string;
  url: string;
} {
  const segments = normalizeRelativeSegments(relativePath);
  const absPath = path.resolve(LOCAL_MEDIA_ROOT, ...segments);
  const rootWithSep = LOCAL_MEDIA_ROOT.endsWith(path.sep)
    ? LOCAL_MEDIA_ROOT
    : `${LOCAL_MEDIA_ROOT}${path.sep}`;

  if (absPath !== LOCAL_MEDIA_ROOT && !absPath.startsWith(rootWithSep)) {
    throw new Error('Media path escapes local media directory.');
  }

  const key = segments.join('/');
  return {
    absPath,
    key,
    url: `${LOCAL_MEDIA_URL_PREFIX}${segments.map(encodeURIComponent).join('/')}`,
  };
}

export function resolveLocalMediaPathFromUrl(url: string): string | null {
  const trimmed = String(url || '').trim();
  if (!trimmed.startsWith(LOCAL_MEDIA_URL_PREFIX)) {
    return null;
  }

  const rawRel = trimmed
    .slice(LOCAL_MEDIA_URL_PREFIX.length)
    .split('?')[0]
    .split('#')[0];

  try {
    const decoded = rawRel
      .split('/')
      .filter(Boolean)
      .map((part) => decodeURIComponent(part))
      .join('/');
    const { absPath } = resolveSafeLocalMediaPath(decoded);
    return absPath;
  } catch {
    return null;
  }
}

export async function ensureLocalMediaDir(subpath = ''): Promise<string> {
  const target = subpath
    ? resolveSafeLocalMediaPath(subpath).absPath
    : LOCAL_MEDIA_ROOT;
  await mkdir(target, { recursive: true });
  return target;
}

export async function saveLocalMediaBuffer({
  buffer,
  category,
  ext,
}: {
  buffer: Uint8Array;
  category: 'images' | 'videos' | 'audios' | 'generated';
  ext: string;
}): Promise<{
  url: string;
  key: string;
  absPath: string;
  deduped: boolean;
}> {
  const safeExt = ext.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bin';
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const rel = `uploads/${category}/${hash}.${safeExt}`;
  const { absPath, key, url } = resolveSafeLocalMediaPath(rel);

  await mkdir(path.dirname(absPath), { recursive: true });
  if (existsSync(absPath)) {
    const info = await stat(absPath).catch(() => null);
    if (info && info.isFile() && info.size > 0) {
      return { url, key, absPath, deduped: true };
    }
  }

  await writeFile(absPath, buffer);
  return { url, key, absPath, deduped: false };
}

export function isInsideLocalMediaRoot(absPath: string): boolean {
  const resolved = path.resolve(absPath);
  const rootWithSep = LOCAL_MEDIA_ROOT.endsWith(path.sep)
    ? LOCAL_MEDIA_ROOT
    : `${LOCAL_MEDIA_ROOT}${path.sep}`;
  return resolved.startsWith(rootWithSep);
}

export async function importLocalFileIntoMediaDir(
  sourceAbsPath: string,
  targetRelativePath?: string
): Promise<{
  url: string;
  key: string;
  absPath: string;
  mimeType: string;
  size: number;
}> {
  const resolvedSource = path.resolve(sourceAbsPath);
  const info = await stat(resolvedSource);
  if (!info.isFile()) {
    throw new Error(`Media file not found: ${resolvedSource}`);
  }

  let finalAbsPath = resolvedSource;
  let key: string;
  let url: string;

  if (isInsideLocalMediaRoot(resolvedSource) && !targetRelativePath) {
    key = path
      .relative(LOCAL_MEDIA_ROOT, resolvedSource)
      .split(path.sep)
      .join('/');
    url = `${LOCAL_MEDIA_URL_PREFIX}${key
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`;
  } else {
    const ext = path.extname(resolvedSource).toLowerCase() || '.bin';
    const rel =
      targetRelativePath ||
      `generated/imported/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}${ext}`;
    const safe = resolveSafeLocalMediaPath(rel);
    await mkdir(path.dirname(safe.absPath), { recursive: true });
    if (path.resolve(safe.absPath) !== resolvedSource) {
      await copyFile(resolvedSource, safe.absPath);
    }
    finalAbsPath = safe.absPath;
    key = safe.key;
    url = safe.url;
  }

  return {
    url,
    key,
    absPath: finalAbsPath,
    mimeType: guessMimeTypeFromPath(finalAbsPath),
    size: info.size,
  };
}

export function guessMimeTypeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.mp4':
    case '.m4v':
      return 'video/mp4';
    case '.mov':
      return 'video/quicktime';
    case '.webm':
      return 'video/webm';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.avif':
      return 'image/avif';
    case '.mp3':
      return 'audio/mpeg';
    case '.wav':
      return 'audio/wav';
    case '.m4a':
      return 'audio/mp4';
    case '.aac':
      return 'audio/aac';
    case '.ogg':
      return 'audio/ogg';
    case '.flac':
      return 'audio/flac';
    case '.srt':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}
