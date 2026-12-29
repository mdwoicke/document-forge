import type { LassoAnswer, LassoAsk, LassoPin, LassoPinBody, LassoPins, LassoRoles } from '@shared/lasso.ts';
import { request } from '../api/client.ts';

const base = (key: string) => `/projects/${encodeURIComponent(key)}/lasso`;
export const lassoApi = {
  answer: (key: string, body: LassoAsk) => request<LassoAnswer>('POST', `${base(key)}/answer`, body),
  roles: (key: string) => request<LassoRoles>('GET', `${base(key)}/roles`),
  pins: (key: string) => request<LassoPins>('GET', `${base(key)}/pins`),
  pin: (key: string, body: LassoPinBody) => request<LassoPin>('POST', `${base(key)}/pins`, body),
  unpin: (key: string, id: string) => request<{ ok: true }>('DELETE', `${base(key)}/pins/${encodeURIComponent(id)}`),
};
