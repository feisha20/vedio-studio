import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { assembleVideosWithFfmpeg } from '../lib/gflow/ffmpeg-assemble';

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
