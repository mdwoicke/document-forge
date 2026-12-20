// One row per link, with the same facts as the list on the screen. Built from the finished map, so names are already out.
import type { LinkBasis, LinkState, MapItem, MapLink, WaitMap } from '../../../shared/waitmap.ts';
import { localToday } from '../gates/dates.ts';
import { csvField } from '../jira/export.ts';

export const BASIS_WORDS: Record<LinkBasis, string> = {
  source: 'Stated in the source', drafted: 'Drafted by a stage', question: 'Held by a question', suggested: 'Suggested', person: 'Added by a person',
};
const STATE_WORDS: Record<LinkState, string> = { counted: 'Counted', suggested: 'Suggested, not counted', dismissed: 'Dismissed, not counted' };
const KIND_WORDS: Record<MapItem['kind'], string> = { story: 'Story', delivery: 'Dated delivery', party: 'Party', question: 'Question' };
const LANE_WORDS = { sprint: '', 'after-go-live': 'After go-live', 'not-placed': 'Not placed' };
const PLANNED: Partial<Record<NonNullable<MapLink['planned']>, string>> = { 'same-sprint': 'Planned in the same sprint as what it waits on.', before: 'Planned before what it waits on.' };
export const CSV_HEADERS = [
  'Waiting id', 'Waiting', 'Waits on id', 'Waits on', 'Kind', 'Basis', 'State', 'Evidence', 'Document', 'Section', 'Sprint of the waiting story',
  'Sprint of what it waits on', 'Delivery date', 'Slack of the waiting story (sprints)', 'Slack of what it waits on (sprints)', 'Moved since baseline', 'Decided by role', 'Decided on', 'Note',
];
/** Text from a document can start with a character a spreadsheet runs as a formula: a leading apostrophe stops it. */
const safe = (x: string) => (/^[\s]*[=+\-@]|^[\t\r]/.test(x) ? `'${x}` : x);
const sprint = (i?: MapItem) => (i?.kind !== 'story' ? '' : i.sprint ? String(i.sprint) : LANE_WORDS[i.lane ?? 'not-placed']);
const slack = (i?: MapItem) => (i?.slack === undefined ? '' : String(i.slack));
const shownId = (i?: MapItem) => (i?.kind === 'story' || i?.kind === 'question' ? i.id : '');

export function waitMapCsv(m: WaitMap): string {
  const items = new Map(m.items.map((i) => [i.id, i]));
  const moved = (i?: MapItem) => (i?.moved ? `${shownId(i) || i.title}: ${i.moved.from} to ${i.moved.to}` : '');
  const rows = m.links.map((l) => {
    const a = items.get(l.waiting); const b = items.get(l.on);
    const quoted = l.evidence.find((e) => e.docName);
    const confirmed = l.basis === 'suggested' && l.state === 'counted';
    return [
      l.waiting, a?.title ?? '', shownId(b), b?.title ?? '', b ? KIND_WORDS[b.kind] : '',
      confirmed ? 'Suggested, confirmed by a person' : BASIS_WORDS[l.basis], STATE_WORDS[l.state],
      l.evidence.map((e) => e.text).join('\n'), quoted?.docName ?? '', quoted?.section ?? '', sprint(a), sprint(b), b?.date ?? '', slack(a), slack(b),
      !m.baseline ? 'No baseline saved' : [moved(a), moved(b)].filter(Boolean).join('; ') || 'No',
      l.decided?.role ?? '', l.decided ? localToday(new Date(l.decided.at)) : '',
      [l.recheck, ...(l.also ?? []).map((x) => `Also ${x.rule === 'person' ? 'added' : 'suggested, and confirmed'} by a person${x.decided ? ` (${x.decided.role}, ${localToday(new Date(x.decided.at))})` : ''}.`), l.planned && !l.inPlan && l.state === 'counted' ? PLANNED[l.planned] : undefined, l.state === 'dismissed' && l.reason ? `Dismissed because: ${l.reason}` : undefined].filter(Boolean).join(' '),
    ].map(safe);
  });
  return `\uFEFF${[CSV_HEADERS, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n')}\r\n`;
}
