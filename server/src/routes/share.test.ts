// Share pack routes: offers and packs, create (roles, audit without question text), preview before saving, update
// with wording edits (protected cells stay as generated), export to Word, PDF, Excel and an unsent .eml, the email
// text and delete. Then every kind of pack on the bundled sample, replayed offline through the design stage.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { eligibilityFixture, PROJECT_ID } from '../docs/fixture.ts';
import type { QuestionData } from '../../../shared/types.ts';
import type { PackModel, ShareOverview, SharePack, PackEmail } from '../../../shared/share.ts';
import { register } from './share.ts';
import { createApp, type CoreCtx } from '../app.ts';
import { Client, drive } from '../../../scripts/drive.ts';

let server: Server, base: string;
const f = eligibilityFixture();

async function call(method: string, path: string, opts: { role?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'x-test-role': opts.role ?? 'admin' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, json: type.includes('json') && buf.length ? JSON.parse(buf.toString('utf8')) : undefined, buf, headers: res.headers };
}
const P = '/api/projects/ELIG/share';
const visible = (m: PackModel) => JSON.stringify([m.pack, m.blocks.map((b) => (b.t === 'table' ? [b.columns, b.rows.map((r) => r.cells)] : 'text' in b ? b.text : ''))]);

beforeAll(async () => {
  const app = express();
  register(app, f.ctx);
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

describe('share routes', () => {
  let pack: SharePack;

  it('lists offers and no packs yet, for any role', async () => {
    const r = await call('GET', P, { role: 'viewer' });
    expect(r.status).toBe(200);
    const o = r.json as ShareOverview;
    expect(o.packs).toEqual([]);
    expect(o.offers.find((x) => x.kind === 'questions')!.audiences.map((a) => a.key)).toEqual(['role:enrollment-operations-lead', 'role:information-security-officer']);
  });

  it('previews a pack before saving, with edits, and saves nothing', async () => {
    const r = await call('POST', `${P}/preview`, { role: 'viewer', body: { kind: 'questions', audienceKey: 'role:enrollment-operations-lead', replyBy: '2027-01-20', edits: { header: { ask: 'Two quick questions.' } } } });
    expect(r.status).toBe(200);
    const m = r.json as PackModel;
    expect(m.pack.ask).toBe('Two quick questions.');
    expect(m.pack.ref).toBe('ELIG-PK-NEW');
    expect((await call('GET', P)).json.packs).toEqual([]);
  });

  it('refuses to create for a viewer, and refuses bad input', async () => {
    expect((await call('POST', `${P}/packs`, { role: 'viewer', body: { kind: 'questions', audienceKey: 'role:enrollment-operations-lead' } })).status).toBe(403);
    expect((await call('POST', `${P}/packs`, { body: { kind: 'letters', audienceKey: 'x' } })).status).toBe(400);
    expect((await call('POST', `${P}/packs`, { body: { kind: 'questions', audienceKey: 'role:enrollment-operations-lead', replyBy: 'soon' } })).status).toBe(400);
    expect((await call('POST', `${P}/packs`, { body: { kind: 'assumptions', audienceKey: 'role:enrollment-operations-lead' } })).status).toBe(404);
  });

  it('creates a pack for a reviewer, snapshots its items and audits without the question text', async () => {
    const r = await call('POST', `${P}/packs`, { role: 'reviewer', body: { kind: 'questions', audienceKey: 'role:enrollment-operations-lead', replyBy: '2027-01-20', from: 'Business Analyst' } });
    expect(r.status).toBe(201);
    pack = r.json as SharePack;
    expect(pack).toMatchObject({ id: 'ELIG-PK-001', kind: 'questions', audienceLabel: 'Enrollment Operations Lead', status: 'prepared', replyBy: '2027-01-20', from: 'Business Analyst' });
    expect(pack.items.map((i) => i.ref)).toEqual(['Q-01', 'Q-02']);
    const a = f.repo.auditLog.filter((x) => x.action === 'share.pack-create');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ projectId: PROJECT_ID, target: 'ELIG-PK-001' });
    expect(JSON.stringify(a)).not.toMatch(/set share of its records|plan-year start date/);
  });

  it('stays the same after a question in it is answered', async () => {
    const q = f.repo.node<QuestionData>(PROJECT_ID, 'Q-01')!;
    f.repo.updateNode<QuestionData>(PROJECT_ID, 'Q-01', { data: { ...q.data, answer: 'Reject above 5%.', answeredBy: 'Test admin', answeredAt: q.createdAt } }, 'Test admin', { human: true });
    const again = (await call('GET', `${P}/packs/elig-pk-001`, { role: 'viewer' })).json as SharePack;
    expect(again.items).toEqual(pack.items);
    const m = (await call('GET', `${P}/packs/ELIG-PK-001/preview`)).json as PackModel;
    const t = m.blocks.find((b) => b.t === 'table');
    expect(t?.t === 'table' && t.rows.map((r) => r.cells[0])).toEqual(['Q-01', 'Q-02']);
    expect(m.pack.ref).toBe('ELIG-PK-001');
  });

  it('updates wording: header and a cell survive preview and export, protected cells do not change, stale keys are ignored', async () => {
    const edits = {
      header: { title: 'Two questions on the intake rules' },
      blocks: { 'share-pack:p:intro': 'Two short questions about the intake rules.', 'share-pack:p:nothing': 'stale' },
      cells: { 'share-pack:table:questions:Q-02:2': 'Which plan types does the start-date rule cover?', 'share-pack:table:questions:Q-02:0': 'Q-99', 'share-pack:table:questions:Q-02:4': 'filled in', 'share-pack:table:questions:Q-55:2': 'stale' },
    };
    expect((await call('PUT', `${P}/packs/ELIG-PK-001`, { role: 'viewer', body: { edits } })).status).toBe(403);
    const r = await call('PUT', `${P}/packs/ELIG-PK-001`, { role: 'author', body: { edits, note: 'Thank you for your help.' } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ title: 'Two questions on the intake rules', note: 'Thank you for your help.', editedBy: 'Test author' });
    const m = (await call('GET', `${P}/packs/ELIG-PK-001/preview`)).json as PackModel;
    expect(m.pack.title).toBe('Two questions on the intake rules');
    expect(m.pack.note).toBe('Thank you for your help.');
    const t = m.blocks.find((b) => b.id === 'share-pack:table:questions');
    if (!t || t.t !== 'table') throw new Error('no table');
    expect(t.rows[1].cells).toEqual(['Q-02', 'No', 'Which plan types does the start-date rule cover?', expect.any(String), '']);
    expect(visible(m)).not.toMatch(/stale|Q-99|filled in/);
    const docx = await call('GET', `${P}/packs/ELIG-PK-001/export?format=docx`);
    expect(docx.status).toBe(200);
    const xml = await (await JSZip.loadAsync(docx.buf)).file('word/document.xml')!.async('string');
    expect(xml).toContain('Which plan types does the start-date rule cover?');
    expect(xml).toContain('Two short questions about the intake rules.');
    expect(xml).toContain('ELIG-PK-001');
    const audit = f.repo.auditLog.filter((x) => x.action === 'share.pack-update');
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toMatch(/start-date rule|intake rules|Thank you/);
  });

  it('edits {} restores the generated wording and title', async () => {
    const r = await call('PUT', `${P}/packs/ELIG-PK-001`, { body: { edits: {} } });
    expect(r.json.edits).toBeUndefined();
    expect(r.json.title).toBe('Questions for the Enrollment Operations Lead');
    const m = (await call('GET', `${P}/packs/ELIG-PK-001/preview`)).json as PackModel;
    expect(m.pack.title).toBe('Questions for the Enrollment Operations Lead');
    expect(JSON.stringify(m)).not.toMatch(/start-date rule cover/);
  });

  it('changing the refs keeps the snapshot of items already in the pack, even one answered since, and refuses refs not on offer', async () => {
    // Q-01 was answered above: it is no longer on offer, but it is in the pack, so it can be kept
    const keep = await call('PUT', `${P}/packs/ELIG-PK-001`, { body: { refs: ['Q-01', 'Q-02'] } });
    expect(keep.status).toBe(200);
    expect((keep.json as SharePack).items).toEqual(pack.items);
    const r = await call('PUT', `${P}/packs/ELIG-PK-001`, { body: { refs: ['Q-02'] } });
    expect(r.status).toBe(200);
    expect((r.json as SharePack).items).toEqual([pack.items[1]]);
    expect((await call('PUT', `${P}/packs/ELIG-PK-001`, { body: { refs: ['Q-03'] } })).status).toBe(400);
    expect((await call('PUT', `${P}/packs/ELIG-PK-001`, { body: { refs: [] } })).status).toBe(400);
  });

  it('exports PDF, Excel and an unsent .eml with the Word file attached', async () => {
    const pdf = await call('GET', `${P}/packs/ELIG-PK-001/export?format=pdf`, { role: 'viewer' });
    expect(pdf.status).toBe(200);
    expect(pdf.buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.headers.get('content-disposition')).toMatch(/ELIG-PK-001-Questions-for-the-Enrollment-Operations-Lead\.pdf/);
    const xlsx = await call('GET', `${P}/packs/ELIG-PK-001/export?format=xlsx`);
    expect(xlsx.status).toBe(200);
    expect(xlsx.buf.subarray(0, 2).toString()).toBe('PK');
    const eml = await call('GET', `${P}/packs/ELIG-PK-001/export?format=eml`);
    expect(eml.status).toBe(200);
    expect(eml.headers.get('content-type')).toMatch(/message\/rfc822/);
    const text = eml.buf.toString('utf8');
    expect(text.startsWith('X-Unsent: 1\r\n')).toBe(true);
    expect(text.split('\r\n\r\n')[0]).not.toMatch(/^(To|From):/im);
    const att = text.split(/\r\n--[^\r\n]+\r\n/).find((p) => p.includes('Content-Disposition: attachment'))!;
    const word = Buffer.from(att.split('\r\n\r\n')[1].replace(/\r\n|--.*$/gs, ''), 'base64');
    expect(word.subarray(0, 2).toString()).toBe('PK');
    expect((await call('GET', `${P}/packs/ELIG-PK-001/export?format=md`)).status).toBe(400);
    expect(f.repo.auditLog.filter((x) => x.action === 'share.pack-export').map((x) => x.detail)).toEqual(['docx', 'pdf', 'xlsx', 'eml']);
  });

  it('gives the email text', async () => {
    const e = (await call('GET', `${P}/packs/ELIG-PK-001/email`, { role: 'viewer' })).json as PackEmail;
    expect(e.subject).toMatch(/^\[ELIG-PK-001\] /);
    expect(e.body).toMatch(/It covers 1 question\./);
    expect(e.mailto).toMatch(/^mailto:\?subject=/);
    expect(e.attachmentName).toMatch(/^ELIG-PK-001-.*\.docx$/);
  });

  it('deletes for a reviewer only, audited, and never reuses the number', async () => {
    expect((await call('DELETE', `${P}/packs/ELIG-PK-001`, { role: 'viewer' })).status).toBe(403);
    expect((await call('DELETE', `${P}/packs/ELIG-PK-001`, { role: 'reviewer' })).status).toBe(200);
    expect((await call('GET', `${P}/packs/ELIG-PK-001`)).status).toBe(404);
    expect(f.repo.auditLog.some((x) => x.action === 'share.pack-delete' && x.target === 'ELIG-PK-001')).toBe(true);
    const r = await call('POST', `${P}/packs`, { body: { kind: 'wording', audienceKey: 'author' } });
    expect(r.json.id).toBe('ELIG-PK-002');
  });
  it('leaves out items already in an open pack unless they are chosen again', async () => {
    const first = (await call('POST', `${P}/packs`, { body: { kind: 'questions', audienceKey: 'role:enrollment-operations-lead' } })).json as SharePack;
    const aud = ((await call('GET', P)).json as ShareOverview).offers.find((o) => o.kind === 'combined')!.audiences.find((a) => a.key === 'role:enrollment-operations-lead')!;
    expect(aud.alreadyOut).toEqual(first.items.map((i) => ({ ref: i.ref, packId: first.id })));
    const all = await call('POST', `${P}/packs`, { body: { kind: 'combined', audienceKey: 'role:enrollment-operations-lead' } });
    if (aud.alreadyOut!.length === aud.items) { expect(all.status).toBe(409); expect(all.json.error.message).toMatch(new RegExp(first.id)); }
    else expect((all.json as SharePack).items.map((i) => i.ref)).not.toContain(first.items[0].ref);
    const again = await call('POST', `${P}/packs`, { body: { kind: 'combined', audienceKey: 'role:enrollment-operations-lead', refs: first.items.map((i) => i.ref) } });
    expect(again.status).toBe(201);
  });
});

// ---------------------------------------------------------------- the bundled sample, replayed offline
describe('every kind of pack on the bundled sample', () => {
  const password = 'share-sample-password';
  let dir: string, srv: Server, url: string, close: () => void, c: Client, ctx: CoreCtx;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'forge-share-sample-'));
    process.env.FORGE_DEMO_PASSWORD = password;
    const made = await createApp({ dataDir: join(dir, 'data'), port: 0, quiet: true });
    delete process.env.FORGE_DEMO_PASSWORD;
    ctx = made.ctx; close = made.close;
    srv = made.app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    c = new Client(url);
    await c.post('/api/auth/login', { username: 'admin', password });
    await drive({ base: url, user: 'admin', password, project: 'HEFI', provider: 'mock', loadSample: 'reset', expectReplay: true, through: 'design', pollMs: 25, log: () => undefined });
    // record one working assumption with a stated value, so the assumptions pack has something to carry
    const qs = await c.get<{ id: string; data: QuestionData }[]>('/api/projects/HEFI/nodes?kind=question');
    const open = qs.find((q) => !q.data.answer)!;
    await c.post(`/api/projects/HEFI/questions/${open.id}/accept`, { note: 'Files are held for one business day, then rejected.' });
  }, 240_000);
  afterAll(async () => {
    await new Promise<void>((r) => (srv ? srv.close(() => r()) : r()));
    close?.();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('offers every kind it has items for, and builds each pack in plain words with reply tables', async () => {
    const o = await c.get<ShareOverview>('/api/projects/HEFI/share');
    const counts = Object.fromEntries(o.offers.map((x) => [x.kind, x.audiences.reduce((n, a) => n + a.items, 0)]));
    expect(counts.questions).toBeGreaterThan(0);
    expect(counts.decisions).toBeGreaterThan(0);
    expect(counts.wording).toBeGreaterThan(0);
    expect(counts.partner).toBeGreaterThan(0);
    // after a replay only the one assumption accepted above has a stated value
    expect(counts.assumptions).toBe(1);
    for (const offer of o.offers) {
      for (const a of offer.audiences) {
        const m = await c.post<PackModel>('/api/projects/HEFI/share/preview', { kind: offer.kind, audienceKey: a.key });
        expect(m.type).toBe('share-pack');
        expect(m.pack.preparedFor).toBe(a.label);
        expect(m.blocks.some((b) => b.t === 'table' && b.reply)).toBe(true);
        expect(visible(m)).not.toMatch(/\b(node|graph|stage|gate|heuristic)\b/i);
        expect(m.blocks.at(-2)).toMatchObject({ t: 'h', text: 'What happens next' });
      }
    }
    void ctx;
  }, 120_000);
});
