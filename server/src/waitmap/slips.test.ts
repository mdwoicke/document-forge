// Every kind of alert, and next to each the nearest thing that must stay quiet. Pure data, no database, a fixed date.
import { describe, expect, it } from 'vitest';
import type { BaselineSnapshot, MapItem, MapLink, SlipAlert } from '../../../shared/waitmap.ts';
import { findSlips, withAcks, type SlipInput } from './slips.ts';

const NOW = new Date(2026, 11, 20, 12);
const INFO = { id: 'b1', savedAt: '2026-12-10T09:00:00.000Z', savedRole: 'author' };
const SPRINTS = [['2027-01-04', '2027-01-15'], ['2027-01-18', '2027-01-29'], ['2027-02-01', '2027-02-12'], ['2027-02-15', '2027-02-26'], ['2027-03-01', '2027-03-12']].map(([start, end], i) => ({ number: i + 1, start, end }));

// A is waited on by B; B by C; D is waited on by nobody. "supplies" is a delivery B waits on. Q-01 holds B.
const snapshot = (): BaselineSnapshot => ({
  plan: { goLive: '2027-03-15', lastSprint: 4, sprintStartDate: '2027-01-04', sprintLengthDays: 10, sprints: SPRINTS },
  stories: { A: at(1), B: at(3), C: at(4), D: at(2) },
  deliveries: { 'delivery:DEP-1': { label: 'Supplies', date: '2027-01-20', party: 'Maker', parts: ['DEP-1'] } },
  holds: { B: ['Q-01'] }, questions: { 'Q-01': { born: 'q1', hash: 'h1' } },
  jira: { readAt: '2026-12-09T08:00:00.000Z', due: { A: '2027-01-12' } },
  links: ['depends-on:B>A', 'depends-on:C>B', 'dated-delivery:B>delivery:DEP-1', 'question-hold:B>Q-01'],
});
function at(sprint: number | null, lane: 'sprint' | 'after-go-live' | 'not-placed' = sprint === null ? 'not-placed' : 'sprint', born = 'x') { return { sprint, lane, born }; }
const link = (waiting: string, on: string, rule: MapLink['rule'] = 'depends-on', more: Partial<MapLink> = {}): MapLink =>
  ({ id: `${rule}:${waiting}>${on}`, waiting, on, rule, basis: 'drafted', state: 'counted', evidence: [], inPlan: rule === 'depends-on', ...more });
const item = (id: string, kind: MapItem['kind'], upstream: boolean, more: Partial<MapItem> = {}): MapItem =>
  ({ id, kind, title: `Title ${id}`, group: { epic: 'e', system: 's' }, upstream, ...(kind === 'story' ? { slack: 2 } : {}), ...more });

interface Change { now?: (s: BaselineSnapshot) => void; was?: (s: BaselineSnapshot) => void; input?: (i: SlipInput) => void; at?: Date }
function run(c: Change = {}) {
  const was = snapshot(); const current = snapshot();
  c.was?.(was); c.now?.(current);
  const input: SlipInput = {
    projectKey: 'JROW', current, groups: { B: ['Locker service', 'Locker Hub'] }, poles: { 'delivery:DEP-1': { latestSafe: { bySprint: 2, date: '2027-01-29' }, sentence: 'A delivery sentence.' }, 'Q-01': { latestSafe: { bySprint: 2, date: '2027-01-29' }, sentence: 'A question sentence.' } },
    status: {},
    items: [item('A', 'story', true, { jiraKey: 'FRG-1' }), item('B', 'story', true), item('C', 'story', false), item('D', 'story', false), item('delivery:DEP-1', 'delivery', true, { party: 'Maker', origin: 'source' }), item('Q-01', 'question', true, { role: 'the Privacy Officer', questionState: 'open' })],
    links: [link('B', 'A'), link('C', 'B'), link('B', 'delivery:DEP-1', 'dated-delivery'), link('B', 'Q-01', 'question-hold')],
  };
  c.input?.(input);
  return findSlips(input, { info: INFO, snapshot: was }, c.at ?? NOW);
}
const keys = (r: { alerts: SlipAlert[] }) => r.alerts.map((a) => a.key);
const texts = (r: { otherChanges: { text: string }[] }) => r.otherChanges.map((x) => x.text);

it('says nothing when nothing moved, and nothing at all without a baseline', () => {
  expect(run()).toMatchObject({ alerts: [], quiet: [], otherChanges: [] });
  const r = run({ now: (s) => { s.stories.A = at(4); } });
  expect(keys(r)).toEqual(['story-later:A']);
  const input = { projectKey: 'J', current: snapshot(), groups: {}, poles: {}, status: {}, items: [], links: [] };
  expect(findSlips(input, undefined, NOW)).toMatchObject({ alerts: [], quiet: [], otherChanges: [] });
});

describe('story-later', () => {
  it('alerts when a waiter is now planned in the same sprint or earlier', () => {
    const [a] = run({ now: (s) => { s.stories.A = at(3); } }).alerts;
    expect(a).toMatchObject({
      key: 'story-later:A', from: 'sprint 1 (ends 15 Jan 2027)', to: 'sprint 3 (ends 12 Feb 2027)', against: 'baseline',
      what: 'A Title A moved from sprint 1 (ends 15 Jan 2027) to sprint 3 (ends 12 Feb 2027).',
      waiting: [{ id: 'B', kind: 'story', sprintThen: 3, sprintNow: 3, groups: ['Locker service', 'Locker Hub'] }],
    });
    expect(a.goLive).toEqual({ then: '2027-03-15', now: '2027-03-15', moved: false, line: "The plan's go-live has not moved: 15 Mar 2027. A has 2 sprints of slack left." });
  });
  it('alerts when a waiter moved later with it', () => {
    expect(keys(run({ now: (s) => { s.stories.A = at(2); s.stories.B = at(4); s.stories.C = at(5); } }))).toEqual(['story-later:A', 'story-later:B']);
  });
  it('alerts when no slack is left', () => {
    const [a] = run({ now: (s) => { s.stories.A = at(2); }, input: (i) => { i.items[0].slack = 0; } }).alerts;
    expect(a.goLive.line).toContain('A has no slack left: one more sprint moves go-live.');
  });
  it('alerts when it left the sprints', () => {
    const [a] = run({ now: (s) => { s.stories.A = at(null); } }).alerts;
    expect(a).toMatchObject({ from: 'sprint 1 (ends 15 Jan 2027)', to: 'not placed in a sprint' });
  });
  it('is quiet when every waiter is still later and there is slack', () => {
    const r = run({ now: (s) => { s.stories.A = at(2); } });
    expect(r.alerts).toEqual([]);
    expect(r.quiet).toEqual([{ itemId: 'A', title: 'Title A', what: 'A moved from sprint 1 (ends 15 Jan 2027) to sprint 2 (ends 29 Jan 2027).' }]);
    expect(r.moved.get('A')).toEqual({ from: 'sprint 1', to: 'sprint 2', later: true });
  });
  it('only lists a later story nothing waits on, and an earlier one', () => {
    const r = run({ now: (s) => { s.stories.D = at(4); s.stories.B = at(2); } });
    expect(r.alerts).toEqual([]); expect(r.quiet).toEqual([]);
    expect(texts(r)).toEqual(['B moved from sprint 3 (ends 12 Feb 2027) to sprint 2 (ends 29 Jan 2027). That is earlier.', 'D moved from sprint 2 (ends 29 Jan 2027) to sprint 4 (ends 26 Feb 2027). Nothing waits on it.']);
  });
  it('does not count a link that is only suggested or was dismissed', () => {
    for (const state of ['suggested', 'dismissed'] as const) {
      const r = run({ now: (s) => { s.stories.D = at(4); }, input: (i) => { i.links.push(link('C', 'D', 'component-order', { state })); } });
      expect(r.alerts).toEqual([]);
    }
  });
  it('lists stories added and removed, and never reads a reused id as a move', () => {
    const r = run({ now: (s) => { delete s.stories.D; s.stories.E = at(1); s.stories.A = at(4, 'sprint', 'later'); } });
    expect(r.alerts).toEqual([]);
    expect(texts(r)).toEqual(['2 stories added since the baseline: A and E.', '2 stories in the baseline are no longer in the backlog: A (1 story waited on it) and D.']);
  });
  it('says when the plan does not know the link', () => {
    const [a] = run({ now: (s) => { s.stories.A = at(3); }, input: (i) => { i.links[0] = link('B', 'A', 'person', { planned: 'same-sprint' }); } }).alerts;
    expect(a.next).toContain('The plan does not know about one of these links');
  });
});

describe('delivery-later', () => {
  const move = (date: string) => (s: BaselineSnapshot) => { s.deliveries['delivery:DEP-1'].date = date; };
  it('alerts on a later date, with the sentence of the long pole and who starts too early', () => {
    const [a] = run({ now: move('2027-02-10') }).alerts;
    expect(a).toMatchObject({ key: 'delivery-later:delivery:DEP-1', from: '20 Jan 2027', to: '10 Feb 2027', what: 'Supplies moved from 20 Jan 2027 to 10 Feb 2027.' });
    expect(a.goLive.line).toContain('A delivery sentence.');
    expect(a.next).toBe('Ask Maker to confirm the new date. B is planned to start before it arrives: check what can be done without it, or plan it later.');
  });
  it('only lists an earlier date, and is silent for the same date', () => {
    const r = run({ now: move('2027-01-10') });
    expect(r.alerts).toEqual([]); expect(texts(r)).toEqual(['Supplies moved from 20 Jan 2027 to 10 Jan 2027. That is earlier.']);
    expect(run({ now: move('2027-01-20') }).otherChanges).toEqual([]);
  });
  it('only lists a later date when nothing waits on it', () => {
    const r = run({ now: move('2027-02-10'), input: (i) => { i.links.splice(2, 1); i.items[4].upstream = false; } });
    expect(r.alerts).toEqual([]); expect(texts(r)[0]).toContain('Nothing waits on it.');
  });
  it('only lists a delivery that is new or gone', () => {
    const r = run({ now: (s) => { s.deliveries = { 'delivery:DEP-9': { label: 'Other', date: '2027-05-01', parts: ['DEP-9'] } }; }, input: (i) => { i.items[4].id = 'delivery:DEP-9'; i.links[2] = link('B', 'delivery:DEP-9', 'dated-delivery'); } });
    expect(r.alerts).toEqual([]);
    expect(texts(r)).toEqual(expect.arrayContaining(['A dated delivery was added since the baseline: Other (1 May 2027).', 'A dated delivery in the baseline is no longer on the map: Supplies (20 Jan 2027).']));
  });
  it('finds the part that moved when one row came apart, or two came together', () => {
    const both = { label: 'Supplies; Other', date: '2027-01-20', parts: ['DEP-1', 'DEP-2'] };
    const apart = run({ was: (s) => { s.deliveries['delivery:DEP-1'] = both; }, now: (s) => { s.deliveries['delivery:DEP-2'] = { label: 'Other', date: '2027-02-10', parts: ['DEP-2'] }; }, input: (i) => { i.items.push(item('delivery:DEP-2', 'delivery', true)); i.links.push(link('C', 'delivery:DEP-2', 'dated-delivery')); } });
    expect(apart.alerts.map((a) => [a.itemId, a.from, a.to])).toEqual([['delivery:DEP-2', '20 Jan 2027', '10 Feb 2027']]);
    const together = run({ was: (s) => { s.deliveries['delivery:DEP-2'] = { label: 'Other', date: '2027-01-20', parts: ['DEP-2'] }; }, now: (s) => { s.deliveries['delivery:DEP-1'] = both; } });
    expect([together.alerts, texts(together)]).toEqual([[], []]);
  });
  it('says the plan does not read a delivery a person added', () => {
    const [a] = run({ now: move('2027-02-10'), input: (i) => { i.items[4].origin = 'person'; delete i.poles['delivery:DEP-1']; } }).alerts;
    expect(a.goLive.line).toContain('The plan does not read a delivery that was added on this map');
  });
});

describe('question-hold-new', () => {
  const fresh = (s: BaselineSnapshot) => { s.holds.A = ['Q-02']; s.questions!['Q-02'] = { born: 'q2', hash: 'h2' }; };
  const ask = (i: SlipInput) => { i.items.push(item('Q-02', 'question', true, { role: 'Site Lead', questionState: 'open' })); i.links.push(link('A', 'Q-02', 'question-hold')); };
  it('alerts when a question now holds a story others wait on', () => {
    const [a] = run({ now: fresh, input: ask }).alerts;
    expect(a).toMatchObject({ key: 'question-hold-new:Q-02', itemId: 'Q-02', to: 'holds A' });
    expect(a.waiting.map((w) => w.id)).toEqual(['A', 'B']);
    expect(a.next).toBe('Get an answer from the Site Lead, or agree which of the waiting stories can be planned later.');
  });
  it('is quiet for a story nobody waits on, a story added later, and a hold that was there', () => {
    expect(run({ now: (s) => { s.holds.D = ['Q-02']; }, input: (i) => { i.items.push(item('Q-02', 'question', true)); i.links.push(link('D', 'Q-02', 'question-hold')); } }).alerts).toEqual([]);
    expect(run({ was: (s) => { delete s.stories.A; }, now: fresh, input: ask }).alerts).toEqual([]);
    expect(run().alerts).toEqual([]);
  });
  it('is quiet when the same question came back under a new id, not when an id now asks something else', () => {
    const renamed = run({ now: (s) => { s.holds.B = ['Q-07']; s.questions = { 'Q-07': { born: 'n', hash: 'h1' } }; }, input: (i) => { i.items[5].id = 'Q-07'; i.links[3] = link('B', 'Q-07', 'question-hold'); } });
    expect(renamed.alerts).toEqual([]);
    expect(keys(run({ now: (s) => { s.questions = { 'Q-01': { born: 'n', hash: 'other' } }; } }))).toEqual(['question-hold-new:Q-01']);
  });
});

describe('question-past-safe-date', () => {
  const safe = (date: string) => (i: SlipInput) => { i.poles['Q-01'].latestSafe = { bySprint: 0, date }; };
  it('alerts once the latest safe date has passed, or when there is none', () => {
    const [a] = run({ input: safe('2026-12-19') }).alerts;
    expect(a).toMatchObject({ key: 'question-past-safe-date:Q-01', against: 'plan', from: 'latest safe answer date 19 Dec 2026', to: 'still open' });
    expect(a.what).toContain('Q-01 holds B and its latest safe answer date, 19 Dec 2026, has passed.');
    expect(run({ input: safe('') }).alerts[0].what).toContain('has no safe answer date left');
  });
  it('is quiet on the safe date itself, and when nobody waits on the held story', () => {
    expect(run({ input: safe('2026-12-20') }).alerts).toEqual([]);
    expect(run({ input: (i) => { safe('2026-12-01')(i); i.items[1].upstream = false; } }).alerts).toEqual([]);
  });
  it('stays the same alert as the days go by', () => {
    const later = new Date(2026, 11, 28, 12);
    expect(run({ input: safe('2026-12-19'), at: later }).alerts[0].fingerprint).toBe(run({ input: safe('2026-12-19') }).alerts[0].fingerprint);
  });
});

describe('the three Jira kinds', () => {
  const due = (d?: string) => (s: BaselineSnapshot) => { if (d) s.jira.due.A = d; else delete s.jira.due.A; };
  it('jira-due-later: alerts on a later due date, not on the same, an earlier, or one that was not known', () => {
    expect(keys(run({ now: due('2027-01-14') }))).toEqual(['jira-due-later:A']);
    expect(run({ now: due('2027-01-14') }).alerts[0].what).toMatch(/^The due date of A Title A \(FRG-1 in Jira\) moved from 12 Jan 2027 to 14 Jan 2027, as read on /);
    expect(run({ now: due('2027-01-12') }).alerts).toEqual([]);
    expect(run({ now: due('2027-01-11') })).toMatchObject({ alerts: [], otherChanges: [{ text: 'The due date of A in Jira moved from 12 Jan 2027 to 11 Jan 2027. That is earlier.' }] });
    expect(run({ was: due(), now: due('2027-01-14') }).alerts).toEqual([]);
    expect(run({ now: due() }).alerts).toEqual([]);
  });
  it('jira-due-after-sprint: alerts after the last day of the sprint, not on it', () => {
    const was = due('2027-01-18');
    expect(keys(run({ was, now: due('2027-01-18') }))).toEqual(['jira-due-after-sprint:A']);
    expect(run({ was: due('2027-01-15'), now: due('2027-01-15') }).alerts).toEqual([]);
  });
  it('jira-not-done: alerts after the sprint has ended, when Jira said not done', () => {
    const after = new Date(2027, 0, 16, 12);
    const status = (category?: string, name?: string) => (i: SlipInput) => { i.status.A = { category, name, readAt: '2027-01-16T08:00:00.000Z' }; i.poles = {}; };
    const r = run({ at: after, input: status('indeterminate', 'In Progress') });
    expect(keys(r)).toEqual(['jira-not-done:A']);
    expect(r.alerts[0].what).toContain('Its status was "In Progress", as read on 16 Jan 2027');
    expect(run({ at: new Date(2027, 0, 15, 12), input: status('indeterminate', 'In Progress') }).alerts).toEqual([]); // the last day
    expect(run({ at: after, input: status('done', 'Done') }).alerts).toEqual([]);
    expect(run({ at: after, input: status() }).alerts).toEqual([]); // not known
    expect(run({ at: after, input: (i) => { i.poles = {}; } }).alerts).toEqual([]); // never read
  });
  it('a story Jira shows as done raises none of them', () => {
    expect(run({ now: due('2027-03-01'), input: (i) => { i.status.A = { category: 'done', readAt: '2027-01-01T00:00:00Z' }; } }).alerts).toEqual([]);
  });
  it('a story nobody waits on raises none of them', () => {
    expect(run({ now: (s) => { s.jira.due.D = '2027-06-01'; }, was: (s) => { s.jira.due.D = '2027-01-01'; } }).alerts).toEqual([]);
  });
});

describe('links since the baseline', () => {
  it('does not call a link new or lost when only its rule changed, and lists a waiting story once', () => {
    const both = run({ was: (s) => { s.links[0] = 'person:B>A'; }, now: (s) => { s.stories.A = at(3); }, input: (i) => { i.links.push(link('B', 'A', 'component-order')); } });
    expect(texts(both)).toEqual([]);
    expect(both.alerts[0].waiting.map((w) => w.id)).toEqual(['B']);
  });
  it('still counts a link between two items that were not linked, and one that is gone', () => {
    expect(texts(run({ was: (s) => { s.links[0] = 'person:D>A'; } }))).toEqual(['1 link added to the map since the baseline.', '1 link in the baseline is no longer on the map.']);
  });
});

describe('calendar-changed', () => {
  it('alerts once for the plan when the start or length changed', () => {
    const r = run({ now: (s) => { s.plan.sprintStartDate = '2027-01-11'; } });
    expect(r.alerts).toMatchObject([{ key: 'calendar-changed:plan', itemId: 'plan', waiting: [], what: 'The sprint calendar changed since the baseline: from sprints of 10 working days from 4 Jan 2027 to sprints of 10 working days from 11 Jan 2027. Sprint dates moved. No story other work waits on ends on another date.' }]);
    expect(keys(run({ now: (s) => { s.plan.sprintLengthDays = 15; } }))).toEqual(['calendar-changed:plan']);
  });
  it('is quiet when only go-live or a sprint date moved, and for a baseline that does not know its calendar', () => {
    expect(run({ now: (s) => { s.plan.goLive = '2027-04-01'; } }).alerts).toEqual([]);
    expect(run({ was: (s) => { s.plan.sprintStartDate = ''; } }).alerts).toEqual([]);
  });
});

describe('acknowledging', () => {
  const alerts = (sprint: number, base = INFO.id) => findSlips({
    projectKey: 'J', groups: {}, poles: {}, status: {}, items: [item('A', 'story', true, { slack: 0 }), item('B', 'story', false)], links: [link('B', 'A')],
    current: { ...snapshot(), holds: {}, deliveries: {}, stories: { A: at(sprint), B: at(5) } },
  }, { info: { ...INFO, id: base }, snapshot: { ...snapshot(), holds: {}, deliveries: {}, stories: { A: at(1), B: at(5) } } }, NOW).alerts;
  const ack = (a: SlipAlert, when = '2026-12-11T00:00:00.000Z') => ({ key: a.key, fingerprint: a.fingerprint, at: when, role: 'reviewer', note: 'Told them' });

  it('closes the alert it was given for, and comes back when the thing moves again', () => {
    const first = alerts(2);
    expect(withAcks(first, [ack(first[0])], INFO.savedAt)[0].ack).toEqual({ at: '2026-12-11T00:00:00.000Z', role: 'reviewer', note: 'Told them' });
    const again = withAcks(alerts(3), [ack(first[0])], INFO.savedAt)[0];
    expect(again.ack).toBeUndefined();
    expect(again.ackedBefore).toEqual({ at: '2026-12-11T00:00:00.000Z', role: 'reviewer' });
  });
  it('does not carry over to another baseline', () => {
    const first = alerts(2); const other = alerts(2, 'b2');
    expect(withAcks(other, [ack(first[0])], '2026-12-15T00:00:00.000Z')[0]).not.toHaveProperty('ack');
    expect(withAcks(other, [ack(first[0])], '2026-12-15T00:00:00.000Z')[0]).not.toHaveProperty('ackedBefore');
  });
  it('lists open alerts first', () => {
    const r = run({ now: (s) => { s.stories.A = at(3); s.plan.sprintLengthDays = 15; } }).alerts;
    expect(withAcks(r, [ack(r[0])], INFO.savedAt).map((a) => [a.key, !!a.ack])).toEqual([['story-later:A', false], ['calendar-changed:plan', true]]);
  });
});

describe('the message to copy', () => {
  it('says what the alert says, in plain text, and adds nothing', () => {
    const [a] = run({ now: (s) => { s.stories.A = at(3); } }).alerts;
    expect(a.message).toBe([
      'JROW: something other work waits on has moved', '', `What moved: ${a.what}`, '', 'Who waits on it (1 story):', '- B Title B, sprint forecast: sprint 3 [Locker service; Locker Hub]', '',
      `Go-live: ${a.goLive.line}`, '', `What to do next: ${a.next}`, '', 'Compared with the plan saved on 10 Dec 2026.',
    ].join('\n'));
    expect(a.message).not.toMatch(/\u2014/);
  });
  it('lists ten waiting stories at most and counts the rest', () => {
    const many = Array.from({ length: 13 }, (_, i) => `W-${i + 1}`);
    const [a] = run({ now: (s) => { s.stories.A = at(3); for (const w of many) s.stories[w] = at(3); }, was: (s) => { for (const w of many) s.stories[w] = at(3); }, input: (i) => { for (const w of many) { i.items.push(item(w, 'story', false)); i.links.push(link(w, 'A')); } } }).alerts;
    expect(a.waiting).toHaveLength(14);
    expect(a.message).toContain('Who waits on it (14 stories):');
    expect(a.message).toContain('- and 4 more');
  });
  it('does not claim a move when it compares with the plan itself', () => {
    const [a] = run({ input: (i) => { i.poles['Q-01'].latestSafe.date = '2026-12-01'; } }).alerts;
    expect(a.message).toContain('is later than the plan allows');
    expect(a.message).toContain('Compared with the plan as it is today.');
  });
});

describe('a changed sprint calendar', () => {
  // the same five sprints at half the length: every number ends earlier than it did
  const HALF = [['2027-01-04', '2027-01-08'], ['2027-01-11', '2027-01-15'], ['2027-01-18', '2027-01-22'], ['2027-01-25', '2027-01-29'], ['2027-02-01', '2027-02-05']].map(([start, end], i) => ({ number: i + 1, start, end }));
  const half = (s: BaselineSnapshot) => { s.plan.sprintLengthDays = 5; s.plan.sprints = HALF; };
  const WEEK = [['2027-01-11', '2027-01-22'], ['2027-01-25', '2027-02-05'], ['2027-02-08', '2027-02-19'], ['2027-02-22', '2027-03-05'], ['2027-03-08', '2027-03-19']].map(([start, end], i) => ({ number: i + 1, start, end }));
  const week = (s: BaselineSnapshot) => { s.plan.sprintStartDate = '2027-01-11'; s.plan.sprints = WEEK; };

  it('calls a higher sprint number that ends earlier earlier, with no alert', () => {
    // B: sprint 3 ended 12 Feb; sprint 4 now ends 29 Jan
    const r = run({ now: (s) => { half(s); s.stories.B = at(4); s.stories.C = at(5); } });
    expect(keys(r).filter((k) => !k.startsWith('jira-'))).toEqual(['calendar-changed:plan']);
    expect(r.moved.get('B')).toEqual({ from: 'sprint 3 (ends 12 Feb 2027)', to: 'sprint 4 (ends 29 Jan 2027)', later: false });
    expect(texts(r)).toContain('B moved from sprint 3 (ends 12 Feb 2027) to sprint 4 (ends 29 Jan 2027). That is earlier.');
    expect(r.quiet).toEqual([]);
  });
  it('calls a lower sprint number that ends later later', () => {
    // D: sprint 2 ended 29 Jan; sprint 1 of three weeks ends 5 Feb
    const r = run({ was: (s) => { s.stories.D = at(2); }, now: (s) => { s.plan.sprintLengthDays = 25; s.plan.sprints = [{ number: 1, start: '2027-01-04', end: '2027-02-05' }, { number: 2, start: '2027-02-08', end: '2027-03-12' }]; s.stories = { A: at(1), B: at(2), C: at(2), D: at(1) }; } });
    expect(r.moved.get('D')).toMatchObject({ later: true });
    expect(texts(r)).toContain('D moved from sprint 2 (ends 29 Jan 2027) to sprint 1 (ends 5 Feb 2027). Nothing waits on it.');
    expect(texts(r).join()).not.toContain('That is earlier');
  });
  it('sees the same number on another date as a move, and the same date under another number as none', () => {
    const r = run({ now: week });
    expect(r.moved.get('A')).toEqual({ from: 'sprint 1 (ends 15 Jan 2027)', to: 'sprint 1 (ends 22 Jan 2027)', later: true });
    expect(keys(r)).toContain('story-later:A');
    const same = run({ now: (s) => { half(s); s.stories = { A: at(2), B: at(5), C: at(5), D: at(4) }; } }); // A 15 Jan and D 29 Jan, as before
    expect(same.moved.has('A')).toBe(false); expect(same.moved.has('D')).toBe(false);
    expect(texts(same).filter((t) => /^[AD] /.test(t))).toEqual([]);
  });
  it('says how many stories other work waits on end later and earlier', () => {
    const r = run({ now: (s) => { half(s); s.stories = { A: at(4), B: at(5), C: at(5), D: at(1) }; } }); // A later, B earlier; nobody waits on C and D
    expect(r.alerts.find((a) => a.kind === 'calendar-changed')!.what).toMatch(/Sprint dates moved\. Of the stories other work waits on, 1 now ends later and 1 ends earlier\.$/);
  });
  it('still goes by the number when a baseline has no sprint dates, and a story that left the sprints is later', () => {
    const bare = (s: BaselineSnapshot) => { s.plan.sprints = []; };
    expect(keys(run({ was: bare, now: (s) => { s.stories.A = at(3); } }))).toEqual(['story-later:A']);
    expect(run({ was: bare, now: (s) => { s.stories.A = at(null); } }).moved.get('A')).toMatchObject({ later: true });
    expect(run({ now: (s) => { half(s); s.stories.A = at(null); } }).moved.get('A')).toMatchObject({ later: true });
  });
});

describe('what an acknowledgement rests on', () => {
  const print = (c: Change, kind: string) => run(c).alerts.find((a) => a.kind === kind)!.fingerprint;
  it('changes when another story starts to wait, not when the order of the links does', () => {
    const now = (s: BaselineSnapshot) => { s.stories.A = at(3); };
    const one = print({ now }, 'story-later');
    expect(print({ now, input: (i) => { i.links.push(link('D', 'A', 'person')); } }, 'story-later')).not.toBe(one);
    expect(print({ now, input: (i) => { i.links.reverse(); } }, 'story-later')).toBe(one);
  });
  it('changes when the date of a delivery a person added was changed again, back to the same date', () => {
    const c = (at?: string): Change => ({ now: (s) => { s.deliveries['delivery:DEP-1'].date = '2027-02-10'; }, input: (i) => { i.items[4].origin = 'person'; if (at) i.dateChangedAt = { 'delivery:DEP-1': at }; } });
    expect(print(c('2026-12-12T10:00:00.000Z'), 'delivery-later')).not.toBe(print(c('2026-12-14T10:00:00.000Z'), 'delivery-later'));
    expect(print(c('2026-12-12T10:00:00.000Z'), 'delivery-later')).toBe(print(c('2026-12-12T10:00:00.000Z'), 'delivery-later'));
  });
});

it('names how many stories waited on a story that was removed', () => {
  const r = run({ now: (s) => { delete s.stories.A; }, was: (s) => { s.links.push('person:D>A', 'person:C>A', 'component-order:B>A'); }, input: (i) => { i.links.splice(0, 1); } });
  expect(texts(r)).toContain('1 story in the baseline is no longer in the backlog: A (3 stories waited on it).');
});
