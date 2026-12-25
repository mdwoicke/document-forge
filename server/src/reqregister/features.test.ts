// The feature writes (server/src/reqregister/features.ts, design 5.1 and 5.3) on the synthetic register without HTTP:
// ids at any capability depth and never reused, one feature per row, only Dev rows in scope, anchors, merge, split,
// sign-off, stale revisions, confirming proposals the person saw, the counts, and audit entries without typed words.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proposeFeatures } from '../../../shared/reqregister-group.ts';
import { registerFixture, rid, seedRegister, type RegisterFixture } from './fixture.ts';
import {
  FeatureError, changeRows, confirmProposals, createFeature, deleteFeature, featuresPage, mergeFeatures, nextSeq, patchFeature,
  setSignoff, splitFeature, type FeatureActor,
} from './features.ts';
import { getRev, loadRegister, removeRegisterData } from './store.ts';
import type { AuditEntry } from '../../../shared/types.ts';

const AUTHOR: FeatureActor = { userId: 'u-author', userName: 'Author Person', role: 'author' };
const REVIEWER: FeatureActor = { userId: 'u-rev', role: 'reviewer' };
let fx: RegisterFixture;
beforeEach(async () => { fx = registerFixture(); await seedRegister(fx.ctx, fx.pid); }, 60_000);
afterEach(() => fx.close());

const refused = (fn: () => unknown, code: string, words: RegExp) => {
  try { fn(); } catch (e) {
    expect(e).toBeInstanceOf(FeatureError);
    expect((e as FeatureError).code).toBe(code);
    expect((e as Error).message).toMatch(words);
    return;
  }
  throw new Error('expected a refusal');
};
const audit = () => fx.ctx.db.prepare("select action, target, detail from audit where project_id = ? and action like 'register.feature%' order by rowid").all(fx.pid) as unknown as Pick<AuditEntry, 'action' | 'target' | 'detail'>[];
const proposals = () => { const r = loadRegister(fx.ctx.db, fx.pid); return proposeFeatures({ rows: r.rows, capabilities: r.capabilityIndex, flows: r.flows, featureByRow: r.featureByRow }); };

describe('making a feature', () => {
  it('takes the deepest common capability as its anchor and numbers it at that anchor', () => {
    const rev0 = getRev(fx.ctx.db, fx.pid);
    const a = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Unified enrollment intake', rowIds: [rid(1), rid(2), rid(3)] });
    expect(a.value).toMatchObject({ id: 'F-1.1.1-01', anchor: '1.1.1', seq: 1, rowIds: [rid(1), rid(2), rid(3)], signoff: 'not-sent', size: '', wave: null, ownerRole: '', rev: 1 });
    expect(a.rev).toBe(rev0 + 1);
    const b = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Capture', rowIds: [rid(5), rid(6)] });
    expect(b.value.id).toBe('F-1.1.1.1-01');
    // rows 1 (1.1.1) and 7 (1.1.2): 1.1
    const c = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Wide', rowIds: [rid(7), rid(8)], anchor: '1.1' });
    expect(c.value.id).toBe('F-1.1-01');
    expect(createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Next at 1.1', rowIds: [rid(12)], anchor: '1.1' }).value.id).toBe('F-1.1-02');
  });
  it('refuses with plain sentences', () => {
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(9)] }), 'invalid', /R-0009 is not a Dev row \(its Solution is "config"\)/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(57)] }), 'invalid', /Solution is blank/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(16)] }), 'invalid', /under 1\.2\.2, which is descoped/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(18)] }), 'invalid', /under 1\.3, which is descoped/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(40)] }), 'invalid', /not on the capability map/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(62)] }), 'invalid', /has no capability/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(1), rid(20)] }), 'invalid', /no capability in common at level 2/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(1), rid(7)], anchor: '1.1.1' }), 'invalid', /R-0007 sits under 1\.1\.2, which is not at or under 1\.1\.1/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(1)], anchor: '1' }), 'invalid', /level 1/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: [rid(1)], anchor: '1.3' }), 'invalid', /descoped/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: '   ', rowIds: [rid(1)] }), 'invalid', /Give the feature a name/);
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'x', rowIds: ['R-9999'] }), 'not-found', /R-9999/);
    expect(loadRegister(fx.ctx.db, fx.pid).features).toEqual([]);
    expect(audit()).toEqual([]);
  });
  it('a row is in one feature at most', () => {
    createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'A', rowIds: [rid(1), rid(2)] });
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'B', rowIds: [rid(2), rid(3)] }), 'conflict', /R-0002 is already in feature F-1\.1\.1-01/);
  });
  it('from a proposal the person saw, and refused when that proposal changed', () => {
    const p = proposals().find((x) => x.rule === 'tech-item' && x.rowIds.includes(rid(22)))!;
    const made = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Credentialing database', rowIds: p.rowIds, fromProposal: p.key });
    expect(made.value.anchor).toBe('2.1.1.1');
    refused(() => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Again', rowIds: p.rowIds, fromProposal: p.key }), 'conflict', /changed after you saw it/);
  });
});

describe('ids are never reused', () => {
  it('after a delete, a merge, and even after the register was removed', async () => {
    const a = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'A', rowIds: [rid(41)] }).value;
    const b = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'B', rowIds: [rid(42)] }).value;
    expect([a.id, b.id]).toEqual(['F-3.1.1-01', 'F-3.1.1-02']);
    deleteFeature(fx.ctx, fx.pid, AUTHOR, b.id);
    const c = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'C', rowIds: [rid(43)] }).value;
    expect(c.id).toBe('F-3.1.1-03');
    mergeFeatures(fx.ctx, fx.pid, AUTHOR, a.id, [c.id]);
    expect(createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'D', rowIds: [rid(44)] }).value.id).toBe('F-3.1.1-04');
    removeRegisterData(fx.ctx.db, fx.pid);
    await seedRegister(fx.ctx, fx.pid);
    expect(nextSeq(fx.ctx.db, fx.pid, '3.1.1')).toBe(5);
    // row ids are never reused either: the 45th row of the new import is R-0107 (62 + 45), not R-0045
    expect(createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'E', rowIds: [rid(62 + 45)] }).value.id).toBe('F-3.1.1-05');
    expect(nextSeq(fx.ctx.db, fx.pid, '3.1')).toBe(1);
  });
});

describe('changing a feature', () => {
  it('rename, size, wave and owner with the feature revision; a stale revision changes nothing', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'A', rowIds: [rid(13), rid(14)] }).value;
    const r = patchFeature(fx.ctx, fx.pid, AUTHOR, f.id, { name: 'ID card file', size: 'M', wave: 1, ownerRole: 'Member services product owner' }, f.rev);
    expect(r.value).toMatchObject({ name: 'ID card file', size: 'M', wave: 1, ownerRole: 'Member services product owner', rev: 2 });
    refused(() => patchFeature(fx.ctx, fx.pid, AUTHOR, f.id, { name: 'Old page' }, f.rev), 'conflict', /changed after you opened it/);
    const cleared = patchFeature(fx.ctx, fx.pid, AUTHOR, f.id, { size: '', wave: null, ownerRole: '' }, 2).value;
    expect(cleared).toMatchObject({ size: '', wave: null, ownerRole: '', rev: 3 });
    // nothing to change: no new revision, no audit entry
    const before = { rev: getRev(fx.ctx.db, fx.pid), audit: audit().length };
    expect(patchFeature(fx.ctx, fx.pid, AUTHOR, f.id, { size: '' }, 3).value.rev).toBe(3);
    expect({ rev: getRev(fx.ctx.db, fx.pid), audit: audit().length }).toEqual(before);
    refused(() => patchFeature(fx.ctx, fx.pid, AUTHOR, f.id, { size: 'XXL' }, 3), 'invalid', /size is one of XS, S, M, L, XL/);
    refused(() => patchFeature(fx.ctx, fx.pid, AUTHOR, f.id, { wave: 1.5 }, 3), 'invalid', /whole number/);
    refused(() => patchFeature(fx.ctx, fx.pid, AUTHOR, f.id, { ownerRole: 'Marisol Okafor' }, 3), 'invalid', /reads like a person's name/);
    refused(() => patchFeature(fx.ctx, fx.pid, AUTHOR, 'F-9.9-01', { size: 'S' }, 1), 'not-found', /no feature F-9\.9-01/);
  });
  it('removes a row and adds it back; refuses a row outside the anchor, a non-Dev row and a row in another feature', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Intake', rowIds: [rid(1), rid(2), rid(3)] }).value;
    const less = changeRows(fx.ctx, fx.pid, AUTHOR, f.id, [], [rid(3)], f.rev).value;
    expect(less.rowIds).toEqual([rid(1), rid(2)]);
    expect(changeRows(fx.ctx, fx.pid, AUTHOR, f.id, [rid(3)], []).value.rowIds).toEqual([rid(1), rid(2), rid(3)]);
    refused(() => changeRows(fx.ctx, fx.pid, AUTHOR, f.id, [rid(7)], []), 'invalid', /R-0007 sits under 1\.1\.2, which is not at or under 1\.1\.1/);
    refused(() => changeRows(fx.ctx, fx.pid, AUTHOR, f.id, [rid(4)], []), 'invalid', /not a Dev row/);
    const g = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Capture', rowIds: [rid(5)] }).value;
    refused(() => changeRows(fx.ctx, fx.pid, AUTHOR, f.id, [g.rowIds[0]], []), 'conflict', /R-0005 is already in feature F-1\.1\.1\.1-01/);
    refused(() => changeRows(fx.ctx, fx.pid, AUTHOR, f.id, [], [rid(5)]), 'invalid', /not in F-1\.1\.1-01: R-0005/);
    refused(() => changeRows(fx.ctx, fx.pid, AUTHOR, f.id, [], [rid(1)], 1), 'conflict', /changed after you opened it/);
  });
  it('merge keeps one id and moves the rows; refuses when a row would sit outside the kept anchor', () => {
    const wide = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Wide', rowIds: [rid(7)], anchor: '1.1' }).value;
    const narrow = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Narrow', rowIds: [rid(1), rid(2)] }).value;
    refused(() => mergeFeatures(fx.ctx, fx.pid, AUTHOR, narrow.id, [wide.id]), 'invalid', /R-0007 sits under 1\.1\.2, which is not at or under 1\.1\.1/);
    const m = mergeFeatures(fx.ctx, fx.pid, AUTHOR, wide.id, [narrow.id]).value;
    expect(m).toMatchObject({ id: 'F-1.1-01', rowIds: [rid(1), rid(2), rid(7)] });
    expect(loadRegister(fx.ctx.db, fx.pid).features.map((x) => x.id)).toEqual(['F-1.1-01']);
    refused(() => mergeFeatures(fx.ctx, fx.pid, AUTHOR, wide.id, [wide.id]), 'invalid', /at least one other feature/);
  });
  it('split makes a new feature at the deepest common capability of the chosen rows', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Enrollment', rowIds: [rid(1), rid(2), rid(5), rid(7)], anchor: '1.1' }).value;
    const s = splitFeature(fx.ctx, fx.pid, AUTHOR, f.id, [rid(5)], 'Paper capture', f.rev).value;
    expect(s).toMatchObject({ id: 'F-1.1.1.1-01', anchor: '1.1.1.1', name: 'Paper capture', rowIds: [rid(5)] });
    const after = loadRegister(fx.ctx.db, fx.pid).features.find((x) => x.id === f.id)!;
    expect(after.rowIds).toEqual([rid(1), rid(2), rid(7)]);
    expect(after.rev).toBe(2);
    refused(() => splitFeature(fx.ctx, fx.pid, AUTHOR, f.id, [rid(1), rid(2), rid(7)], 'All'), 'invalid', /Leave at least one row/);
    refused(() => splitFeature(fx.ctx, fx.pid, AUTHOR, f.id, [rid(9)], 'x'), 'invalid', /not in F-1\.1-01/);
    refused(() => splitFeature(fx.ctx, fx.pid, AUTHOR, f.id, [rid(1)], ''), 'invalid', /Give the feature a name/);
  });
  it('records the sign-off state a person set, with the role and the date', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'A', rowIds: [rid(20), rid(21)] }).value;
    const s = setSignoff(fx.ctx, fx.pid, REVIEWER, f.id, 'signed-off', f.rev).value;
    expect(s).toMatchObject({ signoff: 'signed-off', signoffSetByRole: 'reviewer' });
    expect(s.signoffSetAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    refused(() => setSignoff(fx.ctx, fx.pid, REVIEWER, f.id, 'approved'), 'invalid', /Not sent, Sent for sign-off, Signed off, Changes asked/);
  });
  it('delete unlinks the rows', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'A', rowIds: [rid(20), rid(21)] }).value;
    deleteFeature(fx.ctx, fx.pid, AUTHOR, f.id, f.rev);
    const reg = loadRegister(fx.ctx.db, fx.pid);
    expect(reg.features).toEqual([]);
    expect(reg.featureByRow.size).toBe(0);
    refused(() => deleteFeature(fx.ctx, fx.pid, AUTHOR, f.id), 'not-found', /no feature/);
  });
});

describe('confirming the proposals a person saw', () => {
  it('confirms only keys that still exist unchanged, and skips sub-groups whose rows a confirmed one took', () => {
    const all = proposals();
    const on311 = all.filter((p) => p.anchor === '3.1.1');
    expect(on311.map((p) => p.rule)).toEqual(['capability', 'similar-wording', 'similar-wording', 'similar-wording']);
    const r = confirmProposals(fx.ctx, fx.pid, AUTHOR, [...on311.map((p) => p.key), 'capability-gone'], { [on311[0].key]: 'Electronic claims' });
    expect(r.value.confirmed).toEqual(['F-3.1.1-01']);
    expect(r.value.skipped).toBe(4);
    expect(loadRegister(fx.ctx.db, fx.pid).features[0]).toMatchObject({ name: 'Electronic claims', rowIds: [41, 42, 43, 44, 45, 46, 47, 48, 49].map(rid) });
    // the same keys again: none is still the same
    refused(() => confirmProposals(fx.ctx, fx.pid, AUTHOR, on311.map((p) => p.key)), 'conflict', /None of the proposals you saw/);
  });
  it('a sub-group confirmed first makes its siblings and its rule 4 group go', () => {
    const sub = proposals().find((p) => p.rule === 'similar-wording' && p.rowIds.includes(rid(43)))!;
    createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Acknowledgements', rowIds: sub.rowIds, fromProposal: sub.key });
    const now = proposals().filter((p) => p.anchor === '3.1.1');
    expect(now.map((p) => p.rule)).toEqual(['capability']);
    expect(now[0].rowIds).toEqual([41, 42, 45, 46, 48, 49].map(rid));
  });
  it('confirm all of them: every Dev row in scope ends up in one feature and the proposals are gone', () => {
    const keys = proposals().map((p) => p.key);
    const r = confirmProposals(fx.ctx, fx.pid, AUTHOR, keys);
    expect(r.value.confirmed.length).toBeGreaterThan(10);
    expect(proposals()).toEqual([]);
    const page = featuresPage(fx.ctx.db, fx.pid);
    expect(page.counts.notInFeature).toBe(page.counts.notGroupable);
  });
});

describe('the read', () => {
  it('counts Dev rows, rows in a feature and rows not in one; rows show 160 characters at most', () => {
    const before = featuresPage(fx.ctx.db, fx.pid);
    expect(before.counts).toMatchObject({ features: 0, inFeature: 0, linkedWithProblem: 0 });
    expect(before.counts.notInFeature).toBe(before.counts.dev);
    // Dev rows that cannot be grouped: R-0016 and R-0018 (descoped), R-0040 (off the map), R-0062 (no capability)
    expect(before.counts.notGroupable).toBe(4);
    expect(before.proposals.length).toBeGreaterThan(10);
    for (const r of Object.values(before.rows)) expect(r.text.length).toBeLessThanOrEqual(160);
    expect(before.titles['3.1.1']).toBe('Electronic claim receipt');
    createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'A', rowIds: [rid(1), rid(2)] });
    // a linked row whose Solution later changes is shown with the reason
    fx.ctx.db.prepare("update reqreg_row set solution_text = 'Config' where project_id = ? and id = ?").run(fx.pid, rid(2));
    const after = featuresPage(fx.ctx.db, fx.pid);
    expect(after.counts).toMatchObject({ features: 1, inFeature: 1, linkedWithProblem: 1 });
    expect(after.rows[rid(2)].problem).toMatch(/not a Dev row/);
    // a linked row moved to another capability, outside the feature's anchor, is shown with the reason too
    fx.ctx.db.prepare("update reqreg_row set capability_override = '1.1.2' where project_id = ? and id = ?").run(fx.pid, rid(1));
    const moved = featuresPage(fx.ctx.db, fx.pid);
    expect(moved.counts.linkedWithProblem).toBe(2);
    expect(moved.rows[rid(1)].problem).toBe(`${rid(1)} sits under 1.1.2, which is not at or under 1.1.1. A feature's rows all sit at or under its anchor.`);
  });
});

describe('the audit trail', () => {
  it('holds ids, counts and lengths, never the typed name or owner', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Zebra crossing kiosk', rowIds: [rid(1), rid(2)] }).value;
    patchFeature(fx.ctx, fx.pid, AUTHOR, f.id, { name: 'Walrus harbour gate', ownerRole: 'Pelican desk team' }, f.rev);
    splitFeature(fx.ctx, fx.pid, AUTHOR, f.id, [rid(2)], 'Okapi lantern', 2);
    const text = JSON.stringify(audit());
    for (const w of ['Zebra', 'Walrus', 'Pelican', 'Okapi']) expect(text).not.toContain(w);
    expect(text).toContain('F-1.1.1-01');
    expect(audit().map((a) => a.action).sort()).toEqual(['register.feature-create', 'register.feature-split', 'register.feature-update']);
  });
});
