export type WorkflowNodeType = 'note' | 'text' | 'image' | 'video';

export type WorkflowNodeStatus = 'idle' | 'running' | 'success' | 'error';

export type ProviderKind =
  | 'agy'
  | 'codex'
  | 'gflow'
  | 'openrouter'
  | 'replicate'
  | 'cyberbara';
export type AiTextProviderMode =
  | 'auto'
  | 'agy'
  | 'codex'
  | 'openrouter'
  | 'cyberbara';
export type RuntimeMode = 'flow' | 'hybrid-comfyui' | 'local-cli';
export type LocalCliProvider = 'codex' | 'agy';
export type LocalImageProvider = 'flow' | 'codex' | 'agy';
export type StorageProviderKind =
  | 'local'
  | 'disabled'
  | 's3-compatible'
  | 'cyberbara';
export type GflowTransportMode = 'auto' | 'flow-mcp' | 'mcp' | 'cli';
export type GflowBrowserVisibility = 'auto' | 'headless' | 'headed';
export type VideoEngineMode = 'gflow' | 'comfyui';
export type ComfyuiQualityMode = 'turbo' | 'high';

export interface WorkflowNodeData extends Record<string, unknown> {
  title: string;
  kind: WorkflowNodeType;
  provider: ProviderKind;
  model: string;
  prompt: string;
  note: string;
  inputJson: string;
  status: WorkflowNodeStatus;
  error: string | null;
  outputText: string;
  outputMediaUrl: string;
  predictionId: string | null;
  updatedAt: string | null;
}

export interface ProviderSettings {
  // High-level Studio runtime mode
  runtimeMode: RuntimeMode;
  localCliProvider: LocalCliProvider;
  localImageProvider: LocalImageProvider;
  outputDirRoot: string;

  // Google Flow (gflow CLI & MCP) settings
  gflowTransport: GflowTransportMode;
  flowMcpUrl: string;
  flowMcpPauseMinSec: number;
  flowMcpPauseMaxSec: number;
  flowMcpBatchImages: boolean;
  gflowMcpUrl: string;
  gflowDaemonToken: string;
  gflowCliPath: string;
  gflowProfile: string;
  gflowDefaultProjectId: string;
  gflowMaxCredits: number;
  gflowBrowserVisibility: GflowBrowserVisibility;

  // Hybrid Video Engine: Google Flow or local/SSH-tunneled ComfyUI (e.g. MiniMax H3)
  videoEngine: VideoEngineMode;
  comfyuiBaseUrl: string;
  comfyuiQualityMode: ComfyuiQualityMode;
  comfyuiAuthToken: string;
  comfyuiPromptNodeId: string;
  comfyuiImageNodeId: string;
  comfyuiEndImageNodeId: string;
  comfyuiNegativePrompt: string;

  // Antigravity CLI (official `agy`) settings for AI text/reasoning tasks
  aiTextProvider: AiTextProviderMode;
  agyCliPath: string;
  agyDefaultModel: string;
  agyTimeoutSec: number;

  // OpenAI Codex CLI (`codex exec`) settings for local AI & native image_gen
  codexCliPath: string;
  codexDefaultModel: string;
  codexTimeoutSec: number;

  // Optional external BYOK providers
  openrouterApiKey: string;
  openrouterBaseUrl: string;
  replicateApiToken: string;
  cyberbaraApiKey: string;
  cyberbaraBaseUrl: string;

  // Storage settings (defaults to local disk data/media)
  storageProvider: StorageProviderKind;
  storageS3Endpoint: string;
  storageS3Region: string;
  storageS3AccessKeyId: string;
  storageS3SecretAccessKey: string;
  storageS3Bucket: string;
  storageS3PublicDomain: string;
  storageS3PathPrefix: string;
}

export interface StoredCanvasState {
  version: 2;
  nodes: Array<{
    id: string;
    position: { x: number; y: number };
    data: WorkflowNodeData;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
  }>;
  viewport: { x: number; y: number; zoom: number };
  settings: ProviderSettings;
  name?: string;
  updatedAt?: string;
}

export interface StoredCanvasRecord {
  id: string;
  name: string;
  updatedAt: string;
  state: StoredCanvasState;
}

export interface StoredCanvasWorkspace {
  version: 1;
  activeCanvasId: string;
  canvases: StoredCanvasRecord[];
}
