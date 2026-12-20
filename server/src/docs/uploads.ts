// Deterministic readings of the uploaded files and of the design data, used by the design documents at build time.
// Nothing here calls a model or changes stored data: it reads parsed sentences (layout workbook rows, diagram shapes)
// and the stored design items, and returns plain values for the renderers.
import type {
  GraphNode, Sentence, InterfaceData, DataElementData, MappingData, FlowData, FlowStep, ComponentData, RequirementData,
} from '../../../shared/types.ts';
import type { Graph, SourceFile } from './graph.ts';
import { listText } from './builder.ts';

// ---------------------------------------------------------------- words and similarity

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'by', 'with', 'at', 'from', 'as', 'is', 'are', 'be', 'it',
  'its', 'per', 'each', 'all', 'any', 'into', 'this', 'that', 'than', 'then', 'not', 'no', 'when', 'if', 'via', 'over', 'up', 'out', 'one', 'new']);

function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** Content words of a text, lower case and lightly stemmed. */
export function words(s: string | undefined): string[] {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
}

/** Dice similarity of the content words of two texts (0..1). */
export function similarity(a: string, b: string): number {
  const x = new Set(words(a));
  const y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return (2 * n) / (x.size + y.size);
}

/** How well two step labels match: word similarity, or near-full cover of the shorter label's words (0..1). */
export function stepMatch(a: string, b: string): number {
  const [short, long] = words(a).length <= words(b).length ? [a, b] : [b, a];
  const n = new Set(words(short)).size;
  const cov = n >= 2 ? coverage(short, long) : 0;
  return Math.max(similarity(a, b), cov >= 0.8 ? cov * 0.9 : 0);
}

export const STEP_MATCH = 0.45;

/** Share of the words of `part` that appear in `whole` (0..1). */
export function coverage(part: string, whole: string): number {
  const p = [...new Set(words(part))];
  if (!p.length) return 0;
  const w = new Set(words(whole));
  return p.filter((x) => w.has(x)).length / p.length;
}

/** True when a value is missing or only says it is still to be confirmed. */
export function isOpen(v: string | undefined | null): boolean {
  const t = (v ?? '').trim();
  return !t || /^\[?(to be confirmed|tbc|tbd|not specified|unknown|n\/?a)\]?\.?$/i.test(t);
}

/** True when a value contains a "to be confirmed" marker anywhere. */
export function hasOpenPart(v: string | undefined | null): boolean {
  return isOpen(v) || /\[(to be confirmed|tbc|tbd)\]/i.test(v ?? '');
}

// ---------------------------------------------------------------- sentences and table rows

/** All parsed sentences of the file version a sentence id belongs to. */
export function versionSentences(g: Graph, versionId: string): Sentence[] {
  const f = g.sources.files?.find((x) => x.versionId === versionId);
  if (f) return f.sentences();
  const out: Sentence[] = [];
  for (let i = 0, miss = 0; i < 5000 && miss < 3; i++) {
    const s = g.sources.sentence(`${versionId}:${i}`);
    if (s) { out.push(s); miss = 0; } else miss++;
  }
  return out;
}

export function versionOf(sentenceId: string): string {
  const i = sentenceId.lastIndexOf(':');
  return i < 0 ? sentenceId : sentenceId.slice(0, i);
}

export function fileOf(g: Graph, versionId: string): SourceFile | undefined {
  return g.sources.files?.find((x) => x.versionId === versionId);
}

/** Header-to-value pairs of a table row sentence (from the parsed table, or from "Header: value; ..." text). */
export function rowCells(s: Sentence | undefined): Map<string, string> {
  const m = new Map<string, string>();
  if (!s) return m;
  if (s.table && s.table.headers.length) {
    s.table.headers.forEach((h, i) => { if (h) m.set(h.trim(), String(s.table!.cells[i] ?? '').trim()); });
    return m;
  }
  if (s.kind !== 'table-row') return m;
  for (const part of s.text.split(/;\s+(?=[A-Z][A-Za-z0-9 ()/#.-]{0,30}:\s)/)) {
    const k = part.indexOf(':');
    if (k > 0) m.set(part.slice(0, k).trim(), part.slice(k + 1).trim());
  }
  return m;
}

export function cellBy(cells: Map<string, string>, re: RegExp): string | undefined {
  for (const [h, v] of cells) if (re.test(h) && v) return v;
  return undefined;
}

const TYPE_TEXT: Record<string, string> = {
  an: 'Alphanumeric', a: 'Alpha', n: 'Numeric', dt: 'Date', d: 'Date', dec: 'Decimal', ts: 'Date-time', b: 'Boolean', x: 'Text',
};

export function typeText(t: string | undefined): string {
  if (!t) return '';
  const k = t.trim().toLowerCase();
  return TYPE_TEXT[k] ?? (t.length <= 3 ? t.toUpperCase() : t.charAt(0).toUpperCase() + t.slice(1));
}

/** Type, length and position of one layout row, as a short readable phrase ("Numeric, length 9, field 1"). */
export function rowFormat(cells: Map<string, string>): string {
  const type = cellBy(cells, /^(data ?)?type\b/i);
  const len = cellBy(cells, /length|size|width/i);
  const start = cellBy(cells, /^(start|from|begin)/i);
  const end = cellBy(cells, /^(end|to)\b/i);
  const pos = cellBy(cells, /^pos(ition)?s?\b/i);
  const col = cellBy(cells, /^col(umn)?$/i);
  const no = cellBy(cells, /^(field ?no|field ?#|seq|sequence|#)$/i);
  const where = start && end ? `positions ${start}-${end}` : pos ? `position ${pos}` : col ? `column ${col}` : no ? `field ${no}` : '';
  const parts = [typeText(type), len ? `length ${len}` : '', where];
  if (!type && !len && where) parts.push('type and length not stated');
  return parts.filter(Boolean).join(', ');
}

// ---------------------------------------------------------------- data elements, records and mappings

/** The record (layout sheet) a data element belongs to: its stored record, else the sheet of its first cited layout row. */
export function recordOf(g: Graph, d: GraphNode<DataElementData>): string {
  if (d.data?.record?.trim()) return d.data.record.trim();
  for (const c of d.citations ?? []) {
    const s = g.sources.sentence(c.sentenceId);
    if (s?.kind === 'table-row' && s.sectionPath[0]) return s.sectionPath[0];
  }
  return 'General';
}

/** Short name of a record for sheet names: the code in brackets ("Header (HDR)" gives "HDR"), else the name. */
export function recordShort(rec: string): string {
  const m = /\(([A-Z0-9]{2,6})\)/.exec(rec);
  return m ? m[1] : rec;
}

/** The layout row a data element was read from (its first cited table row), if stored. */
export function layoutRowOf(g: Graph, d: GraphNode<DataElementData>): Sentence | undefined {
  for (const c of d.citations ?? []) {
    const s = g.sources.sentence(c.sentenceId);
    if (s?.kind === 'table-row') return s;
  }
  return undefined;
}

const NONE = /^\(?(none|n\/a|not applicable|-|no source|no legacy source)\)?$/i;
export function noField(v: string | undefined): boolean {
  return !v || NONE.test(v.trim());
}

/** The field part of a mapping target ("Event Envelope.eventId" gives "eventId", "HDR Record Type" gives "Record Type"). */
function fieldPart(target: string, records: string[]): { rec?: string; field: string } {
  const t = target.trim();
  const dot = t.indexOf('.');
  if (dot > 0) return { rec: t.slice(0, dot).trim(), field: t.slice(dot + 1).trim() };
  for (const r of records) {
    for (const prefix of [r, recordShort(r)]) {
      if (prefix && t.toLowerCase().startsWith(`${prefix.toLowerCase()} `)) return { rec: r, field: t.slice(prefix.length).trim() };
    }
  }
  return { field: t };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Mappings per data element id: linked by the shared layout row, else by field name and record. */
export function mappingsByElement(g: Graph): Map<string, GraphNode<MappingData>[]> {
  const des = g.kind<DataElementData>('data-element');
  const maps = g.kind<MappingData>('mapping');
  const records = [...new Set(des.map((d) => recordOf(g, d)))];
  const rowOf = new Map(des.map((d) => [d.id, layoutRowOf(g, d)?.id] as const));
  const out = new Map<string, GraphNode<MappingData>[]>();
  for (const m of maps) {
    if (noField(m.data?.targetField)) continue;
    const cites = new Set((m.citations ?? []).map((c) => c.sentenceId));
    const { rec, field } = fieldPart(m.data.targetField, records);
    const byName = des.filter((d) => norm(d.data?.name ?? d.title) === norm(field));
    let hit = byName.filter((d) => rowOf.get(d.id) && cites.has(rowOf.get(d.id)!));
    if (!hit.length && rec) hit = byName.filter((d) => { const r = recordOf(g, d); return norm(r) === norm(rec) || norm(recordShort(r)) === norm(rec); });
    if (!hit.length && byName.length === 1) hit = byName;
    if (!hit.length) hit = des.filter((d) => rowOf.get(d.id) && cites.has(rowOf.get(d.id)!) && (m.citations ?? [])[0]?.sentenceId === rowOf.get(d.id));
    for (const d of hit.slice(0, 1)) (out.get(d.id) ?? out.set(d.id, []).get(d.id)!).push(m);
  }
  return out;
}

/** The data element a mapping fills, if any. */
export function elementOfMapping(g: Graph, byElement: Map<string, GraphNode<MappingData>[]>, m: GraphNode<MappingData>): GraphNode<DataElementData> | undefined {
  for (const [id, list] of byElement) if (list.includes(m)) return g.get<DataElementData>(id);
  return undefined;
}

/**
 * The legacy layout row a mapping's source field was read from: a cited table row, in another file than the new layout
 * row, whose cells hold the source field name.
 */
export function legacyRowOf(g: Graph, m: GraphNode<MappingData>, targetRow?: Sentence): Sentence | undefined {
  const src = m.data?.sourceField ?? '';
  if (noField(src)) return undefined;
  const name = src.replace(/\s*\((column|col\.?|field)\s+[^)]*\)\s*$/i, '').trim().toLowerCase();
  for (const c of m.citations ?? []) {
    const s = g.sources.sentence(c.sentenceId);
    if (!s || s.kind !== 'table-row' || s.id === targetRow?.id) continue;
    const cells = rowCells(s);
    if ([...cells.values()].some((v) => v.toLowerCase() === name)) return s;
  }
  return undefined;
}

// ---------------------------------------------------------------- layout workbook cover sheets

export interface CoverItem { item: string; value: string; sentenceId: string }
export interface LayoutCover { versionId: string; file: string; items: CoverItem[] }

const COVER = /^(cover|cover sheet|overview|about|read ?me|document control|summary|introduction|general|info(rmation)?|front sheet|title)$/i;

/** Item and value rows of the cover sheet of each uploaded workbook. */
export function layoutCovers(g: Graph): LayoutCover[] {
  const out: LayoutCover[] = [];
  for (const f of g.sources.files ?? []) {
    if (!/^(xlsx|xls|csv)$/i.test(f.format)) continue;
    const items: CoverItem[] = [];
    for (const s of f.sentences()) {
      if (s.kind !== 'table-row' || !COVER.test((s.sectionPath[0] ?? '').trim())) continue;
      const cells = rowCells(s);
      const item = cellBy(cells, /^(item|field|property|attribute|name|key|topic)$/i) ?? [...cells.values()][0];
      const value = cellBy(cells, /^(value|detail|details|description|setting|content)$/i) ?? [...cells.values()][1];
      if (item && value) items.push({ item, value, sentenceId: s.id });
    }
    if (items.length) out.push({ versionId: f.versionId, file: f.name, items });
  }
  return out;
}

export function coverValue(c: LayoutCover, re: RegExp): CoverItem | undefined {
  return c.items.find((i) => re.test(i.item));
}

// ---------------------------------------------------------------- which records each interface carries

export interface LayoutGroup {
  /** The layout's name: the mapping target system, else the workbook file name. */
  name: string;
  records: { name: string; des: GraphNode<DataElementData>[] }[];
  /** Workbook versions the elements were read from. */
  versionIds: string[];
}

export interface InterfaceFields {
  layouts: LayoutGroup[];
  /** Plain-English reason the layouts were linked to the interface. */
  basis: string;
  /** Other interfaces linked to the same layout (the records each carries must then be confirmed). */
  sharedWith: string[];
}

/** Data elements grouped into layouts: by the target system of their mappings, else by the workbook they came from. */
export function layoutGroups(g: Graph): LayoutGroup[] {
  const des = g.kind<DataElementData>('data-element');
  const byEl = mappingsByElement(g);
  const groups = new Map<string, LayoutGroup>();
  for (const d of des) {
    const maps = byEl.get(d.id) ?? [];
    const target = maps.map((m) => m.data?.targetSystem).find((t) => t && t.trim());
    const row = layoutRowOf(g, d);
    const vid = row ? versionOf(row.id) : undefined;
    const key = target?.trim() || (vid ? fileOf(g, vid)?.name ?? vid : 'Data elements');
    const grp = groups.get(key) ?? groups.set(key, { name: key, records: [], versionIds: [] }).get(key)!;
    const rec = recordOf(g, d);
    const r = grp.records.find((x) => x.name === rec) ?? (grp.records.push({ name: rec, des: [] }), grp.records[grp.records.length - 1]);
    r.des.push(d);
    if (vid && !grp.versionIds.includes(vid)) grp.versionIds.push(vid);
  }
  return [...groups.values()];
}

function ifaceText(i: GraphNode<InterfaceData>): string {
  const x = i.data ?? ({} as InterfaceData);
  return [i.title, x.format, x.target, x.fileNamePattern].filter(Boolean).join(' ');
}

function mentions(text: string, phrase: string): boolean {
  if (!phrase.trim()) return false;
  const esc = phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9])${esc}([^A-Za-z0-9]|$)`, 'i').test(text);
}

/**
 * Which layouts each interface carries. A layout goes to the interface(s) that best match it on the layout's target
 * system and record names (ties go to every tied interface). An interface that matches nothing gets no field list.
 */
export function interfaceFields(g: Graph): Map<string, InterfaceFields> {
  const ifs = g.kind<InterfaceData>('interface');
  const out = new Map<string, InterfaceFields>(ifs.map((i) => [i.id, { layouts: [], basis: '', sharedWith: [] }]));
  const reasons = new Map<string, string[]>();
  for (const layout of layoutGroups(g)) {
    const scored = ifs.map((i) => {
      const text = ifaceText(i);
      const sys = coverage(layout.name, text);
      const sysScore = sys >= 0.4 ? 2 * sys : 0;
      const named = layout.records.filter((r) => r.name !== 'General' && (mentions(text, r.name) || (recordShort(r.name) !== r.name && mentions(text, recordShort(r.name)))));
      const recScore = layout.records.length ? (3 * named.length) / layout.records.length : 0;
      return { i, score: sysScore + recScore, sys: sysScore > 0, named };
    }).filter((s) => s.score > 0);
    if (!scored.length) continue;
    const best = Math.max(...scored.map((s) => s.score));
    const winners = scored.filter((s) => s.score >= best - 0.01);
    for (const w of winners) {
      const f = out.get(w.i.id)!;
      f.layouts.push(layout);
      f.sharedWith.push(...winners.filter((o) => o.i.id !== w.i.id).map((o) => o.i.id));
      const why: string[] = [];
      if (w.sys) why.push(`its name and format match the ${layout.name}${/layout$/i.test(layout.name) ? '' : ' layout'}`);
      if (w.named.length) why.push(`it names the ${w.named.map((r) => recordShort(r.name)).join(', ')} ${w.named.length === 1 ? 'record' : 'records'}`);
      (reasons.get(w.i.id) ?? reasons.set(w.i.id, []).get(w.i.id)!).push(...why);
    }
  }
  for (const [id, f] of out) {
    f.sharedWith = [...new Set(f.sharedWith)];
    const why = [...new Set(reasons.get(id) ?? [])];
    f.basis = why.length ? `Fields are linked to ${id} because ${why.join(' and ')}.` : '';
  }
  return out;
}

// ---------------------------------------------------------------- systems

/** Every system name the design knows: interface ends, component systems and mapping systems. */
export function systemNames(g: Graph): string[] {
  const s = new Set<string>();
  for (const i of g.kind<InterfaceData>('interface')) { if (i.data?.source) s.add(i.data.source.trim()); if (i.data?.target) s.add(i.data.target.trim()); }
  for (const c of g.kind<ComponentData>('component')) if (c.data?.system) s.add(c.data.system.trim());
  return [...s].filter((x) => x && !/\[|\(/.test(x)).sort((a, b) => b.length - a.length);
}

/** System names mentioned in a text, longest first. */
export function systemsIn(text: string, systems: string[]): string[] {
  const hit: string[] = [];
  for (const sys of systems) if (mentions(text, sys) && !hit.some((h) => h.toLowerCase().includes(sys.toLowerCase()))) hit.push(sys);
  return hit;
}

// ---------------------------------------------------------------- current-state diagrams

export interface CurrentFlow {
  flow: GraphNode<FlowData>;
  file: string;
  /** Lanes drawn in the diagram (labelled shapes that are not connected to anything). */
  lanes: string[];
  /** Step ids whose lane could not be read from the stored diagram. */
  laneUnknown: string[];
  notes: string[];
  /** Sentence id behind each step id. */
  sentenceOf: Map<string, string>;
}

export const UNKNOWN_LANE = 'Lane not recorded';

function parseNext(rest: string, labels: string[]): { to: string; label?: string }[] {
  const out: { to: string; label?: string }[] = [];
  let s = rest;
  const sorted = [...labels].sort((a, b) => b.length - a.length);
  while (s.length) {
    const lab = sorted.find((l) => s.startsWith(l) && (s.length === l.length || s.startsWith(`${l}; `) || s.startsWith(`${l} (`)));
    if (!lab) {
      const k = s.indexOf('; ');
      out.push({ to: (k < 0 ? s : s.slice(0, k)).trim() });
      if (k < 0) break;
      s = s.slice(k + 2);
      continue;
    }
    s = s.slice(lab.length);
    let edge: string | undefined;
    if (s.startsWith(' (')) {
      let depth = 0; let j = 1;
      for (; j < s.length; j++) {
        if (s[j] === '(') depth++;
        else if (s[j] === ')') { depth--; if (depth === 0) break; }
      }
      const after = s.slice(j + 1);
      if (!after.length || after.startsWith('; ')) { edge = s.slice(2, j); s = after; }
    }
    out.push({ to: lab, label: edge });
    if (s.startsWith('; ')) s = s.slice(2);
    else break;
  }
  return out;
}

/**
 * Current-state flows read from every uploaded diagram (draw.io or Visio): steps and arrows from the shapes, lanes from
 * the unconnected shape labels. Which lane a shape sits in is kept at intake (intake/lanes.ts); for a diagram uploaded
 * before that, each step's lane is taken from the matching future-state step when that lane is one of the diagram's lanes.
 */
export function currentStateFlows(g: Graph): CurrentFlow[] {
  const files = (g.sources.files ?? []).filter((f) => /^(drawio|vsdx|vsd)$/i.test(f.format));
  const future = g.kind<FlowData>('flow').filter((f) => f.data?.state !== 'current');
  const out: CurrentFlow[] = [];
  let n = 0;
  for (const f of files) {
    const recorded = f.lanes?.() ?? new Map<number, number>();
    const byIdx = new Map(f.sentences().map((s) => [s.idx, s] as const));
    const pages: { name?: string; shapes: Sentence[] }[] = [{ shapes: [] }];
    for (const s of f.sentences()) {
      if (s.kind === 'heading') { pages.push({ name: s.text, shapes: [] }); continue; }
      if (s.kind === 'shape') pages[pages.length - 1].shapes.push(s);
    }
    for (const page of pages.filter((p) => p.shapes.length)) {
      const raw = page.shapes.map((s) => {
        const m = /^([\s\S]*?) \(next: ([\s\S]*)\)$/.exec(s.text);
        return { s, label: (m ? m[1] : s.text).trim(), rest: m ? m[2] : '' };
      });
      const labels = raw.map((r) => r.label);
      const nexts = raw.map((r) => (r.rest ? parseNext(r.rest, labels) : []));
      const incoming = new Set(nexts.flat().map((x) => x.to));
      const connected = raw.map((r, i) => nexts[i].length > 0 || incoming.has(r.label));
      const loose = raw.filter((_, i) => !connected[i]);
      let title = page.name;
      const lanes: string[] = [];
      const notes: string[] = [];
      const laneIdxs = new Set(recorded.values());
      for (const r of loose) {
        if (laneIdxs.has(r.s.idx)) { lanes.push(r.label); continue; }
        const wc = r.label.split(/\s+/).length;
        if (!title && wc > 4 && !/[.!]\s/.test(r.label)) { title = r.label; continue; }
        if (wc <= 6 && !/[.!?]/.test(r.label)) lanes.push(r.label);
        else notes.push(r.label);
      }
      if (!raw.some((_, i) => connected[i])) continue;
      n++;
      const id = `CS-${n}`;
      const idOf = new Map<string, string>();
      raw.forEach((r, i) => { if (connected[i] && !idOf.has(r.label)) idOf.set(r.label, `c${idOf.size + 1}`); });
      const steps: FlowStep[] = [];
      const sentenceOf = new Map<string, string>();
      raw.forEach((r, i) => {
        if (!connected[i] || steps.some((x) => x.id === idOf.get(r.label))) return;
        const next = nexts[i].filter((x) => idOf.has(x.to)).map((x) => (x.label ? { to: idOf.get(x.to)!, label: x.label } : { to: idOf.get(x.to)! }));
        const kind: FlowStep['kind'] = /\?\s*$/.test(r.label) || next.filter((x) => x.label).length >= 2 ? 'decision'
          : !incoming.has(r.label) ? 'start' : !next.length ? 'end' : 'step';
        steps.push({ id: idOf.get(r.label)!, lane: UNKNOWN_LANE, laneType: 'process', label: r.label, kind, change: 'unchanged', next });
        sentenceOf.set(idOf.get(r.label)!, r.s.id);
      });
      // lanes: as drawn (kept at intake), else from the best matching future-state step when that lane is drawn here
      const laneKey = (l: string) => l.trim().toLowerCase();
      const drawn = new Map(lanes.map((l) => [laneKey(l), l] as const));
      const laneUnknown: string[] = [];
      const sentenceIdx = new Map(raw.map((r) => [r.s.id, r.s.idx] as const));
      for (const st of steps) {
        const own = sentenceIdx.get(sentenceOf.get(st.id) ?? '');
        const laneSentence = own !== undefined && recorded.has(own) ? byIdx.get(recorded.get(own)!) : undefined;
        const drawnLane = laneSentence ? laneSentence.text.replace(/ \(next: [\s\S]*\)$/, '').trim() : '';
        if (drawnLane) {
          if (!drawn.has(laneKey(drawnLane))) { lanes.push(drawnLane); drawn.set(laneKey(drawnLane), drawnLane); }
          const like = future.flatMap((fl) => (fl.data?.steps ?? []).filter((fs) => laneKey(fs.lane) === laneKey(drawnLane)))[0];
          st.lane = drawnLane; st.laneType = like?.laneType ?? (/system|service|server|database|platform|api|engine|scheduler/i.test(drawnLane) ? 'system' : 'people');
          continue;
        }
        const cands = future.flatMap((fl) => (fl.data?.steps ?? []).map((fs) => ({ fs, sim: stepMatch(st.label, fs.label) })))
          .filter((c) => c.sim >= STEP_MATCH && drawn.has(laneKey(c.fs.lane))).sort((a, b) => b.sim - a.sim);
        const lane = cands[0] ? drawn.get(laneKey(cands[0].fs.lane)) : undefined;
        if (lane) { st.lane = lane; st.laneType = cands[0]?.fs.laneType ?? 'people'; } else laneUnknown.push(st.id);
      }
      const flowTitle = (title ?? f.name.replace(/\.[^.]+$/, '')).replace(/\s*\((current state|as[- ]is)\)\s*$/i, '');
      const node = {
        id, projectId: g.project.id, kind: 'flow', title: flowTitle,
        data: { description: '', steps, state: 'current' },
        status: 'approved', origin: 'imported', confidence: 'high', assumption: false, citations: [], humanEdited: false,
        stage: 'design', createdAt: '', updatedAt: '', updatedBy: '', rev: 1,
      } as unknown as GraphNode<FlowData>;
      out.push({ flow: node, file: f.name, lanes, laneUnknown, notes, sentenceOf });
    }
  }
  return out;
}

export interface FlowChange { change: 'Removed' | 'Changed' | 'Kept' | 'Added'; current: string; future: string; flows: string[] }

/** Word overlap that also pairs word forms ("validate", "validation"): words sharing their first five letters count. */
function looseMatch(a: string, b: string): number {
  const wa = [...new Set(words(a))]; const wb = [...new Set(words(b))];
  if (!wa.length || !wb.length) return 0;
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  const same = (x: string, y: string) => x === y || (x.length >= 5 && y.length >= 5 && x.slice(0, 5) === y.slice(0, 5));
  return short.filter((x) => long.some((y) => same(x, y))).length / Math.max(short.length, 2);
}

/** Same performer: equal lane names, or one lane name inside the other ("Enrollment Operations" and its work queue). */
function sameLane(a: string, b: string): boolean {
  const x = a.trim().toLowerCase(); const y = b.trim().toLowerCase();
  return !!x && !!y && (x === y || coverage(x, y) >= 0.75 || coverage(y, x) >= 0.75);
}

/**
 * Compare current-state steps with the future-state flows so that the table agrees with the diagrams: every future
 * step marked CHANGED is one Changed row, every step marked NEW one Added row. A CHANGED step is paired with the
 * current step it replaces by lane first (same performer, both decisions) and wording second; an unmarked future step
 * is Kept when a current step says the same. A current step left unpaired is Removed. NEW steps are never paired.
 */
export function compareFlows(g: Graph, cur: CurrentFlow[]): FlowChange[] {
  const future = g.kind<FlowData>('flow').filter((f) => f.data?.state !== 'current');
  const citing = (sid: string) => future.filter((f) => (f.citations ?? []).some((c) => c.sentenceId === sid)).map((f) => f.id);
  const current = cur.flatMap((c) => c.flow.data.steps.map((st) => ({ c, st, sid: c.sentenceOf.get(st.id) ?? '' })));
  const fut = future.flatMap((f) => (f.data?.steps ?? []).map((fs) => ({ f, fs })));
  const pairOf = new Map<string, (typeof current)[number]>(); // future key to current step
  const usedCur = new Set<(typeof current)[number]>();
  const key = (x: { f: GraphNode<FlowData>; fs: FlowStep }) => `${x.f.id}/${x.fs.id}`;
  const score = (c: (typeof current)[number], x: (typeof fut)[number]) => {
    const words2 = Math.max(stepMatch(c.st.label, x.fs.label), 0.8 * looseMatch(c.st.label, x.fs.label));
    const lane = sameLane(c.st.lane, x.fs.lane) ? 0.25 : 0;
    const dc = c.st.kind === 'decision'; const df = x.fs.kind === 'decision';
    // a question pairs with a question: a decision never stands in for a plain step
    const both = dc && df ? 0.2 : dc !== df ? -0.2 : 0;
    const cited = citing(c.sid).includes(x.f.id) ? 0.05 : 0;
    return { total: words2 + lane + both + cited, words: words2 + Math.min(both, 0), lane: lane > 0 };
  };
  const pairUp = (pool: typeof fut, ok: (s: ReturnType<typeof score>) => boolean) => {
    const cands = pool.flatMap((x) => current.map((c) => ({ x, c, s: score(c, x) }))).filter((p) => ok(p.s)).sort((p, q) => q.s.total - p.s.total);
    for (const p of cands) {
      if (pairOf.has(key(p.x)) || usedCur.has(p.c)) continue;
      pairOf.set(key(p.x), p.c); usedCur.add(p.c);
    }
  };
  // a step that reads the same and is not marked is kept; then each CHANGED step finds the step it replaces
  pairUp(fut.filter((x) => x.fs.change === 'unchanged'), (s) => s.words >= 0.6);
  pairUp(fut.filter((x) => x.fs.change === 'changed'), (s) => (s.lane && s.words >= 0.15) || s.words >= 0.25 || s.total >= 0.45);
  // last: a CHANGED step still alone takes a current step left over in its lane or one its flow cites; a question
  // only replaces a question
  for (const x of fut.filter((y) => y.fs.change === 'changed' && !pairOf.has(key(y)))) {
    const pick = current.filter((c) => !usedCur.has(c) && (c.st.kind === 'decision') === (x.fs.kind === 'decision') && (sameLane(c.st.lane, x.fs.lane) || citing(c.sid).includes(x.f.id)))
      .map((c) => ({ c, s: score(c, x).total })).sort((a, b) => b.s - a.s)[0];
    if (pick) { pairOf.set(key(x), pick.c); usedCur.add(pick.c); }
  }
  pairUp(fut.filter((x) => x.fs.change === 'unchanged'), (s) => s.words >= STEP_MATCH);

  const rows: FlowChange[] = [];
  for (const c of current) {
    if (usedCur.has(c)) continue;
    const cites = citing(c.sid);
    rows.push({ change: 'Removed', current: c.st.label, future: cites.length ? `Not in the future state; its part of the work is redrawn in ${listText(cites)}` : 'Not in the future state', flows: cites });
  }
  for (const x of fut) {
    const c = pairOf.get(key(x));
    if (x.fs.change === 'changed') rows.push({ change: 'Changed', current: c ? c.st.label : 'No matching current step', future: x.fs.label, flows: [x.f.id] });
    else if (x.fs.change === 'new') rows.push({ change: 'Added', current: 'None', future: x.fs.label, flows: [x.f.id] });
    else if (c) rows.push({ change: 'Kept', current: c.st.label, future: x.fs.label, flows: [x.f.id] });
  }
  return rows;
}

/** Flows for the exporters: current-state flows read from the uploaded diagrams first, then the stored flows. */
export function exportFlows(g: Graph): GraphNode<FlowData>[] {
  let cur: GraphNode<FlowData>[] = [];
  try { cur = currentStateFlows(g).map((c) => c.flow); } catch { cur = []; }
  return [...cur, ...g.kind<FlowData>('flow')];
}

/** Text with "[to be confirmed]" markers written plainly, for document cells. */
export function plainOpen(s: string | undefined): string {
  return (s ?? '').replace(/\[(to be confirmed|tbc|tbd)\]/gi, '(to be confirmed)');
}

/** A layout name for running text: "X layout", without doubling a name that already ends in "layout". */
export function layoutPhrase(name: string): string {
  return /layout$/i.test(name.trim()) ? name.trim() : `${name.trim()} layout`;
}

// ---------------------------------------------------------------- format and valid values of a data element

export interface ElementFill { format: string; values: string; /** A value is open: the row is shown amber. */ open: boolean }

const DATA_ROLE = 'the Data Analyst';
const FORMAT_PATTERN = new RegExp([
  'CCYY-?MM-?DD', 'YYYY-?MM-?DD', 'MM/DD/(?:CC)?YYYY', 'DD/MM/(?:CC)?YYYY', 'CCYYMMDD', 'HH:?MM(?::?SS)?',
  'ISO[- ]?8601[^.;,]*', 'ISO date(?:-time)?[^.;,]*', 'UUID', 'E\\.164', '\\d+ decimal places?', '\\d+ digits?', 'digits only',
  '(?:left|right|zero)[- ]padded[^.;,]*', '(?:CCYY|YYYY)[A-Za-z0-9-]*', '(?:upper|lower) ?case', 'comma[- ]separated', 'pipe[- ]separated', 'signed', 'implied decimal[^.;,]*',
].map((x) => `\\b${x}`).join('|'), 'i');

/** The camel-case or snake-case name as words ("nvcaSpecialtyCode" gives "nvca specialty code"). */
function nameWords(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Codes a text lists for a field: "GEN to DS01, PED to DS02" gives DS01 and DS02; "one of ADD, CHG or TRM" gives the three. */
export function codesIn(text: string | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  const add = (c: string) => { if (!out.includes(c)) out.push(c); };
  const pairs = [...text.matchAll(/\b([A-Z][A-Z0-9]{0,5})\s+(?:to|->|=>|becomes)\s+([A-Z0-9][A-Z0-9-]{0,7})\b/g)];
  if (pairs.length >= 2) { for (const m of pairs) add(m[2]); return out; }
  const eq = [...text.matchAll(/\b([A-Z0-9]{1,4})\s*=\s*([A-Za-z][A-Za-z -]{1,30}?)(?=[,;.)]|\s+or\s|$)/g)];
  if (eq.length >= 2) { for (const m of eq) add(`${m[1]} = ${m[2].trim()}`); return out; }
  const list = /\b(?:one of|values?|codes?|either)\b[:\s]+((?:[A-Z0-9]{1,6}(?:\s*,\s*|\s+or\s+|\s+and\s+|\s*\/\s*))+[A-Z0-9]{1,6})\b/.exec(text);
  if (list) for (const c of list[1].split(/\s*,\s*|\s+or\s+|\s+and\s+|\s*\/\s*/)) if (c) add(c);
  return out.length >= 2 ? out : [];
}

/** The sentence of a text that says some of its codes are still open ("ORT and DEN codes are [to be confirmed]"). */
function openCodeNote(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const sent = text.split(/(?<=\.)\s+/).find((x) => /\[(to be confirmed|tbc|tbd)\]|to be confirmed/i.test(x) && /\b[A-Z]{2,6}\b/.test(x));
  return sent ? plainOpen(sent).replace(/\.$/, '') : undefined;
}

/** The rows of a layout sheet ("See Specialty Codes") as code values: the column that best names the element, with a description. */
function sheetCodes(g: Graph, versionId: string, sheet: string, words: string): { values: string[]; missing: string[]; column: string } | undefined {
  const rows = versionSentences(g, versionId).filter((x) => x.kind === 'table-row' && (x.sectionPath[0] ?? '').toLowerCase() === sheet.toLowerCase()).map(rowCells);
  if (!rows.length) return undefined;
  const headers = [...new Set(rows.flatMap((r) => [...r.keys()]))];
  const want = new Set(words.split(' '));
  const score = (h: string) => nameWords(h).split(' ').filter((w) => want.has(w)).length;
  const descH = headers.find((h) => /desc|meaning|name|label/i.test(h));
  const codeHs = headers.filter((h) => h !== descH);
  const column = codeHs.slice().sort((a, b) => score(b) - score(a))[0];
  if (!column) return undefined;
  const keyH = codeHs.find((h) => h !== column);
  const values: string[] = []; const missing: string[] = [];
  for (const r of rows) {
    const v = r.get(column)?.trim();
    const desc = descH ? r.get(descH)?.trim() : undefined;
    if (v) values.push(desc ? `${v} = ${desc}` : v);
    else missing.push(keyH ? r.get(keyH) ?? '' : desc ?? '');
  }
  return values.length ? { values, missing: missing.filter(Boolean), column } : undefined;
}

/**
 * Format and valid values of every data element, never blank. Stated values come first: the element itself and its
 * layout row (a "See <sheet>" reference reads that sheet's codes), then its mappings, then an element or mapping of
 * the same name in another record, then requirements that name the element. A layout "Values" cell that is really a
 * format ("UUID", "5 decimal places") is shown as the format. A text or number field with no stated pattern is
 * described by its type and length; a date or a coded field with nothing stated is left for the Data Analyst to
 * confirm, and its row is marked open.
 */
export function elementFills(g: Graph): (d: GraphNode<DataElementData>) => ElementFill {
  const byEl = mappingsByElement(g);
  const maps = g.kind<MappingData>('mapping');
  const reqs = g.kind<RequirementData>('requirement');
  const des = g.kind<DataElementData>('data-element');
  const fieldOf = (m: GraphNode<MappingData>) => (m.data?.targetField ?? '').split('.').pop() ?? '';
  const isFormat = (v: string) => FORMAT_PATTERN.test(v) && !codesIn(v).length && !/;/.test(v);
  const amberOpen = (v: string) => /to be confirmed|\[(tbc|tbd)\]/i.test(v);

  /** Values stated for one element by itself, its layout row and its own mappings. */
  const statedValues = (d: GraphNode<DataElementData>): { values: string; formatHint?: string; open: boolean } => {
    const x = d.data ?? ({} as DataElementData);
    const rowS = layoutRowOf(g, d);
    const row = rowCells(rowS);
    let v = (x.allowedValues ?? []).map((a) => String(a).trim()).filter(Boolean).join('; ') || cellBy(row, /valid|allowed|values|codes|domain/i) || '';
    if (v && isFormat(v)) return { values: '', formatHint: v, open: false };
    const see = /^see\s+(?:sheet\s+|tab\s+)?["']?(.+?)["']?\.?$/i.exec(v);
    if (see && rowS) {
      const codes = sheetCodes(g, rowS.docVersionId, see[1], nameWords(x.name ?? d.title));
      if (codes) {
        const gap = codes.missing.length ? `; ${listText(codes.missing)} ${codes.missing.length === 1 ? 'has' : 'have'} no ${codes.column} yet (to be confirmed by ${DATA_ROLE})` : '';
        return { values: codes.values.join('; ') + gap, open: !!gap };
      }
    }
    if (v) return { values: v, open: amberOpen(v) };
    for (const m of byEl.get(d.id) ?? []) {
      for (const t of [m.data?.transformation, m.data?.rule]) {
        const codes = codesIn(t);
        if (!codes.length) continue;
        const note = openCodeNote(t);
        return { values: codes.join('; ') + (note ? `; ${note.charAt(0).toLowerCase()}${note.slice(1)}` : ''), open: !!note };
      }
    }
    return { values: '', open: false };
  };

  return (d) => {
    const x = d.data ?? ({} as DataElementData);
    const name = x.name ?? d.title;
    const words = nameWords(name);
    const multi = words.split(' ').length >= 2;
    const row = rowCells(layoutRowOf(g, d));
    const own = byEl.get(d.id) ?? [];
    const same = multi ? maps.filter((m) => !own.includes(m) && nameWords(fieldOf(m)) === words) : [];
    const twins = multi ? des.filter((o) => o !== d && nameWords(o.data?.name ?? o.title) === words) : [];
    const reqTexts = multi
      ? reqs.map((r) => (r.data as RequirementData | undefined)?.statement ?? r.title).filter((t) => mentions(t, name) || mentions(t, words))
      : [];
    const mapTexts = [...own, ...same].flatMap((m) => [m.data?.transformation, m.data?.rule, m.data?.defaultValue]).filter(Boolean) as string[];
    const type = (x.dataType ?? '').toLowerCase();
    const len = x.length ? Number(x.length) : 0;
    let open = false;

    // valid values (first: a layout "Values" cell may turn out to be the format)
    const st = statedValues(d);
    let values = st.values; open ||= st.open;
    if (!values) {
      for (const t of twins) {
        const tv = statedValues(t);
        if (tv.values) { values = `${tv.values} (as ${t.data?.name ?? t.title}, ${t.id})`; open ||= tv.open; break; }
      }
    }
    if (!values) {
      for (const t of [...same.flatMap((m) => [m.data?.transformation, m.data?.rule]), ...reqTexts]) {
        const codes = codesIn(t);
        if (!codes.length) continue;
        const note = openCodeNote(t);
        values = codes.join('; ') + (note ? `; ${note.charAt(0).toLowerCase()}${note.slice(1)}` : '');
        open ||= !!note;
        break;
      }
    }

    // format
    const texts = [x.rule, x.description, cellBy(row, /^(notes?|comments?|remarks?|description)$/i), ...mapTexts, ...reqTexts].filter(Boolean) as string[];
    let format = x.format?.trim() || cellBy(row, /^(format|pattern|mask)$/i) || st.formatHint || '';
    if (format && isFormat(format) && values === format) values = '';
    if (!format) for (const t of texts) { const m = FORMAT_PATTERN.exec(t); if (m) { format = m[0].trim(); break; } }
    if (!format) {
      if (/date|time/.test(type)) {
        const ver = layoutRowOf(g, d)?.docVersionId;
        const sib = [...new Set(des.filter((o) => o !== d && (o.data?.dataType ?? '').toLowerCase() === type && o.data?.format?.trim()
          && (ver ? layoutRowOf(g, o)?.docVersionId === ver : recordOf(g, o) === recordOf(g, d))).map((o) => o.data!.format!.trim()))];
        format = sib.length === 1
          ? `${sib[0]}, as the other ${type === 'date' ? 'dates' : 'date-times'} in this layout (to be confirmed by ${DATA_ROLE})`
          : `Not stated; to be confirmed by ${DATA_ROLE}`;
        open = true;
      } else if (/alpha|text|char|string/.test(type)) format = len ? `Text, up to ${len} ${len === 1 ? 'character' : 'characters'}` : 'Text';
      else if (/num|int|dec/.test(type)) format = len ? `Number, up to ${len} ${len === 1 ? 'digit' : 'digits'}` : 'Number';
      else { format = `Not stated; to be confirmed by ${DATA_ROLE}`; open = true; }
    }

    if (!values) {
      const coded = /\b(code|type|status|indicator|flag|state|reason|category|class|kind)$/i.test(words) || (/alpha/.test(type) && len > 0 && len <= 3);
      if (coded && !/date|time|dec/.test(type) && !(/num/.test(type) && !/alpha/.test(type) && /code$/.test(words) && len >= 5)) {
        values = `Not stated; to be confirmed by ${DATA_ROLE}`; open = true;
      } else values = 'No fixed list';
    }
    return { format: plainOpen(format), values: plainOpen(values), open };
  };
}
