'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AudioLines,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  Map as MapIcon,
  Maximize2,
  Minus,
  Plus,
  Sparkles,
  StickyNote,
  UserRound,
  Video,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import { StudioAiPanel } from '@/components/studio/studio-ai-panel';
import { StudioComfyHud } from '@/components/studio/studio-comfy-hud';
import { readProviderSettingsFromLocalStorage } from '@/components/provider-settings-dialog';
import type {
  ComfyHardwareSnapshot,
  ComfyNodeProgress,
} from '@/lib/comfyui/monitor';
import { StudioInspector } from '@/components/studio/studio-inspector';
import {
  StudioQueuePanel,
  type QueueRunStatus,
  type StudioQueueItem,
} from '@/components/studio/studio-queue-panel';
import {
  autoLayoutCanvasGraph,
  computeUpstreamInputBadges,
  NODE_TYPE_META,
  toSerializableGraph,
} from '@/components/studio/studio-helpers';
import {
  applyCanvasAgentActions,
  type CanvasAgentAction,
  type CanvasAgentActionSummary,
} from '@/shared/lib/canvas/agent-actions';
import { buildCharacterTurnaroundPrompt } from '@/shared/lib/canvas/execution';
import {
  getDefaultImageModelForMode,
  normalizeCanvasVideoSettingsForModel,
  syncImageTextForMode,
  syncVideoTextForEngine,
} from '@/shared/lib/canvas/model-options';
import {
  buildErrorAwarePromptRepairInstruction,
  parsePromptRepairResponse,
} from '@/shared/lib/canvas/prompt-repair';
import {
  buildStoryboardCanvasSubgraph,
  type StoryboardPlan,
} from '@/shared/lib/canvas/storyboard';
import type { ViralBreakdownAnalysis } from '@/lib/video/viral-analyzer';
import {
  computePipelineExecutionPlan,
  countDownstreamRunnableNodes,
  selectNextPipelineDispatch,
  type PipelineRunMode,
} from '@/shared/lib/canvas/pipeline';
import {
  StudioNodeCard,
  type StudioNodeRuntimeData,
} from '@/components/studio/studio-node-card';
import { StudioTopbar } from '@/components/studio/studio-topbar';
import { useRouter } from '@/i18n/navigation';
import type { AgyModelInfo } from '@/lib/agy/types';
import type { CodexModelInfo } from '@/lib/codex/types';
import { exportCanvasToJson, importCanvasFromJsonFile } from '@/lib/canvas-json';
import type { GflowCharacter } from '@/lib/gflow/types';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog';
import {
  applyCanvasNodePatchToData,
  createDefaultCanvasNodeData,
  normalizeCanvasNodeData,
  type CanvasDirectorSpec,
  type CanvasDocumentRecord,
  type CanvasNodeData,
  type CanvasNodePatch,
  type CanvasNodeType,
  type SerializedCanvasEdge,
  type SerializedCanvasGraph,
  type SerializedCanvasNode,
} from '@/shared/lib/canvas/types';

function StudioEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
}: EdgeProps) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  const onDelete = (data as { onDeleteEdge?: (edgeId: string) => void } | undefined)
    ?.onDeleteEdge;

  return (
    <>
      <BaseEdge id={id} path={edgePath} />
      {selected && onDelete ? (
        <EdgeLabelRenderer>
          <button
            type="button"
            aria-label="删除连线"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(id);
            }}
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            }}
            className="nodrag nopan pointer-events-auto absolute inline-flex size-5 items-center justify-center rounded-full border border-red-200 bg-white text-red-600 shadow-xs transition hover:bg-red-50"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

const NODE_TYPES = {
  note: StudioNodeCard,
  text: StudioNodeCard,
  character: StudioNodeCard,
  image: StudioNodeCard,
  video: StudioNodeCard,
  audio: StudioNodeCard,
};

const EDGE_TYPES = {
  default: StudioEdge,
};

const RAIL_NODE_TYPES: CanvasNodeType[] = [
  'note',
  'text',
  'character',
  'image',
  'video',
  'audio',
];

function RailIcon({ type }: { type: CanvasNodeType }) {
  switch (type) {
    case 'note':
      return <StickyNote className="size-4" aria-hidden="true" />;
    case 'text':
      return <FileText className="size-4" aria-hidden="true" />;
    case 'character':
      return <UserRound className="size-4" aria-hidden="true" />;
    case 'image':
      return <ImageIcon className="size-4" aria-hidden="true" />;
    case 'video':
      return <Video className="size-4" aria-hidden="true" />;
    case 'audio':
      return <AudioLines className="size-4" aria-hidden="true" />;
  }
}

type HistorySnapshot = {
  nodes: SerializedCanvasNode[];
  edges: SerializedCanvasEdge[];
};

function StudioWorkspaceInner({
  initialCanvas,
}: {
  initialCanvas: CanvasDocumentRecord;
}) {
  const router = useRouter();
  const { fitView, zoomIn, zoomOut, getZoom, getViewport, screenToFlowPosition } =
    useReactFlow();

  const [canvasTitle, setCanvasTitle] = useState(initialCanvas.title);
  const [flowProjectId, setFlowProjectId] = useState<string | null>(
    initialCanvas.flowProjectId || null
  );
  const [flowProjectTitle, setFlowProjectTitle] = useState<string | null>(
    initialCanvas.flowProjectTitle || null
  );
  const [characters, setCharacters] = useState<GflowCharacter[]>([]);
  const [charRefreshReq, setCharRefreshReq] = useState<{
    seq: number;
    syncThumbnails?: boolean;
  }>({ seq: 0 });
  const [aiPanelOpen, setAiPanelOpen] = useState(true);
  const [aiQueuedPrompt, setAiQueuedPrompt] = useState<{
    id: number;
    text: string;
    autoSend?: boolean;
  } | null>(null);
  const [highlightedNodeIds, setHighlightedNodeIds] = useState<
    Record<string, boolean>
  >({});
  const [queueOpen, setQueueOpen] = useState(false);
  const [queueStatus, setQueueStatus] = useState<QueueRunStatus>('idle');
  const [queueItems, setQueueItems] = useState<StudioQueueItem[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [agyModels, setAgyModels] = useState<AgyModelInfo[]>([]);
  const [agyAvailable, setAgyAvailable] = useState(false);
  const [agyDefaultModel, setAgyDefaultModel] = useState(
    'gemini-4-hydrogen-medium'
  );
  const [agyLoading, setAgyLoading] = useState(false);
  const [codexModels, setCodexModels] = useState<CodexModelInfo[]>([]);
  const [codexDefaultModel, setCodexDefaultModel] = useState('gpt-6.2-sol');
  const [videoEngine, setVideoEngine] = useState<'gflow' | 'comfyui'>('gflow');
  const videoEngineRef = useRef<'gflow' | 'comfyui'>('gflow');
  const [runtimeMode, setRuntimeMode] = useState<'flow' | 'hybrid-comfyui' | 'local-cli'>('flow');
  const [localCliProvider, setLocalCliProvider] = useState<'codex' | 'agy'>('codex');
  const [localImageProvider, setLocalImageProvider] = useState<'flow' | 'codex' | 'agy'>('flow');
  const [comfyuiQualityMode, setComfyuiQualityMode] = useState<'turbo' | 'high'>('turbo');
  const [outputFolder, setOutputFolder] = useState<string | null>(
    initialCanvas.outputFolder || null
  );
  const [comfyMonitorReconnectKey, setComfyMonitorReconnectKey] = useState(0);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [showMinimap, setShowMinimap] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(
    Math.round((initialCanvas.graph.viewport?.zoom || 1) * 100)
  );
  const [saveState, setSaveState] = useState<
    'saved' | 'saving' | 'dirty' | 'error'
  >('saved');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    initialCanvas.graph.nodes[0]?.id || null
  );
  const [executingNodeIds, setExecutingNodeIds] = useState<Record<string, boolean>>({});
  const [comfyNodeProgress, setComfyNodeProgress] = useState<
    Record<string, ComfyNodeProgress>
  >({});
  const comfyNodeProgressSigRef = useRef<string>('{}');
  const [repairingNodeId, setRepairingNodeId] = useState<string | null>(null);

  const handleComfySnapshot = useCallback((snap: ComfyHardwareSnapshot | null) => {
    const next = snap?.nodeProgress ?? {};
    const sig = JSON.stringify(next);
    if (sig !== comfyNodeProgressSigRef.current) {
      comfyNodeProgressSigRef.current = sig;
      setComfyNodeProgress(next);
    }
  }, []);
  const [lightboxMedia, setLightboxMedia] = useState<{
    url: string;
    kind: 'image' | 'video';
    title: string;
  } | null>(null);

  const [rawNodes, setRawNodes] = useState<SerializedCanvasNode[]>(
    initialCanvas.graph.nodes
  );
  const [rawEdges, setRawEdges] = useState<SerializedCanvasEdge[]>(
    initialCanvas.graph.edges
  );

  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node>([]);
  const [rfEdges, setRfEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const revisionRef = useRef<number>(initialCanvas.revision);
  const rawNodesRef = useRef<SerializedCanvasNode[]>(rawNodes);
  const rawEdgesRef = useRef<SerializedCanvasEdge[]>(rawEdges);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const pollTimersRef = useRef<Record<string, ReturnType<typeof setInterval>>>({});
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const queueItemsRef = useRef<StudioQueueItem[]>([]);
  const queueCancelRef = useRef(false);
  const queuePauseRef = useRef(false);
  const queueActiveRunsRef = useRef<Map<string, string>>(new Map());
  const queueActiveBatchIdRef = useRef<string | null>(null);

  useEffect(() => {
    queueItemsRef.current = queueItems;
  }, [queueItems]);

  const [historyPast, setHistoryPast] = useState<HistorySnapshot[]>([]);
  const [historyFuture, setHistoryFuture] = useState<HistorySnapshot[]>([]);

  useEffect(() => {
    rawNodesRef.current = rawNodes;
  }, [rawNodes]);

  useEffect(() => {
    rawEdgesRef.current = rawEdges;
  }, [rawEdges]);

  const fetchAgyModels = useCallback(async (forceRefresh = false) => {
    try {
      setAgyLoading(true);
      const res = await fetch(
        `/api/agy/models${forceRefresh ? '?refresh=1' : ''}`,
        { cache: 'no-store' }
      );
      const json = await res.json();
      if (json.code === 0 && json.data) {
        setAgyAvailable(Boolean(json.data.available));
        setAgyModels(
          Array.isArray(json.data.models)
            ? (json.data.models as AgyModelInfo[])
            : []
        );
        if (typeof json.data.defaultModel === 'string' && json.data.defaultModel) {
          setAgyDefaultModel(json.data.defaultModel);
        }
        if (forceRefresh) {
          if (json.data.available && Array.isArray(json.data.models)) {
            toast.success(`已刷新 ${json.data.models.length} 个 Antigravity 模型`);
          } else {
            toast.info(json.data.error || '未检测到本机 Antigravity CLI');
          }
        }
      }
    } catch {
      if (forceRefresh) {
        toast.error('刷新 Antigravity 模型失败');
      }
    } finally {
      setAgyLoading(false);
    }
  }, []);

  useEffect(() => {
    videoEngineRef.current = videoEngine;
  }, [videoEngine]);

  const fetchCodexModels = useCallback(async () => {
    try {
      const res = await fetch('/api/codex/models', { cache: 'no-store' });
      const json = await res.json();
      if (json.code === 0 && Array.isArray(json.data?.models)) {
        setCodexModels(json.data.models as CodexModelInfo[]);
        if (typeof json.data.defaultModel === 'string' && json.data.defaultModel) {
          setCodexDefaultModel(json.data.defaultModel);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchVideoEngine = useCallback(async () => {
    try {
      const res = await fetch('/api/provider-settings', { cache: 'no-store' });
      const json = await res.json();
      const s = json?.settings;
      if (json?.ok && s) {
        const nextMode: 'flow' | 'hybrid-comfyui' | 'local-cli' =
          s.runtimeMode === 'local-cli' || s.runtimeMode === 'hybrid-comfyui' || s.runtimeMode === 'flow'
            ? s.runtimeMode
            : s.videoEngine === 'comfyui'
              ? 'hybrid-comfyui'
              : 'flow';
        setRuntimeMode(nextMode);
        if (s.localCliProvider === 'codex' || s.localCliProvider === 'agy') {
          setLocalCliProvider(s.localCliProvider);
        }
        if (
          s.localImageProvider === 'flow' ||
          s.localImageProvider === 'codex' ||
          s.localImageProvider === 'agy'
        ) {
          setLocalImageProvider(s.localImageProvider);
        }
        setComfyuiQualityMode(s.comfyuiQualityMode === 'high' ? 'high' : 'turbo');
        const nextEngine = nextMode === 'flow' ? 'gflow' : 'comfyui';
        videoEngineRef.current = nextEngine;
        setVideoEngine(nextEngine);
      }
    } catch {
      // keep current state
    }
  }, []);

  useEffect(() => {
    const localSettings = readProviderSettingsFromLocalStorage();
    setRuntimeMode(localSettings.runtimeMode);
    setLocalCliProvider(localSettings.localCliProvider);
    setLocalImageProvider(localSettings.localImageProvider);
    setComfyuiQualityMode(localSettings.comfyuiQualityMode === 'high' ? 'high' : 'turbo');
    if (localSettings.videoEngine === 'comfyui') {
      videoEngineRef.current = 'comfyui';
      setVideoEngine('comfyui');
    }
    void fetchAgyModels(false);
    void fetchCodexModels();
    void fetchVideoEngine();
  }, [fetchAgyModels, fetchCodexModels, fetchVideoEngine]);

  const pushHistory = useCallback(() => {
    const snap: HistorySnapshot = {
      nodes: structuredClone(rawNodesRef.current),
      edges: structuredClone(rawEdgesRef.current),
    };
    setHistoryPast((prev) => [...prev.slice(-39), snap]);
    setHistoryFuture([]);
  }, []);

  const persistGraph = useCallback(
    async (
      nodesToSave?: SerializedCanvasNode[],
      edgesToSave?: SerializedCanvasEdge[]
    ): Promise<boolean> => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      if (saveInFlightRef.current) {
        await saveInFlightRef.current;
      }

      const nodesPayload = nodesToSave || rawNodesRef.current;
      const edgesPayload = edgesToSave || rawEdgesRef.current;
      const viewport = getViewport();

      const task = (async () => {
        try {
          setSaveState('saving');
          const res = await fetch(`/api/canvas/${initialCanvas.id}/graph`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              revision: revisionRef.current,
              graph: toSerializableGraph(nodesPayload, edgesPayload, viewport),
            }),
          });
          const json = await res.json();
          if (json.code === 0 && typeof json.data?.revision === 'number') {
            revisionRef.current = json.data.revision;
            setSaveState('saved');
            return true;
          }

          if (json.message === 'revision_conflict' && typeof json.data?.revision === 'number') {
            revisionRef.current = json.data.revision;
            const retryRes = await fetch(`/api/canvas/${initialCanvas.id}/graph`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                revision: revisionRef.current,
                graph: toSerializableGraph(nodesPayload, edgesPayload, viewport),
              }),
            });
            const retryJson = await retryRes.json();
            if (retryJson.code === 0 && typeof retryJson.data?.revision === 'number') {
              revisionRef.current = retryJson.data.revision;
              setSaveState('saved');
              return true;
            }
          }

          setSaveState('error');
          return false;
        } catch {
          setSaveState('error');
          return false;
        } finally {
          saveInFlightRef.current = null;
        }
      })();

      saveInFlightRef.current = task;
      return task;
    },
    [getViewport, initialCanvas.id]
  );

  const scheduleSave = useCallback(() => {
    setSaveState('dirty');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void persistGraph();
    }, 650);
  }, [persistGraph]);

  useEffect(() => {
    const timers = pollTimersRef.current;
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      Object.values(timers).forEach((t) => clearInterval(t));
    };
  }, []);

  const applyNodePatchLocal = useCallback((patch: CanvasNodePatch) => {
    setRawNodes((prev) =>
      prev.map((node) => {
        if (node.id !== patch.nodeId) return node;
        const normalized = normalizeCanvasNodeData(node.type, node.data);
        return {
          ...node,
          data: applyCanvasNodePatchToData(normalized, patch),
        };
      })
    );
  }, []);

  const startPollingRun = useCallback(
    (nodeId: string, runId: string) => {
      if (pollTimersRef.current[runId]) {
        clearInterval(pollTimersRef.current[runId]);
      }
      const timer = setInterval(() => {
        void (async () => {
          try {
            const res = await fetch(
              `/api/canvas/${initialCanvas.id}/runs/${runId}`,
              { cache: 'no-store' }
            );
            const json = await res.json();
            if (!res.ok || json.code !== 0) return;

            const { run, nodePatch, revision } = json.data || {};
            if (typeof revision === 'number') {
              revisionRef.current = revision;
            }
            if (nodePatch) {
              applyNodePatchLocal(nodePatch as CanvasNodePatch);
            }

            if (
              run &&
              (run.status === 'success' ||
                run.status === 'failed' ||
                run.status === 'canceled')
            ) {
              clearInterval(pollTimersRef.current[runId]);
              delete pollTimersRef.current[runId];
              setExecutingNodeIds((prev) => {
                const next = { ...prev };
                delete next[nodeId];
                return next;
              });
              if (run.status === 'success') {
                if (run.nodeType === 'character') {
                  setCharRefreshReq((r) => ({ seq: r.seq + 1 }));
                }
                toast.success('节点执行完成');
              } else if (run.status === 'failed') {
                toast.error(run.errorMessage || '节点执行失败');
              }
            }
          } catch {
            // keep polling on transient network blip
          }
        })();
      }, 2500);
      pollTimersRef.current[runId] = timer;
    },
    [applyNodePatchLocal, initialCanvas.id]
  );

  // Resume polling if canvas loaded with an already running node
  useEffect(() => {
    for (const node of initialCanvas.graph.nodes) {
      const data = normalizeCanvasNodeData(node.type, node.data);
      if (
        (data.status === 'running' || data.status === 'queued') &&
        data.lastRunId
      ) {
        startPollingRun(node.id, data.lastRunId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRunNode = useCallback(
    async (nodeId: string) => {
      const target = rawNodesRef.current.find((n) => n.id === nodeId);
      if (!target || target.type === 'note') return;

      setExecutingNodeIds((prev) => ({ ...prev, [nodeId]: true }));
      applyNodePatchLocal({
        nodeId,
        status: 'running',
        errorMessage: null,
      });

      const saved = await persistGraph();
      if (!saved) {
        setExecutingNodeIds((prev) => {
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
        applyNodePatchLocal({
          nodeId,
          status: 'error',
          errorMessage: '保存画布失败，请重试',
        });
        toast.error('保存画布失败，未能启动执行');
        return;
      }

      try {
        let res = await fetch(
          `/api/canvas/${initialCanvas.id}/nodes/${nodeId}/execute`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              revision: revisionRef.current,
              triggerType: 'manual',
            }),
          }
        );
        let json = await res.json();
        if (json.message === 'revision_conflict') {
          const synced = await persistGraph();
          if (synced) {
            res = await fetch(
              `/api/canvas/${initialCanvas.id}/nodes/${nodeId}/execute`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  revision: revisionRef.current,
                  triggerType: 'manual',
                }),
              }
            );
            json = await res.json();
          }
        }
        if (!res.ok || json.code !== 0) {
          throw new Error(json.message || '执行失败');
        }

        const { run, nodePatch, revision } = json.data || {};
        if (typeof revision === 'number') {
          revisionRef.current = revision;
        }
        if (nodePatch) {
          applyNodePatchLocal(nodePatch as CanvasNodePatch);
        }

        if (run?.status === 'running' && run?.id) {
          startPollingRun(nodeId, run.id);
          toast.info('已提交任务，正在后台运行…');
        } else {
          setExecutingNodeIds((prev) => {
            const next = { ...prev };
            delete next[nodeId];
            return next;
          });
          if (run?.status === 'success') {
            if (target.type === 'character') {
              setCharRefreshReq((r) => ({ seq: r.seq + 1 }));
            }
            toast.success('节点执行完成');
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : '执行失败';
        setExecutingNodeIds((prev) => {
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
        applyNodePatchLocal({
          nodeId,
          status: 'error',
          errorMessage: message,
        });
        toast.error(message);
      }
    },
    [applyNodePatchLocal, initialCanvas.id, persistGraph, startPollingRun]
  );

  const handleCancelNode = useCallback(
    async (nodeId: string) => {
      const target = rawNodesRef.current.find((n) => n.id === nodeId);
      if (!target) return;
      const data = normalizeCanvasNodeData(target.type, target.data);
      const runId = data.lastRunId;
      if (runId) {
        if (pollTimersRef.current[runId]) {
          clearInterval(pollTimersRef.current[runId]);
          delete pollTimersRef.current[runId];
        }
        try {
          const res = await fetch(
            `/api/canvas/${initialCanvas.id}/runs/${runId}/cancel`,
            { method: 'POST' }
          );
          const json = await res.json();
          if (typeof json.data?.revision === 'number') {
            revisionRef.current = json.data.revision;
          }
        } catch {
          // ignore
        }
      }
      setExecutingNodeIds((prev) => {
        const next = { ...prev };
        delete next[nodeId];
        return next;
      });
      applyNodePatchLocal({
        nodeId,
        status: 'idle',
        errorMessage: null,
      });
      toast.success('已请求取消运行');
    },
    [applyNodePatchLocal, initialCanvas.id]
  );

  const pendingPipelinePlan = useMemo(
    () =>
      computePipelineExecutionPlan(toSerializableGraph(rawNodes, rawEdges), {
        mode: 'pending',
        runtimeMode,
        localImageProvider,
      }),
    [localImageProvider, rawEdges, rawNodes, runtimeMode]
  );

  const hasComfyVideoNode = useMemo(
    () =>
      rawNodes.some(
        (n) =>
          n.type === 'video' &&
          (n.data as { model?: string } | undefined)?.model === 'comfyui-video'
      ),
    [rawNodes]
  );

  const selectedDownstreamCount = useMemo(
    () =>
      selectedNodeId
        ? countDownstreamRunnableNodes(
            toSerializableGraph(rawNodes, rawEdges),
            selectedNodeId
          )
        : 0,
    [rawEdges, rawNodes, selectedNodeId]
  );

  const executeSingleNodeAndWait = useCallback(
    async (
      nodeId: string
    ): Promise<{ ok: boolean; error?: string; canceled?: boolean }> => {
      const target = rawNodesRef.current.find((n) => n.id === nodeId);
      if (!target || target.type === 'note') {
        return { ok: true };
      }

      setExecutingNodeIds((prev) => ({ ...prev, [nodeId]: true }));
      applyNodePatchLocal({
        nodeId,
        status: 'running',
        errorMessage: null,
      });

      try {
        let res = await fetch(
          `/api/canvas/${initialCanvas.id}/nodes/${nodeId}/execute`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              revision: revisionRef.current,
              triggerType: 'manual',
            }),
          }
        );
        let json = await res.json();
        if (json.message === 'revision_conflict') {
          const synced = await persistGraph();
          if (synced) {
            res = await fetch(
              `/api/canvas/${initialCanvas.id}/nodes/${nodeId}/execute`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  revision: revisionRef.current,
                  triggerType: 'manual',
                }),
              }
            );
            json = await res.json();
          }
        }
        if (!res.ok || json.code !== 0) {
          throw new Error(json.message || '执行失败');
        }

        const { run, nodePatch, revision } = json.data || {};
        if (typeof revision === 'number') {
          revisionRef.current = revision;
        }
        if (nodePatch) {
          applyNodePatchLocal(nodePatch as CanvasNodePatch);
        }

        let currentRun = run;
        if (currentRun?.status === 'running' && currentRun?.id) {
          queueActiveRunsRef.current.set(nodeId, currentRun.id);
          while (
            currentRun?.status === 'running' ||
            currentRun?.status === 'pending'
          ) {
            if (queueCancelRef.current) {
              await fetch(
                `/api/canvas/${initialCanvas.id}/runs/${currentRun.id}/cancel`,
                { method: 'POST' }
              ).catch(() => undefined);
              queueActiveRunsRef.current.delete(nodeId);
              applyNodePatchLocal({
                nodeId,
                status: 'idle',
                errorMessage: null,
              });
              return { ok: false, canceled: true };
            }
            await new Promise((r) => setTimeout(r, 3000));
            if (queueCancelRef.current) continue;

            const pollRes = await fetch(
              `/api/canvas/${initialCanvas.id}/runs/${currentRun.id}`,
              { cache: 'no-store' }
            );
            const pollJson = await pollRes.json();
            if (!pollRes.ok || pollJson.code !== 0) continue;
            const polled = pollJson.data || {};
            if (typeof polled.revision === 'number') {
              revisionRef.current = polled.revision;
            }
            if (polled.nodePatch) {
              applyNodePatchLocal(polled.nodePatch as CanvasNodePatch);
            }
            currentRun = polled.run;
          }
          queueActiveRunsRef.current.delete(nodeId);
        }

        if (currentRun?.status === 'success') {
          if (target.type === 'character') {
            setCharRefreshReq((r) => ({ seq: r.seq + 1 }));
          }
          return { ok: true };
        }
        if (currentRun?.status === 'canceled') {
          return { ok: false, canceled: true };
        }
        return {
          ok: false,
          error: currentRun?.errorMessage || '节点执行失败',
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : '节点执行失败';
        applyNodePatchLocal({
          nodeId,
          status: 'error',
          errorMessage: message,
        });
        return { ok: false, error: message };
      } finally {
        setExecutingNodeIds((prev) => {
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
        queueActiveRunsRef.current.delete(nodeId);
      }
    },
    [applyNodePatchLocal, initialCanvas.id, persistGraph]
  );

  const executeFlowImageBatchAndWait = useCallback(
    async (
      nodeIds: string[],
      onProgress?: (text: string) => void
    ): Promise<{
      fallbackToSingle?: boolean;
      canceled?: boolean;
      succeededNodeIds: string[];
      failedNodeIds: string[];
      error?: string;
    }> => {
      setExecutingNodeIds((prev) => {
        const next = { ...prev };
        for (const id of nodeIds) next[id] = true;
        return next;
      });
      for (const id of nodeIds) {
        applyNodePatchLocal({ nodeId: id, status: 'running', errorMessage: null });
      }

      const clearExecuting = () => {
        setExecutingNodeIds((prev) => {
          const next = { ...prev };
          for (const id of nodeIds) delete next[id];
          return next;
        });
      };

      try {
        let res = await fetch(`/api/canvas/${initialCanvas.id}/nodes/batch-images`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nodeIds, revision: revisionRef.current }),
        });
        let json = await res.json();
        if (json.message === 'revision_conflict') {
          const synced = await persistGraph();
          if (synced) {
            res = await fetch(`/api/canvas/${initialCanvas.id}/nodes/batch-images`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ nodeIds, revision: revisionRef.current }),
            });
            json = await res.json();
          }
        }
        if (!res.ok || json.code !== 0) {
          throw new Error(json.message || '批量出图启动失败');
        }

        const startData = json.data || {};
        if (startData.fallbackToSingle) {
          for (const id of nodeIds) {
            applyNodePatchLocal({ nodeId: id, status: 'idle', errorMessage: null });
          }
          clearExecuting();
          return {
            fallbackToSingle: true,
            succeededNodeIds: [],
            failedNodeIds: [],
            error: startData.reason,
          };
        }

        if (typeof startData.revision === 'number') {
          revisionRef.current = startData.revision;
        }
        if (Array.isArray(startData.nodePatches)) {
          for (const p of startData.nodePatches) {
            applyNodePatchLocal(p as CanvasNodePatch);
          }
        }

        const batchId = String(startData.batchId || '');
        if (!batchId) {
          throw new Error('批量出图未返回 batchId');
        }
        queueActiveBatchIdRef.current = batchId;

        for (;;) {
          if (queueCancelRef.current) {
            await fetch(
              `/api/canvas/${initialCanvas.id}/nodes/batch-images?batchId=${encodeURIComponent(batchId)}`,
              { method: 'DELETE' }
            ).catch(() => undefined);
            queueActiveBatchIdRef.current = null;
            for (const id of nodeIds) {
              applyNodePatchLocal({ nodeId: id, status: 'idle', errorMessage: null });
            }
            return { canceled: true, succeededNodeIds: [], failedNodeIds: [] };
          }

          await new Promise((r) => setTimeout(r, 3000));
          if (queueCancelRef.current) continue;

          const pollRes = await fetch(
            `/api/canvas/${initialCanvas.id}/nodes/batch-images?batchId=${encodeURIComponent(batchId)}`,
            { cache: 'no-store' }
          );
          const pollJson = await pollRes.json();
          if (!pollRes.ok || pollJson.code !== 0) continue;
          const polled = pollJson.data || {};

          if (polled.status === 'running') {
            if (typeof polled.progress === 'string' && polled.progress.trim()) {
              onProgress?.(polled.progress.trim());
            }
            continue;
          }

          queueActiveBatchIdRef.current = null;
          if (typeof polled.revision === 'number') {
            revisionRef.current = polled.revision;
          }
          if (Array.isArray(polled.nodePatches)) {
            for (const p of polled.nodePatches) {
              applyNodePatchLocal(p as CanvasNodePatch);
            }
          }

          if (polled.status === 'cancelled') {
            return { canceled: true, succeededNodeIds: [], failedNodeIds: [] };
          }
          if (polled.status === 'fallback') {
            return {
              fallbackToSingle: true,
              succeededNodeIds: [],
              failedNodeIds: [],
              error: polled.error || 'Agent 批量模式不可用',
            };
          }
          if (polled.status === 'failed') {
            return {
              succeededNodeIds: [],
              failedNodeIds:
                Array.isArray(polled.failedNodeIds) && polled.failedNodeIds.length > 0
                  ? (polled.failedNodeIds as string[])
                  : nodeIds,
              error: polled.error || 'Flow Agent 批量出图失败',
            };
          }

          return {
            succeededNodeIds: Array.isArray(polled.succeededNodeIds)
              ? (polled.succeededNodeIds as string[])
              : [],
            failedNodeIds: Array.isArray(polled.failedNodeIds)
              ? (polled.failedNodeIds as string[])
              : [],
            error: polled.error || undefined,
          };
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : '批量出图失败';
        for (const id of nodeIds) {
          applyNodePatchLocal({ nodeId: id, status: 'idle', errorMessage: null });
        }
        return {
          fallbackToSingle: true,
          succeededNodeIds: [],
          failedNodeIds: [],
          error: msg,
        };
      } finally {
        queueActiveBatchIdRef.current = null;
        clearExecuting();
      }
    },
    [applyNodePatchLocal, initialCanvas.id, persistGraph]
  );

  const runQueueFromIndex = useCallback(
    async (initialItems: StudioQueueItem[], startIdx: number) => {
      queueCancelRef.current = false;
      queuePauseRef.current = false;
      setQueueStatus('running');
      setQueueOpen(true);

      const saved = await persistGraph();
      if (!saved) {
        setQueueStatus('error');
        toast.error('保存画布失败，无法启动顺跑队列');
        return;
      }

      let items = initialItems.map((it, idx) =>
        idx >= startIdx && it.status === 'failed'
          ? { ...it, status: 'pending' as const, errorMessage: undefined, statusHint: undefined }
          : it
      );
      queueItemsRef.current = items;
      setQueueItems(items);

      const updateItems = (next: StudioQueueItem[]) => {
        items = next;
        queueItemsRef.current = next;
        setQueueItems(next);
      };

      const inFlight = new Map<
        string,
        {
          lane: 'local' | 'flow' | 'comfyui';
          nodeIds: string[];
          promise: Promise<{
            key: string;
            lane: 'local' | 'flow' | 'comfyui';
            kind: 'single' | 'batch';
            nodeIds: string[];
            ok: boolean;
            canceled?: boolean;
            fallbackToSingle?: boolean;
            succeededNodeIds?: string[];
            failedNodeIds?: string[];
            error?: string;
          }>;
        }
      >();

      let batchDisabledForRun = false;
      let stoppedOnError = false;
      let firstFailedIdx = -1;
      let firstFailedTitle = '';

      while (true) {
        if (queueCancelRef.current) {
          if (inFlight.size === 0) {
            updateItems(
              items.map((it) =>
                it.status === 'pending' || it.status === 'running'
                  ? { ...it, status: 'canceled', statusHint: undefined }
                  : it
              )
            );
            setQueueStatus('idle');
            toast.info('已停止顺跑队列');
            return;
          }
        } else if (!stoppedOnError && !queuePauseRef.current) {
          const flowLaneBusy = [...inFlight.values()].some((t) => t.lane === 'flow');
          const comfyLaneBusy = [...inFlight.values()].some((t) => t.lane === 'comfyui');
          const localRunningCount = [...inFlight.values()].filter(
            (t) => t.lane === 'local'
          ).length;

          const decisions = selectNextPipelineDispatch(items, {
            flowLaneBusy,
            comfyLaneBusy,
            localRunningCount,
            maxLocalConcurrency: 2,
            enableFlowImageBatch: !batchDisabledForRun,
            maxImageBatchSize: 12,
          });

          for (const d of decisions) {
            if (d.kind === 'local') {
              for (const nodeId of d.nodeIds) {
                const idx = items.findIndex((it) => it.nodeId === nodeId);
                if (idx >= 0) setQueueIndex(idx);
                updateItems(
                  items.map((it) =>
                    it.nodeId === nodeId
                      ? {
                          ...it,
                          status: 'running',
                          errorMessage: undefined,
                          statusHint: '并行中',
                        }
                      : it
                  )
                );
                const key = `local:${nodeId}`;
                inFlight.set(key, {
                  lane: 'local',
                  nodeIds: [nodeId],
                  promise: executeSingleNodeAndWait(nodeId).then((res) => ({
                    key,
                    lane: 'local' as const,
                    kind: 'single' as const,
                    nodeIds: [nodeId],
                    ok: res.ok,
                    canceled: res.canceled,
                    error: res.error,
                  })),
                });
              }
            } else if (d.kind === 'flow_image_batch') {
              const idSet = new Set(d.nodeIds);
              const firstIdx = items.findIndex((it) => idSet.has(it.nodeId));
              if (firstIdx >= 0) setQueueIndex(firstIdx);
              updateItems(
                items.map((it) =>
                  idSet.has(it.nodeId)
                    ? {
                        ...it,
                        status: 'running',
                        errorMessage: undefined,
                        statusHint: `批量出图 ${d.nodeIds.length} 张`,
                      }
                    : it
                )
              );
              const key = `batch:${d.nodeIds[0]}`;
              toast.info(`已合并 ${d.nodeIds.length} 张关键帧走 Flow Agent 批量出图`);
              inFlight.set(key, {
                lane: 'flow',
                nodeIds: d.nodeIds,
                promise: executeFlowImageBatchAndWait(d.nodeIds, (progressText) => {
                  const short = progressText.length > 14 ? `${progressText.slice(0, 14)}…` : progressText;
                  updateItems(
                    items.map((it) =>
                      idSet.has(it.nodeId) && it.status === 'running'
                        ? { ...it, statusHint: short }
                        : it
                    )
                  );
                }).then((res) => ({
                  key,
                  lane: 'flow' as const,
                  kind: 'batch' as const,
                  nodeIds: d.nodeIds,
                  ok: !res.fallbackToSingle && !res.canceled && res.failedNodeIds.length === 0,
                  canceled: res.canceled,
                  fallbackToSingle: res.fallbackToSingle,
                  succeededNodeIds: res.succeededNodeIds,
                  failedNodeIds: res.failedNodeIds,
                  error: res.error,
                })),
              });
            } else if (d.kind === 'comfyui_single') {
              const idx = items.findIndex((it) => it.nodeId === d.nodeId);
              if (idx >= 0) setQueueIndex(idx);
              updateItems(
                items.map((it) =>
                  it.nodeId === d.nodeId
                    ? {
                        ...it,
                        status: 'running',
                        errorMessage: undefined,
                        statusHint: 'ComfyUI 渲染中',
                      }
                    : it
                )
              );
              const key = `comfyui:${d.nodeId}`;
              inFlight.set(key, {
                lane: 'comfyui',
                nodeIds: [d.nodeId],
                promise: executeSingleNodeAndWait(d.nodeId).then((res) => ({
                  key,
                  lane: 'comfyui' as const,
                  kind: 'single' as const,
                  nodeIds: [d.nodeId],
                  ok: res.ok,
                  canceled: res.canceled,
                  error: res.error,
                })),
              });
            } else if (d.kind === 'flow_single') {
              const idx = items.findIndex((it) => it.nodeId === d.nodeId);
              if (idx >= 0) setQueueIndex(idx);
              updateItems(
                items.map((it) =>
                  it.nodeId === d.nodeId
                    ? {
                        ...it,
                        status: 'running',
                        errorMessage: undefined,
                        statusHint: undefined,
                      }
                    : it
                )
              );
              const key = `flow:${d.nodeId}`;
              inFlight.set(key, {
                lane: 'flow',
                nodeIds: [d.nodeId],
                promise: executeSingleNodeAndWait(d.nodeId).then((res) => ({
                  key,
                  lane: 'flow' as const,
                  kind: 'single' as const,
                  nodeIds: [d.nodeId],
                  ok: res.ok,
                  canceled: res.canceled,
                  error: res.error,
                })),
              });
            }
          }
        }

        if (inFlight.size === 0) {
          if (stoppedOnError) {
            if (firstFailedIdx >= 0) setQueueIndex(firstFailedIdx);
            setQueueStatus('error');
            toast.error(`顺跑暂停：${firstFailedTitle || '节点'} 失败`);
            return;
          }
          if (queuePauseRef.current) {
            const nextPendingIdx = items.findIndex((it) => it.status === 'pending');
            if (nextPendingIdx >= 0) setQueueIndex(nextPendingIdx);
            setQueueStatus('paused');
            toast.info('已暂停顺跑队列');
            return;
          }
          if (queueCancelRef.current) {
            updateItems(
              items.map((it) =>
                it.status === 'pending'
                  ? { ...it, status: 'canceled', statusHint: undefined }
                  : it
              )
            );
            setQueueStatus('idle');
            return;
          }
          const hasPendingLeft = items.some((it) => it.status === 'pending');
          if (hasPendingLeft) {
            const failedIdx = items.findIndex((it) => it.status === 'failed');
            if (failedIdx >= 0) {
              setQueueIndex(failedIdx);
              setQueueStatus('error');
              return;
            }
          }
          setQueueStatus('completed');
          toast.success('一键顺跑队列全部完成！');
          return;
        }

        const settled = await Promise.race([...inFlight.values()].map((t) => t.promise));
        inFlight.delete(settled.key);

        if (settled.canceled || queueCancelRef.current) {
          const idSet = new Set(settled.nodeIds);
          updateItems(
            items.map((it) =>
              idSet.has(it.nodeId)
                ? { ...it, status: 'canceled', statusHint: undefined }
                : it
            )
          );
          continue;
        }

        if (settled.kind === 'batch') {
          const idSet = new Set(settled.nodeIds);
          if (settled.fallbackToSingle) {
            batchDisabledForRun = true;
            updateItems(
              items.map((it) =>
                idSet.has(it.nodeId)
                  ? { ...it, status: 'pending', statusHint: undefined }
                  : it
              )
            );
            toast.info('Agent 批量出图不可用，已自动回退为逐张生成');
            continue;
          }

          const okSet = new Set(settled.succeededNodeIds || []);
          const failSet = new Set(settled.failedNodeIds || []);
          updateItems(
            items.map((it) => {
              if (okSet.has(it.nodeId)) {
                return { ...it, status: 'success', errorMessage: undefined, statusHint: undefined };
              }
              if (failSet.has(it.nodeId)) {
                return {
                  ...it,
                  status: 'failed',
                  errorMessage: settled.error || '批量出图未返回该镜画面',
                  statusHint: undefined,
                };
              }
              return it;
            })
          );
          if (failSet.size > 0 && !stoppedOnError) {
            stoppedOnError = true;
            firstFailedIdx = items.findIndex((it) => failSet.has(it.nodeId));
            firstFailedTitle = firstFailedIdx >= 0 ? items[firstFailedIdx].title : '关键帧';
          }
          continue;
        }

        const nodeId = settled.nodeIds[0];
        if (settled.ok) {
          updateItems(
            items.map((it) =>
              it.nodeId === nodeId
                ? { ...it, status: 'success', errorMessage: undefined, statusHint: undefined }
                : it
            )
          );
        } else {
          updateItems(
            items.map((it) =>
              it.nodeId === nodeId
                ? { ...it, status: 'failed', errorMessage: settled.error, statusHint: undefined }
                : it
            )
          );
          if (!stoppedOnError) {
            stoppedOnError = true;
            firstFailedIdx = items.findIndex((it) => it.nodeId === nodeId);
            firstFailedTitle = firstFailedIdx >= 0 ? items[firstFailedIdx].title : '节点';
          }
        }
      }
    },
    [executeFlowImageBatchAndWait, executeSingleNodeAndWait, persistGraph]
  );

  const handleStartPipeline = useCallback(
    (
      mode: PipelineRunMode,
      startNodeId?: string | null,
      graphOverride?: SerializedCanvasGraph
    ) => {
      if (queueStatus === 'running') {
        setQueueOpen(true);
        toast.info('当前已有顺跑任务正在执行');
        return;
      }
      const graph =
        graphOverride ||
        toSerializableGraph(rawNodesRef.current, rawEdgesRef.current);
      const plan = computePipelineExecutionPlan(graph, {
        mode,
        startNodeId: startNodeId || null,
        runtimeMode,
        localImageProvider,
      });
      if (plan.hasCycle) {
        toast.error('画布存在循环连线，请先解除环路再顺跑');
        return;
      }
      if (plan.totalRunnable === 0) {
        toast.info('当前没有需要执行的待完成节点');
        return;
      }
      const items: StudioQueueItem[] = plan.items.map((it) => ({
        nodeId: it.nodeId,
        nodeType: it.nodeType,
        title: it.title,
        status: it.skipped ? 'skipped' : 'pending',
        skipReason: it.skipReason,
        estimatedMaxCredits: it.estimatedMaxCredits,
        dependsOn: it.dependsOn,
        executionLane: it.executionLane,
        isFlowImage: it.isFlowImage,
        aspectRatio: it.aspectRatio,
      }));
      void runQueueFromIndex(items, 0);
    },
    [queueStatus, runQueueFromIndex]
  );

  const flashHighlights = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setHighlightedNodeIds((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = true;
      return next;
    });
    setTimeout(() => {
      setHighlightedNodeIds((prev) => {
        const next = { ...prev };
        for (const id of ids) delete next[id];
        return next;
      });
    }, 2200);
  }, []);

  const handleExecuteAgentActions = useCallback(
    async (
      actions: CanvasAgentAction[]
    ): Promise<CanvasAgentActionSummary[]> => {
      const currGraph = toSerializableGraph(
        rawNodesRef.current,
        rawEdgesRef.current,
        getViewport()
      );
      const res = applyCanvasAgentActions(currGraph, actions, {
        selectedNodeId,
        flowProjectId,
        existingCharacters: characters,
        defaultVideoEngine: videoEngine,
        runtimeMode,
        localImageProvider,
      });

      const didMutate =
        res.addedNodes.length > 0 ||
        res.updatedNodeIds.length > 0 ||
        res.deletedNodeIds.length > 0 ||
        res.addedEdges.length > 0 ||
        res.removedEdgeCount > 0 ||
        res.didAutoLayout;

      if (res.renamedTitle) {
        const nextTitle = res.renamedTitle.trim();
        if (nextTitle && nextTitle !== canvasTitle) {
          void fetch(`/api/canvas/${initialCanvas.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: nextTitle }),
          })
            .then((r) => r.json())
            .then((j) => {
              if (j.code === 0) setCanvasTitle(nextTitle);
            })
            .catch(() => undefined);
        }
      }

      if (didMutate) {
        pushHistory();

        if (res.addedNodes.length >= 3) {
          // Progressive live rendering: reveal new nodes & edges smoothly on the canvas!
          const addedIdSet = new Set(res.addedNodes.map((n) => n.id));
          const baseNodes = res.graph.nodes.filter((n) => !addedIdSet.has(n.id));
          const baseEdges = res.graph.edges.filter(
            (e) => !addedIdSet.has(e.source) && !addedIdSet.has(e.target)
          );
          let progressiveNodes = [...baseNodes];
          const presentIds = new Set(progressiveNodes.map((n) => n.id));

          setRawNodes(progressiveNodes);
          setRawEdges(baseEdges);
          setTimeout(() => {
            void fitView({ padding: 0.16, maxZoom: 0.92, duration: 260 });
          }, 80);

          for (const node of res.addedNodes) {
            await new Promise((r) => setTimeout(r, 85));
            progressiveNodes = [...progressiveNodes, node];
            presentIds.add(node.id);
            const progressiveEdges = res.graph.edges.filter(
              (e) => presentIds.has(e.source) && presentIds.has(e.target)
            );
            setRawNodes(progressiveNodes);
            setRawEdges(progressiveEdges);
            flashHighlights([node.id]);
          }
          setTimeout(() => {
            void fitView({ padding: 0.16, maxZoom: 0.92, duration: 300 });
          }, 120);
        } else {
          setRawNodes(res.graph.nodes);
          setRawEdges(res.graph.edges);
          flashHighlights([
            ...res.addedNodes.map((n) => n.id),
            ...res.updatedNodeIds,
          ]);
        }

        rawNodesRef.current = res.graph.nodes;
        rawEdgesRef.current = res.graph.edges;
        await persistGraph(res.graph.nodes, res.graph.edges);
      }

      if (res.focusNodeId) {
        setSelectedNodeId(res.focusNodeId);
        setInspectorOpen(true);
      }

      for (const cmd of res.runCommands) {
        if (cmd.kind === 'pipeline') {
          handleStartPipeline(cmd.mode, cmd.startNodeId, res.graph);
        } else if (cmd.kind === 'nodes' && cmd.nodeIds.length > 0) {
          const items: StudioQueueItem[] = cmd.nodeIds
            .map((id) => res.graph.nodes.find((n) => n.id === id))
            .filter((n): n is SerializedCanvasNode => Boolean(n && n.type !== 'note'))
            .map((n) => {
              const d = normalizeCanvasNodeData(n.type, n.data);
              return {
                nodeId: n.id,
                nodeType: n.type,
                title: d.title || n.id,
                status: 'pending' as const,
                estimatedMaxCredits:
                  d.nodeType === 'video' &&
                  d.model !== 'gflow-video-assemble' &&
                  d.referenceMode !== 'video_assemble'
                    ? d.maxCredits ?? 30
                    : 0,
              };
            });
          if (items.length > 0) {
            void runQueueFromIndex(items, 0);
          }
        }
      }

      return res.actionSummaries;
    },
    [
      canvasTitle,
      characters,
      fitView,
      flashHighlights,
      flowProjectId,
      getViewport,
      handleStartPipeline,
      initialCanvas.id,
      persistGraph,
      pushHistory,
      runQueueFromIndex,
      selectedNodeId,
      videoEngine,
    ]
  );

  const queueSummary = useMemo(() => {
    const runnable = queueItems.filter((it) => it.status !== 'skipped');
    return {
      status: queueStatus,
      completed: runnable.filter((it) => it.status === 'success').length,
      total: runnable.length,
    };
  }, [queueItems, queueStatus]);

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      pushHistory();
      setRawEdges((prev) => prev.filter((e) => e.id !== edgeId));
      scheduleSave();
    },
    [pushHistory, scheduleSave]
  );

  const handleUpdateNode = useCallback(
    (nodeId: string, patch: Partial<CanvasNodeData>) => {
      setRawNodes((prev) =>
        prev.map((node) => {
          if (node.id !== nodeId) return node;
          const merged = { ...(node.data || {}), ...patch };
          return {
            ...node,
            data: normalizeCanvasNodeData(node.type, merged),
          };
        })
      );
      scheduleSave();
    },
    [scheduleSave]
  );

  const handleApplyDirectorSpec = useCallback(
    (noteNodeId: string, spec: CanvasDirectorSpec) => {
      pushHistory();
      let updatedCount = 0;
      setRawNodes((prev) =>
        prev.map((node) => {
          if (node.id === noteNodeId) {
            return {
              ...node,
              data: normalizeCanvasNodeData(node.type, {
                ...(node.data || {}),
                directorSpec: spec,
              }),
            };
          }
          if (node.type === 'image') {
            updatedCount += 1;
            return {
              ...node,
              data: normalizeCanvasNodeData(node.type, {
                ...(node.data || {}),
                aspectRatio: spec.aspectRatio,
                resolution: spec.imageResolution,
              }),
            };
          }
          if (node.type === 'video') {
            const cur = normalizeCanvasNodeData(node.type, node.data);
            if (cur.nodeType !== 'video') return node;
            const isAssemble =
              cur.model === 'gflow-video-assemble' ||
              cur.referenceMode === 'video_assemble';
            updatedCount += 1;
            if (isAssemble) {
              return {
                ...node,
                data: normalizeCanvasNodeData(node.type, {
                  ...(node.data || {}),
                  aspectRatio: spec.aspectRatio,
                  resolution: spec.videoResolution,
                }),
              };
            }
            const normalized = normalizeCanvasVideoSettingsForModel({
              model: cur.model,
              aspectRatio: spec.aspectRatio,
              resolution: spec.videoResolution,
              duration: cur.duration,
            });
            return {
              ...node,
              data: normalizeCanvasNodeData(node.type, {
                ...(node.data || {}),
                ...normalized,
              }),
            };
          }
          return node;
        })
      );
      scheduleSave();
      toast.success(
        `已同步全画布 ${updatedCount} 个分镜节点（${spec.aspectRatio} · 图${spec.imageResolution} · 视频${spec.videoResolution}）`
      );
    },
    [pushHistory, scheduleSave]
  );

  const handleRepairNodePromptFromError = useCallback(
    async (
      nodeId: string,
      options?: { retryMode?: 'node' | 'queue' }
    ) => {
      const target = rawNodesRef.current.find((n) => n.id === nodeId);
      if (!target || target.type === 'note') return;

      const normalized = normalizeCanvasNodeData(target.type, target.data);
      if (
        normalized.nodeType === 'note' ||
        (normalized.nodeType === 'video' &&
          (normalized.model === 'gflow-video-assemble' ||
            normalized.referenceMode === 'video_assemble'))
      ) {
        return;
      }

      const currentPrompt = normalized.prompt.trim();
      if (!currentPrompt) {
        toast.error('当前节点没有可调整的提示词内容');
        return;
      }

      const errorMessage =
        normalized.errorMessage?.trim() ||
        queueItemsRef.current
          .find((it) => it.nodeId === nodeId)
          ?.errorMessage?.trim() ||
        '';
      if (!errorMessage) {
        toast.error('当前节点没有可参考的报错信息');
        return;
      }

      const upstreamEdges = rawEdgesRef.current.filter((e) => e.target === nodeId);
      const upstreamImageNode = upstreamEdges
        .map((e) => rawNodesRef.current.find((n) => n.id === e.source))
        .find((n) => n && n.type === 'image');
      const upstreamImageData = upstreamImageNode
        ? normalizeCanvasNodeData(upstreamImageNode.type, upstreamImageNode.data)
        : null;
      const upstreamImageUrl =
        upstreamImageData?.nodeType === 'image' &&
        upstreamImageData.image?.url?.startsWith('/api/media/local/')
          ? upstreamImageData.image.url
          : null;

      try {
        setRepairingNodeId(nodeId);
        const instruction = buildErrorAwarePromptRepairInstruction({
          nodeType: normalized.nodeType,
          title: normalized.title || '',
          currentPrompt,
          errorMessage,
          referenceMode:
            normalized.nodeType === 'video' ? normalized.referenceMode : null,
          hasUpstreamImage: Boolean(upstreamImageUrl),
          upstreamImageTitle: upstreamImageData?.title || null,
        });

        const res = await fetch('/api/agy/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: instruction,
            model: agyDefaultModel || undefined,
            imageUrls: upstreamImageUrl ? [upstreamImageUrl] : undefined,
          }),
        });
        const json = await res.json();
        if (!res.ok || json.code !== 0 || !json.data?.text) {
          throw new Error(json.message || 'AI 调整提示词失败');
        }

        const repaired = parsePromptRepairResponse(
          String(json.data.text),
          currentPrompt
        );

        pushHistory();
        const nextNodes = rawNodesRef.current.map((node) => {
          if (node.id !== nodeId) return node;
          return {
            ...node,
            data: normalizeCanvasNodeData(node.type, {
              ...(node.data || {}),
              prompt: repaired.prompt,
              status: 'idle',
              errorMessage: null,
            }),
          };
        });
        rawNodesRef.current = nextNodes;
        setRawNodes(nextNodes);

        const nextQueueItems = queueItemsRef.current.map((it) =>
          it.nodeId === nodeId
            ? {
                ...it,
                status: it.status === 'failed' ? ('pending' as const) : it.status,
                errorMessage: undefined,
              }
            : it
        );
        queueItemsRef.current = nextQueueItems;
        setQueueItems(nextQueueItems);

        setSelectedNodeId(nodeId);
        setInspectorOpen(true);

        const saved = await persistGraph();
        if (!saved) {
          toast.warning('提示词已调整，但保存画布失败，请手动保存后再试');
          return;
        }

        toast.success(`已按报错调整提示词：${repaired.reason}`);
        if (repaired.upstreamHint) {
          toast.info(`上游关键帧建议：${repaired.upstreamHint}`, {
            duration: 8000,
          });
        }

        if (options?.retryMode === 'node') {
          void handleRunNode(nodeId);
        } else if (options?.retryMode === 'queue') {
          void runQueueFromIndex(nextQueueItems, queueIndex);
        }
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : 'AI 调整提示词失败'
        );
      } finally {
        setRepairingNodeId(null);
      }
    },
    [
      agyDefaultModel,
      handleRunNode,
      persistGraph,
      pushHistory,
      queueIndex,
      runQueueFromIndex,
    ]
  );

  const handleApplyViralClone = useCallback(
    (
      sourceVideoNodeId: string,
      payload: {
        analysis: ViralBreakdownAnalysis;
        plan: StoryboardPlan;
        strategyNoteHtml: string;
        breakdownText: string;
        directorSpec: CanvasDirectorSpec;
      }
    ) => {
      pushHistory();
      const prevNodes = rawNodesRef.current;
      const prevEdges = rawEdgesRef.current;
      const srcNode = prevNodes.find((n) => n.id === sourceVideoNodeId) || null;
      const templateStrategy = prevNodes.find((n) => n.id === 'note-viral-strategy');
      const templateReport = prevNodes.find((n) => n.id === 'text-viral-breakdown');

      let nextNodes = [...prevNodes];
      const nextEdges = [...prevEdges];
      let anchorNodeId = '';
      let anchorX = (srcNode?.position.x ?? 60) + 360;
      let anchorY = srcNode?.position.y ?? 80;

      if (templateStrategy && templateReport) {
        nextNodes = nextNodes.map((node) => {
          if (node.id === 'note-viral-strategy') {
            return {
              ...node,
              data: normalizeCanvasNodeData(node.type, {
                ...(node.data || {}),
                noteHtml: payload.strategyNoteHtml,
                directorSpec: payload.directorSpec,
                status: 'success',
                costCredits: 0,
              }),
            };
          }
          if (node.id === 'text-viral-breakdown') {
            return {
              ...node,
              data: normalizeCanvasNodeData(node.type, {
                ...(node.data || {}),
                plainText: payload.breakdownText,
                status: 'success',
                costCredits: 0,
              }),
            };
          }
          return node;
        });
        anchorNodeId = templateReport.id;
        anchorX = templateReport.position.x + 340;
        anchorY = Math.max(40, templateReport.position.y - 120);
      } else {
        const suffix = Date.now().toString(36);
        const strategyId = `note-viral-${suffix}`;
        const reportId = `text-viral-${suffix}`;
        const strategyDefaults = createDefaultCanvasNodeData('note', 'zh');
        const reportDefaults = createDefaultCanvasNodeData('text', 'zh');
        const baseX = (srcNode?.position.x ?? 60) + 340;
        const baseY = srcNode?.position.y ?? 80;

        nextNodes.push(
          {
            id: strategyId,
            type: 'note',
            position: { x: baseX, y: baseY },
            data: {
              ...strategyDefaults,
              title: '爆款拆解与复刻策略',
              noteHtml: payload.strategyNoteHtml,
              directorSpec: payload.directorSpec,
              status: 'success',
              costCredits: 0,
            } as CanvasNodeData,
          },
          {
            id: reportId,
            type: 'text',
            position: { x: baseX + 340, y: baseY },
            data: {
              ...reportDefaults,
              title: '爆款分镜拆解报告',
              plainText: payload.breakdownText,
              status: 'success',
              costCredits: 0,
            } as CanvasNodeData,
          }
        );
        nextEdges.push(
          {
            id: `e-${sourceVideoNodeId}-${strategyId}`,
            source: sourceVideoNodeId,
            target: strategyId,
            sourceHandle: 'right',
            targetHandle: 'left',
            type: 'default',
          },
          {
            id: `e-${strategyId}-${reportId}`,
            source: strategyId,
            target: reportId,
            sourceHandle: 'right',
            targetHandle: 'left',
            type: 'default',
          }
        );
        anchorNodeId = reportId;
        anchorX = baseX + 680;
        anchorY = Math.max(40, baseY - 120);
      }

      const sub = buildStoryboardCanvasSubgraph(payload.plan, {
        anchorX,
        anchorY,
        sourceNodeId: anchorNodeId,
        flowProjectId,
        existingCharacters: characters,
        includeCharacters: payload.plan.characters.length > 0,
        includeVoiceover: Boolean(payload.plan.voiceoverText.trim()),
        directorSpec: payload.directorSpec,
      });

      const mergedNodes = autoLayoutCanvasGraph(
        [...nextNodes, ...sub.nodes],
        [...nextEdges, ...sub.edges]
      );
      const mergedEdges = [...nextEdges, ...sub.edges];

      setRawNodes(mergedNodes);
      setRawEdges(mergedEdges);
      scheduleSave();
      setTimeout(() => void fitView({ padding: 0.16, duration: 400 }), 120);

      toast.success(
        `已拆解爆款并生成 ${payload.plan.shots.length} 镜复刻工作流（共 +${sub.nodes.length} 节点）`
      );
    },
    [characters, fitView, flowProjectId, pushHistory, scheduleSave]
  );

  const handleAddNode = useCallback(
    (type: CanvasNodeType) => {
      pushHistory();
      const center = screenToFlowPosition({
        x: window.innerWidth * 0.45,
        y: window.innerHeight * 0.45,
      });
      const offset = (rawNodesRef.current.length % 5) * 24;
      const newId = `${type}-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 5)}`;
      const baseData = createDefaultCanvasNodeData(type, 'zh');
      const nodeData =
        type === 'video' && (runtimeMode === 'local-cli' || videoEngine === 'comfyui')
          ? normalizeCanvasNodeData(type, {
              ...baseData,
              title: '视频 · MiniMax H3',
              subtitle: 'ComfyUI · MiniMax H3',
              model: 'comfyui-video',
              maxCredits: 0,
              ...normalizeCanvasVideoSettingsForModel({
                model: 'comfyui-video',
                resolution: '720p',
                aspectRatio: '16:9',
                duration: '8',
              }),
            })
          : type === 'image' && runtimeMode === 'local-cli'
            ? localImageProvider === 'flow'
              ? normalizeCanvasNodeData(type, {
                  ...baseData,
                  title: '关键帧 · Nano Banana 3',
                  subtitle: 'Flow MCP · Nano Banana 3',
                  model: 'gflow-nano-banana-3',
                  costCredits: 0,
                })
              : normalizeCanvasNodeData(type, {
                  ...baseData,
                  title:
                    localImageProvider === 'agy' ? '关键帧 · AGY 生图' : '关键帧 · Codex 生图',
                  subtitle:
                    localImageProvider === 'agy'
                      ? 'Antigravity CLI · Nano Banana'
                      : 'Codex CLI · image_gen',
                  model: localImageProvider === 'agy' ? 'agy-image' : 'codex-image',
                  costCredits: 0,
                })
            : type === 'audio' && runtimeMode === 'local-cli'
              ? normalizeCanvasNodeData(type, {
                  ...baseData,
                  title: '旁白配音（本地 Edge TTS）',
                  subtitle: '本地配音（免 Flow）',
                  model: 'local-edge-tts',
                  costCredits: 0,
                })
              : baseData;
      const newNode: SerializedCanvasNode = {
        id: newId,
        type,
        position: {
          x: Math.round(center.x - 136 + offset),
          y: Math.round(center.y - 90 + offset),
        },
        data: nodeData,
      };
      setRawNodes((prev) => [...prev, newNode]);
      setSelectedNodeId(newId);
      setInspectorOpen(true);
      scheduleSave();
    },
    [localImageProvider, pushHistory, runtimeMode, scheduleSave, screenToFlowPosition, videoEngine]
  );

  const handleOpenOutputFolder = useCallback(async () => {
    try {
      const res = await fetch(`/api/canvas/${initialCanvas.id}/open-output`, {
        method: 'POST',
      });
      const json = await res.json();
      if (json.code === 0 && json.data?.folderName) {
        setOutputFolder(json.data.folderName);
        toast.success(`已打开产物目录：output/${json.data.folderName}`);
      } else {
        throw new Error(json.message || '打开目录失败');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '打开产物目录失败');
    }
  }, [initialCanvas.id]);

  const handleApplyLocalCliToCanvas = useCallback(() => {
    const targetImgModel = getDefaultImageModelForMode('local-cli', localImageProvider);
    let changed = 0;
    pushHistory();
    setRawNodes((prev) =>
      prev.map((node) => {
        const d = normalizeCanvasNodeData(node.type, node.data);
        if (d.nodeType === 'image' && d.inputMode !== 'upload' && d.model !== targetImgModel) {
          changed += 1;
          return {
            ...node,
            data: normalizeCanvasNodeData('image', {
              ...(node.data || {}),
              title: syncImageTextForMode(d.title, 'local-cli', localImageProvider),
              model: targetImgModel,
              costCredits: 0,
            }),
          };
        }
        if (
          d.nodeType === 'video' &&
          d.inputMode !== 'upload' &&
          d.model !== 'gflow-video-assemble' &&
          d.referenceMode !== 'video_assemble' &&
          d.model !== 'comfyui-video'
        ) {
          changed += 1;
          return {
            ...node,
            data: normalizeCanvasNodeData('video', {
              ...(node.data || {}),
              model: 'comfyui-video',
              maxCredits: 0,
              title: syncVideoTextForEngine(d.title, 'comfyui'),
            }),
          };
        }
        if (d.nodeType === 'audio' && d.inputMode !== 'upload' && d.model !== 'local-edge-tts') {
          changed += 1;
          return {
            ...node,
            data: normalizeCanvasNodeData('audio', {
              ...(node.data || {}),
              model: 'local-edge-tts',
              costCredits: 0,
            }),
          };
        }
        return node;
      })
    );
    if (changed > 0) {
      scheduleSave();
      toast.success(
        localImageProvider === 'flow'
          ? `已将 ${changed} 个节点切换为 Flow MCP 生图 + MiniMax H3`
          : `已将 ${changed} 个节点切换为纯本地 CLI + MiniMax H3`
      );
    } else {
      toast.info(
        localImageProvider === 'flow'
          ? '当前画布所有节点已是 Flow MCP 生图 + MiniMax H3 配置'
          : '当前画布所有节点已是纯本地配置'
      );
    }
  }, [localImageProvider, pushHistory, scheduleSave]);

  const handleSwitchCanvasVideoEngine = useCallback(
    (target: 'gflow' | 'comfyui') => {
      const targetModel =
        target === 'comfyui' ? 'comfyui-video' : 'gflow-omni-1.2-flash';
      let changed = 0;
      pushHistory();
      setRawNodes((prev) =>
        prev.map((node) => {
          if (node.type !== 'video') return node;
          const d = normalizeCanvasNodeData(node.type, node.data);
          if (
            d.nodeType !== 'video' ||
            d.inputMode === 'upload' ||
            d.model === 'gflow-video-assemble' ||
            d.referenceMode === 'video_assemble'
          ) {
            return node;
          }
          const nextTitle = syncVideoTextForEngine(d.title, target);
          const nextSubtitle = syncVideoTextForEngine(d.subtitle, target);
          const needsUpdate =
            d.model !== targetModel ||
            nextTitle !== d.title ||
            nextSubtitle !== d.subtitle;
          if (!needsUpdate) return node;
          changed += 1;
          const nextOpts = normalizeCanvasVideoSettingsForModel({
            model: targetModel,
            resolution: d.resolution,
            aspectRatio: d.aspectRatio,
            duration: d.duration,
          });
          return {
            ...node,
            data: normalizeCanvasNodeData(node.type, {
              ...(node.data || {}),
              title: nextTitle,
              subtitle: nextSubtitle,
              model: targetModel,
              ...nextOpts,
              maxCredits:
                target === 'comfyui'
                  ? 0
                  : d.maxCredits === 0
                    ? 30
                    : d.maxCredits,
            }),
          };
        })
      );
      const nextCanvasTitle = syncVideoTextForEngine(canvasTitle, target);
      if (nextCanvasTitle !== canvasTitle) {
        void fetch(`/api/canvas/${initialCanvas.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: nextCanvasTitle }),
        })
          .then((r) => r.json())
          .then((j) => {
            if (j.code === 0) setCanvasTitle(nextCanvasTitle);
          })
          .catch(() => undefined);
      }
      if (changed > 0) {
        scheduleSave();
        toast.success(
          `已将画布上 ${changed} 个 AI 视频节点切换为 ${target === 'comfyui' ? 'ComfyUI · MiniMax H3（0 积分）' : 'Google Flow Omni 1.2 Flash'}`
        );
      } else {
        toast.info('当前画布没有需要切换的视频节点');
      }
    },
    [canvasTitle, initialCanvas.id, pushHistory, scheduleSave]
  );

  const handleAddCharacterToCanvas = useCallback(
    (ch: GflowCharacter) => {
      pushHistory();
      const center = screenToFlowPosition({
        x: window.innerWidth * 0.45,
        y: window.innerHeight * 0.45,
      });
      const offset = (rawNodesRef.current.length % 5) * 24;
      const newId = `character-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 5)}`;
      const defaults = createDefaultCanvasNodeData('character', 'zh');
      const newNode: SerializedCanvasNode = {
        id: newId,
        type: 'character',
        position: {
          x: Math.round(center.x - 136 + offset),
          y: Math.round(center.y - 90 + offset),
        },
        data: {
          ...defaults,
          title: `@${ch.displayName}`,
          characterMode: 'existing',
          characterName: ch.displayName,
          entityId: ch.entityId,
          flowProjectId,
          thumbnailMediaId: ch.thumbnailMediaId,
          avatar: ch.thumbnailUrl
            ? {
                url: ch.thumbnailUrl,
                source: 'generated',
                localPath: ch.thumbnailLocalPath || null,
              }
            : null,
          voice: ch.voice || '',
          personality: ch.personality || '',
          status: 'success',
        },
      };
      setRawNodes((prev) => [...prev, newNode]);
      setSelectedNodeId(newId);
      setInspectorOpen(true);
      scheduleSave();
      toast.success(`已将角色 @${ch.displayName} 添加到画布`);
    },
    [flowProjectId, pushHistory, scheduleSave, screenToFlowPosition]
  );

  const handleProjectBound = useCallback(
    (pid: string | null, title: string | null) => {
      setFlowProjectId(pid);
      setFlowProjectTitle(title);
    },
    []
  );

  const handleGenerateCharacterTurnaround = useCallback(
    (charNodeId: string) => {
      const charNode = rawNodesRef.current.find((n) => n.id === charNodeId);
      if (!charNode || charNode.type !== 'character') return;
      const charData = normalizeCanvasNodeData(charNode.type, charNode.data);
      if (charData.nodeType !== 'character') return;

      const displayName =
        charData.characterName.trim() ||
        charData.title.replace(/^@+/, '').trim() ||
        '';
      if (!displayName && !charData.prompt.trim()) {
        toast.error('请先填写角色名称或外观描述，再生成三视图');
        return;
      }

      const turnaroundPrompt = buildCharacterTurnaroundPrompt(charData);
      const targetTitle = `@${displayName || '角色'} · 角色三视图`;

      const outgoingTargets = new Set(
        rawEdgesRef.current
          .filter((e) => e.source === charNodeId)
          .map((e) => e.target)
      );
      const existing = rawNodesRef.current.find((n) => {
        if (n.type !== 'image' || !outgoingTargets.has(n.id)) return false;
        const d = normalizeCanvasNodeData(n.type, n.data);
        return (
          d.title === targetTitle || d.title.trim().endsWith('角色三视图')
        );
      });

      pushHistory();

      if (existing) {
        const nextNodes = rawNodesRef.current.map((n) => {
          if (n.id !== existing.id) return n;
          const prevData = normalizeCanvasNodeData(n.type, n.data);
          return {
            ...n,
            data: {
              ...prevData,
              title: targetTitle,
              prompt: turnaroundPrompt,
              model: 'gflow-nano-banana-3',
              aspectRatio: '16:9',
              resolution: '2k',
              inputMode: 'generate',
              status: 'idle',
              errorMessage: null,
            },
          };
        });
        rawNodesRef.current = nextNodes;
        setRawNodes(nextNodes);
        setSelectedNodeId(existing.id);
        setInspectorOpen(true);
        flashHighlights([existing.id]);
        toast.info(`已更新「${targetTitle}」并重新生成（免积分）`);
        void handleRunNode(existing.id);
        return;
      }

      const x = charNode.position.x;
      let y = charNode.position.y + 260;
      while (
        rawNodesRef.current.some(
          (n) => Math.abs(n.position.x - x) < 280 && Math.abs(n.position.y - y) < 210
        )
      ) {
        y += 240;
      }

      const newId = `turnaround-${Date.now().toString(36)}`;
      const baseData = createDefaultCanvasNodeData('image', 'zh');
      const newNode: SerializedCanvasNode = {
        id: newId,
        type: 'image',
        position: { x, y },
        data: {
          ...baseData,
          title: targetTitle,
          prompt: turnaroundPrompt,
          model: 'gflow-nano-banana-3',
          aspectRatio: '16:9',
          resolution: '2k',
          inputMode: 'generate',
          status: 'idle',
        },
      };
      const newEdge: SerializedCanvasEdge = {
        id: `edge-${charNodeId}-${newId}`,
        source: charNodeId,
        target: newId,
      };
      const nextNodes = [...rawNodesRef.current, newNode];
      const nextEdges = [...rawEdgesRef.current, newEdge];
      rawNodesRef.current = nextNodes;
      rawEdgesRef.current = nextEdges;
      setRawNodes(nextNodes);
      setRawEdges(nextEdges);
      setSelectedNodeId(newId);
      setInspectorOpen(true);
      flashHighlights([newId]);
      toast.success(`已创建「${targetTitle}」并开始生成（免积分）`);
      void handleRunNode(newId);
    },
    [flashHighlights, handleRunNode, pushHistory]
  );

  // Backfill character node avatars automatically once project thumbnails arrive.
  useEffect(() => {
    if (characters.length === 0) return;
    const byId = new Map<string, GflowCharacter>();
    for (const ch of characters) {
      if (ch.entityId && ch.thumbnailUrl) {
        byId.set(ch.entityId, ch);
      }
    }
    if (byId.size === 0) return;
    let changed = false;
    setRawNodes((prev) =>
      prev.map((node) => {
        if (node.type !== 'character') return node;
        const normalized = normalizeCanvasNodeData('character', node.data);
        if (normalized.nodeType !== 'character') return node;
        if (normalized.avatar?.url || !normalized.entityId) return node;
        const match = byId.get(normalized.entityId);
        if (!match?.thumbnailUrl) return node;
        changed = true;
        return {
          ...node,
          data: {
            ...normalized,
            avatar: {
              url: match.thumbnailUrl,
              source: 'generated',
              localPath: match.thumbnailLocalPath || null,
            },
          },
        };
      })
    );
    if (changed) {
      scheduleSave();
    }
  }, [characters, scheduleSave]);

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      pushHistory();
      setRawNodes((prev) => prev.filter((n) => n.id !== nodeId));
      setRawEdges((prev) =>
        prev.filter((e) => e.source !== nodeId && e.target !== nodeId)
      );
      setSelectedNodeId((curr) => (curr === nodeId ? null : curr));
      scheduleSave();
    },
    [pushHistory, scheduleSave]
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      const target = rawNodesRef.current.find((n) => n.id === nodeId);
      if (!target) return;
      pushHistory();
      const newId = `${target.type}-${Date.now().toString(36)}`;
      const normalized = normalizeCanvasNodeData(target.type, target.data);
      const copy: SerializedCanvasNode = {
        ...structuredClone(target),
        id: newId,
        position: {
          x: target.position.x + 36,
          y: target.position.y + 36,
        },
        data: {
          ...normalized,
          title: `${normalized.title} 副本`,
          status: 'idle',
          errorMessage: null,
          lastRunId: null,
        },
      };
      setRawNodes((prev) => [...prev, copy]);
      setSelectedNodeId(newId);
      scheduleSave();
    },
    [pushHistory, scheduleSave]
  );

  const handleAutoLayout = useCallback(() => {
    pushHistory();
    const laidOut = autoLayoutCanvasGraph(rawNodesRef.current, rawEdgesRef.current);
    setRawNodes(laidOut);
    scheduleSave();
    setTimeout(() => {
      void fitView({ padding: 0.16, duration: 280 });
    }, 60);
    toast.success('已自动整理节点布局');
  }, [fitView, pushHistory, scheduleSave]);

  const handleUndo = useCallback(() => {
    setHistoryPast((past) => {
      if (past.length === 0) return past;
      const prevSnap = past[past.length - 1];
      setHistoryFuture((f) => [
        {
          nodes: structuredClone(rawNodesRef.current),
          edges: structuredClone(rawEdgesRef.current),
        },
        ...f.slice(0, 39),
      ]);
      setRawNodes(prevSnap.nodes);
      setRawEdges(prevSnap.edges);
      scheduleSave();
      return past.slice(0, -1);
    });
  }, [scheduleSave]);

  const handleRedo = useCallback(() => {
    setHistoryFuture((future) => {
      if (future.length === 0) return future;
      const nextSnap = future[0];
      setHistoryPast((p) => [
        ...p.slice(-39),
        {
          nodes: structuredClone(rawNodesRef.current),
          edges: structuredClone(rawEdgesRef.current),
        },
      ]);
      setRawNodes(nextSnap.nodes);
      setRawEdges(nextSnap.edges);
      scheduleSave();
      return future.slice(1);
    });
  }, [scheduleSave]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && selectedNodeId) {
        e.preventDefault();
        void handleRunNode(selectedNodeId);
        return;
      }

      if (isEditing) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }

      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedNodeId
      ) {
        e.preventDefault();
        handleDeleteNode(selectedNodeId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDeleteNode, handleRedo, handleRunNode, handleUndo, selectedNodeId]);

  // Sync rawNodes / rawEdges into React Flow presentation nodes / edges
  useEffect(() => {
    setRfNodes(
      rawNodes.map((n) => ({
        id: n.id,
        type: n.type,
        position: n.position,
        selected: n.id === selectedNodeId,
        data: {
          nodeData: normalizeCanvasNodeData(n.type, n.data),
          isExecuting: Boolean(executingNodeIds[n.id]),
          isHighlighted: Boolean(highlightedNodeIds[n.id]),
          comfyProgress: comfyNodeProgress[n.id] ?? null,
          onRunNode: (id: string) => void handleRunNode(id),
          onCancelNode: (id: string) => void handleCancelNode(id),
          onGenerateTurnaround: handleGenerateCharacterTurnaround,
          onPreviewMedia: setLightboxMedia,
        } satisfies StudioNodeRuntimeData,
      }))
    );
  }, [
    comfyNodeProgress,
    executingNodeIds,
    handleCancelNode,
    handleGenerateCharacterTurnaround,
    handleRunNode,
    highlightedNodeIds,
    rawNodes,
    selectedNodeId,
    setRfNodes,
  ]);

  useEffect(() => {
    setRfEdges(
      rawEdges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle || 'right',
        targetHandle: e.targetHandle || 'left',
        type: 'default',
        data: { onDeleteEdge: handleDeleteEdge },
      }))
    );
  }, [handleDeleteEdge, rawEdges, setRfEdges]);

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      if (connection.source === connection.target) return;
      pushHistory();
      const newEdge: SerializedCanvasEdge = {
        id: `e-${connection.source}-${connection.target}-${Date.now().toString(36)}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle || 'right',
        targetHandle: connection.targetHandle || 'left',
        type: 'default',
      };
      setRawEdges((prev) => {
        const exists = prev.some(
          (e) =>
            e.source === newEdge.source &&
            e.target === newEdge.target &&
            (e.targetHandle || 'left') === (newEdge.targetHandle || 'left')
        );
        if (exists) return prev;
        return [...prev, newEdge];
      });
      scheduleSave();
    },
    [pushHistory, scheduleSave]
  );

  const handleRenameCanvas = useCallback(
    async (nextTitle: string) => {
      try {
        const res = await fetch(`/api/canvas/${initialCanvas.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: nextTitle }),
        });
        const json = await res.json();
        if (json.code !== 0) {
          throw new Error(json.message || '重命名失败');
        }
        setCanvasTitle(nextTitle);
        toast.success('已重命名画布');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '重命名失败');
      }
    },
    [initialCanvas.id]
  );

  const handleExportJson = useCallback(async () => {
    try {
      await persistGraph();
      await exportCanvasToJson(initialCanvas.id);
      toast.success('已导出 JSON');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出失败');
    }
  }, [initialCanvas.id, persistGraph]);

  const handleImportJson = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      try {
        const result = await importCanvasFromJsonFile(file);
        toast.success(`已导入：${result.title}`);
        router.push(`/canvas/${result.canvasId}`);
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '导入失败');
      }
    },
    [router]
  );

  const selectedNode = useMemo(
    () => rawNodes.find((n) => n.id === selectedNodeId) || null,
    [rawNodes, selectedNodeId]
  );

  const selectedNodeData = useMemo(
    () =>
      selectedNode
        ? normalizeCanvasNodeData(selectedNode.type, selectedNode.data)
        : null,
    [selectedNode]
  );

  const upstreamBadges = useMemo(
    () =>
      selectedNodeId
        ? computeUpstreamInputBadges(rawNodes, rawEdges, selectedNodeId)
        : [],
    [rawEdges, rawNodes, selectedNodeId]
  );

  const nodeCounts = useMemo(() => {
    const counts: Record<CanvasNodeType, number> = {
      note: 0,
      text: 0,
      character: 0,
      image: 0,
      video: 0,
      audio: 0,
    };
    for (const n of rawNodes) {
      counts[n.type] += 1;
    }
    return counts;
  }, [rawNodes]);

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-[#f4f6f9] text-slate-900">
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => void handleImportJson(e)}
      />

      <StudioTopbar
        canvasId={initialCanvas.id}
        canvasTitle={canvasTitle}
        saveState={saveState}
        canUndo={historyPast.length > 0}
        canRedo={historyFuture.length > 0}
        inspectorOpen={inspectorOpen}
        flowProjectId={flowProjectId}
        flowProjectTitle={flowProjectTitle}
        onRenameCanvas={(title) => void handleRenameCanvas(title)}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onAutoLayout={handleAutoLayout}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        onExportJson={() => void handleExportJson()}
        onImportJsonClick={() => importInputRef.current?.click()}
        onProjectBound={handleProjectBound}
        onCharactersChange={setCharacters}
        onAddCharacterToCanvas={handleAddCharacterToCanvas}
        refreshCharactersTrigger={charRefreshReq}
        pipelineState={queueSummary}
        pendingCount={pendingPipelinePlan.totalRunnable}
        pendingEstimatedCredits={pendingPipelinePlan.estimatedMaxCredits}
        onRunPipeline={(mode) => handleStartPipeline(mode)}
        onToggleQueuePanel={() => setQueueOpen((v) => !v)}
        aiPanelOpen={aiPanelOpen}
        onToggleAiPanel={() => setAiPanelOpen((v) => !v)}
        videoEngine={videoEngine}
        runtimeMode={runtimeMode}
        localCliProvider={localCliProvider}
        localImageProvider={localImageProvider}
        comfyuiQualityMode={comfyuiQualityMode}
        outputFolder={outputFolder}
        onOpenOutputFolder={() => void handleOpenOutputFolder()}
        onApplyLocalCliToCanvas={handleApplyLocalCliToCanvas}
        onSwitchCanvasVideoEngine={handleSwitchCanvasVideoEngine}
        onSettingsSaved={(saved) => {
          if (saved) {
            setRuntimeMode(saved.runtimeMode);
            setLocalCliProvider(saved.localCliProvider);
            setLocalImageProvider(saved.localImageProvider);
            setComfyuiQualityMode(saved.comfyuiQualityMode === 'high' ? 'high' : 'turbo');
          }
          if (
            saved?.videoEngine &&
            saved.videoEngine !== videoEngineRef.current
          ) {
            videoEngineRef.current = saved.videoEngine;
            setVideoEngine(saved.videoEngine);
            handleSwitchCanvasVideoEngine(saved.videoEngine);
          }
          void fetchAgyModels(true);
          void fetchCodexModels();
          void fetchVideoEngine();
          setComfyMonitorReconnectKey((k) => k + 1);
        }}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Slim 44px Left Tool Rail */}
        <nav
          aria-label="添加节点"
          className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-slate-200 bg-white py-1.5"
        >
          <button
            type="button"
            aria-label="打开或收起 AI 导演面板"
            aria-pressed={aiPanelOpen}
            title="AI 导演对话"
            onClick={() => setAiPanelOpen((v) => !v)}
            className={`inline-flex size-7 items-center justify-center rounded-md border transition ${
              aiPanelOpen
                ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                : 'border-transparent text-indigo-600 hover:border-indigo-200 hover:bg-indigo-50'
            }`}
          >
            <Sparkles className="size-4" aria-hidden="true" />
          </button>

          <div className="my-1 h-px w-5 bg-slate-200" aria-hidden="true" />

          {RAIL_NODE_TYPES.map((type) => {
            const meta = NODE_TYPE_META[type];
            return (
              <button
                key={type}
                type="button"
                aria-label={`添加${meta.label}`}
                title={`添加${meta.label}`}
                onClick={() => handleAddNode(type)}
                className="inline-flex size-7 items-center justify-center rounded-md border border-transparent text-slate-600 transition hover:border-slate-200 hover:bg-slate-100 hover:text-slate-900"
              >
                <RailIcon type={type} />
              </button>
            );
          })}

          <div className="my-1 h-px w-5 bg-slate-200" aria-hidden="true" />

          <button
            type="button"
            aria-label="自动整理布局"
            title="自动整理布局"
            onClick={handleAutoLayout}
            className="inline-flex size-7 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <LayoutGrid className="size-3.5" aria-hidden="true" />
          </button>
        </nav>

        <StudioAiPanel
          open={aiPanelOpen}
          canvasId={initialCanvas.id}
          canvasTitle={canvasTitle}
          selectedNodeId={selectedNodeId}
          selectedNodeTitle={selectedNodeData?.title || null}
          characters={characters}
          agyModels={agyModels}
          agyDefaultModel={agyDefaultModel}
          codexModels={codexModels}
          codexDefaultModel={codexDefaultModel}
          runtimeMode={runtimeMode}
          localCliProvider={localCliProvider}
          outputFolder={outputFolder}
          onOpenOutputFolder={() => void handleOpenOutputFolder()}
          pendingCount={pendingPipelinePlan.totalRunnable}
          queuedPrompt={aiQueuedPrompt}
          getCurrentGraph={() =>
            toSerializableGraph(
              rawNodesRef.current,
              rawEdgesRef.current,
              getViewport()
            )
          }
          onExecuteActions={handleExecuteAgentActions}
          onSelectNode={(id) => {
            setSelectedNodeId(id);
            setInspectorOpen(true);
          }}
          onRunPending={() => handleStartPipeline('pending')}
          onUndo={handleUndo}
          onClose={() => setAiPanelOpen(false)}
        />

        {/* Center Light-Mode Canvas */}
        <main className="relative min-w-0 flex-1 bg-[#f4f6f9]">
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={handleConnect}
            onNodeDragStop={(_evt, dragged) => {
              pushHistory();
              setRawNodes((prev) =>
                prev.map((n) =>
                  n.id === dragged.id
                    ? {
                        ...n,
                        position: {
                          x: Math.round(dragged.position.x),
                          y: Math.round(dragged.position.y),
                        },
                      }
                    : n
                )
              );
              scheduleSave();
            }}
            onNodeClick={(_evt, node) => {
              setSelectedNodeId(node.id);
              setInspectorOpen(true);
            }}
            onPaneClick={() => setSelectedNodeId(null)}
            onMoveEnd={(_evt, vp) => {
              setZoomPercent(Math.round(vp.zoom * 100));
            }}
            defaultViewport={initialCanvas.graph.viewport || { x: 40, y: 40, zoom: 0.9 }}
            fitView={initialCanvas.graph.nodes.length > 0}
            fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
            minZoom={0.25}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
            deleteKeyCode={null}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={20}
              size={1.25}
              color="#cbd5e1"
            />
            {showMinimap ? (
              <MiniMap
                position="bottom-right"
                pannable
                zoomable
                nodeColor={(node) => {
                  switch (node.type) {
                    case 'note':
                      return '#f59e0b';
                    case 'character':
                      return '#8b5cf6';
                    case 'image':
                      return '#10b981';
                    case 'video':
                      return '#4f46e5';
                    case 'audio':
                      return '#f43f5e';
                    default:
                      return '#64748b';
                  }
                }}
              />
            ) : null}
          </ReactFlow>

          {/* Compact Bottom-Left Floating Zoom Bar */}
          <div className="pointer-events-auto absolute bottom-3 left-3 z-10 flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white/95 p-0.5 shadow-sm backdrop-blur">
            <button
              type="button"
              aria-label="缩小"
              onClick={() => {
                void zoomOut({ duration: 150 });
                setTimeout(() => setZoomPercent(Math.round(getZoom() * 100)), 170);
              }}
              className="inline-flex size-7 items-center justify-center rounded-md text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
            >
              <Minus className="size-3.5" aria-hidden="true" />
            </button>
            <span className="min-w-[44px] text-center text-[11px] font-medium text-slate-700 tabular-nums">
              {zoomPercent}%
            </span>
            <button
              type="button"
              aria-label="放大"
              onClick={() => {
                void zoomIn({ duration: 150 });
                setTimeout(() => setZoomPercent(Math.round(getZoom() * 100)), 170);
              }}
              className="inline-flex size-7 items-center justify-center rounded-md text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
            >
              <Plus className="size-3.5" aria-hidden="true" />
            </button>
            <span className="mx-0.5 h-4 w-px bg-slate-200" aria-hidden="true" />
            <button
              type="button"
              aria-label="适配画面"
              title="适配画面"
              onClick={() => {
                void fitView({ padding: 0.18, maxZoom: 1, duration: 240 });
                setTimeout(() => setZoomPercent(Math.round(getZoom() * 100)), 260);
              }}
              className="inline-flex size-7 items-center justify-center rounded-md text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
            >
              <Maximize2 className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={showMinimap ? '隐藏小地图' : '显示小地图'}
              aria-pressed={showMinimap}
              title={showMinimap ? '隐藏小地图' : '显示小地图'}
              onClick={() => setShowMinimap((v) => !v)}
              className={`inline-flex size-7 items-center justify-center rounded-md transition ${
                showMinimap
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <MapIcon className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          <StudioComfyHud
            enabled={videoEngine === 'comfyui' || hasComfyVideoNode}
            canvasId={initialCanvas.id}
            reconnectKey={comfyMonitorReconnectKey}
            onSnapshotChange={handleComfySnapshot}
          />

          <StudioQueuePanel
            open={queueOpen}
            status={queueStatus}
            items={queueItems}
            currentIndex={queueIndex}
            onClose={() => setQueueOpen(false)}
            onPause={() => {
              queuePauseRef.current = true;
              toast.info('将在当前节点完成后暂停…');
            }}
            onResume={() => {
              void runQueueFromIndex(queueItemsRef.current, queueIndex);
            }}
            onRetryCurrent={() => {
              void runQueueFromIndex(queueItemsRef.current, queueIndex);
            }}
            onSkipCurrent={() => {
              const skippedItems = queueItemsRef.current.map((it, idx) =>
                idx === queueIndex
                  ? { ...it, status: 'skipped' as const, skipReason: '已跳过' }
                  : it
              );
              setQueueItems(skippedItems);
              void runQueueFromIndex(skippedItems, queueIndex + 1);
            }}
            onStop={() => {
              queueCancelRef.current = true;
              const activeNodeIds = [...queueActiveRunsRef.current.keys()];
              const activeBatchId = queueActiveBatchIdRef.current;
              if (activeBatchId) {
                void fetch(
                  `/api/canvas/${initialCanvas.id}/nodes/batch-images?batchId=${encodeURIComponent(activeBatchId)}`,
                  { method: 'DELETE' }
                ).catch(() => undefined);
              }
              for (const nid of activeNodeIds) {
                void handleCancelNode(nid);
              }
              if (activeNodeIds.length === 0 && !activeBatchId) {
                setQueueStatus('idle');
              }
            }}
            onRunPending={() => handleStartPipeline('pending')}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              setInspectorOpen(true);
            }}
            repairingNodeId={repairingNodeId}
            onRepairCurrentPrompt={(nodeId, autoRetry) =>
              void handleRepairNodePromptFromError(
                nodeId,
                autoRetry ? { retryMode: 'queue' } : undefined
              )
            }
          />
        </main>

        {/* Docked Right Inspector (332px, zero canvas overlap) */}
        {inspectorOpen ? (
          <StudioInspector
            selectedNodeId={selectedNodeId}
            selectedNodeData={selectedNodeData}
            upstreamBadges={upstreamBadges}
            characters={characters}
            agyModels={agyModels}
            agyAvailable={agyAvailable}
            agyDefaultModel={agyDefaultModel}
            agyLoading={agyLoading}
            onRefreshAgyModels={() => void fetchAgyModels(true)}
            nodeCounts={nodeCounts}
            flowProjectId={flowProjectId}
            flowProjectTitle={flowProjectTitle}
            runtimeMode={runtimeMode}
            localImageProvider={localImageProvider}
            onRefreshCharacters={(syncThumbnails) =>
              setCharRefreshReq((r) => ({
                seq: r.seq + 1,
                syncThumbnails: Boolean(syncThumbnails),
              }))
            }
            downstreamCount={selectedDownstreamCount}
            isPipelineRunning={queueStatus === 'running'}
            onRunDownstream={(id) => handleStartPipeline('downstream', id)}
            onGenerateCharacterTurnaround={handleGenerateCharacterTurnaround}
            onOpenStoryboardForNode={(id, initialText) => {
              const node = rawNodesRef.current.find((n) => n.id === id);
              const normalized = node
                ? normalizeCanvasNodeData(node.type, node.data)
                : null;
              const title = normalized?.title || '该节点';
              const spec =
                normalized?.nodeType === 'note' ? normalized.directorSpec : undefined;
              const specHint = spec
                ? `全局规格：画幅 ${spec.aspectRatio}，关键帧 ${spec.imageResolution}，视频 ${spec.videoResolution}。`
                : '';
              setAiPanelOpen(true);
              setAiQueuedPrompt({
                id: Date.now(),
                text: `请基于节点「${title}」（ID: ${id}）的内容拆解为 4 镜头分镜画布（使用 expand_storyboard，sourceNodeId 设为 "${id}"），包含角色、关键帧、视频、旁白和拼接，先不要运行。${specHint}\n\n${initialText.slice(0, 600)}`,
                autoSend: true,
              });
            }}
            onApplyDirectorSpec={handleApplyDirectorSpec}
            onApplyViralClone={handleApplyViralClone}
            onOpenStoryboardDialog={() => {
              setAiPanelOpen(true);
              setAiQueuedPrompt({
                id: Date.now(),
                text: '帮我创作一部 4 镜头的短片，主题是：',
                autoSend: false,
              });
            }}
            isExecuting={Boolean(
              selectedNodeId && executingNodeIds[selectedNodeId]
            )}
            repairingNodeId={repairingNodeId}
            onRepairNodePrompt={(nodeId, options) =>
              void handleRepairNodePromptFromError(nodeId, options)
            }
            onUpdateNode={handleUpdateNode}
            onDeleteNode={handleDeleteNode}
            onDuplicateNode={handleDuplicateNode}
            onAddNode={handleAddNode}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              if (id) setInspectorOpen(true);
            }}
            onRunNode={(id) => void handleRunNode(id)}
            onCancelNode={(id) => void handleCancelNode(id)}
            onPreviewMedia={setLightboxMedia}
          />
        ) : null}
      </div>

      {/* Light-Mode Fullscreen Media Lightbox */}
      <Dialog
        open={Boolean(lightboxMedia)}
        onOpenChange={(open) => {
          if (!open) setLightboxMedia(null);
        }}
      >
        <DialogContent className="gap-0 overflow-hidden border-slate-200 bg-white p-0 text-slate-900 sm:max-w-4xl">
          <DialogHeader className="border-b border-slate-100 px-4 py-2.5 pr-10 text-left">
            <DialogTitle className="text-[13px] font-semibold text-slate-900">
              {lightboxMedia?.title || '媒体预览'}
            </DialogTitle>
          </DialogHeader>
          {lightboxMedia ? (
            <div className="p-3">
              <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                {lightboxMedia.kind === 'image' ? (
                  <img
                    src={lightboxMedia.url}
                    alt={lightboxMedia.title}
                    className="max-h-[75dvh] w-full object-contain"
                  />
                ) : (
                  <video
                    src={lightboxMedia.url}
                    controls
                    autoPlay
                    className="max-h-[75dvh] w-full"
                  />
                )}
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function StudioWorkspace({
  initialCanvas,
}: {
  initialCanvas: CanvasDocumentRecord;
}) {
  return (
    <ReactFlowProvider>
      <StudioWorkspaceInner initialCanvas={initialCanvas} />
    </ReactFlowProvider>
  );
}
