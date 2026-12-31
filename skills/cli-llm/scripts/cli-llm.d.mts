// Types for scripts/cli-llm.mjs, for TypeScript callers (Document Forge imports the script directly).
import type { ChildProcess } from 'node:child_process';

export type SpawnLike = (command: string, args: readonly string[], options: Record<string, unknown>) => ChildProcess;

export interface CliLlmResult {
  success: boolean;
  aborted?: boolean;
  timedOut?: boolean;
  /** The CLI answered, but flagged the answer as an error (for example "not logged in"). */
  isError?: boolean;
  result?: string;
  error?: string;
  durationMs?: number;
  model?: string;
  usage?: { inputTokens: number; outputTokens: number; cachedTokens?: number; costUsd: number };
}
export interface CliLlmStatus { installed: boolean; authenticated: boolean; version?: string; error?: string }

export function execute(req: {
  prompt: string; model?: string; systemPrompt?: string; timeout?: number;
  extraArgs?: string[]; signal?: AbortSignal; spawn?: SpawnLike;
}): Promise<CliLlmResult>;
export function checkStatus(opts?: { timeoutMs?: number; spawn?: SpawnLike }): Promise<CliLlmStatus>;
export function isNotFound(s: unknown): boolean;
