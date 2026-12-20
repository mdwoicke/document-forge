// Builds the block list of one document. Block ids are `<doc>:<key>`, where the key is derived from content identity
// (a node id, a section key, a fixed section name), never from a counter or a random value.
import type { DocBlock, DocType, GraphNode, Confidence } from '../../../shared/types.ts';
import type { Graph } from './graph.ts';

type RowIn = { cells: (string | number | undefined | null)[]; refs?: string[]; assumption?: boolean; tag?: string; nodes?: GraphNode[] };
type ItemIn = { text: string; refs?: string[]; assumption?: boolean; nodes?: GraphNode[] };

export function cleanKey(key: string): string {
  return key.replace(/[\/\\?#%\s]+/g, '-');
}

export class DocBuilder {
  readonly type: DocType;
  readonly g: Graph;
  readonly blocks: DocBlock[] = [];
  private ids = new Set<string>();

  constructor(type: DocType, g: Graph) {
    this.type = type;
    this.g = g;
  }

  id(key: string): string {
    const base = `${this.type}:${cleanKey(key)}`;
    let id = base;
    let n = 2;
    while (this.ids.has(id)) id = `${base}~${n++}`;
    this.ids.add(id);
    return id;
  }

  h(key: string, level: 1 | 2 | 3, text: string): this {
    this.blocks.push({ id: this.id(`h:${key}`), t: 'h', level, text });
    return this;
  }

  /** A paragraph. Passing `nodes` sets refs and the assumption flag from them. */
  p(key: string, text: string, opts: { refs?: string[]; nodes?: GraphNode[]; assumption?: boolean; confidence?: Confidence } = {}): this {
    const refs = mergeRefs(opts.refs, opts.nodes);
    const assumption = opts.assumption ?? anyAssumption(opts.nodes);
    const b: DocBlock = { id: this.id(`p:${key}`), t: 'p', text };
    if (refs.length) b.refs = refs;
    if (assumption) b.assumption = true;
    const conf = opts.confidence ?? lowestConfidence(opts.nodes);
    if (conf) b.confidence = conf;
    this.blocks.push(b);
    return this;
  }

  list(key: string, items: ItemIn[], ordered = false): this {
    const out = items.map((i) => {
      const refs = mergeRefs(i.refs, i.nodes);
      const it: { text: string; refs?: string[]; assumption?: boolean } = { text: i.text };
      if (refs.length) it.refs = refs;
      if (i.assumption ?? anyAssumption(i.nodes)) it.assumption = true;
      return it;
    });
    const b: DocBlock = { id: this.id(`list:${key}`), t: 'list', items: out };
    if (ordered) b.ordered = true;
    this.blocks.push(b);
    return this;
  }

  table(key: string, columns: string[], rows: RowIn[]): this {
    const out = rows.map((r) => {
      const refs = mergeRefs(r.refs, r.nodes);
      const row: { cells: string[]; refs?: string[]; assumption?: boolean; tag?: string } = {
        cells: columns.map((_, i) => cell(r.cells[i])),
      };
      if (refs.length) row.refs = refs;
      if (r.assumption ?? anyAssumption(r.nodes)) row.assumption = true;
      if (r.tag) row.tag = r.tag;
      return row;
    });
    this.blocks.push({ id: this.id(`table:${key}`), t: 'table', columns, rows: out });
    return this;
  }

  mermaid(key: string, code: string, opts: { refs?: string[]; flowId?: string } = {}): this {
    const b: DocBlock = { id: this.id(`mermaid:${key}`), t: 'mermaid', code };
    if (opts.refs?.length) b.refs = [...new Set(opts.refs)];
    if (opts.flowId) b.flowId = opts.flowId;
    this.blocks.push(b);
    return this;
  }

  callout(key: string, tone: 'question' | 'assumption' | 'risk' | 'info', text: string, refs?: string[]): this {
    const b: DocBlock = { id: this.id(`callout:${key}`), t: 'callout', tone, text };
    if (refs?.length) b.refs = [...new Set(refs)];
    this.blocks.push(b);
    return this;
  }

  /** The standard empty-state sentence: what is missing and which stage produces it. */
  missing(key: string, what: string, stage: string): this {
    return this.callout(`missing:${key}`, 'info', `${what} ${stage}`);
  }

  /** Every open question among `questions`, as question callouts. */
  questions(key: string, questions: GraphNode<{ question: string; addressedTo: string; blocking: boolean; answer?: string }>[]): this {
    for (const q of questions) {
      if (q.data?.answer) continue;
      const block = q.data?.blocking ? ' This question blocks the design.' : '';
      this.callout(`${key}:${q.id}`, 'question', `${q.id}: ${q.data?.question ?? q.title} (to ${q.data?.addressedTo ?? 'an unnamed role'}).${block}`, [q.id]);
    }
    return this;
  }
}

export function cell(v: string | number | undefined | null): string {
  if (v === undefined || v === null) return '';
  return String(v);
}

export function mergeRefs(refs?: string[], nodes?: GraphNode[]): string[] {
  return [...new Set([...(refs ?? []), ...(nodes ?? []).map((n) => n.id)])];
}

export function anyAssumption(nodes?: GraphNode[]): boolean {
  return !!nodes?.some((n) => n.assumption);
}

function lowestConfidence(nodes?: GraphNode[]): Confidence | undefined {
  if (!nodes?.length) return undefined;
  if (nodes.some((n) => n.confidence === 'low')) return 'low';
  if (nodes.some((n) => n.confidence === 'medium')) return 'medium';
  return undefined;
}

// ---------- text helpers ----------

export function joinIds(nodes: { id: string }[], none = 'None'): string {
  return nodes.length ? nodes.map((n) => n.id).join(', ') : none;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export function sentence(s: string): string {
  const t = (s ?? '').trim();
  if (!t) return t;
  return /[.!?:]$/.test(t) ? t : `${t}.`;
}

export function listText(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
