// The tiles' calls (shared/hometiles.ts is the contract). With VITE_MOCK=1 they are answered by ./tiles-mock.ts, loaded only then.
import type { HomeTile, HomeTiles, PinRequest, TilePatch, TilePin } from '@shared/hometiles.ts';
import { MOCK, request } from '../../../api/client.ts';

const at = (key: string, tail = '') => `/projects/${encodeURIComponent(key)}/home/tiles${tail}`;
const one = (id: string, tail = '') => `/${encodeURIComponent(id)}${tail}`;
const mock = () => import('./tiles-mock.ts');

export const tilesApi = {
  list: (key: string): Promise<HomeTiles> => (MOCK ? mock().then((m) => m.list(key)) : request('GET', at(key))),
  pins: (key: string): Promise<TilePin[]> => (MOCK ? mock().then((m) => m.pins(key)) : request('GET', at(key, '/pins'))),
  pin: (key: string, body: PinRequest): Promise<HomeTile> => (MOCK ? mock().then((m) => m.pin(key, body)) : request('POST', at(key), body)),
  patch: (key: string, id: string, body: TilePatch): Promise<HomeTile> => (MOCK ? mock().then((m) => m.patch(key, id, body)) : request('PATCH', at(key, one(id)), body)),
  order: (key: string, ids: string[]): Promise<unknown> => (MOCK ? mock().then((m) => m.order(key, ids)) : request('PUT', at(key, '/order'), { ids })),
  remove: (key: string, id: string): Promise<unknown> => (MOCK ? mock().then((m) => m.remove(key, id)) : request('DELETE', at(key, one(id)))),
  restore: (key: string, id: string): Promise<HomeTile> => (MOCK ? mock().then((m) => m.restore(key, id)) : request('POST', at(key, one(id, '/restore')))),
};
