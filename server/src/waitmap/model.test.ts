// The map on a small invented project: one source for every figure, where links come from, and what people decide.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RequirementData, RiskData, User } from '../../../shared/types.ts';
import type { MapLink, WaitMap } from '../../../shared/waitmap.ts';
import type { TraceLinks } from '../../../shared/tracelinks.ts';
import { loadGraph } from '../docs/graph.ts';
import { FIXTURE_PERSON, emptyFixture } from '../holds/fixture.ts';
import { buildHolds } from '../holds/holds.ts';
import { dependencyView } from '../plan/dependencies.ts';
import { longPoles } from '../plan/longpoles.ts';
import { addRequirement, addStory, retire, type LinksFixture } from '../tracelinks/fixture.ts';
import { listBaselines, newestBaseline, saveBaseline } from './baseline.ts';
import { waitMapCsv, CSV_HEADERS } from './export.ts';
import { addComponent, addRisk, CONTROLLERS, moveDelivery, SOURCE_PERSON, waitMapFixture } from './fixture.ts';
import { currentAlerts as alertSummary } from './cache.ts';
import { buildState, buildWaitMap, ACK_RULE, FIRST_VISIT, RECHECK } from './model.ts';
import { looksLikePerson, maskDeep, nameGuard, partyOf, raidParty } from './parties.ts';
import { references } from './seed.ts';
import { saveDeliveryDate, saveLink } from './store.ts';

const NOW = new Date('2026-12-20T12:00:00Z');
const BY = { id: 'u-1', username: 'rev', displayName: 'Odalys Finchcombe', role: 'reviewer' } as unknown as User;
let fx: LinksFixture;
beforeEach(() => { fx = waitMapFixture(); });
afterEach(() => fx.close());
const map = (now = NOW): WaitMap => buildWaitMap(fx.ctx, fx.pid, now);
const link = (m: WaitMap, rule: string, waiting: string): MapLink => m.links.find((l) => l.rule === rule && l.waiting === waiting)!;
const save = () => saveBaseline(fx.ctx.db, fx.pid, buildState(fx.ctx, fx.pid).snapshot, BY);
const decide = (l: MapLink, state: 'confirmed' | 'dismissed', reason?: string) => saveLink(fx.ctx.db, fx.pid, {
  linkId: l.id, state, origin: 'rules', waiting: l.waiting, onKind: 'story', onId: l.on, evidenceHash: buildState(fx.ctx, fx.pid).hashes.get(l.id)!, ...(reason ? { reason } : {}),
}, BY);

describe('one source for every figure', () => {
  it('gives the sprints, slack and links of dependencyView() unchanged', () => {
    const m = map(); const g = loadGraph(fx.ctx, fx.pid); const view = dependencyView(g);
    for (const s of view.stories) {
      const i = m.items.find((x) => x.id === s.id)!;
      expect([i.sprint, i.lane, i.points, i.slack]).toEqual([s.sprint, s.lane, s.points, s.sprint === null ? undefined : view.analysis.slack[s.id]]);
      expect(m.links.filter((l) => l.rule === 'depends-on' && l.waiting === s.id).map((l) => l.on)).toEqual(s.waitsOn);
    }
    expect(m.items.filter((i) => i.kind === 'story')).toHaveLength(view.stories.length);
    expect(m.plan!.lastSprint).toBe(view.analysis.lastSprint);
    expect(m.plan!.sprints).toHaveLength(view.sprintCount);
  });

  it('gives the go-live of the long poles, and the holds of buildHolds()', () => {
    const g = loadGraph(fx.ctx, fx.pid); const m = map();
    expect(m.plan!.goLive).toBe(longPoles(g).plan.goLive);
    const holds = buildHolds(fx.ctx, fx.pid, g).byStory;
    const mine: Record<string, string[]> = {};
    for (const l of m.links.filter((x) => x.rule === 'question-hold')) (mine[l.waiting] ??= []).push(l.on);
    expect(mine).toEqual(holds);
    expect(Object.keys(holds).length).toBeGreaterThan(4);
  });

  it('takes the latest safe date and sentence of a delivery and a question from the long poles', () => {
    const { slipInput } = buildState(fx.ctx, fx.pid);
    const poles = longPoles(loadGraph(fx.ctx, fx.pid)).poles;
    const d = poles.find((p) => p.kind === 'delivery')!;
    expect(slipInput.poles['delivery:DEP-14']).toEqual({ latestSafe: d.latestSafe, sentence: d.sentence });
    const q = poles.find((p) => p.kind === 'question')!;
    expect(slipInput.poles[q.id]).toEqual({ latestSafe: q.latestSafe, sentence: q.sentence });
  });
});

describe('where each link comes from', () => {
  it('shows a backlog link as drafted, and says when a person added it', () => {
    const l = link(map(), 'depends-on', 'STO-002');
    expect(l).toMatchObject({ basis: 'drafted', state: 'counted', inPlan: true });
    expect(l.evidence[0].text).toBe('The backlog stage drafted this link. No source sentence states it. STO-002 comes from REQ-003; STO-001 comes from REQ-001.');
    fx.ctx.repo.audit({ userId: 'u', userName: 'U', projectId: fx.pid, action: 'edge.add', target: 'STO-002 depends-on STO-001', detail: '' });
    expect(link(map(), 'depends-on', 'STO-002').evidence[0].text).toMatch(/^A person added this link to the backlog\./);
  });

  it('puts a dated delivery on the map with the sentence that states the date, and marks the date', () => {
    const m = map(); const l = link(m, 'dated-delivery', 'STO-020');
    expect(l).toMatchObject({ id: 'dated-delivery:STO-020>delivery:DEP-14', basis: 'source', state: 'counted', inPlan: false });
    const e = l.evidence[0];
    expect(e).toMatchObject({ kind: 'sentence', docName: 'Locker rollout notes.docx', text: CONTROLLERS('15 February 2027') });
    expect(e.text.slice(...e.mark!)).toBe('15 February 2027');
    expect(m.items.find((i) => i.id === l.on)).toMatchObject({ kind: 'delivery', title: 'New locker controllers', date: '2027-02-15', party: 'Locker Maker', origin: 'source', upstream: true });
  });

  it('calls a date only the RAID log states drafted', () => {
    const r = fx.ctx.repo.node<RiskData>(fx.pid, 'RSK-14')!;
    fx.ctx.repo.updateNode<RiskData>(fx.pid, 'RSK-14', { data: { ...r.data, description: CONTROLLERS('1 March 2027') }, citations: [] }, 'u');
    fx.ctx.repo.updateNode(fx.pid, 'REQ-020', { citations: [] }, 'u');
    expect(link(map(), 'dated-delivery', 'STO-020').basis).toBe('drafted');
  });

  it('lists a dated delivery no story depends on in a note, not as an item', () => {
    retire(fx, 'STO-020');
    const m = map();
    expect(m.items.some((i) => i.kind === 'delivery')).toBe(false);
    expect(m.notes.join(' ')).toMatch(/no story behind it.*New locker controllers.*15 Feb 2027/);
  });

  it('names the party of an undated RAID dependency and of an obligation', () => {
    const m = map();
    const a = link(m, 'raid-dependency', 'STO-022'); const b = link(m, 'obligation', 'STO-023');
    expect(a.on).toBe(b.on);
    expect(a).toMatchObject({ basis: 'source', state: 'counted' });
    expect(b).toMatchObject({ basis: 'source', state: 'counted' });
    expect(m.items.find((i) => i.id === a.on)).toMatchObject({ kind: 'party', title: 'Courier Partner', upstream: true });
  });

  it("leaves out an obligation on one of the solution's own systems", () => {
    addRequirement(fx, 'REQ-030', 'The Locker Hub must answer in two seconds.', { type: 'constraint', actor: 'Locker Hub' });
    addStory(fx, 'STO-030', 'Answer fast', { points: 1, parent: 'FEA-01', reqs: ['REQ-030'] });
    expect(map().links.some((l) => l.waiting === 'STO-030' && l.rule === 'obligation')).toBe(false);
  });

  it('shows a RAID owner that is a person, or no one, as not named', () => {
    addRisk(fx, 'RSK-16', 'Signage', { owner: SOURCE_PERSON }, { reqs: ['REQ-006'] });
    addRisk(fx, 'RSK-17', 'Power', { owner: 'TBD' }, { reqs: ['REQ-011'] });
    const m = map();
    for (const s of ['STO-006', 'STO-007']) expect(m.items.find((i) => i.id === link(m, 'raid-dependency', s).on)).toMatchObject({ title: 'Owner not named', partyKind: 'not-named' });
    const g = loadGraph(fx.ctx, fx.pid);
    expect(raidParty(g, g.get<RiskData>('RSK-15')).name).toBe('Courier Partner');
  });
});

describe('suggestions', () => {
  it('makes each of the three kinds, and counts none of them', () => {
    const m = map();
    const c = link(m, 'component-order', 'STO-004');
    expect(c).toMatchObject({ on: 'STO-006', basis: 'suggested', state: 'suggested', inPlan: false });
    expect(c.evidence[0].text).toBe('STO-004 builds CMP-01 (Settings page, in Locker Hub), which depends on CMP-02 (Opening hours store, in Gate Cloud), built by STO-006.');
    expect(m.items.find((x) => x.id === link(m, 'interface-party', 'STO-003').on)).toMatchObject({ title: 'Courier Partner' });
    const r = link(m, 'requirement-reference', 'STO-024');
    expect(r.on).toBe('STO-020');
    expect(r.evidence[0].text.slice(...r.evidence[0].mark!)).toBe('after BR-020');
    expect(m.totals.suggested).toBe(m.links.filter((l) => l.state === 'suggested').length);
    expect(m.items.find((x) => x.id === 'STO-006')!.upstream).toBe(false);
  });

  it('suggests component order only between systems, never for a retired component or where the backlog has a path', () => {
    expect(map().links.some((l) => l.rule === 'component-order' && l.on === 'STO-024')).toBe(false); // the same system
    addComponent(fx, 'CMP-20', 'Old desk', 'Gate Cloud', { stories: ['STO-014'], changeType: 'retired' });
    addComponent(fx, 'CMP-21', 'Code check', 'Gate Cloud', { stories: ['STO-001'] });
    addComponent(fx, 'CMP-22', 'History', 'Locker Hub', { stories: ['STO-005'], deps: ['CMP-20', 'CMP-21'] });
    expect(map().links.some((l) => l.rule === 'component-order' && l.waiting === 'STO-005')).toBe(false);
  });

  it('does not suggest a party a counted link already names', () => {
    fx.ctx.repo.addEdge(fx.pid, 'REQ-021', 'IF-01', 'derives');
    const m = map(); const on = link(m, 'raid-dependency', 'STO-022').on;
    expect(m.links.filter((l) => l.waiting === 'STO-022' && l.on === on).map((l) => l.rule)).toEqual(['raid-dependency']);
  });

  it('reads a reference only in the direction the sentence gives it', () => {
    const r = (n: number, statement: string) => ({ id: `REQ-${n}`, statement, sourceRef: `BR-${n}`, sources: [], stories: [] });
    const hit = (statement: string) => references({ requirements: [r(1, statement), r(2, 'x'), r(3, 'x')], stories: [] } as unknown as TraceLinks).map((x) => `${x.from}>${x.to}`);
    expect(hit('The report runs after BR-2 has finished.')).toEqual(['REQ-1>REQ-2']);
    expect(hit('This depends on BR-2, BR-3.')).toEqual(['REQ-1>REQ-2', 'REQ-1>REQ-3']);
    expect(hit('BR-2 requires a login.')).toEqual([]);
    expect(hit('This does not depend on BR-2.')).toEqual([]);
    expect(hit('It runs after the login. See BR-2.')).toEqual([]);
    expect(hit('It runs after the login, as BR-2 says.')).toEqual([]);
    expect(hit('It runs after BR-20.')).toEqual([]);
    expect(hit('It runs after BR-1.')).toEqual([]);
  });
});

describe('what people decide', () => {
  it('counts a confirmed suggestion, and asks again when its evidence changes', () => {
    decide(link(map(), 'component-order', 'STO-004'), 'confirmed');
    const m = map();
    expect(link(m, 'component-order', 'STO-004')).toMatchObject({ state: 'counted', inPlan: false, decided: { role: 'reviewer', action: 'confirm' } });
    expect(m.items.find((i) => i.id === 'STO-006')!.upstream).toBe(true);
    decide(link(m, 'requirement-reference', 'STO-024'), 'confirmed');
    const r = fx.ctx.repo.node<RequirementData>(fx.pid, 'REQ-023')!;
    fx.ctx.repo.updateNode<RequirementData>(fx.pid, 'REQ-023', { data: { ...r.data, statement: 'The locker hub shall show the state of every controller after BR-020 is live.' } }, 'u');
    expect(link(map(), 'requirement-reference', 'STO-024')).toMatchObject({ state: 'suggested', recheck: RECHECK, decided: { action: 'confirm' } });
    expect(link(map(), 'component-order', 'STO-004').state).toBe('counted');
  });

  it('keeps a dismissed suggestion out of the counts, with its reason', () => {
    const before = map().totals;
    decide(link(map(), 'component-order', 'STO-004'), 'dismissed', 'Built apart.');
    const m = map();
    expect(link(m, 'component-order', 'STO-004')).toMatchObject({ state: 'dismissed', reason: 'Built apart.' });
    expect([m.totals.counted, m.totals.suggested, m.totals.dismissed]).toEqual([before.counted, before.suggested - 1, 1]);
  });

  it('says so when the text behind a confirmed link is gone, and when a story of an added link is gone', () => {
    decide(link(map(), 'requirement-reference', 'STO-024'), 'confirmed');
    saveLink(fx.ctx.db, fx.pid, { linkId: 'person:STO-004>party:x', state: 'confirmed', origin: 'person', waiting: 'STO-004', onKind: 'party', onId: 'party:x', onLabel: 'Harbour Council', reason: 'Permit' }, BY);
    expect(map().items.find((i) => i.id === 'party:x')).toMatchObject({ title: 'Harbour Council', upstream: true });
    retire(fx, 'STO-024'); retire(fx, 'STO-004');
    const m = map();
    expect(m.notes.join(' ')).toMatch(/1 confirmed link rests on text or items/);
    expect(m.notes.join(' ')).toMatch(/1 link a person added is not shown/);
    expect(m.items.some((i) => i.id === 'party:x')).toBe(false);
  });

  it('keeps one date for a delivery a person added, with the old date in its history', () => {
    for (const w of ['STO-001', 'STO-004']) saveLink(fx.ctx.db, fx.pid, { linkId: `person:${w}>delivery:p-1`, state: 'confirmed', origin: 'person', waiting: w, onKind: 'delivery', onId: 'delivery:p-1', onLabel: 'Test lockers', onDate: '2027-01-20', reason: 'Agreed' }, BY);
    saveDeliveryDate(fx.ctx.db, fx.pid, 'delivery:p-1', '2027-02-01', '2027-01-20', 'Supplier is late', BY);
    const m = map();
    expect(m.items.filter((i) => i.id === 'delivery:p-1')).toMatchObject([{ date: '2027-02-01', origin: 'person' }]);
    expect(m.links.filter((l) => l.on === 'delivery:p-1').map((l) => l.evidence[1].text.includes('from 20 Jan 2027 to 1 Feb 2027'))).toEqual([true, true]);
  });
});

describe('two stories linked in more than one way', () => {
  const edge = (a: string, b: string) => fx.ctx.repo.addEdge(fx.pid, a, b, 'depends-on');
  const cut = (a: string, b: string) => fx.ctx.db.prepare("delete from edges where project_id = ? and from_id = ? and to_id = ? and type = 'depends-on'").run(fx.pid, a, b);
  const byPerson = (a: string, b: string) => saveLink(fx.ctx.db, fx.pid, { linkId: `person:${a}>${b}`, state: 'confirmed', origin: 'person', waiting: a, onKind: 'story', onId: b, reason: 'Same screen' }, BY);
  const between = (m: WaitMap, a: string, b: string) => m.links.filter((l) => l.waiting === a && l.on === b);
  const arrows = (m: WaitMap) => m.groupLinks.reduce((n, l) => n + l.links, 0);

  it("is one link, the backlog's, that tells what a person added, and counts once", () => {
    byPerson('STO-014', 'STO-001');
    const before = map(); edge('STO-014', 'STO-001');
    const m = map();
    expect(between(m, 'STO-014', 'STO-001')).toMatchObject([{ rule: 'depends-on', state: 'counted', inPlan: true, also: [{ id: 'person:STO-014>STO-001', rule: 'person', reason: 'Same screen', decided: { role: 'reviewer', action: 'add' } }] }]);
    expect(between(m, 'STO-014', 'STO-001')[0].evidence.map((e) => e.kind)).toEqual(['backlog', 'person']);
    expect(m.totals.counted).toBe(before.totals.counted);
    expect(arrows(m)).toBe(arrows(before));
    expect(m.totals.counted).toBe(m.links.filter((l) => l.state === 'counted').length);
    expect(waitMapCsv(m)).toContain('Also added by a person (reviewer, ');
    cut('STO-014', 'STO-001');
    expect(between(map(), 'STO-014', 'STO-001')).toMatchObject([{ rule: 'person', state: 'counted', inPlan: false }]);
    expect(map().totals.counted).toBe(before.totals.counted);
  });

  it('does the same for a confirmed suggestion, which comes back when the backlog loses the link', () => {
    decide(link(map(), 'component-order', 'STO-004'), 'confirmed');
    const before = map(); edge('STO-004', 'STO-006');
    const m = map(); const [l, ...rest] = between(m, 'STO-004', 'STO-006');
    expect(rest).toEqual([]);
    expect(l).toMatchObject({ rule: 'depends-on', inPlan: true, also: [{ rule: 'component-order', decided: { action: 'confirm' } }] });
    expect(l.evidence.map((e) => e.kind)).toEqual(['backlog', 'component']);
    expect([m.totals.counted, m.totals.suggested]).toEqual([before.totals.counted, before.totals.suggested]);
    cut('STO-004', 'STO-006');
    expect(between(map(), 'STO-004', 'STO-006')).toMatchObject([{ rule: 'component-order', state: 'counted' }]);
  });

  it('keeps a confirmed link when the backlog only gets a longer way round', () => {
    decide(link(map(), 'component-order', 'STO-004'), 'confirmed');
    edge('STO-004', 'STO-014'); edge('STO-014', 'STO-006');
    expect(link(map(), 'component-order', 'STO-004').state).toBe('counted');
  });

  it('drops an undecided suggestion for a pair a person linked, and keeps a dismissed one out', () => {
    byPerson('STO-004', 'STO-006');
    expect(between(map(), 'STO-004', 'STO-006')).toMatchObject([{ rule: 'person' }]);
    expect(between(map(), 'STO-004', 'STO-006')[0].also).toBeUndefined();
  });

  it('is no lost or new link when the edge is added after a baseline, and a waiting story is listed once', () => {
    byPerson('STO-014', 'STO-001'); save(); edge('STO-014', 'STO-001');
    const m = map();
    expect(m.otherChanges.filter((c) => /\blinks?\b/.test(c.text))).toEqual([]);
    for (const a of m.alerts) expect(new Set(a.waiting.map((w) => w.id)).size).toBe(a.waiting.length);
  });
});

describe('the baseline', () => {
  it('compares nothing and says so before one is saved', () => {
    const m = map();
    expect(m.notes[0]).toBe(FIRST_VISIT);
    expect([m.alerts, m.quiet, m.otherChanges, m.baseline]).toEqual([[], [], [], undefined]);
    expect(m.items.every((i) => !i.moved)).toBe(true);
    expect(alertSummary(fx.ctx, fx.pid, NOW)).toEqual({ open: 0, acknowledged: 0, kinds: {} });
  });

  it('shows nothing as moved right after saving', () => {
    save();
    const m = map();
    expect([m.alerts.filter((a) => a.against === 'baseline'), m.quiet, m.otherChanges]).toEqual([[], [], []]);
    expect(m.baseline!.savedRole).toBe('reviewer');
  });

  it('finds a delivery whose date moved in the source', () => {
    save(); moveDelivery(fx, '1 March 2027');
    const m = map(); const a = m.alerts.filter((x) => x.kind === 'delivery-later');
    expect(a).toMatchObject([{ itemId: 'delivery:DEP-14', from: '15 Feb 2027', to: '1 Mar 2027' }]);
    expect(a[0].waiting.map((w) => w.id)).toEqual(['STO-020']);
    expect(m.items.find((i) => i.id === 'delivery:DEP-14')!.moved).toEqual({ from: '15 Feb 2027', to: '1 Mar 2027', later: true });
  });

  it('still finds it when another delivery with the old date stays behind', () => {
    addRisk(fx, 'RSK-12', 'Keypads', { description: 'The Locker Maker will supply the keypads from 15 February 2027.', owner: 'Locker Maker' }, { reqs: ['REQ-001'] });
    expect(map().items.filter((i) => i.kind === 'delivery')).toHaveLength(1); // the planner puts one date in one row
    save(); moveDelivery(fx, '1 March 2027');
    const a = map().alerts.filter((x) => x.kind === 'delivery-later');
    expect(a.map((x) => [x.title, x.from, x.to])).toEqual([['New locker controllers', '15 Feb 2027', '1 Mar 2027']]);
  });

  it('does not take a new story under an old id for a moved one', () => {
    save();
    fx.ctx.db.prepare("update nodes set created_at = '2027-01-01T00:00:00.000Z' where project_id = ? and id = 'STO-001'").run(fx.pid);
    const m = map();
    expect(m.alerts.filter((a) => a.against === 'baseline')).toEqual([]);
    expect(m.otherChanges.map((c) => c.text)).toEqual(['1 story added since the baseline: STO-001.', '1 story in the baseline is no longer in the backlog: STO-001 (2 stories waited on it).']);
  });

  it('does not take a new RAID item under an old id for a delivery that moved', () => {
    save(); moveDelivery(fx, '1 March 2027');
    fx.ctx.db.prepare("update nodes set created_at = '2027-01-01T00:00:00.000Z' where project_id = ? and id = 'RSK-14'").run(fx.pid);
    const m = map();
    expect(m.alerts.filter((a) => a.kind === 'delivery-later')).toEqual([]);
    expect(m.otherChanges.map((c) => c.text)).toEqual(expect.arrayContaining(['A dated delivery was added since the baseline: New locker controllers (1 Mar 2027).', 'A dated delivery in the baseline is no longer on the map: New locker controllers (15 Feb 2027).']));
  });

  it('treats a baseline that cannot be read as none, and fills what an old one lacks', () => {
    const b = save();
    const put = (s: string) => fx.ctx.db.prepare('update waitmap_baselines set snapshot = ? where id = ?').run(s, b.id);
    put('{"plan":');
    expect(map().notes[0]).toMatch(/cannot be read/);
    expect(map().alerts).toEqual([]);
    expect(alertSummary(fx.ctx, fx.pid, NOW).open).toBe(0);
    put(JSON.stringify({ plan: { goLive: '2027-03-01' }, stories: { 'STO-001': { sprint: 1, lane: 'sprint' } } }));
    expect(newestBaseline(fx.ctx.db, fx.pid)!.snapshot!.plan.sprints).toEqual([]);
    expect(map().baseline).toBeDefined();
  });

  it('skips the parts of a baseline it cannot read, says so, and makes nothing up about them', () => {
    const b = save(); const good = JSON.parse((fx.ctx.db.prepare('select snapshot from waitmap_baselines where id = ?').get(b.id) as { snapshot: string }).snapshot);
    const put = (change: (s: any) => void) => { const s = structuredClone(good); change(s); fx.ctx.db.prepare('update waitmap_baselines set snapshot = ? where id = ?').run(JSON.stringify(s), b.id); };
    const held = Object.keys(good.holds)[0]; const dep = Object.keys(good.deliveries)[0];
    const broken: ((s: any) => void)[] = [
      (s) => { s.deliveries = { [dep]: null }; }, (s) => { s.holds[held] = null; }, (s) => { s.holds[held] = [null]; }, (s) => { s.stories['STO-001'] = null; }, (s) => { s.stories['STO-001'] = { sprint: 'x', lane: 'sprint' }; },
      (s) => { s.plan.sprints[0] = null; }, (s) => { s.plan.goLive = 7; }, (s) => { s.jira = { due: { 'STO-001': null } }; }, (s) => { s.questions = { 'Q-01': null }; }, (s) => { s.links = [null]; }, (s) => { s.deliveries = null; }, (s) => { s.holds = 'x'; }, (s) => { s.jira = 5; },
    ];
    for (const change of broken) {
      put(change);
      const m = map(); waitMapCsv(m); alertSummary(fx.ctx, fx.pid, NOW);
      expect(m.notes.filter((n) => n.startsWith('Part of the saved baseline could not be read'))).toHaveLength(1);
      expect([change.toString(), m.alerts.filter((a) => a.against === 'baseline'), m.otherChanges]).toEqual([change.toString(), [], []]);
    }
    put(() => undefined);
    expect(map().notes.join()).not.toContain('could not be read');
  });

  it('says what an acknowledgement rests on, once there is a baseline', () => {
    expect(map().notes).not.toContain(ACK_RULE);
    save(); expect(map().notes).toContain(ACK_RULE);
    expect(ACK_RULE).toBe('An acknowledgement stands while the item stays where it was acknowledged and the same work waits on it. It opens again when it moves to another sprint or date, or when more work starts to wait on it.');
  });

  it('compares with the newest', () => {
    const at = (d: string) => saveBaseline(fx.ctx.db, fx.pid, buildState(fx.ctx, fx.pid).snapshot, BY, undefined, d);
    const b = at('2026-12-05T00:00:00Z'); at('2026-12-01T00:00:00Z');
    expect(listBaselines(fx.ctx.db, fx.pid)).toHaveLength(2);
    expect(map().baseline!.id).toBe(b.id);
  });

  it('gives the same numbers on the map and in the small answer', () => {
    save(); moveDelivery(fx, '1 March 2027');
    const m = map(); const s = alertSummary(fx.ctx, fx.pid, NOW);
    expect(s.open).toBe(m.alerts.filter((a) => !a.ack).length);
    expect(Object.values(s.kinds).reduce((a, b) => a + b, 0)).toBe(s.open);
    expect(s.open).toBeGreaterThan(0);
    for (const lens of ['epic', 'system']) expect(m.groups.filter((g) => g.lens === lens).reduce((n, g) => n + g.alerts, 0)).toBe(s.open);
  });
});

describe('names', () => {
  it('never shows a person: not from a source, an account, an answer or a decision', () => {
    fx.ctx.db.prepare("insert into users (id, username, display_name, role, password_hash, created_at) values ('u-1','rev','Odalys Finchcombe','reviewer','x','2026-01-01')").run();
    decide(link(map(), 'component-order', 'STO-004'), 'dismissed', `${SOURCE_PERSON} and Odalys Finchcombe said no`);
    saveBaseline(fx.ctx.db, fx.pid, buildState(fx.ctx, fx.pid).snapshot, BY, 'Agreed with Finchcombe');
    moveDelivery(fx, '1 March 2027');
    const m = map(); const out = JSON.stringify(m) + waitMapCsv(m) + JSON.stringify(alertSummary(fx.ctx, fx.pid, NOW));
    expect(link(m, 'raid-dependency', 'STO-022').evidence[1].text).toMatch(/^The Courier Partner, through \[.+\], still has to agree the layout of the trip feed\.$/);
    for (const bad of ['Thessaly', 'Wrenfield', 'Odalys', 'Finchcombe', ...FIXTURE_PERSON.split(' ')]) expect(out).not.toContain(bad);
    expect(link(m, 'component-order', 'STO-004').decided).toEqual({ role: 'reviewer', at: expect.any(String), action: 'dismiss' });
    expect(m.alerts.length).toBeGreaterThan(0);
  });

  it('hides a known name in a delivery label, a party and the note of a baseline', () => {
    saveLink(fx.ctx.db, fx.pid, { linkId: 'person:STO-001>delivery:p-1', state: 'confirmed', origin: 'person', waiting: 'STO-001', onKind: 'delivery', onId: 'delivery:p-1', onLabel: `Permit from ${SOURCE_PERSON}`, onParty: SOURCE_PERSON, onDate: '2027-01-20', reason: 'x' }, BY);
    saveBaseline(fx.ctx.db, fx.pid, buildState(fx.ctx, fx.pid).snapshot, BY, `Agreed with ${SOURCE_PERSON}`);
    saveDeliveryDate(fx.ctx.db, fx.pid, 'delivery:p-1', '2027-02-20', '2027-01-20', 'late', BY);
    const m = map(); const a = m.alerts.find((x) => x.itemId === 'delivery:p-1')!;
    expect(a.message).toContain('Permit from [');
    const out = JSON.stringify(m) + waitMapCsv(m) + JSON.stringify(alertSummary(fx.ctx, fx.pid, NOW));
    for (const bad of SOURCE_PERSON.split(' ')) expect(out).not.toContain(bad);
  });

  it('knows a person from an organisation in a typed name', () => {
    const g = loadGraph(fx.ctx, fx.pid); const guard = nameGuard(g, fx.ctx.db);
    for (const t of ['Jordan Blakely', 'Dr. Susan Okonkwo', 'Dr Okonkwo', 'Ms. Susan Okonkwo', 'Jordan Blakely, Sponsor', 'Jordan Blakely (Harbour Hub)', 'J. Blakely', SOURCE_PERSON]) expect([t, looksLikePerson(g, guard, t)]).toEqual([t, true]);
    for (const t of ['Harbour Council', 'the Amber Fennel', 'Courier Partner', 'Locker Maker', 'Locker Hub', 'Integration Lead', 'Tidewater Data Exchange', 'Acme', 'Fennel Ltd', 'Payments team', 'Gate Cloud', 'Sable Logistics']) expect([t, looksLikePerson(g, guard, t)]).toEqual([t, false]);
  });

  it('does not take an ordinary word or a party for a person', () => {
    const g = loadGraph(fx.ctx, fx.pid); const guard = nameGuard(g, fx.ctx.db);
    for (const t of ['Courier Partner', 'Locker Maker', 'The courier warns the resident.']) expect(guard.has(t)).toBe(false);
    expect(guard.has(`Ask ${SOURCE_PERSON}`)).toBe(true);
    expect(partyOf(g, 'the Harbour Council')).toMatchObject({ name: 'Harbour Council', kind: 'organisation' });
  });
});

it('masks a one-word name only where it is a name, and never touches an id', () => {
  const g = { nodes: [{ title: 'Residents will mark a parcel', data: {} }], stakeholders: () => ({ stakeholders: [{ name: 'Will', role: 'Lead' }, { name: 'Mark Oddlestone', role: 'Clerk' }, { name: 'Ibbeth', role: 'Nurse' }] }), kind: () => [], sources: { files: [] } };
  const guard = nameGuard(Object.assign(Object.create(loadGraph(fx.ctx, fx.pid)), g), fx.ctx.db);
  expect(guard.mask('The hub will wait. Will it? Mark the parcel.')).toBe('The hub will wait. Will it? Mark the parcel.');
  expect(guard.mask('Ask Ibbeth or mark oddlestone.')).toBe('Ask [Nurse] or [Clerk].');
  expect(maskDeep({ id: 'Ibbeth', on: 'Ibbeth', text: 'x Ibbeth y', mark: [9, 10] }, guard)).toEqual({ id: 'Ibbeth', on: 'Ibbeth', text: 'x [Nurse] y', mark: [10, 11] });
});

describe('the file', () => {
  it('has one row per link, and no cell a spreadsheet would run', () => {
    saveLink(fx.ctx.db, fx.pid, { linkId: 'person:STO-001>party:x', state: 'confirmed', origin: 'person', waiting: 'STO-001', onKind: 'party', onId: 'party:x', onLabel: '=cmd()', reason: '+1' }, BY);
    const m = map(); const csv = waitMapCsv(m);
    expect(csv.startsWith(`\uFEFF"${CSV_HEADERS[0]}",`)).toBe(true);
    expect(csv).toContain("'=cmd");
    expect(csv).toContain("'+1");
    expect(csv.trimEnd().split('\r\n')).toHaveLength(m.links.length + 1);
  });
});

it('gives an empty map for an empty project', () => {
  const e = emptyFixture();
  try {
    const m = buildWaitMap(e.ctx, e.pid, NOW);
    expect(m.plan).toBeUndefined();
    expect([m.items, m.links, m.alerts]).toEqual([[], [], []]);
    expect(m.jira).toEqual({ linked: 0, message: 'No story has a Jira issue yet, so there is nothing to read from Jira.' });
  } finally { e.close(); }
});
