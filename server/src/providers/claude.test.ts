import Anthropic from '@anthropic-ai/sdk';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { makeClaudeProvider, type AnthropicLike, type MessageLike, type SpawnFn } from './claude.ts';
import { ProviderUnavailable, type CompleteRequest } from './types.ts';
import { fakeCtx } from './test-helpers.ts';

const Out = z.object({ items: z.array(z.string()), note: z.string().optional() });
const req: CompleteRequest<z.infer<typeof Out>> = {
  stage: 'design', task: 'design', promptVersion: 'design@1', system: 'Design the solution.', user: 'S1. Members can view referrals.',
  schema: Out, replay: { docHash: 'd', chunkKey: 'c' },
};

const msg = (text: string, over: Partial<MessageLike> = {}): MessageLike => ({
  model: 'claude-opus-5-5', stop_reason: 'end_turn',
  content: [{ type: 'thinking', text: undefined }, { type: 'text', text }],
  usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 30 }, ...over,
});

function fakeClient(replies: (MessageLike | Error)[]) {
  const bodies: Record<string, any>[] = [];
  const client: AnthropicLike = {
    messages: {
      stream(body) {
        bodies.push(body);
        const next = replies.shift();
        return { finalMessage: async () => { if (!next) throw new Error('no more replies'); if (next instanceof Error) throw next; return next; } };
      },
    },
  };
  return { client, bodies };
}

const apiCtx = () => fakeCtx({ secrets: { anthropic_api_key: 'sk-ant-test' }, settings: { 'provider.claude.transport': 'api' } });

describe('Claude adapter, api transport', () => {
  it('sends the documented request shape and returns validated output with usage', async () => {
    const { client, bodies } = fakeClient([msg('{"items":["Referral list"],"note":null}')]);
    let keyUsed = '';
    const p = makeClaudeProvider(apiCtx(), { makeClient: (k) => { keyUsed = k; return client; }, env: {} });
    const r = await p.complete(req);
    expect(keyUsed).toBe('sk-ant-test');
    expect(r).toMatchObject({ output: { items: ['Referral list'] }, mode: 'live', provider: 'claude', model: 'claude-opus-5-5', inputTokens: 50, outputTokens: 10, cachedTokens: 30 });
    const b = bodies[0];
    expect(b.model).toBe('claude-opus-5-5');
    expect(b.max_tokens).toBe(32000);
    expect(b.system).toEqual([{ type: 'text', text: 'Design the solution.', cache_control: { type: 'ephemeral' } }]);
    expect(b.messages).toEqual([{ role: 'user', content: 'S1. Members can view referrals.' }]);
    expect(b.thinking).toEqual({ type: 'adaptive' });
    expect(b.output_config.effort).toBe('medium');
    expect(b.output_config.format.type).toBe('json_schema');
    expect(b.output_config.format.schema.properties.items).toBeDefined();
    expect(b.output_config.format.schema.required).toEqual(['items']); // built by the SDK's zodOutputFormat, not the fallback
    expect(b.output_config.format).not.toHaveProperty('parse');
    for (const banned of ['temperature', 'top_p', 'top_k']) expect(b).not.toHaveProperty(banned);
    expect(JSON.stringify(b)).not.toContain('budget_tokens');
    expect(b.messages.every((m: { role: string }) => m.role === 'user')).toBe(true);
  });

  it('uses the model setting, maxTokens and ANTHROPIC_API_KEY from the environment', async () => {
    const { client, bodies } = fakeClient([msg('{"items":[]}')]);
    const ctx = fakeCtx({ settings: { 'provider.claude.model': 'claude-test-model', 'provider.claude.transport': 'api' } });
    const p = makeClaudeProvider(ctx, { makeClient: () => client, env: { ANTHROPIC_API_KEY: 'env-key' } });
    expect((await p.status())).toMatchObject({ configured: true, model: 'claude-test-model' });
    await p.complete({ ...req, maxTokens: 1234 });
    expect(bodies[0]).toMatchObject({ model: 'claude-test-model', max_tokens: 1234 });
  });

  it('retries once with the validation issues appended', async () => {
    const { client, bodies } = fakeClient([msg('{"items":"not an array"}'), msg('{"items":["ok"]}')]);
    const r = await makeClaudeProvider(apiCtx(), { makeClient: () => client, env: {} }).complete(req);
    expect(r.output.items).toEqual(['ok']);
    expect(bodies[1].messages[0].content).toContain('did not match the required JSON schema');
    expect(bodies[1].messages[0].content).toContain('items:');
    expect(r.inputTokens).toBe(100);
  });

  it('throws after a second invalid reply', async () => {
    const { client } = fakeClient([msg('{"items":1}'), msg('{"items":2}')]);
    await expect(makeClaudeProvider(apiCtx(), { makeClient: () => client, env: {} }).complete(req)).rejects.toThrow(/even after one correction/);
  });

  it('turns refusal and max_tokens into clear errors, even with half a JSON object', async () => {
    const refusal = fakeClient([msg('', { stop_reason: 'refusal' })]);
    await expect(makeClaudeProvider(apiCtx(), { makeClient: () => refusal.client, env: {} }).complete(req)).rejects.toThrow(/refused/);
    const cut = fakeClient([msg('{"items":["a", "b', { stop_reason: 'max_tokens' })]);
    const err = await makeClaudeProvider(apiCtx(), { makeClient: () => cut.client, env: {} }).complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderUnavailable);
    expect(err.message).toMatch(/ran out of output space \(32000 tokens\)/);
    expect(cut.bodies).toHaveLength(1); // not retried
  });

  it.each([
    ['authentication', () => new Anthropic.AuthenticationError(401, { type: 'error' }, 'invalid x-api-key', new Headers()), /rejected the stored API key/],
    ['rate limit', () => new Anthropic.RateLimitError(429, { type: 'error' }, 'rate limited', new Headers()), /rate-limiting/],
    ['connection', () => new Anthropic.APIConnectionError({ message: 'socket hang up' }), /Could not reach the Anthropic API/],
    ['server', () => new Anthropic.InternalServerError(500, { type: 'error' }, 'boom', new Headers()), /having problems right now/],
    ['not found', () => new Anthropic.NotFoundError(404, { type: 'error' }, 'model: nope', new Headers()), /does not recognise the configured model/],
    ['user abort', () => new Anthropic.APIUserAbortError(), /cancelled/],
  ])('maps a %s error', async (_name, make, pattern) => {
    const { client } = fakeClient([make()]);
    const err = await makeClaudeProvider(apiCtx(), { makeClient: () => client, env: {} }).complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderUnavailable);
    expect(err.message).toMatch(pattern);
  });

  it('refuses the api transport without a key', async () => {
    const ctx = fakeCtx({ settings: { 'provider.claude.transport': 'api' } });
    const p = makeClaudeProvider(ctx, { env: {} });
    expect((await p.status()).configured).toBe(false);
    await expect(p.complete(req)).rejects.toThrow(/No Anthropic API key is stored/);
  });
});

// ---------- cli transport with a fake spawn ----------

interface FakeRun { command: string; args: readonly string[]; options: Record<string, unknown>; stdin: string; sysPrompt?: string; sysFile?: string }

function fakeSpawn(respond: (run: FakeRun) => { stdout?: string; stderr?: string; code?: number; hang?: boolean }) {
  const runs: FakeRun[] = [];
  const spawn: SpawnFn = (command, args, options) => {
    const proc = new EventEmitter() as EventEmitter & Partial<ChildProcess>;
    const stdout = new PassThrough(), stderr = new PassThrough();
    const run: FakeRun = { command, args, options, stdin: '' };
    runs.push(run);
    const line = [command, ...args].join(' ');
    const m = /--system-prompt-file (?:"([^"]+)"|(\S+))/.exec(line);
    if (m) { run.sysFile = m[1] ?? m[2]; run.sysPrompt = readFileSync(run.sysFile, 'utf8'); }
    Object.assign(proc, { stdout, stderr, pid: 4242, exitCode: null, kill: () => { (proc as { exitCode: number | null }).exitCode = 1; proc.emit('close', 1); return true; } });
    proc.stdin = new Writable({
      write(chunk, _enc, cb) { run.stdin += chunk; cb(); },
      final(cb) {
        cb();
        if (command === 'taskkill') return;
        const r = respond(run);
        if (r.hang) return;
        setImmediate(() => {
          if (r.stdout) stdout.end(r.stdout); else stdout.end();
          if (r.stderr) stderr.end(r.stderr); else stderr.end();
          (proc as { exitCode: number | null }).exitCode = r.code ?? 0;
          setImmediate(() => proc.emit('close', r.code ?? 0));
        });
      },
    }) as ChildProcess['stdin'];
    if (command === 'taskkill') setImmediate(() => proc.emit('close', 0));
    return proc as ChildProcess;
  };
  return { spawn, runs };
}

const cliEnvelope = (result: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, result,
  usage: { input_tokens: 12, output_tokens: 7, cache_read_input_tokens: 3 }, ...extra,
});
const cliCtx = () => fakeCtx({ settings: { 'provider.claude.transport': 'cli' } });

describe('Claude adapter, cli transport', () => {
  it('spawns claude with stdin prompt, a system prompt file and the schema, then parses the reply', async () => {
    const { spawn, runs } = fakeSpawn(() => ({ stdout: cliEnvelope('Here is the result:\n```json\n{"items":["Screen A"]}\n```') }));
    const r = await makeClaudeProvider(cliCtx(), { spawn, env: {} }).complete(req);
    expect(r).toMatchObject({ output: { items: ['Screen A'] }, mode: 'live', provider: 'claude', model: 'opus', inputTokens: 12, outputTokens: 7, cachedTokens: 3 });
    const run = runs[0];
    const line = [run.command, ...run.args].join(' ');
    expect(line).toMatch(/^claude /);
    for (const part of ['--print', '--output-format json', '--model opus', '--system-prompt-file', '--strict-mcp-config', '--setting-sources ""', '--disable-slash-commands']) expect(line).toContain(part);
    if (process.platform === 'win32') expect(line).toMatch(/--tools ""$/);
    else expect(run.args.slice(-2)).toEqual(['--tools', '']);
    expect(run.options.shell).toBe(process.platform === 'win32');
    expect(run.stdin).toBe('S1. Members can view referrals.');
    expect(run.sysPrompt).toContain('Design the solution.');
    expect(run.sysPrompt).toContain('"items"');
    expect(run.sysPrompt).toContain('Reply with one JSON object that matches this schema and nothing else.');
    expect(existsSync(run.sysFile!)).toBe(false); // temp file removed
  });

  it('retries once through the CLI with the issues appended', async () => {
    let n = 0;
    const { spawn, runs } = fakeSpawn(() => ({ stdout: cliEnvelope(n++ === 0 ? 'I think {"items": 5}' : '{"items":[]}') }));
    const r = await makeClaudeProvider(cliCtx(), { spawn, env: {} }).complete(req);
    expect(r.output.items).toEqual([]);
    expect(runs[1].stdin).toContain('did not match the required JSON schema');
  });

  it('reports CLI errors, a missing CLI and an is_error envelope clearly', async () => {
    const missing = fakeSpawn(() => ({ stderr: "'claude' is not recognized as an internal or external command", code: 1 }));
    await expect(makeClaudeProvider(cliCtx(), { spawn: missing.spawn, env: {} }).complete(req)).rejects.toThrow(/not installed or not on PATH/);
    const loggedOut = fakeSpawn(() => ({ stdout: cliEnvelope('Invalid API key - please run /login', { is_error: true }), code: 1 }));
    await expect(makeClaudeProvider(cliCtx(), { spawn: loggedOut.spawn, env: {} }).complete(req)).rejects.toThrow(/reported an error: Invalid API key/);
  });

  it('kills the process tree on timeout and on abort', async () => {
    const ctx = cliCtx();
    ctx.settings.set('provider.claude.timeoutMs', 50);
    const slow = fakeSpawn(() => ({ hang: true }));
    await expect(makeClaudeProvider(ctx, { spawn: slow.spawn, env: {} }).complete(req)).rejects.toThrow(/did not finish within/);
    if (process.platform === 'win32') expect(slow.runs.some((r) => r.command === 'taskkill' && r.args.includes('/T') && r.args.includes('/F'))).toBe(true);

    const ac = new AbortController();
    const hang = fakeSpawn(() => ({ hang: true }));
    const pending = makeClaudeProvider(cliCtx(), { spawn: hang.spawn, env: {} }).complete({ ...req, signal: ac.signal });
    setTimeout(() => ac.abort(), 20);
    await expect(pending).rejects.toThrow(/cancelled/);
  });

  it('rejects a CLI model name that is unsafe on a command line', async () => {
    const ctx = cliCtx();
    ctx.settings.set('provider.claude.cliModel', 'opus & calc');
    const { spawn, runs } = fakeSpawn(() => ({ stdout: cliEnvelope('{}') }));
    await expect(makeClaudeProvider(ctx, { spawn, env: {} }).complete(req)).rejects.toThrow(/not allowed/);
    expect(runs).toHaveLength(0);
  });

  it('status runs claude --version and auto picks cli without a key', async () => {
    const { spawn, runs } = fakeSpawn((r) => (r.args.includes('--version') || r.command.includes('--version') ? { stdout: '2.1.345 (Claude Code)\n' } : {}));
    const st = await makeClaudeProvider(fakeCtx(), { spawn, env: {} }).status();
    expect(st).toMatchObject({ configured: true, reachable: true, model: 'opus' });
    expect(st.detail).toContain('2.1.345');
    expect([runs[0].command, ...runs[0].args].join(' ')).toContain('--version');
    const broken = fakeSpawn(() => ({ stderr: 'command not found: claude', code: 127 }));
    expect(await makeClaudeProvider(fakeCtx(), { spawn: broken.spawn, env: {} }).status()).toMatchObject({ configured: false, reachable: false });
  });
});

describe('CLI envelope through the cli-llm skill', () => {
  it('reads an array of events and reports an unusable reply as a schema problem', async () => {
    const arr = JSON.stringify([{ type: 'system' }, { type: 'result', result: '{"items":["x"]}', is_error: false, usage: { input_tokens: 1, output_tokens: 2 } }]);
    const r = await makeClaudeProvider(cliCtx(), { spawn: fakeSpawn(() => ({ stdout: arr })).spawn, env: {} }).complete(req);
    expect(r).toMatchObject({ output: { items: ['x'] }, inputTokens: 1, outputTokens: 2, cachedTokens: 0 });
    await expect(makeClaudeProvider(cliCtx(), { spawn: fakeSpawn(() => ({ stdout: 'garbage' })).spawn, env: {} }).complete(req)).rejects.toThrow(ProviderUnavailable);
  });
});
