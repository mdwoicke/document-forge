// Pure helpers behind Plan > Review gates (ReviewGates.tsx): filtering and grouping, the quoted words split for bold
// text, who decided in words, and checking a typed lead time. Every lead time, date and request line is worded in
// shared/gates.ts, which is what keeps the word "placeholder" beside a placeholder.
import {
  gateDate, gateLines, MAX_LEAD_DAYS, type GateField, type GateHit, type GateLine, type GateRow, type GatesReport, type GateState, type GateType, type GateTypeId,
} from '../../../../shared/gates.ts';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const an = (role: string) => `${/^[aeiou]/i.test(role) ? 'an' : 'a'} ${role}`;

/** 'recheck': confirmed once, and the text changed since. */
export type StateFilter = 'all' | GateState | 'recheck';
export type TypeFilter = 'all' | GateTypeId;

export interface GateGroup {
  type: GateType;
  /** Request lines with their rows, in sprint order. */
  lines: { key: string; line: GateLine; rows: GateRow[] }[];
  dismissed: GateRow[];
  /** Over every row of the type, whatever is filtered. */
  counts: Record<GateState, number>;
}

export const rowKey = (r: Pick<GateRow, 'typeId' | 'itemId'>) => `${r.typeId}-${r.itemId}`;

/** One group per review type in use, with the rows the filters leave. A type the filters empty is kept only with no state filter. */
export function groups(r: GatesReport, type: TypeFilter, state: StateFilter): GateGroup[] {
  const out: GateGroup[] = [];
  for (const t of r.types) {
    if (!t.enabled || (type !== 'all' && t.id !== type)) continue;
    const all = r.rows.filter((x) => x.typeId === t.id);
    const rows = state === 'all' ? all : all.filter((x) => (state === 'recheck' ? x.was === 'confirmed' : x.state === state));
    if (!rows.length && state !== 'all') continue;
    const n = (s: GateState) => all.filter((x) => x.state === s).length;
    out.push({
      type: t,
      lines: gateLines([t], rows).map((line) => ({
        key: `${t.id}-${line.sprint?.number ?? 'none'}`, line,
        rows: rows.filter((x) => x.state !== 'dismissed' && x.sprint?.number === line.sprint?.number),
      })),
      dismissed: rows.filter((x) => x.state === 'dismissed'),
      counts: { suggested: n('suggested'), confirmed: n('confirmed'), dismissed: n('dismissed') },
    });
  }
  return out;
}

/** "25 suggested, 3 confirmed" */
export function groupCounts(c: Record<GateState, number>): string {
  const parts = [c.confirmed && `${c.confirmed} confirmed`, c.suggested && `${c.suggested} suggested`, c.dismissed && `${c.dismissed} dismissed`].filter(Boolean);
  return parts.join(', ') || 'Nothing found';
}

/** What "Confirm all" covers: the suggestions on the page whose text has not changed since an earlier decision. */
export function bulkRows(r: GatesReport, typeId: GateTypeId): { itemId: string; textHash: string }[] {
  return r.rows.filter((x) => x.typeId === typeId && x.state === 'suggested' && !x.changed).map((x) => ({ itemId: x.itemId, textHash: x.textHash }));
}

/** The quote in pieces; `strong` pieces are the words that raised the flag. */
export function quoteParts(h: GateHit): { text: string; strong: boolean }[] {
  const out: { text: string; strong: boolean }[] = [];
  let at = 0;
  for (const m of [...h.marks].sort((a, b) => a.at - b.at)) {
    if (m.at > at) out.push({ text: h.quote.slice(at, m.at), strong: false });
    out.push({ text: h.quote.slice(m.at, m.at + m.length), strong: true });
    at = m.at + m.length;
  }
  if (at < h.quote.length) out.push({ text: h.quote.slice(at), strong: false });
  return out;
}

const FIELD: Record<GateField, string> = {
  title: 'title', description: 'description', acceptance: 'acceptance criteria', statement: 'requirement', source: 'source document', group: '',
};
/** "STO-002, acceptance criteria" */
export const hitLabel = (h: GateHit) => (FIELD[h.field] ? `${h.itemId}, ${FIELD[h.field]}` : h.itemId);

/** "Confirmed by a reviewer on 19 Dec 2026". A role, never a name. */
export function decidedText(r: GateRow): string {
  if (!r.decidedRole || r.state === 'suggested') return '';
  const what = r.state === 'dismissed' ? 'Dismissed' : r.origin === 'person' ? 'Added' : 'Confirmed';
  return `${what} by ${an(r.decidedRole)}${r.decidedAt ? ` on ${gateDate(r.decidedAt)}` : ''}`;
}
/** "Set by an author on 19 Dec 2026", or what is still missing. */
export function leadSetText(t: GateType): string {
  return t.leadConfirmed ? `Set by ${an(t.leadSetByRole ?? 'person')}${t.leadSetAt ? ` on ${gateDate(t.leadSetAt)}` : ''}` : 'Placeholder, not confirmed';
}

/** The number typed, or why it cannot be saved. */
export function parseLead(text: string): { days?: number; problem?: string } {
  const v = text.trim();
  if (!v) return { problem: 'Enter the number of working days.' };
  if (!/^\d+$/.test(v) || Number(v) > MAX_LEAD_DAYS) return { problem: `Enter a whole number from 0 to ${MAX_LEAD_DAYS}.` };
  return { days: Number(v) };
}

/** The item a person typed or picked: "STO-002" or "STO-002 Encrypt resident data". */
export function findItem(r: Pick<GatesReport, 'items'>, text: string): GatesReport['items'][number] | undefined {
  const id = text.trim().split(/\s+/)[0]?.toUpperCase();
  return r.items.find((x) => x.id.toUpperCase() === id);
}
