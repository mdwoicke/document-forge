// Pure helpers behind Questions: whose questions are shown, the tiles and what they filter, the three views, the typed
// follow-up time, the copied summary and the line on Role home.
import { describe, expect, it } from 'vitest';
import { holdsText, NO_ROLE_KEY, NO_SECTION_KEY, openText, type ClockDate, type QueueGroup, type QueueItem, type QuestionQueue } from '../../shared/questionqueue.ts';
import {
  countsText, filterTile, findRole, groupsOf, itemsOf, noticeText, oldestText, parseDays, pickRole, roleOption, roleParam, storiesHeld, summaryText, tiles, viewOf,
} from '../../web/src/screens/questions/questions-logic.ts';

const since = (workingDays?: number): ClockDate => (workingDays === undefined ? { basis: 'not-recorded' } : { at: '2026-12-03T09:00:00.000Z', basis: 'created', workingDays, calendarDays: workingDays + 4 });
const item = (id: string, role: string, age: number | undefined, extra: Partial<QueueItem> = {}): QueueItem => ({
  id, question: `${id} asks what?`, why: '', state: 'open', blocking: false, role, roleKey: role ? role.toLowerCase() : NO_ROLE_KEY, sectionKey: NO_SECTION_KEY, section: '', sources: [], requirements: [],
  clock: { openSince: since(age), withRoleSince: since(age), reopened: false }, asked: 'not-in-a-pack', packs: [], holds: [], holdsPlanned: 0, related: 0, ...(age === undefined ? {} : { pastFollowUp: age > 5 }), ...extra,
});
const story = (id: string, sprint: number | null = 2) => ({ id, title: id, points: 3, sprint });
const items = [
  item('Q-01', 'Privacy Officer', 12, { state: 'assumed', blocking: true, holds: [story('S-1'), story('S-2')], holdsPlanned: 2, sectionKey: 'a', section: 'A' }),
  item('Q-02', 'Privacy Officer', 3, { blocking: true, holds: [story('S-2')], holdsPlanned: 1, asked: 'exported', sectionKey: 'b', section: 'B' }),
  item('Q-03', 'Site Lead', 0), item('Q-04', 'Site Lead', undefined, { sectionKey: 'a', section: 'A' }), item('Q-05', '', 1),
];
const group = (key: string, label: string, extra: Partial<QueueGroup> = {}): QueueGroup => {
  const of = items.filter((x) => x.roleKey === key || x.sectionKey === key);
  const ages = of.flatMap((x) => x.clock.openSince.workingDays ?? []);
  return { key, label, open: of.filter((x) => x.state === 'open').length, assumed: of.filter((x) => x.state === 'assumed').length, blocking: 0, holding: 0, notInAPack: 0, undated: of.length - ages.length, ...(ages.length ? { oldestWorkingDays: Math.max(...ages) } : {}), ...extra };
};
const q: QuestionQueue = {
  projectKey: 'JROW', generatedAt: '2026-12-16T12:00:00.000Z', today: '2026-12-16', ageNote: 'Working days only.', followUp: { days: 5, confirmed: false }, work: 'planned', items,
  roles: [group('privacy officer', 'Privacy Officer', { names: ['Privacy Officer', 'Privacy Officers'] }), group('site lead', 'Site Lead', { names: ['Site Lead'] }), group(NO_ROLE_KEY, 'No role named')],
  sections: [group('b', 'B', { docName: 'BRD.docx' }), group('a', 'A', { docName: 'BRD.docx' }), group(NO_SECTION_KEY, 'No source section')],
  totals: { open: 4, assumed: 1, blocking: 2, holding: 2, storiesHeld: 2, notInAPack: 4, pastFollowUp: 1, replyByPassed: 0, undated: 1, answered: 0 }, qualityRuns: { count: 1 }, notes: [],
};
const ids = (list: QueueItem[]) => list.map((x) => x.id);

describe('whose questions', () => {
  it('finds a role by any spelling, its key, or the group with no role', () => {
    expect(findRole(q, ' privacy officers ')?.label).toBe('Privacy Officer');
    expect(findRole(q, NO_ROLE_KEY)?.label).toBe('No role named');
    expect(findRole(q, '')).toBeUndefined();
  });
  it('the address wins, then the remembered role when it has questions, then everyone', () => {
    expect(pickRole(q, 'site lead', 'Privacy Officer').role?.label).toBe('Site Lead');
    expect(pickRole(q, null, 'Privacy Officer').role?.label).toBe('Privacy Officer');
    expect(pickRole(q, 'all', 'Privacy Officer')).toEqual({});
    expect(pickRole(q, null, 'Legal Counsel')).toEqual({});
    expect(pickRole(q, 'Legal Counsel', 'Privacy Officer')).toEqual({ unknown: 'Legal Counsel' });
  });
  it('shows that role only, and none for a role with no question', () => {
    expect(ids(itemsOf(q, pickRole(q, 'Site Lead', undefined)))).toEqual(['Q-03', 'Q-04']);
    expect(itemsOf(q, { unknown: 'Legal Counsel' })).toEqual([]);
    expect(itemsOf(q, {})).toHaveLength(5);
    expect([roleParam(q.roles[0]), roleParam(q.roles[2]), roleOption(q.roles[0])]).toEqual(['Privacy Officer', NO_ROLE_KEY, 'Privacy Officer (2)']);
  });
});

describe('tiles', () => {
  it('count the selection, and each filters to exactly its count', () => {
    const t = tiles(items, q.followUp);
    expect(t.map((x) => [x.id, x.n])).toEqual([['open', 4], ['assumed', 1], ['holding', 2], ['not-in-a-pack', 4], ['follow-up', 1]]);
    for (const x of t) expect(filterTile(items, x.id), x.id).toHaveLength(x.n);
    expect(filterTile(items, undefined)).toBe(items);
  });
  it('count a story held by two questions once', () => {
    expect(storiesHeld(items)).toBe(2);
    expect(tiles(items, q.followUp)[2].note).toBe('2 questions hold up 2 stories');
    expect(tiles([items[1]], q.followUp)[2].note).toBe('1 question holds up 1 story');
  });
  it('say placeholder until the follow-up time is confirmed', () => {
    const last = (confirmed: boolean) => tiles(items, { days: 5, confirmed })[4];
    expect([last(false).label, last(false).note]).toEqual(['Follow up (placeholder)', 'With the same role for more than 5 working days, a placeholder. 1 with no known date']);
    expect(last(true).label + last(true).note).not.toContain('placeholder');
  });
});

describe('views', () => {
  it('group by role, by section in the order given, or not at all, and drop empty groups', () => {
    const g = (v: 'role' | 'section' | 'list', list = items) => groupsOf(q, list, v).map((x) => [x.label, ids(x.items)]);
    expect(g('role')).toEqual([['Privacy Officer', ['Q-01', 'Q-02']], ['Site Lead', ['Q-03', 'Q-04']], ['No role named', ['Q-05']]]);
    expect(g('section')).toEqual([['B', ['Q-02']], ['A', ['Q-01', 'Q-04']], ['No source section', ['Q-03', 'Q-05']]]);
    expect(g('list')).toEqual([['All of them, oldest first', ['Q-01', 'Q-02', 'Q-03', 'Q-04', 'Q-05']]]);
    expect(g('role', [items[4]])).toEqual([['No role named', ['Q-05']]]);
    expect(g('list', [])).toEqual([]);
    expect([viewOf(null), viewOf('section'), viewOf('nonsense')]).toEqual(['role', 'section', 'role']);
  });
  it('head a group with its counts and its oldest age', () => {
    expect(countsText(items.slice(0, 2))).toBe('1 open, 1 to confirm, 2 holding up stories');
    expect(oldestText(items)).toBe('oldest open: 12 working days, age not known for 1');
    expect(oldestText([items[3]])).toBe('age not known');
    // zero reads the same here, in a row and on Role home
    expect(oldestText([items[2]])).toBe('oldest open: less than 1 working day');
    expect(openText(items[2].clock)).toBe('Open less than 1 working day, since 3 Dec 2026');
  });
});

describe('follow-up time', () => {
  it('takes whole days from 1 to 60 and explains the rest', () => {
    expect([parseDays(' 7 '), parseDays('60')]).toEqual([{ days: 7 }, { days: 60 }]);
    for (const bad of ['', '0', '61', '2.5', '-3', '1e1', 'ten']) expect(parseDays(bad), bad).toEqual({ error: 'Type a whole number of working days from 1 to 60.' });
  });
});

describe('Scrum words', () => {
  it('calls the planned sprints the sprint forecast', () => { expect(holdsText(items[1], 'no-plan')).toBe('Holds up 1 story. There is no sprint forecast yet.'); });
});

describe('copied summary', () => {
  it('has the counts, one entry per question with its age, and the placeholder', () => {
    const s = summaryText(q, items, 'All roles');
    expect(s).toContain('Questions waiting for an answer, JROW, 16 Dec 2026');
    expect(s).toContain('All roles: 4 open, 1 to confirm, 2 holding up stories. 2 stories wait on them.');
    expect(s).toContain('Follow-up time: 5 working days, a placeholder, not confirmed.');
    expect(s).toContain('- Q-01 (Privacy Officer): Q-01 asks what?\n  Assumption to confirm, blocking. Open 12 working days, since 3 Dec 2026. Follow up (placeholder). Holds up 2 stories, the first in sprint 2. Not in a pack yet. The owner may not have seen it.');
    expect(s).toContain('- Q-05 (no role named)');
    expect(s.match(/^- /gm)).toHaveLength(5);
    expect(s).not.toMatch(/\.\.|\bsent\b|\blate\b|overdue/);
  });
  it('says what it was filtered to, and "none" for an empty list', () => {
    expect(summaryText(q, [], 'Site Lead', 'Holding up stories')).toContain('Site Lead, only: Holding up stories: none.');
  });
});

describe('the line on Role home', () => {
  it('counts the role and gives the oldest age', () => {
    expect(noticeText(q, 'Privacy Officer')).toBe('2 questions wait on this role. The oldest has been open 12 working days.');
    expect(noticeText({ ...q, roles: [group(NO_ROLE_KEY, 'Site Lead')] }, 'Site Lead')).toBe('1 question waits on this role. It has been open 1 working day.');
    expect(noticeText({ ...q, roles: [{ ...q.roles[1], oldestWorkingDays: undefined }] }, 'Site Lead')).toBe('2 questions wait on this role. How long they have been open is not known.');
    expect(noticeText(q, 'Site Lead')).toBe('2 questions wait on this role. The oldest has been open less than 1 working day.');
  });
  it('says nothing for a role with no question', () => { expect(noticeText(q, 'Legal Counsel')).toBeUndefined(); });
});
