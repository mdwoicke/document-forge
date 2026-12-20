import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { FakeRepo, fakeCtx } from './test-support/fake-repo.ts';
import { seedEligibilityGraph } from './test-support/seed-graph.ts';
import { generateProject, writeProject, automatedTestIds, type GeneratedProject } from './generate.ts';
import { dateFormat, literalValues, patternToRegex } from './layout.ts';

let dir: string;
let project: GeneratedProject;
let ctxProjectId: string;
let ctx: ReturnType<typeof fakeCtx>;
// Generated modules, imported from the temp dir.
let V: any; // eslint-disable-line @typescript-eslint/no-explicit-any
let G: any; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-automation-'));
  const repo = new FakeRepo();
  const p = seedEligibilityGraph(repo);
  ctxProjectId = p.id;
  ctx = fakeCtx(repo, dir);
  project = generateProject(ctx, p.id);
  writeProject(project, dir);
  V = await import(pathToFileURL(join(dir, 'src', 'validator.ts')).href);
  G = await import(pathToFileURL(join(dir, 'src', 'generators.ts')).href);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const file = (path: string) => project.files.find((f) => f.path === path)!;

describe('generated project structure', () => {
  it('has the expected support files', () => {
    for (const p of ['package.json', 'playwright.config.ts', 'tsconfig.json', '.gitignore', 'spec/layout.json', 'src/validator.ts', 'src/sut.ts', 'src/generators.ts', 'features/steps/file.steps.ts', 'cucumber.mjs', 'scripts/push-results.mjs', '.github/workflows/tests.yml', 'README.md', 'AUTOMATION-STATUS.md']) {
      expect(file(p), p).toBeDefined();
    }
    expect(project.folder).toBe('ELIG-automation');
    const pkg = JSON.parse(file('package.json').content);
    for (const s of ['test', 'test:file', 'test:api', 'test:ui', 'test:bdd', 'report:push']) expect(pkg.scripts[s]).toBeTruthy();
    for (const d of ['@playwright/test', '@cucumber/cucumber', 'typescript', 'tsx']) expect(pkg.devDependencies[d]).toBeTruthy();
  });

  it('every .ts and .mjs file parses', () => {
    const code = project.files.filter((f) => /\.(ts|mjs)$/.test(f.path));
    expect(code.length).toBeGreaterThan(20);
    for (const f of code) {
      expect(() => stripTypeScriptTypes(f.content, { mode: 'strip' }), f.path).not.toThrow();
    }
  });

  it('is deterministic', () => {
    const again = generateProject(ctx, ctxProjectId);
    expect(again.files.map((f) => f.path + f.content)).toEqual(project.files.map((f) => f.path + f.content));
  });

  it('titles carry TC ids and requirement tags', () => {
    const specs = project.files.filter((f) => f.path.startsWith('tests/') && f.path.endsWith('.spec.ts'));
    expect(specs).toHaveLength(21); // 14 file/data + 4 api + 3 ui; 3 manual have no script
    for (const s of specs) {
      const id = s.path.match(/TC-\d{4}/)![0];
      expect(s.content).toMatch(new RegExp(`test(?:\\.fixme)?\\("${id} [^"]+"`));
    }
    expect(file('tests/file/TC-0004.spec.ts').content).toContain('"TC-0004 Detail record without Last Name is rejected @REQ-004"');
  });

  it('marks completeness per layer and rule', () => {
    const status = new Map(project.tests.map((t) => [t.testId, t]));
    for (const id of ['TC-0001', 'TC-0002', 'TC-0003', 'TC-0004', 'TC-0005', 'TC-0006', 'TC-0007', 'TC-0008', 'TC-0009', 'TC-0010', 'TC-0011', 'TC-0012', 'TC-0013']) {
      expect(status.get(id)!.completeness, id).toBe('complete');
    }
    expect(status.get('TC-0014')!.completeness).toBe('needs-sample-file');
    expect(file('tests/file/TC-0014.spec.ts').content).toContain('test.skip(true, "Needs a sample file: This case depends on a real or supplied file.');
    expect(status.get('TC-0015')!.completeness).toBe('needs-endpoint');
    expect(status.get('TC-0019')!.completeness).toBe('needs-selector');
    expect(status.get('TC-0022')!.completeness).toBe('manual');
    expect(status.get('TC-0004')!.mutation).toEqual({ kind: 'missing-required', field: 'Last Name' });
    expect(status.get('TC-0007')!.mutation).toEqual({ kind: 'bad-date', field: 'Date of Birth', value: '20230230' });
    expect(status.get('TC-0009')!.mutation).toEqual({ kind: 'not-allowed', field: 'Coverage Code' });
    expect(status.get('TC-0013')!.mutation).toEqual({ kind: 'volume', count: 50000, seconds: 60 });
    expect(automatedTestIds(ctx, ctxProjectId).size).toBe(13);
  });

  it('writes API tests with the endpoint, status and BASE_URL skip', () => {
    const api = file('tests/api/TC-0015.spec.ts').content;
    expect(api).toContain("test.skip(!process.env.BASE_URL, 'Set BASE_URL to the system under test')");
    expect(api).toContain('const ENDPOINT = `/api/v1/acknowledgements`');
    expect(api).toContain('const EXPECTED_STATUS = 201');
    expect(file('tests/api/TC-0017.spec.ts').content).toContain('PARAM_FILEID');
    expect(file('tests/api/TC-0018.spec.ts').content).toContain('test.fixme(');
  });

  it('writes UI page objects with TODO selectors and fixme tests', () => {
    const page = file('tests/ui/pages/TC-0019.page.ts');
    expect(page.completeness).toBe('needs-selector');
    expect(page.content).toContain("export const STEP_1_SELECTOR = 'TODO: selector'");
    expect(file('tests/ui/TC-0019.spec.ts').content).toContain('test.fixme(');
  });

  it('writes features per capability with tags and runnable file steps', () => {
    const features = project.files.filter((f) => f.path.endsWith('.feature'));
    expect(features.map((f) => f.path)).toEqual([
      'features/1-receive-eligibility-file.feature', 'features/2-validate-eligibility-records.feature',
      'features/3-eligibility-load.feature', 'features/tests-not-linked-to-a-capability.feature',
    ]);
    const validate = file('features/2-validate-eligibility-records.feature').content;
    expect(validate).toContain('@TC-0004 @REQ-004 @negative @file');
    expect(validate).toContain('When the "Last Name" field of detail record 1 is blank');
    expect(validate).toContain('Then detail record 1 is rejected with reason "E-REQUIRED"');
    expect(validate).toMatch(/@TC-0019 @REQ-004 @positive @ui @pending/);
    // Story acceptance criteria drive the pending scenario's Given/When/Then.
    expect(validate).toContain('Given a received file');
    const manual = file('features/3-eligibility-load.feature').content;
    expect(manual).toMatch(/@TC-0022 @REQ-009 @positive @manual @uat @manual/);
  });

  it('README and status document counts and links', () => {
    const readme = file('README.md').content;
    expect(readme).toContain('| complete: runs now against `src/sut.ts` | 13 |');
    expect(readme).toContain('[TC-0014](tests/file/TC-0014.spec.ts)');
    expect(readme).toContain('PowerShell');
    const status = file('AUTOMATION-STATUS.md').content;
    expect(status.split('\n').filter((l) => l.startsWith('| TC-'))).toHaveLength(24);
    expect(existsSync(join(dir, 'tests', 'file', 'TC-0001.spec.ts'))).toBe(true);
    const layout = JSON.parse(readFileSync(join(dir, 'spec', 'layout.json'), 'utf8'));
    expect(layout.recordLength).toBe(72);
    expect(layout.keyField).toEqual({ record: 'detail', field: 'Member ID' });
    expect(layout.countField).toEqual({ record: 'trailer', field: 'Record Count' });
    expect(layout.fileNameRegex).toBe('^ELIG_\\d{8}\\.txt$');
  });
});

describe('generated reference validator and generators', () => {
  it('a valid generated file passes with every record accepted', () => {
    const f = G.validFile(25, 7);
    expect(f.name).toBe('ELIG_20260115.txt');
    const lines = f.content.split('\n').slice(0, -1);
    expect(lines).toHaveLength(27);
    expect(lines.every((l: string) => l.length === 72)).toBe(true);
    expect(lines[1]).toMatch(/^DT00000001Sample|^DT00000001/);
    const r = V.validateFile(f);
    expect(r.fileReasons).toEqual([]);
    expect(r.rejected).toEqual([]);
    expect(r.accepted).toHaveLength(25);
  });

  it('is repeatable for a seed and uses obviously fake names', () => {
    expect(G.validFile(5, 3).content).toBe(G.validFile(5, 3).content);
    expect(G.validFile(5, 3).content).not.toBe(G.validFile(5, 4).content);
    const m = G.validModel(8, { seed: 2 });
    for (const d of m.details) {
      expect(['Sample', 'Example', 'Testcase', 'Placeholder', 'Dummy', 'Fixture', 'Mockford', 'Fakeworth']).toContain(d['Last Name']);
      expect(d['Member ID']).toMatch(/^T\d{8}$/);
    }
  });

  const codes = (r: { rejected: { reasons: { code: string }[] }[] }) => r.rejected.flatMap((x) => x.reasons.map((y) => y.code));
  it('each mutator produces the matching rejection', () => {
    const base = G.validModel(5, { seed: 1 });
    const run = (m: unknown) => V.validateFile(G.render(m));
    expect(codes(run(G.mutate.missingRequired(base, 'Last Name', 0)))).toEqual(['E-REQUIRED']);
    expect(codes(run(G.mutate.badDate(base, 'Date of Birth', 0)))).toEqual(['E-DATE']);
    expect(codes(run(G.mutate.notAllowed(base, 'Coverage Code', 0)))).toEqual(['E-ALLOWED']);
    expect(codes(run(G.mutate.overLength(base, 0)))).toEqual(['E-RECLEN']);
    expect(codes(run(G.mutate.duplicateKey(base, 1, 0)))).toEqual(['E-DUPLICATE']);
    const count = run(G.mutate.trailerCount(base, 1));
    expect(count.fileAccepted).toBe(false);
    expect(count.fileReasons.map((x: { code: string }) => x.code)).toEqual(['E-COUNT']);
    expect(count.accepted).toEqual([]);
    expect(run(G.mutate.empty(base)).fileReasons.map((x: { code: string }) => x.code)).toEqual(['E-EMPTY']);
    expect(run(G.mutate.badFileName(base)).fileReasons.map((x: { code: string }) => x.code)).toEqual(['E-FILENAME']);
    const max = run(G.mutate.maxLength(base, 'Last Name', 0));
    expect(max.rejected).toEqual([]);
    expect(max.accepted[0].values['Last Name']).toHaveLength(20);
  });

  it('checks calendar dates, types and header/trailer presence', () => {
    expect(V.isValidDate('20240229')).toBe(true);
    expect(V.isValidDate('20230229')).toBe(false);
    expect(V.isValidDate('01/15/2026', 'MM/DD/YYYY')).toBe(true);
    expect(V.isValidDate('2026-13-01', 'YYYY-MM-DD')).toBe(false);
    const f = G.validFile(3, 1);
    const noTrailer = { name: f.name, content: f.content.trim().split('\n').slice(0, -1).join('\n') };
    expect(V.validateFile(noTrailer).fileReasons.map((x: { code: string }) => x.code)).toContain('E-TRAILER');
    const lines = f.content.split('\n').slice(0, -1);
    lines[1] = 'X' + lines[1].slice(1);
    expect(codes(V.validateFile({ name: f.name, content: lines.join('\n') }))).toContain('E-RECTYPE');
  });

  it('turns file name patterns into regular expressions', () => {
    expect(new RegExp(patternToRegex('ELIG_CCYYMMDD.txt')).test('ELIG_20260115.txt')).toBe(true);
    expect(new RegExp(patternToRegex('ELIG_CCYYMMDD.txt')).test('ELIG_2026011.txt')).toBe(false);
    expect(new RegExp(patternToRegex('ACK_*_HHMMSS.csv')).test('ACK_any_060000.csv')).toBe(true);
  });

  it('keeps codes from valid values and drops lists that describe values', () => {
    expect(literalValues(['F = full file', 'C = change-only file'], 1)).toEqual(['F', 'C']);
    expect(literalValues(['HDR'], 3)).toEqual(['HDR']);
    expect(literalValues(['A (addition)', 'C (change)', 'T (termination)'], 1)).toEqual(['A', 'C', 'T']);
    expect(literalValues(['Configured group numbers'], 10)).toBeUndefined();
    expect(literalValues(['000000 to 235959'], 6)).toBeUndefined();
    expect(literalValues(['Must equal the header group number'], 10)).toBeUndefined();
    expect(literalValues(['LONGCODE'], 3)).toBeUndefined();
    expect(literalValues([], 3)).toBeUndefined();
    expect(literalValues(['Spaces'], 219)).toBeUndefined();
  });

  it('reads the date pattern out of a described date format', () => {
    expect(dateFormat('CCYYMMDD or spaces')).toBe('CCYYMMDD');
    expect(dateFormat('MM/DD/CCYY (blank if unknown)')).toBe('MM/DD/CCYY');
    expect(dateFormat('CCYYMMDD')).toBe('CCYYMMDD');
  });
});

describe('refusal cases and the reference validator marker', () => {
  it('a negative API case with no stated status asserts a 4xx refusal, never a 2xx', () => {
    const repo = new FakeRepo();
    const p = seedEligibilityGraph(repo);
    repo.createNode(p.id, { id: 'TC-0090', kind: 'test', title: 'Unauthorised access attempts are refused', stage: 'tests', status: 'approved', data: { type: 'negative', layer: 'api', preconditions: [], steps: [{ action: 'GET /api/v1/loads/ABC without a token', expected: 'The request is refused' }], testData: 'No token', expected: 'Access is refused', priority: 'high', automation: 'needs-endpoint' } }, 'tester');
    const gen = generateProject(fakeCtx(repo, dir), p.id);
    const spec = gen.files.find((f) => f.path === 'tests/api/TC-0090.spec.ts')!.content;
    expect(spec).not.toContain("toBe(true)");
    expect(spec).toContain("expect(response.ok(), 'the request is refused').toBe(false);");
    expect(spec).toContain("expect(response.status(), 'a 4xx refusal').toBeLessThan(500);");
    expect(spec).toContain('  test("TC-0090 Unauthorised access attempts are refused", async'); // runnable once BASE_URL is set
  });
  it('a positive API case worded as a refusal gets no default assertion and stays test.fixme', () => {
    const repo = new FakeRepo();
    const p = seedEligibilityGraph(repo);
    repo.createNode(p.id, { id: 'TC-0091', kind: 'test', title: 'Rejected files are listed for the operator', stage: 'tests', status: 'approved', data: { type: 'positive', layer: 'api', preconditions: [], steps: [{ action: 'GET /api/v1/rejects', expected: 'The rejected files are listed' }], testData: '', expected: 'Rejected files listed', priority: 'medium', automation: 'needs-endpoint' } }, 'tester');
    const spec = generateProject(fakeCtx(repo, dir), p.id).files.find((f) => f.path === 'tests/api/TC-0091.spec.ts')!.content;
    expect(spec).toContain('test.fixme("TC-0091');
    expect(spec).not.toContain("'a 2xx response'");
    expect(spec).not.toContain("'the request is refused'");
  });
  it('src/sut.ts says it runs the reference validator, and the push script marks those runs', async () => {
    const sut = await import(pathToFileURL(join(dir, 'src', 'sut.ts')).href);
    expect(sut.SUT_MODE).toBe('reference');
    const script = file('scripts/push-results.mjs').content;
    expect(script).toContain('&origin=${sutMode}');
    const re = new RegExp(/\/(DEFAULT_SUT_MODE[^/]*)\//.exec(script)![1]);
    expect(re.exec(file('src/sut.ts').content)![1]).toBe('reference');
    expect(file('README.md').content).toContain('A pass against the reference validator says nothing about the real system.');
    expect(file('.github/workflows/tests.yml').content).toContain('FORGE_SUT_MODE: ${{ vars.FORGE_SUT_MODE }}');
  });
});
