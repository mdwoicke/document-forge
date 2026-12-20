// OpenAI-compatible and Azure OpenAI adapter over plain fetch.
// The key comes only from the stored secret `openai_api_key`; no environment variable is read for it.
import type { ProviderStatus } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { ProviderUnavailable, type CompleteRequest, type CompleteResult, type Provider } from './types.ts';
import { completeWithRepair, type AttemptResult } from './repair.ts';
import { extractJsonObject, toStrictJsonSchema } from './schema.ts';

export const OPENAI_DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
export const OPENAI_DEFAULT_API_VERSION = '2024-10-21';

interface OpenAiSettings { baseUrl: string; model: string; azure: boolean; apiVersion: string; deployment: string; timeoutMs: number }

export function openAiSettings(ctx: Ctx): OpenAiSettings {
  const g = <T>(k: string, d: T) => ctx.repo.getSetting<T>(`provider.openai.${k}`, d);
  return {
    baseUrl: String(g('baseUrl', '') ?? '').trim().replace(/\/+$/, ''),
    model: String(g('model', '') ?? '').trim(),
    azure: !!g('azure', false),
    apiVersion: String(g('apiVersion', OPENAI_DEFAULT_API_VERSION) || OPENAI_DEFAULT_API_VERSION).trim(),
    deployment: String(g('deployment', '') ?? '').trim(),
    timeoutMs: Number(g('timeoutMs', OPENAI_DEFAULT_TIMEOUT_MS)) || OPENAI_DEFAULT_TIMEOUT_MS,
  };
}

/** A JSON Schema format name must match [A-Za-z0-9_-]{1,64}. */
export const formatName = (task: string) => (task.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'output');

export function makeOpenAiProvider(ctx: Ctx, deps: { fetch?: typeof fetch } = {}): Provider {
  const doFetch = deps.fetch ?? globalThis.fetch;
  /** Endpoint + model + task combinations that refused json_schema; they get json_object from then on. */
  const jsonObjectOnly = new Set<string>();

  const missing = (s: OpenAiSettings, key: string | undefined): string | undefined => {
    if (!s.baseUrl) return 'No base URL is set for the OpenAI-compatible provider. An admin can set it in Settings.';
    if (s.azure && !s.deployment) return 'Azure mode is on but no deployment name is set. An admin can set it in Settings.';
    if (!s.azure && !s.model) return 'No model name is set for the OpenAI-compatible provider. An admin can set it in Settings.';
    if (!key) return 'No API key is stored for the OpenAI-compatible provider. An admin can add one in Settings.';
    return undefined;
  };

  return {
    id: 'openai-compatible',
    async status(): Promise<ProviderStatus> {
      const s = openAiSettings(ctx);
      const problem = missing(s, ctx.repo.hasSecret('openai_api_key') ? 'set' : undefined);
      const label = s.azure ? 'Azure OpenAI' : 'OpenAI-compatible endpoint';
      return {
        id: 'openai-compatible', label, configured: !problem, model: s.azure ? s.deployment || undefined : s.model || undefined, active: false,
        detail: problem ?? `Sends requests to ${s.baseUrl}${s.azure ? ` (deployment ${s.deployment}, API version ${s.apiVersion})` : ` with model ${s.model}`}. The endpoint is not contacted until the first run.`,
      };
    },

    async complete<T>(req: CompleteRequest<T>): Promise<CompleteResult<T>> {
      const t0 = Date.now();
      const s = openAiSettings(ctx);
      const key = ctx.repo.getSecret('openai_api_key') || undefined;
      const problem = missing(s, key);
      if (problem) throw new ProviderUnavailable(problem);
      const url = s.azure
        ? `${s.baseUrl}/openai/deployments/${encodeURIComponent(s.deployment)}/chat/completions?api-version=${encodeURIComponent(s.apiVersion)}`
        : `${s.baseUrl}/chat/completions`;
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (s.azure) headers['api-key'] = key!; else headers.authorization = `Bearer ${key}`;
      const schema = toStrictJsonSchema(req.schema);
      const name = formatName(req.task);
      const label = s.azure ? 'Azure OpenAI' : 'The OpenAI-compatible endpoint';
      const modelName = s.azure ? s.deployment : s.model;

      const attempt = async (user: string): Promise<AttemptResult> => {
        const send = (fallback: boolean) => post(doFetch, url, headers, {
          ...(s.azure ? {} : { model: s.model }),
          messages: [
            { role: 'system', content: fallback ? `${req.system}\n\nOutput JSON Schema:\n${JSON.stringify(schema)}\n\nReply with one JSON object that matches this schema and nothing else.` : req.system },
            { role: 'user', content: user },
          ],
          ...(req.maxTokens ? { max_completion_tokens: req.maxTokens } : {}),
          response_format: fallback ? { type: 'json_object' } : { type: 'json_schema', json_schema: { name, schema, strict: true } },
        }, s.timeoutMs, req.signal, label);
        const fallbackKey = `${url}\n${modelName}\n${name}`;
        let res = await send(jsonObjectOnly.has(fallbackKey));
        if (res.status === 400 && !jsonObjectOnly.has(fallbackKey) && /response_format|json_schema/i.test(res.text)) {
          jsonObjectOnly.add(fallbackKey);
          res = await send(true);
        }
        if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.text, label);
        let body: { model?: string; choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } };
        try { body = JSON.parse(res.text); } catch { throw new ProviderUnavailable(`${label} returned a reply that is not JSON. Check that the base URL points at a chat completions API.`); }
        const choice = body.choices?.[0];
        if (choice?.message?.refusal) throw new ProviderUnavailable(`${label} declined to produce this step: ${choice.message.refusal}`);
        if (choice?.finish_reason === 'length') throw new ProviderUnavailable(`${label} ran out of output space before finishing this step. Split the document into smaller sections or raise the token limit.`);
        if (choice?.finish_reason === 'content_filter') throw new ProviderUnavailable(`${label} blocked the reply with its content filter. Review the source text for this section.`);
        const usage = {
          inputTokens: body.usage?.prompt_tokens ?? 0,
          outputTokens: body.usage?.completion_tokens ?? 0,
          cachedTokens: body.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        };
        const text = choice?.message?.content ?? '';
        try { return { value: extractJsonObject(text), usage, model: body.model }; } catch (e) { return { parseError: (e as Error).message, usage, model: body.model }; }
      };

      const r = await completeWithRepair(req.schema, req.user, s.azure ? 'Azure OpenAI' : 'The OpenAI-compatible model', attempt);
      return { output: r.output, mode: 'live', provider: 'openai-compatible', model: r.model ?? modelName, ...r.usage, durationMs: Date.now() - t0 };
    },
  };
}

async function post(doFetch: typeof fetch, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, signal: AbortSignal | undefined, label: string): Promise<{ status: number; text: string }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const res = await doFetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: combined });
    return { status: res.status, text: await res.text() };
  } catch (e) {
    if (signal?.aborted) throw new ProviderUnavailable('The request was cancelled before it finished.');
    if (timeout.aborted) throw new ProviderUnavailable(`${label} did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again, or raise the timeout in Settings.`);
    throw new ProviderUnavailable(`Could not reach ${label === 'Azure OpenAI' ? 'Azure OpenAI' : 'the OpenAI-compatible endpoint'} at ${new URL(url).origin}. Check the base URL and this machine's network connection.`, { cause: (e as Error).message });
  }
}

function httpError(status: number, text: string, label: string): ProviderUnavailable {
  let detail = '';
  try { const j = JSON.parse(text); detail = String(j?.error?.message ?? j?.message ?? ''); } catch { detail = text.slice(0, 300); }
  const suffix = detail ? ` The endpoint said: ${detail}` : '';
  if (status === 401) return new ProviderUnavailable(`${label} rejected the stored API key. An admin can replace it in Settings.${suffix}`, { status });
  if (status === 403) return new ProviderUnavailable(`${label} refused access with this API key. Check the key's permissions for this model or deployment.${suffix}`, { status });
  if (status === 404) return new ProviderUnavailable(`${label} could not find the model or deployment. Check the base URL, model and deployment name in Settings.${suffix}`, { status });
  if (status === 429) return new ProviderUnavailable(`${label} is rate-limiting this key or the quota is used up. Wait a minute and run the step again.${suffix}`, { status });
  if (status >= 500) return new ProviderUnavailable(`${label} is having problems right now (HTTP ${status}). Run the step again in a few minutes.${suffix}`, { status });
  return new ProviderUnavailable(`${label} returned HTTP ${status}.${suffix}`, { status });
}
