import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function resolveEdgeTtsBinary(): {
  cmd: string;
  prefixArgs: string[];
} | null {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'bin', 'edge-tts'),
    path.join(home, '.local', 'share', 'uv', 'tools', 'gflow-cli', 'bin', 'edge-tts'),
    '/opt/homebrew/bin/edge-tts',
    '/usr/local/bin/edge-tts',
  ];
  for (const bin of candidates) {
    if (existsSync(bin)) {
      return { cmd: bin, prefixArgs: [] };
    }
  }
  const uvPy = path.join(
    home,
    '.local',
    'share',
    'uv',
    'tools',
    'gflow-cli',
    'bin',
    'python3'
  );
  if (existsSync(uvPy)) {
    return { cmd: uvPy, prefixArgs: ['-m', 'edge_tts'] };
  }
  return null;
}

export async function synthesizeLocalTts({
  text,
  voice = 'zh-CN-XiaoxiaoNeural',
  rate = '+0%',
  pitch = '+0Hz',
  outFileAbs,
  signal,
}: {
  text: string;
  voice?: string;
  rate?: string;
  pitch?: string;
  outFileAbs: string;
  signal?: AbortSignal;
}): Promise<{ outFileAbs: string; engine: 'edge-tts' | 'macos-say' }> {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new Error('配音文本不能为空。');
  }
  await mkdir(path.dirname(outFileAbs), { recursive: true });

  const edge = resolveEdgeTtsBinary();
  if (edge) {
    try {
      await execFileAsync(
        edge.cmd,
        [
          ...edge.prefixArgs,
          '--text',
          cleanText,
          '--voice',
          voice || 'zh-CN-XiaoxiaoNeural',
          `--rate=${rate || '+0%'}`,
          `--pitch=${pitch || '+0Hz'}`,
          '--write-media',
          outFileAbs,
        ],
        {
          timeout: 90_000,
          signal,
        }
      );
      if (existsSync(outFileAbs)) {
        return { outFileAbs, engine: 'edge-tts' };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      if (process.platform !== 'darwin') {
        throw new Error(
          `本地 Edge TTS 配音失败：${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  // Fallback on macOS using built-in `say` + `ffmpeg`
  if (process.platform === 'darwin') {
    const tmpAiff = path.join(
      os.tmpdir(),
      `vs-say-${randomUUID().slice(0, 8)}.aiff`
    );
    try {
      await execFileAsync('say', ['-o', tmpAiff, cleanText], {
        timeout: 60_000,
        signal,
      });
      await execFileAsync(
        'ffmpeg',
        ['-y', '-i', tmpAiff, '-c:a', 'libmp3lame', '-q:a', '2', outFileAbs],
        { timeout: 60_000, signal }
      );
      return { outFileAbs, engine: 'macos-say' };
    } finally {
      await unlink(tmpAiff).catch(() => {});
    }
  }

  throw new Error('未检测到本地 edge-tts 工具，请安装 edge-tts 后重试。');
}
