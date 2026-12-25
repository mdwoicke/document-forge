// The request, the audit words and the CSV of the stakeholder register's changes (routes/plan.ts). No message here
// repeats anything a person typed.
import { z } from 'zod';
import type { Stakeholder, StakeholderRegister } from '../../../shared/types.ts';
import { STAKEHOLDER_LIMITS, type StakeholderChange } from '../../../shared/stakeholder-edit.ts';
import { csvField } from '../jira/export.ts';
import type { SavedChanges } from './edits-store.ts';

// Lengths people can type are checked with a plain sentence in edits-store.ts; this only keeps absurd ones out.
const text = z.string().max(2000);
const recordId = z.string().max(40);
const Change = z.union([
  z.strictObject({ op: z.literal('name'), role: text, name: text, organisation: text.optional() }),
  z.strictObject({ op: z.literal('link'), role: text, toRole: text }),
  z.strictObject({ op: z.literal('asked'), role: text }),
  z.strictObject({ op: z.literal('update'), recordId, name: text.optional(), organisation: text.optional() }),
  z.strictObject({ op: z.literal('remove'), recordId }),
  z.strictObject({ op: z.literal('both'), recordId }),
  z.strictObject({ op: z.literal('correct'), documentName: text, name: text.optional(), role: text.optional(), organisation: text.optional() }),
  z.strictObject({ op: z.literal('hide'), documentName: text }),
  z.strictObject({ op: z.literal('hide'), role: text }),
]);

export function parseChanges(body: unknown): { changes: StakeholderChange[] } | { refused: string; change?: number } {
  const list = (body as { changes?: unknown } | undefined)?.changes;
  if (!Array.isArray(list) || !list.length) return { refused: 'Send at least one change.' };
  if (list.length > STAKEHOLDER_LIMITS.changes) return { refused: `Save ${STAKEHOLDER_LIMITS.changes} changes or fewer at a time.` };
  const changes: StakeholderChange[] = [];
  for (const [i, x] of list.entries()) {
    const one = Change.safeParse(x);
    if (!one.success) return { refused: `Change ${i + 1}: This is not a change the register knows.`, change: i + 1 };
    changes.push(one.data);
  }
  return { changes };
}

const OP_WORDS: Record<StakeholderChange['op'], [string, string]> = {
  name: ['name typed', 'names typed'], link: ['role linked', 'roles linked'], asked: ['marked as asked', 'marked as asked'],
  update: ['typed entry changed', 'typed entries changed'], remove: ['record removed', 'records removed'], both: ['conflict settled as both', 'conflicts settled as both'],
  correct: ['correction', 'corrections'], hide: ['entry left out', 'entries left out'],
};

/** The audit detail: kinds, counts and record ids. */
export function countsText({ saved, cleared }: SavedChanges): string {
  const n = new Map<StakeholderChange['op'], number>();
  for (const s of saved) n.set(s.op, (n.get(s.op) ?? 0) + 1);
  const parts = [...n].map(([op, c]) => `${c} ${OP_WORDS[op][c === 1 ? 0 : 1]}`);
  if (cleared.length) parts.push(`${cleared.length} earlier ${cleared.length === 1 ? 'mark' : 'marks'} cleared with them`);
  const ids = [...new Set([...saved.map((s) => s.id), ...cleared])];
  return `Stakeholder register: ${saved.length} change${saved.length === 1 ? '' : 's'} (${parts.join(', ')}). Record${ids.length === 1 ? '' : 's'} ${ids.join(', ')}.`;
}

export const REGISTER_CSV_HEADERS = ['Name', 'Name comes from', 'Role', 'Organisation', 'Named in (documents)', 'Places', 'Questions', 'Risks', 'Approvals', 'Actions', 'Owned items', 'Recorded here'];
/** Text from a document can start with a character a spreadsheet runs as a formula: a leading apostrophe stops it. */
const safe = (x: string) => (/^\s*[=+\-@]/.test(x) ? `'${x}` : x);

function source(s: Stakeholder): string {
  if (s.nameStatus === 'withheld') return 'Name withheld by scrubbing';
  if (s.nameStatus === 'none') return 'No named person yet';
  if (s.nameSource === 'linked') return `Same person as ${s.edit?.linkedToRole ?? 'another role'}`;
  if (s.nameSource === 'typed') return 'Typed here';
  return s.edit?.correction?.nameWas ? 'Corrected here' : 'Read from a document';
}

function recorded(s: Stakeholder): string {
  const e = s.edit;
  if (!e) return '';
  const day = (at?: string) => at?.slice(0, 10) ?? '';
  return [
    e.asked && `Asked on ${day(e.asked.at)}`,
    e.recordId && `${e.linkedToRole || e.linkBroken ? 'Linked' : 'Typed'} on ${day(e.setAt)}`,
    e.linkBroken && `No longer in the register as ${e.linkBroken.toRole}; the name is kept`,
    e.correction && `Corrected on ${day(e.correction.at)}`,
    e.agrees && `Also typed here on ${day(e.agrees.at)}`,
    e.conflict && 'Conflict with a document',
    e.bothHold && 'Both hold this role',
    e.orphan && 'Nothing in the project names this role now',
  ].filter(Boolean).join('; ');
}

/** Entries left out of the register are not in the file. */
export function stakeholdersCsv(r: StakeholderRegister): string {
  const rows = r.stakeholders.map((s) => {
    const count = (kind: Stakeholder['ties'][number]['kind']) => String(s.ties.filter((t) => t.kind === kind).length);
    return [s.name ?? '', source(s), s.role ?? '', s.organisation ?? '', s.documents.join('; '), String(s.places),
      count('question'), count('risk'), count('approval'), count('action'), count('requirement'), recorded(s)].map(safe);
  });
  return `\uFEFF${[REGISTER_CSV_HEADERS, ...rows].map((x) => x.map(csvField).join(',')).join('\r\n')}\r\n`;
}
