import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

import {
  assembleVideosWithFfmpeg,
  computeShotTimeline,
  probeVideoDuration,
  splitNarrationAcrossShots,
  type VoiceLineInput,
} from '@/lib/gflow/ffmpeg-assemble';
import {
  extractGflowErrorMessage,
  type GflowAudioRequest,
  type GflowAuthStatus,
  type GflowCharacter,
  type GflowConfig,
  type GflowImageRequest,
  type GflowJobPayload,
  type GflowMediaOutput,
  type GflowProjectSummary,
  type GflowTaskPollResult,
  type GflowVideoRequest,
  type GflowVoicePreset,
} from '@/lib/gflow/types';

const execFileAsync = promisify(execFile);

export function resolveGflowBinary(configuredPath?: string): string {
  if (configuredPath && configuredPath.trim()) {
    return configuredPath.trim();
  }
  if (process.env.GFLOW_BIN && process.env.GFLOW_BIN.trim()) {
    return process.env.GFLOW_BIN.trim();
  }
  const localUvBin = path.join(os.homedir(), '.local', 'bin', 'gflow');
  if (existsSync(localUvBin)) {
    return localUvBin;
  }
  return 'gflow';
}

export function resolveGflowPython(configuredCliPath?: string): string {
  const bin = resolveGflowBinary(configuredCliPath);
  if (existsSync(bin)) {
    try {
      const header = readFileSync(bin, 'utf8').slice(0, 256);
      const firstLine = header.split(/\r?\n/, 1)[0]?.trim() || '';
      if (firstLine.startsWith('#!')) {
        const shebang = firstLine.slice(2).trim();
        const resolved = shebang.startsWith('/usr/bin/env ')
          ? shebang.slice('/usr/bin/env '.length).trim().split(/\s+/)[0]
          : shebang.split(/\s+/)[0];
        if (resolved && (!path.isAbsolute(resolved) || existsSync(resolved))) {
          return resolved;
        }
      }
    } catch {
      // fall through
    }
  }
  const uvPython = path.join(
    os.homedir(),
    '.local',
    'share',
    'uv',
    'tools',
    'gflow-cli',
    'bin',
    'python3'
  );
  if (existsSync(uvPython)) {
    return uvPython;
  }
  return 'python3';
}

export function buildProjectCreateArgs(
  title: string,
  config: Partial<GflowConfig>
): string[] {
  const args = ['project', 'create', '--title', title];
  if (config.profile) args.push('--profile', config.profile);
  args.push('--json');
  return args;
}

export function parseLastJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to scanning for JSON block after preamble logs
  }

  for (let i = trimmed.indexOf('{'); i !== -1; i = trimmed.indexOf('{', i + 1)) {
    const candidate = trimmed.slice(i);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Keep scanning
    }
  }

  return null;
}

export function buildImageGenerateArgs(
  req: GflowImageRequest,
  config: Partial<GflowConfig>
): string[] {
  const args = ['image', 'generate', req.prompt, '--model', req.model];
  if (req.aspect && req.aspect !== 'auto') {
    args.push('--aspect', req.aspect);
  }
  if (req.model === 'nano3' && req.resolution) {
    args.push('--resolution', req.resolution);
  }
  if (req.thinkingLevel) {
    args.push('--thinking-level', req.thinkingLevel);
  }
  if (req.referenceImages?.length) {
    for (const ref of req.referenceImages) {
      args.push('--ref', ref);
    }
  }
  if (req.referenceEntities?.length) {
    req.referenceEntities.forEach((id, idx) => {
      args.push('--reference-entity', id);
      const name = req.referenceEntityNames?.[idx];
      if (name) {
        args.push('--reference-entity-name', name);
      }
    });
  }
  if (req.projectId) {
    args.push('--project', req.projectId);
  } else if (req.projectName) {
    args.push('--project-name', req.projectName);
  }
  if (config.profile) {
    args.push('--profile', config.profile);
  }
  if (config.browserVisibility && config.browserVisibility !== 'auto') {
    args.push('--browser-visibility', config.browserVisibility);
  }
  args.push('--out-file', req.outFileAbs, '--json');
  return args;
}

export function buildVideoGenerateArgs(
  req: GflowVideoRequest,
  config: Partial<GflowConfig>
): string[] {
  if (req.mode === 'edit') {
    return buildVideoEditArgs(req, config);
  }
  if (req.mode === 'extend') {
    return buildVideoExtendArgs(req, config);
  }

  const hasInitialFrame = Boolean(req.initialFrame);
  const hasEndFrame = Boolean(req.endFrame);
  const hasRefs = Boolean(
    req.referenceImages?.length || req.referenceEntities?.length
  );

  if (hasEndFrame && !hasInitialFrame) {
    throw new Error('End frame requires an initial frame in Google Flow I2V.');
  }

  if (req.mode === 'i2v' && !hasInitialFrame) {
    throw new Error('First-frame (I2V) mode requires an upstream image.');
  }

  if (req.mode === 'r2v' && !hasRefs) {
    throw new Error(
      'Reference (R2V) mode requires reference image(s) or @Character entities.'
    );
  }

  const args = ['video', 'generate', req.prompt, '--model', req.model];
  args.push('--aspect', req.aspect === '9:16' ? '9:16' : '16:9');

  const isOmni = req.model === 'omni-1.2-flash' || req.model === 'omni-1.2';
  const isVeo = req.model === 'veo-lite' || req.model === 'veo-lite-lp';

  if (isOmni && req.resolution) {
    const cliRes = req.resolution === '1080p' ? '720p' : req.resolution;
    args.push('--resolution', cliRes);
  }

  if (typeof req.duration === 'number' && Number.isFinite(req.duration)) {
    let dur = Math.round(req.duration);
    if (isVeo) {
      if (req.mode === 'r2v') {
        dur = 8;
      } else if (![4, 6, 8].includes(dur)) {
        dur = dur <= 5 ? 4 : dur <= 7 ? 6 : 8;
      }
    } else if (isOmni) {
      const maxDur = hasEndFrame ? 10 : 15;
      dur = Math.max(3, Math.min(maxDur, dur));
    }
    args.push('--duration', String(dur));
  } else if (isVeo && req.mode === 'r2v') {
    args.push('--duration', '8');
  }

  // gflow strictly forbids passing --ref together with --initial-frame.
  if (req.mode === 'i2v' || (req.mode !== 'r2v' && hasInitialFrame)) {
    if (req.initialFrame) {
      args.push('--initial-frame', req.initialFrame);
    }
    if (req.endFrame) {
      args.push('--end-frame', req.endFrame);
    }
  } else if (req.mode === 'r2v') {
    const cap = isOmni ? 7 : 3;
    const refs = (req.referenceImages || []).slice(0, cap);
    for (const ref of refs) {
      args.push('--ref', ref);
    }
    if (req.referenceEntities?.length) {
      const remaining = Math.max(0, cap - refs.length);
      req.referenceEntities.slice(0, remaining).forEach((id, idx) => {
        args.push('--reference-entity', id);
        const name = req.referenceEntityNames?.[idx];
        if (name) {
          args.push('--reference-entity-name', name);
        }
      });
    }
  }

  const maxCredits =
    typeof req.maxCredits === 'number'
      ? req.maxCredits
      : typeof config.maxCredits === 'number'
        ? config.maxCredits
        : undefined;
  if (typeof maxCredits === 'number' && Number.isFinite(maxCredits) && maxCredits >= 0) {
    args.push('--max-credits', String(Math.floor(maxCredits)));
  }

  if (req.projectId) {
    args.push('--project', req.projectId);
  } else if (req.projectName) {
    args.push('--project-name', req.projectName);
  }
  if (config.profile) {
    args.push('--profile', config.profile);
  }
  if (config.browserVisibility && config.browserVisibility !== 'auto') {
    args.push('--browser-visibility', config.browserVisibility);
  }

  args.push('--out-file', req.outFileAbs, '--json');
  return args;
}

export function buildVideoEditArgs(
  req: GflowVideoRequest,
  config: Partial<GflowConfig>
): string[] {
  if (!req.sourceVideo) {
    throw new Error('Video edit mode requires an upstream video input.');
  }

  const model =
    req.model === 'omni-1.2-flash' ? 'omni-1.2-flash' : 'omni-1.2';
  const args = ['video', 'edit', req.sourceVideo, req.prompt, '--model', model];

  const isLocalSource =
    path.isAbsolute(req.sourceVideo) || req.sourceVideo.includes(path.sep);
  if (isLocalSource) {
    args.push('--aspect', req.aspect === '9:16' ? '9:16' : '16:9');
    if (req.resolution) {
      args.push('--resolution', req.resolution);
    }
    if (req.referenceImages?.length) {
      for (const ref of req.referenceImages.slice(0, 5)) {
        args.push('--ref', ref);
      }
    }
  }

  const maxCredits =
    typeof req.maxCredits === 'number'
      ? req.maxCredits
      : typeof config.maxCredits === 'number'
        ? config.maxCredits
        : undefined;
  if (typeof maxCredits === 'number' && Number.isFinite(maxCredits) && maxCredits >= 0) {
    args.push('--max-credits', String(Math.floor(maxCredits)));
  }

  if (req.projectId) {
    args.push('--project', req.projectId);
  }
  if (config.profile) {
    args.push('--profile', config.profile);
  }
  args.push('--out-file', req.outFileAbs, '--json');
  return args;
}

export function buildVideoExtendArgs(
  req: GflowVideoRequest,
  config: Partial<GflowConfig>
): string[] {
  if (!req.sourceVideo) {
    throw new Error('Video extend mode requires an upstream video input.');
  }

  const args = ['video', 'extend', req.sourceVideo, req.prompt];

  if (typeof req.duration === 'number' && Number.isFinite(req.duration)) {
    const dur = Math.max(3, Math.min(10, Math.round(req.duration)));
    args.push('--duration', String(dur));
  }

  if (req.referenceImages?.length) {
    for (const ref of req.referenceImages.slice(0, 3)) {
      args.push('--ref', ref);
    }
  }

  const maxCredits =
    typeof req.maxCredits === 'number'
      ? req.maxCredits
      : typeof config.maxCredits === 'number'
        ? config.maxCredits
        : undefined;
  if (typeof maxCredits === 'number' && Number.isFinite(maxCredits) && maxCredits >= 0) {
    args.push('--max-credits', String(Math.floor(maxCredits)));
  }

  if (req.projectId) {
    args.push('--project', req.projectId);
  }
  if (config.profile) {
    args.push('--profile', config.profile);
  }
  if (config.browserVisibility && config.browserVisibility !== 'auto') {
    args.push('--browser-visibility', config.browserVisibility);
  }
  args.push('--out-file', req.outFileAbs, '--json');
  return args;
}

export function buildVoiceTtsArgs(req: GflowAudioRequest): string[] {
  const args = [
    'voice',
    'tts',
    req.text,
    '--provider',
    req.provider,
    '--out-file',
    req.outFileAbs,
  ];
  if (req.voice) {
    args.push('--voice', req.voice);
  }
  if (req.provider === 'edge') {
    if (req.rate) args.push('--rate', req.rate);
    if (req.pitch) args.push('--pitch', req.pitch);
  }
  args.push('--json');
  return args;
}

export function parseMediaOutputFromCliJson(
  payload: Record<string, unknown>,
  fallbackOutFile?: string
): GflowMediaOutput {
  const files: string[] = [];
  const mediaIds: string[] = [];

  if (Array.isArray(payload.images)) {
    for (const item of payload.images) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.local_path === 'string' && rec.local_path.trim()) {
        files.push(rec.local_path.trim());
      }
      if (typeof rec.media_name === 'string' && rec.media_name.trim()) {
        mediaIds.push(rec.media_name.trim());
      }
    }
  }

  if (Array.isArray(payload.files)) {
    for (const f of payload.files) {
      if (typeof f === 'string' && f.trim() && !files.includes(f.trim())) {
        files.push(f.trim());
      }
    }
  }

  for (const key of ['local_path', 'output_file', 'out_file', 'path']) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim() && !files.includes(val.trim())) {
      files.push(val.trim());
    }
  }

  if (files.length === 0 && fallbackOutFile && existsSync(fallbackOutFile)) {
    files.push(fallbackOutFile);
  }

  for (const idKey of ['media_id', 'flow_media_id']) {
    const val = payload[idKey];
    if (typeof val === 'string' && val.trim() && !mediaIds.includes(val.trim())) {
      mediaIds.push(val.trim());
    }
  }

  const projectId =
    typeof payload.project_id === 'string'
      ? payload.project_id
      : typeof payload.flow_project_id === 'string'
        ? payload.flow_project_id
        : null;

  const workflowId =
    typeof payload.workflow_id === 'string'
      ? payload.workflow_id
      : typeof payload.flow_workflow_id === 'string'
        ? payload.flow_workflow_id
        : null;

  const quotedCredits =
    typeof payload.quoted_credits === 'number' ? payload.quoted_credits : null;

  return {
    files,
    mediaIds,
    projectId,
    workflowId,
    quotedCredits,
    warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
  };
}

// ---------------------------------------------------------------------------
// Global per-profile FIFO queue & job store (survives Next.js HMR reloads)
// ---------------------------------------------------------------------------

interface CliJobState {
  taskId: string;
  profileKey: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  output?: GflowMediaOutput;
  error?: string | null;
  statusMessage?: string | null;
  logs: string[];
  proc?: ChildProcess | null;
  cancelled?: boolean;
  createdAt: number;
  updatedAt: number;
}

const globalForCli = globalThis as typeof globalThis & {
  __vedioStudioGflowCliJobs?: Map<string, CliJobState>;
  __vedioStudioGflowCliQueues?: Map<string, Promise<void>>;
};

function getJobMap(): Map<string, CliJobState> {
  if (!globalForCli.__vedioStudioGflowCliJobs) {
    globalForCli.__vedioStudioGflowCliJobs = new Map();
  }
  return globalForCli.__vedioStudioGflowCliJobs;
}

function getProfileQueueMap(): Map<string, Promise<void>> {
  if (!globalForCli.__vedioStudioGflowCliQueues) {
    globalForCli.__vedioStudioGflowCliQueues = new Map();
  }
  return globalForCli.__vedioStudioGflowCliQueues;
}

function appendLog(job: CliJobState, chunk: string) {
  const lines = chunk
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    job.logs.push(line);
    if (job.logs.length > 60) {
      job.logs.shift();
    }
  }
  job.updatedAt = Date.now();
}

export function buildGflowCliEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GFLOW_CLI_AGENT_CENTRIC_COMPOSER:
      process.env.GFLOW_CLI_AGENT_CENTRIC_COMPOSER || '1',
    GFLOW_CLI_LEASE_WAIT_SECONDS:
      process.env.GFLOW_CLI_LEASE_WAIT_SECONDS || '120',
  };
}

function runSpawnedJsonCommand({
  bin,
  args,
  job,
  timeoutMs = 10 * 60 * 1000,
}: {
  bin: string;
  args: string[];
  job: CliJobState;
  timeoutMs?: number;
}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildGflowCliEnv(),
    });
    job.proc = child;

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout.on('data', (buf) => {
      const text = buf.toString('utf8');
      stdout += text;
      appendLog(job, text);
    });

    child.stderr.on('data', (buf) => {
      const text = buf.toString('utf8');
      stderr += text;
      appendLog(job, text);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      job.proc = null;
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      job.proc = null;
      if (timedOut) {
        reject(new Error(`gflow command timed out after ${Math.round(timeoutMs / 1000)}s`));
        return;
      }
      resolve({ code, stdout, stderr });
    });
  });
}

export function enqueueCliJob(
  payload: GflowJobPayload,
  config: GflowConfig
): { taskId: string; status: 'pending' } {
  const taskId = `cli-${randomUUID()}`;
  const profileKey = config.profile || 'default';
  const jobMap = getJobMap();
  for (const [id, existing] of jobMap.entries()) {
    if (
      existing.status !== 'pending' &&
      existing.status !== 'running' &&
      Date.now() - existing.updatedAt > 30 * 60 * 1000
    ) {
      jobMap.delete(id);
    }
  }
  const job: CliJobState = {
    taskId,
    profileKey,
    status: 'pending',
    statusMessage: '已进入本地队列，等待执行…',
    logs: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  getJobMap().set(taskId, job);

  const queues = getProfileQueueMap();
  const prev = queues.get(profileKey) || Promise.resolve();
  const next = prev
    .then(async () => {
      if (job.cancelled) {
        job.status = 'cancelled';
        job.statusMessage = '已取消（尚未提交到 Google Flow，未消耗积分）';
        job.updatedAt = Date.now();
        return;
      }

      job.status = 'running';
      job.statusMessage = '正在通过 gflow CLI 执行…';
      job.updatedAt = Date.now();

      try {
        const bin = resolveGflowBinary(config.cliPath);
        await mkdir(path.dirname(payload.req.outFileAbs), { recursive: true });

        if (payload.kind === 'video' && payload.req.mode === 'assemble') {
          const req = payload.req;
          const clips = req.clips || [];
          const transition = req.transition ?? 'dissolve';
          const transitionDuration = req.transitionDuration ?? 0.6;
          const trimHeadSec = req.trimHeadSec ?? 0;
          const trimTailSec = req.trimTailSec ?? 0;

          const muteVoiceover = req.mixPreset === 'dialogue_original';
          let voiceLines: VoiceLineInput[] = [];
          let ttsDir: string | null = null;
          try {
            if (
              !muteVoiceover &&
              req.voiceoverSync !== 'whole' &&
              req.voiceoverText?.trim() &&
              clips.length >= 2
            ) {
              try {
                const rawDurations = await Promise.all(
                  clips.map((c) => probeVideoDuration(c))
                );
                const keptDurations = rawDurations.map((d) => {
                  const raw = Math.max(0.1, d || 1);
                  const canTrim = raw > trimHeadSec + trimTailSec + 0.8;
                  return canTrim ? raw - trimHeadSec - trimTailSec : raw;
                });
                const timeline = computeShotTimeline(
                  keptDurations,
                  transition,
                  transitionDuration
                );
                const lines = splitNarrationAcrossShots(
                  req.voiceoverText.trim(),
                  clips.length
                );
                const activeCount = lines.filter(Boolean).length;
                if (activeCount > 0) {
                  ttsDir = await mkdtemp(path.join(os.tmpdir(), 'gfvs-vo-'));
                  const built: VoiceLineInput[] = [];
                  let doneCount = 0;
                  for (let i = 0; i < lines.length; i++) {
                    const line = lines[i]?.trim();
                    if (!line) continue;
                    if (job.cancelled) {
                      job.status = 'cancelled';
                      return;
                    }
                    doneCount += 1;
                    job.statusMessage = `正在按分镜合成对齐旁白（${doneCount}/${activeCount}）…`;
                    job.updatedAt = Date.now();
                    const outAudio = path.join(ttsDir, `line-${i}.mp3`);
                    const ttsArgs = buildVoiceTtsArgs({
                      text: line,
                      provider: 'edge',
                      voice: req.voiceoverVoice || 'zh-CN-YunjianNeural',
                      rate: req.voiceoverRate || '+0%',
                      pitch: req.voiceoverPitch || '+0Hz',
                      outFileRelative: `line-${i}.mp3`,
                      outFileAbs: outAudio,
                    });
                    const ttsRes = await runSpawnedJsonCommand({
                      bin,
                      args: ttsArgs,
                      job,
                      timeoutMs: 90_000,
                    });
                    if (ttsRes.code !== 0 || !existsSync(outAudio)) {
                      throw new Error(`分镜 ${i + 1} 旁白合成失败`);
                    }
                    const win = timeline.windows[i];
                    const startSec = win.soloStart + (i === 0 ? 0.35 : 0.2);
                    const maxDurationSec = Math.max(
                      1.2,
                      win.soloEnd - startSec - 0.15
                    );
                    built.push({
                      file: outAudio,
                      startSec,
                      maxDurationSec,
                      text: line,
                    });
                  }
                  voiceLines = built;
                }
              } catch (ttsErr) {
                voiceLines = [];
                appendLog(
                  job,
                  `按分镜合成旁白失败，回退为整段旁白：${
                    ttsErr instanceof Error ? ttsErr.message : String(ttsErr)
                  }`
                );
              }
            }

            if (job.cancelled) {
              job.status = 'cancelled';
              return;
            }

            job.statusMessage =
              '正在执行电影级本地剪辑（转场 / 字幕 / 响度 / 去水印，免积分）…';
            job.updatedAt = Date.now();
            const assembled = await assembleVideosWithFfmpeg({
              clips,
              outFile: req.outFileAbs,
              music: req.music,
              voiceover:
                muteVoiceover || voiceLines.length > 0 ? null : req.voiceover,
              voiceLines:
                !muteVoiceover && voiceLines.length > 0 ? voiceLines : undefined,
              voiceoverText: muteVoiceover ? null : req.voiceoverText,
              subtitleStyle: muteVoiceover ? 'none' : (req.subtitleStyle ?? 'cinema'),
              transition,
              transitionDuration,
              motionPreset: req.motionPreset ?? 'none',
              clipVolume: req.clipVolume,
              musicVolume: req.musicVolume,
              duck: req.duck,
              normalizeLoudness: req.normalizeLoudness ?? true,
              removeWatermark: req.removeWatermark ?? true,
              trimHeadSec,
              trimTailSec,
              endHoldSec: req.endHoldSec ?? 0.8,
            });
            job.output = {
              files: [assembled.outputFile],
              mediaIds: [],
              projectId: null,
              workflowId: null,
              quotedCredits: 0,
              warnings: [],
            };
            const badges = [
              `${assembled.durationSec.toFixed(1)}s`,
              assembled.transition === 'none' ? '硬切' : '柔化转场',
              assembled.voiceLinesAligned > 0
                ? `${assembled.voiceLinesAligned} 镜旁白对齐`
                : null,
              assembled.subtitlesCount > 0 ? '中文字幕' : null,
              assembled.watermarkRemoved ? '已去水印' : null,
              req.normalizeLoudness !== false ? '-14 LUFS' : null,
              '免积分',
            ].filter(Boolean);
            job.status = 'completed';
            job.statusMessage = `成片剪辑完成（${badges.join(' · ')}）`;
            job.updatedAt = Date.now();
            return;
          } finally {
            if (ttsDir) {
              await rm(ttsDir, { recursive: true, force: true }).catch(() => {});
            }
          }
        }

        const args =
          payload.kind === 'image'
            ? buildImageGenerateArgs(payload.req, config)
            : payload.kind === 'video'
              ? buildVideoGenerateArgs(payload.req, config)
              : buildVoiceTtsArgs(payload.req);

        const res = await runSpawnedJsonCommand({
          bin,
          args,
          job,
          timeoutMs: payload.kind === 'audio' ? 2 * 60 * 1000 : 12 * 60 * 1000,
        });

        if (job.cancelled) {
          job.status = 'cancelled';
          job.statusMessage = '已发送取消信号（若 Flow 已受理，请检查项目记录）';
          job.updatedAt = Date.now();
          return;
        }

        const parsed = parseLastJsonObject(res.stdout);
        if (
          res.code !== 0 ||
          !parsed ||
          parsed.status === 'fail' ||
          parsed.status === 'error'
        ) {
          job.status = 'failed';
          job.error = parsed
            ? extractGflowErrorMessage(
                parsed,
                res.stderr.trim() || `gflow exited with code ${res.code}`
              )
            : res.stderr.trim() || `gflow exited with code ${res.code}`;
          job.updatedAt = Date.now();
          return;
        }

        const output = parseMediaOutputFromCliJson(
          parsed,
          payload.req.outFileAbs
        );
        if (output.files.length === 0) {
          job.status = 'failed';
          job.error = 'gflow completed without returning an output file path.';
          job.updatedAt = Date.now();
          return;
        }

        job.output = output;
        job.status = 'completed';
        job.statusMessage = '生成完成';
        job.updatedAt = Date.now();
      } catch (error) {
        if (job.cancelled) {
          job.status = 'cancelled';
          job.statusMessage = '已取消';
        } else {
          job.status = 'failed';
          job.error = error instanceof Error ? error.message : String(error);
        }
        job.updatedAt = Date.now();
      }
    })
    .catch(() => undefined);

  queues.set(profileKey, next);
  return { taskId, status: 'pending' };
}

export function getCliJob(taskId: string): GflowTaskPollResult | null {
  const job = getJobMap().get(taskId);
  if (!job) return null;
  return {
    taskId: job.taskId,
    transport: 'cli',
    status: job.status,
    output: job.output,
    error: job.error,
    statusMessage: job.statusMessage,
    logs: [...job.logs],
  };
}

export function cancelCliJob(taskId: string): boolean {
  const job = getJobMap().get(taskId);
  if (!job) return false;
  if (
    job.status === 'completed' ||
    job.status === 'failed' ||
    job.status === 'cancelled'
  ) {
    return false;
  }

  job.cancelled = true;
  if (job.proc) {
    job.proc.kill('SIGTERM');
    job.statusMessage = '正在取消运行中的 gflow 进程…';
  } else {
    job.status = 'cancelled';
    job.statusMessage = '已从队列取消（未消耗积分）';
  }
  job.updatedAt = Date.now();
  return true;
}

// ---------------------------------------------------------------------------
// Read / management CLI helpers
// ---------------------------------------------------------------------------

export async function cliGetVersion(cliPath?: string): Promise<string | null> {
  try {
    const bin = resolveGflowBinary(cliPath);
    const { stdout } = await execFileAsync(bin, ['--version'], {
      timeout: 5_000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function cliAuthStatus(
  config: GflowConfig,
  includeCredits = false
): Promise<GflowAuthStatus> {
  const bin = resolveGflowBinary(config.cliPath);

  if (includeCredits) {
    const args = ['credits', 'user', '--json'];
    if (config.profile) args.push('--profile', config.profile);
    try {
      const { stdout } = await execFileAsync(bin, args, {
        timeout: 35_000,
        env: buildGflowCliEnv(),
      });
      const parsed = parseLastJsonObject(stdout);
      if (parsed && parsed.status === 'ok') {
        return {
          authenticated: Boolean(parsed.authenticated),
          profile: typeof parsed.profile === 'string' ? parsed.profile : null,
          email: typeof parsed.email === 'string' ? parsed.email : null,
          credits: typeof parsed.credits === 'number' ? parsed.credits : null,
        };
      }
      return {
        authenticated: false,
        profile: config.profile || null,
        email: null,
        credits: null,
        error: extractGflowErrorMessage(parsed, 'Failed to read Flow credits'),
      };
    } catch (error) {
      return {
        authenticated: false,
        profile: config.profile || null,
        email: null,
        credits: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const args = ['auth', 'status'];
  if (config.profile) args.push('--profile', config.profile);
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: 25_000,
      env: buildGflowCliEnv(),
    });
    const combined = `${stdout}\n${stderr}`;
    const emailMatch = combined.match(
      /Flow session verified as\s+([^\s]+\@[^\s.]+(?:\.[^\s.]+)+)/i
    );
    const profileMatch = combined.match(/profile:\s+.*?\/profile_([^\s/]+)/i);
    const authenticated =
      /Flow session verified/i.test(combined) ||
      /authenticated/i.test(combined);
    return {
      authenticated,
      profile: config.profile || profileMatch?.[1] || null,
      email: emailMatch?.[1]?.replace(/\.$/, '') || null,
      credits: null,
    };
  } catch (error) {
    return {
      authenticated: false,
      profile: config.profile || null,
      email: null,
      credits: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function cliSyncProjectsBestEffort(
  config: GflowConfig
): Promise<{
  synced: boolean;
  added: number;
  updated: number;
  remoteCount: number;
  note?: string;
}> {
  const pythonBin = resolveGflowPython(config.cliPath);
  const scriptPath = path.resolve(
    process.cwd(),
    'scripts',
    'gflow-sync-projects.py'
  );
  const args = [scriptPath];
  if (config.profile) args.push('--profile', config.profile);

  try {
    const { stdout } = await execFileAsync(pythonBin, args, {
      timeout: 45_000,
      maxBuffer: 4 * 1024 * 1024,
      env: buildGflowCliEnv(),
    });
    const parsed = parseLastJsonObject(stdout);
    if (parsed && parsed.status === 'ok') {
      return {
        synced: true,
        added: Number(parsed.added || 0),
        updated: Number(parsed.updated || 0),
        remoteCount: Number(parsed.remote_count || 0),
      };
    }
    return {
      synced: false,
      added: 0,
      updated: 0,
      remoteCount: 0,
      note: extractGflowErrorMessage(parsed, 'Remote sync unavailable'),
    };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    const parsed = err.stdout ? parseLastJsonObject(err.stdout) : null;
    return {
      synced: false,
      added: 0,
      updated: 0,
      remoteCount: 0,
      note: parsed
        ? extractGflowErrorMessage(parsed, 'Remote sync unavailable')
        : err.message || 'Remote sync unavailable',
    };
  }
}

export async function cliListProjects(
  config: GflowConfig
): Promise<GflowProjectSummary[]> {
  const bin = resolveGflowBinary(config.cliPath);
  const args = ['project', 'list', '--json'];
  if (config.profile) args.push('--profile', config.profile);

  const { stdout } = await execFileAsync(bin, args, { timeout: 20_000 });
  const parsed = parseLastJsonObject(stdout);
  const projects = Array.isArray(parsed?.projects) ? parsed.projects : [];

  return projects
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object')
    )
    .map((item) => ({
      projectId: String(item.project_id || item.id || ''),
      title: String(item.title || '未命名项目'),
      profile: typeof item.profile === 'string' ? item.profile : null,
      imageCount: Number(item.image_count || 0),
      videoCount: Number(item.video_count || 0),
      createdAt: typeof item.created_at === 'string' ? item.created_at : null,
      url: typeof item.url === 'string' ? item.url : null,
    }))
    .filter((p) => p.projectId);
}

export async function cliCreateProject(
  config: GflowConfig,
  title: string
): Promise<GflowProjectSummary> {
  const bin = resolveGflowBinary(config.cliPath);
  const args = buildProjectCreateArgs(title, config);

  const { stdout } = await execFileAsync(bin, args, {
    timeout: 45_000,
    env: buildGflowCliEnv(),
  });
  const parsed = parseLastJsonObject(stdout);
  if (!parsed || parsed.status === 'fail' || parsed.status === 'error') {
    throw new Error(
      extractGflowErrorMessage(parsed, 'Failed to create Google Flow project')
    );
  }
  const project =
    parsed.project && typeof parsed.project === 'object'
      ? (parsed.project as Record<string, unknown>)
      : parsed;

  return {
    projectId: String(project.project_id || project.id || ''),
    title: String(project.title || title),
    profile: typeof project.profile === 'string' ? project.profile : config.profile || null,
    imageCount: 0,
    videoCount: 0,
    createdAt: new Date().toISOString(),
    url: typeof project.url === 'string' ? project.url : null,
  };
}

export async function cliListCharacters(
  config: GflowConfig,
  projectId: string
): Promise<GflowCharacter[]> {
  const bin = resolveGflowBinary(config.cliPath);
  const args = ['character', 'list', '--project', projectId, '--json'];
  if (config.profile) args.push('--profile', config.profile);

  const { stdout } = await execFileAsync(bin, args, {
    timeout: 60_000,
    env: buildGflowCliEnv(),
  });
  const parsed = parseLastJsonObject(stdout);
  const rawList = Array.isArray(parsed?.characters) ? parsed.characters : [];

  return rawList
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object')
    )
    .map((item) => ({
      entityId: String(item.entity_id || item.id || ''),
      displayName: String(item.display_name || item.name || ''),
      voice: typeof item.voice === 'string' ? item.voice : null,
      personality: typeof item.personality === 'string' ? item.personality : null,
      thumbnailMediaId:
        typeof item.thumbnail_media_id === 'string'
          ? item.thumbnail_media_id
          : null,
      workflowIds: Array.isArray(item.workflow_ids)
        ? item.workflow_ids.filter((v): v is string => typeof v === 'string')
        : [],
    }))
    .filter((c) => c.entityId || c.displayName);
}

export async function cliCreateCharacter(
  config: GflowConfig,
  params: {
    projectId: string;
    name: string;
    imagePath?: string | null;
    facePrompt?: string | null;
    bodyPrompt?: string | null;
    voice?: string | null;
    personality?: string | null;
  }
): Promise<GflowCharacter> {
  const bin = resolveGflowBinary(config.cliPath);
  const args = [
    'character',
    'create',
    '--project',
    params.projectId,
    '--name',
    params.name,
  ];
  if (params.imagePath) {
    args.push('--image', params.imagePath);
  } else if (params.facePrompt) {
    args.push('--face-prompt', params.facePrompt);
    if (params.bodyPrompt) {
      args.push('--body-prompt', params.bodyPrompt);
    }
  } else {
    throw new Error('Provide either an image or a face prompt to create a character.');
  }
  if (params.voice) args.push('--voice', params.voice);
  if (params.personality) args.push('--personality', params.personality);
  if (config.profile) args.push('--profile', config.profile);
  args.push('--json');

  const { stdout } = await execFileAsync(bin, args, {
    timeout: 600_000,
    env: buildGflowCliEnv(),
  });
  const parsed = parseLastJsonObject(stdout);
  if (!parsed || parsed.status === 'fail' || parsed.status === 'error') {
    throw new Error(
      extractGflowErrorMessage(parsed, 'Failed to create character')
    );
  }
  const ch =
    parsed.character && typeof parsed.character === 'object'
      ? (parsed.character as Record<string, unknown>)
      : parsed;

  return {
    entityId: String(ch.entity_id || ch.id || ''),
    displayName: String(ch.display_name || ch.name || params.name),
    voice: typeof ch.voice === 'string' ? ch.voice : params.voice || null,
    personality:
      typeof ch.personality === 'string'
        ? ch.personality
        : params.personality || null,
    thumbnailMediaId:
      typeof ch.thumbnail_media_id === 'string'
        ? ch.thumbnail_media_id
        : null,
    workflowIds: Array.isArray(ch.workflow_ids)
      ? ch.workflow_ids.filter((v): v is string => typeof v === 'string')
      : [],
  };
}

export async function cliListVoices(
  config: GflowConfig
): Promise<GflowVoicePreset[]> {
  const bin = resolveGflowBinary(config.cliPath);
  const { stdout } = await execFileAsync(
    bin,
    ['character', 'voices', '--json'],
    { timeout: 15_000 }
  );
  const parsed = parseLastJsonObject(stdout);
  const voices = Array.isArray(parsed?.voices) ? parsed.voices : [];
  return voices
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object')
    )
    .map((item) => ({
      name: String(item.name || ''),
      description: String(item.description || ''),
      sampleUrl: typeof item.sample_url === 'string' ? item.sample_url : null,
    }))
    .filter((v) => v.name);
}
