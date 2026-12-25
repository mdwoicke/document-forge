// Shared by the feature-area datasets: one read of each area per question, a table check that never creates anything,
// row limits, and the name mask every result goes through before it leaves this folder.
//
// Two rules hold for every dataset here:
//   Read only. Several areas make their tables (or fill in default rows) the first time they are read, so a dataset names
//   the tables it needs and answers "nothing yet" when one is missing. It never calls the area.
//   No people's names. The Stakeholders screen writes an audit entry for every view, so the chat must not be a way round
//   it: known names are replaced by the role, with the same guard the wait map and the question queue use, and the name
//   of the person who made, approved, sent or removed something is left out.
import type { AskBlock, AskDatum, AskRef } from '../../../../../shared/ask.ts';
import { loadGraph, type Graph } from '../../../docs/graph.ts';
import { localToday } from '../../../gates/dates.ts';
import { maskDeep } from '../../../waitmap/parties.ts';
import { guardOf } from '../core/snap.ts';
import { clip, day, screenRef } from '../../lib.ts';
import type { AskEnv, AskParams, Dataset, DatasetResult } from '../../types.ts';

const kept = new WeakMap<AskEnv, Map<string, unknown>>();
/** A loader that reads once per question, however many datasets and recipes ask for it. */
export function once<T>(name: string, load: (env: AskEnv) => T): (env: AskEnv) => T {
  return (env) => {
    const m = kept.get(env) ?? kept.set(env, new Map()).get(env)!;
    if (!m.has(name)) m.set(name, load(env));
    return m.get(name) as T;
  };
}

export const graphOf: (env: AskEnv) => Graph = once('graph', (env) => loadGraph(env.ctx, env.project.id));
/** The value with every known person's name replaced by the role. The guard is the chat's shared one, which never reads the users table. */
export const masked = <T>(env: AskEnv, value: T): T => maskDeep(value, guardOf(env));

/** Cut text that still reads as a sentence: one full stop, never "...." or "?.". */
export const said = (s: string | undefined | null, n = 160): string => { const t = clip(s, n); return !t || /[.!?:]$/.test(t) ? t : `${t}.`; };
/** Today as the screens count it: the day on this computer, not the UTC day. */
export const todayOf = (env: AskEnv): string => localToday(env.now);

export const hasTables = (env: AskEnv, ...names: string[]): boolean =>
  names.every((n) => !!env.ctx.db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(n));
/** How many rows this project has in a table; 0 when the table does not exist. `table` is always a constant of ours. */
export function rowsIn(env: AskEnv, table: string, where = ''): number {
  if (!hasTables(env, table)) return 0;
  return (env.ctx.db.prepare(`select count(*) n from ${table} where project_id = ?${where ? ` and ${where}` : ''}`).get(env.project.id) as { n: number }).n;
}
/** Live items of a kind, counted without loading them. */
export const liveItems = (env: AskEnv, kind: string): number =>
  (env.ctx.db.prepare("select count(*) n from nodes where project_id = ? and kind = ? and status <> 'retired'").get(env.project.id, kind) as { n: number }).n;

/** The rows to show: the number asked for, else `def`, never more than `max`. */
export function rowsWanted(p: AskParams, def: number, max: number): number {
  const n = Math.floor(Number(p.limit));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : Math.min(def, max);
}
const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** True when nothing was asked for, or the value reads the same ("Due soon", "due-soon"). */
export const same = (wanted: string | undefined, ...values: (string | undefined)[]): boolean =>
  !wanted?.trim() || values.some((v) => !!v && flat(v) === flat(wanted));
/** True when nothing was searched for, or every word is somewhere in the values. */
export const holdsText = (q: string | undefined, ...values: (string | undefined)[]): boolean => {
  if (!q?.trim()) return true;
  const hay = flat(values.filter(Boolean).join(' '));
  return flat(q).split(' ').every((w) => hay.includes(w));
};
export const wantsId = (ids: string[] | undefined, ...own: string[]): boolean =>
  !ids?.length || ids.some((i) => own.some((o) => o.toUpperCase() === String(i).toUpperCase()));
/** On or after `since`; a date that cannot be read is ignored. */
export const after = (since: string | undefined, at: string | undefined): boolean => {
  const t = since ? new Date(since).getTime() : NaN;
  return Number.isNaN(t) || (!!at && new Date(at).getTime() >= t);
};

/** Most characters one list may take, so a long list never pushes a result past what the engine passes on. */
const LIST_CHARS = 9000;
/** Lines for the model, with a plain note when some were left out. */
export function lines(all: string[], max: number, what = 'more rows'): string {
  const out: string[] = []; let size = 0;
  for (const l of all.slice(0, max)) { size += l.length + 1; if (size > LIST_CHARS && out.length) break; out.push(l); }
  if (all.length > out.length) out.push(`(${all.length - out.length} ${what} not listed here)`);
  return out.join('\n');
}
/** False for a chart, table or list with nothing in it: the text says so instead. */
function worthDrawing(b: AskBlock): boolean {
  switch (b.type) {
    case 'table': return b.rows.length > 0;
    case 'items': case 'stats': return b.items.length > 0;
    case 'bars': case 'ring': return b.data.some((d) => d.value > 0);
    case 'stacked': return b.series.some((s) => s.values.some((v) => v > 0));
    default: return true;
  }
}
export const dayOr = (iso: string | undefined | null, none = 'no date') => day(iso) || none;
export const datum = (label: string, value: number, extra: Partial<AskDatum> = {}): AskDatum => ({ label: clip(label, 60), value, ...extra });
export const nothing = (label: string, why: string, refs?: AskRef[]): DatasetResult => ({ label, text: why, empty: true, ...(refs ? { refs } : {}) });
/** A tab of the Plan screen, or any other screen of this project. */
export const screen = (env: AskEnv, path: string, title: string): AskRef => screenRef(env.project.key, path, title);
export const route = (env: AskEnv, path: string) => `/p/${encodeURIComponent(env.project.key)}/${path}`;
/** Text safe inside a Mermaid label. */
export const label = (s: string, n = 46) => clip(s.replace(/[^\p{L}\p{N} .()/'&+-]+/gu, ' '), n);

export interface AreaDataset {
  id: string; title: string; describe: string;
  /** Tables the area reads. When one is missing the dataset says there is nothing yet, and the area is not called. */
  tables?: string[];
  /** What to say when there is nothing. */
  none: string;
  /** Cheap: a count, never a build of the area. It runs for every question. */
  available?(env: AskEnv): boolean;
  run(env: AskEnv, p: AskParams): DatasetResult | Promise<DatasetResult>;
}
export function area(d: AreaDataset): Dataset {
  const ready = (env: AskEnv) => hasTables(env, ...(d.tables ?? [])) && (d.available?.(env) ?? true);
  return {
    id: d.id, title: d.title, describe: d.describe,
    available: ready,
    async run(env, params) {
      if (!ready(env)) return nothing(d.title, d.none);
      const r = await d.run(env, params ?? {});
      const visuals = r.visuals && Object.fromEntries(Object.entries(r.visuals).filter(([, b]) => worthDrawing(b)));
      return masked(env, { ...r, ...(visuals ? { visuals } : {}) });
    },
  };
}
