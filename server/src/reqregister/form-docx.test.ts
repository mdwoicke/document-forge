// The feature form as a Word file. THE ROUND TRIP: for every row of a feature built over the synthetic register and the
// hostile rows (as Dev rows), the written .docx is read back (unzip, text runs of the requirement cell, a tab element as
// a tab, paragraphs joined with "\n") and equals the stored requirement exactly. Also: untrusted cell text stays text,
// the sign-off table, the highlighting, the assumed note, and a 500 row feature in reasonable time.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_OUTLINE, OUTLINE_ASSUMED_NOTE, trimCell, type FormOutline } from '../../../shared/reqregister.ts';
import { hostileRows, registerFixture, rid, seedLargeRegister, seedRegister, type RegisterFixture } from './fixture.ts';
import { loadRegister } from './store.ts';
import { SIGNOFF_COLUMNS, SIGNOFF_SENTENCE, buildFormModel, type FormFinding } from './form-model.ts';
import { AMBER_FILL, formDocx } from './form-docx.ts';
import { UNMATCHED_NOTE } from './form-outline.ts';
import { insertFeature, readForm, requirementCells, wellFormed } from './form-readback.ts';
import { REVIEWER_TEXTS } from './verbatim-check.ts';

const NOW = new Date('2026-12-21T12:00:00Z');
const DEFAULT: FormOutline = { source: 'default', fileName: null, headings: DEFAULT_OUTLINE, assumed: true };
const FORBIDDEN = /<w:(fldChar|instrText|fldSimple|hyperlink|object|altChunk)\b/;

async function docxOf(fx: RegisterFixture, featureId: string, opts: { outline?: FormOutline; findings?: FormFinding[] | null } = {}) {
  const reg = loadRegister(fx.ctx.db, fx.pid);
  const feature = reg.features.find((f) => f.id === featureId)!;
  const model = buildFormModel({
    project: { key: fx.key, name: 'Dental register' }, feature, rows: new Map(reg.rows.map((r) => [r.id, r])), capabilities: reg.capabilities,
    flows: reg.flows, outline: opts.outline ?? DEFAULT, findings: opts.findings === undefined ? [] : opts.findings, now: NOW,
  });
  const buf = await formDocx(model);
  return { reg, model, buf, doc: await readForm(buf) };
}

describe('THE ROUND TRIP: synthetic and hostile rows as Dev rows in one feature', () => {
  let fx: RegisterFixture; let fid = '';
  beforeAll(async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid, { hostile: true });
    const ids = loadRegister(fx.ctx.db, fx.pid).rows.map((r) => r.id);
    fx.ctx.db.prepare("update reqreg_row set solution_text = 'Dev' where project_id = ?").run(fx.pid);
    fid = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.2.1', name: 'Everything', rowIds: ids });
  }, 60_000);
  afterAll(() => fx.close());

  it('reads every requirement back exactly as stored', async () => {
    const { reg, doc, buf } = await docxOf(fx, fid);
    expect(wellFormed(doc.xml)).toBe(true);
    const cells = requirementCells(doc);
    expect(reg.rows.length).toBe(62 + hostileRows().length);
    expect(cells.size).toBe(reg.rows.length);
    for (const r of reg.rows) expect(cells.get(r.id), r.id).toBe(r.requirement);
    expect(buf.length).toBeGreaterThan(1000);
  }, 60_000);

  it('the hostile rows read back as their documented trimming, byte for byte', async () => {
    const { reg, doc } = await docxOf(fx, fid);
    const cells = requirementCells(doc);
    const hostile = reg.rows.slice(62);
    hostileRows().forEach((h, i) => {
      expect(hostile[i].requirement, h.name).toBe(trimCell(h.requirement).text);
      expect(cells.get(hostile[i].id), h.name).toBe(trimCell(h.requirement).text);
    });
  }, 60_000);

  it('a tab is a tab element and repeated spaces are preserved', async () => {
    const { doc } = await docxOf(fx, fid);
    expect(doc.xml).toContain('<w:t xml:space="preserve">Tab</w:t><w:tab/><w:t xml:space="preserve">inside the text</w:t><w:tab/><w:t xml:space="preserve">stays</w:t>');
    expect(doc.xml).toContain('Two  spaces   and');
    expect(doc.xml).not.toMatch(/<w:t[^>]*>[^<]*\t/);
  }, 60_000);

  it('the multi-line requirement is one paragraph per line', async () => {
    const { doc, reg } = await docxOf(fx, fid);
    const multi = reg.rows.find((r) => r.id === rid(51))!;
    expect(requirementCells(doc).get(rid(51))!.split('\n')).toEqual(multi.requirement.split('\n'));
    expect(multi.requirement.split('\n')).toHaveLength(5);
  }, 60_000);
});

describe('untrusted cell text stays text in Word', () => {
  let fx: RegisterFixture; let fid = '';
  const XMLISH = '</w:t></w:r><w:fldSimple w:instr="HYPERLINK http://bad.example.test"><w:r><w:t>click</w:t></w:r></w:fldSimple><w:r><w:t>';
  const FIELD = '{ HYPERLINK "http://bad.example.test" } { DDEAUTO c:\\windows\\cmd.exe }';
  const CDATA = ']]><![CDATA[ x ]]> &amp; &#x41; <?xml version="1.0"?>';
  beforeAll(async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const upd = fx.ctx.db.prepare('update reqreg_row set requirement = ?, notes = ?, source = ?, new_for_new = ?, future_map = ? where project_id = ? and id = ?');
    upd.run(XMLISH, `${FIELD}?`, CDATA, XMLISH, FIELD, fx.pid, rid(20));
    upd.run(FIELD, `${XMLISH} assumption`, XMLISH, CDATA, CDATA, fx.pid, rid(21));
    fid = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1.1', name: `${XMLISH} ${FIELD}`, ownerRole: CDATA, rowIds: [rid(20), rid(21)] });
  }, 30_000);
  afterAll(() => fx.close());

  it('document.xml is well formed, holds no field, link or embedded object, and holds the text as text', async () => {
    const findings: FormFinding[] = [{ rule: 'person-name', severity: 'warning', rowIds: [rid(20)], message: XMLISH }];
    const { doc } = await docxOf(fx, fid, { findings });
    expect(wellFormed(doc.xml)).toBe(true);
    expect(doc.xml).not.toMatch(FORBIDDEN);
    const cells = requirementCells(doc);
    expect(cells.get(rid(20))).toBe(XMLISH);
    expect(cells.get(rid(21))).toBe(FIELD);
    const all = [...doc.paragraphs.map((p) => p.text), ...doc.tables.flat(2)].join('\n');
    for (const s of [XMLISH, FIELD, CDATA]) expect(all).toContain(s);
  });
});

describe('a feature name that starts like a formula is printed as text (integration fix)', () => {
  let fx: RegisterFixture; let fid = '';
  const NAME = '=HYPERLINK("http://bad.example.test","x") intake';
  beforeAll(async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    fid = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1.1', name: NAME, rowIds: [rid(20), rid(21)] });
  }, 30_000);
  afterAll(() => fx.close());

  it('the title and the Name line hold the name as typed, with no field or link in the document', async () => {
    const { doc } = await docxOf(fx, fid);
    expect(wellFormed(doc.xml)).toBe(true);
    expect(doc.xml).not.toMatch(FORBIDDEN);
    const all = [...doc.paragraphs.map((p) => p.text), ...doc.tables.flat(2)];
    expect(all).toContain(`Feature form: ${fid} ${NAME}`);
    expect(all).toContain(NAME);
    expect(all.some((t) => t === `'${NAME}`)).toBe(false); // Word needs no apostrophe: it never runs a formula
  });
});

describe('the parts of the Word form', () => {
  let fx: RegisterFixture; let fid = '';
  beforeAll(async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    fid = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21), rid(22)], signoff: 'changes-asked', signoffSetByRole: 'author', signoffSetAt: '2026-12-18T09:00:00Z' });
  }, 30_000);
  afterAll(() => fx.close());

  it('says the outline is assumed under the title until a template is uploaded', async () => {
    const { doc } = await docxOf(fx, fid);
    expect(doc.paragraphs[0].text).toBe(`Feature form: ${fid} Provider credential tracking`);
    expect(doc.paragraphs.slice(0, 4).some((p) => p.text.includes(OUTLINE_ASSUMED_NOTE))).toBe(true);
    expect(doc.paragraphs.filter((p) => p.style === 'Heading1').map((p) => p.text)).toEqual(DEFAULT_OUTLINE.map((h) => h.text));
  });

  it('with a template: its headings in order, the unmatched one with its line, and no assumed note', async () => {
    const outline: FormOutline = { source: 'template', fileName: 't.docx', assumed: false, headings: [{ level: 1, text: 'Overview' }, { level: 2, text: 'Delivery notes for the vendor' }, { level: 1, text: 'Business requirements' }] };
    const { doc } = await docxOf(fx, fid, { outline });
    const heads = doc.paragraphs.filter((p) => /^Heading[123]$/.test(p.style ?? '')).map((p) => [p.style, p.text]);
    expect(heads.slice(0, 4)).toEqual([['Heading1', 'Overview'], ['Heading2', 'Delivery notes for the vendor'], ['Heading1', 'Business requirements'], ['Heading1', 'Added by Document Forge']]);
    const i = doc.paragraphs.findIndex((p) => p.text === 'Delivery notes for the vendor');
    expect(doc.paragraphs[i + 1].text).toBe(UNMATCHED_NOTE);
    expect(doc.xml).not.toContain(OUTLINE_ASSUMED_NOTE);
  });

  it('the sign-off table is empty with three rows, after the sentence and the recorded state', async () => {
    const { doc } = await docxOf(fx, fid);
    const t = doc.tables.find((x) => x[0].join('|') === SIGNOFF_COLUMNS.join('|'))!;
    expect(t).toHaveLength(4);
    expect(t.slice(1).flat().every((c) => c === '')).toBe(true);
    const texts = doc.paragraphs.map((p) => p.text);
    expect(texts).toContain(SIGNOFF_SENTENCE);
    expect(texts).toContain('State recorded in Document Forge: Changes asked, set by an author on 18 December 2026.');
  });

  it('assumptions and open questions are shaded amber and start with the word "Open"', async () => {
    const findings: FormFinding[] = [{ rule: 'near-duplicate', severity: 'warning', rowIds: [rid(21)], message: 'Two rows read alike.' }];
    const { doc } = await docxOf(fx, fid, { findings });
    const opens = doc.paragraphs.filter((p) => p.shaded === AMBER_FILL && p.text.startsWith('Open  '));
    expect(opens.map((p) => p.text)).toEqual([
      `Open  Notes hold an open question. Row ${rid(20)}.`,
      `Open  Check warning: near duplicate. Row ${rid(21)}.`,
    ]);
    expect(doc.paragraphs.some((p) => p.shaded === AMBER_FILL && p.text === 'Two rows read alike.')).toBe(true);
  });

  it('the Jira block says "Not imported yet" and the feature label', async () => {
    const { doc } = await docxOf(fx, fid);
    expect(doc.paragraphs.map((p) => p.text)).toContain(`Feature label: feature-${fid}`);
    const t = doc.tables.find((x) => x[0].join('|') === 'Register ID|Jira key')!;
    expect(t.slice(1).map((r) => r[1])).toEqual(['Not imported yet', 'Not imported yet', 'Not imported yet']);
  });
});

describe('a feature with 500 rows', () => {
  let fx: RegisterFixture; let fid = '';
  beforeAll(async () => {
    fx = registerFixture();
    await seedLargeRegister(fx.ctx, fx.pid, 500);
    fid = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1', name: 'Large', rowIds: loadRegister(fx.ctx.db, fx.pid).rows.map((r) => r.id) });
  }, 60_000);
  afterAll(() => fx.close());

  it('produces a file in reasonable time, every row word for word', async () => {
    const t0 = performance.now();
    const { buf, reg } = await docxOf(fx, fid);
    const ms = Math.round(performance.now() - t0);
    console.log(`[forms] 500 row feature: model and Word file in ${ms} ms, ${buf.length} bytes`);
    expect(ms).toBeLessThan(15_000);
    const cells = requirementCells(await readForm(buf));
    expect(cells.size).toBe(500);
    for (const r of reg.rows) expect(cells.get(r.id)).toBe(r.requirement);
  }, 60_000);
});

describe('fix round B: the reviewer texts, a row that is not Dev, a descoped anchor', () => {
  let fx: RegisterFixture; let fid = ''; let gone = '';
  beforeAll(async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const up = fx.ctx.db.prepare("update reqreg_row set requirement = ?, solution_text = 'Dev' where project_id = ? and id = ?");
    REVIEWER_TEXTS.forEach((t, i) => up.run(trimCell(t).text, fx.pid, rid(i + 1)));
    fx.ctx.db.prepare("update reqreg_row set solution_text = 'Config' where project_id = ? and id = ?").run(fx.pid, rid(2));
    fx.ctx.db.prepare("update reqreg_row set solution_text = '' where project_id = ? and id = ?").run(fx.pid, rid(3));
    fid = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.2.1', name: 'Reviewer texts', rowIds: REVIEWER_TEXTS.map((_, i) => rid(i + 1)) });
    gone = insertFeature(fx.ctx.db, fx.pid, { anchor: '1.3.1', name: 'Portal', rowIds: [rid(45)] });
  }, 60_000);
  afterAll(() => fx.close());

  it('reads every reviewer text back exactly as stored', async () => {
    const { reg, doc } = await docxOf(fx, fid);
    expect(wellFormed(doc.xml)).toBe(true);
    expect(FORBIDDEN.test(doc.xml)).toBe(false);
    const cells = requirementCells(doc);
    for (let i = 0; i < REVIEWER_TEXTS.length; i++) {
      const row = reg.rows.find((r) => r.id === rid(i + 1))!;
      expect(row.requirement).toBe(trimCell(REVIEWER_TEXTS[i]).text);
      expect(cells.get(row.id), JSON.stringify(REVIEWER_TEXTS[i]).slice(0, 60)).toBe(row.requirement);
    }
  }, 60_000);

  it('lists a row that is not Dev as what it is, with a note, and a Dev row without one', async () => {
    const { model, doc } = await docxOf(fx, fid);
    const req = model.sections.find((s) => s.block?.id === 'requirements')!.block as Extract<NonNullable<typeof model.sections[number]['block']>, { id: 'requirements' }>;
    expect(req.rows.find((r) => r.id === rid(1))!.solutionNote).toBeNull();
    expect(req.rows.find((r) => r.id === rid(2))!.solutionNote).toBe('Solution is not Dev (Config). A feature holds Dev work, so in the Jira file this row carries no feature label.');
    expect(req.rows.find((r) => r.id === rid(3))!.solutionNote).toMatch(/^Solution is not Dev \(blank in the register\)/);
    const t = doc.tables.find((x) => x[0]?.[0] === 'Register ID')!;
    expect(t.find((r) => r[0].startsWith(rid(2)))![0]).toContain('Solution is not Dev (Config)');
    expect(model.anchorNote).toBeNull();
  }, 60_000);

  it('says at the top when the anchor is descoped', async () => {
    const { model, doc } = await docxOf(fx, gone);
    expect(model.anchorNote).toMatch(/^The anchor capability 1\.3\.1 of this feature is descoped \(with 1\.3\)\. The Jira file has no anchor issue/);
    const top = doc.paragraphs.slice(0, 5).map((p) => p.text).join('\n');
    expect(top).toContain(`Anchor: ${model.anchorNote}`);
  }, 60_000);
});
