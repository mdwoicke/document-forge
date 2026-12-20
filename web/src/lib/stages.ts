import type { StageId, NodeKind, StageState } from '@shared/types.ts';

export interface StageMeta { id: StageId; n: number; label: string; purpose: string; key: string /* keyboard shortcut label */ }

export const STAGES: StageMeta[] = [
  { id: 'intake', n: 1, label: 'Intake', purpose: 'Read the source documents, detect their type and remove personal data.', key: 'Alt 1' },
  { id: 'understand', n: 2, label: 'Understand', purpose: 'Turn the source into atomic, cited requirements.', key: 'Alt 2' },
  { id: 'quality', n: 3, label: 'Quality gate', purpose: 'Score requirements, find conflicts and gaps, and ask the right people.', key: 'Alt 3' },
  { id: 'design', n: 4, label: 'Design', purpose: 'Capability map, components, interfaces, data and flows.', key: 'Alt 4' },
  { id: 'backlog', n: 5, label: 'Backlog', purpose: 'Epics, features, stories and sub-tasks with acceptance criteria.', key: 'Alt 5' },
  { id: 'tests', n: 6, label: 'Test cases', purpose: 'Positive, negative, boundary and non-functional cases.', key: 'Alt 6' },
  { id: 'documents', n: 7, label: 'Documents', purpose: 'Every delivery document, rendered from the graph.', key: 'Alt 7' },
  { id: 'plan', n: 8, label: 'Plan', purpose: 'Sprints, release plan, RAID and RACI.', key: 'Alt 8' },
  { id: 'jira', n: 9, label: 'Jira', purpose: 'Export, dry-run, push and roll back.', key: 'Alt 9' },
  { id: 'automation', n: 10, label: 'Automation', purpose: 'A runnable test project generated from the graph.', key: 'Alt 0' },
  { id: 'progress', n: 11, label: 'Test progress', purpose: 'Results, readiness and the release verdict.', key: 'Alt -' },
];
export const stageMeta = (id: string) => STAGES.find((s) => s.id === id);
/** The stage after this one in the numbered rail order; undefined for the last stage and for non-stage screens. */
export const nextStage = (id: string): StageMeta | undefined => { const i = STAGES.findIndex((s) => s.id === id); return i < 0 ? undefined : STAGES[i + 1]; };
/** Stages that have no approval gate; they get a plain "Next" bar at the bottom instead. */
export const UNGATED_STAGES: readonly StageId[] = ['plan', 'jira', 'automation', 'progress'];

export const STATE_WORD: Record<StageState, string> = {
  locked: 'Locked', ready: 'Ready', running: 'Running', 'awaiting-approval': 'Awaiting approval', approved: 'Approved', stale: 'Stale', error: 'Error',
};

/** Which stage screen owns a node kind (used by lineage chips and the palette to navigate). */
export function stageOfKind(kind: NodeKind | 'sentence' | 'jira' | 'result'): StageId | 'change' {
  switch (kind) {
    case 'requirement': return 'understand';
    case 'question': return 'quality';
    case 'capability': case 'component': case 'interface': case 'data-element': case 'mapping': case 'flow': case 'term': case 'risk': return 'design';
    case 'backlog': return 'backlog';
    case 'test': return 'tests';
    case 'section': return 'documents';
    case 'jira': return 'jira';
    case 'result': case 'defect': return 'progress';
    default: return 'intake';
  }
}

export const sentenceLabel = (sentenceId: string) => `S-${sentenceId.split(':').pop()}`;
