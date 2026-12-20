// The /replies routes: import a returned file or pasted text, review it against the graph as it is now, and record
// only the ticked rows through the app's own answer and edit actions.
import { test, expect, beforeAll, afterAll, describe } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Document, Packer, Paragraph, Table, TableRow, TableCell } from 'docx';
import { createApp, type CoreCtx } from '../app.ts';
import { createPack } from '../share/store.ts';
import type { PackItem, ReplyImport, SharePack } from '../../../shared/share.ts';

const PASSWORD = 'demo-password-for-tests';
let dir: string, server: Server, base: string, ctx: CoreCtx, close: () => void;
const jars: Record<string, string> = {};

async function call(method: string, path: string, opts: { as?: string; body?: unknown; form?: FormData } = {}) {
  const headers: Record<string, string> = { Origin: base };
  if (opts.as) headers.Cookie = jars[opts.as];
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) });
  const text = await res.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
  return { status: res.status, json };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-replies-'));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, areas: ['share', 'share-replies'], providers: false, quiet: true });
  ctx = made.ctx; close = made.close;
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const u of ['admin', 'author', 'reviewer', 'viewer']) {
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: PASSWORD }) });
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

describe('share pack replies', () => {
  let key = '', pid = '', pack: SharePack, wpack: SharePack, dpack: SharePack;
  const R = (id: string) => `/api/projects/${key}/share/packs/${id}/replies`;
  const node = (id: string) => ctx.repo.node<any>(pid, id)!;

  test('set up: questions, an accepted assumption, requirements and three packs', async () => {
    const p = await call('POST', '/api/projects', { as: 'admin', body: { name: 'Replies test' } });
    key = p.json.key; pid = p.json.id;
    for (const s of ['Rejected files are kept.', 'Files are held for 4 hours.']) {
      await call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body: { kind: 'requirement', title: s, data: { statement: s, type: 'functional', priority: 'must', quality: { ambiguity: 30, testability: 30, completeness: 30, overall: 30, issues: [{ dimension: 'ambiguity', note: 'How long?', suggestion: 'Rejected files are kept for 7 years.' }] } } } });
    }
    for (const n of [1, 2, 3, 4, 5]) {
      await call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body: { kind: 'question', title: `Q${n}`, data: { question: `Question number ${n}?`, addressedTo: 'Operations Manager', why: 'It matters.', blocking: n < 3 } } });
    }
    ctx.repo.addEdge(pid, 'REQ-001', 'REQ-002', 'conflicts');
    // Q-05 is a working assumption the pack asks to confirm
    expect((await call('POST', `/api/projects/${key}/questions/Q-05/accept`, { as: 'admin', body: { note: 'Assumed: 3 retries' } })).status).toBe(200);
    const qi = (id: string): PackItem => ({ ref: id, itemKind: 'question', nodeIds: [id], revs: [node(id).rev], prompt: node(id).data.question });
    pack = createPack(ctx, { projectId: pid, kind: 'questions', audienceKey: 'role:operations-manager', audienceLabel: 'Operations Manager', title: 'Questions', createdBy: 'Admin',
      items: [qi('Q-01'), qi('Q-02'), qi('Q-03'), qi('Q-04'), { ref: 'Q-05', itemKind: 'assumption', nodeIds: ['Q-05'], revs: [node('Q-05').rev], prompt: 'Question number 5? Assumed: 3 retries' }] });
    wpack = createPack(ctx, { projectId: pid, kind: 'wording', audienceKey: 'author', audienceLabel: 'Requirements author', title: 'Wording', createdBy: 'Admin',
      items: [{ ref: 'REQ-001', itemKind: 'wording', nodeIds: ['REQ-001'], revs: [node('REQ-001').rev], prompt: 'Rejected files are kept for 7 years.' }] });
    dpack = createPack(ctx, { projectId: pid, kind: 'decisions', audienceKey: 'role:operations-manager', audienceLabel: 'Operations Manager', title: 'Decisions', createdBy: 'Admin',
      items: [{ ref: 'REQ-001/REQ-002', itemKind: 'decision', nodeIds: ['REQ-001', 'REQ-002'], revs: [1, 1], prompt: 'They conflict.', options: [{ label: 'A', text: 'Kept' }, { label: 'B', text: 'Held' }] }] });
  });

  let imp: ReplyImport;
  test('pasted text is imported; changed, removed and already-settled items are flagged', async () => {
    // after the pack was made: Q-02 reworded, Q-03 removed, Q-04 answered in the app
    await call('PATCH', `/api/projects/${key}/nodes/Q-02`, { as: 'admin', body: { data: { question: 'Question number 2, reworded?' } } });
    await call('DELETE', `/api/projects/${key}/nodes/Q-03`, { as: 'admin' });
    await call('POST', `/api/projects/${key}/questions/Q-04/answer`, { as: 'admin', body: { answer: 'Answered in the app.' } });
    const text = 'Hello,\n\nQ-01: Seven years.\nQ-02 - Eastern time.\nQ-03: Something.\nQ-04: From the reply.\nQ-05: Confirm\n\nRegards';
    const r = await call('POST', R(pack.id), { as: 'reviewer', body: { text } });
    expect(r.status).toBe(201);
    imp = r.json;
    const row = (ref: string) => imp.rows.find((x) => x.ref === ref)!;
    expect(row('Q-01')).toMatchObject({ state: 'open', reply: 'Seven years.' });
    expect(row('Q-02')).toMatchObject({ state: 'changed', reply: 'Eastern time.' });
    expect(row('Q-02').warning).toMatch(/reworded/);
    expect(row('Q-03').state).toBe('removed');
    expect(row('Q-04')).toMatchObject({ state: 'already-settled', current: 'Answered in the app.' });
    expect(row('Q-05')).toMatchObject({ state: 'open', choice: 'Confirm', current: 'Assumed: 3 retries' });
    expect(imp.unmatched).toContain('Regards'); // "Hello," is the cover email's own opening, so it is not unmatched
    // the pack now shows that a reply came in, and the review survives a refresh
    expect((await call('GET', `/api/projects/${key}/share/packs/${pack.id}`, { as: 'viewer' })).json.status).toBe('reply-imported');
    const list = await call('GET', R(pack.id), { as: 'viewer' });
    expect(list.json.map((x: ReplyImport) => x.id)).toEqual([imp.id]);
  });

  test('a viewer can read but not import, record or delete', async () => {
    expect((await call('POST', R(pack.id), { as: 'viewer', body: { text: 'Q-01: x' } })).status).toBe(403);
    expect((await call('POST', `${R(pack.id)}/${imp.id}/apply`, { as: 'viewer', body: { respondent: 'Ops', rows: [{ ref: 'Q-01', text: 'x' }] } })).status).toBe(403);
    expect((await call('DELETE', `${R(pack.id)}/${imp.id}`, { as: 'viewer' })).status).toBe(403);
  });

  test('apply records only the listed rows, as answers naming the respondent, and never overwrites silently', async () => {
    expect((await call('POST', `${R(pack.id)}/${imp.id}/apply`, { as: 'reviewer', body: { rows: [{ ref: 'Q-01', text: 'x' }] } })).status).toBe(400);
    const r = await call('POST', `${R(pack.id)}/${imp.id}/apply`, { as: 'reviewer', body: { respondent: 'Enrollment Operations Manager', rows: [
      { ref: 'Q-01', text: 'Seven years, then purged.' },
      { ref: 'Q-03', text: 'Something.' },
      { ref: 'Q-04', text: 'From the reply.' },
      { ref: 'Q-05', text: '', choice: 'Confirm' },
    ] } });
    expect(r.status).toBe(200);
    expect(r.json.applied).toEqual(['Q-01', 'Q-05']);
    expect(r.json.skipped.map((s: { ref: string }) => s.ref)).toEqual(['Q-03', 'Q-04']);
    expect(r.json.skipped[1].reason).toMatch(/Replace the answer on record/);
    const q1 = node('Q-01');
    expect(q1.data.answer).toBe(`Seven years, then purged.\n\n(From the reply to ${pack.id}, item Q-01.)`);
    expect(q1.data.answeredBy).toBe(ctx.users.byUsername('reviewer')!.displayName);
    expect(q1.assumption).toBe(false);
    const q5 = node('Q-05');
    expect(q5.data.answer).toMatch(/^3 retries\n\n\(Confirmed in the reply to/);
    expect(q5.assumption).toBe(false);
    expect(node('Q-04').data.answer).toBe('Answered in the app.');
    // the edited text is what is kept, the row is marked, and Q-02 (not listed) is untouched
    const row1 = r.json.import.rows.find((x: { ref: string }) => x.ref === 'Q-01');
    expect(row1.appliedAt).toBeTruthy();
    expect(row1.reply).toBe('Seven years, then purged.');
    expect(node('Q-02').data.answer).toBeUndefined();
    // the audit log has counts and ids, never the answer text
    const audit = await call('GET', `/api/audit?project=${key}`, { as: 'admin' });
    const entries = audit.json as { action: string; detail?: string }[];
    expect(entries.some((e) => e.action === 'share.reply-apply')).toBe(true);
    expect(JSON.stringify(entries)).not.toContain('Seven years');
  });

  test('a row already recorded is not recorded twice; overwrite replaces an answer only when asked', async () => {
    const again = await call('POST', `${R(pack.id)}/${imp.id}/apply`, { as: 'author', body: { respondent: 'Ops', rows: [{ ref: 'Q-01', text: 'Other.' }] } });
    expect(again.json.applied).toEqual([]);
    expect(again.json.skipped[0].reason).toMatch(/Already recorded/);
    const ow = await call('POST', `${R(pack.id)}/${imp.id}/apply`, { as: 'author', body: { respondent: 'Ops', rows: [{ ref: 'Q-04', text: 'From the reply.', overwrite: true }] } });
    expect(ow.json.applied).toEqual(['Q-04']);
    expect(node('Q-04').data.answer).toMatch(/^From the reply\./);
  });

  test('wording: a reviewer is refused, an author records it as the Quality screen does; decisions are skipped with the reason', async () => {
    const w = (await call('POST', R(wpack.id), { as: 'author', body: { text: 'REQ-001: Accept' } })).json as ReplyImport;
    expect(w.rows[0]).toMatchObject({ choice: 'Accept', state: 'open' });
    const byReviewer = await call('POST', `${R(wpack.id)}/${w.id}/apply`, { as: 'reviewer', body: { respondent: 'Author', rows: [{ ref: 'REQ-001', text: '', choice: 'Accept' }] } });
    expect(byReviewer.json.skipped[0].reason).toMatch(/author or admin/);
    const byAuthor = await call('POST', `${R(wpack.id)}/${w.id}/apply`, { as: 'author', body: { respondent: 'Author', rows: [{ ref: 'REQ-001', text: '', choice: 'Accept' }] } });
    expect(byAuthor.json.applied).toEqual(['REQ-001']);
    expect(node('REQ-001').data).toMatchObject({ statement: 'Rejected files are kept for 7 years.', previousStatement: 'Rejected files are kept.' });
    expect(node('REQ-001').title).toBe('Rejected files are kept for 7 years.');

    const d = (await call('POST', R(dpack.id), { as: 'author', body: { text: 'REQ-001/REQ-002: B' } })).json as ReplyImport;
    expect(d.rows[0]).toMatchObject({ choice: 'B' });
    const dr = await call('POST', `${R(dpack.id)}/${d.id}/apply`, { as: 'author', body: { respondent: 'Ops', rows: [{ ref: 'REQ-001/REQ-002', text: '', choice: 'B' }] } });
    expect(dr.json.applied).toEqual([]);
    expect(dr.json.skipped[0].reason).toMatch(/Nothing in the project records this ruling/);
    // once both requirements raise one question, the ruling is recorded as that question's answer, without the replier's name
    ctx.repo.addEdge(pid, 'REQ-001', 'Q-02', 'raises'); ctx.repo.addEdge(pid, 'REQ-002', 'Q-02', 'raises');
    const d2 = (await call('POST', R(dpack.id), { as: 'author', body: { text: 'REQ-001/REQ-002: B' } })).json as ReplyImport;
    const dr2 = await call('POST', `${R(dpack.id)}/${d2.id}/apply`, { as: 'author', body: { respondent: 'Pat Example', rows: [{ ref: 'REQ-001/REQ-002', text: 'Keep the second.', choice: 'B', overwrite: true }] } });
    expect(dr2.json.applied).toEqual(['REQ-001/REQ-002']);
    expect(node('Q-02').data.answer).toMatch(/^Option B: [\s\S]*Keep the second\./);
    expect(node('Q-02').data.answer).not.toMatch(/Pat Example/);
  });

  test('a Word file is imported through the form upload', async () => {
    const cell = (t: string) => new TableCell({ children: [new Paragraph(t)] });
    const doc = new Document({ sections: [{ children: [new Table({ rows: [
      new TableRow({ children: ['Ref', 'Question', 'Your answer'].map(cell) }),
      new TableRow({ children: ['Q-02', 'Question number 2?', 'Central time.'].map(cell) }),
    ] })] }] });
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(await Packer.toBuffer(doc))]), 'reply.docx');
    const r = await call('POST', R(pack.id), { as: 'author', form: fd });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ source: 'docx', fileName: 'reply.docx' });
    expect(r.json.rows.find((x: { ref: string }) => x.ref === 'Q-02').reply).toBe('Central time.');
    expect(r.json.rows.find((x: { ref: string }) => x.ref === 'Q-01')).toMatchObject({ reply: '', warning: expect.stringMatching(/did not come back/) });
  });

  test('oversize and unreadable input is refused plainly', async () => {
    expect((await call('POST', R(pack.id), { as: 'author', body: { text: 'x'.repeat(200 * 1024 + 1) } })).json.error.message).toMatch(/200 KB/);
    const big = new FormData();
    big.append('file', new Blob([new Uint8Array(10 * 1024 * 1024 + 10)]), 'big.docx');
    expect((await call('POST', R(pack.id), { as: 'author', form: big })).json.error.message).toMatch(/10 MB/);
    const bad = new FormData();
    bad.append('file', new Blob(['hello']), 'notes.txt');
    expect((await call('POST', R(pack.id), { as: 'author', form: bad })).status).toBe(400);
    expect((await call('POST', R('NOPE-PK-9'), { as: 'author', body: { text: 'Q-01: x' } })).status).toBe(404);
  });

  test('an import can be deleted; answers recorded from it stay', async () => {
    expect((await call('DELETE', `${R(pack.id)}/${imp.id}`, { as: 'reviewer' })).json.ok).toBe(true);
    expect(node('Q-01').data.answer).toMatch(/^Seven years/);
    expect((await call('GET', R(pack.id), { as: 'viewer' })).json.some((x: ReplyImport) => x.id === imp.id)).toBe(false);
  });
  test('a partner pack interface row is shown for review but never recorded', async () => {
    const n = await call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body: { kind: 'interface', title: 'Eligibility file to NVCA', data: { source: 'Plan', target: 'NVCA', format: 'Assumed fixed width' } } });
    expect(n.status).toBe(201);
    const id = n.json.id as string;
    const ppack = createPack(ctx, { projectId: pid, kind: 'partner', audienceKey: 'party:nvca', audienceLabel: 'NVCA', title: 'Interfaces', createdBy: 'Admin',
      items: [{ ref: id, itemKind: 'assumption', nodeIds: [id], revs: [node(id).rev], prompt: 'Eligibility file to NVCA: Format: Assumed fixed width' }] });
    const r = await call('POST', R(ppack.id), { as: 'reviewer', body: { text: `${id}: Correct\nIt is pipe delimited.` } });
    expect(r.status).toBe(201);
    const row = r.json.rows[0];
    expect(row).toMatchObject({ ref: id, state: 'open', choice: 'Correct' });
    expect(row.reply).toMatch(/pipe delimited/);
    expect(row.warning ?? '').not.toMatch(/no longer a question/);
    const before = node(id).rev;
    const a = await call('POST', `${R(ppack.id)}/${r.json.id}/apply`, { as: 'reviewer', body: { respondent: 'NVCA lead', rows: [{ ref: id, text: row.reply, choice: 'Correct' }] } });
    expect(a.status).toBe(200);
    expect(a.json.applied).toEqual([]);
    expect(a.json.skipped[0].reason).toMatch(/no place to record them yet/);
    expect(node(id).rev).toBe(before);
  });
  test('a reply that names another pack, and never this one, is refused with a clear reason', async () => {
    const r = await call('POST', R(pack.id), { as: 'reviewer', body: { text: `Subject: Re: ${key}-PK-099\n\nQ-01: Seven years.` } });
    expect(r.status).toBe(409);
    expect(r.json.error.message).toContain(`for ${key}-PK-099, not ${pack.id}`);
    // quoting this pack's reference as well is fine
    expect((await call('POST', R(pack.id), { as: 'reviewer', body: { text: `Re: ${pack.id} (was ${key}-PK-099)\nQ-01: Seven years.` } })).status).toBe(201);
  });
});
