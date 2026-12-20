// Glossary: the source document's own glossary or definitions first ("BRD glossary"), then terms identified while
// designing the solution, alphabetical. Near-duplicates (same name, a plural, or one term's alias naming another)
// are merged into one row, the other names shown as aliases. The intro always says which terms still need business
// confirmation. The BRD rows are read from the primary document's outline; no graph nodes are created for them.
import type { GraphNode, TermData, RequirementData, DataElementData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { sentence, plural, listText } from '../builder.ts';
import { purpose } from './common.ts';
import { NEXT_STEP, plainWords } from './plain.ts';

/** A term name compared loosely: case, punctuation and a trailing plural "s" ignored. */
export function termKey(s: string): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/(\w{3,})s\b/g, '$1');
}

interface Row { term: string; definition: string; aliases: string[]; origin: 'source' | 'design' | 'usage'; nodes: GraphNode[]; keys: Set<string> }

/** The separate names inside a combined term ("Full file / change-only file", "HDR / DTL / TRL"). */
const parts = (s: string) => s.split(/\s+\/\s+/).map((x) => x.trim()).filter(Boolean);
const sortKey = (s: string) => s.toLowerCase().replace(/^[^a-z0-9]+/, '');

const GENERIC = new Set(['system', 'solution', 'project', 'data', 'file', 'record', 'requirement', 'time', 'day', 'date', 'change', 'error', 'handling',
  'management', 'support', 'operation', 'publication', 'quality', 'reporting', 'validation', 'transfer', 'set', 'level', 'core', 'build', 'handle',
  'publish', 'produce', 'maintain', 'monitor', 'secure', 'reliable', 'interface', 'transition', 'receipt', 'pickup', 'identification', 'registration',
  'load', 'sequencing', 'control', 'application', 'rejection', 'correction', 'resubmission', 'derivation', 'enrichment', 'translation', 'code',
  'matching', 'transformation', 'assumption', 'scope', 'currency', 'error', 'event', 'status', 'update', 'detail', 'header', 'trailer']);
const stemOf = (w: string) => w.toLowerCase().replace(/ies$/, 'y').replace(/(?:ing|s)$/, '');

/**
 * Domain words the requirements use often (in at least three statements) that also name a capability, a source
 * section, a record or an actor, but that no glossary term covers. They are listed with "definition to be confirmed".
 */
function usageTerms(g: Graph, covered: (k: string) => boolean): Row[] {
  const reqs = g.kind<RequirementData>('requirement');
  const statements = reqs.map((r) => (r.data?.statement ?? '').toLowerCase());
  const headings = new Set<string>();
  for (const c of g.kind('capability')) headings.add(c.title);
  for (const d of g.kind<DataElementData>('data-element')) if (d.data?.record) headings.add(d.data.record.replace(/\([^)]*\)/g, ''));
  for (const r of reqs) for (const c of r.citations) { const sec = sourceSection(g, c.sentenceId); if (sec) headings.add(sec); }
  const candidates = new Set<string>();
  for (const h of headings) for (const w of h.toLowerCase().replace(/[^a-z -]+/g, ' ').split(/\s+/)) if (w.length > 3 && !w.includes('-') && !/(?:ive|al|ly|ed)$/.test(w) && !GENERIC.has(stemOf(w)) && !GENERIC.has(w)) candidates.add(stemOf(w));
  const rows: Row[] = [];
  for (const stem of candidates) {
    const re = new RegExp(`(?:\\b([a-z-]+)\\s+)?\\b(${stem}[a-z]*)\\b`, 'g');
    const hits: { prev?: string; word: string; i: number }[] = [];
    statements.forEach((s, i) => { for (const m of s.matchAll(re)) hits.push({ prev: m[1], word: m[2], i }); });
    const inReqs = new Set(hits.map((h) => h.i));
    if (inReqs.size < 3) continue;
    const prevCount = new Map<string, number>();
    for (const h of hits) if (h.prev) prevCount.set(h.prev, (prevCount.get(h.prev) ?? 0) + 1);
    const [prev, n] = [...prevCount.entries()].sort((a, c) => c[1] - a[1])[0] ?? ['', 0];
    const words = new Map<string, number>();
    for (const h of hits) words.set(h.word, (words.get(h.word) ?? 0) + 1);
    let word = [...words.entries()].sort((a, c) => c[1] - a[1])[0][0];
    if (/ies$/.test(word)) word = word.replace(/ies$/, 'y'); else if (/[^s]s$/.test(word)) word = word.slice(0, -1);
    const STOPPREV = /^(one|two|three|four|five|six|seven|eight|nine|ten|the|a|an|each|every|any|its|their|of|to|for|and|or|in|on|by|with|per|that|this|is|be|are|shall|must|new|all)$/;
    const bigramReqs = new Set(hits.filter((h) => h.prev === prev).map((h) => h.i)).size;
    const term = prev && n >= hits.length * 0.35 && bigramReqs >= 3 && !STOPPREV.test(prev) && !/(?:ed|ly|s)$/.test(prev) ? `${prev} ${word}` : word;
    const key = termKey(term);
    if (covered(key) || covered(termKey(word))) continue;
    rows.push({ term: term.charAt(0).toUpperCase() + term.slice(1), definition: '', aliases: [], origin: 'usage', nodes: [...inReqs].slice(0, 3).map((i) => reqs[i]), keys: new Set([key]) });
  }
  // actors named in more than one requirement that are teams or roles, not the solution itself
  const actors = new Map<string, number>();
  for (const r of reqs) { const a = (r.data?.actor ?? '').trim(); if (/^[A-Z][a-z]+(?: [A-Z][a-z]+)+$/.test(a)) actors.set(a, (actors.get(a) ?? 0) + 1); }
  for (const [a, n] of actors) {
    if (covered(termKey(a)) || rows.some((r) => r.keys.has(termKey(a)))) continue;
    rows.push({ term: a, definition: '', aliases: [], origin: 'usage', nodes: reqs.filter((r) => r.data?.actor === a).slice(0, 3), keys: new Set([termKey(a)]) });
  }
  return rows.slice(0, 12);
}

function sourceSection(g: Graph, sentenceId: string): string | undefined {
  const s = g.sources.sentence(sentenceId);
  const h = s?.sectionPath?.[s.sectionPath.length - 1];
  return h ? String(h).replace(/^\s*\d+(?:\.\d+)*\.?\s*/, '') : undefined;
}

/** Rows for the glossary, near-duplicates merged, in one A to Z order. Exported for tests. */
export function glossaryRows(g: Graph): Row[] {
  const rows: Row[] = g.sources.glossary.slice()
    .map((t) => ({ term: t.term, definition: t.definition, aliases: [], origin: 'source' as const, nodes: [], keys: new Set([termKey(t.term)]) }));
  const terms = g.kind<TermData>('term').slice().sort((a, c) => a.title.localeCompare(c.title));
  const find = (keys: string[]) => rows.find((r) => keys.some((k) => r.keys.has(k)));
  for (const t of terms) {
    const names = [t.title, ...(t.data?.aliases ?? [])];
    const keys = [...new Set(names.flatMap((n) => [n, ...parts(n)]).map(termKey).filter(Boolean))];
    const hit = find(keys);
    if (hit) {
      hit.nodes.push(t);
      for (const n of names) { // the parts of a combined name are other terms, not other names for this one
        if (termKey(n) !== termKey(hit.term) && !hit.aliases.some((a) => termKey(a) === termKey(n)) && !(parts(n).length > 1)) hit.aliases.push(n);
      }
      const extra = (t.data?.definition ?? '').trim();
      if (!hit.definition) hit.definition = extra;
      else if (extra && parts(t.title).length > 1) hit.definition = `${sentence(hit.definition)} In the design: ${sentence(extra)}`;
      keys.forEach((k) => hit.keys.add(k));
    } else {
      rows.push({ term: t.title, definition: t.data?.definition ?? '', aliases: [...(t.data?.aliases ?? [])], origin: 'design', nodes: [t], keys: new Set(keys) });
    }
  }
  // covered when a term already names it: the same name, or a longer term that starts with it ("directory" in
  // "directory entry"), or contains it when it is itself two words or more ("adequacy extract")
  const covered = (k: string) => rows.some((r) => [...r.keys, ...r.aliases.map(termKey)].some((x) => x === k || x.startsWith(`${k} `) || (k.includes(' ') && ` ${x} `.includes(` ${k} `))));
  rows.push(...usageTerms(g, covered));
  // a BRD term with no design item behind it cites the requirements that use it
  const reqs = g.kind<RequirementData>('requirement');
  for (const r of rows) if (!r.nodes.length) {
    const re = new RegExp(`\\b${r.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/s?$/, '')}`, 'i');
    r.nodes = reqs.filter((x) => re.test(x.data?.statement ?? '')).slice(0, 3);
  }
  // an acronym term shows its full name, when the project's own text spells it out ("Directory Publisher (DPUB)")
  const longForms = expansions(g);
  for (const r of rows) {
    const acr = acronymOf(r.term);
    const long = acr ? longForms.get(acr) : undefined;
    if (long && !r.aliases.some((a) => a.toLowerCase() === long.toLowerCase())) r.aliases.unshift(long);
  }
  return rows.sort((a, c) => sortKey(a.term).localeCompare(sortKey(c.term)));
}

/** The acronym a term is, or starts with ("NVCA", "PDS", "E400 / E409" is not one). */
function acronymOf(term: string): string | undefined {
  const m = /^([A-Z][A-Z0-9]{1,7})$/.exec(term.trim());
  return m?.[1];
}

/** Acronym to full name, from "Full Name (ACR)" in the project's own texts and source files; the most frequent wins. */
function expansions(g: Graph): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  const add = (text: string) => {
    for (const m of text.matchAll(/((?:[A-Z][A-Za-z&-]+ ){1,7})\(([A-Z][A-Z0-9]{1,7})\)/g)) {
      const long = m[1].trim().replace(/^(?:The|A|An)\s+/, '');
      const acr = m[2];
      // the full name starts with the acronym's first letter; a longer name must also cover its next letters in order
      const initials = long.split(/[\s-]+/).map((w) => w[0]).join('').toUpperCase();
      let k = 0;
      for (const ch of initials) if (ch === acr[k]) k++;
      if (initials[0] !== acr[0] || (k < 2 && long.split(/\s+/).length > 3)) continue;
      const c = counts.get(acr) ?? counts.set(acr, new Map()).get(acr)!;
      c.set(long, (c.get(long) ?? 0) + 1);
    }
  };
  for (const n of g.nodes) add(`${n.title} ${JSON.stringify(n.data ?? {})}`);
  // the primary document only (the others are read for their requirements already): keeps the scan cheap
  for (const f of (g.sources.files ?? []).filter((x) => x.primary)) { try { for (const st of f.sentences()) add(st.text); } catch { /* unreadable file: skip */ } }
  const out = new Map<string, string>();
  for (const [acr, c] of counts) out.set(acr, [...c.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0]);
  return out;
}

/** A definition without references to source documents by letter ("(document D)"). */
const cleanDefinition = (s: string) => s.replace(/\s*\((?:document|doc\.?|appendix|attachment|exhibit)\s+[A-Z0-9]{1,3}\)/gi, '').replace(/\s+,/g, ',');

export function render(b: DocBuilder, g: Graph): void {
  purpose(b, `This glossary defines the business and technical terms used in the ${g.project.name} documents so that every reader uses them the same way.`);
  b.h('terms', 1, 'Terms');
  const rows = glossaryRows(g);
  if (!rows.length) {
    b.missing('terms', 'No glossary terms have been identified yet.', NEXT_STEP.term);
    return;
  }
  const source = rows.filter((r) => r.origin === 'source');
  const design = rows.filter((r) => r.origin === 'design');
  const usage = rows.filter((r) => r.origin === 'usage');
  const merged = rows.filter((r) => r.aliases.length);
  const doc = g.sources.primaryName ? ` (${g.sources.primaryName})` : '';
  const intro = [
    source.length
      ? `${plural(source.length, 'term')} come from the glossary in the BRD${doc} and are marked "BRD glossary"; their definitions are the business's own.`
      : 'The source documents have no glossary of their own.',
    design.length
      ? `${plural(design.length, 'term')} were identified while designing the solution and still need business confirmation: ${listText(design.map((r) => r.term))}.`
      : '',
    usage.length ? `${plural(usage.length, 'term')} ${usage.length === 1 ? 'is' : 'are'} used throughout the requirements but defined nowhere, so the definition is to be confirmed by the business: ${listText(usage.map((r) => r.term))}.` : '',
    merged.length ? `Terms with other names show them under "Also known as": ${listText(merged.map((r) => r.term))}.` : '',
    'Terms are listed from A to Z.',
  ].filter(Boolean).join(' ');
  b.p('source', intro, { refs: design.flatMap((r) => r.nodes.map((n) => n.id)), assumption: false });
  b.table('terms', ['Term', 'Definition', 'Also known as', 'Origin'], rows.map((r) => ({
    cells: [r.term, r.definition ? sentence(plainWords(cleanDefinition(r.definition))) : 'Definition to be confirmed by the business.', r.aliases.length ? r.aliases.join(', ') : 'None',
      r.origin === 'source' ? 'BRD glossary' : r.origin === 'design' ? 'Identified in design; to be confirmed by the business' : 'Used in the requirements; definition to be confirmed'],
    nodes: r.nodes, tag: r.origin === 'source' ? 'BRD' : undefined,
  })));
}
