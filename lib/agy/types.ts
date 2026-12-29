export type AgyModelFamily = 'gemini' | 'claude' | 'orchestrator' | 'other';

export interface AgyModelInfo {
  id: string;
  label: string;
  family: AgyModelFamily;
}

export interface AgyUsageEntry {
  group: string;
  metric: string;
  remaining: string;
  resetAt: string | null;
}

export interface AgyStatusSnapshot {
  ok: boolean;
  available: boolean;
  cliPath: string | null;
  version: string | null;
  modelsCount: number;
  usage?: AgyUsageEntry[];
  error?: string;
}

export interface AgyTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  cacheReadTokens?: number;
  totalTokens?: number;
}

export interface AgyPrintResult {
  text: string;
  conversationId: string | null;
  status: string;
  durationSeconds: number | null;
  usage: AgyTokenUsage | null;
  rawPayload: Record<string, unknown> | null;
}

export interface AgyAsyncTaskSnapshot {
  taskId: string;
  status: 'running' | 'completed' | 'failed' | 'canceled';
  model: string;
  result?: AgyPrintResult;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}
