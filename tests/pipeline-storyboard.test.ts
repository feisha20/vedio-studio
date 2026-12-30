import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computePipelineExecutionPlan,
  countDownstreamRunnableNodes,
} from '../shared/lib/canvas/pipeline';
import {
  buildStoryboardCanvasSubgraph,
  buildStoryboardSystemPrompt,
  ensureAmbientOnlyVideoPrompt,
  parseStoryboardPlanJson,
} from '../shared/lib/canvas/storyboard';
import { normalizeCanvasAssembleOptions } from '../shared/lib/canvas/types';
import type { SerializedCanvasGraph } from '../shared/lib/canvas/types';

test('computePipelineExecutionPlan orders DAG stages, skips succeeded/uploaded, estimates credits, and detects cycles', () => {
  const graph: SerializedCanvasGraph = {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: 'n-note', type: 'note', position: { x: 0, y: 0 }, data: { title: '说明' } },
      { id: 'n-text', type: 'text', position: { x: 200, y: 0 }, data: { title: '剧本', status: 'success' } },
      { id: 'n-char', type: 'character', position: { x: 400, y: 0 }, data: { title: '@主角', status: 'idle' } },
      { id: 'n-img1', type: 'image', position: { x: 600, y: 0 }, data: { title: '图1', status: 'idle' } },
      { id: 'n-img-up', type: 'image', position: { x: 600, y: 200 }, data: { title: '上传图', inputMode: 'upload', image: { url: '/api/media/local/up.png', source: 'uploaded' } } },
      { id: 'n-vid1', type: 'video', position: { x: 800, y: 0 }, data: { title: '视频1', status: 'idle', maxCredits: 25 } },
      { id: 'n-vid2', type: 'video', position: { x: 800, y: 200 }, data: { title: '视频2', status: 'success', maxCredits: 30 } },
      { id: 'n-audio', type: 'audio', position: { x: 800, y: 400 }, data: { title: '旁白', status: 'idle' } },
      { id: 'n-final', type: 'video', position: { x: 1000, y: 0 }, data: { title: '拼接', model: 'gflow-video-assemble', referenceMode: 'video_assemble', maxCredits: 0, status: 'idle' } },
    ],
    edges: [
      { id: 'e1', source: 'n-note', target: 'n-text' },
      { id: 'e2', source: 'n-text', target: 'n-char' },
      { id: 'e3', source: 'n-char', target: 'n-img1' },
      { id: 'e4', source: 'n-img1', target: 'n-vid1' },
      { id: 'e5', source: 'n-img-up', target: 'n-vid2' },
      { id: 'e6', source: 'n-vid1', target: 'n-final' },
      { id: 'e7', source: 'n-vid2', target: 'n-final' },
      { id: 'e8', source: 'n-audio', target: 'n-final' },
    ],
  };

  const pendingPlan = computePipelineExecutionPlan(graph, { mode: 'pending' });
  assert.equal(pendingPlan.hasCycle, false);
  assert.deepEqual(pendingPlan.orderedNodeIds, [
    'n-char',
    'n-img1',
    'n-vid1',
    'n-audio',
    'n-final',
  ]);
  assert.equal(pendingPlan.skippedCount, 3); // n-text (success), n-img-up (upload), n-vid2 (success)
  assert.equal(pendingPlan.estimatedMaxCredits, 25);

  const downCount = countDownstreamRunnableNodes(graph, 'n-img1');
  assert.equal(downCount, 3); // n-img1 -> n-vid1 -> n-final

  const downPlan = computePipelineExecutionPlan(graph, {
    mode: 'downstream',
    startNodeId: 'n-img1',
  });
  assert.deepEqual(downPlan.orderedNodeIds, ['n-img1', 'n-vid1', 'n-final']);

  const cyclic: SerializedCanvasGraph = {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: 'a', type: 'text', position: { x: 0, y: 0 }, data: {} },
      { id: 'b', type: 'text', position: { x: 100, y: 0 }, data: {} },
    ],
    edges: [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'b', target: 'a' },
    ],
  };
  assert.equal(computePipelineExecutionPlan(cyclic).hasCycle, true);
});

test('parseStoryboardPlanJson and buildStoryboardCanvasSubgraph handle fences, reuse existing characters, and wire ordered edges', () => {
  const raw = `好的，以下是方案：
\`\`\`json
{
  "title": "月宫奶茶店",
  "visualStyle": "3D 国风 Q 版动画，柔和宇宙光影",
  "logline": "猫猫宇航员在月球开珍珠奶茶店大获成功。",
  "voiceoverText": "月球第一家珍珠奶茶店正式开张！失重珍珠满天飞，外星顾客喝得停不下来！",
  "characters": [
    { "name": "@诸葛亮", "facePrompt": "Chibi strategist" },
    { "name": "奶盖喵", "facePrompt": "Cute chibi astronaut cat", "personality": "元气店主" }
  ],
  "shots": [
    {
      "index": 1,
      "title": "开业迎客",
      "summary": "奶盖喵拉开月宫店铺卷帘门。",
      "camera": "中景推近",
      "durationSec": 12,
      "characters": ["@奶盖喵"],
      "imagePrompt": "chibi cat astronaut opening boba shop on moon @奶盖喵",
      "videoPrompt": "slow push-in as @奶盖喵 waves happily"
    },
    {
      "index": 2,
      "title": "贵客品茶",
      "summary": "诸葛亮举杯点赞。",
      "camera": "双人中景",
      "durationSec": 6,
      "characters": ["诸葛亮", "奶盖喵"],
      "imagePrompt": "NO TEXT IN THE IMAGE: @诸葛亮 sipping boba with @奶盖喵",
      "videoPrompt": "gentle pan as both smile"
    }
  ]
}
\`\`\``;

  const existingChars = [
    {
      entityId: 'ent-zgl',
      displayName: '诸葛亮',
      voice: null,
      personality: null,
      thumbnailMediaId: 'thumb-zgl',
      thumbnailUrl: '/api/media/local/characters/p/ent-zgl.png',
      workflowIds: [],
    },
  ];

  const plan = parseStoryboardPlanJson(raw, {
    aspectRatio: '16:9',
    videoModel: 'gflow-omni-1.2-flash',
    voice: 'zh-CN-YunjianNeural',
    existingCharacters: existingChars,
  });

  assert.equal(plan.title, '月宫奶茶店');
  assert.equal(plan.characters[0].name, '诸葛亮');
  assert.equal(plan.characters[0].existingEntityId, 'ent-zgl');
  assert.equal(plan.characters[1].existingEntityId, null);
  assert.equal(plan.shots[0].durationSec, 10); // clamped from 12 -> 10
  assert.ok(plan.shots[0].imagePrompt.startsWith('画面中不要出现任何文字：'));
  assert.ok(plan.shots[1].imagePrompt.startsWith('NO TEXT IN THE IMAGE:'));

  const sysPrompt = buildStoryboardSystemPrompt({
    idea: '三顾茅庐',
    shotCount: 4,
    aspectRatio: '16:9',
  });
  assert.match(sysPrompt, /简体中文/);
  assert.match(sysPrompt, /纯白|干净背景/);

  const sub = buildStoryboardCanvasSubgraph(plan, {
    anchorX: 100,
    anchorY: 100,
    flowProjectId: 'proj-1',
    existingCharacters: existingChars,
    idPrefix: 'test-sb',
  });

  // 1 brief + 1 script + 2 chars + 2 imgs + 2 vids + 1 audio + 1 final = 10 nodes
  assert.equal(sub.nodes.length, 10);
  assert.equal(sub.totalDurationSec, 16);

  const zglNode = sub.nodes.find((n) => n.id === 'test-sb-char-1');
  assert.ok(zglNode && zglNode.data?.characterMode === 'existing');
  assert.equal(zglNode.data?.entityId, 'ent-zgl');
  assert.equal(
    (zglNode.data?.avatar as { url?: string } | undefined)?.url,
    '/api/media/local/characters/p/ent-zgl.png'
  );

  // Confirm ordered video -> final edges & audio -> final edge
  const finalEdges = sub.edges.filter((e) => e.target === 'test-sb-vid-final');
  assert.deepEqual(
    finalEdges.map((e) => e.source),
    ['test-sb-vid-1', 'test-sb-vid-2', 'test-sb-audio-vo']
  );

  // Confirm character -> image edges without script -> image pollution
  const img1Sources = sub.edges
    .filter((e) => e.target === 'test-sb-img-1')
    .map((e) => e.source);
  assert.deepEqual(img1Sources, ['test-sb-char-2']);
});

test('silent-foley guard, directorSpec inheritance, and assemble mixPreset defaults', () => {
  const guarded = ensureAmbientOnlyVideoPrompt('画面中不要出现任何文字：刘备踏雪前行');
  assert.match(guarded, /严禁人物开口说话/);
  assert.equal(ensureAmbientOnlyVideoPrompt(guarded), guarded);
  assert.equal(
    ensureAmbientOnlyVideoPrompt('角色开口说对白：久仰先生大名'),
    '角色开口说对白：久仰先生大名'
  );

  const plan = parseStoryboardPlanJson(
    JSON.stringify({
      title: '试跑测试',
      voiceoverText: '旁白测试内容。',
      shots: [
        { title: '镜头一', durationSec: 6, imagePrompt: '画面一', videoPrompt: '运镜一' },
      ],
    }),
    { aspectRatio: '16:9', videoModel: 'gflow-omni-1.2-flash', voice: 'zh-CN-YunjianNeural' }
  );
  const sub = buildStoryboardCanvasSubgraph(plan, {
    idPrefix: 'ds',
    directorSpec: {
      aspectRatio: '9:16',
      imageResolution: '1K',
      videoResolution: '360p',
    },
  });
  const brief = sub.nodes.find((n) => n.id === 'ds-brief');
  assert.deepEqual(brief?.data?.directorSpec, {
    aspectRatio: '9:16',
    imageResolution: '1K',
    videoResolution: '360p',
  });
  const img = sub.nodes.find((n) => n.id === 'ds-img-1');
  assert.equal(img?.data?.aspectRatio, '9:16');
  assert.equal(img?.data?.resolution, '1K');
  const vid = sub.nodes.find((n) => n.id === 'ds-vid-1');
  assert.equal(vid?.data?.aspectRatio, '9:16');
  assert.equal(vid?.data?.resolution, '360p');
  assert.match(String(vid?.data?.prompt || ''), /严禁人物开口说话/);

  const fin = sub.nodes.find((n) => n.id === 'ds-vid-final');
  const asm = normalizeCanvasAssembleOptions(fin?.data?.assembleOptions);
  assert.equal(asm.mixPreset, 'vo_mute_clips');
  assert.equal(asm.clipVolume, 0);

  assert.equal(normalizeCanvasAssembleOptions({ clipVolume: 0.2 }).mixPreset, 'vo_light_ambience');
  assert.equal(normalizeCanvasAssembleOptions({ clipVolume: 1 }).mixPreset, 'dialogue_original');
});

test('storyboard wires sceneBible, star scene anchors per sceneId, FL2V bridge pairs, and tight transitionDuration', () => {
  const plan = parseStoryboardPlanJson(
    JSON.stringify({
      title: '窗边拿铁连贯版',
      visualStyle: '35mm 温暖电影写实',
      sceneBible: '左侧深胡桃木格栅落地窗，午后斜射暖金阳光，焦糖色皮质单人扶手椅，白色陶瓷拉花拿铁杯',
      voiceoverText: '午后阳光落在窗边。',
      characters: [
        { name: '林晚', facePrompt: '年轻女生，纯白背景定妆照' },
      ],
      shots: [
        {
          index: 1,
          title: '窗边全景',
          sceneId: 'cafe-window',
          transitionToNext: 'bridge',
          durationSec: 6,
          characters: ['林晚'],
          imagePrompt: '画面一 @林晚',
          videoPrompt: '运镜一',
        },
        {
          index: 2,
          title: '轻端咖啡',
          sceneId: 'cafe-window',
          transitionToNext: 'cut',
          durationSec: 6,
          characters: ['林晚'],
          imagePrompt: '画面二 @林晚',
          videoPrompt: '运镜二',
        },
        {
          index: 3,
          title: '街角离开',
          sceneId: 'street',
          transitionToNext: 'cut',
          durationSec: 6,
          characters: ['林晚'],
          imagePrompt: '画面三 @林晚',
          videoPrompt: '运镜三',
        },
      ],
    }),
    {
      aspectRatio: '16:9',
      videoModel: 'comfyui-video',
      voice: 'zh-CN-XiaoxiaoNeural',
    }
  );

  assert.match(plan.sceneBible || '', /胡桃木格栅/);
  assert.equal(plan.shots[0].sceneId, 'cafe-window');
  assert.equal(plan.shots[0].transitionToNext, 'bridge');
  assert.equal(plan.shots[1].transitionToNext, 'cut');

  const sub = buildStoryboardCanvasSubgraph(plan, { idPrefix: 'cont' });

  const brief = sub.nodes.find((n) => n.id === 'cont-brief');
  assert.match(String(brief?.data?.noteHtml || ''), /场景定调（Scene Bible）/);
  assert.match(String(brief?.data?.noteHtml || ''), /胡桃木格栅/);

  // img-1 has only character; img-2 has [img-1 (star anchor), char-1]; img-3 (different sceneId) has only char-1
  const img1Sources = sub.edges.filter((e) => e.target === 'cont-img-1').map((e) => e.source);
  const img2Sources = sub.edges.filter((e) => e.target === 'cont-img-2').map((e) => e.source);
  const img3Sources = sub.edges.filter((e) => e.target === 'cont-img-3').map((e) => e.source);
  assert.deepEqual(img1Sources, ['cont-char-1']);
  assert.deepEqual(img2Sources, ['cont-img-1', 'cont-char-1']);
  assert.deepEqual(img3Sources, ['cont-char-1']);

  // vid-1 bridges img-1 -> img-2 (FL2V ordered); vid-2 and vid-3 are single first_frame
  const vid1 = sub.nodes.find((n) => n.id === 'cont-vid-1');
  const vid2 = sub.nodes.find((n) => n.id === 'cont-vid-2');
  assert.equal(vid1?.data?.referenceMode, 'first_last_frames');
  assert.equal(vid2?.data?.referenceMode, 'first_frame');
  assert.deepEqual(
    sub.edges.filter((e) => e.target === 'cont-vid-1').map((e) => e.source),
    ['cont-img-1', 'cont-img-2']
  );
  assert.deepEqual(
    sub.edges.filter((e) => e.target === 'cont-vid-2').map((e) => e.source),
    ['cont-img-2']
  );

  // Final assemble tightens transitionDuration to 0.25 when bridged shots exist
  const fin = sub.nodes.find((n) => n.id === 'cont-vid-final');
  const asm = normalizeCanvasAssembleOptions(fin?.data?.assembleOptions);
  assert.equal(asm.transitionDuration, 0.25);
});
