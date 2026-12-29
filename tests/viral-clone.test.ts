import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { config as middlewareConfig } from '../middleware';
import { uploadCanvasMedia } from '../lib/uploads';
import { getCanvasTemplateById, listCanvasTemplateSummaries } from '../lib/canvas-templates';
import { parseSrtToPlainText, validateExternalVideoUrl } from '../lib/video/import-url';
import {
  extractVideoBreakdownFrames,
  formatViralBreakdownText,
  formatViralStrategyNoteHtml,
  parseViralBreakdownResponse,
} from '../lib/video/viral-analyzer';

const execFileAsync = promisify(execFile);

test('viral-clone template is registered with starter reference, strategy, and report nodes', () => {
  const summaries = listCanvasTemplateSummaries();
  assert.ok(summaries.some((t) => t.id === 'viral-clone' && t.badge === '复制爆款'));
  const tpl = getCanvasTemplateById('viral-clone');
  assert.ok(tpl);
  const graph = tpl.buildGraph();
  assert.equal(graph.nodes.length, 3);
  assert.equal(graph.edges.length, 2);
  assert.equal(graph.nodes[0].id, 'ref-viral-video');
  assert.equal(graph.nodes[0].data?.inputMode, 'upload');
  assert.equal(graph.nodes[1].id, 'note-viral-strategy');
  assert.equal(graph.nodes[2].id, 'text-viral-breakdown');
});

test('validateExternalVideoUrl accepts public http/https URLs and blocks private/internal hosts', () => {
  const ok = validateExternalVideoUrl('https://example.com/demo.mp4?v=1');
  assert.equal(ok.hostname, 'example.com');
  assert.throws(() => validateExternalVideoUrl('file:///etc/passwd'));
  assert.throws(() => validateExternalVideoUrl('http://127.0.0.1:8788/api/status'));
  assert.throws(() => validateExternalVideoUrl('http://localhost:3000/test.mp4'));
  assert.throws(() => validateExternalVideoUrl('http://192.168.1.10/video.mp4'));
  assert.throws(() => validateExternalVideoUrl('http://10.0.0.5/video.mp4'));
  assert.throws(() => validateExternalVideoUrl('http://169.254.169.254/latest/meta-data'));
});

test('parseSrtToPlainText strips indices, timestamps, tags, and consecutive duplicates', () => {
  const srt = `1
00:00:00,000 --> 00:00:02,000
<b>前3秒强钩子</b>

2
00:00:02,000 --> 00:00:04,000
前3秒强钩子

3
00:00:04,000 --> 00:00:06,500
点击左下角了解详情
`;
  assert.equal(parseSrtToPlainText(srt), '前3秒强钩子\n点击左下角了解详情');
});

test('extractVideoBreakdownFrames extracts contact sheet and detects hard cut on synthetic video', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vs-viral-test-'));
  try {
    const videoPath = path.join(dir, 'sample.mp4');
    const workDir = path.join(dir, 'frames');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:r=24:d=2',
      '-f', 'lavfi', '-i', 'color=c=orange:s=360x640:r=24:d=2',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map', '[v]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      videoPath,
    ]);

    const extracted = await extractVideoBreakdownFrames(videoPath, workDir);
    assert.equal(extracted.aspectRatio, '9:16');
    assert.ok(extracted.durationSec >= 3.8 && extracted.durationSec <= 4.3);
    assert.ok(extracted.cutTimestamps.length >= 1, `expected cut near 2s, got ${extracted.cutTimestamps}`);
    assert.ok(extracted.framePaths.length >= 3);
    assert.ok(existsSync(extracted.contactSheetPath));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseViralBreakdownResponse and formatters produce structured Chinese report and clone plan', () => {
  const raw = '```json\n' + JSON.stringify({
    analysis: {
      sourceSummary: '国风短片开篇强悬念',
      hookFormula: '前3秒反差冲突开场',
      pacingPattern: '前紧后稳，4镜递进',
      visualStyle: '水墨宣纸质感',
      audioStrategy: '旁白主轨+原片静音',
      cloneTips: ['保留前3秒近景钩子', '中段节奏加速'],
      sourceShots: [
        {
          index: 1,
          timeRange: '00:00-00:05',
          durationSec: 5,
          shotType: '远景推近',
          originalVisual: '风雪中孤影前行',
          originalHookOrLine: '立住悬念',
          cloneAdaptation: '换成小熊猫踏雪拜师',
        },
      ],
    },
    plan: {
      title: '小熊猫拜师学太极',
      visualStyle: '新中式水墨国漫',
      logline: '小熊猫冒雪上山拜师学习太极。',
      voiceoverText: '大雪纷飞，小熊猫踏上竹林石阶，拜见隐世太极宗师。',
      characters: [
        { name: '小熊猫', facePrompt: '水墨国风小熊猫，纯白干净背景' },
      ],
      shots: [
        {
          title: '雪山赴约',
          durationSec: 6,
          characters: ['小熊猫'],
          imagePrompt: '小熊猫踏雪前行',
          videoPrompt: '缓慢推镜',
        },
      ],
    },
  }) + '\n```';

  const parsed = parseViralBreakdownResponse(raw, {
    aspectRatio: '9:16',
    imageResolution: '1K',
    videoResolution: '360p',
  });
  assert.equal(parsed.plan.title, '小熊猫拜师学太极');
  assert.equal(parsed.plan.imageResolution, '1K');
  assert.equal(parsed.plan.videoResolution, '360p');
  assert.equal(parsed.analysis.sourceShots.length, 1);

  const html = formatViralStrategyNoteHtml(parsed.analysis, {
    durationSec: 23,
    aspectRatio: '9:16',
    width: 720,
    height: 1280,
  });
  assert.match(html, /黄金前3秒钩子/);
  assert.match(html, /保留前3秒近景钩子/);

  const report = formatViralBreakdownText(parsed.analysis, parsed.plan);
  assert.match(report, /原片拆解/);
  assert.match(report, /小熊猫拜师学太极/);
});

test('middleware matcher skips upload endpoints to avoid 10MB body truncation', () => {
  const patterns = middlewareConfig.matcher.map((raw) => new RegExp(`^${raw}$`));
  assert.equal(
    patterns.some((re) => re.test('/api/canvas/uploads/videos')),
    false
  );
  assert.equal(
    patterns.some((re) => re.test('/api/uploads/videos')),
    false
  );
  assert.equal(
    patterns.some((re) => re.test('/api/storage/upload-audio')),
    false
  );
  assert.equal(
    patterns.some((re) => re.test('/api/canvas')),
    true
  );
});

test('uploadCanvasMedia accepts application/octet-stream with .mp4 filename and returns durationSec', async () => {
  const form = new FormData();
  const payload = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
  form.append(
    'file',
    new File([payload], 'clip-octet-test.mp4', { type: 'application/octet-stream' })
  );
  form.append('durationSec', '12.345');

  const req = new Request('http://localhost:3000/api/canvas/uploads/videos', {
    method: 'POST',
    body: form,
  });

  const uploaded = await uploadCanvasMedia({
    request: req,
    mediaType: 'video',
    maxSizeBytes: 100 * 1024 * 1024,
  });

  try {
    assert.equal(uploaded.contentType, 'video/mp4');
    assert.equal(uploaded.durationSec, 12.35);
    assert.equal(uploaded.size, payload.byteLength);
    assert.ok(uploaded.localPath && existsSync(uploaded.localPath));
  } finally {
    if (uploaded.localPath) {
      await rm(uploaded.localPath, { force: true });
    }
  }
});
