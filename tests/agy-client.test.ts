import assert from 'node:assert/strict';
import test from 'node:test';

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
