// Regression: atomic parts of one compound source requirement share its sourceRef and must not be merged.
import { describe, it, expect } from 'vitest';
import type { RequirementData } from '../../../shared/types.ts';
import { approveStage, runStage, waitForRun } from './engine.ts';
import { fakeCtx, fakeHub } from './testing/fake.ts';
import { label, setupProject } from './testing/fixture.ts';
import type { ExtractOutput } from './stages/extract.ts';

const item = (statement: string, cites: string[], sourceRef: string | null): ExtractOutput['requirements'][number] => ({
  statement, cites, type: 'functional', priority: 'must', capabilityRef: null, sourceRef, actor: 'Enrollment Hub', confidence: 'high',
});

async function extractWith(outputs: Record<string, unknown>) {
  const ctx = fakeCtx();
  const pid = setupProject(ctx.repo).id;
  approveStage(ctx, pid, 'intake', 'u');
  const r = runStage(ctx, fakeHub(outputs), pid, 'understand', 'u-author');
  const done = (await waitForRun(r.id))!;
  expect(done.status, done.error).toBe('succeeded');
  return ctx.repo.nodes<RequirementData>(pid, { kind: 'requirement' });
}

describe('extract apply: compound requirements', () => {
  it('keeps every atomic part of one source requirement when they share its sourceRef', async () => {
    const s = label('one business day');
    const reqs = await extractWith({
      extract: { requirements: [
        item('The Enrollment Hub shall receive each eligibility file and log its arrival time.', [s], 'BR-027'),
        item('The Enrollment Hub shall validate each eligibility file within one business day of receipt.', [s], 'BR-027'),
        item('The Enrollment Hub shall load the valid records of each file within one business day of receipt.', [s], 'BR-027'),
      ] },
    });
    expect(reqs.filter((r) => r.data.sourceRef === 'BR-027')).toHaveLength(3);
  });

  it('still merges an identical statement repeated in the same chunk', async () => {
    const s = label('one business day');
    const text = 'The Enrollment Hub shall process eligibility updates within one business day of receipt.';
    const reqs = await extractWith({ extract: { requirements: [item(text, [s], null), item(text, [s], null)] } });
    expect(reqs).toHaveLength(1);
  });
});
