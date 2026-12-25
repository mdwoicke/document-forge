// The feature proposal rules (shared/reqregister-group.ts, design 5.2): one test per rule on small invented rows, the
// planted cases of test-docs/04-requirements-register/ANSWER-KEY.md through seedRegister, the 5.1 row and anchor rules,
// and the 5,000 row time budget.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  anchorProblem, deepestCommonCapability, proposalKey, proposeFeatures, rowProblem, wordSimilarity, MAX_SUBGROUPS_PER_NODE,
  type GroupRow, type ProposeInput,
} from '../../../shared/reqregister-group.ts';
import type { RegisterCapability, RegisterFlow } from '../../../shared/reqregister.ts';
import { registerFixture, rid, seedLargeRegister, seedRegister, type RegisterFixture } from './fixture.ts';
import { loadRegister } from './store.ts';
import { jaccard } from '../../../shared/reqregister-lint.ts';

const cap = (number: string, title: string, extra: Partial<RegisterCapability> = {}): RegisterCapability => ({
  number, title, level: number.split('.').length, parent: number.includes('.') ? number.slice(0, number.lastIndexOf('.')) : null,
  struck: false, descoped: false, descopedWith: null, partlyStruck: false, sheet: 'Map', rowNo: 1, ord: 1, ...extra,
});
const CAPS: RegisterCapability[] = [
  cap('5', 'Orchard'), cap('5.1', 'Apples'), cap('5.1.1', 'Picking'), cap('5.1.2', 'Sorting'), cap('5.2', 'Pears'), cap('5.2.1', 'Pressing'),
  cap('5.3', 'Plums', { struck: true }), cap('5.3.1', 'Drying'),
];
const FLOWS: RegisterFlow[] = [{ ord: 1, name: 'Harvest day', ref: 'HV-01', link: '', capability: '5.1', sheet: 'Flows', rowNo: 2 }];
let n = 0;
const row = (capability: string, extra: Partial<GroupRow> = {}): GroupRow => ({
  id: `R-${String(++n).padStart(4, '0')}`, capabilityNo: capability, capabilityOverride: null, solutionText: 'Dev', excluded: false,
  featureRaw: '', techItem: '', futureMap: '', requirement: `Requirement number ${n} about item ${n * 7} only`, ...extra,
});
const propose = (rows: GroupRow[], featureByRow: Record<string, string> = {}): ReturnType<typeof proposeFeatures> =>
  proposeFeatures({ rows, capabilities: CAPS, flows: FLOWS, featureByRow } satisfies ProposeInput);

describe('each rule on its own', () => {
  it('rule 1: the same Feature column text in one epic, case and spaces ignored; another epic is apart', () => {
    const a = row('5.1.1', { featureRaw: 'Crate tracking' }); const b = row('5.1.2', { featureRaw: ' crate  TRACKING ' });
    const c = row('5.2.1', { featureRaw: 'Crate tracking' });
    const p = propose([a, b, c]);
    expect(p[0]).toMatchObject({ rule: 'feature-column', rowIds: [a.id, b.id], anchor: '5.1', suggestedName: 'Crate tracking' });
    expect(p[0].reason).toMatch(/same text in the register's Feature column, "Crate tracking", and sit in the same epic, 5\.1 Apples/);
    expect(p.find((x) => x.rowIds.includes(c.id))).toMatchObject({ rule: 'capability', rowIds: [c.id], anchor: '5.2.1' });
  });
  it('rule 2: the same technical inventory item in one epic', () => {
    const a = row('5.1.1', { techItem: 'Scale' }); const b = row('5.1.1', { techItem: 'scale' });
    expect(propose([a, b])[0]).toMatchObject({ rule: 'tech-item', rowIds: [a.id, b.id], anchor: '5.1.1', suggestedName: 'Scale' });
  });
  it('rule 3: the same flow, named by its reference or its name', () => {
    const a = row('5.1.1', { futureMap: 'HV-01' }); const b = row('5.1.2', { futureMap: 'harvest day' });
    const p = propose([a, b]);
    expect(p[0]).toMatchObject({ rule: 'flow', rowIds: [a.id, b.id], anchor: '5.1', suggestedName: 'Harvest day' });
    expect(p[0].reason).toMatch(/Harvest day \(HV-01\)/);
  });
  it('rule 4: the same capability node, and a group of one is offered', () => {
    const a = row('5.2.1'); const b = row('5.2.1'); const c = row('5.1.2');
    const p = propose([a, b, c]);
    expect(p.map((x) => [x.rule, x.rowIds])).toEqual([['capability', [c.id]], ['capability', [a.id, b.id]]]);
    expect(p[0].reason).toMatch(/only Dev row on 5\.1\.2 Sorting/);
  });
  it('a row is taken by the first rule that groups it with another row', () => {
    const a = row('5.1.1', { featureRaw: 'X', techItem: 'Scale' }); const b = row('5.1.1', { featureRaw: 'X', techItem: 'Scale' });
    const c = row('5.1.1', { techItem: 'Scale' });
    const p = propose([a, b, c]);
    expect(p.map((x) => [x.rule, x.rowIds])).toEqual([['feature-column', [a.id, b.id]], ['capability', [c.id]]]);
  });
  it('similar wording: inside a rule 4 group of more than 8 rows, each row with the later rows at least half alike', () => {
    const words = ['send the apple crate list', 'send the apple crate list now', 'weigh pears', 'count plums', 'dry figs', 'wash grapes', 'peel kiwis', 'sort limes', 'press quinces'];
    const rows = words.map((w) => row('5.1.1', { requirement: w }));
    const p = propose(rows);
    expect(p[0]).toMatchObject({ rule: 'capability', rowIds: rows.map((r) => r.id) });
    expect(p[1]).toMatchObject({ rule: 'similar-wording', rowIds: [rows[0].id, rows[1].id], anchor: '5.1.1' });
    expect(p).toHaveLength(2);
    // eight rows: no sub-groups
    expect(propose(rows.slice(0, 8)).filter((x) => x.rule === 'similar-wording')).toEqual([]);
  });
  it('sub-groups per capability stop at the cap and say so', () => {
    const rows = Array.from({ length: 60 }, (_, i) => row('5.1.1', { requirement: `pair${i >> 1} alpha${i >> 1} beta${i >> 1} u${i}` }));
    const p = propose(rows);
    expect(p.filter((x) => x.rule === 'similar-wording')).toHaveLength(MAX_SUBGROUPS_PER_NODE);
    expect(p[0].reason).toMatch(/the first 20/);
  });
  it('only Dev rows in scope with no feature are offered', () => {
    const rows = [
      row('5.1.1', { solutionText: 'Config' }), row('5.1.1', { solutionText: '' }), row('5.1.1', { excluded: true }), row('5.3.1'),
      row('9.9'), row('5'), row('5.1.1', { capabilityNo: null }), row('5.1.1'),
    ];
    const p = propose(rows, { [rows[7].id]: 'F-5.1.1-01' });
    expect(p).toEqual([]);
    // a person's move wins
    const moved = row('5.3.1', { capabilityOverride: '5.2.1' });
    expect(propose([moved])[0]).toMatchObject({ anchor: '5.2.1' });
  });
  it('keys change when rows change and stay when nothing does', () => {
    const a = row('5.2.1'); const b = row('5.2.1');
    expect(propose([a, b])[0].key).toBe(propose([a, b])[0].key);
    expect(propose([a, b])[0].key).not.toBe(propose([a])[0].key);
    expect(proposalKey('capability', '5.2.1', ['R-1'])).not.toBe(proposalKey('tech-item', '5.2.1', ['R-1']));
  });
});

describe('rows and anchors (design 5.1)', () => {
  it('says in a plain sentence why a row cannot be linked', () => {
    expect(rowProblem(row('5.1.1', { solutionText: 'Config' }), CAPS, {})).toMatch(/is not a Dev row \(its Solution is "Config"\)/);
    expect(rowProblem(row('5.1.1', { solutionText: ' ' }), CAPS, {})).toMatch(/Solution is blank/);
    expect(rowProblem(row('5.3.1'), CAPS, {})).toMatch(/under 5\.3, which is descoped/);
    expect(rowProblem(row('5'), CAPS, {})).toMatch(/level 1 capability/);
    expect(rowProblem(row('7.1'), CAPS, {})).toMatch(/not on the capability map/);
    expect(rowProblem(row('5.1.1', { excluded: true }), CAPS, {})).toMatch(/left out of Jira/);
    const r = row('5.1.1');
    expect(rowProblem(r, CAPS, { [r.id]: 'F-5.1-01' })).toMatch(/already in feature F-5\.1-01/);
    expect(rowProblem(r, CAPS, { [r.id]: 'F-5.1-01' }, 'F-5.1-01')).toBeUndefined();
    expect(rowProblem(row('5.1.1', { solutionText: ' dev ' }), CAPS, {})).toBeUndefined();
  });
  it('the anchor is in scope, at level 2 or deeper, and at or above every row', () => {
    const a = row('5.1.1'); const b = row('5.1.2');
    expect(deepestCommonCapability(CAPS, ['5.1.1', '5.1.2'])).toBe('5.1');
    expect(deepestCommonCapability(CAPS, ['5.1.1', '5.1.1'])).toBe('5.1.1');
    expect(deepestCommonCapability(CAPS, ['5.1.1', '5.2.1'])).toBeUndefined();
    expect(anchorProblem(CAPS, '5.1', [a, b])).toBeUndefined();
    expect(anchorProblem(CAPS, '5.1.1', [a, b])).toMatch(/sits under 5\.1\.2, which is not at or under 5\.1\.1/);
    expect(anchorProblem(CAPS, '5', [a])).toMatch(/level 1/);
    expect(anchorProblem(CAPS, '5.3', [])).toMatch(/descoped/);
    expect(anchorProblem(CAPS, '5.3.1', [])).toMatch(/under 5\.3, which is descoped/);
    expect(anchorProblem(CAPS, '5.9', [])).toMatch(/not on the capability map/);
  });
  it('word similarity is the token Jaccard with the stop list of the pipeline', () => {
    expect(wordSimilarity('The apple and the pear', 'apple pear')).toBe(1);
    expect(wordSimilarity('', '')).toBe(1);
    expect(wordSimilarity('apple', 'pear')).toBe(0);
  });
});

describe('the planted cases of the synthetic register (ANSWER-KEY.md)', () => {
  let fx: RegisterFixture;
  let props: ReturnType<typeof proposeFeatures>;
  beforeAll(async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const reg = loadRegister(fx.ctx.db, fx.pid);
    props = proposeFeatures({ rows: reg.rows, capabilities: reg.capabilities, flows: reg.flows, featureByRow: reg.featureByRow });
  }, 60_000);
  afterAll(() => fx.close());
  const has = (rule: string, rows: number[], name: string) => {
    const p = props.find((x) => x.rule === rule && x.rowIds.join() === rows.map(rid).join());
    expect(p, `${rule} ${rows.join(',')}`).toBeDefined();
    expect(p!.suggestedName).toBe(name);
  };
  it('rule 1, the Feature column', () => {
    has('feature-column', [1, 2, 3], 'Unified enrollment intake');
    has('feature-column', [13, 14], 'ID card file');
    has('feature-column', [20, 21], 'Provider credential tracking');
    has('feature-column', [35, 36], 'Referral intake');
    has('feature-column', [54, 55], 'Remittance file');
    expect(props.filter((p) => p.rule === 'feature-column')).toHaveLength(5);
  });
  it('rule 2, the technical inventory item', () => {
    has('tech-item', [5, 6], 'Document capture engine');
    has('tech-item', [22, 23], 'Credentialing database');
    has('tech-item', [29, 30, 32], 'Directory publisher');
    expect(props.some((p) => p.rule === 'tech-item' && p.rowIds.includes(rid(52)))).toBe(false);
  });
  it('rule 3, the flow', () => {
    has('flow', [7, 8], 'Eligibility verification nightly');
  });
  it('rule 4 and similar wording inside the nine rows on 3.1.1', () => {
    has('capability', [41, 42, 43, 44, 45, 46, 47, 48, 49], 'Electronic claim receipt');
    const subs = props.filter((p) => p.rule === 'similar-wording').map((p) => p.rowIds);
    expect(subs).toEqual([[41, 42], [43, 44, 47], [47, 48]].map((g) => g.map(rid)));
    const i = props.findIndex((p) => p.rule === 'capability' && p.anchor === '3.1.1');
    expect(props[i + 1].rule).toBe('similar-wording');
  });
  it('rows under a descoped capability, non-Dev rows and rows off the map are never offered', () => {
    const offered = new Set(props.flatMap((p) => p.rowIds));
    for (const n of [16, 18, 15, 17, 27, 58, 57, 40, 62, 19, 12 /* Dev, offered */]) if (n !== 12) expect(offered.has(rid(n)), rid(n)).toBe(false);
    // every Dev row in scope lands in exactly one rule 1 to 4 proposal
    const main = props.filter((p) => p.rule !== 'similar-wording').flatMap((p) => p.rowIds);
    expect(new Set(main).size).toBe(main.length);
    expect(offered.has(rid(12))).toBe(true);
  });
});

describe('5,000 rows', () => {
  // Integration fix: the proposals were measured at about 40 ms alone (budget 3 s, kept). The worst case below, one node
  // of 5,000 unlike rows, was measured at about 0.9 s alone and failed its 3 s once with the whole suite in parallel.
  // Its similar-wording rule compares the rows of one node pairwise BY DESIGN (similarGroups in reqregister-group.ts),
  // so it is checked against the cost of that pairwise work on the same machine (load slows both alike), with a
  // loaded-machine ceiling of 12 s.
  it('proposals are worked out in under 3 seconds; the worst case stays within its pairwise cost', async () => {
    const fx = registerFixture();
    try {
      await seedLargeRegister(fx.ctx, fx.pid, 5000);
      const reg = loadRegister(fx.ctx.db, fx.pid);
      const t0 = performance.now();
      const p = proposeFeatures({ rows: reg.rows, capabilities: reg.capabilities, flows: reg.flows, featureByRow: reg.featureByRow });
      const ms = performance.now() - t0;
      expect(p.length).toBeGreaterThan(0);
      expect(ms).toBeLessThan(3000);
      console.log(`proposals for 5,000 rows: ${p.length} in ${ms.toFixed(0)} ms`);
      // one node of 5,000 rows, none alike: the worst case for similar wording
      const flat = reg.rows.map((r, i) => ({ ...r, capabilityNo: '2.2.1', solutionText: 'Dev', requirement: `w${i} x${i} y${i} z${i}` }));
      const worst = () => { const t = performance.now(); proposeFeatures({ rows: flat, capabilities: reg.capabilities, flows: reg.flows, featureByRow: new Map() }); return performance.now() - t; };
      // the Jaccard of every pair of the node's rows (12.5 million, estimated from 1,000 rows pairwise, times 25)
      const sets = flat.map((r) => new Set(r.requirement.split(' ')));
      const pairs = () => {
        const t = performance.now(); let sum = 0;
        for (let i = 0; i < 1000; i++) for (let j = i + 1; j < 1000; j++) sum += jaccard(sets[i], sets[j]);
        expect(sum).toBe(0);
        return (performance.now() - t) * 25;
      };
      let ms2 = Infinity; let ref = Infinity;
      for (let k = 0; k < 2; k++) { ms2 = Math.min(ms2, worst()); ref = Math.min(ref, pairs()); }
      console.log(`one node of 5,000 unlike rows: ${ms2.toFixed(0)} ms; pairwise Jaccard (estimated) ${ref.toFixed(0)} ms; share ${(ms2 / ref).toFixed(2)}`);
      // pairwise by design: about the reference; work that grows faster than the pairs (or heavier work per pair) shows here
      expect(ms2 / ref).toBeLessThan(4);
      expect(ms2).toBeLessThan(12_000);
    } finally { fx.close(); }
  }, 120_000);
});
