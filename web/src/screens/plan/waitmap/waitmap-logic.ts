// Pure helpers behind Plan > Who waits on whom (WaitMap.tsx and the files beside it): the words and shapes for each
// kind of link and alert, the index over items and links, the counts of the waiting board, the neighbourhood of one item,
// and the filters, sorting and paging of the list. Nothing here works out slack, go-live or a slip: those come
// from the server as they are (shared/waitmap.ts).
import type {
  AlertSummary, BaselineInfo, ItemKind, LinkBasis, LinkEvidence, LinkRule, MapGroup, MapItem, MapLink, SlipAlert, SlipKind, WaitMap,
} from '../../../../../shared/waitmap.ts';

export type Lens = 'epic' | 'system';
export type ViewMode = 'map' | 'list';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const an = (role: string) => `${/^[aeiou]/i.test(role) ? 'an' : 'a'} ${role}`;
const collator = new Intl.Collator('en', { numeric: true });
export const byName = (a: string, b: string) => collator.compare(a, b);

/** "3 Dec 2026". A plain date is that day everywhere; a moment is the day on this computer's clock. Other text comes back as written. */
export function dayText(iso?: string, year = true): string {
  if (!iso) return 'Not recorded';
  const t = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(t.getTime())) return iso;
  return t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), ...(iso.length === 10 ? { timeZone: 'UTC' } : {}) });
}
/** "14:02" on this computer's clock. */
export function clockText(iso: string): string {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? 'Not known' : t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

// ---------- words and shapes ----------
export interface Mark { shape: string; word: string; meaning: string }
export const BASIS: Record<LinkBasis, Mark> = {
  source: { shape: '■', word: 'Stated in the source', meaning: 'A sentence in the source documents, or a requirement taken from one, says so. It is quoted.' },
  drafted: { shape: '□', word: 'Drafted by a stage', meaning: 'A stage of this app wrote it, for example the backlog stage. No source sentence states it.' },
  question: { shape: '?', word: 'Held by a question', meaning: 'The plan holds the story until a blocking question is answered or its assumption is confirmed.' },
  suggested: { shape: '◌', word: 'Suggested', meaning: 'Worked out by a rule. It is not counted and never raises an alert until a person confirms it.' },
  person: { shape: '+', word: 'Added by a person', meaning: 'Someone on the project added it and gave a reason.' },
};
/** A confirmed suggestion keeps where it came from, so the words say both. */
export const basisWord = (l: Pick<MapLink, 'basis' | 'state'>) => (l.basis === 'suggested' && l.state === 'counted' ? 'Suggested, then confirmed' : BASIS[l.basis].word);

export const STATE_WORD: Record<MapLink['state'], string> = { counted: 'Counted', suggested: 'Suggestion, not counted', dismissed: 'Dismissed' };

export const SLIP: Record<SlipKind, Mark> = {
  'story-later': { shape: '»', word: 'Story moved later', meaning: 'The sprint forecast has a story that others wait on finishing later than when the plan was saved, and that matters to what waits on it.' },
  'delivery-later': { shape: '▷', word: 'Delivery moved later', meaning: 'A dated delivery that work waits on has a later date than when the plan was saved.' },
  'jira-due-later': { shape: '◷', word: 'Due date in Jira moved later', meaning: 'The due date in Jira is later than it was when the plan was saved.' },
  'jira-due-after-sprint': { shape: '◑', word: 'Due in Jira after its sprint ends', meaning: 'The due date in Jira is after the end of the sprint the story is forecast in.' },
  'jira-not-done': { shape: '○', word: 'Not done in Jira after its sprint', meaning: 'The sprint the story was forecast in is over and Jira did not say Done when it was last read.' },
  'question-hold-new': { shape: '?', word: 'A question now holds it', meaning: 'A blocking question holds a story that others wait on, and did not when the plan was saved.' },
  'question-past-safe-date': { shape: '!', word: 'Question past its safe date', meaning: 'The latest date an answer could arrive without moving go-live has passed.' },
  'calendar-changed': { shape: '▦', word: 'Sprint calendar changed', meaning: 'The sprint start date or length is different from the saved plan. The alert says what that does to the sprints other work waits on.' },
};

const RULES: Record<LinkRule, string> = {
  'depends-on': 'Backlog dependency', 'dated-delivery': 'Dated delivery', 'raid-dependency': 'Dependency with no date', obligation: 'Obligation on another party',
  'question-hold': 'Question that holds work', 'component-order': 'Order of the components', 'interface-party': 'Interface with another party',
  'requirement-reference': 'One requirement names another', person: 'Added by a person',
};
export const ruleWord = (r: LinkRule) => RULES[r] ?? r;

/** For headings over more than one kind of party. A role may well be inside the project, so it is never called outside. */
export const ANY_PARTY = 'Organisation, system or role';
const KIND_WORD: Record<ItemKind, string> = { story: 'Story', delivery: 'Delivery', party: ANY_PARTY, question: 'Question' };
const PARTY_WORD: Record<NonNullable<MapItem['partyKind']>, string> = { organisation: 'Outside organisation', system: 'Other system', role: 'Role', 'not-named': 'Owner not named' };
export const kindWord = (i: Pick<MapItem, 'kind' | 'partyKind'>) => (i.kind === 'party' && i.partyKind ? PARTY_WORD[i.partyKind] : KIND_WORD[i.kind]);
/** The word for a group: what kind of party it is, read from the party in it. */
export function groupWord(g: Pick<MapGroup, 'id' | 'kind' | 'lens'>, items: MapItem[]): string {
  if (g.kind === 'stories') return '';
  if (g.kind !== 'party') return g.kind === 'deliveries' ? 'Deliveries' : 'Questions';
  const p = items.find((i) => i.kind === 'party' && i.group[g.lens] === g.id);
  return p ? kindWord(p) : ANY_PARTY;
}

/** "Sprint 3", "After go-live" or "Not placed in a sprint". */
export function sprintText(i: Pick<MapItem, 'sprint' | 'lane'>): string {
  if (i.sprint !== undefined && i.sprint !== null) return `Sprint ${i.sprint}`;
  return i.lane === 'after-go-live' ? 'After go-live' : 'Not placed in a sprint';
}
/** Slack as the plan gives it. Undefined means the plan has none to give, which is not the same as 0. */
export function slackText(i: Pick<MapItem, 'kind' | 'slack' | 'sprint'>): string {
  if (i.kind !== 'story') return '';
  if (i.slack === undefined) return i.sprint === undefined || i.sprint === null ? '' : 'slack not known';
  return i.slack === 0 ? 'no slack' : `${plural(i.slack, 'sprint')} of slack`;
}
/** The facts under an item's title. */
export function itemMeta(i: MapItem): string[] {
  if (i.kind === 'story') return [sprintText(i), slackText(i), i.points ? plural(i.points, 'story point') : 'no estimate'].filter(Boolean);
  if (i.kind === 'delivery') return [i.date ? `Due ${dayText(i.date)}` : 'No date', i.party ? `from ${i.party}` : 'party not named'];
  if (i.kind === 'party') return [kindWord(i)];
  return [i.questionState === 'assumed' ? 'Assumption to confirm' : 'Open question', i.role ? `for ${i.role}` : 'no role named'];
}

export const PLANNED_WORD: Partial<Record<NonNullable<MapLink['planned']>, string>> = {
  before: 'Sprint forecast puts it before what it waits on', 'same-sprint': 'Sprint forecast puts it in the same sprint as what it waits on',
};

/**
 * What to say when the plan puts the two ends the wrong way round. A backlog dependency inside one sprint is how the
 * planner works, so it says nothing; a link the planner does not read is worth a look even then.
 */
export function plannedProblem(l: Pick<MapLink, 'state' | 'planned' | 'inPlan'>): string {
  if (l.state !== 'counted' || !l.planned || (l.inPlan && l.planned === 'same-sprint')) return '';
  return PLANNED_WORD[l.planned] ?? '';
}

/** "Confirmed by a reviewer on 19 Dec 2026". A role, never a name. */
export function decidedText(l: Pick<MapLink, 'decided'>): string {
  if (!l.decided) return '';
  const what = { confirm: 'Confirmed', dismiss: 'Dismissed', add: 'Added' }[l.decided.action];
  return `${what} by ${an(l.decided.role)} on ${dayText(l.decided.at)}`;
}
/** The same pair told another way: "Also added by a person, reviewer, 19 Dec 2026". */
type Also = NonNullable<MapLink['also']>[number];
export function alsoText(a: Also): string {
  const who = a.decided ? `, ${a.decided.role}, ${dayText(a.decided.at)}` : '';
  return a.rule === 'person' ? `Also added by a person${who}` : `Also suggested (${ruleWord(a.rule).toLowerCase()}) and confirmed by a person${who}`;
}
export const baselineText = (b: BaselineInfo) => `Compared with the plan saved on ${dayText(b.savedAt)} by ${an(b.savedRole)}`;

/** The evidence text in pieces; the strong piece is the phrase the rule read. */
export function evidenceParts(e: Pick<LinkEvidence, 'text' | 'mark'>): { text: string; strong: boolean }[] {
  const [a, b] = e.mark ?? [0, 0];
  if (!(a >= 0 && b > a && b <= e.text.length)) return [{ text: e.text, strong: false }];
  return [{ text: e.text.slice(0, a), strong: false }, { text: e.text.slice(a, b), strong: true }, { text: e.text.slice(b), strong: false }].filter((p) => p.text);
}
/** "Interface specification, Daily files" */
export const evidenceWhere = (e: LinkEvidence) => [e.docName, e.section].filter(Boolean).join(', ');

// ---------- alerts ----------
/** What an acknowledgement promises, word for word as the server says it. It is shown where a person acknowledges, so it is taken out of the notes. */
export const ACK_RULE = 'An acknowledgement stands while the item stays where it was acknowledged and the same work waits on it. It opens again when it moves to another sprint or date, or when more work starts to wait on it.';
const ACK_NOTE = 'An acknowledgement stands';
export const ackRule = (m: Pick<WaitMap, 'notes'>) => m.notes.find((n) => n.startsWith(ACK_NOTE)) ?? ACK_RULE;
/** The notes left to show at the end: the first visit and the acknowledgement rule are said where they matter. */
export const restNotes = (m: Pick<WaitMap, 'notes' | 'baseline'>) => m.notes.filter((n) => !n.startsWith(ACK_NOTE) && (!!m.baseline || !n.startsWith('No baseline has been saved')));
export const openAlerts = (m: Pick<WaitMap, 'alerts'>) => m.alerts.filter((a) => !a.ack);
export const ackedAlerts = (m: Pick<WaitMap, 'alerts'>) => m.alerts.filter((a) => a.ack);
/** What the badge and the Home line count. No baseline means nothing was compared, so nothing is said. */
export const slipCount = (s?: AlertSummary) => (s?.baseline ? s.open : 0);
export const badgeLabel = (n: number) => `${plural(n, 'thing')} other work waits on ${n === 1 ? 'has' : 'have'} moved`;
export function noticeText(s?: AlertSummary): string {
  const n = slipCount(s);
  return n && s?.baseline ? `Since the plan was saved on ${dayText(s.baseline.savedAt, false)}, ${plural(n, 'thing')} that other work waits on ${n === 1 ? 'has' : 'have'} moved.` : '';
}
/** "sprint 3 then, sprint 5 now" for a waiting story; nothing when the sprints are not known. */
export function waiterSprints(w: SlipAlert['waiting'][number]): string {
  const name = (s: number | null) => (s === null ? 'not in a sprint' : `sprint ${s}`);
  if (w.sprintNow === undefined) return '';
  if (w.sprintThen === undefined) return `${name(w.sprintNow)} now`;
  return w.sprintThen === w.sprintNow ? `still ${name(w.sprintNow)}` : `${name(w.sprintThen)} then, ${name(w.sprintNow)} now`;
}

// ---------- index ----------
export interface MapIndex {
  item: Map<string, MapItem>;
  /** Links where the item is the one that waits, and links where others wait on it. Dismissed ones are left out. */
  waitsOn: Map<string, MapLink[]>; waitedOnBy: Map<string, MapLink[]>;
}
export function indexMap(m: Pick<WaitMap, 'items' | 'links'>): MapIndex {
  const ix: MapIndex = { item: new Map(m.items.map((i) => [i.id, i])), waitsOn: new Map(), waitedOnBy: new Map() };
  const push = (to: Map<string, MapLink[]>, k: string, l: MapLink) => { const a = to.get(k); if (a) a.push(l); else to.set(k, [l]); };
  for (const l of m.links) if (l.state !== 'dismissed') { push(ix.waitsOn, l.waiting, l); push(ix.waitedOnBy, l.on, l); }
  return ix;
}
export type Dir = 'waitsOn' | 'waitedOnBy';
export const otherEnd = (l: MapLink, dir: Dir) => (dir === 'waitsOn' ? l.on : l.waiting);
/** Distinct items one step away through counted links. */
export function neighbours(ix: MapIndex, id: string, dir: Dir): string[] {
  return [...new Set((ix[dir].get(id) ?? []).filter((l) => l.state === 'counted').map((l) => otherEnd(l, dir)))];
}
/** Order for a list of items: what is planned first comes first, then by kind and id. */
export function byPlan(ix: MapIndex) {
  const order: Record<ItemKind, number> = { question: 0, delivery: 1, party: 2, story: 3 };
  return (a: string, b: string) => {
    const x = ix.item.get(a), y = ix.item.get(b);
    const kind = (order[x?.kind ?? 'story']) - (order[y?.kind ?? 'story']);
    return kind || (x?.sprint ?? 999) - (y?.sprint ?? 999) || byName(a, b);
  };
}
/** The items around one item, step by step through counted links. An item is listed at its nearest step only. */
export function levels(ix: MapIndex, id: string, dir: Dir, depth: number): string[][] {
  const seen = new Set([id]); const out: string[][] = [];
  let edge = [id];
  for (let k = 0; k < depth && edge.length; k++) {
    const next: string[] = [];
    for (const a of edge) for (const b of neighbours(ix, a, dir)) if (!seen.has(b)) { seen.add(b); next.push(b); }
    if (next.length) out.push(next.sort(byPlan(ix)));
    edge = next;
  }
  return out;
}

// ---------- groups ----------
export const groupOf = (i: MapItem, lens: Lens) => i.group[lens];
export interface OpenGroup { own: string[]; unlinked: string[]; before: string[]; after: string[]; suggested: MapLink[] }
/** One group opened: its own items, what they wait on outside it, and what outside it waits on them. */
export function openGroup(m: WaitMap, ix: MapIndex, lens: Lens, group: string): OpenGroup {
  const mine = m.items.filter((i) => groupOf(i, lens) === group).map((i) => i.id);
  const inside = new Set(mine);
  const outside = (dir: Dir) => [...new Set(mine.flatMap((id) => neighbours(ix, id, dir)).filter((id) => !inside.has(id)))].sort(byPlan(ix));
  const linked = (id: string) => neighbours(ix, id, 'waitsOn').length + neighbours(ix, id, 'waitedOnBy').length > 0;
  const own = [...mine].sort(byPlan(ix));
  return {
    own: own.filter(linked), unlinked: own.filter((id) => !linked(id)), before: outside('waitsOn'), after: outside('waitedOnBy'),
    suggested: m.links.filter((l) => l.state === 'suggested' && (inside.has(l.waiting) || inside.has(l.on))),
  };
}

// ---------- the waiting board ----------
// What holds up the most work, and what each epic or system waits for. Every count is of different items one counted link
// away: no link is followed further, and suggested and dismissed links are in no count.
const countedOf = (ix: MapIndex, id: string, dir: Dir) => (ix[dir].get(id) ?? []).filter((l) => l.state === 'counted');
/** Stories that name no epic or no system sit in a group of their own, which is not an epic or a system. */
const unnamed = (group: string) => group.endsWith(':none');

/** One thing that other work waits on. `groups`: in how many epics or systems. `stories`: everything that waits on it is a story. */
export interface HoldRow { id: string; waiting: number; groups: number; stories: boolean }
export function holdUps(m: WaitMap, ix: MapIndex, lens: Lens): HoldRow[] {
  const order = byPlan(ix);
  return m.items.flatMap((i): HoldRow[] => {
    const by = neighbours(ix, i.id, 'waitedOnBy');
    if (!by.length) return [];
    const stories = by.flatMap((id) => { const w = ix.item.get(id); return w?.kind === 'story' ? [w] : []; });
    return [{ id: i.id, waiting: by.length, groups: new Set(stories.map((w) => groupOf(w, lens)).filter((g) => !unnamed(g))).size, stories: stories.length === by.length }];
  }).sort((a, b) => b.waiting - a.waiting || order(a.id, b.id));
}

const KIND_ORDER: Record<MapGroup['kind'], number> = { questions: 0, deliveries: 1, party: 2, stories: 3 };
/** One group that the stories of a card wait on. `own`: it is the card's own group. `title`: the words of the line. `movedLater`: something they wait on in it has moved later. */
export interface WorkLine { on: string; kind: MapGroup['kind']; own: boolean; title: string; stories: number; items: { id: string; stories: number }[]; movedLater: boolean }
/** One card. `free`: stories that wait on nothing. `suggested`: the suggestions a reader finds when the group is opened. */
export interface WorkRow { group: MapGroup; stories: number; free: number; lines: WorkLine[]; suggested: number }
export function workRows(m: WaitMap, ix: MapIndex, lens: Lens): WorkRow[] {
  const groups = new Map(m.groups.filter((g) => g.lens === lens).map((g) => [g.id, g]));
  const order = byPlan(ix);
  return [...groups.values()].filter((g) => g.kind === 'stories').map((group) => {
    const mine = m.items.filter((i) => i.kind === 'story' && groupOf(i, lens) === group.id);
    // the group waited on -> the item waited on -> the stories of this card that wait on it
    const found = new Map<string, Map<string, Set<string>>>();
    let free = 0;
    for (const i of mine) {
      const links = countedOf(ix, i.id, 'waitsOn');
      if (!links.length) free++;
      for (const l of links) {
        const on = ix.item.get(l.on);
        if (!on) continue;
        const items = found.get(groupOf(on, lens)) ?? new Map<string, Set<string>>();
        found.set(groupOf(on, lens), items.set(l.on, (items.get(l.on) ?? new Set()).add(i.id)));
      }
    }
    const lines = [...found].flatMap(([id, at]): WorkLine[] => {
      const on = groups.get(id);
      if (!on) return [];
      const items = [...at].map(([item, by]) => ({ id: item, stories: by.size })).sort((a, b) => b.stories - a.stories || order(a.id, b.id));
      const own = id === group.id;
      return [{ on: id, kind: on.kind, own, title: lineTitle(on, own, items.length, lens, m.items), stories: new Set([...at.values()].flatMap((by) => [...by])).size, items, movedLater: items.some((x) => ix.item.get(x.id)?.moved?.later) }];
    }).sort((a, b) => Number(a.own) - Number(b.own) || b.stories - a.stories || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || byName(a.title, b.title));
    return { group, stories: mine.length, free, lines, suggested: openGroup(m, ix, lens, group.id).suggested.length };
  });
}
/**
 * The cards in two columns, about equally tall while every line is closed: the first cards go left and the rest right, so
 * the order still runs top to bottom, left then right. It depends on the cards alone, never on what is open, so a card
 * stays in its column. `shown` is how many lines a card shows before its other lines are asked for.
 */
export function dealCards<T extends Pick<WorkRow, 'lines' | 'suggested'>>(rows: T[], shown = Infinity): T[][] {
  // in lines of text: the title, the number of stories, the stories that wait on nothing and the space around a card
  const tall = rows.map((w) => 4 + Math.min(shown, w.lines.length) + (w.lines.length > shown ? 1 : 0) + (w.suggested ? 1 : 0));
  const all = tall.reduce((n, h) => n + h, 0);
  let cut = 0; let left = 0; let least = Infinity;
  tall.forEach((h, k) => { left += h; const off = Math.abs(all - 2 * left); if (off <= least) { least = off; cut = k + 1; } });
  return [rows.slice(0, cut), rows.slice(cut)].filter((c) => c.length > 0);
}
function lineTitle(on: MapGroup, own: boolean, items: number, lens: Lens, all: MapItem[]): string {
  if (on.kind === 'questions') return `Answers to ${plural(items, 'question')}`;
  if (on.kind === 'deliveries') return on.title;
  if (on.kind === 'party') { const word = groupWord(on, all); return word === on.title ? word : `${word}: ${on.title}`; }
  if (unnamed(on.id)) return `${own ? 'Waiting on other stories' : 'Stories'} with ${lens === 'epic' ? 'no epic' : 'no system named'}`;
  if (own) return `Waiting on other stories in this same ${lens}`;
  return lens === 'epic' ? `Stories in the epic: ${on.title}` : `Stories built in the system: ${on.title}`;
}

/** The shape in front of what is waited on. The word beside it says the same. */
export const KIND_SHAPE: Record<ItemKind, string> = { question: '?', party: '◆', delivery: '▷', story: '▣' };
export const lineShape = (l: Pick<WorkLine, 'kind'>) => KIND_SHAPE[({ questions: 'question', party: 'party', deliveries: 'delivery', stories: 'story' } as const)[l.kind]];

/** The panel near the top of the page: what moved, what holds up the most and what to do next, from figures the page already has. */
export interface InShort { moved: { text: string; alerts: boolean }; most?: { text: string; item: string }; next?: { text: string; question?: string } }
export function inShort(m: WaitMap, ix: MapIndex, holds: HoldRow[]): InShort {
  const open = m.baseline ? openAlerts(m).length : 0;
  const day = m.baseline && dayText(m.baseline.savedAt);
  const moved = { alerts: open > 0, text: !day ? 'Nothing is compared yet: no baseline has been saved.'
    : open ? `${badgeLabel(open)} since the plan was saved on ${day}.` : `Nothing that other work waits on has moved since the plan was saved on ${day}.` };
  const top = holds[0]; const i = top && ix.item.get(top.id);
  if (!i) return { moved };
  return {
    moved, most: { item: i.id, text: `The most work waits on ${namedInText(i)}: ${top.stories ? plural(top.waiting, 'story', 'stories') : plural(top.waiting, 'item')}.` },
    next: open ? { text: 'Next: read the alerts first. Each one says who waits and what to do.' } : nextStep(i),
  };
}
function namedInText(i: MapItem): string {
  if (i.kind === 'story' || i.kind === 'question') return `the ${i.kind} ${i.id}`;
  if (i.kind === 'delivery') return `the delivery ${i.title}`;
  return i.partyKind === 'not-named' ? 'something whose owner is not named' : `${i.title} (${kindWord(i).toLowerCase()})`;
}
function nextStep(i: MapItem): NonNullable<InShort['next']> {
  if (i.kind === 'question') return { text: `Next: get ${i.id} answered, or its assumption confirmed.`, question: i.id };
  if (i.kind === 'party') return { text: i.partyKind === 'not-named' ? 'Next: find out who owns it. The sources do not name an owner.' : `Next: ask ${i.title} when this will be ready. No date is recorded for it.` };
  if (i.kind === 'delivery') return { text: i.date ? `Next: check that ${i.title} is still due on ${dayText(i.date)}.` : `Next: ask when ${i.title} is due. No date is recorded for it.` };
  const sprint = sprintText(i); const slack = slackText(i);
  const when = sprint === 'Not placed in a sprint' ? 'not placed in a sprint' : `forecast ${sprint === 'After go-live' ? 'after go-live' : `in ${sprint.toLowerCase()}`}`;
  return { text: `Next: keep ${i.id} on time. It is ${when}${slack ? `, ${slack}` : ''}.` };
}

// ---------- the list ----------
export interface Filters { text: string; group: string; basis: LinkBasis | 'all'; state: MapLink['state'] | 'all'; movedOnly: boolean }
export const NO_FILTERS: Filters = { text: '', group: 'all', basis: 'all', state: 'all', movedOnly: false };
export type SortBy = 'waiting' | 'on' | 'sprint';
export const PAGE = 50;

export function filterLinks(m: Pick<WaitMap, 'links'>, ix: MapIndex, lens: Lens, f: Filters): MapLink[] {
  const words = f.text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return m.links.filter((l) => {
    const a = ix.item.get(l.waiting), b = ix.item.get(l.on);
    if (f.basis !== 'all' && l.basis !== f.basis && !l.also?.some((a) => (a.rule === 'person' ? 'person' : 'suggested') === f.basis)) return false;
    if (f.state !== 'all' && l.state !== f.state) return false;
    if (f.group !== 'all' && !(a && groupOf(a, lens) === f.group) && !(b && groupOf(b, lens) === f.group)) return false;
    if (f.movedOnly && !a?.moved && !b?.moved) return false;
    if (!words.length) return true;
    const hay = `${l.waiting} ${a?.title ?? ''} ${l.on} ${b?.title ?? ''} ${l.reason ?? ''} ${l.evidence.map((e) => e.text).join(' ')}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
export function sortLinks(links: MapLink[], ix: MapIndex, by: SortBy): MapLink[] {
  const sprint = (id: string) => ix.item.get(id)?.sprint ?? 999;
  return [...links].sort((a, b) =>
    (by === 'sprint' ? sprint(a.waiting) - sprint(b.waiting) : by === 'on' ? byName(a.on, b.on) : 0) || byName(a.waiting, b.waiting) || byName(a.on, b.on) || byName(a.id, b.id));
}
/** One page of rows; a page past the end falls back to the last one. */
export function pageOf<T>(rows: T[], page: number, size = PAGE): { rows: T[]; page: number; pages: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(Math.max(0, page), pages - 1);
  return { rows: rows.slice(p * size, (p + 1) * size), page: p, pages, from: rows.length ? p * size + 1 : 0, to: Math.min(rows.length, (p + 1) * size) };
}

// ---------- what a person can do with a link ----------
export interface LinkActions {
  confirm?: boolean; dismiss?: boolean; reopen?: boolean; remove?: boolean; changeDate?: boolean; addToBacklog?: boolean;
  /** For a link that is not decided here: the place it is changed, and the words for the link to it. */
  elsewhere?: { to: string; text: string };
}
export function linkActions(l: MapLink, on: MapItem | undefined, may: { decide: boolean; edit: boolean }): LinkActions {
  const a: LinkActions = {};
  if (may.decide) {
    if (l.state === 'suggested') { a.confirm = true; a.dismiss = true; }
    else if (l.state === 'dismissed') a.reopen = true;
    else if (l.rule === 'person') { a.remove = true; if (on?.kind === 'delivery') a.changeDate = true; }
    else if (l.basis === 'suggested') a.reopen = true;
  }
  if (may.edit && l.state === 'counted' && !l.inPlan && on?.kind === 'story' && (l.planned === 'before' || l.planned === 'same-sprint')) a.addToBacklog = true;
  if (l.state === 'counted' && l.basis !== 'suggested' && l.basis !== 'person') a.elsewhere = elsewhere(l);
  return a;
}
function elsewhere(l: MapLink): LinkActions['elsewhere'] {
  if (l.rule === 'depends-on') return { to: 'backlog', text: 'Change it on the Backlog screen' };
  if (l.rule === 'dated-delivery' || l.rule === 'raid-dependency') return { to: 'plan?tab=raid', text: 'Change it in the RAID log' };
  if (l.rule === 'question-hold') return { to: `questions?item=${encodeURIComponent(l.on)}`, text: 'See the question' };
  return { to: 'understand', text: 'Change it on the Understand screen' };
}

/** Suggestions by rule and by what is waited on, biggest first, so they can be read and confirmed together. */
export interface SuggestionGroup { key: string; rule: LinkRule; on: string; links: MapLink[] }
export function suggestionGroups(m: Pick<WaitMap, 'links'>): SuggestionGroup[] {
  const out = new Map<string, SuggestionGroup>();
  for (const l of m.links) {
    if (l.state !== 'suggested') continue;
    const key = `${l.rule}|${l.on}`;
    const g = out.get(key);
    if (g) g.links.push(l); else out.set(key, { key, rule: l.rule, on: l.on, links: [l] });
  }
  return [...out.values()].sort((a, b) => byName(a.rule, b.rule) || b.links.length - a.links.length || byName(a.on, b.on));
}

// ---------- typed input ----------
/** The story typed or picked: "STO-002" or "STO-002 Encrypt resident data". */
export function findStory(m: Pick<WaitMap, 'items'>, text: string): MapItem | undefined {
  const id = text.trim().split(/\s+/)[0]?.toUpperCase();
  return id ? m.items.find((i) => i.kind === 'story' && i.id.toUpperCase() === id) : undefined;
}
/** A date the server takes: a real day from 2000 to 2100. */
export const inRange = (v: string) => isDay(v) && v >= '2000-01-01' && v <= '2100-12-31';
const named = (v: string) => v.trim().length >= 2 && /[\p{L}\p{N}]/u.test(v);
/** The field of the Add a link dialog that a refusal is about. The general refusal names every rule, so what was typed decides. */
export function refusedField(message: string | undefined, kind: 'story' | 'party' | 'delivery', typed: { label?: string; date?: string } = {}): 'story' | 'party' | 'label' | 'date' | 'other' | undefined {
  if (!message) return undefined;
  if (kind === 'story') return 'story';
  if (/never a person/i.test(message)) return 'party';
  if (kind === 'party') return /already/.test(message) ? 'other' : 'party';
  if (/with the date/.test(message) && !message.startsWith('Say which') || (typed.date && !inRange(typed.date))) return 'date';
  if (/already/.test(message)) return 'other';
  return named(typed.label ?? '') ? 'party' : 'label';
}
/** A real calendar day as YYYY-MM-DD. */
export function isDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === v;
}

/** Changes when the plan this page reads from may have changed: a stage ran or was approved, or the sprint settings were saved. */
export function planSignature(key: string | undefined, settings: unknown, stages: { stage: string; state: string; lastRunId?: string; approvedAt?: string; counts?: Record<string, number> }[]): string | undefined {
  if (!key || !settings || !stages.length) return undefined;
  return JSON.stringify([key, settings, stages.map((s) => [s.stage, s.state, s.lastRunId, s.approvedAt, s.counts])]);
}
export const isFiltered = (f: Filters) => !!f.text.trim() || f.group !== 'all' || f.basis !== 'all' || f.state !== 'all' || f.movedOnly;
