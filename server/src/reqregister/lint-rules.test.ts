// Unit tests for the rules of the Jira debt check (shared/reqregister-lint.ts, design 4.1): every rule in both
// directions on small invented rows, the keys, the limits of the pair rules, and the planted cases of the answer key
// on the synthetic register.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { RegisterCapability, RegisterFlow, RegisterRow, LintRule } from '../../../shared/reqregister.ts';
import { LINT_RULES } from '../../../shared/reqregister.ts';
import {
  MAX_PAIR_FINDINGS, RULE_ACTION, RULE_MEANING, RULE_TITLE, displacedReasons, findingKey, flowCellMatches, holdsPersonName, lint, warningKeys,
} from '../../../shared/reqregister-lint.ts';
import { registerFixture, seedRegister, rid } from './fixture.ts';
import { loadRegister } from './store.ts';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

function cap(number: string, title: string, extra: Partial<RegisterCapability> = {}): RegisterCapability {
  const level = number.split('.').length;
  return { number, title, level, parent: level > 1 ? number.split('.').slice(0, -1).join('.') : null, struck: false, descoped: false, descopedWith: null, partlyStruck: false, sheet: 'Blueprint', rowNo: 1, ord: 1, ...extra };
}

const CAPS: RegisterCapability[] = [
  cap('1', 'Member Services'),
  cap('1.1', 'Enrollment'),
  cap('1.1.1', 'Enrollment intake'),
  cap('1.2', 'Correspondence'),
  cap('1.2.1', 'Welcome letters', { struck: true, descoped: true, descopedWith: '1.2.1' }),
  cap('1.3', 'Member portal', { partlyStruck: true }),
  cap('2', 'Provider Services'),
  cap('2.1', 'Payment'),
  cap('2.1.1', 'Remittance advice'),
  cap('2.2', 'Directory'),
  cap('2.2.1', 'Directory publishing'),
];
const FLOWS: RegisterFlow[] = [{ ord: 1, name: 'Nightly eligibility check', ref: 'FL-01', link: '', capability: '1.1', sheet: 'Flow Inventory', rowNo: 2 }];

let seq = 0;
function row(over: Partial<RegisterRow> = {}): RegisterRow {
  seq++;
  const requirement = over.requirement ?? `The system shall record enrollment item number ${seq} for the intake clerk.`;
  return {
    id: over.id ?? rid(seq), sheet: 'Register', rowNo: seq + 3, ord: seq, capabilityRaw: 'Enrollment', blueprintRaw: '1.1.1 Enrollment intake',
    capabilityNo: '1.1.1', capabilityOverride: null, source: 'BRD 1', requirementRaw: requirement, requirement, textHash: hash(requirement),
    solutionRaw: 'Config', solutionText: 'Config', solution: 'config', solutionSetByRole: null, solutionSetAt: null, futureMap: '', techItem: '',
    featureRaw: '', newForNew: 'Yes', notes: '', jiraKey: '', cellFlags: {}, excluded: false, excludedReason: null, trimmed: null, featureId: null,
    ...over,
    ...(over.requirement !== undefined && over.textHash === undefined ? { textHash: hash(over.requirement) } : {}),
  };
}

const run = (rows: RegisterRow[], featureByRow = new Map<string, string>()) => lint({ rows, capabilities: CAPS, flows: FLOWS, featureByRow });
const rulesOf = (rows: RegisterRow[], featureByRow?: Map<string, string>) => new Set(run(rows, featureByRow).map((f) => f.rule));
const fires = (rule: LintRule, rows: RegisterRow[], featureByRow?: Map<string, string>) => run(rows, featureByRow).filter((f) => f.rule === rule);

describe('a clean row', () => {
  it('raises nothing', () => {
    expect(run([row()])).toEqual([]);
  });
});

describe('every rule, both directions', () => {
  it('requirement-blank: blank requirement with other content; not on a row with text', () => {
    expect(fires('requirement-blank', [row({ requirement: '' })])).toHaveLength(1);
    expect(fires('requirement-blank', [row()])).toHaveLength(0);
  });

  it('solution-unknown: grouped per typed value with the set-solution fix; not for the three or blank', () => {
    const f = fires('solution-unknown', [row({ solutionText: 'Development' }), row({ solutionText: 'Development' }), row({ solutionText: 'TBD' })]);
    expect(f).toHaveLength(2);
    const dev = f.find((x) => x.rowIds.length === 2)!;
    expect(dev.fix).toEqual({ kind: 'set-solution', fromText: 'Development', count: 2 });
    expect(dev.severity).toBe('error');
    expect(fires('solution-unknown', [row({ solutionText: 'Dev' }), row({ solutionText: 'dev' }), row({ solutionText: '' })])).toHaveLength(0);
  });

  it('capability-missing: no capability or a number not on the map; not for a number on the map', () => {
    expect(fires('capability-missing', [row({ capabilityNo: null }), row({ capabilityNo: '9.9.9' })])).toHaveLength(2);
    expect(fires('capability-missing', [row({ capabilityNo: '1.1.1' })])).toHaveLength(0);
  });

  it('capability-top-level: a level 1 capability; not level 2 or deeper', () => {
    expect(fires('capability-top-level', [row({ capabilityNo: '1' })])).toHaveLength(1);
    expect(fires('capability-top-level', [row({ capabilityNo: '1.1' })])).toHaveLength(0);
  });

  it('descoped-undecided: under a descoped capability; not once moved or left out', () => {
    const f = fires('descoped-undecided', [row({ capabilityNo: '1.2.1' })]);
    expect(f).toHaveLength(1);
    expect(f[0].fix).toEqual({ kind: 'decide', count: 1 });
    expect(fires('descoped-undecided', [row({ capabilityNo: '1.2.1', capabilityOverride: '1.1.1' })])).toHaveLength(0);
    expect(run([row({ capabilityNo: '1.2.1', excluded: true })])).toEqual([]);
  });

  it('uses the effective capability: a move wins over the sheet', () => {
    expect(rulesOf([row({ capabilityNo: null, capabilityOverride: '1.1.1' })]).has('capability-missing')).toBe(false);
    expect(rulesOf([row({ capabilityNo: '1.1.1', capabilityOverride: '1' })]).has('capability-top-level')).toBe(true);
  });

  it('solution-blank: blank Solution; not when set', () => {
    expect(fires('solution-blank', [row({ solutionText: '' })])).toHaveLength(1);
    expect(fires('solution-blank', [row({ solutionText: 'Config' })])).toHaveLength(0);
  });

  it('solution-spelling: one group with the normalise fix; not for the canonical spelling', () => {
    const f = fires('solution-spelling', [row({ solutionText: 'config' }), row({ solutionText: 'business  process' }), row({ solutionText: 'Config' })]);
    expect(f).toHaveLength(1);
    expect(f[0].rowIds).toHaveLength(2);
    expect(f[0].fix).toEqual({ kind: 'normalise', count: 2 });
    expect(fires('solution-spelling', [row({ solutionText: 'Business Process' })])).toHaveLength(0);
  });

  it('displaced-text: each trigger fires; ordinary rows do not', () => {
    expect(displacedReasons(row({ requirement: '', notes: 'The system shall send a letter forty days before the end.' }))).toHaveLength(1);
    expect(displacedReasons(row({ requirement: '', source: 'The system shall send a letter forty days before the end.' }))).toHaveLength(1);
    expect(displacedReasons(row({ solutionText: 'Dev for the hold and config for the date' }))[0]).toMatch(/Solution holds 40 characters/);
    expect(displacedReasons(row({ newForNew: 'Dev' }))[0]).toBe('New for new system holds the Solution value Dev');
    expect(displacedReasons(row({ newForNew: 'Yes, but only for the new portal users' }))).toHaveLength(1);
    expect(displacedReasons(row({ requirement: 'Claims edits', notes: 'x'.repeat(81) }))).toHaveLength(1);
    expect(displacedReasons(row({ requirement: 'Claims edits', notes: 'x'.repeat(80) }))).toHaveLength(0);
    expect(displacedReasons(row({ requirement: '', notes: 'Too short to be one.' }))).toHaveLength(0);
    expect(displacedReasons(row())).toEqual([]);
    for (const r of displacedReasons(row({ newForNew: 'Config', solutionText: 'x'.repeat(31) }))) expect(r).not.toMatch(/probably/i);
  });

  it('dev-without-feature: Dev with no confirmed feature; not once linked, not for Config', () => {
    const r = row({ solutionText: 'Dev', solution: 'dev' });
    expect(fires('dev-without-feature', [r])).toHaveLength(1);
    expect(fires('dev-without-feature', [r], new Map([[r.id, 'F-1.1.1-01']]))).toHaveLength(0);
    expect(fires('dev-without-feature', [row()])).toHaveLength(0);
  });

  it('feature-on-non-dev: Config or Business Process with a feature or Feature text; not for Dev', () => {
    const a = row({ featureRaw: 'ID card file' });
    const b = row({ solutionText: 'Business Process', solution: 'business-process' });
    expect(fires('feature-on-non-dev', [a, b], new Map([[b.id, 'F-1.1.1-01']]))).toHaveLength(2);
    const d = row({ solutionText: 'Dev', solution: 'dev', featureRaw: 'ID card file' });
    expect(fires('feature-on-non-dev', [d], new Map([[d.id, 'F-1.1.1-01']]))).toHaveLength(0);
  });

  it('near-duplicate: alike pairs within and across capabilities, and equal text; not different text', () => {
    const a = row({ requirement: 'The system shall store the eligibility start and end dates sent by the state.' });
    const b = row({ requirement: 'The system shall store the eligibility start and end dates sent by the state agency.' });
    const c = row({ requirement: 'THE SYSTEM   shall store the eligibility start and end dates sent by the state.', capabilityNo: '2.2.1' });
    const f = fires('near-duplicate', [a, b, c]);
    expect(f).toHaveLength(3);
    expect(f.find((x) => x.rowIds.includes(a.id) && x.rowIds.includes(b.id))!.message).toMatch(/90% alike by their words \(same capability, 1\.1\.1\)/);
    expect(f.find((x) => x.rowIds.includes(a.id) && x.rowIds.includes(c.id))!.message).toMatch(/same text apart from case and spacing \(across capabilities, 1\.1\.1 and 2\.2\.1\)/);
    expect(f.every((x) => x.dismissible)).toBe(true);
    expect(fires('near-duplicate', [row({ requirement: 'The system shall print member ID cards each week.' }), row({ requirement: 'Clerks shall call the provider when a claim is late.' })])).toHaveLength(0);
  });

  it('reads-like-other-capability: no own title words and two of another epic; not when an own word is there', () => {
    const odd = row({ capabilityNo: '2.2.1', requirement: 'The system shall send the remittance advice with each payment run.' });
    const f = fires('reads-like-other-capability', [odd]);
    expect(f).toHaveLength(1);
    expect(f[0].message).toMatch(/shares 3 with 2\.1 Payment: advice, payment, remittance/);
    expect(fires('reads-like-other-capability', [row({ capabilityNo: '2.2.1', requirement: 'The directory shall show the remittance advice and payment run.' })])).toHaveLength(0);
    expect(fires('reads-like-other-capability', [row({ capabilityNo: '2.2.1', requirement: 'The system shall show one payment.' })])).toHaveLength(0);
  });

  it('flow-link-broken: a flow not in the inventory; not a name, a reference or a list of them, case-blind', () => {
    expect(fires('flow-link-broken', [row({ futureMap: 'FL-99' })])).toHaveLength(1);
    expect(fires('flow-link-broken', [row({ futureMap: 'fl-01' }), row({ futureMap: ' Nightly Eligibility Check ' }), row({ futureMap: '' })])).toHaveLength(0);
    expect(flowCellMatches('FL-01, nightly eligibility check', new Set(['fl-01', 'nightly eligibility check']))).toBe(true);
    expect(flowCellMatches('FL-01, FL-02', new Set(['fl-01']))).toBe(false);
  });

  it('new-for-new-blank: blank; not when filled', () => {
    expect(fires('new-for-new-blank', [row({ newForNew: '' })])).toHaveLength(1);
    expect(fires('new-for-new-blank', [row({ newForNew: 'No' })])).toHaveLength(0);
  });

  it('person-name: a whole-cell name or a name after a cue in a data column; never repeats the name', () => {
    const f = fires('person-name', [row({ techItem: 'Marisol Okafor' })]);
    expect(f).toHaveLength(1);
    expect(f[0].message).not.toMatch(/Marisol|Okafor/);
    expect(f[0].message).toMatch(/Technical Inventory Item/);
    expect(fires('person-name', [row({ futureMap: 'ask Devon Achterberg' })])).toHaveLength(1);
    expect(holdsPersonName('owner: Priya Lindqvist')).toBe(true);
    expect(holdsPersonName('@Tomas Ferreira')).toBe(true);
    expect(holdsPersonName('Card vendor interface')).toBe(false);
    expect(holdsPersonName('Document Capture Engine')).toBe(false);
    // Notes and Source are not data columns.
    expect(fires('person-name', [row({ notes: 'Marisol Okafor', source: 'Marisol Okafor' })])).toHaveLength(0);
  });

  it('formula-text: a formula flag or a leading formula character; not ordinary text', () => {
    expect(fires('formula-text', [row({ requirement: '=1+1 after a tab' })])).toHaveLength(1);
    expect(fires('formula-text', [row({ notes: '@SUM(A1)' })])).toHaveLength(1);
    expect(fires('formula-text', [row({ cellFlags: { cells: { source: ['formula'] } } })])).toHaveLength(1);
    expect(fires('formula-text', [row({ requirement: 'The total is 1+1 = 2 for the claim.' })])).toHaveLength(0);
  });

  it('capability-partly-struck: on a partly struck capability; not otherwise', () => {
    expect(fires('capability-partly-struck', [row({ capabilityNo: '1.3' })])).toHaveLength(1);
    expect(fires('capability-partly-struck', [row({ capabilityNo: '1.1' })])).toHaveLength(0);
  });
});

describe('rules added after the review', () => {
  const struck = (flag: 'struck' | 'partly-struck') => ({ cellFlags: { cells: { requirement: [flag] } } }) as Partial<RegisterRow>;
  it('requirement-struck: an error with the leave-out fix only; gone once left out (finding 2)', () => {
    const r = row(struck('struck'));
    const f = fires('requirement-struck', [r]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'error', dismissible: false, fix: { kind: 'exclude', count: 1 } });
    expect(f[0].message).toMatch(/struck through in the register/);
    expect(fires('requirement-struck', [{ ...r, excluded: true }])).toHaveLength(0);
    expect(fires('requirement-struck', [row()])).toHaveLength(0);
    expect(fires('requirement-partly-struck', [r])).toHaveLength(0);
  });
  it('requirement-partly-struck: a dismissible warning; not on a whole strike or none (finding 2)', () => {
    const f = fires('requirement-partly-struck', [row(struck('partly-struck'))]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', dismissible: true });
    expect(f[0].fix).toBeUndefined();
    expect(fires('requirement-partly-struck', [row()])).toHaveLength(0);
  });
  it('requirement-too-long: an error over 30,000 characters with the length; not at 30,000 (finding 7)', () => {
    const long = `The system shall ${'keep '.repeat(6100)}`.trim();
    const f = fires('requirement-too-long', [row({ requirement: long })]);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('error');
    expect(f[0].message).toContain(`${long.length.toLocaleString('en-GB')} characters`);
    expect(fires('requirement-too-long', [row({ requirement: 'x'.repeat(30000) })])).toHaveLength(0);
  });
  it('capability-gap: an error naming the missing epic or level 1 number; not when both are on the map (finding 4)', () => {
    const caps = [...CAPS, cap('3.1.1', 'Claims intake'), cap('4', 'Reporting'), cap('4.2.1', 'Monthly report'), cap('5.1', 'Orphan epic')];
    const lintCaps = (rows: RegisterRow[]) => lint({ rows, capabilities: caps, flows: FLOWS, featureByRow: new Map() }).filter((f) => f.rule === 'capability-gap');
    const both = lintCaps([row({ capabilityNo: '3.1.1' })]);
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({ severity: 'error', dismissible: false });
    expect(both[0].message).toMatch(/3 \(its level 1 capability\) and 3\.1 \(its epic\) are not on the capability map/);
    expect(lintCaps([row({ capabilityNo: '4.2.1' })])[0].message).toMatch(/4\.2 \(its epic\) is not on the capability map/);
    expect(lintCaps([row({ capabilityNo: '5.1' })])[0].message).toMatch(/5 \(its level 1 capability\) is not/);
    expect(lintCaps([row({ capabilityNo: '1.1.1' })])).toHaveLength(0);
    // a person's move to a node with a gap is caught too
    expect(lintCaps([row({ capabilityNo: '1.2.1', capabilityOverride: '4.2.1' })])).toHaveLength(1);
  });
  it('capability-number-as-number: one warning listing the rows placed by a number cell (finding 5)', () => {
    const a = row({ cellFlags: { capabilityAsNumber: 'blueprint' } });
    const b = row({ cellFlags: { capabilityAsNumber: 'capability' } });
    const moved = row({ cellFlags: { capabilityAsNumber: 'blueprint' }, capabilityNo: '1.2.1', capabilityOverride: '1.1.1' });
    const f = fires('capability-number-as-number', [a, b, moved, row()]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', rowIds: [a.id, b.id].sort() });
    expect(f[0].message).toContain(`${a.id}, ${b.id}`);
    expect(fires('capability-number-as-number', [row()])).toHaveLength(0);
  });
  it('feature-anchor-descoped: rows of a feature anchored on a descoped node or one no longer on the map (finding 12)', () => {
    const a = row({ id: 'R-0901' });
    const b = row({ id: 'R-0902' });
    const c = row({ id: 'R-0903' });
    const features = [
      { id: 'F-1.2.1-01', name: 'Welcome letter run', anchor: '1.2.1', rowIds: [a.id, 'R-0999'] },
      { id: 'F-9.9-01', name: 'Gone anchor', anchor: '9.9', rowIds: [b.id] },
      { id: 'F-1.1.1-01', name: 'Fine', anchor: '1.1.1', rowIds: [c.id] },
    ];
    const f = lint({ rows: [a, b, c], capabilities: CAPS, flows: FLOWS, featureByRow: new Map(), features }).filter((x) => x.rule === 'feature-anchor-descoped');
    expect(f.map((x) => x.rowIds)).toEqual([[a.id], [b.id]]);
    expect(f[0].message).toMatch(/F-1\.2\.1-01 "Welcome letter run" is anchored on 1\.2\.1, which is descoped, and 1 row is still linked/);
    expect(f[1].message).toMatch(/9\.9, which is no longer on the capability map/);
    // the old call shape (no features) still works and finds nothing for this rule
    expect(fires('feature-anchor-descoped', [a, b, c])).toHaveLength(0);
    // a left-out row is not named
    expect(lint({ rows: [{ ...a, excluded: true }], capabilities: CAPS, flows: FLOWS, featureByRow: new Map(), features }).filter((x) => x.rule === 'feature-anchor-descoped')).toHaveLength(0);
  });
  it('a dismissal stops counting when any cell of the row changes, not only the requirement (finding 8)', () => {
    const r = row({ id: 'R-0950', techItem: 'Marisol Okafor' });
    const key = fires('person-name', [r])[0].key;
    expect(fires('person-name', [{ ...r }])[0].key).toBe(key);
    // the name moves to another data column: same rule, same row, same requirement, but the finding is about other text
    expect(fires('person-name', [{ ...r, techItem: 'Devon Achterberg' }])[0].key).not.toBe(key);
    expect(fires('person-name', [{ ...r, notes: 'A note added later.' }])[0].key).not.toBe(key);
    expect(fires('person-name', [{ ...r, futureMap: 'FL-01' }])[0].key).not.toBe(key);
    // a Solution set in Forge is not a cell of the sheet: it does not void the dismissal
    expect(fires('person-name', [{ ...r, solutionText: 'Dev', solution: 'dev' }])[0].key).toBe(key);
  });
});

describe('order, keys and words', () => {
  it('lists errors before warnings', () => {
    const f = run([row({ newForNew: '' }), row({ requirement: '' })]);
    const firstWarning = f.findIndex((x) => x.severity === 'warning');
    expect(f.slice(0, firstWarning).every((x) => x.severity === 'error')).toBe(true);
    expect(f.slice(firstWarning).every((x) => x.severity === 'warning')).toBe(true);
  });

  it('a key changes when the text does and not otherwise', () => {
    const a = { id: 'R-0001', textHash: hash('a') };
    expect(findingKey('new-for-new-blank', [a])).toBe(findingKey('new-for-new-blank', [a]));
    expect(findingKey('new-for-new-blank', [a])).not.toBe(findingKey('new-for-new-blank', [{ ...a, textHash: hash('b') }]));
    expect(findingKey('near-duplicate', [a, { id: 'R-0002', textHash: 'x' }])).toBe(findingKey('near-duplicate', [{ id: 'R-0002', textHash: 'x' }, a]));
  });

  it('warningKeys: the sorted keys of open warnings; dismissed dismissible ones left out, errors never in', () => {
    const r1 = row({ techItem: 'Marisol Okafor', newForNew: '' });
    const f = run([r1, row({ requirement: '' })]);
    const pn = f.find((x) => x.rule === 'person-name')!;
    const keys = warningKeys(f, new Set());
    expect(keys).toEqual([...keys].sort());
    expect(keys).toContain(pn.key);
    expect(keys.some((k) => k.startsWith('requirement-blank'))).toBe(false);
    expect(warningKeys(f, new Set([pn.key]))).not.toContain(pn.key);
    const nfn = f.find((x) => x.rule === 'new-for-new-blank')!;
    expect(warningKeys(f, new Set([nfn.key]))).toContain(nfn.key); // not dismissible, so still open
  });

  it('every rule has a title, a meaning and an action, with no em dash and no "probably"', () => {
    for (const r of LINT_RULES) {
      for (const s of [RULE_TITLE[r], RULE_MEANING[r], RULE_ACTION[r]]) {
        expect(s.length).toBeGreaterThan(5);
        expect(s).not.toMatch(/\u2014|probably/i);
      }
    }
  });
});

describe('limits of the pair rules', () => {
  it('stops at 2,000 near-duplicate findings and says so in a finding', () => {
    const rows = Array.from({ length: 80 }, () => row({ requirement: 'The system shall keep the member record for seven years.' }));
    const f = fires('near-duplicate', rows);
    expect(f.filter((x) => x.rowIds.length === 2)).toHaveLength(MAX_PAIR_FINDINGS);
    const stop = f.find((x) => x.rowIds.length === 0)!;
    expect(stop.message).toMatch(/found 3,160 near-duplicate pairs and lists the first 2,000/);
    expect(stop.dismissible).toBe(false);
  });
  it('the capped finding carries the true number of pairs, so a change past the cap voids an acknowledgement (finding 9)', () => {
    const text = 'The system shall keep the member record for seven years.';
    const stopOf = (n: number) => fires('near-duplicate', Array.from({ length: n }, () => row({ requirement: text }))).find((x) => x.rowIds.length === 0)!;
    const a = stopOf(80);
    const b = stopOf(81);
    expect(a.key).toContain(':3160');
    expect(b.key).toContain(':3240');
    expect(warningKeys([a], new Set())).not.toEqual(warningKeys([b], new Set()));
    // past the cap, pairs found by words (not equal text) are counted too
    const mixed = [...Array.from({ length: 70 }, () => row({ requirement: text })), ...Array.from({ length: 5 }, (_, i) => row({ requirement: `${text} Also ${i}` }))];
    const m = fires('near-duplicate', mixed).find((x) => x.rowIds.length === 0)!;
    expect(Number(m.key.split(':').pop())).toBeGreaterThan((70 * 69) / 2);
  });
});

describe('the planted cases of the answer key, on the synthetic register', () => {
  it('finds every one', async () => {
    const fx = registerFixture();
    try {
      await seedRegister(fx.ctx, fx.pid);
      const reg = loadRegister(fx.ctx.db, fx.pid);
      const f = lint({ rows: reg.rows, capabilities: reg.capabilities, flows: reg.flows, featureByRow: reg.featureByRow });
      const rowsOf = (rule: LintRule) => f.filter((x) => x.rule === rule).map((x) => x.rowIds.join('+')).sort();
      expect(rowsOf('requirement-blank')).toEqual(['R-0012']);
      expect(rowsOf('solution-unknown')).toEqual(['R-0017', 'R-0027', 'R-0058']);
      expect(rowsOf('capability-missing')).toEqual(['R-0040', 'R-0062']);
      expect(rowsOf('capability-top-level')).toEqual(['R-0019']);
      expect(rowsOf('descoped-undecided')).toEqual(['R-0016', 'R-0018']);
      expect(rowsOf('solution-blank')).toEqual(['R-0057']);
      expect(rowsOf('solution-spelling')).toEqual(['R-0002+R-0003+R-0009+R-0011+R-0019+R-0023+R-0026+R-0043']);
      expect(rowsOf('displaced-text')).toEqual(['R-0012', 'R-0028', 'R-0053', 'R-0058']);
      expect(rowsOf('feature-on-non-dev')).toEqual(['R-0015']);
      expect(rowsOf('near-duplicate')).toEqual(['R-0001+R-0039', 'R-0009+R-0010', 'R-0029+R-0032']);
      expect(rowsOf('reads-like-other-capability')).toEqual(['R-0031']);
      expect(rowsOf('flow-link-broken')).toEqual(['R-0033']);
      expect(rowsOf('new-for-new-blank')).toEqual(['R-0010', 'R-0034', 'R-0056']);
      expect(rowsOf('person-name')).toEqual(['R-0038']);
      expect(rowsOf('formula-text')).toEqual(['R-0050']);
      expect(rowsOf('capability-partly-struck')).toEqual(['R-0037', 'R-0038']);
      // Every Dev row without a feature (design 4.1 has no in-scope condition; R-0016 and R-0018 are Dev too).
      const dev = reg.rows.filter((r) => r.solution === 'dev' && !r.excluded).map((r) => r.id).sort();
      expect(rowsOf('dev-without-feature')).toEqual(dev);
      expect(f.find((x) => x.rule === 'person-name')!.message).not.toMatch(/Marisol|Okafor/);
    } finally { fx.close(); }
  });
});
