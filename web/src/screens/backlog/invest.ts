// The INVEST check, the same rules as server/src/pipeline/invest.ts. The server stores the result when it
// drafts a story and recomputes it after every edit (PATCH /nodes/:id); this copy only covers a story that
// has no stored check yet, and the mock server.
import type { BacklogData, InvestCheck } from '@shared/types.ts';

const IMPLEMENTATION = ['sql', 'stored procedure', 'table', 'column', 'database', 'api endpoint', 'endpoint', 'json', 'xml', 'java', 'python', 'c#', 'kafka', 'lambda', 'cron', 'microservice', 'class', 'function', 'script', 'regex', 'index', 'docker', 'kubernetes', 'ssis', 'etl job'];

export function investOf(title: string, d: BacklogData, dependsOn: number, inCycle = false): InvestCheck {
  const failures: string[] = [];
  const independent = !inCycle && dependsOn <= 2;
  if (inCycle) failures.push('Independent: the story is part of a dependency cycle.');
  else if (dependsOn > 2) failures.push(`Independent: the story depends on ${dependsOn} other stories; more than 2 makes it hard to schedule.`);
  const lower = ` ${title.toLowerCase()} `;
  const word = IMPLEMENTATION.find((w) => new RegExp(`(^|[^a-z#])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(lower));
  const negotiable = !word;
  if (word) failures.push(`Negotiable: the title names an implementation detail ("${word}"); describe the outcome instead.`);
  const valuable = /so that\s+\S/i.test(d.description);
  if (!valuable) failures.push('Valuable: the description has no "so that" saying who benefits and how.');
  const pts = d.estimate?.points ?? 0;
  const estimable = pts > 0;
  if (!estimable) failures.push('Estimable: the story has no estimate yet.');
  const small = !estimable || pts <= 8;
  if (!small) failures.push(`Small: ${pts} points is more than 8; split the story.`);
  const testable = d.acceptance.length >= 2 && d.acceptance.every((a) => a.then.trim().length > 0);
  if (!testable) failures.push(d.acceptance.length < 2 ? `Testable: ${d.acceptance.length === 1 ? 'only one acceptance criterion' : 'no acceptance criteria'}; at least 2 are needed.` : 'Testable: an acceptance criterion has no "then".');
  return { independent, negotiable, valuable, estimable, small, testable, failures };
}

/** Story ids that sit on a depends-on cycle. */
export function cycleIds(deps: Map<string, string[]>): Set<string> {
  const out = new Set<string>();
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) { const i = stack.indexOf(id); for (const x of stack.slice(i)) out.add(x); return; }
    state.set(id, 1); stack.push(id);
    for (const n of deps.get(id) ?? []) visit(n);
    stack.pop(); state.set(id, 2);
  };
  for (const id of deps.keys()) visit(id);
  return out;
}

export const INVEST_LETTERS: { key: keyof Omit<InvestCheck, 'failures'>; letter: string; word: string; means: string }[] = [
  { key: 'independent', letter: 'I', word: 'Independent', means: 'Can be built without waiting on more than two other stories.' },
  { key: 'negotiable', letter: 'N', word: 'Negotiable', means: 'Describes an outcome, not how to build it.' },
  { key: 'valuable', letter: 'V', word: 'Valuable', means: 'Says who benefits and how ("so that").' },
  { key: 'estimable', letter: 'E', word: 'Estimable', means: 'Has an estimate.' },
  { key: 'small', letter: 'S', word: 'Small', means: 'Is 8 points or less.' },
  { key: 'testable', letter: 'T', word: 'Testable', means: 'Has at least two acceptance criteria, each with a "then".' },
];
