// Offline answers for the rewind screen (VITE_MOCK=1): one small invented project, drafted over two days.
import type { NodeKind, StageId } from '@shared/types.ts';
import { REWIND_KINDS, REWIND_PAGE, type MomentKind, type RewindItem, type RewindItemDetail, type RewindItems, type RewindMoment, type RewindState, type RewindTimeline } from '@shared/rewind.ts';
import { STAGES } from '../../lib/stages.ts';
import type { ItemsAsk } from './rewind-api.ts';

const T0 = Date.UTC(2026, 11, 14, 14, 0);
type Row = [min: number, kind: MomentKind, title: string, stage?: StageId, kinds?: Partial<Record<NodeKind, number>>];
const ROWS: Row[] = [
  [0, 'other', 'The project was created'], [4, 'upload', '4 source documents were uploaded', 'intake'], [9, 'approval', 'Intake approved by Admin', 'intake'],
  [21, 'run', 'Understand finished: 48 requirements drafted', 'understand', { requirement: 48 }], [40, 'approval', 'Understand approved by Dana', 'understand'],
  [52, 'run', 'Quality gate finished: 17 questions and risks drafted', 'quality', { question: 12, risk: 5 }], [75, 'edit', 'Dana answered 9 questions'], [90, 'approval', 'Quality gate approved by Dana', 'quality'],
  [1500, 'run', 'Design finished: 64 design items drafted', 'design', { component: 18, 'data-element': 30, flow: 4, term: 12 }], [1530, 'approval', 'Design approved by Admin', 'design'],
  [1560, 'run', 'Backlog finished: 130 backlog items drafted', 'backlog', { backlog: 130 }], [1580, 'change', 'A second version of the BRD was uploaded', 'intake'], [1600, 'approval', 'Backlog approved by Admin', 'backlog'],
];
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const moments = (): RewindMoment[] => {
  let total = 0;
  const out = ROWS.map(([min, kind, title, stage, kinds]): RewindMoment => {
    const added = Object.values(kinds ?? {}).reduce((n, x) => n + x, 0); total += added;
    return { at: iso(min), from: iso(kind === 'run' ? min - 3 : min), kind, title, lines: [], who: 'Admin', ...(stage ? { stage } : {}), added, changed: kind === 'approval' ? 12 : 0, removed: 0, addedKinds: kinds ?? {}, total };
  });
  const now = new Date().toISOString();
  return [...out, { at: now, from: now, kind: 'now', title: 'Now', lines: [], added: 0, changed: 0, removed: 0, addedKinds: {}, total }];
};
const ALL: (RewindItem & { min: number })[] = ROWS.flatMap(([min, , , , kinds]) => Object.entries(kinds ?? {}).flatMap(([kind, n]) => Array.from({ length: n }, (_, i) => ({
  id: `${kind.slice(0, 3).toUpperCase()}-${String(i + 1).padStart(3, '0')}`, kind: kind as NodeKind, title: `Example ${kind.replace('-', ' ')} number ${i + 1}`, status: 'draft' as const, mark: i % 3 ? 'changed' as const : 'same' as const, changes: i % 3 ? ['Status'] : [], min,
}))));
const until = (at?: string) => (at ? (Date.parse(at) - T0) / 60_000 : Infinity);

export const timeline = async (key: string): Promise<RewindTimeline> => ({ projectKey: key, moments: moments(), recordingSince: iso(1590) });

export async function state(at?: string): Promise<RewindState> {
  const min = until(at); const past = ROWS.filter((r) => r[0] <= min); const then = ALL.filter((i) => i.min <= min);
  const approved = new Set(past.filter((r) => r[1] === 'approval').map((r) => r[2])); const drafted = new Set(past.filter((r) => r[1] !== 'approval').map((r) => r[3]));
  return {
    at: at ?? new Date().toISOString(), isNow: !at, headline: `${approved.size} of the 7 stages that need approval were approved, and the project held ${then.length} items drawn from 4 source documents.`,
    stages: STAGES.map((s, i) => { const ok = past.some((r) => r[1] === 'approval' && r[3] === s.id); return { stage: s.id, n: s.n, label: s.label, state: ok ? 'approved' as const : drafted.has(s.id) ? 'awaiting-approval' as const : i === approved.size ? 'ready' as const : 'locked' as const }; }),
    kinds: REWIND_KINDS.map((k) => ({ kind: k.kind, label: k.label, then: then.filter((i) => i.kind === k.kind).length, now: ALL.filter((i) => i.kind === k.kind).length })).filter((k) => k.now),
    itemsThen: then.length, itemsNow: ALL.length,
    docs: min >= 4 ? [{ id: 'd1', name: 'BRD-Example.docx', docType: 'brd', version: min >= 1580 ? 2 : 1, versionNow: 2, uploadedAt: iso(min >= 1580 ? 1580 : 4), uploadedBy: 'Admin' }] : [],
    results: { runs: 0, runsNow: 0 }, links: { then: then.length * 2, now: ALL.length * 2, complete: min >= 1590 },
    since: { added: ALL.length - then.length, changed: at ? then.filter((i) => i.mark === 'changed').length : 0, statusOnly: 0, removed: 0, approvals: 6 - approved.size, runs: 0 },
    caveats: min >= 1590 ? [] : ['Links that have been removed since were not recorded at this time, so there may have been more links than are counted here.'],
  };
}

export async function items(at: string | undefined, ask: ItemsAsk): Promise<RewindItems> {
  const min = until(at); const q = ask.q?.toLowerCase() ?? '';
  const hit = ALL.filter((i) => i.min <= min && `${i.id} ${i.title}`.toLowerCase().includes(q)).map(({ min: _m, ...i }): RewindItem => (at ? i : { ...i, mark: 'same', changes: [] })).filter((i) => !ask.onlyChanged || i.mark !== 'same');
  const rows = ask.kind ? hit.filter((i) => i.kind === ask.kind) : hit; const offset = ask.offset ?? 0;
  return { at: at ?? '', total: rows.length, offset, items: rows.slice(offset, offset + REWIND_PAGE), kinds: REWIND_KINDS.map((k) => ({ kind: k.kind, label: k.label, n: hit.filter((i) => i.kind === k.kind).length })).filter((k) => k.n) };
}

export async function item(id: string, at?: string): Promise<RewindItemDetail> {
  const i = ALL.find((x) => x.id === id) ?? ALL[0]; const changed = !!at && i.mark === 'changed';
  return {
    id: i.id, kind: i.kind, at: at ?? '', mark: changed ? 'changed' : 'same', titleThen: i.title, titleNow: i.title,
    fields: [{ label: 'Status', then: 'Draft', now: changed ? 'Approved' : 'Draft', changed }, { label: 'Title', then: i.title, now: i.title, changed: false }],
    revisions: [{ rev: 1, at: iso(i.min), what: ['Created'], then: true }, ...(changed ? [{ rev: 2, at: iso(i.min + 20), by: 'Dana', what: ['Status: draft to approved'], then: false }] : [])],
    links: { items: [], complete: false }, notes: [],
  };
}
