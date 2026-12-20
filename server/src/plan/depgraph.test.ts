import { describe, expect, it } from 'vitest';
import { analyseDependencies, findCycles, whatIf, type DepEdge, type DepNode } from '../../../shared/depgraph.ts';

// A hand-built plan of five sprints:
//   A(3, s1) -> B(5, s2) -> D(8, s3)      A -> C(2, s2) -> D
//   E(1, s1) -> F(1, s5)                  (F is the only story in the last sprint)
//   H(1, s4) -> I(1, s3)                  (I is planned before what it waits on)
//   X(1, s2) <-> Y(1, s3)                 (a cycle)
//   G(2, s4) on its own
const nodes: DepNode[] = [
  { id: 'A', points: 3, sprint: 1 }, { id: 'B', points: 5, sprint: 2 }, { id: 'C', points: 2, sprint: 2 }, { id: 'D', points: 8, sprint: 3 },
  { id: 'E', points: 1, sprint: 1 }, { id: 'F', points: 1, sprint: 5 }, { id: 'G', points: 2, sprint: 4 },
  { id: 'H', points: 1, sprint: 4 }, { id: 'I', points: 1, sprint: 3 }, { id: 'X', points: 1, sprint: 2 }, { id: 'Y', points: 1, sprint: 3 },
];
const e = (before: string, after: string): DepEdge => ({ before, after });
const edges: DepEdge[] = [e('A', 'B'), e('B', 'D'), e('A', 'C'), e('C', 'D'), e('E', 'F'), e('H', 'I'), e('X', 'Y'), e('Y', 'X')];

describe('dependency analysis', () => {
  const a = analyseDependencies(nodes, edges);

  it('takes the zero-slack chain as critical, even when a heavier chain has room', () => {
    expect(a.critical?.ids).toEqual(['E', 'F']);
    expect(a.critical?.points).toBe(2);
    expect(a.critical?.lastSprint).toBe(5);
    expect(a.critical?.slack).toBe(0);
    expect(a.chains.filter((c) => c.critical).map((c) => c.ids.join('>'))).toEqual(['E>F']);
  });

  it('ranks every other chain by points', () => {
    expect(a.chains.map((c) => c.ids.join('>'))).toEqual(['A>B>D', 'E>F', 'H>I']);
  });

  it('gives slack in sprints against the last sprint, following everything a story holds up', () => {
    expect(a.lastSprint).toBe(5);
    // a story has no more room than anything that waits on it: A, B and C are held to D's 2 sprints, E to F's 0
    expect(a.slack).toMatchObject({ A: 2, B: 2, C: 2, D: 2, E: 0, F: 0, G: 1, H: 1, I: 2 });
    expect(a.chains.find((c) => c.ids[0] === 'E')!.slack).toBe(0);
    expect(a.chains[0].slack).toBe(2);
  });

  it('reports cycles instead of looping, and leaves their stories off every chain', () => {
    expect(a.cycles).toEqual([['X', 'Y']]);
    expect(a.slack.X).toBeUndefined();
    expect(a.chains.flatMap((c) => c.ids)).not.toContain('X');
    expect(findCycles([{ id: 'S', points: 1, sprint: 1 }], [e('S', 'S')])).toEqual([['S']]);
  });

  it('flags a story planned before what it waits on', () => {
    expect(a.backwards).toEqual([{ before: 'H', after: 'I' }]);
  });

  it('copes with a long chain without recursion limits', () => {
    const many: DepNode[] = Array.from({ length: 5000 }, (_, i) => ({ id: `S${i}`, points: 1, sprint: 1 + Math.floor(i / 100) }));
    const chain = many.slice(1).map((n, i) => e(`S${i}`, n.id));
    const big = analyseDependencies(many, chain);
    expect(big.critical?.ids.length).toBe(5000);
    expect(big.cycles).toEqual([]);
  });
});

describe('what-if', () => {
  it('slipping within the slack moves nothing past the last sprint; one more sprint moves go-live', () => {
    const within = whatIf(nodes, edges, { D: 2 });
    expect(within.moved).toEqual([{ id: 'D', from: 3, to: 5 }]);
    expect(within.after.lastSprint).toBe(5);
    const beyond = whatIf(nodes, edges, { D: 3 });
    expect(beyond.after.lastSprint).toBe(6);
  });

  it('pushes everything that waits on a slipped story by the same amount', () => {
    const r = whatIf(nodes, edges, { A: 2 });
    expect(r.moved).toEqual([{ id: 'A', from: 1, to: 3 }, { id: 'B', from: 2, to: 4 }, { id: 'C', from: 2, to: 4 }, { id: 'D', from: 3, to: 5 }]);
    expect(r.after.lastSprint).toBe(5);
    // a story planned before what it waits on is pushed too
    expect(whatIf(nodes, edges, { H: 2 }).sprints.I).toBe(5);
  });

  it('lists sprints the change pushes over capacity, and only those', () => {
    const cap = () => 8;
    expect(whatIf(nodes, edges, { G: 1 }, cap).overloaded).toEqual([]);
    // D (8 points) joins F (1 point) in sprint 5
    expect(whatIf(nodes, edges, { D: 2 }, cap).overloaded).toEqual([{ sprint: 5, points: 9, capacity: 8, over: 1 }]);
    expect(whatIf(nodes, edges, { D: 2 }).overloaded).toEqual([]);
    // a sprint past the end of the plan is checked against the capacity given for it
    expect(whatIf(nodes, edges, { D: 4 }, (s) => (s > 5 ? 6 : 8)).overloaded).toEqual([{ sprint: 7, points: 8, capacity: 6, over: 2 }]);
  });

  it('pulls a story in, but never before what it waits on, and go-live can come earlier', () => {
    const r = whatIf(nodes, edges, { F: -1 });
    expect(r.sprints.F).toBe(4);
    expect(r.after.lastSprint).toBe(4);
    expect(whatIf(nodes, edges, { B: -5 }).sprints.B).toBe(1);
  });

  it('agrees with the slack for every story', () => {
    agrees(nodes, edges);
  });
});

/** Verdict, cards, chain list and what-if must tell the same story about slack. */
function agrees(ns: DepNode[], es: DepEdge[]) {
  const a = analyseDependencies(ns, es);
  const post = new Map<string, string[]>();
  for (const x of es) (post.get(x.before) ?? post.set(x.before, []).get(x.before)!).push(x.after);
  for (const [id, k] of Object.entries(a.slack)) {
    expect(k).toBeGreaterThanOrEqual(0);
    // the what-if reproduces the card: slipping by the slack keeps go-live, one more sprint moves it by one
    expect(whatIf(ns, es, { [id]: k }).after.lastSprint, `${id} slipped ${k}`).toBe(a.lastSprint);
    expect(whatIf(ns, es, { [id]: k + 1 }).after.lastSprint, `${id} slipped ${k + 1}`).toBe(a.lastSprint + 1);
    // no story has more room than anything waiting on it
    for (const w of post.get(id) ?? []) if (a.slack[w] !== undefined) expect(k).toBeLessThanOrEqual(a.slack[w]);
  }
  for (const c of a.chains) {
    // the chain's slack (the verdict line and the chain list) is its first card's slack, and no card on it shows more
    expect(c.slack).toBe(a.slack[c.ids[0]]);
    expect(Math.max(...c.ids.map((id) => a.slack[id]))).toBeGreaterThanOrEqual(c.slack);
    for (let i = 1; i < c.ids.length; i++) expect(a.slack[c.ids[i - 1]]).toBeLessThanOrEqual(a.slack[c.ids[i]]);
    expect(whatIf(ns, es, { [c.ids[0]]: c.slack }).after.lastSprint).toBe(a.lastSprint);
    expect(whatIf(ns, es, { [c.ids[0]]: c.slack + 1 }).after.lastSprint).toBe(a.lastSprint + 1);
  }
  if (a.critical) expect(a.critical.slack).toBe(Math.min(...a.critical.ids.map((id) => a.slack[id])));
  expect(a.chains.filter((c) => c.critical)).toEqual(a.critical ? [a.critical] : []);
  const linked = new Set(es.flatMap((x) => [x.before, x.after]).filter((id) => a.slack[id] !== undefined));
  const anyZero = [...linked].some((id) => a.slack[id] === 0);
  if (a.critical && a.critical.slack === 0) {
    // "no slack: a slip on any of these stories moves go-live" must hold for every story on it
    const sprint = new Map(ns.map((n) => [n.id, n.sprint] as const));
    expect(sprint.get(a.critical.ids[a.critical.ids.length - 1])).toBe(a.lastSprint);
    for (const id of a.critical.ids) {
      expect(a.slack[id], id).toBe(0);
      expect(whatIf(ns, es, { [id]: 1 }).after.lastSprint, `${id} slipped 1`).toBe(a.lastSprint + 1);
    }
    // no zero-slack chain in the list is heavier
    for (const c of a.chains) if (c.ids.every((id) => a.slack[id] === 0) && sprint.get(c.ids[c.ids.length - 1]) === a.lastSprint) expect(c.points).toBeLessThanOrEqual(a.critical.points);
  } else {
    // a longest chain with room is only reported when no linked story has slack 0
    expect(anyZero).toBe(false);
  }
}

/** A seeded plan shaped like the shipped sample: many sprints, chains that share sprints, some planned backwards. */
function generated(seed: number, count: number, sprintCount: number) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const ns: DepNode[] = Array.from({ length: count }, (_, i) => ({ id: `STO-${String(i + 1).padStart(3, '0')}`, points: [1, 2, 3, 5, 8][Math.floor(rnd() * 5)], sprint: 1 + Math.floor(rnd() * sprintCount) }));
  const es: DepEdge[] = [];
  for (let i = 1; i < count; i++) {
    const links = rnd() < 0.5 ? 1 : rnd() < 0.3 ? 2 : 0;
    for (let k = 0; k < links; k++) {
      const j = Math.floor(rnd() * i);
      // mostly forward or same sprint, now and then backwards, like a plan after a manual edit
      const before = ns[j]; const after = ns[i];
      if (after.sprint < before.sprint && rnd() < 0.8) continue;
      es.push(e(before.id, after.id));
    }
  }
  return { ns, es };
}

describe('one slack everywhere', () => {
  it('agrees on graphs shaped like the sample plans', () => {
    for (const seed of [7, 42, 2026]) {
      const { ns, es } = generated(seed, 180, 17);
      agrees(ns, es);
    }
  }, 60_000);

  it('agrees on a chain spread over sprints with gaps (the first card cannot show more than the chain)', () => {
    const ns: DepNode[] = [{ id: 'P', points: 3, sprint: 3 }, { id: 'Q', points: 3, sprint: 5 }, { id: 'R', points: 2, sprint: 5 }, { id: 'S', points: 5, sprint: 16 }, { id: 'T', points: 1, sprint: 17 }];
    const es = [e('P', 'Q'), e('Q', 'R'), e('R', 'S')];
    const a = analyseDependencies(ns, es);
    expect(a.critical!.ids).toEqual(['P', 'Q', 'R', 'S']);
    expect(a.critical!.slack).toBe(a.lastSprint - 16);
    expect(a.slack.P).toBe(a.critical!.slack);
    expect(a.critical!.slack).toBeGreaterThan(0);
    agrees(ns, es);
  });

  // Shaped like project VPDF: the heaviest chain shares its first stories with the tight path, then ends two sprints
  // early. Its first story has no slack only because of the other branch, so it must not be called critical.
  it('does not call a heavy chain critical when only its shared first stories are tight', () => {
    const ns: DepNode[] = [
      { id: 'STO-040', points: 8, sprint: 1 }, { id: 'STO-041', points: 8, sprint: 2 },
      { id: 'STO-030', points: 8, sprint: 3 }, { id: 'STO-031', points: 8, sprint: 3 }, { id: 'STO-006', points: 10, sprint: 4 },
      { id: 'STO-004', points: 5, sprint: 4 }, { id: 'STO-043', points: 15, sprint: 6 }, { id: 'STO-099', points: 3, sprint: 6 },
    ];
    const es = [e('STO-040', 'STO-041'), e('STO-041', 'STO-030'), e('STO-030', 'STO-031'), e('STO-031', 'STO-006'), e('STO-041', 'STO-004'), e('STO-004', 'STO-043')];
    const a = analyseDependencies(ns, es);
    expect(a.chains[0].ids).toEqual(['STO-040', 'STO-041', 'STO-030', 'STO-031', 'STO-006']);
    expect(a.chains[0].points).toBe(42);
    expect(a.chains[0].critical).toBeUndefined();
    expect(a.critical!.ids).toEqual(['STO-040', 'STO-041', 'STO-004', 'STO-043']);
    expect(a.critical!.points).toBe(36);
    expect(a.critical!.slack).toBe(0);
    expect([a.slack['STO-030'], a.slack['STO-031'], a.slack['STO-006']]).toEqual([2, 2, 2]);
    agrees(ns, es);
  });

  it('breaks a tie between equal zero-slack chains by id, the same way every time', () => {
    const ns: DepNode[] = [{ id: 'B1', points: 15, sprint: 1 }, { id: 'B2', points: 15, sprint: 3 }, { id: 'A1', points: 15, sprint: 2 }, { id: 'A2', points: 15, sprint: 3 }];
    const es = [e('B1', 'B2'), e('A1', 'A2')];
    expect(analyseDependencies(ns, es).critical!.ids).toEqual(['A1', 'A2']);
    expect(analyseDependencies([...ns].reverse(), [...es].reverse()).critical!.ids).toEqual(['A1', 'A2']);
    agrees(ns, es);
  });
});
