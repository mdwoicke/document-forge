// Edge direction is not lineage direction. This table says, for each edge type used in a trace,
// which end is closer to the source document ("up") and which is closer to the outcome ("down").
import type { EdgeType, GraphEdge, NodeKind } from '../../../shared/types.ts';

/** 'forward': from is upstream of to. 'reverse': to is upstream of from. Types not listed are not walked. */
export const LINEAGE: Partial<Record<EdgeType, 'forward' | 'reverse'>> = {
  derives: 'forward',     // requirement -> derived item
  parent: 'forward',      // parent -> child
  implements: 'forward',  // story -> component
  raises: 'forward',      // requirement -> question | risk
  verifies: 'reverse',    // test -> requirement
  tests: 'reverse',       // test -> story
  'defect-of': 'reverse', // defect -> test
};

export interface Neighbour { id: string; type: EdgeType }

export class LineageIndex {
  up = new Map<string, Neighbour[]>();
  down = new Map<string, Neighbour[]>();
  constructor(edges: GraphEdge[]) {
    for (const e of edges) {
      const dir = LINEAGE[e.type];
      if (!dir) continue;
      const [u, d] = dir === 'forward' ? [e.from, e.to] : [e.to, e.from];
      push(this.up, d, { id: u, type: e.type });
      push(this.down, u, { id: d, type: e.type });
    }
  }
  upstreamOf(id: string): Neighbour[] { return this.up.get(id) ?? []; }
  downstreamOf(id: string): Neighbour[] { return this.down.get(id) ?? []; }
}

function push(m: Map<string, Neighbour[]>, k: string, v: Neighbour) {
  const list = m.get(k);
  if (list) list.push(v); else m.set(k, [v]);
}

/** Column rank of each kind in a trace: source -> requirement -> capability/backlog -> component -> test -> defect -> jira -> result. */
export const RANK: Record<NodeKind | 'sentence' | 'jira' | 'result', number> = {
  sentence: 0,
  requirement: 1,
  capability: 2, backlog: 2, question: 2, risk: 2, interface: 2, 'data-element': 2, mapping: 2, flow: 2, term: 2, section: 2,
  component: 3,
  test: 4,
  defect: 5,
  jira: 6,
  result: 7,
};
const KIND_ORDER: string[] = ['sentence', 'requirement', 'capability', 'backlog', 'interface', 'data-element', 'mapping', 'flow', 'section', 'term', 'question', 'risk', 'component', 'test', 'defect', 'jira', 'result'];
export const kindOrder = (k: string) => { const i = KIND_ORDER.indexOf(k); return i < 0 ? 99 : i; };

/** Natural compare so CAP-2.10 sorts after CAP-2.9 and TC-0010 after TC-0009. */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}
