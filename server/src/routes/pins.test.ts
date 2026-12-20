// Impact pin routes: read as any role, moves refused for a viewer, place / set aside / reset as a reviewer, a step
// that is not in the flow or an item not on it is refused, the audit names ids only; and the process-flows draw.io
// export with &pins=1 (without it the file is what it was).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { XMLValidator } from 'fast-xml-parser';
import { eligibilityFixture } from '../docs/fixture.ts';
import type { FlowData, GraphNode } from '../../../shared/types.ts';
import type { FlowPins, PinsOverview } from '../../../shared/pins.ts';
import { register } from './pins.ts';
import { register as registerDocs } from './documents.ts';
import { loadGraph } from '../docs/graph.ts';
import { exportFlows } from '../docs/uploads.ts';
import { flowsToDrawio } from '../export/drawio.ts';

let server: Server, base: string;
const f = eligibilityFixture();
for (const r of ['REQ-003', 'REQ-004', 'REQ-008', 'REQ-009']) f.repo.addEdge(f.project.id, r, 'FLW-01', 'derives');

async function call(method: string, path: string, opts: { role?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'x-test-role': opts.role ?? 'admin' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, json: type.includes('json') && buf.length ? JSON.parse(buf.toString('utf8')) : undefined, buf };
}
const P = '/api/projects/ELIG/pins';
const where = (fp: FlowPins, id: string) => {
  const pin = fp.pins.find((p) => p.items.some((i) => i.id === id));
  return { pin, item: pin?.items.find((i) => i.id === id) ?? fp.setAside.find((i) => i.id === id) };
};

beforeAll(async () => {
  const app = express();
  register(app, f.ctx);
  await registerDocs(app, f.ctx);
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

describe('pin routes', () => {
  it('reads the pins of every flow and of one flow as a viewer', async () => {
    const all = await call('GET', P, { role: 'viewer' });
    expect(all.status).toBe(200);
    const o = all.json as PinsOverview;
    expect(o.flows.map((x) => x.flowId)).toEqual(['FLW-01']);
    const one = await call('GET', `${P}/flw-01`, { role: 'viewer' });
    expect(one.status).toBe(200);
    expect((one.json as FlowPins).pins).toEqual(o.flows[0].pins);
    expect(where(one.json, 'STO-002').pin!.stepId).toBe('s4');
    expect((await call('GET', `${P}/FLW-99`)).status).toBe(404);
    expect((await call('GET', '/api/projects/NOPE/pins')).status).toBe(404);
  });

  it('refuses a move from a viewer', async () => {
    expect((await call('PUT', `${P}/FLW-01/items/STO-002`, { role: 'viewer', body: { stepId: 's5' } })).status).toBe(403);
    expect((await call('DELETE', `${P}/FLW-01/items/STO-002`, { role: 'viewer' })).status).toBe(403);
  });

  it('lets a reviewer place an item, set one aside and reset it', async () => {
    const put = await call('PUT', `${P}/FLW-01/items/STO-002`, { role: 'reviewer', body: { stepId: 's5' } });
    expect(put.status).toBe(200);
    const moved = where(put.json, 'STO-002');
    expect(moved.pin!.stepId).toBe('s5');
    expect(moved.item).toMatchObject({ placement: 'person', suggestedStepId: 's4', movedBy: 'Test reviewer' });
    expect(moved.item!.why).toMatch(/^Placed by Test reviewer on \d{1,2} [A-Z][a-z]{2} \d{4}\.$/);

    const whole = await call('PUT', `${P}/FLW-01/items/CMP-02`, { role: 'author', body: { stepId: null } });
    expect(where(whole.json, 'CMP-02').pin!.n).toBe(0);

    const aside = await call('PUT', `${P}/FLW-01/items/RSK-01`, { role: 'reviewer', body: { stepId: 'set-aside' } });
    expect((aside.json as FlowPins).setAside.map((i) => i.id)).toEqual(['RSK-01']);
    expect((aside.json as FlowPins).byPerson).toBe(3);

    const reset = await call('DELETE', `${P}/FLW-01/items/STO-002`, { role: 'reviewer' });
    expect(reset.status).toBe(200);
    expect(where(reset.json, 'STO-002')).toMatchObject({ item: { placement: 'suggested' } });
    expect(where(reset.json, 'STO-002').pin!.stepId).toBe('s4');
  });

  it('refuses a step that is not in the flow, an item not on it and a bad body', async () => {
    const bad = await call('PUT', `${P}/FLW-01/items/STO-002`, { role: 'reviewer', body: { stepId: 's99' } });
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toMatch(/no step "s99"/);
    const notOn = await call('PUT', `${P}/FLW-01/items/TC-0001`, { role: 'reviewer', body: { stepId: 's2' } });
    expect(notOn.status).toBe(404);
    expect(notOn.json.error.message).toMatch(/not linked to flow FLW-01/);
    expect((await call('PUT', `${P}/FLW-01/items/STO-002`, { role: 'reviewer', body: { stepId: 3 } })).status).toBe(400);
    expect((await call('PUT', `${P}/FLW-01/items/STO-002`, { role: 'reviewer', body: {} })).status).toBe(400);
  });

  it('audits each move by item id and place, never the item text', async () => {
    const log = f.repo.auditLog.filter((a) => a.action === 'flow.pin-move');
    expect(log.map((a) => a.detail)).toEqual([
      'Placed STO-002 on step 5 of 10 (s5).',
      'Placed CMP-02 on the whole flow.',
      'Set RSK-01 aside as not about this flow.',
      'Reset STO-002 to the suggested place.',
    ]);
    expect(log.every((a) => a.target === 'FLW-01' && a.userName)).toBe(true);
    const text = JSON.stringify(log);
    for (const words of ['Validate each member record', 'Late file delivery', 'Eligibility record validator']) expect(text).not.toContain(words);
  });

  it('exports the process flows to draw.io with pins only when asked', async () => {
    const plain = await call('GET', '/api/projects/ELIG/documents/process-flows/export?format=drawio');
    expect(plain.status).toBe(200);
    const flows = exportFlows(loadGraph(f.ctx, f.project.id)) as GraphNode<FlowData>[];
    expect(plain.buf.toString('utf8')).toBe(flowsToDrawio(flows));
    const pinned = await call('GET', '/api/projects/ELIG/documents/process-flows/export?format=drawio&pins=1');
    expect(pinned.status).toBe(200);
    const xml = pinned.buf.toString('utf8');
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml).toContain('<UserObject label="0"');
    expect(xml).toContain('FLW-01-pins-trays');
    expect(xml).toContain('Set aside as not about this flow (1)');
  });
});
