// Provider hub: picks the active provider from settings, records every live result, imports sample recordings.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProviderStatus } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';
import type { CompleteRequest, CompleteResult, Provider, ProviderHub } from './types.ts';
import { RecordingStore, exactKey } from './recordings.ts';
import { parseModelOutput } from './schema.ts';
import { makeMockProvider } from './mock.ts';
import { makeClaudeProvider, type ClaudeDeps } from './claude.ts';
import { makeOpenAiProvider } from './openai.ts';

export type ProviderId = Provider['id'];
export const PROVIDER_IDS: ProviderId[] = ['claude', 'openai-compatible', 'mock'];

export interface ProviderHubDeps {
  claude?: ClaudeDeps;
  fetch?: typeof fetch;
  /** Replace a provider outright (tests). */
  providers?: Partial<Record<ProviderId, Provider>>;
  /** Skip importing samples/*\/recordings on creation. */
  skipSampleImport?: boolean;
}

/** The hub plus the recording tools the CLI scripts and sample loader use. */
export interface ForgeProviderHub extends ProviderHub {
  store: RecordingStore;
  provider(id: ProviderId): Provider;
  activeId(): ProviderId;
  exportRecordings(dir: string): number;
  importRecordings(dir: string): { imported: number; skipped: number };
}

export function makeProviderHub(ctx: Ctx, deps: ProviderHubDeps = {}): ForgeProviderHub {
  const store = new RecordingStore(ctx.db);
  const raw: Record<ProviderId, Provider> = {
    claude: deps.providers?.claude ?? makeClaudeProvider(ctx, deps.claude),
    'openai-compatible': deps.providers?.['openai-compatible'] ?? makeOpenAiProvider(ctx, { fetch: deps.fetch }),
    mock: deps.providers?.mock ?? makeMockProvider(store),
  };

  const wrap = (p: Provider): Provider => ({
    id: p.id,
    status: async () => ({ ...(await p.status()), active: p.id === activeId() }),
    async complete<T>(req: CompleteRequest<T>): Promise<CompleteResult<T>> {
      // Record mode: a live provider first serves a recording made for exactly this request (same task, prompt
      // version, instructions and payload). Re-running a pipeline from the start then only calls the model for
      // the steps whose input changed. Off unless the setting provider.reuseRecordings is true.
      if (p.id !== 'mock' && ctx.repo.getSetting<boolean>('provider.reuseRecordings', false) === true) {
        const t0 = Date.now();
        const hit = store.byKey(exactKey(req as CompleteRequest<unknown>));
        const parsed = hit ? parseModelOutput(req.schema, hit.output) : undefined;
        if (hit && parsed?.success) {
          return { output: parsed.data, mode: 'replay', provider: p.id, model: hit.model, inputTokens: 0, outputTokens: 0, cachedTokens: 0, durationMs: Date.now() - t0 };
        }
      }
      const result = await p.complete(req);
      if (result.mode === 'live') {
        try { store.record(req as CompleteRequest<unknown>, result.output, result.provider, result.model); }
        catch (e) { console.warn(`[providers] could not store a recording for ${req.task}: ${(e as Error).message}`); }
      }
      return result;
    },
  });
  const wrapped: Record<ProviderId, Provider> = {
    claude: wrap(raw.claude), 'openai-compatible': wrap(raw['openai-compatible']), mock: wrap(raw.mock),
  };

  const activeId = (): ProviderId => {
    const v = ctx.repo.getSetting<string>('provider.active', 'mock');
    return (PROVIDER_IDS as string[]).includes(v) ? (v as ProviderId) : 'mock';
  };

  const hub: ForgeProviderHub = {
    store,
    active: () => wrapped[activeId()],
    provider: (id) => wrapped[id],
    activeId,
    async statuses(): Promise<ProviderStatus[]> {
      const act = activeId();
      return Promise.all(PROVIDER_IDS.map(async (id) => {
        try { return { ...(await raw[id].status()), active: id === act }; }
        catch (e) { return { id, label: id, configured: false, detail: `The status check failed: ${(e as Error).message}`, active: id === act }; }
      }));
    },
    record(req, output) {
      store.record(req, output, activeId(), 'unknown');
    },
    exportRecordings: (dir) => store.exportTo(dir),
    importRecordings: (dir) => store.importFrom(dir),
  };

  if (!deps.skipSampleImport) importSampleRecordings(hub, ctx.rootDir);
  return hub;
}

/** Import every samples/<name>/recordings directory that exists. Safe to call repeatedly. */
export function importSampleRecordings(hub: Pick<ForgeProviderHub, 'importRecordings'>, rootDir: string): number {
  const samples = join(rootDir, 'samples');
  if (!existsSync(samples)) return 0;
  let n = 0;
  for (const name of readdirSync(samples)) {
    const dir = join(samples, name, 'recordings');
    try { if (existsSync(dir) && statSync(dir).isDirectory()) n += hub.importRecordings(dir).imported; }
    catch (e) { console.warn(`[providers] could not import recordings from ${dir}: ${(e as Error).message}`); }
  }
  return n;
}

export { RecordingStore, exactKey, nearKey } from './recordings.ts';
