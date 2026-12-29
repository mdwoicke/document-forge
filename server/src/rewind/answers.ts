// Project rewind: the four answers of the screen (shared/rewind.ts), worked out from one project's book. Pure.
import type { NodeKind } from '../../../shared/types.ts';
import {
  REWIND_KINDS, type RewindDoc, type RewindItem, type RewindItemDetail, type RewindItems, type RewindLink, type RewindMark, type RewindRevision,
  type RewindStage, type RewindState, type RewindTimeline,
} from '../../../shared/rewind.ts';
import { itemAt, itemNow, linksAt, live, liveAt, removedAt, type Item, type Life } from './asof.ts';
import { changesBetween, fieldsOf, revisionWords } from './fields.ts';
import type { Book } from './load.ts';
import { stagesAt } from './stages.ts';

const some = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const GATED = 7;

export function timeline(b: Book, now: string): RewindTimeline {
  const moments = [...b.moments];
  const last = moments[moments.length - 1];
  if (now > last.at) moments[moments.length - 1] = { ...last, at: now, from: now };
  return { projectKey: b.project.key, moments, recordingSince: b.recordingSince };
}

/** What became of an item that was live then. */
function markOf(l: Life, then: Item): { mark: RewindMark; changes: string[] } {
  const now = itemNow(l);
  if (!live(now)) return { mark: 'removed', changes: [] };
  const changes = changesBetween(then, now);
  return { mark: changes.length ? 'changed' : 'same', changes };
}

function headline(stages: RewindStage[], items: number, docs: number): string {
  const from = some(docs, 'source document');
  const holds = !docs && !items ? 'the project was empty' : !items ? `${from} had been read and nothing was drafted from ${docs === 1 ? 'it' : 'them'} yet` : `the project held ${some(items, 'item')}${docs ? ` drawn from ${from}` : ''}`;
  const running = stages.find((s) => s.state === 'running');
  if (running) return `The ${running.label} stage was running, and ${holds}.`;
  const stale = stages.filter((s) => s.state === 'stale').length;
  if (stale) return `${stale} of ${GATED} stages were out of date after a change, and ${holds}.`.replace(/^1 of (\d+) stages were/, '1 of $1 stages was');
  const approved = stages.filter((s) => s.state === 'approved' && s.n <= GATED).length;
  const waiting = stages.find((s) => s.state === 'awaiting-approval');
  const head = approved >= GATED ? `All ${GATED} stages that need approval were approved` : waiting ? `The ${waiting.label} stage was waiting for a person to approve it`
    : approved ? `${approved} of the ${GATED} stages that need approval ${approved === 1 ? 'was' : 'were'} approved` : 'No stage was approved yet';
  return `${head}, and ${holds}.`;
}
/** The same line for today, in the present tense. */
const present = (s: string) => s.replace(/\bwas\b/g, 'is').replace(/\bwere\b/g, 'are').replace(/\bhad been\b/g, 'have been').replace(/\bheld\b/g, 'holds');

export function state(b: Book, at: string, isNow: boolean): RewindState {
  const kinds = new Map<NodeKind, { then: number; now: number }>();
  const tally = (k: NodeKind, side: 'then' | 'now') => { const c = kinds.get(k) ?? { then: 0, now: 0 }; c[side]++; kinds.set(k, c); };
  let itemsThen = 0; let itemsNow = 0; let added = 0; let changed = 0; let statusOnly = 0; let removed = 0; let lost = 0;
  const thereThen = new Set<string>(); const thereNow = new Set<string>();
  for (const l of b.lives) {
    const then = liveAt(l, at); const n = itemNow(l); const now = live(n) ? n : undefined;
    if (l.lastSeen !== undefined && l.lastSeen <= at) lost++;
    if (now) { itemsNow++; tally(now.kind, 'now'); thereNow.add(l.id); }
    if (!then) { if (now) added++; continue; }
    itemsThen++; tally(then.kind, 'then'); thereThen.add(l.id);
    if (!now) { removed++; continue; }
    const c = changesBetween(then, now);
    if (c.length) { changed++; if (c.length === 1 && c[0] === 'Status') statusOnly++; }
  }
  const board: RewindStage[] = stagesAt(b.audit, b.runs, b.stages, b.project.createdAt, at, b.name);
  const stages = isNow ? board.map((s) => { const now = b.stages.find((x) => x.stage === s.stage)?.state; return now && now !== s.state ? { stage: s.stage, n: s.n, label: s.label, state: now } : s; }) : board;

  const docs: RewindDoc[] = b.docs.filter((d) => !d.goneAt || d.goneAt > at).flatMap((d) => {
    const had = d.versions.filter((v) => v.at <= at); const v = had[had.length - 1];
    if (!v) return [];
    return [{ id: d.id, ...(d.name ? { name: d.name } : {}), ...(d.docType ? { docType: d.docType } : {}), version: v.version, versionNow: d.goneAt ? 0 : d.versions[d.versions.length - 1].version, uploadedAt: v.at, ...(v.by ? { uploadedBy: v.by } : {}) }];
  });
  const runs = b.testRuns.filter((r) => r.at <= at); const latest = runs[runs.length - 1];
  const both = (side: Set<string>) => (e: { from: string; to: string }) => side.has(e.from) && side.has(e.to);
  const complete = at >= b.recordingSince;
  const after = b.audit.filter((a) => a.at > at);

  const caveats: string[] = [];
  if (!isNow) {
    // removals counted by the runs, less the holders the history still knows of
    const early = b.audit.filter((a) => a.action === 'stage.run' && a.at < b.recordingSince).reduce((n, a) => n + Number(/(\d+) removed/.exec(a.detail ?? '')?.[1] ?? 0), 0);
    const known = b.lives.filter((l) => l.lastSeen !== undefined).length;
    if (lost) caveats.push(`${some(lost, 'item was', 'items were')} removed at a time that was not recorded. ${lost === 1 ? 'It is' : 'They are'} left out here, though ${lost === 1 ? 'it' : 'some'} may still have been in the project at this moment.`);
    if (!complete && early > known) caveats.push(`${some(early - known, 'more item was', 'more items were')} removed by later stage runs with nothing kept about them, so the counts here may be too low by that many.`);
    if (!complete) caveats.push('Links that have been removed since were not recorded at this time, so there may have been more links than are counted here.');
    const unknown = stages.filter((s) => s.state === 'unknown').map((s) => s.label);
    if (unknown.length) caveats.push(`The records do not say where ${unknown.length === 1 ? `the ${unknown[0]} stage` : `these stages`} stood${unknown.length === 1 ? '' : `: ${unknown.join(', ')}`}.`);
    if (b.audit.some((a) => a.action === 'results.run-delete' && a.at > at)) caveats.push('Test runs that have been deleted since cannot be shown.');
    if (docs.some((d) => !d.versionNow)) caveats.push('The names of source documents that have been deleted since are not kept.');
  }
  const line = headline(stages, itemsThen, docs.length);
  return {
    at, isNow, headline: isNow ? present(line) : line, stages,
    kinds: REWIND_KINDS.filter((k) => kinds.has(k.kind)).map((k) => ({ kind: k.kind, label: k.label, ...kinds.get(k.kind)! })),
    itemsThen, itemsNow, docs,
    results: { runs: runs.length, runsNow: b.testRuns.length, ...(latest ? { latest: { label: latest.label, ranAt: latest.ranAt, total: latest.total, passed: latest.passed, failed: latest.failed } } : {}) },
    links: { then: linksAt(b.edges, b.edgeEvents, at).filter(both(thereThen)).length, now: b.edges.filter(both(thereNow)).length, complete },
    since: { added, changed, statusOnly, removed, approvals: after.filter((a) => a.action === 'stage.approve').length, runs: after.filter((a) => a.action === 'stage.run').length },
    caveats,
  };
}

export interface ItemQuery { kind?: NodeKind; q?: string; onlyChanged: boolean; limit: number; offset: number }
const ORDER = new Map(REWIND_KINDS.map((k, i) => [k.kind, i]));

export function items(b: Book, at: string, query: ItemQuery): RewindItems {
  const needle = query.q?.trim().toLowerCase() ?? '';
  const rows: RewindItem[] = [];
  for (const l of b.lives) {
    const then = liveAt(l, at);
    if (!then || (needle && !`${then.id} ${then.title}`.toLowerCase().includes(needle))) continue;
    const m = markOf(l, then);
    if (query.onlyChanged && m.mark === 'same') continue;
    rows.push({ id: then.id, kind: then.kind, title: then.title, status: then.status, ...m });
  }
  const n = new Map<NodeKind, number>();
  for (const r of rows) n.set(r.kind, (n.get(r.kind) ?? 0) + 1);
  const picked = query.kind ? rows.filter((r) => r.kind === query.kind) : rows;
  picked.sort((x, y) => (ORDER.get(x.kind)! - ORDER.get(y.kind)!) || x.id.localeCompare(y.id, 'en', { numeric: true }));
  return {
    at, total: picked.length, offset: query.offset, items: picked.slice(query.offset, query.offset + query.limit),
    kinds: REWIND_KINDS.filter((k) => n.has(k.kind)).map((k) => ({ kind: k.kind, label: k.label, n: n.get(k.kind)! })),
  };
}

/** How a link reads from the item's side: [when it is the start, when it is the end]. */
const RELATION: Record<string, [string, string]> = {
  derives: ['Led to', 'Drawn from'], parent: ['Holds', 'Under'], implements: ['Built in', 'Built by'], verifies: ['Checks', 'Checked by'], tests: ['Tests', 'Tested by'],
  'depends-on': ['Needs', 'Needed by'], raises: ['Raised', 'Raised by'], conflicts: ['Conflicts with', 'Conflicts with'], duplicates: ['Repeats', 'Repeats'], 'defect-of': ['Found by', 'Defect found'],
};

export function item(b: Book, id: string, at: string): RewindItemDetail | undefined {
  const l = b.lives.find((x) => x.id === id && itemAt(x, at));
  const then = l && itemAt(l, at);
  if (!l || !then) return undefined;
  const last = itemNow(l); const now = live(last) ? last : undefined;
  const { mark } = live(then) ? markOf(l, then) : { mark: 'same' as RewindMark };

  const states = l.last ? [...l.kept.map((k) => k.item), l.last] : l.kept.map((k) => k.item);
  const revisions: RewindRevision[] = states.map((s, i) => {
    const by = i ? l.kept[i - 1].by : undefined;
    return { rev: s.rev, at: i ? l.kept[i - 1].at : l.createdAt, ...(by ? { by: b.name(by) } : {}), what: i ? revisionWords(states[i - 1], s) : [s.rev > 1 ? 'The first wording that was kept' : 'Created'], then: s === then };
  });
  const titles = new Map<string, string>();
  for (const x of b.lives) { const n = itemAt(x, at); if (live(n)) titles.set(x.id, n.title); }
  const links: RewindLink[] = [];
  const still = new Set(b.edges.map((e) => e.id));
  for (const e of linksAt(b.edges, b.edgeEvents, at)) {
    if (e.from !== id && e.to !== id) continue;
    const other = e.from === id ? e.to : e.from;
    if (!titles.has(other)) continue;
    links.push({ id: other, title: titles.get(other)!, relation: (RELATION[e.type] ?? ['Linked to', 'Linked to'])[e.from === id ? 0 : 1], still: still.has(e.id) });
  }
  const gone = removedAt(l);
  const notes: string[] = [];
  if (l.lastSeen !== undefined) notes.push('This item was removed at a time that was not recorded.');
  if (!now && b.lives.some((x) => x !== l && x.id === id && x.createdAt > l.createdAt)) notes.push(`The number ${id} was used again later for another item. The two have nothing to do with each other.`);
  return {
    id, kind: then.kind, at, mark, titleThen: then.title, ...(now ? { titleNow: now.title } : {}), ...(!now && gone ? { removedAt: gone } : {}),
    fields: fieldsOf(then, now, b.name), revisions, links: { items: links.sort((x, y) => x.relation.localeCompare(y.relation) || x.id.localeCompare(y.id, 'en', { numeric: true })), complete: at >= b.recordingSince }, notes,
  };
}
