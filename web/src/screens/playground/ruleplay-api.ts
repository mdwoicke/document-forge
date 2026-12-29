// The rule playground's calls (shared/ruleplay.ts is the contract). With VITE_MOCK=1 they are answered by
// ./ruleplay-mock.ts, loaded only then.
import type { DraftResult, ModelOffer, Playground, RulePatch, SaveCaseBody, Trouble } from '@shared/ruleplay.ts';
import { MOCK, request } from '../../api/client.ts';

const enc = encodeURIComponent; const mock = () => import('./ruleplay-mock.ts');
const url = (key: string, tail = '') => `/projects/${enc(key)}/ruleplay${tail}`;
type Saved = { added: number; playground: Playground }; type Asked = { questionId: string; playground: Playground };
export const ruleplayApi = {
  get: (key: string): Promise<Playground> => (MOCK ? mock().then((m) => m.get(key)) : request('GET', url(key))),
  model: (key: string): Promise<ModelOffer> => (MOCK ? mock().then((m) => m.model()) : request('GET', url(key, '/model'))),
  draft: (key: string, by: 'rules' | 'model'): Promise<DraftResult> => (MOCK ? mock().then((m) => m.draft(key)) : request('POST', url(key, '/draft'), { by })),
  patch: (key: string, id: string, body: RulePatch): Promise<Playground> => (MOCK ? mock().then((m) => m.patch(key, id, body)) : request('PATCH', url(key, `/rules/${enc(id)}`), body)),
  save: (key: string, body: SaveCaseBody): Promise<Saved> => (MOCK ? mock().then((m) => m.save(key, body)) : request('POST', url(key, '/cases'), body)),
  remove: (key: string, id: string): Promise<Playground> => (MOCK ? mock().then((m) => m.remove(key, id)) : request('DELETE', url(key, `/cases/${enc(id)}`))),
  ask: (key: string, id: string): Promise<Asked> => (MOCK ? mock().then((m) => m.ask(key, id)) : request('POST', url(key, `/cases/${enc(id)}/question`), {})),
  trouble: (key: string): Promise<Trouble> => (MOCK ? mock().then((m) => m.trouble()) : request('POST', url(key, '/find-trouble'), {})),
};
