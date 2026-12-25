// The chat's calls (shared/ask.ts is the contract). With VITE_MOCK=1 they are answered by ./mock.ts, loaded only then.
import type { AskProject, AskRequest, AskSuggestions, AskThread } from '@shared/ask.ts';
import { ApiError, MOCK, request, type ErrorCode } from '../api/client.ts';
import { readAnswer, type AnswerEvent } from './ndjson.ts';

const at = (key: string, tail: string) => `/projects/${encodeURIComponent(key)}/ask${tail}`;
const mock = () => import('./mock.ts');

export const askApi = {
  projects: (): Promise<AskProject[]> => (MOCK ? mock().then((m) => m.projects()) : request('GET', '/ask/projects')),
  suggestions: (key: string): Promise<AskSuggestions> => (MOCK ? mock().then((m) => m.suggestions(key)) : request('GET', at(key, '/suggestions'))),
  thread: (key: string): Promise<AskThread> => (MOCK ? mock().then((m) => m.thread(key)) : request('GET', at(key, '/thread'))),
  clear: (key: string): Promise<unknown> => (MOCK ? mock().then((m) => m.clear(key)) : request('DELETE', at(key, '/thread'))),
};

/** Asks one question and follows the answer. Aborting `signal` closes the connection, which stops the work on the server. */
export async function ask(key: string, body: AskRequest, signal: AbortSignal, onStatus: (text: string) => void): Promise<AnswerEvent> {
  if (MOCK) return readAnswer((await mock()).answer(key, body, signal), onStatus);
  // `request` cannot be stopped half way, so this one call is made here with the same rules
  let res: Response;
  try {
    res = await fetch(`/api${at(key, '')}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ApiError('network', 'The Document Forge server is not answering. Check that it is running and that this computer is on the same network, then try again.');
  }
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => undefined) as { error?: { code?: ErrorCode; message?: string } } | undefined)?.error;
    // signed out: a plain call meets the same refusal and sends the person to the sign-in page the usual way
    if (res.status === 401) await request('GET', '/auth/me').catch(() => {});
    throw new ApiError(err?.code ?? (res.status === 401 ? 'unauthenticated' : 'internal'), err?.message ?? 'The question could not be answered just now. Please try again.', res.status);
  }
  return readAnswer(res.body, onStatus);
}
