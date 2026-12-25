// The chat's model: the signed-in Claude CLI, called through the cli-llm skill's script (copied to ./cli-llm.mjs).
// Every call runs with tools, MCP servers, plugins, slash commands and user settings switched off: the model only
// reads the prompt and writes text. Without those flags each call would also load every tool the signed-in person
// has (about 420,000 tokens), and a source document could ask the CLI to use them.
import type { ProviderStatus } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { ProviderUnavailable, type CompleteRequest, type CompleteResult, type Provider } from '../providers/types.ts';
import { completeWithRepair, type AttemptResult } from '../providers/repair.ts';
import { extractJsonObject, toJsonSchema } from '../providers/schema.ts';
import { CLAUDE_DEFAULT_CLI_MODEL, CLI_MODEL_PATTERN } from '../providers/claude.ts';
import { execute, checkStatus } from './cli-llm.mjs';

/** --tools takes a variable number of values, so it stays last. */
export const SAFE_ARGS = ['--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--tools', ''];
export const ASK_CLI_TIMEOUT_MS = 90_000;

export interface CliSkill { execute: typeof execute; checkStatus: typeof checkStatus }

export function makeCliSkillProvider(ctx: Ctx, skill: CliSkill = { execute, checkStatus }): Provider {
  // "ask.cliModel" lets the chat use its own model; otherwise it follows the Claude CLI model chosen in Settings.
  const model = () => ctx.repo.getSetting<string>('ask.cliModel', '') || ctx.repo.getSetting<string>('provider.claude.cliModel', CLAUDE_DEFAULT_CLI_MODEL) || CLAUDE_DEFAULT_CLI_MODEL;
  return {
    id: 'claude',
    async status(): Promise<ProviderStatus> {
      const s = await skill.checkStatus();
      return {
        id: 'claude', label: 'Claude (local CLI)', configured: s.installed, reachable: s.installed, model: model(), active: false,
        detail: s.installed ? `Uses the signed-in Claude CLI ${s.version ?? ''} on this machine.`.replace('  ', ' ') : (s.error ?? 'The Claude CLI could not be started on this machine.'),
      };
    },
    async complete<T>(req: CompleteRequest<T>): Promise<CompleteResult<T>> {
      const t0 = Date.now();
      const m = model();
      if (!CLI_MODEL_PATTERN.test(m)) throw new ProviderUnavailable(`The Claude CLI model name "${m}" is not allowed. Use a plain model name such as opus or sonnet.`);
      const systemPrompt = `${req.system}\n\nOutput JSON Schema:\n${JSON.stringify(toJsonSchema(req.schema))}\n\nReply with one JSON object that matches this schema and nothing else.`;
      const r = await completeWithRepair(req.schema, req.user, 'Claude', async (user): Promise<AttemptResult> => {
        const out = await skill.execute({ prompt: user, model: m, systemPrompt, timeout: ASK_CLI_TIMEOUT_MS, extraArgs: SAFE_ARGS, signal: req.signal });
        if (out.aborted) throw new ProviderUnavailable('The Claude request was cancelled before it finished.');
        if (!out.success) throw new ProviderUnavailable(`The Claude CLI could not answer: ${String(out.error ?? 'no detail was given').slice(0, 300)}. If it says you are not logged in, run "claude login" on this machine.`);
        const usage = { inputTokens: out.usage?.inputTokens ?? 0, outputTokens: out.usage?.outputTokens ?? 0, cachedTokens: 0 };
        try { return { value: extractJsonObject(out.result ?? ''), usage, model: out.model ?? m }; }
        catch (e) { return { parseError: (e as Error).message, usage, model: out.model ?? m }; }
      });
      return { output: r.output, mode: 'live', provider: 'claude', model: r.model ?? m, ...r.usage, durationMs: Date.now() - t0 };
    },
  };
}
