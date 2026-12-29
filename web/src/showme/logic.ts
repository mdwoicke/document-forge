// The thinking behind "Show me": which project items an answer points at, where in the app each one is drawn, and the
// words on the spotlight bar. No DOM and no React here, so it can be tested on its own.
import type { AskAbout, AskAnswer, AskBlock } from '@shared/ask.ts';
import type { NodeKind } from '@shared/types.ts';
import { kindOfId, splitIds } from '../ask/ids.ts';
import { stageMeta, stageOfKind } from '../lib/stages.ts';

export interface SpotItem { id: string; kind: NodeKind; title?: string }
/** One view that holds some of the items. A screen with tabs has one place for each tab. */
export interface Place {
  id: string;
  /** the part of the address after the project, e.g. "tests" or "documents/tech-spec" */
  screen: string;
  /** kept in the address, for a screen that remembers its tab there */
  query?: string;
  /** the tab to press on arrival (Tabs idBase and tab id), for a screen that does not */
  tab?: [string, string];
  label: string;
  ids: string[];
}

const NOT_ITEMS = new Set(['screen', 'doc', 'sentence']);

/** Item ids a block points at, in reading order. */
function idsInBlock(b: AskBlock): SpotItem[] {
  const bare = (id: string | undefined, title?: string): SpotItem[] => { const kind = id ? kindOfId(id) : undefined; return kind ? [{ id: id!, kind, ...(title ? { title } : {}) }] : []; };
  switch (b.type) {
    case 'items': return b.items.map((i) => ({ id: i.id, kind: i.kind, title: i.title }));
    case 'bars': case 'ring': return b.data.flatMap((d) => bare(d.ref));
    case 'stats': return b.items.flatMap((i) => bare(i.ref));
    case 'table': {
      const cols = b.columns.filter((c) => c.ids).map((c) => c.key);
      return b.rows.flatMap((r) => cols.flatMap((k) => splitIds(String(r[k] ?? '')).flatMap((p) => ('id' in p ? bare(p.id) : []))));
    }
    default: return [];
  }
}

/** Every project item an answer points at, once each: the items in its blocks first, then what else it relied on. */
export function itemsOf(a: Pick<AskAnswer, 'blocks' | 'refs'>): SpotItem[] {
  const out = new Map<string, SpotItem>();
  const add = (i: SpotItem) => { const had = out.get(i.id); if (!had) out.set(i.id, i); else if (!had.title && i.title) out.set(i.id, { ...had, title: i.title }); };
  a.blocks.flatMap(idsInBlock).forEach(add);
  for (const r of a.refs) if (!NOT_ITEMS.has(r.kind)) add({ id: r.id, kind: r.kind as NodeKind, title: r.title });
  return [...out.values()];
}

const DESIGN_TAB: Partial<Record<NodeKind, [string, string]>> = {
  capability: ['capabilities', 'capabilities'], component: ['components', 'components'], interface: ['interfaces', 'interfaces'], 'data-element': ['data', 'data fields'],
  mapping: ['mappings', 'mappings'], flow: ['flows', 'flows'], risk: ['risks', 'risks'], term: ['glossary', 'glossary'],
};
const TABS: Record<string, [string, string]> = { quality: ['q', 'questions'], tests: ['tc', 'cases'], progress: ['prog', 'failures'] };

function placeOf(i: SpotItem): Omit<Place, 'ids'> {
  const stage = stageOfKind(i.kind);
  const label = stageMeta(stage)?.label ?? 'Changes';
  if (stage === 'design') {
    const [tab, words] = DESIGN_TAB[i.kind] ?? ['capabilities', 'capabilities'];
    // only one flow is drawn at a time, so the first one named is the one opened
    return { id: `design/${tab}`, screen: 'design', query: tab === 'flows' ? `tab=flows&flow=${encodeURIComponent(i.id)}` : `tab=${tab}`, label: `${label}, ${words}` };
  }
  if (stage === 'documents') {
    const type = /^SEC-(.+)-\d+$/.exec(i.id)?.[1];
    return type ? { id: `documents/${type}`, screen: `documents/${type}`, label: `${label}, ${type.replace(/-/g, ' ')}` } : { id: 'documents', screen: 'documents', label };
  }
  return { id: stage, screen: stage, label, ...(TABS[stage] ? { tab: TABS[stage] } : {}) };
}

/** The items grouped by the view that holds them. First comes the fullest view of the screen that holds the most. */
export function placesOf(items: SpotItem[]): Place[] {
  const by = new Map<string, Place>();
  for (const i of items) {
    const p = placeOf(i);
    const had = by.get(p.id);
    if (had) had.ids.push(i.id); else by.set(p.id, { ...p, ids: [i.id] });
  }
  const top = (p: Place) => p.screen.split('/')[0];
  const total = new Map<string, number>();
  for (const p of by.values()) total.set(top(p), (total.get(top(p)) ?? 0) + p.ids.length);
  // sort() keeps the order of equals, so a tie goes to what the answer named first
  return [...by.values()].sort((a, b) => (top(a) === top(b) ? 0 : total.get(top(b))! - total.get(top(a))!) || b.ids.length - a.ids.length);
}

/** The place an address shows, if it is one of them. `path` is the address after "#", without the query. */
export function placeAt(places: Place[], key: string, path: string, search: string): Place | undefined {
  const base = `/p/${encodeURIComponent(key)}/`;
  if (!path.startsWith(base)) return undefined;
  const screen = path.slice(base.length).replace(/\/$/, '');
  const tab = new URLSearchParams(search).get('tab') ?? 'capabilities';
  return places.find((p) => p.screen === screen && (p.screen !== 'design' || p.id === `design/${tab}`));
}

export const short = (s: string, max: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length <= max ? t : `${t.slice(0, max - 3).replace(/\s+\S*$/, '')}...`; };
const items = (n: number) => `${n} item${n === 1 ? '' : 's'}`;

/** The main line of the bar. */
export function showing(lit: number, total: number, settled: boolean): string {
  if (!lit) return settled ? `${total === 1 ? 'The item' : `None of the ${items(total)}`} from your answer ${total === 1 ? 'is not' : 'is'} on this screen` : `Looking for the ${total === 1 ? 'item' : items(total)} from your answer`;
  return lit >= total ? `Showing ${total === 1 ? 'the item' : total === 2 ? 'both items' : `all ${items(total)}`} from your answer` : `Showing ${lit} of ${items(total)} from your answer`;
}
export const notShown = (n: number) => `${n} ${n === 1 ? 'is' : 'are'} not shown on this screen right now`;

/** What a question was about, in a few words. */
export const aboutWords = (a: AskAbout) => (a.ids?.length ? a.ids.join(', ') : `"${short(a.text ?? '', 90)}"`);

/** One-press questions about an item. */
export function questionsAbout(kind: NodeKind | undefined): string[] {
  const third = kind === 'test' ? 'What was the last result of this?' : kind === 'question' ? 'What is waiting on this?' : 'Is this tested?';
  return ['Where did this come from?', 'What depends on this?', third];
}
