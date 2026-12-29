import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyCanvasAgentActions,
  parseCanvasAgentResponse,
} from '../shared/lib/canvas/agent-actions';
import type { SerializedCanvasGraph } from '../shared/lib/canvas/types';

test('parseCanvasAgentResponse handles fences, plain conversational fallback, and drops malformed actions', () => {
  const plain = parseCanvasAgentResponse('这个想法很棒，建议先从远景开场。');
  assert.equal(plain.reply, '这个想法很棒，建议先从远景开场。');
  assert.equal(plain.actions.length, 0);

  const fenced = parseCanvasAgentResponse(`\`\`\`json
{
  "reply": "已为你修改并新增节点",
  "actions": [
    { "type": "update_node", "nodeId": "vid-1", "patch": { "duration": 6, "title": "新标题" } },
    { "type": "add_node", "nodeId": "tmp-a", "nodeType": "note", "title": "导演说明", "noteText": "暖光" },
    { "type": "bad_action" },
    { "type": "connect", "sourceNodeId": "tmp-a", "targetNodeId": "vid-1" },
    { "type": "run_pipeline", "mode": "pending" }
  ]
}
\`\`\``);

  assert.equal(fenced.reply, '已为你修改并新增节点');
  assert.equal(fenced.actions.length, 4);
  assert.equal(fenced.actions[0].type, 'update_node');
  assert.equal(fenced.actions[0].patch.duration, '6');
  assert.equal(fenced.actions[1].type, 'add_node');
  assert.equal(fenced.actions[2].type, 'connect');
  assert.equal(fenced.actions[3].type, 'run_pipeline');
});

test('applyCanvasAgentActions mutates all canvas element types while preserving existing media', () => {
  const graph: SerializedCanvasGraph = {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [
      {
        id: 'img-1',
        type: 'image',
        position: { x: 80, y: 80 },
        data: {
          title: '原图',
          prompt: 'old prompt',
          image: { url: '/api/media/local/keep.png', source: 'generated' },
          status: 'success',
        },
      },
      {
        id: 'vid-1',
        type: 'video',
        position: { x: 420, y: 80 },
        data: {
          title: '原视频',
          prompt: 'old vid',
          duration: '8',
          video: { url: '/api/media/local/keep.mp4', source: 'generated' },
          status: 'success',
        },
      },
      {
        id: 'tmp-del',
        type: 'text',
        position: { x: 80, y: 320 },
        data: { title: '待删节点' },
      },
    ],
    edges: [
      { id: 'e1', source: 'img-1', target: 'vid-1' },
      { id: 'e2', source: 'tmp-del', target: 'vid-1' },
    ],
  };

  const res = applyCanvasAgentActions(
    graph,
    [
      {
        type: 'update_node',
        nodeId: 'img-1',
        patch: { title: '霓虹初现', prompt: 'NO TEXT IN THE IMAGE: neon bamboo' },
      },
      {
        type: 'add_node',
        nodeId: 'tmp-new',
        nodeType: 'audio',
        title: '旁白',
        voice: 'zh-CN-YunjianNeural',
        prompt: '夜雨初歇',
      },
      { type: 'connect', sourceNodeId: 'tmp-new', targetNodeId: 'vid-1' },
      { type: 'delete_nodes', nodeIds: ['tmp-del'] },
      { type: 'auto_layout' },
      { type: 'rename_canvas', title: '赛博新片' },
      { type: 'focus_node', nodeId: 'img-1' },
      { type: 'run_nodes', nodeIds: ['vid-1'] },
    ],
    { selectedNodeId: 'img-1' }
  );

  // Media preserved on update
  const img = res.graph.nodes.find((n) => n.id === 'img-1');
  assert.equal(img?.data?.title, '霓虹初现');
  assert.equal(
    (img?.data?.image as { url?: string } | undefined)?.url,
    '/api/media/local/keep.png'
  );

  // Deleted node + incident edge removed
  assert.ok(!res.graph.nodes.some((n) => n.id === 'tmp-del'));
  assert.ok(!res.graph.edges.some((e) => e.source === 'tmp-del'));

  // Added audio node connected to vid-1
  assert.ok(res.graph.nodes.some((n) => n.id === 'tmp-new'));
  assert.ok(
    res.graph.edges.some((e) => e.source === 'tmp-new' && e.target === 'vid-1')
  );

  assert.equal(res.renamedTitle, '赛博新片');
  assert.equal(res.didAutoLayout, true);
  assert.equal(res.focusNodeId, 'img-1');
  assert.deepEqual(res.runCommands, [{ kind: 'nodes', nodeIds: ['vid-1'] }]);
  assert.ok(res.actionSummaries.length >= 5);
});
