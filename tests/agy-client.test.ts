import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AgyAcpDaemon,
  parseAgyAcpModels,
  pickAgyAcpPermissionRejectResponse,
  resolveAgyAcpModelId,
} from '../lib/agy/acp-daemon';
import {
  buildAgyPrintArgs,
  normalizeAgyModelForExecution,
  parseAgyModelsOutput,
  parseAgyPrintJsonOutput,
  parseAgyUsageOutput,
} from '../lib/agy/client';

test('parseAgyModelsOutput parses live model list and strips spinner/ANSI lines', () => {
  const sample = [
    '\u001b[2K\r⠋ Fetching available models...',
    'gemini-4-neon-high\tGemini Neon (High)',
    'gemini-4-hydrogen-medium      Gemini Hydrogen (Medium)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    'claude-sonnet-5-5-high        Claude Sonnet 5.5 (High)',
    'gemini-4-neon-high            Gemini Neon (High)', // duplicate ignored
  ].join('\n');

  const parsed = parseAgyModelsOutput(sample);
  assert.equal(parsed.length, 4);
  assert.deepEqual(parsed[0], {
    id: 'gemini-4-neon-high',
    label: 'Gemini Neon (High)',
    family: 'gemini',
  });
  assert.equal(parsed[2].family, 'orchestrator');
  assert.equal(parsed[3].family, 'claude');
});

test('parseAgyUsageOutput parses TSV quota rows cleanly', () => {
  const sample = [
    'Gemini Models\tWeekly Limit Remaining\t96%\t2027-01-04T01:29:00Z',
    'Gemini Models\tFive Hour Limit Remaining\t88%\t2026-12-29T03:13:58Z',
    'Claude and GPT models\tWeekly Limit Remaining\t100%\t',
  ].join('\n');

  const rows = parseAgyUsageOutput(sample);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].remaining, '96%');
  assert.equal(rows[2].resetAt, null);
});

test('buildAgyPrintArgs attaches prompt via --print= at the end safely', () => {
  const args = buildAgyPrintArgs({
    prompt: '--not-a-flag 你好',
    model: 'gemini-4-hydrogen-low',
    effort: 'low',
    timeoutSec: 90,
    addDirs: ['/tmp/media'],
  });

  assert.equal(args[args.length - 1], '--print=--not-a-flag 你好');
  assert.ok(args.includes('--disable-slash-commands'));
  assert.ok(args.includes('--output-format'));
  assert.ok(args.includes('json'));
  assert.ok(args.includes('--model'));
  assert.ok(args.includes('gemini-4-hydrogen-low'));
  assert.ok(args.includes('--print-timeout'));
  assert.ok(args.includes('90s'));
  assert.ok(args.includes('--add-dir'));
});

test('parseAgyPrintJsonOutput handles success, error, and auth errors', () => {
  const okJson = JSON.stringify({
    conversation_id: 'conv-123',
    status: 'SUCCESS',
    response: '就绪\n',
    duration_seconds: 2.5,
    num_turns: 1,
    usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105 },
  });
  const ok = parseAgyPrintJsonOutput(okJson, '', 0);
  assert.equal(ok.text, '就绪');
  assert.equal(ok.conversationId, 'conv-123');
  assert.equal(ok.usage?.totalTokens, 105);

  const authJson = JSON.stringify({
    status: 'ERROR',
    error: 'authentication required',
  });
  assert.throws(
    () => parseAgyPrintJsonOutput(authJson, '', 1),
    /agy login/
  );

  assert.throws(
    () =>
      parseAgyPrintJsonOutput(
        JSON.stringify({ status: 'ERROR', error: 'model not found' }),
        '',
        1
      ),
    /model not found/
  );
});

test('normalizeAgyModelForExecution upgrades legacy gemini-3-flash to default agy model', () => {
  assert.equal(
    normalizeAgyModelForExecution('gemini-3-flash', 'gemini-4-hydrogen-medium'),
    'gemini-4-hydrogen-medium'
  );
  assert.equal(
    normalizeAgyModelForExecution('', 'gemini-4-neon-high'),
    'gemini-4-neon-high'
  );
  assert.equal(
    normalizeAgyModelForExecution('claude-sonnet-5-5-high', 'gemini-4-neon-high'),
    'claude-sonnet-5-5-high'
  );
});

test('ACP helpers parse models, reject permissions, and resolve effort suffixes', () => {
  const models = parseAgyAcpModels({
    availableModels: [
      { modelId: 'gemini-4-hydrogen-low', name: 'Gemini Hydrogen (Low)' },
      { modelId: 'gemini-4-hydrogen-medium', name: 'Gemini Hydrogen (Medium)' },
      { modelId: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
    ],
  });
  assert.equal(models.length, 3);
  assert.equal(models[0].family, 'gemini');
  assert.equal(models[2].family, 'claude');

  assert.deepEqual(
    pickAgyAcpPermissionRejectResponse([
      { optionId: 'allow-1', kind: 'allow_once' },
      { optionId: 'deny-1', kind: 'reject_once' },
    ]),
    { outcome: { outcome: 'selected', optionId: 'deny-1' } }
  );
  assert.deepEqual(pickAgyAcpPermissionRejectResponse([]), {
    outcome: { outcome: 'cancelled' },
  });

  assert.equal(
    resolveAgyAcpModelId('gemini-4-hydrogen-medium', 'low', models),
    'gemini-4-hydrogen-low'
  );
  assert.equal(
    resolveAgyAcpModelId('claude-sonnet-5-5-high', 'low', models),
    'claude-sonnet-5-5-high'
  );
});

test('AgyAcpDaemon reuses one process across turns, auto-rejects permission requests, and cancels without killing daemon', async () => {
  const mockScript = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
let seq = 0;
let closed = [];
let canceled = [];
const models = { availableModels: [{ modelId: 'gemini-4-hydrogen-medium', name: 'Gemini Hydrogen (Medium)' }] };
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  }
  if (msg.method === 'session/new') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-' + (++seq), models } });
  }
  if (msg.method === 'session/set_model') {
    return send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
  if (msg.method === 'session/close') {
    closed.push(msg.params.sessionId);
    return send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
  if (msg.method === 'session/cancel') {
    canceled.push(msg.params.sessionId);
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = msg.params.prompt.find((b) => b.type === 'text')?.text || '';
    if (text === 'HANG') {
      return; // wait for session/cancel
    }
    if (text === 'PERM') {
      send({ jsonrpc: '2.0', id: 900, method: 'session/request_permission', params: { options: [{ optionId: 'deny-once', kind: 'reject_once' }] } });
      return setTimeout(() => {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'pid:' + process.pid } } } });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } } });
      }, 20);
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'pid:' + process.pid + ':ok' } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 4, totalTokens: 24 } } });
  }
});
`;

  const daemon = new AgyAcpDaemon({
    cliPath: process.execPath,
    spawnArgs: ['-e', mockScript],
  });

  try {
    const r1 = await daemon.runPrompt({
      prompt: 'PERM',
      model: 'gemini-4-hydrogen-medium',
      timeoutSec: 15,
    });
    assert.match(r1.text, /^pid:\d+$/);
    assert.equal(r1.usage?.totalTokens, 12);

    const r2 = await daemon.runPrompt({
      prompt: 'NEXT',
      model: 'gemini-4-hydrogen-medium',
      timeoutSec: 15,
    });
    assert.equal(r2.text, `${r1.text}:ok`);

    // Cancel a hung turn via AbortSignal without killing the daemon
    const ac = new AbortController();
    const cancelTimer = setTimeout(() => ac.abort(), 50);
    await assert.rejects(
      () =>
        daemon.runPrompt({
          prompt: 'HANG',
          model: 'gemini-4-hydrogen-medium',
          timeoutSec: 15,
          signal: ac.signal,
        }),
      /已取消/
    );
    clearTimeout(cancelTimer);

    // Daemon must still serve subsequent turns on the exact same PID
    const r3 = await daemon.runPrompt({
      prompt: 'AFTER_CANCEL',
      model: 'gemini-4-hydrogen-medium',
      timeoutSec: 15,
    });
    assert.equal(r3.text, `${r1.text}:ok`);
  } finally {
    daemon.dispose('test done');
  }
});
