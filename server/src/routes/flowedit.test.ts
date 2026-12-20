// Talk to the diagram over HTTP: propose with the offline mock (read by the plain-words reader), propose with a
// connected model (a fake provider that returns edits; only steps and the request are sent), accept writing the flow as
// a human edit with an audit entry, a proposal outdated by a later change refused with 409, dismiss, roles and the list.
import { test, expect, beforeAll, afterAll, describe } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type CoreCtx } from '../app.ts';
import type { CompleteRequest, Provider, ProviderHub } from '../providers/types.ts';
import type { FlowData, GraphNode } from '../../../shared/types.ts';
import type { AcceptResult, FlowProposal } from '../../../shared/flowedit.ts';

const PASSWORD = 'demo-password-for-tests';
let dir: string, server: Server, base: string, ctx: CoreCtx, close: () => void;
const jars: Record<string, string> = {};
const seen: CompleteRequest<unknown>[] = [];
let providerId: Provider['id'] = 'mock';
let reply: unknown = { edits: [], notUnderstood: [] };

async function call(method: string, path: string, opts: { as?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { Origin: base };
  if (opts.as) headers.Cookie = jars[opts.as];
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined, headers: res.headers };
}

const FLOW: FlowData = {
  state: 'future', description: 'Pat Example in payroll receives the weekly file.',
  steps: [
    { id: 's1', lane: 'Employer', laneType: 'people', label: 'Deliver weekly file', kind: 'start', change: 'unchanged', next: [{ to: 's2' }] },
    { id: 's2', lane: 'Intake', laneType: 'system', label: 'Receive file', kind: 'step', change: 'unchanged', next: [{ to: 's3' }] },
    { id: 's3', lane: 'Operations', laneType: 'process', label: 'Manual review', kind: 'step', change: 'unchanged', next: [{ to: 's4' }] },
    { id: 's4', lane: 'Intake', laneType: 'system', label: 'Load records', kind: 'end', change: 'unchanged', next: [] },
  ],
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-flowedit-'));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, areas: ['flowedit', 'documents'], providers: false, quiet: true });
  ctx = made.ctx; close = made.close;
  const stub: Provider = {
    get id() { return providerId; },
    status: async () => ({ id: providerId, label: 'Stub', configured: true, active: true } as never),
    async complete<T>(req: CompleteRequest<T>) {
      seen.push(req as CompleteRequest<unknown>);
      return { output: req.schema.parse(reply), mode: 'live' as const, provider: 'claude', model: 'stub-model', inputTokens: 1, outputTokens: 1, cachedTokens: 0, durationMs: 1 };
    },
  } as Provider;
  ctx.providers = { active: () => stub, statuses: async () => [], record: () => undefined } as ProviderHub;
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const u of ['admin', 'author', 'viewer']) {
    const r = await call('POST', '/api/auth/login', { body: { username: u, password: PASSWORD } });
    jars[u] = (r.headers.get('set-cookie') ?? '').split(';')[0];
  }
});
afterAll(async () => {
  delete process.env.FORGE_DEMO_PASSWORD;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('talk to the diagram', () => {
  let key = '', pid = '';
  const path = (rest = '') => `/api/projects/${key}/flows/FLW-01/proposals${rest}`;

  test('set up a project with one future-state flow', async () => {
    const p = await call('POST', '/api/projects', { as: 'admin', body: { name: 'Flow edit test' } });
    key = p.json.key; pid = p.json.id;
    const f = await call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body: { kind: 'flow', title: 'Weekly file (future state)', data: FLOW } });
    expect(f.status).toBe(201);
    expect(f.json.id).toBe('FLW-01');
  });

  test('a viewer can list but not propose', async () => {
    expect((await call('GET', path(), { as: 'viewer' })).json).toEqual([]);
    expect((await call('POST', path(), { as: 'viewer', body: { text: 'remove manual review' } })).status).toBe(403);
  });

  let first: FlowProposal;
  test('with the offline mock the plain-words reader reads the request, and nothing is saved to the flow', async () => {
    providerId = 'mock';
    const r = await call('POST', path(), { as: 'author', body: { text: 'Rename receive file to Collect file and drop the manual review step. Make it faster' } });
    expect(r.status).toBe(201);
    first = r.json;
    expect(seen).toHaveLength(0);
    expect(first.readBy).toBe('parser');
    expect(first.edits).toEqual([{ op: 'rename', step: 's2', label: 'Collect file' }, { op: 'remove-step', step: 's3' }]);
    expect(first.editText).toEqual(["Rename 'Receive file' to 'Collect file'.", "Remove 'Manual review'; the steps before it go straight on to the steps after it."]);
    expect(first.notUnderstood).toEqual(['"Make it faster"']);
    expect(first.counts).toEqual({ added: 0, removed: 1, changed: 1 });
    expect(first.after.steps.map((s) => s.id)).toEqual(['s1', 's2', 's4']);
    expect(first.mermaid).toContain('class n_s3 removed');
    expect(first.documents).toContain('Process Flows');
    expect(first.status).toBe('open');
    const node = (await call('GET', `/api/projects/${key}/nodes/FLW-01`, { as: 'author' })).json as GraphNode<FlowData>;
    expect(node.data.steps).toHaveLength(4);
    expect(first.basedOn).toBe(node.updatedAt);
  });

  let fromModel: FlowProposal;
  test('with a connected model the model reads it, sent only the steps and the request; unknown ids are dropped with a reason', async () => {
    providerId = 'claude';
    reply = {
      edits: [
        { op: 'add-step', label: 'Check for duplicates', lane: 'Gateway', laneType: 'system', after: 's2', step: null, kind: null, before: null, linkLabel: null, from: null, to: null, replaces: null },
        { op: 'rename', step: 's42', label: 'Nothing' },
      ],
      notUnderstood: ['make it faster'],
    };
    const r = await call('POST', path(), { as: 'admin', body: { text: 'Add a duplicate check after receive file in a new Gateway lane; make it faster' } });
    expect(r.status).toBe(201);
    fromModel = r.json;
    expect(fromModel.readBy).toBe('model');
    expect(fromModel.edits).toEqual([{ op: 'add-step', label: 'Check for duplicates', lane: 'Gateway', laneType: 'system', after: 's2' }]);
    expect(fromModel.notUnderstood[0]).toBe('make it faster');
    expect(fromModel.notUnderstood[1]).toContain("'s42' is not a step of this flow");
    const req = seen[seen.length - 1];
    expect(req).toMatchObject({ stage: 'design', task: 'flowedit', promptVersion: 'flowedit@1' });
    expect(req.user).toContain('s2 | lane: Intake (system) | step | Receive file | leads to: s3');
    expect(req.user).toContain('Add a duplicate check');
    for (const absent of ['Pat Example', 'Weekly file (future state)', 'payroll']) expect(req.user).not.toContain(absent);
    expect(req.system).toMatch(/notUnderstood/);
    expect(req.system).toMatch(/Never invent systems/);
  });

  test('accepting a subset writes the flow as a human edit, audits it and outdates the other open proposal', async () => {
    const bad = await call('POST', path(`/${first.id}/accept`), { as: 'author', body: { only: [5] } });
    expect(bad.status).toBe(400);
    const r = await call('POST', path(`/${first.id}/accept`), { as: 'author', body: { only: [1] } });
    expect(r.status).toBe(200);
    const out = r.json as AcceptResult;
    expect(out.proposal.status).toBe('accepted');
    expect(out.proposal.edits).toEqual([{ op: 'remove-step', step: 's3' }]);
    expect(out.flow.data.steps.map((s) => s.id)).toEqual(['s1', 's2', 's4']);
    expect(out.flow.data.steps.find((s) => s.id === 's2')!.label).toBe('Receive file');
    const node = (await call('GET', `/api/projects/${key}/nodes/FLW-01`, { as: 'author' })).json as GraphNode<FlowData>;
    expect(node.humanEdited).toBe(true);
    expect(node.data.steps.find((s) => s.id === 's2')!.next).toEqual([{ to: 's4' }]);
    const audit = ctx.db.prepare(`select action, target, detail from audit where project_id = ? and action = 'flow.edit'`).all(pid) as { target: string; detail: string }[];
    expect(audit).toHaveLength(1);
    expect(audit[0].target).toBe('FLW-01');
    expect(audit[0].detail).toContain('1 removed (s3)');
    expect(audit[0].detail).not.toContain('Manual review');
    // the model's proposal was made against the old version
    const list = (await call('GET', path(), { as: 'viewer' })).json as FlowProposal[];
    expect(list.find((p) => p.id === fromModel.id)!.status).toBe('outdated');
    const late = await call('POST', path(`/${fromModel.id}/accept`), { as: 'admin', body: {} });
    expect(late.status).toBe(409);
    expect(late.json.error.message).toBe('The flow changed since this proposal; make it again.');
  });

  test('a person editing the flow outdates an open proposal too; accepting it is refused with 409', async () => {
    providerId = 'mock';
    const p = (await call('POST', path(), { as: 'author', body: { text: 'move load records to the Employer lane' } })).json as FlowProposal;
    expect(p.edits).toEqual([{ op: 'move-lane', step: 's4', lane: 'Employer', laneType: 'people' }]);
    const node = (await call('GET', `/api/projects/${key}/nodes/FLW-01`, { as: 'author' })).json as GraphNode<FlowData>;
    expect((await call('PATCH', `/api/projects/${key}/nodes/FLW-01`, { as: 'author', body: { data: { description: 'Edited.' } } })).status).toBe(200);
    expect((await call('POST', path(`/${p.id}/accept`), { as: 'author', body: {} })).status).toBe(409);
    expect(node.rev).toBeGreaterThan(0);
  });

  test('dismiss, and the list puts open proposals first', async () => {
    const p = (await call('POST', path(), { as: 'author', body: { text: 'rename load records to Load valid records' } })).json as FlowProposal;
    expect((await call('POST', path(`/${p.id}/dismiss`), { as: 'viewer' })).status).toBe(403);
    const open = (await call('POST', path(), { as: 'author', body: { text: 'remove deliver weekly file' } })).json as FlowProposal;
    expect((await call('POST', path(`/${p.id}/dismiss`), { as: 'author' })).json).toEqual({ ok: true });
    expect((await call('POST', path(`/${p.id}/accept`), { as: 'author', body: {} })).status).toBe(409);
    const list = (await call('GET', path(), { as: 'viewer' })).json as FlowProposal[];
    expect(list[0].id).toBe(open.id);
    expect(list.find((x) => x.id === p.id)!.status).toBe('dismissed');
    expect(list.map((x) => x.status).sort()).toEqual(['accepted', 'dismissed', 'open', 'outdated', 'outdated']);
  });

  test('a flow that does not exist, and an empty request', async () => {
    expect((await call('POST', `/api/projects/${key}/flows/FLW-99/proposals`, { as: 'author', body: { text: 'remove x' } })).status).toBe(404);
    expect((await call('POST', path(), { as: 'author', body: { text: '  ' } })).status).toBe(400);
  });
});
