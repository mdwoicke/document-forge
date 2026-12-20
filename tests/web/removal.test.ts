// The Remove dialog's logic (pre-ticking, the confirm wording, the per-item calls and the Undo) and the
// Removed items table (kind filter, what Restore offers), plus the offline mock's removal routes.
import { beforeAll, describe, expect, it } from 'vitest';
import type { GraphNode, RemovalImpact, RemovedItem } from '../../shared/types.ts';
import {
  combineImpacts, confirmLabel, dependentReason, filterRemoved, flagWarnings, initialTicks, kindWord, planRemoval, removedKinds, removedMessage, restoredMessage,
  restoreLabel, restoreOffer, runRemoval, runUndo, type RemovalApi,
} from '../../web/src/lib/removal.ts';

const req12: RemovalImpact = {
  item: { id: 'REQ-012', kind: 'requirement', title: 'Hold a file when more than 5 percent of records fail', humanEdited: true },
  dependents: [
    { id: 'STO-014', kind: 'backlog', title: 'Hold the file', relation: 'drawn from it', soleSupport: true },
    { id: 'TC-0041', kind: 'test', title: 'A file with 6 percent bad records is held', relation: 'tests it', soleSupport: true, hasResults: true },
    { id: 'STO-015', kind: 'backlog', title: 'Tell operations', relation: 'drawn from it', soleSupport: false, jiraKey: 'HEFI-88' },
  ],
  notes: ['1 linked item has other support and will stay unless you tick it.'],
};
const req13: RemovalImpact = {
  item: { id: 'REQ-013', kind: 'requirement', title: 'Email operations' },
  dependents: [
    { id: 'STO-015', kind: 'backlog', title: 'Tell operations', relation: 'drawn from it', soleSupport: true },
    { id: 'REQ-012', kind: 'requirement', title: 'listed because it is linked', relation: 'linked', soleSupport: false },
    { id: 'TC-0050', kind: 'test', title: 'Email sent', relation: 'tests it', soleSupport: false },
  ],
  notes: ['1 linked item has other support and will stay unless you tick it.'],
};

describe('the Remove dialog: what starts ticked', () => {
  it('ticks only the dependents with no other support', () => {
    const c = combineImpacts([req12]);
    expect([...initialTicks(c)]).toEqual(['STO-014', 'TC-0041']);
    expect(c.dependents.map((d) => d.root)).toEqual(['REQ-012', 'REQ-012', 'REQ-012']);
  });
  it('merges several items: each dependent once, the selected items left out, sole support in any impact', () => {
    const c = combineImpacts([req12, req13]);
    expect(c.items.map((i) => i.id)).toEqual(['REQ-012', 'REQ-013']);
    expect(c.dependents.map((d) => d.id)).toEqual(['STO-014', 'TC-0041', 'STO-015', 'TC-0050']);
    // STO-015 stays under REQ-012 (listed there first) but is sole-supported once REQ-013 goes too
    const sto15 = c.dependents.find((d) => d.id === 'STO-015')!;
    expect(sto15.root).toBe('REQ-012');
    expect(sto15.soleSupport).toBe(true);
    expect([...initialTicks(c)]).toEqual(['STO-014', 'TC-0041', 'STO-015']);
    expect(c.notes).toEqual(['1 linked item has other support and will stay unless you tick it.']);
  });
  it('explains each dependent in plain words', () => {
    const c = combineImpacts([req12]);
    expect(dependentReason(c.dependents[0])).toBe('STO-014 is supported only by REQ-012 (drawn from it).');
    expect(dependentReason(c.dependents[2])).toBe('Also linked (drawn from it), will stay.');
  });
  it('warns about Jira, results and a person\'s edits', () => {
    expect(flagWarnings(req12.item)).toEqual(['REQ-012 was edited by a person.']);
    expect(flagWarnings(req12.dependents[1])).toEqual(['TC-0041 has test results. They stay in the history.']);
    expect(flagWarnings(req12.dependents[2])[0]).toBe('STO-015 was pushed to Jira as HEFI-88. This stays in Jira. Remove it there, or use Jira rollback.');
  });
});

describe('the Remove dialog: the confirm button names the counts', () => {
  it('names the kind and the linked items', () => {
    expect(confirmLabel([req12.item], 3)).toBe('Remove 1 requirement and 3 linked items');
    expect(confirmLabel([req12.item], 1)).toBe('Remove 1 requirement and 1 linked item');
    expect(confirmLabel([req12.item], 0)).toBe('Remove 1 requirement');
    expect(confirmLabel([req12.item, req13.item], 2)).toBe('Remove 2 requirements and 2 linked items');
  });
  it('names backlog items by their level and mixed kinds as items', () => {
    expect(confirmLabel([{ id: 'STO-014', kind: 'backlog' }], 1)).toBe('Remove 1 story and 1 linked item');
    expect(confirmLabel([{ id: 'EPI-01', kind: 'backlog' }], 0)).toBe('Remove 1 epic');
    expect(confirmLabel([{ id: 'STO-014', kind: 'backlog' }, { id: 'FEA-02', kind: 'backlog' }], 0)).toBe('Remove 2 items');
    expect(confirmLabel([{ id: 'TC-1', kind: 'test' }, { id: 'REQ-1', kind: 'requirement' }], 4)).toBe('Remove 2 items and 4 linked items');
    expect(kindWord('data-element', 'DE-1', 2)).toBe('data elements');
    expect(kindWord('backlog', 'SUB-001')).toBe('task');
  });
  it('words the toast after a removal', () => {
    expect(removedMessage(['REQ-012'], ['REQ-012', 'STO-014', 'TC-0041'])).toBe('REQ-012 and 2 linked items removed. They stay in the history and can be restored.');
    expect(removedMessage(['Q-04'], ['Q-04'])).toBe('Q-04 removed. It stays in the history and can be restored.');
    expect(restoredMessage(['REQ-012'], ['REQ-012', 'STO-014', 'TC-0041'])).toBe('REQ-012 and 2 linked items restored.');
  });
});

/** A fake API that records its calls. */
function fakeApi() {
  const calls: string[] = [];
  const node = (id: string) => ({ id }) as GraphNode;
  const api: RemovalApi = {
    removal: async (_p, id) => (id === 'REQ-012' ? req12 : req13),
    remove: async (_p, id, body) => { calls.push(`remove ${id} also=${(body.also ?? []).join(',')} reason=${body.reason ?? ''}`); return { removed: [id, ...(body.also ?? [])].map(node) }; },
    restore: async (_p, id, body) => { calls.push(`restore ${id} also=${(body.also ?? []).join(',')}`); return { restored: [id, ...(body.also ?? [])].map(node) }; },
  };
  return { api, calls };
}

describe('the Remove dialog: the calls and the Undo', () => {
  it('sends each ticked dependent once, with the selected item whose impact listed it', () => {
    const c = combineImpacts([req12, req13]);
    const ticks = initialTicks(c); ticks.add('TC-0050'); ticks.delete('TC-0041');
    expect(planRemoval(c, ticks)).toEqual([{ id: 'REQ-012', also: ['STO-014', 'STO-015'] }, { id: 'REQ-013', also: ['TC-0050'] }]);
  });
  it('removes, then Undo restores exactly the same ids', async () => {
    const { api, calls } = fakeApi();
    const c = combineImpacts([req12]);
    const out = await runRemoval(api, 'VEEF', planRemoval(c, initialTicks(c)), '  duplicate of REQ-014 ');
    expect(out.removed).toEqual(['REQ-012', 'STO-014', 'TC-0041']);
    const back = await runUndo(api, 'VEEF', out);
    expect(back).toEqual(out.removed);
    expect(calls).toEqual(['remove REQ-012 also=STO-014,TC-0041 reason=duplicate of REQ-014', 'restore REQ-012 also=STO-014,TC-0041']);
  });
  it('keeps a partial bulk removal undoable when a later call fails', async () => {
    const { api, calls } = fakeApi();
    const failing: RemovalApi = { ...api, remove: async (p, id, body) => { if (id === 'REQ-013') throw new Error('REQ-013 is already removed.'); return api.remove(p, id, body); } };
    const out = await runRemoval(failing, 'VEEF', [{ id: 'REQ-012', also: ['STO-014'] }, { id: 'REQ-013', also: [] }]);
    expect(out.removed).toEqual(['REQ-012', 'STO-014']);
    expect(out.failed?.id).toBe('REQ-013');
    await runUndo(api, 'VEEF', out);
    expect(calls).toEqual(['remove REQ-012 also=STO-014 reason=', 'restore REQ-012 also=STO-014']);
  });
  it('Undo still puts back the linked items when the main item was already restored elsewhere', async () => {
    const { api, calls } = fakeApi();
    const restoredOnce: RemovalApi = { ...api, restore: async (p, id, body) => { if (id === 'REQ-012') throw new Error('REQ-012 is not removed.'); return api.restore(p, id, body); } };
    const back = await runUndo(restoredOnce, 'VEEF', { calls: [{ id: 'REQ-012', removed: ['REQ-012', 'STO-014', 'TC-0041'] }], removed: ['REQ-012', 'STO-014', 'TC-0041'] });
    expect(back).toEqual(['STO-014', 'TC-0041']);
    expect(calls).toEqual(['restore STO-014 also=', 'restore TC-0041 also=']);
  });
  it('throws when the first call fails, so the dialog shows the error', async () => {
    const { api } = fakeApi();
    const failing: RemovalApi = { ...api, remove: async () => { throw new Error('no'); } };
    await expect(runRemoval(failing, 'VEEF', [{ id: 'Q-04', also: [] }])).rejects.toThrow('no');
  });
  it('sends no reason and no also when there are none', async () => {
    const { api, calls } = fakeApi();
    await runRemoval(api, 'VEEF', [{ id: 'Q-04', also: [] }], '   ');
    expect(calls).toEqual(['remove Q-04 also= reason=']);
  });
});

const rows: RemovedItem[] = [
  { id: 'REQ-012', kind: 'requirement', title: 'Hold a file', removedBy: 'Priya Raman', removedAt: '2026-12-14T10:00:00Z', reason: 'Duplicate', removedWith: ['STO-014', 'TC-0041'], previousStatus: 'approved' },
  { id: 'STO-014', kind: 'backlog', title: 'Hold the file', removedBy: 'Priya Raman', removedAt: '2026-12-14T10:00:00Z', reason: 'Duplicate', removedWith: ['REQ-012', 'TC-0041'], previousStatus: 'draft' },
  { id: 'TC-0041', kind: 'test', title: 'A held file', removedBy: 'Priya Raman', removedAt: '2026-12-14T10:00:00Z', removedWith: ['REQ-012', 'STO-014'], previousStatus: 'approved' },
  { id: 'Q-04', kind: 'question', title: 'Who gets the email?', removedBy: 'Dana Whitfield', removedAt: '2026-12-13T09:00:00Z', removedWith: [], previousStatus: 'draft' },
];

describe('Removed items table', () => {
  it('filters by kind and by text', () => {
    expect(filterRemoved(rows, 'backlog').map((r) => r.id)).toEqual(['STO-014']);
    expect(filterRemoved(rows, '').length).toBe(4);
    expect(filterRemoved(rows, '', 'duplicate').map((r) => r.id)).toEqual(['REQ-012', 'STO-014']);
    expect(filterRemoved(rows, 'question', 'email').map((r) => r.id)).toEqual(['Q-04']);
  });
  it('lists the kinds present in a stable order', () => {
    expect(removedKinds(rows)).toEqual(['requirement', 'backlog', 'test', 'question']);
  });
  it('offers the items removed in the same action that are still removed', () => {
    expect(restoreOffer(rows[0], rows).map((r) => r.id)).toEqual(['STO-014', 'TC-0041']);
    expect(restoreOffer(rows[1], rows).map((r) => r.id).sort()).toEqual(['REQ-012', 'TC-0041']);
    // TC-0041 already restored: it is no longer offered
    expect(restoreOffer(rows[0], rows.filter((r) => r.id !== 'TC-0041')).map((r) => r.id)).toEqual(['STO-014']);
    expect(restoreOffer(rows[3], rows)).toEqual([]);
    expect(restoreLabel('REQ-012', 2)).toBe('Restore REQ-012 and 2 items');
    expect(restoreLabel('Q-04', 0)).toBe('Restore Q-04');
  });
});

describe('the offline mock supports removal', () => {
  type Mock = typeof import('../../web/src/api/mock.ts');
  let mock: Mock;
  const call = (method: 'GET' | 'POST' | 'DELETE' | 'PATCH', path: string, body?: unknown) => mock.mockFetch({ method, path, query: new URLSearchParams(), body });
  beforeAll(async () => {
    const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 }; };
    const g = globalThis as Record<string, unknown>;
    g.localStorage ??= store(); g.sessionStorage ??= store();
    (g.sessionStorage as Storage).setItem('forge.mock.user', 'u-author');
    mock = await import('../../web/src/api/mock.ts');
  });
  it('previews, removes with the ticked dependents, lists, and restores', async () => {
    const reqs = await call('GET', '/projects/HEFI/nodes') as GraphNode[];
    const target = reqs.find((n) => n.kind === 'requirement')!;
    const imp = await call('GET', `/projects/HEFI/nodes/${target.id}/removal`) as RemovalImpact;
    expect(imp.item.id).toBe(target.id);
    const also = imp.dependents.filter((d) => d.soleSupport).map((d) => d.id);
    const out = await call('DELETE', `/projects/HEFI/nodes/${target.id}`, { reason: 'Test removal', also }) as { removed: GraphNode[] };
    expect(out.removed.map((n) => n.id)).toEqual([target.id, ...also]);
    const after = await call('GET', '/projects/HEFI/nodes') as GraphNode[];
    expect(after.some((n) => n.id === target.id)).toBe(false);
    const removed = await call('GET', '/projects/HEFI/removed') as RemovedItem[];
    expect(removed.find((r) => r.id === target.id)).toMatchObject({ reason: 'Test removal', removedBy: 'Priya Raman', removedWith: also });
    await expect(call('DELETE', `/projects/HEFI/nodes/${target.id}`)).rejects.toMatchObject({ code: 'conflict' });
    const back = await call('POST', `/projects/HEFI/nodes/${target.id}/restore`, { also }) as { restored: GraphNode[] };
    expect(back.restored.map((n) => n.id)).toEqual([target.id, ...also]);
    expect(((await call('GET', '/projects/HEFI/removed')) as RemovedItem[]).length).toBe(0);
  });
  it('refuses an also id that does not depend on the item', async () => {
    const reqs = await call('GET', '/projects/HEFI/nodes') as GraphNode[];
    const [a, b] = reqs.filter((n) => n.kind === 'requirement');
    await expect(call('DELETE', `/projects/HEFI/nodes/${a.id}`, { also: [b.id] })).rejects.toMatchObject({ code: 'invalid' });
  });
});
