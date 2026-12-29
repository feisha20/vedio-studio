import assert from 'node:assert/strict';
import test from 'node:test';

import { matchAgentBatchFilesToScenes } from '../lib/gflow/flow-mcp-client';
import { normalizeProviderSettings } from '../lib/provider-settings';
import {
  computePipelineExecutionPlan,
  selectNextPipelineDispatch,
} from '../shared/lib/canvas/pipeline';
import type { SerializedCanvasGraph } from '../shared/lib/canvas/types';

test('computePipelineExecutionPlan sets dependsOn, executionLane, and isFlowImage accurately', () => {
  const graph: SerializedCanvasGraph = {
    version: 1,
    nodes: [
      { id: 'note-1', type: 'note', position: { x: 0, y: 0 }, data: { title: '导演备注' } },
      { id: 'char-1', type: 'character', position: { x: 100, y: 0 }, data: { title: '@小明', status: 'success' } },
      { id: 'img-1', type: 'image', position: { x: 300, y: 0 }, data: { title: '分镜1图', aspectRatio: '9:16', inputMode: 'generate', status: 'idle' } },
      { id: 'img-2', type: 'image', position: { x: 300, y: 200 }, data: { title: '分镜2图', aspectRatio: '9:16', inputMode: 'generate', status: 'idle' } },
      { id: 'img-3', type: 'image', position: { x: 300, y: 400 }, data: { title: '分镜3图', aspectRatio: '16:9', inputMode: 'generate', status: 'idle' } },
      { id: 'aud-1', type: 'audio', position: { x: 300, y: 600 }, data: { title: '旁白配音', status: 'idle' } },
      { id: 'vid-1', type: 'video', position: { x: 600, y: 0 }, data: { title: '分镜1视频', aspectRatio: '9:16', inputMode: 'generate', status: 'idle' } },
      { id: 'asm-1', type: 'video', position: { x: 900, y: 0 }, data: { title: '成片拼接', model: 'gflow-video-assemble', referenceMode: 'video_assemble', status: 'idle' } },
    ],
    edges: [
      { id: 'e0', source: 'note-1', target: 'img-1' },
      { id: 'e1', source: 'char-1', target: 'img-1' },
      { id: 'e2', source: 'char-1', target: 'img-2' },
      { id: 'e3', source: 'img-1', target: 'vid-1' },
      { id: 'e4', source: 'vid-1', target: 'asm-1' },
      { id: 'e5', source: 'aud-1', target: 'asm-1' },
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  };

  const plan = computePipelineExecutionPlan(graph, { mode: 'pending' });
  const byId = new Map(plan.items.map((it) => [it.nodeId, it]));

  assert.deepEqual(byId.get('img-1')?.dependsOn, ['char-1']);
  assert.equal(byId.get('img-1')?.executionLane, 'flow');
  assert.equal(byId.get('img-1')?.isFlowImage, true);
  assert.equal(byId.get('img-1')?.aspectRatio, '9:16');

  assert.equal(byId.get('aud-1')?.executionLane, 'local');
  assert.equal(byId.get('asm-1')?.executionLane, 'local');
  assert.equal(byId.get('vid-1')?.executionLane, 'flow');
  assert.equal(byId.get('vid-1')?.isFlowImage, false);
});

test('selectNextPipelineDispatch runs local audio in parallel with Flow Agent image batch and respects aspect grouping', () => {
  const items = [
    { nodeId: 'char-1', nodeType: 'character' as const, status: 'success' as const, dependsOn: [], executionLane: 'flow' as const, isFlowImage: false },
    { nodeId: 'img-1', nodeType: 'image' as const, status: 'pending' as const, dependsOn: ['char-1'], executionLane: 'flow' as const, isFlowImage: true, aspectRatio: '9:16' },
    { nodeId: 'img-2', nodeType: 'image' as const, status: 'pending' as const, dependsOn: ['char-1'], executionLane: 'flow' as const, isFlowImage: true, aspectRatio: '9:16' },
    { nodeId: 'img-3', nodeType: 'image' as const, status: 'pending' as const, dependsOn: ['char-1'], executionLane: 'flow' as const, isFlowImage: true, aspectRatio: '16:9' },
    { nodeId: 'aud-1', nodeType: 'audio' as const, status: 'pending' as const, dependsOn: [], executionLane: 'local' as const, isFlowImage: false },
    { nodeId: 'vid-1', nodeType: 'video' as const, status: 'pending' as const, dependsOn: ['img-1'], executionLane: 'flow' as const, isFlowImage: false },
  ];

  const batchDecisions = selectNextPipelineDispatch(items, {
    flowLaneBusy: false,
    localRunningCount: 0,
    maxLocalConcurrency: 2,
    enableFlowImageBatch: true,
  });

  assert.deepEqual(batchDecisions, [
    { kind: 'local', nodeIds: ['aud-1'] },
    { kind: 'flow_image_batch', nodeIds: ['img-1', 'img-2'], aspectRatio: '9:16' },
  ]);

  const fallbackDecisions = selectNextPipelineDispatch(items, {
    flowLaneBusy: false,
    localRunningCount: 1,
    maxLocalConcurrency: 2,
    enableFlowImageBatch: false,
  });
  assert.deepEqual(fallbackDecisions, [
    { kind: 'local', nodeIds: ['aud-1'] },
    { kind: 'flow_single', nodeId: 'img-1' },
  ]);

  const busyFlowDecisions = selectNextPipelineDispatch(items, {
    flowLaneBusy: true,
    localRunningCount: 0,
    maxLocalConcurrency: 2,
    enableFlowImageBatch: true,
  });
  assert.deepEqual(busyFlowDecisions, [
    { kind: 'local', nodeIds: ['aud-1'] },
  ]);
});

test('matchAgentBatchFilesToScenes maps scene-NN filenames accurately and ignores out-of-range files', () => {
  const mapped = matchAgentBatchFilesToScenes(
    [
      '/tmp/proj/scene-07.png',
      '/tmp/proj/scene-08.jpg',
      '/tmp/proj/scene-09-v2.webp',
      '/tmp/proj/scene-01.png',
      '/tmp/proj/scene-99.png',
      '/tmp/proj/other.png',
    ],
    7,
    4
  );

  assert.deepEqual(mapped.get(0), ['/tmp/proj/scene-07.png']);
  assert.deepEqual(mapped.get(1), ['/tmp/proj/scene-08.jpg']);
  assert.deepEqual(mapped.get(2), ['/tmp/proj/scene-09-v2.webp']);
  assert.equal(mapped.get(3), undefined);
  assert.equal(mapped.size, 3);
});

test('normalizeProviderSettings defaults and clamps Flow MCP pacing and batch image settings', () => {
  const defaults = normalizeProviderSettings({});
  assert.equal(defaults.flowMcpPauseMinSec, 5);
  assert.equal(defaults.flowMcpPauseMaxSec, 15);
  assert.equal(defaults.flowMcpBatchImages, true);

  const clamped = normalizeProviderSettings({
    flowMcpPauseMinSec: 30,
    flowMcpPauseMaxSec: 10,
    flowMcpBatchImages: false,
  });
  assert.equal(clamped.flowMcpPauseMinSec, 30);
  assert.equal(clamped.flowMcpPauseMaxSec, 30);
  assert.equal(clamped.flowMcpBatchImages, false);

  const bounded = normalizeProviderSettings({
    flowMcpPauseMinSec: -5,
    flowMcpPauseMaxSec: 999,
  });
  assert.equal(bounded.flowMcpPauseMinSec, 0);
  assert.equal(bounded.flowMcpPauseMaxSec, 180);
});
