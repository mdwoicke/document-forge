// Stage statuses live on the project store (they are loaded with the project); this module gives
// screens a focused import for stage reads and gate actions.
import type { StageId, StageStatus } from '@shared/types.ts';
import { useProject, useStage } from './project.ts';
import { STAGES } from '../lib/stages.ts';

export { useStage };
export const approveStage = (stage: StageId, body?: Parameters<ReturnType<typeof useProject.getState>['approve']>[1]) => useProject.getState().approve(stage, body);
export const sendBackStage = (stage: StageId) => useProject.getState().sendBack(stage);
export const refreshStages = () => useProject.getState().refreshStages();

/** The earliest stage before `id` that is not approved: the reason a stage is locked. */
export function blockingStage(stages: StageStatus[], id: StageId): StageStatus | undefined {
  const order = STAGES.map((s) => s.id);
  const i = order.indexOf(id);
  return stages.filter((s) => order.indexOf(s.stage) < i && s.state !== 'approved').sort((a, b) => a.n - b.n)[0];
}
