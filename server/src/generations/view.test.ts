// Generation slider view on the eligibility fixture: the tag and change note come through untouched, the current text
// is found by key and by heading, template sections nothing matched are listed, no template means no current text,
// "why it moved" lists the requirements with their source sentence, open and assumed questions are listed and an
// answered one is not, and the drafted text flattens to paste-ready paragraphs.
import { describe, it, expect } from 'vitest';
import { eligibilityFixture } from '../docs/fixture.ts';
import { buildGraph } from '../docs/graph.ts';
import type { DocBlock, QuestionData, SectionData, Sentence } from '../../../shared/types.ts';
import { buildGenerationsView, flattenBlocks, normHeading, type TemplateInput } from './view.ts';

const sentenceText = (id: string): Sentence | undefined =>
  id === 'dv1:1' ? { id, docId: 'd1', docVersionId: 'dv1', idx: 1, sectionPath: [], kind: 'prose', text: 'The employer group sends the eligibility file weekly over SFTP.', hash: 'h' } : undefined;

function setup() {
  const f = eligibilityFixture();
  const pid = f.project.id;
  // an answered question (Q-04, via REQ-002) and an assumed one (Q-03, via REQ-010) behind sections
  f.repo.addEdge(pid, 'REQ-002', 'SEC-tech-spec-01', 'derives');
  f.repo.addEdge(pid, 'REQ-010', 'SEC-tech-spec-02', 'derives');
  const q3 = f.repo.node<QuestionData>(pid, 'Q-03')!;
  q3.data = { ...q3.data, answer: 'Accepted as a working assumption; still to be confirmed with the Information Security Officer. AES-256.' };
  const s1 = f.repo.node<SectionData>(pid, 'SEC-tech-spec-01')!;
  s1.data = { ...s1.data, changeNote: 'Scope is the same; the file now arrives weekly.' };
  const g = buildGraph({ project: f.project, nodes: f.repo.nodes(pid), edges: f.repo.edges(pid), sources: { primaryVersionIds: new Set(), glossary: [], sentence: sentenceText } });
  return { f, g };
}

const template: TemplateInput = {
  docId: 'doc-tpl', name: 'Spec template.docx', versionId: 'tv1',
  sections: [
    { key: '1', heading: 'Purpose and scope', order: 1, text: ['This specification covers the monthly eligibility load.'] },
    { key: 'validation', heading: 'Validation', order: 2, text: ['Member id must be numeric.', 'Date of birth is not checked.'] },
    { key: 'archiving', heading: 'Archiving', order: 3, text: ['Files are kept for seven years.'] },
  ],
};

describe('generations view', () => {
  it('carries the tag and change note through untouched and orders by section order', () => {
    const { g } = setup();
    const v = buildGenerationsView(g, template);
    expect(v.sections.map((s) => [s.id, s.tag])).toEqual([['SEC-tech-spec-01', 'carried'], ['SEC-tech-spec-02', 'changed'], ['SEC-tech-spec-03', 'new']]);
    expect(v.sections[0].changeNote).toBe('Scope is the same; the file now arrives weekly.');
    expect(v.sections[1].changeNote).toBeUndefined();
    // tool words are replaced as the reader replaces them
    const s3 = setup();
    const n = s3.f.repo.node<SectionData>(s3.f.project.id, 'SEC-tech-spec-02')!;
    n.data = { ...n.data, changeNote: 'The graph adds two nodes.' };
    const g3 = buildGraph({ project: s3.f.project, nodes: s3.f.repo.nodes(s3.f.project.id), edges: s3.f.repo.edges(s3.f.project.id) });
    expect(buildGenerationsView(g3, template).sections[1].changeNote).toBe('The source material adds two items.');
    expect(v.counts).toEqual({ carried: 1, changed: 1, new: 1 });
    expect(v.template).toEqual({ docId: 'doc-tpl', name: 'Spec template.docx', versionId: 'tv1' });
  });

  it('finds the current text by key, then by heading, and lists template sections nothing matched', () => {
    const { g } = setup();
    const v = buildGenerationsView(g, template);
    const by = Object.fromEntries(v.sections.map((s) => [s.key, s.current]));
    expect(by.validation).toEqual(['Member id must be numeric.', 'Date of birth is not checked.']); // key
    expect(by.purpose).toEqual(['This specification covers the monthly eligibility load.']); // heading
    expect(by.errors).toEqual([]); // not in the template
    expect(v.templateOnly).toEqual([{ key: 'archiving', heading: 'Archiving', current: ['Files are kept for seven years.'] }]);
  });

  it('matches by heading when the keys differ', () => {
    const { g } = setup();
    const v = buildGenerationsView(g, { ...template, sections: [{ key: 'x', heading: 'Validation Rules', order: 1, text: ['A'] }] });
    expect(v.sections.find((s) => s.key === 'validation')!.current).toEqual(['A']);
    expect(v.templateOnly).toEqual([]);
  });

  it('has no current generation when no template was uploaded', () => {
    const { g } = setup();
    const v = buildGenerationsView(g, null);
    expect(v.template).toBeNull();
    expect(v.templateOnly).toEqual([]);
    expect(v.sections.every((s) => s.current.length === 0)).toBe(true);
    expect(v.sections.map((s) => s.tag)).toEqual(['carried', 'changed', 'new']); // still the stage's own tags
  });

  it('lists the requirements a section rests on, with the source sentence', () => {
    const { g } = setup();
    const v = buildGenerationsView(g, template);
    const purpose = v.sections[0];
    expect(purpose.reasons.map((r) => r.reqId)).toEqual(['REQ-001', 'REQ-002']);
    expect(purpose.reasons[0]).toMatchObject({ statement: expect.stringMatching(/^The intake service shall receive/), quote: 'The employer group sends the eligibility file weekly over SFTP.', sentenceId: 'dv1:1' });
    expect(purpose.reasons[1].quote).toBeUndefined(); // no stored sentence and no quote on the citation
    expect(v.sections[2].reasons.map((r) => r.reqId)).toEqual(['REQ-008', 'REQ-011']);
  });

  it('lists open and assumed questions and leaves out answered ones', () => {
    const { g } = setup();
    const v = buildGenerationsView(g, template);
    expect(v.sections[0].openQuestions).toEqual([]); // Q-04 is answered
    expect(v.sections[1].openQuestions.map((q) => q.id)).toEqual(['Q-03']); // assumed
    expect(v.sections[2].openQuestions).toEqual([{ id: 'Q-01', question: expect.stringContaining('rejected'), blocking: true, addressedTo: 'Enrollment Operations Lead' }]);
  });

  it('marks edited and out-of-date sections, and overlays a reader edit', () => {
    const { f, g } = setup();
    const v0 = buildGenerationsView(g, template);
    expect(v0.sections.map((s) => s.edited)).toEqual([false, false, false]);
    const sec3 = f.repo.node(f.project.id, 'SEC-tech-spec-03')!;
    sec3.status = 'stale'; sec3.humanEdited = true;
    const g2 = buildGraph({ project: f.project, nodes: f.repo.nodes(f.project.id), edges: f.repo.edges(f.project.id) });
    const edits = new Map<string, DocBlock>([['sec:SEC-tech-spec-01:b2', { id: 'x', t: 'p', text: 'Claims are out of scope.' }]]);
    const v = buildGenerationsView(g2, template, { edits });
    expect(v.sections.map((s) => [s.edited, s.stale])).toEqual([[true, false], [false, false], [true, true]]);
    expect(v.sections[0].nextText[1]).toBe('Claims are out of scope.');
    expect(v.sections[0].next[1].id).toBe('b2');
  });

  it('flattens the drafted text to paste-ready paragraphs', () => {
    const { g } = setup();
    const v = buildGenerationsView(g, template);
    expect(v.sections[1].nextText).toEqual([
      'Each detail record is checked for member ID format, date of birth and coverage effective date.',
      '- Member ID must be 9 alphanumeric characters.',
      '- Date of birth must be a valid past date.',
    ]);
    expect(flattenBlocks([
      { id: 'h', t: 'h', level: 2, text: 'Fields' },
      { id: 't', t: 'table', columns: ['Field', 'Rule'], rows: [{ cells: ['Member ID', '9 characters'] }, { cells: ['DOB', 'Past date'] }] },
      { id: 'l', t: 'list', ordered: true, items: [{ text: 'Receive' }, { text: 'Load' }] },
      { id: 'c', t: 'callout', tone: 'question', text: 'Volumes are not known.' },
      { id: 'm', t: 'mermaid', code: 'graph TD' },
    ])).toEqual(['Fields', 'Field\tRule', 'Member ID\t9 characters', 'DOB\tPast date', '1. Receive', '2. Load', 'Volumes are not known.']);
  });

  it('normalises headings for matching', () => {
    expect(normHeading('3.1 Error Handling & Rejects [CHANGED]')).toBe('error handling and rejects');
    expect(normHeading('Validation Rules')).toBe(normHeading('validation  rules'));
  });
});
