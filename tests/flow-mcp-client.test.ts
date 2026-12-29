import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import {
  appendMediaCacheBust,
  buildFlowMcpGenerateScene,
  extractFlowProjectIdFromUrl,
  flowMcpListProjectsDetailed,
  flowMcpOpenProject,
  flowMcpThumbKey,
  getFlowMcpCandidateUrls,
  mapGflowImageModelToFlowMcp,
  mapGflowVideoModelToFlowMcp,
  sanitizeFlowMcpPrompt,
  stripCharacterBackdropClause,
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
  assert.equal(imgScene.prompt, 'wide ocean cliff 鸣人');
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
  assert.equal(r2vVeoScene.download_quality, 'original');
  assert.deepEqual(r2vVeoScene.reference_images, ['/uploads/ref1.png', 'asset:路飞']);

  const omni1080Scene = buildFlowMcpGenerateScene({
    kind: 'video',
    req: {
      mode: 'i2v',
      prompt: 'cinematic pan',
      model: 'omni-1.2-flash',
      aspect: '16:9',
      duration: 6,
      resolution: '1080p',
      outFileRelative: 'v3.mp4',
      outFileAbs: '/tmp/v3.mp4',
    },
  }, { firstFrame: '/uploads/f.png' });
  assert.equal(omni1080Scene.resolution, '720p');
  assert.equal(omni1080Scene.download_quality, 'upscaled');

  const omni360Scene = buildFlowMcpGenerateScene({
    kind: 'video',
    req: {
      mode: 'i2v',
      prompt: 'draft pan',
      model: 'omni-1.2-flash',
      aspect: '16:9',
      duration: 6,
      resolution: '360p',
      outFileRelative: 'v4.mp4',
      outFileAbs: '/tmp/v4.mp4',
    },
  }, { firstFrame: '/uploads/f.png' });
  assert.equal(omni360Scene.resolution, '360p');
  assert.equal(omni360Scene.download_quality, 'original');
});

test('normalizeProviderSettings accepts flow-mcp transport and URL', () => {
  const normalized = normalizeProviderSettings({
    gflowTransport: 'flow-mcp',
    flowMcpUrl: '  http://127.0.0.1:8788  ',
  });
  assert.equal(normalized.gflowTransport, 'flow-mcp');
  assert.equal(normalized.flowMcpUrl, 'http://127.0.0.1:8788');
});

test('flowMcpThumbKey isolates Chinese character names and appendMediaCacheBust busts cache', () => {
  const k1 = flowMcpThumbKey('刘备');
  const k2 = flowMcpThumbKey('诸葛亮');
  assert.match(k1, /^flowmcp_[0-9a-f]{12}$/);
  assert.match(k2, /^flowmcp_[0-9a-f]{12}$/);
  assert.notEqual(k1, k2);
  assert.equal(k1, flowMcpThumbKey(' 刘备 '));

  assert.equal(
    appendMediaCacheBust('/api/media/local/characters/p/a.png', 12345),
    '/api/media/local/characters/p/a.png?v=12345'
  );
  assert.equal(
    appendMediaCacheBust('/api/media/local/a.png?foo=1', 99),
    '/api/media/local/a.png?foo=1&v=99'
  );
});

test('sanitizeFlowMcpPrompt strips @mentions and /commands while keeping emails and ratios', () => {
  assert.equal(sanitizeFlowMcpPrompt(', @刘备 walking'), ', 刘备 walking');
  assert.equal(sanitizeFlowMcpPrompt('角色：@刘备。'), '角色：刘备。');
  assert.equal(sanitizeFlowMcpPrompt('@鸣人 and @路飞'), '鸣人 and 路飞');
  assert.equal(sanitizeFlowMcpPrompt('@@刘备'), '刘备');
  assert.equal(
    sanitizeFlowMcpPrompt('contact artist@example.com'),
    'contact artist@example.com'
  );
  assert.equal(sanitizeFlowMcpPrompt('/image cat'), 'image cat');
  assert.equal(sanitizeFlowMcpPrompt('foo /video bar'), 'foo video bar');
  assert.equal(sanitizeFlowMcpPrompt('水墨 / 宣纸 16/9 水墨/宣纸'), '水墨/宣纸 16/9 水墨/宣纸');
});

test('stripCharacterBackdropClause removes studio white-background clauses without losing appearance', () => {
  const bilingual =
    'Traditional Chinese ink wash painting style, Liu Bei, neat black beard；纯白干净无杂物背景，专业柔和棚拍均匀布光，人物居中，无任何风景或多余背景元素，画面中不要出现任何文字。';
  assert.equal(
    stripCharacterBackdropClause(bilingual),
    'Traditional Chinese ink wash painting style, Liu Bei, neat black beard'
  );

  const chinese =
    '水墨风诸葛亮，手持白羽扇；纯白干净无杂物背景，专业柔和棚拍均匀布光，人物居中，无任何风景或多余背景元素，画面中不要出现任何文字。';
  assert.equal(stripCharacterBackdropClause(chinese), '水墨风诸葛亮，手持白羽扇');
});

test('flowMcpListProjectsDetailed and flowMcpOpenProject handle live routes and 404 fallback', async () => {
  let mode: 'full' | 'legacy' = 'full';
  const server = http.createServer((req, res) => {
    const send = (code: number, obj: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'GET' && req.url === '/api/health') {
      return send(200, { name: 'flow-mcp' });
    }
    if (req.method === 'POST' && req.url === '/api/projects') {
      if (mode === 'legacy') return send(404, { error: 'Not found.' });
      return send(200, [
        {
          id: '0d197309-e1c1-4dcf-8a95-420229e6ce13',
          title: '三顾茅庐',
          url: 'https://flow.google.com/project/0d197309-e1c1-4dcf-8a95-420229e6ce13',
          active: true,
        },
        {
          id: '932c808d-b625-467f-b0a3-7ccd60287049',
          title: '鸣人大战草帽',
          url: 'https://flow.google.com/project/932c808d-b625-467f-b0a3-7ccd60287049',
          active: false,
        },
      ]);
    }
    if (req.method === 'POST' && req.url === '/api/open_project') {
      if (mode === 'legacy') return send(404, { error: 'Not found.' });
      return send(200, {
        id: '932c808d-b625-467f-b0a3-7ccd60287049',
        title: '鸣人大战草帽',
        url: 'https://flow.google.com/project/932c808d-b625-467f-b0a3-7ccd60287049',
        switched: true,
      });
    }
    if (req.method === 'POST' && req.url === '/api/status') {
      return send(200, {
        flow: {
          signedIn: true,
          inProject: true,
          url: 'https://flow.google.com/project/0d197309-e1c1-4dcf-8a95-420229e6ce13?hl=en',
        },
      });
    }
    send(404, { error: 'Not found.' });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const prevToken = process.env.FLOW_MCP_TOKEN;
  process.env.FLOW_MCP_TOKEN = 'test-token';
  const cfg = {
    transport: 'flow-mcp' as const,
    mcpUrl: 'http://127.0.0.1:8000/mcp',
    daemonToken: '',
    flowMcpUrl: `http://127.0.0.1:${addr.port}`,
    cliPath: 'gflow',
    profile: 'default',
    defaultProjectId: '',
    maxCredits: 30,
    browserVisibility: 'headless' as const,
  };

  try {
    const fullList = await flowMcpListProjectsDetailed(cfg);
    assert.equal(fullList.synced, true);
    assert.equal(fullList.projects.length, 2);
    assert.equal(fullList.projects[0].title, '三顾茅庐');
    assert.equal(fullList.projects[0].profile, 'flow-mcp-active');
    assert.equal(fullList.projects[1].profile, 'flow-mcp');

    const switched = await flowMcpOpenProject(
      cfg,
      '932c808d-b625-467f-b0a3-7ccd60287049'
    );
    assert.equal(switched.switched, true);
    assert.equal(switched.title, '鸣人大战草帽');

    mode = 'legacy';
    const fallbackList = await flowMcpListProjectsDetailed(cfg);
    assert.equal(fallbackList.synced, false);
    assert.equal(fallbackList.projects.length, 1);
    assert.equal(
      fallbackList.projects[0].projectId,
      '0d197309-e1c1-4dcf-8a95-420229e6ce13'
    );
    assert.match(fallbackList.note || '', /重启/);

    const sameOpen = await flowMcpOpenProject(
      cfg,
      '0d197309-e1c1-4dcf-8a95-420229e6ce13'
    );
    assert.equal(sameOpen.switched, false);

    await assert.rejects(
      () => flowMcpOpenProject(cfg, '932c808d-b625-467f-b0a3-7ccd60287049'),
      /重启/
    );
  } finally {
    if (prevToken === undefined) delete process.env.FLOW_MCP_TOKEN;
    else process.env.FLOW_MCP_TOKEN = prevToken;
    server.close();
  }
});
