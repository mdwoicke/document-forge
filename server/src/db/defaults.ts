import type { ProjectSettings, StageId, NodeKind } from '../../../shared/types.ts';

/** The eleven pipeline stages, in order (SPEC section 6). */
export const STAGES: { stage: StageId; n: number; label: string }[] = [
  { stage: 'intake', n: 1, label: 'Intake' },
  { stage: 'understand', n: 2, label: 'Understand' },
  { stage: 'quality', n: 3, label: 'Quality gate' },
  { stage: 'design', n: 4, label: 'Design' },
  { stage: 'backlog', n: 5, label: 'Backlog' },
  { stage: 'tests', n: 6, label: 'Test cases' },
  { stage: 'documents', n: 7, label: 'Documents' },
  { stage: 'plan', n: 8, label: 'Plan' },
  { stage: 'jira', n: 9, label: 'Jira' },
  { stage: 'automation', n: 10, label: 'Automation' },
  { stage: 'progress', n: 11, label: 'Test progress' },
];
export const STAGE_IDS = STAGES.map((s) => s.stage);
export function isStageId(s: unknown): s is StageId {
  return typeof s === 'string' && (STAGE_IDS as string[]).includes(s);
}

/** ISO date (yyyy-mm-dd) of the next Monday after `from`. */
export function nextMonday(from = new Date()): string {
  const d = new Date(Date.UTC(from.getFullYear(), from.getMonth(), from.getDate()));
  const day = d.getUTCDay(); // 0 sunday
  const add = ((8 - day) % 7) || 7;
  d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
}

export function defaultProjectSettings(): ProjectSettings {
  return {
    levelNames: { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
    featureMeaning: 'sub-capability',
    raidLabel: 'RAID',
    sprintLengthDays: 10,
    teamCapacityPerSprint: 40,
    velocityAssumption: 34,
    sprintStartDate: nextMonday(),
    estimateScale: 'fibonacci',
    exitCriteria: {
      minExecutedPct: 95,
      minPassPct: 95,
      maxOpenCritical: 0,
      maxOpenHigh: 2,
      requireAllMustHaveCovered: true,
      maxFlaky: 3,
    },
  };
}

/** Merge a partial settings patch over existing settings (nested objects merged one level deep). */
export function mergeSettings(base: ProjectSettings, patch: Partial<ProjectSettings> | undefined): ProjectSettings {
  if (!patch) return base;
  const out: ProjectSettings = { ...base, ...patch };
  if (patch.levelNames) out.levelNames = { ...base.levelNames, ...patch.levelNames };
  if (patch.exitCriteria) out.exitCriteria = { ...base.exitCriteria, ...patch.exitCriteria };
  if (patch.jira && base.jira) out.jira = { ...base.jira, ...patch.jira };
  return out;
}

/** Display-key prefix and zero padding per node kind (SPEC section 5). Backlog, capability and section are special. */
export const ID_FORMAT: Record<Exclude<NodeKind, 'backlog' | 'capability' | 'section'>, { prefix: string; pad: number }> = {
  requirement: { prefix: 'REQ', pad: 3 },
  component: { prefix: 'CMP', pad: 2 },
  test: { prefix: 'TC', pad: 4 },
  risk: { prefix: 'RSK', pad: 2 },
  question: { prefix: 'Q', pad: 2 },
  interface: { prefix: 'IF', pad: 2 },
  'data-element': { prefix: 'DE', pad: 3 },
  mapping: { prefix: 'MAP', pad: 3 },
  flow: { prefix: 'FLW', pad: 2 },
  term: { prefix: 'TRM', pad: 2 },
  defect: { prefix: 'DEF', pad: 2 },
};
export const BACKLOG_FORMAT: Record<number, { prefix: string; pad: number }> = {
  0: { prefix: 'EPI', pad: 2 },
  1: { prefix: 'EPI', pad: 2 },
  2: { prefix: 'FEA', pad: 2 },
  3: { prefix: 'STO', pad: 3 },
  4: { prefix: 'SUB', pad: 3 },
};

export const NODE_KINDS: NodeKind[] = [
  'requirement', 'capability', 'backlog', 'component', 'test', 'risk', 'question',
  'interface', 'data-element', 'mapping', 'flow', 'term', 'section', 'defect',
];
export const EDGE_TYPES = ['derives', 'parent', 'implements', 'verifies', 'tests', 'depends-on', 'raises', 'conflicts', 'duplicates', 'defect-of'] as const;
