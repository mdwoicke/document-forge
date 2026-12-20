// Offline preview data for Plan > Who waits on whom (VITE_MOCK=1). Everything is invented: Juniper Row Lockers, a
// parcel locker project. It holds one of each thing the screen has to show: every basis, two epics that wait on each
// other, a suggestion of each rule, an alert that came back after it was acknowledged, and a quiet move.
// localStorage['forge.mock.waitmap'] = 'first' shows the first visit, with no baseline saved.
import type { AlertSummary, GroupLink, LinkBasis, LinkRule, MapGroup, MapItem, MapLink, SlipAlert, WaitMap } from '@shared/waitmap.ts';
import { ACK_RULE } from './waitmap-logic.ts';

const SPRINTS = Array.from({ length: 8 }, (_, i) => {
  const day = (n: number) => new Date(Date.UTC(2027, 0, 4 + n)).toISOString().slice(0, 10);
  return { number: i + 1, start: day(i * 14), end: day(i * 14 + 11) };
});
const sp = (n: number) => `sprint ${n} (ends ${new Date(`${SPRINTS[n - 1].end}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })})`;

const EPICS: Record<string, string> = { 'EPI-01': 'Locker hub and doors', 'EPI-02': 'Resident app', 'EPI-03': 'Courier drop-off', 'EPI-04': 'Reports for the building manager' };
const story = (n: number, epic: string, system: string, title: string, sprint: number | null, points: number, slack?: number): MapItem => ({
  id: `STO-${String(n).padStart(3, '0')}`, kind: 'story', title, group: { epic, system: `sys:${system}` }, sprint, lane: sprint ? 'sprint' : 'after-go-live', points, systems: [system],
  ...(sprint && slack !== undefined ? { slack } : {}), upstream: false,
});
const items: MapItem[] = [
  story(1, 'EPI-01', 'Locker hub', 'Open a door from the hub', 1, 5, 2),
  story(2, 'EPI-01', 'Locker hub', 'Encrypt resident data on the hub', 5, 8, 0),
  story(3, 'EPI-01', 'Locker hub', 'Record each opening', 3, 3, 1),
  story(4, 'EPI-01', 'Locker hub', 'Warn when a door stays open', 4, 2, 3),
  story(5, 'EPI-02', 'Resident app', 'Show the pickup code', 5, 5, 0),
  story(6, 'EPI-02', 'Resident app', 'Let a resident name someone to collect', 6, 5, 0),
  story(7, 'EPI-02', 'Resident app', 'Send a reminder after two days', 7, 0, 1),
  story(8, 'EPI-02', 'Resident app', 'Register a new resident', 2, 8, 2),
  story(9, 'EPI-03', 'Courier gateway', 'Read the delivery manifest', 4, 8, 1),
  story(10, 'EPI-03', 'Courier gateway', 'Match a parcel to a free locker', 5, 5, 1),
  story(11, 'EPI-03', 'Courier gateway', 'Tell the courier when every locker is full', 6, 3, 2),
  story(12, 'EPI-04', 'Reporting', 'Monthly use by floor', 7, 3, 1),
  story(13, 'EPI-04', 'Reporting', 'List doors that need repair', 6, 2, 2),
  story(14, 'EPI-04', 'Reporting', 'Yearly summary for the board', null, 3),
  { id: 'DEL-01', kind: 'delivery', title: 'Sample manifest files', group: { epic: 'party:northgate', system: 'party:northgate' }, date: '2027-02-12', dateText: 'by 12 February 2027', party: 'Northgate Couriers', origin: 'source', upstream: false },
  { id: 'DEL-person-1', kind: 'delivery', title: 'Signed door hardware list', group: { epic: 'deliveries', system: 'deliveries' }, date: '2027-01-15', origin: 'person', upstream: false },
  { id: 'PTY-northgate', kind: 'party', title: 'Northgate Couriers', group: { epic: 'party:northgate', system: 'party:northgate' }, partyKind: 'organisation', upstream: false },
  { id: 'PTY-access', kind: 'party', title: 'Building access system', group: { epic: 'party:access', system: 'party:access' }, partyKind: 'system', upstream: false },
  { id: 'PTY-manager', kind: 'party', title: 'Building manager', group: { epic: 'party:manager', system: 'party:manager' }, partyKind: 'role', upstream: false },
  { id: 'Q-04', kind: 'question', title: 'How long is a pickup code valid?', group: { epic: 'questions', system: 'questions' }, questionState: 'open', role: 'Building manager', upstream: false },
  { id: 'Q-09', kind: 'question', title: 'Which resident data may the hub keep?', group: { epic: 'questions', system: 'questions' }, questionState: 'assumed', role: 'Privacy officer', upstream: false },
];

type Extra = Partial<MapLink>;
const link = (rule: LinkRule, basis: LinkBasis, waiting: string, on: string, text: string, extra: Extra = {}): MapLink => ({
  id: `${rule}:${waiting}>${on}`, waiting, on, rule, basis, state: basis === 'suggested' ? 'suggested' : 'counted', inPlan: rule === 'depends-on',
  evidence: [{ kind: basis === 'source' ? 'sentence' : basis === 'person' ? 'person' : rule === 'depends-on' ? 'backlog' : rule === 'component-order' ? 'component' : rule === 'interface-party' ? 'interface' : 'requirement', text }], ...extra,
});
const S = (n: number) => `STO-${String(n).padStart(3, '0')}`;
const drafted = (a: number, b: number) => link('depends-on', 'drafted', S(a), S(b), 'The backlog stage drafted this link. No source sentence states it.', { planned: 'in-order' });
const MANIFEST = 'Northgate Couriers will supply sample manifest files by 12 February 2027.';
const CODE = 'The pickup code is shown after the opening has been recorded, as required by REQ-010.';
const at = (text: string, phrase: string): [number, number] => [text.indexOf(phrase), text.indexOf(phrase) + phrase.length];
const links: MapLink[] = [
  drafted(2, 1), drafted(3, 1), drafted(4, 3), drafted(5, 2), drafted(6, 5), drafted(7, 5), drafted(10, 9), drafted(11, 10), drafted(13, 4), drafted(12, 3), drafted(1, 8),
  // a pair told three ways is one link: the backlog's, with the others under `also` and their evidence added
  { ...drafted(10, 2), evidence: [...drafted(10, 2).evidence, { kind: 'person', text: 'The free locker list is encrypted on the hub.' }, { kind: 'component', text: 'STO-010 builds CMP-04, which depends on CMP-01, built by STO-002.' }], also: [
    { id: `person:${S(10)}>${S(2)}`, rule: 'person', reason: 'The free locker list is encrypted on the hub.', decided: { role: 'reviewer', at: '2026-12-15T15:00:00.000Z', action: 'add' } },
    { id: `component-order:${S(10)}>${S(2)}`, rule: 'component-order', decided: { role: 'author', at: '2026-12-16T15:00:00.000Z', action: 'confirm' } }] },
  link('raid-dependency', 'source', S(4), 'PTY-manager', 'DEP-02 The building manager agrees the alarm times.'),
  link('dated-delivery', 'source', S(9), 'DEL-01', MANIFEST, { evidence: [{ kind: 'sentence', text: MANIFEST, ref: 'REQ-008', docName: 'Juniper Row business requirements', section: '4.2 Couriers', mark: at(MANIFEST, 'by 12 February 2027') }] }),
  link('obligation', 'source', S(9), 'PTY-northgate', 'The courier must issue a delivery manifest for every trip.', { evidence: [{ kind: 'requirement', text: 'The courier must issue a delivery manifest for every trip.', ref: 'REQ-007', docName: 'Juniper Row business requirements', section: '4.2 Couriers' }, { kind: 'sentence', text: 'A manifest comes with every trip.', docName: 'Courier meeting notes', section: 'Agreed points' }] }),
  link('question-hold', 'question', S(5), 'Q-04', 'REQ-005 raised this question: the app shall show a pickup code.'),
  link('question-hold', 'question', S(2), 'Q-09', 'REQ-003 raised this question: the hub shall encrypt resident data.'),
  link('person', 'person', S(1), 'DEL-person-1', 'The doors cannot be wired before the list is signed.', { reason: 'The doors cannot be wired before the list is signed.', decided: { role: 'author', at: '2026-12-12T09:00:00.000Z', action: 'add' } }),
  link('person', 'person', S(13), S(12), 'The repair list reuses the layout of the monthly report.', { reason: 'The repair list reuses the layout of the monthly report.', planned: 'before', decided: { role: 'reviewer', at: '2026-12-15T09:00:00.000Z', action: 'add' } }),
  link('component-order', 'suggested', S(6), S(9), 'STO-006 builds CMP-05, which depends on CMP-03, built by STO-009.', { planned: 'in-order' }),
  link('component-order', 'suggested', S(7), S(9), 'STO-007 builds CMP-05, which depends on CMP-03, built by STO-009.', { planned: 'in-order' }),
  link('interface-party', 'suggested', S(8), 'PTY-access', 'Resident list interface: from Building access system to Resident app (REQ-002).'),
  link('requirement-reference', 'suggested', S(5), S(3), CODE, { planned: 'in-order', recheck: 'The text behind this changed after it was decided. Check it again.', evidence: [{ kind: 'sentence', text: CODE, docName: 'Juniper Row business requirements', section: '3.1 Pickup', mark: at(CODE, 'after') }] }),
  link('component-order', 'suggested', S(13), S(10), 'STO-013 builds CMP-07, which depends on CMP-04, built by STO-010.', { state: 'dismissed', reason: 'The repair list reads the hub directly.', decided: { role: 'reviewer', at: '2026-12-14T09:00:00.000Z', action: 'dismiss' } }),
];

const GO_LIVE = { then: '2027-04-16', now: '2027-04-30', moved: true, line: 'Go-live moved from 16 Apr 2027 to 30 Apr 2027. No slack left: one more sprint moves it again.' };
const STAYS = { then: '2027-04-16', now: '2027-04-30', moved: true, line: 'Go-live moved from 16 Apr 2027 to 30 Apr 2027. This item has 1 sprint of slack.' };
const waiter = (n: number, sprintThen: number, sprintNow: number): SlipAlert['waiting'][number] => {
  const i = items.find((x) => x.id === S(n))!;
  return { id: i.id, title: i.title, kind: 'story', sprintThen, sprintNow, groups: [EPICS[i.group.epic], i.systems![0]] };
};
const alert = (a: Omit<SlipAlert, 'message' | 'key' | 'fingerprint'>): SlipAlert => ({
  ...a, key: `${a.kind}:${a.itemId}`, fingerprint: 'preview',
  message: [a.what, '', 'Waiting on it:', ...a.waiting.map((w) => `- ${w.id} ${w.title}`), '', a.goLive.line, `Next: ${a.next}`].join('\n'),
});
const alerts: SlipAlert[] = [
  alert({
    kind: 'story-later', itemId: S(2), title: 'Encrypt resident data on the hub', what: `STO-002 moved from ${sp(3)} to ${sp(5)}.`, from: sp(3), to: sp(5), against: 'baseline',
    waiting: [waiter(5, 4, 5), waiter(6, 5, 6), waiter(7, 6, 7), waiter(10, 4, 5), waiter(11, 5, 6), waiter(12, 7, 7)], goLive: GO_LIVE,
    next: 'Tell the people building the waiting stories, and check whether they can still start in their sprint.', ackedBefore: { at: '2026-12-16T15:00:00.000Z', role: 'reviewer' },
  }),
  alert({
    kind: 'delivery-later', itemId: 'DEL-01', title: 'Sample manifest files', what: 'Sample manifest files from Northgate Couriers moved from 29 Jan 2027 to 12 Feb 2027.', from: '29 Jan 2027', to: '12 Feb 2027', against: 'baseline',
    waiting: [waiter(9, 4, 4)], goLive: STAYS, next: 'Ask Northgate Couriers to confirm the new date, and tell the people building the waiting stories.',
  }),
  alert({
    kind: 'question-past-safe-date', itemId: 'Q-04', title: 'How long is a pickup code valid?', what: 'Q-04 is still open and its latest safe answer date, 18 Dec 2026, has passed.', from: 'safe until 18 Dec 2026', to: 'still open', against: 'plan',
    waiting: [waiter(5, 4, 5)], goLive: GO_LIVE, next: 'Ask the role that owns the question for an answer, or agree what to build without one.',
  }),
  { ...alert({
    kind: 'jira-not-done', itemId: S(8), title: 'Register a new resident', what: 'STO-008 was in the sprint forecast for sprint 2, which has ended, and Jira said In Progress when it was last read.', from: 'forecast for sprint 2', to: 'In Progress', against: 'plan',
    waiting: [waiter(1, 1, 1)], goLive: STAYS, next: 'Check with the people building it, then correct the status in Jira or move the story.',
  }), ack: { at: '2026-12-17T10:00:00.000Z', role: 'author', note: 'Known. The last test run is this week.' } },
];

function build(p: string): WaitMap {
  const first = localStorage.getItem('forge.mock.waitmap') === 'first';
  const counted = links.filter((l) => l.state === 'counted');
  const up = new Set(counted.map((l) => l.on));
  const moved: Record<string, NonNullable<MapItem['moved']>> = {
    [S(2)]: { from: 'sprint 3', to: 'sprint 5', later: true }, [S(5)]: { from: 'sprint 4', to: 'sprint 5', later: true }, [S(6)]: { from: 'sprint 5', to: 'sprint 6', later: true },
    [S(7)]: { from: 'sprint 6', to: 'sprint 7', later: true }, [S(13)]: { from: 'sprint 7', to: 'sprint 6', later: false }, 'DEL-01': { from: '29 Jan 2027', to: '12 Feb 2027', later: true },
  };
  const all = items.map((i): MapItem => ({ ...i, upstream: up.has(i.id), ...(!first && moved[i.id] ? { moved: moved[i.id] } : {}) }));
  const at = new Map(all.map((i) => [i.id, i]));
  const shown = first ? [] : alerts;
  const groups: MapGroup[] = []; const groupLinks: GroupLink[] = [];
  for (const lens of ['epic', 'system'] as const) {
    for (const id of new Set(all.map((i) => i.group[lens]))) {
      const mine = all.filter((i) => i.group[lens] === id);
      const kind = id === 'questions' ? 'questions' : id === 'deliveries' ? 'deliveries' : id.startsWith('party:') ? 'party' : 'stories';
      const title = kind === 'questions' ? 'Open questions' : kind === 'deliveries' ? 'Deliveries with no party named' : kind === 'party' ? mine.find((i) => i.kind === 'party')!.title : EPICS[id] ?? id.replace('sys:', '');
      groups.push({ id, lens, kind, title, items: mine.length, alerts: shown.filter((a) => !a.ack && mine.some((i) => i.id === a.itemId)).length });
    }
    for (const l of counted) {
      const waiting = at.get(l.waiting)!.group[lens], on = at.get(l.on)!.group[lens];
      if (waiting === on) continue;
      const g = groupLinks.find((x) => x.lens === lens && x.waiting === waiting && x.on === on);
      if (g) g.links++; else groupLinks.push({ lens, waiting, on, links: 1 });
    }
  }
  const n = (k: MapItem['kind']) => all.filter((i) => i.kind === k).length;
  const s = (k: MapLink['state']) => links.filter((l) => l.state === k).length;
  const baselines = first ? [] : [
    { id: 'b2', savedAt: '2026-12-03T10:00:00.000Z', savedRole: 'author', note: 'Plan agreed at the December review' }, { id: 'b1', savedAt: '2026-11-19T10:00:00.000Z', savedRole: 'admin' },
  ];
  return {
    projectKey: p, generatedAt: new Date().toISOString(), today: '2026-12-19', plan: { goLive: '2027-04-30', lastSprint: 7, sprints: SPRINTS }, items: all, links, groups, groupLinks,
    totals: { stories: n('story'), parties: n('party'), deliveries: n('delivery'), questions: n('question'), counted: s('counted'), suggested: s('suggested'), dismissed: s('dismissed'), upstream: up.size },
    ...(baselines.length ? { baseline: baselines[0] } : {}), baselines, alerts: shown,
    quiet: first ? [] : [{ itemId: S(3), title: 'Record each opening', what: 'STO-003 moved from sprint 2 to sprint 3. Everything that waits on it is still forecast after it.' }],
    otherChanges: first ? [] : [{ text: 'STO-013 moved from sprint 7 to sprint 6. That is earlier.' }, { text: '2 stories are new since the baseline.' }],
    jira: { linked: 6, ...(first ? {} : { readAt: '2026-12-17T09:30:00.000Z' }) }, notes: [...(first ? [] : [ACK_RULE]), 'This is the offline preview with an invented project.'],
  };
}
export const mockWaitMap = (p: string): WaitMap => build(p);
export function mockAlerts(p: string): AlertSummary {
  const m = build(p); const open = m.alerts.filter((a) => !a.ack);
  const kinds: AlertSummary['kinds'] = {};
  for (const a of open) kinds[a.kind] = (kinds[a.kind] ?? 0) + 1;
  return { ...(m.baseline ? { baseline: m.baseline } : {}), open: open.length, acknowledged: m.alerts.length - open.length, kinds };
}
