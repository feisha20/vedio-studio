export interface CodexModelInfo {
  id: string;
  label: string;
  description?: string;
}

export interface CodexTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}

export interface CodexStatusSnapshot {
  ok: boolean;
  available: boolean;
  cliPath: string | null;
  version: string | null;
  defaultModel: string;
  modelsCount: number;
  hasAuth: boolean;
  error?: string;
}

export interface CodexExecResult {
  text: string;
  threadId: string | null;
  durationSeconds: number | null;
  usage: CodexTokenUsage | null;
}

export interface CodexAsyncTaskSnapshot {
  taskId: string;
  status: 'running' | 'completed' | 'failed' | 'canceled';
  model: string;
  startedAt: string;
  finishedAt: string | null;
  text: string | null;
  error: string | null;
  statusMessage?: string;
  usage: CodexTokenUsage | null;
  durationSeconds: number | null;
}
