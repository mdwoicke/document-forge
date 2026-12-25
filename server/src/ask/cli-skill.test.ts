import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import { makeCliSkillProvider, SAFE_ARGS, type CliSkill } from './cli-skill.ts';

const ctxWith = (settings: Record<string, unknown> = {}) => ({ repo: { getSetting: (k: string, d: unknown) => (k in settings ? settings[k] : d) } }) as unknown as Ctx;
const req = (signal?: AbortSignal) => ({ stage: 'quality' as const, task: 'ask-plan', promptVersion: 'p1', system: 'Be brief.', user: 'Q', schema: z.object({ n: z.number() }), replay: { docHash: 'h', chunkKey: 'c' }, signal });

describe('the chat model through the cli-llm skill', () => {
  it('calls the skill with tools switched off and reads the JSON reply', async () => {
    const calls: Parameters<CliSkill['execute']>[0][] = [];
    const skill: CliSkill = { checkStatus: async () => ({ installed: true, authenticated: true, version: '2.1' }), execute: async (r) => { calls.push(r); return { success: true, result: 'Here: {"n": 3}', model: 'claude-opus-x' }; } };
    const p = makeCliSkillProvider(ctxWith(), skill);
    const out = await p.complete(req());
    expect(out.output).toEqual({ n: 3 });
    expect(out.model).toBe('claude-opus-x');
    expect(calls[0].extraArgs).toEqual(SAFE_ARGS);
    expect(calls[0].extraArgs!.slice(-2)).toEqual(['--tools', '']);
    expect(calls[0].model).toBe('opus');
    expect(calls[0].systemPrompt).toContain('Output JSON Schema');
    expect((await p.status()).configured).toBe(true);
  });
  it('uses the chat model setting when one is stored, asks once more after a bad reply, and refuses odd model names', async () => {
    let n = 0;
    const skill: CliSkill = { checkStatus: async () => ({ installed: false, authenticated: false, error: 'not found' }), execute: async () => ({ success: true, result: n++ ? '{"n":1}' : 'no json here' }) };
    const p = makeCliSkillProvider(ctxWith({ 'ask.cliModel': 'sonnet' }), skill);
    expect((await p.complete(req())).model).toBe('sonnet');
    expect(n).toBe(2);
    expect((await p.status()).configured).toBe(false);
    await expect(makeCliSkillProvider(ctxWith({ 'ask.cliModel': 'x & del' }), skill).complete(req())).rejects.toThrow(/not allowed/);
  });
  it('turns a failed or stopped call into a plain error', async () => {
    const fail: CliSkill = { checkStatus: async () => ({ installed: true, authenticated: true }), execute: async () => ({ success: false, error: 'Not logged in' }) };
    await expect(makeCliSkillProvider(ctxWith(), fail).complete(req())).rejects.toThrow(/could not answer: Not logged in/);
    const stopped: CliSkill = { ...fail, execute: async () => ({ success: false, aborted: true }) };
    await expect(makeCliSkillProvider(ctxWith(), stopped).complete(req())).rejects.toThrow(/cancelled/);
  });
});
