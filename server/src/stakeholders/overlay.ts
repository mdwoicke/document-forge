// What people recorded on Plan > Stakeholders, laid over the register read from the documents every time it is read.
// Pure: no database, no clock, and the register passed in is not changed. Records are never resolved here: a typed name
// and a different name in a document are both shown, with the conflict said, until a person chooses.
import { createHash } from 'node:crypto';
import type { Stakeholder, StakeholderRegister, StakeholderTie } from '../../../shared/types.ts';
import type { StakeholderEditState, StakeholderHidden, StakeholderSuggestion } from '../../../shared/stakeholder-edit.ts';
import { keyOf } from './extract.ts';
import { sameKind } from './roles.ts';

export type EditKind = 'person' | 'link' | 'asked' | 'correct' | 'hide';
/** What is sealed in one record. */
export interface EditPayload {
  role?: string;
  /** A typed name, a corrected name, or the name of the linked person when the link was made. */
  name?: string;
  organisation?: string; toRole?: string;
  /** The name as the documents read it, for a correction or a person left out. */
  documentName?: string;
  newRole?: string;
  /** Marks (markOf) of the people the documents name whom a person said hold the role as well. Never their names. */
  both?: string[];
  /** The role title itself was typed by a person (a corrected role), so it must not be used in a placeholder. */
  roleTyped?: boolean;
}
export interface EditRecord extends EditPayload { id: string; kind: EditKind; createdAt: string; updatedAt: string }

/** The merge key of the register. A name or title in another script has no Latin letters to make one from, so it is its own key. */
export function matchKey(s: string): string {
  const whole = s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  return /[^\P{L}\p{Script=Latin}]/u.test(s) ? whole : keyOf(s) || whole;
}
/** A document's person in a "both hold this role" choice, without keeping a copy of the name. */
export const markOf = (recordId: string, name: string): string => createHash('sha256').update(`${recordId}:${matchKey(name)}`).digest('hex').slice(0, 24);
/** The name the documents read for a row, whatever a person corrected it to: a choice made about a person survives a corrected spelling. */
export const readName = (s: Stakeholder): string => s.edit?.correction?.nameWas ?? s.name ?? '';

export const titlesOf = (s: Stakeholder): string[] => (s.roles?.length ? s.roles : s.role ? [s.role] : []);
export const holds = (s: Stakeholder, roleKey: string): boolean => titlesOf(s).some((t) => matchKey(t) === roleKey);
export const isNamed = (s: Stakeholder): boolean => s.nameStatus === 'named' && !!s.name;

/** The row's person has this name, as shown or as the document reads it. */
const isCalled = (s: Stakeholder, name: string): boolean => [s.name ?? '', readName(s)].some((n) => matchKey(n) === matchKey(name));
/** The name is on this row through a link, held or not: a link never points at it. */
export const isFromLink = (s: Stakeholder): boolean => s.nameSource === 'linked' || !!s.edit?.linkBroken;

/** The same name, or one written with an initial ("D. Whitfield" and "Dana Whitfield"). Two full first names are two people. */
export function samePerson(a: string, b: string): boolean {
  const x = matchKey(a); const y = matchKey(b);
  if (x === y) return true;
  const p = x.split(' '); const q = y.split(' ');
  return p.length > 1 && q.length > 1 && p[p.length - 1] === q[q.length - 1] && p[0][0] === q[0][0] && (p[0].length === 1 || q[0].length === 1);
}

/**
 * The document row a correction or a left-out entry is about: the same name, else the one person whose name is the same
 * with an initial. A later document can give "D. Whitfield" the full name.
 */
export function readRowOf(rows: Stakeholder[], documentName: string): Stakeholder | undefined {
  const people = rows.filter(isNamed);
  const exact = people.find((r) => matchKey(r.name!) === matchKey(documentName));
  if (exact) return exact;
  const near = people.filter((r) => samePerson(r.name!, documentName));
  return near.length === 1 ? near[0] : undefined;
}

/** The first of each key, in order. */
const uniqueBy = <T>(xs: T[], key: (x: T) => string): T[] => { const seen = new Set<string>(); return xs.filter((x) => { const k = key(x); return !seen.has(k) && !!seen.add(k); }); };
const tieKey = (t: StakeholderTie) => `${t.kind}|${t.id ?? ''}|${t.text}`;
/** Routed to the role by the project, rather than written beside the person's name in a document. */
const isRouted = (t: StakeholderTie) => t.kind === 'question' || t.kind === 'risk' || (t.kind === 'requirement' && !t.text.startsWith('Owner: '));
const orgsAgree = (a: Stakeholder, b: Stakeholder) => !a.organisation || !b.organisation || matchKey(a.organisation) === matchKey(b.organisation);

/** Everything known about `from` is also about `into`. */
function join(into: Stakeholder, from: Stakeholder): void {
  into.mentions = uniqueBy([...into.mentions, ...from.mentions], (m) => `${m.docId}:${keyOf(m.sentence.text)}`)
    .sort((a, b) => a.docName.localeCompare(b.docName) || a.idx - b.idx);
  into.places = into.mentions.length;
  into.documents = [...new Set(into.mentions.map((m) => m.docName))];
  into.ties = uniqueBy([...into.ties, ...from.ties], tieKey);
  into.roles = uniqueBy([...titlesOf(into), ...titlesOf(from)], matchKey);
  if (into.namedIn || from.namedIn) into.namedIn = [...new Set([...(into.namedIn ?? []), ...(from.namedIn ?? [])])];
  into.role ??= from.role;
  into.organisation ??= from.organisation;
}

/** The rows of the documents with people left out and corrections made, before any typed name. */
export function documentRows(register: StakeholderRegister, edits: EditRecord[]): { rows: Stakeholder[]; hidden: StakeholderHidden[] } {
  let rows: Stakeholder[] = register.stakeholders.map((s) => ({ ...s, mentions: [...s.mentions], ties: [...s.ties], documents: [...s.documents], roles: [...titlesOf(s)] }));
  const hidden: StakeholderHidden[] = [];
  // Found before anything moves. A record about this very name goes before one about its short form; one that is about
  // nobody, or about somebody another record already covers, is listed so that a person can remove it.
  const about = new Map<EditRecord, Stakeholder>();
  for (const kind of ['hide', 'correct'] as const) {
    const taken = new Set<Stakeholder>();
    const mine = edits.filter((e) => e.kind === kind && e.documentName).map((e) => ({ e, row: readRowOf(rows, e.documentName!) }));
    const exact = (x: (typeof mine)[number]) => !!x.row && matchKey(x.row.name!) === matchKey(x.e.documentName!);
    for (const { e, row } of [...mine.filter(exact), ...mine.filter((x) => !exact(x))]) {
      if (row && !taken.has(row)) { taken.add(row); about.set(e, row); } else hidden.push({ recordId: e.id, kind: 'unmatched', label: e.documentName!, at: e.updatedAt });
    }
  }
  const drop = (r: Stakeholder) => { rows = rows.filter((x) => x !== r); };

  for (const e of edits) {
    const row = e.kind === 'hide' ? about.get(e) : undefined;
    if (!row) continue;
    drop(row);
    hidden.push({ recordId: e.id, kind: 'person', label: row.name!, at: e.updatedAt });
    // What the project routes to the role is still waiting for somebody: it stays with the role.
    const routed = row.ties.filter(isRouted);
    if (!routed.length || !row.role) continue;
    const keys = titlesOf(row).map(matchKey);
    const other = rows.find((r) => keys.some((k) => holds(r, k)));
    if (other) other.ties = uniqueBy([...other.ties, ...routed], tieKey);
    else rows.push({ key: '', nameStatus: 'none', role: row.role, organisation: row.organisation, mentions: [], places: 0, documents: [], ties: routed, roles: titlesOf(row) });
  }

  const corrected: { row: Stakeholder; e: EditRecord }[] = [];
  for (const e of edits) {
    const row = e.kind === 'correct' ? about.get(e) : undefined;
    if (!row || !rows.includes(row)) continue;
    const was: NonNullable<StakeholderEditState['correction']> = { recordId: e.id, at: e.updatedAt };
    if (e.name && e.name !== row.name) { was.nameWas = row.name; row.name = e.name; }
    if (e.newRole && e.newRole !== row.role) {
      if (row.role) was.roleWas = row.role;
      row.role = e.newRole;
      row.roles = uniqueBy([e.newRole, ...titlesOf(row)], matchKey);
    }
    if (e.organisation && e.organisation !== row.organisation) { if (row.organisation) was.organisationWas = row.organisation; row.organisation = e.organisation; }
    row.edit = { correction: was };
    corrected.push({ row, e });
  }
  for (const { row, e } of corrected) {
    if (!rows.includes(row)) continue;
    // the corrected name is somebody already in the register: one person, one row
    for (const other of rows.filter((r) => r !== row && isNamed(r) && matchKey(r.name!) === matchKey(row.name!))) {
      const role = e.newRole ? row.role : other.role ?? row.role; const organisation = e.organisation ? row.organisation : other.organisation ?? row.organisation;
      join(row, other);
      Object.assign(row, { role, organisation, roles: role ? uniqueBy([role, ...titlesOf(row)], matchKey) : row.roles });
      drop(other);
    }
    // the corrected role is one the register had nobody for: this person holds it, as if the document had said so
    if (e.newRole) for (const gap of rows.filter((r) => r.nameStatus === 'none' && holds(r, matchKey(e.newRole!)) && orgsAgree(r, row))) { join(row, gap); drop(gap); }
  }
  return { rows, hidden };
}

/** The unnamed row a role stands on: the one shown under that title first, else one it is merged into. */
export function unnamedRowOf(rows: Stakeholder[], roleKey: string): Stakeholder | undefined {
  const open = rows.filter((r) => !isNamed(r) && holds(r, roleKey));
  return open.find((r) => r.role && matchKey(r.role) === roleKey) ?? open[0];
}

export function applyEdits(register: StakeholderRegister, edits: EditRecord[]): StakeholderRegister {
  const { rows: docs, hidden } = documentRows(register, edits);
  const named = docs.filter(isNamed);

  // every record about a role, together with the others about the same row (two titles can stand on one row)
  interface Group { target?: Stakeholder; roleKey: string; people: EditRecord[]; links: EditRecord[]; asked?: EditRecord; hide?: EditRecord; made: Stakeholder[] }
  const groups = new Map<Stakeholder | string, Group>();
  for (const e of edits) {
    if (!e.role || e.kind === 'correct') continue;
    const roleKey = matchKey(e.role);
    const target = unnamedRowOf(docs, roleKey);
    const at = target ?? roleKey;
    const g = groups.get(at) ?? groups.set(at, { target, roleKey, people: [], links: [], made: [] }).get(at)!;
    if (e.kind === 'person') g.people.push(e);
    else if (e.kind === 'link') g.links.push(e);
    else if (e.kind === 'asked') g.asked ??= e;
    else g.hide ??= e;
  }

  const gone = new Set<Stakeholder>();
  const extra: Stakeholder[] = [];
  /** One name for the group's role, where the documents leave it. The name is always the record's own. */
  const put = (g: Group, e: EditRecord, name: string, organisation: string | undefined, more: StakeholderEditState = {}): void => {
    if (g.made.some((r) => matchKey(r.name!) === matchKey(name))) return;
    const base = { nameStatus: 'named' as const, name, nameSource: more.linkedToRole ? 'linked' as const : 'typed' as const };
    const edit: StakeholderEditState = { recordId: e.id, setAt: e.updatedAt, ...more };
    if (g.target) {
      gone.add(g.target);
      g.made.push({ ...g.target, ...base, organisation: organisation ?? g.target.organisation, edit });
      return;
    }
    const holders = named.filter((r) => holds(r, matchKey(e.role!)));
    // only the same name agrees: a short form ("D. Whitfield") is for a person to judge
    const same = holders.find((h) => isCalled(h, name));
    if (same) { same.edit = { ...same.edit, agrees: same.edit?.agrees ?? { recordId: e.id, at: e.updatedAt } }; return; }
    if (!holders.length) edit.orphan = true;
    else if (holders.every((h) => e.both?.includes(markOf(e.id, readName(h))))) edit.bothHold = true;
    else edit.conflict = { documentNames: holders.map((h) => h.name!), documents: [...new Set(holders.flatMap((h) => h.namedIn ?? h.documents))] };
    g.made.push({ key: '', ...base, role: e.role, organisation, mentions: [], places: 0, documents: [], ties: [], roles: [e.role!], edit });
  };
  for (const g of groups.values()) for (const e of g.people) if (e.name) put(g, e, e.name, e.organisation);
  // Links second, so that a link can point at a name typed for another role, and never at another link.
  const typed = [...groups.values()].map((g) => ({ g, rows: [...g.made] }));
  for (const g of groups.values()) {
    for (const e of g.links) {
      if (!e.name || !e.toRole) continue;
      const to = matchKey(e.toRole);
      const person = [...named, ...typed.filter((t) => t.g !== g).flatMap((t) => t.rows)].find((r) => holds(r, to) && isCalled(r, e.name!));
      // somebody else in the linked role changes nothing here: the name stays the one a person chose
      if (person) put(g, e, person.name!, e.organisation ?? person.organisation, { linkedToRole: e.toRole });
      else put(g, e, e.name, e.organisation, { linkBroken: { recordId: e.id, toRole: e.toRole, at: e.updatedAt } });
    }
    extra.push(...g.made);
    if (!g.target || gone.has(g.target)) continue;
    if (g.hide) { gone.add(g.target); hidden.push({ recordId: g.hide.id, kind: 'role', label: g.target.role ?? g.hide.role!, at: g.hide.updatedAt }); continue; }
    if (g.asked) g.target.edit = { ...g.target.edit, asked: { recordId: g.asked.id, at: g.asked.updatedAt } };
  }

  const rows = [...docs.filter((r) => !gone.has(r)), ...extra];
  const open = rows.filter((r) => !isNamed(r) && r.role);
  for (const r of open) {
    const suggestions = suggest(r, rows);
    if (suggestions.length) r.edit = { ...r.edit, suggestions };
  }
  return {
    ...register,
    stakeholders: numbered(rows.sort(asRead)),
    gaps: {
      unnamed: open.length, asked: open.filter((r) => r.edit?.asked).length,
      waiting: new Set(open.flatMap((r) => r.ties.map(tieKey))).size, conflicts: rows.filter((r) => r.edit?.conflict).length,
    },
    hidden,
  };
}

/** Up to two people whose role reads as the same kind of role. Only a role one person holds is offered: a link to it means that person. */
function suggest(row: Stakeholder, rows: Stakeholder[]): StakeholderSuggestion[] {
  if (!row.role) return [];
  const people = rows.filter((r) => isNamed(r) && !isFromLink(r));
  const found: { s: StakeholderSuggestion; score: number; doc: boolean; places: number }[] = [];
  for (const p of people) {
    for (const role of titlesOf(p)) {
      const k = matchKey(role);
      if (holds(row, k) || people.filter((x) => holds(x, k)).length !== 1) continue;
      const kind = sameKind(row.role, role);
      if (kind) found.push({ s: { role, name: p.name!, why: kind.why }, score: kind.score, doc: !p.nameSource, places: p.places });
    }
  }
  found.sort((a, b) => Number(b.doc) - Number(a.doc) || b.score - a.score || b.places - a.places);
  return uniqueBy(found, (f) => matchKey(f.s.name)).slice(0, 2).map((f) => f.s);
}

const RANK = { named: 0, withheld: 1, none: 2 };
const label = (s: Stakeholder) => s.name ?? s.role ?? '';
/** The order of extract.ts. The documents built from the register take the first match, so it must not change under them. */
const asRead = (a: Stakeholder, b: Stakeholder) => RANK[a.nameStatus] - RANK[b.nameStatus] || b.places - a.places || label(a).localeCompare(label(b));
const numbered = (rows: Stakeholder[]) => { rows.forEach((s, i) => { s.key = `SH-${i + 1}`; }); return rows; };

/** For the screen and its download: among the rows with no name, the one with the most waiting first. */
export function forScreen(register: StakeholderRegister): StakeholderRegister {
  const waiting = (s: Stakeholder) => (isNamed(s) ? 0 : s.ties.length);
  return { ...register, stakeholders: numbered(register.stakeholders.map((s) => ({ ...s })).sort((a, b) => RANK[a.nameStatus] - RANK[b.nameStatus] || waiting(b) - waiting(a) || asRead(a, b))) };
}
