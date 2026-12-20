import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { makeOpenAiProvider } from './openai.ts';
import { ProviderUnavailable, type CompleteRequest } from './types.ts';
import { fakeCtx } from './test-helpers.ts';

const Out = z.object({ summary: z.string(), risk: z.string().optional() });

interface Seen { method: string; url: string; headers: IncomingMessage['headers']; body: any }
let seen: Seen[] = [];
let handler: (s: Seen, res: ServerResponse) => void = () => {};
let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const s = { method: req.method!, url: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
      seen.push(s);
      handler(s, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
afterEach(() => { seen = []; delete process.env.OPENAI_API_KEY; });

const reply = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const completion = (content: string, extra: Record<string, unknown> = {}) => ({
  model: 'served-model',
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content }, ...extra }],
  usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } },
});

const req: CompleteRequest<z.infer<typeof Out>> = {
  stage: 'quality', task: 'quality', promptVersion: 'quality@1', system: 'Assess quality.', user: 'S1. Something.',
  schema: Out, replay: { docHash: 'd', chunkKey: 'c' },
};

const standardCtx = () => fakeCtx({
  settings: { 'provider.openai.baseUrl': `${base}/v1/`, 'provider.openai.model': 'test-model' },
  secrets: { openai_api_key: 'sk-test-123' },
});

describe('OpenAI-compatible adapter', () => {
  it('posts a strict json_schema request with a bearer key and validates the reply', async () => {
    handler = (_s, res) => reply(res, 200, completion('{"summary":"Clear.","risk":null}'));
    const r = await makeOpenAiProvider(standardCtx()).complete(req);
    expect(r).toMatchObject({ output: { summary: 'Clear.' }, mode: 'live', provider: 'openai-compatible', model: 'served-model', inputTokens: 100, outputTokens: 20, cachedTokens: 40 });
    expect(r.output).not.toHaveProperty('risk');
    const s = seen[0];
    expect(s.url).toBe('/v1/chat/completions');
    expect(s.headers.authorization).toBe('Bearer sk-test-123');
    expect(s.headers['api-key']).toBeUndefined();
    expect(s.body.model).toBe('test-model');
    expect(s.body.messages).toEqual([{ role: 'system', content: 'Assess quality.' }, { role: 'user', content: 'S1. Something.' }]);
    expect(s.body.response_format.type).toBe('json_schema');
    expect(s.body.response_format.json_schema).toMatchObject({ name: 'quality', strict: true });
    expect(s.body.response_format.json_schema.schema.required).toEqual(['summary', 'risk']);
    expect(s.body.response_format.json_schema.schema.additionalProperties).toBe(false);
  });

  it('uses the Azure path, api-version and api-key header', async () => {
    handler = (_s, res) => reply(res, 200, completion('{"summary":"Azure ok."}'));
    const ctx = fakeCtx({
      settings: { 'provider.openai.baseUrl': base, 'provider.openai.azure': true, 'provider.openai.deployment': 'forge-dep', 'provider.openai.apiVersion': '2024-10-21' },
      secrets: { openai_api_key: 'az-key' },
    });
    const r = await makeOpenAiProvider(ctx).complete(req);
    expect(r.output.summary).toBe('Azure ok.');
    expect(seen[0].url).toBe('/openai/deployments/forge-dep/chat/completions?api-version=2024-10-21');
    expect(seen[0].headers['api-key']).toBe('az-key');
    expect(seen[0].headers.authorization).toBeUndefined();
    expect(seen[0].body.model).toBeUndefined();
  });

  it('falls back to json_object with the schema in the system prompt when json_schema is refused', async () => {
    handler = (s, res) => s.body.response_format.type === 'json_schema'
      ? reply(res, 400, { error: { message: "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model." } })
      : reply(res, 200, completion('Here it is: {"summary":"Fallback ok."}'));
    const provider = makeOpenAiProvider(standardCtx());
    const r = await provider.complete(req);
    expect(r.output.summary).toBe('Fallback ok.');
    expect(seen.map((s) => s.body.response_format.type)).toEqual(['json_schema', 'json_object']);
    expect(seen[1].body.messages[0].content).toContain('Output JSON Schema:');
    expect(seen[1].body.messages[0].content).toContain('Reply with one JSON object');
    // remembered for this endpoint and task, so the next call goes straight to json_object
    seen = [];
    await provider.complete(req);
    expect(seen.map((s) => s.body.response_format.type)).toEqual(['json_object']);
    // another task on the same endpoint still tries json_schema first
    seen = [];
    await provider.complete({ ...req, task: 'design' });
    expect(seen.map((s) => s.body.response_format.type)).toEqual(['json_schema', 'json_object']);
  });

  it('retries once with the validation problems, then succeeds', async () => {
    let n = 0;
    handler = (_s, res) => reply(res, 200, completion(n++ === 0 ? '{"summary": 42}' : '{"summary":"Fixed."}'));
    const r = await makeOpenAiProvider(standardCtx()).complete(req);
    expect(r.output.summary).toBe('Fixed.');
    expect(seen).toHaveLength(2);
    expect(seen[1].body.messages[1].content).toContain('did not match the required JSON schema');
    expect(seen[1].body.messages[1].content).toContain('summary:');
    expect(r.inputTokens).toBe(200);
  });

  it('gives up after the repair attempt with the problems in the error', async () => {
    handler = (_s, res) => reply(res, 200, completion('not json at all'));
    const err = await makeOpenAiProvider(standardCtx()).complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderUnavailable);
    expect(err.message).toMatch(/even after one correction/);
    expect(seen).toHaveLength(2);
  });

  it.each([
    [401, /rejected the stored API key/],
    [403, /refused access/],
    [429, /rate-limiting/],
    [500, /having problems right now \(HTTP 500\)/],
    [503, /HTTP 503/],
  ])('maps HTTP %i to a clear ProviderUnavailable', async (status, pattern) => {
    handler = (_s, res) => reply(res, status, { error: { message: 'upstream said no' } });
    const err = await makeOpenAiProvider(standardCtx()).complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderUnavailable);
    expect(err.message).toMatch(pattern);
    expect(err.message).toContain('upstream said no');
  });

  it('maps a network failure and a timeout', async () => {
    const closed = fakeCtx({ settings: { 'provider.openai.baseUrl': 'http://127.0.0.1:1', 'provider.openai.model': 'm' }, secrets: { openai_api_key: 'k' } });
    await expect(makeOpenAiProvider(closed).complete(req)).rejects.toThrow(/Could not reach the OpenAI-compatible endpoint/);

    handler = () => { /* never answers */ };
    const slow = standardCtx();
    slow.settings.set('provider.openai.timeoutMs', 200);
    await expect(makeOpenAiProvider(slow).complete(req)).rejects.toThrow(/did not answer within/);
  });

  it('reads the key only from the stored secret, never the environment', async () => {
    process.env.OPENAI_API_KEY = 'env-key-must-be-ignored';
    const ctx = fakeCtx({ settings: { 'provider.openai.baseUrl': base, 'provider.openai.model': 'm' } });
    const p = makeOpenAiProvider(ctx);
    expect((await p.status()).configured).toBe(false);
    await expect(p.complete(req)).rejects.toThrow(/No API key is stored/);
    expect(seen).toHaveLength(0);
  });

  it('reports missing settings in status', async () => {
    expect((await makeOpenAiProvider(fakeCtx()).status()).detail).toMatch(/No base URL/);
    const az = fakeCtx({ settings: { 'provider.openai.baseUrl': base, 'provider.openai.azure': true }, secrets: { openai_api_key: 'k' } });
    expect((await makeOpenAiProvider(az).status()).detail).toMatch(/no deployment name/);
    expect((await makeOpenAiProvider(standardCtx()).status())).toMatchObject({ configured: true, model: 'test-model' });
  });

  it('turns a refusal into ProviderUnavailable', async () => {
    handler = (_s, res) => reply(res, 200, { choices: [{ finish_reason: 'stop', message: { content: null, refusal: 'I cannot help with that.' } }] });
    await expect(makeOpenAiProvider(standardCtx()).complete(req)).rejects.toThrow(/declined to produce this step/);
  });
});
