// Rule-based INVEST check for stories. Pure functions over nodes and edges.
import type { BacklogData, GraphEdge, GraphNode, InvestCheck } from '../../../shared/types.ts';

const IMPLEMENTATION_WORDS = [
  'sql', 'stored procedure', 'table', 'column', 'database', 'api endpoint', 'endpoint', 'json', 'xml', 'java', 'python', 'c#',
  'kafka', 'lambda', 'cron', 'microservice', 'class', 'function', 'script', 'regex', 'index', 'docker', 'kubernetes', 'ssis', 'etl job',
];

function hasImplementationDetail(title: string): string | undefined {
  const t = ` ${title.toLowerCase()} `;
  return IMPLEMENTATION_WORDS.find((w) => new RegExp(`[^a-z0-9#]${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^a-z0-9#]`).test(t));
}

/** Story ids that sit on a depends-on cycle. */
export function storiesOnCycles(storyIds: Set<string>, edges: GraphEdge[]): Set<string> {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.type !== 'depends-on' || !storyIds.has(e.from) || !storyIds.has(e.to)) continue;
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e.to);
  }
  // Tarjan's strongly connected components; any component larger than one (or a self loop) is a cycle.
  let index = 0;
  const idx = new Map<string, number>(); const low = new Map<string, number>(); const onStack = new Set<string>(); const stack: string[] = [];
  const out = new Set<string>();
  const strong = (v: string): void => {
    idx.set(v, index); low.set(v, index); index++; stack.push(v); onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do { w = stack.pop()!; onStack.delete(w); comp.push(w); } while (w !== v);
      if (comp.length > 1 || (adj.get(v) ?? []).includes(v)) for (const c of comp) out.add(c);
    }
  };
  for (const v of storyIds) if (!idx.has(v)) strong(v);
  return out;
}

export function investCheck(story: GraphNode<BacklogData>, dependencyCount: number, onCycle: boolean): InvestCheck {
  const d = story.data;
  const failures: string[] = [];
  const independent = !onCycle && dependencyCount <= 2;
  if (onCycle) failures.push('Independent: the story is part of a dependency cycle.');
  else if (dependencyCount > 2) failures.push(`Independent: the story depends on ${dependencyCount} other stories (at most 2 allowed).`);
  const valuable = /\bso that\b/i.test(d.description ?? '');
  if (!valuable) failures.push('Valuable: the description has no "so that" stating the benefit.');
  const estimable = !!d.estimate && Number.isFinite(d.estimate.points) && d.estimate.points > 0;
  if (!estimable) failures.push('Estimable: the story has no estimate.');
  const small = estimable && d.estimate!.points <= 8;
  if (estimable && !small) failures.push(`Small: ${d.estimate!.points} points is more than 8; split the story.`);
  const ac = d.acceptance ?? [];
  const testable = ac.length >= 2 && ac.every((a) => a.then && a.then.trim().length > 0);
  if (!testable) failures.push(ac.length < 2 ? 'Testable: fewer than two acceptance criteria.' : 'Testable: an acceptance criterion has an empty "then".');
  const word = hasImplementationDetail(story.title);
  const negotiable = !word;
  if (word) failures.push(`Negotiable: the title names an implementation detail ("${word}").`);
  return { independent, negotiable, valuable, estimable, small, testable, failures };
}

/** Run the check on every story (level 3) in the list, using depends-on edges among them. */
export function investAll(backlog: GraphNode<BacklogData>[], edges: GraphEdge[]): Map<string, InvestCheck> {
  const stories = backlog.filter((n) => n.data.level === 3);
  const ids = new Set(stories.map((s) => s.id));
  const cyc = storiesOnCycles(ids, edges);
  const out = new Map<string, InvestCheck>();
  for (const s of stories) {
    const deps = edges.filter((e) => e.type === 'depends-on' && e.from === s.id && ids.has(e.to)).length;
    out.set(s.id, investCheck(s, deps, cyc.has(s.id)));
  }
  return out;
}
