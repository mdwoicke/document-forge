// The plain text a person can copy and send. The app never sends it. Built from ids, titles, dates and roles only, so it
// says exactly what the alert on the screen says. Pure: `saved` and the alert are given, nothing is read.
import type { SlipAlert } from '../../../shared/waitmap.ts';
import { longDate } from '../docs/people.ts';
import { localToday } from '../gates/dates.ts';

export const day = (iso: string) => longDate(iso, true);
const MAX_LISTED = 10;

const sprintWords = (n: number | null | undefined) => (n === null ? 'not in a sprint' : `sprint ${n}`);
function waiterLine(w: SlipAlert['waiting'][number]): string {
  const when = w.sprintNow === undefined ? '' : w.sprintThen === undefined || w.sprintThen === w.sprintNow
    ? `, sprint forecast: ${sprintWords(w.sprintNow)}` : `, sprint forecast: ${sprintWords(w.sprintNow)} (it was ${sprintWords(w.sprintThen)})`;
  return `- ${w.id} ${w.title}${when}${w.groups.length ? ` [${w.groups.join('; ')}]` : ''}`;
}

export function alertMessage(a: Omit<SlipAlert, 'message'>, projectKey: string, savedAt: string): string {
  const n = a.waiting.length;
  const lines = [
    a.against === 'baseline' ? `${projectKey}: something other work waits on has moved` : `${projectKey}: something other work waits on is later than the plan allows`,
    '', `What moved: ${a.what}`,
  ];
  if (n) {
    lines.push('', `Who waits on it (${n} ${n === 1 ? 'story' : 'stories'}):`, ...a.waiting.slice(0, MAX_LISTED).map(waiterLine));
    if (n > MAX_LISTED) lines.push(`- and ${n - MAX_LISTED} more`);
  }
  if (a.goLive.line) lines.push('', `Go-live: ${a.goLive.line}`);
  lines.push('', `What to do next: ${a.next}`, '', a.against === 'baseline' ? `Compared with the plan saved on ${day(localToday(new Date(savedAt)))}.` : 'Compared with the plan as it is today.');
  return lines.join('\n');
}
