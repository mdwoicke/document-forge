// Design documents (HLD, LLD, component inventory, dependency map) built from small hand-made graphs.
import { describe, it, expect } from 'vitest';
import type { DocBlock, GraphNode, GraphEdge, NodeKind, EdgeType, Project } from '../../../../shared/types.ts';
import { buildGraph, type Graph } from '../graph.ts';
import { renderFromGraph } from '../registry.ts';
import { fixtureSettings } from '../fixture.ts';
import { componentModel, buildOrder, systemRoles } from './component-inventory.ts';
import { componentDiagrams, MAX_DIAGRAM_NODES } from './dependency-map.ts';
import { targetsIn } from './hld.ts';
import { contextModel, contextPictures, contextIntro, componentView } from './context-diagram.ts';
import { shortLabel } from './common.ts';

const AT = '2027-01-04T09:00:00.000Z';

function graph(build: (n: (id: string, kind: NodeKind, title: string, data: unknown) => void, e: (from: string, to: string, type: EdgeType) => void) => void): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  build(
    (id, kind, title, data) => nodes.push({ id, projectId: 'p', kind, title, data, status: 'draft', origin: 'generated', confidence: 'high', assumption: false, citations: [], humanEdited: false, stage: 'design', createdAt: AT, updatedAt: AT, updatedBy: 'u', rev: 1 }),
    (from, to, type) => edges.push({ id: `e${edges.length}`, projectId: 'p', from, to, type }),
  );
  const project: Project = { id: 'p', key: 'TST', name: 'Test Intake', description: 'A marketing blurb that must not appear.', createdAt: AT, updatedAt: AT, createdBy: 'u', settings: fixtureSettings() };
  return buildGraph({ project, nodes, edges });
}

const req = (statement: string, type = 'functional', extra: Record<string, unknown> = {}) => ({ statement, type, priority: 'must', ...extra });
const cmp = (system: string, changeType: string, type = 'code', description = 'Does the work.', effortDays?: number) => ({ type, description, system, changeType, effortDays });

/** A small intake: a hub, an external clearinghouse that builds its own side, a core system, a retired route. */
function intake(): Graph {
  return graph((n, e) => {
    n('REQ-001', 'requirement', 'Receive', req('The system shall receive the eligibility file every 15 minutes.'));
    n('REQ-002', 'requirement', 'Clearinghouse build', req('Clearing House must build and test the new file format.', 'constraint', { actor: 'Clearing House' }));
    n('REQ-003', 'requirement', 'Encrypt', req('The system shall encrypt files in transit using SFTP.', 'non-functional'));
    n('REQ-004', 'requirement', 'Reports', req('The system should make reports easy to use.', 'non-functional'));
    n('REQ-005', 'requirement', 'Speed', req('The system shall load 100,000 records within 60 minutes.', 'non-functional'));
    n('REQ-006', 'requirement', 'Retire FTP', req('The FTP route must be retired by 31 December 2027.', 'constraint'));
    n('REQ-007', 'requirement', 'Reject', req('The system shall quarantine a file that fails validation.', 'error-handling'));
    n('CAP-1', 'capability', 'Receipt', { number: '1', level: 1, description: 'Receive files.' });
    n('CAP-1.1', 'capability', 'Pickup', { number: '1.1', level: 2, description: 'Pick up files.' });
    n('CAP-1.2', 'capability', 'Register', { number: '1.2', level: 2, description: 'Register files.' });
    e('CAP-1', 'CAP-1.1', 'parent'); e('CAP-1', 'CAP-1.2', 'parent');
    e('REQ-001', 'CAP-1.1', 'derives'); e('REQ-007', 'CAP-1.2', 'derives'); e('REQ-003', 'CAP-1.2', 'derives');
    n('IF-01', 'interface', 'Inbound file', { direction: 'inbound', source: 'Clearing House', target: 'Intake Hub', protocol: 'SFTP', format: 'Fixed width', frequency: 'Weekdays', errorHandling: 'Quarantine failed files.', security: 'SFTP with keys' });
    n('IF-02', 'interface', 'Load', { direction: 'outbound', source: 'Intake Hub', target: 'Core System', protocol: 'Batch', format: 'Load file', frequency: 'Per file', errorHandling: '[to be confirmed]', security: '[to be confirmed]' });
    e('REQ-001', 'IF-01', 'derives'); e('REQ-005', 'IF-02', 'derives');
    n('CMP-01', 'component', 'Pickup scheduler', cmp('Intake Hub', 'new', 'configuration', 'Polls the folders every 15 minutes on business days.', 3));
    n('CMP-02', 'component', 'Validator', cmp('Intake Hub', 'new', 'code', 'Checks each file.', 5));
    n('CMP-03', 'component', 'Clearing House new file and connection', cmp('Clearing House', 'new', 'interface', 'Clearing House builds the new layout. This is an external dependency.'));
    n('CMP-04', 'component', 'Core load interface', cmp('Core System', 'reused', 'interface', 'The existing batch load.'));
    n('CMP-05', 'component', 'Retire FTP route', cmp('Legacy FTP', 'retired', 'infrastructure', 'Retire the FTP route.'));
    n('CMP-06', 'component', 'Loader', cmp('Intake Hub', 'new', 'code', 'Loads files to the core.', 4));
    e('REQ-001', 'CMP-01', 'derives'); e('REQ-007', 'CMP-02', 'derives'); e('REQ-002', 'CMP-03', 'derives'); e('REQ-005', 'CMP-04', 'derives');
    e('REQ-006', 'CMP-05', 'derives'); e('REQ-005', 'CMP-06', 'derives'); e('REQ-001', 'CMP-02', 'derives');
    e('CMP-02', 'CMP-01', 'depends-on'); e('CMP-06', 'CMP-02', 'depends-on'); e('CMP-06', 'CMP-04', 'depends-on');
    e('CMP-05', 'CMP-01', 'depends-on'); e('CMP-05', 'CMP-03', 'depends-on'); // retired: waits on its replacements
    n('EPI-01', 'backlog', 'Intake epic', { level: 1, description: 'Epic', acceptance: [] });
    for (const [id, pts, comp] of [['STO-001', 3, 'CMP-01'], ['STO-002', 5, 'CMP-02'], ['STO-003', 5, 'CMP-06']] as const) {
      n(id, 'backlog', `Story ${id}`, { level: 3, description: 'As a user', acceptance: [], estimate: { points: pts, reasoning: 'x' } });
      e('EPI-01', id, 'parent'); e(id, comp, 'implements'); e('REQ-001', id, 'derives');
    }
    e('STO-002', 'STO-001', 'depends-on'); e('STO-003', 'STO-002', 'depends-on');
    n('TC-0001', 'test', 'Pickup test', { type: 'positive', layer: 'file', preconditions: [], steps: [], testData: '', expected: '', priority: 'high', automation: 'manual' });
    e('TC-0001', 'STO-001', 'tests');
    n('RSK-01', 'risk', 'Load may be slow', { raidType: 'risk', description: 'Slow load.', probability: 'medium', impact: 'high', mitigation: 'Run an early volume test.', owner: 'Solution Architect' });
    e('REQ-005', 'RSK-01', 'raises');
    n('Q-01', 'question', 'Threshold', { question: 'Which reject threshold applies?', addressedTo: 'Product Owner', why: 'x', blocking: false });
    e('REQ-007', 'Q-01', 'raises');
  });
}

function text(blocks: DocBlock[]): string {
  return blocks.map((b) => {
    switch (b.t) {
      case 'h': case 'p': case 'callout': return b.text;
      case 'list': return b.items.map((i) => i.text).join('\n');
      case 'table': return [b.columns.join(' | '), ...b.rows.map((r) => r.cells.join(' | '))].join('\n');
      case 'mermaid': return b.code;
    }
  }).join('\n');
}

function table(blocks: DocBlock[], id: string) {
  const t = blocks.find((b) => b.id === id);
  if (!t || t.t !== 'table') throw new Error(`no table ${id}`);
  return t;
}

describe('component model', () => {
  const g = intake();
  const m = componentModel(g);

  it('labels systems from change type and who delivers the work, not from having components', () => {
    const roles = new Map(systemRoles(g, m).map((r) => [r.system, r.role] as const));
    expect(m.solution).toBe('Intake Hub');
    expect(roles.get('Intake Hub')).toMatch(/^The solution/);
    expect(roles.get('Clearing House')).toMatch(/^External party/);
    expect(roles.get('Clearing House')).not.toMatch(/built/i);
    expect(roles.get('Core System')).toMatch(/used unchanged/);
    expect(roles.get('Legacy FTP')).toBe('Retired by this project');
  });

  it('orders components so prerequisites come first and a retired component follows its replacements', () => {
    const ids = buildOrder(m).order.map((c) => c.id);
    expect(ids.indexOf('CMP-01')).toBeLessThan(ids.indexOf('CMP-02'));
    expect(ids.indexOf('CMP-02')).toBeLessThan(ids.indexOf('CMP-06'));
    expect(ids.indexOf('CMP-04')).toBeLessThan(ids.indexOf('CMP-06'));
    expect(ids.indexOf('CMP-05')).toBeGreaterThan(ids.indexOf('CMP-03'));
    expect(m.infos.get('CMP-05')!.replacedBy.map((c) => c.id)).toEqual(['CMP-01', 'CMP-03']);
    expect(m.infos.get('CMP-01')!.usedBy.map((c) => c.id)).toEqual(['CMP-02']);
  });

  it('finds measurable targets in a requirement', () => {
    expect(targetsIn('The system shall load 100,000 records within 60 minutes.')).toEqual(['100,000 records', 'within 60 minutes']);
    expect(targetsIn('Available 99.5% of the time between 05:00 and 22:00 ET.')).toEqual(['99.5%', '05:00 and 22:00 ET']);
    expect(targetsIn('Reports shall be easy to use.')).toEqual([]);
  });
});

describe('high-level design', () => {
  const g = intake();
  const doc = renderFromGraph(g, 'hld');
  const all = text(doc.blocks);

  it('opens the context with a narrative from the interfaces and the shared context diagram, not the project blurb', () => {
    expect(all).not.toContain('marketing blurb');
    const narrative = doc.blocks.find((b) => b.id === 'hld:p:context-narrative');
    expect(narrative && narrative.t === 'p' && narrative.text).toMatch(/Data in: IF-01 Inbound file from Clearing House/);
    const ctx = doc.blocks.find((b) => b.id === 'hld:mermaid:context');
    expect(ctx && ctx.t === 'mermaid' && ctx.code).toMatch(/^---\ntitle: "Context diagram: who and what surrounds Intake Hub"\n---\nflowchart LR\n {2}subgraph sol\["This solution"\]/);
    if (ctx?.t === 'mermaid') {
      expect(ctx.code).toMatch(/p\d+ -->\|"IF-01 Inbound file"\| own0/);
      expect(ctx.code).toMatch(/own0 -->\|"IF-02 Load"\| p\d+/);
      expect(ctx.code).toMatch(/Legacy FTP \(retired\)"\]\n {2}r0 -\.->\|"replaced by this project"\| own0/);
    }
  });

  it('rolls child requirement and story counts up into the parent capability', () => {
    const caps = table(doc.blocks, 'hld:table:capabilities');
    const parent = caps.rows.find((r) => r.cells[0].startsWith('CAP-1 '))!;
    expect(parent.cells.slice(2)).toEqual(['3', '3', '3']);
  });

  it('has deployment, security, decisions and quality target sections, with gaps to confirm in amber', () => {
    for (const h of ['Deployment and Runtime View', 'Security Architecture', 'Key Design Decisions', 'Open Design Questions', 'Quality Targets', 'Component Overview']) {
      expect(doc.blocks.some((b) => b.t === 'h' && b.text === h), h).toBe(true);
    }
    const dep = table(doc.blocks, 'hld:table:deployment');
    expect(dep.rows.find((r) => r.cells[0] === 'Intake Hub')!.cells[3]).toMatch(/CMP-01: Polls the folders every 15 minutes/);
    const sec = table(doc.blocks, 'hld:table:security');
    expect(sec.rows.find((r) => r.cells[0] === 'Transport security')!.cells[2]).toContain('REQ-003');
    expect(sec.rows.find((r) => r.cells[0] === 'Access control')!.cells[1]).toMatch(/To be confirmed by/);
    const dec = table(doc.blocks, 'hld:table:decisions');
    expect(dec.rows.some((r) => /Reuse Core load interface/.test(r.cells[0]))).toBe(true);
    expect(dec.rows.some((r) => /Retire FTP route; replaced by CMP-01/.test(r.cells[0]))).toBe(true);
    expect(dec.rows.some((r) => r.cells[1].startsWith('RSK-01'))).toBe(true);
    expect(dec.rows.some((r) => /Clearing House must build/.test(r.cells[0])), 'a party building its own side is a dependency, not a decision').toBe(false);
    const nfr = table(doc.blocks, 'hld:table:nfr');
    expect(nfr.rows.find((r) => r.cells[0] === 'REQ-005')!.cells[3]).toBe('100,000 records; within 60 minutes');
    expect(nfr.rows.find((r) => r.cells[0] === 'REQ-004')!.cells[3]).toMatch(/To be confirmed by Product Owner/);
    expect(doc.blocks.some((b) => b.t === 'callout' && b.tone === 'question' && /REQ-004/.test(b.text))).toBe(true);
    expect(doc.blocks.some((b) => b.t === 'callout' && b.tone === 'question' && b.refs?.includes('Q-01'))).toBe(true);
  });
});

describe('low-level design', () => {
  const g = intake();
  const doc = renderFromGraph(g, 'lld');

  it('keeps every component heading directly above its design table', () => {
    doc.blocks.forEach((b, i) => {
      if (b.t === 'h' && b.id.startsWith('lld:h:cmp:')) expect(doc.blocks[i + 1].t).toBe('table');
    });
  });

  it('gives inputs, rules, errors, tests and owner, and says what replaces a retired component', () => {
    const v = table(doc.blocks, 'lld:table:cmp:CMP-02');
    const row = (k: string) => v.rows.find((r) => r.cells[0] === k)?.cells[1] ?? '';
    expect(row('Inputs')).toContain('IF-01 Inbound file (from Clearing House)');
    expect(row('Error handling')).toContain('REQ-007');
    expect(row('Tests covering it')).toMatch(/TC-0001|None yet/);
    expect(row('Owner')).toMatch(/To be assigned by/);
    const retired = table(doc.blocks, 'lld:table:cmp:CMP-05');
    const keys = retired.rows.map((r) => r.cells[0]);
    expect(keys).toContain('Replaced by');
    expect(keys).not.toContain('Depends on');
    const used = table(doc.blocks, 'lld:table:cmp:CMP-01').rows.find((r) => r.cells[0] === 'Used by')!.cells[1];
    expect(used).not.toContain('CMP-05');
  });
});

describe('component inventory', () => {
  it('lists components in build order with sprint, interfaces, numeric effort and a total row', () => {
    const doc = renderFromGraph(intake(), 'component-inventory');
    const t = table(doc.blocks, 'component-inventory:table:inventory');
    expect(t.columns).toEqual(['Order', 'ID', 'Component', 'System', 'Change', 'Sprint', 'Interfaces', 'Depends on', 'Effort']);
    expect(t.units?.[8]).toBe('days');
    const ids = t.rows.slice(0, -1).map((r) => r.cells[1]);
    expect(ids.indexOf('CMP-01')).toBeLessThan(ids.indexOf('CMP-02'));
    expect(t.rows[0].cells[0]).toBe('1');
    const total = t.rows[t.rows.length - 1];
    expect(total.cells[2]).toMatch(/^Total/);
    expect(total.cells[8]).toBe('12');
    expect(t.rows.find((r) => r.cells[1] === 'CMP-05')!.cells[7]).toBe('Replaced by CMP-01, CMP-03');
    expect(t.rows.find((r) => r.cells[1] === 'CMP-01')!.cells[5]).toMatch(/^Sprint \d/);
    expect(t.rows.find((r) => r.cells[1] === 'CMP-02')!.cells[4]).toBe('New code');
    for (const r of t.rows) expect(r.refs ?? []).not.toContain(r.cells[1]);
  });
});

describe('dependency map', () => {
  it('draws components and interfaces, the critical path as a table and a small diagram, and stories by epic', () => {
    const doc = renderFromGraph(intake(), 'dependency-map');
    const diagrams = doc.blocks.filter((b) => b.t === 'mermaid');
    const components = diagrams.filter((b) => b.id.startsWith('dependency-map:mermaid:components:') && !b.id.endsWith(':overview'));
    const critical = diagrams.filter((b) => b.id.startsWith('dependency-map:mermaid:critical'));
    expect(components.length).toBeGreaterThanOrEqual(1);
    expect(critical).toHaveLength(1);
    expect(components.map((b) => (b.t === 'mermaid' ? b.code : '')).join('\n')).toMatch(/IF_01\{\{/);
    for (const d of components) expect(d.t === 'mermaid' && d.code).not.toMatch(/STO_/);
    const crit = table(doc.blocks, 'dependency-map:table:critical');
    expect(crit.rows.map((r) => r.cells[1])).toEqual(['STO-001', 'STO-002', 'STO-003']);
    expect(crit.columns).toEqual(['Order', 'Story', 'Title', 'Epic', 'Sprint', 'Estimate']);
    expect(crit.units?.[5]).toBe('points');
    const epic = table(doc.blocks, 'dependency-map:table:epic:EPI-01');
    expect(epic.rows.map((r) => r.cells[0])).toEqual(['STO-002 (critical path)', 'STO-003 (critical path)']);
    // the critical path on a sprint axis: read left to right, one column per sprint, ending in go-live
    const code = critical[0].t === 'mermaid' ? critical[0].code : '';
    expect(code.split('\n').find((l) => l.startsWith('flowchart'))).toBe('flowchart LR');
    expect(code).toMatch(/subgraph s\d+_\d+_\d+\["Sprint \d+: /);
    expect(code).toMatch(/STO_001 --> STO_002/);
    expect(code).toMatch(/STO-001, 3 points<br\/>Story STO-001/);
    expect(doc.blocks.some((b) => b.t === 'p' && /It ignores component dependencies/.test(b.text))).toBe(true);
    // the verdict follows the shared chain analysis: critical only with no slack
    const verdict = doc.blocks.find((b) => b.id === 'dependency-map:p:critical');
    expect(verdict && verdict.t === 'p' && verdict.text).toMatch(/No story on it has slack: a delay to any of them|its first story can slip \d+ sprints?/);
    // a critical path names the story that sets go-live and what it waits on
    if (verdict && verdict.t === 'p' && /No story on it has slack/.test(verdict.text)) expect(verdict.text).toMatch(/Go-live is set by STO-\d+ in sprint \d+, which waits on STO-\d+/);
  });

  it('splits a large component picture so no diagram passes the node limit', () => {
    const g = graph((n, e) => {
      for (let i = 1; i <= 60; i++) {
        const id = `CMP-${String(i).padStart(2, '0')}`;
        n(id, 'component', `Component number ${i}`, cmp(i <= 40 ? 'Hub' : i <= 50 ? 'Side A' : 'Side B', 'new'));
        if (i > 1) e(id, `CMP-${String(i - 1).padStart(2, '0')}`, 'depends-on');
      }
    });
    const { diagrams } = componentDiagrams(g, componentModel(g), true);
    expect(diagrams.length).toBeGreaterThan(1);
    for (const d of diagrams) expect(d.nodes).toBeLessThanOrEqual(MAX_DIAGRAM_NODES);
  });
});

describe('plan package: component pictures, overview and the shared critical path', () => {
  /** Three systems, enough components to need parts, with dependencies across systems. */
  function wide(): Graph {
    return graph((n, e) => {
      const sys = (i: number) => (i <= 14 ? 'Hub' : i <= 20 ? 'Core' : 'Portal');
      const change = (i: number) => (i % 5 === 0 ? 'changed' : i % 7 === 0 ? 'reused' : 'new');
      for (let i = 1; i <= 24; i++) {
        const id = `CMP-${String(i).padStart(2, '0')}`;
        n(id, 'component', `Component number ${i}`, cmp(sys(i), change(i)));
        if (i > 1 && i !== 15 && i !== 21) e(id, `CMP-${String(i - 1).padStart(2, '0')}`, 'depends-on');
      }
      e('CMP-15', 'CMP-03', 'depends-on'); e('CMP-21', 'CMP-10', 'depends-on'); e('CMP-22', 'CMP-16', 'depends-on');
    });
  }

  it('splits into parts within the limit, each with arrows and mostly its own components, plus an overview', () => {
    const g = wide();
    const set = componentDiagrams(g, componentModel(g), false);
    expect(set.diagrams.length).toBeGreaterThan(1);
    for (const d of set.diagrams) {
      expect(d.nodes).toBeLessThanOrEqual(MAX_DIAGRAM_NODES);
      expect(d.code).toMatch(/-->|-\.->/);
      expect(d.own).toBeGreaterThan(d.ghosts);
      expect(d.title).toMatch(/^Part \d+ of \d+: /);
    }
    expect(set.overview?.code).toMatch(/^flowchart LR/m);
    for (const s of ['Hub', 'Core', 'Portal']) expect(set.overview?.code).toContain(s);
  });

  it('colours new green, changed amber and reused grey, with a drawn key and an intro that matches', () => {
    const g = wide();
    const doc = renderFromGraph(g, 'lld');
    const pics = doc.blocks.filter((b) => b.t === 'mermaid' && b.id.startsWith('lld:mermaid:diagram:') && !b.id.endsWith(':overview'));
    const all = pics.map((b) => (b.t === 'mermaid' ? b.code : '')).join('\n');
    expect(all).toMatch(/classDef new fill:#dcfce7/);
    expect(all).toMatch(/classDef changed fill:#fef3c7/);
    expect(all).toMatch(/classDef reused fill:#e2e8f0/);
    expect(all).toMatch(/subgraph key\["Key"\]/);
    const intro = doc.blocks.find((b) => b.id === 'lld:p:diagram-intro');
    expect(intro && intro.t === 'p' && intro.text).toMatch(/green/);
    expect(intro && intro.t === 'p' && intro.text).toMatch(/amber/);
    expect(intro && intro.t === 'p' && intro.text).toMatch(/build dependency, not how the components work together at run time/);
    // the intro's part count matches the parts drawn
    const m = intro && intro.t === 'p' ? /(\d+|two|three|four|five|six|seven|eight|nine|ten) parts/.exec(intro.text) : null;
    expect(m).not.toBeNull();
    const words = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
    expect(Number(m![1]) || words.indexOf(m![1])).toBe(pics.length);
  });

  it('draws the same critical chain in the dependency map, sprint plan and release plan', () => {
    const g = intake();
    const chainOf = (t: 'dependency-map' | 'sprint-plan' | 'release-plan') => {
      const codes = renderFromGraph(g, t).blocks.filter((b) => b.t === 'mermaid').map((b) => (b.t === 'mermaid' ? b.code : ''));
      return codes.map((c) => /%% chain: (\S+)/.exec(c)?.[1]).find(Boolean);
    };
    expect(chainOf('dependency-map')).toBe('STO-001>STO-002>STO-003');
    expect(chainOf('sprint-plan')).toBe('STO-001>STO-002>STO-003');
    expect(chainOf('release-plan')).toBe('STO-001>STO-002>STO-003');
  });
});

describe('round 2 checks', () => {
  function conflicting(): Graph {
    return graph((n, e) => {
      n('REQ-010', 'requirement', 'Keep', req('The system shall retain files for 10 years.', 'non-functional'));
      n('REQ-011', 'requirement', 'Keep less', req('The system shall retain files for 7 years.', 'non-functional'));
      n('RSK-02', 'risk', 'Conflicting retention', { raidType: 'issue', description: 'x', probability: 'high', impact: 'medium', mitigation: 'Decide.', owner: 'Product Owner' });
      e('REQ-010', 'REQ-011', 'conflicts'); e('REQ-010', 'RSK-02', 'raises'); e('REQ-011', 'RSK-02', 'raises');
      n('CMP-01', 'component', 'Base platform', cmp('Hub', 'new', 'infrastructure', 'The platform.', 3));
      n('CMP-02', 'component', 'Pickup', cmp('Hub', 'new', 'code', 'A very long description that goes on and on about what the component does in detail so that it would once have been shortened.', 2));
      e('CMP-02', 'CMP-01', 'depends-on');
      for (const [id, comp] of [['STO-001', 'CMP-01'], ['STO-002', 'CMP-02']] as const) {
        n(id, 'backlog', `Story ${id}`, { level: 3, description: 'As a user', acceptance: [], estimate: { points: 8, reasoning: 'x' } });
        e(id, comp, 'implements'); e('REQ-010', id, 'derives');
      }
      e('STO-001', 'STO-002', 'depends-on'); // the platform story waits on the pickup story, so the platform starts later
    });
  }

  it('flags conflicting quality targets in amber with the risk that records them', () => {
    const doc = renderFromGraph(conflicting(), 'hld');
    const nfr = table(doc.blocks, 'hld:table:nfr');
    expect(nfr.rows.find((r) => r.cells[0] === 'REQ-010')!.cells[3]).toContain('Conflicts with REQ-011 (see RSK-02)');
    expect(doc.blocks.some((b) => b.t === 'callout' && b.tone === 'question' && /REQ-010 \(for 10 years\) and REQ-011 \(for 7 years\) set conflicting targets/.test(b.text) && /RSK-02/.test(b.text))).toBe(true);
  });

  it('flags a component planned before a component it needs, and never clips text', () => {
    const g = conflicting();
    const inv = renderFromGraph(g, 'component-inventory');
    const row = table(inv.blocks, 'component-inventory:table:inventory').rows.find((r) => r.cells[1] === 'CMP-02')!;
    expect(row.cells[7]).toContain('Starts before CMP-01, which it needs');
    expect(inv.blocks.some((b) => b.t === 'callout' && b.tone === 'question' && /starts before CMP-01/.test(b.text))).toBe(true);
    const dep = renderFromGraph(g, 'dependency-map');
    expect(table(dep.blocks, 'dependency-map:table:sequence').rows[0].cells[2]).toBe('CMP-01, which it needs');
    const lld = renderFromGraph(g, 'lld');
    expect(text(lld.blocks)).toContain('so that it would once have been shortened.');
    for (const d of [inv, dep, lld, renderFromGraph(g, 'hld')]) expect(text(d.blocks.filter((b) => b.t !== 'mermaid'))).not.toMatch(/\.\.\.|and \d+ more/);
  });

  it('keeps every diagram within the one-page box limit', () => {
    for (const t of ['hld', 'lld', 'dependency-map'] as const) {
      for (const b of renderFromGraph(intake(), t).blocks) {
        if (b.t !== 'mermaid') continue;
        const boxes = new Set([...b.code.matchAll(/^\s+(\w+)(?:\[|\{|\()/gm)].map((x) => x[1]));
        expect(boxes.size, b.id).toBeLessThanOrEqual(MAX_DIAGRAM_NODES);
      }
    }
  });
});

describe('shared context diagram and component view (context package)', () => {
  const ifd = (source: string, target: string, direction = 'inbound') => ({ direction, source, target, protocol: 'SFTP', format: 'File', frequency: 'Daily', errorHandling: 'x', security: 'x' });
  const step = (id: string, lane: string, laneType: string, to?: string) => ({ id, lane, laneType, label: `Step ${id}`, kind: 'step', change: 'new', next: to ? [{ to }] : [] });
  /** Shaped like the VEEF findings: qualified party names, an own part named as an external end, actors that are not people, a retired system. */
  function feed(extraParties = 0): Graph {
    return graph((n) => {
      n('IF-01', 'interface', 'Daily change file', ifd('NVCA', 'EIS'));
      n('IF-02', 'interface', 'Monthly audit file', ifd('NVCA (UEP)', 'EIS'));
      n('IF-03', 'interface', 'Member update', ifd('EIS', 'DENTRAC (via MUI)', 'outbound'));
      n('IF-04', 'interface', 'Claims lookup', ifd('DENTRAC', 'EIS'));
      n('IF-05', 'interface', 'Crosswalk file', ifd('NVCA', 'ICS (conversion load)'));
      n('IF-06', 'interface', 'Work queue', ifd('EIS', 'Ops queue ([to be confirmed])', 'outbound'));
      for (let i = 0; i < extraParties; i++) n(`IF-${10 + i}`, 'interface', `Extra feed ${i}`, ifd(`Party ${i}`, 'EIS'));
      n('CMP-01', 'component', 'Intake', cmp('EIS', 'new', 'code'));
      n('CMP-02', 'component', 'Rules', cmp('EIS', 'new', 'configuration'));
      n('CMP-03', 'component', 'Crosswalk loader', cmp('ICS', 'new', 'code'));
      n('CMP-04', 'component', 'Coverage data', cmp('DENTRAC', 'changed', 'data'));
      n('CMP-05', 'component', 'Old extract', cmp('VEES', 'retired', 'interface'));
      n('REQ-001', 'requirement', 'r', req('Cedar Ridge must supply the file.', 'constraint', { actor: 'Cedar Ridge' }));
      n('REQ-002', 'requirement', 'r', req('The conversion load runs once.', 'functional', { actor: 'conversion load' }));
      n('FLW-01', 'flow', 'Main', { state: 'future', description: 'x', steps: [
        step('S1', 'NVCA', 'people', 'S2'), step('S2', 'EIS', 'system', 'S3'), step('S3', 'Identity Management', 'people', 'S4'), step('S4', 'Held-file review', 'process'),
      ] });
    });
  }

  it('names each party once, keeps the qualifier on the arrow, and puts own parts inside the frame', () => {
    const m = contextModel(feed())!;
    expect(m.own).toEqual(['EIS', 'ICS']);
    expect(m.parties.map((p) => p.name).sort()).toEqual(['DENTRAC', 'NVCA', 'Ops queue']);
    expect(m.parties.find((p) => p.name === 'DENTRAC')!.change).toBe('changed');
    expect(m.edges.find((e) => e.id === 'IF-02')).toMatchObject({ from: 'NVCA', to: 'EIS', qualifier: 'UEP', way: 'in' });
    expect(m.edges.find((e) => e.id === 'IF-05')).toMatchObject({ to: 'ICS', qualifier: 'conversion load' });
    expect(m.edges.find((e) => e.id === 'IF-06')!.qualifier).toBe('to be confirmed');
    const code = contextPictures(m)[0].code;
    expect(code).toContain('IF-02 Monthly audit file (UEP)');
    expect(code).not.toMatch(/\(conversion load\)"\]|DENTRAC \(via MUI\)"\]/);
  });

  it('draws only people-type lanes as people, never an interface party or a requirement actor', () => {
    const m = contextModel(feed())!;
    expect(m.people).toEqual(['Identity Management']);
    const code = contextPictures(m)[0].code;
    expect(code).not.toMatch(/Cedar Ridge|conversion load"|Held-file review/);
    expect(contextIntro(m)).toContain('people who work with the solution (Identity Management)');
  });

  it('shows a system whose components are all retired, replaced by this project', () => {
    const m = contextModel(feed())!;
    expect(m.retired.map((r) => r.name)).toEqual(['VEES']);
    expect(contextPictures(m)[0].code).toMatch(/r0\["VEES \(retired\)"\]\n {2}r0 -\.->\|"replaced by this project"\| own0/);
  });

  it('gives the technical specification, the HLD and the ICD the same picture', () => {
    const g = feed();
    const code = (t: 'tech-spec' | 'hld' | 'icd') => renderFromGraph(g, t).blocks.filter((b) => b.t === 'mermaid' && /context$/.test(b.id)).map((b) => (b as { code: string }).code);
    const [spec, hld, icd] = [code('tech-spec'), code('hld'), code('icd')];
    expect(spec).toHaveLength(1);
    expect(hld).toEqual(spec);
    expect(icd).toEqual(spec);
    const intro = renderFromGraph(g, 'icd').blocks.find((b) => b.id === 'icd:p:context-intro');
    expect(intro && intro.t === 'p' && intro.text).not.toMatch(/dotted line shows people/);
  });

  it('splits a crowded context into data in and data out, each with a title', () => {
    const pics = contextPictures(contextModel(feed(16))!);
    expect(pics).toHaveLength(2);
    expect(pics[0].title).toMatch(/^Part 1 of 2: data into EIS/);
    expect(pics[1].interfaces).toEqual(['IF-03', 'IF-06']);
  });

  it('draws the HLD component view as one box per system, coloured by change type, with counts when large', () => {
    const doc = renderFromGraph(feed(), 'hld');
    const v = doc.blocks.find((b) => b.id === 'hld:mermaid:component-view');
    expect(v && v.t === 'mermaid' && v.code).toMatch(/subgraph s0\["EIS \(this solution\)"\]/);
    if (v?.t === 'mermaid') {
      expect(v.code).toMatch(/subgraph s\d\["VEES \(retired\)"\]/);
      expect(v.code).toContain('subgraph legend["Key"]');
      expect(v.code).toMatch(/class [^\n]*CMP_04[^\n]* changedC/);
    }
    const big = graph((n) => { for (let i = 1; i <= 20; i++) n(`CMP-${i}`, 'component', `Part ${i}`, cmp('Hub', i % 5 ? 'new' : 'changed', i % 2 ? 'code' : 'configuration')); });
    const cv = componentView(big)!;
    expect(cv.counted).toBe(true);
    expect(cv.code).toContain('10 programs: 8 new, 2 changed');
    expect(cv.code).toContain('10 configuration items: 8 new, 2 changed');
    expect(cv.code).toMatch(/class [^\n]*s0_0[^\n]* changedC/);
    expect(cv.code).not.toContain('subgraph legend');
  });

  it('keeps diagram labels on one logical line and cuts only at a word boundary', () => {
    expect(shortLabel('CMP-01 Meridian Enrollment Hub base platform (test and production)', 30)).toBe('CMP-01 Meridian Enrollment Hub base platform (test and production)');
    const cut = shortLabel('one two three four five six seven eight nine ten eleven twelve (thirteen fourteen)', 20, 2);
    expect(cut).toMatch(/^one two three four five six seven\.\.\.$/);
    expect(cut).not.toContain('<br/>');
  });
});

describe('flow pictures: overview, stages and stubs (flows package)', () => {
  // a synthetic 22-step flow across four lanes, with checks that reject to one shared step, a loop back and a hold
  const lanes = ['Partner', 'EIS', 'Held-file review', 'Operations'];
  const big = () => {
    const steps: Record<string, unknown>[] = [];
    const add = (i: number, lane: number, kind: string, label: string, next: { to: string; label?: string }[]) =>
      steps.push({ id: `s${i}`, lane: lanes[lane], laneType: lane === 1 ? 'system' : 'people', kind, label, change: i % 3 ? 'unchanged' : 'new', next });
    add(1, 0, 'start', 'Partner sends the weekly file', [{ to: 's2' }]);
    add(2, 1, 'task', 'Register file', [{ to: 's3' }]);
    for (let i = 3; i <= 17; i++) {
      const decision = i % 4 === 3;
      const lane = i >= 10 && i <= 11 ? 2 : i >= 15 ? 3 : 1;
      add(i, lane, decision ? 'decision' : 'task', decision ? `Check ${i} passes` : i === 13 ? 'One or none [no-match rule to be confirmed]' : `Do step ${i}`,
        decision ? [{ to: `s${i + 1}`, label: 'Yes' }, { to: 's20', label: 'No' }] : [{ to: `s${i + 1}` }]);
    }
    add(18, 3, 'task', 'Send summary', [{ to: 's19' }]);
    add(19, 3, 'end', 'Load complete', []);
    add(20, 1, 'error', 'Reject whole file', [{ to: 's21' }]);
    add(21, 1, 'task', 'Write rejection acknowledgement', [{ to: 's22' }]);
    add(22, 1, 'end', 'File rejected', []);
    return graph((n) => n('FLW-01', 'flow', 'Weekly load (future state)', { state: 'future', description: 'The weekly load.', steps }));
  };

  it('stages a long flow within the cap, with no lone step and no more stubs than steps, and every picture drawable', async () => {
    const { flowStaging, flowPictures } = await import('./flow-diagrams.ts');
    const { tooLargeToDraw } = await import('../../export/diagram.ts');
    const g = big();
    const f = g.get('FLW-01') as GraphNode<import('../../../../shared/types.ts').FlowData>;
    const st = flowStaging(f.data.steps);
    expect(st.stages.length).toBeGreaterThan(1);
    expect(st.stages.length).toBeLessThanOrEqual(Math.ceil(22 / 8) + 1);
    expect(st.stages.flatMap((s) => s.steps).length).toBe(22);
    for (const s of st.stages) expect(s.steps.length).toBeGreaterThan(1);
    const pics = flowPictures(f);
    expect(pics[0].overview).toBe(true);
    expect(pics[0].code).toMatch(/^---\ntitle: "FLW-01 overview: the whole flow in \d+ stages"/);
    expect(pics.filter((p) => p.flowId)).toEqual([pics[pics.length - 1]]);
    for (const p of pics) expect(tooLargeToDraw(p.code)).toBe(false);
    pics.slice(1).forEach((p, i) => {
      expect(p.code).toContain(`FLW-01 stage ${i + 1} of ${st.stages.length}:`);
      const own = st.stages[i].steps.length;
      const stubs = (p.code.match(/"(From|Returns from|Continues in|Back to) stage \d+/g) ?? []).length;
      if (i > 0) expect(stubs).toBeGreaterThan(0);
      expect(stubs).toBeLessThanOrEqual(own);
      // every later stage says where it starts from, and no step is both a "From" and a "Continues" box
      if (i > 0) expect(p.code).toMatch(/(From|Returns from) stage \d+:/);
      const names = (re: RegExp) => [...p.code.matchAll(re)].map((m) => m[1]);
      const from = names(/"From stage \d+: ([^"]+)"/g);
      for (const t of names(/"Continues in stage \d+: ([^"]+)"/g)) expect(from).not.toContain(t);
    });
    // the shared reject step is drawn once, in one stage
    expect(pics.slice(1).filter((p) => /Reject whole file - NEW|Reject whole file"/.test(p.code) && !/(stage|step) \d+: Reject whole file/.test(p.code)).length).toBe(1);
  });

  it('keeps text in brackets, as round brackets, and asks decisions as questions', async () => {
    const { flowPictures, flowText, decisionText } = await import('./flow-diagrams.ts');
    expect(flowText('One or none [no-match rule to be confirmed]')).toBe('One or none (no-match rule to be confirmed)');
    expect(decisionText('Sequence check')).toBe('Sequence check?');
    expect(decisionText('Hold up to 4 hours; supervisor releases or cancels')).not.toMatch(/\?$/);
    const code = flowPictures(big().get('FLW-01') as never).map((p) => p.code).join('\n');
    expect(code).toContain('One or none (no-match rule to be confirmed)');
    expect(code).toContain('Check 3 passes?');
  });

  it('shows the same overview and stages in the HLD as in the process flows document', () => {
    const g = big();
    const pf = renderFromGraph(g, 'process-flows').blocks.filter((b) => b.t === 'mermaid') as Extract<DocBlock, { t: 'mermaid' }>[];
    const hld = renderFromGraph(g, 'hld').blocks.filter((b) => b.t === 'mermaid' && b.refs?.includes('FLW-01')) as Extract<DocBlock, { t: 'mermaid' }>[];
    expect(hld.map((m) => m.code)).toEqual(pf.map((m) => m.code));
    expect(hld[0].code).toContain('overview');
    expect(hld.map((m) => m.flowId)).toEqual(hld.map((_, i) => (i === hld.length - 1 ? 'FLW-01' : undefined)));
  });

  it('draws a short flow whole, with no overview', async () => {
    const { flowPictures } = await import('./flow-diagrams.ts');
    const g = graph((n) => n('FLW-09', 'flow', 'Short', { state: 'future', description: 'x', steps: [
      { id: 'a', lane: 'EIS', kind: 'start', label: 'Start', change: 'new', next: [{ to: 'b' }] },
      { id: 'b', lane: 'EIS', kind: 'decision', label: 'File valid', change: 'new', next: [{ to: 'c', label: 'Yes' }, { to: 'd', label: 'No' }] },
      { id: 'c', lane: 'EIS', kind: 'end', label: 'Loaded', change: 'new', next: [] },
      { id: 'd', lane: 'Operations', kind: 'error', label: 'Rejected', change: 'new', next: [] },
    ] }));
    const pics = flowPictures(g.get('FLW-09') as never);
    expect(pics).toHaveLength(1);
    expect(pics[0]).toMatchObject({ key: 'FLW-09', flowId: 'FLW-09' });
    expect(pics[0].code).toContain('File valid?');
  });
});
