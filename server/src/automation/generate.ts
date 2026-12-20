// Generates the downloadable test automation project from the project graph. Deterministic string
// templates, no model: the same graph always gives the same files.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Ctx } from '../context.ts';
import type { GraphNode, TestData, RequirementData, CapabilityData, BacklogData } from '../../../shared/types.ts';
import { type Layout } from './layout.ts';
import { planProject } from './plan-all.ts';
import { expectsAccept, claimText, rejectScope, limitsOf, DEFAULT_RECORDS, type Completeness, type Mutation, type TestPlan } from './classify.ts';

export type { Completeness, TestPlan };
export interface GeneratedFile { path: string; content: string; completeness: Completeness; note: string; testIds?: string[] }
export interface GeneratedProject { projectKey: string; folder: string; files: GeneratedFile[]; tests: (TestPlan & { file?: string; requirements: string[]; capability?: string })[]; layout: Layout }

const TEMPLATE_DIR = new URL('./template/', import.meta.url);
function template(rel: string): string { return readFileSync(new URL(rel + '.txt', TEMPLATE_DIR), 'utf8'); }

const q = (s: string) => JSON.stringify(s);
const oneLine = (s: string) => String(s ?? '').replace(/\s+/g, ' ').trim();
const comment = (s: string) => oneLine(s).replace(/\*\//g, '* /');
const slug = (s: string) => oneLine(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unassigned';
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en', { numeric: true });

interface GraphView {
  tests: GraphNode<TestData>[];
  reqsOf: Map<string, string[]>;
  capOf: Map<string, GraphNode<CapabilityData> | undefined>;
  storyOf: Map<string, GraphNode<BacklogData> | undefined>;
}

function view(ctx: Ctx, projectId: string): GraphView {
  const repo = ctx.repo;
  const active = (n: GraphNode) => n.status !== 'retired';
  const tests = repo.nodes<TestData>(projectId, { kind: 'test' }).filter(active).sort(byId);
  const reqs = new Map(repo.nodes<RequirementData>(projectId, { kind: 'requirement' }).filter(active).map((r) => [r.id, r]));
  const caps = repo.nodes<CapabilityData>(projectId, { kind: 'capability' }).filter(active);
  const stories = new Map(repo.nodes<BacklogData>(projectId, { kind: 'backlog' }).filter(active).map((s) => [s.id, s]));
  const capFor = (ref?: string) => {
    if (!ref) return undefined;
    return caps.filter((c) => ref === c.data.number || ref.startsWith(c.data.number + '.'))
      .sort((a, b) => b.data.number.length - a.data.number.length)[0];
  };
  const reqsOf = new Map<string, string[]>();
  const capOf = new Map<string, GraphNode<CapabilityData> | undefined>();
  const storyOf = new Map<string, GraphNode<BacklogData> | undefined>();
  for (const t of tests) {
    const ids = repo.edges(projectId, { from: t.id, type: 'verifies' }).map((e) => e.to).filter((id) => reqs.has(id)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    reqsOf.set(t.id, ids);
    capOf.set(t.id, ids.map((id) => capFor(reqs.get(id)!.data.capabilityRef)).find(Boolean));
    const storyIds = repo.edges(projectId, { from: t.id, type: 'tests' }).map((e) => e.to).filter((id) => stories.has(id)).sort();
    storyOf.set(t.id, storyIds.length ? stories.get(storyIds[0]) : undefined);
  }
  return { tests, reqsOf, capOf, storyOf };
}

function titleOf(t: GraphNode<TestData>, reqIds: string[]): string {
  return [t.id, oneLine(t.title), ...reqIds.map((r) => `@${r}`)].join(' ');
}

function stepsComment(t: GraphNode<TestData>): string {
  const lines = (t.data.steps ?? []).map((s, i) => `//   ${i + 1}. ${comment(s.action)}${s.expected ? ` -> ${comment(s.expected)}` : ''}`);
  return lines.length ? `// Steps from the test case:\n${lines.join('\n')}\n` : '';
}

function lineOf(layout: Layout, detailIndex: number): number {
  return detailIndex + 1 + (layout.records.some((r) => r.role === 'header') ? 1 : 0);
}

function reasonFor(m: Mutation, layout: Layout): { level: 'file' | 'record'; code: string } | undefined {
  switch (m.kind) {
    case 'empty': return { level: 'file', code: 'E-EMPTY' };
    case 'bad-file-name': return { level: 'file', code: 'E-FILENAME' };
    case 'trailer-count': return { level: 'file', code: 'E-COUNT' };
    case 'duplicate-key': return { level: 'record', code: 'E-DUPLICATE' };
    case 'over-length': return { level: 'record', code: layout.kind === 'fixed-width' ? 'E-RECLEN' : 'E-LENGTH' };
    case 'bad-date': return { level: 'record', code: 'E-DATE' };
    case 'not-allowed': return { level: 'record', code: 'E-ALLOWED' };
    case 'missing-required': return { level: 'record', code: 'E-REQUIRED' };
    case 'structure': return { level: 'file', code: m.change.endsWith('header') ? 'E-HEADER' : 'E-TRAILER' };
    case 'no-details': return { level: 'file', code: 'E-NODETAIL' };
    case 'record-limit': return { level: 'file', code: 'E-LIMIT' };
    case 'file-size': return { level: 'file', code: 'E-SIZE' };
    case 'failure-rate': return { level: 'file', code: 'E-THRESHOLD' };
    default: return undefined;
  }
}

/** The mutated record (0-based detail index) for record-level mutations. */
function targetIndex(m: Mutation): number {
  if (m.kind === 'duplicate-key') return 1;
  return (m.kind === 'bad-date' || m.kind === 'missing-required') && m.index !== undefined ? m.index : 0;
}

function mutationCall(m: Mutation): string {
  switch (m.kind) {
    case 'max-length': return `mutate.maxLength(base, ${q(m.field)}, 0)`;
    case 'empty': return 'mutate.empty(base)';
    case 'bad-file-name': return 'mutate.badFileName(base)';
    case 'duplicate-key': return 'mutate.duplicateKey(base, 1, 0)';
    case 'trailer-count': return `mutate.trailerCount(base, ${m.delta ?? 1})`;
    case 'each-allowed': return `mutate.eachAllowed(base, ${q(m.field)})`;
    case 'over-length': return 'mutate.overLength(base, 0)';
    case 'bad-date': return m.value ? `mutate.setValue(base, ${q(m.field)}, ${q(m.value)}, ${m.index ?? 0})` : `mutate.badDate(base, ${q(m.field)}, ${m.index ?? 0})`;
    case 'not-allowed': return `mutate.notAllowed(base, ${q(m.field)}, 0)`;
    case 'missing-required': return `mutate.missingRequired(base, ${q(m.field)}, ${m.index ?? 0})`;
    case 'structure': return `mutate.structure(base, ${q(m.change)})`;
    case 'no-details': return 'mutate.noDetails(base)';
    case 'failure-rate': return `mutate.setMany(base, ${q(m.field)}, ${q(m.value)}, ${m.failing})`;
    default: return 'base';
  }
}

const NEGATIVE_RECORDS = DEFAULT_RECORDS;
/** Above this many records a generated test gets a longer timeout. */
const LARGE_FILE = 20_000;
const largeTimeout = (n: number) => 60_000 + Math.ceil(n / 1000) * 1000;

/** Tests of a requirement limit (record limit, file size, failure threshold): the limit is set on the reference validator. */
function limitSpec(head: string, title: string, seed: number, m: Extract<Mutation, { kind: 'record-limit' | 'file-size' | 'failure-rate' }>): string {
  const accept = expectsAccept(m);
  const imports = `import { test, expect } from '@playwright/test';
import { validModel, render${m.kind === 'failure-rate' ? ', mutate' : ''} } from '../../src/generators.ts';
import { sut } from '../../src/sut.ts';
`;
  const reject = (code: string) => `  expect(result.fileAccepted).toBe(false);\n  expect(result.fileReasons.map((r) => r.code)).toContain(${q(code)});\n  expect(result.accepted).toHaveLength(0);\n`;
  if (m.kind === 'record-limit') {
    const slow = m.count > LARGE_FILE ? `  test.setTimeout(${largeTimeout(m.count)});\n` : '';
    return `${imports}
${head}// The requirement limit is ${m.max.toLocaleString('en-US')} detail records; the reference validator is given that limit.
const LIMITS = ${JSON.stringify(limitsOf(m))};

test(${title}, async () => {
${slow}  const result = await sut(render(validModel(${m.count}, { seed: ${seed} })), LIMITS);
  expect(result.detailCount).toBe(${m.count});
${accept ? `  expect(result.fileReasons).toEqual([]);\n  expect(result.fileAccepted).toBe(true);\n  expect(result.accepted).toHaveLength(${m.count});\n` : reject('E-LIMIT')}});
`;
  }
  if (m.kind === 'file-size') {
    const where = m.offset < 0 ? 'one byte under' : m.offset > 0 ? 'one byte over' : 'exactly at';
    return `${imports}
${head}// Declared stand-in: the case states a limit of ${m.stated}, too large to build here. The test builds a small file and
// sets the reference validator's size limit so the file is ${where} it, which tests the boundary logic. Against the real
// intake, supply a file of the stated size instead.
test(${title}, async () => {
  const file = render(validModel(${NEGATIVE_RECORDS}, { seed: ${seed} }));
  const size = Buffer.byteLength(file.content, 'utf8');
  const result = await sut(file, { maxFileBytes: size${m.offset < 0 ? ' + 1' : m.offset > 0 ? ' - 1' : ''} });
${accept ? `  expect(result.fileReasons).toEqual([]);\n  expect(result.fileAccepted).toBe(true);\n` : reject('E-SIZE')}});
`;
  }
  return `${imports}
${head}// The requirement rejects the whole file when ${m.atLimitRejects ? `${m.maxPct}% or more` : `more than ${m.maxPct}%`} of detail records fail; the reference
// validator is given that threshold. ${m.failing} of ${m.count} records have ${comment(m.field)} ${m.value ? `set to ${comment(m.value)}` : 'blank'}.
const LIMITS = ${JSON.stringify(limitsOf(m))};

test(${title}, async () => {
  const base = validModel(${m.count}, { seed: ${seed} });
  const result = await sut(render(${mutationCall(m)}), LIMITS);
  expect(result.rejected).toHaveLength(${m.failing});
${accept ? `  expect(result.fileReasons).toEqual([]);\n  expect(result.fileAccepted).toBe(true);\n  expect(result.accepted).toHaveLength(${m.count - m.failing});\n` : reject('E-THRESHOLD')}});
`;
}

/**
 * A complete test whose reject reason is still to be confirmed asserts the outcome only: the reason-code checks are
 * taken out and the test carries the annotation, visible in the report.
 */
function withoutReason(spec: string, annotation: string): string {
  const out = spec
    .replace(/^  expect\(result\.fileReasons\.map\(\(r\) => r\.code\)\)\.toContain\("[^"]+"\);\n/gm, '')
    .replace(/^  expect\(record!\.reasons\.map\(\(r\) => r\.code\)\)\.toContain\("[^"]+"\);\n/gm, '')
    .replace(/(\ntest\([^\n]*async \(\) => \{\n)/, `\n// ${comment(annotation)}.$1  test.info().annotations.push({ type: 'note', description: ${q(annotation)} });\n`);
  if (/toContain\("E-/.test(out)) throw new Error('A reason code is still asserted in a test whose reason is to be confirmed.');
  return out;
}

function fileSpec(t: GraphNode<TestData>, plan: TestPlan, reqIds: string[], layout: Layout): string {
  const spec = fileSpecBody(t, plan, reqIds, layout);
  return plan.completeness === 'complete' && plan.reasonOpen && plan.annotation ? withoutReason(spec, plan.annotation) : spec;
}

function fileSpecBody(t: GraphNode<TestData>, plan: TestPlan, reqIds: string[], layout: Layout): string {
  const head = `// Generated by Document Forge from ${t.id}. Regenerating the project overwrites this file.\n` +
    `// ${comment(t.title)}\n// Verifies: ${reqIds.join(', ') || 'no requirement linked'}.${plan.rule ? ` Rule matched: ${plan.rule}.` : ''}\n` + stepsComment(t);
  const title = q(titleOf(t, reqIds));
  const seed = Number(t.id.replace(/\D/g, '')) || 1;
  if (plan.completeness !== 'complete' || !plan.mutation) {
    const label = plan.completeness === 'needs-confirmed-value' ? `Needs a confirmed value${plan.conflict ? ` (${plan.conflict})` : ''}` : 'Needs a sample file';
    const scope = rejectScope(claimText(t));
    const check = plan.outcome === 'accept'
      ? `  expect(result.fileAccepted).toBe(true);\n  expect(result.rejected).toEqual([]);`
      : plan.outcome === 'reject'
        ? scope === 'record'
          ? `  expect(result.rejected.length, 'a record is rejected').toBeGreaterThan(0);`
          : `  expect(result.fileAccepted).toBe(false);`
        : `  // The case does not say whether the file is accepted or rejected. Write the expected outcome here.\n  throw new Error('The expected outcome of ${t.id} is not stated yet.');`;
    return `import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { sut } from '../../src/sut.ts';

${head}// ${label}: ${comment(plan.missing)}
// ${plan.completeness === 'needs-confirmed-value' ? 'Once the value is confirmed, put a file that shows it' : 'Put the file'} at fixtures/${t.id}.txt, check the expectation below, then delete the test.skip line.
test(${title}, async () => {
  test.skip(true, ${q(`${label}: ${oneLine(plan.missing)}`)});
  const content = readFileSync(new URL('../../fixtures/${t.id}.txt', import.meta.url), 'utf8');
  const result = await sut({ name: ${q(t.id + '.txt')}, content });
${check}
});
`;
  }
  const m = plan.mutation;
  if (m.kind === 'record-limit' || m.kind === 'file-size' || m.kind === 'failure-rate') return limitSpec(head, title, seed, m);
  const imports = `import { test, expect } from '@playwright/test';
import { validModel, render${m.kind === 'valid' || m.kind === 'volume' ? '' : ', mutate'} } from '../../src/generators.ts';
import { sut } from '../../src/sut.ts';
`;
  if (m.kind === 'valid' || m.kind === 'volume') {
    const n = m.count;
    const timing = m.kind === 'volume'
      ? `  test.setTimeout(${Math.ceil(m.seconds * 1000 + 60000)});\n  const started = Date.now();\n`
      : n > LARGE_FILE ? `  // ${n.toLocaleString('en-US')} records, as the case states: building and checking them takes a while.\n  test.setTimeout(${largeTimeout(n)});\n` : '';
    const timingCheck = m.kind === 'volume' ? `  expect(Date.now() - started, 'processing time in ms').toBeLessThan(${Math.round(m.seconds * 1000)});\n` : '';
    return `${imports}
${head}test(${title}, async () => {
${timing}  const file = render(validModel(${n}, { seed: ${seed} }));
  const result = await sut(file);
${timingCheck}  expect(result.detailCount).toBe(${n});
  expect(result.fileReasons).toEqual([]);
  expect(result.rejected).toEqual([]);
  expect(result.fileAccepted).toBe(true);
  expect(result.accepted).toHaveLength(${n});
});
`;
  }
  if (m.kind === 'each-allowed') {
    const values = layout.records.find((r) => r.role === 'detail')?.fields.find((f) => f.name === m.field)?.allowedValues ?? [];
    return `${imports}
${head}test(${title}, async () => {
  const base = validModel(${m.count}, { seed: ${seed} });
  const result = await sut(render(${mutationCall(m)}));
  expect(result.fileReasons).toEqual([]);
  expect(result.rejected).toEqual([]);
  expect(result.accepted).toHaveLength(${m.count});
  // Every allowed value of ${comment(m.field)} is in the file and accepted.
  const seen = new Set(result.accepted.map((r) => r.values[${q(m.field)}]));
  for (const value of ${JSON.stringify(values)}) expect(seen, value).toContain(value);
});
`;
  }
  const n = plan.records ?? NEGATIVE_RECORDS;
  const slow = n > LARGE_FILE ? `  test.setTimeout(${largeTimeout(n)});\n` : '';
  const base = `${slow}  const base = validModel(${n}, { seed: ${seed} });
  const file = render(${mutationCall(m)});
  // Guard against a vacuous pass: the mutation must really change the file.
  expect(file).not.toEqual(render(base));
  const result = await sut(file${limitsOf(m) ? `, ${JSON.stringify(limitsOf(m))}` : ''});
`;
  if (expectsAccept(m)) {
    return `${imports}
${head}test(${title}, async () => {
${base}  expect(result.fileReasons).toEqual([]);
  expect(result.rejected).toEqual([]);
  expect(result.accepted).toHaveLength(${n});
});
`;
  }
  const reason = reasonFor(m, layout)!;
  if (reason.level === 'file') {
    return `${imports}
${head}test(${title}, async () => {
${base}  expect(result.fileAccepted).toBe(false);
  expect(result.fileReasons.map((r) => r.code)).toContain(${q(reason.code)});
  expect(result.accepted).toHaveLength(0);
});
`;
  }
  const line = lineOf(layout, targetIndex(m));
  return `${imports}
${head}test(${title}, async () => {
${base}  expect(result.fileAccepted).toBe(true);
  const record = result.rejected.find((r) => r.line === ${line});
  expect(record, 'the mutated record (line ${line}) is rejected').toBeDefined();
  expect(record!.reasons.map((r) => r.code)).toContain(${q(reason.code)});
  expect(result.accepted).toHaveLength(${n - 1});
});
`;
}

/** Refusal wording in a case's title or expected outcome. */
const REFUSAL = /\b(?:refus\w*|reject\w*|unauthori[sz]ed|forbidden|denied|not (?:allowed|permitted)|blocked|disallowed)\b/i;
const refusalWords = (t: GraphNode<TestData>) => REFUSAL.test(`${t.title} ${t.data.expected ?? ''}`);
/** A case whose point is that the request is turned away: a negative case, or a non-positive one worded as a refusal. */
export function expectsRefusal(t: GraphNode<TestData>): boolean {
  return t.data.type !== 'positive' && (t.data.type === 'negative' || refusalWords(t));
}

function apiSpec(t: GraphNode<TestData>, plan: TestPlan, reqIds: string[]): string {
  const api = plan.api!;
  const title = q(titleOf(t, reqIds));
  const head = `// Generated by Document Forge from ${t.id}. Regenerating the project overwrites this file.\n// ${comment(t.title)}\n// Verifies: ${reqIds.join(', ') || 'no requirement linked'}.\n` + stepsComment(t) + `// Still needed: ${comment(plan.missing)}\n`;
  const refusal = !api.status && expectsRefusal(t);
  // Without a stated status only two cases have a safe default: a plain positive case expects a 2xx and
  // a refusal case expects a 4xx. Anything else (including a positive case worded as a refusal) stays
  // test.fixme until a person writes the status.
  const plainPositive = !api.status && t.data.type === 'positive' && !refusalWords(t);
  const runnable = !!api.path && (!!api.status || plainPositive || refusal);
  const pathExpr = api.path
    ? '`' + api.path.replace(/`/g, '').replace(/\{(\w+)\}|:(\w+)/g, (_m, a, b) => `\${process.env.PARAM_${String(a ?? b).toUpperCase()} ?? ''}`) + '`'
    : q('');
  const paramSkip = api.params.length
    ? `  test.skip(${api.params.map((p) => `!process.env.PARAM_${p.toUpperCase()}`).join(' || ')}, ${q(`Set ${api.params.map((p) => `PARAM_${p.toUpperCase()}`).join(', ')} for the path parameters`)});\n`
    : '';
  const hasBody = !!api.method && /POST|PUT|PATCH/.test(api.method);
  const assertion = api.status
    ? `  expect(response.status()).toBe(EXPECTED_STATUS);`
    : refusal
      ? `  // A refusal case: the request must be turned away with a 4xx (401, 403 ...), never answered with a 2xx.
    // The test case states no exact status; set it here once it is agreed.
    expect(response.ok(), 'the request is refused').toBe(false);
    expect(response.status(), 'a 4xx refusal').toBeGreaterThanOrEqual(400);
    expect(response.status(), 'a 4xx refusal').toBeLessThan(500);`
      : plainPositive
        ? `  expect(response.ok(), 'a 2xx response').toBe(true);`
        : `  // The test case does not state the expected HTTP status, so there is no safe default to assert.
    // Write the status here, then change test.fixme to test.
    expect(response.status(), 'the expected status is not stated yet').toBe(Number(process.env.EXPECTED_STATUS_${pascal(t.id).toUpperCase()} ?? NaN));`;
  return `import { test, expect } from '@playwright/test';

${head}
const METHOD = ${q(api.method ?? 'GET')};
const ENDPOINT = ${pathExpr};
${api.status ? `const EXPECTED_STATUS = ${api.status};\n` : ''}${hasBody ? `// Fill in the request body the endpoint expects.\nconst REQUEST_BODY: Record<string, unknown> = {};\n` : ''}
test.describe(${q(t.id)}, () => {
  test.skip(!process.env.BASE_URL, 'Set BASE_URL to the system under test');
  ${runnable ? 'test' : 'test.fixme'}(${title}, async ({ request }) => {
${paramSkip}    const response = await request.fetch(new URL(ENDPOINT, process.env.BASE_URL).toString(), { method: METHOD${hasBody ? ', data: REQUEST_BODY' : ''} });
  ${assertion}
  });
});
`;
}

function pascal(id: string): string { return id.replace(/[^A-Za-z0-9]/g, ''); }

function uiPage(t: GraphNode<TestData>): string {
  const cls = `${pascal(t.id)}Page`;
  const steps = t.data.steps?.length ? t.data.steps : [{ action: t.title, expected: t.data.expected }];
  const consts = steps.map((s, i) => `/** ${comment(s.action)} */\nexport const STEP_${i + 1}_SELECTOR = 'TODO: selector';\n/** ${comment(s.expected || t.data.expected)} */\nexport const EXPECTED_${i + 1}_SELECTOR = 'TODO: selector';`).join('\n');
  const methods = steps.map((s, i) => `  /** ${comment(s.action)} */\n  async step${i + 1}(): Promise<void> {\n    await this.page.locator(STEP_${i + 1}_SELECTOR).click();\n  }\n\n  /** ${comment(s.expected || t.data.expected)} */\n  expected${i + 1}(): Locator {\n    return this.page.locator(EXPECTED_${i + 1}_SELECTOR);\n  }`).join('\n\n');
  return `// Page object for ${t.id}, generated by Document Forge. Replace every TODO selector with a real one
// (prefer getByRole or data-testid), set PAGE_PATH, then remove test.fixme from the test.
import type { Page, Locator } from '@playwright/test';

export const PAGE_PATH = 'TODO: path';
${consts}

export class ${cls} {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  async open(): Promise<void> {
    await this.page.goto(PAGE_PATH);
  }

${methods}
}
`;
}

function uiSpec(t: GraphNode<TestData>, reqIds: string[]): string {
  const cls = `${pascal(t.id)}Page`;
  const steps = t.data.steps?.length ? t.data.steps : [{ action: t.title, expected: t.data.expected }];
  const body = steps.map((s, i) => `  await screen.step${i + 1}(); // ${comment(s.action)}\n  await expect(screen.expected${i + 1}()).toBeVisible(); // ${comment(s.expected || t.data.expected)}`).join('\n');
  return `import { test, expect } from '@playwright/test';
import { ${cls} } from './pages/${t.id}.page.ts';

// Generated by Document Forge from ${t.id}. Regenerating the project overwrites this file.
// ${comment(t.title)}
// Verifies: ${reqIds.join(', ') || 'no requirement linked'}.
// Needs selectors: fill in tests/ui/pages/${t.id}.page.ts, set BASE_URL, then change test.fixme to test.
test.fixme(${q(titleOf(t, reqIds))}, async ({ page }) => {
  const screen = new ${cls}(page);
  await screen.open();
${body}
});
`;
}

// ---------- BDD ----------
function gherkinSteps(m: Mutation, layout: Layout, records = NEGATIVE_RECORDS, reasonOpen = false): string[] {
  const n = m.kind === 'valid' || m.kind === 'volume' || m.kind === 'each-allowed' || m.kind === 'record-limit' || m.kind === 'failure-rate' ? m.count : records;
  const out = [`Given a valid file with ${n} detail records`];
  const limits = limitsOf(m);
  if (limits) out.push(`And the validator limits are '${JSON.stringify(limits)}'`);
  if (m.kind === 'file-size') out.push(`And the file size limit is the file's own size plus ${-m.offset} bytes`);
  const givens = out.length;
  const when = (s: string) => out.push(out.length === givens ? `When ${s}` : `And ${s}`);
  switch (m.kind) {
    case 'max-length': when(`the "${m.field}" field of detail record 1 is filled to its maximum length`); break;
    case 'empty': when('the file is empty'); break;
    case 'bad-file-name': when('the file name does not match the agreed pattern'); break;
    case 'trailer-count': when(`the trailer record count is off by ${m.delta ?? 1}`); break;
    case 'each-allowed': when(`the "${m.field}" field takes every allowed value in turn`); break;
    case 'duplicate-key': when('detail record 2 repeats the key of detail record 1'); break;
    case 'over-length': when('detail record 1 is one character too long'); break;
    case 'bad-date': when(m.value ? `the "${m.field}" field of detail record ${targetIndex(m) + 1} is set to "${m.value}"` : `the "${m.field}" field of detail record ${targetIndex(m) + 1} has an invalid date`); break;
    case 'not-allowed': when(`the "${m.field}" field of detail record 1 has a value outside the allowed list`); break;
    case 'missing-required': when(`the "${m.field}" field of detail record ${targetIndex(m) + 1} is blank`); break;
    case 'structure': when(`the header or trailer change "${m.change}" is made`); break;
    case 'no-details': when('the file has no detail records'); break;
    case 'failure-rate': when(`the "${m.field}" field is set to "${m.value}" on the first ${m.failing} detail records`); break;
    default: break;
  }
  when('the file is processed');
  if (m.kind === 'failure-rate' && expectsAccept(m)) {
    out.push('Then the file is not rejected as a whole', `And ${m.failing} detail records are rejected`, `And ${m.count - m.failing} detail records are accepted`);
    return out;
  }
  if (expectsAccept(m)) {
    out.push('Then the file is accepted', `And ${n} detail records are accepted`);
    if (m.kind === 'volume') out.push(`And processing takes less than ${Math.ceil(m.seconds)} seconds`);
    return out;
  }
  const reason = reasonFor(m, layout)!;
  if (reason.level === 'file') out.push(reasonOpen ? 'Then the file is rejected' : `Then the file is rejected with reason "${reason.code}"`);
  else out.push(reasonOpen ? `Then detail record ${targetIndex(m) + 1} is rejected` : `Then detail record ${targetIndex(m) + 1} is rejected with reason "${reason.code}"`, `And ${n - 1} detail records are accepted`);
  return out;
}

function descriptiveSteps(t: GraphNode<TestData>, story?: GraphNode<BacklogData>): string[] {
  const out: string[] = [];
  const ac = story?.data.acceptance ?? [];
  if (ac.length) {
    for (const c of ac) out.push(`Given ${oneLine(c.given)}`, `When ${oneLine(c.when)}`, `Then ${oneLine(c.then)}`);
    return out;
  }
  const pre = t.data.preconditions?.length ? t.data.preconditions : [t.data.testData || 'the test data is prepared'];
  pre.forEach((p, i) => out.push(`${i === 0 ? 'Given' : 'And'} ${oneLine(p)}`));
  (t.data.steps ?? []).forEach((s, i) => out.push(`${i === 0 ? 'When' : 'And'} ${oneLine(s.action)}`));
  const expected = (t.data.steps ?? []).map((s) => s.expected).filter(Boolean);
  (expected.length ? expected : [t.data.expected || 'the expected result is observed']).forEach((e, i) => out.push(`${i === 0 ? 'Then' : 'And'} ${oneLine(e)}`));
  return out;
}

function tagSafe(s: string): string { return s.replace(/[^A-Za-z0-9_-]/g, '-'); }

// ---------- main ----------
export function generateProject(ctx: Ctx, projectId: string): GeneratedProject {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new Error('That project does not exist.');
  const key = project.key;
  const all = planProject(ctx.repo, project.id, key);
  const layout = all.layout;
  const g = view(ctx, project.id);
  const files: GeneratedFile[] = [];
  const tests: GeneratedProject['tests'] = [];
  const add = (path: string, content: string, completeness: Completeness, note: string, testIds?: string[]) => files.push({ path, content, completeness, note, testIds });

  // Test scripts.
  for (const t of g.tests) {
    const reqIds = g.reqsOf.get(t.id) ?? [];
    const plan = all.plans.get(t.id)!;
    let file: string | undefined;
    if (plan.layer === 'file') {
      file = `tests/file/${t.id}.spec.ts`;
      add(file, fileSpec(t, plan, reqIds, layout), plan.completeness as Completeness, plan.completeness === 'complete' ? `Runs against src/sut.ts (${plan.rule}).${plan.annotation ? ` ${plan.annotation}.` : ''}` : plan.missing, [t.id]);
    } else if (plan.layer === 'api') {
      file = `tests/api/${t.id}.spec.ts`;
      add(file, apiSpec(t, plan, reqIds), 'needs-endpoint', plan.missing, [t.id]);
    } else if (plan.layer === 'ui') {
      file = `tests/ui/${t.id}.spec.ts`;
      add(`tests/ui/pages/${t.id}.page.ts`, uiPage(t), 'needs-selector', `Page object for ${t.id}: replace each TODO selector.`, [t.id]);
      add(file, uiSpec(t, reqIds), 'needs-selector', plan.missing, [t.id]);
    }
    tests.push({ ...plan, file, requirements: reqIds, capability: g.capOf.get(t.id)?.id });
  }

  // Features grouped by capability.
  const groups = new Map<string, { title: string; number?: string; tests: GraphNode<TestData>[] }>();
  for (const t of g.tests) {
    const cap = g.capOf.get(t.id);
    const k = cap ? cap.id : '_unassigned';
    if (!groups.has(k)) groups.set(k, { title: cap ? cap.title : 'Tests not linked to a capability', number: cap?.data.number, tests: [] });
    groups.get(k)!.tests.push(t);
  }
  const planById = new Map(tests.map((p) => [p.testId, p]));
  const sortedGroups = [...groups.entries()].sort((a, b) => (a[1].number ?? '~').localeCompare(b[1].number ?? '~', 'en', { numeric: true }));
  for (const [, grp] of sortedGroups) {
    const scenarios: string[] = [];
    let runnable = 0; const needs = new Set<Completeness>(); let manual = 0;
    for (const t of grp.tests) {
      const plan = planById.get(t.id)!;
      const reqIds = g.reqsOf.get(t.id) ?? [];
      const story = g.storyOf.get(t.id);
      const runs = plan.layer === 'file' && plan.completeness === 'complete' && !!plan.mutation;
      const tags = [`@${t.id}`, ...reqIds.map((r) => `@${r}`), `@${tagSafe(t.data.type)}`, `@${plan.layer}`];
      if (t.data.uat) tags.push('@uat');
      if (!runs) tags.push(plan.layer === 'manual' ? '@manual' : '@pending');
      if (runs) runnable++; else if (plan.layer === 'manual') manual++; else needs.add(plan.completeness as Completeness);
      const lines: string[] = [`  ${tags.join(' ')}`, `  Scenario: ${t.id} ${oneLine(t.title)}`];
      if (runs) {
        if (story?.data.acceptance?.length) for (const c of story.data.acceptance) lines.push(`    # Acceptance (${story.id}): given ${oneLine(c.given)}, when ${oneLine(c.when)}, then ${oneLine(c.then)}`);
        if (plan.annotation) lines.push(`    # ${oneLine(plan.annotation)}`);
        for (const s of gherkinSteps(plan.mutation!, layout, plan.records, !!plan.reasonOpen)) lines.push(`    ${s}`);
      } else {
        if (plan.missing) lines.push(`    # ${plan.layer === 'manual' ? 'Manual' : 'Pending'}: ${oneLine(plan.missing)}`);
        for (const s of descriptiveSteps(t, story)) lines.push(`    ${s}`);
      }
      scenarios.push(lines.join('\n'));
    }
    const path = `features/${grp.number ? `${grp.number.replace(/[^0-9A-Za-z]+/g, '-')}-` : ''}${slug(grp.title)}.feature`;
    const content = `# Generated by Document Forge. File scenarios use the step vocabulary in features/steps/file.steps.ts and run;\n# scenarios tagged @pending or @manual are left out by the default profile in cucumber.mjs.\nFeature: ${oneLine(grp.title)}\n\n${scenarios.join('\n\n')}\n`;
    const pending = grp.tests.length - runnable;
    const order: Completeness[] = ['needs-sample-file', 'needs-confirmed-value', 'needs-endpoint', 'needs-selector'];
    const completeness: Completeness = order.find((c) => needs.has(c)) ?? 'complete';
    const note = pending === 0 ? `All ${runnable} scenarios run.` : `${runnable} of ${grp.tests.length} scenarios run; ${pending - manual} are @pending and ${manual} are @manual.`;
    add(path, content, completeness, note, grp.tests.map((t) => t.id));
  }

  // Support files.
  add('package.json', packageJson(key), 'support', 'Dependencies and scripts.');
  add('playwright.config.ts', PLAYWRIGHT_CONFIG, 'support', 'Projects file, api and ui; list, JSON and JUnit reporters.');
  add('tsconfig.json', TSCONFIG, 'support', 'TypeScript settings for editors and type checks.');
  add('.gitignore', 'node_modules/\nreports/\ntest-results/\nplaywright-report/\n', 'support', 'Ignored build output.');
  add('cucumber.mjs', CUCUMBER_CONFIG, 'support', 'BDD profile: runs file scenarios, leaves out @pending and @manual.');
  add('spec/layout.json', JSON.stringify(layout, null, 2) + '\n', 'support', `File layout from ${layout.records.reduce((n, r) => n + r.fields.length, 0)} data elements${layout.interface ? ` and ${layout.interface.id}` : ''}.`);
  add('src/validator.ts', template('src/validator.ts'), 'support', 'Reference validator: the default system under test.');
  add('src/sut.ts', template('src/sut.ts'), 'support', 'Adapter to replace with a call to the real intake; SUT_MODE says which one the results came from.');
  add('src/generators.ts', template('src/generators.ts'), 'support', 'Seeded synthetic data and negative-case mutators.');
  add('features/steps/file.steps.ts', template('features/steps/file.steps.ts'), 'support', 'Step definitions for file scenarios.');
  add('fixtures/README.md', `# Fixtures\n\nPut supplied sample files here, named after the test case (for example \`${tests.find((t) => t.completeness === 'needs-sample-file')?.testId ?? 'TC-0001'}.txt\`). Use synthetic or scrubbed data only.\n`, 'support', 'Where supplied sample files go.');
  add('scripts/push-results.mjs', pushScript(key), 'support', 'Sends reports to Document Forge.');
  add('.github/workflows/tests.yml', WORKFLOW, 'support', 'CI: install, run, upload reports, optional push.');
  add('AUTOMATION-STATUS.md', statusDoc(project.name, tests), 'support', 'Per test case completeness.');
  add('README.md', readme(project.name, key, layout, tests, files), 'support', 'How to run and finish the project.');

  files.sort((a, b) => a.path.localeCompare(b.path));
  return { projectKey: key, folder: `${key}-automation`, files, tests, layout };
}

/** Write every generated file under `dir` (the project root itself, not a parent). */
export function writeProject(project: GeneratedProject, dir: string): void {
  for (const f of project.files) {
    const target = join(dir, ...f.path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, f.content, 'utf8');
  }
}

/** Number of test cases whose automation is complete (used by the dashboard). */
export function automatedTestIds(ctx: Ctx, projectId: string): Set<string> {
  const project = ctx.repo.getProject(projectId);
  if (!project) return new Set();
  const { plans } = planProject(ctx.repo, project.id, project.key);
  return new Set([...plans.values()].filter((p) => p.completeness === 'complete').map((p) => p.testId));
}

// ---------- support file contents ----------
function packageJson(key: string): string {
  return JSON.stringify({
    name: `${key.toLowerCase().replace(/[^a-z0-9-]/g, '-')}-automation`,
    version: '1.0.0',
    private: true,
    type: 'module',
    description: `Test automation for ${key}, generated by Document Forge.`,
    engines: { node: '>=22.18' },
    scripts: {
      test: 'playwright test && cucumber-js',
      'test:file': 'playwright test --project=file',
      'test:api': 'playwright test --project=api',
      'test:ui': 'playwright test --project=ui',
      'test:bdd': 'cucumber-js',
      'report:push': 'node scripts/push-results.mjs',
      typecheck: 'tsc --noEmit',
    },
    devDependencies: {
      '@cucumber/cucumber': '^12.2.0',
      '@playwright/test': '^1.56.0',
      '@types/node': '^24.0.0',
      tsx: '^4.20.0',
      typescript: '^5.9.0',
    },
  }, null, 2) + '\n';
}

const PLAYWRIGHT_CONFIG = `import { defineConfig } from '@playwright/test';

// Reports go to reports/ so scripts/push-results.mjs can send them to Document Forge.
export default defineConfig({
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['json', { outputFile: 'reports/playwright.json' }],
    ['junit', { outputFile: 'reports/junit.xml' }],
  ],
  projects: [
    { name: 'file', testDir: './tests/file' },
    { name: 'api', testDir: './tests/api', use: { baseURL: process.env.BASE_URL } },
    { name: 'ui', testDir: './tests/ui', testIgnore: '**/pages/**', use: { baseURL: process.env.BASE_URL } },
  ],
});
`;

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true,
    allowImportingTsExtensions: true, verbatimModuleSyntax: true, skipLibCheck: true, types: ['node'],
  },
  include: ['src/**/*.ts', 'tests/**/*.ts', 'features/**/*.ts', 'playwright.config.ts'],
}, null, 2) + '\n';

const CUCUMBER_CONFIG = `// Cucumber profiles. The default runs every file scenario and leaves out scenarios that need an
// endpoint, a selector, a sample file (@pending) or a person (@manual).
const common = {
  import: ['features/steps/**/*.ts'],
  format: ['progress', 'json:reports/cucumber.json'],
};

export default { ...common, tags: 'not @manual and not @pending' };

// npx cucumber-js -p pending : lists the scenarios still to automate (they report as undefined).
// It writes no JSON report, so it never overwrites the results of a real run.
export const pending = { import: common.import, format: ['progress'], tags: '@pending', dryRun: true };
`;

function pushScript(key: string): string {
  return `// Sends every report in reports/ to Document Forge.
// PowerShell:  $env:FORGE_URL = 'http://<forge-host>:4850'; $env:FORGE_TOKEN = '<token>'; npm run report:push
// The token is shown to admins and authors in Document Forge under Test progress, Ingest settings.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { extname } from 'node:path';

const PROJECT_KEY = ${q(key)};
const forgeUrl = (process.env.FORGE_URL ?? '').replace(/\\/+$/, '');
const token = process.env.FORGE_TOKEN ?? '';
// Which system the file tests ran against (see src/sut.ts). Until it is 'system', the results are
// sent as reference validator results, which Document Forge shows but keeps out of the readiness verdict.
function defaultSutMode() {
  try {
    const m = /DEFAULT_SUT_MODE[^=]*=\\s*['"](system|reference)['"]/.exec(readFileSync(new URL('../src/sut.ts', import.meta.url), 'utf8'));
    return m ? m[1] : 'reference';
  } catch { return 'reference'; }
}
const sutMode = (process.env.FORGE_SUT_MODE || defaultSutMode()).toLowerCase() === 'system' ? 'system' : 'reference';
if (sutMode === 'reference') console.log('Sending as reference validator results: they prove the tests, not the system, so Document Forge leaves them out of the readiness verdict.');
if (!forgeUrl || !token) {
  console.error('Set FORGE_URL (for example http://192.168.1.20:4850) and FORGE_TOKEN before pushing results.');
  process.exit(1);
}
const dir = new URL('../reports/', import.meta.url);
if (!existsSync(dir)) {
  console.error('There is no reports folder yet. Run the tests first.');
  process.exit(1);
}
const names = readdirSync(dir).filter((n) => ['.json', '.xml'].includes(extname(n).toLowerCase()));
// junit.xml and playwright.json describe the same run; send JUnit only when the JSON report is missing.
const toSend = names.filter((n) => !(n === 'junit.xml' && names.includes('playwright.json')));
let failed = 0;
for (const name of toSend) {
  const body = readFileSync(new URL(name, dir), 'utf8');
  const url = \`\${forgeUrl}/api/ingest/\${encodeURIComponent(PROJECT_KEY)}?label=\${encodeURIComponent(name)}&origin=\${sutMode}\`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      // Sent as text: Document Forge detects the format from the content.
      headers: { 'content-type': 'text/plain; charset=utf-8', 'x-forge-token': token },
      body,
    });
    const text = await res.text();
    if (!res.ok) { failed++; console.error(\`\${name}: Document Forge answered \${res.status}: \${text}\`); continue; }
    const run = JSON.parse(text);
    console.log(\`\${name}: run \${run.id}, \${run.total} results, \${run.passed} passed, \${run.failed} failed, \${run.unmatched} not matched to a test case.\`);
  } catch (err) {
    failed++;
    console.error(\`\${name}: could not reach \${forgeUrl}: \${err.message}\`);
  }
}
// exitCode rather than process.exit(): exiting while fetch is closing its sockets crashes Node on Windows.
process.exitCode = failed ? 1 : 0;
`;
}

const WORKFLOW = `name: tests

on:
  push:
  pull_request:
  workflow_dispatch:

jobs:
  test:
    runs-on: ubuntu-latest
    env:
      BASE_URL: \${{ vars.BASE_URL }}
      FORGE_URL: \${{ vars.FORGE_URL }}
      FORGE_TOKEN: \${{ secrets.FORGE_TOKEN }}
      # 'system' once src/sut.ts calls the real intake; otherwise results are marked as reference validator runs.
      FORGE_SUT_MODE: \${{ vars.FORGE_SUT_MODE }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - name: Install
        run: npm install
      - name: Install browsers (UI tests)
        run: npx playwright install --with-deps chromium
      - name: Playwright (file, api, ui)
        run: npx playwright test
      - name: Cucumber
        if: always()
        run: npx cucumber-js
      - name: Upload reports
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: reports
          path: reports/
      - name: Push results to Document Forge
        if: always() && env.FORGE_URL != ''
        run: node scripts/push-results.mjs
`;

function statusDoc(name: string, tests: GeneratedProject['tests']): string {
  const rows = tests.map((t) => `| ${t.testId} | ${oneLine(t.title).replace(/\|/g, '/')} | ${t.layer} | ${t.file ? `[${t.file}](${t.file})` : 'none (manual)'} | ${t.completeness} | ${t.completeness === 'complete' ? 'Nothing.' : oneLine(t.missing).replace(/\|/g, '/')} |`);
  return `# Automation status: ${name}

Generated by Document Forge. One row per test case.

| Test case | Title | Layer | File | Completeness | What is missing |
|---|---|---|---|---|---|
${rows.join('\n')}
`;
}

function readme(name: string, key: string, layout: Layout, tests: GeneratedProject['tests'], files: GeneratedFile[]): string {
  const count = (c: string) => tests.filter((t) => t.completeness === c).length;
  const list = (c: string) => tests.filter((t) => t.completeness === c && t.file).map((t) => `[${t.testId}](${t.file})`).join(', ') || 'none';
  const manual = tests.filter((t) => t.completeness === 'manual').map((t) => t.testId).join(', ') || 'none';
  const features = files.filter((f) => f.path.startsWith('features/') && f.path.endsWith('.feature'));
  return `# ${key} automation

Test automation for **${name}**, generated by Document Forge from the project graph (test cases, data dictionary and interfaces). Every test title starts with its test case id (for example \`${tests[0]?.testId ?? 'TC-0001'}\`) so results map back to the test case and its requirements in Document Forge.

## What is ready and what is not

| Completeness | Test cases | Files |
|---|---|---|
| complete: runs now against \`src/sut.ts\` | ${count('complete')} | ${list('complete')} |
| needs-sample-file: skipped with the reason until a file is supplied | ${count('needs-sample-file')} | ${list('needs-sample-file')} |
| needs-confirmed-value: skipped with the reason until a person confirms the expected outcome or value | ${count('needs-confirmed-value')} | ${list('needs-confirmed-value')} |
| needs-endpoint: skipped until \`BASE_URL\` is set | ${count('needs-endpoint')} | ${list('needs-endpoint')} |
| needs-selector: \`test.fixme\` until the page object selectors are filled in | ${count('needs-selector')} | ${list('needs-selector')} |
| manual: run by a person, recorded in Document Forge | ${count('manual')} | ${manual} |

BDD features (one per capability): ${features.map((f) => `[${f.path}](${f.path})`).join(', ') || 'none'}. File scenarios run; the others are tagged \`@pending\` or \`@manual\`.

[AUTOMATION-STATUS.md](AUTOMATION-STATUS.md) lists every test case with what is missing.

## Run it on Windows (PowerShell)

\`\`\`powershell
npm install
npx playwright install chromium   # only needed for UI tests
npm run test:file                 # file tests against the reference validator
npm run test:bdd                  # Cucumber file scenarios
$env:BASE_URL = 'https://intake-test.example.internal'; npm run test:api
npm test                          # everything
\`\`\`

Node 22.18 or later is required (Cucumber loads the TypeScript step definitions with Node's built-in type stripping). Reports are written to \`reports/playwright.json\`, \`reports/junit.xml\` and \`reports/cucumber.json\`.

## The file layout

\`spec/layout.json\` is the ${layout.kind} layout built from the data dictionary${layout.recordLength ? ` (records are ${layout.recordLength} characters)` : ''}${layout.delimiter ? ` (delimiter \`${layout.delimiter === '\t' ? 'tab' : layout.delimiter}\`)` : ''}: records ${layout.records.map((r) => `${r.name} (${r.fields.length} fields)`).join(', ') || 'none'}${layout.fileNamePattern ? `, file name pattern \`${layout.fileNamePattern}\`` : ''}${layout.frequency ? `, frequency ${layout.frequency}` : ''}.${layout.notes.length ? `\n\nNotes: ${layout.notes.join(' ')}` : ''}

## Point the tests at the real system

\`src/sut.ts\` is the only file the tests call. By default it runs \`src/validator.ts\`, a reference validator generated from the data dictionary, so the suite proves the tests are right before the real intake exists. **A pass against the reference validator says nothing about the real system.** To test the real intake, replace the body of \`sut()\` so it hands the file to your system (drop it in the inbound folder, or POST it) and maps the answer onto the same result shape: accepted records, rejected records and reason codes (\`E-REQUIRED\`, \`E-DATE\`, \`E-ALLOWED\`, \`E-RECLEN\`, \`E-DUPLICATE\`, \`E-COUNT\`, \`E-EMPTY\`, \`E-FILENAME\`). Map your system's own error codes in \`mapReason()\`.

Then say so: set \`DEFAULT_SUT_MODE\` in \`src/sut.ts\` to \`'system'\`, or set the environment variable \`FORGE_SUT_MODE=system\` (in CI, the \`FORGE_SUT_MODE\` repository variable). Until you do, \`npm run report:push\` sends results marked as reference validator runs: Document Forge lists them, shows how many passes came from the reference validator, and leaves them out of the readiness verdict.

Test data comes from \`src/generators.ts\`: a seeded generator (the same seed gives the same file) with obviously fake values, plus one mutator per negative case.

## How results reach the dashboard

1. In Document Forge, open Test progress and copy the ingest token (admins and authors can see it).
2. Run the tests, then push the reports:

\`\`\`powershell
$env:FORGE_URL = 'http://<forge-host>:4850'
$env:FORGE_TOKEN = '<token>'
npm run report:push
\`\`\`

The script posts each report to \`/api/ingest/${key}\` with the \`x-forge-token\` header, adding \`origin=reference\` while the tests still run against the reference validator (see above). You can also upload the report files on the Test progress page, or copy them into Document Forge's \`data/inbox/${key}/\` folder, which it checks every 5 seconds. Uploads and the inbox folder record results as runs against the real system, so use them only for runs against the real system, never for reference validator runs. In CI, set the \`FORGE_URL\` variable and \`FORGE_TOKEN\` secret and the workflow pushes after every run.
`;
}
