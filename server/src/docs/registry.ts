// The catalogue of the 31 generated documents and the entry point that renders one from the graph.
import type { Ctx } from '../context.ts';
import type { DocType, DocMeta, DocModel, DocBlock, ExportFormat } from '../../../shared/types.ts';
import { loadGraph, type Graph } from './graph.ts';
import { DocBuilder } from './builder.ts';

import { render as techSpec } from './renderers/tech-spec.ts';
import { render as hld } from './renderers/hld.ts';
import { render as lld } from './renderers/lld.ts';
import { render as icd } from './renderers/icd.ts';
import { render as dataDictionary } from './renderers/data-dictionary.ts';
import { render as sourceToTarget } from './renderers/source-to-target.ts';
import { render as processFlows } from './renderers/process-flows.ts';
import { render as nfr } from './renderers/nfr.ts';
import { render as securityPrivacy } from './renderers/security-privacy.ts';
import { render as glossary } from './renderers/glossary.ts';
import { render as wbs } from './renderers/wbs.ts';
import { render as componentInventory } from './renderers/component-inventory.ts';
import { render as testStrategy } from './renderers/test-strategy.ts';
import { render as testPlan } from './renderers/test-plan.ts';
import { render as rtm } from './renderers/rtm.ts';
import { render as uatPlan } from './renderers/uat-plan.ts';
import { render as gapAnalysis } from './renderers/gap-analysis.ts';
import { render as openQuestions } from './renderers/open-questions.ts';
import { render as runbook } from './renderers/runbook.ts';
import { render as cutoverRollback } from './renderers/cutover-rollback.ts';
import { render as releaseNotes } from './renderers/release-notes.ts';
import { render as trainingChange } from './renderers/training-change.ts';
import { render as dorDod } from './renderers/dor-dod.ts';
import { render as sprintPlan } from './renderers/sprint-plan.ts';
import { render as releasePlan } from './renderers/release-plan.ts';
import { render as dependencyMap } from './renderers/dependency-map.ts';
import { render as raid } from './renderers/raid.ts';
import { render as raci } from './renderers/raci.ts';
import { render as ceremonies } from './renderers/ceremonies.ts';
import { render as statusReport } from './renderers/status-report.ts';
import { render as stakeholderUpdate } from './renderers/stakeholder-update.ts';

export type Renderer = (b: DocBuilder, g: Graph) => void;

const BASE: ExportFormat[] = ['docx', 'pdf', 'md'];
const TABULAR: ExportFormat[] = ['docx', 'xlsx', 'pdf', 'md'];

/** Documents whose content is mostly tables: these also export to Excel. */
export const TABULAR_DOCS: ReadonlySet<DocType> = new Set<DocType>([
  'data-dictionary', 'source-to-target', 'rtm', 'wbs', 'component-inventory', 'raid', 'raci', 'sprint-plan',
  'test-plan', 'uat-plan', 'open-questions', 'glossary',
]);

const meta = (type: DocType, title: string, group: DocMeta['group'], description: string, formats?: ExportFormat[]): DocMeta =>
  ({ type, title, group, description, formats: formats ?? (TABULAR_DOCS.has(type) ? TABULAR : BASE) });

export const DOC_TYPES: DocMeta[] = [
  meta('tech-spec', 'Technical Specification', 'Specification', 'The build specification: scope, interfaces, file layout, validation, mapping, load, errors and operations, with appendices drawn from the graph.'),
  meta('nfr', 'Non-Functional Requirements', 'Specification', 'Performance, security, availability and other quality requirements with how each will be verified.'),
  meta('security-privacy', 'Security and Privacy Assessment', 'Specification', 'Personal data elements, interface security and the requirements that protect them.'),
  meta('glossary', 'Glossary', 'Specification', 'Business and technical terms used across the project, with their definitions and aliases.'),
  meta('gap-analysis', 'Gap Analysis', 'Specification', 'Requirement quality issues, conflicts, duplicates and low scores that need attention before build.'),
  meta('open-questions', 'Open Questions Log', 'Specification', 'Unanswered questions grouped by the role they are addressed to, with what each one blocks.'),
  meta('hld', 'High-Level Design', 'Design', 'Systems, capabilities, interfaces and the main flow of the solution at a level for architects and leads.'),
  meta('lld', 'Low-Level Design', 'Design', 'Components grouped by system with their dependencies, responsibilities and a component diagram.'),
  meta('icd', 'Interface Control Document', 'Design', 'One section per interface: parties, protocol, format, schedule, volumes, security and error handling.'),
  meta('data-dictionary', 'Data Dictionary', 'Design', 'Every data element with type, length, position, format, allowed values, privacy flag and rule.'),
  meta('source-to-target', 'Source-to-Target Mapping', 'Design', 'Field-by-field mapping from the source file to the target system with transformation rules.'),
  meta('process-flows', 'Process Flows', 'Design', 'Future-state process flows with swimlanes, new and changed steps marked, and a step table per flow.', ['docx', 'pdf', 'md', 'drawio']),
  meta('component-inventory', 'Component Inventory', 'Design', 'Every component to build, change, reuse or retire, with type, system, owner and effort.'),
  meta('dependency-map', 'Dependency Map', 'Design', 'Story and component dependencies as a diagram and a list, with the critical path.'),
  meta('wbs', 'Work Breakdown Structure', 'Planning', 'Capabilities broken into work items, including configuration, process, training and access work, in sequence.'),
  meta('sprint-plan', 'Sprint Plan', 'Planning', 'Stories packed into sprints by dependency order and priority, with dates, points and load.'),
  meta('release-plan', 'Release Plan', 'Planning', 'Build, integration testing, user acceptance testing, cutover and hypercare milestones with dates.'),
  meta('raid', 'RAID Log', 'Planning', 'Risks, assumptions, issues and dependencies with probability, impact, mitigation and owner.'),
  meta('raci', 'RACI Matrix', 'Planning', 'Who is responsible, accountable, consulted and informed for each area of work.'),
  meta('test-strategy', 'Test Strategy', 'Testing', 'How the solution will be tested: levels, types, environments, data, automation and exit criteria.'),
  meta('test-plan', 'Test Plan and Test Cases', 'Testing', 'Every test case with its steps, data, expected result, priority and automation status.'),
  meta('rtm', 'Requirements Traceability Matrix', 'Testing', 'Each requirement traced to its stories, tests and latest test result.'),
  meta('uat-plan', 'User Acceptance Test Plan', 'Testing', 'User acceptance scripts for business testers with sign-off columns.'),
  meta('runbook', 'Operations Runbook', 'Release', 'How to run, monitor and recover the solution day to day.'),
  meta('cutover-rollback', 'Cutover and Rollback Plan', 'Release', 'The ordered steps to go live and the steps to back out if go-live fails.'),
  meta('release-notes', 'Release Notes', 'Release', 'What is new and changed in this release, known limitations and open items.'),
  meta('training-change', 'Training and Change Plan', 'Release', 'Who is affected by the change, what they need to learn and how they will be supported.'),
  meta('dor-dod', 'Definition of Ready and Done', 'Scrum', 'The checklists a story must pass before the sprint and before it is called done.'),
  meta('ceremonies', 'Scrum Events', 'Scrum', 'Agendas and timings for planning, the Daily Scrum, refinement, review and retrospective, scaled to the sprint length.'),
  meta('status-report', 'Status Report', 'Scrum', 'Live project status: stages, counts, blocking questions, risks, test progress and next steps.'),
  meta('stakeholder-update', 'Stakeholder Update', 'Scrum', 'A short, non-technical update for sponsors and business stakeholders.'),
];

/** The 31 generated documents: every DocType except the ones built on demand elsewhere. */
type RegisteredDoc = Exclude<DocType, 'share-pack' | 'trace-review' | 'objective-report' | 'review-gates'>;
const RENDERERS: Record<RegisteredDoc, Renderer> = {
  'tech-spec': techSpec, hld, lld, icd, 'data-dictionary': dataDictionary, 'source-to-target': sourceToTarget,
  'process-flows': processFlows, nfr, 'security-privacy': securityPrivacy, glossary, wbs, 'component-inventory': componentInventory,
  'test-strategy': testStrategy, 'test-plan': testPlan, rtm, 'uat-plan': uatPlan, 'gap-analysis': gapAnalysis,
  'open-questions': openQuestions, runbook, 'cutover-rollback': cutoverRollback, 'release-notes': releaseNotes,
  'training-change': trainingChange, 'dor-dod': dorDod, 'sprint-plan': sprintPlan, 'release-plan': releasePlan,
  'dependency-map': dependencyMap, raid, raci, ceremonies, 'status-report': statusReport, 'stakeholder-update': stakeholderUpdate,
};

export function isDocType(t: string): t is DocType {
  return Object.prototype.hasOwnProperty.call(RENDERERS, t);
}

export function docMeta(type: DocType): DocMeta {
  return DOC_TYPES.find((m) => m.type === type)!;
}

/** The title a document carries, with the project's RAID label applied. */
export function docTitle(type: DocType, g: Graph): string {
  if (type === 'raid') return `${g.settings.raidLabel || 'RAID'} Log`;
  return docMeta(type).title;
}

/** Render a document from an already-loaded graph (pure). Version is 0 here; the store sets the live version. */
export function renderFromGraph(g: Graph, type: DocType): DocModel {
  const b = new DocBuilder(type, g);
  RENDERERS[type as RegisteredDoc](b, g);
  return finalizeModel({
    type, title: docTitle(type, g), projectId: g.project.id, version: 0, generatedAt: new Date().toISOString(),
    blocks: b.blocks, stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 },
  }, g);
}

export function renderDoc(ctx: Ctx, projectId: string, type: DocType): DocModel {
  return renderFromGraph(loadGraph(ctx, projectId), type);
}

export function blockRefs(b: DocBlock): string[] {
  const out = new Set<string>();
  if ('refs' in b && b.refs) for (const r of b.refs) out.add(r);
  if (b.t === 'list') for (const i of b.items) for (const r of i.refs ?? []) out.add(r);
  if (b.t === 'table') for (const row of b.rows) for (const r of row.refs ?? []) out.add(r);
  return [...out];
}

/** Recompute stale, staleRefs and stats from the blocks (call again after edits are overlaid). */
export function finalizeModel(m: DocModel, g: Graph): DocModel {
  let cited = 0; let assumptions = 0; let edited = 0;
  const staleRefs = new Set<string>();
  for (const b of m.blocks) {
    const refs = blockRefs(b);
    if (refs.length) cited++;
    for (const r of refs) if (g.get(r)?.status === 'stale') staleRefs.add(r);
    if ((b as { edited?: boolean }).edited) edited++;
    if (b.t === 'p' && b.assumption) assumptions++;
    if (b.t === 'callout' && b.tone === 'assumption') assumptions++;
    if (b.t === 'list') assumptions += b.items.filter((i) => i.assumption).length;
    if (b.t === 'table') assumptions += b.rows.filter((r) => r.assumption).length;
  }
  return { ...m, stale: staleRefs.size > 0, staleRefs: [...staleRefs].sort(), stats: { cited, assumptions, edited } };
}
