// What people record on Plan > Stakeholders on top of what the documents say: a name for a role nobody is named for,
// "the same person as the holder of another role", "asked, no name yet", a correction of something read from a
// document, and entries left out. The contract between server/src/stakeholders (overlay.ts, edits-store.ts,
// routes/plan.ts) and the web screen. Names travel only in request and response bodies of signed-in calls.

import { isPersonName } from './person-name.ts';

/** Where the name on a register row comes from. Absent on a row means 'documents'. */
export type StakeholderNameSource = 'documents' | 'typed' | 'linked';

/** A person already in the register who may hold an unnamed role under another title. Never applied without a person confirming. */
export interface StakeholderSuggestion {
  /** The role title the suggested person is in the register under. */
  role: string;
  name: string;
  /** One plain sentence: why this is offered. */
  why: string;
}

/** What people recorded about one register row. Every field is absent when nothing was recorded. */
export interface StakeholderEditState {
  /** The record that puts the name on this row (source 'typed' or 'linked'). Remove it to clear the name. */
  recordId?: string;
  /** When that record was saved or last changed (ISO date and time). */
  setAt?: string;
  /** Source 'linked': the role title this person also holds in the register. */
  linkedToRole?: string;
  /** On a row that was linked: the linked role is no longer held by this person in the register. The name is kept as typed. `recordId` is the row's own record. */
  linkBroken?: { recordId: string; toRole: string; at: string };
  /** "Nobody yet, we asked": recorded on a row with no name. */
  asked?: { recordId: string; at: string };
  /**
   * On a typed or linked row: a document now names somebody else for this role. Nothing was overridden; a person
   * chooses "both hold this role" or removes the typed name.
   */
  conflict?: { documentNames: string[]; documents: string[] };
  /** On a typed or linked row: a person said both this person and the one the documents name hold the role. */
  bothHold?: boolean;
  /** On a document row: the same name is typed here for this role. The record can be removed; nothing changes on screen. */
  agrees?: { recordId: string; at: string };
  /** On a typed or linked row: no document names this role and nothing is routed to it now. Kept until a person removes it. */
  orphan?: boolean;
  /** On a document row: a person corrected what was read. The source document is not changed. */
  correction?: { recordId: string; at: string; nameWas?: string; roleWas?: string; organisationWas?: string };
  /** On a row with no name: people already in the register who may be the same role under another title. */
  suggestions?: StakeholderSuggestion[];
}

/**
 * An entry a person left out of the register (a phrase read as a person, a role nobody holds).
 * 'unmatched': a correction or left-out entry about a person no document names now; it can be removed.
 */
export interface StakeholderHidden { recordId: string; kind: 'person' | 'role' | 'unmatched'; label: string; at: string }

/** Totals for the top of the screen. Roles and counts only. */
export interface StakeholderGaps {
  /** Roles with no name shown (nameStatus 'none' or 'withheld'). A withheld row with no role is not counted: nobody can be named for it. */
  unnamed: number;
  /** Of those, rows marked "asked, no name yet". */
  asked: number;
  /** Distinct questions, risks, approvals, actions and owned items tied to those rows. */
  waiting: number;
  /** Rows where a typed name and a document disagree and nobody has chosen yet. */
  conflicts: number;
}

/** One change. Several are saved in one call, all or nothing. */
export type StakeholderChange =
  /** Name a person for a role. A role can have several people; the same name twice for a role is saved once. */
  | { op: 'name'; role: string; name: string; organisation?: string }
  /** The role is held by the one person who holds another role in the register. Their name is kept with the link. */
  | { op: 'link'; role: string; toRole: string }
  /** Nobody yet, we asked. */
  | { op: 'asked'; role: string }
  /** Change a name or organisation typed earlier. */
  | { op: 'update'; recordId: string; name?: string; organisation?: string }
  /** Clear any record: a typed name, a link, an asked mark, a correction, a left-out entry. */
  | { op: 'remove'; recordId: string }
  /** A typed name and a document disagree: both hold the role. */
  | { op: 'both'; recordId: string }
  /** Correct what was read from a document for one person. `documentName` is the name as the register shows it without corrections. */
  | { op: 'correct'; documentName: string; name?: string; role?: string; organisation?: string }
  /** Leave an entry out of the register: a person read from a document, or a role row. */
  | { op: 'hide'; documentName: string }
  | { op: 'hide'; role: string };

export interface StakeholderChangeRequest { changes: StakeholderChange[] }

export const STAKEHOLDER_LIMITS = { name: 80, role: 80, organisation: 80, changes: 50 } as const;

const PLACEHOLDER = /^(?:tb[acd]|to be (?:confirmed|decided|named|advised|announced)|n\/a|none|unknown|nobody|vacant)$/;

/** An address of any kind, also one spelled out or written with look-alike characters (`v` is normalised first). */
function holdsAddress(v: string): boolean {
  const s = v.replace(/\b(?:dr|mr|mrs|ms|mx|st|prof)\.(?=\p{L})/giu, ''); // "Dr.Vale" is not a web address
  return /@|[([{]\s*at\s*[)\]}]|\bat\s+[\w-]+\s+dot\s+\w/i.test(s) || /\b(?:https?:|www\.)/i.test(s)
    || /[\p{L}\p{N}-]{2,}\.\p{L}{2,}/u.test(s) || /\b\w\.(?:com|org|net|io|co|ai|app|dev)\b/i.test(s);
}

/** Why a typed value is refused, or undefined when it is fine. The message never repeats the value. */
export function refuseTyped(field: 'name' | 'role' | 'organisation', value: string): string | undefined {
  // full-width and other look-alike characters are read as the plain ones
  const v = value.normalize('NFKC').trim();
  const a = field === 'organisation' ? 'an organisation' : `a ${field}`;
  if (!v) return `Type ${a}.`;
  if (v.length > STAKEHOLDER_LIMITS[field]) return `Keep the ${field} to ${STAKEHOLDER_LIMITS[field]} characters or fewer.`;
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(v)) return `The ${field} must be on one line.`;
  if (field === 'name' && (PLACEHOLDER.test(v.toLowerCase().replace(/[^\p{L}\p{N}/ ]+/gu, '').replace(/\s+/g, ' ').trim()) || /^n\.a\.?$/i.test(v))) return 'Leave the name empty, or mark the role as asked.';
  if (holdsAddress(v)) return `Type ${a} only. Email addresses and web addresses are not kept here.`;
  if ((v.match(/\p{Nd}/gu) ?? []).length >= 5) return `Type ${a} only. Phone numbers and other numbers are not kept here.`;
  if (/^\s*[=+\-]/.test(v)) return `The ${field} cannot start with =, + or -.`;
  if (/[<>[\]{}]/.test(v)) return `The ${field} cannot hold brackets.`;
  return undefined;
}

/** A name typed in small letters or in capitals, as documents write it: that is how the scrubber looks for it. */
export const asWritten = (name: string): string => (name === name.toLowerCase() || name === name.toUpperCase()
  ? name.toLowerCase().replace(/(^|[\s'\u2019-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase()) : name);

/** Whether a typed name will be removed from documents uploaded later: only what reads as a person's full name is, so that ordinary words never are. */
export const removedFromUploads = (name: string): boolean => isPersonName(asWritten(name.trim()));

export const NAME_SOURCE_LABEL: Record<StakeholderNameSource, string> = {
  documents: 'Read from a document', typed: 'Typed here', linked: 'Same person as another role',
};
