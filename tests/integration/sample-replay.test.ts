// The shipped sample runs from upload to full package offline, from recordings alone.
//
// A real createApp on a temporary data folder and port 0, provider mock, no network model calls. The sample is
// loaded through the same code path as an upload, every model stage is driven over HTTP the way a person would,
// and every model call must be answered by an exact recording (no near-key fallback, no rule-based drafting).
// Then every document is exported in every format, the package zip, the Jira CSV, a dry run and two pushes to the
// bundled fake Jira, the automation project and the dashboard are built, and BRD v2 is uploaded and its ripple
// and stale-only regeneration replayed too.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import JSZip from 'jszip';
import { createApp, type CoreCtx } from '../../server/src/app.ts';
import type { ForgeProviderHub } from '../../server/src/providers/index.ts';
import { startFakeJira, type FakeJira } from '../../server/src/jira/fake-server.ts';
import type { GraphEdge, GraphNode, RequirementData, Ripple } from '../../shared/types.ts';
import { Client, drive, type DriveSummary } from '../../scripts/drive.ts';
import { checkPackage, type PackageReport } from '../../scripts/check-package.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const SAMPLE = join(ROOT, 'samples', 'eligibility-intake');
/** What the live recording run produced: the counts replay must reproduce, and the v2 change set. */
const EXPECTED = JSON.parse(readFileSync(join(SAMPLE, 'recorded-run.json'), 'utf8')) as {
  v1: { counts: Record<string, number> };
  v2: { counts: Record<string, number>; changed: string[]; added: string[]; removed: string[]; stale: number; staleByKind: Record<string, number>; review: number };
};

let dir: string;
let server: Server;
let ctx: CoreCtx;
let close: () => void;
let base: string;
let jira: FakeJira;
const password = 'sample-replay-password';
const exact = { hits: 0, misses: [] as string[] };
const log: string[] = [];
let c: Client;
let v1: DriveSummary;
let v1Nodes: GraphNode[];
let v1Edges: GraphEdge[];
let pkg: PackageReport;
let v2: DriveSummary;

const staleOf = (r: Ripple) => new Set(r.stale.map((s) => s.nodeId));

/** Nodes per counting key, as drive() counts them. */
function countsOf(s: DriveSummary): Record<string, number> {
  const out = { ...s.counts };
  delete out['(heuristic)'];
  return out;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-sample-replay-'));
  process.env.FORGE_DEMO_PASSWORD = password;
  process.env.FORGE_DOCX_ESTIMATE_LIMIT = '600'; // keep the run short; real exports estimate every document
  const made = await createApp({ dataDir: join(dir, 'data'), port: 0, quiet: true });
  delete process.env.FORGE_DEMO_PASSWORD;
  ctx = made.ctx; close = made.close;
  // Count exact-key lookups by the mock provider: a miss means a payload differs from the recorded run.
  const hub = ctx.providers as ForgeProviderHub;
  const byKey = hub.store.byKey.bind(hub.store);
  hub.store.byKey = (key: string) => {
    const r = byKey(key);
    if (r) exact.hits++; else exact.misses.push(key);
    return r;
  };
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  jira = await startFakeJira(0, { projects: ['HEFI'] });
  c = new Client(base);
  await c.post('/api/auth/login', { username: 'admin', password });
}, 60_000);

afterAll(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await jira?.close();
  close?.();
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('sample project, replayed offline', () => {
  it('ships recordings for the sample and uses the offline provider', async () => {
    expect(existsSync(join(SAMPLE, 'recordings'))).toBe(true);
    expect((ctx.providers as ForgeProviderHub).store.count()).toBeGreaterThan(20);
  });

  it('drives every model stage from upload to documents from exact recordings', async () => {
    v1 = await drive({ base, user: 'admin', password, project: 'HEFI', provider: 'mock', loadSample: 'reset', expectReplay: true, results: true, pollMs: 25, log: (l) => log.push(l) });
    expect(v1.runs.map((r) => r.stage)).toEqual(['understand', 'quality', 'design', 'backlog', 'tests', 'documents']);
    for (const r of v1.runs) {
      expect(r.status, r.stage).toBe('succeeded');
      expect(r.mode, r.stage).toBe('replay');
      expect(r.calls, r.stage).toBeGreaterThan(0);
    }
    expect(exact.misses, 'payloads that differ from the recorded run').toEqual([]);
    expect(exact.hits).toBe(v1.runs.reduce((a, r) => a + r.calls, 0));
    expect(v1.counts['(heuristic)'] ?? 0).toBe(0);
    expect(countsOf(v1)).toEqual(EXPECTED.v1.counts);
    v1Nodes = await c.get<GraphNode[]>('/api/projects/HEFI/nodes');
    v1Edges = await c.get<GraphEdge[]>('/api/projects/HEFI/edges');
    // Every model call was served by the offline provider, never by a live model.
    const settings = await c.get<{ active: string }>('/api/settings/provider');
    expect(settings.active).toBe('mock');
  }, 300_000);

  it('every generated item cites a source sentence or is flagged as an assumption', () => {
    const live = v1Nodes.filter((n) => n.status !== 'retired');
    const neither = live.filter((n) => !n.citations.length && !n.assumption && !(n.kind === 'backlog' && (n.data as { level?: number }).level === 0));
    expect(neither.map((n) => `${n.id} (${n.kind})`)).toEqual([]);
    for (const r of live.filter((n) => n.kind === 'requirement')) expect(r.citations.length > 0 || r.assumption, r.id).toBe(true);
    // Tests and stories are reachable from a requirement.
    const verified = new Set(v1Edges.filter((e) => e.type === 'verifies').map((e) => e.from));
    for (const t of live.filter((n) => n.kind === 'test')) expect(verified.has(t.id), t.id).toBe(true);
  });

  it('renders all 31 documents and exports each in every format, plus the package, Jira CSV, automation and dashboard', async () => {
    pkg = await checkPackage(c, 'HEFI', () => undefined);
    expect(pkg.problems).toEqual([]);
    expect(pkg.documents).toHaveLength(31);
    const formats = new Set(pkg.documents.flatMap((d) => d.exports.map((e) => e.format)));
    for (const f of ['docx', 'pdf', 'md', 'xlsx', 'drawio']) expect(formats.has(f), f).toBe(true);
    expect(pkg.packageZip.files).toBeGreaterThanOrEqual(31);
    const zip = await JSZip.loadAsync((await c.raw('/api/projects/HEFI/export/package')).body);
    expect(Object.keys(zip.files).some((f) => /(^|\/)INDEX\.md$/.test(f))).toBe(true);
    expect(pkg.jira.errors).toBe(0);
    expect(pkg.jira.rows).toBeGreaterThan(0);
    expect(pkg.automation.files).toBeGreaterThan(10);
    // 12 recorded runs are loaded; the last one executes nearly every planned test.
    expect(pkg.dashboard.planned).toBe(EXPECTED.v1.counts.test);
    expect(pkg.dashboard.executed).toBeGreaterThan(pkg.dashboard.planned * 0.9);
    expect(pkg.dashboard.verdict.length).toBeGreaterThan(10);
    const runs = await c.get<{ source: string; unmatched: number }[]>('/api/projects/HEFI/results/runs');
    expect(runs.filter((r) => r.source === 'sample')).toHaveLength(12);
    expect(runs.every((r) => r.unmatched === 0)).toBe(true);
  }, 300_000);

  it('dry-runs and pushes the backlog to the fake Jira, and a second push changes nothing', async () => {
    await c.put('/api/projects/HEFI/jira/mapping', { site: jira.url, email: 'replay@example.test', token: 'fake-token', projectKey: 'HEFI' });
    const dr1 = await c.post<{ id: string; confirmToken: string; totals: { create: number; update: number; skip: number } }>('/api/projects/HEFI/jira/dry-run');
    expect(dr1.totals.create).toBeGreaterThanOrEqual(pkg.jira.rows);
    const p1 = await c.post<{ created: number; updated: number; failed: unknown[] }>('/api/projects/HEFI/jira/push', { dryRunId: dr1.id, confirmToken: dr1.confirmToken });
    expect(p1.failed).toEqual([]);
    expect(p1.created).toBe(dr1.totals.create);
    const dr2 = await c.post<{ id: string; confirmToken: string; totals: { create: number; update: number; skip: number } }>('/api/projects/HEFI/jira/dry-run');
    expect(dr2.totals.create).toBe(0);
    expect(dr2.totals.update).toBe(0);
    const p2 = await c.post<{ created: number; updated: number; failed: unknown[] }>('/api/projects/HEFI/jira/push', { dryRunId: dr2.id, confirmToken: dr2.confirmToken });
    expect(p2.created).toBe(0);
    expect(p2.updated).toBe(0);
    expect(p2.failed).toEqual([]);
  }, 300_000);

  it('uploads BRD v2, flags exactly the changed requirements, and replays the stale-only regeneration', async () => {
    exact.misses.length = 0;
    v2 = await drive({ base, user: 'admin', password, project: 'HEFI', provider: 'mock', expectReplay: true, v2: true, pollMs: 25, log: (l) => log.push(l) });
    const ripple = v2.ripple as unknown as Ripple;
    const src = (id?: string) => (v1Nodes.find((n) => n.id === id) as GraphNode<RequirementData> | undefined)?.data.sourceRef;
    const changed = [...new Set(ripple.requirementChanges.filter((x) => x.change === 'changed').map((x) => src(x.nodeId)))].sort();
    const removed = [...new Set(ripple.requirementChanges.filter((x) => x.change === 'removed').map((x) => src(x.nodeId)))].sort();
    const added = ripple.requirementChanges.filter((x) => x.change === 'added').map((x) => /\b(BR-\d{3})\b/.exec(x.after ?? '')?.[1] ?? x.after ?? '').sort();
    expect(changed).toEqual(['BR-002', 'BR-006', 'BR-027', 'BR-034', 'BR-035']);
    expect(removed).toEqual(['BR-031', 'BR-043']);
    expect(added).toEqual(['BR-046', 'BR-047', 'BR-048']);
    expect(changed).toEqual(EXPECTED.v2.changed);
    expect(removed).toEqual(EXPECTED.v2.removed);
    expect(added).toEqual(EXPECTED.v2.added);
    expect(ripple.stale.length).toBe(EXPECTED.v2.stale);
    const byKind: Record<string, number> = {};
    for (const x of ripple.stale) byKind[x.kind] = (byKind[x.kind] ?? 0) + 1;
    expect(byKind).toEqual(EXPECTED.v2.staleByKind);
    // A tight stale set: only items whose own sources changed. Parents and shared components are flagged for review.
    const count = (kind: string) => v1Nodes.filter((n) => n.kind === kind).length;
    expect(byKind.backlog ?? 0).toBeLessThan(count('backlog') * 0.2);
    expect(byKind.test ?? 0).toBeLessThan(count('test') * 0.2);
    const review = (ripple as Ripple & { review?: { nodeId: string; kind: string; reason: string }[] }).review ?? [];
    // The recorded run's review set (parents, shared components, answered questions), plus existing stories that may
    // overlap a new or reworded requirement: the story already worded for the 5% threshold, and the clearinghouse
    // rejection notice beside the new rejection e-mail.
    const overlap = review.filter((r) => r.reason.startsWith('May overlap'));
    expect(review.length - overlap.length).toBe(EXPECTED.v2.review);
    expect(overlap.map((r) => `${r.nodeId} ${r.reason}`)).toEqual(['STO-030 May overlap reworded requirement BR-035.', 'STO-107 May overlap new requirement BR-048.']);
    expect(new Set(review.map((r) => r.nodeId)).size).toBe(review.length);
    // Documents: only those that draw on a stale item, each with a count.
    expect(ripple.staleDocs.length).toBeGreaterThan(0);
    for (const d of ripple.staleDocs) expect(ripple.staleDocItems?.[d], d).toBeGreaterThan(0);
    for (const r of review) expect(staleOf(ripple).has(r.nodeId), r.nodeId).toBe(false);
    // Every stale item is reached from one of the changed or removed requirements.
    const roots = new Set(ripple.requirementChanges.map((x) => x.nodeId).filter(Boolean));
    for (const x of ripple.stale) expect(roots.has(x.via[0]), `${x.nodeId} via ${x.via.join('>')}`).toBe(true);
    for (const r of v2.runs) {
      expect(r.status, r.stage).toBe('succeeded');
      if (r.calls > 0) expect(r.mode, r.stage).toBe('replay');
    }
    expect(exact.misses, 'payloads that differ from the recorded v2 run').toEqual([]);
    expect(v2.counts['(heuristic)'] ?? 0).toBe(0);
    expect(countsOf(v2)).toEqual(EXPECTED.v2.counts);
    // The person's edit survived and the regeneration was offered beside it.
    expect(v2.humanEdited).toBeTruthy();
    const edited = await c.get<GraphNode>(`/api/projects/HEFI/nodes/${v2.humanEdited}`);
    expect(edited.humanEdited).toBe(true);
    expect(edited.title).toMatch(/agreed with Enrollment Operations/);
    const proposals = await c.get<{ nodeId: string; state: string }[]>('/api/projects/HEFI/proposals');
    expect(proposals.some((p) => p.nodeId === v2.humanEdited && p.state === 'open')).toBe(true);
    // Items outside the ripple keep their ids.
    const staleIds = new Set(ripple.stale.map((s) => s.nodeId));
    const after = new Set((await c.get<GraphNode[]>('/api/projects/HEFI/nodes')).map((n) => n.id));
    const untouched = v1Nodes.filter((n) => !staleIds.has(n.id));
    expect(untouched.filter((n) => !after.has(n.id)).map((n) => n.id)).toEqual([]);
  }, 300_000);
});
