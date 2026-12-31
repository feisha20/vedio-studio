import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type {
  CanvasAssembleMotionPreset,
  CanvasAssembleSubtitleStyle,
  CanvasAssembleTransition,
} from '@/shared/lib/canvas/types';

const execFileAsync = promisify(execFile);

export interface VoiceLineInput {
  file: string;
  startSec: number;
  maxDurationSec?: number;
  text?: string;
}

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface ShotWindow {
  start: number;
  end: number;
  soloStart: number;
  soloEnd: number;
}

export interface ShotTimeline {
  transitions: number[];
  offsets: number[];
  totalDuration: number;
  windows: ShotWindow[];
}

export interface FfmpegAssembleInput {
  clips: string[];
  outFile: string;
  music?: string | null;
  voiceover?: string | null;
  voiceLines?: VoiceLineInput[];
  voiceoverText?: string | null;
  subtitleStyle?: CanvasAssembleSubtitleStyle;
  transition?: CanvasAssembleTransition;
  transitionDuration?: number;
  motionPreset?: CanvasAssembleMotionPreset;
  clipVolume?: number;
  musicVolume?: number;
  voiceoverVolume?: number;
  duck?: boolean;
  normalizeLoudness?: boolean;
  removeWatermark?: boolean;
  trimHeadSec?: number;
  trimTailSec?: number;
  endHoldSec?: number;
}

export interface FfmpegAssembleResult {
  outputFile: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  clipsCount: number;
  bytes: number;
  watermarkRemoved: boolean;
  subtitlesCount: number;
  voiceLinesAligned: number;
  transition: CanvasAssembleTransition;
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
      duration?: string;
    }>;
    format?: { duration?: string };
  };

  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  // Prefer the video stream duration: AI clips often carry 0.03-0.05s longer audio
  // than picture, which creates repeated-frame hitches at every cut.
  const videoDur = Number(videoStream?.duration || '0');
  const formatDur = Number(parsed.format?.duration || '0');
  const durationSec =
    Number.isFinite(videoDur) && videoDur > 0
      ? videoDur
      : Number.isFinite(formatDur) && formatDur > 0
        ? formatDur
        : 0;

  return {
    width: Math.max(2, Math.floor((videoStream?.width || 1280) / 2) * 2),
    height: Math.max(2, Math.floor((videoStream?.height || 720) / 2) * 2),
    fps: parseFps(videoStream?.avg_frame_rate || videoStream?.r_frame_rate),
    durationSec,
    hasAudio,
  };
}

export async function probeVideoDuration(filePath: string): Promise<number> {
  const info = await probeMedia(path.resolve(filePath));
  return info.durationSec;
}

export async function probeAudioDuration(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      path.resolve(filePath),
    ],
    { timeout: 15_000 }
  );
  const val = Number(stdout.trim());
  return Number.isFinite(val) && val > 0 ? val : 0;
}

function clampVolume(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(2, value));
}

function charWeight(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1.0 : 0.45;
  }
  return Math.max(0.5, w);
}

export function splitNarrationAcrossShots(
  text: string,
  shotCount: number
): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  if (!cleaned || shotCount <= 0) return [];
  if (shotCount === 1) return [cleaned];

  const clauses = cleaned
    .split(/(?<=[。！？!?；;])|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // If fewer sentences than shots, split the longest clause on secondary pauses.
  while (clauses.length < shotCount) {
    let bestIdx = -1;
    let bestSplit = -1;
    let bestWeight = 0;
    for (let i = 0; i < clauses.length; i++) {
      const c = clauses[i];
      const w = charWeight(c);
      if (w <= bestWeight) continue;
      const mid = c.length / 2;
      let localBest = -1;
      let localDist = Infinity;
      for (let j = 1; j < c.length - 1; j++) {
        if (/[，,、：:]/.test(c[j])) {
          const dist = Math.abs(j + 1 - mid);
          if (dist < localDist) {
            localDist = dist;
            localBest = j + 1;
          }
        }
      }
      if (localBest > 0) {
        bestIdx = i;
        bestSplit = localBest;
        bestWeight = w;
      }
    }
    if (bestIdx < 0 || bestSplit < 0) break;
    const target = clauses[bestIdx];
    const left = target.slice(0, bestSplit).trim();
    const right = target.slice(bestSplit).trim();
    if (!left || !right) break;
    clauses.splice(bestIdx, 1, left, right);
  }

  if (clauses.length <= shotCount) {
    while (clauses.length < shotCount) clauses.push('');
    return clauses;
  }

  // Exact DP partition into `shotCount` non-empty contiguous buckets
  // minimizing the max deviation from the average character weight.
  const m = clauses.length;
  const k = shotCount;
  const weights = clauses.map((c) => charWeight(c));
  const prefix = new Array<number>(m + 1).fill(0);
  for (let i = 0; i < m; i++) prefix[i + 1] = prefix[i] + weights[i];
  const ideal = prefix[m] / k;

  const dp: number[][] = Array.from({ length: k + 1 }, () =>
    new Array<number>(m + 1).fill(Infinity)
  );
  const prevCut: number[][] = Array.from({ length: k + 1 }, () =>
    new Array<number>(m + 1).fill(0)
  );
  dp[0][0] = 0;

  for (let b = 1; b <= k; b++) {
    for (let i = b; i <= m - (k - b); i++) {
      for (let j = b - 1; j <= i - 1; j++) {
        const segWeight = prefix[i] - prefix[j];
        const cost = dp[b - 1][j] + (segWeight - ideal) ** 2;
        if (cost < dp[b][i]) {
          dp[b][i] = cost;
          prevCut[b][i] = j;
        }
      }
    }
  }

  const buckets = new Array<string>(k).fill('');
  let end = m;
  for (let b = k; b >= 1; b--) {
    const start = prevCut[b][end];
    buckets[b - 1] = clauses.slice(start, end).join('');
    end = start;
  }
  return buckets;
}

export function computeShotTimeline(
  durations: number[],
  transition: CanvasAssembleTransition,
  transitionDuration: number
): ShotTimeline {
  const n = durations.length;
  if (n === 0) {
    return { transitions: [], offsets: [], totalDuration: 0, windows: [] };
  }
  if (n === 1) {
    const d = Math.max(0.05, durations[0]);
    return {
      transitions: [],
      offsets: [],
      totalDuration: d,
      windows: [{ start: 0, end: d, soloStart: 0, soloEnd: d }],
    };
  }

  const transitions: number[] = [];
  const offsets: number[] = [];
  const starts: number[] = [0];
  const ends: number[] = [Math.max(0.05, durations[0])];

  let acc = Math.max(0.05, durations[0]);
  for (let i = 1; i < n; i++) {
    const prevDur = Math.max(0.05, durations[i - 1]);
    const currDur = Math.max(0.05, durations[i]);
    const td =
      transition === 'none'
        ? 0
        : Math.min(
            Math.max(0.1, transitionDuration),
            Math.max(0.1, Math.min(prevDur, currDur) * 0.4)
          );
    transitions.push(td);
    const offset = Math.max(0, acc - td);
    offsets.push(offset);
    starts.push(offset);
    acc = offset + currDur;
    ends.push(acc);
  }

  const windows: ShotWindow[] = durations.map((_, i) => {
    const inTrans = i > 0 ? transitions[i - 1] : 0;
    const outTrans = i < n - 1 ? transitions[i] : 0;
    const soloStart = starts[i] + inTrans * 0.5;
    const soloEnd = ends[i] - outTrans * 0.5;
    return {
      start: starts[i],
      end: ends[i],
      soloStart,
      soloEnd: Math.max(soloStart + 0.1, soloEnd),
    };
  });

  return {
    transitions,
    offsets,
    totalDuration: acc,
    windows,
  };
}

function cleanSubtitleText(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。，,、；;：:]+$/g, '')
    .trim();
}

function splitLongCueText(text: string): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const w = charWeight(cleaned);
  if (w <= 17 && cleaned.length <= 44) {
    const out = cleanSubtitleText(cleaned);
    return out ? [out] : [];
  }

  // Prefer natural punctuation clauses first.
  const parts = cleaned
    .split(/(?<=[。！？!?；;，,、])/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length <= 1) {
    const out = cleanSubtitleText(cleaned);
    return out ? [out] : [];
  }

  const merged: string[] = [];
  let buf = '';
  for (const part of parts) {
    if (!buf) {
      buf = part;
      continue;
    }
    if (charWeight(buf + part) <= 17 && (buf + part).length <= 44) {
      buf += part;
    } else {
      const done = cleanSubtitleText(buf);
      if (done) merged.push(done);
      buf = part;
    }
  }
  if (buf) {
    const done = cleanSubtitleText(buf);
    if (done) merged.push(done);
  }
  return merged;
}

function formatAssTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.min(99, Math.round((clamped - Math.floor(clamped)) * 100));
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')');
}

export function buildAssSubtitles(
  cues: SubtitleCue[],
  options: { width: number; height: number; style: 'cinema' | 'modern' }
): string {
  const { width, height, style } = options;
  const expanded: SubtitleCue[] = [];
  for (const cue of cues) {
    const lines = splitLongCueText(cue.text);
    if (lines.length === 0) continue;
    const totalDur = Math.max(0.4, cue.end - cue.start);
    const totalW = lines.reduce((sum, l) => sum + charWeight(l), 0) || 1;
    let cursor = cue.start;
    for (let i = 0; i < lines.length; i++) {
      const segDur =
        i === lines.length - 1
          ? Math.max(0.25, cue.end - cursor)
          : Math.max(0.3, (totalDur * charWeight(lines[i])) / totalW);
      expanded.push({
        start: cursor,
        end: cursor + segDur,
        text: lines[i],
      });
      cursor += segDur;
    }
  }

  const fontSize =
    style === 'cinema'
      ? Math.max(22, Math.round(height * 0.052))
      : Math.max(22, Math.round(height * 0.05));
  const marginV =
    style === 'cinema'
      ? Math.max(20, Math.round(height * 0.055))
      : Math.max(20, Math.round(height * 0.06));
  const marginLR = Math.max(24, Math.round(width * 0.06));

  const styleLine =
    style === 'cinema'
      ? `Style: Default,Songti SC,${fontSize},&H00F0F7FA,&H00F0F7FA,&H28141210,&H64000000,0,0,0,0,100,100,1.5,0,1,1.8,1.2,2,${marginLR},${marginLR},${marginV},1`
      : `Style: Default,Hiragino Sans GB,${fontSize},&H00FFFFFF,&H00FFFFFF,&H20101010,&H70000000,-1,0,0,0,100,100,0.8,0,1,2.2,1.4,2,${marginLR},${marginLR},${marginV},1`;

  const fadeTag = style === 'cinema' ? '{\\fad(160,160)}' : '{\\fad(140,140)}';

  const events = expanded.map(
    (c) =>
      `Dialogue: 0,${formatAssTime(c.start)},${formatAssTime(c.end)},Default,,0,0,0,,${fadeTag}${escapeAssText(c.text)}`
  );

  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'ScaledBorderAndShadow: yes',
    'WrapStyle: 2',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}

// Auto-detect Google Flow's bottom-right 4-point sparkle watermark from frames
// where it remains static while the picture moves underneath.
async function detectWatermarkMask(
  samples: Array<{ file: string; at: number; vf: string }>,
  width: number,
  height: number,
  outPath: string
): Promise<{ cx: number; cy: number; r: number } | null> {
  if (width < 480 || height < 360 || samples.length < 6) return null;

  const x0 = Math.floor(width * 0.7);
  const y0 = Math.floor(height * 0.65);
  const w = width - x0;
  const h = height - y0;
  const frames: Buffer[] = [];

  for (const sm of samples) {
    try {
      const { stdout } = await execFileAsync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-ss',
          Math.max(0, sm.at).toFixed(3),
          '-i',
          sm.file,
          '-frames:v',
          '1',
          '-vf',
          `${sm.vf},crop=${w}:${h}:${x0}:${y0},format=gray`,
          '-f',
          'rawvideo',
          '-',
        ],
        { encoding: 'buffer', maxBuffer: 1 << 24, timeout: 15_000 }
      );
      const buf = stdout as unknown as Buffer;
      if (buf.length === w * h) frames.push(buf);
    } catch {
      // skip unreadable frame
    }
  }
  if (frames.length < 6) return null;

  const k = Math.floor(frames.length * 0.05);
  const low = new Float64Array(w * h);
  const col = new Array<number>(frames.length);
  for (let i = 0; i < w * h; i++) {
    for (let f = 0; f < frames.length; f++) col[f] = frames[f][i];
    col.sort((p, q) => p - q);
    low[i] = col[k];
  }

  const sat = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      sat[(y + 1) * (w + 1) + x + 1] =
        low[y * w + x] +
        sat[y * (w + 1) + x + 1] +
        sat[(y + 1) * (w + 1) + x] -
        sat[y * (w + 1) + x];
    }
  }
  const boxMean = (x: number, y: number, r: number) => {
    const a = Math.max(0, x - r);
    const b = Math.max(0, y - r);
    const c = Math.min(w, x + r + 1);
    const d = Math.min(h, y + r + 1);
    return (
      (sat[d * (w + 1) + c] -
        sat[b * (w + 1) + c] -
        sat[d * (w + 1) + a] +
        sat[b * (w + 1) + a]) /
      ((c - a) * (d - b))
    );
  };

  const hit = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (low[y * w + x] - boxMean(x, y, 15) > 45) hit[y * w + x] = 1;
    }
  }

  const scale = Math.min(width, height) / 1080;
  const win = Math.max(24, Math.round(100 * scale));
  const hs = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      hs[(y + 1) * (w + 1) + x + 1] =
        hit[y * w + x] +
        hs[y * (w + 1) + x + 1] +
        hs[(y + 1) * (w + 1) + x] -
        hs[y * (w + 1) + x];
    }
  }

  let best = 0;
  let bx = 0;
  let by = 0;
  for (let y = 0; y + win <= h; y += 2) {
    for (let x = 0; x + win <= w; x += 2) {
      const c =
        hs[(y + win) * (w + 1) + x + win] -
        hs[y * (w + 1) + x + win] -
        hs[(y + win) * (w + 1) + x] +
        hs[y * (w + 1) + x];
      if (c > best) {
        best = c;
        bx = x;
        by = y;
      }
    }
  }

  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = by; y < by + win; y++) {
    for (let x = bx; x < bx + win; x++) {
      if (hit[y * w + x]) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  if (
    best < 30 * scale * scale ||
    maxX < 0 ||
    bw < 20 * scale ||
    bw > 160 * scale ||
    Math.abs(bw - bh) > 0.3 * Math.max(bw, bh)
  ) {
    return null;
  }

  const cx = x0 + (minX + maxX) / 2;
  const cy = y0 + (minY + maxY) / 2;
  const r = Math.max(bw, bh) / 2 + 3 + 3 * scale;
  const mask = Buffer.alloc(width * height);
  for (let y = Math.floor(cy - r - 2); y <= Math.ceil(cy + r + 2); y++) {
    for (let x = Math.floor(cx - r - 2); x <= Math.ceil(cx + r + 2); x++) {
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const ax = Math.abs(x - cx) / r;
      const ay = Math.abs(y - cy) / r;
      if (Math.cbrt(ax * ax) + Math.cbrt(ay * ay) <= 1.15) {
        mask[y * width + x] = 255;
      }
    }
  }

  await writeFile(
    outPath,
    Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), mask])
  );
  return { cx, cy, r };
}

export function buildAtempoChain(speed: number): string {
  let remaining = Math.max(0.1, Math.min(8, Number.isFinite(speed) ? speed : 1));
  const parts: string[] = [];
  while (remaining < 0.5 - 1e-6) {
    // Split evenly so each filter stays well inside [0.5, 2.0]
    parts.push('atempo=0.6708');
    remaining /= 0.6708;
    if (remaining >= 0.5 - 1e-6 && remaining <= 2.0 + 1e-6) break;
  }
  while (remaining > 2.0 + 1e-6) {
    parts.push('atempo=2.0');
    remaining /= 2.0;
  }
  const finalFactor = Math.max(0.5, Math.min(2.0, remaining));
  parts.push(`atempo=${finalFactor.toFixed(4)}`);
  return parts.join(',');
}

interface MotionSegmentSpec {
  startFrac: number;
  endFrac: number;
  speed: number;
  zoomStart: number;
  zoomEnd: number;
  shakeAmp?: number;
  shakeDur?: number;
  flashAmp?: number;
  useMinter?: boolean;
  vignette?: boolean;
  audioLowpassHz?: number;
  contrast?: number;
  saturation?: number;
}

async function preprocessClipWithMotionPreset(params: {
  clipPath: string;
  outPath: string;
  info: ProbeInfo;
  width: number;
  height: number;
  fps: number;
  preset: CanvasAssembleMotionPreset;
  clipIndex: number;
  clipCount: number;
}): Promise<string> {
  const { clipPath, outPath, info, width, height, fps, preset, clipIndex, clipCount } = params;
  const rawDur = Math.max(0.1, info.durationSec || 1);
  if (preset === 'none' || rawDur < 1.6) {
    return clipPath;
  }

  let trimHead = 0.12;
  let usableEnd = rawDur;
  let segments: MotionSegmentSpec[] = [];

  if (preset === 'dynamic_action') {
    trimHead = 0.15;
    segments = [
      {
        startFrac: 0,
        endFrac: 0.55,
        speed: 1.06,
        zoomStart: 1.0,
        zoomEnd: 1.035,
        contrast: 1.06,
        saturation: 1.08,
      },
      {
        startFrac: 0.55,
        endFrac: 1.0,
        speed: 1.28,
        zoomStart: 1.035,
        zoomEnd: 1.075,
        contrast: 1.06,
        saturation: 1.08,
      },
    ];
  } else {
    const climaxIdx = Math.floor((clipCount - 1) / 2);
    if (clipIndex < climaxIdx) {
      trimHead = 0.06;
      if (rawDur >= 4.2) {
        usableEnd = Math.min(rawDur, 3.05);
      }
      segments = [
        {
          startFrac: 0,
          endFrac: 0.55,
          speed: 1.22,
          zoomStart: 1.0,
          zoomEnd: 1.045,
          contrast: 1.06,
          saturation: 1.08,
        },
        {
          startFrac: 0.55,
          endFrac: 1.0,
          speed: 1.48,
          zoomStart: 1.045,
          zoomEnd: 1.1,
          contrast: 1.06,
          saturation: 1.08,
        },
      ];
    } else if (clipIndex === climaxIdx) {
      trimHead = 0.06;
      if (rawDur >= 4.2) {
        usableEnd = Math.min(rawDur, 4.55);
      }
      segments = [
        {
          startFrac: 0,
          endFrac: 0.24,
          speed: 1.32,
          zoomStart: 1.0,
          zoomEnd: 1.05,
          contrast: 1.06,
          saturation: 1.08,
        },
        {
          startFrac: 0.24,
          endFrac: 0.54,
          speed: 0.62,
          zoomStart: 1.0,
          zoomEnd: 1.0,
          useMinter: true,
          vignette: true,
          audioLowpassHz: 1800,
          contrast: 1.08,
          saturation: 1.1,
        },
        {
          startFrac: 0.54,
          endFrac: 0.78,
          speed: 1.62,
          zoomStart: 1.14,
          zoomEnd: 1.08,
          contrast: 1.08,
          saturation: 1.1,
        },
        {
          startFrac: 0.78,
          endFrac: 1.0,
          speed: 1.12,
          zoomStart: 1.08,
          zoomEnd: 1.03,
          shakeAmp: 15,
          shakeDur: 0.36,
          flashAmp: 0.22,
          contrast: 1.08,
          saturation: 1.1,
        },
      ];
    } else {
      trimHead = 0.06;
      if (rawDur >= 4.2) {
        usableEnd = Math.min(rawDur, 3.6);
      }
      segments = [
        {
          startFrac: 0,
          endFrac: 0.32,
          speed: 1.12,
          zoomStart: 1.05,
          zoomEnd: 1.02,
          shakeAmp: 7,
          shakeDur: 0.2,
          contrast: 1.05,
          saturation: 1.07,
        },
        {
          startFrac: 0.32,
          endFrac: 1.0,
          speed: 0.94,
          zoomStart: 1.02,
          zoomEnd: 1.0,
          contrast: 1.05,
          saturation: 1.07,
        },
      ];
    }
  }

  const usableStart = Math.min(trimHead, Math.max(0, usableEnd - 1.2));
  const usableDur = Math.max(0.8, usableEnd - usableStart);
  const filters: string[] = [];
  const concatPairs: string[] = [];

  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    const segStart = usableStart + usableDur * seg.startFrac;
    const segEnd = usableStart + usableDur * seg.endFrac;
    const segSrcDur = Math.max(0.15, segEnd - segStart);
    const segOutDur = Math.max(0.15, segSrcDur / seg.speed);
    const segOutStr = segOutDur.toFixed(3);

    const vParts: string[] = [
      `trim=start=${segStart.toFixed(3)}:end=${segEnd.toFixed(3)}`,
      'setpts=PTS-STARTPTS',
      `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
      'setsar=1',
    ];
    if (seg.speed !== 1) {
      vParts.push(`setpts=(PTS-STARTPTS)/${seg.speed.toFixed(4)}`);
    }
    if (seg.useMinter) {
      // Linear blend avoids OBMC block-warping/ghosting on 2D anime lineart.
      vParts.push(`minterpolate=fps=${fps}:mi_mode=blend`);
    } else {
      vParts.push(`fps=${fps}`);
    }
    // Strictly pad/trim back to exact CFR segment duration to eliminate PTS freezes.
    vParts.push(
      'tpad=stop_mode=clone:stop_duration=0.25',
      `trim=duration=${segOutDur.toFixed(4)}`,
      'setpts=PTS-STARTPTS',
      `fps=${fps}`
    );

    if (seg.shakeAmp && seg.shakeDur) {
      const ampX = Math.max(1, Math.round(seg.shakeAmp));
      const ampY = Math.max(1, Math.round(ampX * 0.72));
      const padX = ampX + 2;
      const padY = ampY + 2;
      const sd = seg.shakeDur.toFixed(2);
      // Scale ONCE to a constant margin (never eval=frame) to eliminate ±1px stair-step shimmer.
      vParts.push(`scale=${width + padX * 2}:${height + padY * 2}`);
      const cropX = `max(0,min(iw-${width},(iw-${width})/2+if(lt(t,${sd}),${ampX}*exp(-10*t)*sin(58*t),0)))`;
      const cropY = `max(0,min(ih-${height},(ih-${height})/2+if(lt(t,${sd}),${ampY}*exp(-10*t)*cos(52*t),0)))`;
      vParts.push(`crop=${width}:${height}:'${cropX}':'${cropY}'`);
      vParts.push('setsar=1');
    }

    if (seg.vignette) {
      const rampDur = Math.min(0.25, segOutDur * 0.35).toFixed(3);
      vParts.push(
        `vignette='PI/2-(PI/2-PI/5.2)*min(1,t/${rampDur})*min(1,max(0,(${segOutStr}-t)/${rampDur}))':eval=frame`
      );
    }

    const contrast = (seg.contrast ?? 1.04).toFixed(2);
    const sat = (seg.saturation ?? 1.05).toFixed(2);
    if (seg.flashAmp && seg.flashAmp > 0) {
      vParts.push(
        `eq=brightness='if(lt(t,0.10),${seg.flashAmp.toFixed(2)}*(1-t/0.10),0)':contrast=${contrast}:saturation=${sat}:eval=frame`
      );
    } else {
      vParts.push(`eq=contrast=${contrast}:saturation=${sat}`);
    }
    vParts.push('settb=1/24000', 'format=yuv420p');
    filters.push(`[0:v]${vParts.join(',')}[mv${s}]`);
    if (info.hasAudio) {
      const aParts: string[] = [
        `atrim=start=${segStart.toFixed(3)}:end=${segEnd.toFixed(3)}`,
        'asetpts=PTS-STARTPTS',
        'aformat=sample_rates=48000:channel_layouts=stereo',
      ];
      if (seg.audioLowpassHz) {
        aParts.push(`lowpass=f=${seg.audioLowpassHz}`);
      }
      if (Math.abs(seg.speed - 1) > 0.01) {
        aParts.push(buildAtempoChain(seg.speed));
      }
      aParts.push(
        `apad=whole_dur=${segOutStr}`,
        `atrim=0:${segOutStr}`,
        'asetpts=PTS-STARTPTS'
      );
      if (s > 0) {
        aParts.push('afade=t=in:st=0:d=0.025');
      }
      if (s < segments.length - 1) {
        aParts.push(`afade=t=out:st=${Math.max(0.01, segOutDur - 0.025).toFixed(3)}:d=0.025`);
      }
      filters.push(`[0:a]${aParts.join(',')}[ma${s}]`);
    } else {
      filters.push(
        `anullsrc=channel_layout=stereo:sample_rate=48000:duration=${segOutStr},asetpts=PTS-STARTPTS[ma${s}]`
      );
    }

    concatPairs.push(`[mv${s}][ma${s}]`);
  }

  filters.push(`${concatPairs.join('')}concat=n=${segments.length}:v=1:a=1[fxv][fxa]`);

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-i',
      clipPath,
      '-filter_complex',
      filters.join(';'),
      '-map',
      '[fxv]',
      '-map',
      '[fxa]',
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '15',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(fps),
      '-fps_mode',
      'cfr',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      outPath,
    ],
    { timeout: 5 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 }
  );

  return outPath;
}

export async function assembleVideosWithFfmpeg(
  input: FfmpegAssembleInput
): Promise<FfmpegAssembleResult> {
  if (!input.clips || input.clips.length === 0) {
    throw new Error('At least one video clip is required for assembly.');
  }

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'gfvs-asm-'));
  try {
    const rawClipPaths = input.clips.map((c) => path.resolve(c));
    const rawProbes = await Promise.all(rawClipPaths.map((clip) => probeMedia(clip)));
    const width = Math.max(...rawProbes.map((p) => p.width));
    const height = Math.max(...rawProbes.map((p) => p.height));
    const fps = rawProbes[0].fps;
    const motionPreset: CanvasAssembleMotionPreset = input.motionPreset ?? 'none';

    const clipPaths: string[] = [];
    const probes: ProbeInfo[] = [];
    for (let i = 0; i < rawClipPaths.length; i++) {
      if (motionPreset !== 'none') {
        const fxOut = path.join(tempDir, `clip_fx_${i}.mp4`);
        const processed = await preprocessClipWithMotionPreset({
          clipPath: rawClipPaths[i],
          outPath: fxOut,
          info: rawProbes[i],
          width,
          height,
          fps,
          preset: motionPreset,
          clipIndex: i,
          clipCount: rawClipPaths.length,
        });
        clipPaths.push(processed);
        probes.push(processed === rawClipPaths[i] ? rawProbes[i] : await probeMedia(processed));
      } else {
        clipPaths.push(rawClipPaths[i]);
        probes.push(rawProbes[i]);
      }
    }

    const trimHeadSec = Math.max(0, Math.min(1.5, input.trimHeadSec ?? 0));
    const trimTailSec = Math.max(0, Math.min(1.5, input.trimTailSec ?? 0));
    const endHoldSec = Math.max(0, Math.min(4, input.endHoldSec ?? 0));
    const transition: CanvasAssembleTransition = input.transition ?? 'none';
    const transitionDuration = input.transitionDuration ?? 0.6;
    const subtitleStyle: CanvasAssembleSubtitleStyle =
      input.subtitleStyle ?? 'none';
    const normalizeLoudness = input.normalizeLoudness === true;
    const removeWatermark = input.removeWatermark === true;

    const clipTrimRanges = probes.map((info) => {
      const rawDur = Math.max(0.1, info.durationSec || 1);
      const canTrim = rawDur > trimHeadSec + trimTailSec + 0.8;
      const start = canTrim ? trimHeadSec : 0;
      const end = canTrim ? rawDur - trimTailSec : rawDur;
      return {
        start,
        end,
        duration: Math.max(0.1, end - start),
      };
    });

    const timeline = computeShotTimeline(
      clipTrimRanges.map((r) => r.duration),
      transition,
      transitionDuration
    );
    const finalTotalDuration = timeline.totalDuration + endHoldSec;

    const hasVoiceLines = Boolean(input.voiceLines && input.voiceLines.length > 0);
    const hasSingleVoiceover = Boolean(!hasVoiceLines && input.voiceover);
    const hasAnyVoiceover = hasVoiceLines || hasSingleVoiceover;

    const clipVolume = clampVolume(
      input.clipVolume,
      hasAnyVoiceover ? 0.35 : 1.0
    );
    const musicVolume = clampVolume(input.musicVolume, 0.22);
    const voiceoverVolume = clampVolume(input.voiceoverVolume, 1.0);
    const duck = input.duck !== false;

    // 1. Optional watermark mask detection (ASCII path in tempDir).
    let maskPath: string | null = null;
    if (removeWatermark && width >= 480 && height >= 360) {
      const samples: Array<{ file: string; at: number; vf: string }> = [];
      const scaleVf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
      const perClip = Math.max(2, Math.ceil(12 / clipPaths.length));
      for (let i = 0; i < clipPaths.length; i++) {
        const range = clipTrimRanges[i];
        for (let j = 0; j < perClip; j++) {
          const frac = (j + 0.5) / perClip;
          samples.push({
            file: clipPaths[i],
            at: range.start + range.duration * frac,
            vf: scaleVf,
          });
        }
      }
      const candidateMask = path.join(tempDir, 'wm_mask.pgm');
      const detected = await detectWatermarkMask(
        samples.slice(0, 16),
        width,
        height,
        candidateMask
      );
      if (detected) {
        maskPath = candidateMask;
      }
    }

    // 2. Prepare trimmed per-shot voice lines & collect subtitle cues.
    const preparedVoiceLines: Array<{
      file: string;
      startSec: number;
      speed: number;
      durationSec: number;
    }> = [];
    const subtitleCues: SubtitleCue[] = [];

    if (hasVoiceLines && input.voiceLines) {
      for (let i = 0; i < input.voiceLines.length; i++) {
        const vl = input.voiceLines[i];
        const trimmedPath = path.join(tempDir, `vl_${i}.wav`);
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-v',
            'error',
            '-i',
            path.resolve(vl.file),
            '-vn',
            '-af',
            'silenceremove=start_periods=1:start_threshold=-42dB:start_silence=0.04,areverse,silenceremove=start_periods=1:start_threshold=-42dB:start_silence=0.05,areverse',
            '-ar',
            '48000',
            '-ac',
            '2',
            trimmedPath,
          ],
          { timeout: 30_000 }
        );
        const spokenDur = await probeAudioDuration(trimmedPath);
        if (spokenDur <= 0.05) continue;
        const speed =
          vl.maxDurationSec && spokenDur > vl.maxDurationSec
            ? Math.min(1.25, spokenDur / vl.maxDurationSec)
            : 1.0;
        const effectiveDur = spokenDur / speed;
        const startSec = Math.max(0, vl.startSec);
        preparedVoiceLines.push({
          file: trimmedPath,
          startSec,
          speed,
          durationSec: effectiveDur,
        });
        if (vl.text && vl.text.trim()) {
          subtitleCues.push({
            start: startSec,
            end: Math.min(finalTotalDuration - 0.15, startSec + effectiveDur + 0.15),
            text: vl.text.trim(),
          });
        }
      }
    } else if (
      hasSingleVoiceover &&
      input.voiceover &&
      input.voiceoverText?.trim() &&
      subtitleStyle !== 'none'
    ) {
      const voDur = await probeAudioDuration(path.resolve(input.voiceover));
      const spanEnd = Math.max(
        1.0,
        Math.min(voDur || finalTotalDuration - 0.4, finalTotalDuration - 0.25)
      );
      const clauses = splitNarrationAcrossShots(
        input.voiceoverText.trim(),
        Math.max(1, Math.min(8, Math.ceil(input.voiceoverText.length / 18)))
      ).filter(Boolean);
      const totalW = clauses.reduce((s, c) => s + charWeight(c), 0) || 1;
      let cursor = 0.2;
      for (const c of clauses) {
        const segDur = ((spanEnd - 0.2) * charWeight(c)) / totalW;
        subtitleCues.push({
          start: cursor,
          end: Math.min(spanEnd, cursor + segDur),
          text: c,
        });
        cursor += segDur;
      }
    }

    // 3. Optional ASS subtitles file (ASCII path in tempDir).
    let assPath: string | null = null;
    if (subtitleStyle !== 'none' && subtitleCues.length > 0) {
      assPath = path.join(tempDir, 'subs.ass');
      await writeFile(
        assPath,
        buildAssSubtitles(subtitleCues, {
          width,
          height,
          style: subtitleStyle,
        }),
        'utf8'
      );
    }

    // 4. Build FFmpeg filtergraph.
    const args: string[] = ['-y'];
    for (const clip of clipPaths) {
      args.push('-i', clip);
    }

    let nextInputIdx = clipPaths.length;
    let musicIndex = -1;
    if (input.music) {
      musicIndex = nextInputIdx++;
      args.push('-stream_loop', '-1', '-i', path.resolve(input.music));
    }

    let singleVoIndex = -1;
    const vlIndices: number[] = [];
    if (preparedVoiceLines.length > 0) {
      for (const vl of preparedVoiceLines) {
        vlIndices.push(nextInputIdx++);
        args.push('-i', vl.file);
      }
    } else if (hasSingleVoiceover && input.voiceover) {
      singleVoIndex = nextInputIdx++;
      args.push('-i', path.resolve(input.voiceover));
    }

    const filters: string[] = [];

    for (let i = 0; i < clipPaths.length; i++) {
      const info = probes[i];
      const range = clipTrimRanges[i];
      const startStr = range.start.toFixed(3);
      const endStr = range.end.toFixed(3);
      const durStr = range.duration.toFixed(3);

      // Uniform timebase (1/24000) and fps guarantee clean xfade joins.
      filters.push(
        `[${i}:v]trim=start=${startStr}:end=${endStr},setpts=PTS-STARTPTS,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fps},settb=1/24000,format=yuv420p[v${i}]`
      );

      if (info.hasAudio) {
        const edgeFade =
          transition === 'none'
            ? `,afade=t=in:st=0:d=0.015,afade=t=out:st=${Math.max(0.02, range.duration - 0.015).toFixed(3)}:d=0.015`
            : '';
        filters.push(
          `[${i}:a]atrim=start=${startStr}:end=${endStr},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS${edgeFade}[a${i}]`
        );
      } else {
        filters.push(
          `anullsrc=channel_layout=stereo:sample_rate=48000:duration=${durStr},asetpts=PTS-STARTPTS[a${i}]`
        );
      }
    }

    // Join video & audio across clips.
    let videoLabel = 'v0';
    let audioLabel = 'a0';
    if (clipPaths.length > 1) {
      if (transition !== 'none') {
        for (let i = 1; i < clipPaths.length; i++) {
          const td = timeline.transitions[i - 1].toFixed(3);
          const off = timeline.offsets[i - 1].toFixed(3);
          const nextV = i === clipPaths.length - 1 ? 'vjoined' : `vx${i}`;
          const nextA = i === clipPaths.length - 1 ? 'ajoined' : `ax${i}`;
          filters.push(
            `[${videoLabel}][v${i}]xfade=transition=${transition}:duration=${td}:offset=${off}[${nextV}]`
          );
          filters.push(
            `[${audioLabel}][a${i}]acrossfade=d=${td}:c1=tri:c2=tri[${nextA}]`
          );
          videoLabel = nextV;
          audioLabel = nextA;
        }
      } else {
        const concatInputs = clipPaths
          .map((_, i) => `[v${i}][a${i}]`)
          .join('');
        filters.push(
          `${concatInputs}concat=n=${clipPaths.length}:v=1:a=1[vjoined][ajoined]`
        );
        videoLabel = 'vjoined';
        audioLabel = 'ajoined';
      }
    }

    // Optional end hold (freeze final frame briefly for smooth outro).
    if (endHoldSec > 0.05) {
      filters.push(
        `[${videoLabel}]tpad=stop_mode=clone:stop_duration=${endHoldSec.toFixed(3)}[vheld]`
      );
      filters.push(
        `[${audioLabel}]apad=whole_dur=${finalTotalDuration.toFixed(3)},atrim=0:${finalTotalDuration.toFixed(3)},asetpts=PTS-STARTPTS[aheld]`
      );
      videoLabel = 'vheld';
      audioLabel = 'aheld';
    }

    // Video post-FX: watermark removal -> ASS subtitles -> intro/outro fade.
    if (maskPath) {
      filters.push(`[${videoLabel}]removelogo=filename=${maskPath}[vnowm]`);
      videoLabel = 'vnowm';
    }
    if (assPath) {
      filters.push(`[${videoLabel}]ass=filename=${assPath}[vsub]`);
      videoLabel = 'vsub';
    }
    if (finalTotalDuration >= 2.0) {
      const fadeInDur = motionPreset !== 'none' ? 0.15 : 0.4;
      const fadeOutDur = endHoldSec > 0.2 ? Math.min(1.0, endHoldSec + 0.25) : 0.6;
      const fadeOutStart = Math.max(0.5, finalTotalDuration - fadeOutDur).toFixed(3);
      filters.push(
        `[${videoLabel}]fade=t=in:st=0:d=${fadeInDur.toFixed(2)},fade=t=out:st=${fadeOutStart}:d=${fadeOutDur.toFixed(3)}[vout]`
      );
    } else {
      filters.push(`[${videoLabel}]null[vout]`);
    }

    // Audio bed: clip ambience + optional BGM music.
    filters.push(`[${audioLabel}]volume=${clipVolume.toFixed(3)}[aclip]`);
    let bedLabel = 'aclip';

    if (musicIndex >= 0) {
      const musicFadeOut = Math.min(1.2, finalTotalDuration * 0.25);
      const musicFadeOutStart = Math.max(
        0.2,
        finalTotalDuration - musicFadeOut
      ).toFixed(3);
      filters.push(
        `[${musicIndex}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${finalTotalDuration.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.8,afade=t=out:st=${musicFadeOutStart}:d=${musicFadeOut.toFixed(3)},volume=${musicVolume.toFixed(3)}[amusic]`
      );
      filters.push(
        `[${bedLabel}][amusic]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[abed]`
      );
      bedLabel = 'abed';
    }

    // Voiceover track (either aligned per-shot lines or single track).
    let mixLabel = bedLabel;
    if (preparedVoiceLines.length > 0) {
      const lineLabels: string[] = [];
      for (let i = 0; i < preparedVoiceLines.length; i++) {
        const vl = preparedVoiceLines[i];
        const delayMs = Math.max(0, Math.round(vl.startSec * 1000));
        const tempo = vl.speed > 1.01 ? `atempo=${vl.speed.toFixed(3)},` : '';
        const lbl = `vln${i}`;
        filters.push(
          `[${vlIndices[i]}:a]${tempo}adelay=${delayMs}|${delayMs},volume=${voiceoverVolume.toFixed(3)}[${lbl}]`
        );
        lineLabels.push(`[${lbl}]`);
      }
      const voCombine =
        lineLabels.length === 1
          ? `${lineLabels[0]}anull`
          : `${lineLabels.join('')}amix=inputs=${lineLabels.length}:duration=longest:dropout_transition=0:normalize=0`;
      filters.push(
        `${voCombine},highpass=f=80,acompressor=threshold=-18dB:ratio=2.5:attack=5:release=120,apad=whole_dur=${finalTotalDuration.toFixed(3)},atrim=0:${finalTotalDuration.toFixed(3)},asetpts=PTS-STARTPTS[avo_raw]`
      );
    } else if (singleVoIndex >= 0) {
      filters.push(
        `[${singleVoIndex}:a]aformat=sample_rates=48000:channel_layouts=stereo,highpass=f=80,acompressor=threshold=-18dB:ratio=2.5:attack=5:release=120,apad=whole_dur=${finalTotalDuration.toFixed(3)},atrim=0:${finalTotalDuration.toFixed(3)},asetpts=PTS-STARTPTS,volume=${voiceoverVolume.toFixed(3)}[avo_raw]`
      );
    }

    if (preparedVoiceLines.length > 0 || singleVoIndex >= 0) {
      if (duck) {
        filters.push(`[avo_raw]asplit=2[avo_sc][avo_mix]`);
        filters.push(
          `[${bedLabel}][avo_sc]sidechaincompress=threshold=0.015:ratio=6:attack=15:release=400[abed_duck]`
        );
        filters.push(
          `[abed_duck][avo_mix]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`
        );
      } else {
        filters.push(
          `[${bedLabel}][avo_raw]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`
        );
      }
      mixLabel = 'aout';
    }

    const masterFilters: string[] = [];
    if (normalizeLoudness) {
      masterFilters.push('loudnorm=I=-14:TP=-1.5:LRA=11');
    }
    masterFilters.push('alimiter=limit=0.95');
    if (finalTotalDuration >= 2.0) {
      const aFadeOutDur = endHoldSec > 0.2 ? Math.min(1.0, endHoldSec + 0.25) : 0.6;
      const aFadeOutStart = Math.max(0.5, finalTotalDuration - aFadeOutDur).toFixed(3);
      masterFilters.push(
        'afade=t=in:st=0:d=0.25',
        `afade=t=out:st=${aFadeOutStart}:d=${aFadeOutDur.toFixed(3)}`
      );
    }
    filters.push(`[${mixLabel}]${masterFilters.join(',')}[afinal]`);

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
      'medium',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(fps),
      '-fps_mode',
      'cfr',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-movflags',
      '+faststart',
      '-t',
      finalTotalDuration.toFixed(3),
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
      watermarkRemoved: Boolean(maskPath),
      subtitlesCount: assPath ? subtitleCues.length : 0,
      voiceLinesAligned: preparedVoiceLines.length,
      transition,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
