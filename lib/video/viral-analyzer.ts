import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  parseStoryboardPlanJson,
  type StoryboardPlan,
} from '@/shared/lib/canvas/storyboard';

const execFileAsync = promisify(execFile);

export interface ViralSourceShot {
  index: number;
  timeRange: string;
  durationSec: number;
  shotType: string;
  originalVisual: string;
  originalHookOrLine: string;
  cloneAdaptation: string;
}

export interface ViralBreakdownAnalysis {
  sourceSummary: string;
  hookFormula: string;
  pacingPattern: string;
  visualStyle: string;
  audioStrategy: string;
  cloneTips: string[];
  sourceShots: ViralSourceShot[];
}

export interface ExtractedVideoFrames {
  width: number;
  height: number;
  aspectRatio: '16:9' | '9:16';
  durationSec: number;
  hasAudio: boolean;
  cutTimestamps: number[];
  sampleTimestamps: number[];
  framePaths: string[];
  contactSheetPath: string;
}

export interface ViralBreakdownResult {
  analysis: ViralBreakdownAnalysis;
  plan: StoryboardPlan;
  meta: {
    width: number;
    height: number;
    aspectRatio: '16:9' | '9:16';
    durationSec: number;
    cutTimestamps: number[];
  };
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatClock(sec: number): string {
  const clamped = Math.max(0, sec);
  const m = Math.floor(clamped / 60);
  const s = (clamped % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

export async function extractVideoBreakdownFrames(
  videoAbsPath: string,
  workDir: string
): Promise<ExtractedVideoFrames> {
  await mkdir(workDir, { recursive: true });

  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      videoAbsPath,
    ],
    { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }
  );

  const probe = JSON.parse(stdout) as {
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      duration?: string;
    }>;
    format?: { duration?: string };
  };
  const vStream = (probe.streams || []).find((s) => s.codec_type === 'video');
  if (!vStream) {
    throw new Error('参考视频不包含可解析的视频画面流。');
  }
  const hasAudio = (probe.streams || []).some((s) => s.codec_type === 'audio');
  const width = Math.max(2, Number(vStream.width || 1280));
  const height = Math.max(2, Number(vStream.height || 720));
  const vDur = Number(vStream.duration || 0);
  const fDur = Number(probe.format?.duration || 0);
  const durationSec = Math.max(
    0.5,
    Number.isFinite(vDur) && vDur > 0
      ? vDur
      : Number.isFinite(fDur) && fDur > 0
        ? fDur
        : 6
  );
  const aspectRatio: '16:9' | '9:16' = height > width ? '9:16' : '16:9';
  const analyzeDuration = Math.min(durationSec, 90);

  // Detect scene cuts via FFmpeg scene score filter.
  const cutTimestamps: number[] = [];
  try {
    const res = await new Promise<{ stderr: string }>((resolve) => {
      execFile(
        'ffmpeg',
        [
          '-v',
          'info',
          '-t',
          analyzeDuration.toFixed(2),
          '-i',
          videoAbsPath,
          '-vf',
          "select='gt(scene,0.28)',showinfo",
          '-f',
          'null',
          '-',
        ],
        { timeout: 45_000, maxBuffer: 8 * 1024 * 1024 },
        (_err, _out, errStr) => resolve({ stderr: String(errStr || '') })
      );
    });
    const matches = res.stderr.matchAll(/pts_time:([0-9.]+)/g);
    for (const m of matches) {
      const t = Number(m[1]);
      if (!Number.isFinite(t) || t <= 0.4 || t >= analyzeDuration - 0.3) continue;
      if (
        cutTimestamps.length === 0 ||
        t - cutTimestamps[cutTimestamps.length - 1] >= 1.2
      ) {
        cutTimestamps.push(Math.round(t * 100) / 100);
      }
    }
  } catch {
    // ignore cut detection error and fall back to even sampling
  }

  // Pick 6–9 representative timestamps covering detected shots and opening hook.
  const boundaries = [0, ...cutTimestamps.slice(0, 8), analyzeDuration];
  const rawTimestamps: number[] = [Math.min(0.4, analyzeDuration * 0.1)];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const mid = (boundaries[i] + boundaries[i + 1]) / 2;
    if (mid > 0.25 && mid < analyzeDuration - 0.15) {
      rawTimestamps.push(Math.round(mid * 100) / 100);
    }
  }
  const desiredCount = analyzeDuration < 6 ? 4 : 6;
  if (rawTimestamps.length < desiredCount) {
    for (let i = 0; i < desiredCount; i++) {
      const t = ((i + 0.5) / desiredCount) * analyzeDuration;
      rawTimestamps.push(Math.round(t * 100) / 100);
    }
  }

  rawTimestamps.sort((a, b) => a - b);
  const sampleTimestamps: number[] = [];
  for (const t of rawTimestamps) {
    if (sampleTimestamps.length >= 9) break;
    if (
      sampleTimestamps.length === 0 ||
      t - sampleTimestamps[sampleTimestamps.length - 1] >=
        Math.max(0.4, analyzeDuration / 14)
    ) {
      sampleTimestamps.push(Math.min(Math.max(0, t), Math.max(0, durationSec - 0.1)));
    }
  }

  const framePaths: string[] = [];
  for (let i = 0; i < sampleTimestamps.length; i++) {
    const ts = sampleTimestamps[i];
    const outFrame = path.join(
      workDir,
      `frame_${String(i + 1).padStart(2, '0')}_${ts.toFixed(1)}s.jpg`
    );
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-ss',
        ts.toFixed(2),
        '-i',
        videoAbsPath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(640,iw)':-2",
        '-q:v',
        '4',
        outFrame,
      ],
      { timeout: 15_000 }
    );
    framePaths.push(outFrame);
  }

  const contactSheetPath = path.join(workDir, 'contact_sheet.jpg');
  const cols = framePaths.length <= 4 ? 2 : 3;
  const rows = Math.ceil(framePaths.length / cols);
  const tileArgs = ['-y', '-v', 'error'];
  for (const fp of framePaths) tileArgs.push('-i', fp);
  const inputsLabel = framePaths.map((_, i) => `[${i}:v]`).join('');
  const filter =
    framePaths.length === 1
      ? '[0:v]null[out]'
      : `${inputsLabel}concat=n=${framePaths.length}:v=1:a=0,tile=${cols}x${rows}:padding=6:color=0x0f172a[out]`;
  tileArgs.push('-filter_complex', filter, '-map', '[out]', '-q:v', '4', contactSheetPath);
  await execFileAsync('ffmpeg', tileArgs, { timeout: 20_000 });

  return {
    width,
    height,
    aspectRatio,
    durationSec: Math.round(durationSec * 100) / 100,
    hasAudio,
    cutTimestamps,
    sampleTimestamps,
    framePaths,
    contactSheetPath,
  };
}

export function buildViralBreakdownPrompt({
  videoAbsPath,
  extracted,
  sourceUrl,
  sourceTitle,
  sourceSubtitle,
  adaptPrompt,
  targetShotCount,
  imageResolution,
  videoResolution,
  existingCharacters = [],
}: {
  videoAbsPath: string;
  extracted: ExtractedVideoFrames;
  sourceUrl?: string | null;
  sourceTitle?: string | null;
  sourceSubtitle?: string | null;
  adaptPrompt?: string | null;
  targetShotCount?: number | 'auto';
  imageResolution: '1K' | '2K';
  videoResolution: '360p' | '720p' | '1080p';
  existingCharacters?: Array<{ entityId?: string | null; displayName: string }>;
}): string {
  const autoShots = Math.max(
    3,
    Math.min(
      6,
      extracted.cutTimestamps.length >= 2
        ? extracted.cutTimestamps.length + 1
        : Math.round(extracted.durationSec / 6)
    )
  );
  const shotCount =
    typeof targetShotCount === 'number' && targetShotCount >= 2 && targetShotCount <= 8
      ? targetShotCount
      : autoShots;

  const existingNames = existingCharacters
    .map((c) => c.displayName.trim().replace(/^@+/, ''))
    .filter(Boolean);

  const adaptInstruction = adaptPrompt?.trim()
    ? `用户希望按以下方向【换皮/改编复刻】该爆款（保留原爆款的钩子结构、节奏和运镜，替换主体/主题/卖点）：\n${adaptPrompt.trim()}`
    : '用户未指定替换主题，请【高度复刻原爆款的镜头结构、节奏、视觉风格与情绪钩子】，生成一套可直接出片的同款工作流方案（可对细节做原创化避免侵权）。';

  return `你是一名顶级短视频爆款拆解师与 AI 导演。请先实际查看下面的参考视频关键帧故事板（以及在时长允许时查看原视频），深度拆解其爆款逻辑，再输出一套可直接用于 Google Flow 画布执行的【复制爆款】分镜工作流 JSON。

【必须先查看的多模态素材（只读，不要修改任何文件）】
- 关键帧总览故事板（按时间从左到右、从上到下排列）：${extracted.contactSheetPath}
- 各时间点关键帧原图：
${extracted.framePaths.map((p, i) => `  ${i + 1}. [${formatClock(extracted.sampleTimestamps[i])}] ${p}`).join('\n')}
${extracted.durationSec <= 90 ? `- 参考原视频（如需核对动作与声音可读取）：${videoAbsPath}` : ''}

【参考视频技术信息】
- 时长：${extracted.durationSec.toFixed(1)} 秒
- 分辨率与画幅：${extracted.width}x${extracted.height}（${extracted.aspectRatio}）
- 是否有音轨：${extracted.hasAudio ? '是' : '否'}
- 自动检测到的切镜时间点：${extracted.cutTimestamps.length > 0 ? extracted.cutTimestamps.map((t) => `${t}s`).join(', ') : '未检测到明显硬切（偏长镜头或渐变）'}
${sourceTitle ? `- 原视频标题：${sourceTitle}` : ''}
${sourceUrl ? `- 原视频链接：${sourceUrl}` : ''}
${sourceSubtitle ? `- 提取到的字幕/口播原文：\n${sourceSubtitle.slice(0, 1500)}` : ''}

【复刻任务要求】
${adaptInstruction}

【输出格式铁律】
- 只输出一个合法的 JSON 对象，不要包含任何 JSON 之外的解释或寒暄：
{
  "analysis": {
    "sourceSummary": "用2-3句中文概括原片内容与核心看点",
    "hookFormula": "黄金前3秒钩子公式（画面/悬念/反差/台词）",
    "pacingPattern": "节奏与剪辑特征（平均镜头时长、情绪起伏、高潮位置）",
    "visualStyle": "原片视觉风格、色调、光影与构图特征",
    "audioStrategy": "原片声音结构（旁白/对白/环境音/BGM 配合方式）",
    "cloneTips": ["可复用的爆款要点1", "要点2", "要点3"],
    "sourceShots": [
      {
        "index": 1,
        "timeRange": "00:00-00:05",
        "durationSec": 5,
        "shotType": "景别与运镜（如：中景推近）",
        "originalVisual": "原片该镜真实看到的画面与动作",
        "originalHookOrLine": "原片该镜的信息点/字幕/情绪作用",
        "cloneAdaptation": "复刻版对应这一镜要怎么拍/怎么替换"
      }
    ]
  },
  "plan": {
    "title": "复刻短片标题（简体中文，简短有力）",
    "visualStyle": "复刻版统一视觉风格（简体中文一句话）",
    "logline": "一句话故事梗概（中文，不超过60字）",
    "voiceoverText": "匹配总时长的完整中文旁白配音稿（约 3.5-4 字/秒，保留原片钩子节奏）",
    "aspectRatio": "${extracted.aspectRatio}",
    "imageResolution": "${imageResolution}",
    "videoResolution": "${videoResolution}",
    "videoModel": "gflow-omni-1.2-flash",
    "voice": "zh-CN-YunjianNeural",
    "characters": [
      {
        "name": "角色名（不带@）",
        "facePrompt": "简体中文定妆肖像描写，含画风、五官发型与服饰，纯白干净无杂物背景，棚拍均匀布光，人物居中，画面中不要出现任何文字",
        "bodyPrompt": "",
        "personality": "简短性格标签"
      }
    ],
    "shots": [
      {
        "index": 1,
        "title": "镜头短标题（中文4-6字）",
        "summary": "复刻镜头说明（中文）",
        "camera": "景别与运镜",
        "durationSec": 6,
        "characters": ["角色名"],
        "imagePrompt": "画面中不要出现任何文字：简体中文关键帧描写，含统一画风、构图景别、光影与 @角色名",
        "videoPrompt": "画面中不要出现任何文字：简体中文首帧图生视频运镜与动作描写；仅保留轻柔自然环境拟音，严禁人物开口说话、严禁旁白与背景音乐。"
      }
    ]
  }
}

【严格规则】
- plan.shots 固定输出 ${shotCount} 个镜头，每镜 durationSec 取整数 4、6、8 或 10。
- ${existingNames.length > 0 ? `当前项目已有角色：${existingNames.map((n) => `@${n}`).join('、')}，如复刻用到可直接复用完全一致的 name（不加 @）。` : 'characters 控制在 0-3 个核心角色（纯风景/产品可为空数组 []）。'}
- 所有提示词字段必须全部使用【简体中文】，不要输出英文提示词。
- 每个 shot.imagePrompt 和 shot.videoPrompt 都必须以 "画面中不要出现任何文字：" 开头；所有 shot.videoPrompt 末尾必须带上「仅保留轻柔自然环境拟音，严禁人物开口说话、严禁旁白与背景音乐。」。
- Google Flow 内容安全合规：涉及儿童/学生/亲子搞笑冲突时，严禁出现“暴怒咆哮、贴脸怒吼、揪衣领、推搡拉扯、挥拖鞋/武器追打、摔砸物品”等易触发 minor in an unsafe context 的高冲突描写，改用零肢体接触的夸张漫画喜剧动作（如扶额长叹、头顶冒搞笑白烟、手举试卷发抖、瞪眼石化、叉腰摊手、孩子眨眼发呆或偷笑）。
- 单镜首帧连贯动作：每个 shot.videoPrompt 仅描述当前首帧所在单一场景的 4–8 秒连贯运镜与动作，禁止在单镜头内写多场景硬切（如“迅速切至室外再秒切回室内”）。`;
}

function extractJsonBlock(raw: string): Record<string, unknown> {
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
  if (start === -1) {
    throw new Error('AI 未返回可解析的 JSON 爆款拆解结果。');
  }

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
  throw new Error('AI 返回的 JSON 格式不完整，请重试。');
}

export function parseViralBreakdownResponse(
  rawText: string,
  defaults: {
    aspectRatio: '16:9' | '9:16';
    imageResolution: '1K' | '2K';
    videoResolution: '360p' | '720p' | '1080p';
    videoModel?: string;
    voice?: string;
    existingCharacters?: Array<{ entityId?: string | null; displayName: string }>;
  }
): { analysis: ViralBreakdownAnalysis; plan: StoryboardPlan } {
  const root = extractJsonBlock(rawText);
  const rawAnalysis =
    root.analysis && typeof root.analysis === 'object'
      ? (root.analysis as Record<string, unknown>)
      : {};
  const rawPlan =
    root.plan && typeof root.plan === 'object'
      ? (root.plan as Record<string, unknown>)
      : root;

  const sourceShotsRaw = Array.isArray(rawAnalysis.sourceShots)
    ? rawAnalysis.sourceShots
    : [];
  const sourceShots: ViralSourceShot[] = sourceShotsRaw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((s, idx) => ({
      index: idx + 1,
      timeRange: String(s.timeRange || '').trim() || `第 ${idx + 1} 镜`,
      durationSec: Math.max(1, Math.round(Number(s.durationSec || 5))),
      shotType: String(s.shotType || '').trim() || '镜头',
      originalVisual: String(s.originalVisual || '').trim(),
      originalHookOrLine: String(s.originalHookOrLine || '').trim(),
      cloneAdaptation: String(s.cloneAdaptation || '').trim(),
    }));

  const analysis: ViralBreakdownAnalysis = {
    sourceSummary: String(rawAnalysis.sourceSummary || '').trim() || '已完成参考视频结构拆解。',
    hookFormula: String(rawAnalysis.hookFormula || '').trim() || '前 3 秒强视觉/冲突开场。',
    pacingPattern: String(rawAnalysis.pacingPattern || '').trim() || '紧凑推进，按情绪节点切镜。',
    visualStyle: String(rawAnalysis.visualStyle || '').trim() || '保持原片统一色调与构图语言。',
    audioStrategy: String(rawAnalysis.audioStrategy || '').trim() || '旁白为主轨，原片静音防重叠。',
    cloneTips: Array.isArray(rawAnalysis.cloneTips)
      ? rawAnalysis.cloneTips.map((t) => String(t || '').trim()).filter(Boolean)
      : [],
    sourceShots,
  };

  const plan = parseStoryboardPlanJson(JSON.stringify(rawPlan), {
    aspectRatio: defaults.aspectRatio,
    videoModel: defaults.videoModel || 'gflow-omni-1.2-flash',
    voice: defaults.voice || 'zh-CN-YunjianNeural',
    existingCharacters: defaults.existingCharacters,
  });
  plan.imageResolution = defaults.imageResolution;
  plan.videoResolution = defaults.videoResolution;

  return { analysis, plan };
}

export function formatViralStrategyNoteHtml(
  analysis: ViralBreakdownAnalysis,
  meta: { durationSec: number; aspectRatio: string; width: number; height: number }
): string {
  const blocks = [
    `<p><strong>原片概况</strong>（${meta.aspectRatio} · ${meta.width}x${meta.height} · ${meta.durationSec.toFixed(1)}s）：${escapeHtml(analysis.sourceSummary)}</p>`,
    `<p><strong>黄金前3秒钩子</strong>：${escapeHtml(analysis.hookFormula)}</p>`,
    `<p><strong>节奏与剪辑</strong>：${escapeHtml(analysis.pacingPattern)}</p>`,
    `<p><strong>视觉风格</strong>：${escapeHtml(analysis.visualStyle)}</p>`,
    `<p><strong>声音策略</strong>：${escapeHtml(analysis.audioStrategy)}</p>`,
  ];
  if (analysis.cloneTips.length > 0) {
    blocks.push(
      `<p><strong>复刻关键点</strong>：${analysis.cloneTips.map((t, i) => `${i + 1}. ${escapeHtml(t)}`).join(' ')}</p>`
    );
  }
  return blocks.join('');
}

export function formatViralBreakdownText(
  analysis: ViralBreakdownAnalysis,
  plan: StoryboardPlan
): string {
  const lines: string[] = [
    `《${plan.title}》爆款拆解与复刻对照`,
    '',
    '【原片拆解】',
    ...analysis.sourceShots.map(
      (s) =>
        `${s.index}. [${s.timeRange}] ${s.shotType}｜原片：${s.originalVisual}${s.originalHookOrLine ? `（作用：${s.originalHookOrLine}）` : ''}${s.cloneAdaptation ? ` → 复刻：${s.cloneAdaptation}` : ''}`
    ),
    '',
    '【复刻分镜脚本】',
    ...plan.shots.map(
      (s) => `${s.index}. ${s.title}（${s.durationSec}秒 · ${s.camera || '镜头'}）：${s.summary}`
    ),
  ];
  if (plan.voiceoverText.trim()) {
    lines.push('', '【复刻旁白稿】', plan.voiceoverText.trim());
  }
  return lines.join('\n');
}
