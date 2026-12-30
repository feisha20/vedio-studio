import type { SerializedCanvasGraph } from '@/shared/lib/canvas/types';
import {
  getDefaultImageModelForMode,
  syncImageTextForMode,
} from '@/shared/lib/canvas/model-options';

export interface CanvasWorkflowTemplate {
  id: string;
  nameZh: string;
  nameEn: string;
  descriptionZh: string;
  descriptionEn: string;
  badge: string;
  buildGraph: (
    videoEngine?: 'gflow' | 'comfyui',
    runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli',
    localImageProvider?: 'flow' | 'codex' | 'agy'
  ) => SerializedCanvasGraph;
}

export const CANVAS_WORKFLOW_TEMPLATES: CanvasWorkflowTemplate[] = [
  {
    id: 't2v-quick',
    nameZh: '快速文生视频（Omni 1.2 Flash）',
    nameEn: 'Quick Text-to-Video (Omni 1.2 Flash)',
    descriptionZh: '最简工作流：剧本创意笔记 → Google Flow Omni 1.2 Flash 一键出片（支持 3–15 秒）。',
    descriptionEn: 'Minimal flow: creative brief note → Google Flow Omni 1.2 Flash clip (3–15s).',
    badge: '文生视频',
    buildGraph: (videoEngine = 'gflow') => {
      const isComfy = videoEngine === 'comfyui';
      return {
      version: 1,
      viewport: { x: 80, y: 80, zoom: 0.9 },
      nodes: [
        {
          id: 'note-brief',
          type: 'note',
          position: { x: 60, y: 120 },
          data: {
            nodeType: 'note',
            title: '导演分镜说明',
            subtitle: '创意简报与提示词约定',
            prompt: '',
            model: '',
            noteHtml:
              '<p><strong>镜头设定</strong>：赛博朋克雨夜街头，霓虹灯倒映在积水路面。</p><p>运镜：低机位缓慢推进，电影感浅景深。默认禁止画面乱码文字。</p>',
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'video-main',
          type: 'video',
          position: { x: 460, y: 100 },
          data: {
            nodeType: 'video',
            title: isComfy ? '主镜头 · MiniMax H3' : '主镜头 · Omni 1.2 Flash',
            subtitle: isComfy
              ? 'ComfyUI · MiniMax H3 · 16:9 · 8 秒'
              : '文生视频 16:9 · 8 秒',
            prompt:
              '画面中不要出现任何文字：低机位缓慢跟拍雨夜赛博朋克小巷，青色与洋红霓虹灯牌倒映在积水路面，街边通风口飘起缕缕蒸汽，35mm 电影变形宽银幕质感，伴随细雨与远处城市环境音。',
            model: isComfy ? 'comfyui-video' : 'gflow-omni-1.2-flash',
            inputMode: 'generate',
            referenceMode: 'auto',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '8',
            maxCredits: isComfy ? 0 : 30,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
      ],
      edges: [
        {
          id: 'e-brief-video',
          source: 'note-brief',
          target: 'video-main',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
      ],
    };
    },
  },
  {
    id: 'i2v-first-last',
    nameZh: '首尾帧转场短片（生图→转场）',
    nameEn: 'First/Last Frame Transition',
    descriptionZh: '先用免费额度 Nano Banana 3 生成并审定首帧与尾帧，再交由 Omni 首尾帧平滑过渡。',
    descriptionEn: 'Generate start & end stills with Nano Banana 3, then animate between them with Omni.',
    badge: '首尾帧转场',
    buildGraph: (videoEngine = 'gflow') => {
      const isComfy = videoEngine === 'comfyui';
      return {
      version: 1,
      viewport: { x: 40, y: 40, zoom: 0.82 },
      nodes: [
        {
          id: 'img-start',
          type: 'image',
          position: { x: 60, y: 60 },
          data: {
            nodeType: 'image',
            title: '首帧关键画（Nano Banana 3）',
            subtitle: '镜头起点',
            prompt:
              '画面中不要出现任何文字：清晨阳光洒入温馨咖啡馆窗边座位，木桌上放着一杯冒着热气的陶瓷拿铁，金色晨光穿过窗棂，写实杂志摄影质感，16:9 宽屏构图。',
            model: 'gflow-nano-banana-3',
            inputMode: 'generate',
            sceneMode: 'text-to-image',
            aspectRatio: '16:9',
            resolution: '2K',
            image: null,
            imageOutputs: [],
            selectedImageIndex: 0,
            imageWeight: '',
            styleReferenceWeight: '',
            omniReferenceWeight: '',
            thinkingLevel: '',
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'img-end',
          type: 'image',
          position: { x: 60, y: 420 },
          data: {
            nodeType: 'image',
            title: '尾帧关键画（Nano Banana 3）',
            subtitle: '镜头终点',
            prompt:
              '画面中不要出现任何文字：同一处温馨咖啡馆窗边座位来到蓝调暮色时分，室内温暖吊灯亮起，窗外是深靛蓝夜空，木桌上的拿铁已喝完并映着柔和暖光，写实杂志摄影质感，16:9 宽屏构图。',
            model: 'gflow-nano-banana-3',
            inputMode: 'generate',
            sceneMode: 'auto',
            aspectRatio: '16:9',
            resolution: '2K',
            image: null,
            imageOutputs: [],
            selectedImageIndex: 0,
            imageWeight: '',
            styleReferenceWeight: '',
            omniReferenceWeight: '',
            thinkingLevel: '',
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'video-transition',
          type: 'video',
          position: { x: 520, y: 220 },
          data: {
            nodeType: 'video',
            title: isComfy ? '首尾帧延时转场视频 · MiniMax H3' : '首尾帧延时转场视频',
            subtitle: '清晨 → 暮色（8 秒）',
            prompt:
              '画面中不要出现任何文字：以同一木桌上的拿铁咖啡为主体，呈现从清晨到暮色的电影感平滑延时过渡，光影在桌面缓缓移动，阳光柔和褪为蓝调黄昏，室内暖色吊灯渐次亮起，伴随轻柔的咖啡馆环境音。',
            model: isComfy ? 'comfyui-video' : 'gflow-omni-1.2-flash',
            inputMode: 'generate',
            referenceMode: 'first_last_frames',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '8',
            maxCredits: isComfy ? 0 : 30,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
      ],
      edges: [
        {
          id: 'e-start-end-img',
          source: 'img-start',
          target: 'img-end',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-start-video',
          source: 'img-start',
          target: 'video-transition',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-end-video',
          source: 'img-end',
          target: 'video-transition',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
      ],
    };
    },
  },
  {
    id: 'storyboard-film',
    nameZh: '多镜头分镜成片（生图→双镜头→配音→拼接）',
    nameEn: 'Multi-Shot Film + TTS + Assembly',
    descriptionZh: '完整制片管线：关键帧生图 → 分镜视频 ×2 + Edge TTS 免费旁白 → 本地 FFmpeg 一键无积分成片。',
    descriptionEn: 'Full pipeline: keyframes → 2 video shots + free Edge TTS voiceover → credit-free FFmpeg assembly.',
    badge: '完整成片',
    buildGraph: (videoEngine = 'gflow') => {
      const isComfy = videoEngine === 'comfyui';
      return {
      version: 1,
      viewport: { x: 20, y: 20, zoom: 0.68 },
      nodes: [
        {
          id: 'img-shot1',
          type: 'image',
          position: { x: 40, y: 40 },
          data: {
            nodeType: 'image',
            title: '分镜 1 关键帧',
            subtitle: '开场远景',
            prompt:
              '画面中不要出现任何文字：航拍广角建立镜头，被茂密垂直花园包裹的未来生态城市矗立在晨雾云海之上，温暖日出光线洒在流线型白色建筑群上，电影级超清静帧，16:9 宽屏。',
            model: 'gflow-nano-banana-3',
            inputMode: 'generate',
            sceneMode: 'text-to-image',
            aspectRatio: '16:9',
            resolution: '2K',
            image: null,
            imageOutputs: [],
            selectedImageIndex: 0,
            imageWeight: '',
            styleReferenceWeight: '',
            omniReferenceWeight: '',
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'img-shot2',
          type: 'image',
          position: { x: 40, y: 380 },
          data: {
            nodeType: 'image',
            title: '分镜 2 关键帧',
            subtitle: '人物近景',
            prompt:
              '画面中不要出现任何文字：中景镜头，一名建筑师站在玻璃天桥上俯瞰日出中的绿色垂直生态城市塔楼，神情从容自信，微风轻拂大衣衣角，温暖逆光轮廓光，电影级静帧，16:9 宽屏。',
            model: 'gflow-nano-banana-3',
            inputMode: 'generate',
            sceneMode: 'auto',
            aspectRatio: '16:9',
            resolution: '2K',
            image: null,
            imageOutputs: [],
            selectedImageIndex: 0,
            imageWeight: '',
            styleReferenceWeight: '',
            omniReferenceWeight: '',
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'video-shot1',
          type: 'video',
          position: { x: 440, y: 40 },
          data: {
            nodeType: 'video',
            title: isComfy ? '分镜 1 视频（MiniMax H3 · 6 秒）' : '分镜 1 视频（Omni · 6 秒）',
            subtitle: '开场航拍镜头',
            prompt:
              '画面中不要出现任何文字：无人机缓慢向前航拍，掠过晨雾缭绕的垂直花园生态城市，金色朝阳逐渐照亮玻璃塔楼，伴随轻柔微风环境音。',
            model: isComfy ? 'comfyui-video' : 'gflow-omni-1.2-flash',
            inputMode: 'generate',
            referenceMode: 'first_frame',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '6',
            maxCredits: isComfy ? 0 : 25,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'video-shot2',
          type: 'video',
          position: { x: 440, y: 380 },
          data: {
            nodeType: 'video',
            title: isComfy ? '分镜 2 视频（MiniMax H3 · 6 秒）' : '分镜 2 视频（Veo Lite · 6 秒）',
            subtitle: '人物特写推进',
            prompt:
              '画面中不要出现任何文字：镜头轻柔前推至玻璃天桥上远眺的建筑师，微风拂动发丝与外套，日出光线在画面边缘形成柔和眩光，伴随轻柔微风声。',
            model: isComfy ? 'comfyui-video' : 'gflow-veo-3.1-lite',
            inputMode: 'generate',
            referenceMode: 'first_frame',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '6',
            maxCredits: isComfy ? 0 : 15,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'audio-vo',
          type: 'audio',
          position: { x: 440, y: 700 },
          data: {
            nodeType: 'audio',
            title: '旁白配音（Edge TTS 免费）',
            subtitle: '中文旁白自动混音闪避',
            prompt:
              '清晨的阳光穿过云层，这座会呼吸的未来之城正在缓缓苏醒。每一束光，都在描绘人与自然共生的新篇章。',
            model: 'gflow-edge-tts',
            inputMode: 'generate',
            soundLoop: false,
            soundTempo: '',
            soundKey: 'Any',
            voice: 'zh-CN-XiaoxiaoNeural',
            speechRate: '+0%',
            speechPitch: '+0Hz',
            audio: null,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'video-final',
          type: 'video',
          position: { x: 880, y: 300 },
          data: {
            nodeType: 'video',
            title: '最终成片拼接（免积分）',
            subtitle: 'FFmpeg 多轨合成',
            prompt: '将上游分镜视频按顺序拼接，并自动压低环境音叠加上游旁白配音。',
            model: 'gflow-video-assemble',
            inputMode: 'generate',
            referenceMode: 'video_assemble',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '8',
            maxCredits: 0,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
      ],
      edges: [
        {
          id: 'e-i1-v1',
          source: 'img-shot1',
          target: 'video-shot1',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-i1-i2',
          source: 'img-shot1',
          target: 'img-shot2',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-i2-v2',
          source: 'img-shot2',
          target: 'video-shot2',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-v1-final',
          source: 'video-shot1',
          target: 'video-final',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-v2-final',
          source: 'video-shot2',
          target: 'video-final',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-vo-final',
          source: 'audio-vo',
          target: 'video-final',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
      ],
    };
    },
  },
  {
    id: 'video-extend-edit',
    nameZh: '视频续写与风格重绘',
    nameEn: 'Video Extend & Style Edit',
    descriptionZh: '上传或生成源视频后，一条分支做连续续写，另一条分支用 Omni 1.2 做风格重绘。',
    descriptionEn: 'Branch a source clip into continuous Video Extend and Omni 1.2 Video Edit.',
    badge: '续写 / 重绘',
    buildGraph: (videoEngine = 'gflow') => {
      const isComfy = videoEngine === 'comfyui';
      return {
      version: 1,
      viewport: { x: 60, y: 60, zoom: 0.8 },
      nodes: [
        {
          id: 'video-source',
          type: 'video',
          position: { x: 60, y: 200 },
          data: {
            nodeType: 'video',
            title: isComfy ? '源视频镜头 · MiniMax H3' : '源视频镜头',
            subtitle: '可上传本地视频或直接生成',
            prompt:
              '画面中不要出现任何文字：一艘孤帆在日出时分平静如镜的高山湖面上缓缓滑行，背景是云雾缭绕的雪山峰峦，湖面呈现清晰的电影感倒影。',
            model: isComfy ? 'comfyui-video' : 'gflow-omni-1.2-flash',
            inputMode: 'generate',
            referenceMode: 'auto',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '5',
            maxCredits: isComfy ? 0 : 20,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'video-extend',
          type: 'video',
          position: { x: 500, y: 40 },
          data: {
            nodeType: 'video',
            title: '续写镜头（无缝延长）',
            subtitle: '无缝延长 5 秒',
            prompt:
              '画面自然衔接延续，清晨微风轻拂鼓起船帆，在金色倒影的湖面上漾起细腻涟漪，几只飞鸟从远方雪山前掠过。',
            model: 'gflow-omni-1.2-flash',
            inputMode: 'generate',
            referenceMode: 'video_extend',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '5',
            maxCredits: 25,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'video-edit',
          type: 'video',
          position: { x: 500, y: 380 },
          data: {
            nodeType: 'video',
            title: '风格重绘（Omni 1.2 重绘）',
            subtitle: '水彩/动画风格转换',
            prompt:
              '将整个画面转换为手绘水彩动画电影风格，完整保留帆船的运动轨迹与远方雪山构图。',
            model: 'gflow-omni-1.2',
            inputMode: 'generate',
            referenceMode: 'video_edit',
            aspectRatio: '16:9',
            resolution: '720p',
            duration: '6',
            maxCredits: 30,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
      ],
      edges: [
        {
          id: 'e-src-ext',
          source: 'video-source',
          target: 'video-extend',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-src-edit',
          source: 'video-source',
          target: 'video-edit',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
      ],
    };
    },
  },
  {
    id: 'viral-clone',
    nameZh: '复制爆款（链接/上传 → 拆解复刻）',
    nameEn: 'Clone Viral Video (URL / Upload → Breakdown → Workflow)',
    descriptionZh:
      '粘贴爆款视频链接或上传本地视频，AI 抽帧拆解钩子、节奏与分镜结构，一键生成可替换主题的复刻工作流。',
    descriptionEn:
      'Paste a viral video URL or upload a local clip; AI analyzes hook, pacing, and shots, then builds a runnable clone workflow.',
    badge: '复制爆款',
    buildGraph: (videoEngine = 'gflow') => {
      const isComfy = videoEngine === 'comfyui';
      return {
      version: 1,
      viewport: { x: 60, y: 60, zoom: 0.85 },
      nodes: [
        {
          id: 'ref-viral-video',
          type: 'video',
          position: { x: 60, y: 140 },
          data: {
            nodeType: 'video',
            title: '参考爆款视频（链接或上传）',
            subtitle: '粘贴视频 URL 或上传本地文件',
            prompt: '',
            model: isComfy ? 'comfyui-video' : 'gflow-omni-1.2-flash',
            inputMode: 'upload',
            referenceMode: 'auto',
            aspectRatio: '9:16',
            resolution: '720p',
            duration: '8',
            maxCredits: isComfy ? 0 : 30,
            video: null,
            videoHistory: [],
            selectedVideoIndex: 0,
            sourceUrl: null,
            sourceTitle: null,
            sourceSubtitle: null,
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'note-viral-strategy',
          type: 'note',
          position: { x: 420, y: 120 },
          data: {
            nodeType: 'note',
            title: '爆款拆解与复刻策略',
            subtitle: 'Hook 公式 · 节奏曲线 · 导演规格',
            prompt: '',
            model: '',
            noteHtml:
              '<p><strong>使用步骤</strong></p><p>1. 点击左侧「参考爆款视频」，在右侧粘贴视频 URL 拉取或直接上传本地视频。</p><p>2. 可选填写要替换的主题 / 主角 / 卖点，点击「AI 拆解视频并生成复制爆款工作流（0 积分）」。</p><p>3. 拆解完成后，本节点会自动回填爆款 Hook 公式、节奏与全局规格，并在右侧铺开整套可运行工作流。</p>',
            directorSpec: {
              aspectRatio: '9:16',
              imageResolution: '1K',
              videoResolution: '360p',
            },
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
        {
          id: 'text-viral-breakdown',
          type: 'text',
          position: { x: 780, y: 120 },
          data: {
            nodeType: 'text',
            title: '爆款分镜拆解报告',
            subtitle: '原片镜头 ↔ 复刻脚本对照',
            prompt: '',
            model: '',
            plainText:
              '等待拆解参考视频……导入参考爆款视频并点击右侧「AI 拆解视频并生成复制爆款工作流」后，这里会自动生成逐镜拆解对照表，并在右侧铺开角色、关键帧、视频、旁白与电影级成片节点。',
            status: 'idle',
            errorMessage: null,
            lastRunId: null,
            lastCompletedAt: null,
            lastScene: null,
            costCredits: null,
          },
        },
      ],
      edges: [
        {
          id: 'e-viral-ref-strategy',
          source: 'ref-viral-video',
          target: 'note-viral-strategy',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
        {
          id: 'e-viral-strategy-report',
          source: 'note-viral-strategy',
          target: 'text-viral-breakdown',
          sourceHandle: 'right',
          targetHandle: 'left',
          type: 'default',
        },
      ],
    };
    },
  },
];

function getCanvasTemplateSummary(
  tpl: CanvasWorkflowTemplate,
  videoEngine: 'gflow' | 'comfyui' = 'gflow',
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli',
  localImageProvider: 'flow' | 'codex' | 'agy' = 'flow'
) {
  if (runtimeMode === 'local-cli') {
    const isFlowImg = localImageProvider === 'flow';
    const imgLabel = isFlowImg
      ? 'Flow MCP'
      : localImageProvider === 'agy'
        ? 'Antigravity CLI'
        : 'Codex CLI';
    const badge = isFlowImg ? 'CLI+Flow+H3' : '纯本地';
    if (tpl.id === 't2v-quick') {
      return {
        id: tpl.id,
        nameZh: '快速文生视频（MiniMax H3）',
        nameEn: 'Quick Text-to-Video (MiniMax H3)',
        descriptionZh: isFlowImg
          ? '创意笔记 → 本地隧道 ComfyUI MiniMax H3 直接出片，产物自动归档到 output/ 专属目录。'
          : '纯本地工作流：创意笔记 → 本地隧道 ComfyUI MiniMax H3 直接出片（零 Flow 依赖）。',
        descriptionEn: 'Local workflow: creative brief → ComfyUI MiniMax H3 clip.',
        badge,
      };
    }
    if (tpl.id === 'i2v-first-last') {
      return {
        id: tpl.id,
        nameZh: `首尾帧转场短片（${imgLabel} 生图→MiniMax H3）`,
        nameEn: 'First/Last Frame Transition (CLI + MiniMax H3)',
        descriptionZh: `${imgLabel} 稳定产出首尾帧 → ComfyUI MiniMax H3 自动首尾帧平滑过渡。`,
        descriptionEn: `${imgLabel} stills → ComfyUI MiniMax H3 FL2V transition.`,
        badge,
      };
    }
    if (tpl.id === 'storyboard-film') {
      return {
        id: tpl.id,
        nameZh: `多镜头分镜成片（${imgLabel} + MiniMax H3）`,
        nameEn: 'Multi-shot Storyboard (CLI + MiniMax H3)',
        descriptionZh: isFlowImg
          ? 'AI 导演 + Flow MCP 稳定生图 → MiniMax H3 视频 + 本地 Edge TTS 配音 → 本地 FFmpeg 合成，产物自动存入 output/ 专属目录。'
          : `零 Flow 全本地管线：${imgLabel} 生图 → MiniMax H3 视频 + 本地 Edge TTS 配音 → 本地 FFmpeg 合成，产物自动存入 output/ 专属目录。`,
        descriptionEn: `${imgLabel} images → MiniMax H3 videos + local Edge TTS → FFmpeg final output.`,
        badge,
      };
    }
  }
  if (videoEngine === 'comfyui') {
    if (tpl.id === 't2v-quick') {
      return {
        id: tpl.id,
        nameZh: '快速文生视频（MiniMax H3）',
        nameEn: 'Quick Text-to-Video (MiniMax H3)',
        descriptionZh: '最简工作流：剧本创意笔记 → 本地隧道 ComfyUI MiniMax H3 一键出片（0 Flow 积分）。',
        descriptionEn: 'Minimal flow: creative brief note → local tunnel ComfyUI MiniMax H3 clip (0 Flow credits).',
        badge: tpl.badge,
      };
    }
    if (tpl.id === 'i2v-first-last') {
      return {
        id: tpl.id,
        nameZh: tpl.nameZh,
        nameEn: tpl.nameEn,
        descriptionZh: '先用免费额度 Nano Banana 3 生成并审定首帧与尾帧，再交由 ComfyUI MiniMax H3 首尾帧平滑过渡（0 Flow 积分）。',
        descriptionEn: 'Generate start & end stills with Nano Banana 3, then animate between them with ComfyUI MiniMax H3.',
        badge: tpl.badge,
      };
    }
    if (tpl.id === 'storyboard-film') {
      return {
        id: tpl.id,
        nameZh: tpl.nameZh,
        nameEn: tpl.nameEn,
        descriptionZh: '完整制片管线：关键帧生图 → MiniMax H3 分镜视频 ×2 + Edge TTS 免费旁白 → 本地 FFmpeg 一键无积分成片。',
        descriptionEn: 'Full pipeline: keyframes → 2 MiniMax H3 video shots + free Edge TTS voiceover → credit-free FFmpeg assembly.',
        badge: tpl.badge,
      };
    }
  }
  return {
    id: tpl.id,
    nameZh: tpl.nameZh,
    nameEn: tpl.nameEn,
    descriptionZh: tpl.descriptionZh,
    descriptionEn: tpl.descriptionEn,
    badge: tpl.badge,
  };
}

function applyLocalCliOverridesToGraph(
  graph: SerializedCanvasGraph,
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli',
  localImageProvider: 'flow' | 'codex' | 'agy' = 'flow'
): SerializedCanvasGraph {
  if (runtimeMode !== 'local-cli') return graph;
  const imgModel = getDefaultImageModelForMode('local-cli', localImageProvider);
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      if (n.type === 'image') {
        const d = (n.data || {}) as Record<string, unknown>;
        if (d.inputMode === 'upload') return n;
        return {
          ...n,
          data: {
            ...d,
            title: syncImageTextForMode(
              String(d.title || ''),
              'local-cli',
              localImageProvider
            ),
            model: imgModel,
            costCredits: 0,
          },
        };
      }
      if (n.type === 'audio') {
        const d = (n.data || {}) as Record<string, unknown>;
        if (d.inputMode === 'upload') return n;
        return {
          ...n,
          data: {
            ...d,
            model: 'local-edge-tts',
            costCredits: 0,
          },
        };
      }
      if (n.type === 'video') {
        const d = (n.data || {}) as Record<string, unknown>;
        if (
          d.inputMode === 'upload' ||
          d.model === 'gflow-video-assemble' ||
          d.referenceMode === 'video_assemble'
        ) {
          return n;
        }
        return {
          ...n,
          data: {
            ...d,
            model: 'comfyui-video',
            maxCredits: 0,
          },
        };
      }
      return n;
    }),
  };
}

export function listCanvasTemplateSummaries(
  videoEngine: 'gflow' | 'comfyui' = 'gflow',
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli',
  localImageProvider: 'flow' | 'codex' | 'agy' = 'flow'
) {
  return CANVAS_WORKFLOW_TEMPLATES.map((tpl) =>
    getCanvasTemplateSummary(tpl, videoEngine, runtimeMode, localImageProvider)
  );
}

export function getCanvasTemplateSummaryById(
  id: string,
  videoEngine: 'gflow' | 'comfyui' = 'gflow',
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli',
  localImageProvider: 'flow' | 'codex' | 'agy' = 'flow'
) {
  const tpl = getCanvasTemplateById(id);
  return tpl
    ? getCanvasTemplateSummary(tpl, videoEngine, runtimeMode, localImageProvider)
    : null;
}

export function buildCanvasTemplateGraph(
  id: string,
  videoEngine: 'gflow' | 'comfyui' = 'gflow',
  runtimeMode?: 'flow' | 'hybrid-comfyui' | 'local-cli',
  localImageProvider: 'flow' | 'codex' | 'agy' = 'flow'
): SerializedCanvasGraph | null {
  const tpl = getCanvasTemplateById(id);
  if (!tpl) return null;
  const raw = tpl.buildGraph(
    runtimeMode === 'local-cli' ? 'comfyui' : videoEngine,
    runtimeMode,
    localImageProvider
  );
  return applyLocalCliOverridesToGraph(raw, runtimeMode, localImageProvider);
}

export function getCanvasTemplateById(id: string) {
  return CANVAS_WORKFLOW_TEMPLATES.find((tpl) => tpl.id === id) || null;
}
