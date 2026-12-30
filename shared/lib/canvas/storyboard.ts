import type { GflowCharacter } from '@/lib/gflow/types';
import {
  normalizeCanvasVideoSettingsForModel,
  syncVideoTextForEngine,
} from '@/shared/lib/canvas/model-options';
import {
  DEFAULT_CANVAS_ASSEMBLE_OPTIONS,
  createDefaultCanvasNodeData,
  type CanvasDirectorSpec,
  type CanvasNodeData,
  type SerializedCanvasEdge,
  type SerializedCanvasNode,
} from '@/shared/lib/canvas/types';

export const STORYBOARD_STYLE_PRESETS = [
  '3D 国风 Q 版动画',
  '电影级写实光影',
  '日系清透二次元',
  '新中式水墨国漫',
  '赛博霓虹科幻',
] as const;

export interface StoryboardCharacterSpec {
  name: string;
  facePrompt: string;
  bodyPrompt?: string;
  personality?: string;
  existingEntityId?: string | null;
}

export interface StoryboardShotSpec {
  index: number;
  title: string;
  summary: string;
  camera: string;
  durationSec: number;
  characters: string[];
  sceneId?: string;
  transitionToNext?: 'bridge' | 'cut';
  imagePrompt: string;
  videoPrompt: string;
}

export interface StoryboardPlan {
  title: string;
  visualStyle: string;
  sceneBible?: string;
  logline: string;
  voiceoverText: string;
  aspectRatio: '16:9' | '9:16';
  imageResolution?: '1K' | '2K';
  videoResolution?: '360p' | '720p' | '1080p';
  imageModel?: string;
  audioModel?: string;
  videoModel: string;
  voice: string;
  characters: StoryboardCharacterSpec[];
  shots: StoryboardShotSpec[];
}

function ensureNoTextPrefix(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) return '';
  if (
    /^(NO TEXT IN THE IMAGE:|画面中不要出现任何文字[：:]|无文字[：:])/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  return `画面中不要出现任何文字：${trimmed}`;
}

export function ensureAmbientOnlyVideoPrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) return '';
  if (
    /(禁止.*说话|严禁.*说话|无对白|无台词|仅.*环境|纯环境|对白|台词|口播|no dialogue|no speech|ambient.*only)/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  return `${trimmed.replace(/[。；;，,]+$/, '')}；仅保留轻柔自然环境拟音，严禁人物开口说话、严禁旁白与背景音乐。`;
}

function stripLeadingAt(name: string): string {
  return name.trim().replace(/^@+/, '').trim();
}

export function buildStoryboardSystemPrompt({
  idea,
  shotCount,
  aspectRatio,
  stylePreset,
  existingCharacters = [],
}: {
  idea: string;
  shotCount: number;
  aspectRatio: '16:9' | '9:16';
  stylePreset?: string;
  existingCharacters?: Array<{ entityId?: string | null; displayName: string }>;
}): string {
  const targetDurationSec = shotCount * 7;
  const targetVoChars = Math.round(targetDurationSec * 3.6);
  const existingNames = existingCharacters
    .map((c) => stripLeadingAt(c.displayName))
    .filter(Boolean);

  return `你是一名资深 AI 短片导演与分镜设计师。请把下面的创意/剧本拆解为一个可直接用于 Google Flow 生产的【纯 JSON】分镜方案。

要求：
1. 只输出一个合法的 JSON 对象，不要包含任何解释文字、前言或后记（不要用多余文字包裹）。
2. 镜头数量固定为 ${shotCount} 个，单镜头 durationSec 取值 4、6、8 或 10（整数），总时长约 ${targetDurationSec} 秒。
3. 视觉风格：${stylePreset?.trim() || '电影级统一视觉风格'}；画幅：${aspectRatio}。
4. 角色表 characters 控制在 0–4 个核心角色；${
    existingNames.length > 0
      ? `当前项目已有角色：${existingNames.map((n) => `@${n}`).join('、')}。若剧情用到这些角色，必须原样复用完全一致的 name（不加 @），避免重复建角。`
      : '请使用简短好记的中文或英文角色名（不加 @）。'
  }
5. 所有提示词字段（visualStyle、characters[].facePrompt、characters[].bodyPrompt、shots[].imagePrompt、shots[].videoPrompt、voiceoverText）必须全部使用自然流畅的【简体中文】编写，不要输出英文提示词。
6. 角色定妆照 facePrompt 必须明确要求：纯白或纯色极简干净背景、人物居中定妆照、柔和均匀棚拍布光、无任何风景/建筑/树木/杂物/文字水印；把发型、五官、神态与主要服装写进 facePrompt，bodyPrompt 默认留空 ""（除非用户明确要求全身三视图）。
7. 每个镜头的 imagePrompt 必须以 "画面中不要出现任何文字：" 开头，使用高质量中文描写统一画风、构图景别、环境光影与具体角色 @角色名；videoPrompt 也以 "画面中不要出现任何文字：" 开头，使用中文描写适合首帧图生视频的自然运镜与角色动作，并在末尾固定加上「仅保留轻柔自然环境拟音，严禁人物开口说话、严禁旁白与背景音乐」，避免视频自带人声或配乐与旁白重叠。
8. voiceoverText 为生动自然、适合中文口播解说的旁白全文，长度约 ${Math.max(40, targetVoChars - 20)}–${targetVoChars + 20} 字，与 ${shotCount} 个镜头节奏呼应。
9. Google Flow 内容安全合规：涉及儿童/学生/亲子搞笑冲突时，严禁出现“暴怒咆哮、贴脸怒吼、揪衣领、推搡拉扯、挥拖鞋/武器追打、摔砸物品”等易触发 minor in an unsafe context 的高冲突描写，改用零肢体接触的夸张漫画喜剧动作（如扶额长叹、头顶冒搞笑白烟、手举试卷发抖、瞪眼石化、叉腰摊手、孩子眨眼发呆或偷笑）。
10. 单镜首帧连贯动作：每个 videoPrompt 仅描述当前首帧所在单一场景的 4–8 秒连贯运镜与动作，禁止在单镜头内写多场景硬切（如“迅速切至室外再秒切回室内”）。
11. 场景定调与镜头衔接（成熟连贯工作流）：
    - 在顶层输出 sceneBible（一段简体中文场景圣经），锁死主场景的空间布局、门窗方位、家具材质颜色、固定道具、时段光影方向、色调与摄影质感；所有同一场景的镜头必须严格复述/遵循这些固定陈设，不要随意增删道具或更换家具。
    - 为每个镜头标注 sceneId（同一物理空间使用完全相同的标识，如 "cafe-window"；换场时改用新标识）与 transitionToNext（"bridge" 表示同场景内平滑运镜/首尾帧过渡到下一镜，"cut" 表示反打/景别硬切/转场或最后一镜）。

JSON 结构严格如下：
{
  "title": "短片标题（简短有力，中文）",
  "visualStyle": "统一的视觉画风与光影规范（简体中文一句话）",
  "sceneBible": "锁死主场景空间布局、固定陈设道具、光影方向、色调与摄影质感的简体中文场景圣经",
  "logline": "一句话故事梗概（中文，不超过60字）",
  "voiceoverText": "完整中文旁白配音稿",
  "characters": [
    {
      "name": "角色名（不带@）",
      "facePrompt": "简体中文角色定妆肖像描述，含统一画风、五官发型、服装特征，明确要求纯白干净无杂物背景、棚拍均匀布光、人物居中、画面中不要出现任何文字",
      "bodyPrompt": "",
      "personality": "简短性格标签（中文）"
    }
  ],
  "shots": [
    {
      "index": 1,
      "title": "镜头短标题（中文，4-6字）",
      "summary": "该镜头中文剧情说明",
      "camera": "景别与运镜（如：中景缓慢推近）",
      "durationSec": 8,
      "characters": ["角色名"],
      "sceneId": "cafe-window",
      "transitionToNext": "bridge",
      "imagePrompt": "画面中不要出现任何文字：简体中文关键帧画面描写，含统一画风、景别构图、光影与 @角色名",
      "videoPrompt": "画面中不要出现任何文字：简体中文首帧图生视频运镜与角色动作描写"
    }
  ]
}

创意 / 剧本输入：
${idea.trim()}`;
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
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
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

export function parseStoryboardPlanJson(
  rawText: string,
  defaults: {
    aspectRatio?: '16:9' | '9:16';
    imageModel?: string;
    audioModel?: string;
    videoModel?: string;
    voice?: string;
    existingCharacters?: Array<{ entityId?: string | null; displayName: string }>;
  } = {}
): StoryboardPlan {
  const obj = extractFirstJsonObject(rawText);
  if (!obj) {
    throw new Error('未能从 AI 回复中解析出有效的分镜 JSON，请重试或精简创意描述。');
  }

  const rawShots = Array.isArray(obj.shots) ? obj.shots : [];
  if (rawShots.length === 0) {
    throw new Error('AI 返回的分镜方案缺少镜头列表（shots）。');
  }

  const existingByName = new Map<string, string>();
  for (const ch of defaults.existingCharacters || []) {
    const name = stripLeadingAt(ch.displayName);
    if (name && ch.entityId) {
      existingByName.set(name, ch.entityId);
    }
  }

  const rawChars = Array.isArray(obj.characters) ? obj.characters : [];
  const characters: StoryboardCharacterSpec[] = [];
  const seenCharNames = new Set<string>();
  for (const item of rawChars) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = stripLeadingAt(String(rec.name || ''));
    if (!name || seenCharNames.has(name)) continue;
    seenCharNames.add(name);
    characters.push({
      name,
      facePrompt: String(rec.facePrompt || rec.prompt || '').trim(),
      bodyPrompt:
        typeof rec.bodyPrompt === 'string' ? rec.bodyPrompt.trim() : '',
      personality:
        typeof rec.personality === 'string' ? rec.personality.trim() : '',
      existingEntityId: existingByName.get(name) || null,
    });
  }

  const shots: StoryboardShotSpec[] = rawShots
    .map((item, idx): StoryboardShotSpec | null => {
      if (!item || typeof item !== 'object') return null;
      const rec = item as Record<string, unknown>;
      const rawDur = Math.round(Number(rec.durationSec || rec.duration || 6));
      const durationSec = Number.isFinite(rawDur)
        ? Math.max(3, Math.min(10, rawDur))
        : 6;
      const shotChars = Array.isArray(rec.characters)
        ? Array.from(
            new Set(
              rec.characters
                .map((c) => stripLeadingAt(String(c || '')))
                .filter(Boolean)
            )
          )
        : [];
      const imagePrompt = ensureNoTextPrefix(
        String(rec.imagePrompt || rec.summary || '')
      );
      const videoPrompt = ensureNoTextPrefix(
        String(rec.videoPrompt || rec.camera || rec.summary || '')
      );
      if (!imagePrompt) return null;

      const rawSceneId =
        typeof rec.sceneId === 'string' ? rec.sceneId.trim() : '';
      const rawTransition = String(rec.transitionToNext || '').trim().toLowerCase();
      const transitionToNext: 'bridge' | 'cut' | undefined =
        rawTransition === 'bridge'
          ? 'bridge'
          : rawTransition === 'cut'
            ? 'cut'
            : undefined;

      return {
        index: idx + 1,
        title: String(rec.title || `镜头 ${idx + 1}`).trim(),
        summary: String(rec.summary || '').trim(),
        camera: String(rec.camera || '').trim(),
        durationSec,
        characters: shotChars,
        ...(rawSceneId ? { sceneId: rawSceneId } : {}),
        ...(transitionToNext ? { transitionToNext } : {}),
        imagePrompt,
        videoPrompt,
      };
    })
    .filter((s): s is StoryboardShotSpec => Boolean(s));

  if (shots.length === 0) {
    throw new Error('解析到的有效镜头为空，请重试。');
  }

  const rawImgRes = String(obj.imageResolution || '').toUpperCase();
  const imageResolution: '1K' | '2K' | undefined =
    rawImgRes === '1K' || rawImgRes === '2K' ? rawImgRes : undefined;
  const rawVidRes = String(obj.videoResolution || '').toLowerCase();
  const videoResolution: '360p' | '720p' | '1080p' | undefined =
    rawVidRes === '360p' || rawVidRes === '720p' || rawVidRes === '1080p'
      ? rawVidRes
      : undefined;
  const sceneBible =
    typeof obj.sceneBible === 'string' ? obj.sceneBible.trim() : '';

  return {
    title: String(obj.title || 'AI 生成短片').trim(),
    visualStyle: String(obj.visualStyle || '').trim(),
    ...(sceneBible ? { sceneBible } : {}),
    logline: String(obj.logline || '').trim(),
    voiceoverText: String(obj.voiceoverText || '').trim(),
    aspectRatio: defaults.aspectRatio === '9:16' ? '9:16' : '16:9',
    ...(imageResolution ? { imageResolution } : {}),
    ...(videoResolution ? { videoResolution } : {}),
    ...(defaults.imageModel ? { imageModel: defaults.imageModel } : {}),
    ...(defaults.audioModel ? { audioModel: defaults.audioModel } : {}),
    videoModel: defaults.videoModel || 'gflow-omni-1.2-flash',
    voice: defaults.voice || 'zh-CN-YunjianNeural',
    characters,
    shots,
  };
}

export interface StoryboardSubgraphResult {
  nodes: SerializedCanvasNode[];
  edges: SerializedCanvasEdge[];
  createdNodeIds: string[];
  totalDurationSec: number;
}

export function buildStoryboardCanvasSubgraph(
  plan: StoryboardPlan,
  options: {
    anchorX?: number;
    anchorY?: number;
    sourceNodeId?: string | null;
    flowProjectId?: string | null;
    existingCharacters?: GflowCharacter[];
    includeCharacters?: boolean;
    includeVoiceover?: boolean;
    runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli';
    localImageProvider?: 'flow' | 'codex' | 'agy';
    directorSpec?: Partial<CanvasDirectorSpec>;
    idPrefix?: string;
  } = {}
): StoryboardSubgraphResult {
  const prefix = options.idPrefix || `sb-${Date.now().toString(36)}`;
  const isLocalCli = options.runtimeMode === 'local-cli';
  const effectiveImageModel =
    plan.imageModel ||
    (isLocalCli && options.localImageProvider && options.localImageProvider !== 'flow'
      ? options.localImageProvider === 'agy'
        ? 'agy-image'
        : 'codex-image'
      : 'gflow-nano-banana-3');
  const effectiveAudioModel =
    plan.audioModel || (isLocalCli ? 'local-edge-tts' : 'gflow-edge-tts');
  const anchorX = Math.round(options.anchorX ?? 60);
  const anchorY = Math.round(options.anchorY ?? 60);
  const includeCharacters = options.includeCharacters !== false;
  const includeVoiceover = options.includeVoiceover !== false;
  const hasVoiceover = includeVoiceover && Boolean(plan.voiceoverText.trim());
  const effectiveAspect: '16:9' | '9:16' =
    options.directorSpec?.aspectRatio || plan.aspectRatio || '16:9';
  const effectiveImageRes: '1K' | '2K' =
    options.directorSpec?.imageResolution || plan.imageResolution || '2K';
  const effectiveVideoRes: '360p' | '720p' | '1080p' =
    options.directorSpec?.videoResolution || plan.videoResolution || '720p';
  const resolvedDirectorSpec: CanvasDirectorSpec = {
    aspectRatio: effectiveAspect,
    imageResolution: effectiveImageRes,
    videoResolution: effectiveVideoRes,
  };

  const COL_GAP = 340;
  const ROW_GAP = 250;

  const nodes: SerializedCanvasNode[] = [];
  const edges: SerializedCanvasEdge[] = [];
  const pushEdge = (source: string, target: string) => {
    edges.push({
      id: `e-${source}-${target}-${prefix}`,
      source,
      target,
      sourceHandle: 'right',
      targetHandle: 'left',
      type: 'default',
    });
  };

  const shotCount = plan.shots.length;
  const totalHeight = Math.max(1, shotCount) * ROW_GAP;
  const midY = anchorY + Math.round((totalHeight - ROW_GAP) / 2);
  const totalDurationSec = plan.shots.reduce(
    (sum, s) => sum + s.durationSec,
    0
  );

  let colCursor = 0;
  let originNodeId = options.sourceNodeId?.trim() || null;

  if (!originNodeId) {
    const briefId = `${prefix}-brief`;
    const scriptId = `${prefix}-script`;
    const briefDefaults = createDefaultCanvasNodeData('note', 'zh');
    const scriptDefaults = createDefaultCanvasNodeData('text', 'zh');
    const briefText = [
      `片名：《${plan.title}》（约 ${totalDurationSec} 秒）`,
      plan.visualStyle ? `视觉风格：${plan.visualStyle}` : '',
      plan.sceneBible ? `场景定调（Scene Bible）：${plan.sceneBible}` : '',
      plan.logline ? `剧情梗概：${plan.logline}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const scriptSummary = [
      `《${plan.title}》分镜剧本（共 ${shotCount} 镜 · 约 ${totalDurationSec} 秒）`,
      '',
      ...plan.shots.map(
        (s) =>
          `${s.index}. ${s.title}（${s.durationSec}秒 · ${s.camera || '镜头'}）：${s.summary}`
      ),
      plan.voiceoverText ? `\n【旁白配音】\n${plan.voiceoverText}` : '',
    ].join('\n');

    nodes.push({
      id: briefId,
      type: 'note',
      position: { x: anchorX, y: Math.max(40, midY - 110) },
      data: {
        ...briefDefaults,
        title: '导演创意与视觉规范',
        noteHtml: briefText
          .split('\n')
          .map((line) => `<p>${line}</p>`)
          .join(''),
        directorSpec: resolvedDirectorSpec,
      } as CanvasNodeData,
    });

    nodes.push({
      id: scriptId,
      type: 'text',
      position: { x: anchorX + COL_GAP, y: Math.max(40, midY - 110) },
      data: {
        ...scriptDefaults,
        title: '剧情与分镜脚本（AI 拆解）',
        prompt: plan.logline || plan.title,
        plainText: scriptSummary,
        status: 'success',
        lastCompletedAt: new Date().toISOString(),
        costCredits: 0,
      } as CanvasNodeData,
    });
    pushEdge(briefId, scriptId);
    originNodeId = scriptId;
    colCursor = 2;
  } else {
    colCursor = 0;
  }

  // Characters column
  const existingMap = new Map<string, GflowCharacter>();
  for (const ch of options.existingCharacters || []) {
    if (ch.displayName) {
      existingMap.set(stripLeadingAt(ch.displayName), ch);
    }
    if (ch.entityId) {
      existingMap.set(ch.entityId, ch);
    }
  }

  const charNodeIdByName = new Map<string, string>();
  if (includeCharacters && plan.characters.length > 0) {
    const charX = anchorX + colCursor * COL_GAP;
    const charStartY =
      midY - Math.round(((plan.characters.length - 1) * ROW_GAP) / 2);

    plan.characters.forEach((ch, idx) => {
      const charId = `${prefix}-char-${idx + 1}`;
      const matched =
        (ch.existingEntityId && existingMap.get(ch.existingEntityId)) ||
        existingMap.get(ch.name) ||
        null;
      const charDefaults = createDefaultCanvasNodeData('character', 'zh');
      const data: CanvasNodeData = matched
        ? {
            ...charDefaults,
            title: `@${matched.displayName}`,
            characterMode: 'existing',
            characterName: matched.displayName,
            entityId: matched.entityId,
            flowProjectId: options.flowProjectId || null,
            thumbnailMediaId: matched.thumbnailMediaId,
            avatar: matched.thumbnailUrl
              ? {
                  url: matched.thumbnailUrl,
                  source: 'generated',
                  localPath: matched.thumbnailLocalPath || null,
                }
              : null,
            prompt: ch.facePrompt || matched.personality || '',
            bodyPrompt: ch.bodyPrompt || '',
            voice: matched.voice || '',
            personality: ch.personality || matched.personality || '',
            status: 'success',
            costCredits: 0,
          }
        : {
            ...charDefaults,
            title: `@${ch.name}`,
            characterMode: 'create',
            characterName: ch.name,
            entityId: null,
            flowProjectId: options.flowProjectId || null,
            prompt: ch.facePrompt,
            bodyPrompt: ch.bodyPrompt || '',
            personality: ch.personality || '',
            status: 'idle',
          };

      nodes.push({
        id: charId,
        type: 'character',
        position: { x: charX, y: Math.max(40, charStartY + idx * ROW_GAP) },
        data,
      });
      charNodeIdByName.set(ch.name, charId);
      if (originNodeId) {
        pushEdge(originNodeId, charId);
      }
    });
    colCursor += 1;
  }

  // Keyframe images & video shots columns
  const imgX = anchorX + colCursor * COL_GAP;
  const vidX = anchorX + (colCursor + 1) * COL_GAP;
  const finalX = anchorX + (colCursor + 2) * COL_GAP;

  const imgIds = plan.shots.map((shot) => `${prefix}-img-${shot.index}`);
  const sceneAnchorImgBySceneId = new Map<string, string>();
  const resolveSceneKey = (shot: StoryboardShotSpec | undefined) => {
    if (!shot) return '';
    return shot.sceneId?.trim() || (plan.sceneBible ? 'scene-1' : '');
  };
  let hasBridgedShots = false;

  const videoIds: string[] = [];
  plan.shots.forEach((shot, idx) => {
    const rowY = anchorY + idx * ROW_GAP;
    const imgId = imgIds[idx];
    const vidId = `${prefix}-vid-${shot.index}`;
    const imgDefaults = createDefaultCanvasNodeData('image', 'zh');
    const vidDefaults = createDefaultCanvasNodeData('video', 'zh');

    const sceneKey = resolveSceneKey(shot);
    const nextShot = plan.shots[idx + 1];
    const nextSceneKey = resolveSceneKey(nextShot);
    const shouldBridge = Boolean(
      shot.transitionToNext === 'bridge' &&
        nextShot &&
        sceneKey &&
        nextSceneKey === sceneKey
    );
    if (shouldBridge) {
      hasBridgedShots = true;
    }

    nodes.push({
      id: imgId,
      type: 'image',
      position: { x: imgX, y: rowY },
      data: {
        ...imgDefaults,
        title: `分镜${shot.index} 关键帧：${shot.title}`,
        model: effectiveImageModel,
        aspectRatio: effectiveAspect,
        resolution: effectiveImageRes,
        prompt: shot.imagePrompt,
      } as CanvasNodeData,
    });

    const normVidSettings = normalizeCanvasVideoSettingsForModel({
      model: plan.videoModel,
      aspectRatio: effectiveAspect,
      resolution: effectiveVideoRes,
      duration: String(shot.durationSec),
    });

    const isComfyVideo = plan.videoModel === 'comfyui-video';
    const shotVideoTitle = isComfyVideo
      ? `分镜${shot.index} 视频：${syncVideoTextForEngine(shot.title, 'comfyui')}（MiniMax H3 · ${shot.durationSec}秒）`
      : `分镜${shot.index} 视频：${shot.title}（${shot.durationSec}秒）`;

    nodes.push({
      id: vidId,
      type: 'video',
      position: { x: vidX, y: rowY },
      data: {
        ...vidDefaults,
        title: shotVideoTitle,
        ...(isComfyVideo
          ? {
              subtitle: shouldBridge
                ? 'ComfyUI · MiniMax H3 · 首尾帧过渡'
                : 'ComfyUI · MiniMax H3 · 首帧图生视频',
            }
          : {}),
        model: plan.videoModel,
        referenceMode: shouldBridge ? 'first_last_frames' : 'first_frame',
        aspectRatio: normVidSettings.aspectRatio,
        resolution: normVidSettings.resolution,
        duration: String(shot.durationSec),
        maxCredits: isComfyVideo ? 0 : 30,
        prompt: hasVoiceover
          ? ensureAmbientOnlyVideoPrompt(shot.videoPrompt)
          : shot.videoPrompt,
      } as CanvasNodeData,
    });

    // Connect master Star Scene Anchor edge FIRST so slot 1 is always the scene reference
    if (sceneKey) {
      const anchorImgId = sceneAnchorImgBySceneId.get(sceneKey);
      if (anchorImgId) {
        pushEdge(anchorImgId, imgId);
      } else {
        sceneAnchorImgBySceneId.set(sceneKey, imgId);
      }
    }

    // Connect referenced characters into keyframe image node
    const connectedChars = new Set<string>();
    for (const cName of shot.characters) {
      const cId = charNodeIdByName.get(cName);
      if (cId && !connectedChars.has(cId)) {
        connectedChars.add(cId);
        pushEdge(cId, imgId);
      }
    }
    for (const [cName, cId] of charNodeIdByName.entries()) {
      if (!connectedChars.has(cId) && shot.imagePrompt.includes(`@${cName}`)) {
        connectedChars.add(cId);
        pushEdge(cId, imgId);
      }
    }

    // Connect first frame FIRST, and next shot keyframe SECOND when FL2V bridging
    pushEdge(imgId, vidId);
    if (shouldBridge && imgIds[idx + 1]) {
      pushEdge(imgIds[idx + 1], vidId);
    }
    videoIds.push(vidId);
  });

  // Voiceover audio node (below last video shot)
  let audioId: string | null = null;
  if (includeVoiceover && plan.voiceoverText.trim()) {
    audioId = `${prefix}-audio-vo`;
    const audioDefaults = createDefaultCanvasNodeData('audio', 'zh');
    nodes.push({
      id: audioId,
      type: 'audio',
      position: { x: vidX, y: anchorY + shotCount * ROW_GAP },
      data: {
        ...audioDefaults,
        title: isLocalCli ? '旁白配音（本地 Edge TTS）' : '旁白配音（Edge TTS 免费）',
        model: effectiveAudioModel,
        voice: plan.voice || 'zh-CN-YunjianNeural',
        speechRate: '+5%',
        prompt: plan.voiceoverText.trim(),
      } as CanvasNodeData,
    });
  }

  // Final FFmpeg assemble node
  const finalId = `${prefix}-vid-final`;
  const finalDefaults = createDefaultCanvasNodeData('video', 'zh');
  nodes.push({
    id: finalId,
    type: 'video',
    position: { x: finalX, y: midY },
    data: {
      ...finalDefaults,
      title: `最终成片：《${plan.title}》（约${totalDurationSec}秒）`,
      model: 'gflow-video-assemble',
      referenceMode: 'video_assemble',
      aspectRatio: effectiveAspect,
      resolution: effectiveVideoRes,
      maxCredits: 0,
      assembleOptions: {
        ...DEFAULT_CANVAS_ASSEMBLE_OPTIONS,
        transitionDuration: hasBridgedShots ? 0.25 : 0.35,
        mixPreset: hasVoiceover ? 'vo_mute_clips' : 'dialogue_original',
        clipVolume: hasVoiceover ? 0 : 1,
      },
      prompt: hasVoiceover
        ? `将上游 ${plan.shots.length} 段分镜视频按顺序柔化转场拼接（默认静音原声，仅保留对齐旁白与国风字幕）。`
        : `将上游 ${plan.shots.length} 段分镜视频按顺序柔化转场拼接（保留角色原声对白）。`,
    } as CanvasNodeData,
  });

  for (const vidId of videoIds) {
    pushEdge(vidId, finalId);
  }
  if (audioId) {
    pushEdge(audioId, finalId);
  }

  return {
    nodes,
    edges,
    createdNodeIds: nodes.map((n) => n.id),
    totalDurationSec,
  };
}
