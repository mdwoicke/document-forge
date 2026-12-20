import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JiraClient, JiraError } from './client.ts';
import { type FakeJira, startFakeJira } from './fake-server.ts';
import { dryRun, ForgeJiraError, type JiraDeps, push, rollback, rollbackPreview, testConnection } from './push.ts';
import { getLinks } from './store.ts';
import { makeCtx } from './test-support.ts';
import type { TestStepIn, XrayApi, ZephyrApi } from './testmgmt.ts';

let fake: FakeJira;
beforeAll(async () => { fake = await startFakeJira(0, { projects: ['FRG'] }); });
afterAll(async () => { await fake.close(); });
beforeEach(() => { fake.state.reset({ projects: ['FRG'] }); });

const fast: JiraDeps = { sleep: async () => {}, timeoutMs: 5000 } as JiraDeps;

function setup(token = 'fake-token') {
  const ctx = makeCtx();
  ctx.repo.setSetting('jira.site', fake.url);
  ctx.repo.setSetting('jira.email', 'tester@example.test');
  ctx.repo.setSecret('jira_token', token);
  return ctx;
}
type Ctx = ReturnType<typeof setup>;
const issues = () => fake.state.snapshot().issues;
const keyOf = (nodeId: string) => issues().find((i) => (i.properties.forge as { nodeId?: string } | undefined)?.nodeId === nodeId)?.key;

async function rollbackNow(ctx: Ctx, deps: JiraDeps = fast, force = false) {
  const pv = await rollbackPreview(ctx, 'p1', 'u1', deps);
  return rollback(ctx, 'p1', { rollbackId: pv.id, confirmToken: pv.confirmToken, force }, 'u1', deps);
}

async function pushAll(ctx: Ctx, deps: JiraDeps = fast) {
  const dr = await dryRun(ctx, 'p1', 'u1', deps);
  const res = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', deps);
  return { dr, res };
}

describe('Jira push against the fake Jira Cloud', () => {
  it('tests the connection and reports missing mapped types without writing anything', async () => {
    const ctx = setup();
    const rep = await testConnection(ctx, 'p1', fast);
    expect(rep.user).toContain('tester@example.test');
    expect(rep.message).toMatch(/^Connected to FRG/);
    expect(rep.project?.key).toBe('FRG');
    expect(rep.ok).toBe(true);
    expect(rep.storyPointsField).toBe('customfield_10016');
    ctx.repo.updateProject('p1', { settings: { ...ctx.repo.getProject('p1')!.settings, jira: { projectKey: 'FRG', issueTypes: { l0: '', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task', test: 'Test' }, fields: { acceptanceCriteria: 'customfield_99999' }, testTarget: 'issue-type', labels: [] } } });
    const rep2 = await testConnection(ctx, 'p1', fast);
    expect(rep2.ok).toBe(false);
    expect(rep2.missingTypes).toEqual(['Feature']);
    expect(rep2.missingFields[0]).toContain('customfield_99999');
    expect(fake.state.writes()).toBe(0);
  });

  it('dry runs all creates on an empty site, pushes the right hierarchy, then shows all skip', async () => {
    const ctx = setup();
    const dr = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr.totals).toEqual({ create: 21, update: 0, skip: 0 });
    expect(fake.state.writes()).toBe(0);
    const res = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', fast);
    expect(res.failed).toEqual([]);
    expect(res.created).toBe(21);
    const all = issues();
    expect(all).toHaveLength(21);
    const parent = (n: string) => all.find((i) => i.key === keyOf(n))!.parent;
    expect(parent('EPI-02')).toBeNull();
    expect(keyOf('FEA-01')).toBeUndefined();
    for (const s of ['STO-001', 'STO-002', 'STO-003', 'STO-004', 'STO-005']) expect(parent(s)).toBe(keyOf('EPI-02'));
    for (const s of ['STO-006', 'STO-007', 'STO-008']) expect(parent(s)).toBe(keyOf('EPI-03'));
    expect(parent('SUB-001')).toBe(keyOf('STO-001'));
    expect(parent('SUB-002')).toBe(keyOf('STO-002'));
    expect(parent('SUB-003')).toBe(keyOf('STO-002'));
    expect(parent('SUB-006')).toBe(keyOf('STO-007'));
    const sto1 = all.find((i) => i.key === keyOf('STO-001'))!;
    expect(sto1.labels).toEqual(expect.arrayContaining(['forge-FRG', 'feature-FEA-01']));
    expect(sto1.fields.customfield_10016).toBe(3);
    expect((sto1.fields.description as { type: string }).type).toBe('doc');
    expect(sto1.properties.forge).toMatchObject({ forgeProjectId: 'p1', nodeId: 'STO-001' });
    // Tests are linked, not parented.
    expect(parent('TC-0001')).toBeNull();
    expect(fake.state.links).toContainEqual(expect.objectContaining({ type: 'Tests', inward: keyOf('STO-001'), outward: keyOf('TC-0001') }));
    const tcDesc = JSON.stringify(all.find((i) => i.key === keyOf('TC-0001'))!.fields.description);
    expect(tcDesc).toContain('"type":"table"');
    // bulk was used
    expect(fake.state.log.filter((l) => l.path === '/rest/api/3/issue/bulk').length).toBeGreaterThan(0);
    expect(getLinks(ctx.db, 'p1').size).toBe(21);

    const writesBefore = fake.state.writes();
    const dr2 = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr2.totals).toEqual({ create: 0, update: 0, skip: 21 });
    expect(fake.state.writes()).toBe(writesBefore);
  });

  it('shows one update with a field diff after a story edit, re-pushes without duplicates, and rolls back', async () => {
    const ctx = setup();
    await pushAll(ctx);
    const sto = ctx.repo.node('p1', 'STO-002')!;
    ctx.repo.updateNode('p1', 'STO-002', { title: 'Validate every record against the enrollment layout', data: { ...(sto.data as object), estimate: { points: 8, reasoning: 'Bigger than first thought.' } } }, 'u1', { human: true });
    const dr = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr.totals).toEqual({ create: 0, update: 1, skip: 20 });
    const up = dr.items.find((i) => i.action === 'update')!;
    expect(up.nodeId).toBe('STO-002');
    const fields = up.changes!.map((c) => c.field).sort();
    expect(fields).toEqual(['description', 'story points', 'summary']);
    expect(up.changes!.find((c) => c.field === 'summary')).toEqual({ field: 'summary', from: 'Validate records against the layout', to: 'Validate every record against the enrollment layout' });
    expect(up.changes!.find((c) => c.field === 'story points')).toEqual({ field: 'story points', from: '5', to: '8' });

    // Add a brand-new story so the re-push both updates and creates.
    ctx.repo.createNode('p1', { id: 'STO-009', kind: 'backlog', title: 'Archive processed files', data: { level: 3, description: 'As an analyst, I want processed files archived, so that the folder stays clean.', acceptance: [{ given: 'a processed file', when: 'the day ends', then: 'it is archived' }], estimate: { points: 1, reasoning: 'Small.' } }, stage: 'backlog' }, 'u1');
    ctx.repo.addEdge('p1', 'FEA-02', 'STO-009', 'parent');
    const dr2 = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr2.totals).toEqual({ create: 1, update: 1, skip: 20 });
    const res = await push(ctx, 'p1', { dryRunId: dr2.id, confirmToken: dr2.confirmToken }, 'u1', fast);
    expect(res).toMatchObject({ created: 1, updated: 1, failed: [] });
    expect(issues()).toHaveLength(22);
    const k2 = keyOf('STO-002')!;
    const after = issues().find((i) => i.key === k2)!;
    expect(after.summary).toBe('Validate every record against the enrollment layout');
    expect(after.fields.customfield_10016).toBe(8);
    expect(issues().find((i) => i.key === keyOf('STO-009'))!.parent).toBe(keyOf('EPI-02'));
    const dr3 = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr3.totals).toEqual({ create: 0, update: 0, skip: 22 });

    // Roll back the most recent push: STO-009 deleted, STO-002 restored.
    const rb = await rollbackNow(ctx);
    expect(rb.rolledBack).toBe(true);
    expect(rb.rollback.deleted).toEqual([expect.stringMatching(/^FRG-/)]);
    expect(rb.rollback.restored).toEqual([k2]);
    expect(issues()).toHaveLength(21);
    const restored = issues().find((i) => i.key === k2)!;
    expect(restored.summary).toBe('Validate records against the layout');
    expect(restored.fields.customfield_10016).toBe(5);
    expect(restored.parent).toBe(keyOf('EPI-02'));
    expect(getLinks(ctx.db, 'p1').has('STO-009')).toBe(false);
    await expect(rollbackPreview(ctx, 'p1', 'u1', fast)).rejects.toThrow(/already been rolled back/);
    // The graph still has the edit, so a new dry run plans it again.
    const dr4 = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr4.totals).toEqual({ create: 1, update: 1, skip: 20 });
  });

  it('rolls back a first push completely, children first', async () => {
    const ctx = setup();
    await pushAll(ctx);
    const rb = await rollbackNow(ctx);
    expect(rb.rollback.deleted).toHaveLength(21);
    expect(rb.rollback.failed).toEqual([]);
    expect(issues()).toHaveLength(0);
    expect(getLinks(ctx.db, 'p1').size).toBe(0);
  });

  it('links each test to its story (test tests story), adds no duplicate link on a re-push, and removes the links on rollback', async () => {
    const ctx = setup();
    await pushAll(ctx);
    expect(fake.state.links).toHaveLength(5);
    // Story is the inward issue and the test the outward one: "TC tests STO" in Jira's terms.
    expect(fake.state.links).toContainEqual(expect.objectContaining({ type: 'Tests', inward: keyOf('STO-005'), outward: keyOf('TC-0003') }));
    const c = new JiraClient({ baseUrl: fake.url, email: 'a@example.test', token: 'fake-token' });
    expect(await c.issueLinks(keyOf('TC-0003')!)).toEqual([expect.objectContaining({ type: 'Tests', otherKey: keyOf('STO-005') })]);
    const again = await pushAll(ctx);
    expect(again.res.created).toBe(0);
    expect(fake.state.links).toHaveLength(5);
    // The re-push wrote nothing, so it does not hide the push before it from the rollback.
    // Someone edits a test and its story in Jira: both are kept, so their link is kept too unless forced.
    const k = keyOf('TC-0003')!;
    fake.state.issues.get(k)!.fields.summary = 'Records load into the store (edited)';
    fake.state.issues.get(keyOf('STO-005')!)!.fields.summary = 'Load records into the store (edited)';
    const pv = await rollbackPreview(ctx, 'p1', 'u1', fast);
    expect(pv.totals.unlink).toBe(4);
    expect(pv.links.find((l) => l.testKey === k)).toMatchObject({ action: 'kept', storyKey: keyOf('STO-005') });
    const rb = await rollback(ctx, 'p1', { rollbackId: pv.id, confirmToken: pv.confirmToken }, 'u1', fast);
    expect(rb.rollback.unlinked).toHaveLength(4);
    expect(fake.state.links.map((l) => l.outward)).toEqual([k]);
    const rb2 = await rollbackNow(ctx, fast, true);
    expect(rb2.rollback.unlinked).toEqual([`${k} to ${rb2.rollback.unlinked![0].split(' to ')[1]}`]);
    expect(fake.state.links).toHaveLength(0);
    expect(issues()).toHaveLength(0);
  });

  it('names the parent story in the summary of sub-tasks that share a title, and a re-push after that change creates nothing', async () => {
    const ctx = setup();
    for (const id of ['SUB-001', 'SUB-003']) ctx.repo.updateNode('p1', id, { title: 'Unit test' }, 'u1');
    const { res } = await pushAll(ctx);
    expect(res.failed).toEqual([]);
    const sum = (n: string) => issues().find((i) => i.key === keyOf(n))!.summary;
    expect(sum('SUB-001')).toBe('Unit test (STO-001 Receive the daily file from the gateway)');
    expect(sum('SUB-003')).toBe('Unit test (STO-002 Validate records against the layout)');
    expect(sum('SUB-002')).toBe('Sub-task 2 for STO-002'); // a unique title is left alone
    // An issue pushed before this change: bare summary in Jira and an older stored hash.
    fake.state.issues.get(keyOf('SUB-001')!)!.fields.summary = 'Unit test';
    ctx.db.prepare("update jira_links set pushed_hash = 'old' where node_id = 'SUB-001'").run();
    const dr = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr.totals).toEqual({ create: 0, update: 1, skip: 20 });
    expect(dr.items.find((i) => i.nodeId === 'SUB-001')!.changes).toEqual([{ field: 'summary', from: 'Unit test', to: 'Unit test (STO-001 Receive the daily file from the gateway)' }]);
    const again = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', fast);
    expect(again.created).toBe(0);
    // Even with the local links lost, issues are matched by the forge property, never by summary.
    ctx.db.exec('delete from jira_links');
    const dr2 = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr2.totals.create).toBe(0);
    expect(issues()).toHaveLength(21);
  });

  it('recovers lost jira_links by label search and creates no duplicates', async () => {
    const ctx = setup();
    await pushAll(ctx);
    ctx.db.exec('delete from jira_links');
    const dr = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr.totals.create).toBe(0);
    expect(dr.totals.skip).toBe(21);
    expect(dr.warnings.join(' ')).toMatch(/recovered from Jira/);
    const res = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', fast);
    expect(res.created).toBe(0);
    expect(issues()).toHaveLength(21);
    expect(getLinks(ctx.db, 'p1').size).toBe(21);
    expect((await dryRun(ctx, 'p1', 'u1', fast)).totals.skip).toBe(21);
  });

  it('refuses a wrong confirm token, a reused dry run, and a graph changed after the dry run', async () => {
    const ctx = setup();
    const dr = await dryRun(ctx, 'p1', 'u1', fast);
    await expect(push(ctx, 'p1', { dryRunId: dr.id, confirmToken: 'not-the-token' }, 'u1', fast)).rejects.toMatchObject({ code: 'forbidden' });
    ctx.repo.updateNode('p1', 'STO-003', { title: 'Quarantine failed files for review' }, 'u1');
    const err = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', fast).catch((e) => e);
    expect(err).toBeInstanceOf(ForgeJiraError);
    expect(err.code).toBe('conflict');
    expect(err.message).toMatch(/Run a new dry run/);
    expect(fake.state.writes()).toBe(0);
    const dr2 = await dryRun(ctx, 'p1', 'u1', fast);
    await push(ctx, 'p1', { dryRunId: dr2.id, confirmToken: dr2.confirmToken }, 'u1', fast);
    await expect(push(ctx, 'p1', { dryRunId: dr2.id, confirmToken: dr2.confirmToken }, 'u1', fast)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('refuses an expired dry run', async () => {
    const ctx = setup();
    const t0 = Date.parse('2026-12-13T10:00:00Z');
    const dr = await dryRun(ctx, 'p1', 'u1', { ...fast, now: () => new Date(t0) });
    await expect(push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', { ...fast, now: () => new Date(t0 + 31 * 60_000) })).rejects.toThrow(/expired/);
  });

  it('collects partial failures and skips children of a failed parent', async () => {
    const ctx = setup();
    // An over-long title makes Jira refuse STO-004; its sub-task SUB-004 must be skipped with a reason.
    ctx.repo.updateNode('p1', 'STO-004', { title: 'x'.repeat(300) }, 'u1');
    const { res } = await pushAll(ctx);
    const failed = Object.fromEntries(res.failed.map((f) => [f.nodeId, f.error]));
    expect(Object.keys(failed).sort()).toEqual(['STO-004', 'SUB-004']);
    expect(failed['STO-004']).toMatch(/summary/i);
    expect(failed['SUB-004']).toMatch(/parent STO-004 was not created/);
    expect(res.created).toBe(19);
  });

  it('maps an outage to jira-unreachable and retries 429 honouring Retry-After', async () => {
    const ctx = setup();
    fake.state.failMode = 'outage';
    const e = await testConnection(ctx, 'p1', fast).catch((x) => x);
    expect(e).toBeInstanceOf(JiraError);
    expect(e.code).toBe('jira-unreachable');
    expect(e.message).toMatch(/not available/);
    const dead = setup();
    dead.repo.setSetting('jira.site', 'http://127.0.0.1:1');
    const e2 = await testConnection(dead, 'p1', fast).catch((x) => x);
    expect(e2.code).toBe('jira-unreachable');

    fake.state.failMode = 'ratelimit'; fake.state.failCount = 2;
    const sleeps: number[] = [];
    const rep = await testConnection(ctx, 'p1', { sleep: async (ms) => { sleeps.push(ms); } } as JiraDeps);
    expect(rep.ok).toBe(true);
    expect(sleeps).toEqual([0, 0]);
    fake.state.failMode = 'ratelimit'; fake.state.failCount = 0;
    const e3 = await testConnection(ctx, 'p1', fast).catch((x) => x);
    expect(e3.code).toBe('jira-unreachable');
    expect(e3.message).toMatch(/rate limiting/);
  });

  it('never puts the token in an error', async () => {
    const secret = 'zz-very-secret-token-4711';
    const ctx = setup(secret);
    const b64 = Buffer.from(`tester@example.test:${secret}`).toString('base64');
    const errs: unknown[] = [];
    errs.push(await testConnection(ctx, 'p1', fast).catch((x) => x));
    fake.state.failMode = 'outage';
    errs.push(await dryRun(ctx, 'p1', 'u1', fast).catch((x) => x));
    ctx.repo.setSetting('jira.site', 'http://127.0.0.1:1');
    errs.push(await testConnection(ctx, 'p1', fast).catch((x) => x));
    const c = new JiraClient({ baseUrl: 'http://127.0.0.1:1', email: 'a@example.test', token: secret });
    errs.push(await c.myself().catch((x) => x));
    expect(errs[0]).toMatchObject({ code: 'jira-auth' });
    for (const e of errs) {
      expect(e).toBeInstanceOf(JiraError);
      const all = `${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)} ${JSON.stringify((e as JiraError).detail ?? '')}`;
      expect(all).not.toContain(secret);
      expect(all).not.toContain(b64);
    }
    expect(JSON.stringify(c)).not.toContain(secret);
  });
});

describe('recovery, paging, chunking and interrupted rollback', () => {
  it('recreates an issue that was deleted by hand in Jira, with its children under the new key', async () => {
    const ctx = setup();
    await pushAll(ctx);
    const old = keyOf('STO-002')!;
    // Remove the story and its two sub-tasks directly in the fake, as a person would in Jira.
    for (const i of issues()) if (i.key === old || i.parent === old) fake.state.issues.delete(i.key);
    const dr = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr.items.filter((i) => i.action === 'create').map((i) => i.nodeId).sort()).toEqual(['STO-002', 'SUB-002', 'SUB-003']);
    expect(dr.warnings.join(' ')).toMatch(/no longer exists/);
    const res = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', fast);
    expect(res.failed).toEqual([]);
    expect(res.created).toBe(3);
    const fresh = keyOf('STO-002')!;
    expect(fresh).not.toBe(old);
    expect(issues().find((i) => i.key === keyOf('SUB-002'))!.parent).toBe(fresh);
    expect(getLinks(ctx.db, 'p1').get('STO-002')!.jiraKey).toBe(fresh);
  });

  it('pages through search results and splits creates into bulk calls of at most 50', async () => {
    const ctx = setup();
    for (let i = 10; i < 70; i++) {
      const id = `STO-0${i}`;
      ctx.repo.createNode('p1', { id, kind: 'backlog', title: `Extra story ${i}`, data: { level: 3, description: `Story ${i}.`, acceptance: [] }, stage: 'backlog' }, 'u1');
      ctx.repo.addEdge('p1', 'FEA-02', id, 'parent');
    }
    const { res } = await pushAll(ctx);
    expect(res.failed).toEqual([]);
    expect(res.created).toBe(81);
    const bulkCalls = fake.state.log.filter((l) => l.path === '/rest/api/3/issue/bulk');
    expect(bulkCalls.length).toBeGreaterThanOrEqual(4); // epics, 68 stories in two calls, sub-tasks
    const c = new JiraClient({ baseUrl: fake.url, email: 'a@example.test', token: 'fake-token' });
    const before = fake.state.log.length;
    const found = await c.searchAll('project = "FRG" AND labels = "forge-FRG"', ['summary'], ['forge'], 10);
    expect(found).toHaveLength(81);
    expect(new Set(found.map((i) => i.key)).size).toBe(81);
    expect(fake.state.log.length - before).toBe(9);
  });

  it('keeps the undo record when a rollback is interrupted, so a second attempt finishes it', async () => {
    const ctx = setup();
    await pushAll(ctx);
    let deletes = 0;
    const flaky: typeof fetch = async (input, init) => {
      // Count issue deletes only (the test-to-story links are removed first, through /issueLink/).
      if (init?.method === 'DELETE' && String(input).includes('/issue/') && ++deletes > 3) throw new Error('connection reset');
      return fetch(input, init);
    };
    const rb = await rollbackNow(ctx, { ...fast, fetchImpl: flaky });
    expect(rb.rolledBack).toBe(false);
    expect(rb.rollback.deleted).toHaveLength(3);
    expect(issues()).toHaveLength(18);
    const rb2 = await rollbackNow(ctx);
    expect(rb2.rolledBack).toBe(true);
    expect(rb2.rollback.deleted).toHaveLength(18);
    expect(issues()).toHaveLength(0);
  });

  it('does not send a custom field that is not on the type screen', async () => {
    const ctx = setup();
    ctx.repo.updateProject('p1', { settings: { ...ctx.repo.getProject('p1')!.settings, jira: { projectKey: 'FRG', issueTypes: { l0: '', l1: 'Epic', l2: '', l3: 'Story', l4: 'Sub-task', test: 'Test' }, fields: { storyPoints: 'customfield_10016', acceptanceCriteria: 'customfield_10050' }, testTarget: 'issue-type', labels: [] } } });
    const { res } = await pushAll(ctx);
    expect(res.failed).toEqual([]);
    const sto = issues().find((i) => i.key === keyOf('STO-001'))!;
    expect((sto.fields.customfield_10050 as { type: string }).type).toBe('doc');
    const tc = issues().find((i) => i.key === keyOf('TC-0001'))!;
    expect(tc.fields.customfield_10050).toBeUndefined();
  });
});

describe('tests as Xray and Zephyr items (fakes)', () => {
  it('creates Xray Test issues and sends their steps through the Xray interface', async () => {
    const ctx = setup();
    const calls: { issueId: string; steps: TestStepIn[] }[] = [];
    const xray: XrayApi = { addSteps: async (issueId, steps) => { calls.push({ issueId, steps }); } };
    ctx.repo.updateProject('p1', { settings: { ...ctx.repo.getProject('p1')!.settings, jira: { projectKey: 'FRG', issueTypes: { l0: '', l1: 'Epic', l2: '', l3: 'Story', l4: 'Sub-task', test: 'Test' }, fields: {}, testTarget: 'xray', labels: [] } } });
    const { res } = await pushAll(ctx, { ...fast, xray });
    expect(res.failed).toEqual([]);
    expect(calls).toHaveLength(5);
    expect(calls[0].steps[0]).toMatchObject({ action: 'Drop a valid file in the gateway folder', expected: 'The file is picked up' });
    const tc = issues().find((i) => i.key === keyOf('TC-0001'))!;
    expect(calls.map((c) => c.issueId)).toContain(tc.id);
  });

  it('creates Zephyr Scale test cases with steps and story links; rollback reports them as not removable', async () => {
    const ctx = setup();
    const made: string[] = [];
    const log: string[] = [];
    const zephyr: ZephyrApi = {
      createTestCase: async (i) => { const key = `FRG-T${made.length + 1}`; made.push(key); log.push(`create ${i.name}`); return { id: made.length, key }; },
      setSteps: async (k, s) => { log.push(`steps ${k} ${s.length}`); },
      linkIssue: async (k, id) => { log.push(`link ${k} ${id}`); },
    };
    ctx.repo.updateProject('p1', { settings: { ...ctx.repo.getProject('p1')!.settings, jira: { projectKey: 'FRG', issueTypes: { l0: '', l1: 'Epic', l2: '', l3: 'Story', l4: 'Sub-task', test: 'Test' }, fields: {}, testTarget: 'zephyr', labels: [] } } });
    const { dr, res } = await pushAll(ctx, { ...fast, zephyr });
    expect(dr.items.filter((i) => i.issueType === 'Zephyr test case')).toHaveLength(5);
    expect(res.failed).toEqual([]);
    expect(made).toHaveLength(5);
    expect(issues()).toHaveLength(16); // tests are not Jira issues here
    const sto1 = issues().find((i) => i.key === keyOf('STO-001'))!;
    expect(log).toContain(`link FRG-T1 ${Number(sto1.id)}`);
    expect(log).toContain('steps FRG-T1 2');
    const dr2 = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr2.totals).toEqual({ create: 0, update: 0, skip: 21 });
    const rb = await rollbackNow(ctx);
    expect(rb.rollback.notRemovable.sort()).toEqual(made.sort());
    expect(issues()).toHaveLength(0);
  });
});

describe('re-push keeps edits made in Jira', () => {
  it('skips and reports an update when the issue changed in Jira after the dry run', async () => {
    const ctx = setup();
    await pushAll(ctx);
    const k2 = keyOf('STO-002')!;
    ctx.repo.updateNode('p1', 'STO-002', { title: 'Validate every record against the enrollment layout' }, 'u1', { human: true });
    const dr = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr.totals.update).toBe(1);
    // Someone edits the summary in Jira between the dry run and the push.
    fake.state.issues.get(k2)!.fields.summary = 'Validate records (edited in Jira)';
    const res = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', fast);
    expect(res.updated).toBe(0);
    expect(res.failed).toEqual([]);
    expect(res.conflicts).toEqual([expect.objectContaining({ nodeId: 'STO-002', jiraKey: k2, fields: ['summary'] })]);
    expect(res.conflicts[0].message).toMatch(/changed in Jira after the dry run/);
    expect(fake.state.issues.get(k2)!.fields.summary).toBe('Validate records (edited in Jira)');
    // The next dry run shows the person's edit as the "from" value, so a human decides.
    const dr2 = await dryRun(ctx, 'p1', 'u1', fast);
    expect(dr2.items.find((i) => i.nodeId === 'STO-002')!.changes).toContainEqual({ field: 'summary', from: 'Validate records (edited in Jira)', to: 'Validate every record against the enrollment layout' });
  });

  it('adds and removes only its own labels and sends only the fields that change', async () => {
    const ctx = setup();
    await pushAll(ctx);
    const k1 = keyOf('STO-001')!;
    const iss = () => fake.state.issues.get(k1)!;
    (iss().fields.labels as string[]).push('team-blue');
    // Change only the labels in Forge. The label a person added in Jira is neither a difference nor removed.
    const sto = ctx.repo.node<{ labels?: string[] }>('p1', 'STO-001')!;
    ctx.repo.updateNode('p1', 'STO-001', { data: { ...sto.data, labels: ['urgent'] } }, 'u1');
    const dr = await dryRun(ctx, 'p1', 'u1', fast);
    const ch = dr.items.find((i) => i.nodeId === 'STO-001')!.changes!;
    expect(ch.map((c) => c.field)).toEqual(['labels']);
    expect(ch[0].from).not.toContain('team-blue');
    const before = fake.state.log.length;
    const res = await push(ctx, 'p1', { dryRunId: dr.id, confirmToken: dr.confirmToken }, 'u1', fast);
    expect(res.updated).toBe(1);
    expect(iss().fields.labels).toEqual(expect.arrayContaining(['team-blue', 'urgent', 'forge-FRG', 'feature-FEA-01']));
    expect(fake.state.log.slice(before).filter((l) => l.method === 'PUT' && l.path === `/rest/api/3/issue/${k1}`)).toHaveLength(1);
    // Removing the label in Forge removes it in Jira; the person's label stays.
    ctx.repo.updateNode('p1', 'STO-001', { data: { ...sto.data, labels: [] } }, 'u1');
    await pushAll(ctx);
    expect(iss().fields.labels).toContain('team-blue');
    expect(iss().fields.labels).not.toContain('urgent');
  });
});

describe('two-step rollback', () => {
  it('previews without writing, skips issues edited in Jira after the push unless forced', async () => {
    const ctx = setup();
    await pushAll(ctx);
    const writes = fake.state.writes();
    const pv = await rollbackPreview(ctx, 'p1', 'u1', fast);
    expect(fake.state.writes()).toBe(writes);
    expect(pv.totals).toMatchObject({ delete: 21, restore: 0, changed: 0 });
    expect(pv.items.every((i) => i.action === 'delete' && i.changedSincePush.length === 0)).toBe(true);
    // Someone edits STO-003 in Jira after the push.
    const k3 = keyOf('STO-003')!;
    fake.state.issues.get(k3)!.fields.summary = 'Quarantine failed files (agreed in refinement)';
    const pv2 = await rollbackPreview(ctx, 'p1', 'u1', fast);
    expect(pv2.items.find((i) => i.key === k3)).toMatchObject({ changedSincePush: ['summary'] });
    // Its epic is kept too, so the story is not orphaned.
    expect(pv2.items.find((i) => i.key === keyOf('EPI-02'))).toMatchObject({ keptBecause: k3 });
    expect(pv2.totals.changed).toBe(2);
    // The first preview's token is still valid but the rollback reads Jira again, so the edit is respected.
    await expect(rollback(ctx, 'p1', { rollbackId: pv2.id, confirmToken: 'nope' }, 'u1', fast)).rejects.toMatchObject({ code: 'forbidden' });
    const rb = await rollback(ctx, 'p1', { rollbackId: pv.id, confirmToken: pv.confirmToken }, 'u1', fast);
    expect(rb.rolledBack).toBe(false);
    expect(rb.rollback.skippedChanged.map((x) => x.key).sort()).toEqual([k3, keyOf('EPI-02')!].sort());
    expect(rb.rollback.skippedChanged.find((x) => x.key === k3)!.reason).toMatch(/summary/);
    expect(issues().map((i) => i.key).sort()).toEqual([k3, keyOf('EPI-02')!].sort());
    // A used preview cannot be replayed.
    await expect(rollback(ctx, 'p1', { rollbackId: pv.id, confirmToken: pv.confirmToken }, 'u1', fast)).rejects.toMatchObject({ code: 'conflict' });
    // The push changed since pv2 (part of it was undone), so pv2 is refused too.
    await expect(rollback(ctx, 'p1', { rollbackId: pv2.id, confirmToken: pv2.confirmToken }, 'u1', fast)).rejects.toThrow(/Preview the rollback again/);
    // Forcing deletes the rest.
    const rb2 = await rollbackNow(ctx, fast, true);
    expect(rb2.rolledBack).toBe(true);
    expect(rb2.rollback.forced).toBe(true);
    expect(issues()).toHaveLength(0);
  });

  it('shows field-by-field restores and refuses an expired preview', async () => {
    const ctx = setup();
    await pushAll(ctx);
    const sto = ctx.repo.node('p1', 'STO-002')!;
    ctx.repo.updateNode('p1', 'STO-002', { title: 'Validate every record', data: { ...(sto.data as object) } }, 'u1', { human: true });
    await pushAll(ctx);
    const t0 = Date.parse('2026-12-13T10:00:00Z');
    const pv = await rollbackPreview(ctx, 'p1', 'u1', { ...fast, now: () => new Date(t0) });
    const it = pv.items.find((i) => i.action === 'restore')!;
    expect(it.nodeId).toBe('STO-002');
    expect(it.changes).toContainEqual({ field: 'summary', from: 'Validate every record', to: 'Validate records against the layout' });
    await expect(rollback(ctx, 'p1', { rollbackId: pv.id, confirmToken: pv.confirmToken }, 'u1', { ...fast, now: () => new Date(t0 + 11 * 60_000) })).rejects.toThrow(/expired/);
    expect(issues().find((i) => i.key === keyOf('STO-002'))!.summary).toBe('Validate every record');
  });
});
