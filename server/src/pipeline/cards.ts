// Agent cards: what each stage's agent does, for whom, from what, and where the human gate is.
// Shown in Governance.
import type { AgentCard } from '../../../shared/types.ts';
import { promptVersion as extractV } from './stages/extract.ts';
import { promptVersion as qualityV } from './stages/quality.ts';
import { promptVersion as designV } from './stages/design.ts';
import { promptVersion as backlogV } from './stages/backlog.ts';
import { promptVersion as testsV } from './stages/tests.ts';
import { promptVersion as techspecV } from './stages/techspec.ts';

export const AGENT_CARDS: AgentCard[] = [
  {
    stage: 'intake', agentName: 'Intake reader', supportsRole: 'Business Analyst',
    purpose: 'Reads every uploaded file, detects its type, rebuilds the heading outline, splits it into numbered sentences and removes personal data before anything else sees it.',
    inputs: ['BRD or FRD (Word, PDF, Markdown, text)', 'Supporting files: requirements sheet, file layout, spec template, current-state flow, companion guide, meeting notes'],
    deliverables: ['Document type with confidence', 'Outline', 'Numbered, scrubbed sentences', 'Scrub report', 'Parse warnings'],
    promptVersion: 'rules (no model)', humanGate: 'A person confirms "this is what I read" before extraction starts.',
  },
  {
    stage: 'understand', agentName: 'Requirements analyst', supportsRole: 'Business Analyst',
    purpose: 'Turns the source documents into atomic requirements: one obligation each, typed, prioritised by MoSCoW, tied to a capability number and cited back to the exact sentence. Anything implied but not stated is stored as an assumption.',
    inputs: ['Primary document sentences', 'Requirements sheet, file layout, companion guide and meeting notes sentences'],
    deliverables: ['Requirement set with type, priority, capability and source ids', 'Citations to source sentences', 'Assumptions flagged amber'],
    promptVersion: extractV, humanGate: 'The requirement set is approved by a Business Analyst or Product Owner.',
  },
  {
    stage: 'quality', agentName: 'Quality gate reviewer', supportsRole: 'Senior Business Analyst and Test Lead',
    purpose: 'Scores every requirement for ambiguity, testability and completeness, finds conflicts and duplicates, lists what a delivery team needs that the source never says, and raises open questions to named roles.',
    inputs: ['Approved requirement set with source quotes'],
    deliverables: ['Quality scores with suggested rewrites', 'Conflict and duplicate links', 'Gap analysis', 'Open questions addressed to roles', 'Working assumptions in the RAID log'],
    promptVersion: qualityV, humanGate: 'Blocking questions are answered, or explicitly accepted as assumptions, before design starts.',
  },
  {
    stage: 'design', agentName: 'Solution designer', supportsRole: 'Solution Architect',
    purpose: 'Builds the capability map and the design: components of every kind (code, configuration, process, training, access), interfaces, data elements, source-to-target mappings, future-state flows, risks and the glossary.',
    inputs: ['Approved requirements', 'File layout', 'Current-state flow'],
    deliverables: ['Capability map', 'Component inventory', 'Interface list', 'Data dictionary entries', 'Source-to-target mappings', 'Future-state swim-lane flows', 'Design risks', 'Glossary'],
    promptVersion: designV, humanGate: 'The design is approved by the Solution Architect.',
  },
  {
    stage: 'backlog', agentName: 'Backlog builder', supportsRole: 'Product Owner and Scrum Master',
    purpose: 'Decomposes each capability into a parent epic, epics, features, stories and subtasks. Every requirement is split into the real units of work behind it (receive, validate, transform, load, acknowledge, handle errors, monitor, configure, train). Stories get given/when/then acceptance criteria and estimates, then a rule-based INVEST check.',
    inputs: ['Requirements per capability', 'Design components', 'Project level names, feature meaning and estimate scale'],
    deliverables: ['Backlog hierarchy', 'User stories with acceptance criteria', 'Story point estimates with reasoning', 'Dependencies and component links', 'INVEST findings'],
    promptVersion: backlogV, humanGate: 'The backlog is approved by the Product Owner.',
  },
  {
    stage: 'tests', agentName: 'Test designer', supportsRole: 'Test Lead',
    purpose: 'Writes positive, negative, boundary and non-functional test cases for every requirement, with concrete synthetic test data, and marks which can be automated now and which need an endpoint, a selector or a person.',
    inputs: ['Requirements in batches of about twelve', 'Stories derived from them'],
    deliverables: ['Test cases with steps and expected results', 'UAT flags', 'Automation readiness', 'Links to requirements and stories'],
    promptVersion: testsV, humanGate: 'The test set is approved by the Test Lead.',
  },
  {
    stage: 'documents', agentName: 'Specification writer', supportsRole: 'Technical Writer and Solution Architect',
    purpose: 'Drafts the technical specification section by section from the uploaded template (or a built-in outline), using only the project graph, and marks each section as carried, changed or new against the prior generation. All other documents are rendered directly from the graph.',
    inputs: ['Spec template headings and text', 'The graph slice relevant to each section'],
    deliverables: ['Technical specification sections with references', 'Carried / changed / new marks', '31 rendered document views'],
    promptVersion: techspecV, humanGate: 'Each document can be signed off by its owner.',
  },
  {
    stage: 'plan', agentName: 'Delivery planner', supportsRole: 'Delivery Manager',
    purpose: 'Sequences the approved backlog into sprints against the configured capacity and velocity, and produces the release plan, dependency map, RAID log, RACI, Scrum events and status views.',
    inputs: ['Approved backlog with estimates and dependencies', 'Sprint length, capacity and start date'],
    deliverables: ['Sprint plan', 'Release plan', 'Dependency map', 'RAID', 'RACI', 'Scrum events', 'Status report'],
    promptVersion: 'rules (no model)', humanGate: 'No gate: the plan is a view the Delivery Manager adjusts.',
  },
  {
    stage: 'jira', agentName: 'Jira publisher', supportsRole: 'Scrum Master',
    purpose: 'Exports the backlog and tests to Jira as CSV or Excel, or pushes them through the Jira API after a dry run, keeping one Jira issue per graph item and allowing a rollback.',
    inputs: ['Approved backlog and tests', 'Jira mapping and credentials'],
    deliverables: ['CSV and Excel import files', 'Dry-run plan', 'Pushed issues with links', 'Rollback'],
    promptVersion: 'rules (no model)', humanGate: 'A person confirms the dry run before anything is written to Jira.',
  },
  {
    stage: 'automation', agentName: 'Automation scaffolder', supportsRole: 'Test Automation Engineer',
    purpose: 'Generates a runnable test project from the approved test cases, honestly marking scripts that still need an endpoint, a selector or a sample file.',
    inputs: ['Approved test cases', 'Data dictionary'],
    deliverables: ['Downloadable automation project', 'Completeness manifest'],
    promptVersion: 'templates (no model)', humanGate: 'No gate.',
  },
  {
    stage: 'progress', agentName: 'Readiness tracker', supportsRole: 'Test Manager',
    purpose: 'Ingests test results, matches them to test cases and requirements, and gives a go or no-go readiness verdict against the exit criteria with the evidence behind it.',
    inputs: ['JUnit, Playwright and Cucumber reports', 'Manual results', 'Exit criteria'],
    deliverables: ['Progress dashboard', 'Readiness verdict with reasons', 'Flaky and blocked test lists'],
    promptVersion: 'rules (no model)', humanGate: 'No gate: the verdict informs the go-live decision.',
  },
];

export function agentCards(): AgentCard[] { return AGENT_CARDS; }
