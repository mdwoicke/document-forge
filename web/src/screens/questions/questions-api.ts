// API calls for Questions (routes/questionqueue.ts; contract in shared/questionqueue.ts), through the client's `request`
// so errors read the same as everywhere else. The offline preview (VITE_MOCK=1) shows a small invented list from here
// and says plainly that saving needs the server.
import { NO_ROLE_KEY, NO_ROLE_LABEL, NO_SECTION_KEY, NO_SECTION_LABEL, type ClockDate, type FollowUp, type QueueGroup, type QueueItem, type QuestionQueue } from '@shared/questionqueue.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/question-queue${rest}`;

export const PREVIEW = MOCK;
export const questionsApi = {
  get: (p: string) => (MOCK ? Promise.resolve(preview(p)) : request<QuestionQueue>('GET', path(p))),
  /** A follow-up time saved here is confirmed, even when the number stays the same. */
  setFollowUp: (p: string, days: number): Promise<FollowUp> => (MOCK
    ? Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to set the follow-up time.', 400))
    : request<FollowUp>('PUT', path(p, '/follow-up'), { days })),
  /** The file itself, so a failure can be shown: a plain link would do nothing when the server is down. */
  exportCsv: async (p: string, role?: string): Promise<{ fileName: string; blob: Blob }> => {
    if (MOCK) throw new ApiError('invalid', 'Exports are built by the server. This preview runs without one.', 400);
    const res = await request<Response>('GET', `${path(p, '/export.csv')}${role ? `?role=${encodeURIComponent(role)}` : ''}`, undefined, { raw: true });
    return { fileName: /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `${p}-questions.csv`, blob: await res.blob() };
  },
};

// ---------- offline preview data (invented) ----------

function preview(projectKey: string): QuestionQueue {
  const day = (d: string, basis: ClockDate['basis'], workingDays: number, calendarDays: number): ClockDate => ({ at: `${d}T09:00:00.000Z`, basis, workingDays, calendarDays });
  const sections = [
    { key: 'a', label: '3. Opening a locker > 3.2 Codes', docName: 'Juniper Row requirements.docx' },
    { key: 'b', label: '4. Resident data', docName: 'Juniper Row requirements.docx' },
  ];
  const item = (id: string, question: string, role: string, since: ClockDate, extra: Partial<QueueItem> = {}): QueueItem => ({
    id, question, why: '', state: 'open', blocking: false, role, roleKey: role ? role.toLowerCase() : NO_ROLE_KEY, sectionKey: NO_SECTION_KEY, section: '', sources: [], requirements: [],
    clock: { raisedAt: since.at, openSince: since, withRoleSince: since, reopened: false }, asked: 'not-in-a-pack', packs: [], holds: [], holdsPlanned: 0, related: 0,
    ...(since.workingDays === undefined ? {} : { pastFollowUp: since.workingDays > 5 }), ...extra,
  });
  const story = (id: string, title: string, points: number, sprint: number) => ({ id, title, points, sprint });
  const raised = day('2026-11-24', 'created', 15, 22);
  const items: QueueItem[] = [
    item('Q-03', 'How long may a resident keep a parcel in a locker?', 'Site Operations Lead', raised, {
      blocking: true, why: 'The reminder and the return to the courier both start from this number.', state: 'assumed', sectionKey: 'a', section: sections[0].label, related: 2,
      clock: { raisedAt: raised.at, openSince: raised, withRoleSince: raised, assumedSince: day('2026-12-10', 'assumed', 4, 6), reopened: false },
      holds: [story('STO-004', 'Remind a resident about a parcel', 3, 2), story('STO-006', 'Return an uncollected parcel', 5, 3)], holdsPlanned: 2,
      asked: 'exported', packs: [{ id: 'PK-001', kind: 'questions', status: 'exported', audience: 'Site Operations Lead', preparedAt: '2026-12-01T09:00:00.000Z', exportedAt: '2026-12-01T10:00:00.000Z', replyBy: '2026-12-11', replyByPassed: true }],
    }),
    item('Q-06', 'May the locker hub keep a resident\'s phone number after a move?', 'Privacy Officer', day('2026-12-03', 'created', 9, 13), {
      blocking: true, firstRole: 'Business Analyst', sectionKey: 'b', section: sections[1].label, related: 1, holds: [story('STO-002', 'Remove a resident who has moved', 3, 1)], holdsPlanned: 1, pastFollowUp: false,
      clock: { raisedAt: '2026-12-03T09:00:00.000Z', openSince: day('2026-12-03', 'created', 9, 13), withRoleSince: day('2026-12-14', 're-addressed', 2, 2), reopened: false },
    }),
    item('Q-08', 'Which languages does the locker screen need?', 'Site Operations Lead', day('2026-12-14', 'created', 2, 2), { related: 1, sectionKey: 'a', section: sections[0].label }),
    item('Q-09', 'Who agrees the colour of the lockers?', '', { basis: 'not-recorded' }, {}),
  ];
  const group = (key: string, label: string, of: QueueItem[], extra: Partial<QueueGroup> = {}): QueueGroup => {
    const ages = of.flatMap((x) => x.clock.openSince.workingDays ?? []);
    const n = (f: (x: QueueItem) => boolean) => of.filter(f).length;
    return {
      key, label, open: n((x) => x.state === 'open'), assumed: n((x) => x.state === 'assumed'), blocking: n((x) => x.blocking), holding: n((x) => x.holds.length > 0), notInAPack: n((x) => x.asked === 'not-in-a-pack'),
      ...(ages.length ? { oldestWorkingDays: Math.max(...ages) } : {}), undated: of.length - ages.length, ...extra,
    };
  };
  const all = group('', '', items);
  return {
    projectKey, generatedAt: new Date().toISOString(), today: '2026-12-16',
    ageNote: 'Ages are in working days: Monday to Friday, less US federal public holidays and the year-end break. The first day is not counted, so a question raised today has been open less than 1 working day (0 in the CSV).',
    followUp: { days: 5, confirmed: false }, work: 'planned', items,
    roles: [
      ...['Privacy Officer', 'Site Operations Lead'].map((r) => group(r.toLowerCase(), r, items.filter((x) => x.role === r), { names: [r] })),
      group(NO_ROLE_KEY, NO_ROLE_LABEL, items.filter((x) => !x.role)),
    ],
    sections: [...sections.map((s) => group(s.key, s.label, items.filter((x) => x.sectionKey === s.key), { docName: s.docName })), group(NO_SECTION_KEY, NO_SECTION_LABEL, items.filter((x) => x.sectionKey === NO_SECTION_KEY))],
    totals: { open: all.open, assumed: all.assumed, blocking: all.blocking, holding: all.holding, storiesHeld: 3, notInAPack: all.notInAPack, pastFollowUp: items.filter((x) => x.pastFollowUp).length, replyByPassed: 1, undated: all.undated, answered: 4 },
    qualityRuns: { count: 1, lastAt: '2026-11-24T09:00:00.000Z' },
    notes: ['This is the offline preview with an invented project. Its dates are fixed.'],
  };
}
