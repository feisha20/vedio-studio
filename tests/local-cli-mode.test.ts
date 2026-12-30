import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildCanvasTemplateGraph,
  listCanvasTemplateSummaries,
} from '../lib/canvas-templates';
import {
  buildCodexExecArgs,
  parseCodexJsonlEvents,
} from '../lib/codex/client';
import {
  buildCliImageGenerationPrompt,
  classifyCliImageFailure,
  extractSavedImagePathFromText,
} from '../lib/local-cli/image-tasks';
import { pruneFinishedMapEntries } from '../lib/memory-prune';
import {
  DEFAULT_PROVIDER_SETTINGS,
  normalizeProviderSettings,
  validateProviderSettings,
} from '../lib/provider-settings';
import { serializeProviderSettingsCookie } from '../lib/provider-settings-cookie';
import {
  buildCanvasOutputRelativePath,
  resolveLocalMediaPathFromUrl,
  resolveSafeOutputMediaPath,
  sanitizeOutputFileStem,
  sanitizeOutputFolderName,
} from '../lib/storage/local';
import {
  applyCanvasAgentActions,
  buildCanvasAgentPrompt,
  parseCanvasAgentResponse,
} from '../shared/lib/canvas/agent-actions';
import {
  getDefaultAudioModelForMode,
  getDefaultImageModelForMode,
  normalizeCanvasImageSettingsForModel,
  syncImageTextForMode,
} from '../shared/lib/canvas/model-options';
import {
  computePipelineExecutionPlan,
  selectNextPipelineDispatch,
} from '../shared/lib/canvas/pipeline';
import type { SerializedCanvasGraph } from '../shared/lib/canvas/types';

test('output directory helpers sanitize Chinese names, build paths, resolve URLs, and block traversal', () => {
  const folder = sanitizeOutputFolderName('窗边拿铁 / 午后微光?!', '9a349f1b-f7fa-4b81-8918');
  assert.equal(folder, '窗边拿铁-午后微光-9a349f1b');
  assert.equal(sanitizeOutputFolderName(folder, '9a349f1b-f7fa-4b81-8918'), folder);
  assert.equal(sanitizeOutputFileStem('@林晚 · 定妆照'), '林晚-定妆照');

  const rel = buildCanvasOutputRelativePath({
    outputFolder: folder,
    category: 'images',
    label: '分镜1 关键帧',
    runId: '12345678-abcd-ef01',
    ext: '.png',
  });
  assert.equal(rel, `${folder}/images/分镜1-关键帧-12345678.png`);

  const safe = resolveSafeOutputMediaPath(rel, '/tmp/vs-test-output');
  assert.equal(safe.absPath, `/tmp/vs-test-output/${rel}`);
  assert.ok(safe.url.startsWith('/api/media/output/'));
  assert.equal(
    resolveLocalMediaPathFromUrl(safe.url, '/tmp/vs-test-output'),
    safe.absPath
  );
  assert.throws(
    () => resolveSafeOutputMediaPath('../etc/passwd', '/tmp/vs-test-output'),
    /Invalid media path segment/
  );
});

test('normalizeProviderSettings supports local-cli runtimeMode, flow default image provider, legacy migration, and keeps cookie compact', () => {
  assert.equal(DEFAULT_PROVIDER_SETTINGS.localImageProvider, 'flow');
  const legacyComfy = normalizeProviderSettings({ videoEngine: 'comfyui' });
  assert.equal(legacyComfy.runtimeMode, 'hybrid-comfyui');
  assert.equal(legacyComfy.videoEngine, 'comfyui');
  assert.equal(legacyComfy.localImageProvider, 'flow');

  const localCliFlow = normalizeProviderSettings({
    runtimeMode: 'local-cli',
    localCliProvider: 'codex',
  });
  assert.equal(localCliFlow.localImageProvider, 'flow');
  assert.equal(validateProviderSettings(localCliFlow).success, true);

  const localCli = normalizeProviderSettings({
    runtimeMode: 'local-cli',
    localCliProvider: 'codex',
    localImageProvider: 'agy',
    codexTimeoutSec: 9999,
    outputDirRoot: '/Users/linjt/Documents/projects/vedio-studio/output/',
  });
  assert.equal(localCli.runtimeMode, 'local-cli');
  assert.equal(localCli.videoEngine, 'comfyui');
  assert.equal(localCli.localCliProvider, 'codex');
  assert.equal(localCli.localImageProvider, 'agy');
  assert.equal(localCli.codexTimeoutSec, 900);
  assert.equal(
    localCli.outputDirRoot,
    '/Users/linjt/Documents/projects/vedio-studio/output'
  );
  assert.equal(validateProviderSettings(localCli).success, true);

  const invalidRoot = normalizeProviderSettings({ outputDirRoot: 'relative/path' });
  assert.equal(validateProviderSettings(invalidRoot).success, false);

  const cookie = serializeProviderSettingsCookie(DEFAULT_PROVIDER_SETTINGS);
  assert.ok(cookie.length < 2000, `cookie too large: ${cookie.length}`);
});

test('parseCodexJsonlEvents, buildCodexExecArgs, and CLI image prompt helpers work cleanly', () => {
  const events = [
    JSON.stringify({ type: 'thread.started', thread_id: 'thr-abc' }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'mcp_tool_call', name: 'image_gen.imagegen' },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: '{"savedPath":"/tmp/out.png"}' },
    }),
    JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 100, output_tokens: 20, cached_input_tokens: 10 },
    }),
  ].join('\n');

  const parsed = parseCodexJsonlEvents(events);
  assert.equal(parsed.threadId, 'thr-abc');
  assert.equal(parsed.lastAgentMessage, '{"savedPath":"/tmp/out.png"}');
  assert.match(parsed.lastStatusHint || '', /image_gen/);
  assert.deepEqual(parsed.usage, {
    inputTokens: 100,
    outputTokens: 20,
    cachedInputTokens: 10,
  });

  const args = buildCodexExecArgs({
    model: 'gpt-6.2-sol',
    cwd: '/tmp',
    addDirs: ['/tmp/out'],
    sandboxMode: 'danger-full-access',
    outputFile: '/tmp/last.txt',
  });
  assert.ok(args.includes('--ephemeral'));
  assert.ok(args.includes('-s') && args.includes('danger-full-access'));
  assert.equal(args[args.length - 1], '-');

  assert.equal(
    extractSavedImagePathFromText('Done! {"savedPath":"/tmp/a.png"}'),
    '/tmp/a.png'
  );
  assert.equal(
    extractSavedImagePathFromText('Saved image to /tmp/generated-hero.webp successfully'),
    '/tmp/generated-hero.webp'
  );

  const codexPrompt = buildCliImageGenerationPrompt({
    provider: 'codex',
    prompt: '雨夜赛博街角',
    aspectRatio: '16:9',
    targetAbsPath: '/tmp/out/images/s1.png',
    referenceImages: [{ absPath: '/tmp/anchor.png', role: 'scene' }],
  });
  assert.match(codexPrompt, /image_gen/);
  assert.match(codexPrompt, /场景主锚点参考图/);

  const agyPrompt = buildCliImageGenerationPrompt({
    provider: 'agy',
    prompt: '古风竹林',
    targetAbsPath: '/tmp/out/images/s2.png',
  });
  assert.match(agyPrompt, /image-generator/);
  assert.match(agyPrompt, /严禁调用任何 Google Flow MCP/);
});

test('local-cli pipeline lane assigns CLI images, characters, and TTS to local lane with 0 credits', () => {
  const graph: SerializedCanvasGraph = {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: 'ch-1', type: 'character', position: { x: 0, y: 0 }, data: { title: '@林晚', characterMode: 'create', prompt: '年轻女生' } },
      { id: 'im-1', type: 'image', position: { x: 200, y: 0 }, data: { title: '关键帧1', model: 'codex-image', prompt: '窗边咖啡' } },
      { id: 'vd-1', type: 'video', position: { x: 400, y: 0 }, data: { title: '视频1', model: 'comfyui-video', prompt: '推镜' } },
      { id: 'au-1', type: 'audio', position: { x: 400, y: 200 }, data: { title: '旁白', model: 'local-edge-tts', prompt: '你好' } },
    ],
    edges: [
      { id: 'e1', source: 'ch-1', target: 'im-1' },
      { id: 'e2', source: 'im-1', target: 'vd-1' },
    ],
  };

  const plan = computePipelineExecutionPlan(graph, {
    runtimeMode: 'local-cli',
    localImageProvider: 'codex',
  });
  assert.equal(plan.estimatedMaxCredits, 0);
  const byId = new Map(plan.items.map((it) => [it.nodeId, it]));
  assert.equal(byId.get('ch-1')?.executionLane, 'local');
  assert.equal(byId.get('im-1')?.executionLane, 'local');
  assert.equal(byId.get('im-1')?.isFlowImage, false);
  assert.equal(byId.get('au-1')?.executionLane, 'local');
  assert.equal(byId.get('vd-1')?.executionLane, 'comfyui');

  // With localImageProvider='flow', characters and Flow images stay on the Flow lane
  const flowImgGraph: SerializedCanvasGraph = {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      { id: 'ch-1', type: 'character', position: { x: 0, y: 0 }, data: { title: '@樱木', characterMode: 'create', prompt: '红发高中生' } },
      { id: 'im-1', type: 'image', position: { x: 200, y: 0 }, data: { title: '关键帧1', model: 'gflow-nano-banana-3', prompt: '球馆运球' } },
      { id: 'vd-1', type: 'video', position: { x: 400, y: 0 }, data: { title: '视频1', model: 'comfyui-video', prompt: '跟拍' } },
      { id: 'au-1', type: 'audio', position: { x: 400, y: 200 }, data: { title: '旁白', model: 'local-edge-tts', prompt: '你好' } },
    ],
    edges: [
      { id: 'e1', source: 'ch-1', target: 'im-1' },
      { id: 'e2', source: 'im-1', target: 'vd-1' },
    ],
  };
  const flowPlan = computePipelineExecutionPlan(flowImgGraph, {
    runtimeMode: 'local-cli',
    localImageProvider: 'flow',
  });
  const fById = new Map(flowPlan.items.map((it) => [it.nodeId, it]));
  assert.equal(fById.get('ch-1')?.executionLane, 'flow');
  assert.equal(fById.get('im-1')?.executionLane, 'flow');
  assert.equal(fById.get('im-1')?.isFlowImage, true);
  assert.equal(fById.get('au-1')?.executionLane, 'local');
  assert.equal(fById.get('vd-1')?.executionLane, 'comfyui');
});

test('local-cli templates, model helpers, and autonomous agent media hydration produce zero Flow models when using CLI images and preserve Flow when using flow provider', () => {
  assert.equal(getDefaultImageModelForMode('local-cli', 'flow'), 'gflow-nano-banana-3');
  assert.equal(getDefaultImageModelForMode('local-cli', 'codex'), 'codex-image');
  assert.equal(getDefaultImageModelForMode('local-cli', 'agy'), 'agy-image');
  assert.equal(getDefaultAudioModelForMode('local-cli'), 'local-edge-tts');
  assert.equal(syncImageTextForMode('首帧关键画（Nano Banana 3）', 'local-cli', 'codex'), '首帧关键画（Codex 生图）');
  assert.equal(syncImageTextForMode('首帧关键画（AGY 生图）', 'local-cli', 'flow'), '首帧关键画（Nano Banana 3）');
  assert.deepEqual(
    normalizeCanvasImageSettingsForModel({ model: 'codex-image', resolution: '4K', aspectRatio: '21:9' }),
    { resolution: '1K', aspectRatio: '16:9' }
  );

  const flowSummaries = listCanvasTemplateSummaries('comfyui', 'local-cli', 'flow');
  assert.match(flowSummaries.find((s) => s.id === 'storyboard-film')?.nameZh || '', /Flow MCP/);
  assert.equal(flowSummaries.find((s) => s.id === 'storyboard-film')?.badge, 'CLI+Flow+H3');

  const flowGraph = buildCanvasTemplateGraph('storyboard-film', 'comfyui', 'local-cli', 'flow');
  assert.ok(flowGraph);
  for (const n of flowGraph.nodes) {
    if (n.type === 'image') assert.equal(n.data?.model, 'gflow-nano-banana-3');
    if (n.type === 'audio') assert.equal(n.data?.model, 'local-edge-tts');
    if (n.type === 'video' && n.data?.referenceMode !== 'video_assemble') {
      assert.equal(n.data?.model, 'comfyui-video');
    }
  }

  const flowAgentApplied = applyCanvasAgentActions(
    { version: 1, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
    [{ type: 'add_node', nodeType: 'image', title: '分镜1', prompt: '灌篮' }],
    { runtimeMode: 'local-cli', localImageProvider: 'flow' }
  );
  assert.equal(flowAgentApplied.graph.nodes[0]?.data?.model, 'gflow-nano-banana-3');

  const summaries = listCanvasTemplateSummaries('comfyui', 'local-cli', 'codex');
  assert.match(summaries.find((s) => s.id === 'storyboard-film')?.nameZh || '', /Codex CLI/);

  const graph = buildCanvasTemplateGraph('storyboard-film', 'comfyui', 'local-cli', 'agy');
  assert.ok(graph);
  for (const n of graph.nodes) {
    if (n.type === 'image') assert.equal(n.data?.model, 'agy-image');
    if (n.type === 'audio') assert.equal(n.data?.model, 'local-edge-tts');
    if (n.type === 'video' && n.data?.referenceMode !== 'video_assemble') {
      assert.equal(n.data?.model, 'comfyui-video');
    }
  }

  const prompt = buildCanvasAgentPrompt({
    message: '自由创作并直接出图',
    canvasContext: '{}',
    runtimeMode: 'local-cli',
    localImageProvider: 'codex',
    creativeMode: 'autonomous',
    outputDirAbs: '/tmp/output/demo-1234',
  });
  assert.match(prompt, /自由发挥/);
  assert.match(prompt, /\/tmp\/output\/demo-1234/);
  assert.match(prompt, /image_gen/);

  const parsed = parseCanvasAgentResponse(
    JSON.stringify({
      reply: '已自由创作并挂载图片',
      actions: [
        {
          type: 'add_node',
          nodeType: 'image',
          title: '主视觉',
          prompt: '赛博猫',
          imagePath: '/tmp/output/demo-1234/images/cat.png',
        },
      ],
    }),
    {
      runtimeMode: 'local-cli',
      defaultImageModel: 'codex-image',
      defaultVideoModel: 'comfyui-video',
      defaultAudioModel: 'local-edge-tts',
    }
  );
  assert.equal(parsed.actions[0]?.type, 'add_node');
  if (parsed.actions[0]?.type === 'add_node') {
    parsed.actions[0].image = {
      url: '/api/media/output/demo-1234/images/cat.png',
      source: 'generated',
      localPath: '/tmp/output/demo-1234/images/cat.png',
    };
  }
  const applied = applyCanvasAgentActions(
    { version: 1, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
    parsed.actions,
    { runtimeMode: 'local-cli', localImageProvider: 'codex' }
  );
  const imgNode = applied.graph.nodes[0];
  assert.equal(imgNode?.data?.model, 'codex-image');
  assert.equal(imgNode?.data?.status, 'success');
  assert.equal(
    (imgNode?.data?.image as { url?: string } | undefined)?.url,
    '/api/media/output/demo-1234/images/cat.png'
  );
});

test('pruneFinishedMapEntries evicts expired and excess finished entries while keeping running tasks', () => {
  const now = 1_000_000_000;
  const map = new Map<string, { status: string; finishedAt?: number }>([
    ['run-1', { status: 'running' }],
    ['pend-1', { status: 'pending' }],
    ['old-1', { status: 'completed', finishedAt: now - 60 * 60 * 1000 }],
    ['recent-1', { status: 'completed', finishedAt: now - 10_000 }],
    ['recent-2', { status: 'failed', finishedAt: now - 5_000 }],
    ['recent-3', { status: 'completed', finishedAt: now - 1_000 }],
  ]);

  const removed = pruneFinishedMapEntries(map, {
    maxFinished: 2,
    ttlMs: 30 * 60 * 1000,
    nowMs: now,
  });

  assert.equal(removed, 2); // old-1 (expired) + recent-1 (oldest excess)
  assert.equal(map.has('run-1'), true);
  assert.equal(map.has('pend-1'), true);
  assert.equal(map.has('old-1'), false);
  assert.equal(map.has('recent-1'), false);
  assert.equal(map.has('recent-2'), true);
  assert.equal(map.has('recent-3'), true);
});

test('buildCanvasAgentPrompt includes multimodal image and video attachment metadata', () => {
  const prompt = buildCanvasAgentPrompt({
    message: '分析这两份素材',
    canvasContext: '{}',
    attachments: [
      {
        kind: 'image',
        name: 'ref.png',
        localPath: '/tmp/data/media/uploads/images/ref.png',
        url: '/api/media/local/uploads/images/ref.png',
      },
      {
        kind: 'video',
        name: 'clip.mp4',
        localPath: '/tmp/data/media/uploads/videos/clip.mp4',
        url: '/api/media/local/uploads/videos/clip.mp4',
        durationSec: 6.5,
      },
    ],
  });
  assert.match(prompt, /用户本轮附带素材（共 2 个）/);
  assert.match(prompt, /ref\.png/);
  assert.match(prompt, /clip\.mp4/);
  assert.match(prompt, /时长 6\.5s/);
});

test('selectNextPipelineDispatch serializes local CLI image nodes while allowing audio in parallel', () => {
  const decisions = selectNextPipelineDispatch(
    [
      { nodeId: 'img-2', nodeType: 'image', status: 'pending', executionLane: 'local' },
      { nodeId: 'img-3', nodeType: 'image', status: 'pending', executionLane: 'local' },
      { nodeId: 'aud-1', nodeType: 'audio', status: 'pending', executionLane: 'local' },
    ],
    { maxLocalConcurrency: 2, localRunningCount: 0 }
  );
  const localDecision = decisions.find((d) => d.kind === 'local');
  assert.deepEqual(localDecision, { kind: 'local', nodeIds: ['img-2', 'aud-1'] });

  const whileImgRunning = selectNextPipelineDispatch(
    [
      { nodeId: 'img-2', nodeType: 'image', status: 'running', executionLane: 'local' },
      { nodeId: 'img-3', nodeType: 'image', status: 'pending', executionLane: 'local' },
      { nodeId: 'aud-1', nodeType: 'audio', status: 'pending', executionLane: 'local' },
    ],
    { maxLocalConcurrency: 2, localRunningCount: 1 }
  );
  assert.deepEqual(
    whileImgRunning.find((d) => d.kind === 'local'),
    { kind: 'local', nodeIds: ['aud-1'] }
  );
});

test('classifyCliImageFailure translates HTTP 503 No capacity for gemini-nano-banana-3 clearly', () => {
  const err = classifyCliImageFailure(
    '调用 image-generator 子代理生成图片失败：HTTP 503 UNAVAILABLE: No capacity available for model gemini-nano-banana-3 on the server',
    'agy'
  );
  assert.ok(err);
  assert.equal(err.isTransient, true);
  assert.match(err.message, /gemini-nano-banana-3/);
  assert.match(err.message, /HTTP 503/);
  assert.match(err.message, /Codex CLI/);

  assert.equal(classifyCliImageFailure('正常生成完毕 {"savedPath":"/tmp/a.png"}', 'agy'), null);
});
