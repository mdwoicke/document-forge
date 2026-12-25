// Integration fix (wave 2): what a feature delete, merge or split does to the links other tabs keep to a feature, the
// tech-dev callout links (Flows, reqreg_feature_callout) and the "existed before" link (Baseline,
// reqreg_baseline_feature). Delete removes them (the callout goes back to "No feature"); merge moves them to the feature
// that remains; split leaves them with the original feature. Each is audited with counts only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerFixture, rid, seedBaseline, seedFeatureCallouts, seedFlows, seedRegister, type RegisterFixture } from './fixture.ts';
import { createFeature, deleteFeature, mergeFeatures, splitFeature, type FeatureActor } from './features.ts';
import { ensureFlowTables, flowsView } from './flow-store.ts';
import { formExtras } from './form-extras.ts';
import { loadBaseline, loadFeatureCallouts, loadFeatures } from './store.ts';

const AUTHOR: FeatureActor = { userId: 'u-author', role: 'author' };
let fx: RegisterFixture;
let callouts: { id: string; ref: string }[] = [];

const linkBaseline = (featureId: string, group: string) =>
  fx.ctx.db.prepare('insert into reqreg_baseline_feature (project_id, feature_id, group_name, by_role, at) values (?,?,?,?,?)').run(fx.pid, featureId, group, 'author', 'x');
const co = (ref: string) => callouts.find((c) => c.ref === ref)!.id;
const lastAudit = (action: string) => (fx.ctx.db.prepare('select target, detail from audit where project_id = ? and action = ? order by rowid desc limit 1').get(fx.pid, `register.feature-${action}`) as { target: string; detail: string });
const linksOf = (featureId: string) => loadFeatureCallouts(fx.ctx.db, fx.pid).filter((l) => l.featureId === featureId).map((l) => l.calloutId).sort();
const groupOf = (featureId: string) => loadBaseline(fx.ctx.db, fx.pid).features.find((f) => f.featureId === featureId)?.group ?? null;

beforeEach(async () => {
  fx = registerFixture();
  await seedRegister(fx.ctx, fx.pid);
  ensureFlowTables(fx.ctx.db);
  callouts = seedFlows(fx.ctx, fx.pid).callouts;
  await seedBaseline(fx.ctx, fx.pid);
}, 30_000);
afterEach(() => fx.close());

describe('links to a feature follow a delete, a merge and a split', () => {
  it('delete removes the callout links and the "existed before" link; the callouts read "No feature"; audited with counts', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Unified enrollment intake', rowIds: [rid(1), rid(2), rid(3)] }).value;
    const keep = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Capture', rowIds: [rid(5), rid(6)] }).value;
    seedFeatureCallouts(fx.ctx, fx.pid, [{ calloutId: co('TD-012'), featureId: f.id }, { calloutId: co('#14'), featureId: f.id }, { calloutId: co('15'), featureId: keep.id }]);
    linkBaseline(f.id, 'Legacy enrollment intake');
    deleteFeature(fx.ctx, fx.pid, AUTHOR, f.id);
    expect(linksOf(f.id)).toEqual([]);
    expect(groupOf(f.id)).toBeNull();
    expect(linksOf(keep.id)).toEqual([co('15')]); // another feature's link is untouched
    const v = flowsView(fx.ctx.db, fx.pid);
    for (const ref of ['TD-012', '#14']) expect(v.callouts.find((c) => c.ref === ref)).toMatchObject({ featureId: null, featureGone: false });
    const a = lastAudit('delete');
    expect(a.target).toBe(f.id);
    expect(a.detail).toContain('2 callout links removed, 1 "existed before" link removed.');
    expect(a.detail).not.toContain('Legacy enrollment intake');
  });

  it('a delete with no links audits as before (no link words)', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Plain', rowIds: [rid(1)] }).value;
    deleteFeature(fx.ctx, fx.pid, AUTHOR, f.id);
    expect(lastAudit('delete').detail).toBe(`Feature ${f.id} deleted; 1 row unlinked (${rid(1)}). Its id is not used again.`);
  });

  it('merge moves the callout links and the "existed before" link to the feature that remains; the form prints them', () => {
    const into = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Intake', rowIds: [rid(1), rid(2)] }).value;
    const from = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Tracking', rowIds: [rid(3)] }).value;
    seedFeatureCallouts(fx.ctx, fx.pid, [{ calloutId: co('TD-012'), featureId: into.id }, { calloutId: co('#14'), featureId: from.id }, { calloutId: co('15'), featureId: from.id }]);
    linkBaseline(from.id, 'Legacy enrollment intake');
    mergeFeatures(fx.ctx, fx.pid, AUTHOR, into.id, [from.id]);
    expect(linksOf(into.id)).toEqual([co('TD-012'), co('#14'), co('15')].sort());
    expect(linksOf(from.id)).toEqual([]);
    expect(groupOf(into.id)).toBe('Legacy enrollment intake');
    expect(groupOf(from.id)).toBeNull();
    const kept = loadFeatures(fx.ctx.db, fx.pid).find((f) => f.id === into.id)!;
    const ex = formExtras(fx.ctx.db, fx.pid, kept);
    expect(ex.callouts.map((c) => c.ref).sort()).toEqual(['#14', '15', 'TD-012'].sort());
    expect(ex.existedBefore?.group).toBe('Legacy enrollment intake');
    const a = lastAudit('merge');
    expect(a.detail).toContain(`2 callout links moved to ${into.id}, 1 "existed before" link moved to ${into.id}.`);
    expect(a.detail).not.toContain('Legacy enrollment intake');
  });

  it('merge keeps the remaining feature\'s own "existed before" link and drops the other, counted', () => {
    const into = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Intake', rowIds: [rid(1), rid(2)] }).value;
    const a = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Tracking', rowIds: [rid(3)] }).value;
    const b = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Scanning', rowIds: [rid(5)] }).value;
    linkBaseline(into.id, 'Legacy enrollment intake');
    linkBaseline(a.id, 'Old member file');
    linkBaseline(b.id, 'Old scanning');
    mergeFeatures(fx.ctx, fx.pid, AUTHOR, into.id, [a.id, b.id]);
    expect(loadBaseline(fx.ctx.db, fx.pid).features.map((f) => [f.featureId, f.group])).toEqual([[into.id, 'Legacy enrollment intake']]);
    expect(lastAudit('merge').detail).toContain(`2 "existed before" links dropped (${into.id} keeps one).`);
  });

  it('merge into a feature with no "existed before" link takes the first merged feature\'s link', () => {
    const into = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Intake', rowIds: [rid(1), rid(2)] }).value;
    const a = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Tracking', rowIds: [rid(3)] }).value;
    const b = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Scanning', rowIds: [rid(5)] }).value;
    linkBaseline(a.id, 'Old member file');
    linkBaseline(b.id, 'Old scanning');
    mergeFeatures(fx.ctx, fx.pid, AUTHOR, into.id, [a.id, b.id]);
    expect(loadBaseline(fx.ctx.db, fx.pid).features.map((f) => [f.featureId, f.group])).toEqual([[into.id, 'Old member file']]);
    const d = lastAudit('merge').detail;
    expect(d).toContain(`1 "existed before" link moved to ${into.id}.`);
    expect(d).toContain(`1 "existed before" link dropped (${into.id} keeps one).`);
  });

  it('split leaves every link with the original feature, said with counts', () => {
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Intake', rowIds: [rid(1), rid(2), rid(3)] }).value;
    seedFeatureCallouts(fx.ctx, fx.pid, [{ calloutId: co('TD-012'), featureId: f.id }, { calloutId: co('#14'), featureId: f.id }]);
    linkBaseline(f.id, 'Legacy enrollment intake');
    const n = splitFeature(fx.ctx, fx.pid, AUTHOR, f.id, [rid(3)], 'Split off').value;
    expect(linksOf(f.id)).toEqual([co('TD-012'), co('#14')].sort());
    expect(linksOf(n.id)).toEqual([]);
    expect(groupOf(f.id)).toBe('Legacy enrollment intake');
    expect(groupOf(n.id)).toBeNull();
    expect(lastAudit('split').detail).toContain(`2 callout links kept by ${f.id}, 1 "existed before" link kept by ${f.id}.`);
  });
});
