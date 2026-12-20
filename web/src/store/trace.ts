// The Trace thread. One focused graph node at a time; its lineage is fetched from
// GET /projects/:p/trace/:id, cached per id, and shown optimistically (the strip opens at once with
// what the caller already knows, then fills in).
import { create } from 'zustand';
import type { Trace, TraceItem, NodeKind } from '@shared/types.ts';
import { api, messageOf } from '../api/client.ts';
import { useProject } from './project.ts';

export interface TraceSeed { kind?: NodeKind | 'sentence' | 'jira' | 'result'; title?: string; assumption?: boolean }

interface TraceState {
  focusId?: string;
  seed?: TraceSeed;
  trace?: Trace;
  loading: boolean;
  error?: string;
  /** ids on the thread (nodes and sentence ids): everything else in a list dims */
  lineage: Set<string>;
  /** the citation the source panel underlines */
  focusSentence?: string;
  stripOpen: boolean;
  cache: Map<string, Trace>;
  select(id: string, seed?: TraceSeed, opts?: { open?: boolean }): Promise<void>;
  openStrip(): void;
  focusCitation(sentenceId: string): void;
  clear(): void;
  invalidate(): void;
}

function lineageOf(t: Trace): Set<string> {
  const s = new Set<string>([t.focus]);
  for (const col of [...t.upstream, ...t.downstream]) for (const i of col) s.add(i.id);
  for (const x of t.sentences) s.add(x.id);
  return s;
}

export const useTrace = create<TraceState>((set, get) => ({
  loading: false, lineage: new Set(), stripOpen: false, cache: new Map(),
  async select(id, seed, opts = {}) {
    const key = useProject.getState().key; if (!key) return;
    const cached = get().cache.get(`${key}:${id}`);
    set({
      focusId: id, seed, error: undefined, stripOpen: opts.open ?? true,
      trace: cached, loading: !cached,
      lineage: cached ? lineageOf(cached) : new Set([id]),
      focusSentence: cached?.sentences[0]?.id,
    });
    if (cached) return;
    try {
      const t = await api.graph.trace(key, id);
      get().cache.set(`${key}:${id}`, t);
      if (get().focusId !== id) return;
      set({ trace: t, loading: false, lineage: lineageOf(t), focusSentence: t.sentences[0]?.id });
    } catch (e) {
      if (get().focusId === id) set({ loading: false, error: messageOf(e) });
    }
  },
  openStrip() { if (get().focusId) set({ stripOpen: true }); },
  focusCitation(sentenceId) { set({ focusSentence: sentenceId }); },
  clear() { set({ focusId: undefined, seed: undefined, trace: undefined, loading: false, error: undefined, lineage: new Set(), focusSentence: undefined, stripOpen: false }); },
  invalidate() { get().cache.clear(); const id = get().focusId; if (id) void get().select(id, get().seed, { open: get().stripOpen }); },
}));

/** Columns of the lineage strip, in reading order. */
export const LINEAGE_COLUMNS = [
  { key: 'source', label: 'Source sentence' },
  { key: 'requirement', label: 'Requirement' },
  { key: 'story', label: 'Capability or story' },
  { key: 'component', label: 'Component' },
  { key: 'test', label: 'Test' },
  { key: 'jira', label: 'Jira issue' },
  { key: 'result', label: 'Latest result' },
] as const;
export type LineageColumn = (typeof LINEAGE_COLUMNS)[number]['key'];

export function columnOf(kind: TraceItem['kind']): LineageColumn {
  switch (kind) {
    case 'sentence': return 'source';
    case 'requirement': case 'question': case 'risk': return 'requirement';
    case 'capability': case 'backlog': return 'story';
    case 'component': case 'interface': case 'data-element': case 'mapping': case 'flow': case 'term': case 'section': return 'component';
    case 'test': return 'test';
    case 'jira': return 'jira';
    case 'result': case 'defect': return 'result';
    default: return 'component';
  }
}

/** Bucket a Trace into the seven fixed columns (the server's column grouping may differ). */
export function bucket(t: Trace | undefined, focusId: string | undefined, seed?: TraceSeed): Record<LineageColumn, TraceItem[]> {
  const out: Record<LineageColumn, TraceItem[]> = { source: [], requirement: [], story: [], component: [], test: [], jira: [], result: [] };
  const seen = new Set<string>();
  const add = (i: TraceItem) => { if (seen.has(i.id)) return; seen.add(i.id); out[columnOf(i.kind)].push(i); };
  if (t) {
    for (const col of [...t.upstream, ...t.downstream]) for (const i of col) add(i);
    for (const s of t.sentences) add({ id: s.id, kind: 'sentence', title: s.text, detail: `S-${s.idx}` });
  }
  if (focusId && !seen.has(focusId) && seed?.kind && seed.kind !== 'sentence') add({ id: focusId, kind: seed.kind, title: seed.title ?? focusId, status: seed.assumption ? 'assumption' : undefined });
  return out;
}
