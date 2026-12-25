// The feature form as data (design 8). Pure: everything it needs is passed in (the feature, the register's rows,
// capabilities and flows, the outline, the open findings of the check, and the time), so the same function feeds the
// Word file and the on-screen preview and a test can fix every input. Rules only, no model.
//
// The requirement is VERBATIM: formParagraphs(row.requirement), one paragraph per line, nothing cut, collapsed or
// reworded. Every other cell is carried as typed too; the writer and the screen decide nothing about the words.
import {
  OUTLINE_ASSUMED_NOTE, SIGNOFF_LABEL, SOLUTION_LABEL, capabilityNodes, descopedBy, effectiveCapability, solutionState,
  type Finding, type FormOutline, type RegisterCapability, type RegisterFeature, type RegisterFlow, type RegisterRow,
} from '../../../shared/reqregister.ts';
import { slugLabel } from '../jira/mapping.ts';
import { formParagraphs } from './verbatim.ts';
import { ADDED_NOTE, UNMATCHED_NOTE, fillOutline } from './form-outline.ts';
import type {
  FeatureForm, FormBlock, FormBlockId, FormExtras, FormFact, FormFlowEntry, FormJiraRow, FormNewItem, FormOpenItem, FormRequirement, FormSection,
} from './form-types.ts';

export const SIGNOFF_SENTENCE = 'Sign-off happens on this form. Document Forge only records the state a person sets.';
export const SIGNOFF_COLUMNS = ['Name', 'Role', 'Decision', 'Date', 'Signature'];
export const SIGNOFF_ROWS = 3;
export const REQUIREMENT_COLUMNS = ['Register ID', 'Sheet and row', 'Source', 'Capability', 'Requirement'];
export const FLOW_NOTE = 'The flow picture is not drawn in this form: it names the flow file of each cited flow. The tech-dev callouts listed are the ones a person linked to this feature on Register > Flows.';
export const NOT_IMPORTED = 'Not imported yet';
export const NOT_SIZED = 'Not sized yet';
export const NOT_STATED = 'not stated';
export const NO_CALLOUT_NOTE = 'No tech-dev callout is linked to this feature yet. Link one on Register > Flows.';
export const NO_FLOW_FILE_NOTE = 'No flow file is uploaded for the flows these rows cite, so no tech-dev callout is linked to this feature yet. Upload the flow files on Register > Flows.';

/** The words in Notes that make a row an assumption or an open question (design 8). */
const OPEN_RULES: { re: RegExp; why: string }[] = [
  { re: /assum/i, why: 'Notes mention an assumption' },
  { re: /\bTBD\b/i, why: 'Notes say TBD' },
  { re: /\bTBC\b/i, why: 'Notes say TBC' },
  { re: /to be confirmed/i, why: 'Notes say to be confirmed' },
  { re: /open question/i, why: 'Notes hold an open question' },
  { re: /\?/, why: 'Notes contain a question mark' },
];

/** Why a Notes cell is an assumption or open question, or undefined when no rule matches. */
export function openReason(notes: string): string | undefined {
  return OPEN_RULES.find((r) => r.re.test(notes))?.why;
}

/** A finding as far as the form needs it (the check's Finding has more). */
export type FormFinding = Pick<Finding, 'rule' | 'rowIds' | 'message' | 'severity'>;

export interface FormInput {
  project: { key: string; name: string };
  feature: RegisterFeature;
  /** The register's live rows, by id (the feature's rowIds pick from it). */
  rows: ReadonlyMap<string, RegisterRow>;
  capabilities: readonly RegisterCapability[];
  flows: readonly RegisterFlow[];
  outline: FormOutline;
  /** The open findings of the check (not dismissed), or null when the check could not be read. */
  findings: readonly FormFinding[] | null;
  now: Date;
  /** What the wave 2 tabs recorded for the feature (form-extras.ts formExtras). Left out, the form says nothing is
   *  linked yet. */
  extras?: FormExtras | null;
}

/** "Existed in the current system as: <group> (<keys>)", or null. */
export function existedBeforeText(e: FormExtras['existedBefore'] | undefined): string | null {
  if (!e) return null;
  return `Existed in the current system as: ${e.group}${e.itemIds.length ? ` (${e.itemIds.join(', ')})` : ''}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "21 December 2026" in UTC, the same on every computer. */
export function dayText(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "an admin", "a reviewer". The API and the form name roles, never people. */
export function aRole(role: string): string {
  return /^[aeiou]/i.test(role) ? `an ${role}` : `a ${role}`;
}

/** The recorded sign-off state in words, with who set it (as a role) and when. */
export function recordedSignoff(f: Pick<RegisterFeature, 'signoff' | 'signoffSetByRole' | 'signoffSetAt'>): string {
  const label = SIGNOFF_LABEL[f.signoff] ?? f.signoff;
  if (f.signoffSetAt) return `${label}, set by ${aRole(f.signoffSetByRole || 'person')} on ${dayText(f.signoffSetAt)}.`;
  return `${label}. No one has set a sign-off state in Document Forge yet.`;
}

/** <KEY>-feature-form-<id>.docx with anything but letters, digits, dot, dash and underscore made an underscore. */
export function formFileName(projectKey: string, featureId: string): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || '_';
  return `${safe(projectKey)}-feature-form-${safe(featureId)}.docx`;
}

/** The label every story of the feature carries in the Jira file. */
export function featureLabel(featureId: string): string {
  return slugLabel(`feature-${featureId}`);
}

function capabilityText(caps: readonly RegisterCapability[], row: RegisterRow): string {
  const n = effectiveCapability(row);
  if (!n) return 'No capability';
  const node = caps.find((c) => c.number === n);
  return node ? `${node.number} ${node.title}` : `${n} (not on the capability map)`;
}

function chainText(caps: readonly RegisterCapability[], n: string): string {
  const nodes = capabilityNodes(caps as RegisterCapability[], n);
  if (!nodes.length) return `${n} (not on the capability map)`;
  const text = nodes.map((c) => `${c.number} ${c.title}`).join(' > ');
  const own = nodes[nodes.length - 1];
  const note = own.number !== n ? ` (${n} is not on the capability map)` : own.descoped ? ` (descoped with ${own.descopedWith ?? own.number})` : '';
  return text + note;
}

const RULE_WORDS = (rule: string) => rule.replace(/-/g, ' ');

/** The Solution of a row in words: Dev, Config, Business Process, blank in the register, or as typed. */
export function solutionWords(r: Pick<RegisterRow, 'solution' | 'solutionText'>): string {
  const st = solutionState(r.solutionText);
  if (st === 'blank') return 'blank in the register';
  if (st === 'unknown' || !r.solution) return `"${r.solutionText.trim()}", not one of the three`;
  return SOLUTION_LABEL[r.solution];
}

/** "Solution is not Dev (Config)." for a row that is not Dev; null for a Dev row. */
export function notDevNote(r: Pick<RegisterRow, 'solution' | 'solutionText'>): string | null {
  const st = solutionState(r.solutionText);
  if (st !== 'blank' && st !== 'unknown' && r.solution === 'dev') return null;
  return `Solution is not Dev (${solutionWords(r)}). A feature holds Dev work, so in the Jira file this row carries no feature label.`;
}

/** Said at the top of the form when the anchor is descoped or no longer on the map; null otherwise. */
export function anchorNoteOf(caps: readonly RegisterCapability[], anchor: string): string | null {
  const map = new Map(caps.map((c) => [c.number, c]));
  if (!map.get(anchor)) return `The anchor capability ${anchor} of this feature is no longer on the capability map. The Jira file has no anchor issue and no feature label for it until the feature is moved to a capability in scope.`;
  const by = descopedBy(map, anchor);
  if (by) return `The anchor capability ${anchor} of this feature is descoped${by !== anchor ? ` (with ${by})` : ''}. The Jira file has no anchor issue and no feature label for it until the feature is moved to a capability in scope.`;
  return null;
}

/** Builds the form. The rows of the feature come in its own order (sheet order). */
export function buildFormModel(input: FormInput): FeatureForm {
  const { feature: f, capabilities: caps, project } = input;
  const extras = input.extras ?? null;
  const rows = f.rowIds.map((id) => input.rows.get(id)).filter((r): r is RegisterRow => !!r);
  const rowSet = new Set(rows.map((r) => r.id));

  // -- blocks
  const requirements: FormRequirement[] = rows.map((r) => ({
    id: r.id, where: `${r.sheet}, row ${r.rowNo}`, source: r.source, capability: capabilityText(caps, r),
    paragraphs: formParagraphs(r.requirement), excluded: r.excluded, solutionNote: notDevNote(r),
  }));

  const flowGroups = new Map<string, FormFlowEntry>();
  const noFlow: string[] = [];
  for (const r of rows) {
    const cited = r.futureMap.trim();
    if (!cited) { noFlow.push(r.id); continue; }
    const k = cited.toLowerCase();
    let g = flowGroups.get(k);
    if (!g) {
      const hit = input.flows.find((fl) => fl.name.trim().toLowerCase() === k || (fl.ref.trim() !== '' && fl.ref.trim().toLowerCase() === k));
      g = { cited, inInventory: !!hit, name: hit?.name ?? '', ref: hit?.ref ?? '', link: hit?.link ?? '', capability: hit?.capability ?? '', rowIds: [] };
      flowGroups.set(k, g);
    }
    g.rowIds.push(r.id);
  }

  const news: FormNewItem[] = rows.map((r) => {
    const t = r.newForNew.trim();
    return { id: r.id, text: t ? r.newForNew : NOT_STATED, stated: !!t };
  });

  const open: FormOpenItem[] = [];
  for (const r of rows) {
    const why = r.notes.trim() ? openReason(r.notes) : undefined;
    if (why) open.push({ kind: 'note', rowIds: [r.id], paragraphs: formParagraphs(r.notes), why });
  }
  for (const x of input.findings ?? []) {
    const ids = x.rowIds.filter((id) => rowSet.has(id));
    if (!ids.length) continue;
    open.push({ kind: 'check', rowIds: ids, paragraphs: formParagraphs(x.message), why: `Check ${x.severity === 'error' ? 'error' : 'warning'}: ${RULE_WORDS(x.rule)}` });
  }
  const openNote = input.findings === null
    ? 'The check could not be read when this form was made, so its warnings are not listed here. Open Register > Check to see them.'
    : open.length
      ? 'Highlighted by rules only: Notes that mention an assumption, TBD, TBC, to be confirmed, an open question or a question mark, and every open finding of the check on these rows.'
      : 'Nothing was found by the rules: no Notes cell of these rows holds an assumption or a question, and the check has no open finding on them.';

  const jiraRows: FormJiraRow[] = rows.map((r) => (r.excluded
    ? { id: r.id, key: '', state: 'excluded' }
    : r.jiraKey.trim() ? { id: r.id, key: r.jiraKey.trim(), state: 'imported' } : { id: r.id, key: '', state: 'not-imported' }));

  const solutions = new Map<string, number>();
  for (const r of rows) {
    const s = solutionState(r.solutionText) === 'blank' ? 'blank' : r.solution ? SOLUTION_LABEL[r.solution] : 'not one of the three';
    solutions.set(s, (solutions.get(s) ?? 0) + 1);
  }

  const facts: FormFact[] = [
    { label: 'Feature', value: f.id },
    { label: 'Name', value: f.name },
    { label: 'Project', value: `${project.name} (${project.key})` },
    { label: 'Anchor capability', value: chainText(caps, f.anchor) },
    { label: 'Owner (a role or team)', value: f.ownerRole.trim() ? f.ownerRole : 'Not set' },
    { label: 'Priority wave', value: f.wave === null || f.wave === undefined ? 'Not set' : String(f.wave) },
    { label: 'Sign-off state as recorded', value: recordedSignoff(f) },
    { label: 'Requirements', value: `${rows.length} (${[...solutions.entries()].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'})` },
    { label: 'Flows cited', value: String(flowGroups.size) },
    { label: 'Assumptions and open questions', value: input.findings === null ? `${open.length} from Notes (the check could not be read)` : String(open.length) },
  ];

  const label = featureLabel(f.id);
  const blocks: Record<FormBlockId, FormBlock> = {
    summary: { id: 'summary', facts },
    requirements: { id: 'requirements', columns: REQUIREMENT_COLUMNS, rows: requirements },
    process: {
      id: 'process', note: FLOW_NOTE, flows: [...flowGroups.values()], noFlow,
      flowFiles: extras?.flowFiles ?? [], callouts: extras?.callouts ?? [],
      calloutsNote: extras ? extras.uncoveredNote : NO_CALLOUT_NOTE,
    },
    new: { id: 'new', items: news, existedBefore: existedBeforeText(extras?.existedBefore) },
    assumptions: { id: 'assumptions', items: open, note: openNote },
    size: { id: 'size', text: f.size ? f.size : NOT_SIZED, sized: !!f.size },
    jira: {
      id: 'jira', label, featureKey: f.jiraKey.trim(), rows: jiraRows,
      note: `Keys come from the register's Jira key column once a Jira import is recorded; until then each row says "${NOT_IMPORTED}". ${anchorNoteOf(caps, f.anchor) ? `While the anchor is not in scope no story carries the label ${label}.` : `Every Dev story of this feature carries the label ${label}; a row that is not Dev does not.`}`,
    },
    signoff: { id: 'signoff', sentence: SIGNOFF_SENTENCE, recorded: `State recorded in Document Forge: ${recordedSignoff(f)}`, columns: SIGNOFF_COLUMNS, emptyRows: SIGNOFF_ROWS },
  };

  const sections: FormSection[] = fillOutline(input.outline.headings).map((s) => ({
    heading: s.heading, level: s.level, kind: s.kind,
    block: s.block ? blocks[s.block] : null,
    note: s.kind === 'unmatched' ? UNMATCHED_NOTE : s.kind === 'added' ? ADDED_NOTE : null,
  }));

  const made = dayText(input.now);
  return {
    featureId: f.id, featureName: f.name, projectKey: project.key, projectName: project.name,
    title: `Feature form: ${f.id} ${f.name}`.trim(),
    assumedNote: input.outline.assumed ? OUTLINE_ASSUMED_NOTE : null,
    anchorNote: anchorNoteOf(caps, f.anchor),
    outlineSource: input.outline.source, templateName: input.outline.fileName,
    sections, fileName: formFileName(project.key, f.id), rowCount: rows.length, madeAt: input.now.toISOString(),
    footer: `Made by Document Forge from the requirements register on ${made}. Rules only: no model wrote or changed any of it, and every requirement is word for word as stored.`,
  };
}

/** How many assumptions and open questions a form will highlight (for the list on the tab). */
export function openItemCount(input: Omit<FormInput, 'outline' | 'now' | 'project' | 'capabilities' | 'flows'>): number {
  const ids = new Set(input.feature.rowIds);
  let n = 0;
  for (const id of input.feature.rowIds) { const r = input.rows.get(id); if (r && r.notes.trim() && openReason(r.notes)) n++; }
  for (const x of input.findings ?? []) if (x.rowIds.some((id) => ids.has(id))) n++;
  return n;
}
