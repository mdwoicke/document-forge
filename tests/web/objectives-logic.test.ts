// Objectives: the wording, the parts of a bar, the link groups, the id a person types and the first-visit panel.
// Invented data only.
import { describe, expect, it } from 'vitest';
import { ACCEPTED_WORD, BUILT_WORD, DEFINITIONS, TESTED_WORD, type Figure, type Objective, type ObjectiveLink, type ObjectivesReport } from '../../shared/objectives.ts';
import {
  decidedText, definitionsOpen, emptyText, figureSentence, findRequirement, headline, jiraLine, linkGroups, linkText, nameOf, partsOf, rememberDefinitions, storyText, strongOf, testText, untiedNotes,
} from '../../web/src/screens/objectives/objectives-logic.ts';

const figure = (o: Partial<Figure> = {}): Figure => ({ key: 'built', label: 'Built', total: 4, yes: ['REQ-1'], no: ['REQ-2'], noData: ['REQ-3', 'REQ-4'], noUat: [], known: true, text: '1 of 4 built, 1 not built, 2 no data', ...o });
const link = (reqId: string, state: ObjectiveLink['state']): ObjectiveLink => ({ reqId, title: reqId, state, shared: [], why: '', counts: state === 'stated' || state === 'confirmed' });
const objective = (o: Partial<Objective> = {}): Objective => ({ key: 'OBJ-1', sourceRef: 'OBJ-1', text: 'Renew a card online', state: 'confirmed', origin: 'document', alsoIn: [], links: [], requirements: 0, open: [], stale: [], ...o });
const report = (o: Partial<ObjectivesReport> = {}): ObjectivesReport => ({
  projectKey: 'X', generatedAt: '2027-01-12T09:00:00.000Z', evidence: 'none', evidenceText: '', jira: { asked: 0, withStatus: 0, text: 'Build status has not been read from Jira.' }, documents: ['A.docx'],
  objectives: [], requirements: [], untied: [], totals: { found: 1, confirmed: 0, waiting: 1, dismissed: 0, requirements: 4, tied: 0, untied: 4, outOfScope: 0, suggestedLinks: 3 }, definitions: DEFINITIONS, ...o,
});

describe('figures', () => {
  it('splits a bar into the parts that have something, and they fill it', () => {
    const p = partsOf(figure());
    expect(p.map((x) => [x.key, x.label])).toEqual([['yes', 'Built'], ['no', 'Not built'], ['noData', 'No data']]);
    expect(p.reduce((n, x) => n + x.share, 0)).toBeCloseTo(1);
  });
  it('reads as one sentence, with the reason when there is no data and never a 0 or a percentage', () => {
    const s = figureSentence(figure({ key: 'tested', label: 'Tested', known: false, text: 'No data', reason: 'No test results yet.' }));
    expect(s).toBe('Tested: No data. No test results yet.');
    expect(s).not.toMatch(/0|%/);
  });
  it('names a reference result as not counted, and a story with no status', () => {
    expect(testText({ id: 'TC-1', title: '', uat: false, referenceSetAside: 'passed' })).toBe('reference result only, not counted');
    expect(testText({ id: 'TC-1', title: '', uat: false, status: 'failed', referenceSetAside: 'passed' })).toBe('failed');
    expect(testText({ id: 'TC-1', title: '', uat: false })).toBe('not run');
    expect([storyText({ id: 'S', title: '' }), storyText({ id: 'S', title: '', jiraKey: 'A-1' }), storyText({ id: 'S', title: '', jiraKey: 'A-1', jiraStatus: 'Done' })]).toEqual(['not in Jira', 'A-1, no status read', 'A-1, Done']);
  });
});

describe('wording', () => {
  it('says in the header what is found, confirmed, tied and tied to none', () => {
    expect(headline(report()).map((h) => `${h.value} ${h.label}`)).toEqual(['1 objective found in the documents', '0 confirmed by a person', '0 of 4 requirements tied to a confirmed objective', '4 tied to none']);
  });
  it('says when Jira was read, or that it was not', () => {
    expect(jiraLine(report())).toBe('Build status has not been read from Jira. Until it is, "Built" says No data.');
    expect(jiraLine(report({ jira: { at: '2027-01-12T09:00:00.000Z', asked: 1, withStatus: 1, text: 'Jira gave a status for 1 of 2 stories.' } }))).toMatch(/last read from Jira on 12 Jan 2027.*1 of 2 stories/);
  });
  it('shows a role and a date, never a name', () => {
    expect(decidedText({ role: 'reviewer', at: '2027-01-12T12:00:00.000Z' })).toBe('by a reviewer on 12 Jan 2027');
    expect(decidedText({ at: '2027-01-12T12:00:00.000Z' })).toBe('by a person on 12 Jan 2027');
    expect(decidedText()).toBe('');
  });
  it('tells "no BRD" from "no objectives section"', () => {
    expect(emptyText(report({ documents: [] })).title).toBe('There is no BRD or FRD yet');
    expect(emptyText(report()).why).toContain('A.docx has no section headed objectives');
  });
  it('names an objective by its id, else by its first words', () => {
    expect(nameOf(objective())).toBe('OBJ-1');
    expect(nameOf({ text: 'Renew a card' })).toBe('Renew a card');
    expect(nameOf({ text: 'x'.repeat(80) })).toHaveLength(51);
  });
});

describe('links', () => {
  it('keeps suggestions apart from what counts', () => {
    const g = linkGroups(objective({ links: [link('REQ-1', 'stated'), link('REQ-2', 'confirmed'), link('REQ-3', 'suggested'), link('REQ-4', 'dismissed'), link('REQ-5', 'removed')] }));
    expect([g.tied, g.suggested, g.aside].map((l) => l.map((x) => x.reqId))).toEqual([['REQ-1', 'REQ-2'], ['REQ-3'], ['REQ-4', 'REQ-5']]);
  });
  it('says each thing once in a link row', () => {
    const at = '2027-01-12T12:00:00.000Z';
    expect(linkText({ ...link('REQ-1', 'stated'), why: 'Stated in the source: the requirement carries the id OBJ-1.' })).toBe('Stated in the source: the requirement carries the id OBJ-1.');
    expect(linkText({ ...link('REQ-1', 'confirmed'), why: 'Added', decided: { role: 'reviewer', at } })).toBe('Added by a reviewer on 12 Jan 2027.');
    expect(linkText({ ...link('REQ-1', 'removed'), why: 'Stated in the source, then removed', decided: { role: 'reviewer', at, reason: 'Wrong one.' } })).toBe('Stated in the source, then removed by a reviewer on 12 Jan 2027. Reason: Wrong one.');
  });
  it('offers only the strong ones in bulk', () => {
    expect(strongOf([{ ...link('REQ-1', 'suggested'), strength: 'strong' }, { ...link('REQ-2', 'suggested'), strength: 'weak' }]).map((l) => l.reqId)).toEqual(['REQ-1']);
  });
  it('gives no data one word, the same for the screen and the export', () => {
    expect([BUILT_WORD['no-data'], TESTED_WORD['no-data'], ACCEPTED_WORD['no-data']]).toEqual(['No data', 'No data', 'No data']);
  });
  it('understands the id as people type it', () => {
    const known = [{ id: 'REQ-001' }, { id: 'REQ-012' }, { id: 'NFR-3' }];
    expect(['req-12', '12', 'REQ 1', ' nfr-3 ', 'REQ-99', 'hello'].map((t) => findRequirement(t, known))).toEqual(['REQ-012', 'REQ-012', 'REQ-001', 'NFR-3', 'REQ-99', 'HELLO']);
  });
  it('says why an untied requirement might belong somewhere', () => {
    expect(untiedNotes({ id: 'REQ-1', title: '', suggestions: [{ key: 'OBJ-1', shared: ['renew', 'card'] }], waitingOn: ['OBJ-2'], removedFrom: [{ key: 'OBJ-1', decided: { role: 'reviewer', at: '2027-01-12T12:00:00.000Z', reason: 'It is about the door.' } }] }, [objective()])).toEqual([
      'The source ties it to OBJ-1; that link was removed by a reviewer on 12 Jan 2027. Reason: It is about the door.',
      'Tied to OBJ-2, which nobody has confirmed yet', 'Suggested for OBJ-1 (shares: renew, card)',
    ]);
  });
});

describe('the definitions panel', () => {
  it('is open on the first visit and then as it was left, and survives a browser that stores nothing', () => {
    const kept = new Map<string, string>();
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } };
    expect(definitionsOpen(store)).toBe(true);
    rememberDefinitions(store, false);
    expect(definitionsOpen(store)).toBe(false);
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(definitionsOpen(broken)).toBe(true);
    expect(() => rememberDefinitions(broken, true)).not.toThrow();
    expect(definitionsOpen(undefined)).toBe(true);
  });
  it('defines every figure, in words without an em dash', () => {
    expect(DEFINITIONS.map((d) => d.term)).toEqual(['Requirements of an objective', 'In the backlog', 'Built', 'Tested', 'Accepted', 'Accepted but not tested']);
    expect(JSON.stringify(DEFINITIONS)).not.toContain('\u2014');
  });
});
