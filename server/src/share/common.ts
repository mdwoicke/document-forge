// Shared pieces of the share packs: audience keys, plain-words helpers, the opening (PackHeader), the reply table and
// the closing paragraph. A pack is written for a busy senior reader who has never seen the app: roles and parties
// only (never a person's name), short sentences, and every item readable on its own.
import type { GraphNode, QuestionData, RequirementData } from '../../../shared/types.ts';
import type { PackAudience, PackHeader, PackItem, PackKind, ReplyTableHint } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import type { DocBuilder } from '../docs/builder.ts';
import { plainWords, roleOrUnassigned } from '../docs/renderers/plain.ts';
import { sourceIdText } from '../docs/signals.ts';

/** The DocType of every pack. Not one of the registered documents. */
export const PACK_TYPE = 'share-pack' as const;

/** The audience key of a role, a party or the document's author: "role:enrollment-operations-manager". */
export function audienceKey(kind: PackAudience['kind'], label: string): string {
  if (kind === 'author') return 'author';
  return `${kind}:${label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unnamed'}`;
}

/** The label the documents use for the author: a role, never a person. */
export const AUTHOR_LABEL = 'Requirements author';

/** The role a question is addressed to now: the role it was re-addressed to, else the one the quality review chose. */
export function questionRole(q: GraphNode<QuestionData>): string {
  return roleOrUnassigned(q.data?.readdressedTo || q.data?.addressedTo);
}

/** A model-made or stored text in plain words, with "[to be confirmed]" placeholders kept readable. */
export function plain(text: string | undefined): string {
  return plainWords((text ?? '').trim())
    .replace(/\[\s*to be confirmed\s*\]/gi, '(to be confirmed)')
    .replace(/\bBRD\b/g, 'business requirements document')
    .replace(/\bFRD\b/g, 'functional requirements document');
}

/** Shorten to about `max` characters at a word boundary. */
export function clip(text: string, max = 260): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 3).replace(/\s+\S*$/, '')}...`;
}

/** "REQ-011 (BR-006, section 2.1 File checks): The hub shall ..." */
export function requirementLine(g: Graph, r: GraphNode<RequirementData>, max = 200): string {
  const src = sourceIdText(g, r);
  const where = src === 'No source id' ? '' : ` (${plain(src)})`;
  return `${r.id}${where}: ${clip(plain(r.data?.statement ?? r.title), max)}`;
}

/** The statements of the given requirements, at most `max` of them, as one cell. */
export function requirementLines(g: Graph, reqs: GraphNode<RequirementData>[], max = 3): string {
  if (!reqs.length) return 'No requirement is linked to this item.';
  const shown = reqs.slice(0, max).map((r) => requirementLine(g, r));
  const more = reqs.length > max ? ` And ${reqs.length - max} more ${reqs.length - max === 1 ? 'requirement' : 'requirements'}.` : '';
  return `${shown.join(' / ')}${more}`;
}

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const byRef = (a: { ref: string }, b: { ref: string }) => natural.compare(a.ref, b.ref);
export const byId = (a: { id: string }, b: { id: string }) => natural.compare(a.id, b.id);

/** What a builder needs besides the graph. */
export interface PackSpec {
  ref: string;
  kind: PackKind;
  audienceKey: string;
  audienceLabel: string;
  audienceKind: PackAudience['kind'];
  projectName: string;
  date: string;
  replyBy?: string;
  note?: string;
  from?: string;
}

/** One candidate audience for a kind of pack, with the items it would carry. */
export interface Candidate { key: string; label: string; kind: PackAudience['kind']; items: PackItem[]; blocking: string[] }

/** Collects candidates by audience key. */
export class Candidates {
  private m = new Map<string, Candidate>();
  add(kind: PackAudience['kind'], label: string, item: PackItem, blocking = false): void {
    const key = audienceKey(kind, label);
    const c = this.m.get(key) ?? this.m.set(key, { key, label, kind, items: [], blocking: [] }).get(key)!;
    if (c.items.some((i) => i.ref === item.ref)) return;
    c.items.push(item);
    if (blocking) c.blocking.push(item.ref);
  }
  list(): Candidate[] {
    for (const c of this.m.values()) c.items.sort(byRef);
    return [...this.m.values()].filter((c) => c.items.length).sort((a, b) => (a.kind === 'author' ? 1 : 0) - (b.kind === 'author' ? 1 : 0) || a.label.localeCompare(b.label));
  }
}

const DATE_WORDS = (iso?: string): string | undefined => {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return undefined;
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};
export const dateWords = DATE_WORDS;

/** The four "how to reply" steps every pack carries. */
export function howToReply(ref: string, what: string): string[] {
  return [
    `Fill in the empty boxes in this document: ${what}. A short answer is fine.`,
    'Keep the reference numbers in the first column as they are. They are how your answers are matched back.',
    'Save the document and email it back to the sender.',
    `Or simply reply to the email, quoting each reference number with your answer, and ${ref} in the subject.`,
  ];
}

/** The opening of a pack. */
export function header(spec: PackSpec, title: string, ask: string, what: string, figures: PackHeader['figures']): PackHeader {
  return {
    ref: spec.ref, kind: spec.kind, title, projectName: spec.projectName, preparedFor: spec.audienceLabel,
    ...(spec.from ? { from: spec.from } : {}), date: spec.date, ...(spec.replyBy ? { replyBy: spec.replyBy } : {}),
    ask, howToReply: howToReply(spec.ref, what), ...(figures?.length ? { figures } : {}), ...(spec.note ? { note: spec.note } : {}),
  };
}

/** A table whose rows the recipient fills in. Rows carry no refs or amber marks: the Ref column is the reference. */
export function replyTable(b: DocBuilder, key: string, columns: string[], rows: string[][], hint: ReplyTableHint, opts: { wide?: boolean; sheet?: string } = {}): void {
  b.table(key, columns, rows.map((cells) => ({ cells })));
  const t = b.blocks[b.blocks.length - 1];
  if (t.t === 'table') {
    t.reply = hint;
    if (opts.wide) t.wide = true;
    if (opts.sheet) t.sheet = opts.sheet;
  }
}

/** The closing paragraph. */
export function whatNext(b: DocBuilder, spec: PackSpec, settles: string): void {
  b.h('next', 1, 'What happens next');
  const by = dateWords(spec.replyBy);
  b.p('next', `When your reply arrives, the project team reads each answer against its reference number and checks it with you if anything is unclear. ${settles} Nothing is changed until a member of the team has reviewed your reply.${by ? ` A reply by ${by} keeps the work on schedule.` : ''} If an item is not yours to answer, say who should answer it and we will ask them.`);
}
