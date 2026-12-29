// Pure helpers behind Traceability (TraceabilityScreen.tsx): the tiles, the filters, the status look, finding the row
// a link names, and the sentences. Every count comes from the API's links and the rules in shared/tracematrix.ts;
// nothing here works out a link of its own.
import type { Hole, HoleKind, LinkRequirement, LinkStory, TraceLinks } from '@shared/tracelinks.ts';
import { HOLE_TITLE, leftOutReason, pendingReason, realHoles, type PackageDelta, type PackageRecord, type StageReady, type TraceCounts } from '../../../../shared/tracematrix.ts';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export type TabId = 'matrix' | 'river' | 'stories' | 'holes' | 'packages';

// ---------- tiles ----------
export interface HoleTile { kind: HoleKind; title: string; count: number; /** Set when its stage has not run: shown in place of a count. */ pending?: string; note?: string }
const TILES: HoleKind[] = ['requirement-no-story', 'requirement-no-test', 'story-no-test', 'story-no-requirement', 'test-no-requirement'];

/** The five tiles, and a sixth for requirements with no source sentence only when there are some. */
export function holeTiles(c: TraceCounts): HoleTile[] {
  const kinds = c.holes['requirement-no-source'] ? [...TILES, 'requirement-no-source' as const] : TILES;
  return kinds.map((kind) => {
    const pending = pendingReason(kind, c.ready);
    const n = c.coveredViaRequirement;
    return {
      kind, title: HOLE_TITLE[kind], count: c.holes[kind], ...(pending ? { pending } : {}),
      ...(kind === 'story-no-test' && n && !pending ? { note: `${n} ${n === 1 ? 'has no test of its own, but a test case covers its requirement' : 'have no test of their own, but a test case covers their requirement'}` } : {}),
    };
  });
}

/** Where a kind of hole is looked at: its rows in the matrix or the stories, else its list under Holes. */
export function tabForHole(kind: HoleKind): TabId {
  if (kind.startsWith('requirement-')) return 'matrix';
  return kind.startsWith('story-') ? 'stories' : 'holes';
}

// ---------- filters ----------
export interface Filters { text: string; capability: string; status: string; holesOnly: boolean; hole?: HoleKind }
export const NO_FILTERS: Filters = { text: '', capability: '', status: '', holesOnly: false };
export const isFiltered = (f: Filters) => !!(f.text.trim() || f.capability || f.status || f.holesOnly || f.hole);

const has = (text: string, ...parts: (string | undefined)[]) => {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = parts.filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => all.includes(w));
};
/** The ids with a hole: any kind, or only the chosen one. */
export const holeIds = (holes: Hole[], kind?: HoleKind): Set<string> => new Set(holes.filter((h) => !kind || h.kind === kind).map((h) => h.id));

export const countedRequirements = (links: TraceLinks): LinkRequirement[] => links.requirements.filter((r) => !leftOutReason(r));
export const leftOut = (links: TraceLinks): LinkRequirement[] => links.requirements.filter((r) => leftOutReason(r));

export function filterRequirements(rows: LinkRequirement[], holes: Hole[], f: Filters): LinkRequirement[] {
  const ids = f.holesOnly || f.hole ? holeIds(holes, f.hole) : undefined;
  return rows.filter((r) => (!ids || ids.has(r.id)) && (!f.capability || r.capability?.id === f.capability) && (!f.status || r.trace.key === f.status)
    && has(f.text, r.id, r.sourceRef, r.title, r.statement, r.capability?.title, r.trace.label, r.unsettled, ...r.stories, ...r.tests, ...r.sources.map((s) => `${s.docName} ${s.section} ${s.text}`)));
}
/** A story belongs to a capability when a requirement behind it does. The status filter is about requirements only. */
export function filterStories(links: TraceLinks, holes: Hole[], f: Filters): LinkStory[] {
  const ids = f.holesOnly || f.hole ? holeIds(holes, f.hole) : undefined;
  const capOf = new Map(links.requirements.map((r) => [r.id, r.capability?.id]));
  return links.stories.filter((s) => (!ids || ids.has(s.id)) && (!f.capability || s.requirements.some((id) => capOf.get(id) === f.capability))
    && has(f.text, s.id, s.title, s.jiraKey, ...s.requirements, ...s.tests));
}
export const filterHoles = (holes: Hole[], f: Filters): Hole[] => holes.filter((h) => (!f.hole || h.kind === f.hole) && has(f.text, h.id, h.title, h.why));

/** The filters that a tab shows and uses. One that a tab has no control for must not hide its rows in silence. */
export function filtersFor(tab: TabId, f: Filters): Filters {
  if (tab === 'matrix') return f;
  if (tab === 'stories') return { ...f, status: '' };
  return { ...NO_FILTERS, text: f.text, ...(f.hole ? { hole: f.hole } : {}) };
}

export function capabilities(links: TraceLinks): { id: string; label: string }[] {
  const m = new Map(countedRequirements(links).flatMap((r) => (r.capability ? [[r.capability.id, `${r.capability.number} ${r.capability.title}`.trim()] as const] : [])));
  return [...m].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }));
}
/** The statuses in use among the counted requirements, in the order of the meanings, with how many have each. */
export function statusCounts(links: TraceLinks, meanings: Record<string, [string, string]>): { key: string; name: string; n: number }[] {
  const rows = countedRequirements(links);
  return Object.entries(meanings).map(([key, [name]]) => ({ key, name, n: rows.filter((r) => r.trace.key === key).length })).filter((s) => s.n);
}

// ---------- status ----------
export type Look = { tone: 'green' | 'red' | 'amber' | 'neutral'; icon: string };
const LOOK: Record<string, Look> = {
  passing: { tone: 'green', icon: 'check' }, failing: { tone: 'red', icon: 'close' }, flaky: { tone: 'amber', icon: 'change' }, 'not-run': { tone: 'neutral', icon: 'play' },
  unconfirmed: { tone: 'amber', icon: 'question' }, 'not-testable': { tone: 'amber', icon: 'edit' }, 'not-covered': { tone: 'amber', icon: 'alert' }, 'out-of-scope': { tone: 'neutral', icon: 'dot' },
};
/** A shape and a colour for a status. The word is always shown beside them. */
export const statusLook = (key: string): Look => LOOK[key] ?? { tone: 'neutral', icon: 'dot' };
/** What the status label adds to the status name: "Not run; no story" gives "no story". */
export function statusDetail(label: string, name: string): string {
  return label.startsWith(name) ? label.slice(name.length).replace(/^[;,:\s]+/, '') : label;
}
/** "STO-001, STO-002 and 4 more": the row's trace lists them all. */
export function idList(ids: string[], max = 4): string {
  if (!ids.length) return 'None';
  return ids.length <= max + 1 ? ids.join(', ') : `${ids.slice(0, max).join(', ')} and ${ids.length - max} more`;
}

// ---------- a link that names an item (?item=REQ-012) ----------
export interface Located { tab: TabId; /** The row to show. */ rowId: string; leftOut?: boolean; /** Said to the reader when the row is not the item itself. */ note?: string }
export function locate(links: TraceLinks, item: string, ready: StageReady): Located | undefined {
  const id = item.trim().toUpperCase();
  const at = (r: LinkRequirement): Located => ({ tab: 'matrix', rowId: r.id, ...(leftOutReason(r) ? { leftOut: true } : {}) });
  const r = links.requirements.find((x) => x.id === id);
  if (r) return at(r);
  if (links.stories.some((x) => x.id === id)) return { tab: 'stories', rowId: id };
  const t = links.tests.find((x) => x.id === id);
  const req = t && links.requirements.find((x) => t.requirements.includes(x.id));
  if (req) return { ...at(req), note: `${id} is a test case of ${req.id}.` };
  return realHoles(links, ready).some((h) => h.id === id) ? { tab: 'holes', rowId: id } : undefined;
}

// ---------- sentences ----------
export function shownLine(n: number, of: number, one: string, many: string): string {
  return n === of ? `Showing all ${plural(of, one, many)}.` : `Showing ${n} of ${plural(of, one, many)}.`;
}
/** "Since TP-002: 3 holes opened and 1 closed." */
export function deltaLine(d: PackageDelta): string {
  if (!d.opened.length && !d.closed.length) return `No hole has opened or closed since ${d.since.id}.`;
  return `Since ${d.since.id}: ${plural(d.opened.length, 'hole')} opened and ${d.closed.length} closed.`;
}
export const changeLine = (p: PackageRecord): string => (p.change ? `${p.change.opened} opened, ${p.change.closed} closed since ${p.change.since}` : 'The first package');
/** The file name the server chose, from its Content-Disposition header. */
export const fileNameOf = (header: string | null): string => /filename="([^"]+)"/.exec(header ?? '')?.[1] ?? 'traceability-review.zip';
