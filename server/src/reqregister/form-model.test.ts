// The feature form as data: the outline (assumed or the team's template), the blocks exactly as design 8 lists them, the
// requirement word for word, and the highlighting rules. Findings are passed in, so this test does not depend on the
// check's own files.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_OUTLINE, OUTLINE_ASSUMED_NOTE, type FormOutline } from '../../../shared/reqregister.ts';
import { REGISTER_ROWS, registerFixture, rid, seedRegister, type RegisterFixture } from './fixture.ts';
import { loadRegister } from './store.ts';
import { formParagraphs } from './verbatim.ts';
import { ADDED_HEADING, FORM_BLOCKS, UNMATCHED_NOTE } from './form-outline.ts';
import {
  FLOW_NOTE, NOT_IMPORTED, NOT_SIZED, SIGNOFF_COLUMNS, SIGNOFF_SENTENCE, buildFormModel, formFileName, openItemCount, openReason,
  type FormFinding,
} from './form-model.ts';
import { insertFeature } from './form-readback.ts';
import type { FeatureForm, FormBlock } from './form-types.ts';

let fx: RegisterFixture;
const NOW = new Date('2026-12-21T12:00:00Z');
const DEFAULT: FormOutline = { source: 'default', fileName: null, headings: DEFAULT_OUTLINE, assumed: true };
const TEMPLATE: FormOutline = {
  source: 'template', fileName: 'feature-form-template.docx', assumed: false,
  headings: [
    { level: 1, text: 'Overview of the feature' }, { level: 1, text: 'Sign-off and approval' }, { level: 1, text: 'Business requirements' },
    { level: 2, text: 'Process flows and callouts' }, { level: 1, text: 'Estimate' }, { level: 1, text: 'Delivery notes for the vendor' },
    { level: 1, text: 'Open questions and assumptions' }, { level: 1, text: 'Current system and what changes' }, { level: 1, text: 'Jira stories' },
  ],
};

function form(featureId: string, opts: { outline?: FormOutline; findings?: FormFinding[] | null } = {}): FeatureForm {
  const reg = loadRegister(fx.ctx.db, fx.pid);
  const feature = reg.features.find((f) => f.id === featureId)!;
  return buildFormModel({
    project: { key: fx.key, name: 'Dental register' }, feature, rows: new Map(reg.rows.map((r) => [r.id, r])),
    capabilities: reg.capabilities, flows: reg.flows, outline: opts.outline ?? DEFAULT, findings: opts.findings === undefined ? [] : opts.findings, now: NOW,
  });
}
const block = <K extends FormBlock['id']>(m: FeatureForm, id: K) => m.sections.find((s) => s.block?.id === id)!.block as Extract<FormBlock, { id: K }>;

let CRED = ''; let MIXED = ''; let PAPER = '';
beforeAll(async () => {
  fx = registerFixture();
  await seedRegister(fx.ctx, fx.pid);
  CRED = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21), rid(22), rid(23)], size: 'M', wave: 1, ownerRole: 'Provider network product owner', signoff: 'signed-off', signoffSetByRole: 'reviewer', signoffSetAt: '2026-12-15T09:30:00.000Z' });
  MIXED = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.2.1', name: 'Directory publishing', rowIds: [rid(29), rid(33), rid(34)] });
  PAPER = insertFeature(fx.ctx.db, fx.pid, { anchor: '3.1.2', name: 'Paper claims', rowIds: [rid(51), rid(52)] });
  fx.ctx.db.prepare("update reqreg_row set jira_key = 'VCDP-101' where project_id = ? and id = ?").run(fx.pid, rid(20));
}, 30_000);
afterAll(() => fx.close());

describe('the outline', () => {
  it('until a template is uploaded the form says the outline is assumed and uses the eight default headings', () => {
    const m = form(CRED);
    expect(m.assumedNote).toBe(OUTLINE_ASSUMED_NOTE);
    expect(m.sections.map((s) => s.heading)).toEqual(DEFAULT_OUTLINE.map((h) => h.text));
    expect(m.sections.map((s) => s.block?.id)).toEqual(FORM_BLOCKS);
  });
  it("with the team's template: its order and wording, the unmatched heading kept with its line, nothing left out", () => {
    const m = form(CRED, { outline: TEMPLATE });
    expect(m.assumedNote).toBeNull();
    expect(m.templateName).toBe('feature-form-template.docx');
    expect(m.sections.map((s) => [s.heading, s.block?.id ?? null, s.note])).toEqual([
      ['Overview of the feature', 'summary', null], ['Sign-off and approval', 'signoff', null], ['Business requirements', 'requirements', null],
      ['Process flows and callouts', 'process', null], ['Estimate', 'size', null], ['Delivery notes for the vendor', null, UNMATCHED_NOTE],
      ['Open questions and assumptions', 'assumptions', null], ['Current system and what changes', 'new', null], ['Jira stories', 'jira', null],
    ]);
    expect(m.sections.find((s) => s.heading === 'Process flows and callouts')?.level).toBe(2);
    expect(m.sections.some((s) => s.heading === ADDED_HEADING)).toBe(false);
  });
  it('a template that lacks blocks gets them under "Added by Document Forge"', () => {
    const m = form(CRED, { outline: { ...TEMPLATE, headings: [{ level: 1, text: 'Business requirements' }] } });
    expect(m.sections[1]).toMatchObject({ heading: ADDED_HEADING, kind: 'added', block: null });
    expect(m.sections.slice(2).map((s) => s.block?.id)).toEqual(FORM_BLOCKS.filter((b) => b !== 'requirements'));
  });
});

describe('the blocks', () => {
  it('summary: id, name, anchor chain, owner role, wave, sign-off as recorded, counts', () => {
    const f = Object.fromEntries(block(form(CRED), 'summary').facts.map((x) => [x.label, x.value]));
    expect(f).toMatchObject({
      Feature: CRED, Name: 'Provider credential tracking', 'Anchor capability': '2 Provider Management > 2.1 Provider enrollment > 2.1.1 Credentialing',
      'Owner (a role or team)': 'Provider network product owner', 'Priority wave': '1',
      'Sign-off state as recorded': 'Signed off, set by a reviewer on 15 December 2026.', Requirements: '4 (Dev 4)', 'Flows cited': '1',
    });
    expect(Object.fromEntries(block(form(MIXED), 'summary').facts.map((x) => [x.label, x.value]))).toMatchObject({
      'Owner (a role or team)': 'Not set', 'Priority wave': 'Not set', 'Sign-off state as recorded': 'Not sent. No one has set a sign-off state in Document Forge yet.',
    });
  });

  it('requirements: one row per linked requirement with Register ID, sheet and row, source, capability and the text verbatim', () => {
    const b = block(form(PAPER), 'requirements');
    expect(b.columns).toEqual(['Register ID', 'Sheet and row', 'Source', 'Capability', 'Requirement']);
    expect(b.rows.map((r) => r.id)).toEqual([rid(51), rid(52)]);
    const multi = b.rows[0];
    expect(multi).toMatchObject({ where: 'Register, row 55', source: 'BRD 9.7', capability: '3.1.2 Paper claim scanning' });
    expect(multi.paragraphs).toEqual(REGISTER_ROWS[50][3].split('\n'));
    expect(multi.paragraphs).toHaveLength(5);
    const reg = loadRegister(fx.ctx.db, fx.pid);
    for (const r of b.rows) expect(r.paragraphs.join('\n')).toBe(reg.rows.find((x) => x.id === r.id)!.requirement);
  });

  it('future-state process: the flows the rows cite with their inventory entry; a cited flow not in the inventory is marked', () => {
    const b = block(form(MIXED), 'process');
    expect(b.note).toBe(FLOW_NOTE);
    expect(b.flows.map((f) => [f.cited, f.inInventory, f.ref, f.rowIds])).toEqual([['FL-05', true, 'FL-05', [rid(29), rid(34)]], ['FL-99', false, '', [rid(33)]]]);
    expect(b.flows[0]).toMatchObject({ name: 'Provider directory publish', capability: '2.2.1' });
    expect(b.noFlow).toEqual([]);
    expect(block(form(PAPER), 'process')).toMatchObject({ flows: [], noFlow: [rid(51), rid(52)] });
    const cred = block(form(CRED), 'process');
    expect(cred.flows).toHaveLength(1);
    expect(cred.flows[0]).toMatchObject({ cited: 'Provider credentialing', inInventory: true, ref: 'FL-04', rowIds: [rid(20), rid(21), rid(22), rid(23)] });
  });

  it('what is new: as typed, blank listed as "not stated"', () => {
    const items = block(form(MIXED), 'new').items;
    expect(items.find((x) => x.id === rid(34))).toEqual({ id: rid(34), text: 'not stated', stated: false });
    expect(items.find((x) => x.id === rid(29))).toEqual({ id: rid(29), text: 'Yes', stated: true });
  });

  it('assumptions and open questions: Notes by the rules, quoted, and every open finding on the feature rows only', () => {
    const findings: FormFinding[] = [
      { rule: 'near-duplicate', severity: 'warning', rowIds: [rid(21), rid(99)], message: 'R-0021 and R-0099 read alike.' },
      { rule: 'new-for-new-blank', severity: 'warning', rowIds: [rid(5)], message: 'Not on this feature.' },
    ];
    const b = block(form(CRED, { findings }), 'assumptions');
    expect(b.items).toEqual([
      { kind: 'note', rowIds: [rid(20)], paragraphs: [REGISTER_ROWS[19][9]], why: 'Notes hold an open question' },
      { kind: 'check', rowIds: [rid(21)], paragraphs: ['R-0021 and R-0099 read alike.'], why: 'Check warning: near duplicate' },
    ]);
    expect(openItemCount({ feature: loadRegister(fx.ctx.db, fx.pid).features.find((f) => f.id === CRED)!, rows: new Map(loadRegister(fx.ctx.db, fx.pid).rows.map((r) => [r.id, r])), findings })).toBe(2);
    expect(block(form(PAPER), 'assumptions').items.map((x) => x.why)).toEqual(['Notes mention an assumption']);
  });

  it('says plainly when the check could not be read, never "none"', () => {
    const b = block(form(MIXED, { findings: null }), 'assumptions');
    expect(b.items).toEqual([]);
    expect(b.note).toMatch(/check could not be read/);
  });

  it('the Notes rules, one by one', () => {
    expect(openReason('Assumed to stay')).toBeTruthy();
    expect(openReason('tbd by finance')).toBeTruthy();
    expect(openReason('TBC')).toBeTruthy();
    expect(openReason('To be confirmed at the workshop')).toBeTruthy();
    expect(openReason('Open question for the architect')).toBeTruthy();
    expect(openReason('Why here?')).toBeTruthy();
    expect(openReason('Agreed at the review.')).toBeUndefined();
    expect(openReason('outbded')).toBeUndefined();
  });

  it('size: the T-shirt size or "Not sized yet"', () => {
    expect(block(form(CRED), 'size')).toEqual({ id: 'size', text: 'M', sized: true });
    expect(block(form(MIXED), 'size')).toEqual({ id: 'size', text: NOT_SIZED, sized: false });
  });

  it('Jira: the key when the register has one, else "Not imported yet", and the feature label', () => {
    const b = block(form(CRED), 'jira');
    expect(b.label).toBe(`feature-${CRED}`);
    expect(b.rows[0]).toEqual({ id: rid(20), key: 'VCDP-101', state: 'imported' });
    expect(b.rows[1]).toEqual({ id: rid(21), key: '', state: 'not-imported' });
    expect(b.note).toContain(NOT_IMPORTED);
  });

  it('sign-off: an empty table of three rows with the sentence, and the state Forge recorded', () => {
    const b = block(form(CRED), 'signoff');
    expect(b).toEqual({
      id: 'signoff', sentence: SIGNOFF_SENTENCE, columns: SIGNOFF_COLUMNS, emptyRows: 3,
      recorded: 'State recorded in Document Forge: Signed off, set by a reviewer on 15 December 2026.',
    });
    expect(SIGNOFF_COLUMNS).toEqual(['Name', 'Role', 'Decision', 'Date', 'Signature']);
  });
});

describe('the file name', () => {
  it('is <KEY>-feature-form-<id>.docx and safe', () => {
    expect(form(CRED).fileName).toBe(`${fx.key}-feature-form-F-2.1.1-01.docx`);
    expect(formFileName('A/B', 'F-1-01')).toBe('A_B-feature-form-F-1-01.docx');
    expect(formFileName('..', 'x"y')).toBe('_-feature-form-x_y.docx');
  });
});

describe('verbatim', () => {
  it('every requirement paragraph list is formParagraphs of the stored text', () => {
    const reg = loadRegister(fx.ctx.db, fx.pid);
    for (const id of [CRED, MIXED, PAPER]) {
      for (const r of block(form(id), 'requirements').rows) expect(r.paragraphs).toEqual(formParagraphs(reg.rows.find((x) => x.id === r.id)!.requirement));
    }
  });
});
