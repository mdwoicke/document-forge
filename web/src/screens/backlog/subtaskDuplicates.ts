// Duplicate sub-tasks: the same normalised title under a different story is the same work planned twice.
// This mirrors subtaskDuplicatesOf in server/src/docs/signals.ts, which feeds definition-of-ready data;
// server/src/docs/signals.test.ts checks that the two agree on the sample backlog.

/** A sub-task title in a form that compares equal across small differences of case, punctuation and spacing. */
export function normaliseSubtaskTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Titles that recur under every story by design (a unit test, a code review): exempt. */
export const GENERIC_SUBTASK =
  /^(?:(?:write |run |add )?(?:unit|integration|system|regression|end to end|e2e|unit and integration|integration and unit)(?: tests?| testing)|code review|peer review|review code|update (?:the )?(?:documentation|docs|readme)|deploy(?: to [a-z]+)?|demo|definition of done)$/;

export interface SubtaskDuplicate { id: string; story: string; sameAs: string; sameAsStory: string; text: string }

export function subtaskDuplicatesOf(items: { id: string; title: string; story: string | undefined }[]): Map<string, SubtaskDuplicate> {
  const byTitle = new Map<string, typeof items>();
  const order = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en', { numeric: true });
  for (const i of [...items].sort(order)) {
    const k = normaliseSubtaskTitle(i.title);
    if (!k || !i.story || GENERIC_SUBTASK.test(k)) continue;
    (byTitle.get(k) ?? byTitle.set(k, []).get(k)!).push(i);
  }
  const out = new Map<string, SubtaskDuplicate>();
  for (const group of byTitle.values()) {
    const first = group[0];
    for (const i of group.slice(1)) {
      if (i.story === first.story) continue;
      out.set(i.id, { id: i.id, story: i.story!, sameAs: first.id, sameAsStory: first.story!, text: `Same work as ${first.id} under ${first.story}` });
    }
  }
  return out;
}
