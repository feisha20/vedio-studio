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
  StickyNote,
  UserRound,
  Video,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import { StudioInspector } from '@/components/studio/studio-inspector';
import {
  autoLayoutCanvasGraph,
  computeUpstreamInputBadges,
  NODE_TYPE_META,
  toSerializableGraph,
} from '@/components/studio/studio-helpers';
import {
  StudioNodeCard,
  type StudioNodeRuntimeData,
} from '@/components/studio/studio-node-card';
import { StudioTopbar } from '@/components/studio/studio-topbar';
import { useRouter } from '@/i18n/navigation';
import type { AgyModelInfo } from '@/lib/agy/types';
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
  type CanvasDocumentRecord,
  type CanvasNodeData,
  type CanvasNodePatch,
  type CanvasNodeType,
  type SerializedCanvasEdge,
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
  const [agyModels, setAgyModels] = useState<AgyModelInfo[]>([]);
  const [agyAvailable, setAgyAvailable] = useState(false);
  const [agyDefaultModel, setAgyDefaultModel] = useState(
    'gemini-4-hydrogen-medium'
  );
  const [agyLoading, setAgyLoading] = useState(false);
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
    void fetchAgyModels(false);
  }, [fetchAgyModels]);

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
        const res = await fetch(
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
        const json = await res.json();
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
      const newNode: SerializedCanvasNode = {
        id: newId,
        type,
        position: {
          x: Math.round(center.x - 136 + offset),
          y: Math.round(center.y - 90 + offset),
        },
        data: createDefaultCanvasNodeData(type, 'zh'),
      };
      setRawNodes((prev) => [...prev, newNode]);
      setSelectedNodeId(newId);
      setInspectorOpen(true);
      scheduleSave();
    },
    [pushHistory, scheduleSave, screenToFlowPosition]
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
          onRunNode: (id: string) => void handleRunNode(id),
          onCancelNode: (id: string) => void handleCancelNode(id),
          onPreviewMedia: setLightboxMedia,
        } satisfies StudioNodeRuntimeData,
      }))
    );
  }, [
    executingNodeIds,
    handleCancelNode,
    handleRunNode,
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
        onProjectBound={(pid, title) => {
          setFlowProjectId(pid);
          setFlowProjectTitle(title);
        }}
        onCharactersChange={setCharacters}
        onAddCharacterToCanvas={handleAddCharacterToCanvas}
        refreshCharactersTrigger={charRefreshReq}
        onSettingsSaved={() => void fetchAgyModels(true)}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Slim 44px Left Tool Rail */}
        <nav
          aria-label="添加节点"
          className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-slate-200 bg-white py-1.5"
        >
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
            onRefreshCharacters={(syncThumbnails) =>
              setCharRefreshReq((r) => ({
                seq: r.seq + 1,
                syncThumbnails: Boolean(syncThumbnails),
              }))
            }
            isExecuting={Boolean(
              selectedNodeId && executingNodeIds[selectedNodeId]
            )}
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
