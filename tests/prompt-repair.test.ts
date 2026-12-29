import assert from 'node:assert/strict';
import test from 'node:test';

import { formatFlowMcpFailureMessage } from '../lib/gflow/flow-mcp-client';
import { buildViralBreakdownPrompt } from '../lib/video/viral-analyzer';
import { buildCanvasAgentPrompt } from '../shared/lib/canvas/agent-actions';
import {
  buildErrorAwarePromptRepairInstruction,
  isFlowSafetyPolicyError,
  parsePromptRepairResponse,
} from '../shared/lib/canvas/prompt-repair';
import { buildStoryboardSystemPrompt } from '../shared/lib/canvas/storyboard';

test('isFlowSafetyPolicyError and formatFlowMcpFailureMessage translate Flow policy and overlay errors', () => {
  const minorErr =
    'Flow failed this generation 2 time(s) ("This result was blocked because it may include a minor in an unsafe context. Send feedback if you think this may be an error."). Nothing was charged. Try again later or reword the prompt.';
  assert.equal(isFlowSafetyPolicyError(minorErr), true);
  const formattedMinor = formatFlowMcpFailureMessage(minorErr);
  assert.match(formattedMinor, /Google Flow 安全审核拦截（未扣积分）/);
  assert.match(formattedMinor, /AI 按错误调整提示词/);
  assert.match(formattedMinor, /minor in an unsafe context/);

  const genericSafety = 'This generation was blocked because of content policy.';
  assert.equal(isFlowSafetyPolicyError(genericSafety), true);
  assert.match(formatFlowMcpFailureMessage(genericSafety), /内容安全审核拦截（未扣积分）/);

  const overlayErr = 'cdk-overlay-backdrop intercepts pointer events';
  assert.equal(isFlowSafetyPolicyError(overlayErr), false);
  assert.match(formatFlowMcpFailureMessage(overlayErr), /浮层\/弹窗遮挡/);

  assert.equal(formatFlowMcpFailureMessage('network timeout'), 'network timeout');
});

test('buildErrorAwarePromptRepairInstruction includes safety guidance, single-scene rule, and upstream hint', () => {
  const prompt = buildErrorAwarePromptRepairInstruction({
    nodeType: 'video',
    title: '分镜1 视频：咆哮震楼开场',
    currentPrompt: '画面中不要出现任何文字：镜头从@林爸贴脸暴怒咆哮迅速切至室外再秒切回书桌前@小豆。',
    errorMessage: 'blocked because it may include a minor in an unsafe context',
    referenceMode: 'first_frame',
    hasUpstreamImage: true,
    upstreamImageTitle: '分镜1 关键帧',
  });
  assert.match(prompt, /未成年人\/儿童/);
  assert.match(prompt, /零肢体冲突/);
  assert.match(prompt, /单一场景内 4–8 秒连贯/);
  assert.match(prompt, /仅保留轻柔自然环境拟音/);
  assert.match(prompt, /分镜1 关键帧/);
  assert.match(prompt, /"upstreamHint"/);
});

test('parsePromptRepairResponse supports fenced JSON, surrounded JSON, and plain text fallback', () => {
  const fenced =
    '```json\n' +
    JSON.stringify({
      prompt: '画面中不要出现任何文字：@林爸扶额长叹头顶冒白烟，镜头缓缓推近；仅保留轻柔自然环境拟音，严禁人物开口说话、严禁旁白与背景音乐。',
      reason: '移除暴怒咆哮词，改为喜剧扶额表达',
      upstreamHint: '上游关键帧也建议柔化表情',
    }) +
    '\n```';
  const parsed = parsePromptRepairResponse(fenced);
  assert.equal(parsed.reason, '移除暴怒咆哮词，改为喜剧扶额表达');
  assert.equal(parsed.upstreamHint, '上游关键帧也建议柔化表情');
  assert.match(parsed.prompt, /扶额长叹/);

  const surrounded =
    '好的，修改如下：\n' +
    JSON.stringify({
      prompt: '画面中不要出现任何文字：轻松漫画运镜',
      reason: '简化动作',
    }) +
    '\n请重试。';
  assert.equal(parsePromptRepairResponse(surrounded).reason, '简化动作');

  const plain = parsePromptRepairResponse('画面中不要出现任何文字：柔和镜头推近');
  assert.equal(plain.prompt, '画面中不要出现任何文字：柔和镜头推近');
  assert.equal(plain.reason, '已按报错信息优化提示词');
  assert.equal(plain.upstreamHint, '');
});

test('system prompt builders include Google Flow safety and single-scene continuity rules', () => {
  const viralPrompt = buildViralBreakdownPrompt({
    videoAbsPath: '/tmp/a.mp4',
    extracted: {
      width: 1280,
      height: 720,
      aspectRatio: '16:9',
      durationSec: 20,
      hasAudio: true,
      cutTimestamps: [5, 10],
      sampleTimestamps: [1, 5, 10],
      framePaths: ['/tmp/f1.jpg'],
      contactSheetPath: '/tmp/sheet.jpg',
    },
    imageResolution: '1K',
    videoResolution: '360p',
  });
  assert.match(viralPrompt, /minor in an unsafe context/);
  assert.match(viralPrompt, /禁止在单镜头内写多场景硬切/);

  const storyboardPrompt = buildStoryboardSystemPrompt({
    idea: '亲子辅导作业搞笑短片',
    shotCount: 4,
    aspectRatio: '16:9',
  });
  assert.match(storyboardPrompt, /minor in an unsafe context/);
  assert.match(storyboardPrompt, /禁止在单镜头内写多场景硬切/);

  const agentPrompt = buildCanvasAgentPrompt({
    message: '做一个搞笑短片',
    canvasContext: '{}',
  });
  assert.match(agentPrompt, /minor in an unsafe context/);
  assert.match(agentPrompt, /禁止在单镜头内写多场景硬切/);
});
