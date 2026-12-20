import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { makeProviderHub } from './index.ts';
import { NoRecording, type CompleteRequest, type CompleteResult, type Provider } from './types.ts';
import { exactKey, fileName, nearKey } from './recordings.ts';
import { fakeCtx } from './test-helpers.ts';

const Out = z.object({ requirements: z.array(z.object({ id: z.string(), text: z.string() })) });
type OutT = z.infer<typeof Out>;

const req = (over: Partial<CompleteRequest<OutT>> = {}): CompleteRequest<OutT> => ({
  stage: 'understand', task: 'extract', promptVersion: 'extract@1',
  system: 'Extract requirements.', user: 'S1. The portal shall show claim status.',
  schema: Out, replay: { docHash: 'doc-aaa', chunkKey: 'chunk-1' }, ...over,
});

/** A fake live provider that counts calls. */
function liveFake(output: OutT): Provider & { calls: number } {
  const p = {
    id: 'claude' as const, calls: 0,
    async status() { return { id: 'claude' as const, label: 'fake', configured: true, detail: 'fake', active: false }; },
    async complete<T>(): Promise<CompleteResult<T>> {
      p.calls++;
      return { output: output as unknown as T, mode: 'live', provider: 'claude', model: 'fake-model', inputTokens: 10, outputTokens: 5, cachedTokens: 0, durationMs: 1 };
    },
  };
  return p;
}

const tmpDirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'forge-prov-')); tmpDirs.push(d); return d; };
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });

const sample: OutT = { requirements: [{ id: 'R1', text: 'The portal shall show claim status.' }] };

describe('provider hub', () => {
  it('defaults to mock and follows the provider.active setting on every call', () => {
    const ctx = fakeCtx();
    const hub = makeProviderHub(ctx, { providers: { claude: liveFake(sample) } });
    expect(hub.active().id).toBe('mock');
    ctx.settings.set('provider.active', 'claude');
    expect(hub.active().id).toBe('claude');
    ctx.settings.set('provider.active', 'something-else');
    expect(hub.active().id).toBe('mock');
  });

  it('records live results and the mock replays them exactly', async () => {
    const ctx = fakeCtx({ settings: { 'provider.active': 'claude' } });
    const hub = makeProviderHub(ctx, { providers: { claude: liveFake(sample) } });
    const live = await hub.active().complete(req());
    expect(live.mode).toBe('live');
    expect(hub.store.count()).toBe(1);
    const rec = hub.store.byKey(exactKey(req()))!;
    expect(rec).toMatchObject({ provider: 'claude', model: 'fake-model', task: 'extract', stage: 'understand', promptVersion: 'extract@1' });
    ctx.settings.set('provider.active', 'mock');
    const replay = await hub.active().complete(req());
    expect(replay).toMatchObject({ mode: 'replay', provider: 'mock', model: 'fake-model', output: sample });
    expect(hub.store.count()).toBe(1); // replays are not re-recorded
  });

  it('in record mode a live provider serves an exact recording and only calls the model for new requests', async () => {
    const ctx = fakeCtx({ settings: { 'provider.active': 'claude' } });
    const fake = liveFake(sample);
    const hub = makeProviderHub(ctx, { providers: { claude: fake } });
    await hub.active().complete(req());
    expect(fake.calls).toBe(1);
    // Off by default: the model is called again.
    await hub.active().complete(req());
    expect(fake.calls).toBe(2);
    ctx.settings.set('provider.reuseRecordings', true);
    const again = await hub.active().complete(req());
    expect(again).toMatchObject({ mode: 'replay', provider: 'claude', output: sample });
    expect(fake.calls).toBe(2);
    // A changed payload is not an exact match, so it goes live (and is recorded).
    const changed = await hub.active().complete(req({ user: 'S1. The portal shall show claim history.' }));
    expect(changed.mode).toBe('live');
    expect(fake.calls).toBe(3);
    expect(hub.store.count()).toBe(2);
  });

  it('falls back to the near key when the prompt changed', async () => {
    const ctx = fakeCtx();
    const hub = makeProviderHub(ctx);
    hub.store.record(req(), sample, 'claude', 'm1');
    const r = await hub.active().complete(req({ promptVersion: 'extract@2', system: 'New wording.', user: 'Different numbering.' }));
    expect(r.mode).toBe('replay');
    expect(r.output).toEqual(sample);
  });

  it('prefers the newest valid near match and skips recordings that no longer validate', async () => {
    const ctx = fakeCtx();
    const hub = makeProviderHub(ctx);
    hub.store.record(req({ user: 'old' }), sample, 'claude', 'old');
    await new Promise((r) => setTimeout(r, 5));
    hub.store.record(req({ user: 'newer but broken' }), { wrong: true }, 'claude', 'broken');
    const r = await hub.active().complete(req({ user: 'another' }));
    expect(r.model).toBe('old');
  });

  it('throws NoRecording when nothing matches', async () => {
    const hub = makeProviderHub(fakeCtx());
    await expect(hub.active().complete(req())).rejects.toBeInstanceOf(NoRecording);
    hub.store.record(req(), { wrong: true }, 'claude', 'm');
    await expect(hub.active().complete(req())).rejects.toBeInstanceOf(NoRecording);
  });

  it('reports statuses for all three providers with the active flag', async () => {
    const ctx = fakeCtx();
    const hub = makeProviderHub(ctx, { providers: { claude: liveFake(sample) } });
    hub.store.record(req(), sample, 'claude', 'm');
    const st = await hub.statuses();
    expect(st.map((s) => s.id)).toEqual(['claude', 'openai-compatible', 'mock']);
    expect(st.find((s) => s.active)?.id).toBe('mock');
    expect(st[2].detail).toMatch(/1 recorded output is available/);
    expect((await hub.active().status()).active).toBe(true);
  });

  it('exports and imports recordings as one pretty-printed file each, idempotently', async () => {
    const a = makeProviderHub(fakeCtx());
    a.store.record(req(), sample, 'claude', 'm1');
    a.store.record(req({ task: 'quality', replay: { docHash: 'doc-aaa', chunkKey: 'chunk-2' } }), { score: 3 }, 'openai-compatible', 'm2');
    const dir = tmp();
    expect(a.exportRecordings(dir)).toBe(2);
    const files = readdirSync(dir).sort();
    expect(files).toEqual([fileName({ task: 'extract', nearKey: nearKey(req()) }), fileName({ task: 'quality', nearKey: nearKey(req({ task: 'quality', replay: { docHash: 'doc-aaa', chunkKey: 'chunk-2' } })) })].sort());
    expect(files[0]).toMatch(/^extract-[0-9a-f]{12}\.json$/);
    expect(readFileSync(join(dir, files[0]), 'utf8')).toContain('\n  "key": ');

    const b = makeProviderHub(fakeCtx());
    expect(b.importRecordings(dir)).toEqual({ imported: 2, skipped: 0 });
    expect(b.importRecordings(dir)).toEqual({ imported: 0, skipped: 2 });
    expect(b.store.count()).toBe(2);
    expect(b.store.byKey(exactKey(req()))?.output).toEqual(sample);
    expect((await b.active().complete(req())).output).toEqual(sample);
  });

  it('keeps the newest recording when two share a task and near key on export', async () => {
    const a = makeProviderHub(fakeCtx());
    a.store.record(req({ promptVersion: 'extract@1' }), { requirements: [] }, 'claude', 'first');
    await new Promise((r) => setTimeout(r, 5));
    a.store.record(req({ promptVersion: 'extract@2' }), sample, 'claude', 'second');
    const dir = tmp();
    expect(a.exportRecordings(dir)).toBe(1);
    const only = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'));
    expect(only.model).toBe('second');
  });

  it('imports samples/*/recordings on creation and ignores a missing samples folder', () => {
    const root = tmp();
    expect(makeProviderHub(fakeCtx({ rootDir: root })).store.count()).toBe(0);
    const src = makeProviderHub(fakeCtx());
    src.store.record(req(), sample, 'claude', 'm');
    const recDir = join(root, 'samples', 'sample-alpha', 'recordings');
    mkdirSync(recDir, { recursive: true });
    src.exportRecordings(recDir);
    writeFileSync(join(recDir, 'broken.json'), '{ not json', 'utf8');
    mkdirSync(join(root, 'samples', 'no-recordings-here'), { recursive: true });
    const ctx = fakeCtx({ rootDir: root });
    const hub = makeProviderHub(ctx);
    expect(hub.store.count()).toBe(1);
    // creating a second hub on the same database is idempotent
    const again = makeProviderHub({ ...ctx });
    expect(again.store.count()).toBe(1);
  });

  it('record() from the contract stores under the active provider id', () => {
    const hub = makeProviderHub(fakeCtx());
    hub.record(req() as CompleteRequest<unknown>, sample);
    expect(hub.store.byKey(exactKey(req()))?.provider).toBe('mock');
  });
});
