// Pure helpers behind Plan > Stakeholders: which rows still need a name, what a person changed but has not saved, the
// list of changes sent to the server, the words under a name, and the request text (roles and counts only, never a name).
// The contract with the server is shared/stakeholder-edit.ts.
import { queueDate } from '../../../../../shared/questionqueue.ts';
import { refuseTyped, removedFromUploads, type StakeholderChange, type StakeholderGaps } from '../../../../../shared/stakeholder-edit.ts';
import type { Stakeholder, StakeholderRegister, StakeholderTie } from '../../../../../shared/types.ts';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The reading the server matches names and roles by (matchKey in stakeholders/overlay.ts): case, punctuation and a leading "the" do not count. */
export function keyOf(s: string): string {
  const whole = s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (/[^\P{L}\p{Script=Latin}]/u.test(s)) return whole;
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(?:the|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim() || whole;
}

// ---------- rows ----------

export type RowKind = 'unnamed' | 'recorded' | 'document';
/** Who put the name on a row: nobody yet, a person here, or a document. */
export function rowKind(r: Stakeholder): RowKind {
  if (r.nameStatus !== 'named') return 'unnamed';
  return (r.nameSource ?? 'documents') === 'documents' ? 'document' : 'recorded';
}
/** The name a document person is known by on the server: the one read from the document, not the correction of it. */
export const documentName = (r: Stakeholder): string => r.edit?.correction?.nameWas ?? r.name ?? '';

/**
 * A key per row that stays the same when a name is typed, changed or cleared, so the button that opened a dialog is still
 * on the page when it closes. The `SH-n` keys are numbered again in every response. Held in memory only.
 */
export function rowKeys(rows: Stakeholder[]): Map<Stakeholder, string> {
  const seen = new Map<string, number>(); const out = new Map<Stakeholder, string>();
  for (const r of rows) {
    const base = rowKind(r) === 'document' ? `doc:${keyOf(documentName(r))}` : r.role ? `role:${keyOf(r.role)}` : `row:${r.key}`;
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
    out.set(r, n === 1 ? base : `${base}#${n}`);
  }
  return out;
}

const TIE_WORD: Record<StakeholderTie['kind'], [string, string]> = {
  approval: ['approval', 'approvals'], question: ['question', 'questions'], action: ['action', 'actions'], risk: ['risk', 'risks'], requirement: ['owned item', 'owned items'],
};
/** "6 questions, 1 risk"; empty when nothing is tied. */
export function tiesText(ties: StakeholderTie[]): string {
  return (Object.keys(TIE_WORD) as StakeholderTie['kind'][]).flatMap((k) => {
    const n = ties.filter((t) => t.kind === k).length;
    return n ? [plural(n, ...TIE_WORD[k])] : [];
  }).join(', ');
}

/** Roles with no name, the most waiting first. A row with neither a name nor a role cannot be filled in, see noRoleText. */
export const gapRows = (reg: StakeholderRegister): Stakeholder[] => reg.stakeholders.filter((s) => rowKind(s) === 'unnamed' && s.role)
  .map((s, i) => ({ s, i })).sort((a, b) => b.s.ties.length - a.s.ties.length || a.i - b.i).map((x) => x.s);

/** The server's totals, or the same count made here for a register that carries none. */
export function gapsOf(reg: StakeholderRegister): StakeholderGaps {
  if (reg.gaps) return reg.gaps;
  const rows = gapRows(reg);
  return {
    unnamed: rows.length, asked: rows.filter((r) => r.edit?.asked).length,
    waiting: new Set(rows.flatMap((r) => r.ties.map((t) => `${t.kind}:${t.id ?? t.text}`))).size,
    conflicts: reg.stakeholders.filter((r) => r.edit?.conflict).length,
  };
}
export function gapSentence(g: StakeholderGaps): string {
  const parts = [`${plural(g.unnamed, 'role has', 'roles have')} no named person.`];
  if (g.waiting) parts.push(`${plural(g.waiting, 'question, risk or other item is', 'questions, risks and other items are')} routed to ${g.unnamed === 1 ? 'it' : 'them'}.`);
  if (g.waiting && g.unnamed > 1) parts.push('The role with the most waiting is first.');
  if (g.asked) parts.push(g.asked === g.unnamed ? (g.asked === 1 ? 'It is marked as asked.' : 'All of them are marked as asked.') : `${g.asked} of them ${g.asked === 1 ? 'is' : 'are'} marked as asked.`);
  return parts.join(' ');
}
/** People a document names whose name is withheld and whose role is not stated: nothing can be recorded against them. */
export function noRoleText(reg: StakeholderRegister): string | undefined {
  const n = reg.stakeholders.filter((s) => rowKind(s) === 'unnamed' && !s.role).length;
  if (!n) return undefined;
  const more = gapRows(reg).length ? ' more' : '';
  return `${n}${more} ${n === 1 ? 'person is' : 'people are'} named in a document with the name withheld and no role stated; read names again from the file to fill ${n === 1 ? 'it' : 'them'}.`;
}
export function conflictSentence(n: number, canEdit: boolean): string {
  return `${plural(n, 'role has', 'roles have')} a name typed here and a different name in a document. Nothing was changed. ${canEdit ? (n === 1 ? 'Open the row to choose.' : 'Open each row to choose.') : 'An author or an admin can choose.'}`;
}

/** Name placeholders the scrubber left in a mention's sentence, such as [NAME-8]. */
const MASK = /\[NAME-\d+\]/g;
export const masksIn = (text: string): string[] => [...new Set(text.match(MASK) ?? [])];

/** One sentence: people the documents name, names recorded here, roles still without one, and masked places. */
export function summarySentence(reg: StakeholderRegister, docs: number): string {
  const fromDocs = reg.stakeholders.filter((s) => rowKind(s) === 'document').length;
  const typed = reg.stakeholders.filter((s) => s.nameStatus === 'named' && s.nameSource === 'typed').length;
  const linked = reg.stakeholders.filter((s) => s.nameStatus === 'named' && s.nameSource === 'linked').length;
  const withheld = reg.stakeholders.filter((s) => s.nameStatus === 'withheld').length;
  const none = reg.stakeholders.filter((s) => s.nameStatus === 'none').length;
  const masked = new Set(reg.stakeholders.flatMap((s) => s.mentions.filter((m) => masksIn(m.sentence.text).length).map((m) => `${m.docId}:${m.sentenceId}`))).size;
  const here = [typed && `${typed} typed`, linked && `${linked} the same person as another role`].filter(Boolean).join(', ');
  const parts = [
    `${plural(fromDocs + withheld, 'person is', 'people are')} named in ${docs === 1 ? 'the 1 document that names' : `the ${docs} documents that name`} someone${withheld ? ` (${withheld} of them only as a masked placeholder this computer cannot read)` : ''}`,
    ...(here ? [`${plural(typed + linked, 'more name was', 'more names were')} added here (${here})`] : []),
    `${plural(none, 'role has', 'roles have')} no named person`,
    masked ? `the source text shows a placeholder such as [NAME-1] instead of a name in ${plural(masked, 'place')}` : 'no name is replaced by a placeholder in the source text',
  ];
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}.`;
}

// ---------- the words under a name ----------

export interface RowTag { id: string; text: string; tone?: 'amber' }
/** What people recorded about a row, in words. The conflict has its own line, see conflictText. */
export function tagsOf(r: Stakeholder): RowTag[] {
  const e = r.edit ?? {}; const out: RowTag[] = [];
  const kind = rowKind(r);
  if (e.linkBroken) out.push({ id: 'link-broken', text: brokenLinkText(e.linkBroken.toRole), tone: 'amber' });
  else if (kind === 'recorded') out.push(r.nameSource === 'linked' ? { id: 'linked', text: `Same person as ${e.linkedToRole ?? 'another role'}` } : { id: 'typed', text: 'Typed here' });
  if (e.correction) out.push({ id: 'corrected', text: `Corrected here. ${correctionText(r)}` });
  if (e.asked) out.push({ id: 'asked', text: `Asked on ${queueDate(e.asked.at)}, no name yet` });
  if (e.bothHold) out.push({ id: 'both', text: 'Holds this role together with the person a document names' });
  if (e.orphan) out.push({ id: 'orphan', text: 'Nothing in the project names this role now' });
  if (e.agrees) out.push({ id: 'agrees', text: 'Also typed here' });
  return out;
}
export const brokenLinkText = (toRole: string): string => `Was linked to ${toRole}. That role is not held by this person in the register now. The name is kept as typed here.`;
/** What the document reads, for the fields a person corrected. */
export function correctionText(r: Stakeholder): string {
  const c = r.edit?.correction;
  const was = [c?.nameWas, c?.roleWas, c?.organisationWas].filter(Boolean).join(', ');
  return was ? `The document reads: ${was}` : 'The document does not state it';
}
const listText = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
export function conflictText(r: Stakeholder): string | undefined {
  const c = r.edit?.conflict;
  return c && `${c.documents.length > 1 ? 'Documents name' : 'A document names'} ${listText(c.documentNames)} for this role.`;
}

// ---------- what a person typed but has not saved ----------

/** `link` is a confirmed "same person"; what was typed stays beside it, so that Undo gives it back. */
export interface Draft { name: string; organisation: string; asked: boolean; link?: { role: string; name: string } }
export const EMPTY_DRAFT: Draft = { name: '', organisation: '', asked: false };
export type Field = 'name' | 'role' | 'organisation';
export interface FieldError { field: Field; message: string }

/** The change one unnamed row asks for, or undefined when nothing was filled in. */
export function draftChange(role: string | undefined, d: Draft | undefined): StakeholderChange | undefined {
  if (!role || !d) return undefined;
  if (d.link) return { op: 'link', role, toRole: d.link.role };
  const name = d.name.trim(); const organisation = d.organisation.trim();
  if (name || organisation) return { op: 'name', role, name, ...(organisation ? { organisation } : {}) };
  return d.asked ? { op: 'asked', role } : undefined;
}
/** Why a change cannot be sent, found before the server is asked. The message never repeats the value. */
export function changeError(c: StakeholderChange): FieldError | undefined {
  for (const field of ['name', 'role', 'organisation'] as const) {
    if (field === 'role' && c.op !== 'correct') continue;
    const v = (c as Partial<Record<Field, string>>)[field];
    if (v === undefined || (field === 'organisation' && v === '')) continue;
    const message = refuseTyped(field, v);
    if (message) return { field, message };
  }
  return undefined;
}
/** Every filled-in row as one list of changes, with the row each came from, and the rows that cannot be sent yet. */
export function buildChanges(rows: { key: string; role?: string }[], drafts: Record<string, Draft>): { changes: StakeholderChange[]; from: string[]; errors: Record<string, FieldError> } {
  const changes: StakeholderChange[] = []; const from: string[] = []; const errors: Record<string, FieldError> = {};
  for (const r of rows) {
    const c = draftChange(r.role, drafts[r.key]);
    if (!c) continue;
    const err = changeError(c);
    if (err) errors[r.key] = err;
    changes.push(c); from.push(r.key);
  }
  return { changes, from, errors };
}
/** "Change 2: Type a name only." split into the position (from 0) and the message, with the field when it is about a typed value. */
export function serverRefusal(message: string): { at?: number; message: string; field?: Field } {
  const m = /^Change (\d+):\s*(.+)$/s.exec(message);
  if (!m) return { message };
  return { at: Number(m[1]) - 1, message: m[2], field: /^(?:Type an?|Keep the|Leave the|The) (name|role|organisation)\b/.exec(m[2])?.[1] as Field | undefined };
}

/**
 * The person in the register with exactly the typed name, under a role the row can be linked to: one person alone holds it
 * and it is another role. Only offered: typing the name saves a typed name. A name shown through a link is never linked to.
 */
export function knownPerson(reg: StakeholderRegister, row: Stakeholder, typed: string): { role: string; name: string } | undefined {
  const k = keyOf(typed);
  if (!k) return undefined;
  const titles = (s: Stakeholder) => (s.roles?.length ? s.roles : s.role ? [s.role] : []);
  const people = reg.stakeholders.filter((s) => s.nameStatus === 'named' && s.name && s.nameSource !== 'linked' && !s.edit?.linkBroken);
  const mine = new Set(titles(row).map(keyOf));
  for (const p of people.filter((s) => keyOf(s.name!) === k)) {
    const role = titles(p).find((t) => !mine.has(keyOf(t)) && new Set(people.filter((s) => titles(s).some((x) => keyOf(x) === keyOf(t))).map((s) => keyOf(s.name!))).size === 1);
    if (role) return { role, name: p.name! };
  }
  return undefined;
}
/** A note under a typed name that the scrubber will not look for in later uploads. Not an error: saving still works. */
export const uploadNote = (typed: string): string | undefined => (typed.trim() && !removedFromUploads(typed) ? 'This form of name will not be removed from later uploads.' : undefined);
/** Names for the pick list: each person once. */
export function knownNames(reg: StakeholderRegister): string[] {
  const out = new Map<string, string>();
  for (const s of reg.stakeholders) if (s.nameStatus === 'named' && s.name && !out.has(keyOf(s.name))) out.set(keyOf(s.name), s.name);
  return [...out.values()].sort((a, b) => a.localeCompare(b));
}

// ---------- changes from the dialog ----------

/** Only what changed on a name typed earlier; undefined when nothing did. An emptied organisation is sent as ''. */
export function updateChange(r: Stakeholder, name: string, organisation: string): StakeholderChange | undefined {
  const recordId = r.edit?.recordId; const n = name.trim(); const o = organisation.trim();
  if (!recordId) return undefined;
  const out = { ...(n !== (r.name ?? '') ? { name: n } : {}), ...(o !== (r.organisation ?? '') ? { organisation: o } : {}) };
  return Object.keys(out).length ? { op: 'update', recordId, ...out } : undefined;
}
/** The whole corrected entry (the server keeps only what differs from the document, and a blank role or organisation is as the document reads); undefined when nothing changed on screen. */
export function correctChange(r: Stakeholder, v: { name: string; role: string; organisation: string }): StakeholderChange | undefined {
  const name = v.name.trim(); const role = v.role.trim(); const organisation = v.organisation.trim();
  if (name === (r.name ?? '') && role === (r.role ?? '') && organisation === (r.organisation ?? '')) return undefined;
  return { op: 'correct', documentName: documentName(r), name, ...(role || r.role ? { role } : {}), ...(organisation || r.organisation ? { organisation } : {}) };
}

/** What was saved, in counts only: "Saved: 2 names typed, 1 role marked as asked." */
export function savedText(changes: StakeholderChange[]): string {
  const n = (op: StakeholderChange['op']) => changes.filter((c) => c.op === op).length;
  const words: [StakeholderChange['op'], string, string][] = [
    ['name', 'name recorded', 'names recorded'], ['link', 'role linked to a person already in the register', 'roles linked to people already in the register'],
    ['asked', 'role marked as asked', 'roles marked as asked'], ['update', 'entry changed', 'entries changed'], ['correct', 'entry corrected', 'entries corrected'],
    ['both', 'role recorded as held by both people', 'roles recorded as held by both people'], ['hide', 'entry left out of the register', 'entries left out of the register'], ['remove', 'record cleared', 'records cleared'],
  ];
  return `Saved: ${words.flatMap(([op, one, many]) => (n(op) ? [plural(n(op), one, many)] : [])).join(', ')}.`;
}

// ---------- the request a person pastes into their own email ----------

/** Roles and counts only. No name, organisation or text of a question goes in. */
export function requestText(project: string, rows: Stakeholder[]): string {
  const roles = rows.filter((r) => rowKind(r) === 'unnamed' && r.role);
  return [
    roles.length === 1 ? `We have no named person for this role on ${project}. Who holds it?` : `We have no named person for these roles on ${project}. Who holds each one?`,
    '',
    ...roles.map((r) => `- ${r.role}${r.ties.length ? `: ${tiesText(r.ties)} waiting` : ''}`),
    '',
    'Please reply with a name for each role, or say that nobody holds it yet.',
  ].join('\n');
}
