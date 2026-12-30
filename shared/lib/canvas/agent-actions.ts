import type { GflowCharacter } from '@/lib/gflow/types';
import { syncVideoTextForEngine } from '@/shared/lib/canvas/model-options';
import {
  buildStoryboardCanvasSubgraph,
  parseStoryboardPlanJson,
  type StoryboardPlan,
} from '@/shared/lib/canvas/storyboard';
import {
  createDefaultCanvasNodeData,
  normalizeCanvasNodeData,
  type CanvasNodeData,
  type CanvasNodeMedia,
  type CanvasNodeType,
  type CanvasVideoReferenceMode,
  type SerializedCanvasEdge,
  type SerializedCanvasGraph,
  type SerializedCanvasNode,
} from '@/shared/lib/canvas/types';

export interface CanvasAgentHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface CanvasAgentNodePatch {
  title?: string;
  prompt?: string;
  noteText?: string;
  plainText?: string;
  model?: string;
  aspectRatio?: string;
  resolution?: string;
  duration?: string;
  referenceMode?: CanvasVideoReferenceMode;
  maxCredits?: number;
  voice?: string;
  speechRate?: string;
  characterName?: string;
  characterMode?: 'existing' | 'create';
  entityId?: string | null;
  bodyPrompt?: string;
  personality?: string;
  imagePath?: string;
  avatarPath?: string;
  videoPath?: string;
  audioPath?: string;
  image?: CanvasNodeMedia;
  avatar?: CanvasNodeMedia;
  video?: CanvasNodeMedia;
  audio?: CanvasNodeMedia;
}

export type CanvasAgentAction =
  | {
      type: 'expand_storyboard';
      plan: StoryboardPlan;
      sourceNodeId?: string | null;
      replaceCanvas?: boolean;
      includeCharacters?: boolean;
      includeVoiceover?: boolean;
    }
  | ({
      type: 'add_node';
      nodeId?: string;
      nodeType: CanvasNodeType;
      positionX?: number;
      positionY?: number;
    } & CanvasAgentNodePatch)
  | {
      type: 'update_node';
      nodeId: string;
      patch: CanvasAgentNodePatch;
    }
  | {
      type: 'delete_nodes';
      nodeIds: string[];
    }
  | {
      type: 'connect';
      sourceNodeId: string;
      targetNodeId: string;
    }
  | {
      type: 'disconnect';
      sourceNodeId: string;
      targetNodeId: string;
    }
  | { type: 'auto_layout' }
  | { type: 'rename_canvas'; title: string }
  | { type: 'focus_node'; nodeId: string }
  | { type: 'run_nodes'; nodeIds: string[] }
  | {
      type: 'run_pipeline';
      mode: 'pending' | 'all' | 'downstream';
      startNodeId?: string | null;
    };

export interface CanvasAgentResponse {
  reply: string;
  actions: CanvasAgentAction[];
}

export interface CanvasAgentActionSummary {
  label: string;
  nodeId?: string;
}

export interface CanvasAgentApplyResult {
  graph: SerializedCanvasGraph;
  addedNodes: SerializedCanvasNode[];
  addedEdges: SerializedCanvasEdge[];
  updatedNodeIds: string[];
  deletedNodeIds: string[];
  removedEdgeCount: number;
  renamedTitle: string | null;
  didAutoLayout: boolean;
  focusNodeId: string | null;
  runCommands: Array<
    | { kind: 'nodes'; nodeIds: string[] }
    | {
        kind: 'pipeline';
        mode: 'pending' | 'all' | 'downstream';
        startNodeId?: string | null;
      }
  >;
  actionSummaries: CanvasAgentActionSummary[];
}

const VALID_NODE_TYPES = new Set<CanvasNodeType>([
  'note',
  'text',
  'character',
  'image',
  'video',
  'audio',
]);

const VALID_REF_MODES = new Set<CanvasVideoReferenceMode>([
  'auto',
  'first_frame',
  'first_last_frames',
  'omni_reference',
  'video_edit',
  'video_extend',
  'video_assemble',
]);

const NODE_TYPE_LABELS: Record<CanvasNodeType, string> = {
  note: '笔记',
  text: '文本',
  character: '角色',
  image: '图片',
  video: '视频',
  audio: '音频',
};

function stripHtml(html: string): string {
  return String(html || '')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

function textToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  if (!escaped.trim()) return '';
  return escaped
    .split(/\r?\n/)
    .map((line) => `<p>${line || '<br />'}</p>`)
    .join('');
}

function truncate(str: string, max = 220): string {
  const s = str.trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function layoutCanvasNodes(
  nodes: SerializedCanvasNode[],
  edges: SerializedCanvasEdge[]
): SerializedCanvasNode[] {
  if (nodes.length === 0) return nodes;

  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  const byId = new Map<string, SerializedCanvasNode>();
  for (const n of nodes) {
    byId.set(n.id, n);
    inDegree.set(n.id, 0);
    children.set(n.id, []);
  }
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target) || e.source === e.target) {
      continue;
    }
    inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
    children.get(e.source)!.push(e.target);
  }

  const level = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) || 0) === 0) {
      level.set(n.id, 0);
      queue.push(n.id);
    }
  }
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const lv = level.get(curr) || 0;
    for (const nxt of children.get(curr) || []) {
      level.set(nxt, Math.max(level.get(nxt) || 0, lv + 1));
      const deg = (inDegree.get(nxt) || 0) - 1;
      inDegree.set(nxt, deg);
      if (deg <= 0) queue.push(nxt);
    }
  }

  const cols = new Map<number, SerializedCanvasNode[]>();
  for (const n of nodes) {
    const lv = level.get(n.id) ?? 0;
    if (!cols.has(lv)) cols.set(lv, []);
    cols.get(lv)!.push(n);
  }

  const positioned = new Map<string, { x: number; y: number }>();
  for (const col of Array.from(cols.keys()).sort((a, b) => a - b)) {
    const list = cols.get(col)!;
    list.forEach((n, idx) => {
      positioned.set(n.id, { x: 60 + col * 340, y: 60 + idx * 250 });
    });
  }

  return nodes.map((n) => ({
    ...n,
    position: positioned.get(n.id) || n.position,
  }));
}

export function serializeCanvasContextForAgent(
  graph: SerializedCanvasGraph,
  meta: {
    canvasTitle?: string;
    selectedNodeId?: string | null;
    existingCharacters?: Array<{ entityId?: string | null; displayName: string }>;
  } = {}
): string {
  const nodes = (graph.nodes || []).map((n) => {
    const d = normalizeCanvasNodeData(n.type, n.data);
    const entry: Record<string, unknown> = {
      id: n.id,
      type: n.type,
      title: d.title,
      status: d.status,
      model: d.model || undefined,
    };
    if (d.prompt.trim()) entry.prompt = truncate(d.prompt, 220);
    if (d.nodeType === 'note') {
      const txt = stripHtml(d.noteHtml);
      if (txt) entry.noteText = truncate(txt, 220);
      if (d.directorSpec) entry.directorSpec = d.directorSpec;
    } else if (d.nodeType === 'text') {
      if (d.plainText.trim()) entry.plainText = truncate(d.plainText, 240);
    } else if (d.nodeType === 'character') {
      if (d.characterName) entry.characterName = d.characterName;
      if (d.entityId) entry.entityId = d.entityId;
      entry.characterMode = d.characterMode;
      entry.hasMedia = Boolean(d.avatar?.url);
    } else if (d.nodeType === 'image') {
      entry.aspectRatio = d.aspectRatio;
      entry.resolution = d.resolution;
      entry.hasMedia = Boolean(d.image?.url);
    } else if (d.nodeType === 'video') {
      entry.aspectRatio = d.aspectRatio;
      entry.duration = d.duration;
      entry.referenceMode = d.referenceMode;
      entry.hasMedia = Boolean(d.video?.url);
    } else if (d.nodeType === 'audio') {
      entry.voice = d.voice;
      entry.hasMedia = Boolean(d.audio?.url);
    }
    return entry;
  });

  const edges = (graph.edges || []).map((e) => `${e.source} -> ${e.target}`);
  const chars = (meta.existingCharacters || [])
    .map((c) => (c.entityId ? `@${c.displayName} (${c.entityId.slice(0, 8)})` : `@${c.displayName}`))
    .filter(Boolean);

  return JSON.stringify(
    {
      canvasTitle: meta.canvasTitle || '未命名画布',
      selectedNodeId: meta.selectedNodeId || null,
      existingFlowCharacters: chars,
      nodeCount: nodes.length,
      nodes,
      edges,
    },
    null,
    2
  );
}

export function buildCanvasAgentPrompt({
  message,
  history = [],
  canvasContext,
  defaultVideoEngine = 'gflow',
  runtimeMode,
  localImageProvider = 'flow',
  creativeMode = 'fast',
  outputDirAbs,
  attachments = [],
}: {
  message: string;
  history?: CanvasAgentHistoryMessage[];
  canvasContext: string;
  defaultVideoEngine?: 'gflow' | 'comfyui';
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli';
  localImageProvider?: 'flow' | 'codex' | 'agy';
  creativeMode?: 'fast' | 'autonomous';
  outputDirAbs?: string;
  attachments?: Array<{
    kind: 'image' | 'video';
    name: string;
    localPath?: string | null;
    url: string;
    durationSec?: number | null;
  }>;
}): string {
  const isLocalCli = runtimeMode === 'local-cli';
  const useLocalCliImage = isLocalCli && localImageProvider !== 'flow';
  const defaultVideoModel =
    isLocalCli || defaultVideoEngine === 'comfyui'
      ? 'comfyui-video'
      : 'gflow-omni-1.2-flash';
  const defaultImageModel = useLocalCliImage
    ? localImageProvider === 'agy'
      ? 'agy-image'
      : 'codex-image'
    : 'gflow-nano-banana-3';
  const defaultAudioModel = isLocalCli ? 'local-edge-tts' : 'gflow-edge-tts';
  const autonomousHint =
    creativeMode === 'autonomous' && outputDirAbs
      ? useLocalCliImage
        ? `
【自由发挥 · 自主创作模式已开启】
- 你可以像真正的全能视频导演一样自由发挥创意、设计角色、撰写分镜、并直接动手调用本地工具完成创作！
- 产物专属目录：\`${outputDirAbs}\`（已建好 \`characters/\`、\`images/\`、\`videos/\`、\`audio/\`、\`final/\`、\`agent/\` 子目录）。
- 若用户要求你“直接把图/角色画出来”或“自由创作并出图”：
  - 使用 Codex CLI 时，直接调用内置 \`image_gen\` 工具生成真实位图并复制到 \`${outputDirAbs}/images/\` 或 \`${outputDirAbs}/characters/\`；
  - 使用 Antigravity CLI 时，直接调用内置 \`image-generator\` 子代理（Nano Banana）生成真实位图并复制到上述目录；
  - 严禁用 SVG/HTML/Canvas 手绘占位图，也不要调用 Google Flow MCP（\`flow_*\`）。
- 若你生成了图片/角色定妆照/音频/视频文件，可在对应 \`add_node\` 或 \`update_node\` 动作里直接填入绝对路径字段 \`imagePath\`、\`avatarPath\`、\`audioPath\` 或 \`videoPath\`，系统会自动把产物挂载到画布节点上！
- 任何创作脚本/设定文档也可同步保存到 \`${outputDirAbs}/agent/\`。`
        : `
【自由发挥 · 混跑模式已开启（CLI 导演 + Flow MCP 生图 + MiniMax H3）】
- 你可以像真正的全能视频导演一样自由发挥创意、设计角色、撰写分镜并实时铺开完整画布！
- 当前生图与角色引擎已接入 **Google Flow MCP（\`gflow-nano-banana-3\`）**：请优先在画布上铺设 \`character\` 角色节点与 \`gflow-nano-banana-3\` 关键帧图片节点（配合 \`comfyui-video\` MiniMax H3 视频与 \`local-edge-tts\` 配音），由 Flow MCP 稳定出图并自动归档至 \`${outputDirAbs}\`。
- 不要强行使用 Codex/AGY CLI 自己生图，也严禁用 SVG/HTML/Canvas 手绘占位图。
- 任何创作脚本/设定文档可同步保存到 \`${outputDirAbs}/agent/\`。`
      : '';
  const attachmentsBlock =
    attachments.length > 0
      ? `\n【用户本轮附带素材（共 ${attachments.length} 个）】\n${attachments
          .map((a, idx) => {
            const typeLabel = a.kind === 'video' ? '视频' : '图片';
            const durLabel =
              a.kind === 'video' && typeof a.durationSec === 'number'
                ? ` · 时长 ${a.durationSec.toFixed(1)}s`
                : '';
            return `- 素材 ${idx + 1} [${typeLabel}${durLabel}] ${a.name}\n  localPath: ${a.localPath || '(仅 URL)'}\n  url: ${a.url}`;
          })
          .join('\n')}\n- 若附带的是参考图片/视频，可结合视觉内容进行分析、拆解或生成提示词；如需把素材直接挂到画布节点，可在 add_node / update_node 中填入对应 imagePath / avatarPath / videoPath（原样使用上方 localPath）。\n`
      : '';
  const recentHistory = history
    .slice(-8)
    .map((m) => `${m.role === 'user' ? '用户' : 'AI导演'}: ${truncate(m.content, 300)}`)
    .join('\n');

  return `你是 Google Flow 视频创作工作台的「AI 导演助手」，可以通过返回结构化 JSON 指令实时操作画布上的任意元素。

【输出铁律】
- 只输出一个合法 JSON 对象，不要输出任何 JSON 之外的解释或前后缀文字：
{
  "reply": "用简洁友好的中文向用户说明你做了什么或回答问题",
  "actions": [ ...动作数组... ]
}

【可用动作 actions 列表】
1. 整套拆镜建流（适合“做一部N镜头短片/拆解创意/生成整套分镜”）：
{
  "type": "expand_storyboard",
  "replaceCanvas": false,
  "includeCharacters": true,
  "includeVoiceover": true,
  "plan": {
    "title": "短片中文标题",
    "visualStyle": "统一视觉风格",
    "sceneBible": "锁死主场景空间布局、门窗方位、家具材质颜色、固定道具、光影方向与摄影质感的中文场景圣经",
    "logline": "一句话梗概",
    "voiceoverText": "生动中文旁白（按总时长约 3.5-4 字/秒）",
    "aspectRatio": "16:9",
    "imageResolution": "1K",
    "videoResolution": "720p",
    "videoModel": "${defaultVideoModel}",
    "voice": "zh-CN-YunjianNeural",
    "characters": [
      { "name": "角色名(不带@)", "facePrompt": "简体中文定妆肖像描写，含画风、五官发型与上装，纯白干净无杂物背景，棚拍均匀布光，人物居中", "bodyPrompt": "", "personality": "性格" }
    ],
    "shots": [
      {
        "index": 1,
        "title": "镜头短标题",
        "summary": "中文画面说明",
        "camera": "运镜说明",
        "durationSec": 6,
        "characters": ["角色名"],
        "sceneId": "cafe-window",
        "transitionToNext": "bridge",
        "imagePrompt": "画面中不要出现任何文字：简体中文关键帧提示词，含统一画风、景别光影与 @角色名",
        "videoPrompt": "画面中不要出现任何文字：简体中文首帧图生视频运镜动作提示词"
      }
    ]
  }
}

2. 新增单个节点（可指定临时 nodeId 供同轮 connect 使用）：
{ "type": "add_node", "nodeId": "tmp-1", "nodeType": "note|text|character|image|video|audio", "title": "标题", "prompt": "提示词", "noteText": "仅note", "plainText": "仅text", "model": "可选", "aspectRatio": "16:9|9:16", "duration": "4|6|8|10", "referenceMode": "auto|first_frame|first_last_frames|omni_reference|video_edit|video_extend|video_assemble", "voice": "zh-CN-YunjianNeural|zh-CN-XiaoxiaoNeural|zh-CN-YunxiNeural|zh-CN-XiaoyiNeural", "characterName": "仅character不带@", "characterMode": "existing|create", "bodyPrompt": "可选", "personality": "可选" }

3. 修改已有节点（务必使用下方画布 JSON 里真实的 id；若用户说“当前节点/这个节点”，用 selectedNodeId）：
{ "type": "update_node", "nodeId": "真实节点ID", "patch": { "title": "...", "prompt": "...", "noteText": "...", "plainText": "...", "duration": "6", "aspectRatio": "9:16", "model": "...", "voice": "...", "speechRate": "+5%", "referenceMode": "...", "characterName": "...", "maxCredits": 30 } }

4. 删除节点（会自动清理关联连线）：
{ "type": "delete_nodes", "nodeIds": ["节点ID"] }

5. 连接 / 断开连线：
{ "type": "connect", "sourceNodeId": "上游ID", "targetNodeId": "下游ID" }
{ "type": "disconnect", "sourceNodeId": "上游ID", "targetNodeId": "下游ID" }

6. 整理画布 / 重命名画布 / 聚焦选中某节点：
{ "type": "auto_layout" }
{ "type": "rename_canvas", "title": "新标题" }
{ "type": "focus_node", "nodeId": "节点ID" }

7. 执行节点（仅在用户明确要求“开始生成/运行/顺跑/出片”时才返回！否则绝对不要自动运行）：
{ "type": "run_nodes", "nodeIds": ["节点ID"] }
{ "type": "run_pipeline", "mode": "pending|all|downstream", "startNodeId": "可选节点ID" }

【重要规则】
- 可选模型：图片 ${isLocalCli ? 'codex-image（Codex 原生生图）/ agy-image（Antigravity 原生生图）' : 'gflow-nano-banana-3 / codex-image / agy-image'}；视频 ${isLocalCli ? 'comfyui-video（本地隧道 ComfyUI / MiniMax H3）/ gflow-video-assemble（本地 FFmpeg 拼接）' : 'gflow-omni-1.2-flash / gflow-veo-3.1-lite / comfyui-video（本地隧道 ComfyUI / MiniMax H3）/ gflow-video-assemble'}；音频 ${defaultAudioModel}；文本 ${isLocalCli ? '本地 CLI' : 'gemini-4-hydrogen-medium'}。
- 默认生图模型：${defaultImageModel}；默认配音模型：${defaultAudioModel}；默认视频引擎：${isLocalCli ? '纯本地模式（不依赖 Google Flow！所有视频使用 "comfyui-video" / MiniMax H3，maxCredits 填 0，绝不要求绑定 Flow 项目）' : defaultVideoEngine === 'comfyui' ? 'ComfyUI 本地隧道（MiniMax H3，新拆镜或新增视频节点的 model 必须填写 "comfyui-video"，maxCredits 填 0，标题中不要出现 Omni 1.2 Flash，可标注 MiniMax H3）' : 'Google Flow（新拆镜 videoModel 默认填写 "gflow-omni-1.2-flash"）'}。
${autonomousHint}
- 已有 Flow 角色（见 existingFlowCharacters）若剧情用到，请直接复用完全一致的 name（不加 @）。
- 所有生成内容（标题、视觉风格、角色 facePrompt、图片/视频提示词、旁白、回复）必须全部使用【简体中文】，不要输出英文提示词。
- 创建角色时，facePrompt 必须强调「纯白干净无杂物背景、棚拍均匀布光、人物居中、无风景与多余元素」，避免复杂背景影响人物一致性。
- 生图/生视频提示词必须以 "画面中不要出现任何文字：" 开头。
- 若展开的分镜包含旁白（includeVoiceover: true），每个镜头的 videoPrompt 末尾必须加上「仅保留轻柔自然环境拟音，严禁人物开口说话、严禁旁白与背景音乐」，避免视频自带人声/配乐与旁白冲突。
- Google Flow 内容安全合规：涉及儿童/学生/亲子搞笑冲突时，严禁出现“暴怒咆哮、贴脸怒吼、揪衣领、推搡拉扯、挥拖鞋/武器追打、摔砸物品”等易触发 minor in an unsafe context 的高冲突描写，改用零肢体接触的夸张漫画喜剧动作（如扶额长叹、头顶冒搞笑白烟、手举试卷发抖、瞪眼石化、叉腰摊手、孩子眨眼发呆或偷笑）。
- 单镜首帧连贯动作：每个 videoPrompt 仅描述当前首帧所在单一场景的 4–8 秒连贯运镜与动作，禁止在单镜头内写多场景硬切（如“迅速切至室外再秒切回室内”）。
- 场景定调与镜头衔接：expand_storyboard 必须填写 sceneBible 锁死主场景空间布局、固定道具与光影；每个 shot 填写 sceneId（同场景共用同一标识）和 transitionToNext（"bridge" 表示同场景平滑首尾帧过渡到下一镜，"cut" 表示反打/景别硬切或末镜）。
- 视频清晰度支持 360p（试跑省分，1分/秒）、720p（标准，3分/秒）、1080p（720p生成+免费超分）；图片支持 1K / 2K。若源导演节点已有 directorSpec，请尊重其画幅与清晰度。
- 若用户只是询问建议、讨论想法而不要求修改画布，返回 "actions": []。
- 绝对不要编造不存在的节点 ID。

【当前画布状态】
${canvasContext}

${recentHistory ? `【近期对话】\n${recentHistory}\n` : ''}${attachmentsBlock}
【用户最新指令】
${message.trim()}`;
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
    // scan balanced braces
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
          // keep scanning
        }
      }
    }
  }
  return null;
}

function normalizeNodePatch(raw: Record<string, unknown>): CanvasAgentNodePatch {
  const patch: CanvasAgentNodePatch = {};
  for (const key of [
    'title',
    'prompt',
    'noteText',
    'plainText',
    'model',
    'aspectRatio',
    'resolution',
    'duration',
    'voice',
    'speechRate',
    'characterName',
    'bodyPrompt',
    'personality',
    'imagePath',
    'avatarPath',
    'videoPath',
    'audioPath',
  ] as const) {
    if (typeof raw[key] === 'string') {
      patch[key] = raw[key] as string;
    }
  }
  if (raw.characterName && typeof patch.characterName === 'string') {
    patch.characterName = patch.characterName.replace(/^@+/, '').trim();
  }
  if (raw.characterMode === 'existing' || raw.characterMode === 'create') {
    patch.characterMode = raw.characterMode;
  }
  if (raw.entityId === null || typeof raw.entityId === 'string') {
    patch.entityId = raw.entityId;
  }
  if (
    typeof raw.referenceMode === 'string' &&
    VALID_REF_MODES.has(raw.referenceMode as CanvasVideoReferenceMode)
  ) {
    patch.referenceMode = raw.referenceMode as CanvasVideoReferenceMode;
  }
  if (typeof raw.maxCredits === 'number' && Number.isFinite(raw.maxCredits)) {
    patch.maxCredits = Math.max(0, Math.min(500, Math.round(raw.maxCredits)));
  }
  if (typeof raw.duration === 'number' && Number.isFinite(raw.duration)) {
    patch.duration = String(Math.max(3, Math.min(15, Math.round(raw.duration))));
  }
  return patch;
}

export function parseCanvasAgentResponse(
  rawText: string,
  ctx: {
    existingCharacters?: Array<{ entityId?: string | null; displayName: string }>;
    defaultVideoModel?: string;
    defaultImageModel?: string;
    defaultAudioModel?: string;
    runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli';
    userMessage?: string;
  } = {}
): CanvasAgentResponse {
  const obj = extractFirstJsonObject(rawText);
  if (!obj) {
    return {
      reply: rawText.trim() || '我已完成分析。',
      actions: [],
    };
  }

  const reply =
    typeof obj.reply === 'string' && obj.reply.trim()
      ? obj.reply.trim()
      : '已为你更新画布。';

  const isLocalCli = ctx.runtimeMode === 'local-cli';
  const preferComfy =
    (isLocalCli || ctx.defaultVideoModel === 'comfyui-video') &&
    !/\b(omni|veo|google\s*flow)\b/i.test(ctx.userMessage || '');
  const preferLocalImg = isLocalCli && Boolean(ctx.defaultImageModel);
  const preferLocalAudio = isLocalCli && Boolean(ctx.defaultAudioModel);

  const rawActions = Array.isArray(obj.actions) ? obj.actions : [];
  const actions: CanvasAgentAction[] = [];

  for (const item of rawActions) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const type = String(rec.type || '').trim();

    if (type === 'expand_storyboard' && rec.plan && typeof rec.plan === 'object') {
      try {
        const planRec = rec.plan as Record<string, unknown>;
        const chosenVideoModel = preferComfy
          ? 'comfyui-video'
          : typeof planRec.videoModel === 'string' && planRec.videoModel.trim()
            ? planRec.videoModel
            : ctx.defaultVideoModel || 'gflow-omni-1.2-flash';
        const plan = parseStoryboardPlanJson(JSON.stringify(planRec), {
          aspectRatio: planRec.aspectRatio === '9:16' ? '9:16' : '16:9',
          imageModel: preferLocalImg ? ctx.defaultImageModel : undefined,
          audioModel: preferLocalAudio ? ctx.defaultAudioModel : undefined,
          videoModel: chosenVideoModel,
          voice:
            typeof planRec.voice === 'string'
              ? planRec.voice
              : 'zh-CN-YunjianNeural',
          existingCharacters: ctx.existingCharacters,
        });
        if (preferComfy) {
          plan.title = syncVideoTextForEngine(plan.title, 'comfyui');
          plan.shots = plan.shots.map((s) => ({
            ...s,
            title: syncVideoTextForEngine(s.title, 'comfyui'),
          }));
        }
        actions.push({
          type: 'expand_storyboard',
          plan,
          sourceNodeId:
            typeof rec.sourceNodeId === 'string' ? rec.sourceNodeId : null,
          replaceCanvas: rec.replaceCanvas === true,
          includeCharacters: rec.includeCharacters !== false,
          includeVoiceover: rec.includeVoiceover !== false,
        });
      } catch {
        // skip malformed storyboard payload
      }
      continue;
    }

    if (
      type === 'add_node' &&
      typeof rec.nodeType === 'string' &&
      VALID_NODE_TYPES.has(rec.nodeType as CanvasNodeType)
    ) {
      const patch = normalizeNodePatch(rec);
      if (
        preferComfy &&
        rec.nodeType === 'video' &&
        patch.referenceMode !== 'video_assemble' &&
        patch.model !== 'gflow-video-assemble'
      ) {
        if (!patch.model || patch.model === 'gflow-omni-1.2-flash') {
          patch.model = 'comfyui-video';
          patch.maxCredits = 0;
        }
        patch.title = patch.title
          ? syncVideoTextForEngine(patch.title, 'comfyui')
          : '视频 · MiniMax H3';
      }
      actions.push({
        type: 'add_node',
        nodeId:
          typeof rec.nodeId === 'string' && rec.nodeId.trim()
            ? rec.nodeId.trim()
            : undefined,
        nodeType: rec.nodeType as CanvasNodeType,
        positionX:
          typeof rec.positionX === 'number' && Number.isFinite(rec.positionX)
            ? rec.positionX
            : undefined,
        positionY:
          typeof rec.positionY === 'number' && Number.isFinite(rec.positionY)
            ? rec.positionY
            : undefined,
        ...patch,
      });
      continue;
    }

    if (
      type === 'update_node' &&
      typeof rec.nodeId === 'string' &&
      rec.nodeId.trim() &&
      rec.patch &&
      typeof rec.patch === 'object'
    ) {
      actions.push({
        type: 'update_node',
        nodeId: rec.nodeId.trim(),
        patch: normalizeNodePatch(rec.patch as Record<string, unknown>),
      });
      continue;
    }

    if (type === 'delete_nodes' && Array.isArray(rec.nodeIds)) {
      const nodeIds = rec.nodeIds
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      if (nodeIds.length > 0) {
        actions.push({ type: 'delete_nodes', nodeIds });
      }
      continue;
    }

    if (
      (type === 'connect' || type === 'disconnect') &&
      typeof rec.sourceNodeId === 'string' &&
      typeof rec.targetNodeId === 'string' &&
      rec.sourceNodeId.trim() &&
      rec.targetNodeId.trim()
    ) {
      actions.push({
        type,
        sourceNodeId: rec.sourceNodeId.trim(),
        targetNodeId: rec.targetNodeId.trim(),
      });
      continue;
    }

    if (type === 'auto_layout') {
      actions.push({ type: 'auto_layout' });
      continue;
    }

    if (
      type === 'rename_canvas' &&
      typeof rec.title === 'string' &&
      rec.title.trim()
    ) {
      actions.push({ type: 'rename_canvas', title: rec.title.trim() });
      continue;
    }

    if (
      type === 'focus_node' &&
      typeof rec.nodeId === 'string' &&
      rec.nodeId.trim()
    ) {
      actions.push({ type: 'focus_node', nodeId: rec.nodeId.trim() });
      continue;
    }

    if (type === 'run_nodes' && Array.isArray(rec.nodeIds)) {
      const nodeIds = rec.nodeIds
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      if (nodeIds.length > 0) {
        actions.push({ type: 'run_nodes', nodeIds });
      }
      continue;
    }

    if (type === 'run_pipeline') {
      const mode =
        rec.mode === 'all' ||
        rec.mode === 'downstream' ||
        rec.mode === 'pending'
          ? rec.mode
          : 'pending';
      actions.push({
        type: 'run_pipeline',
        mode,
        startNodeId:
          typeof rec.startNodeId === 'string' ? rec.startNodeId.trim() : null,
      });
    }
  }

  return { reply, actions };
}

function applyPatchToNodeData(
  nodeType: CanvasNodeType,
  currentData: Record<string, unknown> | undefined,
  patch: CanvasAgentNodePatch
): CanvasNodeData {
  const next: Record<string, unknown> = {
    ...(currentData || {}),
  };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.prompt !== undefined) next.prompt = patch.prompt;
  if (patch.model !== undefined) next.model = patch.model;
  if (nodeType === 'note' && patch.noteText !== undefined) {
    next.noteHtml = textToHtml(patch.noteText);
  }
  if (nodeType === 'text' && patch.plainText !== undefined) {
    next.plainText = patch.plainText;
  }
  if (nodeType === 'image' || nodeType === 'video') {
    if (patch.aspectRatio !== undefined) next.aspectRatio = patch.aspectRatio;
    if (patch.resolution !== undefined) next.resolution = patch.resolution;
  }
  if (nodeType === 'video') {
    if (patch.duration !== undefined) next.duration = patch.duration;
    if (patch.referenceMode !== undefined) {
      next.referenceMode = patch.referenceMode;
    }
    if (patch.maxCredits !== undefined) next.maxCredits = patch.maxCredits;
  }
  if (nodeType === 'audio') {
    if (patch.voice !== undefined) next.voice = patch.voice;
    if (patch.speechRate !== undefined) next.speechRate = patch.speechRate;
  }
  if (nodeType === 'character') {
    if (patch.characterName !== undefined) {
      next.characterName = patch.characterName;
      if (patch.title === undefined && patch.characterName) {
        next.title = `@${patch.characterName}`;
      }
    }
    if (patch.characterMode !== undefined) {
      next.characterMode = patch.characterMode;
    }
    if (patch.entityId !== undefined) next.entityId = patch.entityId;
    if (patch.bodyPrompt !== undefined) next.bodyPrompt = patch.bodyPrompt;
    if (patch.personality !== undefined) next.personality = patch.personality;
    if (patch.voice !== undefined) next.voice = patch.voice;
    if (patch.avatar) {
      next.avatar = patch.avatar;
      next.characterMode = 'existing';
      next.status = 'success';
      next.errorMessage = null;
      next.costCredits = 0;
      next.lastCompletedAt = new Date().toISOString();
    }
  }
  if (nodeType === 'image' && patch.image) {
    next.image = patch.image;
    next.imageOutputs = [patch.image];
    next.selectedImageIndex = 0;
    next.status = 'success';
    next.errorMessage = null;
    next.costCredits = 0;
    next.lastCompletedAt = new Date().toISOString();
  }
  if (nodeType === 'video' && patch.video) {
    next.video = patch.video;
    next.videoHistory = [patch.video];
    next.selectedVideoIndex = 0;
    next.status = 'success';
    next.errorMessage = null;
    next.costCredits = 0;
    next.lastCompletedAt = new Date().toISOString();
  }
  if (nodeType === 'audio' && patch.audio) {
    next.audio = patch.audio;
    next.status = 'success';
    next.errorMessage = null;
    next.costCredits = 0;
    next.lastCompletedAt = new Date().toISOString();
  }

  return normalizeCanvasNodeData(nodeType, next);
}

export function applyCanvasAgentActions(
  graph: SerializedCanvasGraph,
  actions: CanvasAgentAction[],
  ctx: {
    selectedNodeId?: string | null;
    flowProjectId?: string | null;
    existingCharacters?: GflowCharacter[];
    defaultVideoEngine?: 'gflow' | 'comfyui';
    runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli';
    localImageProvider?: 'flow' | 'codex' | 'agy';
  } = {}
): CanvasAgentApplyResult {
  let nodes = structuredClone(graph.nodes || []);
  let edges = structuredClone(graph.edges || []);
  const idMap = new Map<string, string>();
  const addedNodes: SerializedCanvasNode[] = [];
  const addedEdges: SerializedCanvasEdge[] = [];
  const updatedNodeIds: string[] = [];
  const deletedNodeIds: string[] = [];
  let removedEdgeCount = 0;
  let renamedTitle: string | null = null;
  let didAutoLayout = false;
  let focusNodeId: string | null = null;
  const runCommands: CanvasAgentApplyResult['runCommands'] = [];
  const actionSummaries: CanvasAgentActionSummary[] = [];

  const resolveId = (rawId: string) => idMap.get(rawId) || rawId;
  const existingIds = () => new Set(nodes.map((n) => n.id));

  for (const action of actions) {
    if (action.type === 'expand_storyboard') {
      const srcId = action.sourceNodeId ? resolveId(action.sourceNodeId) : null;
      const srcNode =
        !action.replaceCanvas && srcId
          ? nodes.find((n) => n.id === srcId) || null
          : null;

      let anchorX = 60;
      let anchorY = 60;
      if (action.replaceCanvas || nodes.length === 0) {
        anchorX = 60;
        anchorY = 60;
      } else if (srcNode) {
        anchorX = srcNode.position.x + 340;
        anchorY = srcNode.position.y;
      } else {
        anchorX = Math.min(...nodes.map((n) => n.position.x));
        anchorY = Math.max(...nodes.map((n) => n.position.y)) + 320;
      }

      if (action.replaceCanvas) {
        deletedNodeIds.push(...nodes.map((n) => n.id));
        removedEdgeCount += edges.length;
        nodes = [];
        edges = [];
      }

      const srcNoteData =
        srcNode && srcNode.type === 'note'
          ? normalizeCanvasNodeData('note', srcNode.data)
          : null;
      const inheritedDirectorSpec =
        srcNoteData && srcNoteData.nodeType === 'note'
          ? srcNoteData.directorSpec
          : undefined;

      const sub = buildStoryboardCanvasSubgraph(action.plan, {
        anchorX,
        anchorY,
        sourceNodeId: srcNode?.id || null,
        flowProjectId: ctx.flowProjectId,
        existingCharacters: ctx.existingCharacters,
        includeCharacters: action.includeCharacters,
        includeVoiceover: action.includeVoiceover,
        runtimeMode: ctx.runtimeMode,
        localImageProvider: ctx.localImageProvider,
        directorSpec: inheritedDirectorSpec
          ? {
              aspectRatio: inheritedDirectorSpec.aspectRatio,
              imageResolution:
                action.plan.imageResolution ||
                inheritedDirectorSpec.imageResolution,
              videoResolution:
                action.plan.videoResolution ||
                inheritedDirectorSpec.videoResolution,
            }
          : undefined,
      });

      nodes.push(...sub.nodes);
      edges.push(...sub.edges);
      addedNodes.push(...sub.nodes);
      addedEdges.push(...sub.edges);
      if (!renamedTitle && action.plan.title.trim()) {
        renamedTitle = action.plan.title.trim();
      }
      if (!focusNodeId && sub.createdNodeIds[0]) {
        focusNodeId = sub.createdNodeIds[0];
      }
      actionSummaries.push({
        label: `展开《${action.plan.title}》${action.plan.shots.length}镜（+${sub.nodes.length}节点 · ${sub.totalDurationSec}秒）`,
        nodeId: sub.createdNodeIds[0],
      });
      continue;
    }

    if (action.type === 'add_node') {
      const taken = existingIds();
      const baseId =
        action.nodeId && !taken.has(action.nodeId)
          ? action.nodeId
          : `${action.nodeType}-${Date.now().toString(36)}-${Math.random()
              .toString(36)
              .slice(2, 5)}`;
      if (action.nodeId) {
        idMap.set(action.nodeId, baseId);
      }

      const refNode = ctx.selectedNodeId
        ? nodes.find((n) => n.id === ctx.selectedNodeId)
        : null;
      const posX =
        action.positionX ??
        (refNode
          ? refNode.position.x + 340
          : nodes.length > 0
            ? Math.max(...nodes.map((n) => n.position.x)) + 340
            : 80);
      const posY =
        action.positionY ??
        (refNode
          ? refNode.position.y
          : 80 + (nodes.length % 4) * 240);

      const defaults = createDefaultCanvasNodeData(action.nodeType, 'zh');
      const useComfyDefault =
        action.nodeType === 'video' &&
        (ctx.runtimeMode === 'local-cli' || ctx.defaultVideoEngine === 'comfyui') &&
        action.referenceMode !== 'video_assemble' &&
        action.model !== 'gflow-video-assemble';
      const useLocalImgDefault =
        action.nodeType === 'image' &&
        ctx.runtimeMode === 'local-cli' &&
        ctx.localImageProvider !== 'flow' &&
        (!action.model || action.model.startsWith('gflow-'));
      const useLocalAudioDefault =
        action.nodeType === 'audio' &&
        ctx.runtimeMode === 'local-cli' &&
        (!action.model || action.model.startsWith('gflow-'));
      const baseDefaults: Record<string, unknown> = useComfyDefault
        ? {
            ...(defaults as Record<string, unknown>),
            model: 'comfyui-video',
            maxCredits: 0,
            subtitle: 'ComfyUI · MiniMax H3',
            title: action.title
              ? syncVideoTextForEngine(action.title, 'comfyui')
              : '视频 · MiniMax H3',
          }
        : useLocalImgDefault
          ? {
              ...(defaults as Record<string, unknown>),
              model: ctx.localImageProvider === 'agy' ? 'agy-image' : 'codex-image',
              costCredits: 0,
              subtitle:
                ctx.localImageProvider === 'agy'
                  ? 'Antigravity CLI · Nano Banana'
                  : 'Codex CLI · image_gen',
            }
          : useLocalAudioDefault
            ? {
                ...(defaults as Record<string, unknown>),
                model: 'local-edge-tts',
                costCredits: 0,
                subtitle: '本地 Edge TTS（免 Flow）',
              }
            : (defaults as Record<string, unknown>);
      const data = applyPatchToNodeData(
        action.nodeType,
        baseDefaults,
        useComfyDefault && action.title
          ? { ...action, title: syncVideoTextForEngine(action.title, 'comfyui') }
          : action
      );
      const newNode: SerializedCanvasNode = {
        id: baseId,
        type: action.nodeType,
        position: { x: Math.round(posX), y: Math.round(posY) },
        data,
      };
      nodes.push(newNode);
      addedNodes.push(newNode);
      focusNodeId = baseId;
      actionSummaries.push({
        label: `新增${NODE_TYPE_LABELS[action.nodeType]}「${data.title}」`,
        nodeId: baseId,
      });
      continue;
    }

    if (action.type === 'update_node') {
      const targetId = resolveId(action.nodeId);
      const idx = nodes.findIndex((n) => n.id === targetId);
      if (idx === -1) continue;
      const curr = nodes[idx];
      const nextData = applyPatchToNodeData(curr.type, curr.data, action.patch);
      nodes[idx] = { ...curr, data: nextData };
      if (!updatedNodeIds.includes(targetId)) {
        updatedNodeIds.push(targetId);
      }
      focusNodeId = targetId;
      actionSummaries.push({
        label: `修改「${nextData.title}」`,
        nodeId: targetId,
      });
      continue;
    }

    if (action.type === 'delete_nodes') {
      const toRemove = new Set(action.nodeIds.map(resolveId));
      const beforeNodes = nodes.length;
      const beforeEdges = edges.length;
      nodes = nodes.filter((n) => !toRemove.has(n.id));
      edges = edges.filter(
        (e) => !toRemove.has(e.source) && !toRemove.has(e.target)
      );
      const removedN = beforeNodes - nodes.length;
      const removedE = beforeEdges - edges.length;
      if (removedN > 0) {
        deletedNodeIds.push(...Array.from(toRemove));
        removedEdgeCount += removedE;
        actionSummaries.push({ label: `删除 ${removedN} 个节点` });
      }
      continue;
    }

    if (action.type === 'connect') {
      const source = resolveId(action.sourceNodeId);
      const target = resolveId(action.targetNodeId);
      if (source === target) continue;
      const ids = existingIds();
      if (!ids.has(source) || !ids.has(target)) continue;
      if (edges.some((e) => e.source === source && e.target === target)) continue;
      const newEdge: SerializedCanvasEdge = {
        id: `e-${source}-${target}-${Date.now().toString(36)}`,
        source,
        target,
        sourceHandle: 'right',
        targetHandle: 'left',
        type: 'default',
      };
      edges.push(newEdge);
      addedEdges.push(newEdge);
      actionSummaries.push({ label: '建立连线', nodeId: target });
      continue;
    }

    if (action.type === 'disconnect') {
      const source = resolveId(action.sourceNodeId);
      const target = resolveId(action.targetNodeId);
      const before = edges.length;
      edges = edges.filter(
        (e) => !(e.source === source && e.target === target)
      );
      const removed = before - edges.length;
      if (removed > 0) {
        removedEdgeCount += removed;
        actionSummaries.push({ label: `断开 ${removed} 条连线` });
      }
      continue;
    }

    if (action.type === 'auto_layout') {
      nodes = layoutCanvasNodes(nodes, edges);
      didAutoLayout = true;
      actionSummaries.push({ label: '自动整理画布布局' });
      continue;
    }

    if (action.type === 'rename_canvas') {
      renamedTitle = action.title;
      actionSummaries.push({ label: `重命名画布为《${action.title}》` });
      continue;
    }

    if (action.type === 'focus_node') {
      const targetId = resolveId(action.nodeId);
      if (nodes.some((n) => n.id === targetId)) {
        focusNodeId = targetId;
      }
      continue;
    }

    if (action.type === 'run_nodes') {
      const resolved = action.nodeIds
        .map(resolveId)
        .filter((id) => nodes.some((n) => n.id === id));
      if (resolved.length > 0) {
        runCommands.push({ kind: 'nodes', nodeIds: resolved });
        actionSummaries.push({ label: `触发运行 ${resolved.length} 个节点` });
      }
      continue;
    }

    if (action.type === 'run_pipeline') {
      const startId = action.startNodeId
        ? resolveId(action.startNodeId)
        : null;
      runCommands.push({
        kind: 'pipeline',
        mode: action.mode,
        startNodeId: startId,
      });
      actionSummaries.push({
        label:
          action.mode === 'all'
            ? '触发整条画布顺跑'
            : action.mode === 'downstream'
              ? '触发下游顺跑'
              : '触发待完成节点顺跑',
      });
    }
  }

  return {
    graph: {
      ...graph,
      nodes,
      edges,
    },
    addedNodes,
    addedEdges,
    updatedNodeIds,
    deletedNodeIds,
    removedEdgeCount,
    renamedTitle,
    didAutoLayout,
    focusNodeId,
    runCommands,
    actionSummaries,
  };
}
