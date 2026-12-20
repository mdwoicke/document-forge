// Technical specification: drafted section nodes in order, or the built-in outline filled from the graph,
// followed by appendices built from the graph. At render time (so existing projects are fixed without redrafting):
// headings are numbered from the section order, tool words are replaced with plain ones, out-of-scope items cite the
// requirement that states them, and open conflicts or unsettled questions the text touches get an amber note.
import type {
  GraphNode, SectionData, DocBlock, RequirementData, InterfaceData, DataElementData, MappingData, ComponentData,
  FlowData, BacklogData, QuestionData,
} from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { listText, plural, sentence } from '../builder.ts';
import {
  purpose, requirementsTable, interfaceTable, dataElementTable, mappingTable, label, mermaidId, mermaidText,
} from './common.ts';
import { unresolvedRequirements, sourceIdText, questionState } from '../signals.ts';
import { ownSystems, isOwnParty, personalData, securityRequirements, personalKind, PERSONAL_KIND_TEXT } from '../facts.ts';
import { reconciler, CARRIED, type Reconciler, type Replacement } from './reconcile.ts';
import { addContextDiagram, contextModel, contextRows } from './context-diagram.ts';
import { flowGlance, flowStaging } from './flow-diagrams.ts';
import { laneKindOf } from './parties.ts';
import {
  NEXT_STEP, plainWords, outOfScopeRequirements, unsettledQuestions, questionStatus, questionImpact, questionCallouts, roleOrUnassigned, shown,
} from './plain.ts';

const TAG: Record<SectionData['carried'], string> = { carried: 'CARRIED', changed: 'CHANGED', new: 'NEW' };

/** A heading without any number it already carries ("3.1 Interfaces", "4. Load", "Section 2: Scope"). */
export function stripNumber(text: string): string {
  return (text ?? '').replace(/^\s*(?:section\s+)?\d{1,2}(?:\.\d{1,2})*\.?(?:\s*[:)-])?\s+(?=\S)/i, '').trim();
}

/** Tracks what the document has already flagged, so each conflict and question is noted once, where it is first touched. */
interface Flags { questions: Set<string>; conflicts: Set<string> }

export function render(b: DocBuilder, g: Graph): void {
  const sections = g.kind<SectionData>('section')
    .filter((s) => s.data?.docType === 'tech-spec')
    .sort((a, c) => (a.data.order ?? 0) - (c.data.order ?? 0) || a.id.localeCompare(c.id));

  purpose(b, `This technical specification describes how ${g.project.name} is to be built: its scope, interfaces, file layout, validation, transformation, load, error handling and operation. Each statement cites the requirement or design item it rests on; statements marked as assumptions, and the questions noted in amber, need confirmation before build.`);

  const flags: Flags = { questions: new Set(), conflicts: new Set() };
  const replaced = sections.length ? renderSections(b, g, sections) : (renderOutline(b, g, flags), []);
  renderAppendices(b, g, replaced);
}

// ---------- drafted sections ----------

function renderSections(b: DocBuilder, g: Graph, sections: GraphNode<SectionData>[]): Replacement[] {
  const rc = reconciler(g, sections);
  const conflictsShown = new Map<string, string>(); // conflict pair -> where it was first noted
  b.p('legend', 'Each section heading carries a tag that compares it with the prior-generation specification. CARRIED: the behaviour stays essentially the same. CHANGED: the behaviour exists today and works differently in this solution. NEW: the prior generation did not do this, or there was no prior specification for it. The change note under each heading says what is carried, changed or new.', { assumption: false });
  const contextAt = Math.max(0, sections.findIndex((s) => /context|architecture|overview/i.test(s.data.heading || s.title)));
  const wontReqs = outOfScopeRequirements(g);
  // the main flow at a glance goes in the processing section, the error flow's in the error section
  const headingOf = (s: GraphNode<SectionData>) => s.data.heading || s.title;
  const processAt = sections.findIndex((s, i) => i !== contextAt && /process|load|flow/i.test(headingOf(s)) && !/error|reject/i.test(headingOf(s)));
  const errorAt = sections.findIndex((s, i) => i !== contextAt && /error|reject/i.test(headingOf(s)));
  sections.forEach((s, idx) => {
    const n = idx + 1;
    const heading = stripNumber(plainWords(s.data.heading || s.title));
    const tag = TAG[s.data.carried] ?? 'NEW';
    b.h(`sec:${s.id}`, 1, `${n}. ${heading} [${tag}]`);
    const rawNote = (s.data as SectionData).changeNote?.trim();
    // the change note is drafted text too: shown corrected where the data contradicts it (not in a person's section)
    const note = rawNote && !s.humanEdited ? rc.fix(rawNote, [], `Section ${n} (change note)`).text : rawNote;
    if (note) b.p(`sec:${s.id}:change`, `${tag === 'NEW' ? 'New' : tag === 'CHANGED' ? 'Changed' : 'Carried'}: ${sentence(plainWords(note))}`, { assumption: false });
    if (s.status === 'stale') b.callout(`sec:${s.id}:stale`, 'info', 'Items this section refers to have changed since it was drafted, so parts of it may be out of date. Check it against the requirements it cites.', [s.id]);
    const body = s.data.body ?? [];
    // each section names the unsettled questions and open conflicts behind the requirements it cites, once per section
    const flags: Flags = { questions: new Set(), conflicts: new Set() };
    const direct = [...new Set(body.flatMap(blockRefIds))];
    const cited = direct; // only the requirements the section's own text cites
    noteQuestions(b, g, `sec:${s.id}:q`, cited, flags, 'section');
    // the context diagram follows the section's opening text (before its first subheading, or at its end), so the
    // heading and change note are never left alone on a page before a landscape diagram
    let contextDue = idx === contextAt;
    if (contextDue && !body.length) { contextDiagram(b, g, `sec:${s.id}`); contextDue = false; }
    if (idx === processAt) flowAtGlance(b, g, `sec:${s.id}`, 'main');
    if (idx === errorAt) flowAtGlance(b, g, `sec:${s.id}`, 'error');
    if (!body.length) {
      b.missing(`sec:${s.id}`, `The section "${heading}" has no drafted text yet.`, NEXT_STEP.section);
      return;
    }
    const counter: { sub: number; subsub: number; heading?: string } = { sub: 0, subsub: 0, heading: s.data.heading };
    // heading levels as the template splitter left them can start at 3; the shallowest becomes the subsection level
    const minLevel = Math.min(...body.filter((x) => x.t === 'h').map((x) => (x as Extract<DocBlock, { t: 'h' }>).level), 9);
    let underOutOfScope = false;
    const human = !!s.humanEdited; // a person's text is shown as written, with an amber note where the data disagrees
    let textSeen = false;
    for (const blk of body) {
      if (contextDue && blk.t === 'h' && textSeen) { contextDiagram(b, g, `sec:${s.id}`); contextDue = false; }
      if (blk.t !== 'h') textSeen = true;
      if (blk.t === 'h') underOutOfScope = /out of scope|exclu|not in scope/i.test(blk.text);
      const where = `Section ${counter.sub ? `${n}.${counter.sub}${counter.subsub ? `.${counter.subsub}` : ''}` : n}`;
      copyBlock(b, g, s, blk, n, counter, underOutOfScope, wontReqs, minLevel, human ? undefined : rc, where);
      if (human) correctionNotes(b, g, `sec:${s.id}:${blk.id}`, blk);
      noteConflicts(b, g, `sec:${s.id}:${blk.id}`, blockRefIds(blk), flags, conflictsShown, `section ${n}`);
    }
    if (contextDue) contextDiagram(b, g, `sec:${s.id}`);
  });
  // no section about processing: the main flow gets a short section of its own after the drafted ones
  if (processAt < 0 && glanceFlow(g, 'main')) {
    b.h('flow-glance', 1, `${sections.length + 1}. Processing flow at a glance`);
    flowAtGlance(b, g, 'flow-glance', 'main');
  }
  return rc.replacements;
}

function blockRefIds(blk: DocBlock): string[] {
  const out: string[] = [];
  if ('refs' in blk && blk.refs) out.push(...blk.refs);
  if (blk.t === 'list') for (const i of blk.items) out.push(...(i.refs ?? []));
  if (blk.t === 'table') for (const r of blk.rows) out.push(...(r.refs ?? []));
  return out;
}

/** Plain words, without a doubled "Assumption:" label the exporters add themselves. */
function clean(text: string, assumption?: boolean): string {
  const t = plainWords(text ?? '').replace(/\s*\u2014\s*/g, ', ');
  return assumption ? t.replace(/^\s*assumption\s*:\s*/i, '') : t;
}

const WORD_STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'be', 'is', 'are', 'by', 'with', 'at', 'as', 'that', 'this', 'it', 'its', 'from', 'not', 'will', 'shall', 'project', 'which', 'these', 'those', 'they', 'out', 'scope', 'any', 'all']);
const stem = (w: string) => w.replace(/(?:ly|ing|ed|es|s)$/, '');
const words = (s: string) => [...new Set(s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2 && !WORD_STOP.has(w)).map(stem))];

/** The out-of-scope requirement an item restates, when most of the item's words appear in it. */
export function scopeMatch(item: string, reqs: GraphNode<RequirementData>[]): GraphNode<RequirementData> | undefined {
  const lead = item.replace(/\([^)]*confirm[^)]*\)/gi, '').split(/(?<=[.!?])\s+/)[0] ?? item;
  const w = words(lead);
  if (!w.length) return undefined;
  let best: { r: GraphNode<RequirementData>; score: number } | undefined;
  for (const r of reqs) {
    const rw = new Set(words(r.data?.statement ?? r.title));
    const hit = w.filter((x) => rw.has(x)).length;
    const score = hit / w.length;
    if (hit >= 1 && score >= 0.6 && (!best || score > best.score)) best = { r, score };
  }
  return best?.r;
}

/** An item that restates an out-of-scope requirement: drop the "confirm" wording and cite the requirement instead. */
function scopeItem(g: Graph, text: string, refs: string[], assumption: boolean, wontReqs: GraphNode<RequirementData>[]): { text: string; refs: string[]; assumption: boolean } {
  const r = scopeMatch(text, wontReqs);
  if (!r) return { text, refs, assumption };
  const lead = text.replace(/\s*\([^)]*confirm[^)]*\)/gi, '').split(/(?<=[.!?])\s+/)
    .filter((x) => !/confirm|scope boundary|source material records|does not state/i.test(x)).join(' ').trim();
  const where = r.data?.sourceRef || /section/i.test(sourceIdText(g, r)) ? `${sourceIdText(g, r)}, ${r.id}` : r.id;
  return { text: `${sentence(lead || text)} Out of scope as stated in the source (${where}).`, refs: [...new Set([...refs, r.id])], assumption: false };
}

function copyBlock(b: DocBuilder, g: Graph, s: GraphNode<SectionData>, blk: DocBlock, n: number, counter: { sub: number; subsub: number; heading?: string }, underOutOfScope: boolean, wontReqs: GraphNode<RequirementData>[],
  minLevel: number, rc: Reconciler | undefined, where: string): void {
  const key = `sec:${s.id}:${blk.id}`;
  // drafted text the project data contradicts is shown corrected (never for a section a person has edited)
  const fix = (text: string, r: string[], a: boolean, cell = false) => {
    if (!rc) return { text, refs: r, assumption: a };
    const f = rc.fix(text, r, where, counter.heading, cell);
    return f.changed ? { text: f.text, refs: f.refs.filter((id) => id !== s.id && g.byId.has(id)), assumption: CARRIED.test(f.text) ? a : false } : { text, refs: r, assumption: a };
  };
  // the section's own id is not a source: cite only the requirements and design items
  const refs = (r?: string[]) => [...new Set((r ?? []).filter((id) => id !== s.id && g.byId.has(id)))];
  const scopeLike = (t: string) => underOutOfScope || /out of scope|scope boundary|not in scope/i.test(t);
  switch (blk.t) {
    case 'h': {
      const level = Math.min(3, Math.max(2, blk.level - Math.min(minLevel, 9) + 2));
      let num: string;
      if (level === 2 || counter.sub === 0) { counter.sub++; counter.subsub = 0; num = `${n}.${counter.sub}`; }
      else { counter.subsub++; num = `${n}.${counter.sub}.${counter.subsub}`; }
      counter.heading = blk.text;
      b.h(key, level === 2 ? 2 : 3, `${num} ${stripNumber(plainWords(blk.text))}`);
      break;
    }
    case 'p': {
      const a = !!blk.assumption || s.assumption;
      const f = fix(blk.text, refs(blk.refs), a);
      if (!f.text.trim()) break; // every sentence was settled earlier in the subsection
      const it = scopeLike(f.text) ? scopeItem(g, clean(f.text, f.assumption), f.refs, f.assumption, wontReqs) : { text: clean(f.text, f.assumption), refs: f.refs, assumption: f.assumption };
      b.p(key, it.text, { refs: it.refs, assumption: it.assumption, confidence: it.assumption ? blk.confidence : undefined });
      break;
    }
    case 'list':
      b.list(key, blk.items.map((i) => {
        const f = fix(i.text, refs(i.refs), !!i.assumption || s.assumption);
        return scopeLike(f.text) ? scopeItem(g, clean(f.text, f.assumption), f.refs, f.assumption, wontReqs) : { text: clean(f.text, f.assumption), refs: f.refs, assumption: f.assumption };
      }).filter((x) => x.text.trim()), blk.ordered); // an item whose every sentence was settled earlier is left out
      break;
    case 'table':
      b.table(key, blk.columns.map((c) => plainWords(c)), blk.rows.map((r) => {
        let a = !!r.assumption || s.assumption;
        let rr = refs(r.refs);
        const cells = r.cells.map((c) => {
          const f = fix(c, rr, a, true);
          if (f.text !== c) { rr = f.refs; a = f.assumption; }
          return /^\s*[\u2014\u2013-]\s*$/.test(f.text) ? 'None' : plainWords(f.text).replace(/\s*\u2014\s*/g, ', ');
        });
        return { cells, refs: rr, assumption: a, tag: r.tag };
      }));
      break;
    case 'mermaid': b.mermaid(key, blk.code, { refs: refs(blk.refs), flowId: blk.flowId }); break;
    case 'callout': {
      const f = fix(blk.text, refs(blk.refs), blk.tone === 'assumption');
      // a request to confirm something the data has settled becomes plain text
      if (f.text !== blk.text && !/\bconfirm\b|does not say|not (?:yet )?defined/i.test(f.text)) b.p(key, clean(f.text), { refs: f.refs, assumption: false });
      else b.callout(key, blk.tone, clean(f.text, blk.tone === 'assumption'), f.refs);
      break;
    }
  }
}

/**
 * Amber notes for what the cited requirements rest on and nobody has settled: an open conflict, or a question that
 * is open or accepted only as a working assumption. Each is noted once in the document, where it is first touched.
 */
function noteConflicts(b: DocBuilder, g: Graph, key: string, ids: string[], flags: Flags, shownAt?: Map<string, string>, here?: string): void {
  const reqIds = [...new Set(ids.filter((id) => g.get(id)?.kind === 'requirement'))];
  if (!reqIds.length) return;
  const unresolved = unresolvedRequirements(g);
  const back = new Map<string, string[][]>(); // conflicts already described in an earlier section: one reference back
  for (const r of reqIds) {
    for (const c of unresolved.get(r)?.conflicts ?? []) {
      const pair = [r, c.other].sort().join('|');
      if (flags.conflicts.has(pair)) continue;
      flags.conflicts.add(pair);
      const earlier = shownAt?.get(pair);
      if (earlier && earlier !== here) { (back.get(earlier) ?? back.set(earlier, []).get(earlier)!).push([r, c.other]); continue; }
      if (here) shownAt?.set(pair, here);
      const q = c.question ? g.get<QuestionData>(c.question) : undefined;
      if (q) flags.questions.add(q.id);
      const other = g.get<RequirementData>(c.other);
      const settle = q ? ` ${q.id} (to ${roleOrUnassigned(q.data?.addressedTo)}) should settle it and is ${questionState(q) === 'assumed' ? `accepted only as a working assumption (${questionStatus(q, g).text.replace(/^Assumed: /, '')})` : 'still open'}.` : ' No question settles it yet.';
      b.callout(`${key}:conflict:${pair}`, 'question', `Open conflict: ${r} and ${c.other}${other ? ` ("${sentence(other.data?.statement ?? other.title).replace(/\.$/, '')}")` : ''} disagree. ${plainWords(c.note ?? '')}${settle} The text here must be checked once it is settled.`.replace(/\s+/g, ' ').replace(/\.\./g, '.'), [r, c.other, ...(q ? [q.id] : [])]);
    }
  }
  for (const [where, pairs] of back) b.callout(`${key}:conflicts-back:${where}`, 'question', `${pairs.length === 1 ? 'The open conflict' : `${pairs.length} open conflicts`} described in ${where} (${pairs.map(([a, c]) => `${a} and ${c}`).join('; ')}) also ${pairs.length === 1 ? 'affects' : 'affect'} this text.`, pairs.flat());
}

/** One amber note naming the unsettled questions raised by the cited requirements (conflict questions are noted with their conflict). */
function noteQuestions(b: DocBuilder, g: Graph, key: string, ids: string[], flags: Flags, scope: 'section' | 'text'): void {
  const reqIds = new Set(ids.filter((id) => g.get(id)?.kind === 'requirement'));
  if (!reqIds.size) return;
  const unresolved = unresolvedRequirements(g);
  const conflictQs = new Set([...reqIds].flatMap((r) => (unresolved.get(r)?.conflicts ?? []).map((c) => c.question).filter(Boolean) as string[]));
  const qs = unsettledQuestions(g).filter((q) => !flags.questions.has(q.id) && !conflictQs.has(q.id) && g.in(q.id, 'raises').some((x) => reqIds.has(x.id)));
  for (const q of qs) flags.questions.add(q.id);
  if (!qs.length) return;
  const one = (q: GraphNode<QuestionData>) => {
    const st = questionStatus(q, g).text;
    return `${q.id} (to ${roleOrUnassigned(q.data?.addressedTo)}; ${st === 'Open' ? 'open' : st.startsWith('Assumed') ? `accepted only as a working assumption${/no position/.test(st) ? ', no position recorded' : `: ${st.replace(/^Assumed: /, '').replace(/\.$/, '')}`}` : st}${questionImpact(g, q).blocking ? ', blocking' : ''})`;
  };
  b.callout(`${key}:questions`, 'question', qs.length === 1
    ? `Unsettled question behind this ${scope}: ${one(qs[0])}: ${sentence(plainWords(qs[0].data?.question ?? qs[0].title))} The text may change once it is answered.`
    : `Unsettled questions behind this ${scope}, which may change it once answered (each is listed in full in Appendix E): ${[
      ['still open', qs.filter((q) => questionState(q) === 'open')],
      ['accepted only as working assumptions', qs.filter((q) => questionState(q) === 'assumed')],
    ].filter(([, xs]) => (xs as GraphNode<QuestionData>[]).length).map(([label, xs]) => `${label}: ${(xs as GraphNode<QuestionData>[]).map((q) => q.id).join(', ')}`).join('; ')}.`, qs.map((q) => q.id));
}

// ---------- corrections ----------

const NO_SECURITY = /\b(?:holds?|contains?|has|have|states?|gives?|there (?:are|is))\s+no\s+(?:security|privacy)(?:\s+or\s+(?:security|privacy))?\s+requirements?\b|\bno (?:security|privacy)(?: or (?:security|privacy))? requirements? (?:are|is|were|was) (?:stated|given|recorded|defined)/i;
const NO_PERSONAL = /\b(?:holds?|contains?|carries|has)\s+no\s+personal(?:\s+or\s+health)?\s+data\b|\bno personal data\b/i;
const VALUES_UNDEFINED = /\b(?:allowed |valid |permitted )?(?:code )?values? (?:are|is) not (?:yet )?(?:defined|given|stated|specified|listed)\b|\b(?:allowed |valid )?codes? (?:are|is) not (?:yet )?(?:defined|given|stated|specified|listed)\b/i;

/**
 * Stored section text is kept as drafted; where it now contradicts the project data, an amber note beside it says
 * so and cites the data: a claim that there are no security requirements, no personal data, or undefined code values
 * for a field whose values the design records.
 */
function correctionNotes(b: DocBuilder, g: Graph, key: string, blk: DocBlock): void {
  const texts: { text: string; refs: string[] }[] = [];
  if (blk.t === 'p' || blk.t === 'callout') texts.push({ text: blk.text, refs: blk.refs ?? [] });
  if (blk.t === 'list') for (const i of blk.items) texts.push({ text: i.text, refs: i.refs ?? [] });
  if (blk.t === 'table') for (const r of blk.rows) texts.push({ text: r.cells.join(' | '), refs: r.refs ?? [] });
  const all = texts.map((t) => t.text).join('\n');
  if (NO_SECURITY.test(all)) {
    const sec = securityRequirements(g);
    if (sec.length) b.callout(`${key}:fix-security`, 'question', `Check needed: this text was edited by a person and says there are no security or privacy requirements, but the requirements include ${plural(sec.length, 'security or privacy requirement')}: ${listText(sec.slice(0, 12).map((r) => `${r.id} (${sentence(r.data?.statement ?? r.title).replace(/\.$/, '')})`))}${sec.length > 12 ? ' and others' : ''}. The Security and Privacy Assessment lists them all. Items in this section remain open only where these requirements do not cover them.`, sec.map((r) => r.id));
  }
  if (NO_PERSONAL.test(all)) {
    const pd = personalData(g);
    if (pd.length) b.callout(`${key}:fix-personal`, 'question', `Check needed: this text was edited by a person and says there is no personal data, but ${plural(pd.length, 'data element')} hold personal data: ${listText(pd.slice(0, 10).map((x) => x.d.data?.name ?? x.d.title))}${pd.length > 10 ? ' and others' : ''}.`, pd.map((x) => x.d.id));
  }
  const des = g.kind<DataElementData>('data-element');
  const fixes: string[] = [];
  const refs: string[] = [];
  for (const t of texts) {
    if (!VALUES_UNDEFINED.test(t.text)) continue;
    const named = des.filter((d) => d.data?.allowedValues?.length && (t.refs.includes(d.id) || new RegExp(`\\b${(d.data?.name ?? d.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t.text.split(/[.:]/)[0] ?? '')));
    for (const d of named) if (!refs.includes(d.id)) { fixes.push(`${d.data?.name ?? d.title} (${d.id}): ${d.data!.allowedValues!.join(', ')}`); refs.push(d.id); }
  }
  if (fixes.length) b.callout(`${key}:fix-values`, 'question', `Check needed: this text was edited by a person and says the allowed values are not defined, but the design records them: ${fixes.join('; ')}. Confirm these values with the business and update the text.`, refs);
}

/** "[to be confirmed]" placeholders as a plain item for a named role. */
function tbc(v: unknown, role: string): string {
  const t = v === undefined || v === null ? '' : String(v);
  return t.replace(/\[\s*to be confirmed\s*\]/gi, `to be confirmed by the ${role}`);
}

/** The role questions of a kind are addressed to, else a default role. */
function roleFor(g: Graph, re: RegExp, fallback: string): string {
  const r = g.kind<QuestionData>('question').map((q) => q.data?.addressedTo ?? '').find((a) => re.test(a));
  return (r || fallback).replace(/,.*$/, '');
}

// ---------- context diagram ----------

/** A small context diagram from the interfaces (and the systems components belong to), with a table beside it. */
function contextDiagram(b: DocBuilder, g: Graph, key: string): void {
  const ifs = g.kind<InterfaceData>('interface');
  if (!ifs.length) return;
  const party = (v?: string) => shown(v, 'Not stated').replace(/\s*\(to be confirmed\)\s*$/i, '');
  // the same picture as the high-level design and the interface control document (context-diagram.ts)
  addContextDiagram(b, g, `${key}:context`, (t) => t.replace('The interface table lists each interface in full.', 'The table under the diagram lists the same interfaces.'));
  b.table(`${key}:context-table`, ['Interface', 'From', 'To', 'What is exchanged', 'How often'], ifs.map((i) => ({
    cells: [label(i), party(i.data?.source), party(i.data?.target), shown(i.data?.format), shown(i.data?.frequency)], nodes: [i],
  })));
}

// ---------- flow at a glance ----------

/** The main future-state flow, or the one that is clearly the error flow (a title naming errors or rejects). */
function glanceFlow(g: Graph, which: 'main' | 'error'): GraphNode<FlowData> | undefined {
  const future = g.kind<FlowData>('flow').filter((f) => f.data?.state !== 'current' && f.data?.steps?.length);
  const main = future[0];
  if (which === 'main') return main;
  return future.find((f) => f !== main && /error|reject/i.test(f.title));
}

/** A one-page picture of a whole flow: one box per stage for a long flow, the flow itself for a short one. */
function flowAtGlance(b: DocBuilder, g: Graph, key: string, which: 'main' | 'error'): boolean {
  const f = glanceFlow(g, which);
  const code = f && flowGlance(f, { laneKind: laneKindOf(g) });
  if (!f || !code) return false;
  const k = flowStaging(f.data.steps).stages.length;
  const name = `${f.id} ${f.title.replace(/\s*[(-]\s*(future|to-be)[ -]state\s*\)?\s*$/i, '')}`;
  b.p(`${key}:glance-${which}`, k > 1
    ? `${name} at a glance. Each box is one stage of the flow with the steps it covers; the arrows show how the work moves between stages, and the labels give the answer that sends it there. The Process Flows document draws each stage step by step, with a table of every step.`
    : `${name} at a glance: each box is a step, grouped by who or what performs it, and each arrow out of a decision is labelled with the answer. The Process Flows document lists every step in a table.`, { nodes: [f] });
  b.mermaid(`${key}:glance-${which}:${f.id}`, code, { refs: [f.id] });
  return true;
}

// ---------- built-in outline ----------

function reqsMatching(g: Graph, test: (r: GraphNode<RequirementData>) => boolean): GraphNode<RequirementData>[] {
  return g.kind<RequirementData>('requirement').filter(test);
}

const text = (r: GraphNode<RequirementData>) => `${r.data?.statement ?? ''} ${r.title}`.toLowerCase();

function reqList(b: DocBuilder, key: string, reqs: GraphNode<RequirementData>[]): void {
  b.list(key, reqs.map((r) => ({ text: `${r.id}: ${sentence(plainWords(r.data?.statement ?? r.title))}`, nodes: [r] })));
}

function renderOutline(b: DocBuilder, g: Graph, flags: Flags): void {
  const reqs = g.kind<RequirementData>('requirement');
  const ifs = g.kind<InterfaceData>('interface');
  const des = g.kind<DataElementData>('data-element');
  const maps = g.kind<MappingData>('mapping');
  const comps = g.kind<ComponentData>('component');
  const flows = g.kind<FlowData>('flow');
  const caps = g.kind('capability');
  let n = 0;
  const h = (key: string, title: string) => b.h(key, 1, `${++n}. ${title}`);
  const note = (key: string, rs: GraphNode[]) => { noteConflicts(b, g, key, rs.map((r) => r.id), flags); noteQuestions(b, g, `${key}:q`, rs.map((r) => r.id), flags, 'text'); };

  b.callout('outline-note', 'info', 'No specification text has been drafted yet, so this document uses the standard outline, filled directly from the requirements and the solution design.');

  h('purpose-scope', 'Purpose and Scope');
  if (reqs.length) {
    b.p('scope-summary', `The solution covers ${plural(reqs.length, 'requirement')}${caps.length ? ` across ${plural(caps.length, 'capability', 'capabilities')}` : ''}.`, { nodes: reqs });
    if (caps.length) b.list('scope-caps', caps.map((c) => ({ text: label(c), nodes: [c] })));
    const out = outOfScopeRequirements(g);
    if (out.length) b.list('scope-out', out.map((r) => ({ text: `Out of scope: ${sentence(plainWords(r.data?.statement ?? r.title))} (${sourceIdText(g, r)})`, nodes: [r] })));
  } else b.missing('scope', 'No requirements have been extracted yet.', NEXT_STEP.requirement);

  h('system-context', 'System Context');
  // the same systems and parties, under the same names, as the context diagram (context-diagram.ts)
  const cm = contextModel(g);
  const systems = new Set<string>(cm ? contextRows(cm).map((r) => r.name) : []);
  if (!cm) {
    for (const i of ifs) { if (i.data?.source) systems.add(i.data.source); if (i.data?.target) systems.add(i.data.target); }
    for (const c of comps) if (c.data?.system) systems.add(c.data.system);
  }
  if (systems.size) {
    b.p('context-systems', `The solution involves these systems and parties: ${listText([...systems].sort())}.`, { nodes: [...ifs, ...comps] });
    contextDiagram(b, g, 'context');
  } else b.missing('context', 'No systems have been identified yet.', NEXT_STEP.design);

  h('interfaces', 'Interfaces');
  if (ifs.length) interfaceTable(b, 'interfaces', ifs);
  else b.missing('interfaces', 'No interfaces have been identified yet.', NEXT_STEP.design);

  h('file-layout', 'File Layout and Data Elements');
  if (des.length) {
    const records = [...new Set(des.map((d) => d.data?.record).filter(Boolean))] as string[];
    if (records.length) b.p('layout-records', `The file contains these record types: ${listText(records)}.`, { nodes: des });
    dataElementTable(b, 'layout', des);
  } else b.missing('file-layout', 'No data elements have been identified yet.', NEXT_STEP.design);

  h('validation', 'Validation Rules');
  const rules = reqsMatching(g, (r) => r.data?.type === 'business-rule');
  if (rules.length) { reqList(b, 'validation', rules); note('validation', rules); }
  else b.missing('validation', 'No business-rule requirements have been identified yet.', NEXT_STEP.requirement);

  h('transformation', 'Transformation and Mapping');
  const transformReqs = reqsMatching(g, (r) => /transform|convert|map/.test(text(r)));
  if (transformReqs.length) { reqList(b, 'transformation-reqs', transformReqs); note('transformation', transformReqs); }
  if (maps.length) mappingTable(b, 'mapping', maps);
  if (!transformReqs.length && !maps.length) b.missing('transformation', 'No transformation requirements or mappings have been identified yet.', NEXT_STEP.design);

  h('load', 'Load Processing');
  const loadReqs = reqsMatching(g, (r) => /\bload|insert|update|upsert|persist|store/.test(text(r)) && r.data?.type !== 'non-functional');
  const loadStories = g.kind<BacklogData>('backlog').filter((x) => x.data?.workType === 'load');
  if (loadReqs.length) { reqList(b, 'load-reqs', loadReqs); note('load', loadReqs); }
  if (loadStories.length) b.list('load-stories', loadStories.map((x) => ({ text: `Delivered by ${label(x)}.`, nodes: [x] })));
  if (!loadReqs.length && !loadStories.length) b.missing('load', 'No load requirements have been identified yet.', NEXT_STEP.requirement);
  flowAtGlance(b, g, 'load', 'main');

  h('errors', 'Error Handling and Rejects');
  const errReqs = reqsMatching(g, (r) => r.data?.type === 'error-handling');
  if (errReqs.length) { reqList(b, 'errors', errReqs); note('errors', errReqs); }
  for (const i of ifs.filter((x) => x.data?.errorHandling)) b.p(`errors:${i.id}`, `${i.title}: ${sentence(plainWords(i.data.errorHandling))}`, { nodes: [i] });
  if (!errReqs.length && !ifs.some((x) => x.data?.errorHandling)) b.missing('errors', 'No error-handling requirements have been identified yet.', NEXT_STEP.requirement);
  flowAtGlance(b, g, 'errors', 'error');

  h('acks', 'Acknowledgements');
  const ackReqs = reqsMatching(g, (r) => /acknowledg|\back\b|confirm receipt|notif/.test(text(r)));
  if (ackReqs.length) { reqList(b, 'acks', ackReqs); note('acks', ackReqs); }
  else b.missing('acks', 'No acknowledgement requirements have been identified yet.', NEXT_STEP.requirement);

  h('schedule', 'Scheduling and Volumes');
  const schedIfs = ifs.filter((i) => i.data?.frequency || i.data?.volume);
  if (schedIfs.length) {
    b.table('schedule', ['Interface', 'Frequency', 'Volume'], schedIfs.map((i) => ({ cells: [label(i), shown(i.data.frequency), shown(i.data.volume)], nodes: [i] })));
  }
  const perf = reqsMatching(g, (r) => r.data?.type === 'non-functional' && /within|minute|second|hour|records|volume|throughput/.test(text(r)));
  if (perf.length) { reqList(b, 'schedule-perf', perf); note('schedule', perf); }
  if (!schedIfs.length && !perf.length) b.missing('schedule', 'No schedules or volumes have been identified yet.', NEXT_STEP.design);

  h('security', 'Security and Privacy');
  const sec = securityRequirements(g); // the same set the NFR document and the security assessment use
  const pii = personalData(g).map((x) => x.d);
  if (sec.length) { reqList(b, 'security', sec); note('security', sec); }
  if (pii.length) b.p('security-pii', `These data elements hold personal data and must be protected: ${pii.map((d) => d.data?.name ?? d.title).join(', ')}.`, { nodes: pii });
  if (!sec.length && !pii.length) b.missing('security', 'No security requirements or personal data elements have been identified yet.', NEXT_STEP.requirement);

  h('monitoring', 'Operational Monitoring');
  const mon = reqsMatching(g, (r) => /monitor|alert|report|summary|log|audit/.test(text(r)));
  if (mon.length) { reqList(b, 'monitoring', mon); note('monitoring', mon); }
  if (flows.length) b.p('monitoring-flows', `Operations follows the process described in ${flows.map((f) => label(f)).join(', ')}; see the Process Flows document.`, { nodes: flows });
  if (!mon.length && !flows.length) b.missing('monitoring', 'No monitoring or reporting requirements have been identified yet.', NEXT_STEP.requirement);

  h('assumptions', 'Assumptions and Open Questions');
  const assumed = g.nodes.filter((x) => x.assumption && x.kind !== 'question');
  if (assumed.length) b.list('assumptions', assumed.map((x) => ({ text: `${label(x)} is not supported by a source sentence and needs confirmation.`, nodes: [x] })));
  const qs = unsettledQuestions(g).filter((q) => !flags.questions.has(q.id));
  qs.forEach((q) => flags.questions.add(q.id));
  questionCallouts(b, 'assumptions-q', g, qs);
  if (!assumed.length && !unsettledQuestions(g).length) b.p('assumptions-none', 'There are no unconfirmed assumptions and no open questions.');
}

// ---------- appendices ----------

function renderAppendices(b: DocBuilder, g: Graph, replaced: Replacement[] = []): void {
  const ifs = g.kind<InterfaceData>('interface');
  const des = g.kind<DataElementData>('data-element');
  const reqs = g.kind<RequirementData>('requirement');

  b.h('appendix-a', 1, 'Appendix A: Interface Summary');
  const integ = roleFor(g, /integration|architect|interface/i, 'Integration Lead');
  const analyst = roleFor(g, /analyst|business|data/i, 'Business Analyst');
  if (ifs.length) b.table('appendix-a', ['ID', 'Interface', 'Direction', 'Source', 'Target', 'Protocol', 'Format', 'Frequency'], ifs.map((i) => ({
    cells: [i.id, i.title, (i.data?.direction ?? '').replace(/^./, (c) => c.toUpperCase()), ...[i.data?.source, i.data?.target, i.data?.protocol, i.data?.format, i.data?.frequency].map((v) => tbc(v, integ))], nodes: [i],
  })));
  else b.missing('appendix-a', 'No interfaces have been identified yet.', NEXT_STEP.design);

  b.h('appendix-b', 1, 'Appendix B: Data Elements');
  if (des.length) b.table('appendix-b', ['ID', 'Element', 'Record', 'Type', 'Length', 'Position', 'Required', 'Format or values', 'Personal data', 'Rule'], des.map((d) => {
    const x = d.data ?? ({} as DataElementData);
    const kind = personalKind(d);
    return {
      cells: [d.id, x.name ?? d.title, x.record ?? '', x.dataType, x.length, x.position ? `${x.position.start}-${x.position.end}` : '', x.required ? 'Yes' : 'No',
        tbc(x.format ?? (x.allowedValues?.length ? x.allowedValues.join(', ') : ''), analyst), kind ? `Yes (${PERSONAL_KIND_TEXT[kind].toLowerCase()})` : 'No', tbc(x.rule ?? '', analyst)],
      nodes: [d],
    };
  }));
  else b.missing('appendix-b', 'No data elements have been identified yet.', NEXT_STEP.design);

  b.h('appendix-c', 1, 'Appendix C: Validation Rules');
  const rules = reqs.filter((r) => r.data?.type === 'business-rule');
  if (rules.length) requirementsTable(b, 'appendix-c', rules);
  else b.missing('appendix-c', 'No business-rule requirements have been identified yet.', NEXT_STEP.requirement);

  b.h('appendix-d', 1, 'Appendix D: Error Handling Requirements');
  const errs = reqs.filter((r) => r.data?.type === 'error-handling');
  if (errs.length) requirementsTable(b, 'appendix-d', errs);
  else b.missing('appendix-d', 'No error-handling requirements have been identified yet.', NEXT_STEP.requirement);

  b.h('appendix-e', 1, 'Appendix E: Open Questions');
  const qs = unsettledQuestions(g);
  if (qs.length) {
    b.table('appendix-e', ['ID', 'Question', 'Addressed to', 'Status', 'Blocking', 'Why it matters'], qs.map((q) => {
      const imp = questionImpact(g, q);
      return {
        cells: [q.id, plainWords(q.data?.question ?? q.title), roleOrUnassigned(q.data?.addressedTo), questionStatus(q, g).text, imp.blocking ? 'Yes' : 'No', plainWords(q.data?.why ?? '')],
        refs: [q.id], assumption: questionState(q) === 'assumed' ? true : undefined,
      };
    }));
  } else b.p('appendix-e-none', 'There are no open questions.');

  // each drafted sentence shown corrected, once, with what replaced it
  if (replaced.length) {
    b.h('appendix-f', 1, 'Appendix F: Changes to the Drafted Text');
    b.p('appendix-f-intro', `${plural(replaced.length, 'drafted sentence')} ${replaced.length === 1 ? 'was' : 'were'} contradicted by the project data and ${replaced.length === 1 ? 'is' : 'are'} shown corrected in this document. The drafted text itself is kept unchanged.`, { assumption: false });
    b.table('appendix-f', ['Where', 'Drafted text said', 'Shown instead, from'], replaced.map((x) => ({ cells: [x.where, plainWords(x.said), x.now], refs: x.refs, assumption: false })));
  }
}
