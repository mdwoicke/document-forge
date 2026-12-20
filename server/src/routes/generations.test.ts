// Generation slider route: any signed-in role reads it, an unknown project is 404, no template means no current text,
// and with a spec template uploaded the current text, template-only sections and a reader's edit come through.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eligibilityFixture } from '../docs/fixture.ts';
import type { OutlineNode, Sentence, SourceDoc, SourceDocVersion } from '../../../shared/types.ts';
import type { GenerationsView } from '../../../shared/generations.ts';
import { register } from './generations.ts';
import { register as registerDocs } from './documents.ts';
import { editKey } from '../generations/view.ts';

let server: Server, base: string;
const f = eligibilityFixture();
const tplOnly = eligibilityFixture();

// a spec template for the second fixture: "1. Purpose and Scope", "Validation" and "Archiving"
const lines: [Sentence['kind'], string][] = [
  ['heading', 'Purpose and Scope'], ['prose', 'Today the intake loads a monthly file.'],
  ['heading', 'Validation'], ['prose', 'Member id must be numeric.'],
  ['heading', 'Archiving'], ['prose', 'Files are kept for seven years.'],
];
const sentences: Sentence[] = lines.map(([kind, text], idx) => ({ id: `tv1:${idx}`, docId: 'doc-tpl', docVersionId: 'tv1', idx, sectionPath: [], kind, text, hash: String(idx) }));
const outline: OutlineNode[] = [
  { id: 'o1', level: 1, number: '1', title: 'Purpose and Scope', firstSentence: 0, lastSentence: 1 },
  { id: 'o2', level: 1, title: 'Validation', firstSentence: 2, lastSentence: 3 },
  { id: 'o3', level: 1, title: 'Archiving', firstSentence: 4, lastSentence: 5 },
];
const doc = { id: 'doc-tpl', projectId: tplOnly.project.id, name: 'Spec template.docx', docType: 'spec-template', docTypeConfidence: 1, format: 'docx', currentVersion: 1, createdAt: '2027-01-01T00:00:00.000Z', primary: false } as SourceDoc;
const version = { id: 'tv1', docId: 'doc-tpl', version: 1, fileName: 'Spec template.docx', sha256: 'x', bytes: 1, uploadedBy: 'u', uploadedAt: doc.createdAt, outline, sentenceCount: 6, scrub: { findings: [], counts: {}, scrubbedAt: doc.createdAt }, parseWarnings: [] } as SourceDocVersion;
Object.assign(tplOnly.repo, {
  listDocs: () => [doc],
  getDocVersion: (id: string, v: number) => (id === 'doc-tpl' && v === 1 ? version : undefined),
  sentences: (vid: string) => (vid === 'tv1' ? sentences : []),
});

let base2: string, server2: Server;
async function listen(ctx: typeof f.ctx): Promise<[Server, string]> {
  const app = express();
  register(app, ctx);
  await registerDocs(app, ctx);
  const s = await new Promise<Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  return [s, `http://127.0.0.1:${(s.address() as AddressInfo).port}`];
}
async function get(b: string, path: string, role = 'admin') {
  const res = await fetch(b + path, { headers: { 'x-test-role': role } });
  return { status: res.status, json: await res.json() };
}

beforeAll(async () => { [server, base] = await listen(f.ctx); [server2, base2] = await listen(tplOnly.ctx); });
afterAll(async () => { for (const s of [server, server2]) await new Promise<void>((r) => s.close(() => r())); });

describe('generations route', () => {
  it('maps a document block id to its section block', () => {
    expect(editKey('tech-spec:p:sec:SEC-01:ts-2-b3')).toBe('sec:SEC-01:ts-2-b3');
    expect(editKey('tech-spec:table:sec:SEC-01:ts-2-b3~2')).toBe('sec:SEC-01:ts-2-b3');
    expect(editKey('tech-spec:p:sec:SEC-01:change')).toBe('sec:SEC-01:change');
    expect(editKey('tech-spec:p:purpose')).toBeUndefined();
  });

  it('reads as a viewer; an unknown project is not found', async () => {
    const r = await get(base, '/api/projects/ELIG/generations/tech-spec', 'viewer');
    expect(r.status).toBe(200);
    const v = r.json as GenerationsView;
    expect(v.template).toBeNull();
    expect(v.sections.map((s) => s.tag)).toEqual(['carried', 'changed', 'new']);
    expect(v.sections.every((s) => s.current.length === 0)).toBe(true);
    expect((await get(base, '/api/projects/NOPE/generations/tech-spec')).status).toBe(404);
  });

  it('reads the spec template as the tech spec stage does, and overlays a reader edit', async () => {
    // a reader's edit of the purpose section's second paragraph, made through the documents API
    const spec = await get(base2, '/api/projects/ELIG/documents/tech-spec', 'author');
    const blk = (spec.json.blocks as { id: string; t: string }[]).find((b) => editKey(b.id) === 'sec:SEC-tech-spec-01:b2');
    expect(blk?.id).toMatch(/^tech-spec:p:sec:SEC-tech-spec-01:b2$/);
    const put = await fetch(`${base2}/api/projects/ELIG/documents/tech-spec/blocks/${encodeURIComponent(blk!.id)}`, {
      method: 'PUT', headers: { 'x-test-role': 'author', 'content-type': 'application/json' }, body: JSON.stringify({ ...blk, text: 'Claims and billing stay out of scope.' }),
    });
    expect(put.status).toBe(200);

    const r = await get(base2, '/api/projects/ELIG/generations/tech-spec', 'author');
    expect(r.status).toBe(200);
    const v = r.json as GenerationsView;
    expect(v.template).toEqual({ docId: 'doc-tpl', name: 'Spec template.docx', versionId: 'tv1' });
    expect(v.sections.map((s) => s.current)).toEqual([['Today the intake loads a monthly file.'], ['Member id must be numeric.'], []]);
    expect(v.templateOnly).toEqual([{ key: 'archiving', heading: 'Archiving', current: ['Files are kept for seven years.'] }]);
    expect(v.sections[0]).toMatchObject({ edited: true, nextText: [expect.stringMatching(/^This specification describes/), 'Claims and billing stay out of scope.'] });
    expect(v.sections[1].edited).toBe(false);
  });
});
