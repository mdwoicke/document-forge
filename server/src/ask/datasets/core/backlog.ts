// The backlog: levels, epics and points, stories missing something, and what an item contains.
import type { BacklogData, GraphNode } from '../../../../../shared/types.ts';
import { oversizeStories } from '../../../docs/signals.ts';
import { asItem, bars, clip, items, line, plural, screenRef, stats, table } from '../../lib.ts';
import type { Dataset } from '../../types.ts';
import { gist, grouped, ringOf } from './items.ts';
import { levelName, pointsOf, storyList } from './overview.ts';
import { bestHits, byId, countOf, dataset, findIds, limitOf, missingText, none, norm, pick, refsOf, rowsText, search, tallyText, type Snap } from './snap.ts';

type B = GraphNode<BacklogData>;
const level = (n: GraphNode) => Number((n.data as BacklogData).level);
/** Everything under a backlog item, nearest first. */
export function under(s: Snap, id: string): B[] {
  const out: B[] = []; const seen = new Set([id]); let next = [id];
  while (next.length) { const now = next; next = []; for (const x of now) for (const c of s.g.out(x, 'parent')) if (c.kind === 'backlog' && !seen.has(c.id)) { seen.add(c.id); out.push(c as B); next.push(c.id); } }
  return out;
}
export interface EpicFact { epic?: B; name: string; stories: B[]; points: number; unestimated: number }
/** Stories and points per epic, most points first. Stories under no epic have their own row, so the rows add up to the total. */
export function epicFacts(s: Snap): EpicFact[] {
  const all = storyList(s); const left = new Set(all.map((n) => n.id));
  const rows = s.g.kind<BacklogData>('backlog').filter((n) => level(n) === 1).sort(byId).map((epic): EpicFact => { const st = under(s, epic.id).filter((n) => level(n) === 3 && left.delete(n.id)); return { epic, name: epic.title, stories: st, points: pointsOf(st), unestimated: st.filter((n) => !n.data.estimate).length }; });
  const loose = all.filter((n) => left.has(n.id));
  if (loose.length) rows.push({ name: `No ${levelName(s, 1).toLowerCase()}`, stories: loose, points: pointsOf(loose), unestimated: loose.filter((n) => !n.data.estimate).length });
  return rows.sort((a, b) => b.points - a.points || b.stories.length - a.stories.length);
}
export const noAcceptance = (s: Snap) => storyList(s).filter((n) => !n.data.acceptance?.length).sort(byId);
export const noEstimate = (s: Snap) => storyList(s).filter((n) => !n.data.estimate).sort(byId);

export const BACKLOG: Dataset[] = [
  dataset({
    id: 'backlog.summary', title: 'Backlog at a glance',
    describe: 'The backlog as a whole: items by level, stories, total points, stories by priority (MoSCoW), by size and by kind of work. Pick it for "how many stories", "total points", "MoSCoW split". Reads no params.',
    available: (s) => s.g.kind('backlog').length > 0,
    run(s) {
      const all = s.g.kind<BacklogData>('backlog'); const st = storyList(s); const levels = grouped(s, all, 'level'); const pri = grouped(s, st, 'priority'); const size = grouped(s, st, 'points'); const work = grouped(s, st, 'work-type');
      return {
        label: `Backlog at a glance (${countOf(all.length, 'backlog')})`,
        text: [`${countOf(all.length, 'backlog')}. By level: ${tallyText(levels)}.`, `${plural(st.length, 'story', 'stories')} add up to ${pointsOf(st)} points. ${noEstimate(s).length} have no estimate and ${noAcceptance(s).length} have no acceptance criteria.`, `Stories by priority: ${tallyText(pri)}. A story takes the highest priority of the requirements behind it.`, `Points by priority: ${tallyText(pri.map((x) => ({ label: x.label, value: pointsOf(st.filter((n) => grouped(s, [n], 'priority')[0]?.label === x.label)) })))}.`, `Stories by size: ${tallyText(size)}.`, `Stories by kind of work: ${tallyText(work)}.`].join('\n'),
        visuals: pick({ numbers: stats([{ label: 'Stories', value: st.length }, { label: 'Story points', value: pointsOf(st) }, { label: 'No estimate', value: noEstimate(s).length, tone: noEstimate(s).length ? 'amber' : 'green' }]), byLevel: bars('Backlog items by level', levels, { keepOrder: true }), byPriority: st.length > 0 && ringOf(s, st, 'priority', 'Stories by priority', 'stories'), bySize: st.length > 0 && bars('Stories by size', size), byWork: work.length > 1 && bars('Stories by kind of work', work) }),
        refs: [screenRef(s.key, 'backlog', 'Backlog')],
      };
    },
  }),
  dataset({
    id: 'backlog.epics', title: 'Epics',
    describe: 'Every epic with its number of stories, story points and share of the total, largest first. Pick it for "points by epic" and "largest epics". Params: q = epic name; limit (default 40, max 60).',
    available: (s) => storyList(s).length > 0,
    run(s, p) {
      const all = epicFacts(s); let f = all; if (p.q) f = bestHits(search(all, p.q, (x) => (x.epic ? s.hay(x.epic) : { head: '', body: '' })), p.q).hits.map((h) => h.item);
      const total = all.reduce((t, x) => t + x.points, 0); const max = limitOf(p, 40, 60);
      if (!f.length) return none('Epics', 'No epic matches that.');
      return {
        label: `Epics (${f.length} of ${all.length})`,
        text: [`${all.reduce((t, x) => t + x.stories.length, 0)} stories and ${total} points across ${plural(all.length, 'group')}.`, rowsText(f.map((x) => `${x.epic ? `${x.epic.id} ` : ''}${clip(x.name, 120)}: ${plural(x.stories.length, 'story', 'stories')}, ${plural(x.points, 'point')} (${total ? Math.round((x.points / total) * 100) : 0}% of all points)${x.unestimated ? `, ${x.unestimated} with no estimate` : ''}`), max, 'epics')].join('\n'),
        visuals: {
          points: bars('Story points by epic', f.slice(0, 15).map((x) => ({ label: clip(x.name, 70), value: x.points, note: plural(x.stories.length, 'story', 'stories'), ...(x.epic ? { ref: x.epic.id } : {}) })), { unit: 'points' }), stories: bars('Stories by epic', [...f].sort((a, b) => b.stories.length - a.stories.length).slice(0, 15).map((x) => ({ label: clip(x.name, 70), value: x.stories.length, ...(x.epic ? { ref: x.epic.id } : {}) }))),
          table: table([{ key: 'id', label: 'Id', ids: true }, { key: 'name', label: 'Epic' }, { key: 'n', label: 'Stories', align: 'right' }, { key: 'pts', label: 'Points', align: 'right' }], f.map((x) => ({ id: x.epic?.id ?? null, name: clip(x.name, 110), n: x.stories.length, pts: x.points })), { max: Math.min(max, 30) }),
        },
        refs: refsOf(f.filter((x) => x.epic).map((x) => x.epic!)),
      };
    },
  }),
  dataset({
    id: 'backlog.gaps', title: 'Stories missing something',
    describe: 'Stories with no acceptance criteria, stories with no estimate, and stories above 8 points. Params: status = no-acceptance | no-estimate | oversize (default all three); limit (default 30, max 60).',
    available: (s) => storyList(s).length > 0,
    run(s, p) {
      const st = norm(p.status); const max = limitOf(p, 30, 60); const total = storyList(s).length;
      const rows = [{ key: 'noAcceptance', on: 'accept', what: 'no acceptance criteria', l: noAcceptance(s) }, { key: 'noEstimate', on: 'estim', what: 'no estimate', l: noEstimate(s) }, { key: 'oversize', on: 'over', what: 'more than 8 points', l: oversizeStories(s.g) as B[] }];
      const f = rows.some((r) => st.includes(r.on)) ? rows.filter((r) => st.includes(r.on)) : rows;
      return {
        label: `Stories missing something (${f.map((r) => `${r.l.length} with ${r.what}`).join(', ')})`,
        text: f.map((r) => `${r.l.length} of ${total} stories have ${r.what}.${r.l.length ? `\n${rowsText(r.l.map((n) => line(n, gist(s, n))), max, 'stories')}` : ''}`).join('\n'),
        visuals: pick({ numbers: stats(rows.map((r) => ({ label: `Stories with ${r.what}`, value: r.l.length, tone: r.l.length ? 'amber' : 'green' }))), ...Object.fromEntries(f.map((r) => [r.key, r.l.length > 0 && items(r.l.map((n) => asItem(n, clip(gist(s, n), 90))), { title: `Stories with ${r.what}`, max: 15 })])) }),
        refs: refsOf(f.flatMap((r) => r.l)),
      };
    },
  }),
  dataset({
    id: 'backlog.children', title: 'What is inside a backlog item',
    describe: 'What an epic, feature or story contains, at every level below it, with points, and what it sits under. Pick it for "what is in the X epic", "sub-tasks of STO-031". Params: ids (first 3), or q = the name of an epic, feature or story; limit (rows per item, default 60, max 100).',
    available: (s) => s.g.kind('backlog').length > 0,
    run(s, p) {
      const { found, missing } = findIds(s, p.ids); let top = found.filter((n) => n.kind === 'backlog') as B[];
      if (!top.length && p.q) { const pool = s.g.kind<BacklogData>('backlog').filter((n) => level(n) < 4); const hit = bestHits(search(pool, p.q, (n) => ({ head: s.hay(n).head, body: ' ' })), p.q).hits.map((h) => h.item); top = hit.length ? [[...hit].sort((a, b) => level(a) - level(b))[0]] : []; }
      if (!top.length) return none('What is inside a backlog item', missing.length ? missingText(missing) : found.length ? `${found.map((n) => n.id).join(', ')} is not a backlog item.` : p.q ? `No epic, feature or story is called "${clip(p.q, 80)}".` : 'No backlog item was named.');
      const max = limitOf(p, 60, 100); const f = top.slice(0, 3).map((n) => ({ n, below: under(s, n.id), kids: s.g.out(n.id, 'parent').filter((x) => x.kind === 'backlog').sort(byId) as B[], up: s.g.in(n.id, 'parent') }));
      const tree = (id: string, depth: number, seen = new Set<string>()): string[] => (s.g.out(id, 'parent').filter((x) => x.kind === 'backlog' && !seen.has(x.id) && !!seen.add(x.id)).sort(byId) as B[]).flatMap((c) => [`${'  '.repeat(depth)}${c.id} ${clip(c.title, 110)}${level(c) === 3 ? ` (${c.data.estimate ? plural(c.data.estimate.points, 'point') : 'no estimate'})` : ''}`, ...tree(c.id, depth + 1, seen)]);
      return {
        label: `What is inside ${f.map((x) => x.n.id).join(', ')}`,
        text: [missingText(missing), ...f.map((x) => { const st = x.below.filter((n) => level(n) === 3); return `${x.n.id}, ${levelName(s, level(x.n))}: ${x.n.title}${x.up.length ? `. Sits under ${x.up.map((u) => `${u.id} ${u.title}`).join('; ')}` : ''}.\nContains ${x.below.length ? tallyText(grouped(s, x.below, 'level')) : 'nothing'}${st.length ? `, adding up to ${pointsOf(st)} points` : ''}.\n${rowsText(tree(x.n.id, 1), max, 'items')}`; })].filter(Boolean).join('\n'),
        visuals: Object.fromEntries(f.filter((x) => x.kids.length).map((x, i) => [i ? `children${i + 1}` : 'children', items(x.kids.map((k) => { const st = level(k) === 3 ? [k] : under(s, k.id).filter((n) => level(n) === 3); return asItem(k, level(k) < 3 ? `${plural(st.length, 'story', 'stories')}, ${plural(pointsOf(st), 'point')}` : level(k) === 3 ? (k.data.estimate ? plural(k.data.estimate.points, 'point') : 'No estimate') : undefined); }), { title: `Inside ${x.n.id}: ${clip(x.n.title, 90)}`, max: 20 })])),
        refs: refsOf(f.flatMap((x) => [x.n, ...x.kids])),
      };
    },
  }),
];
