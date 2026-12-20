// The CSV of the Review gates page. Every cell that holds a placeholder lead time, or a date worked out from one, has the
// word "placeholder" in the cell itself, so it survives a sort, a filter or a copy of one column.
import { hiddenText, STATE_WORDS, TIMING_WORDS, type GateHit, type GatesReport } from '../../../shared/gates.ts';
import { csvField } from '../jira/export.ts';

export const GATE_CSV_HEADERS = [
  'Review', 'Item', 'Title', 'Requirements', 'State', 'Sprint', 'Needed by (sprint start)', 'Lead time (working days)', 'Lead time confirmed',
  'Request by', 'Date status', 'Why', 'Found by', 'Reason given', 'Decided by role', 'Decided on', 'Note',
];
/** Text from a document can start with a character a spreadsheet runs as a formula: a leading apostrophe stops it. */
const safe = (x: string) => (/^[\s]*[=+\-@]|^[\t\r]/.test(x) ? `'${x}` : x);
const why = (h: GateHit) => (h.field === 'group' ? h.quote : `${h.itemId}: "${h.quote}"`);

export function gatesCsv(r: GatesReport): string {
  const type = new Map(r.types.map((t) => [t.id, t]));
  const rows = r.rows.map((x) => {
    const t = type.get(x.typeId)!;
    const mark = t.leadConfirmed ? '' : ' (placeholder)';
    const provisional = x.state === 'suggested' ? ' (provisional)' : '';
    const dated = x.state !== 'dismissed' && !!x.requestBy;
    return [
      t.name, x.itemId, x.title, x.requirements.join(' '), x.state === 'suggested' ? 'Suggested, not confirmed' : STATE_WORDS[x.state],
      x.sprint ? String(x.sprint.number) : '', x.sprint?.start ?? '', `${t.leadDays}${mark}`, t.leadConfirmed ? 'Yes' : 'No, placeholder',
      dated ? `${x.requestBy}${mark}${provisional}` : x.noDate ?? '', x.state === 'dismissed' ? '' : `${TIMING_WORDS[x.timing]}${dated ? mark : ''}`,
      x.hits.map(why).join('\n'), x.origin === 'person' ? 'A person' : 'Words in the text', x.reason ?? '', x.decidedRole ?? '', x.decidedAt?.slice(0, 10) ?? '', x.note ?? '',
    ].map(safe);
  });
  // first under the headings, in the same columns, so the file still sorts and filters: what a switched-off review hides
  const off = r.hidden.map((h) => GATE_CSV_HEADERS.map((c) => (c === 'Review' ? h.typeName : c === 'State' ? 'Switched off' : c === 'Note' ? hiddenText(h) : '')));
  return `\uFEFF${[GATE_CSV_HEADERS, ...off, ...rows].map((c) => c.map(csvField).join(',')).join('\r\n')}\r\n`;
}
