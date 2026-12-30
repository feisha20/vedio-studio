import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const LOCAL_MEDIA_URL_PREFIX = '/api/media/local/';
export const LOCAL_MEDIA_ROOT = path.resolve(process.cwd(), 'data', 'media');
export const LOCAL_OUTPUT_URL_PREFIX = '/api/media/output/';
export const LOCAL_OUTPUT_ROOT = path.resolve(process.cwd(), 'output');

export type CanvasOutputCategory =
  | 'characters'
  | 'images'
  | 'videos'
  | 'audio'
  | 'final'
  | 'agent';

export function resolveOutputRoot(customRoot?: string | null): string {
  const trimmed = String(customRoot || '').trim();
  if (trimmed && /^(?:\/|[a-zA-Z]:[\\/])/.test(trimmed)) {
    return path.resolve(trimmed);
  }
  return LOCAL_OUTPUT_ROOT;
}

export function sanitizeOutputFileStem(
  label: string,
  fallback = 'asset',
  maxLen = 36
): string {
  const cleaned = String(label || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, maxLen)
    .replace(/[-_]+$/g, '');
  return cleaned || fallback;
}

export function sanitizeOutputFolderName(
  title: string,
  canvasId: string
): string {
  const suffix = String(canvasId || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8)
    .toLowerCase();
  const base = sanitizeOutputFileStem(title, '未命名作品', 40);
  if (!suffix) return base;
  if (base.toLowerCase().endsWith(`-${suffix}`) || base.toLowerCase() === suffix) {
    return base;
  }
  return `${base}-${suffix}`;
}

export function buildCanvasOutputRelativePath({
  outputFolder,
  category,
  label,
  runId,
  ext,
}: {
  outputFolder: string;
  category: CanvasOutputCategory;
  label: string;
  runId: string;
  ext: string;
}): string {
  const folder = sanitizeOutputFileStem(outputFolder, '未命名作品', 64);
  const stem = sanitizeOutputFileStem(label, category, 36);
  const shortRun = String(runId || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8)
    .toLowerCase();
  const safeExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  const fileName = shortRun ? `${stem}-${shortRun}${safeExt}` : `${stem}${safeExt}`;
  return `${folder}/${category}/${fileName}`;
}

export function resolveSafeOutputMediaPath(
  relativePath: string,
  customRoot?: string | null
): {
  absPath: string;
  key: string;
  url: string;
} {
  const root = resolveOutputRoot(customRoot);
  const segments = normalizeRelativeSegments(relativePath);
  const absPath = path.resolve(root, ...segments);
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;

  if (absPath !== root && !absPath.startsWith(rootWithSep)) {
    throw new Error('Media path escapes output directory.');
  }

  const key = segments.join('/');
  return {
    absPath,
    key,
    url: `${LOCAL_OUTPUT_URL_PREFIX}${segments.map(encodeURIComponent).join('/')}`,
  };
}

export function isInsideOutputRoot(
  absPath: string,
  customRoot?: string | null
): boolean {
  const root = resolveOutputRoot(customRoot);
  const resolved = path.resolve(absPath);
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return resolved.startsWith(rootWithSep);
}

export async function ensureCanvasOutputDirs(
  outputFolder: string,
  customRoot?: string | null
): Promise<string> {
  const safeFolder = sanitizeOutputFileStem(outputFolder, '未命名作品', 64);
  const base = resolveSafeOutputMediaPath(safeFolder, customRoot).absPath;
  await Promise.all(
    (['characters', 'images', 'videos', 'audio', 'final', 'agent'] as const).map(
      (cat) => mkdir(path.join(base, cat), { recursive: true })
    )
  );
  return base;
}

export async function importLocalFileIntoOutputDir(
  sourceAbsPath: string,
  targetRelativePath: string,
  customRoot?: string | null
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
    throw new Error(`Output media file not found: ${resolvedSource}`);
  }
  const safe = resolveSafeOutputMediaPath(targetRelativePath, customRoot);
  await mkdir(path.dirname(safe.absPath), { recursive: true });
  if (path.resolve(safe.absPath) !== resolvedSource) {
    await copyFile(resolvedSource, safe.absPath);
  }
  return {
    url: safe.url,
    key: safe.key,
    absPath: safe.absPath,
    mimeType: guessMimeTypeFromPath(safe.absPath),
    size: info.size,
  };
}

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

export function resolveLocalMediaPathFromUrl(
  url: string,
  customOutputRoot?: string | null
): string | null {
  const trimmed = String(url || '').trim();
  if (trimmed.startsWith(LOCAL_OUTPUT_URL_PREFIX)) {
    const rawRel = trimmed
      .slice(LOCAL_OUTPUT_URL_PREFIX.length)
      .split('?')[0]
      .split('#')[0];
    try {
      const decoded = rawRel
        .split('/')
        .filter(Boolean)
        .map((part) => decodeURIComponent(part))
        .join('/');
      const { absPath } = resolveSafeOutputMediaPath(decoded, customOutputRoot);
      return absPath;
    } catch {
      return null;
    }
  }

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
