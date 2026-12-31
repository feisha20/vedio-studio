import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  assembleVideosWithFfmpeg,
  buildAssSubtitles,
  buildAtempoChain,
  computeShotTimeline,
  splitNarrationAcrossShots,
} from '../lib/gflow/ffmpeg-assemble';
import { normalizeCanvasAssembleOptions } from '../shared/lib/canvas/types';
import { mergeCharacterEntityRefs } from '../shared/services/canvas/local-canvas-runner';

const execFileAsync = promisify(execFile);

test('assembleVideosWithFfmpeg merges 2 synthetic clips + voiceover with ducking (0 credits)', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vs-ffmpeg-test-'));
  try {
    const clipA = path.join(dir, 'a.mp4');
    const clipB = path.join(dir, 'b.mp4');
    const vo = path.join(dir, 'vo.wav');
    const out = path.join(dir, 'final.mp4');

    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=1',
      '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      clipA,
    ]);

    // Second clip intentionally has NO audio stream to test silent-track synthesis.
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      clipB,
    ]);

    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-ar', '44100', '-ac', '2',
      vo,
    ]);

    const res = await assembleVideosWithFfmpeg({
      clips: [clipA, clipB],
      voiceover: vo,
      outFile: out,
      duck: true,
    });

    assert.ok(res.bytes > 0);
    assert.equal(res.clipsCount, 2);
    assert.equal(res.width, 320);
    assert.equal(res.height, 180);
    assert.ok(res.durationSec >= 1.8 && res.durationSec <= 2.3);

    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-print_format', 'json',
      '-show_streams',
      out,
    ]);
    const info = JSON.parse(stdout) as { streams: Array<{ codec_type: string }> };
    assert.ok(info.streams.some((s) => s.codec_type === 'video'));
    assert.ok(info.streams.some((s) => s.codec_type === 'audio'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('splitNarrationAcrossShots distributes Chinese narration evenly across shots', () => {
  const narration =
    '建安十二年，风雪漫卷隆中。刘备不辞严寒，三度亲往卧龙岗，只为求见隐士诸葛亮。阶前肃立良久，终得草堂相晤，一席隆中对策，自此三分天下定乾坤。';
  const parts = splitNarrationAcrossShots(narration, 4);
  assert.equal(parts.length, 4);
  for (const part of parts) {
    assert.ok(part.length > 0, 'each shot should receive narration');
  }
  assert.equal(parts.join(''), narration);

  const single = splitNarrationAcrossShots('一句旁白。', 1);
  assert.deepEqual(single, ['一句旁白。']);
});

test('computeShotTimeline and buildAssSubtitles produce exact transition offsets and ASS script', () => {
  const tl = computeShotTimeline([6, 6, 6, 6], 'dissolve', 0.6);
  assert.deepEqual(tl.transitions, [0.6, 0.6, 0.6]);
  assert.ok(Math.abs(tl.offsets[0] - 5.4) < 1e-6);
  assert.ok(Math.abs(tl.offsets[1] - 10.8) < 1e-6);
  assert.ok(Math.abs(tl.offsets[2] - 16.2) < 1e-6);
  assert.ok(Math.abs(tl.totalDuration - 22.2) < 1e-6);
  assert.equal(tl.windows.length, 4);

  const ass = buildAssSubtitles(
    [
      { start: 0.3, end: 4.5, text: '建安十二年，风雪漫卷隆中。' },
      { start: 5.8, end: 10.2, text: '刘备不辞严寒，三度亲往卧龙岗。' },
    ],
    { width: 1280, height: 720, style: 'cinema' }
  );
  assert.match(ass, /Songti SC/);
  assert.match(ass, /PlayResX: 1280/);
  assert.match(ass, /建安十二年，风雪漫卷隆中/);
  assert.doesNotMatch(ass, /隆中。/);
});

test('assembleVideosWithFfmpeg supports dissolve xfade, aligned voiceLines, cinema subtitles, music, endHold, and loudnorm', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vs-ffmpeg-pro-'));
  try {
    const clipA = path.join(dir, 'a.mp4');
    const clipB = path.join(dir, 'b.mp4');
    const vl1 = path.join(dir, 'vl1.wav');
    const vl2 = path.join(dir, 'vl2.wav');
    const bgm = path.join(dir, 'bgm.wav');
    const out = path.join(dir, 'master.mp4');

    for (const [file, color] of [
      [clipA, '0x1e293b'],
      [clipB, '0x475569'],
    ]) {
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', `color=c=${color}:s=640x360:r=24:d=3`,
        '-f', 'lavfi', '-i', 'sine=frequency=180:duration=3.04',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        file,
      ]);
    }
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-ar', '48000', '-ac', '2', vl1,
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=523:duration=1.2', '-ar', '48000', '-ac', '2', vl2,
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2.0', '-ar', '48000', '-ac', '2', bgm,
    ]);

    const res = await assembleVideosWithFfmpeg({
      clips: [clipA, clipB],
      music: bgm,
      musicVolume: 0.2,
      voiceLines: [
        { file: vl1, startSec: 0.3, maxDurationSec: 2.2, text: '风雪漫卷隆中。' },
        { file: vl2, startSec: 2.9, maxDurationSec: 2.2, text: '终得草堂相晤。' },
      ],
      subtitleStyle: 'cinema',
      transition: 'dissolve',
      transitionDuration: 0.6,
      clipVolume: 0.3,
      duck: true,
      normalizeLoudness: true,
      endHoldSec: 0.4,
      outFile: out,
    });

    assert.ok(res.bytes > 0);
    assert.equal(res.transition, 'dissolve');
    assert.equal(res.voiceLinesAligned, 2);
    assert.equal(res.subtitlesCount, 2);
    // 3 + 3 - 0.6 + 0.4 = 5.8s
    assert.ok(res.durationSec >= 5.5 && res.durationSec <= 6.2, `unexpected duration ${res.durationSec}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildAtempoChain keeps every stage inside [0.5, 2.0] with exact composite speed', () => {
  for (const speed of [0.22, 0.45, 0.88, 1.0, 1.32, 2.4, 3.5]) {
    const chain = buildAtempoChain(speed);
    const factors = chain.split(',').map((seg) => {
      const m = seg.match(/^atempo=([0-9.]+)$/);
      assert.ok(m, `invalid atempo segment: ${seg}`);
      const val = Number(m[1]);
      assert.ok(val >= 0.5 && val <= 2.0, `atempo out of range [0.5,2.0]: ${val}`);
      return val;
    });
    const product = factors.reduce((a, b) => a * b, 1);
    assert.ok(Math.abs(product - speed) < 0.02, `speed ${speed} != product ${product}`);
  }
});

test('normalizeCanvasAssembleOptions supports action transitions, fast durations, and bullet-time preset', () => {
  const opts = normalizeCanvasAssembleOptions({
    transition: 'fadewhite',
    transitionDuration: 0.15,
    motionPreset: 'bullet_time_climax',
  });
  assert.equal(opts.transition, 'fadewhite');
  assert.equal(opts.transitionDuration, 0.15);
  assert.equal(opts.motionPreset, 'bullet_time_climax');

  for (const tr of ['wipeleft', 'slideleft', 'zoomin'] as const) {
    assert.equal(normalizeCanvasAssembleOptions({ transition: tr }).transition, tr);
  }
});

test('mergeCharacterEntityRefs ignores synthetic local:* ids while keeping real Flow entity ids', () => {
  const merged = mergeCharacterEntityRefs({
    connectedCharacters: [
      { nodeId: 'ch-1', characterName: '樱木花道', entityId: 'local:樱木花道', avatarUrl: '/api/media/output/a.png', avatarLocalPath: '/tmp/a.png' },
      { nodeId: 'ch-2', characterName: '流川枫', entityId: 'ent-real-123', avatarUrl: null, avatarLocalPath: null },
    ],
    prompt: '@樱木花道 暴扣',
    projectCharacters: [],
  });
  assert.deepEqual(merged.referenceEntities, ['ent-real-123']);
  assert.deepEqual(merged.referenceEntityNames, ['流川枫']);
});

test('assembleVideosWithFfmpeg runs bullet_time_climax + fadewhite end-to-end without SAR or filter errors', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vs-ffmpeg-bt-'));
  try {
    const clips = [path.join(dir, 'c1.mp4'), path.join(dir, 'c2.mp4'), path.join(dir, 'c3.mp4')];
    for (let i = 0; i < clips.length; i++) {
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=2`,
        '-f', 'lavfi', '-i', `sine=frequency=${220 + i * 110}:duration=2`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        clips[i],
      ]);
    }
    const out = path.join(dir, 'bt_master.mp4');
    const res = await assembleVideosWithFfmpeg({
      clips,
      outFile: out,
      transition: 'fadewhite',
      transitionDuration: 0.18,
      motionPreset: 'bullet_time_climax',
      clipVolume: 1,
      normalizeLoudness: true,
      removeWatermark: false,
      endHoldSec: 0.3,
    });
    assert.ok(res.bytes > 0);
    assert.equal(res.width, 640);
    assert.equal(res.height, 360);
    assert.ok(res.durationSec >= 4.5, `unexpected duration ${res.durationSec}`);

    // Strictly verify constant 24fps frame spacing (no minterpolate PTS freezes)
    const { stdout: ptsRaw } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'frame=best_effort_timestamp_time',
      '-of', 'csv=p=0',
      out,
    ]);
    const pts = ptsRaw
      .trim()
      .split(/\r?\n/)
      .map((line) => Number(line.trim().replace(/,$/, '')))
      .filter((n) => Number.isFinite(n));
    assert.ok(pts.length >= 100, `too few frames: ${pts.length}`);
    for (let i = 1; i < pts.length; i++) {
      const dtMs = (pts[i] - pts[i - 1]) * 1000;
      assert.ok(
        Math.abs(dtMs - 1000 / 24) < 2.0,
        `non-CFR frame gap at frame ${i}: ${dtMs.toFixed(2)}ms`
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
