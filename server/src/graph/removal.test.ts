// The removal impact: the downstream closure, parent before child, and which dependents lose their only support.
import { describe, it, expect } from 'vitest';
import { fakeCtx } from '../pipeline/testing/fake.ts';
import { listRemoved, removalImpact, removeItems, restoreItems, withRemoval } from './removal.ts';

function graph() {
  const ctx = fakeCtx();
  const p = ctx.repo.createProject({ name: 'Removal unit', key: 'RU' }, 'u');
  const n = (id: string, kind: any, data: Record<string, unknown> = {}, stage: any = 'backlog') =>
    ctx.repo.createNode(p.id, { id, kind, title: `${id} title`, data, stage, status: 'approved' }, 'Author');
  n('CAP-1', 'capability', { number: '1', level: 1, description: '' }, 'design');
  n('CAP-2', 'capability', { number: '2', level: 1, description: '' }, 'design');
  n('REQ-001', 'requirement', { statement: 'a', capabilityRef: '1' }, 'understand');
  n('REQ-002', 'requirement', { statement: 'b', capabilityRef: '1' }, 'understand');
  n('EPC-01', 'backlog', { level: 1 }); n('FEA-01', 'backlog', { level: 2 });
  n('STO-001', 'backlog', { level: 3 }); n('STO-002', 'backlog', { level: 3 }); n('TSK-001', 'backlog', { level: 4 });
  n('TC-0001', 'test', {}, 'tests'); n('DEF-01', 'defect', { state: 'open', severity: 'high', description: '', openedAt: '' }, 'progress');
  n('DEF-02', 'defect', { state: 'closed', severity: 'low', description: '', openedAt: '' }, 'progress');
  const e = (a: string, b: string, t: any) => ctx.repo.addEdge(p.id, a, b, t);
  e('REQ-002', 'CAP-2', 'derives'); // REQ-002 is also under capability 2
  e('EPC-01', 'FEA-01', 'parent'); e('FEA-01', 'STO-001', 'parent'); e('FEA-01', 'STO-002', 'parent'); e('STO-001', 'TSK-001', 'parent');
  e('REQ-001', 'STO-001', 'derives'); e('REQ-001', 'STO-002', 'derives'); e('REQ-002', 'STO-002', 'derives');
  e('TC-0001', 'STO-001', 'tests'); e('DEF-01', 'TC-0001', 'defect-of'); e('DEF-02', 'TC-0001', 'defect-of');
  e('STO-002', 'STO-001', 'depends-on');
  return { ctx, p };
}

describe('removal impact', () => {
  it('epic -> features -> stories -> tasks and tests, open defects only, parent before child', () => {
    const { ctx, p } = graph();
    const im = removalImpact(ctx.repo, ctx.db, p.id, 'EPC-01');
    expect(im.dependents.map((d) => d.id)).toEqual(['FEA-01', 'STO-001', 'STO-002', 'TSK-001', 'TC-0001', 'DEF-01']);
    expect(im.dependents.every((d) => d.soleSupport)).toBe(true);
  });
  it('requirement: a story with another requirement stays; families are counted apart', () => {
    const { ctx, p } = graph();
    const im = removalImpact(ctx.repo, ctx.db, p.id, 'REQ-001');
    const sole = Object.fromEntries(im.dependents.map((d) => [d.id, d.soleSupport]));
    // STO-001 still has its feature, but its only requirement goes: it is sole through 'derives'.
    expect(sole).toMatchObject({ 'STO-001': true, 'STO-002': false, 'TSK-001': true, 'TC-0001': true, 'DEF-01': true });
    expect(im.notes.join(' ')).toContain('1 linked item has other support and will stay');
  });
  it('capability: its requirements unless they have another capability', () => {
    const { ctx, p } = graph();
    const im = removalImpact(ctx.repo, ctx.db, p.id, 'CAP-1');
    const sole = Object.fromEntries(im.dependents.map((d) => [d.id, d.soleSupport]));
    expect(sole['REQ-001']).toBe(true);
    expect(sole['REQ-002']).toBe(false);
  });
  it('remove, list, parent removed on a kept child, restore to the previous status', () => {
    const { ctx, p } = graph();
    ctx.repo.updateNode(p.id, 'STO-002', { status: 'stale' }, 'u');
    expect(() => removeItems(ctx.repo, ctx.db, p.id, 'FEA-01', { also: ['REQ-001'] }, 'Author')).toThrow(/not linked below FEA-01/);
    const { removed } = removeItems(ctx.repo, ctx.db, p.id, 'FEA-01', { also: ['STO-002'], reason: '  not needed  ' }, 'Author');
    expect(removed.map((n) => n.id)).toEqual(['FEA-01', 'STO-002']);
    const list = listRemoved(ctx.repo, ctx.db, p.id);
    expect(list.find((r) => r.id === 'STO-002')).toMatchObject({ previousStatus: 'stale', reason: 'not needed', removedWith: ['FEA-01'] });
    const [sto1] = withRemoval(ctx.repo, ctx.db, p.id, [ctx.repo.node(p.id, 'STO-001')!]);
    expect(sto1.derived?.parentRemoved).toEqual(['FEA-01']);
    expect(() => removalImpact(ctx.repo, ctx.db, p.id, 'FEA-01')).toThrow(/already removed/);
    const back = restoreItems(ctx.repo, ctx.db, p.id, 'FEA-01', { also: ['STO-002'] }, 'Author');
    expect(back.map((n) => [n.id, n.status])).toEqual([['FEA-01', 'approved'], ['STO-002', 'stale']]);
    expect(listRemoved(ctx.repo, ctx.db, p.id)).toEqual([]);
  });
});
