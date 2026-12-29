import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cancelCharacterAsyncTask,
  pollCharacterAsyncTask,
  startCharacterAsyncTask,
} from '../lib/gflow/character-tasks';
import {
  enrichCharactersWithCachedThumbnails,
  findCachedCharacterThumbnail,
} from '../lib/gflow/character-thumbnails';
import {
  isGflowProfileLockedError,
  retryOnProfileLock,
  withGflowProfileLock,
} from '../lib/gflow/client';

import {
  buildGflowCliEnv,
  buildImageGenerateArgs,
  buildProjectCreateArgs,
  buildVideoEditArgs,
  buildVideoExtendArgs,
  buildVideoGenerateArgs,
  buildVoiceTtsArgs,
  parseLastJsonObject,
  parseMediaOutputFromCliJson,
} from '../lib/gflow/cli-client';
import {
  buildCanvasNodeTaskDescriptor,
  buildCharacterTurnaroundPrompt,
  ensureCleanCharacterPrompt,
  resolveCanvasNodeInputs,
} from '../shared/lib/canvas/execution';
import {
  applyCanvasNodePatchToData,
  createDefaultCanvasNodeData,
  normalizeCanvasNodeData,
  type SerializedCanvasGraph,
} from '../shared/lib/canvas/types';
import {
  matchMentionedCharacters,
  mergeCharacterEntityRefs,
} from '../shared/services/canvas/local-canvas-runner';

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

test('character node normalizes, patches, resolves upstream/downstream inputs, and merges entity refs', () => {
  const defaults = createDefaultCanvasNodeData('character', 'zh');
  assert.equal(defaults.nodeType, 'character');
  assert.equal(defaults.characterMode, 'create');

  const normalized = normalizeCanvasNodeData('character', {
    title: '@诸葛亮',
    characterMode: 'existing',
    characterName: '诸葛亮',
    entityId: 'ent-zgl',
    prompt: '素白八卦道袍，手持白羽扇',
  });
  assert.equal(normalized.nodeType, 'character');
  const patched = applyCanvasNodePatchToData(normalized, {
    status: 'success',
    voice: 'Puck',
    thumbnailMediaId: 'thumb-1',
  });
  assert.equal(patched.nodeType, 'character');
  assert.equal(patched.voice, 'Puck');
  assert.equal(patched.thumbnailMediaId, 'thumb-1');

  const graph: SerializedCanvasGraph = {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      {
        id: 'txt-bio',
        type: 'text',
        position: { x: 0, y: 0 },
        data: { title: '人设', plainText: '2.5头身Q版国风军师' },
      },
      {
        id: 'img-avatar',
        type: 'image',
        position: { x: 0, y: 120 },
        data: {
          title: '定妆照',
          image: { url: '/api/media/local/a.png', source: 'uploaded', localPath: '/tmp/a.png' },
        },
      },
      {
        id: 'char-1',
        type: 'character',
        position: { x: 300, y: 0 },
        data: {
          title: '@诸葛亮',
          characterMode: 'create',
          characterName: '诸葛亮',
          entityId: 'ent-zgl',
          prompt: '素白八卦道袍',
        },
      },
      {
        id: 'char-unlinked',
        type: 'character',
        position: { x: 300, y: 160 },
        data: {
          title: '@周瑜',
          characterMode: 'existing',
          characterName: '周瑜',
          prompt: '绯红战甲',
        },
      },
      {
        id: 'img-s1',
        type: 'image',
        position: { x: 640, y: 0 },
        data: { title: '分镜1', prompt: '军帐议事，画面中无文字' },
      },
      {
        id: 'txt-script',
        type: 'text',
        position: { x: 640, y: 160 },
        data: { title: '分镜文案', prompt: '写出开场台词' },
      },
      {
        id: 'vid-bad',
        type: 'video',
        position: { x: 0, y: 260 },
        data: {
          title: '源视频',
          video: { url: '/api/media/local/v.mp4', source: 'uploaded' },
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'txt-bio', target: 'char-1' },
      { id: 'e2', source: 'img-avatar', target: 'char-1' },
      { id: 'e3', source: 'char-1', target: 'img-s1' },
      { id: 'e4', source: 'char-unlinked', target: 'img-s1' },
      { id: 'e5', source: 'char-1', target: 'txt-script' },
      { id: 'e6', source: 'vid-bad', target: 'char-unlinked' },
    ],
  };

  // Upstream text + image -> character create descriptor keeps its own prompt clean
  const charDesc = buildCanvasNodeTaskDescriptor(graph, 'char-1');
  assert.ok('kind' in charDesc && charDesc.kind === 'character');
  assert.equal(charDesc.characterName, '诸葛亮');
  assert.equal(charDesc.avatarImage?.url, '/api/media/local/a.png');
  assert.equal(charDesc.prompt, '素白八卦道袍');

  // Empty-prompt character node inherits upstream text cleanly
  const inheritedGraph: SerializedCanvasGraph = {
    ...graph,
    nodes: [
      ...graph.nodes,
      {
        id: 'char-empty',
        type: 'character',
        position: { x: 300, y: 320 },
        data: {
          title: '@新角色',
          characterMode: 'create',
          characterName: '新角色',
          prompt: '',
        },
      },
    ],
    edges: [
      ...graph.edges,
      { id: 'e-inherit', source: 'txt-bio', target: 'char-empty' },
    ],
  };
  const emptyCharDesc = buildCanvasNodeTaskDescriptor(inheritedGraph, 'char-empty');
  assert.ok('kind' in emptyCharDesc && emptyCharDesc.kind === 'character');
  assert.match(emptyCharDesc.prompt, /2\.5头身Q版国风军师/);
  assert.match(emptyCharDesc.prompt, /纯白干净无杂物背景/);

  // Video -> character is rejected
  const badDesc = buildCanvasNodeTaskDescriptor(graph, 'char-unlinked');
  assert.ok('ok' in badDesc && badDesc.ok === false && badDesc.code === 'unsupported_input_type');

  // Character -> image populates characterInputs WITHOUT polluting textInputs
  const imgInputs = resolveCanvasNodeInputs(graph, 'img-s1');
  assert.equal(imgInputs.characterInputs.length, 2);
  assert.equal(imgInputs.textInputs.length, 0);

  // Character -> text injects readable summary into textInputs
  const txtInputs = resolveCanvasNodeInputs(graph, 'txt-script');
  assert.equal(txtInputs.textInputs.length, 1);
  assert.match(txtInputs.textInputs[0].text, /@诸葛亮/);

  // Merge connected characters + @mentions with deduplication
  const merged = mergeCharacterEntityRefs({
    connectedCharacters: imgInputs.characterInputs,
    prompt: '远景 @诸葛亮 与 @曹操 对望',
    projectCharacters: [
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
      {
        entityId: 'ent-cc',
        displayName: '曹操',
        voice: null,
        personality: null,
        thumbnailMediaId: null,
        workflowIds: [],
      },
    ],
  });
  assert.deepEqual(merged, {
    referenceEntities: ['ent-zgl', 'ent-zy', 'ent-cc'],
    referenceEntityNames: ['诸葛亮', '周瑜', '曹操'],
  });
});

test('character thumbnail cache lookup enriches characters safely', () => {
  const projId = '_unit_test_char_thumb_proj';
  const entityId = 'ent-test-001';
  const dir = path.resolve(process.cwd(), 'data', 'media', 'characters', projId);
  const filePath = path.join(dir, `${entityId}.jpg`);

  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(filePath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    assert.ok(existsSync(filePath));

    const found = findCachedCharacterThumbnail(projId, entityId);
    assert.ok(found);
    assert.equal(found.url, `/api/media/local/characters/${projId}/${entityId}.jpg`);

    const enriched = enrichCharactersWithCachedThumbnails(projId, [
      {
        entityId,
        displayName: '测试角色',
        voice: null,
        personality: null,
        thumbnailMediaId: null,
        workflowIds: [],
      },
    ]);
    assert.equal(
      enriched[0].thumbnailUrl,
      `/api/media/local/characters/${projId}/${entityId}.jpg`
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('withGflowProfileLock serializes same-profile calls, recovers on error, and allows distinct profiles', async () => {
  const events: string[] = [];
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const p1 = withGflowProfileLock('test-prof-a', async () => {
    events.push('a1-start');
    await delay(25);
    events.push('a1-end');
    return 'a1';
  });

  const p2 = withGflowProfileLock('test-prof-a', async () => {
    events.push('a2-start');
    throw new Error('boom');
  }).catch((err: Error) => err.message);

  const p3 = withGflowProfileLock('TEST-PROF-A', async () => {
    events.push('a3-start');
    await delay(10);
    events.push('a3-end');
    return 'a3';
  });

  let bStartedDuringA1 = false;
  const pb = withGflowProfileLock('test-prof-b', async () => {
    bStartedDuringA1 = events.includes('a1-start') && !events.includes('a1-end');
    await delay(5);
    return 'b';
  });

  const [r1, r2, r3, rb] = await Promise.all([p1, p2, p3, pb]);
  assert.equal(r1, 'a1');
  assert.equal(r2, 'boom');
  assert.equal(r3, 'a3');
  assert.equal(rb, 'b');
  assert.equal(bStartedDuringA1, true);
  assert.deepEqual(events, [
    'a1-start',
    'a1-end',
    'a2-start',
    'a3-start',
    'a3-end',
  ]);
});

test('isGflowProfileLockedError and retryOnProfileLock handle transient locks only', async () => {
  assert.equal(
    isGflowProfileLockedError(
      'Profile locked: profile /tmp/p is locked (already held in this process)'
    ),
    true
  );
  assert.equal(isGflowProfileLockedError('invalid prompt'), false);

  let lockAttempts = 0;
  const ok = await retryOnProfileLock(
    async () => {
      lockAttempts += 1;
      if (lockAttempts < 3) {
        throw new Error(
          'Profile locked: profile /tmp/p is locked (already held in this process)'
        );
      }
      return 'recovered';
    },
    { maxAttempts: 4, delaysMs: [5, 5, 5] }
  );
  assert.equal(ok, 'recovered');
  assert.equal(lockAttempts, 3);

  let nonLockAttempts = 0;
  await assert.rejects(
    () =>
      retryOnProfileLock(
        async () => {
          nonLockAttempts += 1;
          throw new Error('bad request');
        },
        { maxAttempts: 4, delaysMs: [5, 5, 5] }
      ),
    /bad request/
  );
  assert.equal(nonLockAttempts, 1);
});

test('buildGflowCliEnv provides default lease wait and agent-centric composer flags', () => {
  const prevWait = process.env.GFLOW_CLI_LEASE_WAIT_SECONDS;
  const prevComposer = process.env.GFLOW_CLI_AGENT_CENTRIC_COMPOSER;
  try {
    delete process.env.GFLOW_CLI_LEASE_WAIT_SECONDS;
    delete process.env.GFLOW_CLI_AGENT_CENTRIC_COMPOSER;
    const env = buildGflowCliEnv();
    assert.equal(env.GFLOW_CLI_LEASE_WAIT_SECONDS, '120');
    assert.equal(env.GFLOW_CLI_AGENT_CENTRIC_COMPOSER, '1');
  } finally {
    if (prevWait === undefined) delete process.env.GFLOW_CLI_LEASE_WAIT_SECONDS;
    else process.env.GFLOW_CLI_LEASE_WAIT_SECONDS = prevWait;
    if (prevComposer === undefined) delete process.env.GFLOW_CLI_AGENT_CENTRIC_COMPOSER;
    else process.env.GFLOW_CLI_AGENT_CENTRIC_COMPOSER = prevComposer;
  }
});

test('character async tasks transition cleanly across completed, failed, and canceled states', async () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const okTask = startCharacterAsyncTask(async ({ setStatusMessage }) => {
    setStatusMessage('checking');
    await sleep(10);
    return {
      entityId: 'ent-ok',
      displayName: '测试角',
      voice: null,
      personality: null,
      thumbnailMediaId: null,
      workflowIds: [],
    };
  });
  assert.equal(pollCharacterAsyncTask(okTask.taskId)?.status, 'running');
  await sleep(30);
  const done = pollCharacterAsyncTask(okTask.taskId);
  assert.equal(done?.status, 'completed');
  assert.equal(done?.character?.entityId, 'ent-ok');

  const failTask = startCharacterAsyncTask(async () => {
    await sleep(10);
    throw new Error('create failed');
  });
  await sleep(30);
  const failed = pollCharacterAsyncTask(failTask.taskId);
  assert.equal(failed?.status, 'failed');
  assert.match(failed?.error || '', /create failed/);

  const cancelTask = startCharacterAsyncTask(async () => {
    await sleep(40);
    return {
      entityId: 'ent-cancel',
      displayName: '取消角',
      voice: null,
      personality: null,
      thumbnailMediaId: null,
      workflowIds: [],
    };
  });
  assert.equal(cancelCharacterAsyncTask(cancelTask.taskId), true);
  await sleep(60);
  assert.equal(pollCharacterAsyncTask(cancelTask.taskId)?.status, 'canceled');
});

test('ensureCleanCharacterPrompt and buildCharacterTurnaroundPrompt enforce Chinese clean-bg prompts', () => {
  const cleaned = ensureCleanCharacterPrompt('水墨风诸葛亮，手持白羽扇');
  assert.match(cleaned, /纯白干净无杂物背景/);
  assert.equal(
    ensureCleanCharacterPrompt('纯白背景下的少年剑客'),
    '纯白背景下的少年剑客'
  );

  const turnaround = buildCharacterTurnaroundPrompt({
    characterName: '诸葛亮',
    prompt: '水墨国风儒雅军师，束发纶巾',
    bodyPrompt: '素白广袖长袍',
    personality: '沉稳睿智',
  });
  assert.ok(turnaround.startsWith('画面中不要出现任何文字：'));
  assert.match(turnaround, /@诸葛亮/);
  assert.match(turnaround, /角色设定三视图/);
  assert.match(turnaround, /素白广袖长袍/);
  assert.match(turnaround, /纯白干净无杂物背景/);
});
