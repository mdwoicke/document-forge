// Finds the business objectives a BRD or FRD states. Rules only, no model: a sentence is a candidate when it sits under
// a heading about objectives, goals, outcomes or success measures. Its words are never rewritten. What is found is a
// suggestion; a person says whether it is an objective (store.ts).
import { createHash } from 'node:crypto';
import type { Ctx } from '../context.ts';
import type { Sentence } from '../../../shared/types.ts';
import type { ObjectiveSource } from '../../../shared/objectives.ts';

export const OBJECTIVE_HEADING = /\b(objectives?|goals?|business outcomes?|success (criteria|measures?))\b/i;
/** Sections that commonly sit under "Background and Objectives" and state something else. */
const OTHER_SECTION = /\b(background|problems?|context|scope|overview|introduction|current state|future state|future-state|current-state|assumptions?|constraints?|dependenc(y|ies)|stakeholders?|risks?|glossary|definitions?|purpose|audience|history|approach|timeline)\b/i;

/** An id a document gives an objective: letters then a number (OBJ-1, G2, BO 3). A bare row number is not an id. */
const REF = /^[A-Za-z]{1,8}[- ]?\d+(?:\.\d+)*$/;
const LEADING_REF = /^([A-Za-z]{1,8}-\d+(?:\.\d+)*)\s*[:.)\u2013-]?\s+(.+)$/s;
const LEADING_REF_LOOSE = /^([A-Za-z]{1,8} ?\d+(?:\.\d+)*)\s*[:)]\s+(.+)$/s;

const ID_HEADER = /^(?:no\.?|#|ids?|ref(?:erence)?(?: no\.?)?|number|objective (?:id|no\.?|ref)|goal (?:id|no\.?|ref))$/i;
const TEXT_HEADER = /\b(objectives?|goals?|outcomes?|description)\b/i;
const MEASURE_HEADER = /\b(measures?|metrics?|kpis?|targets?|success)\b/i;

const flat = (s: string) => s.trim().replace(/\s+/g, ' ');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const normalise = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const isRef = (s: string) => REF.test(s.trim());
/** Detects a change of wording, the measure included. */
export const wordingHash = (text: string, measure?: string) => sha(`${normalise(text)}\n${normalise(measure ?? '')}`).slice(0, 16);
export const keyFromText = (text: string) => `OBJ-${sha(normalise(text)).slice(0, 8)}`;
export const keyFromRef = (ref: string) => flat(ref).toUpperCase().replace(/ /g, '-');

export interface FoundObjective {
  /** Stable across versions of a document: from the id the document gives, else from the words. */
  key: string;
  sourceRef?: string; text: string; measure?: string;
  source: ObjectiveSource;
  /** The whole sentence or row, to recognise a requirement that was read from it. */
  sentenceText: string;
  alsoIn: ObjectiveSource[];
}

/** One document's current version, as the finder reads it. */
export interface ObjectiveDoc { docId: string; docName: string; version: number; sentences: Sentence[] }

/**
 * True when the sentence is in a section about objectives. Its nearest heading must match. Under a matching heading
 * further up, a sub-section counts too ("3 Objectives" > "3.1 Revenue"), unless that heading also has a sub-section
 * that matches by itself ("2 Background and Objectives" > "2.3 Business Objectives") or the sub-section is plainly
 * about something else ("2.1 Background").
 */
export function inObjectivesSection(path: string[], allPaths: string[][]): boolean {
  const at = path.findLastIndex((h) => OBJECTIVE_HEADING.test(h));
  if (at < 0) return false;
  const head = path.slice(0, at + 1);
  const deeper = allPaths.some((p) => p.length > head.length && head.every((h, i) => p[i] === h) && p.slice(head.length).some((h) => OBJECTIVE_HEADING.test(h)));
  if (at === path.length - 1) return !(deeper && OTHER_SECTION.test(path[at]));
  return !deeper && !path.slice(at + 1).some((h) => OTHER_SECTION.test(h));
}

function readRow(s: Sentence): Pick<FoundObjective, 'sourceRef' | 'text' | 'measure'> | undefined {
  const t = s.table!;
  const heads = t.headers.map((h) => h.trim());
  const cells = t.cells.map(flat);
  const filled = (i: number) => i >= 0 && !!cells[i];
  const idAt = heads.findIndex((h) => ID_HEADER.test(h));
  const rest = heads.map((_, i) => i).filter((i) => i !== idAt);
  let textAt = rest.find((i) => TEXT_HEADER.test(heads[i]) && !MEASURE_HEADER.test(heads[i]) && filled(i)) ?? -1;
  const measureAt = rest.find((i) => i !== textAt && MEASURE_HEADER.test(heads[i]) && filled(i)) ?? -1;
  if (textAt < 0) textAt = rest.filter((i) => i !== measureAt && filled(i)).sort((a, b) => cells[b].length - cells[a].length)[0] ?? -1;
  // a table of measures alone ("Success criteria") still states something: the measure is then the text
  if (textAt < 0) textAt = measureAt;
  if (textAt < 0) return undefined;
  const own = idAt >= 0 ? cells[idAt] : '';
  const lead = splitRef(cells[textAt]);
  const ref = own && isRef(own) ? own : lead.sourceRef;
  return { ...(ref ? { sourceRef: ref } : {}), text: own && isRef(own) ? cells[textAt] : lead.text, ...(measureAt >= 0 && measureAt !== textAt ? { measure: cells[measureAt] } : {}) };
}

function splitRef(raw: string): { sourceRef?: string; text: string } {
  const text = flat(raw);
  const m = LEADING_REF.exec(text) ?? LEADING_REF_LOOSE.exec(text);
  return m ? { sourceRef: m[1], text: m[2] } : { text };
}

/** The objectives in these documents, in the order given. Pass the oldest document first: it keeps the plain key. */
export function findObjectives(docs: ObjectiveDoc[]): FoundObjective[] {
  const out: FoundObjective[] = [];
  const byKey = new Map<string, FoundObjective>();
  for (const d of docs) {
    const paths = [...new Map(d.sentences.map((s) => [s.sectionPath.join('\0'), s.sectionPath])).values()];
    for (const s of d.sentences) {
      if (s.kind !== 'table-row' && s.kind !== 'list-item' && s.kind !== 'prose') continue;
      if (!inObjectivesSection(s.sectionPath, paths)) continue;
      const r = s.kind === 'table-row' && s.table?.cells.length ? readRow(s) : splitRef(s.text);
      // "The objectives are:" introduces a list; a fragment of a word or two says nothing
      if (!r?.text || r.text.endsWith(':') || r.text.split(/\s+/).length < 2) continue;
      const source: ObjectiveSource = { sentenceId: s.id, docId: d.docId, docName: d.docName, version: d.version, section: s.sectionPath.join(' > ') };
      let key = r.sourceRef ? keyFromRef(r.sourceRef) : keyFromText(r.text);
      const had = byKey.get(key);
      if (had) {
        if (normalise(had.text) === normalise(r.text)) { had.alsoIn.push(source); continue; }
        // the same id for different words: in another document it is told apart by the document, in this one by the words
        key = `${key}-${sha(had.source.docId === d.docId ? normalise(r.text) : d.docId).slice(0, 8)}`;
        if (byKey.has(key)) key = `${key}-${sha(normalise(r.text)).slice(0, 8)}`;
        const again = byKey.get(key);
        if (again) { again.alsoIn.push(source); continue; }
      }
      const f: FoundObjective = { key, ...r, source, sentenceText: s.text, alsoIn: [] };
      byKey.set(key, f);
      out.push(f);
    }
  }
  return out;
}

/** The current version of every BRD and FRD of the project, oldest document first. */
export function objectiveDocs(ctx: Ctx, projectId: string): ObjectiveDoc[] {
  return ctx.repo.listDocs(projectId)
    .filter((d) => d.docType === 'brd' || d.docType === 'frd')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .flatMap((d) => {
      const v = ctx.repo.getDocVersion(d.id, d.currentVersion) ?? ctx.repo.listDocVersions(d.id).at(-1);
      return v ? [{ docId: d.id, docName: d.name, version: v.version, sentences: ctx.repo.sentences(v.id) }] : [];
    });
}
