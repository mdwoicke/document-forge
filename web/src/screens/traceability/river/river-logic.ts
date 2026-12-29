// The words of the River tab, with no page behind them: names for a screen reader, headings, shares and asides.
import type { River, RiverAside, RiverLink, RiverNode, RiverTone } from '@shared/river.ts';

export const requirements = (n: number) => `${n} ${n === 1 ? 'requirement' : 'requirements'}`;

export type Pick = { node: RiverNode; link?: undefined } | { link: RiverLink; from: RiverNode; to: RiverNode; node?: undefined };
/** What a chosen id stands for now, or undefined when the project has moved on and it is no longer in the river. */
export function pickOf(river: River, id: string | undefined): Pick | undefined {
  const node = river.nodes.find((n) => n.id === id);
  if (node) return { node };
  const link = river.links.find((l) => l.id === id);
  const from = river.nodes.find((n) => n.id === link?.from), to = river.nodes.find((n) => n.id === link?.to);
  return link && from && to ? { link, from, to } : undefined;
}
export const stationTitle = (river: River, node: RiverNode) => river.stations.find((s) => s.id === node.station)!.title;

export function nodeName(river: River, n: RiverNode): string {
  return `${stationTitle(river, n)}: ${n.label}. ${n.count} of ${requirements(river.total)}. ${n.means}${n.tone === 'gap' ? ' A gap.' : ''}`;
}
export function bandName(river: River, l: RiverLink): string {
  const p = pickOf(river, l.id);
  return p?.link ? `${requirements(l.count)} ${l.count === 1 ? 'goes' : 'go'} from ${p.from.label} to ${p.to.label}.` : '';
}
export function heading(river: River, p: Pick): string {
  return p.node ? `${requirements(p.node.count)}: ${stationTitle(river, p.node)}, ${p.node.label}` : `${requirements(p.link.count)} from "${p.from.label}" to "${p.to.label}"`;
}
/** Not connected to what is chosen: a node keeps its own bands, a band keeps its two ends. */
export function dimmed(river: River, chosen: string | undefined, id: string): boolean {
  const p = pickOf(river, chosen);
  if (!p || id === chosen) return false;
  if (p.link) return id !== p.link.from && id !== p.link.to;
  return !river.links.some((l) => l.id === id && (l.from === chosen || l.to === chosen));
}

/** "23%", and never 0% or 100% for a part that is neither. */
export function shareText(n: number, of: number): string {
  const pct = of ? (n / of) * 100 : 0;
  if (n > 0 && pct < 1) return 'Under 1%';
  if (n < of && pct > 99) return 'Over 99%';
  return `${Math.round(pct)}%`;
}

const ONE: Record<RiverAside['hole'], string> = {
  'story-no-test': 'story with no test', 'story-no-requirement': 'story that traces to no requirement', 'test-no-requirement': 'test that verifies no requirement',
};
export const asideText = (a: RiverAside) => `${a.pending ? 'Not known yet:' : a.count} ${a.count === 1 && !a.pending ? ONE[a.hole] : a.label.toLowerCase()}`;

const TONES: [RiverTone, string][] = [['flow', 'Carries on'], ['gap', 'Gap: stops or skips a station'], ['good', 'Tested'], ['wait', 'Not yet'], ['unknown', 'No data']];
/** The legend: only the looks this picture uses. */
export const legend = (river: River) => TONES.filter(([t]) => river.nodes.some((n) => n.tone === t) || river.links.some((l) => l.tone === t));
