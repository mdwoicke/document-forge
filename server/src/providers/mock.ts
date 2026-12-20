// Mock provider: replays recorded outputs. Never calls a model.
import type { ProviderStatus } from '../../../shared/types.ts';
import { NoRecording, type CompleteRequest, type CompleteResult, type Provider } from './types.ts';
import { exactKey, nearKey, type Recording, type RecordingStore } from './recordings.ts';
import { parseModelOutput } from './schema.ts';

export function makeMockProvider(store: RecordingStore): Provider {
  return {
    id: 'mock',
    async status(): Promise<ProviderStatus> {
      const n = store.count();
      return {
        id: 'mock', label: 'Recorded replay (offline)', configured: true, reachable: true, model: 'replay', active: false,
        detail: n === 0
          ? 'No recordings are stored yet. Steps without a recording are drafted by the rule-based heuristic engine.'
          : `${n} recorded ${n === 1 ? 'output is' : 'outputs are'} available for replay. Steps without a recording are drafted by the rule-based heuristic engine.`,
      };
    },
    async complete<T>(req: CompleteRequest<T>): Promise<CompleteResult<T>> {
      const t0 = Date.now();
      const candidates: Recording[] = [];
      const exact = store.byKey(exactKey(req));
      if (exact) candidates.push(exact);
      for (const r of store.byNearKey(nearKey(req), req.promptVersion)) if (r.key !== exact?.key) candidates.push(r);
      for (const rec of candidates) {
        const parsed = parseModelOutput(req.schema, rec.output);
        if (!parsed.success) continue; // a recording that no longer validates counts as missing
        return {
          output: parsed.data, mode: 'replay', provider: 'mock', model: rec.model,
          inputTokens: 0, outputTokens: 0, cachedTokens: 0, durationMs: Date.now() - t0,
        };
      }
      throw new NoRecording(`No recorded output matches the "${req.task}" step for this document section.`);
    },
  };
}
