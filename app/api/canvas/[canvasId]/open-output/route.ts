import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import {
  ensureCanvasOutputDirs,
  guessMimeTypeFromPath,
  resolveSafeOutputMediaPath,
  sanitizeOutputFolderName,
} from '@/lib/storage/local';
import { findLocalCanvasDocumentById } from '@/shared/models/local-canvas-store';
import { respData, respErr } from '@/shared/lib/resp';

const execFileAsync = promisify(execFile);

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface ListedOutputFile {
  name: string;
  relativePath: string;
  category: string;
  absPath: string;
  url: string;
  size: number;
  mtimeMs: number;
  mimeType: string;
}

async function listOutputFiles(
  folderName: string,
  absDir: string,
  customRoot?: string | null
): Promise<ListedOutputFile[]> {
  const files: ListedOutputFile[] = [];

  async function walk(dir: string, depth: number) {
    if (depth > 2) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile()) {
        const info = await stat(full).catch(() => null);
        if (!info) continue;
        const relInside = path
          .relative(absDir, full)
          .split(path.sep)
          .join('/');
        const relFromRoot = `${folderName}/${relInside}`;
        const category = relInside.includes('/') ? relInside.split('/')[0] : 'root';
        const safe = resolveSafeOutputMediaPath(relFromRoot, customRoot);
        files.push({
          name: entry.name,
          relativePath: relFromRoot,
          category,
          absPath: full,
          url: safe.url,
          size: info.size,
          mtimeMs: info.mtimeMs,
          mimeType: guessMimeTypeFromPath(full),
        });
      }
    }
  }

  await walk(absDir, 0);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  try {
    const { canvasId } = await params;
    const canvas = await findLocalCanvasDocumentById(canvasId);
    if (!canvas) {
      return respErr('canvas_not_found');
    }
    const settings = await readProviderSettingsFromCookie();
    const folderName =
      canvas.outputFolder?.trim() ||
      sanitizeOutputFolderName(canvas.title, canvas.id);
    const absDir = await ensureCanvasOutputDirs(
      folderName,
      settings.outputDirRoot
    );
    const files = await listOutputFiles(
      folderName,
      absDir,
      settings.outputDirRoot
    );
    return respData({
      folderName,
      absDir,
      files,
    });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : '读取产物目录失败'
    );
  }
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ canvasId: string }> }
) {
  try {
    const { canvasId } = await params;
    const canvas = await findLocalCanvasDocumentById(canvasId);
    if (!canvas) {
      return respErr('canvas_not_found');
    }
    const settings = await readProviderSettingsFromCookie();
    const folderName =
      canvas.outputFolder?.trim() ||
      sanitizeOutputFolderName(canvas.title, canvas.id);
    const absDir = await ensureCanvasOutputDirs(
      folderName,
      settings.outputDirRoot
    );

    if (process.platform === 'darwin') {
      await execFileAsync('open', [absDir]);
    } else if (process.platform === 'win32') {
      await execFileAsync('explorer', [absDir]);
    } else {
      await execFileAsync('xdg-open', [absDir]);
    }

    return respData({
      opened: true,
      folderName,
      absDir,
    });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : '打开产物目录失败'
    );
  }
}
