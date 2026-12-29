import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import {
  composeAgyCanvasPrompt,
  listAgyModels,
  normalizeAgyModelForExecution,
  runAgyPrintSync,
} from '@/lib/agy/client';
import {
  getCanvasTemplateById,
  listCanvasTemplateSummaries,
} from '@/lib/canvas-templates';
import { GflowClient } from '@/lib/gflow/client';
import { DEFAULT_PROVIDER_SETTINGS } from '@/lib/provider-settings';
import { importLocalFileIntoMediaDir } from '@/lib/storage/local';
import type { ProviderSettings } from '@/lib/types';
import { computePipelineExecutionPlan } from '@/shared/lib/canvas/pipeline';
import {
  buildStoryboardCanvasSubgraph,
  buildStoryboardSystemPrompt,
  parseStoryboardPlanJson,
} from '@/shared/lib/canvas/storyboard';
import {
  createDefaultCanvasNodeData,
  type CanvasNodeData,
  type CanvasNodeMedia,
  type CanvasNodeType,
  type CanvasVideoReferenceMode,
} from '@/shared/lib/canvas/types';
import {
  createLocalCanvasDocument,
  deleteLocalCanvasDocument,
  findLocalCanvasDocumentById,
  findLocalCanvasRun,
  listLocalCanvasDocuments,
  updateLocalCanvasDocumentGraph,
  updateLocalCanvasDocumentMeta,
} from '@/shared/models/local-canvas-store';
import {
  cancelLocalCanvasNodeRun,
  executeLocalCanvasNode,
  queryLocalCanvasNodeRun,
} from '@/shared/services/canvas/local-canvas-runner';

export interface StudioToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, z.ZodTypeAny>;
  jsonSchema: Record<string, unknown>;
  handler: (
    args: Record<string, unknown>,
    settings?: ProviderSettings
  ) => Promise<Record<string, unknown>>;
}

function getEffectiveSettings(settings?: ProviderSettings): ProviderSettings {
  return settings || DEFAULT_PROVIDER_SETTINGS;
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const STUDIO_MCP_TOOLS: StudioToolDefinition[] = [
  {
    name: 'studio_list_canvases',
    description: 'List all local video workflow canvases in Google Flow Video Studio.',
    inputSchema: {},
    jsonSchema: { type: 'object', properties: {} },
    handler: async () => {
      const canvases = await listLocalCanvasDocuments();
      return { canvases };
    },
  },
  {
    name: 'studio_get_canvas',
    description: 'Read a canvas document including its nodes, edges, and bound Flow projectId.',
    inputSchema: {
      canvasId: z.string().min(1),
    },
    jsonSchema: {
      type: 'object',
      properties: { canvasId: { type: 'string' } },
      required: ['canvasId'],
    },
    handler: async (args) => {
      const canvasId = String(args.canvasId || '').trim();
      const canvas = await findLocalCanvasDocumentById(canvasId);
      if (!canvas) {
        throw new Error(`Canvas not found: ${canvasId}`);
      }
      return { canvas };
    },
  },
  {
    name: 'studio_list_templates',
    description: 'List built-in Google Flow video workflow templates.',
    inputSchema: {},
    jsonSchema: { type: 'object', properties: {} },
    handler: async () => {
      return { templates: listCanvasTemplateSummaries() };
    },
  },
  {
    name: 'studio_create_canvas',
    description:
      'Create a new video studio canvas, optionally initialized from a templateId and bound to a Google Flow projectId.',
    inputSchema: {
      title: z.string().min(1).optional(),
      templateId: z.string().optional(),
      flowProjectId: z.string().optional(),
      flowProjectTitle: z.string().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        templateId: { type: 'string' },
        flowProjectId: { type: 'string' },
        flowProjectTitle: { type: 'string' },
      },
    },
    handler: async (args) => {
      const templateId =
        typeof args.templateId === 'string' ? args.templateId.trim() : '';
      const template = templateId ? getCanvasTemplateById(templateId) : null;
      if (templateId && !template) {
        throw new Error(`Template not found: ${templateId}`);
      }
      const title =
        (typeof args.title === 'string' && args.title.trim()) ||
        template?.nameZh ||
        '未命名视频画布';
      const canvas = await createLocalCanvasDocument(title, {
        graph: template ? template.buildGraph() : undefined,
        flowProjectId:
          typeof args.flowProjectId === 'string' ? args.flowProjectId : null,
        flowProjectTitle:
          typeof args.flowProjectTitle === 'string'
            ? args.flowProjectTitle
            : null,
      });
      return { canvas };
    },
  },
  {
    name: 'studio_delete_canvas',
    description: 'Delete a canvas by ID.',
    inputSchema: {
      canvasId: z.string().min(1),
    },
    jsonSchema: {
      type: 'object',
      properties: { canvasId: { type: 'string' } },
      required: ['canvasId'],
    },
    handler: async (args) => {
      const canvasId = String(args.canvasId || '').trim();
      const deleted = await deleteLocalCanvasDocument(canvasId);
      if (!deleted) {
        throw new Error(`Canvas not found: ${canvasId}`);
      }
      return { canvasId, deleted: true };
    },
  },
  {
    name: 'studio_bind_flow_project',
    description: 'Bind or unbind a Google Flow projectId on a canvas.',
    inputSchema: {
      canvasId: z.string().min(1),
      flowProjectId: z.string().nullable(),
      flowProjectTitle: z.string().nullable().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        flowProjectId: { type: ['string', 'null'] },
        flowProjectTitle: { type: ['string', 'null'] },
      },
      required: ['canvasId', 'flowProjectId'],
    },
    handler: async (args) => {
      const canvas = await updateLocalCanvasDocumentMeta(
        String(args.canvasId || ''),
        {
          flowProjectId:
            typeof args.flowProjectId === 'string' ? args.flowProjectId : null,
          flowProjectTitle:
            typeof args.flowProjectTitle === 'string'
              ? args.flowProjectTitle
              : null,
        }
      );
      if (!canvas) {
        throw new Error(`Canvas not found: ${args.canvasId}`);
      }
      return { canvas };
    },
  },
  {
    name: 'studio_upsert_node',
    description:
      'Create or update a node (note/text/character/image/video/audio) on a canvas. Supports importing a local media file path (or avatar for character nodes).',
    inputSchema: {
      canvasId: z.string().min(1),
      nodeId: z.string().optional(),
      nodeType: z.enum(['note', 'text', 'character', 'image', 'video', 'audio']),
      title: z.string().optional(),
      prompt: z.string().optional(),
      noteText: z.string().optional(),
      characterName: z.string().optional(),
      characterMode: z.enum(['existing', 'create']).optional(),
      entityId: z.string().optional(),
      bodyPrompt: z.string().optional(),
      personality: z.string().optional(),
      model: z.string().optional(),
      positionX: z.number().optional(),
      positionY: z.number().optional(),
      aspectRatio: z.string().optional(),
      duration: z.string().optional(),
      resolution: z.string().optional(),
      referenceMode: z
        .enum([
          'auto',
          'first_frame',
          'first_last_frames',
          'omni_reference',
          'video_edit',
          'video_extend',
          'video_assemble',
        ])
        .optional(),
      maxCredits: z.number().min(0).max(500).optional(),
      voice: z.string().optional(),
      localMediaPath: z.string().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        nodeId: { type: 'string' },
        nodeType: {
          type: 'string',
          enum: ['note', 'text', 'character', 'image', 'video', 'audio'],
        },
        title: { type: 'string' },
        prompt: { type: 'string' },
        noteText: { type: 'string' },
        characterName: { type: 'string' },
        characterMode: { type: 'string', enum: ['existing', 'create'] },
        entityId: { type: 'string' },
        bodyPrompt: { type: 'string' },
        personality: { type: 'string' },
        model: { type: 'string' },
        positionX: { type: 'number' },
        positionY: { type: 'number' },
        aspectRatio: { type: 'string' },
        duration: { type: 'string' },
        resolution: { type: 'string' },
        referenceMode: {
          type: 'string',
          enum: [
            'auto',
            'first_frame',
            'first_last_frames',
            'omni_reference',
            'video_edit',
            'video_extend',
            'video_assemble',
          ],
        },
        maxCredits: { type: 'number' },
        voice: { type: 'string' },
        localMediaPath: { type: 'string' },
      },
      required: ['canvasId', 'nodeType'],
    },
    handler: async (args) => {
      const canvasId = String(args.canvasId || '').trim();
      const canvas = await findLocalCanvasDocumentById(canvasId);
      if (!canvas) {
        throw new Error(`Canvas not found: ${canvasId}`);
      }

      const nodeType = args.nodeType as CanvasNodeType;
      const nodeId =
        (typeof args.nodeId === 'string' && args.nodeId.trim()) ||
        `${nodeType}-${randomUUID().slice(0, 8)}`;

      let importedMedia: CanvasNodeMedia | null = null;
      if (typeof args.localMediaPath === 'string' && args.localMediaPath.trim()) {
        const imported = await importLocalFileIntoMediaDir(
          args.localMediaPath.trim()
        );
        importedMedia = {
          url: imported.url,
          source: 'uploaded',
          assetId: imported.key,
          mimeType: imported.mimeType,
          size: imported.size,
          localPath: imported.absPath,
        };
      }

      const existingIdx = canvas.graph.nodes.findIndex((n) => n.id === nodeId);
      const baseData =
        existingIdx >= 0
          ? ({ ...(canvas.graph.nodes[existingIdx].data || {}) } as Record<
              string,
              unknown
            >)
          : ({ ...createDefaultCanvasNodeData(nodeType, 'zh') } as Record<
              string,
              unknown
            >);

      if (typeof args.title === 'string') baseData.title = args.title;
      if (typeof args.prompt === 'string') baseData.prompt = args.prompt;
      if (typeof args.model === 'string') baseData.model = args.model;
      if (nodeType === 'note' && typeof args.noteText === 'string') {
        baseData.noteHtml = `<p>${args.noteText}</p>`;
      }
      if (nodeType === 'text' && typeof args.noteText === 'string') {
        baseData.plainText = args.noteText;
      }
      if (nodeType === 'image' || nodeType === 'video') {
        if (typeof args.aspectRatio === 'string') {
          baseData.aspectRatio = args.aspectRatio;
        }
        if (typeof args.resolution === 'string') {
          baseData.resolution = args.resolution;
        }
      }
      if (nodeType === 'video') {
        if (typeof args.duration === 'string') baseData.duration = args.duration;
        if (typeof args.referenceMode === 'string') {
          baseData.referenceMode = args.referenceMode as CanvasVideoReferenceMode;
        }
        if (typeof args.maxCredits === 'number') {
          baseData.maxCredits = args.maxCredits;
        }
      }
      if (nodeType === 'character') {
        if (typeof args.characterName === 'string') {
          baseData.characterName = args.characterName;
        }
        if (args.characterMode === 'existing' || args.characterMode === 'create') {
          baseData.characterMode = args.characterMode;
        }
        if (typeof args.entityId === 'string') {
          baseData.entityId = args.entityId;
        }
        if (typeof args.bodyPrompt === 'string') {
          baseData.bodyPrompt = args.bodyPrompt;
        }
        if (typeof args.personality === 'string') {
          baseData.personality = args.personality;
        }
        if (typeof args.voice === 'string') {
          baseData.voice = args.voice;
        }
      }
      if (nodeType === 'audio' && typeof args.voice === 'string') {
        baseData.voice = args.voice;
      }

      if (importedMedia) {
        if (nodeType === 'character') {
          baseData.avatar = importedMedia;
        } else if (nodeType === 'image') {
          baseData.image = importedMedia;
          baseData.imageOutputs = [importedMedia];
          baseData.selectedImageIndex = 0;
          baseData.inputMode = 'upload';
        } else if (nodeType === 'video') {
          baseData.video = importedMedia;
          baseData.videoHistory = [importedMedia];
          baseData.selectedVideoIndex = 0;
          baseData.inputMode = 'upload';
        } else if (nodeType === 'audio') {
          baseData.audio = importedMedia;
          baseData.inputMode = 'upload';
        }
      }

      const nextNodes = [...canvas.graph.nodes];
      const nextNode = {
        id: nodeId,
        type: nodeType,
        position: {
          x:
            typeof args.positionX === 'number'
              ? args.positionX
              : existingIdx >= 0
                ? nextNodes[existingIdx].position.x
                : 80 + nextNodes.length * 360,
          y:
            typeof args.positionY === 'number'
              ? args.positionY
              : existingIdx >= 0
                ? nextNodes[existingIdx].position.y
                : 120,
        },
        data: baseData as CanvasNodeData,
      };

      if (existingIdx >= 0) {
        nextNodes[existingIdx] = nextNode;
      } else {
        nextNodes.push(nextNode);
      }

      const updated = await updateLocalCanvasDocumentGraph({
        id: canvasId,
        revision: canvas.revision,
        graph: { ...canvas.graph, nodes: nextNodes },
      });
      if (!updated || !updated.ok) {
        throw new Error('Failed to update canvas graph (revision conflict).');
      }

      return { nodeId, revision: updated.canvas.revision, node: nextNode };
    },
  },
  {
    name: 'studio_connect_nodes',
    description: 'Connect an upstream node output to a downstream node input.',
    inputSchema: {
      canvasId: z.string().min(1),
      sourceNodeId: z.string().min(1),
      targetNodeId: z.string().min(1),
      targetHandle: z.string().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        sourceNodeId: { type: 'string' },
        targetNodeId: { type: 'string' },
        targetHandle: { type: 'string' },
      },
      required: ['canvasId', 'sourceNodeId', 'targetNodeId'],
    },
    handler: async (args) => {
      const canvasId = String(args.canvasId || '').trim();
      const source = String(args.sourceNodeId || '').trim();
      const target = String(args.targetNodeId || '').trim();
      const targetHandle =
        (typeof args.targetHandle === 'string' && args.targetHandle.trim()) ||
        'left';

      const canvas = await findLocalCanvasDocumentById(canvasId);
      if (!canvas) {
        throw new Error(`Canvas not found: ${canvasId}`);
      }

      const edgeId = `e-${source}-${target}-${targetHandle}`;
      const exists = canvas.graph.edges.some(
        (e) =>
          e.source === source &&
          e.target === target &&
          (e.targetHandle || 'left') === targetHandle
      );
      if (exists) {
        return { edgeId, alreadyExists: true, revision: canvas.revision };
      }

      const updated = await updateLocalCanvasDocumentGraph({
        id: canvasId,
        revision: canvas.revision,
        graph: {
          ...canvas.graph,
          edges: [
            ...canvas.graph.edges,
            {
              id: edgeId,
              source,
              target,
              sourceHandle: 'right',
              targetHandle,
              type: 'default',
            },
          ],
        },
      });
      if (!updated || !updated.ok) {
        throw new Error('Failed to connect nodes (revision conflict).');
      }
      return { edgeId, revision: updated.canvas.revision };
    },
  },
  {
    name: 'studio_delete_node',
    description: 'Delete a node and its connected edges from a canvas.',
    inputSchema: {
      canvasId: z.string().min(1),
      nodeId: z.string().min(1),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        nodeId: { type: 'string' },
      },
      required: ['canvasId', 'nodeId'],
    },
    handler: async (args) => {
      const canvasId = String(args.canvasId || '').trim();
      const nodeId = String(args.nodeId || '').trim();
      const canvas = await findLocalCanvasDocumentById(canvasId);
      if (!canvas) {
        throw new Error(`Canvas not found: ${canvasId}`);
      }

      const nextNodes = canvas.graph.nodes.filter((n) => n.id !== nodeId);
      const nextEdges = canvas.graph.edges.filter(
        (e) => e.source !== nodeId && e.target !== nodeId
      );
      const updated = await updateLocalCanvasDocumentGraph({
        id: canvasId,
        revision: canvas.revision,
        graph: { ...canvas.graph, nodes: nextNodes, edges: nextEdges },
      });
      if (!updated || !updated.ok) {
        throw new Error('Failed to delete node (revision conflict).');
      }
      return { deleted: true, nodeId, revision: updated.canvas.revision };
    },
  },
  {
    name: 'studio_execute_node',
    description:
      'Execute a canvas node via Antigravity CLI (agy) for text/AI nodes, Google Flow (gflow CLI/MCP) for character/image/video/audio, local FFmpeg assemble, or Edge TTS. Set maxCredits=0 for quote-only safety guard.',
    inputSchema: {
      canvasId: z.string().min(1),
      nodeId: z.string().min(1),
      maxCredits: z.number().min(0).max(500).optional(),
      wait: z.boolean().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        nodeId: { type: 'string' },
        maxCredits: { type: 'number' },
        wait: { type: 'boolean' },
      },
      required: ['canvasId', 'nodeId'],
    },
    handler: async (args, settings) => {
      const canvasId = String(args.canvasId || '').trim();
      const nodeId = String(args.nodeId || '').trim();
      const canvas = await findLocalCanvasDocumentById(canvasId);
      if (!canvas) {
        throw new Error(`Canvas not found: ${canvasId}`);
      }
      const effective = getEffectiveSettings(settings);
      const result = await executeLocalCanvasNode({
        canvasId,
        nodeId,
        revision: canvas.revision,
        triggerType: 'manual',
        settings: effective,
        maxCreditsOverride:
          typeof args.maxCredits === 'number' ? args.maxCredits : undefined,
      });

      if (!args.wait || result.run.status !== 'running') {
        return result as unknown as Record<string, unknown>;
      }

      const deadline = Date.now() + 10 * 60 * 1000;
      let current = result;
      while (Date.now() < deadline && current.run.status === 'running') {
        await delay(3_000);
        const polled = await queryLocalCanvasNodeRun({
          canvasId,
          runId: current.run.id,
          settings: effective,
        });
        current = {
          run: polled.run,
          nodePatch: polled.nodePatch || current.nodePatch,
          revision: polled.revision ?? current.revision,
        };
      }
      return current as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'studio_get_run',
    description: 'Poll the status and output of a canvas node run.',
    inputSchema: {
      canvasId: z.string().min(1),
      runId: z.string().min(1),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        runId: { type: 'string' },
      },
      required: ['canvasId', 'runId'],
    },
    handler: async (args, settings) => {
      const canvasId = String(args.canvasId || '').trim();
      const runId = String(args.runId || '').trim();
      const existing = await findLocalCanvasRun({ canvasId, runId });
      if (!existing) {
        throw new Error(`Run not found: ${runId}`);
      }
      const res = await queryLocalCanvasNodeRun({
        canvasId,
        runId,
        settings: getEffectiveSettings(settings),
      });
      return res as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'studio_cancel_run',
    description: 'Cancel a queued or running node execution.',
    inputSchema: {
      canvasId: z.string().min(1),
      runId: z.string().min(1),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        runId: { type: 'string' },
      },
      required: ['canvasId', 'runId'],
    },
    handler: async (args, settings) => {
      const res = await cancelLocalCanvasNodeRun({
        canvasId: String(args.canvasId || '').trim(),
        runId: String(args.runId || '').trim(),
        settings: getEffectiveSettings(settings),
      });
      return res as unknown as Record<string, unknown>;
    },
  },
  {
    name: 'studio_gflow_status',
    description:
      'Check gflow MCP daemon & CLI health, authentication email, and optional credit balance.',
    inputSchema: {
      includeCredits: z.boolean().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: { includeCredits: { type: 'boolean' } },
    },
    handler: async (args, settings) => {
      const client = new GflowClient(getEffectiveSettings(settings));
      const status = await client.getStatus(args.includeCredits === true);
      return { status };
    },
  },
  {
    name: 'studio_gflow_projects',
    description: 'List existing Google Flow projects from the local gflow catalog.',
    inputSchema: {},
    jsonSchema: { type: 'object', properties: {} },
    handler: async (_args, settings) => {
      const client = new GflowClient(getEffectiveSettings(settings));
      const projects = await client.listProjects();
      return { projects };
    },
  },
  {
    name: 'studio_gflow_characters',
    description: 'List reusable @Character entities in a Google Flow project.',
    inputSchema: {
      projectId: z.string().min(1),
    },
    jsonSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
    },
    handler: async (args, settings) => {
      const client = new GflowClient(getEffectiveSettings(settings));
      const characters = await client.listCharacters(
        String(args.projectId || '').trim()
      );
      return { characters };
    },
  },
  {
    name: 'studio_gflow_create_character',
    description:
      'Create a reusable @Character entity inside a Google Flow project using either a local portrait imagePath or a facePrompt.',
    inputSchema: {
      projectId: z.string().min(1),
      name: z.string().min(1),
      imagePath: z.string().optional(),
      facePrompt: z.string().optional(),
      voice: z.string().optional(),
      personality: z.string().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        name: { type: 'string' },
        imagePath: { type: 'string' },
        facePrompt: { type: 'string' },
        voice: { type: 'string' },
        personality: { type: 'string' },
      },
      required: ['projectId', 'name'],
    },
    handler: async (args, settings) => {
      const client = new GflowClient(getEffectiveSettings(settings));
      const character = await client.createCharacter({
        projectId: String(args.projectId || '').trim(),
        name: String(args.name || '').trim(),
        imagePath:
          typeof args.imagePath === 'string' ? args.imagePath : null,
        facePrompt:
          typeof args.facePrompt === 'string' ? args.facePrompt : null,
        voice: typeof args.voice === 'string' ? args.voice : null,
        personality:
          typeof args.personality === 'string' ? args.personality : null,
      });
      return { character };
    },
  },
  {
    name: 'studio_agy_models',
    description:
      'List live available models from the local official Antigravity CLI (`agy models`).',
    inputSchema: {
      refresh: z.boolean().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean' },
      },
    },
    handler: async (args, settings) => {
      const effective = getEffectiveSettings(settings);
      const result = await listAgyModels({
        cliPath: effective.agyCliPath,
        forceRefresh: Boolean(args.refresh),
      });
      return {
        ...result,
        defaultModel: effective.agyDefaultModel,
      };
    },
  },
  {
    name: 'studio_agy_run',
    description:
      'Run a single non-interactive AI text/reasoning task through the local official Antigravity CLI (`agy --print=... --output-format json`).',
    inputSchema: {
      prompt: z.string().min(1),
      model: z.string().optional(),
      effort: z.string().optional(),
      contextText: z.array(z.string()).optional(),
      timeoutSec: z.number().min(15).max(600).optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        contextText: { type: 'array', items: { type: 'string' } },
        timeoutSec: { type: 'number' },
      },
      required: ['prompt'],
    },
    handler: async (args, settings) => {
      const effective = getEffectiveSettings(settings);
      const model = normalizeAgyModelForExecution(
        typeof args.model === 'string' ? args.model : '',
        effective.agyDefaultModel
      );
      const composed = composeAgyCanvasPrompt({
        prompt: String(args.prompt || ''),
        contextText: Array.isArray(args.contextText)
          ? args.contextText.map((s) => String(s || ''))
          : undefined,
      });
      const result = await runAgyPrintSync({
        cliPath: effective.agyCliPath,
        prompt: composed,
        model,
        effort: typeof args.effort === 'string' ? args.effort : undefined,
        timeoutSec:
          typeof args.timeoutSec === 'number'
            ? args.timeoutSec
            : effective.agyTimeoutSec,
      });
      return {
        text: result.text,
        model,
        conversationId: result.conversationId,
        durationSeconds: result.durationSeconds,
        usage: result.usage,
      };
    },
  },
  {
    name: 'studio_plan_pipeline',
    description:
      'Compute a deterministic topological execution plan (Run All / Pending / Downstream) for a canvas, including credit cap estimates.',
    inputSchema: {
      canvasId: z.string().min(1),
      mode: z
        .enum(['all', 'pending', 'downstream', 'downstream_pending'])
        .optional(),
      startNodeId: z.string().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        mode: {
          type: 'string',
          enum: ['all', 'pending', 'downstream', 'downstream_pending'],
        },
        startNodeId: { type: 'string' },
      },
      required: ['canvasId'],
    },
    handler: async (args) => {
      const canvasId = String(args.canvasId || '').trim();
      const canvas = await findLocalCanvasDocumentById(canvasId);
      if (!canvas) {
        throw new Error(`Canvas not found: ${canvasId}`);
      }
      const plan = computePipelineExecutionPlan(canvas.graph, {
        mode:
          args.mode === 'all' ||
          args.mode === 'pending' ||
          args.mode === 'downstream' ||
          args.mode === 'downstream_pending'
            ? args.mode
            : 'pending',
        startNodeId:
          typeof args.startNodeId === 'string' ? args.startNodeId : null,
      });
      return { canvasId, ...plan };
    },
  },
  {
    name: 'studio_expand_storyboard',
    description:
      'Use local Antigravity CLI (0 credits) to break a story idea into structured characters, keyframe images, video shots, voiceover, and FFmpeg assembly nodes on a canvas.',
    inputSchema: {
      canvasId: z.string().min(1),
      idea: z.string().min(1),
      shotCount: z.number().min(2).max(8).optional(),
      aspectRatio: z.enum(['16:9', '9:16']).optional(),
      stylePreset: z.string().optional(),
      videoModel: z.string().optional(),
      voice: z.string().optional(),
      includeCharacters: z.boolean().optional(),
      includeVoiceover: z.boolean().optional(),
    },
    jsonSchema: {
      type: 'object',
      properties: {
        canvasId: { type: 'string' },
        idea: { type: 'string' },
        shotCount: { type: 'number' },
        aspectRatio: { type: 'string', enum: ['16:9', '9:16'] },
        stylePreset: { type: 'string' },
        videoModel: { type: 'string' },
        voice: { type: 'string' },
        includeCharacters: { type: 'boolean' },
        includeVoiceover: { type: 'boolean' },
      },
      required: ['canvasId', 'idea'],
    },
    handler: async (args, settings) => {
      const canvasId = String(args.canvasId || '').trim();
      const canvas = await findLocalCanvasDocumentById(canvasId);
      if (!canvas) {
        throw new Error(`Canvas not found: ${canvasId}`);
      }
      const effective = getEffectiveSettings(settings);
      const client = new GflowClient(effective);
      const existingCharacters = canvas.flowProjectId
        ? await client
            .listCharacters(canvas.flowProjectId, { useCache: true })
            .catch(() => [])
        : [];
      const shotCount = Math.max(
        2,
        Math.min(8, Math.round(Number(args.shotCount || 5)))
      );
      const aspectRatio: '16:9' | '9:16' =
        args.aspectRatio === '9:16' ? '9:16' : '16:9';
      const prompt = buildStoryboardSystemPrompt({
        idea: String(args.idea || ''),
        shotCount,
        aspectRatio,
        stylePreset:
          typeof args.stylePreset === 'string' ? args.stylePreset : '',
        existingCharacters,
      });
      const model = normalizeAgyModelForExecution('', effective.agyDefaultModel);
      const ai = await runAgyPrintSync({
        cliPath: effective.agyCliPath,
        prompt,
        model,
        timeoutSec: Math.max(effective.agyTimeoutSec || 180, 180),
      });
      const plan = parseStoryboardPlanJson(ai.text, {
        aspectRatio,
        videoModel:
          typeof args.videoModel === 'string'
            ? args.videoModel
            : 'gflow-omni-1.2-flash',
        voice:
          typeof args.voice === 'string' ? args.voice : 'zh-CN-YunjianNeural',
        existingCharacters,
      });

      const maxY =
        canvas.graph.nodes.length > 0
          ? Math.max(...canvas.graph.nodes.map((n) => n.position.y)) + 320
          : 60;
      const sub = buildStoryboardCanvasSubgraph(plan, {
        anchorX: 60,
        anchorY: maxY,
        flowProjectId: canvas.flowProjectId,
        existingCharacters,
        includeCharacters: args.includeCharacters !== false,
        includeVoiceover: args.includeVoiceover !== false,
      });

      const updated = await updateLocalCanvasDocumentGraph({
        id: canvasId,
        revision: canvas.revision,
        graph: {
          ...canvas.graph,
          nodes: [...canvas.graph.nodes, ...sub.nodes],
          edges: [...canvas.graph.edges, ...sub.edges],
        },
      });
      if (!updated || !updated.ok) {
        throw new Error('Failed to save storyboard nodes (revision conflict).');
      }

      return {
        plan,
        createdNodeIds: sub.createdNodeIds,
        edgeCount: sub.edges.length,
        totalDurationSec: sub.totalDurationSec,
        revision: updated.canvas.revision,
      };
    },
  },
];

export function findStudioMcpTool(name: string) {
  return STUDIO_MCP_TOOLS.find((t) => t.name === name) || null;
}
