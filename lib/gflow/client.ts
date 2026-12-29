import {
  cacheCharacterThumbnailFromFile,
  enrichCharactersWithCachedThumbnails,
  syncProjectCharacterThumbnails,
} from '@/lib/gflow/character-thumbnails';
import {
  cancelCliJob,
  cliAuthStatus,
  cliCreateCharacter,
  cliCreateProject,
  cliGetVersion,
  cliListCharacters,
  cliListProjects,
  cliListVoices,
  enqueueCliJob,
  getCliJob,
} from '@/lib/gflow/cli-client';
import { GflowMcpHttpClient, parseMcpError } from '@/lib/gflow/mcp-client';
import {
  extractGflowErrorMessage,
  type GflowAuthStatus,
  type GflowCharacter,
  type GflowConfig,
  type GflowJobPayload,
  type GflowMediaOutput,
  type GflowProjectSummary,
  type GflowStartResult,
  type GflowStatusSnapshot,
  type GflowTaskPollResult,
  type GflowVoicePreset,
} from '@/lib/gflow/types';
import { DEFAULT_PROVIDER_SETTINGS } from '@/lib/provider-settings';
import type { ProviderSettings } from '@/lib/types';

const CHARACTER_CACHE_TTL_MS = 2 * 60 * 1000;

interface CharacterCacheEntry {
  characters: GflowCharacter[];
  expiresAt: number;
}

const globalForGflowCharCache = globalThis as typeof globalThis & {
  __gflowCharacterCache?: Map<string, CharacterCacheEntry>;
};

function getCharacterCache(): Map<string, CharacterCacheEntry> {
  if (!globalForGflowCharCache.__gflowCharacterCache) {
    globalForGflowCharCache.__gflowCharacterCache = new Map();
  }
  return globalForGflowCharCache.__gflowCharacterCache;
}

export function invalidateGflowCharacterCache(projectId?: string | null) {
  const cache = getCharacterCache();
  if (projectId) {
    cache.delete(projectId);
  } else {
    cache.clear();
  }
}

export function providerSettingsToGflowConfig(
  settings?: Partial<ProviderSettings> | null
): GflowConfig {
  return {
    transport:
      settings?.gflowTransport || DEFAULT_PROVIDER_SETTINGS.gflowTransport,
    mcpUrl:
      settings?.gflowMcpUrl?.trim() || DEFAULT_PROVIDER_SETTINGS.gflowMcpUrl,
    daemonToken:
      settings?.gflowDaemonToken ?? DEFAULT_PROVIDER_SETTINGS.gflowDaemonToken,
    cliPath: settings?.gflowCliPath ?? DEFAULT_PROVIDER_SETTINGS.gflowCliPath,
    profile: settings?.gflowProfile ?? DEFAULT_PROVIDER_SETTINGS.gflowProfile,
    defaultProjectId:
      settings?.gflowDefaultProjectId ??
      DEFAULT_PROVIDER_SETTINGS.gflowDefaultProjectId,
    maxCredits:
      typeof settings?.gflowMaxCredits === 'number'
        ? settings.gflowMaxCredits
        : DEFAULT_PROVIDER_SETTINGS.gflowMaxCredits,
    browserVisibility:
      settings?.gflowBrowserVisibility ||
      DEFAULT_PROVIDER_SETTINGS.gflowBrowserVisibility,
  };
}

function parseMediaOutputFromMcpPayload(
  data: Record<string, unknown>
): GflowMediaOutput {
  const files = Array.isArray(data.files)
    ? data.files.filter((f): f is string => typeof f === 'string' && Boolean(f))
    : typeof data.output_file === 'string' && data.output_file
      ? [data.output_file]
      : [];
  const mediaIds =
    typeof data.flow_media_id === 'string' && data.flow_media_id
      ? [data.flow_media_id]
      : Array.isArray(data.media_ids)
        ? data.media_ids.filter((id): id is string => typeof id === 'string')
        : [];
  return {
    files,
    mediaIds,
    projectId:
      typeof data.flow_project_id === 'string'
        ? data.flow_project_id
        : typeof data.project_id === 'string'
          ? data.project_id
          : null,
    workflowId:
      typeof data.flow_workflow_id === 'string' ? data.flow_workflow_id : null,
    quotedCredits:
      typeof data.quoted_credits === 'number' ? data.quoted_credits : null,
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
  };
}

export class GflowClient {
  readonly config: GflowConfig;
  private readonly mcp: GflowMcpHttpClient;

  constructor(settings?: Partial<ProviderSettings> | null) {
    this.config = providerSettingsToGflowConfig(settings);
    this.mcp = new GflowMcpHttpClient({
      url: this.config.mcpUrl,
      token: this.config.daemonToken,
    });
  }

  private async resolveTransport(): Promise<'mcp' | 'cli' | 'none'> {
    if (this.config.transport === 'cli') {
      const version = await cliGetVersion(this.config.cliPath);
      return version ? 'cli' : 'none';
    }

    const mcpOk = await this.mcp.ping(1_500);
    if (mcpOk) return 'mcp';

    if (this.config.transport === 'mcp') {
      return 'none';
    }

    const version = await cliGetVersion(this.config.cliPath);
    return version ? 'cli' : 'none';
  }

  async getStatus(includeCredits = false): Promise<GflowStatusSnapshot> {
    const [mcpReachable, cliVersion] = await Promise.all([
      this.mcp.ping(1_500),
      cliGetVersion(this.config.cliPath),
    ]);

    const cliAvailable = Boolean(cliVersion);
    const activeTransport: 'mcp' | 'cli' | 'none' =
      this.config.transport === 'mcp'
        ? mcpReachable
          ? 'mcp'
          : 'none'
        : this.config.transport === 'cli'
          ? cliAvailable
            ? 'cli'
            : 'none'
          : mcpReachable
            ? 'mcp'
            : cliAvailable
              ? 'cli'
              : 'none';

    let auth: GflowAuthStatus = {
      authenticated: false,
      profile: this.config.profile || null,
      email: null,
      credits: null,
    };
    let error: string | null = null;

    if (activeTransport === 'mcp') {
      try {
        const authRes = await this.mcp.callTool<Record<string, unknown>>(
          'gflow_auth_status',
          this.config.profile ? { profile: this.config.profile } : {},
          25_000
        );
        if (!authRes.isError && authRes.data.status === 'authenticated') {
          auth = {
            authenticated: true,
            profile:
              typeof authRes.data.profile === 'string'
                ? authRes.data.profile
                : this.config.profile || null,
            email:
              typeof authRes.data.user_email === 'string'
                ? authRes.data.user_email
                : null,
            credits: null,
          };
        } else {
          auth.error = parseMcpError(
            authRes.data,
            authRes.rawText,
            'Flow session not authenticated'
          );
        }

        if (includeCredits && auth.authenticated) {
          const creditsRes = await this.mcp.callTool<Record<string, unknown>>(
            'gflow_get_credits',
            this.config.profile ? { profile: this.config.profile } : {},
            35_000
          );
          if (!creditsRes.isError && typeof creditsRes.data.credits === 'number') {
            auth.credits = creditsRes.data.credits;
          }
        }
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    } else if (activeTransport === 'cli') {
      auth = await cliAuthStatus(this.config, includeCredits);
      if (auth.error) error = auth.error;
    } else {
      error =
        this.config.transport === 'mcp'
          ? `无法连接 gflow MCP 守护进程 (${this.config.mcpUrl})，请先运行 npm run gflow:serve 或切换为 auto/cli。`
          : '未检测到 gflow CLI，也无法连接 gflow MCP 守护进程。';
    }

    return {
      ok: activeTransport !== 'none' && auth.authenticated,
      configuredTransport: this.config.transport,
      activeTransport,
      mcpUrl: this.config.mcpUrl,
      mcpReachable,
      cliAvailable,
      cliVersion,
      auth,
      error,
    };
  }

  async listProjects(): Promise<GflowProjectSummary[]> {
    const transport = await this.resolveTransport();
    if (transport === 'mcp') {
      const res = await this.mcp.callTool<Record<string, unknown>>(
        'gflow_list_projects',
        {
          ...(this.config.profile ? { profile: this.config.profile } : {}),
          limit: 50,
          offset: 0,
        },
        20_000
      );
      if (res.isError) {
        throw new Error(parseMcpError(res.data, res.rawText));
      }
      const list = Array.isArray(res.data.projects) ? res.data.projects : [];
      return list
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object')
        )
        .map((item) => ({
          projectId: String(item.project_id || item.id || ''),
          title: String(item.title || '未命名项目'),
          profile: typeof item.profile === 'string' ? item.profile : null,
          imageCount: Number(item.image_count || 0),
          videoCount: Number(item.video_count || 0),
          createdAt: typeof item.created_at === 'string' ? item.created_at : null,
          url: typeof item.url === 'string' ? item.url : null,
        }))
        .filter((p) => p.projectId);
    }

    if (transport === 'cli') {
      return cliListProjects(this.config);
    }

    throw new Error('No gflow transport available (MCP offline and CLI missing).');
  }

  async createProject(title: string): Promise<GflowProjectSummary> {
    return cliCreateProject(this.config, title);
  }

  async listCharacters(
    projectId: string,
    options?: { useCache?: boolean; syncThumbnails?: boolean }
  ): Promise<GflowCharacter[]> {
    const cache = getCharacterCache();
    if (options?.useCache && !options?.syncThumbnails) {
      const cached = cache.get(projectId);
      if (cached && Date.now() < cached.expiresAt) {
        return enrichCharactersWithCachedThumbnails(
          projectId,
          cached.characters
        );
      }
    }

    if (options?.syncThumbnails) {
      const synced = await syncProjectCharacterThumbnails(
        this.config,
        projectId
      );
      if (synced.synced) {
        cache.set(projectId, {
          characters: synced.characters,
          expiresAt: Date.now() + CHARACTER_CACHE_TTL_MS,
        });
        return synced.characters;
      }
    }

    const transport = await this.resolveTransport();
    let characters: GflowCharacter[];
    if (transport === 'mcp') {
      const res = await this.mcp.callTool<Record<string, unknown>>(
        'gflow_character_list',
        {
          project: projectId,
          ...(this.config.profile ? { profile: this.config.profile } : {}),
        },
        60_000
      );
      if (
        res.isError ||
        res.data.status === 'fail' ||
        res.data.status === 'error'
      ) {
        throw new Error(parseMcpError(res.data, res.rawText));
      }
      const list = Array.isArray(res.data.characters) ? res.data.characters : [];
      characters = list
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object')
        )
        .map((item) => ({
          entityId: String(item.entity_id || item.id || ''),
          displayName: String(item.display_name || item.name || ''),
          voice: typeof item.voice === 'string' ? item.voice : null,
          personality:
            typeof item.personality === 'string' ? item.personality : null,
          thumbnailMediaId:
            typeof item.thumbnail_media_id === 'string'
              ? item.thumbnail_media_id
              : null,
          workflowIds: Array.isArray(item.workflow_ids)
            ? item.workflow_ids.filter((v): v is string => typeof v === 'string')
            : [],
        }));
    } else {
      characters = await cliListCharacters(this.config, projectId);
    }

    const enriched = enrichCharactersWithCachedThumbnails(projectId, characters);
    cache.set(projectId, {
      characters: enriched,
      expiresAt: Date.now() + CHARACTER_CACHE_TTL_MS,
    });
    return enriched;
  }

  async createCharacter(params: {
    projectId: string;
    name: string;
    imagePath?: string | null;
    facePrompt?: string | null;
    bodyPrompt?: string | null;
    voice?: string | null;
    personality?: string | null;
  }): Promise<GflowCharacter> {
    const transport = await this.resolveTransport();
    let created: GflowCharacter;
    let returnedImagePath: string | null = null;
    if (transport === 'mcp') {
      const res = await this.mcp.callTool<Record<string, unknown>>(
        'gflow_character_create',
        {
          project: params.projectId,
          name: params.name,
          ...(params.imagePath ? { image: params.imagePath } : {}),
          ...(params.facePrompt ? { face_prompt: params.facePrompt } : {}),
          ...(params.bodyPrompt ? { body_prompt: params.bodyPrompt } : {}),
          ...(params.voice ? { voice: params.voice } : {}),
          ...(params.personality ? { personality: params.personality } : {}),
          ...(this.config.profile ? { profile: this.config.profile } : {}),
        },
        300_000
      );
      if (
        res.isError ||
        res.data.status === 'fail' ||
        res.data.status === 'error'
      ) {
        throw new Error(parseMcpError(res.data, res.rawText));
      }
      if (
        Array.isArray(res.data.image_paths) &&
        typeof res.data.image_paths[0] === 'string' &&
        res.data.image_paths[0].trim()
      ) {
        returnedImagePath = res.data.image_paths[0].trim();
      }
      const ch =
        res.data.character && typeof res.data.character === 'object'
          ? (res.data.character as Record<string, unknown>)
          : res.data;
      created = {
        entityId: String(ch.entity_id || ch.id || ''),
        displayName: String(ch.display_name || ch.name || params.name),
        voice: typeof ch.voice === 'string' ? ch.voice : params.voice || null,
        personality:
          typeof ch.personality === 'string'
            ? ch.personality
            : params.personality || null,
        thumbnailMediaId:
          typeof ch.thumbnail_media_id === 'string'
            ? ch.thumbnail_media_id
            : null,
        workflowIds: Array.isArray(ch.workflow_ids)
          ? ch.workflow_ids.filter((v): v is string => typeof v === 'string')
          : [],
      };
    } else {
      created = await cliCreateCharacter(this.config, params);
    }

    const candidateThumbPath = params.imagePath || returnedImagePath;
    if (created.entityId && candidateThumbPath) {
      const cached = await cacheCharacterThumbnailFromFile(
        params.projectId,
        created.entityId,
        candidateThumbPath
      ).catch(() => null);
      if (cached) {
        created.thumbnailUrl = cached.url;
        created.thumbnailLocalPath = cached.localPath;
      }
    }

    if (created.entityId && !created.thumbnailUrl) {
      const synced = await syncProjectCharacterThumbnails(
        this.config,
        params.projectId
      ).catch(() => null);
      const matched = synced?.characters.find(
        (c) => c.entityId === created.entityId
      );
      if (matched?.thumbnailUrl) {
        created.thumbnailUrl = matched.thumbnailUrl;
        created.thumbnailLocalPath = matched.thumbnailLocalPath || null;
      }
    }

    invalidateGflowCharacterCache(params.projectId);
    return created;
  }

  async listVoices(): Promise<GflowVoicePreset[]> {
    const transport = await this.resolveTransport();
    if (transport === 'mcp') {
      const res = await this.mcp.callTool<Record<string, unknown>>(
        'gflow_character_voices',
        {},
        15_000
      );
      if (
        res.isError ||
        res.data.status === 'fail' ||
        res.data.status === 'error'
      ) {
        throw new Error(parseMcpError(res.data, res.rawText));
      }
      const voices = Array.isArray(res.data.voices) ? res.data.voices : [];
      return voices
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object')
        )
        .map((item) => ({
          name: String(item.name || ''),
          description: String(item.description || ''),
          sampleUrl: typeof item.sample_url === 'string' ? item.sample_url : null,
        }))
        .filter((v) => v.name);
    }

    return cliListVoices(this.config);
  }

  async startJob(payload: GflowJobPayload): Promise<GflowStartResult> {
    const transport = await this.resolveTransport();

    // Local assemble & TTS are fast/credit-free; use CLI path so ffmpeg fallback works seamlessly.
    if (
      payload.kind === 'audio' ||
      (payload.kind === 'video' && payload.req.mode === 'assemble')
    ) {
      const cliTask = enqueueCliJob(payload, this.config);
      return {
        taskId: cliTask.taskId,
        transport: 'cli',
        status: 'pending',
      };
    }

    if (transport === 'mcp') {
      const baseCommon: Record<string, unknown> = {
        wait: false,
        ...(this.config.profile ? { profile: this.config.profile } : {}),
        ...(this.config.browserVisibility
          ? { browser_visibility: this.config.browserVisibility }
          : {}),
      };

      let toolName = 'gflow_generate_video';
      let args: Record<string, unknown> = {};

      if (payload.kind === 'image') {
        const req = payload.req;
        toolName = 'gflow_generate_image';
        args = {
          ...baseCommon,
          prompt: req.prompt,
          model: req.model,
          aspect: req.aspect === 'auto' ? '1:1' : req.aspect,
          out_file: req.outFileRelative,
          ...(req.model === 'nano3' && req.resolution
            ? { resolution: req.resolution }
            : {}),
          ...(req.thinkingLevel ? { thinking_level: req.thinkingLevel } : {}),
          ...(req.referenceImages?.length
            ? { reference_images: req.referenceImages }
            : {}),
          ...(req.referenceEntities?.length
            ? { reference_entities: req.referenceEntities }
            : {}),
          ...(req.referenceEntityNames?.length
            ? { reference_entity_names: req.referenceEntityNames }
            : {}),
          ...(req.projectId
            ? { project: req.projectId }
            : req.projectName
              ? { project_name: req.projectName }
              : {}),
        };
      } else if (payload.req.mode === 'edit') {
        const req = payload.req;
        toolName = 'gflow_edit_video';
        args = {
          wait: false,
          source: req.sourceVideo,
          prompt: req.prompt,
          model: req.model === 'omni-1.2-flash' ? 'omni-1.2-flash' : 'omni-1.2',
          aspect: req.aspect,
          out_file: req.outFileRelative,
          ...(req.resolution ? { resolution: req.resolution } : {}),
          ...(req.referenceImages?.length
            ? { reference_images: req.referenceImages.slice(0, 5) }
            : {}),
          ...(typeof req.maxCredits === 'number'
            ? { max_credits: req.maxCredits }
            : { max_credits: this.config.maxCredits }),
          ...(req.projectId ? { project: req.projectId } : {}),
          ...(this.config.profile ? { profile: this.config.profile } : {}),
        };
      } else if (payload.req.mode === 'extend') {
        const req = payload.req;
        toolName = 'gflow_extend_video';
        args = {
          ...baseCommon,
          source: req.sourceVideo,
          prompt: req.prompt,
          out_file: req.outFileRelative,
          ...(typeof req.duration === 'number'
            ? { duration: Math.max(3, Math.min(10, Math.round(req.duration))) }
            : {}),
          ...(req.referenceImages?.length
            ? { reference_images: req.referenceImages.slice(0, 3) }
            : {}),
          ...(typeof req.maxCredits === 'number'
            ? { max_credits: req.maxCredits }
            : { max_credits: this.config.maxCredits }),
          ...(req.projectId ? { project: req.projectId } : {}),
        };
      } else {
        const req = payload.req;
        toolName = 'gflow_generate_video';
        const isOmni =
          req.model === 'omni-1.2-flash' || req.model === 'omni-1.2';
        args = {
          ...baseCommon,
          prompt: req.prompt,
          mode: req.mode,
          model: req.model,
          aspect: req.aspect,
          out_file: req.outFileRelative,
          ...(typeof req.duration === 'number' ? { duration: req.duration } : {}),
          ...(isOmni && req.resolution ? { resolution: req.resolution } : {}),
          ...(req.mode === 'i2v' && req.initialFrame
            ? { initial_frame: req.initialFrame }
            : {}),
          ...(req.mode === 'i2v' && req.endFrame
            ? { end_frame: req.endFrame }
            : {}),
          ...(req.mode === 'r2v' && req.referenceImages?.length
            ? { reference_images: req.referenceImages }
            : {}),
          ...(req.mode === 'r2v' && req.referenceEntities?.length
            ? { reference_entities: req.referenceEntities }
            : {}),
          ...(req.mode === 'r2v' && req.referenceEntityNames?.length
            ? { reference_entity_names: req.referenceEntityNames }
            : {}),
          ...(typeof req.maxCredits === 'number'
            ? { max_credits: req.maxCredits }
            : { max_credits: this.config.maxCredits }),
          ...(req.projectId
            ? { project: req.projectId }
            : req.projectName
              ? { project_name: req.projectName }
              : {}),
        };
      }

      const res = await this.mcp.callTool<Record<string, unknown>>(
        toolName,
        args,
        60_000
      );

      if (
        res.isError ||
        res.data.status === 'fail' ||
        res.data.status === 'error'
      ) {
        const msg = parseMcpError(res.data, res.rawText);
        if (
          msg.toLowerCase().includes('output') ||
          msg.toLowerCase().includes('input') ||
          msg.toLowerCase().includes('allowed')
        ) {
          throw new Error(
            `${msg}（建议：使用 npm run gflow:serve 启动守护进程以自动挂载 data/media，或在设置中切换传输模式为 CLI。）`
          );
        }
        throw new Error(msg);
      }

      if (typeof res.data.task_id === 'string' && res.data.task_id) {
        return {
          taskId: res.data.task_id,
          transport: 'mcp',
          status: 'pending',
        };
      }

      if (res.data.status === 'completed') {
        return {
          taskId: String(res.data.task_id || `mcp-${Date.now()}`),
          transport: 'mcp',
          status: 'completed',
          output: parseMediaOutputFromMcpPayload(res.data),
        };
      }

      throw new Error(
        extractGflowErrorMessage(res.data, 'Unexpected MCP tool response')
      );
    }

    if (transport === 'cli') {
      const cliTask = enqueueCliJob(payload, this.config);
      return {
        taskId: cliTask.taskId,
        transport: 'cli',
        status: 'pending',
      };
    }

    throw new Error(
      '无法执行：gflow MCP 服务未启动且未找到 gflow CLI。请先安装/登录 gflow 或运行 npm run gflow:serve。'
    );
  }

  async pollTask(
    taskId: string,
    transport: 'mcp' | 'cli'
  ): Promise<GflowTaskPollResult> {
    if (transport === 'cli' || taskId.startsWith('cli-')) {
      const job = getCliJob(taskId);
      if (!job) {
        return {
          taskId,
          transport: 'cli',
          status: 'failed',
          error: '本地 CLI 任务记录已丢失（服务可能重启过）。请重新执行或检查 Flow 项目。',
        };
      }
      return job;
    }

    const view = await this.mcp.getTask(taskId, 20_000);
    if (view.status === 'working') {
      return {
        taskId,
        transport: 'mcp',
        status: 'running',
        statusMessage: view.statusMessage || '正在 Google Flow 中生成…',
      };
    }

    if (view.status === 'cancelled') {
      return {
        taskId,
        transport: 'mcp',
        status: 'cancelled',
        statusMessage: view.statusMessage || '任务已取消',
      };
    }

    // SEP-2663: a failed generation is ALSO status === 'completed' with result.isError === true!
    const rawResult = view.result;
    let payload: Record<string, unknown> = {};
    if (rawResult?.structuredContent) {
      payload = rawResult.structuredContent;
    } else if (rawResult?.content?.[0]?.text) {
      try {
        payload = JSON.parse(rawResult.content[0].text) as Record<string, unknown>;
      } catch {
        payload = { message: rawResult.content[0].text };
      }
    }

    if (
      rawResult?.isError === true ||
      payload.status === 'fail' ||
      payload.status === 'failed' ||
      payload.status === 'error'
    ) {
      return {
        taskId,
        transport: 'mcp',
        status: 'failed',
        error: extractGflowErrorMessage(
          payload,
          view.statusMessage || 'Google Flow generation failed'
        ),
        statusMessage: view.statusMessage,
      };
    }

    const output = parseMediaOutputFromMcpPayload(payload);
    if (output.files.length === 0) {
      return {
        taskId,
        transport: 'mcp',
        status: 'failed',
        error: 'Google Flow 任务完成，但未返回本地输出文件路径。',
      };
    }

    return {
      taskId,
      transport: 'mcp',
      status: 'completed',
      output,
      statusMessage: view.statusMessage || '生成完成',
    };
  }

  async cancelTask(taskId: string, transport: 'mcp' | 'cli'): Promise<void> {
    if (transport === 'cli' || taskId.startsWith('cli-')) {
      cancelCliJob(taskId);
      return;
    }
    await this.mcp.cancelTask(taskId, 15_000);
  }
}
