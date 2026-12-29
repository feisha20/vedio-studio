import { cliSyncProjectsBestEffort } from '@/lib/gflow/cli-client';
import { GflowClient, withGflowProfileLock } from '@/lib/gflow/client';
import { flowMcpListProjectsDetailed } from '@/lib/gflow/flow-mcp-client';
import { readProviderSettingsFromCookie } from '@/lib/provider-settings-cookie';
import { respData, respErr } from '@/shared/lib/resp';
import { updateLocalCanvasDocumentMeta } from '@/shared/models/local-canvas-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const refresh = url.searchParams.get('refresh') === '1';
    const settings = await readProviderSettingsFromCookie();
    const client = new GflowClient(settings);

    if (client.config.transport === 'flow-mcp') {
      const res = await flowMcpListProjectsDetailed(client.config);
      const response = respData({
        projects: res.projects,
        synced: res.synced,
        added: 0,
        updated: 0,
        remoteCount: res.projects.length,
        syncNote: res.note,
      });
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }

    const syncResult = refresh
      ? await withGflowProfileLock(client.config.profile, () =>
          cliSyncProjectsBestEffort(client.config)
        )
      : { synced: false, added: 0, updated: 0, remoteCount: 0, note: undefined };

    const projects = await client.listProjects();
    const response = respData({
      projects,
      synced: syncResult.synced,
      added: syncResult.added,
      updated: syncResult.updated,
      remoteCount: syncResult.remoteCount,
      syncNote: syncResult.note ?? null,
    });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'Failed to list Flow projects'
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      title?: string;
      canvasId?: string;
    };
    const title = String(body.title || '').trim();
    if (!title) {
      return respErr('Flow 项目名称不能为空');
    }

    const settings = await readProviderSettingsFromCookie();
    const client = new GflowClient(settings);
    const project = await client.createProject(title);

    if (body.canvasId && project.projectId) {
      await updateLocalCanvasDocumentMeta(body.canvasId, {
        flowProjectId: project.projectId,
        flowProjectTitle: project.title,
      });
    }

    return respData({ project });
  } catch (error) {
    return respErr(
      error instanceof Error ? error.message : 'Failed to create Flow project'
    );
  }
}
