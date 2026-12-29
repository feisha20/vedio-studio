import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  parseLastJsonObject,
  resolveGflowPython,
} from '@/lib/gflow/cli-client';
import {
  extractGflowErrorMessage,
  type GflowCharacter,
  type GflowConfig,
} from '@/lib/gflow/types';
import {
  importLocalFileIntoMediaDir,
  LOCAL_MEDIA_ROOT,
  resolveSafeLocalMediaPath,
} from '@/lib/storage/local';

const execFileAsync = promisify(execFile);
const THUMB_EXTS = ['jpg', 'jpeg', 'png', 'webp'] as const;

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '') || 'item';
}

function toLocalMediaUrl(absPath: string): string | null {
  const rel = path.relative(LOCAL_MEDIA_ROOT, path.resolve(absPath));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  const posix = rel.split(path.sep).join('/');
  return `/api/media/local/${posix}`;
}

export function findCachedCharacterThumbnail(
  projectId: string,
  entityId: string
): { url: string; localPath: string } | null {
  if (!projectId.trim() || !entityId.trim()) {
    return null;
  }
  const safeProject = sanitizeSegment(projectId);
  const safeEntity = sanitizeSegment(entityId);

  for (const ext of THUMB_EXTS) {
    const rel = `characters/${safeProject}/${safeEntity}.${ext}`;
    const safe = resolveSafeLocalMediaPath(rel);
    if (existsSync(safe.absPath)) {
      try {
        if (statSync(safe.absPath).size > 0) {
          return {
            url: `/api/media/local/${rel}`,
            localPath: safe.absPath,
          };
        }
      } catch {
        // ignore stat errors
      }
    }
  }
  return null;
}

export async function cacheCharacterThumbnailFromFile(
  projectId: string,
  entityId: string,
  srcPath: string
): Promise<{ url: string; localPath: string } | null> {
  if (!projectId.trim() || !entityId.trim() || !srcPath.trim()) {
    return null;
  }
  if (!existsSync(srcPath)) {
    return null;
  }
  const safeProject = sanitizeSegment(projectId);
  const safeEntity = sanitizeSegment(entityId);
  const rawExt = path.extname(srcPath).toLowerCase();
  const ext = ['.jpg', '.jpeg', '.png', '.webp'].includes(rawExt)
    ? rawExt
    : '.png';
  const targetRel = `characters/${safeProject}/${safeEntity}${ext}`;
  const imported = await importLocalFileIntoMediaDir(srcPath, targetRel);
  return {
    url: imported.url,
    localPath: imported.absPath,
  };
}

export function enrichCharactersWithCachedThumbnails(
  projectId: string,
  characters: GflowCharacter[]
): GflowCharacter[] {
  return characters.map((ch) => {
    if (ch.thumbnailUrl) {
      return ch;
    }
    const cached = findCachedCharacterThumbnail(projectId, ch.entityId);
    if (!cached) {
      return ch;
    }
    return {
      ...ch,
      thumbnailUrl: cached.url,
      thumbnailLocalPath: cached.localPath,
    };
  });
}

export async function syncProjectCharacterThumbnails(
  config: GflowConfig,
  projectId: string,
  options?: { force?: boolean }
): Promise<{
  synced: boolean;
  characters: GflowCharacter[];
  note?: string;
}> {
  const safeProject = sanitizeSegment(projectId);
  const outDir = resolveSafeLocalMediaPath(`characters/${safeProject}`).absPath;
  await mkdir(outDir, { recursive: true });

  const pythonBin = resolveGflowPython(config.cliPath);
  const scriptPath = path.resolve(
    process.cwd(),
    'scripts',
    'gflow-sync-character-thumbs.py'
  );
  const args = [scriptPath, '--project', projectId, '--out-dir', outDir];
  if (config.profile) args.push('--profile', config.profile);
  if (options?.force) args.push('--force');

  try {
    const { stdout } = await execFileAsync(pythonBin, args, {
      timeout: 75_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        GFLOW_CLI_AGENT_CENTRIC_COMPOSER:
          process.env.GFLOW_CLI_AGENT_CENTRIC_COMPOSER || '1',
      },
    });
    const parsed = parseLastJsonObject(stdout);
    if (parsed && parsed.status === 'ok' && Array.isArray(parsed.characters)) {
      const characters = parsed.characters
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object')
        )
        .map((item) => {
          const entityId = String(item.entity_id || item.id || '');
          const localPathRaw =
            typeof item.local_path === 'string' && item.local_path.trim()
              ? item.local_path.trim()
              : null;
          const cached =
            findCachedCharacterThumbnail(projectId, entityId) ||
            (localPathRaw
              ? (() => {
                  const url = toLocalMediaUrl(localPathRaw);
                  return url ? { url, localPath: localPathRaw } : null;
                })()
              : null);
          return {
            entityId,
            displayName: String(item.display_name || item.name || ''),
            voice: typeof item.voice === 'string' ? item.voice : null,
            personality:
              typeof item.personality === 'string' ? item.personality : null,
            thumbnailMediaId:
              typeof item.thumbnail_media_id === 'string'
                ? item.thumbnail_media_id
                : null,
            thumbnailUrl: cached?.url || null,
            thumbnailLocalPath: cached?.localPath || null,
            workflowIds: Array.isArray(item.workflow_ids)
              ? item.workflow_ids.filter((v): v is string => typeof v === 'string')
              : [],
          } satisfies GflowCharacter;
        })
        .filter((c) => c.entityId || c.displayName);

      return {
        synced: true,
        characters: enrichCharactersWithCachedThumbnails(projectId, characters),
      };
    }

    return {
      synced: false,
      characters: [],
      note: extractGflowErrorMessage(parsed, 'Character thumbnail sync failed'),
    };
  } catch (error) {
    const err = error as { stdout?: string; message?: string };
    const parsed = err.stdout ? parseLastJsonObject(err.stdout) : null;
    return {
      synced: false,
      characters: [],
      note: parsed
        ? extractGflowErrorMessage(parsed, 'Character thumbnail sync failed')
        : err.message || 'Character thumbnail sync failed',
    };
  }
}
