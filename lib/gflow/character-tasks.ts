import { randomUUID } from 'node:crypto';

import type { GflowCharacter } from '@/lib/gflow/types';
import { pruneFinishedMapEntries } from '@/lib/memory-prune';

export interface CharacterAsyncTaskState {
  taskId: string;
  status: 'running' | 'completed' | 'failed' | 'canceled';
  statusMessage: string;
  character?: GflowCharacter | null;
  error?: string | null;
  canceled?: boolean;
  createdAt: number;
  updatedAt: number;
}

const globalForCharTasks = globalThis as typeof globalThis & {
  __vedioStudioCharTasks?: Map<string, CharacterAsyncTaskState>;
};

function getCharTaskMap(): Map<string, CharacterAsyncTaskState> {
  if (!globalForCharTasks.__vedioStudioCharTasks) {
    globalForCharTasks.__vedioStudioCharTasks = new Map();
  }
  return globalForCharTasks.__vedioStudioCharTasks;
}

export function startCharacterAsyncTask(
  runner: (ctx: {
    isCanceled: () => boolean;
    setStatusMessage: (msg: string) => void;
  }) => Promise<GflowCharacter>
): { taskId: string; status: 'running' } {
  const taskId = `char-${randomUUID()}`;
  const state: CharacterAsyncTaskState = {
    taskId,
    status: 'running',
    statusMessage: '正在启动角色任务…',
    character: null,
    error: null,
    canceled: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const charMap = getCharTaskMap();
  pruneFinishedMapEntries(charMap, { maxFinished: 40, ttlMs: 30 * 60 * 1000 });
  charMap.set(taskId, state);

  void runner({
    isCanceled: () => Boolean(state.canceled),
    setStatusMessage: (msg: string) => {
      if (state.status === 'running') {
        state.statusMessage = msg;
        state.updatedAt = Date.now();
      }
    },
  })
    .then((character) => {
      if (state.canceled) {
        state.status = 'canceled';
        state.statusMessage = '已取消';
      } else {
        state.status = 'completed';
        state.character = character;
        state.statusMessage = '角色已就绪';
      }
      state.updatedAt = Date.now();
    })
    .catch((err) => {
      if (state.canceled) {
        state.status = 'canceled';
        state.statusMessage = '已取消';
      } else {
        state.status = 'failed';
        state.error = err instanceof Error ? err.message : String(err);
        state.statusMessage = '角色创建失败';
      }
      state.updatedAt = Date.now();
    });

  return { taskId, status: 'running' };
}

export function pollCharacterAsyncTask(
  taskId: string
): CharacterAsyncTaskState | null {
  const state = getCharTaskMap().get(taskId);
  if (!state) return null;
  return { ...state };
}

export function cancelCharacterAsyncTask(taskId: string): boolean {
  const state = getCharTaskMap().get(taskId);
  if (!state) return false;
  if (state.status !== 'running') {
    return false;
  }
  state.canceled = true;
  state.status = 'canceled';
  state.statusMessage = '用户已取消';
  state.updatedAt = Date.now();
  return true;
}
