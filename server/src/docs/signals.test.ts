import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { BacklogData, GraphNode, OutlineNode, QuestionData, RequirementData, Sentence, TestData } from '../../../shared/types.ts';
import { eligibilityFixture } from './fixture.ts';
import { buildGraph, glossaryFromOutline, loadGraph, type Graph } from './graph.ts';
import { renderFromGraph } from './registry.ts';
import {
  questionState, assumedValue, unresolvedRequirements, signalFor, provenanceOf, duplicateStories, sourceIdText, definedTermsInNote,
  duplicateSubtasks, duplicateSubtasksByStory, subtaskDuplicatesOf,
} from './signals.ts';
import { subtaskDuplicatesOf as screenDuplicatesOf } from '../../../web/src/screens/backlog/subtaskDuplicates.ts';
import { withLastStatus } from '../routes/present.ts';

const q = (data: Partial<QuestionData>, assumption = false) => ({ id: 'Q-9', kind: 'question', title: 't', assumption, citations: [], data: { question: 'Which figure?', addressedTo: 'Sponsor', why: '', blocking: true, ...data } }) as unknown as GraphNode<QuestionData>;

function withSources(g: Graph, over: Partial<Graph['sources']>): Graph {
  return buildGraph({ project: g.project, nodes: g.nodes, edges: g.edges, stages: g.stages, results: [...g.results.values()], sources: { ...g.sources, ...over } });
}

function tableRows(g: Graph, type: Parameters<typeof renderFromGraph>[1], id: string) {
  const b = renderFromGraph(g, type).blocks.find((x) => x.id === id);
  if (!b || b.t !== 'table') throw new Error(`${id} is not a table`);
  return b;
}

describe('question states', () => {
  it('reads open, assumed (with or without a stated value) and answered', () => {
    expect(questionState(q({}))).toBe('open');
    const gate = q({ answer: 'Accepted as a working assumption at the quality gate; still to be confirmed.', answeredBy: 'u1' }, true);
    expect(questionState(gate)).toBe('assumed');
    expect(assumedValue(gate)).toBeUndefined();
    const one = q({ answer: 'Accepted as a working assumption; still to be confirmed with the Business Sponsor. Assumed: 5% of records.' }, true);
    expect(assumedValue(one)).toBe('5% of records.');
    expect(questionState(q({ answer: 'Ten years.', answeredBy: 'source-documents' }))).toBe('answered');
  });
});

describe('requirements resting on an open question or a conflict', () => {
  it('flags the open blocking question and the unresolved conflict, inherited by stories and tests', () => {
    const { ctx, project } = eligibilityFixture();
    const g = loadGraph(ctx, project.id);
    const u = unresolvedRequirements(g);
    expect(u.get('REQ-008')!.questions.map((x) => x.id)).toEqual(['Q-01']);
    expect(u.get('REQ-004')!.conflicts[0].other).toBe('REQ-005');
    expect(signalFor(g, 'STO-003')!.questions[0].id).toBe('Q-01'); // story derived from REQ-008
    expect(signalFor(g, 'TC-0004')!.questions[0].id).toBe('Q-01'); // test verifying REQ-008
    // readiness rests only on questions raised as blocking; an unflagged question on a must-have does not block a story
    expect(signalFor(g, 'STO-001')).toBeUndefined();
  });

  it('shows the RTM status honestly: conflict, open question, out of scope, not testable', () => {
    const { ctx, repo, project } = eligibilityFixture();
    const r9 = repo.node<RequirementData>(project.id, 'REQ-009')!;
    repo.updateNode<RequirementData>(project.id, 'REQ-009', { data: { ...r9.data, quality: { ...r9.data.quality!, overall: 40 } } }, 'x');
    const r1 = repo.node<RequirementData>(project.id, 'REQ-001')!;
    repo.updateNode<RequirementData>(project.id, 'REQ-001', { data: { ...r1.data, priority: 'wont' } }, 'x');
    const t7 = repo.node<TestData>(project.id, 'TC-0006')!;
    repo.updateNode<TestData>(project.id, 'TC-0006', { data: { ...t7.data, preconditions: ['The load window is [to be confirmed].'] } }, 'x');
    const t = tableRows(loadGraph(ctx, project.id), 'rtm', 'rtm:table:rtm');
    expect(t.columns).toContain('Source id');
    const status = (id: string) => t.rows.find((r) => r.cells[0].replace(/ \(assumption\)$/, '') === id)!.cells[t.columns.indexOf('Status')];
    // with no results recorded, every covered requirement is "Not run" first; the label keeps what else is open
    expect(status('REQ-008')).toBe('Not run; expected value unconfirmed (open question Q-01)');
    expect(status('REQ-004')).toBe('Not run; expected value unconfirmed (conflicts with REQ-005)');
    expect(status('REQ-001')).toBe('Out of scope');
    expect(status('REQ-009')).toBe('Not run; not testable as written');
    expect(status('REQ-007')).toBe('Not run; expected value unconfirmed'); // TC-0006 precondition still to be confirmed
    expect(status('REQ-003')).toBe('Not run');
    expect(t.rows.find((r) => r.cells[0] === 'REQ-003')!.cells[1]).toBe('BR-003');
  });

  it('marks the stories in the DoR document not ready, naming the question', () => {
    const { ctx, project } = eligibilityFixture();
    const t = tableRows(loadGraph(ctx, project.id), 'dor-dod', 'dor-dod:table:ready');
    const row = t.rows.find((r) => r.cells[0] === 'STO-003')!;
    expect(row.cells[5]).toBe('Not ready: open question Q-01');
    expect(row.cells[6]).toContain('Should a file be rejected');
  });

  it('settles a conflict once a shared question is answered, but not when it is assumed with no value', () => {
    const { ctx, repo, project } = eligibilityFixture();
    repo.addEdge(project.id, 'REQ-004', 'Q-02', 'raises'); // Q-02 is already raised by REQ-005
    const q2 = repo.node<QuestionData>(project.id, 'Q-02')!;
    repo.updateNode<QuestionData>(project.id, 'Q-02', { data: { ...q2.data, answer: 'Accepted as a working assumption at the quality gate; still to be confirmed.' }, assumption: true }, 'x');
    expect(unresolvedRequirements(loadGraph(ctx, project.id)).get('REQ-004')?.conflicts.length).toBe(1);
    repo.updateNode<QuestionData>(project.id, 'Q-02', { data: { ...q2.data, answer: 'Only for group plans.' }, assumption: false }, 'x');
    expect(unresolvedRequirements(loadGraph(ctx, project.id)).get('REQ-004')).toBeUndefined();
  });
});

describe('source glossary and provenance', () => {
  const outline: OutlineNode[] = [{ id: 'o1', level: 1, number: '14', title: '14. Glossary', firstSentence: 10, lastSentence: 13 }];
  const sent = (idx: number, kind: Sentence['kind'], text: string, cells?: string[]): Sentence => ({
    id: `dv1:${idx}`, docId: 'd1', docVersionId: 'dv1', idx, sectionPath: ['14. Glossary'], kind, text, hash: String(idx),
    ...(cells ? { table: { row: idx, headers: ['Term', 'Definition'], cells } } : {}),
  });
  const sentences = [
    sent(10, 'heading', '14. Glossary'),
    sent(11, 'table-row', 'Term: Business day; Definition: Monday to Friday.', ['Business day', 'Monday to Friday.']),
    sent(12, 'table-row', 'Term: Member ID', ['Member ID', 'The 9-character identifier the employer group assigns to each member.']),
    sent(13, 'prose', 'Plan year: the 12-month period a benefit plan runs for.'),
    sent(20, 'table-row', 'Not in the glossary', ['Other', 'Ignored.']),
  ];

  it('reads term rows from a section headed Glossary', () => {
    expect(glossaryFromOutline(outline, sentences).map((t) => t.term)).toEqual(['Business day', 'Member ID', 'Plan year']);
  });

  it('lists the glossary in one A to Z order and annotates "undefined" findings the BRD defines', () => {
    const { ctx, project } = eligibilityFixture();
    const g = withSources(loadGraph(ctx, project.id), { glossary: glossaryFromOutline(outline, sentences), primaryName: 'BRD.docx', primaryVersionIds: new Set(['dv1']) });
    const terms = tableRows(g, 'glossary', 'glossary:table:terms');
    const names = terms.rows.map((r) => String(r.cells[0]));
    expect(names).toEqual(names.slice().sort((x, y) => x.toLowerCase().replace(/^[^a-z0-9]+/, '').localeCompare(y.toLowerCase().replace(/^[^a-z0-9]+/, ''))));
    expect(terms.rows.find((r) => r.cells[0] === 'Business day')?.cells[3]).toBe('BRD glossary');
    expect(terms.rows.every((r) => String(r.cells[2]).trim() && String(r.cells[1]).trim())).toBe(true); // no blank Also known as or Definition
    expect(terms.rows.filter((r) => r.cells[0] === 'Member ID')).toHaveLength(1); // shown once, with the BRD's definition
    expect(definedTermsInNote(g, '"Business days" is not defined.').map((t) => t.term)).toEqual(['Business day']);
    expect(definedTermsInNote(g, 'The clearinghouse format checks are undefined.')).toEqual([]);
  });

  it('flags "It is assumed that" statements and requirements cited only outside the BRD', () => {
    const { ctx, repo, project } = eligibilityFixture();
    const r2 = repo.node<RequirementData>(project.id, 'REQ-002')!;
    repo.updateNode<RequirementData>(project.id, 'REQ-002', { data: { ...r2.data, statement: 'It is assumed that the clearinghouse sends one file a day.' } }, 'x');
    repo.updateNode(project.id, 'REQ-003', { citations: [{ sentenceId: 'dv9:4' }] }, 'x');
    const g = withSources(loadGraph(ctx, project.id), { primaryVersionIds: new Set(['dv1']) });
    expect(provenanceOf(g, g.get<RequirementData>('REQ-002')!)).toBe('stated-assumption');
    expect(provenanceOf(g, g.get<RequirementData>('REQ-003')!)).toBe('not-in-primary');
    expect(provenanceOf(g, g.get<RequirementData>('REQ-004')!)).toBeUndefined();
    expect(sourceIdText(g, g.get<RequirementData>('REQ-004')!)).toBe('BR-004');
  });
});

describe('likely duplicate stories', () => {
  it('pairs alike stories only across epics', () => {
    const { ctx, repo, project } = eligibilityFixture();
    repo.nodeList.push({ ...repo.node(project.id, 'EPI-01')!, id: 'EPI-02', title: 'Operations' });
    repo.nodeList.push({ ...repo.node<BacklogData>(project.id, 'STO-001')!, id: 'STO-099', title: 'Receive the weekly file over SFTP from the group' });
    repo.addEdge(project.id, 'EPI-02', 'STO-099', 'parent');
    const pairs = duplicateStories(loadGraph(ctx, project.id));
    expect(pairs.some((p) => p.a === 'STO-001' && p.b === 'STO-099')).toBe(true);
    expect(pairs.some((p) => p.a === 'STO-001' && p.b === 'STO-002')).toBe(false); // same epic
  });
});

describe('duplicate sub-tasks', () => {
  it('marks the same title under a different story, names the first, and exempts generic titles', () => {
    const { ctx, repo, project } = eligibilityFixture();
    const sub = (id: string, title: string, story: string) => {
      repo.nodeList.push({ ...repo.node<BacklogData>(project.id, 'STO-001')!, id, title, data: { level: 4, description: '', acceptance: [] } as BacklogData });
      repo.addEdge(project.id, story, id, 'parent');
    };
    sub('SUB-012', 'Load business day calendar', 'STO-001');
    sub('SUB-239', 'Load business-day calendar.', 'STO-002');
    sub('SUB-240', 'Unit test', 'STO-001');
    sub('SUB-241', 'Unit test', 'STO-002');
    sub('SUB-242', 'Code review', 'STO-002');
    sub('SUB-243', 'Code Review', 'STO-001');
    const g = loadGraph(ctx, project.id);
    const d = duplicateSubtasks(g);
    expect([...d.keys()]).toEqual(['SUB-239']);
    expect(d.get('SUB-239')!.text).toBe('Same work as SUB-012 under STO-001');
    expect(duplicateSubtasksByStory(g).get('STO-002')!.map((x) => x.id)).toEqual(['SUB-239']);
  });

  it('the Backlog screen marks the same sub-tasks as the definition-of-ready data', () => {
    const items = [
      { id: 'SUB-020', title: 'Update runbook', story: 'STO-006' }, { id: 'SUB-030', title: 'Update runbook', story: 'STO-007' },
      { id: 'SUB-076', title: 'Implement trailer count rule', story: 'STO-024' }, { id: 'SUB-080', title: 'Implement trailer-count rule', story: 'STO-025' },
      { id: 'SUB-110', title: 'Unit test', story: 'STO-035' }, { id: 'SUB-119', title: 'Unit test', story: 'STO-036' },
      { id: 'SUB-121', title: 'Write to the error suspense queue', story: 'STO-041' }, { id: 'SUB-149', title: 'Write to the error suspense queue', story: 'STO-041' },
      { id: 'SUB-500', title: 'Orphan', story: undefined }, { id: 'SUB-501', title: 'Orphan', story: 'STO-001' },
    ];
    const server = [...subtaskDuplicatesOf(items).values()];
    // "Update runbook" is not generic: a runbook update under two stories is the same work.
    expect(server.map((x) => x.text)).toEqual(['Same work as SUB-020 under STO-006', 'Same work as SUB-076 under STO-024']);
    expect([...screenDuplicatesOf(items).values()]).toEqual(server);
  });
});

describe('read-time node additions', () => {
  it('names who answered and flags an assumption with no value stated, without touching stored data', () => {
    const db = new DatabaseSync(':memory:');
    const nodes = [
      q({ answer: 'Seven years.', answeredBy: 'source-documents' }),
      q({ answer: 'Accepted as a working assumption at the quality gate; still to be confirmed.', answeredBy: 'a4c64132-0000-4000-8000-000000000000' }, true),
    ];
    const out = withLastStatus(db, 'p1', nodes);
    expect(out[0].derived?.answeredByName).toBe('From the source documents');
    expect(out[1].derived?.answeredByName).toBe('A former user');
    expect(out[1].derived?.noValueStated).toBe(true);
    expect((out[0].data as QuestionData).answeredBy).toBe('source-documents');
  });
});
