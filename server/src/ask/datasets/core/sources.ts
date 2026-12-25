// Source documents: the list, their sections, their sentences, what the scrubber removed, and the search over everything.
import type { AskItem } from '../../../../../shared/ask.ts';
import type { GraphNode, NodeKind, OutlineNode, Sentence } from '../../../../../shared/types.ts';
import { bars, clip, day, items, plural, table, tally, words } from '../../lib.ts';
import type { Dataset } from '../../types.ts';
import { gist } from './items.ts';
import { DOC_TYPE_WORD, KIND_MANY, LOOSE, bestHits, dataset, findDocs, findIds, itemOf, kindFilter, lineOf, limitOf, none, norm, personName, pick, quoteBlock, refsOf, route, rowsText, search, sentenceTag, tallyText, termsOf, type DocInfo, type Snap } from './snap.ts';

const FORMAT: Record<string, string> = { docx: 'Word', pdf: 'PDF', xlsx: 'Excel', md: 'Markdown', txt: 'Text', drawio: 'draw.io diagram', vsdx: 'Visio diagram', csv: 'CSV', vtt: 'Transcript', srt: 'Transcript' };
export const SCRUB_WORD: Record<string, string> = {
  ssn: 'Social Security numbers', phone: 'Phone numbers', email: 'Email addresses', dob: 'Dates of birth', 'member-id': 'Member ids', mrn: 'Medical record numbers', name: 'Names of people', address: 'Street addresses', npi: 'Provider ids (NPI)', account: 'Account numbers', ip: 'Network addresses',
};
export interface ScrubFact { doc: DocInfo; counts: { label: string; value: number }[]; total: number; staff: string }
/** Counts only. The report also holds masked previews and placeholders of what was removed: neither is ever read out here. */
export function scrubFacts(s: Snap): ScrubFact[] {
  return s.docs.filter((d) => d.version).map((doc) => {
    const r = doc.version!.scrub; const counts = Object.entries(r.counts ?? {}).filter(([, n]) => n > 0).map(([k, value]) => ({ label: SCRUB_WORD[k] ?? words(k), value }));
    const staff = r.pinnedFor === 'sample' ? 'Sample document with invented names, which are kept' : r.staffCaptureFailed ? 'The reader for staff names failed, so some may be left' : (r.profile ?? 1) >= 2 ? 'Staff names were removed too' : 'Uploaded before staff names were removed, so they may still be in it';
    return { doc, counts, total: counts.reduce((t, c) => t + c.value, 0), staff };
  });
}
export const scrubTotals = (f: ScrubFact[]) => tally(f.flatMap((x) => x.counts.flatMap((c) => Array<string>(c.value).fill(c.label))), (x) => x);

const inSection = (x: Sentence, o: OutlineNode) => x.idx >= o.firstSentence && x.idx <= o.lastSentence;
/** Sentences matching the words, best first. Headings alone say nothing, so they are left out unless nothing else matches. */
export function findSentences(s: Snap, q: string | undefined, docs: DocInfo[] = s.docs) {
  const list = docs.flatMap((d) => s.sentences(d.doc.id)); const body = list.filter((x) => x.kind !== 'heading');
  const b = bestHits(search(body, q, (x) => s.sentenceHay(x)), q);
  return b.hits.length ? b : bestHits(search(list, q, (x) => s.sentenceHay(x)), q);
}
const quotes = (s: Snap, list: Sentence[], max = 5) => Object.fromEntries(list.slice(0, max).map((x, i) => [`quote${i + 1}`, quoteBlock(s, x)]));
const said = (s: Snap, x: Sentence, n = 380) => { const by = s.citedBy().get(x.id) ?? []; return `"${clip(x.text, n)}" (${sentenceTag(s, x)})${by.length ? ` | Used by ${by.slice(0, 6).join(', ')}` : ''}`; };

export const SOURCES: Dataset[] = [
  dataset({
    id: 'search.everything', title: 'Search everything',
    describe: 'Searches every item (titles and full text) and every source sentence for words, and returns the best matches of each. Pick it for any question about a topic, name or value when no other dataset clearly fits, or to find the ids to look up next. Params: q = the topic words, without question words; kind = only that kind of item; limit (default 24 items, max 50).',
    run(s, p) {
      if (!p.q?.trim()) return none('Search', 'No search words were given.');
      const k = norm(p.kind); const named = findIds(s, p.q.match(/\b[A-Za-z]{1,4}-\d[\d.]*\b/g) ?? []).found;
      const kf = kindFilter(p.kind); const every = search(s.g.nodes.filter(kf.test), p.q, (n) => s.hay(n)); const hit = bestHits(every, p.q);
      // when few hold every word, the ones that miss a single word follow them
      const less = termsOf(p.q).length - 1; const close = !hit.loose && hit.hits.length < 8 && less > 0 ? every.filter((h) => h.matched === less) : [];
      const max = limitOf(p, 24, 50); const per = new Map<NodeKind, number>(); const list: GraphNode[] = [...named];
      // document sections repeat the items they are written from, so they come last; no kind may crowd out the others
      const ranked = [...hit.hits.filter((h) => h.item.kind !== 'section'), ...close.filter((h) => h.item.kind !== 'section').slice(0, 15), ...hit.hits.filter((h) => h.item.kind === 'section')].map((h) => h.item);
      for (const n of ranked) { const c = per.get(n.kind) ?? 0; if (list.length < max && c < (k ? max : Math.ceil(max / 3)) && !list.includes(n)) { list.push(n); per.set(n.kind, c + 1); } }
      const sen = findSentences(s, p.q); const best = sen.hits.map((h) => h.item);
      const docs = s.docs.filter((d) => norm(p.q).length > 3 && norm(d.doc.name).includes(norm(p.q)));
      const counts = tally(hit.hits, (h) => words(KIND_MANY[h.item.kind]));
      if (!list.length && !best.length && !docs.length) return none(`Search for "${clip(p.q, 60)}"`, `Nothing in the items or the source documents matches "${clip(p.q, 100)}".`);
      return {
        label: `Search for "${clip(p.q, 60)}" (${plural(hit.hits.length, 'item')}, ${plural(best.length, 'source sentence')})`,
        text: [`${plural(hit.hits.length, 'item')} matched${counts.length ? ` (${tallyText(counts)})` : ''}, and ${plural(best.length, 'source sentence')}.`, hit.loose && hit.hits.length ? `Items: ${LOOSE}` : close.length ? 'Items that miss one of the words follow the exact matches.' : '', kf.bad ?? '', docs.length ? `Documents with that name: ${docs.map((d) => d.doc.name).join(', ')}.` : '',
          list.length ? `Best items:\n${rowsText(list.map((n) => lineOf(n, gist(s, n))), max)}` : '', best.length ? `Best source sentences${sen.loose ? ' (closest matches)' : ''}:\n${best.slice(0, 12).map((x) => said(s, x)).join('\n')}` : ''].filter(Boolean).join('\n'),
        visuals: pick({ items: list.length > 0 && items(list.map((n): AskItem => itemOf(n, clip(gist(s, n), 110) || undefined)), { title: 'Items that match', max: 12 }), byKind: counts.length > 1 && bars('Matches by kind of item', counts), ...quotes(s, best, 4) }),
        refs: refsOf(list),
      };
    },
  }),
  dataset({
    id: 'sources.documents', title: 'Source documents',
    describe: 'The source documents the project is built from: name, type, format, main document or not, versions with upload dates, sentence counts, reader warnings, and how many items cite each. Who uploaded is only in the visual "versions", never in this text. Params: doc = one document by name or type.',
    available: (s) => s.docs.length > 0,
    run(s, p, env) {
      const docs = findDocs(s, p.doc); if (!docs.length) return none('Source documents', p.doc ? `No source document is called "${clip(p.doc, 80)}". The documents are ${s.docs.map((d) => d.doc.name).join(', ')}.` : 'No source document has been uploaded.');
      const cites = new Map<string, Set<string>>();
      for (const [sid, ids] of s.citedBy()) { const d = s.sentence(sid)?.docId; if (d) { const set = cites.get(d) ?? cites.set(d, new Set()).get(d)!; ids.forEach((i) => set.add(i)); } }
      const type = (d: DocInfo) => DOC_TYPE_WORD[d.doc.docType] ?? words(d.doc.docType); const total = docs.reduce((t, d) => t + (d.version?.sentenceCount ?? 0), 0);
      return {
        label: `Source documents (${docs.length})`,
        text: [`${plural(docs.length, 'source document')} with ${total} sentences in their current versions.`, ...docs.map((d) => `${d.doc.name}: ${type(d)}, ${FORMAT[d.doc.format] ?? d.doc.format}${d.doc.primary ? ', the main document' : ''}. Version ${d.doc.currentVersion}, ${plural(d.version?.sentenceCount ?? 0, 'sentence')}, ${plural(d.version?.outline.length ?? 0, 'section')}. Uploaded ${d.versions.map((v) => `version ${v.version} on ${day(v.uploadedAt)} (${v.sentenceCount} sentences)`).join(', ')}. ${plural(cites.get(d.doc.id)?.size ?? 0, 'item')} cite it.${d.version?.parseWarnings.length ? ` Reader notes: ${clip(d.version.parseWarnings.join(' '), 240)}` : ''}`), 'Who uploaded each version is in the visual "versions".'].join('\n'),
        visuals: {
          list: table([{ key: 'name', label: 'Document' }, { key: 'type', label: 'Type' }, { key: 'format', label: 'Format' }, { key: 'v', label: 'Version', align: 'right' }, { key: 'n', label: 'Sentences', align: 'right' }, { key: 'at', label: 'Uploaded' }],
            docs.map((d) => ({ name: d.doc.primary ? `${d.doc.name} (main document)` : d.doc.name, type: type(d), format: FORMAT[d.doc.format] ?? d.doc.format, v: d.doc.currentVersion, n: d.version?.sentenceCount ?? 0, at: day(d.version?.uploadedAt) }))),
          versions: table([{ key: 'name', label: 'Document' }, { key: 'v', label: 'Version', align: 'right' }, { key: 'at', label: 'Uploaded' }, { key: 'by', label: 'By' }, { key: 'n', label: 'Sentences', align: 'right' }], docs.flatMap((d) => d.versions.map((v) => ({ name: d.doc.name, v: v.version, at: day(v.uploadedAt), by: personName(env, v.uploadedBy), n: v.sentenceCount })))),
          sentences: bars('Sentences in each document', docs.map((d) => ({ label: d.doc.name, value: d.version?.sentenceCount ?? 0 }))),
          cited: bars('Items that cite each document', docs.map((d) => ({ label: d.doc.name, value: cites.get(d.doc.id)?.size ?? 0 }))),
        },
        refs: docs.map((d) => ({ id: d.doc.id, kind: 'doc' as const, title: d.doc.name, route: route(s, 'intake') })),
      };
    },
  }),
  dataset({
    id: 'sources.outline', title: 'Sections of a document',
    describe: 'The headings of a source document in order, with how many sentences each section holds and how many items cite it. Pick it for "what sections does the BRD have". Params: doc = document name or type (default the main document); limit (default 80, max 150).',
    available: (s) => s.docs.length > 0,
    run(s, p) {
      const found = findDocs(s, p.doc); const d = p.doc ? found[0] : s.docs.find((x) => x.doc.primary) ?? s.docs[0];
      if (!d) return none('Sections of a document', s.docs.length ? `No source document is called "${clip(p.doc, 80)}".` : 'No source document has been uploaded.');
      const out = d.version?.outline ?? []; const cited = s.sentences(d.doc.id).filter((x) => s.citedBy().has(x.id)); const max = limitOf(p, 80, 150);
      const rows = out.map((o) => ({ o, name: `${o.number && !o.title.startsWith(o.number) ? `${o.number} ` : ''}${o.title}`, n: Math.max(0, o.lastSentence - o.firstSentence + 1), c: new Set(cited.filter((x) => inSection(x, o)).flatMap((x) => s.citedBy().get(x.id)!)).size }));
      if (!rows.length) return none(`Sections of ${d.doc.name}`, `${d.doc.name} has no headings.`);
      return {
        label: `Sections of ${d.doc.name} (${rows.length})`, text: [`${d.doc.name}, version ${d.doc.currentVersion}, has ${plural(rows.length, 'heading')}. A section's count includes the sections inside it.${found.length > 1 && p.doc ? ` ${found.length} documents matched that name; this is the first.` : ''}`, rowsText(rows.map((r) => `${'  '.repeat(Math.max(0, r.o.level - 1))}${clip(r.name, 120)}: ${plural(r.n, 'sentence')}, cited by ${plural(r.c, 'item')}`), max, 'headings')].join('\n'),
        visuals: { list: table([{ key: 'name', label: 'Section' }, { key: 'n', label: 'Sentences', align: 'right' }, { key: 'c', label: 'Items citing it', align: 'right' }], rows.map((r) => ({ name: `${'\u2003'.repeat(Math.max(0, r.o.level - 1))}${clip(r.name, 120)}`, n: r.n, c: r.c })), { title: d.doc.name, max: Math.min(max, 60) }) },
        refs: [{ id: d.doc.id, kind: 'doc', title: d.doc.name, route: route(s, 'intake') }],
      };
    },
  }),
  dataset({
    id: 'sources.sentences', title: 'Sentences from the documents',
    describe: 'Sentences quoted from the source documents, with sentence number, section and the items that use them. Pick it for "what does the BRD say about X", "quote the part about X", "which document mentions X". Params: q = topic words; kind = section to read a whole section in order, with q as the section title or number; doc = document name or type; limit (default 15, max 40).',
    available: (s) => s.docs.length > 0,
    run(s, p) {
      const docs = findDocs(s, p.doc); if (!docs.length) return none('Sentences from the documents', `No source document is called "${clip(p.doc, 80)}".`);
      if (!p.q?.trim()) return none('Sentences from the documents', 'No topic was given. Name the words or the section to read.');
      const max = limitOf(p, 15, 40); let list: Sentence[]; let loose = false; const section = /^sections?$/.test(norm(p.kind));
      if (section) {
        const want = norm(p.q); const all = docs.flatMap((d) => (d.version?.outline ?? []).map((o) => ({ d, o, name: norm(`${o.number ?? ''} ${o.title}`) })));
        const hit = all.find((x) => norm(x.o.number) === want || norm(x.o.title) === want) ?? all.find((x) => x.name.includes(want)) ?? all.find((x) => want.includes(norm(x.o.title)) && x.o.title.length > 4);
        list = hit ? s.sentences(hit.d.doc.id).filter((x) => inSection(x, hit.o) && x.kind !== 'heading') : [];
        if (!hit) { const b = findSentences(s, p.q, docs); list = b.hits.map((h) => h.item); loose = b.loose; }
      } else { const b = findSentences(s, p.q, docs); list = b.hits.map((h) => h.item); loose = b.loose; }
      if (!list.length) return none(`Sentences about "${clip(p.q, 60)}"`, `No sentence in ${docs.length === s.docs.length ? 'the source documents' : docs.map((d) => d.doc.name).join(', ')} matches "${clip(p.q, 80)}".`);
      const per = tally(list, (x) => s.docs.find((d) => d.doc.id === x.docId)?.doc.name);
      const cited = [...new Set(list.slice(0, max).flatMap((x) => s.citedBy().get(x.id) ?? []))].map((id) => s.g.get(id)!).filter(Boolean);
      return {
        label: `${section ? 'Sentences in' : 'Sentences about'} "${clip(p.q, 60)}" (${list.length})`,
        text: [`${plural(list.length, 'sentence')} matched, by document: ${tallyText(per)}.`, loose ? LOOSE : '', rowsText(list.map((x) => said(s, x, 420)), max, 'sentences')].filter(Boolean).join('\n'),
        visuals: pick({ byDocument: per.length > 1 && bars('Matching sentences by document', per), ...quotes(s, list, 6), usedBy: cited.length > 0 && items(cited.map((n) => itemOf(n)), { title: 'Items that use these sentences', max: 10 }) }),
        refs: [...list.slice(0, 10).map((x) => ({ id: x.id, kind: 'sentence' as const, title: clip(x.text, 120) })), ...refsOf(cited, 10)],
      };
    },
  }),
  dataset({
    id: 'sources.scrub', title: 'Personal data removed',
    describe: 'How many pieces of personal data were removed from each source document at upload, by category (names, phone numbers, member ids ...). Counts only: the removed values are never available. Reads no params.',
    available: (s) => s.docs.length > 0,
    run(s) {
      const f = scrubFacts(s); const totals = scrubTotals(f); const all = f.reduce((t, x) => t + x.total, 0);
      return {
        label: `Personal data removed (${plural(f.length, 'document')})`,
        text: [`${plural(all, 'piece')} of personal data were removed at upload, over all ${plural(f.length, 'source document')} in their current versions${totals.length ? `: ${tallyText(totals)}` : ''}. The removed values are not kept where the chat can read them.`, ...f.map((x) => `${x.doc.doc.name}: ${x.total ? tallyText(x.counts) : 'nothing found to remove'}. ${x.staff}.`)].join('\n'),
        visuals: pick({ byCategory: totals.length > 0 && bars('Personal data removed, by category', totals), byDocument: table([{ key: 'name', label: 'Document' }, { key: 'n', label: 'Removed', align: 'right' }, { key: 'what', label: 'What' }, { key: 'staff', label: 'Staff names' }], f.map((x) => ({ name: x.doc.doc.name, n: x.total, what: x.total ? x.counts.map((c) => `${c.label} (${c.value})`).join(', ') : 'Nothing found', staff: x.staff }))) }),
        refs: [{ id: 'screen:intake', kind: 'screen', title: 'Intake', route: route(s, 'intake') }],
      };
    },
  }),
];
