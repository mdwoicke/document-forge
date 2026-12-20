// Objectives: the wording, the bar shares and the lists behind a figure. Pure functions, no calls and no React, so the
// tests read them directly. The figures themselves are worked out on the server (server/src/objectives/report.ts).
import { decidedBy, reasonText, type DecisionMark, type Figure, type LinkState, type Objective, type ObjectiveLink, type ObjectiveRequirement, type ObjectivesReport, type UntiedRequirement } from '../../../../shared/objectives.ts';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What people call it: the id the document gives it, else its first words. */
export const nameOf = (o: Pick<Objective, 'sourceRef' | 'text'>) => o.sourceRef ?? (o.text.length > 48 ? `${o.text.slice(0, 48).trimEnd()}...` : o.text);

/** The heading the words sit under, without the headings above it. */
export const lastSection = (s: { section: string }) => s.section.split(' > ').at(-1) ?? s.section;

export const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const momentOf = (iso: string) => `${dayOf(iso)}, ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
/** "by a reviewer on 4 Jan 2027": a role and a date, never a name. */
export const decidedText = (d?: DecisionMark) => (d ? decidedBy(d, dayOf) : '');

// ---------- header ----------

/** The header in short facts, in reading order. */
export function headline(r: ObjectivesReport): { value: number; label: string; tone?: 'amber' }[] {
  const t = r.totals;
  return [
    { value: t.found, label: t.found === 1 ? 'objective found in the documents' : 'objectives found in the documents' },
    { value: t.confirmed, label: 'confirmed by a person' },
    { value: t.tied, label: `of ${plural(t.requirements, 'requirement')} tied to a confirmed objective` },
    { value: t.untied, label: 'tied to none', ...(t.untied ? { tone: 'amber' as const } : {}) },
  ];
}
export const jiraLine = (r: ObjectivesReport) => (r.jira.at ? `Build status was last read from Jira on ${momentOf(r.jira.at)}. ${r.jira.text}` : `${r.jira.text} Until it is, "Built" says No data.`);

// ---------- figures ----------

export type PartKey = 'yes' | 'no' | 'noData' | 'noUat';
export interface Part { key: PartKey; label: string; ids: string[]; share: number }
const PART_LABEL: Record<Figure['key'], Record<PartKey, string>> = {
  backlog: { yes: 'In the backlog', no: 'No story yet', noData: 'No data', noUat: 'No acceptance test' },
  built: { yes: 'Built', no: 'Not built', noData: 'No data', noUat: 'No acceptance test' },
  tested: { yes: 'Tested', no: 'Not tested yet', noData: 'No data', noUat: 'No acceptance test' },
  accepted: { yes: 'Accepted', no: 'Not accepted yet', noData: 'No data', noUat: 'No acceptance test' },
};
/** The parts of a figure that have something in them. `share` is of the total, for the width of the bar only. */
export function partsOf(f: Figure): Part[] {
  return (['yes', 'no', 'noData', 'noUat'] as const).filter((k) => f[k].length).map((k) => ({ key: k, label: PART_LABEL[f.key][k], ids: f[k], share: f.total ? f[k].length / f.total : 0 }));
}
/** The whole figure as one sentence, for a screen reader and for the list it opens. */
export const figureSentence = (f: Figure) => `${f.label}: ${f.text}.${f.reason ? ` ${f.reason}` : ''}`;

// ---------- one requirement in a list ----------

const RESULT_WORD: Record<string, string> = { passed: 'passed', failed: 'failed', skipped: 'skipped', blocked: 'blocked', flaky: 'flaky' };
/** A reference result is named as such, so it is never read as proof. */
export const testText = (t: ObjectiveRequirement['tests'][number]) =>
  (t.status ? RESULT_WORD[t.status] ?? t.status : t.referenceSetAside ? 'reference result only, not counted' : 'not run');
export const storyText = (s: ObjectiveRequirement['stories'][number]) => (s.jiraKey ? `${s.jiraKey}${s.jiraStatus ? `, ${s.jiraStatus}` : ', no status read'}` : 'not in Jira');

// ---------- links ----------

/** One sentence on why the link is there, and who decided. A decided link's `why` is the start of that sentence. */
export const linkText = (l: ObjectiveLink) => (l.decided ? `${l.why} ${decidedText(l.decided)}.${reasonText(l.decided)}` : l.why);
export const strongOf = (links: ObjectiveLink[]) => links.filter((l) => l.strength === 'strong');
export function linkGroups(o: Objective): { tied: ObjectiveLink[]; suggested: ObjectiveLink[]; aside: ObjectiveLink[] } {
  const of = (...s: LinkState[]) => o.links.filter((l) => s.includes(l.state));
  return { tied: of('stated', 'confirmed'), suggested: of('suggested'), aside: of('dismissed', 'removed') };
}
/** REQ-12, req-012 and 12 all mean what the project calls REQ-012; anything else is left as typed, in capitals. */
export function findRequirement(typed: string, known: { id: string }[]): string {
  const raw = typed.trim().toUpperCase();
  const n = /^(?:REQ[- ]?)?0*(\d+)$/.exec(raw)?.[1];
  return known.find((r) => r.id.toUpperCase() === raw)?.id ?? (n ? known.find((r) => /^REQ-0*(\d+)$/.exec(r.id)?.[1] === n)?.id : undefined) ?? raw;
}

// ---------- tied to nothing ----------

/** Words only: "Suggested for OBJ-2 (file, sender)", "Tied to OBJ-1, which nobody has confirmed yet". */
export function untiedNotes(u: UntiedRequirement, objectives: Objective[]): string[] {
  const name = (key: string) => { const o = objectives.find((x) => x.key === key); return o ? nameOf(o) : key; };
  return [
    ...u.removedFrom.map((x) => `The source ties it to ${name(x.key)}; that link was removed ${decidedBy(x.decided, dayOf)}.${reasonText(x.decided)}`),
    ...u.waitingOn.map((k) => `Tied to ${name(k)}, which nobody has confirmed yet`),
    ...u.suggestions.map((s) => `Suggested for ${name(s.key)} (shares: ${s.shared.slice(0, 4).join(', ')})`),
  ];
}

/** What to say when there is nothing to list. */
export function emptyText(r: ObjectivesReport): { title: string; why: string } {
  return r.documents.length
    ? { title: 'No objectives section was found', why: `${r.documents.join(' and ')} ${r.documents.length === 1 ? 'has' : 'have'} no section headed objectives, goals, outcomes or success criteria. Add an objective by hand to start.` }
    : { title: 'There is no BRD or FRD yet', why: 'Objectives are read from the business or functional requirements document. Upload one in Intake, or add an objective by hand.' };
}

// ---------- the "How these are counted" panel: open on the first visit, then as the person left it ----------

const PANEL = 'forge.objectives.definitions';
export function definitionsOpen(store: Pick<Storage, 'getItem'> | undefined): boolean {
  try { return store?.getItem(PANEL) !== 'closed'; } catch { return true; }
}
export function rememberDefinitions(store: Pick<Storage, 'setItem'> | undefined, open: boolean): void {
  try { store?.setItem(PANEL, open ? 'open' : 'closed'); } catch { /* private mode */ }
}
