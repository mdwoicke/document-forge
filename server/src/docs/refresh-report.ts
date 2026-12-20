// The "Change report" of one refresh batch (shared/refresh.ts), as a DocModel the existing exporters lay out as Word,
// PDF or Markdown: per document, the version step, the counts, what caused it, then every delta with its section and
// before and after text. Pure.
import type { DocBlock, DocModel } from '../../../shared/types.ts';
import type { RefreshBatch } from '../../../shared/refresh.ts';

const KIND_WORD = { added: 'Added', removed: 'Removed', changed: 'Changed' } as const;

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const countsText = (c: { added: number; removed: number; changed: number }) => `${c.changed} changed, ${c.added} added, ${c.removed} removed`;

/** Long before or after text is cut for the report table; the app shows it whole. */
function cut(s: string | undefined, max = 1200): string {
  const t = (s ?? '').trim();
  return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t;
}

export function changeReportModel(batch: RefreshBatch & { seq?: number }, projectId: string, projectName: string): DocModel {
  const blocks: DocBlock[] = [];
  const id = (k: string) => `change-report:${k}`;
  const first = batch.documents.filter((d) => d.fromVersion === 0);
  const moved = batch.documents.filter((d) => d.fromVersion > 0);
  blocks.push({ id: id('h:about'), t: 'h', level: 1, text: 'About this refresh' });
  blocks.push({ id: id('p:about'), t: 'p', text: `${projectName}: ${plural(batch.docs, 'document')} saved as new versions on ${when(batch.at)} by ${batch.by}. ${batch.note}` });
  blocks.push({
    id: id('table:summary'), t: 'table', columns: ['Document', 'Version', 'Changed', 'Added', 'Removed'],
    rows: batch.documents.map((d) => ({ cells: [d.title, d.fromVersion ? `${d.fromVersion} to ${d.toVersion}` : `First saved version (${d.toVersion})`, String(d.counts.changed), String(d.counts.added), String(d.counts.removed)] })),
  });
  if (batch.unchanged.length) blocks.push({ id: id('p:unchanged'), t: 'p', text: `${plural(batch.unchanged.length, 'document')} ${batch.unchanged.length === 1 ? 'was' : 'were'} already up to date and kept ${batch.unchanged.length === 1 ? 'its' : 'their'} last saved version.` });
  if (first.length) blocks.push({ id: id('p:first'), t: 'p', text: `${plural(first.length, 'document')} ${first.length === 1 ? 'was' : 'were'} saved for the first time. Changes to ${first.length === 1 ? 'it' : 'them'} are listed from the next refresh on.` });

  for (const d of moved) {
    const k = d.type;
    blocks.push({ id: id(`h:${k}`), t: 'h', level: 1, text: `${d.title}: version ${d.fromVersion} to ${d.toVersion}` });
    blocks.push({ id: id(`p:${k}:counts`), t: 'p', text: `${countsText(d.counts)}.` });
    if (d.causes.length) {
      blocks.push({ id: id(`h:${k}:why`), t: 'h', level: 2, text: 'Why it changed' });
      blocks.push({ id: id(`list:${k}:why`), t: 'list', items: d.causes.map((c) => ({ text: `${c.text.replace(/\.+$/, '')}${c.by ? ` (${c.by}${c.at ? `, ${when(c.at)}` : ''})` : ''}.`, ...(/^[A-Z]{1,4}-[\w.]+$/.test(c.id) ? { refs: [c.id] } : {}) })) });
    }
    if (d.deltas.length) {
      blocks.push({ id: id(`h:${k}:deltas`), t: 'h', level: 2, text: 'What changed' });
      blocks.push({
        id: id(`table:${k}:deltas`), t: 'table', columns: ['Section', 'Change', 'Before', 'After'],
        rows: d.deltas.map((x) => ({ cells: [x.section || '(start of the document)', KIND_WORD[x.kind], cut(x.before), cut(x.after)], ...(x.refs.length ? { refs: x.refs.slice(0, 12) } : {}) })),
      });
    }
  }
  return {
    type: 'share-pack', title: 'Change report', projectId, version: batch.seq ?? 1, generatedAt: batch.at, blocks,
    stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 },
  };
}
