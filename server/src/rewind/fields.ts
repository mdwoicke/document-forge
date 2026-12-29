// Project rewind: an item's contents in plain words, and what is different between two of its states.
import type { Item } from './asof.ts';
import type { RewindField } from '../../../shared/rewind.ts';

const LABEL: Record<string, string> = {
  statement: 'Statement', type: 'Type', priority: 'Priority', capabilityRef: 'Capability', sourceRef: 'Number in the source', actor: 'Actor',
  quality: 'Quality score', change: 'Mark from the new version', previousStatement: 'Earlier statement', number: 'Number', level: 'Level', description: 'Description',
  acceptance: 'Acceptance criteria', estimate: 'Estimate', invest: 'Story checks', workType: 'Kind of work', sprint: 'Sprint', rank: 'Order in the plan', labels: 'Labels',
  system: 'System', changeType: 'Change', effortDays: 'Effort in days', sequence: 'Sequence', owner: 'Owner', layer: 'Test layer', preconditions: 'Preconditions',
  steps: 'Steps', testData: 'Test data', expected: 'Expected result', automation: 'Automation', uat: 'User acceptance test', raidType: 'Kind', probability: 'Probability',
  impact: 'Impact', mitigation: 'Mitigation', question: 'Question', addressedTo: 'Addressed to', why: 'Why it is asked', blocking: 'Blocking', answer: 'Answer',
  answeredBy: 'Answered by', answeredAt: 'Answered on', readdressedTo: 'Now addressed to', readdressedBy: 'Addressed again by', readdressedAt: 'Addressed again on',
  dataType: 'Data type', pii: 'Personal data', allowedValues: 'Allowed values', definition: 'Definition', aliases: 'Also called', body: 'Text', heading: 'Heading',
  order: 'Order in the document', carried: 'Compared with the template', changeNote: 'What changed', docType: 'Document', sectionKey: 'Section', severity: 'Severity', state: 'State',
  openedAt: 'Opened on', closedAt: 'Closed on', changeFromCurrent: 'Change from today',
};
const STATUS: Record<string, string> = { draft: 'Draft', approved: 'Approved', stale: 'Out of date', retired: 'Removed' };
export const labelOf = (key: string): string => LABEL[key] ?? key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/ [A-Z](?=[a-z])/g, (c) => c.toLowerCase());
export const statusWord = (s: string): string => STATUS[s] ?? s;

const PERSON = new Set(['answeredBy', 'readdressedBy']);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/** Any stored value as text a person can read: lists one per line, nested values as "Label: value". */
export function plain(v: unknown, key = '', name: (id: string) => string = (id) => id): string {
  if (empty(v)) return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string') return PERSON.has(key) ? name(v) : v;
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return v.map((x, i) => (key === 'steps' || key === 'body' ? '' : v.length > 1 && isObj(x) ? `${i + 1}. ` : '') + line(x, key, i, name)).filter(Boolean).join('\n');
  if (key === 'estimate') { const e = v as { points?: number; reasoning?: string }; return `${e.points ?? 0} ${e.points === 1 ? 'point' : 'points'}${e.reasoning ? `. ${e.reasoning}` : ''}`; }
  if (key === 'invest') { const f = (v as { failures?: string[] }).failures ?? []; return f.length ? f.join('\n') : 'Every check passes'; }
  if (key === 'quality') {
    const q = v as { overall?: number; ambiguity?: number; testability?: number; completeness?: number; issues?: { note: string }[] };
    return [`${q.overall ?? 0} of 100 (clarity ${q.ambiguity ?? 0}, testability ${q.testability ?? 0}, completeness ${q.completeness ?? 0})`, ...(q.issues ?? []).map((i) => i.note)].join('\n');
  }
  return Object.entries(v as object).filter(([, x]) => !empty(x)).map(([k, x]) => `${labelOf(k)}: ${plain(x, k, name)}`).join('\n');
}
function line(x: unknown, key: string, i: number, name: (id: string) => string): string {
  if (!isObj(x)) return plain(x, '', name);
  if (key === 'acceptance') return `Given ${x.given}, when ${x.when}, then ${x.then}`;
  if (key === 'steps' && 'action' in x) return `${i + 1}. ${x.action}${x.expected ? ` Expected: ${x.expected}` : ''}`;
  if (key === 'steps') return `${i + 1}. ${x.label}${x.lane ? ` (${x.lane})` : ''}`;
  if (key === 'body') {
    if (typeof x.text === 'string') return x.text;
    if (Array.isArray(x.items)) return (x.items as { text?: string }[]).map((t) => `- ${t.text ?? ''}`).join('\n');
    if (Array.isArray(x.rows)) return [(x.columns as string[] ?? []).join(' | '), ...(x.rows as { cells: string[] }[]).map((r) => r.cells.join(' | '))].join('\n');
    return x.t === 'mermaid' ? 'A diagram' : '';
  }
  return Object.entries(x).filter(([, y]) => !empty(y)).map(([k, y]) => `${labelOf(k).toLowerCase()} ${plain(y, k, name).replace(/\n/g, ', ')}`).join(', ');
}

const same = (a: unknown, b: unknown) => a === b || (empty(a) && empty(b)) || JSON.stringify(a) === JSON.stringify(b);
/** Quotes behind an item. A new version of a document moves every sentence id, so only the words are compared. */
const quotes = (n: Item) => (n.citations ?? []).map((c) => c.quote ?? '').filter(Boolean);

/** Data keys that differ, in the order they are stored. */
function dataKeys(a: Item, b: Item): string[] {
  return [...new Set([...Object.keys(a.data ?? {}), ...Object.keys(b.data ?? {})])].filter((k) => !same(a.data?.[k], b.data?.[k]));
}
/** What is different, as labels: ["Status", "Statement"]. Empty when a person would see no difference. */
export function changesBetween(a: Item, b: Item): string[] {
  if (a === b || (a.rev === b.rev && a.createdAt === b.createdAt)) return [];
  const out: string[] = [];
  if (a.title !== b.title) out.push('Title');
  if (a.status !== b.status) out.push('Status');
  out.push(...dataKeys(a, b).map(labelOf));
  if (a.confidence !== b.confidence) out.push('Confidence');
  if (a.assumption !== b.assumption) out.push('Assumption');
  return out;
}

/** The whole item then, beside the item now. Changed fields first; a field empty on both sides is left out. */
export function fieldsOf(then: Item, now: Item | undefined, name: (id: string) => string): RewindField[] {
  const rows: RewindField[] = [];
  const add = (label: string, a: unknown, b: unknown, key = '') => {
    const x = plain(a, key, name); const y = now ? plain(b, key, name) : undefined;
    if (!x && !y) return;
    rows.push({ label, then: x, ...(y === undefined ? {} : { now: y }), changed: y !== undefined && x !== y });
  };
  add('Title', then.title, now?.title);
  add('Status', statusWord(then.status), now && statusWord(now.status));
  add('Why it is out of date', then.staleReason, now?.staleReason);
  for (const k of new Set([...Object.keys(then.data ?? {}), ...Object.keys(now?.data ?? {})])) add(labelOf(k), then.data?.[k], now?.data?.[k], k);
  add('Confidence', then.confidence, now?.confidence);
  add('Assumption', then.assumption, now?.assumption);
  add('Quoted from the source', quotes(then), now && quotes(now));
  return [...rows.filter((r) => r.changed), ...rows.filter((r) => !r.changed)];
}

/** One revision against the one before it, as short plain sentences. */
export function revisionWords(before: Item, after: Item): string[] {
  const out: string[] = [];
  for (const l of changesBetween({ ...before, rev: -1 }, after)) {
    if (l === 'Status') out.push(`Status: ${statusWord(before.status).toLowerCase()} to ${statusWord(after.status).toLowerCase()}`);
    else out.push(`${l} changed`);
  }
  if (!out.length) out.push(same(quotes(before), quotes(after)) ? 'Saved again with no visible change' : 'Quoted source sentences changed');
  return out;
}
