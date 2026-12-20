// Pure helpers behind Plan > Who waits on whom: words, the index, one item's surroundings, the waiting board,
// the list's filters and pages, what a person may do with a link, and the alert count everyone shares.
import { describe, expect, it } from 'vitest';
import type { MapGroup, MapItem, MapLink, SlipAlert, WaitMap } from '../../shared/waitmap.ts';
import {
  BASIS, badgeLabel, baselineText, basisWord, dayText, dealCards, decidedText, evidenceParts, filterLinks, findStory, holdUps, indexMap, isDay, inShort, isFiltered, itemMeta, levels,
  lineShape, linkActions, NO_FILTERS, noticeText, openAlerts, openGroup, pageOf, plannedProblem, refusedField, restNotes, ackRule, ACK_RULE, alsoText, groupWord, kindWord, planSignature, SLIP, slackText, slipCount, sortLinks, suggestionGroups, waiterSprints, workRows, type HoldRow, type WorkLine,
} from '../../web/src/screens/plan/waitmap/waitmap-logic.ts';

const item = (id: string, group: string, extra: Partial<MapItem> = {}): MapItem => ({ id, kind: 'story', title: `Title ${id}`, group: { epic: group, system: 'sys' }, sprint: 1, lane: 'sprint', upstream: false, ...extra });
const link = (waiting: string, on: string, extra: Partial<MapLink> = {}): MapLink => ({
  id: `depends-on:${waiting}>${on}`, waiting, on, rule: 'depends-on', basis: 'drafted', state: 'counted', evidence: [{ kind: 'backlog', text: 'Drafted' }], inPlan: true, ...extra,
});
const group = (id: string, kind: MapGroup['kind'] = 'stories'): MapGroup => ({ id, lens: 'epic', kind, title: id, items: 1, alerts: 0 });
const suggested = { basis: 'suggested', state: 'suggested', rule: 'component-order', inPlan: false } as const;
const map = (items: MapItem[], links: MapLink[]) => ({ items, links }) as unknown as WaitMap;

describe('words', () => {
  it('gives every basis and every alert kind a shape and a word of its own', () => {
    for (const set of [BASIS, SLIP]) {
      const marks = Object.values(set);
      expect(new Set(marks.map((m) => m.shape)).size).toBe(marks.length);
      expect(new Set(marks.map((m) => m.word)).size).toBe(marks.length);
    }
    expect(basisWord({ basis: 'suggested', state: 'suggested' })).toBe('Suggested');
    expect(basisWord({ basis: 'suggested', state: 'counted' })).toBe('Suggested, then confirmed');
  });
  it('never turns a missing figure into a 0', () => {
    expect(slackText({ kind: 'story', sprint: 2 })).toBe('slack not known');
    expect(slackText({ kind: 'story', sprint: 2, slack: 0 })).toBe('no slack');
    expect(slackText({ kind: 'story', sprint: 2, slack: 1 })).toBe('1 sprint of slack');
    expect(slackText({ kind: 'story', sprint: null })).toBe('');
    expect(itemMeta(item('A', 'g', { slack: 2, points: 0 }))).toEqual(['Sprint 1', '2 sprints of slack', 'no estimate']);
    expect(itemMeta(item('A', 'g', { sprint: null, lane: 'after-go-live', points: 3 }))).toEqual(['After go-live', '3 story points']);
    expect(itemMeta(item('D', 'g', { kind: 'delivery' }))).toEqual(['No date', 'party not named']);
    expect(itemMeta(item('Q', 'g', { kind: 'question', questionState: 'assumed', role: 'Privacy officer' }))).toEqual(['Assumption to confirm', 'for Privacy officer']);
  });
  it('writes a plain date as that day, a moment as the day on this clock, and leaves other text alone', () => {
    expect(dayText('2026-12-03')).toBe('3 Dec 2026');
    expect(dayText(new Date(2026, 11, 3, 23, 30).toISOString(), false)).toBe('3 Dec');
    expect(dayText('mid January')).toBe('mid January');
    expect(dayText()).toBe('Not recorded');
    expect(isDay('2027-02-28')).toBe(true);
    expect(isDay('2027-02-30')).toBe(false);
    expect(isDay('')).toBe(false);
  });
  it('names the kind of party, and never calls a role outside', () => {
    const party = (partyKind?: MapItem['partyKind']) => item('P', 'p', { kind: 'party', partyKind });
    expect((['organisation', 'system', 'role', 'not-named', undefined] as const).map((k) => kindWord(party(k)))).toEqual(['Outside organisation', 'Other system', 'Role', 'Owner not named', 'Organisation, system or role']);
    expect(groupWord(group('p', 'party'), [party('role')])).toBe('Role');
    expect(groupWord(group('p', 'party'), [])).toBe('Organisation, system or role');
    expect(groupWord(group('q', 'questions'), [])).toBe('Questions');
    expect(groupWord(group('e'), [])).toBe('');
  });
  it('says the acknowledgement rule where it is needed and not again in the notes', () => {
    const notes = ['No baseline has been saved, so there is nothing to compare with yet.', ACK_RULE, 'Something else.'];
    expect(ackRule({ notes })).toBe(ACK_RULE);
    expect(ackRule({ notes: [] })).toBe(ACK_RULE);
    expect(restNotes({ notes })).toEqual(['Something else.']);
  });
  it('puts a refusal beside the field it is about', () => {
    expect(refusedField(undefined, 'party')).toBeUndefined();
    const general = 'Say which story waits, what it waits on (a story, a party, or a delivery with a real date from 2000 to 2100) and why. A name needs at least one letter or digit.';
    expect(refusedField('Name an organisation, a system or a role, never a person.', 'delivery')).toBe('party');
    expect(refusedField('That delivery is already on the map with the date 2027-01-08.', 'delivery', { label: 'Codes', date: '2027-02-01' })).toBe('date');
    expect(refusedField(general, 'delivery', { label: 'Codes', date: '1999-01-01' })).toBe('date');
    expect(refusedField(general, 'delivery', { label: '--', date: '2027-02-01' })).toBe('label');
    expect(refusedField(general, 'delivery', { label: 'Codes', date: '2027-02-01' })).toBe('party');
    expect(refusedField(general, 'party')).toBe('party');
    expect(refusedField('STO-1 already waits on STO-2, so this link would make a circle.', 'story')).toBe('story');
    expect(refusedField('STO-1 already waits on it on this map.', 'party')).toBe('other');
  });
  it('names the role that decided, and the phrase a rule read', () => {
    expect(decidedText(link('A', 'B', { decided: { role: 'author', at: '2026-12-19T12:00:00.000Z', action: 'add' } }))).toBe('Added by an author on 19 Dec 2026');
    expect(baselineText({ id: 'b', savedAt: '2026-12-03T10:00:00.000Z', savedRole: 'admin' })).toBe('Compared with the plan saved on 3 Dec 2026 by an admin');
    expect(evidenceParts({ text: 'Load after validation', mark: [5, 10] })).toEqual([{ text: 'Load ', strong: false }, { text: 'after', strong: true }, { text: ' validation', strong: false }]);
    expect(evidenceParts({ text: 'Load', mark: [2, 40] })).toEqual([{ text: 'Load', strong: false }]);
  });
  it('says where a waiting story was and is', () => {
    const w = { id: 'A', title: 'A', kind: 'story' as const, groups: [] };
    expect(waiterSprints({ ...w, sprintThen: 3, sprintNow: 4 })).toBe('sprint 3 then, sprint 4 now');
    expect(waiterSprints({ ...w, sprintThen: 3, sprintNow: 3 })).toBe('still sprint 3');
    expect(waiterSprints({ ...w, sprintThen: 3, sprintNow: null })).toBe('sprint 3 then, not in a sprint now');
    expect(waiterSprints({ ...w, sprintNow: 2 })).toBe('sprint 2 now');
    expect(waiterSprints(w)).toBe('');
  });
});

describe('the shared count', () => {
  const baseline = { id: 'b', savedAt: '2026-12-03T10:00:00.000Z', savedRole: 'author' };
  it('is 0 and silent before it is known and before a baseline', () => {
    expect(slipCount(undefined)).toBe(0);
    expect(slipCount({ open: 4, acknowledged: 0, kinds: {} })).toBe(0);
    expect(noticeText({ open: 4, acknowledged: 0, kinds: {} })).toBe('');
    expect(noticeText({ baseline, open: 0, acknowledged: 2, kinds: {} })).toBe('');
  });
  it('says how many things moved, in the singular too', () => {
    expect(noticeText({ baseline, open: 3, acknowledged: 0, kinds: {} })).toBe('Since the plan was saved on 3 Dec, 3 things that other work waits on have moved.');
    expect(badgeLabel(1)).toBe('1 thing other work waits on has moved');
    expect(badgeLabel(3)).toBe('3 things other work waits on have moved');
  });
  it('counts only alerts nobody acknowledged', () => {
    const a = (key: string, ack?: SlipAlert['ack']) => ({ key, ack }) as SlipAlert;
    expect(openAlerts({ alerts: [a('1'), a('2', { at: '', role: 'author' })] }).map((x) => x.key)).toEqual(['1']);
  });
  it('changes its signature when the plan may have changed, and has none until a project is open', () => {
    const st = [{ stage: 'plan', state: 'ready', counts: { planned: 3 } }];
    expect(planSignature(undefined, {}, st)).toBeUndefined();
    expect(planSignature('K', undefined, st)).toBeUndefined();
    expect(planSignature('K', {}, [])).toBeUndefined();
    expect(planSignature('K', { a: 1 }, st)).toBe(planSignature('K', { a: 1 }, [...st]));
    expect(planSignature('K', { a: 1 }, st)).not.toBe(planSignature('K', { a: 2 }, st));
  });
});

describe('around one item', () => {
  const m = map([item('A', 'g'), item('B', 'g'), item('C', 'h', { sprint: 2 }), item('D', 'h'), item('E', 'h')],
    [link('C', 'B'), link('B', 'A'), link('A', 'C'), link('D', 'A', suggested), link('E', 'A', { state: 'dismissed', basis: 'suggested' })]);
  const ix = indexMap(m);
  it('walks counted links only, lists an item once at its nearest step, and ends on a cycle', () => {
    expect(levels(ix, 'C', 'waitsOn', 1)).toEqual([['B']]);
    expect(levels(ix, 'C', 'waitsOn', Infinity)).toEqual([['B'], ['A']]);
    expect(levels(ix, 'A', 'waitedOnBy', Infinity)).toEqual([['B'], ['C']]);
  });
  it('opens a group into what it waits on, its own items and what waits on it, with suggestions apart', () => {
    const g = openGroup(m, ix, 'epic', 'h');
    expect(g).toMatchObject({ own: ['C'], unlinked: ['D', 'E'], before: ['B'], after: ['A'] });
    expect(g.suggested.map((l) => l.waiting)).toEqual(['D']);
  });
});

describe('the waiting board', () => {
  const later = { from: 'sprint 1', to: 'sprint 2', later: true };
  const items = [
    item('STO-1', 'e1'), item('STO-2', 'e1', { sprint: 2 }), item('STO-3', 'e1', { sprint: 3, moved: later }), item('STO-4', 'e1'),
    item('STO-5', 'e2', { moved: later }), item('STO-6', 'e2'),
    item('Q-1', 'q', { kind: 'question', role: 'Project Manager' }), item('Q-2', 'q', { kind: 'question', role: 'Project Manager' }),
    item('party:pm', 'p', { kind: 'party', partyKind: 'role', title: 'Project Manager' }),
  ].map((i) => ({ ...i, group: { ...i.group, system: i.kind === 'story' ? 'sys' : i.group.epic } }));
  const links = [
    link('STO-1', 'Q-1'), link('STO-2', 'Q-1'), link('STO-2', 'Q-2'), link('STO-5', 'Q-2'), link('STO-2', 'STO-1'), link('STO-3', 'STO-1'), link('STO-3', 'STO-2'),
    link('STO-2', 'STO-5'), link('STO-1', 'party:pm'),
  ];
  const groups = (['epic', 'system'] as const).flatMap((lens) => [...(lens === 'epic' ? ['e1', 'e2'] : ['sys']).map((id) => ({ ...group(id), lens })), { ...group('p', 'party'), lens, title: 'Project Manager' }, { ...group('q', 'questions'), lens }]);
  const board = (more: MapLink[] = [], change: Partial<WaitMap> = {}) => ({ items, links: [...links, ...more], groups, alerts: [], ...change }) as unknown as WaitMap;
  const m = board(); const ix = indexMap(m);
  const none = [link('STO-4', 'Q-1', suggested), link('STO-6', 'party:pm', suggested), link('STO-4', 'STO-6', { ...suggested, state: 'dismissed' })];

  it('ranks what work waits on by how many wait, with ties in plan order, and says in how many groups', () => {
    expect(holdUps(m, ix, 'epic')).toEqual([
      { id: 'Q-1', waiting: 2, groups: 1, stories: true }, { id: 'Q-2', waiting: 2, groups: 2, stories: true }, { id: 'STO-1', waiting: 2, groups: 1, stories: true },
      { id: 'party:pm', waiting: 1, groups: 1, stories: true }, { id: 'STO-5', waiting: 1, groups: 1, stories: true }, { id: 'STO-2', waiting: 1, groups: 1, stories: true },
    ]);
    expect(holdUps(m, ix, 'system').find((h) => h.id === 'Q-2')?.groups).toBe(1);
  });
  it('never adds up the questions addressed to a role', () => {
    expect(holdUps(m, ix, 'epic').find((h) => h.id === 'party:pm')?.waiting).toBe(1);
  });
  it('says when something that waits is not a story, and does not call "no epic" an epic', () => {
    const odd = { ...m, items: [...items, item('DEL', 'p', { kind: 'delivery' }), item('STO-9', 'epic:none')], links: [link('DEL', 'Q-1'), link('STO-1', 'Q-1'), link('STO-9', 'Q-2')] };
    expect(holdUps(odd, indexMap(odd), 'epic')).toEqual([{ id: 'Q-1', waiting: 2, groups: 1, stories: false }, { id: 'Q-2', waiting: 1, groups: 0, stories: true }]);
  });
  it('gives each card its lines, the most stories first and its own group last', () => {
    const [one, two, ...rest] = workRows(m, ix, 'epic');
    expect(rest).toEqual([]);
    expect(one).toMatchObject({ stories: 4, free: 1, suggested: 0 });
    expect(one.lines.map((l) => [l.title, l.stories, l.movedLater])).toEqual([['Answers to 2 questions', 2, false], ['Role: Project Manager', 1, false], ['Stories in the epic: e2', 1, true], ['Waiting on other stories in this same epic', 2, false]]);
    expect(one.lines.filter((l) => !l.own).map(lineShape)).toEqual(['?', '◆', '▣']);
    expect(one.lines[0].items).toEqual([{ id: 'Q-1', stories: 2 }, { id: 'Q-2', stories: 1 }]);
    expect(one.lines[3].items).toEqual([{ id: 'STO-1', stories: 2 }, { id: 'STO-2', stories: 1 }]);
    expect(two).toMatchObject({ stories: 2, free: 1 });
    expect(workRows(m, ix, 'system')[0].lines.at(-1)).toMatchObject({ own: true, title: 'Waiting on other stories in this same system', stories: 2 });
  });
  it('names lines by system, deliveries with no party, an owner nobody named and stories with no epic', () => {
    const at = (id: string, epic: string, extra: Partial<MapItem> = {}) => item(id, epic, { ...extra, group: { epic, system: epic } });
    const x = {
      items: [at('A', 'epic:none'), at('B', 'epic:none'), at('C', 's2'), at('D', 'd', { kind: 'delivery' }), at('P', 'p', { kind: 'party', partyKind: 'not-named', title: 'Owner not named' })],
      links: [link('A', 'B'), link('A', 'C'), link('A', 'D'), link('A', 'P'), link('C', 'B')], alerts: [],
      groups: (['epic', 'system'] as const).flatMap((lens) => [group('epic:none'), group('s2'), { ...group('d', 'deliveries'), title: 'Deliveries with no party named' }, { ...group('p', 'party'), title: 'Owner not named' }].map((g) => ({ ...g, lens }))),
    } as unknown as WaitMap;
    const titles = (lens: 'epic' | 'system') => workRows(x, indexMap(x), lens).map((w) => w.lines.map((l) => l.title));
    expect(titles('epic')).toEqual([['Deliveries with no party named', 'Owner not named', 'Stories in the epic: s2', 'Waiting on other stories with no epic'], ['Stories with no epic']]);
    expect(titles('system')[0].slice(2)).toEqual(['Stories built in the system: s2', 'Waiting on other stories with no system named']);
  });
  it('adds up: every counted link is in the first list once, and every story of a card either waits or is free', () => {
    for (const lens of ['epic', 'system'] as const) {
      expect(holdUps(m, ix, lens).reduce((n, h) => n + h.waiting, 0)).toBe(links.length);
      const of = (id: string) => ix.item.get(id)!.group[lens];
      for (const w of workRows(m, ix, lens)) {
        const mine = links.filter((l) => of(l.waiting) === w.group.id);
        expect(w.free + new Set(mine.map((l) => l.waiting)).size).toBe(w.stories);
        for (const l of w.lines) expect(l.stories).toBe(new Set(mine.filter((x) => of(x.on) === l.on).map((x) => x.waiting)).size);
      }
    }
  });
  it('deals the cards into two columns in order, about equally tall, whatever is open', () => {
    const cards = (...lines: number[]) => lines.map((n, id) => ({ id, suggested: 0, lines: Array.from({ length: n }) as WorkLine[] }));
    const dealt = (rows: ReturnType<typeof cards>, shown?: number) => dealCards(rows, shown).map((c) => c.map((x) => x.id));
    expect(dealt(cards(2, 2, 2, 2))).toEqual([[0, 1], [2, 3]]);
    expect(dealt(cards(2, 2, 2))).toEqual([[0, 1], [2]]);
    expect(dealt(cards(20, 1, 1, 1))).toEqual([[0], [1, 2, 3]]);
    expect(dealt(cards(1, 1, 1, 20))).toEqual([[0, 1, 2], [3]]);
    // folded cards are all about as tall as each other, however many lines they hold
    expect(dealt(cards(20, 3, 3, 3), 2)).toEqual([[0, 1], [2, 3]]);
    expect(dealt(cards(5))).toEqual([[0]]);
    expect(dealt([])).toEqual([]);
  });
  it('leaves suggested and dismissed links out of every bar and count, and tells the suggestions apart', () => {
    const more = board(none); const at = indexMap(more);
    expect(holdUps(more, at, 'epic')).toEqual(holdUps(m, ix, 'epic'));
    const rows = workRows(more, at, 'epic');
    expect(rows.map((w) => ({ ...w, suggested: 0 }))).toEqual(workRows(m, ix, 'epic'));
    expect(rows.map((w) => w.suggested)).toEqual([1, 1]);
    for (const w of rows) expect(w.suggested).toBe(openGroup(more, at, 'epic', w.group.id).suggested.length);
  });
  it('has nothing to rank and everything free when nothing is counted, and no card without stories', () => {
    const only = { ...m, links: none }; const at = indexMap(only);
    expect(holdUps(only, at, 'epic')).toEqual([]);
    expect(workRows(only, at, 'epic').map((w) => [w.lines.length, w.free, w.stories])).toEqual([[0, 4, 4], [0, 2, 2]]);
    expect(inShort(only, at, [])).toEqual({ moved: { text: 'Nothing is compared yet: no baseline has been saved.', alerts: false } });
    const empty = { items: [], links: [], groups: [], alerts: [] } as unknown as WaitMap;
    expect([holdUps(empty, indexMap(empty), 'epic'), workRows(empty, indexMap(empty), 'epic')]).toEqual([[], []]);
  });

  const baseline = { id: 'b', savedAt: '2026-12-03T10:00:00.000Z', savedRole: 'author' };
  const open = (n: number) => Array.from({ length: n }, (_, k) => ({ key: String(k) })) as SlipAlert[];
  it('says what moved: nothing compared, nothing moved, or how many alerts are open', () => {
    const said = (change: Partial<WaitMap>) => inShort(board([], change), ix, holdUps(m, ix, 'epic'));
    expect(said({ alerts: open(2) }).moved).toEqual({ text: 'Nothing is compared yet: no baseline has been saved.', alerts: false });
    expect(said({ baseline }).moved).toEqual({ text: 'Nothing that other work waits on has moved since the plan was saved on 3 Dec 2026.', alerts: false });
    expect(said({ baseline, alerts: open(2) })).toEqual({
      moved: { text: '2 things other work waits on have moved since the plan was saved on 3 Dec 2026.', alerts: true },
      most: { item: 'Q-1', text: 'The most work waits on the question Q-1: 2 stories.' }, next: { text: 'Next: read the alerts first. Each one says who waits and what to do.' },
    });
  });
  it('says what holds up the most and what to do next, by the kind of the first row', () => {
    const first = (i: MapItem, row: Partial<HoldRow> = {}) => { const x = { ...m, items: [i] }; const s = inShort(x, indexMap(x), [{ id: i.id, waiting: 1, groups: 1, stories: true, ...row }]); return [s.most?.text, s.next?.text]; };
    expect(inShort(m, ix, holdUps(m, ix, 'epic')).next).toEqual({ text: 'Next: get Q-1 answered, or its assumption confirmed.', question: 'Q-1' });
    expect(first(item('P', 'p', { kind: 'party', partyKind: 'role', title: 'Project Manager' }), { waiting: 3 })).toEqual(['The most work waits on Project Manager (role): 3 stories.', 'Next: ask Project Manager when this will be ready. No date is recorded for it.']);
    expect(first(item('P', 'p', { kind: 'party', partyKind: 'not-named', title: 'Owner not named' }))[1]).toBe('Next: find out who owns it. The sources do not name an owner.');
    expect(first(item('D', 'p', { kind: 'delivery', title: 'Code list', date: '2027-01-08' }))).toEqual(['The most work waits on the delivery Code list: 1 story.', 'Next: check that Code list is still due on 8 Jan 2027.']);
    expect(first(item('D', 'p', { kind: 'delivery', title: 'Code list' }))[1]).toBe('Next: ask when Code list is due. No date is recorded for it.');
    expect(first(item('STO-7', 'e', { sprint: 3, slack: 0 }), { stories: false, waiting: 2 })).toEqual(['The most work waits on the story STO-7: 2 items.', 'Next: keep STO-7 on time. It is forecast in sprint 3, no slack.']);
    expect(first(item('STO-7', 'e', { sprint: null, lane: 'after-go-live' }))[1]).toBe('Next: keep STO-7 on time. It is forecast after go-live.');
    expect(first(item('STO-7', 'e', { sprint: null, lane: 'not-placed' }))[1]).toBe('Next: keep STO-7 on time. It is not placed in a sprint.');
  });
});

describe('the list', () => {
  const m = map([item('STO-2', 'g', { sprint: 4, moved: { from: 'sprint 3', to: 'sprint 4', later: true } }), item('STO-10', 'g', { sprint: 1 }), item('P', 'p', { kind: 'party', title: 'Northgate Couriers' })],
    [link('STO-2', 'P', { basis: 'source', evidence: [{ kind: 'sentence', text: 'The courier sends a manifest.' }] }), link('STO-10', 'STO-2', suggested), link('STO-10', 'P', { state: 'dismissed', basis: 'suggested' })]);
  const ix = indexMap(m);
  const ids = (f: Partial<typeof NO_FILTERS>) => filterLinks(m, ix, 'epic', { ...NO_FILTERS, ...f }).map((l) => `${l.waiting}>${l.on}`);
  it('shows every link with no filter, dismissed ones too', () => {
    expect(ids({})).toHaveLength(3);
    expect(isFiltered(NO_FILTERS)).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, text: '  ' })).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, movedOnly: true })).toBe(true);
  });
  it('filters by words in ids, titles and the source, by either end\'s group, by basis, state and moved', () => {
    expect(ids({ text: 'manifest' })).toEqual(['STO-2>P']);
    expect(ids({ text: 'northgate sto-10' })).toEqual(['STO-10>P']);
    expect(ids({ group: 'p' })).toEqual(['STO-2>P', 'STO-10>P']);
    expect(ids({ basis: 'source' })).toEqual(['STO-2>P']);
    expect(ids({ state: 'suggested' })).toEqual(['STO-10>STO-2']);
    expect(ids({ movedOnly: true })).toEqual(['STO-2>P', 'STO-10>STO-2']);
  });
  it('sorts ids as numbers and sprints first to last', () => {
    expect(sortLinks(m.links, ix, 'waiting').map((l) => l.waiting)).toEqual(['STO-2', 'STO-10', 'STO-10']);
    expect(sortLinks(m.links, ix, 'sprint').map((l) => l.waiting)).toEqual(['STO-10', 'STO-10', 'STO-2']);
  });
  it('cuts pages and falls back to the last one', () => {
    const rows = Array.from({ length: 101 }, (_, i) => i);
    expect(pageOf(rows, 0)).toMatchObject({ page: 0, pages: 3, from: 1, to: 50 });
    expect(pageOf(rows, 9)).toMatchObject({ page: 2, from: 101, to: 101, rows: [100] });
    expect(pageOf([], 0)).toMatchObject({ pages: 1, from: 0, to: 0 });
  });
});

describe('what a person can do with a link', () => {
  const all = { decide: true, edit: true };
  const story = item('B', 'g');
  it('gives a viewer nothing to press', () => {
    for (const l of [link('A', 'B', suggested), link('A', 'B', { rule: 'person', basis: 'person', inPlan: false, planned: 'before' })]) expect(linkActions(l, story, { decide: false, edit: false })).toEqual({});
  });
  it('offers the actions each state allows', () => {
    expect(linkActions(link('A', 'B', suggested), story, all)).toEqual({ confirm: true, dismiss: true });
    expect(linkActions(link('A', 'B', { ...suggested, state: 'dismissed' }), story, all)).toEqual({ reopen: true });
    expect(linkActions(link('A', 'B', { ...suggested, state: 'counted', planned: 'in-order' }), story, all)).toEqual({ reopen: true });
    expect(linkActions(link('A', 'D', { rule: 'person', basis: 'person', inPlan: false }), item('D', 'g', { kind: 'delivery' }), all)).toEqual({ remove: true, changeDate: true });
  });
  it('offers the backlog only to an author or admin, for a link the plan puts the wrong way round', () => {
    const l = link('A', 'B', { rule: 'person', basis: 'person', inPlan: false, planned: 'same-sprint' });
    expect(linkActions(l, story, all).addToBacklog).toBe(true);
    expect(linkActions(l, story, { decide: true, edit: false }).addToBacklog).toBeUndefined();
    expect(linkActions({ ...l, planned: 'in-order' }, story, all).addToBacklog).toBeUndefined();
    expect(linkActions({ ...l, inPlan: true }, story, all).addToBacklog).toBeUndefined();
  });
  it('does not offer the backlog a pair it already has, and stays quiet about a backlog dependency inside one sprint', () => {
    const l = link('A', 'B', { id: 'person:A>B', rule: 'person', basis: 'person', inPlan: false, planned: 'same-sprint' });
    expect(linkActions(link('A', 'B', { planned: 'same-sprint', also: [{ id: l.id, rule: 'person' }] }), story, all)).toEqual({ elsewhere: { to: 'backlog', text: 'Change it on the Backlog screen' } });
    expect(plannedProblem(l)).toBe('Sprint forecast puts it in the same sprint as what it waits on');
    expect(plannedProblem(link('A', 'B', { planned: 'same-sprint' }))).toBe('');
    expect(plannedProblem(link('A', 'B', { planned: 'before' }))).toBe('Sprint forecast puts it before what it waits on');
    expect(plannedProblem({ ...l, state: 'suggested' })).toBe('');
  });
  it('tells what else says the same about a pair, and finds it by either origin', () => {
    const decided = { role: 'reviewer', at: '2026-12-19T12:00:00.000Z', action: 'add' } as const;
    expect(alsoText({ id: 'x', rule: 'person', decided })).toBe('Also added by a person, reviewer, 19 Dec 2026');
    expect(alsoText({ id: 'x', rule: 'component-order', decided: { ...decided, action: 'confirm' } })).toBe('Also suggested (order of the components) and confirmed by a person, reviewer, 19 Dec 2026');
    const m = map([item('A', 'g'), story], [link('A', 'B', { also: [{ id: 'person:A>B', rule: 'person' }] })]); const ix = indexMap(m);
    const by = (basis: 'person' | 'drafted' | 'suggested') => filterLinks(m, ix, 'epic', { ...NO_FILTERS, basis }).length;
    expect([by('person'), by('drafted'), by('suggested')]).toEqual([1, 1, 0]);
    // a pair told two ways counts once
    expect(holdUps(m, ix, 'epic')).toEqual([{ id: 'B', waiting: 1, groups: 1, stories: true }]);
  });
  it('says where a link the plan already reads is changed', () => {
    expect(linkActions(link('A', 'B'), story, all)).toEqual({ elsewhere: { to: 'backlog', text: 'Change it on the Backlog screen' } });
    expect(linkActions(link('A', 'Q-1', { rule: 'question-hold', basis: 'question', inPlan: false }), undefined, all).elsewhere?.to).toBe('questions?item=Q-1');
  });
  it('groups suggestions by rule and by what is waited on, and leaves decided ones out', () => {
    const m = { links: [link('A', 'X', suggested), link('B', 'Y', suggested), link('C', 'Y', suggested), link('D', 'Y', { ...suggested, state: 'dismissed' })] };
    expect(suggestionGroups(m).map((g) => [g.on, g.links.length])).toEqual([['Y', 2], ['X', 1]]);
  });
  it('finds a typed story and nothing else', () => {
    const m = { items: [item('STO-002', 'g'), item('DEL-1', 'g', { kind: 'delivery' })] };
    expect(findStory(m, 'sto-002 Title')?.id).toBe('STO-002');
    expect(findStory(m, 'DEL-1')).toBeUndefined();
    expect(findStory(m, '  ')).toBeUndefined();
  });
});
