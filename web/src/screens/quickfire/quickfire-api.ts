// The Quick-fire cards calls (shared/quickfire.ts is the contract). With VITE_MOCK=1 they are answered by
// ./quickfire-mock.ts, loaded only then.
import type { QuickDeck, ReadingKey } from '@shared/quickfire.ts';
import { MOCK, request } from '../../api/client.ts';

export type CardAct = 'pick' | 'undo' | 'flag' | 'skip' | 'return';
const mock = () => import('./quickfire-mock.ts');
const url = (key: string, tail = '') => `/projects/${encodeURIComponent(key)}/quick-fire${tail}`;

export const quickfireApi = {
  deck: (key: string): Promise<QuickDeck> => (MOCK ? mock().then((m) => m.deck()) : request('GET', url(key))),
  count: (key: string): Promise<{ ready: number; dealt: boolean }> => (MOCK ? mock().then((m) => m.count()) : request('GET', url(key, '/count'))),
  deal: (key: string, mode: 'rules' | 'model'): Promise<QuickDeck> => (MOCK ? mock().then((m) => m.deal()) : request('POST', url(key, '/deal'), { mode })),
  stop: (key: string): Promise<QuickDeck> => (MOCK ? mock().then((m) => m.deck()) : request('POST', url(key, '/deal/stop'), {})),
  act: (key: string, id: string, act: CardAct, body: { reading?: ReadingKey; note?: string } = {}): Promise<QuickDeck> =>
    (MOCK ? mock().then((m) => m.act(id, act, body)) : request('POST', url(key, `/cards/${encodeURIComponent(id)}/${act}`), body)),
};
