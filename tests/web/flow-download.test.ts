// Downloading a flow as a picture: the record comes first, the footer, the pins as numbers only, the earlier drawing,
// and nothing saved when a step fails. Invented data; the browser's parts are stand-ins.
import { describe, expect, it } from 'vitest';
import { XMLParser } from 'fast-xml-parser';
import type { FlowData, GraphNode } from '../../shared/types.ts';
import type { FlowPins, PinItem } from '../../shared/pins.ts';
import { layoutLanes } from '../../shared/flowlanes.ts';
import { dayText, drawingNote, hasPins, pictureFooter, picturePins, savePicture, stateWords, type PictureJob, type PictureSteps } from '../../web/src/screens/design/flow-download.ts';

const MARKING = 'Internal delivery use only. Made up for this test.';
const rec = { marking: MARKING, projectKey: 'DEMO', projectName: 'Demo project', at: '2026-12-20T12:00:00.000Z' };
const data: FlowData = {
  state: 'future', description: 'How a file <arrives> & is checked.',
  steps: [
    { id: 's1', label: 'Send the file', kind: 'start', lane: 'Sender', laneType: 'people', change: 'unchanged', next: [{ to: 's2' }] },
    { id: 's2', label: 'Check the file', kind: 'end', lane: 'Gateway', laneType: 'system', change: 'new', next: [] },
  ],
} as unknown as FlowData;
const flow = { id: 'FLW-09', kind: 'flow', title: 'File check', data } as unknown as GraphNode<FlowData>;
const item = (id: string, over: Partial<PinItem> = {}) => ({ id, kind: 'backlog', title: `Secret title ${id}`, detail: `Secret detail ${id}`, tray: 'business', reqIds: [], noSource: false, placement: 'person', why: 'Placed by Pat', movedBy: 'Pat', suggestedStepId: null, ...over }) as PinItem;
const trays = { business: 0, technical: 0, config: 0, irad: 0 };
const pins: FlowPins = {
  flowId: 'FLW-09', flowTitle: 'File check', setAside: [], counts: trays, placed: 1, unplaced: 2, byPerson: 1,
  pins: [
    { n: 0, stepId: null, stepLabel: 'Whole flow', items: [item('A'), item('B')], amber: true, trays },
    { n: 1, stepId: 's2', stepLabel: 'Check the file', items: [item('C')], amber: false, trays },
  ],
};

function stand(over: Partial<PictureSteps> = {}) {
  const calls: string[] = [];
  const saved: { blob: Blob; name: string }[] = [];
  const sent: unknown[] = [];
  const steps: PictureSteps = {
    record: async (_p, _f, body) => { calls.push('record'); sent.push(body); return rec; },
    layout: async (f) => { calls.push('layout'); return layoutLanes(f); },
    fontCss: async () => { calls.push('fonts'); return '@font-face{font-family:"X"}'; },
    mermaid: async () => { calls.push('mermaid'); return async (footer) => ({ svg: `<svg>${footer.join('|')}</svg>`, width: 10, height: 10 }); },
    check: () => { calls.push('check'); },
    png: async () => { calls.push('png'); return new Blob(['png']); },
    save: (blob, name) => { calls.push('save'); saved.push({ blob, name }); },
    ...over,
  };
  return { steps, calls, saved, sent };
}
const job = (over: Partial<PictureJob> = {}): PictureJob => ({ projectKey: 'DEMO', flow, format: 'svg', earlier: false, code: 'flowchart TB', pins, ...over });

describe('the words of a picture', () => {
  it('says the state and the day', () => {
    expect(stateWords('future')).toBe('Future state');
    expect(stateWords('current')).toBe('Current state');
    expect(dayText(rec.at)).toBe('20 December 2026');
    expect(dayText('nonsense')).toBe('Date not known');
  });
  it('names the project, the flow, the state, the day and the marking', () => {
    expect(pictureFooter(flow, rec)).toEqual(['Demo project (DEMO) · FLW-09 File check · Future state · 20 December 2026', MARKING]);
  });
  it('adds one line about pins, and explains the second ring only when a step has one', () => {
    expect(pictureFooter(flow, rec, pins)[2]).toBe('Pins are suggestions until a person places them.');
    const amber = { ...pins, pins: pins.pins.map((p) => ({ ...p, amber: true })) };
    expect(pictureFooter(flow, rec, amber)[2]).toBe('Pins are suggestions until a person places them. A pin with a second ring holds an item with no source sentence.');
    expect(pictureFooter(flow, rec, { ...pins, pins: [] })).toHaveLength(2);
  });
  it('takes numbers from the pins and nothing else', () => {
    expect(picturePins(pins)).toEqual({ pins: [{ stepId: 's2', n: 1, amber: false }], wholeFlowPin: { n: 0, count: 2 } });
    expect(picturePins(undefined)).toEqual({ pins: [] });
    expect(hasPins(undefined)).toBe(false);
    expect(hasPins(pins)).toBe(true);
  });
});

describe('the line over a flow that is not in lanes', () => {
  it('promises that nothing is missing only once the earlier drawing is there', () => {
    expect(drawingNote(undefined, undefined)).toBeUndefined();
    expect(drawingNote(undefined, 'drawn')).toBeUndefined();
    expect(drawingNote('why', undefined)).toBe('Lanes could not be drawn for this flow (why).');
    expect(drawingNote('why', 'drawn')).toBe('Lanes could not be drawn for this flow (why). It is shown in the earlier drawing; nothing is missing.');
    for (const bad of ['large', 'text'] as const) for (const failed of ['why', undefined]) {
      expect(drawingNote(failed, bad)).not.toContain('nothing is missing');
      expect(drawingNote(failed, bad)).toContain('Its steps are in the table below.');
    }
  });
});

describe('saving a picture', () => {
  it('draws and checks, then asks the server, then saves with the footer it gave', async () => {
    const s = stand();
    expect(await savePicture(job(), s.steps)).toBe('DEMO-FLW-09-file-check.svg');
    expect(s.calls).toEqual(['layout', 'fonts', 'check', 'record', 'check', 'save']);
    expect(s.sent).toEqual([{ format: 'svg', pins: true }]);
    const svg = await s.saved[0].blob.text();
    expect(s.saved[0].blob.type).toContain('image/svg+xml');
    const text = JSON.stringify(new XMLParser({ ignoreAttributes: true, trimValues: false }).parse(svg));
    for (const t of ['Send the file', 'Check the file', 'Sender', 'Gateway', MARKING, 'Whole flow: 2 items not tied to one step']) expect(text).toContain(t);
    expect(svg).not.toMatch(/Secret|Pat\b|var\(--/);
    expect(svg).toContain('data-pin="1"');
  });
  it('leaves the pins out when they are not wanted or there are none', async () => {
    for (const p of [undefined, { ...pins, pins: [] }]) {
      const s = stand();
      await savePicture(job({ pins: p }), s.steps);
      expect(s.sent).toEqual([{ format: 'svg', pins: false }]);
      expect(await s.saved[0].blob.text()).not.toMatch(/class="pin"|Pins are suggestions/);
    }
  });
  it('makes no file when the download cannot be recorded', async () => {
    const s = stand({ record: async () => { throw new Error('The server did not answer.'); } });
    await expect(savePicture(job(), s.steps)).rejects.toThrow('The server did not answer.');
    expect(s.calls).not.toContain('save');
    expect(s.saved).toEqual([]);
  });
  it('saves a PNG through the size check, and nothing when that fails', async () => {
    const s = stand();
    expect(await savePicture(job({ format: 'png' }), s.steps)).toBe('DEMO-FLW-09-file-check.png');
    expect(s.calls).toContain('png');
    const bad = stand({ png: async () => { throw new Error('This picture is too large to save as one PNG at a readable size.'); } });
    await expect(savePicture(job({ format: 'png' }), bad.steps)).rejects.toThrow('too large');
    expect(bad.calls).not.toContain('save');
  });
  it('records nothing when the picture cannot be made', async () => {
    const no = async () => { throw new Error('not made'); };
    const cases: [Partial<PictureSteps>, Partial<PictureJob>, string][] = [
      [{ fontCss: no }, {}, 'not made'], [{ mermaid: no }, { earlier: true }, 'not made'], [{ mermaid: async () => no }, { earlier: true }, 'not made'],
      [{ check: () => { throw new Error('not sound'); } }, {}, 'not sound'],
      [{ mermaid: async () => async () => ({ svg: '<svg/>', width: 900, height: 17000 }) }, { earlier: true, format: 'png' }, 'too large to save as one PNG'],
    ];
    for (const [over, want, words] of cases) {
      const s = stand(over);
      await expect(savePicture(job(want), s.steps)).rejects.toThrow(words);
      expect(s.calls).not.toContain('record');
      expect(s.saved).toEqual([]);
    }
  });
  it('makes no picture of steps whose ids cannot be told apart, in either drawing', async () => {
    const twins = { ...flow, data: { ...data, steps: [{ ...data.steps[0], id: 's-1' }, { ...data.steps[1], id: 's_1' }] } } as typeof flow;
    for (const earlier of [false, true]) {
      const s = stand();
      await expect(savePicture(job({ flow: twins, earlier }), s.steps)).rejects.toThrow('This flow cannot be drawn, because two of its steps have ids that cannot be told apart. Nothing was downloaded.');
      expect(s.calls).toEqual([]);
    }
  });
  it('saves the earlier drawing without pins, by choice and when lanes cannot be drawn', async () => {
    const s = stand();
    await savePicture(job({ earlier: true }), s.steps);
    expect(s.calls).toEqual(['mermaid', 'check', 'record', 'check', 'save']);
    expect(s.sent).toEqual([{ format: 'svg', pins: false }]);
    expect(await s.saved[0].blob.text()).not.toContain('Pins are');
    const f = stand({ layout: async () => ({ ok: false, reason: 'too many steps' }) });
    await savePicture(job(), f.steps);
    expect(f.calls).toContain('mermaid');
    expect(f.sent).toEqual([{ format: 'svg', pins: false }]); // no pins in the file, so none in the record
    expect(await f.saved[0].blob.text()).not.toContain('Pins are');
  });
});
