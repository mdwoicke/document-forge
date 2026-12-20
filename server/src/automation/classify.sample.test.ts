// The shipped sample (HEFI): every generated test counted as "complete" must check the rule its title names and
// assert the outcome its title says. The fixture is the sample's test cases, data elements and interfaces after an
// offline replay (see hefi-sample.json). The checks below read the emitted spec text with their own simple
// patterns, not the classifier's, so they do not just repeat it.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { FakeRepo, fakeCtx } from './test-support/fake-repo.ts';
import { generateProject, automatedTestIds, type GeneratedProject } from './generate.ts';
import { selfCheck, confirmCheck, reasonOnly, type TestPlan } from './classify.ts';
import type { DataElementData, InterfaceData, QuestionData, RequirementData, TestData } from '../../../shared/types.ts';

interface Fixture {
  tests: { id: string; title: string; data: TestData }[];
  dataElements: { id: string; title: string; data: DataElementData }[];
  interfaces: { id: string; title: string; data: InterfaceData }[];
  requirements: { id: string; statement: string }[];
  verifies: [string, string][];
}
const fixture = JSON.parse(readFileSync(new URL('./test-support/hefi-sample.json', import.meta.url), 'utf8')) as Fixture;

/** "[to be confirmed]" and "[reject reason wording to be confirmed]" removed: the sample as it reads once every value is confirmed. */
const confirmed = (d: TestData): TestData => {
  const strip = (x: string) => x.replace(/\s*\[[^\]]*to be confirmed[^\]]*\]/gi, '');
  return { ...d, expected: strip(d.expected), steps: d.steps.map((s) => ({ action: strip(s.action), expected: strip(s.expected) })) };
};

function build(opts: { confirmedValues: boolean; conflict: boolean }): { gen: GeneratedProject; automated: Set<string> } {
  const repo = new FakeRepo();
  const p = repo.createProject({ name: 'Harborview Eligibility File Intake', key: 'HEFI' }, 'seed');
  for (const d of fixture.dataElements) repo.createNode<DataElementData>(p.id, { id: d.id, kind: 'data-element', title: d.title, data: d.data, stage: 'design', status: 'approved' }, 'seed');
  for (const i of fixture.interfaces) repo.createNode<InterfaceData>(p.id, { id: i.id, kind: 'interface', title: i.title, data: i.data, stage: 'design', status: 'approved' }, 'seed');
  for (const r of fixture.requirements) repo.createNode<RequirementData>(p.id, { id: r.id, kind: 'requirement', title: r.statement, data: { statement: r.statement, type: 'functional', priority: 'must' } as RequirementData, stage: 'understand', status: 'approved' }, 'seed');
  for (const t of fixture.tests) repo.createNode<TestData>(p.id, { id: t.id, kind: 'test', title: t.title, data: opts.confirmedValues ? confirmed(t.data) : t.data, stage: 'tests', status: 'approved' }, 'seed');
  for (const [from, to] of fixture.verifies) repo.addEdge(p.id, from, to, 'verifies');
  if (opts.conflict) {
    // As in the sample: REQ-018 rejects a file above 5% failures, REQ-068 at 10% or more, and Q-01 is still open.
    repo.createNode<QuestionData>(p.id, { id: 'Q-01', kind: 'question', title: 'Which whole-file threshold applies?', data: { question: 'Which whole-file threshold applies?', addressedTo: 'Sponsor', why: '', blocking: true } as QuestionData, stage: 'quality', status: 'approved' }, 'seed');
    repo.addEdge(p.id, 'REQ-018', 'Q-01', 'raises');
    repo.addEdge(p.id, 'REQ-068', 'Q-01', 'raises');
    repo.addEdge(p.id, 'REQ-018', 'REQ-068', 'conflicts');
  }
  const ctx = fakeCtx(repo, '.');
  return { gen: generateProject(ctx, p.id), automated: automatedTestIds(ctx, p.id) };
}

let gen: GeneratedProject;
let automated: Set<string>;
/** The sample once every to-be-confirmed value is confirmed and the threshold conflict settled: what the generator then builds. */
let ready: GeneratedProject;
beforeAll(() => {
  ({ gen, automated } = build({ confirmedValues: false, conflict: true }));
  ready = build({ confirmedValues: true, conflict: false }).gen;
});

const specIn = (g: GeneratedProject, id: string) => g.files.find((f) => f.path === `tests/file/${id}.spec.ts`)?.content ?? '';
const specOf = (id: string) => specIn(gen, id);
const readyOf = (id: string) => specIn(ready, id);
const completeIn = (g: GeneratedProject) => g.tests.filter((t) => t.completeness === 'complete');
const complete = () => completeIn(gen);

/** What the title says, by its own plain words. */
function titleSays(title: string): 'accept' | 'reject' | undefined {
  if (/\bnot (?:be )?(?:rejected|stopped)\b/i.test(title)) return 'accept';
  if (/\b(?:rejected|rejects|refused|stopped|set aside)\b/i.test(title)) return 'reject';
  if (/\b(?:accepted|passes|is processed)\b/i.test(title)) return 'accept';
  return undefined;
}
/** What the emitted spec asserts. */
function specAsserts(spec: string): 'accept' | 'reject' {
  const rejects = /expect\(result\.fileAccepted\)\.toBe\(false\)|is rejected'\)\.toBeDefined\(\)|toContain\("E-/.test(spec);
  return rejects ? 'reject' : 'accept';
}

describe('automation of the shipped sample', () => {
  it('no complete test asserts the opposite of what its title says, as shipped or once confirmed', () => {
    for (const g of [gen, ready]) {
      expect(completeIn(g).length).toBeGreaterThan(0);
      const wrong = completeIn(g).filter((t) => { const said = titleSays(t.title); return said && said !== specAsserts(specIn(g, t.testId)); });
      expect(wrong.map((t) => `${t.testId} ${t.title}`)).toEqual([]);
    }
  });

  it('a case with a value still to be confirmed that decides the outcome is not complete, and its test is skipped saying so', () => {
    // TC-0010: whether the file is registered; TC-0015: how the count is shown. Neither is only a reject reason.
    for (const id of ['TC-0010', 'TC-0015']) {
      expect(gen.tests.find((t) => t.testId === id)!.completeness, id).toBe('needs-confirmed-value');
      expect(automated.has(id), id).toBe(false);
      expect(specOf(id), id).toContain('test.skip(true, "Needs a confirmed value: The case still has a value to be confirmed');
    }
  });

  it('a case whose only open value is the reject reason stays complete, asserts the outcome only and says so', () => {
    const open = ['TC-0027', 'TC-0029', 'TC-0030', 'TC-0031', 'TC-0032', 'TC-0033', 'TC-0034', 'TC-0043', 'TC-0045', 'TC-0204', 'TC-0205'];
    const note = 'Reject reason not asserted: to be confirmed (no question raised yet)';
    for (const id of open) {
      const t = gen.tests.find((x) => x.testId === id)!;
      expect(t.completeness, id).toBe('complete');
      expect(t.annotation, id).toBe(note);
      expect(gen.files.find((f) => f.path === `tests/file/${id}.spec.ts`)!.note, id).toContain(note);
      expect(specOf(id), id).toContain(`test.info().annotations.push({ type: 'note', description: "${note}" })`);
      expect(specOf(id), id).not.toMatch(/toContain\("E-/);
      expect(specAsserts(specOf(id)), id).toBe('reject');
    }
    // The same cases, once the reason is confirmed, assert the reason code as well.
    expect(readyOf('TC-0029')).toContain('toContain("E-HEADER")');
    expect(readyOf('TC-0029')).not.toContain('Reject reason not asserted');
    const feature = gen.files.filter((f) => f.path.startsWith('features/') && f.path.endsWith('.feature')).map((f) => f.content).join('\n');
    expect(feature).toMatch(/Scenario: TC-0029 [^\n]*\n(?:[^\n]*\n)*?\s+# Reject reason not asserted[^\n]*\n(?:[^\n]*\n)*?\s+Then the file is rejected\n/);
  });

  it('two tests that set one validator limit differently from conflicting requirements both wait on the conflict', () => {
    for (const id of ['TC-0038', 'TC-0039', 'TC-0130', 'TC-0131', 'TC-0132']) {
      expect(gen.tests.find((t) => t.testId === id)!.completeness, id).toBe('needs-confirmed-value');
      expect(specOf(id), id).toContain('test.skip(true, "Needs a confirmed value (conflict Q-01): REQ-018 and REQ-068 state different values');
    }
    // Settled, each side builds its own boundary.
    expect(readyOf('TC-0040')).toContain('mutate.setMany(base, "Member Last Name", "", 51)');
    expect(readyOf('TC-0039')).toContain('expect(result.accepted).toHaveLength(950)');
    expect(readyOf('TC-0131')).toContain('"failureAtLimitRejects":true');
  });

  it('the generator uses the record and the value the case names', () => {
    expect(specOf('TC-0043')).toContain('mutate.missingRequired(base, "Member Last Name", 24)');
    expect(specOf('TC-0045')).toContain('mutate.setValue(base, "Hire Date", "20300229", 24)');
    // TC-0043: record 99900000025 of 99900000001 to 99900000025 is the 25th detail record, line 26 after the header.
    expect(readyOf('TC-0043')).toContain('validModel(25,');
    expect(readyOf('TC-0043')).toContain('mutate.missingRequired(base, "Member Last Name", 24)');
    expect(readyOf('TC-0043')).toContain('r.line === 26');
    expect(readyOf('TC-0043')).toContain('expect(result.accepted).toHaveLength(24)');
    // TC-0045: Hire Date 20300229 (2030 is not a leap year) on that same record.
    expect(readyOf('TC-0045')).toContain('mutate.setValue(base, "Hire Date", "20300229", 24)');
    expect(readyOf('TC-0045')).toContain('r.line === 26');
  });

  it('size and record limits: a declared stand-in for the size limit, the stated count in full for the record limit', () => {
    expect(specOf('TC-0013')).toContain('maxFileBytes: size + 1');
    expect(specOf('TC-0014')).toContain('maxFileBytes: size })');
    expect(readyOf('TC-0015')).toContain('maxFileBytes: size - 1');
    expect(readyOf('TC-0015')).toContain('toContain("E-SIZE")');
    expect(specOf('TC-0016')).toContain('validModel(249999,');
    expect(specOf('TC-0016')).toContain('const LIMITS = {"maxDetailRecords":250000}');
    expect(specOf('TC-0016')).toContain('expect(result.accepted).toHaveLength(249999)');
    expect(specOf('TC-0017')).toContain('validModel(250000,');
    for (const id of ['TC-0035', 'TC-0046', 'TC-0047', 'TC-0134']) {
      expect(gen.tests.find((t) => t.testId === id)!.completeness, id).not.toBe('complete');
      expect(specOf(id), id).toMatch(/test\.skip\(true, "Needs a (?:sample file|confirmed value)/);
    }
  });

  it('the trailer count and empty file rules are used only by cases that name them', () => {
    for (const t of completeIn(ready)) {
      const spec = readyOf(t.testId);
      if (spec.includes('mutate.trailerCount(')) expect(t.title, t.testId).toMatch(/\bcount\b/i);
      if (spec.includes('mutate.empty(')) expect(t.title, t.testId).toMatch(/\bempty\b|\bzero[- ]byte\b/i);
    }
    expect(readyOf('TC-0034')).toContain('mutate.trailerCount(base, -1)');
    expect(readyOf('TC-0033')).toContain('mutate.trailerCount(base, 1)');
  });

  it('counts only the cases whose evidence holds, the same set the dashboard uses', () => {
    const ids = complete().map((t) => t.testId);
    expect(ids).toEqual(['TC-0013', 'TC-0014', 'TC-0016', 'TC-0017', 'TC-0027', 'TC-0029', 'TC-0030', 'TC-0031', 'TC-0032', 'TC-0033', 'TC-0034',
      'TC-0043', 'TC-0045', 'TC-0051', 'TC-0204', 'TC-0205']);
    expect([...automated].sort()).toEqual(ids);
    expect(completeIn(ready).map((t) => t.testId)).toEqual(['TC-0010', 'TC-0013', 'TC-0014', 'TC-0015', 'TC-0016', 'TC-0017', 'TC-0018', 'TC-0027', 'TC-0029', 'TC-0030', 'TC-0031', 'TC-0032', 'TC-0033', 'TC-0034',
      'TC-0038', 'TC-0039', 'TC-0040', 'TC-0043', 'TC-0045', 'TC-0051', 'TC-0130', 'TC-0131', 'TC-0132', 'TC-0204', 'TC-0205']);
    expect(gen.tests.find((t) => t.testId === 'TC-0065')!.completeness).toBe('needs-confirmed-value');
    expect(gen.tests.find((t) => t.testId === 'TC-0018')!.completeness).toBe('needs-confirmed-value');
  });
});

describe('generator self-check', () => {
  const t = (title: string) => ({ id: 'TC-9001', kind: 'test', title, data: { type: 'boundary', layer: 'file', preconditions: [], steps: [], testData: '', expected: '', priority: 'high', automation: 'complete' } }) as never;
  const plan = (mutation: TestPlan['mutation']): TestPlan => ({ testId: 'TC-9001', title: 't', layer: 'file', completeness: 'complete', missing: '', mutation });
  it('downgrades a plan whose asserted outcome is the opposite of the title', () => {
    const p = selfCheck(t('File with 249,999 detail records passes the record limit'), plan({ kind: 'trailer-count' }));
    expect(p.completeness).toBe('needs-confirmed-value');
    expect(p.mutation).toBeUndefined();
    expect(p.missing).toMatch(/title says the file is accepted/);
  });
  it('keeps a plan whose outcome agrees, including a limit test on the accepting side', () => {
    expect(selfCheck(t('File with exactly 250,000 detail records passes the record limit'), plan({ kind: 'record-limit', count: 250000, max: 250000 })).completeness).toBe('complete');
    expect(selfCheck(t('File with 250,001 detail records is rejected'), plan({ kind: 'record-limit', count: 250001, max: 250000 })).completeness).toBe('complete');
  });
});

describe('to-be-confirmed markers', () => {
  it('tells a reject-reason marker from one that decides the outcome', () => {
    expect(reasonOnly('[to be confirmed]', 'is rejected with the header-count reason ')).toBe(true);
    expect(reasonOnly('[to be confirmed: reject code]', 'with a reason stating a record count mismatch ')).toBe(true);
    expect(reasonOnly('[reject reason wording to be confirmed]', 'File F is listed as rejected for size ')).toBe(true);
    expect(reasonOnly('[to be confirmed]', 'Whether the file is registered follows the confirmed rule ')).toBe(false);
    expect(reasonOnly('[how the count is shown is to be confirmed]', 'no record count read from the file ')).toBe(false);
  });
  it('keeps a reject test complete with the annotation, and holds back an accept test or an outcome marker', () => {
    const t = (expected: string, step: string) => ({ id: 'TC-9002', kind: 'test', title: 'File with no header is rejected', data: { type: 'negative', layer: 'file', preconditions: [], steps: [{ action: 'Process the file', expected: step }], testData: '', expected, priority: 'high', automation: 'complete' } }) as never;
    const plan: TestPlan = { testId: 'TC-9002', title: 't', layer: 'file', completeness: 'complete', missing: '', mutation: { kind: 'structure', change: 'no-header' } };
    const kept = confirmCheck(t('The file is rejected.', 'Rejected with the header reason [to be confirmed]'), plan, 'Q-07');
    expect(kept.completeness).toBe('complete');
    expect(kept.reasonOpen).toBe(true);
    expect(kept.annotation).toBe('Reject reason not asserted: to be confirmed (Q-07)');
    expect(confirmCheck(t('The file is rejected.', 'It is registered [to be confirmed]'), plan).completeness).toBe('needs-confirmed-value');
    expect(confirmCheck(t('The file is rejected.', 'No marker here'), plan)).toBe(plan);
  });
});

