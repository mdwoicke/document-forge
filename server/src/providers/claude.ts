// Claude adapter with two transports: the official SDK (api) and the signed-in local `claude` CLI (cli).
// The SDK client factory and the spawn function are injectable so tests never reach a real model or CLI.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { ChildProcess } from 'node:child_process';
import type { z } from 'zod';
import type { ProviderStatus } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { ProviderUnavailable, type CompleteRequest, type CompleteResult, type Provider } from './types.ts';
import { completeWithRepair, type AttemptResult, type Usage } from './repair.ts';
import { extractJsonObject, toJsonSchema, toStrictJsonSchema } from './schema.ts';
// The CLI transport runs every call through the cli-llm skill shipped in this repository.
import * as cliLlm from '../../../skills/cli-llm/scripts/cli-llm.mjs';

export const CLAUDE_DEFAULT_MODEL = 'claude-opus-5-5';
export const CLAUDE_DEFAULT_CLI_MODEL = 'opus';
export const CLAUDE_DEFAULT_MAX_TOKENS = 32000;
export const CLAUDE_DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
/** cliModel ends up on a shell command line on Windows, so only plain model names are allowed. */
export const CLI_MODEL_PATTERN = /^[A-Za-z0-9._:\-[\]]{1,80}$/;
/**
 * Flags added to every CLI call. --strict-mcp-config, --setting-sources "" and --disable-slash-commands keep the
 * signed-in user's MCP servers, plugins, skills and settings out of the call: without them every call carried about
 * 420,000 tokens of tool definitions, and a source document could ask the CLI to use them. --tools takes a variable
 * number of values, so it stays last.
 */
export const CLI_SAFE_ARGS = ['--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--tools', ''];

// ---------- injectable seams ----------
export interface MessageLike {
  model?: string;
  stop_reason?: string | null;
  content: { type: string; text?: string }[];
  usage?: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null };
}
export interface AnthropicLike {
  messages: { stream(body: Record<string, unknown>, options?: { signal?: AbortSignal }): { finalMessage(): Promise<MessageLike> } };
}
export type SpawnFn = (command: string, args: readonly string[], options: Record<string, unknown>) => ChildProcess;
export interface ClaudeDeps {
  makeClient?: (apiKey: string) => AnthropicLike;
  spawn?: SpawnFn;
  env?: Record<string, string | undefined>;
}

type Transport = 'api' | 'cli';

export function makeClaudeProvider(ctx: Ctx, deps: ClaudeDeps = {}): Provider {
  const env = deps.env ?? process.env;
  const spawnFn: SpawnFn | undefined = deps.spawn;
  const makeClient = deps.makeClient ?? ((apiKey: string) => new Anthropic({ apiKey }) as unknown as AnthropicLike);

  const apiKey = () => ctx.repo.getSecret('anthropic_api_key') || env.ANTHROPIC_API_KEY || undefined;
  const transport = (): Transport => {
    // The local CLI is the default for live calls; the API is used only when an admin selects it.
    const t = ctx.repo.getSetting<string>('provider.claude.transport', 'cli');
    return t === 'api' ? 'api' : 'cli';
  };
  const apiModel = () => ctx.repo.getSetting<string>('provider.claude.model', CLAUDE_DEFAULT_MODEL) || CLAUDE_DEFAULT_MODEL;
  const cliModel = () => ctx.repo.getSetting<string>('provider.claude.cliModel', CLAUDE_DEFAULT_CLI_MODEL) || CLAUDE_DEFAULT_CLI_MODEL;
  const timeoutMs = () => Number(ctx.repo.getSetting<number>('provider.claude.timeoutMs', CLAUDE_DEFAULT_TIMEOUT_MS)) || CLAUDE_DEFAULT_TIMEOUT_MS;

  return {
    id: 'claude',
    async status(): Promise<ProviderStatus> {
      const t = transport();
      if (t === 'api') {
        const has = !!apiKey();
        return {
          id: 'claude', label: 'Claude (Anthropic API)', configured: has, model: apiModel(), active: false,
          detail: has
            ? `Uses the Anthropic API with model ${apiModel()}. The key is stored and is not checked until the first run.`
            : 'The API transport is selected but no Anthropic API key is stored. An admin can add one in Settings, or switch the transport to the local Claude CLI.',
        };
      }
      const v = await cliVersion(spawnFn, 5000);
      return {
        id: 'claude', label: 'Claude (local CLI)', configured: v.ok, reachable: v.ok, model: cliModel(), active: false,
        detail: v.ok
          ? `Uses the signed-in Claude CLI ${v.version} on this machine with model "${cliModel()}". No API key is needed.`
          : `The Claude CLI could not be started on this machine: ${v.error}`,
      };
    },

    async complete<T>(req: CompleteRequest<T>): Promise<CompleteResult<T>> {
      const t0 = Date.now();
      const t = transport();
      if (t === 'api') {
        const key = apiKey();
        if (!key) throw new ProviderUnavailable('No Anthropic API key is stored. An admin can add one in Settings, or switch the Claude transport to the local CLI.');
        const client = makeClient(key);
        const model = apiModel();
        const format = outputFormat(req.schema);
        const r = await completeWithRepair(req.schema, req.user, 'Claude', (user) =>
          apiAttempt(client, { model, maxTokens: req.maxTokens ?? CLAUDE_DEFAULT_MAX_TOKENS, system: req.system, user, format, signal: req.signal }));
        return { output: r.output, mode: 'live', provider: 'claude', model: r.model ?? model, ...r.usage, durationMs: Date.now() - t0 };
      }
      const model = cliModel();
      if (!CLI_MODEL_PATTERN.test(model)) throw new ProviderUnavailable(`The Claude CLI model name "${model}" is not allowed. Use a plain model name such as opus or sonnet.`);
      const system = `${req.system}\n\nOutput JSON Schema:\n${JSON.stringify(toJsonSchema(req.schema))}\n\nReply with one JSON object that matches this schema and nothing else.`;
      const r = await completeWithRepair(req.schema, req.user, 'Claude', async (user) => {
        const out = await runCli(spawnFn, { prompt: user, systemPrompt: system, model, timeoutMs: timeoutMs(), signal: req.signal });
        return toAttempt(out.text, out.usage, model);
      });
      return { output: r.output, mode: 'live', provider: 'claude', model, ...r.usage, durationMs: Date.now() - t0 };
    },
  };
}

// ---------- api transport ----------

/** The SDK helper builds the schema; its `parse` function is dropped so the stream does not parse (and throw) itself. */
export function outputFormat(schema: z.ZodType): { type: 'json_schema'; schema: Record<string, unknown> } {
  try {
    const f = zodOutputFormat(schema as never) as { schema: Record<string, unknown> };
    return { type: 'json_schema', schema: f.schema };
  } catch {
    return { type: 'json_schema', schema: toStrictJsonSchema(schema) };
  }
}

interface ApiCall { model: string; maxTokens: number; system: string; user: string; format: Record<string, unknown>; signal?: AbortSignal }

export async function apiAttempt(client: AnthropicLike, c: ApiCall): Promise<AttemptResult> {
  let msg: MessageLike;
  try {
    msg = await client.messages.stream({
      model: c.model,
      max_tokens: c.maxTokens,
      system: [{ type: 'text', text: c.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: c.user }],
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: c.format },
    }, c.signal ? { signal: c.signal } : undefined).finalMessage();
  } catch (e) {
    throw mapSdkError(e);
  }
  if (msg.stop_reason === 'refusal') {
    throw new ProviderUnavailable('Claude declined to produce this step (the model refused). Review the source text for this section, or run the step with another provider.', { stopReason: 'refusal' });
  }
  if (msg.stop_reason === 'max_tokens') {
    throw new ProviderUnavailable(`Claude ran out of output space (${c.maxTokens} tokens) before finishing this step. Split the document into smaller sections or raise the token limit for this step.`, { stopReason: 'max_tokens' });
  }
  const text = msg.content.map((b) => (b.type === 'text' ? b.text ?? '' : '')).join('');
  const usage: Usage = {
    inputTokens: msg.usage?.input_tokens ?? 0,
    outputTokens: msg.usage?.output_tokens ?? 0,
    cachedTokens: msg.usage?.cache_read_input_tokens ?? 0,
  };
  return toAttempt(text, usage, msg.model);
}

export function mapSdkError(e: unknown): ProviderUnavailable {
  if (e instanceof ProviderUnavailable) return e;
  if (e instanceof Anthropic.APIUserAbortError) return new ProviderUnavailable('The Claude request was cancelled before it finished.');
  if (e instanceof Anthropic.AuthenticationError) return new ProviderUnavailable('Anthropic rejected the stored API key. An admin can replace it in Settings, or switch the Claude transport to the local CLI.', { status: 401 });
  if (e instanceof Anthropic.RateLimitError) return new ProviderUnavailable('Anthropic is rate-limiting this API key. Wait a minute and run the step again.', { status: 429 });
  if (e instanceof Anthropic.APIConnectionError) return new ProviderUnavailable('Could not reach the Anthropic API. Check this machine\'s internet connection or proxy, then run the step again.');
  if (e instanceof Anthropic.APIError) {
    const status = e.status;
    let msg: string;
    if (status === 403) msg = 'This Anthropic API key is not allowed to use the configured model. Check the key\'s workspace permissions or choose another model in Settings.';
    else if (status === 404) msg = 'Anthropic does not recognise the configured model name. Check the Claude model in Settings.';
    else if (status === 400) msg = `Anthropic rejected the request as invalid: ${e.message}`;
    else if (typeof status === 'number' && status >= 500) msg = 'The Anthropic API is having problems right now. Run the step again in a few minutes.';
    else msg = `The Anthropic API returned an error: ${e.message}`;
    return new ProviderUnavailable(msg, { status });
  }
  return new ProviderUnavailable(`The Claude request failed: ${e instanceof Error ? e.message : String(e)}`);
}

function toAttempt(text: string, usage: Usage, model?: string): AttemptResult {
  try { return { value: extractJsonObject(text), usage, model }; } catch (e) { return { parseError: (e as Error).message, usage, model }; }
}

// ---------- cli transport (through the cli-llm skill) ----------

export interface CliRun { prompt: string; systemPrompt: string; model: string; timeoutMs: number; signal?: AbortSignal }

const CLI_MISSING = 'The Claude CLI is not installed or not on PATH. Install it with "npm install -g @anthropic-ai/claude-code", then run "claude login".';

export async function runCli(spawnFn: SpawnFn | undefined, run: CliRun): Promise<{ text: string; usage: Usage }> {
  if (run.signal?.aborted) throw new ProviderUnavailable('The Claude request was cancelled before it started.');
  const out = await cliLlm.execute({
    prompt: run.prompt, model: run.model, systemPrompt: run.systemPrompt, timeout: run.timeoutMs,
    extraArgs: CLI_SAFE_ARGS, signal: run.signal, spawn: spawnFn,
  });
  if (out.aborted) throw new ProviderUnavailable('The Claude request was cancelled before it finished.');
  if (out.timedOut) throw new ProviderUnavailable(`The Claude CLI did not finish within ${Math.round(run.timeoutMs / 1000)} seconds, so it was stopped. Try a smaller document section or raise the timeout.`);
  if (out.isError) throw new ProviderUnavailable(`The Claude CLI reported an error: ${out.error || 'no detail was given'}. If it says you are not logged in, run "claude login" on this machine.`);
  if (!out.success) {
    const msg = String(out.error ?? '').trim();
    throw new ProviderUnavailable(cliLlm.isNotFound(msg) ? CLI_MISSING : `The Claude CLI failed${msg ? `: ${msg.slice(0, 400)}` : '.'}`);
  }
  const u = out.usage;
  return { text: out.result ?? '', usage: { inputTokens: u?.inputTokens ?? 0, outputTokens: u?.outputTokens ?? 0, cachedTokens: u?.cachedTokens ?? 0 } };
}

export async function cliVersion(spawnFn: SpawnFn | undefined, timeoutMs: number): Promise<{ ok: boolean; version?: string; error?: string }> {
  const s = await cliLlm.checkStatus({ timeoutMs, spawn: spawnFn });
  if (!s.installed) return { ok: false, error: cliLlm.isNotFound(s.error) || /not found/i.test(s.error ?? '') ? CLI_MISSING : s.error };
  return { ok: true, version: s.version || 'unknown version' };
}
