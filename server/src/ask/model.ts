// Which model answers the chat, and how it is called. Providers are built directly, never through the hub: the hub
// records every call for replay, and a chat question must not end up in the recordings.
import { createHash } from 'node:crypto';
import type { z } from 'zod';
import type { Ctx } from '../context.ts';
import type { Provider } from '../providers/types.ts';
import { makeCliSkillProvider } from './cli-skill.ts';
import { makeOpenAiProvider } from '../providers/openai.ts';

export const MODEL_TIMEOUT_MS = 90_000;
export const STATUS_TTL_MS = 60_000;
export const MAX_RUNNING = 2;

export interface ProviderFactories { claude(ctx: Ctx): Provider; openai(ctx: Ctx): Provider }
export const REAL_PROVIDERS: ProviderFactories = { claude: (ctx) => makeCliSkillProvider(ctx), openai: (ctx) => makeOpenAiProvider(ctx) };

/** The person closed the chat or the page: stop quietly, save nothing. */
export class AskAborted extends Error { constructor() { super('The question was cancelled.'); } }

export interface ModelChoice { provider?: Provider; label?: string; notice?: string }
export interface ModelCall<T> { task: 'ask-plan' | 'ask-answer' | 'ruleplay-draft' | 'quickfire-draft'; promptVersion: string; system: string; user: string; schema: z.ZodType<T>; maxTokens: number; signal: AbortSignal }
export interface ModelAccess {
  choose(): Promise<ModelChoice>;
  call<T>(provider: Provider, c: ModelCall<T>): Promise<{ output: T; model: string }>;
}

export const NO_MODEL_NOTICE = 'No model is connected, so typed questions only show the closest matches. The ready-made questions still work in full.';

export function makeModelAccess(ctx: Ctx, factories: ProviderFactories = REAL_PROVIDERS, opts: { timeoutMs?: number; statusTtlMs?: number } = {}): ModelAccess {
  const timeoutMs = opts.timeoutMs ?? MODEL_TIMEOUT_MS;
  const ttl = opts.statusTtlMs ?? STATUS_TTL_MS;
  let claude: Provider | undefined;
  let openai: Provider | undefined;
  let cached: { key: string; at: number; choice: Promise<ModelChoice> } | undefined;

  const usable = async (p: Provider): Promise<ModelChoice | undefined> => {
    try {
      const s = await p.status();
      return s.configured ? { provider: p, label: s.model ? `${s.label}, ${s.model}` : s.label } : undefined;
    } catch { return undefined; }
  };
  const pick = async (active: string): Promise<ModelChoice> => {
    // offline replay is a choice to call no model: the chat honours it
    if (active === 'mock') return { notice: NO_MODEL_NOTICE };
    if (active === 'openai-compatible') {
      const c = await usable(openai ??= factories.openai(ctx));
      if (c) return c;
    }
    return (await usable(claude ??= factories.claude(ctx))) ?? { notice: NO_MODEL_NOTICE };
  };

  return {
    choose() {
      // The Claude status check starts a process, so its result is kept for a minute (or until the setting changes).
      const key = ctx.repo.getSetting<string>('provider.active', 'mock');
      if (!cached || cached.key !== key || Date.now() - cached.at > ttl) cached = { key, at: Date.now(), choice: pick(key) };
      return cached.choice;
    },
    async call(provider, c) {
      if (c.signal.aborted) throw new AskAborted();
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = AbortSignal.any([c.signal, timeout]);
      const hash = createHash('sha256').update(c.user).digest('hex');
      // Raced against the signal, so an adapter that ignores it cannot hold the answer open.
      let onAbort = () => {};
      const stopped = new Promise<never>((_, reject) => { onAbort = () => reject(new Error('stopped')); signal.addEventListener('abort', onAbort, { once: true }); });
      const work = provider.complete({
        stage: 'quality', task: c.task, promptVersion: c.promptVersion, system: c.system, user: c.user, schema: c.schema,
        replay: { docHash: hash, chunkKey: c.task }, maxTokens: c.maxTokens, signal,
      });
      work.catch(() => undefined); // when the race is lost, the late rejection is not left unhandled
      try {
        const r = await Promise.race([work, stopped]);
        return { output: r.output, model: r.model };
      } catch (e) {
        if (c.signal.aborted) throw new AskAborted();
        if (timeout.aborted) throw new Error(`The model did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
        throw e;
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    },
  };
}

// ---------- how many answers may run ----------

/** One answer per person, and at most MAX_RUNNING model answers on the whole server. */
export function makeLimiter(max = MAX_RUNNING) {
  const people = new Set<string>();
  let running = 0;
  return {
    /** Undefined when this person already has an answer running. */
    person(userId: string): (() => void) | undefined {
      if (people.has(userId)) return undefined;
      people.add(userId);
      return () => { people.delete(userId); };
    },
    /** Undefined when the server is already working on `max` model answers. */
    model(): (() => void) | undefined {
      if (running >= max) return undefined;
      running++;
      let done = false;
      return () => { if (!done) { done = true; running--; } };
    },
  };
}
export type Limiter = ReturnType<typeof makeLimiter>;
export const BUSY_PERSON = 'I am still working on your last question. Wait for that answer, or stop it, then ask again.';
export const BUSY_SERVER = 'Two other questions are being answered right now. Try again in a few seconds, or press a ready-made question, which answers at once.';
