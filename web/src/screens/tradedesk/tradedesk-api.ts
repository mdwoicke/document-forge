// The scope trading desk's calls (shared/tradedesk.ts is the contract). The draft itself never leaves the browser: only
// `check` sends it, to be read against the planner, and `record` when a person records a trade.
import type { Desk, PlanCheck, TradeBody, TradeSaved } from '@shared/tradedesk.ts';
import { request } from '../../api/client.ts';

const base = (key: string) => `/projects/${encodeURIComponent(key)}/tradedesk`;
export type TradeAction = 'agree' | 'withdraw' | 'apply' | 'undo';

export const deskApi = {
  desk: (key: string) => request<Desk>('GET', base(key)),
  check: (key: string, moved: string[]) => request<PlanCheck>('POST', `${base(key)}/check`, { moved }),
  record: (key: string, body: TradeBody) => request<TradeSaved>('POST', `${base(key)}/trades`, body),
  act: (key: string, id: string, action: TradeAction) => request<TradeSaved>('POST', `${base(key)}/trades/${encodeURIComponent(id)}/${action}`),
};
