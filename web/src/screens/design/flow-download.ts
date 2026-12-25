// Downloading one flow as a picture from Design > Flows. The drawing is made and checked first, so a picture that cannot
// be made leaves no record. Then the server is told (one audit row; its answer holds the marking line, the project and
// the time for the footer), and only after that worked is the file finished and saved.
// The picture holds pin numbers only: never what is on a pin, and never anything about a person.
import type { FlowData, GraphNode } from '../../../../shared/types.ts';
import type { FlowPins } from '../../../../shared/pins.ts';
import type { LaneFailure, LaneLayout } from '../../../../shared/flowlanes.ts';
import { LIGHT_PALETTE, lanesSvg, type LaneSvgOptions } from '../../../../shared/flowlanes-svg.ts';
import { idClash } from '../../../../shared/flowmermaid.ts';
import type { EarlierResult } from '../../components/flow/LaneDiagram.tsx';
import { TOO_LARGE, pictureName, pngPlan } from '../../components/viewer/viewer-logic.ts';

export type PictureFormat = 'svg' | 'png';
export interface ExportRecord { marking: string; projectKey: string; projectName: string; at: string }
export interface PictureJob {
  projectKey: string;
  flow: GraphNode<FlowData>;
  format: PictureFormat;
  /** the screen shows the earlier (Mermaid) drawing, so the file does too */
  earlier: boolean;
  /** the Mermaid text of the flow */
  code: string;
  /** the flow's pins, when they are wanted in the picture */
  pins?: FlowPins;
}
export interface Picture { svg: string; width: number; height: number }
/** What making a picture needs from outside: the real ones are in browserSteps(), tests pass their own. */
export interface PictureSteps {
  record(projectKey: string, flowId: string, body: { format: PictureFormat; pins: boolean }): Promise<ExportRecord>;
  layout(flow: FlowData): Promise<LaneLayout | LaneFailure>;
  fontCss(): Promise<string>;
  /** Draws the Mermaid text once, and gives back what puts a footer under that drawing. */
  mermaid(code: string): Promise<(footer: string[]) => Promise<Picture>>;
  /** Throws when the text is not sound XML, so a broken file is never saved. */
  check(svg: string): void;
  png(svg: string, w: number, h: number): Promise<Blob>;
  save(blob: Blob, fileName: string): void;
}

export const stateWords = (s: FlowData['state']) => (s === 'future' ? 'Future state' : 'Current state');

/**
 * The line over a flow that is not shown in lanes, or nothing. `failed`: why there are no lanes, when lanes were asked for.
 * `earlier`: how the earlier drawing went; undefined while it is still being made, so nothing is promised too soon.
 */
export function drawingNote(failed: string | undefined, earlier: EarlierResult | undefined): string | undefined {
  const table = 'Its steps are in the table below.';
  if (failed) {
    if (earlier === 'large') return `This flow is too large to draw (${failed}). ${table}`;
    if (earlier === 'text') return `This flow could not be drawn, in lanes (${failed}) or in the earlier drawing. ${table}`;
    return `Lanes could not be drawn for this flow (${failed}).${earlier ? ' It is shown in the earlier drawing; nothing is missing.' : ''}`;
  }
  if (earlier === 'large') return `This flow is too large for the earlier drawing. Try Lanes. ${table}`;
  if (earlier === 'text') return `The earlier drawing of this flow could not be made. Try Lanes. ${table}`;
  return undefined;
}

/** "20 December 2026", from the server's time. */
export function dayText(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Date not known' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Is there a pin on this flow to draw? */
export const hasPins = (fp: FlowPins | undefined) => !!fp?.pins.length;

/** The pins of a picture: a number on each step, and how many items are on the whole flow. */
export function picturePins(fp: FlowPins | undefined): Pick<LaneSvgOptions, 'pins' | 'wholeFlowPin'> {
  const whole = fp?.pins.find((p) => p.stepId === null);
  return {
    pins: (fp?.pins ?? []).flatMap((p) => (p.stepId === null ? [] : [{ stepId: p.stepId, n: p.n, amber: p.amber }])),
    ...(whole ? { wholeFlowPin: { n: whole.n, count: whole.items.length } } : {}),
  };
}

/** The lines under a picture. The whole-flow pin has its own row in the drawing, so it is not said again here. */
export function pictureFooter(flow: Pick<GraphNode<FlowData>, 'id' | 'title' | 'data'>, rec: ExportRecord, fp?: FlowPins): string[] {
  const lines = [`${rec.projectName} (${rec.projectKey}) · ${flow.id} ${flow.title} · ${stateWords(flow.data.state)} · ${dayText(rec.at)}`, rec.marking];
  if (hasPins(fp)) {
    const ringed = fp!.pins.some((p) => p.stepId !== null && p.amber);
    lines.push(`Pins are suggestions until a person places them.${ringed ? ' A pin with a second ring holds an item with no source sentence.' : ''}`);
  }
  return lines;
}

/** Make the picture and hand it to the browser as a download. Gives the file name back; throws plain words, with nothing saved. */
export async function savePicture(job: PictureJob, steps: PictureSteps): Promise<string> {
  const { flow, format } = job;
  const clash = idClash(flow.data.steps);
  if (clash) throw new Error(`This flow cannot be drawn, because ${clash}. Nothing was downloaded.`);
  const layout = job.earlier ? undefined : await steps.layout(flow.data);
  // the earlier drawing has no pins, also when it stands in for lanes
  const fp = layout?.ok && hasPins(job.pins) ? job.pins : undefined;
  let finish: (rec: ExportRecord) => Promise<Picture>;
  if (layout?.ok) {
    const fontCss = await steps.fontCss();
    finish = async (rec) => lanesSvg(layout, {
      palette: LIGHT_PALETTE, idPrefix: 'file', background: true, title: `${flow.id} ${flow.title}`, desc: flow.data.description,
      footer: pictureFooter(flow, rec, fp), ...(fp ? picturePins(fp) : {}), fontCss,
    });
  } else {
    const under = await steps.mermaid(job.code);
    finish = (rec) => under(pictureFooter(flow, rec));
  }
  // Everything that can go wrong here is tried before the record, on a draft: only its footer is not the real one yet,
  // because the marking, the project's name and the time come back with the record.
  const draft = await finish({ marking: '-', projectKey: job.projectKey, projectName: job.projectKey, at: new Date().toISOString() });
  steps.check(draft.svg);
  if (format === 'png' && 'tooLarge' in pngPlan(draft.width, draft.height)) throw new Error(TOO_LARGE);
  // a download that cannot be recorded does not happen
  const rec = await steps.record(job.projectKey, flow.id, { format, pins: !!fp });
  const pic = await finish(rec);
  steps.check(pic.svg);
  const blob = format === 'png' ? await steps.png(pic.svg, pic.width, pic.height) : new Blob([pic.svg], { type: 'image/svg+xml;charset=utf-8' });
  const name = pictureName(job.projectKey, flow.id, flow.title, format);
  steps.save(blob, name);
  return name;
}

/** The real steps, loaded when the first picture is asked for. */
export async function browserSteps(): Promise<PictureSteps> {
  const [{ api }, lanes, ex] = await Promise.all([
    import('../../api/client.ts'), import('../../components/flow/LaneDiagram.tsx'), import('../../components/viewer/export.ts'),
  ]);
  return {
    record: (p, id, body) => api.flows.exportRecord(p, id, body),
    layout: lanes.measuredLayout, fontCss: ex.fontFaceCss, mermaid: ex.mermaidDrawing, check: ex.checkSvg, png: ex.svgToPng, save: ex.downloadBlob,
  };
}
