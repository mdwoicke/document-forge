// The backlog signals the Backlog screen marks in amber, computed from the graph at read time (never stored).
import type { BacklogSignals, StorySignal } from '../../../shared/types.ts';
import type { Graph } from '../docs/graph.ts';
import { stories } from '../docs/graph.ts';
import { signalFor, signalLabel, signalQuestionIds, duplicatesByStory, MAX_STORY_POINTS, provenanceOf, PROVENANCE_TEXT } from '../docs/signals.ts';

export function backlogSignals(g: Graph): BacklogSignals {
  const dups = duplicatesByStory(g);
  const out: Record<string, StorySignal> = {};
  for (const s of stories(g)) {
    const sig = signalFor(g, s.id);
    const dup = dups.get(s.id) ?? [];
    const pts = s.data?.estimate?.points ?? 0;
    if (!sig && !dup.length && pts <= MAX_STORY_POINTS) continue;
    const x: StorySignal = {};
    if (sig) {
      x.restsOn = {
        label: signalLabel(sig), questionIds: signalQuestionIds(sig), requirements: sig.requirements,
        questions: sig.questions.map((q) => ({ id: q.id, question: q.question, state: q.state, assumed: q.assumed })),
        conflicts: sig.conflicts.map((c) => ({ requirement: c.requirement, other: c.other, note: c.note, question: c.question })),
      };
    }
    if (dup.length) x.duplicateOf = dup;
    if (pts > MAX_STORY_POINTS) x.split = `${pts} points is more than ${MAX_STORY_POINTS}: split before sprint planning.`;
    out[s.id] = x;
  }
  const requirements: BacklogSignals['requirements'] = {};
  for (const r of g.kind<import('../../../shared/types.ts').RequirementData>('requirement')) {
    const p = provenanceOf(g, r);
    const sig = signalFor(g, r.id);
    if (!p && !sig) continue;
    requirements[r.id] = { ...(p ? { provenance: p, provenanceText: PROVENANCE_TEXT[p] } : {}), ...(sig ? { restsOn: signalLabel(sig) } : {}) };
  }
  return { stories: out, requirements };
}
