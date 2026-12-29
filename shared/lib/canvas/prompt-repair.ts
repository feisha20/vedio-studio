export interface PromptRepairInstructionParams {
  nodeType: 'video' | 'image' | 'character' | 'audio' | 'text';
  title: string;
  currentPrompt: string;
  errorMessage: string;
  referenceMode?: string | null;
  hasUpstreamImage?: boolean;
  upstreamImageTitle?: string | null;
}

export interface ParsedPromptRepairResult {
  prompt: string;
  reason: string;
  upstreamHint: string;
}

const SAFETY_ERROR_PATTERN =
  /minor in an unsafe context|include a minor|blocked because|unsafe context|violates.*polic|safety filter|content policy|reword the prompt|安全审核拦截/i;

export function isFlowSafetyPolicyError(errorMessage?: string | null): boolean {
  return SAFETY_ERROR_PATTERN.test(String(errorMessage || ''));
}

export function buildErrorAwarePromptRepairInstruction({
  nodeType,
  title,
  currentPrompt,
  errorMessage,
  referenceMode,
  hasUpstreamImage = false,
  upstreamImageTitle = null,
}: PromptRepairInstructionParams): string {
  const isSafety = isFlowSafetyPolicyError(errorMessage);
  const typeLabel =
    nodeType === 'video'
      ? '视频分镜生成'
      : nodeType === 'image'
        ? '关键帧生图'
        : nodeType === 'character'
          ? '角色定妆照生成'
          : nodeType === 'audio'
            ? '配音旁白'
            : '文本生成';

  const safetyGuide = isSafety
    ? `
【Google Flow 安全合规改写要点（必须严格执行）】
- 此次报错为平台安全审核拦截（如涉及未成年人/儿童与高冲突动作同框）。
- 必须彻底移除所有可能触发风控的攻击性或暴力暗示描写：例如“暴怒咆哮、贴脸怒吼、揪衣领、推搡拉扯、挥拖鞋/武器追打、摔砸物品、吓哭、痛打、恐吓”等。
- 改为零肢体冲突、轻松夸张的漫画/喜剧表达：例如扶额长叹、头顶冒搞笑白烟、手举试卷夸张发抖、瞪圆双眼石化定格、叉腰无奈摊手、孩子眨眼发呆或偷笑。
- 保留原剧情的喜剧反差与核心角色（如 @角色名）及画风一致性，不要丢掉创意笑点。`
    : `
【针对报错的优化要点】
- 根据具体报错原因简化或明确镜头描述，去掉容易引起歧义、难以渲染、互相冲突或过长堆砌的词汇。
- 保留原剧情核心含义、统一画风与 @角色名。`;

  const nodeRules =
    nodeType === 'video'
      ? `
【视频节点格式规则】
- 必须以 "画面中不要出现任何文字：" 开头。
- 这是${referenceMode === 'first_frame' || hasUpstreamImage ? '首帧图生视频' : '视频'}节点：仅描写当前单一场景内 4–8 秒连贯的运镜与动作，**去掉**单镜头内的多场景硬切（例如“迅速切至室外再秒切回室内”）。
- 末尾必须保留：「仅保留轻柔自然环境拟音，严禁人物开口说话、严禁旁白与背景音乐。」`
      : nodeType === 'image'
        ? `
【图片节点格式规则】
- 必须以 "画面中不要出现任何文字：" 开头。
- 保留统一画风、构图景别、光影与 @角色名。`
        : nodeType === 'character'
          ? `
【角色定妆照格式规则】
- 保留角色画风、五官发型与服饰特征。
- 必须保留：纯白干净无杂物背景、棚拍均匀布光、人物居中、画面中不要出现任何文字。`
          : `
【输出格式规则】
- 保持自然流畅的简体中文，直接可用于该节点重新生成。`;

  const upstreamGuide = hasUpstreamImage
    ? `
【上游关键帧核查】
- 本次调用已附带上游关键帧${upstreamImageTitle ? `「${upstreamImageTitle}」` : ''}原图（如模型支持读图请一并查看）。
- 如果该首帧图画面本身也包含明显冲突动作（例如大人揪小孩衣领、贴脸怒吼、挥拖鞋追打等），请在 JSON 的 "upstreamHint" 字段用一句简洁中文提醒用户“上游关键帧也建议同步柔化重画”，否则留空 ""。`
    : '';

  return `你是 Google Flow 视频创作工作台的提示词修复专家。请严格根据下面的节点报错信息，把原始提示词调整为更安全、更易生成通过的版本。

【当前节点信息】
- 节点类型：${typeLabel}
- 节点标题：${title || '未命名节点'}
- 原始提示词：
${currentPrompt.trim()}

【具体报错信息】
${errorMessage.trim()}
${safetyGuide}
${nodeRules}
${upstreamGuide}

【输出铁律】
- 只输出一个合法的 JSON 对象，不要包含任何 JSON 之外的解释或前后缀文字：
{
  "prompt": "调整后的完整简体中文提示词",
  "reason": "用一句简洁中文说明本次改了什么（不超过36字）",
  "upstreamHint": "如上游关键帧画面本身也容易触发风控则写一句提醒，否则空字符串"
}`;
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // scan balanced braces below
  }

  const start = cleaned.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(cleaned.slice(start, i + 1));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // continue scanning
        }
      }
    }
  }
  return null;
}

export function parsePromptRepairResponse(
  rawText: string,
  fallbackPrompt = ''
): ParsedPromptRepairResult {
  const raw = String(rawText || '').trim();
  const obj = extractFirstJsonObject(raw);
  if (obj && typeof obj.prompt === 'string' && obj.prompt.trim()) {
    return {
      prompt: obj.prompt.trim(),
      reason:
        typeof obj.reason === 'string' && obj.reason.trim()
          ? obj.reason.trim()
          : '已按报错信息优化提示词',
      upstreamHint:
        typeof obj.upstreamHint === 'string' ? obj.upstreamHint.trim() : '',
    };
  }

  const cleanedPlain = raw
    .replace(/^```(?:\w+)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const finalPrompt = cleanedPlain || fallbackPrompt.trim();
  if (!finalPrompt) {
    throw new Error('AI 未返回有效的调整后提示词，请重试。');
  }
  return {
    prompt: finalPrompt,
    reason: '已按报错信息优化提示词',
    upstreamHint: '',
  };
}
