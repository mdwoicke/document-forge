// What a model wrote is checked before a person sees it.
import { describe, expect, it } from 'vitest';
import type { AskBlock } from '../../../shared/ask.ts';
import type { AskEnv, DatasetResult } from './types.ts';
import type { AskDraft } from './prompts.ts';
import { checkDraft, cleanFollowUps, cleanMermaid, cleanText, LIMITS, stripTags } from './validate.ts';

const nodes = new Map(['REQ-001', 'REQ-002', 'CAP-2.1'].map((id) => [id, { id, kind: 'requirement', title: `Title of ${id}`, status: 'draft' }]));
const env = { project: { id: 'p1' }, ctx: { repo: { node: (_p: string, id: string) => nodes.get(id) } } } as unknown as AskEnv;
const chart: AskBlock = { type: 'bars', title: 'By status', data: [{ label: 'Draft', value: 7 }] };
const read: DatasetResult[] = [
  { label: 'Requirements by status', text: 'Total 1,250. Draft 7, approved 12.', visuals: { byStatus: chart }, refs: [{ id: 'screen:requirements', kind: 'screen', title: 'Requirements', route: '/p/X/requirements' }] },
  { label: 'Unused', text: 'none', refs: [{ id: 'screen:tests', kind: 'screen', title: 'Tests' }] },
];
const run = (blocks: AskDraft['blocks'], over: Partial<AskDraft> = {}) => checkDraft(env, { blocks, ids: [], followUps: [], ...over }, read, 'Profile', 'How many?');

describe('checkDraft', () => {
  it('places a known visual once and drops unknown datasets, keys and inherited names', () => {
    const v = (dataset: number, key: string) => ({ type: 'visual' as const, dataset, key });
    const out = run([{ type: 'text', md: 'Seven.' }, v(1, 'byStatus'), v(1, 'byStatus'), v(0, 'byStatus'), v(9, 'byStatus'), v(1, 'nope'), v(1, 'toString'), v(2, 'byStatus')]);
    expect(out.blocks).toEqual([{ type: 'text', md: 'Seven.' }, chart]);
    expect(out.refs.map((r) => r.id)).toEqual(['screen:requirements']);
  });

  it('keeps only ids that exist, from the text and from the id list', () => {
    const out = run([{ type: 'text', md: 'See REQ-001, CAP-2.1 and REQ-999.' }], { ids: ['REQ-002', 'NOPE-1', 'constructor'] });
    expect(out.refs.map((r) => r.id)).toEqual(['REQ-001', 'CAP-2.1', 'REQ-002']);
  });

  it('drops a chart whose numbers are not in the data', () => {
    const bars = (value: number) => ({ type: 'bars' as const, title: 'T', unit: null, data: [{ label: 'REQ-001 first', value }] });
    expect(run([{ type: 'text', md: 'x' }, bars(1250)]).blocks[1]).toEqual({ type: 'bars', title: 'T', data: [{ label: 'REQ-001 first', value: 1250, ref: 'REQ-001' }] });
    expect(run([{ type: 'text', md: 'x' }, bars(41)]).blocks).toHaveLength(1);
  });

  it('caps blocks, rows, columns, bars and slices, and marks id and number columns', () => {
    const many = Array.from({ length: 30 }, () => ({ type: 'text' as const, md: 'x' }));
    expect(run(many).blocks).toHaveLength(LIMITS.blocks);
    const wide = run([{ type: 'table', title: null, columns: Array.from({ length: 11 }, (_, i) => `C${i}`), rows: Array.from({ length: 55 }, () => ['REQ-001', '12', null]) }]).blocks[1];
    expect(wide).toMatchObject({ type: 'table', total: 55 });
    if (wide.type !== 'table') throw new Error('table expected');
    expect(wide.rows).toHaveLength(40);
    expect(wide.columns).toHaveLength(8);
    expect(wide.columns[0]).toMatchObject({ ids: true });
    expect(wide.columns[1]).toMatchObject({ align: 'right' });
    const data = Array.from({ length: 25 }, (_, i) => ({ label: `L${i}`, value: 7 }));
    const out = run([{ type: 'bars', title: 'B', unit: 'items', data }, { type: 'ring', title: 'R', data }]).blocks;
    expect((out[1] as { data: unknown[] }).data).toHaveLength(20);
    expect((out[2] as { data: unknown[] }).data).toHaveLength(6);
  });

  it('adds a text block when the model gave none', () => {
    expect(run([{ type: 'visual', dataset: 1, key: 'byStatus' }]).blocks.map((b) => b.type)).toEqual(['text', 'bars']);
    expect(run([]).blocks).toHaveLength(1);
  });
});

describe('text and diagrams', () => {
  it('removes HTML and em-dashes, keeps comparisons, cuts long text', () => {
    expect(cleanText('<b>Bold</b> <script>x</script>a < b and 3 > 2 \u2014 fine<!-- no -->')).toBe('Bold xa < b and 3 > 2, fine');
    expect(stripTags('<img src=x onerror=alert(1)>ok')).toBe('ok');
    expect(cleanText('word '.repeat(3000)).length).toBeLessThanOrEqual(6000);
  });
  it('accepts known Mermaid only', () => {
    expect(cleanMermaid('```mermaid\nflowchart LR\n A-->B\n click A "javascript:x"\n```')).toBe('flowchart LR\n A-->B');
    expect(cleanMermaid('stateDiagram-v2\n a-->b')).toBeTruthy();
    expect(cleanMermaid('%%{init: {"securityLevel":"loose"}}%%\ngraph TD\nA["x<br/>y<img src=x>"]')).toBe('graph TD\nA["x<br/>y"]');
    expect(cleanMermaid('hello there')).toBeUndefined();
    expect(cleanMermaid(`graph TD\n${'A-->B\n'.repeat(1200)}`)).toBeUndefined();
  });
  it('keeps at most three short, different follow-ups', () => {
    expect(cleanFollowUps(['How many?', 'A?', 'a', 'x'.repeat(130), 'B?', 'C?', 'D?'], 'how many')).toEqual(['A?', 'B?', 'C?']);
  });
});
