// How a ready-made question of the core areas is built: it reads datasets through env.data (so the "read from" line is
// honest), writes one or two sentences with the real numbers, and offers the next questions by recipe id.
import type { AskBlock, AskCategory, AskRef } from '../../../../../shared/ask.ts';
import { guardOf, maskBlock, snap, type Snap } from '../../datasets/core/snap.ts';
import { text } from '../../lib.ts';
import type { AskEnv, AskParams, DatasetResult, Recipe } from '../../types.ts';

export interface Kit {
  s: Snap; env: AskEnv;
  /** Run a dataset and note it as a source. */
  read(id: string, params?: AskParams): Promise<DatasetResult>;
  /** One ready-made visual of a dataset, or nothing when it was not made. */
  show(r: DatasetResult, ...names: string[]): AskBlock[];
}
export interface Def {
  id: string; category: AskCategory; label: string; question: string; starter?: number;
  /** Ids of the core questions to offer next. */
  next: string[];
  available?(s: Snap, env: AskEnv): boolean;
  /** What the project does not have when it is not available: "no test results". Said in the answer if it is asked all the same. */
  none?: string;
  run(k: Kit): Promise<(AskBlock | string | undefined | false)[]>;
}

export function recipes(defs: Def[]): Recipe[] {
  const at = new Map(defs.map((d) => [d.id, d]));
  const ok = (d: Def, env: AskEnv) => !d.available || d.available(snap(env), env);
  return defs.map((d): Recipe => ({
    id: d.id, category: d.category, label: d.label, question: d.question, ...(d.starter ? { starter: d.starter } : {}),
    ...(d.available ? { available: (env: AskEnv) => ok(d, env) } : {}),
    async run(env) {
      const sources: string[] = []; const refs: AskRef[] = [];
      const out = !ok(d, env) ? [`**This project has ${d.none ?? 'nothing to show for that'}.**`] : await d.run({
        s: snap(env), env,
        async read(id, params) { const r = await env.data(id, params); sources.push(r.label); refs.push(...(r.refs ?? [])); return r; },
        show: (r, ...names) => names.map((n) => r.visuals?.[n]).filter((b): b is AskBlock => !!b),
      });
      const guard = guardOf(env);
      const blocks = out.filter((b): b is AskBlock | string => !!b).map((b) => maskBlock(typeof b === 'string' ? text(b) : b, guard));
      return { blocks, refs: refs.slice(0, 30), followUps: [...d.next, 'overview.standing', 'overview.attention', 'overview.size'].filter((id, i, all) => id !== d.id && all.indexOf(id) === i).map((id) => at.get(id)).filter((x): x is Def => !!x && ok(x, env)).slice(0, 3).map((x) => x.question), sources: sources.length ? [...new Set(sources)] : [(await env.data('graph.counts')).label] };
    },
  }));
}

/** "a, b and c" */
export const listOf = (xs: string[]) => xs.join(', ').replace(/, ([^,]*)$/, ' and $1');
export const lower = (t: string) => (t ? t[0].toLowerCase() + t.slice(1) : t);
export const topOf = (rows: { label: string; value: number }[], n = 3) => listOf([...rows].sort((a, b) => b.value - a.value).slice(0, n).map((r) => `${r.value} ${lower(r.label)}`));
