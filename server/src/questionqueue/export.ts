// The CSV of the question queue. No cell names a person. While the follow-up time is a placeholder, every cell that
// holds it or was worked out from it has the word "placeholder" in it, so it survives a sort or a copied column.
import { ASKED_LABEL, followUpMark, STATE_LABEL, type QuestionQueue, type QueueItem } from '../../../shared/questionqueue.ts';
import { csvField } from '../jira/export.ts';

export const QUEUE_CSV_HEADERS = [
  'ID', 'Role', 'State', 'Blocking', 'Question', 'Raised on', 'Open since', 'Open since is', 'Working days open', 'Calendar days open',
  'With this role since', 'Working days with this role', 'Asked', 'Pack', 'Pack prepared', 'Pack exported', 'Reply asked for by', 'Source section', 'Requirements',
  'Stories held', 'Stories held in sprints', 'Latest safe answer date', 'Follow-up time (working days)', 'Follow-up time confirmed', 'Follow up',
];
const BASIS = { created: 'The day it was raised', reopened: 'The day it was reopened', 're-addressed': 'The day it was re-addressed', assumed: 'The day it was assumed', 'not-recorded': 'Not recorded' };
/** Text from a document can start with a character a spreadsheet runs as a formula: a leading apostrophe stops it. */
const safe = (x: string) => (/^\s*[=+\-@]/.test(x) ? `'${x}` : x);
const day = (iso?: string) => iso?.slice(0, 10) ?? 'Not recorded';
const num = (n?: number) => (n === undefined ? 'Not known' : String(n));

export function queueCsv(q: QuestionQueue, items: QueueItem[] = q.items): string {
  const mark = q.followUp.confirmed ? '' : ' (placeholder)';
  const rows = items.map((x) => {
    // the newest pack that still asks the question; an earlier one is history and is not exported as "asked"
    const pack = x.packs.find((p) => !p.past);
    return [
      x.id, x.role || 'No role named', STATE_LABEL[x.state], x.blocking ? 'Yes' : 'No', x.question, day(x.clock.raisedAt), day(x.clock.openSince.at), BASIS[x.clock.openSince.basis],
      num(x.clock.openSince.workingDays), num(x.clock.openSince.calendarDays), day(x.clock.withRoleSince.at), num(x.clock.withRoleSince.workingDays),
      ASKED_LABEL[x.asked], pack?.id ?? '', pack ? day(pack.preparedAt) : '', pack ? pack.exportedAt?.slice(0, 10) ?? 'Not exported' : '', pack ? pack.replyBy?.slice(0, 10) ?? 'No date set' : '',
      x.section || 'No source section', x.requirements.map((r) => r.id).join(' '), String(x.holds.length), String(x.holdsPlanned),
      x.pole ? x.pole.latestSafe.date || 'None: go-live moves even if it is answered today' : '', `${q.followUp.days}${mark}`, q.followUp.confirmed ? 'Yes' : 'No, placeholder',
      x.pastFollowUp === undefined ? 'Not known' : x.pastFollowUp ? followUpMark(q.followUp) : `No${mark}`,
    ].map(safe);
  });
  return `\uFEFF${[QUEUE_CSV_HEADERS, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n')}\r\n`;
}
