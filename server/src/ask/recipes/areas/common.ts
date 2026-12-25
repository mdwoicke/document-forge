// The shape every feature-area recipe is written in: name the datasets it reads, get their results by id, return blocks.
// Headline numbers come from the same loaders the datasets use, which read an area once per question.
import type { AskBlock, AskCategory } from '../../../../../shared/ask.ts';
import { masked } from '../../datasets/areas/common.ts';
import { AREA_DATASETS } from '../../datasets/areas.ts';
import { callout, text } from '../../lib.ts';
import type { AskEnv, DatasetResult, Recipe } from '../../types.ts';

type Got = Record<string, DatasetResult>;
export interface AreaRecipe {
  id: string; category: AskCategory; label: string; question: string; starter?: number;
  /** Dataset ids read, in order. The first one decides whether the question is offered. */
  reads: string[];
  /** Recipe ids worth asking next. Only those this project has data for are offered. */
  next: string[];
  available?(env: AskEnv): boolean;
  /** One or two sentences with real numbers, then the pictures. Not called when the first dataset is empty. */
  answer(env: AskEnv, got: Got): (AskBlock | undefined | false | '')[];
}
const datasets = new Map(AREA_DATASETS.map((d) => [d.id, d]));
const offered = (env: AskEnv, r: AreaRecipe) => (r.available ?? datasets.get(r.reads[0])?.available ?? (() => true))(env);

export function build(all: AreaRecipe[]): Recipe[] {
  const byId = new Map(all.map((r) => [r.id, r]));
  return all.map((r): Recipe => ({
    id: r.id, category: r.category, label: r.label, question: r.question, ...(r.starter !== undefined ? { starter: r.starter } : {}),
    available: (env) => offered(env, r),
    async run(env) {
      const got: Got = {};
      for (const id of r.reads) got[id] = await env.data(id);
      const first = got[r.reads[0]];
      const blocks = first.empty ? [text(first.text)] : masked(env, r.answer(env, got).filter((b): b is AskBlock => !!b));
      const refs = [...new Map(r.reads.flatMap((id) => got[id].refs ?? []).map((x) => [x.id, x])).values()];
      return {
        blocks: blocks.length ? blocks : [text(first.text)], refs,
        followUps: r.next.map((id) => byId.get(id)).filter((x): x is AreaRecipe => !!x && offered(env, x)).slice(0, 3).map((x) => x.question),
        sources: r.reads.filter((id) => id === r.reads[0] || !got[id].empty).map((id) => got[id].label),
      };
    },
  }));
}
/** A visual of a dataset, when it has one. */
export const pic = (r: DatasetResult | undefined, key: string): AskBlock | undefined => r?.visuals?.[key];
export { callout, text };
