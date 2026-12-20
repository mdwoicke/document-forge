// Prepares a private copy for the T2 pictures of capture.mjs: one confirmed review and a lead time, one confirmed objective,
// a push to the bundled fake Jira with some issues Done, two manual runs, and two review packages. Never run it on live data.
// Usage: node docs/manual/stage-t2.mjs <port> <fake jira port>   with ADMIN_PW and AUTHOR_PW set
const [port, jira] = process.argv.slice(2); if (!port || port === '4850' || !jira) { console.error('Give a private port and the fake Jira port.'); process.exit(2); }
const base = `http://localhost:${port}`, P = '/api/projects/HEFI';
async function as(username, password) {
  let cookie = '';
  const call = async (method, path, body, root = base) => {
    const r = await fetch(root + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.getSetCookie(); if (set.length && root === base) cookie = set.map((x) => x.split(';')[0]).join('; ');
    const t = await r.text(); if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${t.slice(0, 300)}`);
    try { return JSON.parse(t); } catch { return t; }
  };
  await call('POST', '/api/auth/login', { username, password }); return call;
}
const admin = await as('admin', process.env.ADMIN_PW), author = await as('author', process.env.AUTHOR_PW);
await admin('PUT', '/api/jira/site', { site: `http://127.0.0.1:${jira}`, email: 'delivery@tidewater.example', token: 'fake-token' });
// review gates
await author('PUT', `${P}/gates/types/privacy`, { leadDays: 15 });
const g = await author('GET', `${P}/gates`);
const r = g.rows.filter((x) => x.typeId === 'privacy' && x.sprint).sort((a, b) => a.sprint.number - b.sprint.number)[0];
await author('POST', `${P}/gates/flags`, { itemId: r.itemId, typeId: 'privacy', action: 'confirm', textHash: r.textHash, expectedState: r.state });
// the first package, before any real result
await author('POST', `${P}/trace-matrix/packages`);
// Jira: push everything, then mark the stories of three requirements Done
const dry = await author('POST', `${P}/jira/dry-run`, {});
const push = await author('POST', `${P}/jira/push`, { dryRunId: dry.id, confirmToken: dry.confirmToken }); console.log('pushed', push.created, 'failed', push.failed.length);
await author('POST', `${P}/objectives/OBJ-3/decide`, { action: 'confirm' });
let o = (await author('POST', `${P}/objectives/OBJ-3/links/bulk-confirm`, {})).objectives.find((x) => x.key === 'OBJ-3');
const ids = o.links.filter((l) => l.counts).map((l) => l.reqId);
const links = await author('GET', `${P}/trace-links`); const req = (id) => links.requirements.find((x) => x.id === id);
console.log(ids.map((id) => [id, req(id).stories.length, req(id).tests.length, JSON.stringify(req(id).unsettled ?? null)]));
const state = await (await fetch(`http://127.0.0.1:${jira}/__state`)).json();
const issues = Object.values(state.issues ?? state); const storyIds = (id) => req(id).stories.map((s) => s.id ?? s);
const settled = ids.filter((id) => !req(id).unsettled);
const built = [...settled.slice(0, 2), ids[1]].flatMap(storyIds);
const keyOf = (sid) => { const i = issues.find((x) => x.properties?.forge?.nodeId === sid); return i?.key; };
const keys = [...new Set(built.map(keyOf).filter(Boolean))]; console.log('done keys', built.length, keys.length);
await fetch(`http://127.0.0.1:${jira}/__status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keys, status: 'Done' }) });
await author('POST', `${P}/objectives/jira-status/read`, {});
// manual runs: the acceptance tests of the rejected-file rules pass, one test of the last requirement fails
const tests = (id) => req(id).tests.map((t) => t.id ?? t);
await author('POST', `${P}/results/manual`, { label: 'System test, cycle 1', results: [...new Set(settled.slice(0, 2).flatMap(tests))].map((testId) => ({ testId, status: 'passed' })) });
await author('POST', `${P}/results/manual`, { label: 'System test, cycle 2', results: [{ testId: tests(ids.at(-1))[0], status: 'failed', note: 'The reason is missing from the record.' }] });
await author('POST', `${P}/trace-matrix/packages`);
o = (await author('GET', `${P}/objectives`)).objectives.find((x) => x.key === 'OBJ-3'); console.log(o.figures.map((f) => `${f.label}: ${f.text}`), o.open.map((x) => `${x.label} ${x.items.length}`));
