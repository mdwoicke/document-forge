// How flows are cut into pictures: short flows whole, long flows in few legible stages, one grey box per other stage,
// shared reject exits drawn locally, overview labels that keep their question, and the size estimate against drawings.
import { describe, it, expect } from 'vitest';
import type { FlowData, FlowStep, GraphNode } from '../../../../shared/types.ts';
import { flowStaging, flowPictures, overviewMermaid, stageFeatures, stageScale, estimateFrom, WHOLE_MAX, type LayoutFeatures } from './flow-diagrams.ts';
import { plainLayout, layeredLayout, MIN_SCALE, tooLargeToDraw } from '../../export/diagram.ts';

type Spec = [id: string, lane: string, kind: FlowStep['kind'], label: string, next: (string | [string, string])[]];
const flow = (id: string, specs: Spec[]): GraphNode<FlowData> => ({
  id, kind: 'flow', title: id,
  data: {
    state: 'future', description: '',
    steps: specs.map(([sid, lane, kind, label, next]) => ({
      id: sid, lane, laneType: 'system', kind, label, change: 'new',
      next: next.map((n) => (Array.isArray(n) ? { to: n[0], label: n[1] } : { to: n })),
    })),
  },
} as unknown as GraphNode<FlowData>);

/** A 22-step file intake like the samples: checks that reject to one shared step at the end, then load. */
function intake(): GraphNode<FlowData> {
  const s: Spec[] = [
    ['s1', 'Partner', 'start', 'Partner sends the daily file', ['s2']],
    ['s2', 'Gateway', 'step', 'Place file in the inbound folder', ['s3']],
    ['s3', 'EIS', 'step', 'Poll the inbound folder', ['s4']],
    ['s4', 'EIS', 'decision', 'File name matches convention', [['s5', 'Yes'], ['s20', 'No']]],
    ['s5', 'EIS', 'step', 'Register the file', ['s6']],
    ['s6', 'EIS', 'decision', 'Duplicate file', [['s20', 'Yes'], ['s7', 'No']]],
    ['s7', 'EIS', 'decision', 'Header and trailer valid', [['s8', 'Yes'], ['s20', 'No']]],
    ['s8', 'EIS', 'decision', 'Sequence check', [['s10', 'Next'], ['s9', 'Ahead'], ['s20', 'Other']]],
    ['s9', 'Held-file review', 'decision', 'Hold up to 4 hours; supervisor releases or cancels', [['s10', 'Released'], ['s20', 'Cancelled']]],
    ['s10', 'EIS', 'step', 'Validate every record', ['s11']],
    ['s11', 'EIS', 'decision', 'Failure rate above threshold', [['s20', 'Yes'], ['s12', 'No']]],
    ['s12', 'EIS', 'step', 'Set the file status', ['s13']],
    ['s13', 'EIS', 'step', 'Write file-level acknowledgement', ['s14']],
    ['s14', 'EIS', 'decision', 'File type', [['s15', 'Monthly'], ['s16', 'Daily']]],
    ['s15', 'EIS', 'end', 'Pass to monthly comparison', []],
    ['s16', 'EIS', 'step', 'Resolve member ids', ['s17']],
    ['s17', 'EIS', 'decision', 'Registered after 01:00', [['s18', 'No'], ['s19', 'Yes']]],
    ['s18', 'Loader', 'step', 'Load in the overnight batch', ['s21']],
    ['s19', 'Loader', 'step', 'Load through the online service', ['s21']],
    ['s20', 'EIS', 'error', 'Reject whole file with file error code', ['s22']],
    ['s21', 'EIS', 'end', 'Write record-level acknowledgement', []],
    ['s22', 'EIS', 'end', 'Write file-level rejection acknowledgement', []],
  ];
  return flow('FLW-01', s);
}

const boxCount = (code: string) => {
  const ids = new Set<string>();
  for (const m of code.matchAll(/^\s*([A-Za-z0-9_]+)\s*(?:\[|\(|\{)/gm)) if (m[1] !== 'subgraph' && m[1] !== 'end') ids.add(m[1]);
  return ids.size;
};
const classList = (code: string, cls: string) => [...code.matchAll(/^\s*class (\S+) (\w+)$/gm)].filter((m) => m[2] === cls).flatMap((m) => m[1].split(','));

describe('flow staging', () => {
  it('draws a short legible flow whole, in one picture with no overview', () => {
    const f = flow('FLW-02', [
      ['a', 'EIS', 'start', 'File arrives', ['b']],
      ['b', 'EIS', 'decision', 'File valid', [['c', 'Yes'], ['d', 'No']]],
      ['c', 'EIS', 'step', 'Load the file', ['e']],
      ['d', 'Operations', 'error', 'Reject the file', []],
      ['e', 'EIS', 'end', 'Loaded', []],
    ]);
    const pics = flowPictures(f);
    expect(pics).toHaveLength(1);
    expect(pics[0]).toMatchObject({ key: 'FLW-02', flowId: 'FLW-02' });
    expect(WHOLE_MAX).toBeGreaterThanOrEqual(14);
  });

  it('cuts a long flow into few legible stages with at most two grey boxes each', () => {
    const f = intake();
    const st = flowStaging(f.data.steps);
    expect(st.stages.length).toBeGreaterThan(1);
    expect(st.stages.length).toBeLessThanOrEqual(4);
    expect(st.stages.flatMap((s) => s.steps).length).toBe(22);
    st.stages.forEach((s, i) => {
      expect(stageScale(st, i)).toBeGreaterThanOrEqual(MIN_SCALE);
      expect(s.steps.length).toBeGreaterThanOrEqual(3);
    });
    const pics = flowPictures(f);
    expect(pics[0].overview).toBe(true);
    pics.slice(1).forEach((p, i) => {
      const stubs = classList(p.code, 'stub');
      expect(stubs.length, p.code).toBeLessThanOrEqual(2);
      expect(stubs.length * 3, p.code).toBeLessThanOrEqual(boxCount(p.code));
      expect(stageFeatures(st, i).stubs).toBe(stubs.length);
      // at most one grey box for each other stage and direction
      const named = [...p.code.matchAll(/\(\["((?:From|Returns from|Continues in|Back to) stage \d+|Stage \d+):/g)].map((m) => m[1]);
      expect(new Set(named).size).toBe(named.length);
      expect(tooLargeToDraw(p.code)).toBe(false);
    });
  });

  it('draws the shared reject step in full once and as a red end box in every other stage that uses it', () => {
    const f = intake();
    const st = flowStaging(f.data.steps);
    const home = st.stageOf.get('s20')!;
    const pics = flowPictures(f).slice(1);
    pics.forEach((p, i) => {
      const usesReject = st.stages[i].steps.some((s) => s.next.some((n) => n.to === 's20'));
      if (i === home) {
        expect(p.code).toMatch(/\[\/"Reject whole file with file error code - NEW"\/\]/);
        expect(p.code).not.toContain('Ends at step 20');
      } else {
        expect(p.code.includes('Ends at step 20: Reject whole file with file error code'), p.code).toBe(usesReject);
        if (usesReject) expect(classList(p.code, 'exitRef').length).toBe(1);
        // the reject is never a grey box
        expect(p.code).not.toMatch(/stage \d+: Reject whole file/);
      }
    });
  });

  it('merges several arrows from the same stage and direction into one grey box', () => {
    // stage-sized chunks of five steps each, where two steps of the first chunk lead into the second
    const s: Spec[] = [];
    for (let i = 1; i <= 24; i++) {
      const lane = ['Intake', 'Review', 'Operations'][Math.floor((i - 1) / 4) % 3];
      const next: (string | [string, string])[] = i === 24 ? [] : i % 6 === 2 ? [[`s${i + 1}`, 'Yes'], [`s${i + 5}`, 'No']] : [`s${i + 1}`];
      s.push([`s${i}`, lane, i === 1 ? 'start' : i === 24 ? 'end' : i % 6 === 2 ? 'decision' : 'step', `Step number ${i} of the long flow`, next]);
    }
    const f = flow('FLW-03', s);
    const st = flowStaging(f.data.steps);
    expect(st.stages.length).toBeGreaterThan(1);
    flowPictures(f).slice(1).forEach((p) => {
      const named = [...p.code.matchAll(/\(\["((?:From|Returns from|Continues in|Back to) stage \d+|Stage \d+):/g)].map((m) => m[1]);
      expect(new Set(named).size).toBe(named.length);
    });
  });

  it('cuts a very long flow quickly into as many legible stages as it needs', () => {
    const lanes = ['Partner', 'EIS', 'Review', 'Operations'];
    const s: Spec[] = [];
    for (let i = 1; i <= 50; i++) {
      const decision = i % 4 === 3 && i < 48;
      const kind: FlowStep['kind'] = i === 1 ? 'start' : i === 48 || i === 50 ? 'end' : i === 49 ? 'error' : decision ? 'decision' : 'step';
      const next: (string | [string, string])[] = i >= 48 ? (i === 49 ? ['s50'] : []) : decision ? [[`s${i + 1}`, 'Yes'], ['s49', 'No']] : [`s${i + 1}`];
      s.push([`s${i}`, lanes[Math.floor(i / 5) % 4], kind, `Do the work of step ${i} in this flow`, next]);
    }
    const t0 = Date.now();
    const st = flowStaging(flow('FLW-04', s).data.steps);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(st.stages.flatMap((x) => x.steps).length).toBe(50);
    st.stages.forEach((_, i) => expect(stageScale(st, i)).toBeGreaterThanOrEqual(MIN_SCALE));
  });

  it('names overview stages by what they do and never shows an answer without its question', () => {
    const f = intake();
    const st = flowStaging(f.data.steps);
    const ov = overviewMermaid(f, st)!;
    for (const m of ov.matchAll(/\|"([^"]+)"\|/g)) {
      const text = m[1].replace(/^Back: /, '');
      expect(['Yes', 'No', 'Daily', 'Monthly', 'Next', 'Other']).not.toContain(text);
    }
    // a stage that holds a step that does something is not named after a question
    for (const [i, stage] of st.stages.entries()) {
      const name = new RegExp(`st${i + 1}\\["<b>[^<]*</b><br/>([^"]*)"`).exec(ov)![1];
      const doing = stage.steps.filter((s) => s.kind === 'step' || s.kind === 'start');
      if (doing.length) expect(stage.steps.find((s) => s.label.startsWith(name.replace(/\.\.\.$/, '')))?.kind, name).not.toBe('decision');
    }
  });

  it('asks for the layered layout in each stage picture, and the exporter can drop it', () => {
    const pics = flowPictures(intake());
    for (const p of pics.slice(1)) {
      expect(p.code).toMatch(/^---\ntitle: "FLW-01 stage \d+ of \d+: [^"]+"\nconfig:\n {2}layout: layered\n/);
      const plain = plainLayout(p.code)!;
      expect(plain).toMatch(/^---\ntitle: "FLW-01 stage \d+ of \d+: [^"]+"\n---\nflowchart (TD|LR)/);
      expect(plain).not.toContain('layered');
    }
    expect(plainLayout(pics[0].code)).toBeUndefined(); // the overview keeps Mermaid's default layout
  });

  it('can redraw a flowchart under the floor with the compact layered layout, keeping its title', () => {
    expect(layeredLayout('flowchart LR\n  a --> b')).toBe('---\nconfig:\n  layout: layered\n  flowchart:\n    rankSpacing: 20\n    nodeSpacing: 25\n---\nflowchart LR\n  a --> b');
    expect(layeredLayout('---\ntitle: "T"\n---\nflowchart TD\n  a --> b')).toMatch(/^---\ntitle: "T"\nconfig:\n {2}layout: layered\n[\s\S]*\n---\nflowchart TD\n/);
    expect(plainLayout(layeredLayout('flowchart LR\n  a --> b')!)).toBe('flowchart LR\n  a --> b');
    const stage = flowPictures(intake())[1].code;
    expect(layeredLayout(stage)).toBeUndefined(); // a picture that sets its own config is left as it is
    expect(layeredLayout('sequenceDiagram\n  a->>b: hi')).toBeUndefined();
  });
});

describe('flow picture size estimate', () => {
  // measured: Mermaid 12.4.1 drawings (layered layout, top to bottom) of stages of the sample projects, CSS pixels
  const drawn: { f: LayoutFeatures; w: number; h: number }[] = [
    { f: { along: 588, bands: 588, across: 290, levels: 3, lanes: 2, pieces: 1, ranks: 4, boxes: 4 }, w: 309, h: 673 },
    { f: { along: 417, bands: 564, across: 870, levels: 3, lanes: 3, pieces: 2, ranks: 3, boxes: 6 }, w: 967, h: 577 },
    { f: { along: 997, bands: 1021, across: 580, levels: 5, lanes: 4, pieces: 1, ranks: 7, boxes: 9 }, w: 1181, h: 1021 },
    { f: { along: 823, bands: 823, across: 580, levels: 3, lanes: 2, pieces: 1, ranks: 5, boxes: 6 }, w: 532, h: 975 },
    { f: { along: 775, bands: 505, across: 380, levels: 3, lanes: 2, pieces: 1, ranks: 5, boxes: 5 }, w: 759, h: 690 },
    { f: { along: 1884, bands: 1884, across: 580, levels: 6, lanes: 4, pieces: 1, ranks: 12, boxes: 13 }, w: 1015, h: 2318 },
    { f: { along: 1160, bands: 1160, across: 380, levels: 6, lanes: 4, pieces: 1, ranks: 8, boxes: 8 }, w: 827, h: 1233 },
    { f: { along: 580, bands: 580, across: 380, levels: 3, lanes: 2, pieces: 1, ranks: 4, boxes: 4 }, w: 407, h: 729 },
  ];

  it('stays close to the drawings, erring on the large side', () => {
    let over = 0;
    for (const d of drawn) {
      const e = estimateFrom(d.f, 'TD');
      // never more than a third too small or two thirds too large in either direction
      expect(e.w / d.w).toBeGreaterThan(0.67);
      expect(e.h / d.h).toBeGreaterThan(0.67);
      expect(e.w / d.w).toBeLessThan(1.67);
      expect(e.h / d.h).toBeLessThan(1.67);
      if (e.w >= d.w && e.h >= d.h) over++;
    }
    expect(over).toBeGreaterThanOrEqual(drawn.length / 2);
  });
});
