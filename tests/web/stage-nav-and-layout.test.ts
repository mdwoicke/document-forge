// Pure web helpers behind the "Next stage" button, the resizable trace and the Automation file list.
import { describe, expect, it } from 'vitest';
import { STAGES, UNGATED_STAGES, nextStage } from '../../web/src/lib/stages.ts';
import { TREE_MIN, VIEWER_MIN, clampTreeWidth, splitMiddle } from '../../web/src/screens/automation/layout.ts';

describe('nextStage', () => {
  it('follows the numbered rail order', () => {
    expect(nextStage('intake')?.id).toBe('understand');
    expect(nextStage('quality')?.label).toBe('Design');
    expect(nextStage('documents')?.id).toBe('plan');
    expect(nextStage('automation')).toMatchObject({ id: 'progress', n: 11 });
  });
  it('has nothing after the last stage or for screens that are not stages', () => {
    expect(nextStage('progress')).toBeUndefined();
    expect(nextStage('change')).toBeUndefined();
    expect(nextStage('governance')).toBeUndefined();
  });
  it('every stage but the last has a next stage, and the ungated stages are the four without a gate', () => {
    for (const s of STAGES.slice(0, -1)) expect(nextStage(s.id)?.n).toBe(s.n + 1);
    expect([...UNGATED_STAGES].sort()).toEqual(['automation', 'jira', 'plan', 'progress']);
  });
});

describe('clampTreeWidth', () => {
  it('keeps room for the code preview', () => {
    expect(clampTreeWidth(900, 1000)).toBe(1000 - VIEWER_MIN);
    expect(clampTreeWidth(360, 1000)).toBe(360);
  });
  it('never goes under the minimum, even in a narrow split', () => {
    expect(clampTreeWidth(10, 1000)).toBe(TREE_MIN);
    expect(clampTreeWidth(360, 500)).toBe(TREE_MIN);
  });
});

describe('splitMiddle', () => {
  it('leaves short names whole', () => {
    expect(splitMiddle('file.steps.ts')).toEqual({ head: 'file.steps.ts', tail: '' });
  });
  it('keeps the end of a long name, extension included', () => {
    const p = splitMiddle('2-2-record-level-validation.feature');
    expect(p.head + p.tail).toBe('2-2-record-level-validation.feature');
    expect(p.tail).toBe('lidation.feature');
    expect(p.tail.endsWith('.feature')).toBe(true);
  });
});
