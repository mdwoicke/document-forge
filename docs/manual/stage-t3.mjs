// Prepares a private copy for the T3 pictures of capture.mjs: one handed-over question, one exported pack, and a saved baseline
// with three slips after it. Run age-questions.mjs next, with the server stopped. Never run it on live data.
// Usage: node docs/manual/stage-t3.mjs <port>   with ADMIN_PW, AUTHOR_PW and REVIEWER_PW set
const port = process.argv[2]; if (!port || port === '4850') { console.error('Give a private port.'); process.exit(2); }
const base = `http://localhost:${port}`, P = '/api/projects/HEFI';
async function as(username, password) {
  let cookie = '';
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.getSetCookie(); if (set.length) cookie = set.map((x) => x.split(';')[0]).join('; ');
    const t = await r.text(); if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${t.slice(0, 300)}`);
    try { return JSON.parse(t); } catch { return t; }
  };
  await call('POST', '/api/auth/login', { username, password }); return call;
}
const author = await as('author', process.env.AUTHOR_PW), reviewer = await as('reviewer', process.env.REVIEWER_PW);
// questions
await reviewer('POST', `${P}/questions/Q-26/address`, { role: 'Product Owner' });
const soon = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
const pack = await author('POST', `${P}/share/packs`, { kind: 'questions', audienceKey: 'role:business-sponsor', refs: ['Q-01', 'Q-03', 'Q-27'], replyBy: soon });
const packId = JSON.stringify(pack).match(/HEFI-PK-\d+/)[0]; await author('GET', `${P}/share/packs/${packId}/export?format=docx`); console.log('pack', packId);
// who waits on whom: a delivery, the baseline, then the slips
await reviewer('POST', `${P}/wait-map/links/add`, { waiting: 'STO-054', on: { kind: 'delivery', label: 'Signed code list', party: 'Tidewater Data Exchange', date: '2027-01-08' }, reason: 'Agreed at the planning call' });
await author('POST', `${P}/wait-map/baselines`, { note: 'Plan agreed at the weekly review' });
const link = (await author('GET', `${P}/wait-map`)).links.find((l) => JSON.stringify(l).includes('STO-054') && l.origin === 'person') ?? (await author('GET', `${P}/wait-map`)).links.find((l) => /person/.test(JSON.stringify(l)) && JSON.stringify(l).includes('STO-054'));
await reviewer('PUT', `${P}/wait-map/links/${encodeURIComponent(link.id)}/date`, { date: '2027-01-29', reason: 'The code list is still in review' });
await author('POST', `${P}/edges`, { from: 'STO-002', to: 'STO-156', type: 'depends-on' });
const m = await author('GET', `${P}/wait-map`); console.log('alerts', m.alerts.map((a) => a.kind ?? a.key), 'go-live', m.plan.goLive);
