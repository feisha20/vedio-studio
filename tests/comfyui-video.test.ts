import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  getCanvasTemplateById,
  listCanvasTemplateSummaries,
} from '../lib/canvas-templates';
import {
  cancelComfyPrompt,
  COMFY_STUDIO_CLIENT_ID,
  downloadComfyOutput,
  injectComfyWorkflowInputs,
  isMiniMaxH3Workflow,
  isTransientComfyNetworkError,
  pollComfyPrompt,
  prepareComfyVideoPrompt,
  sanitizePromptForComfyVideo,
  submitComfyPrompt,
  testComfyConnection,
  uploadImageToComfy,
} from '../lib/comfyui/client';
import {
  buildComfyNodeProgressMap,
  buildNodeLabelMapFromWorkflows,
  createInitialComfySnapshot,
  filterComfySnapshotForCanvas,
  mapComfyNodeClassToChineseLabel,
  parseComfyWsMessage,
  type PromptExecState,
} from '../lib/comfyui/monitor';
import {
  summarizeComfyWorkflow,
  validateComfyApiWorkflow,
} from '../lib/comfyui/workflow-store';
import {
  DEFAULT_PROVIDER_SETTINGS,
  normalizeProviderSettings,
} from '../lib/provider-settings';
import { selectBalancedImageReferences } from '../lib/gflow/flow-mcp-client';
import { serializeProviderSettingsCookie } from '../lib/provider-settings-cookie';
import {
  applyCanvasAgentActions,
  parseCanvasAgentResponse,
} from '../shared/lib/canvas/agent-actions';
import {
  getDefaultVideoModelForEngine,
  syncVideoTextForEngine,
} from '../shared/lib/canvas/model-options';
import {
  computePipelineExecutionPlan,
  selectNextPipelineDispatch,
} from '../shared/lib/canvas/pipeline';
import type { SerializedCanvasGraph } from '../shared/lib/canvas/types';

const SAMPLE_MINIMAX_H3_API_WF = {
  '12': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'old positive prompt' },
    _meta: { title: 'Positive Prompt' },
  },
  '13': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'old negative prompt' },
    _meta: { title: 'Negative Prompt' },
  },
  '92': {
    class_type: 'SaveVideo',
    inputs: { filename_prefix: 'minimax_h3', video: ['120', 0] },
  },
  '114': {
    class_type: 'LoadImage',
    inputs: { image: 'placeholder.png', upload: 'image' },
    _meta: { title: 'First Frame' },
  },
  '115': {
    class_type: 'ResolutionSelector',
    inputs: { aspect_ratio: '16:9 (Widescreen)', megapixels: 0.4 },
  },
  '120': {
    class_type: 'MiniMaxH3Sampler',
    inputs: {
      positive: ['12', 0],
      negative: ['13', 0],
      image: ['114', 0],
      resolution: ['115', 0],
      seed: 42,
      seconds: 5,
    },
  },
};

test('validateComfyApiWorkflow accepts API format and rejects UI nodes/links JSON', () => {
  const wf = validateComfyApiWorkflow(SAMPLE_MINIMAX_H3_API_WF);
  assert.equal(Object.keys(wf).length, 6);

  assert.throws(
    () =>
      validateComfyApiWorkflow({
        nodes: [{ id: 1, type: 'LoadImage' }],
        links: [],
        last_node_id: 1,
      }),
    /Save \(API Format\)/
  );
  assert.throws(() => validateComfyApiWorkflow('not-json'), /JSON/);
  assert.throws(() => validateComfyApiWorkflow({ foo: 'bar' }), /class_type/);
});

test('summarizeComfyWorkflow and injectComfyWorkflowInputs handle MiniMax H3 auto-mapping, overrides, and placeholders', () => {
  const summary = summarizeComfyWorkflow(SAMPLE_MINIMAX_H3_API_WF);
  assert.equal(summary.nodeCount, 6);
  assert.deepEqual(summary.promptNodeIds, ['12']);
  assert.deepEqual(summary.negativePromptNodeIds, ['13']);
  assert.deepEqual(summary.loadImageNodeIds, ['114']);
  assert.deepEqual(summary.resolutionNodeIds, ['115']);
  assert.deepEqual(summary.saveVideoNodeIds, ['92']);

  const injected = injectComfyWorkflowInputs(SAMPLE_MINIMAX_H3_API_WF, {
    prompt: '熊猫在雪地练太极，慢动作推镜',
    negativePrompt: 'blurry, watermark',
    firstFrameName: 'vs-abc123.png',
    aspectRatio: '9:16',
    durationSec: 8,
    seed: 123456,
  });

  assert.equal(injected['12'].inputs.text, '熊猫在雪地练太极，慢动作推镜');
  assert.equal(injected['13'].inputs.text, 'blurry, watermark');
  assert.equal(injected['114'].inputs.image, 'vs-abc123.png');
  assert.equal(injected['115'].inputs.aspect_ratio, '9:16 (Vertical)');
  assert.equal(injected['120'].inputs.seed, 123456);
  assert.equal(injected['120'].inputs.seconds, 8);
  // Original workflow must not be mutated
  assert.equal(SAMPLE_MINIMAX_H3_API_WF['12'].inputs.text, 'old positive prompt');

  const placeholderWf = {
    '1': {
      class_type: 'CustomNode',
      inputs: { prompt: '{{PROMPT}}', image: '{{FIRST_FRAME}}', seed: '{{SEED}}' },
    },
  };
  const replaced = injectComfyWorkflowInputs(placeholderWf, {
    prompt: 'Hello H3',
    firstFrameName: 'frame01.png',
    seed: 99,
  });
  assert.equal(replaced['1'].inputs.prompt, 'Hello H3');
  assert.equal(replaced['1'].inputs.image, 'frame01.png');
  assert.equal(replaced['1'].inputs.seed, '99');
});

test('ComfyUI HTTP client completes full test -> upload -> submit -> poll -> download -> cancel lifecycle', async () => {
  let canceledDeleted: string[] = [];
  let interrupted = false;
  let pollCount = 0;
  let submittedClientId: string | null = null;

  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const auth = req.headers.authorization;
    if (auth !== 'Bearer secret-tok') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/system_stats') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          system: { comfyui_version: '0.3.20' },
          devices: [
            { name: 'NVIDIA L4', vram_total: 24 * 1024 ** 3, vram_free: 18 * 1024 ** 3 },
          ],
        })
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/queue') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          queue_running: [[0, 'pid-123']],
          queue_pending: [[1, 'pid-456']],
        })
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'uploaded-first.png', subfolder: 'vs' }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/prompt') {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          client_id?: string;
        };
        submittedClientId = body.client_id ?? null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'pid-123', node_errors: {} }));
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/history/pid-123') {
      pollCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (pollCount === 1) {
        res.end(JSON.stringify({}));
      } else {
        res.end(
          JSON.stringify({
            'pid-123': {
              status: { status_str: 'success', completed: true },
              outputs: {
                '92': {
                  videos: [{ filename: 'out_0001.mp4', subfolder: '', type: 'output' }],
                },
              },
            },
          })
        );
      }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/view') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(Buffer.from('FAKE_MP4_BYTES'));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/queue') {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        canceledDeleted = body.delete || [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({}));
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/interrupt') {
      interrupted = true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'vs-comfy-test-'));

  try {
    const conn = await testComfyConnection(baseUrl, 'secret-tok');
    assert.equal(conn.ok, true);
    assert.equal(conn.comfyuiVersion, '0.3.20');
    assert.equal(conn.devices[0]?.name, 'NVIDIA L4');
    assert.equal(conn.devices[0]?.vramFreeGb, 18);
    assert.equal(conn.queueRunning, 1);
    assert.equal(conn.queuePending, 1);

    const imgPath = path.join(tmpDir, 'first.png');
    await writeFile(imgPath, Buffer.from([137, 80, 78, 71]));
    const uploadedName = await uploadImageToComfy(baseUrl, 'secret-tok', imgPath);
    assert.equal(uploadedName, 'vs/uploaded-first.png');

    const { promptId } = await submitComfyPrompt(baseUrl, 'secret-tok', SAMPLE_MINIMAX_H3_API_WF);
    assert.equal(promptId, 'pid-123');
    assert.equal(submittedClientId, COMFY_STUDIO_CLIENT_ID);

    const poll1 = await pollComfyPrompt(baseUrl, 'secret-tok', promptId);
    assert.equal(poll1.status, 'running');

    const poll2 = await pollComfyPrompt(baseUrl, 'secret-tok', promptId);
    assert.equal(poll2.status, 'completed');
    if (poll2.status === 'completed') {
      const dl = await downloadComfyOutput(baseUrl, 'secret-tok', poll2.outputFile);
      assert.equal(dl.ext, 'mp4');
      assert.equal(dl.buffer.toString('utf8'), 'FAKE_MP4_BYTES');
    }

    await cancelComfyPrompt(baseUrl, 'secret-tok', promptId);
    assert.deepEqual(canceledDeleted, ['pid-123']);
    assert.equal(interrupted, true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('3-lane DAG scheduler runs local, flow, and comfyui concurrently with 0 Flow credits for comfyui-video', () => {
  const graph: SerializedCanvasGraph = {
    version: 1,
    nodes: [
      { id: 'aud-1', type: 'audio', position: { x: 0, y: 0 }, data: { title: '旁白', status: 'idle' } },
      { id: 'img-1', type: 'image', position: { x: 0, y: 100 }, data: { title: '图1', aspectRatio: '16:9', inputMode: 'generate', status: 'idle' } },
      { id: 'vid-comfy-1', type: 'video', position: { x: 200, y: 0 }, data: { title: 'H3-1', model: 'comfyui-video', inputMode: 'generate', status: 'idle', maxCredits: 30 } },
      { id: 'vid-comfy-2', type: 'video', position: { x: 200, y: 150 }, data: { title: 'H3-2', model: 'comfyui-video', inputMode: 'generate', status: 'idle', maxCredits: 30 } },
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };

  const plan = computePipelineExecutionPlan(graph, { mode: 'pending' });
  const byId = new Map(plan.items.map((it) => [it.nodeId, it]));
  assert.equal(byId.get('vid-comfy-1')?.executionLane, 'comfyui');
  assert.equal(byId.get('vid-comfy-1')?.estimatedMaxCredits, 0);
  assert.equal(plan.estimatedMaxCredits, 0);

  const decisions = selectNextPipelineDispatch(
    plan.items.map((it) => ({
      nodeId: it.nodeId,
      nodeType: it.nodeType,
      status: 'pending' as const,
      dependsOn: it.dependsOn,
      executionLane: it.executionLane,
      isFlowImage: it.isFlowImage,
      aspectRatio: it.aspectRatio,
    })),
    {
      flowLaneBusy: false,
      comfyLaneBusy: false,
      localRunningCount: 0,
      maxLocalConcurrency: 2,
      enableFlowImageBatch: true,
    }
  );

  assert.deepEqual(decisions, [
    { kind: 'local', nodeIds: ['aud-1'] },
    { kind: 'comfyui_single', nodeId: 'vid-comfy-1' },
    { kind: 'flow_single', nodeId: 'img-1' },
  ]);
});

test('ProviderSettings defaults keep cookie compact and validate ComfyUI settings', () => {
  const s = normalizeProviderSettings({
    videoEngine: 'comfyui',
    comfyuiBaseUrl: 'http://127.0.0.1:8188///',
    comfyuiNegativePrompt: 'blurry'.repeat(80),
  });
  assert.equal(s.videoEngine, 'comfyui');
  assert.equal(s.comfyuiBaseUrl, 'http://127.0.0.1:8188');
  assert.equal(s.comfyuiNegativePrompt.length, 300);

  const cookieLen = serializeProviderSettingsCookie(DEFAULT_PROVIDER_SETTINGS).length;
  assert.ok(cookieLen < 2000, `cookie too large: ${cookieLen}`);
});

test('sanitizePromptForComfyVideo, isMiniMaxH3Workflow, and prepareComfyVideoPrompt prevent narration leakage', () => {
  const wrapped = `Context from connected text nodes:
[Text 1] 镜头设定：午后暖光咖啡厅靠窗位置。

User request:
画面中不要出现任何文字：35mm 电影感中近景缓慢推进，@小美 捧着咖啡杯微笑；仅保留轻柔自然环境拟音，严禁人物开口说话、严禁旁白与背景音乐。`;

  assert.equal(
    sanitizePromptForComfyVideo(wrapped),
    '35mm 电影感中近景缓慢推进，小美 捧着咖啡杯微笑'
  );

  assert.equal(isMiniMaxH3Workflow(SAMPLE_MINIMAX_H3_API_WF), true);
  assert.equal(
    isMiniMaxH3Workflow({
      '1': { class_type: 'CLIPLoader', inputs: { type: 'minimax' } },
    }),
    true
  );
  assert.equal(
    isMiniMaxH3Workflow({
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'minimax_h3_fl2va.safetensors' } },
    }),
    true
  );
  assert.equal(
    isMiniMaxH3Workflow({
      '1': { class_type: 'CLIPTextEncode', inputs: { text: 'wan video' } },
    }),
    false
  );

  const t2v = prepareComfyVideoPrompt({
    rawPrompt: wrapped,
    workflow: SAMPLE_MINIMAX_H3_API_WF,
    hasFirstFrame: false,
  });
  assert.match(t2v, /^integrated_multimodal_description: \[Shot 1\] 35mm 电影感中近景缓慢推进/);
  assert.match(t2v, /no dialogue, no voiceover, no narration/);
  assert.doesNotMatch(t2v, /Strictly visual scene only/i);
  assert.match(t2v, /\n\noverall_soundscape:/);
  assert.match(t2v, /\n\nnon_diegetic_music: N\/A$/);
  assert.doesNotMatch(t2v, /Context from connected text nodes/);
  assert.doesNotMatch(t2v, /User request/);
  assert.doesNotMatch(t2v, /画面中不要出现任何文字/);

  const foley = prepareComfyVideoPrompt({
    rawPrompt: '画面中不要出现任何文字：同一球馆内侧向跟拍。保留一次清楚的运球声和急促的球鞋摩擦声，不加入配乐。',
    workflow: SAMPLE_MINIMAX_H3_API_WF,
    hasFirstFrame: true,
  });
  assert.match(foley, /\n\noverall_soundscape:.*保留一次清楚的运球声和急促的球鞋摩擦声/);
  assert.doesNotMatch(foley, /overall_soundscape:.*不加入配乐/);
  assert.match(foley, /\n\nnon_diegetic_music: N\/A$/);

  const withMusic = prepareComfyVideoPrompt({
    rawPrompt: '咖啡厅窗边女生微笑。加入咖啡厅轻柔背景音乐和轻微杯碟声。',
    workflow: SAMPLE_MINIMAX_H3_API_WF,
    hasFirstFrame: true,
  });
  assert.match(withMusic, /\n\noverall_soundscape:.*咖啡厅轻柔背景音乐和轻微杯碟声/);
  assert.match(withMusic, /\n\nnon_diegetic_music:.*咖啡厅轻柔背景音乐/);

  const i2v = prepareComfyVideoPrompt({
    rawPrompt: '画面中不要出现任何文字：微风吹拂窗帘',
    workflow: SAMPLE_MINIMAX_H3_API_WF,
    hasFirstFrame: true,
  });
  assert.match(i2v, /^For the target video, at 0\.00 seconds into the target video, <Picture 1>/);

  const fl2v = prepareComfyVideoPrompt({
    rawPrompt: '微风吹拂窗帘',
    workflow: SAMPLE_MINIMAX_H3_API_WF,
    hasFirstFrame: true,
    hasLastFrame: true,
    durationSec: 8,
  });
  assert.match(fl2v, /Picture 2 \(from Shot 1\) aligns with the 8\.00-second mark/);

  const fl2vH3Grid = prepareComfyVideoPrompt({
    rawPrompt: '樱木花道直冲篮下起跳',
    workflow: {
      '12': {
        class_type: 'MiniMaxH3ImageToVideo',
        inputs: { width: 1280, height: 736, length: 124 },
      },
    },
    hasFirstFrame: true,
    hasLastFrame: true,
    durationSec: 4,
  });
  assert.match(fl2vH3Grid, /Picture 2 \(from Shot 1\) aligns with the 5\.17-second mark/);

  const roarPrompt = prepareComfyVideoPrompt({
    rawPrompt: '樱木花道在篮下仰天振臂怒吼庆祝，全场观众沸腾欢呼。',
    workflow: SAMPLE_MINIMAX_H3_API_WF,
    hasFirstFrame: true,
  });
  assert.match(roarPrompt, /no dialogue, no voiceover, no narration, no speech/);
  assert.doesNotMatch(roarPrompt, /lips closed/);

  const dialogue = prepareComfyVideoPrompt({
    rawPrompt: '女生微笑说 <d>[Chinese] 你好</d>',
    workflow: SAMPLE_MINIMAX_H3_API_WF,
    hasFirstFrame: false,
  });
  assert.match(dialogue, /<d>\[Chinese\] 你好<\/d>/);
  assert.doesNotMatch(dialogue, /zero human voice/);

  const manual = 'integrated_multimodal_description: [Shot 1] custom\noverall_soundscape: rain\nnon_diegetic_music: N/A';
  assert.equal(
    prepareComfyVideoPrompt({
      rawPrompt: manual,
      workflow: SAMPLE_MINIMAX_H3_API_WF,
    }),
    manual
  );
});

test('injectComfyWorkflowInputs bypasses Turbo LoRA and switches to 20 steps in high quality mode', () => {
  const wf = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors', weight_dtype: 'default' },
    },
    '2': {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model: ['1', 0],
        lora_name: 'minimax_h3_fl2v_turbo_8step_v1.2_768p_comfyui_bf16.safetensors',
        strength_model: 1.0,
      },
      _meta: { title: 'MiniMax-H3 Turbo 8-Step v1.2' },
    },
    '12': {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: { width: 1280, height: 736, length: 124 },
    },
    '15': {
      class_type: 'BasicScheduler',
      inputs: { model: ['23', 0], scheduler: 'simple', steps: 8, denoise: 1.0 },
      _meta: { title: 'Scheduler (8 Steps Simple)' },
    },
    '22': {
      class_type: 'ModelAttentionBackend',
      inputs: { model: ['2', 0], attention: 'comfy kitchen attention' },
    },
    '23': {
      class_type: 'MiniMaxH3SigmaShift',
      inputs: { model: ['22', 0], shift_video: 12.0, shift_audio: 3.0 },
    },
  };

  const turboOut = injectComfyWorkflowInputs(wf, {
    prompt: 'test',
    qualityMode: 'turbo',
  });
  assert.ok(turboOut['2']);
  assert.deepEqual(turboOut['22'].inputs.model, ['2', 0]);
  assert.equal(turboOut['15'].inputs.steps, 8);

  const highOut = injectComfyWorkflowInputs(wf, {
    prompt: 'test',
    qualityMode: 'high',
  });
  assert.equal(highOut['2'], undefined);
  assert.deepEqual(highOut['22'].inputs.model, ['1', 0]);
  assert.equal(highOut['15'].inputs.steps, 20);
  assert.match(String(highOut['15']._meta?.title || ''), /20 Steps/);
});

test('ComfyUI monitor parsers handle crystools, queue status, executing labels, and step progress', () => {
  assert.equal(mapComfyNodeClassToChineseLabel('SamplerCustomAdvanced'), '采样渲染');
  assert.equal(mapComfyNodeClassToChineseLabel('VAEDecodeAudio'), '解码音频');
  assert.equal(mapComfyNodeClassToChineseLabel('VAEDecode'), '解码视频');
  assert.equal(mapComfyNodeClassToChineseLabel('SaveVideo'), '保存视频');

  const labelMap = buildNodeLabelMapFromWorkflows([SAMPLE_MINIMAX_H3_API_WF]);
  assert.equal(labelMap['120'], '采样渲染');
  assert.equal(labelMap['92'], '保存视频');

  let snap = createInitialComfySnapshot('http://127.0.0.1:8188');
  const hwPatch = parseComfyWsMessage(
    {
      type: 'crystools.monitor',
      data: {
        cpu_utilization: 2.4,
        ram_total: 189928583168,
        ram_used: 60340375552,
        ram_used_percent: 32.7,
        gpus: [
          {
            gpu_utilization: 99.6,
            gpu_temperature: 53.2,
            vram_total: 102641958912,
            vram_used: 53800861696,
            vram_used_percent: 52.4,
          },
        ],
      },
    },
    snap,
    labelMap
  );
  assert.ok(hwPatch);
  snap = { ...snap, ...hwPatch };
  assert.equal(snap.connected, true);
  assert.equal(snap.source, 'crystools');
  assert.equal(snap.cpuPercent, 2);
  assert.equal(snap.ramPercent, 33);
  assert.equal(snap.gpuPercent, 100);
  assert.equal(snap.vramPercent, 52);
  assert.equal(snap.tempC, 53);

  snap = {
    ...snap,
    ...parseComfyWsMessage(
      { type: 'status', data: { status: { exec_info: { queue_remaining: 2 } } } },
      snap,
      labelMap
    ),
  };
  assert.equal(snap.queueRemaining, 2);

  snap = {
    ...snap,
    ...parseComfyWsMessage({ type: 'executing', data: { node: '120' } }, snap, labelMap),
  };
  assert.equal(snap.executingLabel, '采样渲染');

  snap = {
    ...snap,
    ...parseComfyWsMessage(
      { type: 'progress', data: { value: 5, max: 8, node: '120' } },
      snap,
      labelMap
    ),
  };
  assert.equal(snap.stepValue, 5);
  assert.equal(snap.stepMax, 8);
  assert.equal(snap.stepPercent, 63);

  snap = {
    ...snap,
    ...parseComfyWsMessage(
      { type: 'status', data: { status: { exec_info: { queue_remaining: 0 } } } },
      snap,
      labelMap
    ),
  };
  assert.equal(snap.queueRemaining, 0);
  assert.equal(snap.executingLabel, null);
  assert.equal(snap.stepPercent, null);

  snap = {
    ...snap,
    ...parseComfyWsMessage(
      {
        type: 'progress_state',
        data: {
          nodes: {
            '92': { state: 'running', value: 1, max: 2 },
          },
        },
      },
      snap,
      labelMap
    ),
  };
  assert.equal(snap.executingLabel, '保存视频');
  assert.equal(snap.stepPercent, 50);
});

test('ComfyUI multi-node progress map isolates prompt_ids, queue positions, and canvas scopes', () => {
  const nowMs = Date.now();
  const promptExecState = new Map<string, PromptExecState>([
    [
      'pid-a',
      {
        executingNodeId: '17',
        executingLabel: '采样渲染',
        stepValue: 5,
        stepMax: 8,
        stepPercent: 63,
        updatedAt: new Date(nowMs).toISOString(),
      },
    ],
  ]);

  const mapped = buildComfyNodeProgressMap({
    bindings: [
      {
        promptId: 'pid-a',
        canvasId: 'canvas-1',
        nodeId: 'node-a',
        nodeTitle: '分镜1',
        baseUrl: 'http://127.0.0.1:8188',
        registeredAt: nowMs - 20_000,
      },
      {
        promptId: 'pid-b',
        canvasId: 'canvas-1',
        nodeId: 'node-b',
        nodeTitle: '分镜2',
        baseUrl: 'http://127.0.0.1:8188',
        registeredAt: nowMs - 15_000,
      },
      {
        promptId: 'pid-c',
        canvasId: 'canvas-2',
        nodeId: 'node-c',
        nodeTitle: '另一画布镜头',
        baseUrl: 'http://127.0.0.1:8188',
        registeredAt: nowMs - 12_000,
      },
    ],
    queueRunningIds: ['pid-a'],
    queuePendingIds: ['pid-b', 'pid-c', 'pid-external'],
    activePromptId: 'pid-a',
    promptExecState,
    nowMs,
  });

  assert.equal(mapped.activePromptId, 'pid-a');
  assert.equal(mapped.activeNodeId, 'node-a');
  assert.equal(mapped.activeNodeTitle, '分镜1');
  assert.equal(mapped.nodeProgress['node-a']?.state, 'running');
  assert.equal(mapped.nodeProgress['node-a']?.executingLabel, '采样渲染');
  assert.equal(mapped.nodeProgress['node-a']?.stepValue, 5);
  assert.equal(mapped.nodeProgress['node-a']?.stepMax, 8);
  assert.equal(mapped.nodeProgress['node-a']?.stepPercent, 63);
  assert.equal(mapped.nodeProgress['node-b']?.state, 'queued');
  assert.equal(mapped.nodeProgress['node-b']?.queuePosition, 1);
  assert.equal(mapped.nodeProgress['node-b']?.queueTotal, 4);
  assert.equal(mapped.nodeProgress['node-c']?.state, 'queued');
  assert.equal(mapped.nodeProgress['node-c']?.queuePosition, 2);

  const fullSnap = {
    ...createInitialComfySnapshot('http://127.0.0.1:8188'),
    connected: true,
    queueRemaining: 4,
    activePromptId: mapped.activePromptId,
    activeNodeId: mapped.activeNodeId,
    activeNodeTitle: mapped.activeNodeTitle,
    nodeProgress: mapped.nodeProgress,
  };

  const c1 = filterComfySnapshotForCanvas(fullSnap, 'canvas-1');
  assert.deepEqual(Object.keys(c1.nodeProgress).sort(), ['node-a', 'node-b']);
  assert.equal(c1.activeNodeTitle, '分镜1');

  const c2 = filterComfySnapshotForCanvas(fullSnap, 'canvas-2');
  assert.deepEqual(Object.keys(c2.nodeProgress), ['node-c']);
  assert.equal(c2.activeNodeId, null);
  assert.equal(c2.activeNodeTitle, '其他画布 · 分镜1');
});

test('isTransientComfyNetworkError classifies transient timeouts/sockets accurately', () => {
  const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  assert.equal(isTransientComfyNetworkError(timeoutErr), true);
  assert.equal(isTransientComfyNetworkError(new Error('fetch failed')), true);
  assert.equal(
    isTransientComfyNetworkError(
      Object.assign(new Error('request error'), { cause: { code: 'ECONNRESET' } })
    ),
    true
  );
  assert.equal(
    isTransientComfyNetworkError(new Error('从 ComfyUI 下载生成视频失败（HTTP 400）。')),
    false
  );
  assert.equal(isTransientComfyNetworkError(new Error('validation failed')), false);
});

test('downloadComfyOutput retries transient 503/socket errors and fails fast on 404', async () => {
  let mode: 'flaky' | 'not_found' = 'flaky';
  let calls = 0;

  const server = createServer((req, res) => {
    calls += 1;
    if (mode === 'not_found') {
      res.writeHead(404);
      res.end('missing');
      return;
    }
    if (calls === 1) {
      res.writeHead(503);
      res.end('busy');
      return;
    }
    if (calls === 2) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    res.end(Buffer.from('RETRY_OK_MP4'));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const out = await downloadComfyOutput(
      baseUrl,
      undefined,
      { filename: 'test.mp4', subfolder: 'video', type: 'output' },
      { maxAttempts: 3, retryDelayMs: 10, timeoutMs: 2_000 }
    );
    assert.equal(calls, 3);
    assert.equal(out.ext, 'mp4');
    assert.equal(out.buffer.toString('utf8'), 'RETRY_OK_MP4');

    mode = 'not_found';
    calls = 0;
    await assert.rejects(
      () =>
        downloadComfyOutput(
          baseUrl,
          undefined,
          { filename: 'missing.mp4', subfolder: '', type: 'output' },
          { maxAttempts: 3, retryDelayMs: 10, timeoutMs: 2_000 }
        ),
      /HTTP 404/
    );
    assert.equal(calls, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('ComfyUI videoEngine automatically syncs template summaries, graphs, and titles to MiniMax H3', () => {
  assert.equal(getDefaultVideoModelForEngine('comfyui'), 'comfyui-video');
  assert.equal(getDefaultVideoModelForEngine('gflow'), 'gflow-omni-1.2-flash');

  assert.equal(
    syncVideoTextForEngine('主镜头 · Omni 1.2 Flash', 'comfyui'),
    '主镜头 · MiniMax H3'
  );
  assert.equal(
    syncVideoTextForEngine('分镜 1 视频（Omni · 6 秒）', 'comfyui'),
    '分镜 1 视频（MiniMax H3 · 6 秒）'
  );
  assert.equal(
    syncVideoTextForEngine('分镜 2 视频（Veo Lite · 6 秒）', 'comfyui'),
    '分镜 2 视频（MiniMax H3 · 6 秒）'
  );
  assert.equal(
    syncVideoTextForEngine('主镜头 · MiniMax H3', 'gflow'),
    '主镜头 · Omni 1.2 Flash'
  );
  assert.equal(syncVideoTextForEngine('咖啡厅女孩', 'comfyui'), '咖啡厅女孩');

  const summaries = listCanvasTemplateSummaries('comfyui');
  const quickSummary = summaries.find((s) => s.id === 't2v-quick');
  assert.equal(quickSummary?.nameZh, '快速文生视频（MiniMax H3）');
  assert.match(quickSummary?.descriptionZh || '', /MiniMax H3/);

  const quickGraph = getCanvasTemplateById('t2v-quick')!.buildGraph('comfyui');
  const mainVid = quickGraph.nodes.find((n) => n.id === 'video-main');
  assert.equal(mainVid?.data?.title, '主镜头 · MiniMax H3');
  assert.equal(mainVid?.data?.model, 'comfyui-video');
  assert.equal(mainVid?.data?.maxCredits, 0);

  const i2vGraph = getCanvasTemplateById('i2v-first-last')!.buildGraph('comfyui');
  const transVid = i2vGraph.nodes.find((n) => n.id === 'video-transition');
  assert.equal(transVid?.data?.model, 'comfyui-video');
  assert.match(String(transVid?.data?.title || ''), /MiniMax H3/);

  const sbGraph = getCanvasTemplateById('storyboard-film')!.buildGraph('comfyui');
  const shot1 = sbGraph.nodes.find((n) => n.id === 'video-shot1');
  const shot2 = sbGraph.nodes.find((n) => n.id === 'video-shot2');
  assert.equal(shot1?.data?.model, 'comfyui-video');
  assert.equal(shot2?.data?.model, 'comfyui-video');
  assert.equal(shot1?.data?.title, '分镜 1 视频（MiniMax H3 · 6 秒）');
  assert.equal(shot2?.data?.title, '分镜 2 视频（MiniMax H3 · 6 秒）');
});

test('AI Director defaults add_node and expand_storyboard to ComfyUI MiniMax H3 unless user requests Omni/Veo', () => {
  const aiJson = JSON.stringify({
    reply: '已添加视频节点并拆镜',
    actions: [
      {
        type: 'add_node',
        nodeType: 'video',
        title: '主镜头 · Omni 1.2 Flash',
        prompt: '画面中不要出现任何文字：午后咖啡厅',
      },
      {
        type: 'expand_storyboard',
        plan: {
          title: '咖啡厅短片',
          visualStyle: '电影感',
          logline: '安静下午',
          voiceoverText: '',
          aspectRatio: '16:9',
          videoModel: 'gflow-omni-1.2-flash',
          characters: [],
          shots: [
            {
              index: 1,
              title: '窗边喝咖啡',
              summary: '女生喝咖啡',
              camera: '缓慢推进',
              durationSec: 6,
              characters: [],
              imagePrompt: '画面中不要出现任何文字：女生喝咖啡',
              videoPrompt: '画面中不要出现任何文字：女生喝咖啡运镜',
            },
          ],
        },
      },
    ],
  });

  const parsedComfy = parseCanvasAgentResponse(aiJson, {
    defaultVideoModel: 'comfyui-video',
    userMessage: '帮我加个视频镜头并拆解咖啡厅短片',
  });
  assert.equal(parsedComfy.actions[0]?.type, 'add_node');
  if (parsedComfy.actions[0]?.type === 'add_node') {
    assert.equal(parsedComfy.actions[0].model, 'comfyui-video');
    assert.equal(parsedComfy.actions[0].title, '主镜头 · MiniMax H3');
    assert.equal(parsedComfy.actions[0].maxCredits, 0);
  }
  assert.equal(parsedComfy.actions[1]?.type, 'expand_storyboard');
  if (parsedComfy.actions[1]?.type === 'expand_storyboard') {
    assert.equal(parsedComfy.actions[1].plan.videoModel, 'comfyui-video');
  }

  const applied = applyCanvasAgentActions(
    { version: 1, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
    parsedComfy.actions,
    { defaultVideoEngine: 'comfyui' }
  );
  const vidNodes = applied.graph.nodes.filter((n) => n.type === 'video' && n.data?.referenceMode !== 'video_assemble');
  assert.ok(vidNodes.length >= 2);
  for (const v of vidNodes) {
    assert.equal(v.data?.model, 'comfyui-video');
    assert.equal(v.data?.maxCredits, 0);
    assert.match(String(v.data?.title || ''), /MiniMax H3/);
  }

  const parsedExplicitFlow = parseCanvasAgentResponse(aiJson, {
    defaultVideoModel: 'comfyui-video',
    userMessage: '这个镜头请用 Omni 1.2 Flash 生成',
  });
  if (parsedExplicitFlow.actions[1]?.type === 'expand_storyboard') {
    assert.equal(parsedExplicitFlow.actions[1].plan.videoModel, 'gflow-omni-1.2-flash');
  }
});

test('injectComfyWorkflowInputs auto-synthesizes FL2V last_frame nodes for MiniMaxH3ImageToVideo and balances image references', () => {
  const singleLoadH3 = {
    '6': {
      class_type: 'PrimitiveStringMultiline',
      inputs: { value: '{{PROMPT}}' },
    },
    '7': {
      class_type: 'LoadImage',
      inputs: { image: '{{FIRST_FRAME}}', upload: 'image' },
    },
    '9': {
      class_type: 'GetImageSize',
      inputs: { image: ['8', 0] },
    },
    '12': {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: {
        prompt: ['6', 0],
        width: ['9', 0],
        height: ['9', 1],
        first_frame: ['8', 0],
      },
    },
  };

  const i2vOnly = injectComfyWorkflowInputs(singleLoadH3, {
    prompt: '咖啡厅推进镜头',
    firstFrameName: 'first.png',
  });
  assert.equal(i2vOnly['7'].inputs.image, 'first.png');
  assert.equal(i2vOnly['12'].inputs.last_frame, undefined);
  assert.equal(i2vOnly.vs_last_frame_load, undefined);

  const fl2v = injectComfyWorkflowInputs(singleLoadH3, {
    prompt: '咖啡厅首尾帧过渡',
    firstFrameName: 'first.png',
    lastFrameName: 'last.png',
  });
  assert.equal(fl2v['7'].inputs.image, 'first.png');
  assert.equal(fl2v.vs_last_frame_load?.class_type, 'LoadImage');
  assert.equal(fl2v.vs_last_frame_load?.inputs.image, 'last.png');
  assert.equal(fl2v.vs_last_frame_scale?.class_type, 'ImageScale');
  assert.deepEqual(fl2v.vs_last_frame_scale?.inputs.image, ['vs_last_frame_load', 0]);
  assert.deepEqual(fl2v.vs_last_frame_scale?.inputs.width, ['9', 0]);
  assert.deepEqual(fl2v.vs_last_frame_scale?.inputs.height, ['9', 1]);
  assert.equal(fl2v.vs_last_frame_scale?.inputs.upscale_method, 'lanczos');
  assert.equal(fl2v.vs_last_frame_scale?.inputs.crop, 'center');
  assert.deepEqual(fl2v['12'].inputs.last_frame, ['vs_last_frame_scale', 0]);

  // Original workflow must not be mutated
  assert.equal('last_frame' in singleLoadH3['12'].inputs, false);

  // Balanced reference selection guarantees slot 1 for scene anchor + up to 2 characters
  assert.deepEqual(
    selectBalancedImageReferences(
      ['/anchor/scene1.png', '/anchor/scene2.png'],
      ['@林晚', '@小明', '@路人'],
      3
    ),
    ['/anchor/scene1.png', '@林晚', '@小明']
  );
  assert.deepEqual(
    selectBalancedImageReferences(
      ['/anchor/scene1.png', '/anchor/scene2.png'],
      ['@林晚'],
      3
    ),
    ['/anchor/scene1.png', '@林晚', '/anchor/scene2.png']
  );
});
