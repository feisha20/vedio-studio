import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildImageGenerateArgs,
  buildProjectCreateArgs,
  buildVideoEditArgs,
  buildVideoExtendArgs,
  buildVideoGenerateArgs,
  buildVoiceTtsArgs,
  parseLastJsonObject,
  parseMediaOutputFromCliJson,
} from '../lib/gflow/cli-client';
import { matchMentionedCharacters } from '../shared/services/canvas/local-canvas-runner';

test('buildImageGenerateArgs handles nano3 resolution, refs, and entities', () => {
  const args = buildImageGenerateArgs(
    {
      prompt: 'A quiet courtyard at dawn @LinMei',
      model: 'nano3',
      aspect: '16:9',
      resolution: '2k',
      thinkingLevel: 'medium',
      referenceImages: ['/tmp/ref1.png'],
      referenceEntities: ['ent-1'],
      referenceEntityNames: ['LinMei'],
      projectId: 'proj-1',
      outFileRelative: 'generated/c/r.png',
      outFileAbs: '/tmp/out.png',
    },
    { profile: 'miska-feisha20', browserVisibility: 'auto' }
  );

  assert.deepEqual(args, [
    'image',
    'generate',
    'A quiet courtyard at dawn @LinMei',
    '--model',
    'nano3',
    '--aspect',
    '16:9',
    '--resolution',
    '2k',
    '--thinking-level',
    'medium',
    '--ref',
    '/tmp/ref1.png',
    '--reference-entity',
    'ent-1',
    '--reference-entity-name',
    'LinMei',
    '--project',
    'proj-1',
    '--profile',
    'miska-feisha20',
    '--out-file',
    '/tmp/out.png',
    '--json',
  ]);
});

test('buildVideoGenerateArgs supports i2v first+last frame and caps omni duration at 10s', () => {
  const args = buildVideoGenerateArgs(
    {
      mode: 'i2v',
      prompt: 'smooth dusk transition',
      model: 'omni-1.2-flash',
      aspect: '16:9',
      duration: 14, // must clamp to 10 with endFrame
      resolution: '720p',
      initialFrame: '/tmp/start.png',
      endFrame: '/tmp/end.png',
      maxCredits: 30,
      outFileRelative: 'generated/c/v.mp4',
      outFileAbs: '/tmp/v.mp4',
    },
    {}
  );

  assert.ok(args.includes('--initial-frame'));
  assert.ok(args.includes('--end-frame'));
  assert.ok(!args.includes('--ref'));
  const durIdx = args.indexOf('--duration');
  assert.equal(args[durIdx + 1], '10');
  const capIdx = args.indexOf('--max-credits');
  assert.equal(args[capIdx + 1], '30');
});

test('buildVideoGenerateArgs omits --resolution on veo-lite and snaps r2v duration to 8s', () => {
  const args = buildVideoGenerateArgs(
    {
      mode: 'r2v',
      prompt: 'character walking',
      model: 'veo-lite',
      aspect: '9:16',
      duration: 6,
      resolution: '720p',
      referenceImages: ['/tmp/a.png', '/tmp/b.png'],
      outFileRelative: 'generated/c/v2.mp4',
      outFileAbs: '/tmp/v2.mp4',
    },
    { maxCredits: 15 }
  );

  assert.ok(!args.includes('--resolution'));
  assert.ok(!args.includes('--initial-frame'));
  const durIdx = args.indexOf('--duration');
  assert.equal(args[durIdx + 1], '8');
  assert.equal(args.filter((a) => a === '--ref').length, 2);
});

test('buildVideoGenerateArgs rejects endFrame without initialFrame', () => {
  assert.throws(() =>
    buildVideoGenerateArgs(
      {
        mode: 't2v',
        prompt: 'test',
        model: 'omni-1.2-flash',
        aspect: '16:9',
        endFrame: '/tmp/end.png',
        outFileRelative: 'generated/c/v.mp4',
        outFileAbs: '/tmp/v.mp4',
      },
      {}
    )
  );
});

test('buildVideoEditArgs, buildVideoExtendArgs, and buildVoiceTtsArgs format flags accurately', () => {
  const editArgs = buildVideoEditArgs(
    {
      mode: 'edit',
      sourceVideo: '/tmp/src.mp4',
      prompt: 'watercolor style',
      model: 'omni-1.2',
      aspect: '16:9',
      resolution: '720p',
      referenceImages: ['/tmp/style.png'],
      maxCredits: 25,
      outFileRelative: 'generated/c/e.mp4',
      outFileAbs: '/tmp/e.mp4',
    },
    {}
  );
  assert.equal(editArgs[0], 'video');
  assert.equal(editArgs[1], 'edit');
  assert.equal(editArgs[2], '/tmp/src.mp4');
  assert.ok(editArgs.includes('--ref'));

  const extArgs = buildVideoExtendArgs(
    {
      mode: 'extend',
      sourceVideo: '/tmp/src.mp4',
      prompt: 'continue panning',
      model: 'omni-1.2-flash',
      aspect: '16:9',
      duration: 15, // clamped to 10
      outFileRelative: 'generated/c/x.mp4',
      outFileAbs: '/tmp/x.mp4',
    },
    {}
  );
  assert.equal(extArgs[1], 'extend');
  assert.equal(extArgs[extArgs.indexOf('--duration') + 1], '10');

  const ttsArgs = buildVoiceTtsArgs({
    text: '你好世界',
    provider: 'edge',
    voice: 'zh-CN-XiaoxiaoNeural',
    rate: '+0%',
    pitch: '+0Hz',
    outFileRelative: 'generated/c/a.mp3',
    outFileAbs: '/tmp/a.mp3',
  });
  assert.deepEqual(ttsArgs.slice(0, 6), [
    'voice',
    'tts',
    '你好世界',
    '--provider',
    'edge',
    '--out-file',
  ]);
});

test('parseLastJsonObject and parseMediaOutputFromCliJson handle preamble logs', () => {
  const noisy = `INFO starting browser\n{\n  "status": "ok",\n  "project_id": "p-123",\n  "images": [{ "local_path": "/tmp/img.png", "media_name": "m-456" }]\n}`;
  const parsed = parseLastJsonObject(noisy);
  assert.ok(parsed);
  const out = parseMediaOutputFromCliJson(parsed);
  assert.deepEqual(out.files, ['/tmp/img.png']);
  assert.deepEqual(out.mediaIds, ['m-456']);
  assert.equal(out.projectId, 'p-123');
});

test('buildProjectCreateArgs passes --title flag instead of positional arg', () => {
  assert.deepEqual(
    buildProjectCreateArgs('品牌宣传片', { profile: 'miska-feisha20' }),
    ['project', 'create', '--title', '品牌宣传片', '--profile', 'miska-feisha20', '--json']
  );
});

test('matchMentionedCharacters resolves @Name tokens uniquely and ignores unmatched mentions', () => {
  const result = matchMentionedCharacters('镜头中 @诸葛亮 与 @周瑜 对坐论兵，@诸葛亮 轻摇羽扇，@曹操 不在列表', [
    {
      entityId: 'ent-zgl',
      displayName: '诸葛亮',
      voice: null,
      personality: null,
      thumbnailMediaId: null,
      workflowIds: [],
    },
    {
      entityId: 'ent-zy',
      displayName: '周瑜',
      voice: null,
      personality: null,
      thumbnailMediaId: null,
      workflowIds: [],
    },
  ]);
  assert.deepEqual(result, {
    referenceEntities: ['ent-zgl', 'ent-zy'],
    referenceEntityNames: ['诸葛亮', '周瑜'],
  });
});
