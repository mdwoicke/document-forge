// Release documents: runbook, cutover and rollback, release notes, training and change.
import { describe, it, expect } from 'vitest';
import type { ComponentData, DocBlock, DocModel, GraphNode, InterfaceData, TestData } from '../../../../shared/types.ts';
import { tooLargeToDraw } from '../../export/diagram.ts';
import { stepRange } from './release-diagrams.ts';
import { eligibilityFixture } from '../fixture.ts';
import { loadGraph } from '../graph.ts';
import { renderFromGraph } from '../registry.ts';
import { exportMarkdown } from '../../export/md.ts';
import { computePlan } from '../../plan/planner.ts';
import { endSentence, measure, schedulePhrase, smokeTests, cutoverChecks, firstRunChecks, releaseDates, longDate, interfaceKind, partnerOf, hubSystem } from './release-common.ts';
import { requirementStatus } from './release-notes.ts';
import { audiences, peopleLanes, onCallGroups } from './training-change.ts';
import { rollbackAction } from './cutover-rollback.ts';
import { errorRule } from './runbook.ts';
import { resultView } from './testing-common.ts';

const { ctx, project, empty } = eligibilityFixture();
const g = loadGraph(ctx, project.id);
const md = (m: DocModel) => exportMarkdown(m, { projectKey: project.key, projectName: project.name } as never);
const docs = ['runbook', 'cutover-rollback', 'release-notes', 'training-change'] as const;

describe('release document helpers', () => {
  it('ends a sentence once, keeping a question mark', () => {
    expect(endSentence('Override justified?')).toBe('Override justified?');
    expect(endSentence('Load the file')).toBe('Load the file.');
    expect(endSentence('Load the file.')).toBe('Load the file.');
  });

  it('reads the measurable part of a statement', () => {
    expect(measure('Changes shall reach the partner within one hour.')).toMatch(/one hour/);
    expect(measure('The service shall be available 99.5% of the time.')).toMatch(/99\.5%/);
  });

  it('reads a schedule from a description', () => {
    expect(schedulePhrase('Polls every folder every 15 minutes from 05:00 to 22:00.')).toMatch(/every 15 minutes/);
    expect(schedulePhrase('Runs daily at 06:00 and writes a report.')).toMatch(/daily at 06:00/i);
  });

  it('picks at most twelve smoke tests, none of them changing data or clocks', () => {
    const smoke = smokeTests(g);
    expect(smoke.length).toBeLessThanOrEqual(12);
    for (const t of smoke as GraphNode<TestData>[]) expect(`${t.title} ${t.data?.expected ?? ''}`).not.toMatch(/\b(clock|approve|delete|purge|override)\b/i);
  });

  it('runs at cutover only checks that need no schedule and load no business data, and lists timed checks after go-live', () => {
    for (const c of cutoverChecks(g)) expect(c.t.title).not.toMatch(/\b\d{1,2}:\d{2}\b|nightly|daily|weekly|monthly|quarter|\bload(?:s|ed)? (?:in)?to\b/i);
    for (const f of firstRunChecks(g)) expect(f.due).toMatch(/after go-live/);
  });

  it('takes go-live from the release plan', () => {
    const plan = computePlan(g);
    const goLive = plan.release.milestones.find((m) => m.key === 'cutover')?.start;
    expect(goLive).toBeTruthy();
    expect(releaseDates(g).goLive).toBe(goLive);
  });
});

describe.each(docs)('%s', (type) => {
  const text = md(renderFromGraph(g, type));

  it('uses plain words: no internal terms, no exporter artefacts, no doubled punctuation', () => {
    expect(text).not.toMatch(/\bgraph\b|\bnode\b|\bstale\b|pipeline stage|heuristic/i);
    expect(text).not.toMatch(/Assumption: - /);
    expect(text).not.toMatch(/\?\./);
    expect(text).not.toContain('—');
  });

  it('renders an empty project without failing', () => {
    expect(() => renderFromGraph(loadGraph(ctx, empty.id), type)).not.toThrow();
  });
});

describe('release notes', () => {
  it('counts every requirement once and never calls one with an open item verified', () => {
    const st = requirementStatus(g);
    expect(st.length).toBe(g.kind('requirement').length);
    for (const s of st.filter((x) => x.delivery === 'verified')) {
      expect(s.items).toEqual([]);
      // verified means a real run with a confirmed value; a reference result never counts
      for (const t of g.in(s.req.id, 'verifies')) expect(resultView(g, t as GraphNode<TestData>).verified).toBe(true);
    }
    const text = md(renderFromGraph(g, 'release-notes'));
    expect(text).toMatch(/\| Verified \| \d+ of \d+/);
    expect(text).not.toMatch(/\| Passed \|/);
    const goLive = releaseDates(g).goLive;
    if (goLive) expect(text).toContain(longDate(goLive));
  });
});

describe('training and change plan', () => {
  it('keeps people lanes for the other documents that use them', () => {
    expect(Array.isArray(peopleLanes(g))).toBe(true);
  });

  it('keeps every people lane of the flows as its own group', () => {
    const auds = audiences(g);
    for (const l of peopleLanes(g)) expect(auds.filter((a) => a.lane?.lane === l.lane)).toHaveLength(1);
    expect(new Set(auds.filter((a) => a.lane).map((a) => a.name)).size).toBe(peopleLanes(g).length);
  });

  it('includes every outside party that sends or receives data', () => {
    const names = audiences(g).flatMap((a) => [a.name, ...a.aliases]);
    const hub = hubSystem(g);
    for (const i of g.kind<InterfaceData>('interface').filter((x) => ['file', 'event', 'load', 'service'].includes(interfaceKind(x)))) {
      const p = partnerOf(i);
      if (p && p !== hub) expect(names.some((n) => n.toLowerCase().includes(p.toLowerCase().split(' ')[0]))).toBe(true);
    }
  });
});

describe('cutover and rollback', () => {
  it('never rolls back by weakening security or re-enabling a retirement', () => {
    for (const c of g.kind<ComponentData>('component')) {
      const a = rollbackAction(c as GraphNode<ComponentData>, () => []) ?? '';
      expect(a).not.toMatch(/disable encryption|re-enable retire|remove .*keys/i);
    }
  });
});

describe('runbook', () => {
  it('turns an error rule into a situation and an action', () => {
    const r = errorRule('When the partner returns E409 (sequence gap, duplicate), the system shall resend from the last acknowledged event.');
    expect(r?.situation).toMatch(/E409/);
    expect(r?.situation).toMatch(/duplicate/);
  });
});

describe('training and change plan wording', () => {
  it('writes each topic in words, lists each lead once and never treats Directory as a director', () => {
    const text = md(renderFromGraph(g, 'training-change'));
    expect(text).not.toMatch(/What the requirements ask of them/);
    const leads = /Leads and approvers: ([^|]+)\|/.exec(text)?.[1].split('; ').map((x) => x.trim()) ?? [];
    expect(new Set(leads).size).toBe(leads.length);
    // a team whose name holds "Directory" is a working group, never a lead or approver
    for (const a of audiences(g).filter((x) => /directory/i.test(x.name))) expect(a.relations.has('lead')).toBe(false);
    if (onCallGroups(g).length) expect(text).toMatch(/On-call and production operations/);
  });
});

describe('cutover timeline and rollback decision tree', () => {
  const m = renderFromGraph(g, 'cutover-rollback');
  const blocks = m.blocks as DocBlock[];
  const table = (key: string) => blocks.find((b) => b.t === 'table' && b.id.endsWith(`table:${key}`)) as Extract<DocBlock, { t: 'table' }>;
  const timeline = blocks.filter((b): b is Extract<DocBlock, { t: 'mermaid' }> => b.t === 'mermaid' && /cutover-timeline/.test(b.id));
  const tree = blocks.find((b): b is Extract<DocBlock, { t: 'mermaid' }> => b.t === 'mermaid' && /rollback-tree/.test(b.id));

  it('writes step numbers compactly', () => {
    expect(stepRange([1, 2, 3, 5])).toBe('1 to 3 and 5');
    expect(stepRange([14, 15])).toBe('14 and 15');
    expect(stepRange([7])).toBe('7');
  });

  it('draws the timeline before the step table, every step exactly once, each part legible', () => {
    expect(timeline.length).toBeGreaterThan(0);
    const order = blocks.map((b) => b.id);
    expect(order.indexOf(timeline[0].id)).toBeLessThan(order.indexOf(table('cutover').id));
    expect(order.indexOf('cutover-rollback:p:cutover-timeline-intro')).toBeLessThan(order.indexOf(timeline[0].id));
    const seen: number[] = [];
    for (const d of timeline) {
      expect(tooLargeToDraw(d.code)).toBe(false);
      expect(d.code).toMatch(/^---\ntitle: /);
      for (const mm of d.code.matchAll(/Steps? ([\d ,andto]+?)<br\/>|step (\d+):/g)) {
        const txt = (mm[1] ?? mm[2]).trim();
        for (const part of txt.split(/, | and /)) {
          const r = /^(\d+) to (\d+)$/.exec(part);
          if (r) for (let k = Number(r[1]); k <= Number(r[2]); k++) seen.push(k); else seen.push(Number(part));
        }
      }
    }
    // the retire decision covers its steps in the box after it, so every step number appears once
    const n = table('cutover').rows.length;
    expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
  });

  it('marks the point of no return, and go/no-go 1 does not lead to a rollback', () => {
    const all = timeline.map((d) => d.code).join('\n');
    const ponrRow = table('cutover').rows.find((r) => /Point of no return/.test(r.cells[5]));
    if (ponrRow) expect(all).toMatch(/\{\{"Point of no return: after /);
    const g1 = /(\S+)\{"Go\/no-go 1/.exec(all)?.[1];
    expect(g1).toBeTruthy();
    expect(all).toMatch(new RegExp(`${g1} -->\\|"No go"\\| stop`));
    expect(all).toMatch(/-->\|"No go"\| rb/);
  });

  it('asks every "roll back when" row, in order, and names the rollback steps', () => {
    expect(tree).toBeTruthy();
    expect(tooLargeToDraw(tree!.code)).toBe(false);
    const crit = table('rollback-criteria').rows;
    expect(tree!.code).toContain(`${crit.length} conditions`);
    let at = -1;
    for (const r of crit) {
      const key = /^(.+?) cannot send or receive/.exec(r.cells[0])?.[1] ?? /(REQ-\d+)/.exec(r.cells[0])?.[1] ?? (/smoke test/.test(r.cells[0]) ? 'smoke test' : 'loaded incorrectly');
      const pos = tree!.code.indexOf(key);
      expect(pos).toBeGreaterThan(-1);
      expect(pos).toBeGreaterThanOrEqual(at);
      at = pos;
    }
    const steps = table('rollback-steps').rows.length;
    expect(tree!.code).toMatch(new RegExp(`rollback steps 1 to ${steps}\\b|rollback steps 1 to \\d+ and ${steps}\\b`));
    expect(tree!.code).toContain('Continue cutover');
    for (const d of new Set(crit.map((r) => r.cells[2]))) expect(tree!.code).toContain(d);
  });

  it('prints a sentence and no picture when there is nothing to cut over', () => {
    const e = renderFromGraph(loadGraph(ctx, empty.id), 'cutover-rollback');
    expect(e.blocks.some((b) => b.t === 'mermaid')).toBe(false);
  });
});
