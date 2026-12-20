import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JiraError } from './client.ts';
import { type FakeJira, startFakeJira } from './fake-server.ts';
import { dryRun, type JiraDeps, push } from './push.ts';
import { makeCtx } from './test-support.ts';
import { XrayCloud, ZephyrCloud } from './testmgmt.ts';

interface Seen { url: string; method: string; headers: Record<string, string>; body: unknown }
function stub(respond: (s: Seen) => { status: number; body?: unknown }): { fetchImpl: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const s: Seen = { url: String(input), method: init?.method ?? 'GET', headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    seen.push(s);
    const r = respond(s);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, seen };
}

describe('Xray Cloud adapter', () => {
  it('authenticates with client id and secret, then adds each step through GraphQL with a bearer token', async () => {
    const { fetchImpl, seen } = stub((s) => (s.url.endsWith('/authenticate') ? { status: 200, body: 'xray-jwt-1' } : { status: 200, body: { data: { addTestStep: { id: 'st1' } } } }));
    const x = new XrayCloud({ baseUrl: 'https://xray.example.test/', clientId: 'cid', clientSecret: 'csecret', fetchImpl });
    await x.addSteps('10123', [{ action: 'Drop the file', expected: 'Picked up' }, { action: 'Run', data: 'three rows', expected: 'Loaded' }]);
    expect(seen[0]).toMatchObject({ url: 'https://xray.example.test/api/v2/authenticate', method: 'POST', body: { client_id: 'cid', client_secret: 'csecret' } });
    expect(seen).toHaveLength(3);
    expect(seen[1].url).toBe('https://xray.example.test/api/v2/graphql');
    expect(seen[1].headers.Authorization).toBe('Bearer xray-jwt-1');
    const b = seen[2].body as { query: string; variables: { issueId: string; step: unknown } };
    expect(b.query).toContain('addTestStep');
    expect(b.variables).toEqual({ issueId: '10123', step: { action: 'Run', data: 'three rows', result: 'Loaded' } });
    expect(JSON.stringify(x)).not.toContain('csecret');
  });

  it('reports GraphQL errors and bad credentials without echoing the secret', async () => {
    const bad = stub(() => ({ status: 401, body: { error: 'bad csecret' } }));
    const e = await new XrayCloud({ baseUrl: 'https://xray.example.test', clientId: 'cid', clientSecret: 'csecret', fetchImpl: bad.fetchImpl }).addSteps('1', [{ action: 'a', expected: 'b' }]).catch((x) => x);
    expect(e).toBeInstanceOf(JiraError);
    expect(e.code).toBe('jira-auth');
    expect(e.message).not.toContain('csecret');
    const gql = stub((s) => (s.url.endsWith('/authenticate') ? { status: 200, body: 'tok' } : { status: 200, body: { errors: [{ message: 'Test not found' }] } }));
    await expect(new XrayCloud({ baseUrl: 'https://xray.example.test', clientId: 'c', clientSecret: 's', fetchImpl: gql.fetchImpl }).addSteps('1', [{ action: 'a', expected: 'b' }])).rejects.toThrow(/Test not found/);
  });
});

describe('Zephyr Scale Cloud adapter', () => {
  it('creates a test case, overwrites its steps (100 per call) and links the story by Jira issue id', async () => {
    const { fetchImpl, seen } = stub((s) => (s.url.endsWith('/testcases') ? { status: 201, body: { id: 7, key: 'FRG-T7', self: 'x' } } : { status: 201, body: {} }));
    const z = new ZephyrCloud({ baseUrl: 'https://api.zephyr.example.test/v2', token: 'ztok', fetchImpl });
    const tc = await z.createTestCase({ projectKey: 'FRG', name: 'Valid file is received', objective: 'Objective' });
    expect(tc).toEqual({ id: 7, key: 'FRG-T7', self: 'x' });
    const steps = Array.from({ length: 130 }, (_, i) => ({ action: `Step ${i + 1}`, expected: 'ok' }));
    await z.setSteps('FRG-T7', steps);
    await z.linkIssue('FRG-T7', 10123);
    expect(seen[0]).toMatchObject({ url: 'https://api.zephyr.example.test/v2/testcases', method: 'POST', body: { projectKey: 'FRG', name: 'Valid file is received' } });
    expect(seen[0].headers.Authorization).toBe('Bearer ztok');
    expect(seen[1].url).toBe('https://api.zephyr.example.test/v2/testcases/FRG-T7/teststeps');
    const s1 = seen[1].body as { mode: string; items: { inline: { description: string; testData: string; expectedResult: string } }[] };
    expect(s1.mode).toBe('OVERWRITE');
    expect(s1.items).toHaveLength(100);
    expect(s1.items[0]).toEqual({ inline: { description: 'Step 1', testData: '', expectedResult: 'ok' } });
    expect((seen[2].body as { mode: string; items: unknown[] })).toMatchObject({ mode: 'APPEND' });
    expect((seen[2].body as { items: unknown[] }).items).toHaveLength(30);
    expect(seen[3]).toMatchObject({ url: 'https://api.zephyr.example.test/v2/testcases/FRG-T7/links/issues', body: { issueId: 10123 } });
  });
});

describe('bulk fallback', () => {
  let fake: FakeJira;
  beforeAll(async () => { fake = await startFakeJira(0, { projects: ['FRG'] }); });
  afterAll(async () => { await fake.close(); });

  it('retries one by one when Jira refuses a whole bulk call', async () => {
    const ctx = makeCtx();
    ctx.repo.setSetting('jira.site', fake.url);
    ctx.repo.setSetting('jira.email', 'tester@example.test');
    ctx.repo.setSecret('jira_token', 'fake-token');
    let refused = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/rest/api/3/issue/bulk') && refused++ === 0) return new Response(JSON.stringify({ errorMessages: ['Bulk is disabled for this test.'] }), { status: 400 });
      return fetch(input, init);
    }) as typeof fetch;
    const deps: JiraDeps = { fetchImpl, sleep: async () => {} };
    const dr = await dryRun(ctx, 'p1', 'u1', deps);
    const res = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', deps);
    expect(res.failed).toEqual([]);
    expect(res.created).toBe(21);
    expect(fake.state.log.filter((l) => l.path === '/rest/api/3/issue' && l.method === 'POST')).toHaveLength(2 + 5); // the 2 epics one by one, then the 5 tests
  });
});
