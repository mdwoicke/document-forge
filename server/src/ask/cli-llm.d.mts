// Types for the cli-llm skill script copied beside this file.
export interface CliLlmResult { success: boolean; aborted?: boolean; result?: string; error?: string; durationMs?: number; model?: string; usage?: { inputTokens: number; outputTokens: number; costUsd: number } }
export function execute(req: { prompt: string; model?: string; systemPrompt?: string; timeout?: number; extraArgs?: string[]; signal?: AbortSignal }): Promise<CliLlmResult>;
export function checkStatus(): Promise<{ installed: boolean; authenticated: boolean; version?: string; error?: string }>;
