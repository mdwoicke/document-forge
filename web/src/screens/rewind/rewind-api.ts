// The rewind screen's calls (shared/rewind.ts is the contract). They only read. With VITE_MOCK=1 they are answered by
// ./rewind-mock.ts, loaded only then.
import type { NodeKind } from '@shared/types.ts';
import type { RewindItemDetail, RewindItems, RewindState, RewindTimeline } from '@shared/rewind.ts';
import { MOCK, request } from '../../api/client.ts';

export interface ItemsAsk { kind?: NodeKind; q?: string; onlyChanged?: boolean; offset?: number }
const mock = () => import('./rewind-mock.ts');
/** `at` is left out for Now, so that the answer is about this very moment. */
const url = (key: string, tail: string, params: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  const s = q.toString();
  return `/projects/${encodeURIComponent(key)}/rewind/${tail}${s ? `?${s}` : ''}`;
};

export const rewindApi = {
  timeline: (key: string): Promise<RewindTimeline> => (MOCK ? mock().then((m) => m.timeline(key)) : request('GET', url(key, 'timeline', {}))),
  state: (key: string, at?: string): Promise<RewindState> => (MOCK ? mock().then((m) => m.state(at)) : request('GET', url(key, 'state', { at }))),
  items: (key: string, at: string | undefined, ask: ItemsAsk): Promise<RewindItems> => (MOCK ? mock().then((m) => m.items(at, ask))
    : request('GET', url(key, 'items', { at, kind: ask.kind, q: ask.q, show: ask.onlyChanged ? 'changed' : undefined, offset: ask.offset || undefined }))),
  item: (key: string, id: string, at?: string): Promise<RewindItemDetail> => (MOCK ? mock().then((m) => m.item(id, at)) : request('GET', url(key, `item/${encodeURIComponent(id)}`, { at }))),
};
