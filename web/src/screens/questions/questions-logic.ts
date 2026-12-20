// Pure helpers behind Questions (#/p/KEY/questions): whose questions, the five tiles, the three views, the copied
// summary and the line on Role home. The wording of one question is in shared/questionqueue.ts, which the CSV uses too.
import {
  ageText, askedLines, followUpMark, followUpText, holdsText, MAX_FOLLOW_UP_DAYS, MIN_FOLLOW_UP_DAYS, NO_ROLE_KEY, openText, queueDate, roleText, STATE_LABEL, workingDaysText,
  type FollowUp, type QueueGroup, type QueueItem, type QuestionQueue,
} from '../../../../shared/questionqueue.ts';

export type View = 'role' | 'section' | 'list';
export type TileId = 'open' | 'assumed' | 'holding' | 'not-in-a-pack' | 'follow-up';
export const ALL = 'all';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const viewOf = (v: string | null): View => (v === 'section' || v === 'list' ? v : 'role');

/** The group of a role named in the address, in a link or remembered by Home, in any spelling the project uses. */
export function findRole(q: QuestionQueue, role: string | undefined | null): QueueGroup | undefined {
  const want = role?.trim().toLowerCase();
  return want ? q.roles.find((r) => r.key.toLowerCase() === want || r.label.toLowerCase() === want || r.names?.some((n) => n.toLowerCase() === want)) : undefined;
}

/**
 * Whose questions are shown. The address wins; with none, the role remembered by Home when it has questions; else all.
 * A role in the address that has no question is kept as it was written, so the page can say so.
 */
export function pickRole(q: QuestionQueue, fromAddress: string | null, remembered: string | undefined): { role?: QueueGroup; unknown?: string } {
  if (fromAddress?.trim()) {
    if (fromAddress.trim().toLowerCase() === ALL) return {};
    const role = findRole(q, fromAddress);
    return role ? { role } : { unknown: fromAddress.trim() };
  }
  const role = findRole(q, remembered);
  return role ? { role } : {};
}
/** What the address says for a role: its name, or the key of the group that names none. */
export const roleParam = (r: QueueGroup) => (r.key === NO_ROLE_KEY ? r.key : r.label);
export const roleOption = (r: QueueGroup) => `${r.label} (${r.open + r.assumed})`;

export const itemsOf = (q: QuestionQueue, picked: ReturnType<typeof pickRole>): QueueItem[] =>
  (picked.unknown ? [] : picked.role ? q.items.filter((x) => x.roleKey === picked.role!.key) : q.items);

// ---------- tiles ----------

const IN: Record<TileId, (x: QueueItem) => boolean> = {
  open: (x) => x.state === 'open', assumed: (x) => x.state === 'assumed', holding: (x) => x.holds.length > 0,
  'not-in-a-pack': (x) => x.asked === 'not-in-a-pack', 'follow-up': (x) => x.pastFollowUp === true,
};
export const filterTile = (items: QueueItem[], tile: TileId | undefined) => (tile ? items.filter(IN[tile]) : items);
/** Different stories: two questions can hold the same one. */
export const storiesHeld = (items: QueueItem[]) => new Set(items.flatMap((x) => x.holds.map((s) => s.id))).size;

export interface Tile { id: TileId; n: number; label: string; note: string; mark: string }
export function tiles(items: QueueItem[], f: FollowUp): Tile[] {
  const n = (id: TileId) => items.filter(IN[id]).length;
  const held = storiesHeld(items); const undated = items.filter((x) => x.pastFollowUp === undefined).length;
  return [
    { id: 'open', n: n('open'), label: 'Open', note: 'No answer yet', mark: '○' },
    { id: 'assumed', n: n('assumed'), label: 'Assumptions to confirm', note: 'Work goes on, but nobody has confirmed the answer', mark: '◐' },
    { id: 'holding', n: n('holding'), label: 'Holding up stories', note: held ? `${plural(n('holding'), 'question holds', 'questions hold')} up ${plural(held, 'story', 'stories')}` : 'No story waits on these', mark: '■' },
    { id: 'not-in-a-pack', n: n('not-in-a-pack'), label: 'Not in a pack yet', note: 'The owner may not have seen them', mark: '□' },
    {
      id: 'follow-up', n: n('follow-up'), label: followUpMark(f), mark: '▲',
      note: `With the same role for more than ${workingDaysText(f.days)}${f.confirmed ? '' : ', a placeholder'}${undated ? `. ${undated} with no known date` : ''}`,
    },
  ];
}

// ---------- views ----------

export interface Group { key: string; label: string; docName?: string; items: QueueItem[] }
export function groupsOf(q: QuestionQueue, items: QueueItem[], view: View): Group[] {
  if (view === 'list') return items.length ? [{ key: 'list', label: 'All of them, oldest first', items }] : [];
  const by = view === 'role' ? q.roles : q.sections;
  return by.map((g) => ({ key: g.key, label: g.label, docName: g.docName, items: items.filter((x) => (view === 'role' ? x.roleKey : x.sectionKey) === g.key) })).filter((g) => g.items.length);
}
/** "oldest open: 12 working days", with how many have no known age. */
export function oldestText(items: QueueItem[]): string {
  const ages = items.flatMap((x) => x.clock.openSince.workingDays ?? []);
  const undated = items.length - ages.length;
  if (!ages.length) return 'age not known';
  return `oldest open: ${ageText(Math.max(...ages))}${undated ? `, age not known for ${undated}` : ''}`;
}
export function countsText(items: QueueItem[]): string {
  const n = (f: (x: QueueItem) => boolean) => items.filter(f).length;
  const held = n(IN.holding);
  return [n(IN.open) && `${n(IN.open)} open`, n(IN.assumed) && `${n(IN.assumed)} to confirm`, held && `${held} holding up stories`].filter(Boolean).join(', ');
}

// ---------- follow-up time ----------

/** The typed number, or why it cannot be saved. */
export function parseDays(text: string): { days: number } | { error: string } {
  const days = Number(text.trim());
  return /^\d+$/.test(text.trim()) && days >= MIN_FOLLOW_UP_DAYS && days <= MAX_FOLLOW_UP_DAYS ? { days } : { error: `Type a whole number of working days from ${MIN_FOLLOW_UP_DAYS} to ${MAX_FOLLOW_UP_DAYS}.` };
}

// ---------- copied summary ----------

/** Plain text for an email or a status note. Roles only: it never names a person. */
export function summaryText(q: QuestionQueue, items: QueueItem[], who: string, filter?: string): string {
  const held = storiesHeld(items);
  const lines = [
    `Questions waiting for an answer, ${q.projectKey}, ${queueDate(q.today)}`,
    `${who}${filter ? `, only: ${filter}` : ''}: ${items.length ? countsText(items) : 'none'}.${held ? ` ${plural(held, 'story waits', 'stories wait')} on them.` : ''}`,
    `Follow-up time: ${followUpText(q.followUp)}.`, '',
  ];
  for (const x of items) {
    const parts = [
      `${STATE_LABEL[x.state]}${x.blocking ? ', blocking' : ''}`, openText(x.clock), roleText(x.clock), x.pastFollowUp ? followUpMark(q.followUp) : undefined,
      holdsText(x, q.work).replace(/\.$/, ''), x.pole?.sentence.replace(/\.$/, ''), askedLines(x)[0]?.replace(/\.$/, ''),
    ];
    lines.push(`- ${x.id} (${x.role || 'no role named'}): ${x.question}`, `  ${parts.filter(Boolean).join('. ')}.`);
  }
  return `${lines.join('\n').trimEnd()}\n\n${q.ageNote}`;
}

// ---------- Role home ----------

/** "3 questions wait on this role. The oldest has been open 12 working days." Nothing when the role has none. */
export function noticeText(q: QuestionQueue, role: string): string | undefined {
  const g = findRole(q, role);
  const n = g ? g.open + g.assumed : 0;
  if (!g || !n) return undefined;
  const age = g.oldestWorkingDays === undefined ? `How long ${n === 1 ? 'it has' : 'they have'} been open is not known.`
    : `${n === 1 ? 'It' : 'The oldest'} has been open ${ageText(g.oldestWorkingDays)}.`;
  return `${plural(n, 'question waits', 'questions wait')} on this role. ${age}`;
}
