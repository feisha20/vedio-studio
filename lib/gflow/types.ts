import type { GflowBrowserVisibility, GflowTransportMode } from '@/lib/types';
import type {
  CanvasAssembleMixPreset,
  CanvasAssembleMotionPreset,
  CanvasAssembleSubtitleStyle,
  CanvasAssembleTransition,
  CanvasAssembleVoiceoverSync,
} from '@/shared/lib/canvas/types';

export interface GflowConfig {
  transport: GflowTransportMode;
  flowMcpUrl?: string;
  flowMcpPauseMinSec?: number;
  flowMcpPauseMaxSec?: number;
  flowMcpBatchImages?: boolean;
  mcpUrl: string;
  daemonToken: string;
  cliPath: string;
  profile: string;
  defaultProjectId: string;
  maxCredits: number;
  browserVisibility: GflowBrowserVisibility;
}

export interface GflowAuthStatus {
  authenticated: boolean;
  profile: string | null;
  email: string | null;
  credits: number | null;
  error?: string | null;
}

export interface GflowProjectSummary {
  projectId: string;
  title: string;
  profile: string | null;
  imageCount: number;
  videoCount: number;
  createdAt: string | null;
  url: string | null;
}

export interface GflowCharacter {
  entityId: string;
  displayName: string;
  voice: string | null;
  personality: string | null;
  thumbnailMediaId: string | null;
  thumbnailUrl?: string | null;
  thumbnailLocalPath?: string | null;
  workflowIds: string[];
}

export interface GflowVoicePreset {
  name: string;
  description: string;
  sampleUrl: string | null;
}

export interface GflowStatusSnapshot {
  ok: boolean;
  configuredTransport: GflowTransportMode;
  activeTransport: 'flow-mcp' | 'mcp' | 'cli' | 'none';
  mcpUrl: string;
  mcpReachable: boolean;
  flowMcpReachable?: boolean;
  flowMcpUrl?: string | null;
  flowMcpInProject?: boolean;
  flowMcpProjectUrl?: string | null;
  cliAvailable: boolean;
  cliVersion: string | null;
  auth: GflowAuthStatus;
  error?: string | null;
}

export interface GflowMediaOutput {
  files: string[];
  mediaIds: string[];
  projectId: string | null;
  workflowId: string | null;
  quotedCredits: number | null;
  warnings: unknown[];
}

export interface GflowTaskPollResult {
  taskId: string;
  transport: 'flow-mcp' | 'mcp' | 'cli';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  output?: GflowMediaOutput;
  error?: string | null;
  statusMessage?: string | null;
  logs?: string[];
}

export type GflowImageModel = 'nano3' | 'nano2' | 'nano2-lite';
export type GflowVideoModel =
  | 'omni-1.2-flash'
  | 'omni-1.2'
  | 'veo-lite'
  | 'veo-lite-lp';

export interface GflowImageRequest {
  prompt: string;
  model: GflowImageModel;
  aspect: string;
  resolution?: '1k' | '2k' | null;
  thinkingLevel?: 'low' | 'medium' | 'high' | null;
  referenceImages?: string[];
  referenceEntities?: string[];
  referenceEntityNames?: string[];
  projectId?: string | null;
  projectName?: string | null;
  outFileRelative: string;
  outFileAbs: string;
}

export type GflowVideoMode =
  | 't2v'
  | 'i2v'
  | 'r2v'
  | 'edit'
  | 'extend'
  | 'assemble';

export interface GflowVideoRequest {
  mode: GflowVideoMode;
  prompt: string;
  model: GflowVideoModel;
  aspect: '16:9' | '9:16';
  duration?: number | null;
  resolution?: '360p' | '720p' | '1080p' | null;
  initialFrame?: string | null;
  endFrame?: string | null;
  referenceImages?: string[];
  referenceEntities?: string[];
  referenceEntityNames?: string[];
  sourceVideo?: string | null;
  clips?: string[];
  music?: string | null;
  voiceover?: string | null;
  duck?: boolean;
  mixPreset?: CanvasAssembleMixPreset;
  transition?: CanvasAssembleTransition;
  transitionDuration?: number;
  motionPreset?: CanvasAssembleMotionPreset;
  voiceoverSync?: CanvasAssembleVoiceoverSync;
  voiceoverText?: string | null;
  voiceoverVoice?: string | null;
  voiceoverRate?: string | null;
  voiceoverPitch?: string | null;
  subtitleStyle?: CanvasAssembleSubtitleStyle;
  clipVolume?: number;
  musicVolume?: number;
  normalizeLoudness?: boolean;
  removeWatermark?: boolean;
  trimHeadSec?: number;
  trimTailSec?: number;
  endHoldSec?: number;
  maxCredits?: number | null;
  projectId?: string | null;
  projectName?: string | null;
  outFileRelative: string;
  outFileAbs: string;
}

export interface GflowAudioRequest {
  text: string;
  provider: 'edge' | 'gemini';
  voice?: string | null;
  rate?: string | null;
  pitch?: string | null;
  outFileRelative: string;
  outFileAbs: string;
}

export type GflowJobPayload =
  | { kind: 'image'; req: GflowImageRequest }
  | { kind: 'video'; req: GflowVideoRequest }
  | { kind: 'audio'; req: GflowAudioRequest };

export interface GflowStartResult {
  taskId: string;
  transport: 'flow-mcp' | 'mcp' | 'cli';
  status: 'pending' | 'running' | 'completed' | 'failed';
  output?: GflowMediaOutput;
  error?: string | null;
}

export function extractGflowErrorMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') {
    return typeof payload === 'string' && payload.trim() ? payload : fallback;
  }

  const record = payload as Record<string, unknown>;
  const errObj =
    record.error && typeof record.error === 'object'
      ? (record.error as Record<string, unknown>)
      : null;

  if (errObj) {
    const title = typeof errObj.title === 'string' ? errObj.title.trim() : '';
    const detail =
      typeof errObj.detail === 'string'
        ? errObj.detail.trim()
        : typeof errObj.message === 'string'
          ? errObj.message.trim()
          : '';
    const hint =
      typeof errObj.remediation_hint === 'string'
        ? errObj.remediation_hint.trim()
        : typeof errObj.remediation === 'string'
          ? errObj.remediation.trim()
          : '';

    const parts = [
      title && detail && !detail.includes(title) ? `${title}: ${detail}` : detail || title,
      hint ? `建议: ${hint}` : '',
    ].filter(Boolean);

    if (parts.length > 0) {
      return parts.join(' — ');
    }
  }

  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }
  if (typeof record.detail === 'string' && record.detail.trim()) {
    return record.detail.trim();
  }

  return fallback;
}
