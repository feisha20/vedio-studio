import type {
  CanvasImageNodeData,
  CanvasNodeData,
  CanvasNodeType,
  CanvasVideoNodeData,
  CanvasVideoReferenceMode,
  SerializedCanvasEdge,
  SerializedCanvasGraph,
  SerializedCanvasNode,
} from '@/shared/lib/canvas/types';
import { normalizeCanvasNodeData } from '@/shared/lib/canvas/types';

export interface NodeTypeVisualMeta {
  type: CanvasNodeType;
  label: string;
  shortLabel: string;
  description: string;
  iconBg: string;
  iconColor: string;
  badgeClass: string;
  accentDot: string;
}

export const NODE_TYPE_META: Record<CanvasNodeType, NodeTypeVisualMeta> = {
  note: {
    type: 'note',
    label: '分镜笔记',
    shortLabel: '笔记',
    description: '存放导演备注、分镜要求',
    iconBg: 'bg-amber-50 border border-amber-200',
    iconColor: 'text-amber-700',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    accentDot: 'bg-amber-500',
  },
  text: {
    type: 'text',
    label: '文本节点',
    shortLabel: '文本',
    description: '编写或润色提示词文案',
    iconBg: 'bg-slate-100 border border-slate-200',
    iconColor: 'text-slate-700',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    accentDot: 'bg-slate-500',
  },
  character: {
    type: 'character',
    label: '角色节点',
    shortLabel: '角色',
    description: '创建或引用 Flow @角色实体',
    iconBg: 'bg-violet-50 border border-violet-200',
    iconColor: 'text-violet-700',
    badgeClass: 'bg-violet-50 text-violet-800 border-violet-200',
    accentDot: 'bg-violet-500',
  },
  image: {
    type: 'image',
    label: '图片节点',
    shortLabel: '图片',
    description: 'Nano Banana 生图或上传参考',
    iconBg: 'bg-emerald-50 border border-emerald-200',
    iconColor: 'text-emerald-700',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    accentDot: 'bg-emerald-500',
  },
  video: {
    type: 'video',
    label: '视频节点',
    shortLabel: '视频',
    description: 'Omni / Veo 生成、编辑或拼接',
    iconBg: 'bg-indigo-50 border border-indigo-200',
    iconColor: 'text-indigo-700',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    accentDot: 'bg-indigo-600',
  },
  audio: {
    type: 'audio',
    label: '音频节点',
    shortLabel: '音频',
    description: 'Edge TTS 免费配音或上传音频',
    iconBg: 'bg-rose-50 border border-rose-200',
    iconColor: 'text-rose-700',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
    accentDot: 'bg-rose-500',
  },
};

export const VIDEO_MODE_OPTIONS: Array<{
  value: CanvasVideoReferenceMode;
  label: string;
}> = [
  { value: 'auto', label: '自动推断' },
  { value: 'first_frame', label: '首帧图生视频' },
  { value: 'first_last_frames', label: '首尾帧图生视频' },
  { value: 'omni_reference', label: '参考图 / @角色' },
  { value: 'video_edit', label: '视频风格重绘' },
  { value: 'video_extend', label: '视频无缝续写' },
  { value: 'video_assemble', label: '多段视频拼接（免积分）' },
];

export const EDGE_TTS_VOICES = [
  { value: 'zh-CN-XiaoxiaoNeural', label: '晓晓（中文女声）' },
  { value: 'zh-CN-YunxiNeural', label: '云希（中文男声）' },
  { value: 'zh-CN-YunjianNeural', label: '云健（解说男声）' },
  { value: 'zh-CN-XiaoyiNeural', label: '晓伊（年轻女声）' },
  { value: 'en-US-AriaNeural', label: 'Aria（英文女声）' },
  { value: 'en-US-GuyNeural', label: 'Guy（英文男声）' },
] as const;

export const EDGE_TTS_RATES = [
  { value: '-15%', label: '较慢（-15%）' },
  { value: '-10%', label: '稍慢（-10%）' },
  { value: '+0%', label: '正常（0%）' },
  { value: '+10%', label: '稍快（+10%）' },
  { value: '+20%', label: '较快（+20%）' },
] as const;

const COMPACT_MODEL_NAMES: Record<string, string> = {
  'gflow-nano-banana-3': 'Nano Banana 3',
  'gflow-nano-banana-2': 'Nano Banana 2.1',
  'gflow-nano-banana-2-lite': 'Nano Banana 2 Lite',
  'gflow-omni-1.2-flash': 'Omni 1.2 Flash',
  'gflow-omni-1.2': 'Omni 1.2 重绘',
  'gflow-veo-3.1-lite': 'Veo 3.1 Lite',
  'gflow-veo-3.1-lite-lp': 'Veo 3.1 Lite LP',
  'gflow-video-assemble': 'FFmpeg 拼接',
  'comfyui-video': 'ComfyUI · MiniMax H3',
  'gflow-edge-tts': 'Edge TTS',
  'gflow-gemini-tts': 'Gemini TTS',
  'gemini-3-flash': 'Gemini 3 Flash',
};

export function getCompactModelName(model: string): string {
  if (!model) return '';
  if (COMPACT_MODEL_NAMES[model]) return COMPACT_MODEL_NAMES[model];
  const lower = model.toLowerCase();
  if (lower === 'gemini-pro-orchestrator-neon') return 'Orchestrator (Neon)';
  if (lower === 'gemini-pro-orchestrator') return 'Orchestrator (Carbon)';
  const agyMatch = lower.match(
    /^(gemini|claude)-(?:4-)?([a-z0-9-]+?)(?:-(5-5))?-(low|medium|high|xhigh|max)$/
  );
  if (agyMatch) {
    const [, family, rawName, ver, effort] = agyMatch;
    const cap = (s: string) =>
      s
        .split('-')
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
        .join(' ');
    const effortLabel = effort === 'xhigh' ? 'XHigh' : cap(effort);
    const verLabel = ver ? ` ${ver.replace('-', '.')}` : '';
    return `${cap(family)} ${cap(rawName)}${verLabel} (${effortLabel})`;
  }
  return model.replace(/^gflow-/, '');
}

export function getNodeFooterSummary(data: CanvasNodeData): string {
  if (data.nodeType === 'note') {
    if (data.directorSpec) {
      const s = data.directorSpec;
      return `导演规范 · ${s.aspectRatio} · 图${s.imageResolution} · 视频${s.videoResolution}`;
    }
    return '导演备注';
  }
  if (data.nodeType === 'text') {
    return data.model ? getCompactModelName(data.model) : '文本';
  }
  if (data.nodeType === 'character') {
    if (data.entityId) {
      return [
        `@${data.characterName || '角色'}`,
        data.voice || '已入库 Flow',
      ]
        .filter(Boolean)
        .join(' · ');
    }
    return `${data.characterName ? `@${data.characterName} · ` : ''}待入库 Flow`;
  }
  if (data.nodeType === 'image') {
    const img = data as CanvasImageNodeData;
    if (img.inputMode === 'upload') return '本地上传图片';
    const parts = [getCompactModelName(img.model)];
    if (img.aspectRatio) parts.push(img.aspectRatio);
    if (img.model === 'gflow-nano-banana-3' && img.resolution) {
      parts.push(img.resolution.toUpperCase());
    }
    return parts.filter(Boolean).join(' · ');
  }
  if (data.nodeType === 'audio') {
    if (data.inputMode === 'upload') return '本地上传音频';
    const voice = EDGE_TTS_VOICES.find((v) => v.value === data.voice);
    const shortVoice = voice ? voice.label.split('（')[0] : data.voice || '';
    return [getCompactModelName(data.model), shortVoice]
      .filter(Boolean)
      .join(' · ');
  }
  const vid = data as CanvasVideoNodeData;
  if (vid.inputMode === 'upload') {
    return vid.sourceUrl
      ? `链接导入视频 · ${vid.aspectRatio || '16:9'}`
      : '本地上传视频';
  }
  if (
    vid.model === 'gflow-video-assemble' ||
    vid.referenceMode === 'video_assemble'
  ) {
    const trans = vid.assembleOptions?.transition ?? 'dissolve';
    const sub = vid.assembleOptions?.subtitleStyle ?? 'cinema';
    const tags = [
      trans === 'none' ? '硬切' : '柔化转场',
      sub === 'none' ? null : sub === 'modern' ? '黑体字幕' : '国风字幕',
      '免积分',
    ].filter(Boolean);
    return tags.join(' · ');
  }
  const parts = [getCompactModelName(vid.model)];
  if (vid.aspectRatio) parts.push(vid.aspectRatio);
  if (vid.duration) parts.push(`${vid.duration}秒`);
  if (vid.model.startsWith('gflow-') && typeof vid.maxCredits === 'number') {
    parts.push(`≤${vid.maxCredits}分`);
  }
  return parts.filter(Boolean).join(' · ');
}

export function noteHtmlToText(html: string): string {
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

export function textToNoteHtml(text: string): string {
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

export interface UpstreamInputBadge {
  nodeId: string;
  title: string;
  nodeType: CanvasNodeType;
  roleLabel: string;
  hasMedia: boolean;
}

export function computeUpstreamInputBadges(
  nodes: SerializedCanvasNode[],
  edges: SerializedCanvasEdge[],
  targetNodeId: string
): UpstreamInputBadge[] {
  const target = nodes.find((n) => n.id === targetNodeId);
  if (!target) return [];
  const targetData = normalizeCanvasNodeData(target.type, target.data);
  const incoming = edges.filter((e) => e.target === targetNodeId);

  let imgIdx = 0;
  let vidIdx = 0;
  let audIdx = 0;
  let txtIdx = 0;
  let charIdx = 0;
  const result: UpstreamInputBadge[] = [];

  for (const edge of incoming) {
    const src = nodes.find((n) => n.id === edge.source);
    if (!src) continue;
    const srcData = normalizeCanvasNodeData(src.type, src.data);
    let roleLabel = '输入';
    let hasMedia = false;

    if (srcData.nodeType === 'character') {
      charIdx += 1;
      const charDisplay = srcData.characterName
        ? `@${srcData.characterName}`
        : `角色 #${charIdx}`;
      const normalizedTitle = srcData.title.trim();
      roleLabel =
        normalizedTitle === charDisplay ? '角色' : charDisplay;
      hasMedia = Boolean(srcData.entityId);
    } else if (srcData.nodeType === 'note' || srcData.nodeType === 'text') {
      txtIdx += 1;
      roleLabel =
        targetData.nodeType === 'character'
          ? '人设描述'
          : txtIdx === 1
            ? '文本上下文'
            : `文本 #${txtIdx}`;
      hasMedia = Boolean(
        srcData.nodeType === 'note'
          ? noteHtmlToText(srcData.noteHtml)
          : srcData.plainText || srcData.prompt
      );
    } else if (srcData.nodeType === 'image') {
      imgIdx += 1;
      hasMedia = Boolean(srcData.image?.url);
      if (targetData.nodeType === 'character') {
        roleLabel = '定妆照';
      } else if (targetData.nodeType === 'video') {
        if (targetData.referenceMode === 'first_last_frames') {
          roleLabel = imgIdx === 1 ? '首帧' : imgIdx === 2 ? '尾帧' : `参考图 #${imgIdx}`;
        } else if (targetData.referenceMode === 'first_frame' && imgIdx === 1) {
          roleLabel = '首帧';
        } else if (targetData.referenceMode === 'omni_reference') {
          roleLabel = `参考图 #${imgIdx}`;
        } else if (targetData.referenceMode === 'video_edit') {
          roleLabel = `风格图 #${imgIdx}`;
        } else {
          roleLabel = imgIdx === 1 ? '首帧/参考' : imgIdx === 2 ? '尾帧/参考' : `参考图 #${imgIdx}`;
        }
      } else {
        roleLabel = `参考图 #${imgIdx}`;
      }
    } else if (srcData.nodeType === 'video') {
      vidIdx += 1;
      hasMedia = Boolean(srcData.video?.url);
      if (
        targetData.nodeType === 'video' &&
        (targetData.model === 'gflow-video-assemble' ||
          targetData.referenceMode === 'video_assemble')
      ) {
        roleLabel = `片段 #${vidIdx}`;
      } else {
        roleLabel = vidIdx === 1 ? '源视频' : `视频 #${vidIdx}`;
      }
    } else if (srcData.nodeType === 'audio') {
      audIdx += 1;
      hasMedia = Boolean(srcData.audio?.url);
      roleLabel = audIdx === 1 ? '旁白' : audIdx === 2 ? '配乐' : `音频 #${audIdx}`;
    }

    result.push({
      nodeId: src.id,
      title: srcData.title,
      nodeType: srcData.nodeType,
      roleLabel,
      hasMedia,
    });
  }

  return result;
}

export function autoLayoutCanvasGraph(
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
    const currLv = level.get(curr) || 0;
    for (const nxt of children.get(curr) || []) {
      const nextLv = Math.max(level.get(nxt) || 0, currLv + 1);
      level.set(nxt, nextLv);
      const deg = (inDegree.get(nxt) || 0) - 1;
      inDegree.set(nxt, deg);
      if (deg <= 0) {
        queue.push(nxt);
      }
    }
  }

  const columns = new Map<number, SerializedCanvasNode[]>();
  for (const n of nodes) {
    const lv = level.get(n.id) ?? 0;
    if (!columns.has(lv)) columns.set(lv, []);
    columns.get(lv)!.push(n);
  }

  const COL_GAP = 340;
  const ROW_GAP = 250;
  const START_X = 60;
  const START_Y = 60;

  const positioned = new Map<string, { x: number; y: number }>();
  const sortedCols = Array.from(columns.keys()).sort((a, b) => a - b);
  for (const col of sortedCols) {
    const colNodes = columns.get(col)!;
    colNodes.forEach((node, idx) => {
      positioned.set(node.id, {
        x: START_X + col * COL_GAP,
        y: START_Y + idx * ROW_GAP,
      });
    });
  }

  return nodes.map((n) => ({
    ...n,
    position: positioned.get(n.id) || n.position,
  }));
}

export function getSerializedNodeMediaUrl(data: CanvasNodeData): string | null {
  if (data.nodeType === 'image') return data.image?.url || null;
  if (data.nodeType === 'video') return data.video?.url || null;
  if (data.nodeType === 'audio') return data.audio?.url || null;
  return null;
}

export function toSerializableGraph(
  nodes: SerializedCanvasNode[],
  edges: SerializedCanvasEdge[],
  viewport = { x: 0, y: 0, zoom: 1 }
): SerializedCanvasGraph {
  return {
    version: 1,
    viewport,
    nodes,
    edges,
  };
}
