// Provider contract (orchestrator-owned). The providers area implements it; the pipeline area consumes it.
import type { z } from 'zod';
import type { StageId, ProviderStatus } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';

export interface CompleteRequest<T> {
  stage: StageId | 'techspec' | 'eval';
  task: string;              // model task name: extract | quality | design | backlog | tests | techspec
  promptVersion: string;     // e.g. "extract@3"
  system: string;            // stable instructions: cacheable, no timestamps or ids
  user: string;              // the payload: numbered sentences plus the graph slice
  schema: z.ZodType<T>;      // the output is validated against this by every adapter
  /** Replay addressing for the mock adapter and for recording live calls. */
  replay: { docHash: string; chunkKey: string };
  maxTokens?: number;
  signal?: AbortSignal;
}
export interface CompleteResult<T> {
  output: T;
  mode: 'live' | 'replay' | 'heuristic';
  provider: string; model: string;
  inputTokens: number; outputTokens: number; cachedTokens: number;
  durationMs: number;
}
export class ProviderUnavailable extends Error {
  code = 'provider-unavailable' as const;
  detail?: unknown;
  constructor(message: string, detail?: unknown) { super(message); this.detail = detail; }
}
/** Thrown by the mock adapter when nothing is recorded; the pipeline then calls its heuristic for the task. */
export class NoRecording extends Error { code = 'no-recording' as const; }

export interface Provider {
  id: 'claude' | 'openai-compatible' | 'mock';
  status(): Promise<ProviderStatus>;
  complete<T>(req: CompleteRequest<T>): Promise<CompleteResult<T>>;
}

/** Implemented in server/src/providers/index.ts */
export interface ProviderHub {
  active(): Provider;                         // from settings key "provider.active" (default: mock)
  statuses(): Promise<ProviderStatus[]>;
  /** Store a live result so it can be replayed offline: called by the hub wrapper around every live call. */
  record(req: CompleteRequest<unknown>, output: unknown): void;
}
export type MakeProviderHub = (ctx: Ctx) => ProviderHub;
