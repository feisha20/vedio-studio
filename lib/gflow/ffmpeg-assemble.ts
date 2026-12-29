import { execFile } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface FfmpegAssembleInput {
  clips: string[];
  outFile: string;
  music?: string | null;
  voiceover?: string | null;
  clipVolume?: number;
  musicVolume?: number;
  voiceoverVolume?: number;
  duck?: boolean;
}

export interface FfmpegAssembleResult {
  outputFile: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  clipsCount: number;
  bytes: number;
}

interface ProbeInfo {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  hasAudio: boolean;
}

function parseFps(raw: string | undefined): number {
  if (!raw) return 24;
  const [numStr, denStr] = raw.split('/');
  const num = Number(numStr);
  const den = Number(denStr || '1');
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) {
    return 24;
  }
  const value = num / den;
  return Math.max(12, Math.min(60, Math.round(value * 100) / 100));
}

async function probeMedia(filePath: string): Promise<ProbeInfo> {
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
    { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
  );

  const parsed = JSON.parse(stdout) as {
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
    }>;
    format?: { duration?: string };
  };

  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  const durationSec = Number(parsed.format?.duration || '0');

  return {
    width: Math.max(2, Math.floor((videoStream?.width || 1280) / 2) * 2),
    height: Math.max(2, Math.floor((videoStream?.height || 720) / 2) * 2),
    fps: parseFps(videoStream?.avg_frame_rate || videoStream?.r_frame_rate),
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
    hasAudio,
  };
}

function clampVolume(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(2, value));
}

export async function assembleVideosWithFfmpeg(
  input: FfmpegAssembleInput
): Promise<FfmpegAssembleResult> {
  if (!input.clips || input.clips.length === 0) {
    throw new Error('At least one video clip is required for assembly.');
  }

  const clipPaths = input.clips.map((c) => path.resolve(c));
  const probes = await Promise.all(clipPaths.map((clip) => probeMedia(clip)));
  const first = probes[0];
  const width = first.width;
  const height = first.height;
  const fps = first.fps;
  const totalDuration = probes.reduce(
    (sum, item) => sum + (item.durationSec || 1),
    0
  );

  const clipVolume = clampVolume(input.clipVolume, 1.0);
  const musicVolume = clampVolume(input.musicVolume, 0.25);
  const voiceoverVolume = clampVolume(input.voiceoverVolume, 1.0);
  const duck = input.duck !== false;

  const args: string[] = ['-y'];
  for (const clip of clipPaths) {
    args.push('-i', clip);
  }

  let musicIndex = -1;
  if (input.music) {
    musicIndex = clipPaths.length;
    args.push('-stream_loop', '-1', '-i', path.resolve(input.music));
  }

  let voiceoverIndex = -1;
  if (input.voiceover) {
    voiceoverIndex = clipPaths.length + (musicIndex >= 0 ? 1 : 0);
    args.push('-i', path.resolve(input.voiceover));
  }

  const filters: string[] = [];
  const concatInputs: string[] = [];

  for (let i = 0; i < clipPaths.length; i++) {
    const info = probes[i];
    const dur = Math.max(0.05, info.durationSec || 1).toFixed(3);
    filters.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fps},format=yuv420p[v${i}]`
    );

    if (info.hasAudio) {
      filters.push(
        `[${i}:a]aformat=sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${dur},atrim=0:${dur},asetpts=PTS-STARTPTS[a${i}]`
      );
    } else {
      filters.push(
        `anullsrc=channel_layout=stereo:sample_rate=44100:duration=${dur},asetpts=PTS-STARTPTS[a${i}]`
      );
    }

    concatInputs.push(`[v${i}][a${i}]`);
  }

  filters.push(
    `${concatInputs.join('')}concat=n=${clipPaths.length}:v=1:a=1[vconcat][aclipraw]`
  );
  if (totalDuration >= 2.0) {
    const fadeOutStart = Math.max(0.5, totalDuration - 0.55).toFixed(3);
    filters.push(
      `[vconcat]fade=t=in:st=0:d=0.35,fade=t=out:st=${fadeOutStart}:d=0.55[vout]`
    );
  } else {
    filters.push(`[vconcat]null[vout]`);
  }
  filters.push(`[aclipraw]volume=${clipVolume.toFixed(3)}[aclip]`);

  let currentAudioLabel = 'aclip';

  if (musicIndex >= 0) {
    filters.push(
      `[${musicIndex}:a]aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${totalDuration.toFixed(3)},asetpts=PTS-STARTPTS,volume=${musicVolume.toFixed(3)}[amusic]`
    );
    filters.push(
      `[${currentAudioLabel}][amusic]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[abed]`
    );
    currentAudioLabel = 'abed';
  }

  if (voiceoverIndex >= 0) {
    filters.push(
      `[${voiceoverIndex}:a]aformat=sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${totalDuration.toFixed(3)},atrim=0:${totalDuration.toFixed(3)},asetpts=PTS-STARTPTS,volume=${voiceoverVolume.toFixed(3)}[avo_raw]`
    );

    if (duck) {
      filters.push(`[avo_raw]asplit=2[avo_sc][avo_mix]`);
      filters.push(
        `[${currentAudioLabel}][avo_sc]sidechaincompress=threshold=0.015:ratio=8:attack=10:release=350[abed_duck]`
      );
      filters.push(
        `[abed_duck][avo_mix]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`
      );
    } else {
      filters.push(
        `[${currentAudioLabel}][avo_raw]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`
      );
    }
    currentAudioLabel = 'aout';
  }

  const audioFadeFilters: string[] = ['alimiter=limit=0.95'];
  if (totalDuration >= 2.0) {
    const audioFadeOutStart = Math.max(0.5, totalDuration - 0.55).toFixed(3);
    audioFadeFilters.push(
      `afade=t=in:st=0:d=0.25`,
      `afade=t=out:st=${audioFadeOutStart}:d=0.55`
    );
  }
  filters.push(`[${currentAudioLabel}]${audioFadeFilters.join(',')}[afinal]`);

  const outFile = path.resolve(input.outFile);
  await mkdir(path.dirname(outFile), { recursive: true });

  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[afinal]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-shortest',
    outFile
  );

  await execFileAsync('ffmpeg', args, {
    timeout: 10 * 60 * 1000,
    maxBuffer: 8 * 1024 * 1024,
  });

  const outProbe = await probeMedia(outFile);
  const outStat = await stat(outFile);

  return {
    outputFile: outFile,
    width: outProbe.width,
    height: outProbe.height,
    fps: outProbe.fps,
    durationSec: outProbe.durationSec,
    clipsCount: clipPaths.length,
    bytes: outStat.size,
  };
}
