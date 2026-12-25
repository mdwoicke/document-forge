// The register lane's guards (design.md sections 6.4 and 7): a register project makes no model call through any route,
// and shared Jira mode refuses every route that would reach Jira. An ordinary project is not touched by either guard.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VTT, startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { jiraDeps } from './jira.ts';
import type { JiraClient } from '../jira/client.ts';
import { MODEL_BLOCK_MESSAGE, REGISTER_DOCS_MESSAGE, SHARED_JIRA_MESSAGE, registerMode, setRegisterFlag, setSharedJira } from '../reqregister/mode.ts';

let h: Harness;
let reg: { id: string; key: string };
let plain: { id: string; key: string };
let jiraTouches = 0;

// A Jira client that counts every use. Any method throws, so an ordinary project's call ends in an error, not in Jira.
const spyClient = new Proxy({}, {
  get(_t, prop) {
    if (prop === 'then') return undefined;
    jiraTouches++;
    return () => { throw new Error('spy Jira client'); };
  },
}) as unknown as JiraClient;

const MODEL_STAGES = ['understand', 'quality', 'design', 'backlog', 'tests', 'documents'];

function modelRoutes(key: string): { path: string; body: unknown; what: string }[] {
  return [
    ...MODEL_STAGES.flatMap((s) => [
      { path: `/api/projects/${key}/stages/${s}/run`, body: {}, what: `stage ${s}` },
      { path: `/api/projects/${key}/stages/${s}/run`, body: { allowHeuristic: true }, what: `stage ${s}` },
      { path: `/api/projects/${key}/stages/${s}/run`, body: { allowHeuristic: false, onlyStale: true }, what: `stage ${s}` },
    ]),
    { path: `/api/projects/${key}/questions/Q-001/draft`, body: {}, what: 'question draft' },
    { path: `/api/projects/${key}/question-drafts/run`, body: {}, what: 'question drafts run' },
    { path: `/api/projects/${key}/decisions/read`, body: {}, what: 'decisions read' },
    { path: `/api/projects/${key}/flows/FLOW-001/proposals`, body: { text: 'Add a step to check the claim.' }, what: 'flow proposal' },
  ];
}

const JIRA_ROUTES = [
  { path: 'test-connection', as: 'author', action: 'test-connection' },
  { path: 'dry-run', as: 'author', action: 'dry-run' },
  { path: 'push', as: 'author', action: 'push' },
  { path: 'rollback/preview', as: 'reviewer', action: 'rollback-preview' },
  { path: 'rollback', as: 'admin', action: 'rollback' },
];

function audits(projectId: string, action: string): { target: string; detail: string }[] {
  return h.ctx.db.prepare('select target, detail from audit where project_id = ? and action = ? order by rowid').all(projectId, action) as { target: string; detail: string }[];
}

beforeAll(async () => {
  h = await startHarness('reqguards', ['intake', 'pipeline', 'assume', 'decisions', 'flowedit', 'jira', 'changes']);
  expect(h.ctx.areas.filter((a) => a.state !== 'mounted')).toEqual([]);
  h.setProvider('claude', { proposals: [] });
  const a = await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Register guard project' } });
  const b = await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Ordinary guard project' } });
  expect(a.status).toBe(201);
  expect(b.status).toBe(201);
  reg = { id: a.json.id, key: a.json.key };
  plain = { id: b.json.id, key: b.json.key };
  setRegisterFlag(h.ctx.db, reg.id, true);
  Object.assign(jiraDeps, { client: spyClient });
}, 30_000);

afterAll(async () => {
  delete (jiraDeps as { client?: unknown }).client;
  await h?.close();
});

describe('the model block', () => {
  it('refuses every model route of a register project with 409, no model call and an audit entry', async () => {
    const routes = modelRoutes(reg.key);
    for (const r of routes) {
      const out = await h.call('POST', r.path, { as: 'author', body: r.body });
      expect(out.status, r.path).toBe(409);
      expect(out.json.message ?? out.json.error?.message ?? JSON.stringify(out.json), r.path).toContain(MODEL_BLOCK_MESSAGE);
    }
    expect(h.seen).toHaveLength(0);
    const logged = audits(reg.id, 'register.model-refused');
    expect(logged).toHaveLength(routes.length);
    expect(logged.map((x) => x.target)).toEqual(routes.map((r) => r.what));
    // the audit names the step, never a cell text or a person
    for (const x of logged) expect(x.detail).toMatch(/^A model step \(.+\) was refused because this is a register project\.$/);
    // nothing started a run
    expect(h.ctx.db.prepare("select count(*) as n from audit where project_id = ? and action like 'stage.run%'").get(reg.id)).toEqual({ n: 0 });
  });

  it('refuses a change upload of a register project (a meeting would be read by the model), sending nothing to it', async () => {
    const fd = new FormData();
    fd.append('file', new Blob([VTT]), 'Register guard sync.vtt');
    const res = await fetch(`${h.base}/api/projects/${reg.key}/changes/upload`, { method: 'POST', body: fd, headers: { Origin: h.base, Cookie: h.jars.author } });
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(JSON.stringify(body)).toContain(MODEL_BLOCK_MESSAGE);
    const again = await h.call('POST', `/api/projects/${reg.key}/changes`, { as: 'author', body: { docId: 'doc_none' } });
    expect(again.status).toBe(409);
    expect(h.seen).toHaveLength(0);
    expect(audits(reg.id, 'register.model-refused').slice(-2).map((x) => x.target)).toEqual(['change upload', 'change']);
    // nothing was stored: the refusal comes before the file is read
    expect(h.ctx.repo.listDocs(reg.id)).toHaveLength(0);
  });

  it('refuses an ordinary Intake upload to a register project with 409, stores nothing and audits it (finding 10a)', async () => {
    const send = async (key: string, as = 'author') => {
      const fd = new FormData();
      fd.append('file', new Blob(['Meeting notes\n\nThe clerk shall call the member back within a day.']), 'Guard notes.txt');
      const res = await fetch(`${h.base}/api/projects/${key}/docs`, { method: 'POST', body: fd, headers: { Origin: h.base, Cookie: h.jars[as] } });
      return { status: res.status, body: await res.json() };
    };
    const out = await send(reg.key);
    expect(out.status).toBe(409);
    expect(JSON.stringify(out.body)).toContain(REGISTER_DOCS_MESSAGE);
    expect(h.ctx.repo.listDocs(reg.id)).toHaveLength(0);
    const logged = audits(reg.id, 'register.document-refused');
    expect(logged).toHaveLength(1);
    expect(logged[0].detail).toBe('An ordinary document upload was refused because this is a register project. Nothing was stored.');
    expect(h.seen).toHaveLength(0);
    // a viewer is still refused by role first
    expect((await send(reg.key, 'viewer')).status).toBe(403);
    // an ordinary project takes the same upload as before
    const ok = await send(plain.key);
    expect(ok.status).toBe(201);
    expect(h.ctx.repo.listDocs(plain.id)).toHaveLength(1);
    expect(audits(plain.id, 'register.document-refused')).toHaveLength(0);
  });

  it('still answers 403 to a viewer before the guard', async () => {
    const out = await h.call('POST', `/api/projects/${reg.key}/stages/understand/run`, { as: 'viewer', body: {} });
    expect(out.status).toBe(403);
  });

  it('leaves non-model stages of a register project alone', async () => {
    const out = await h.call('POST', `/api/projects/${reg.key}/stages/plan/run`, { as: 'author', body: {} });
    expect(JSON.stringify(out.json ?? {})).not.toContain(MODEL_BLOCK_MESSAGE);
  });

  it('does not refuse the same routes on an ordinary project', async () => {
    for (const r of modelRoutes(plain.key)) {
      const out = await h.call('POST', r.path, { as: 'author', body: r.body });
      expect(JSON.stringify(out.json ?? {}), r.path).not.toContain(MODEL_BLOCK_MESSAGE);
    }
    expect(audits(plain.id, 'register.model-refused')).toHaveLength(0);
  });
});

describe('shared Jira mode', () => {
  it('lets Jira routes through while shared mode is off, even on a register project', async () => {
    jiraTouches = 0;
    const out = await h.call('POST', `/api/projects/${reg.key}/jira/test-connection`, { as: 'author', body: {} });
    expect(JSON.stringify(out.json ?? {})).not.toContain(SHARED_JIRA_MESSAGE);
    expect(audits(reg.id, 'register.jira-refused')).toHaveLength(0);
  });

  it('refuses every Jira route with 409 before the Jira client is used, and audits it', async () => {
    setSharedJira(h.ctx.db, reg.id, true, 'team-reg', 'author');
    expect(registerMode(h.ctx.db, reg.id).sharedJira).toBe(true);
    jiraTouches = 0;
    for (const r of JIRA_ROUTES) {
      const out = await h.call('POST', `/api/projects/${reg.key}/jira/${r.path}`, { as: r.as, body: { dryRunId: 'x', confirmToken: 'y', rollbackId: 'z' } });
      expect(out.status, r.path).toBe(409);
      expect(JSON.stringify(out.json), r.path).toContain(SHARED_JIRA_MESSAGE);
    }
    expect(jiraTouches).toBe(0);
    expect(audits(reg.id, 'register.jira-refused').map((x) => x.target)).toEqual(JIRA_ROUTES.map((r) => r.action));
  });

  it('keeps the export, validate, rows and mapping routes open in shared mode', async () => {
    for (const path of ['jira/rows', 'jira/validate', 'jira/mapping', 'jira/export?format=csv', 'jira/export?format=xlsx']) {
      const out = await fetch(`${h.base}/api/projects/${reg.key}/${path}`, { headers: { Origin: h.base, Cookie: h.jars.viewer } });
      await out.arrayBuffer();
      expect(out.status, path).toBe(200);
    }
  });

  it('works for a project with no register too, and an ordinary project is unchanged', async () => {
    jiraTouches = 0;
    for (const r of JIRA_ROUTES) {
      const out = await h.call('POST', `/api/projects/${plain.key}/jira/${r.path}`, { as: r.as, body: {} });
      expect(JSON.stringify(out.json ?? {}), r.path).not.toContain(SHARED_JIRA_MESSAGE);
    }
    expect(audits(plain.id, 'register.jira-refused')).toHaveLength(0);
    // the ordinary project's test-connection reached the (spy) client, so the guard did not stand in the way
    expect(jiraTouches).toBeGreaterThan(0);

    setSharedJira(h.ctx.db, plain.id, true, undefined, 'admin');
    const out = await h.call('POST', `/api/projects/${plain.key}/jira/push`, { as: 'author', body: {} });
    expect(out.status).toBe(409);
    setSharedJira(h.ctx.db, plain.id, false, undefined, 'admin');
  });
});
