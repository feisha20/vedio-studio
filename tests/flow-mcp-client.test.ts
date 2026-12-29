import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildFlowMcpGenerateScene,
  extractFlowProjectIdFromUrl,
  getFlowMcpCandidateUrls,
  mapGflowImageModelToFlowMcp,
  mapGflowVideoModelToFlowMcp,
  toFlowMcpProjectFolder,
} from '../lib/gflow/flow-mcp-client';
import { normalizeProviderSettings } from '../lib/provider-settings';

test('getFlowMcpCandidateUrls prioritizes configured URL, trims slashes, and deduplicates defaults', () => {
  const urls = getFlowMcpCandidateUrls('http://127.0.0.1:8788///');
  assert.equal(urls[0], 'http://127.0.0.1:8788');
  assert.ok(urls.includes('http://127.0.0.1:8787'));
  assert.equal(new Set(urls).size, urls.length);
});

test('extractFlowProjectIdFromUrl and toFlowMcpProjectFolder handle UUIDs and Chinese titles', () => {
  assert.equal(
    extractFlowProjectIdFromUrl(
      'https://flow.google.com/project/932c808d-b625-467f-b0a3-7ccd60287049?hl=en'
    ),
    '932c808d-b625-467f-b0a3-7ccd60287049'
  );
  assert.equal(extractFlowProjectIdFromUrl('https://flow.google.com/?hl=en'), null);

  assert.equal(
    toFlowMcpProjectFolder('932c808d-b625-467f-b0a3-7ccd60287049', '次元海风决战'),
    '932c808d-b625-467f-b0a3-7ccd60287049'
  );
  assert.equal(toFlowMcpProjectFolder(null, '次元海风决战'), 'studio-project');
  assert.equal(toFlowMcpProjectFolder(null, 'My Short Film!'), 'My_Short_Film');
});

test('mapGflow models map cleanly to flow-mcp labels', () => {
  assert.equal(mapGflowImageModelToFlowMcp('nano3'), undefined);
  assert.equal(mapGflowImageModelToFlowMcp('nano2'), undefined);
  assert.equal(mapGflowImageModelToFlowMcp('nano2-lite'), 'Nano Banana 2 Lite');

  assert.equal(mapGflowVideoModelToFlowMcp('omni-1.2-flash'), 'Omni 1.2 Flash');
  assert.equal(mapGflowVideoModelToFlowMcp('omni-1.2'), 'Omni 1.2');
  assert.equal(mapGflowVideoModelToFlowMcp('veo-lite'), 'Veo 3.1 - Lite');
});

test('buildFlowMcpGenerateScene maps image, i2v, r2v, and caps cleanly', () => {
  const imgScene = buildFlowMcpGenerateScene(
    {
      kind: 'image',
      req: {
        prompt: 'wide ocean cliff @鸣人',
        model: 'nano3',
        aspect: '16:9',
        resolution: '2k',
        referenceEntityNames: ['@鸣人', '路飞', '乔巴', '索隆'],
        outFileRelative: 'a.png',
        outFileAbs: '/tmp/a.png',
      },
    },
    { refPaths: ['/uploads/bg.png'] }
  );
  assert.equal(imgScene.type, 'image');
  assert.equal(imgScene.download_quality, 'upscaled');
  assert.equal(imgScene.model, undefined);
  assert.deepEqual(imgScene.reference_images, [
    '/uploads/bg.png',
    'asset:鸣人',
    'asset:路飞',
  ]);

  const i2vScene = buildFlowMcpGenerateScene(
    {
      kind: 'video',
      req: {
        mode: 'i2v',
        prompt: 'slow push-in',
        model: 'omni-1.2-flash',
        aspect: '16:9',
        duration: 14,
        resolution: '720p',
        maxCredits: 30,
        referenceEntityNames: ['鸣人'],
        outFileRelative: 'v.mp4',
        outFileAbs: '/tmp/v.mp4',
      },
    },
    { firstFrame: '/uploads/start.png', lastFrame: '/uploads/end.png' }
  );
  assert.equal(i2vScene.first_frame, '/uploads/start.png');
  assert.equal(i2vScene.last_frame, '/uploads/end.png');
  assert.equal(i2vScene.duration, 10);
  assert.equal(i2vScene.reference_images, undefined);

  const r2vVeoScene = buildFlowMcpGenerateScene(
    {
      kind: 'video',
      req: {
        mode: 'r2v',
        prompt: 'hero walks forward',
        model: 'veo-lite',
        aspect: '9:16',
        duration: 6,
        referenceEntityNames: ['路飞'],
        outFileRelative: 'v2.mp4',
        outFileAbs: '/tmp/v2.mp4',
      },
    },
    { refPaths: ['/uploads/ref1.png'] }
  );
  assert.equal(r2vVeoScene.duration, 8);
  assert.equal(r2vVeoScene.resolution, undefined);
  assert.deepEqual(r2vVeoScene.reference_images, ['/uploads/ref1.png', 'asset:路飞']);
});

test('normalizeProviderSettings accepts flow-mcp transport and URL', () => {
  const normalized = normalizeProviderSettings({
    gflowTransport: 'flow-mcp',
    flowMcpUrl: '  http://127.0.0.1:8788  ',
  });
  assert.equal(normalized.gflowTransport, 'flow-mcp');
  assert.equal(normalized.flowMcpUrl, 'http://127.0.0.1:8788');
});
