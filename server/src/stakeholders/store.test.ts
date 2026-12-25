import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { parseFile } from '../intake/parse.ts';
import { segment } from '../intake/segment.ts';
import { scrubSentences, type ScrubMemory } from '../scrub/scrub.ts';
import { extractStakeholders, type CapturedName, type ExtractDoc } from './extract.ts';
import { captureNames, encryptStoredFields, loadCaptured, saveCaptured } from './store.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** Intake in miniature: capture names from the unscrubbed sentences, then keep only the scrubbed ones. */
async function intake(dir: string, files: string[]) {
  const docs: ExtractDoc[] = []; const memory: Record<string, ScrubMemory> = {}; const captured: CapturedName[] = [];
  for (const file of files) {
    const id = file.replace(/\W+/g, '_');
    const seg = segment(await parseFile(readFileSync(`${root}${dir}/${file}`), file), { docId: id, docVersionId: `${id}_v1` });
    captured.push(...captureNames({ id, name: file, version: 1, sentences: seg.sentences }));
    const scrubbed = scrubSentences(seg.sentences, seg.outline);
    memory[id] = scrubbed.memory;
    docs.push({ id, name: file, versions: [{ version: 1, sentences: scrubbed.sentences }] });
  }
  return { docs, memory, captured };
}

describe('names captured before scrubbing', async () => {
  const sample = await intake('samples/eligibility-intake/files', ['BRD-Eligibility-File-Intake-v1.docx', 'Kickoff-Meeting-Notes.md']);

  it('the shipped sample, which shows no names from its scrubbed text alone, shows names and roles', () => {
    const without = extractStakeholders({ docs: sample.docs, memory: sample.memory });
    expect(without.stakeholders.filter((s) => s.nameStatus === 'named')).toHaveLength(0);
    const r = extractStakeholders({ ...sample, readDocs: sample.docs.map((d) => d.id) });
    const named = r.stakeholders.filter((s) => s.nameStatus === 'named');
    expect(named.length).toBeGreaterThanOrEqual(4);
    expect(named.every((s) => s.role)).toBe(true);
    expect(named.some((s) => /sponsor/i.test(s.role ?? ''))).toBe(true);
    expect(r.readDocs?.length).toBe(2);
  });

  it('keeps every captured name out of the stored sentences', () => {
    const text = sample.docs.flatMap((d) => d.versions.flatMap((v) => v.sentences.map((s) => s.text))).join('\n');
    for (const c of sample.captured) expect(text.includes(c.name), c.source).toBe(false);
  });

  it('stores names encrypted and reads them back', () => {
    const db = new DatabaseSync(':memory:');
    const ctx = { db, dataDir: mkdtempSync(join(tmpdir(), 'forge-sh-')) };
    const rows = sample.captured.filter((c) => c.docId === sample.docs[0].id);
    saveCaptured(ctx, 'p1', sample.docs[0].id, 1, rows);
    const raw = JSON.stringify(db.prepare('select * from stakeholder_capture').all());
    for (const c of rows) expect(raw.includes(c.name)).toBe(false);
    expect(loadCaptured(ctx, 'p1').map((c) => c.name).sort()).toEqual(rows.map((c) => c.name).sort());
    saveCaptured(ctx, 'p1', sample.docs[0].id, 1, rows.slice(0, 1));
    expect(loadCaptured(ctx, 'p1')).toHaveLength(1);
  });

  it('stores roles and organisations encrypted too, and encrypts plain ones left by an earlier build', () => {
    const db = new DatabaseSync(':memory:');
    const ctx = { db, dataDir: mkdtempSync(join(tmpdir(), 'forge-sh-')) };
    const row: CapturedName = { docId: 'd1', version: 1, sentenceId: 'd1_v1:3', idx: 3, name: 'Graham Whitlow', role: 'Information Security Officer', organisation: 'Cedar Ridge', source: 'Owner' };
    saveCaptured(ctx, 'p1', 'd1', 1, [row]);
    const raw = () => JSON.stringify(db.prepare('select * from stakeholder_capture').all());
    expect(raw()).not.toMatch(/Information Security Officer|Cedar Ridge|Whitlow/);
    expect(loadCaptured(ctx, 'p1')).toEqual([row]);
    // a row as an earlier build wrote it: role and organisation in plain text
    db.prepare("update stakeholder_capture set role = 'Claims Operations Manager', organisation = 'NVCA'").run();
    expect(loadCaptured(ctx, 'p1')[0]).toMatchObject({ role: 'Claims Operations Manager', organisation: 'NVCA' });
    encryptStoredFields(ctx); // what routes/plan.ts runs when the server starts
    expect(raw()).not.toMatch(/Claims Operations Manager|NVCA/);
    expect(loadCaptured(ctx, 'p1')[0]).toMatchObject({ role: 'Claims Operations Manager', organisation: 'NVCA' });
  });
});

describe('model requests never read stakeholder names', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []; });
  it('no pipeline stage, payload builder or provider refers to the name table or its readers', () => {
    const src = [...files(join(root, 'server/src/pipeline')), ...files(join(root, 'server/src/providers')),
      // the other places that call a model
      ...['decisions/model.ts', 'decisions/trail.ts', 'flows/flowedit-model.ts', 'graph/assume.ts'].map((f) => join(root, 'server/src', f))].filter((p) => !p.endsWith('.test.ts'));
    expect(src.length).toBeGreaterThan(5);
    const bad = src.filter((p) => /stakeholder_capture|stakeholders\/(?:store|load|reread|extract)|listStakeholders|loadCaptured|stakeholderRegister|documentRegister|stakeholder_edits|edits-store|overlay|typedStaff|loadEdits/.test(readFileSync(p, 'utf8')));
    expect(bad).toEqual([]);
  });
});
