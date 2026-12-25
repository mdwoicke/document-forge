// The record of a flow picture download: every signed-in role may make one, it writes exactly one audit row with ids and
// the format only, a refusal writes nothing, and reading the flows or their pins writes nothing.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FlowData } from '../../../shared/types.ts';
import { DEFAULT_AREAS } from '../app.ts';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { INTERNAL_LINE } from '../export/common.ts';

const FLOW: FlowData = {
  description: 'A weekly file from delivery to acknowledgement.', state: 'future',
  steps: [
    { id: 's1', lane: 'Employer Group', laneType: 'people', label: 'Deliver weekly file', kind: 'start', change: 'unchanged', next: [{ to: 's2' }] },
    { id: 's2', lane: 'Intake Service', laneType: 'system', label: 'Pick up new file', kind: 'end', change: 'changed', next: [] },
  ],
};

let h: Harness, key: string, projectId: string, flowId: string, currentId: string, removedId: string, reqId: string;
const url = (id: string, p = key) => `/api/projects/${p}/flows/${id}/export-record`;
const post = (id: string, body: unknown, as?: string, p?: string) => h.call('POST', url(id, p), { ...(as ? { as } : {}), body });
interface Row { action: string; target: string | null; detail: string | null; project_id: string | null; user_name: string }
const rows = () => h.ctx.db.prepare('select action, target, detail, project_id, user_name from audit order by rowid').all() as unknown as Row[];

beforeAll(async () => {
  h = await startHarness('flow-export', ['pins', 'flow-export']);
  const p = await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Flow picture test' } });
  key = p.json.key; projectId = p.json.id;
  const add = async (body: unknown) => {
    const r = await h.call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body });
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
    return r.json.id as string;
  };
  flowId = await add({ kind: 'flow', title: 'Weekly file', data: FLOW });
  currentId = await add({ kind: 'flow', title: 'Weekly file today', data: { ...FLOW, state: 'current' } });
  removedId = await add({ kind: 'flow', title: 'Old file', data: FLOW });
  reqId = await add({ kind: 'requirement', title: 'Pick up the file', data: { statement: 'The system shall pick up the weekly file.', type: 'functional', priority: 'must' } });
  h.ctx.repo.updateNode(projectId, removedId, { status: 'retired' }, 'test');
});
afterAll(() => h.close());

let before = 0;
beforeEach(() => { before = rows().length; });
const added = () => rows().slice(before);

describe('flow picture download record', () => {
  it('is one of the route files the server loads, and it loads', () => {
    expect(DEFAULT_AREAS).toContain('flow-export');
    expect(h.ctx.areas).toEqual([{ name: 'pins', state: 'mounted' }, { name: 'flow-export', state: 'mounted' }]);
  });

  it.each([
    ['admin', 'svg', false, 'svg'], ['author', 'png', false, 'png'], ['reviewer', 'svg', true, 'svg with pins'], ['viewer', 'png', true, 'png with pins'],
  ] as const)('%s records %s (pins: %s) as one audit row', async (role, format, pins, detail) => {
    const t0 = Date.now();
    const r = await post(flowId, { format, pins }, role);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, marking: INTERNAL_LINE, projectKey: key, projectName: 'Flow picture test', at: expect.any(String) });
    expect(new Date(r.json.at).toISOString()).toBe(r.json.at);
    expect(Date.parse(r.json.at)).toBeGreaterThanOrEqual(t0);
    expect(Date.parse(r.json.at)).toBeLessThanOrEqual(Date.now());
    const who = (await h.call('GET', '/api/auth/me', { as: role })).json;
    expect(added()).toEqual([{ action: 'document.export', target: `process-flows:${flowId}`, detail, project_id: projectId, user_name: (who.user ?? who).displayName }]);
  });

  it('records a current-state flow too', async () => {
    expect((await post(currentId, { format: 'svg', pins: false }, 'viewer')).status).toBe(200);
    expect(added().map((a) => a.target)).toEqual([`process-flows:${currentId}`]);
  });

  it('refuses a signed-out caller and records nothing', async () => {
    const r = await post(flowId, { format: 'svg', pins: false });
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe('unauthenticated');
    expect(added()).toEqual([]);
  });

  it('answers 404 for a project or flow that is not there, a removed flow and an item that is not a flow', async () => {
    const body = { format: 'svg', pins: false };
    for (const r of [await post(flowId, body, 'admin', 'NOPE'), await post('FLW-99', body, 'admin'), await post(removedId, body, 'admin'), await post(reqId, body, 'admin')]) {
      expect(r.status).toBe(404);
      expect(r.json.error.code).toBe('not-found');
    }
    expect(added()).toEqual([]);
  });

  it('answers 400 for any other format or body', async () => {
    for (const body of [{ format: 'drawio', pins: false }, { format: 'SVG', pins: false }, { format: 'svg' }, { pins: true }, { format: 'svg', pins: 'yes' }, { format: 'svg', pins: false, note: 'x' }, {}, undefined]) {
      const r = await post(flowId, body, 'admin');
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error.code).toBe('invalid');
    }
    expect(added()).toEqual([]);
  });

  it('reading the flows or their pins writes nothing', async () => {
    for (const path of ['/nodes?kind=flow', `/nodes/${flowId}`, '/pins', `/pins/${flowId}`]) {
      expect((await h.call('GET', `/api/projects/${key}${path}`, { as: 'viewer' })).status, path).toBe(200);
    }
    expect((await h.call('GET', url(flowId), { as: 'viewer' })).status).toBe(404); // there is nothing to read here
    expect(added()).toEqual([]);
  });

  it('the offline preview uses the same marking line', () => {
    expect(readFileSync(new URL('../../../web/src/api/client.ts', import.meta.url), 'utf8')).toContain(`const OFFLINE_MARKING = '${INTERNAL_LINE}';`);
  });
});
