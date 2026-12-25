// Small helpers shared by every dataset and recipe. Keep this file dependency-free.
import type { GraphNode } from '../../../shared/types.ts';
import type { AskBlock, AskColumn, AskDatum, AskItem, AskRef, AskTone } from '../../../shared/ask.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "24 Dec 2026" from an ISO string, or "" when it cannot be read. */
export function day(iso: string | undefined | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
/** Cut text to n characters on a word boundary, with "..." when cut. */
export function clip(s: string | undefined | null, n = 160): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}...`;
}
/** Count values, most common first. */
export function tally<T>(rows: T[], key: (r: T) => string | undefined | null): { label: string; value: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) { const k = key(r) || 'Not set'; m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}
/** "approved" -> "Approved", "data-element" -> "Data element". */
export const words = (s: string) => { const t = s.replace(/[-_]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : t; };

const STATUS_TONE: Record<string, AskTone> = {
  approved: 'green', passed: 'green', pass: 'green', done: 'green', answered: 'green', high: 'neutral',
  draft: 'neutral', medium: 'neutral', ready: 'teal', running: 'teal', 'awaiting-approval': 'amber',
  stale: 'amber', assumed: 'amber', open: 'amber', skipped: 'neutral', blocked: 'amber', low: 'red',
  failed: 'red', fail: 'red', error: 'red', retired: 'neutral', locked: 'neutral',
};
export const toneOf = (status: string | undefined): AskTone | undefined => (status ? STATUS_TONE[status.toLowerCase()] : undefined);

export const bars = (title: string, data: AskDatum[], opts: { unit?: string; keepOrder?: boolean } = {}): AskBlock => ({ type: 'bars', title, data, ...opts });
/** A ring of at most 6 slices; anything beyond the 5 largest is folded into "Other". */
export function ring(title: string, data: AskDatum[], center?: { value: string; label: string }): AskBlock {
  const sorted = [...data].filter((d) => d.value > 0).sort((a, b) => b.value - a.value);
  const top = sorted.length > 6 ? [...sorted.slice(0, 5), { label: 'Other', value: sorted.slice(5).reduce((s, d) => s + d.value, 0), tone: 'neutral' as AskTone }] : sorted;
  return { type: 'ring', title, data: top, ...(center ? { center } : {}) };
}
export const stats = (items: { label: string; value: string | number; tone?: AskTone; note?: string; ref?: string }[]): AskBlock => ({ type: 'stats', items: items.map((i) => ({ ...i, value: String(i.value) })) });
export const text = (md: string): AskBlock => ({ type: 'text', md });
export const callout = (tone: AskTone, md: string): AskBlock => ({ type: 'callout', tone, md });
/** A table cut to `max` rows; `total` is set when rows were left out. */
export function table(columns: AskColumn[], rows: Record<string, string | number | null>[], opts: { title?: string; max?: number } = {}): AskBlock {
  const max = opts.max ?? 25;
  return { type: 'table', ...(opts.title ? { title: opts.title } : {}), columns, rows: rows.slice(0, max), ...(rows.length > max ? { total: rows.length } : {}) };
}
export const asItem = (n: Pick<GraphNode, 'id' | 'kind' | 'title' | 'status'>, note?: string): AskItem => ({ id: n.id, kind: n.kind, title: clip(n.title, 140), status: n.status, tone: toneOf(n.status), ...(note ? { note } : {}) });
/** A linked list of items cut to `max`; `total` is set when items were left out. */
export function items(list: AskItem[], opts: { title?: string; max?: number } = {}): AskBlock {
  const max = opts.max ?? 12;
  return { type: 'items', ...(opts.title ? { title: opts.title } : {}), items: list.slice(0, max), ...(list.length > max ? { total: list.length } : {}) };
}
export const asRef = (n: Pick<GraphNode, 'id' | 'kind' | 'title'>): AskRef => ({ id: n.id, kind: n.kind, title: clip(n.title, 120) });
/** A link to one of the project's screens, e.g. screenRef('VEEF', 'tests', 'Tests'). */
export const screenRef = (projectKey: string, screen: string, title: string): AskRef => ({ id: `screen:${screen}`, kind: 'screen', title, route: `/p/${encodeURIComponent(projectKey)}/${screen}` });
/** One line per item for the model: "REQ-012 [approved] Title". */
export const line = (n: Pick<GraphNode, 'id' | 'title' | 'status'>, extra?: string) => `${n.id} [${n.status}] ${clip(n.title, 150)}${extra ? ` | ${extra}` : ''}`;
