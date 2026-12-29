import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { saveLocalMediaBuffer } from '@/lib/storage/local';

const execFileAsync = promisify(execFile);

const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const YT_DLP_TIMEOUT_MS = 90_000;
const DIRECT_FETCH_TIMEOUT_MS = 60_000;

export interface ImportedVideoResult {
  media: {
    url: string;
    source: 'uploaded';
    assetId: string;
    mimeType: string;
    size: number;
    durationSec: number;
    localPath: string;
  };
  meta: {
    sourceUrl: string;
    title: string | null;
    description: string | null;
    subtitleText: string | null;
    width: number;
    height: number;
    aspectRatio: '16:9' | '9:16';
    durationSec: number;
  };
}

function isBlockedHostname(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 literal checks (loopback, RFC1918, link-local, CGNAT, unspecified)
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // IPv6 private / link-local
  if (/^(fc|fd|fe80:)/i.test(host)) return true;

  return false;
}

export function validateExternalVideoUrl(rawUrl: string): URL {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('请输入视频链接 URL。');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('视频链接格式不正确，请输入完整的 http/https 链接。');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议的视频链接。');
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error('不支持访问本机或内网地址的视频链接。');
  }
  return parsed;
}

export function parseSrtToPlainText(srt: string): string {
  const lines = String(srt || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^\d+$/.test(line)) continue;
    if (/-->/.test(line)) continue;
    const cleaned = line
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    if (out[out.length - 1] === cleaned) continue;
    out.push(cleaned);
  }
  return out.join('\n').slice(0, 3000);
}

function resolveYtDlpBinary(): string | null {
  const candidates = [
    process.env.YT_DLP_PATH?.trim() || '',
    '/opt/homebrew/bin/yt-dlp',
    '/usr/local/bin/yt-dlp',
    'yt-dlp',
  ].filter(Boolean);
  for (const c of candidates) {
    if (c === 'yt-dlp' || existsSync(c)) return c;
  }
  return null;
}

async function probeVideoFile(filePath: string): Promise<{
  width: number;
  height: number;
  durationSec: number;
}> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      filePath,
    ],
    { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }
  );
  const parsed = JSON.parse(stdout) as {
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      duration?: string;
    }>;
    format?: { duration?: string };
  };
  const v = (parsed.streams || []).find((s) => s.codec_type === 'video');
  if (!v) {
    throw new Error('下载的文件不包含有效的视频画面流。');
  }
  const width = Math.max(2, Number(v.width || 1280));
  const height = Math.max(2, Number(v.height || 720));
  const vDur = Number(v.duration || 0);
  const fDur = Number(parsed.format?.duration || 0);
  const durationSec =
    Number.isFinite(vDur) && vDur > 0
      ? vDur
      : Number.isFinite(fDur) && fDur > 0
        ? fDur
        : 0;
  return { width, height, durationSec };
}

function formatImportError(rawErr: string): string {
  const msg = rawErr.trim();
  if (/sign in|login|cookies|private|403|captcha|bot/i.test(msg)) {
    return '该平台链接需要登录或触发了反爬限制，建议先保存到本地后使用「本地上传」。';
  }
  if (/unsupported url/i.test(msg)) {
    return '当前链接暂不支持自动解析，请尝试视频直链（.mp4）或下载后使用「本地上传」。';
  }
  if (/filesize|too large|max-filesize/i.test(msg)) {
    return '视频文件超过 100 MB 限制，请压缩或截取片段后上传。';
  }
  return `拉取视频失败：${msg.slice(0, 180)}（也可下载后使用「本地上传」）`;
}

export async function importVideoFromUrl(
  rawUrl: string
): Promise<ImportedVideoResult> {
  const parsed = validateExternalVideoUrl(rawUrl);
  const safeUrl = parsed.toString();
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'gfvs-url-'));

  try {
    let videoPath: string | null = null;
    let title: string | null = null;
    let description: string | null = null;
    let subtitleText: string | null = null;
    let ytDlpError = '';

    const ytDlpBin = resolveYtDlpBinary();
    if (ytDlpBin) {
      try {
        await execFileAsync(
          ytDlpBin,
          [
            '--no-playlist',
            '--max-filesize',
            '100M',
            '-f',
            'bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=1080]/bv*[height<=1080]+ba/b[height<=1080]/b',
            '--merge-output-format',
            'mp4',
            '--write-info-json',
            '--write-subs',
            '--write-auto-subs',
            '--sub-langs',
            'zh.*,zh,en.*',
            '--convert-subs',
            'srt',
            '--no-warnings',
            '-o',
            path.join(workDir, 'video.%(ext)s'),
            safeUrl,
          ],
          { timeout: YT_DLP_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }
        );

        const files = await readdir(workDir);
        const mp4File =
          files.find((f) => /^video\.(mp4|mkv|webm|mov)$/i.test(f)) ||
          files.find((f) => /\.(mp4|mkv|webm|mov)$/i.test(f));
        if (mp4File) {
          videoPath = path.join(workDir, mp4File);
        }

        const infoFile = files.find((f) => f.endsWith('.info.json'));
        if (infoFile) {
          try {
            const info = JSON.parse(
              await readFile(path.join(workDir, infoFile), 'utf8')
            ) as { title?: string; description?: string };
            title = typeof info.title === 'string' ? info.title.trim().slice(0, 200) : null;
            description =
              typeof info.description === 'string'
                ? info.description.trim().slice(0, 600)
                : null;
          } catch {
            // ignore metadata parse error
          }
        }

        const srtFile =
          files.find((f) => /\.zh.*\.srt$/i.test(f)) ||
          files.find((f) => /\.srt$/i.test(f));
        if (srtFile) {
          try {
            const rawSrt = await readFile(path.join(workDir, srtFile), 'utf8');
            const parsedSub = parseSrtToPlainText(rawSrt);
            if (parsedSub) subtitleText = parsedSub;
          } catch {
            // ignore subtitle read error
          }
        }
      } catch (err) {
        ytDlpError =
          err instanceof Error
            ? `${err.message} ${String((err as { stderr?: string }).stderr || '')}`
            : String(err);
      }
    }

    // Direct MP4 / video URL fallback
    if (!videoPath) {
      const res = await fetch(safeUrl, {
        redirect: 'follow',
        signal: AbortSignal.timeout(DIRECT_FETCH_TIMEOUT_MS),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
      }).catch((err) => {
        throw new Error(formatImportError(ytDlpError || (err instanceof Error ? err.message : String(err))));
      });

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const contentLen = Number(res.headers.get('content-length') || 0);
      if (!res.ok) {
        throw new Error(formatImportError(ytDlpError || `HTTP ${res.status}`));
      }
      if (contentLen > MAX_VIDEO_BYTES) {
        throw new Error('视频文件超过 100 MB 限制，请压缩或截取片段后上传。');
      }
      const isDirectVideo =
        contentType.startsWith('video/') ||
        contentType.includes('application/octet-stream') ||
        /\.(mp4|mov|webm)(\?|$)/i.test(parsed.pathname);
      if (!isDirectVideo) {
        throw new Error(formatImportError(ytDlpError || `非视频响应类型：${contentType || 'unknown'}`));
      }

      const arr = new Uint8Array(await res.arrayBuffer());
      if (arr.byteLength === 0 || arr.byteLength > MAX_VIDEO_BYTES) {
        throw new Error('视频文件为空或超过 100 MB 限制。');
      }
      const fallbackPath = path.join(workDir, 'video.mp4');
      await writeFile(fallbackPath, arr);
      videoPath = fallbackPath;
    }

    const fileStat = await stat(videoPath);
    if (fileStat.size > MAX_VIDEO_BYTES) {
      throw new Error('视频文件超过 100 MB 限制，请压缩或截取片段后上传。');
    }

    const probed = await probeVideoFile(videoPath);
    const buffer = await readFile(videoPath);
    const ext = path.extname(videoPath).replace('.', '').toLowerCase() || 'mp4';
    const saved = await saveLocalMediaBuffer({
      buffer,
      category: 'videos',
      ext: ext === 'mkv' ? 'mp4' : ext,
    });

    const aspectRatio: '16:9' | '9:16' =
      probed.height > probed.width ? '9:16' : '16:9';

    return {
      media: {
        url: saved.url,
        source: 'uploaded',
        assetId: saved.key,
        mimeType: ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4',
        size: buffer.byteLength,
        durationSec: Math.round(probed.durationSec * 100) / 100,
        localPath: saved.absPath,
      },
      meta: {
        sourceUrl: safeUrl,
        title,
        description,
        subtitleText,
        width: probed.width,
        height: probed.height,
        aspectRatio,
        durationSec: Math.round(probed.durationSec * 100) / 100,
      },
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
