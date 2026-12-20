import { describe, it, expect } from 'vitest';
import type { DocBlock, DocType, FlowData } from '../../../shared/types.ts';
import { eligibilityFixture } from './fixture.ts';
import { loadGraph } from './graph.ts';
import { STAGE_MAX } from './renderers/process-flows.ts';
import { DOC_TYPES, renderFromGraph, renderDoc, blockRefs, isDocType } from './registry.ts';

const ALL = DOC_TYPES.map((m) => m.type);

function textOf(b: DocBlock): string {
  switch (b.t) {
    case 'h': case 'p': case 'callout': return b.text;
    case 'list': return b.items.map((i) => i.text).join('\n');
    case 'table': return [b.columns.join(' '), ...b.rows.map((r) => r.cells.join(' '))].join('\n');
    case 'mermaid': return b.code;
  }
}

describe('document registry', () => {
  it('lists all 31 document types once, each with a title, group, description and formats', () => {
    expect(DOC_TYPES).toHaveLength(31);
    expect(new Set(ALL).size).toBe(31);
    for (const m of DOC_TYPES) {
      expect(isDocType(m.type)).toBe(true);
      expect(m.title.length).toBeGreaterThan(3);
      expect(m.description).toMatch(/\.$/);
      expect(m.formats).toEqual(expect.arrayContaining(['docx', 'pdf', 'md']));
    }
    expect(DOC_TYPES.find((m) => m.type === 'process-flows')!.formats).toContain('drawio');
    expect(DOC_TYPES.find((m) => m.type === 'rtm')!.formats).toContain('xlsx');
  });
});

describe('rendering the seeded eligibility project', () => {
  const { ctx, project } = eligibilityFixture();
  const g = loadGraph(ctx, project.id);

  it.each(ALL)('%s renders a non-empty document with headings, a purpose paragraph and stable unique ids', (type) => {
    const a = renderFromGraph(g, type);
    const b = renderFromGraph(loadGraph(ctx, project.id), type);
    expect(a.blocks.length).toBeGreaterThanOrEqual(3);
    expect(a.blocks[0].t).toBe('p');
    expect(a.blocks.some((x) => x.t === 'h' && x.level === 1)).toBe(true);
    const ids = a.blocks.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(b.blocks.map((x) => x.id));
    expect(JSON.stringify(a.blocks)).toBe(JSON.stringify(b.blocks));
    for (const id of ids) {
      expect(id.startsWith(`${type}:`)).toBe(true);
      expect(id).not.toMatch(/[\/\s]/);
      expect(id, 'ids must come from content identity, not collision suffixes').not.toContain('~');
    }
    // no placeholder copy
    const all = a.blocks.map(textOf).join('\n');
    expect(all).not.toMatch(/lorem|TODO|TBD|\bundefined\b|\[object Object\]|NaN/);
  });

  it.each(ALL)('%s only refers to nodes that exist, and cites something', (type) => {
    const m = renderFromGraph(g, type);
    const refs = m.blocks.flatMap(blockRefs);
    for (const r of refs) expect(g.byId.has(r), `${type} refers to ${r}`).toBe(true);
    expect(m.stats.cited).toBeGreaterThan(0);
  });

  it.each(ALL)('%s flags every statement that rests only on assumption nodes', (type) => {
    const allAssumed = (refs?: string[]) => !!refs?.length && refs.every((r) => g.get(r)?.assumption);
    for (const b of renderFromGraph(g, type).blocks) {
      if (b.t === 'p' && allAssumed(b.refs)) expect(b.assumption, `${b.id}`).toBe(true);
      if (b.t === 'list') for (const i of b.items) if (allAssumed(i.refs)) expect(i.assumption, `${b.id}: ${i.text}`).toBe(true);
      if (b.t === 'table') for (const r of b.rows) if (allAssumed(r.refs)) expect(r.assumption, `${b.id}: ${r.cells[0]}`).toBe(true);
    }
  });

  it('flags blocks built from assumption nodes', () => {
    const dd = renderFromGraph(g, 'data-dictionary');
    const rows = dd.blocks.flatMap((b) => (b.t === 'table' ? b.rows : []));
    expect(rows.find((r) => r.refs?.includes('DE-006'))?.assumption).toBe(true);
    expect(rows.find((r) => r.refs?.includes('DE-002'))?.assumption).toBeFalsy();
    const rtm = renderFromGraph(g, 'rtm');
    const rtmRows = rtm.blocks.flatMap((b) => (b.t === 'table' ? b.rows : []));
    // an inferred requirement with no source sentence is flagged; RTM rows carry no refs (the ids are in the cells)
    expect(rtmRows.find((r) => r.cells[0] === 'REQ-012')?.assumption).toBe(true);
    expect(rtm.stats.assumptions).toBeGreaterThan(0);
    const spec = renderFromGraph(g, 'tech-spec');
    expect(spec.blocks.some((b) => b.t === 'p' && b.assumption && b.id.includes('SEC-tech-spec-03'))).toBe(true);
  });

  it('shows open questions as question callouts and leaves answered ones out', () => {
    // the question log is one table with a status per question: Q-01 is still open, Q-04 is answered
    const oq = renderFromGraph(g, 'open-questions');
    const rows = oq.blocks.flatMap((b) => (b.t === 'table' ? b.rows : []));
    expect(rows.find((r) => r.cells[0] === 'Q-01')?.cells[5]).toBe('Open');
    expect(rows.find((r) => r.cells[0] === 'Q-04')?.cells[5]).toMatch(/^Answered/);
    const spec = renderFromGraph(g, 'tech-spec');
    expect(spec.blocks.some((b) => b.t === 'callout' && b.tone === 'question' && b.refs?.includes('Q-01'))).toBe(true);
  });

  it('builds the tech spec from section nodes in order with carried/changed/new tags, then appendices', () => {
    const spec = renderFromGraph(g, 'tech-spec');
    const h1 = spec.blocks.filter((b): b is Extract<DocBlock, { t: 'h' }> => b.t === 'h' && b.level === 1).map((b) => b.text);
    expect(h1[0]).toMatch(/Purpose and Scope.*CARRIED/);
    expect(h1[1]).toMatch(/Validation Rules.*CHANGED/);
    expect(h1[2]).toMatch(/Error Handling and Rejects.*NEW/);
    expect(h1.some((t) => /Appendix A/.test(t) && /Interface/.test(t))).toBe(true);
    expect(spec.blocks.find((b) => b.id === 'tech-spec:sec:SEC-tech-spec-03:b2' || b.id.startsWith('tech-spec:p:sec:SEC-tech-spec-03:b2'))).toBeTruthy();
  });

  it('falls back to the built-in outline when no sections have been drafted', () => {
    const { ctx: c2, repo, project: p2 } = eligibilityFixture();
    repo.nodeList = repo.nodeList.filter((n) => n.kind !== 'section');
    const spec = renderDoc(c2, p2.id, 'tech-spec');
    const h1 = spec.blocks.filter((b) => b.t === 'h' && b.level === 1).map((b) => (b as { text: string }).text);
    for (const s of ['Purpose and Scope', 'System Context', 'Interfaces', 'File Layout and Data Elements', 'Validation Rules', 'Transformation and Mapping',
      'Load Processing', 'Error Handling and Rejects', 'Acknowledgements', 'Scheduling and Volumes', 'Security and Privacy', 'Operational Monitoring', 'Assumptions and Open Questions']) {
      expect(h1.some((t) => t.includes(s)), s).toBe(true);
    }
    expect(spec.blocks.some((b) => b.t === 'table' && b.rows.some((r) => r.refs?.includes('IF-01')))).toBe(true);
  });

  it('draws one flowchart per flow with swimlanes and NEW/CHANGED steps, plus a step table', () => {
    const pf = renderFromGraph(g, 'process-flows');
    const mer = pf.blocks.filter((b) => b.t === 'mermaid') as { code: string; flowId?: string }[];
    const flow = g.get<FlowData>('FLW-01')!;
    // a long flow is drawn as a one-page overview and then in stages of about STAGE_MAX steps, each printable on one page
    expect(mer.length).toBeGreaterThanOrEqual(Math.ceil(flow.data.steps.length / (STAGE_MAX + 3)));
    if (mer.length > 1) expect(mer[0].code).toMatch(/^---\ntitle: "FLW-01 overview: the whole flow in \d+ stages"\n---\nflowchart TD/);
    for (const m of mer.slice(mer.length > 1 ? 1 : 0)) expect(m.code).toMatch(mer.length > 1 ? /^---\ntitle: "FLW-01 stage \d+ of \d+: steps? \d+[\d, and to]*"\nconfig:\n[\s\S]*?\n---\nflowchart (?:TD|LR)/ : /^(?:---\nconfig:\n[\s\S]*?\n---\n)?flowchart (?:TD|LR)/);
    const code = mer.map((m) => m.code).join('\n');
    for (const lane of new Set(flow.data.steps.map((s) => s.lane))) expect(code).toContain(lane);
    expect(code).toContain('NEW');
    expect(code).toContain('CHANGED');
    // only the last stage carries the flow id: the step table follows it directly
    expect(mer.map((m) => m.flowId)).toEqual(mer.map((_, i) => (i === mer.length - 1 ? 'FLW-01' : undefined)));
    expect(pf.blocks[pf.blocks.indexOf(mer[mer.length - 1] as never) + 1]?.t).toBe('table');
    const table = pf.blocks.find((b) => b.t === 'table');
    expect(table && table.t === 'table' && table.rows.length).toBe(flow.data.steps.length);
  });

  it('marks documents stale when they cite a stale node', () => {
    const tp = renderFromGraph(g, 'test-plan');
    expect(tp.stale).toBe(true);
    expect(tp.staleRefs).toContain('TC-0005');
    expect(renderFromGraph(g, 'glossary').stale).toBe(false);
  });

  it('uses the RAID label from project settings', () => {
    const { ctx: c2, project: p2 } = eligibilityFixture({ raidLabel: 'RAID-D' });
    expect(renderDoc(c2, p2.id, 'raid').title).toBe('RAID-D Log');
  });

  it('traces every requirement to stories, tests and the latest result in the RTM', () => {
    ctx.db.exec(`create table if not exists test_runs (id text primary key, project_id text, ran_at text);
      create table if not exists test_results (id text primary key, run_id text, test_id text, name text, status text, duration_ms integer, message text, ran_at text);
      insert into test_runs values ('r1', '${project.id}', '2027-01-20T10:00:00Z');
      insert into test_results values ('x1', 'r1', 'TC-0002', 'member id', 'failed', 5, null, '2027-01-20T10:00:00Z');`);
    const g2 = loadGraph(ctx, project.id);
    expect(g2.hasResults).toBe(true);
    const rtm = renderFromGraph(g2, 'rtm');
    const rows = rtm.blocks.flatMap((b) => (b.t === 'table' ? b.rows : []));
    const r3 = rows.find((r) => r.cells[0] === 'REQ-003');
    expect(r3).toBeTruthy();
    expect(r3!.cells.join(' ')).toContain('STO-002');
    expect(r3!.cells.join(' ')).toContain('TC-0002');
    expect(r3!.cells.join(' ').toLowerCase()).toContain('failed');
    ctx.db.exec('drop table test_results; drop table test_runs;');
  });

  it('uses the Scrum Guide terms in the Scrum documents', () => {
    const text = JSON.stringify([renderFromGraph(g, 'ceremonies'), renderFromGraph(g, 'dor-dod'), renderFromGraph(g, 'sprint-plan')]).replace(/ceremonies:|"ceremonies"/g, '');
    expect(text).toContain('Daily Scrum');
    expect(text).toContain('forecast, not a commitment');
    expect(text).not.toMatch(/ceremon|stand-up|grooming|Blockers,|accepts the work at the sprint review/i);
  });
  it('scales ceremonies to the sprint length', () => {
    const { ctx: c3, project: p3 } = eligibilityFixture({ sprintLengthDays: 3 });
    const short = renderDoc(c3, p3.id, 'ceremonies');
    const long = renderFromGraph(g, 'ceremonies');
    expect(JSON.stringify(short.blocks)).not.toBe(JSON.stringify(long.blocks));
    expect(short.blocks.map(textOf).join(' ')).toMatch(/3[- ]day|three/i);
  });
});

describe('rendering an empty project', () => {
  const { ctx, empty } = eligibilityFixture();
  const g = loadGraph(ctx, empty.id);

  it.each(ALL)('%s renders a sensible empty state', (type: DocType) => {
    const m = renderFromGraph(g, type);
    expect(m.blocks.length).toBeGreaterThan(1);
    expect(m.blocks[0].t).toBe('p');
    const text = m.blocks.map(textOf).join('\n');
    expect(text).not.toMatch(/lorem|TODO|\bundefined\b|NaN|\[object Object\]/);
    if (type === 'stakeholder-update') expect(text).toMatch(/requirements document/i);
    else if (type !== 'ceremonies' && type !== 'dor-dod') {
      // says what is missing and which stage produces it
      expect(m.blocks.some((b) => b.t === 'callout' && b.tone === 'info' && /stage|once/i.test(b.text)), type).toBe(true);
    }
    for (const r of m.blocks.flatMap(blockRefs)) expect(g.byId.has(r)).toBe(true);
    const ids = m.blocks.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).not.toContain('~');
  });
});
