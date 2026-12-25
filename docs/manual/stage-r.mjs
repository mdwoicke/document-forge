// Stages the two register projects the manual's register pages show (batch R of capture.mjs), on a private copy of the data.
//   ADMIN_PW=... node docs/manual/stage-r.mjs <port>
// VCDPA: the synthetic register uploaded and waiting on Set up (capture imports it, to show Rows and the blocked check).
// VCDP: the corrected copy imported, every error fixed the way a team would, the warnings acknowledged,
//      the proposed features confirmed and sized. Flows, Plan, write-back and Baseline are done on screen by capture.
// No model is called. Uses only the routes under /api/projects/<KEY>/register.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = join(ROOT, 'test-docs', '04-requirements-register', 'requirements-register.xlsx');
const port = process.argv[2];
if (!port || port === '4850') throw new Error('give a private port (not 4850)');
const base = `http://localhost:${port}`;
let cookie = '';
async function call(method, path, body, form) {
  const headers = { origin: base, cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(base + path, { method, headers, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const set = r.headers.getSetCookie(); if (set.length) cookie = set.map((x) => x.split(';')[0]).join('; ');
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return json;
}
const reg = (key, p = '') => `/api/projects/${key}/register${p}`;
async function upload(key, buf) {
  const fd = new FormData(); fd.append('file', new Blob([buf]), 'requirements-register.xlsx');
  return call('POST', reg(key, '/import'), undefined, fd);
}
async function corrected() {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(readFileSync(FILE));
  const ws = wb.getWorksheet('Register'); if (ws.getCell('D15').text !== '') throw new Error('D15 is not blank');
  ws.getCell('D15').value = "The system shall keep each member's preferred language for letters.";
  return Buffer.from(await wb.xlsx.writeBuffer());
}
async function project(key, name) {
  const all = await call('GET', '/api/projects');
  if ((all.projects ?? all).some((p) => p.key === key)) await call('DELETE', `/api/projects/${key}`);
  await call('POST', '/api/projects', { name, key });
}

await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PW });

// VCDPA: waiting on Set up
await project('VCDPA', 'VCDP requirements register');
await upload('VCDPA', readFileSync(FILE));
console.log('VCDPA uploaded, waiting for its mapping');

// VCDP: imported, gate open, features confirmed and sized
await project('VCDP', 'VCDP requirements register');
await upload('VCDP', await corrected());
await call('POST', reg('VCDP', '/import/confirm'));
const check = () => call('GET', reg('VCDP', '/check'));
let r = await check();
if (r.open.some((f) => f.rule === 'solution-spelling')) { await call('POST', reg('VCDP', '/rows/normalise-solution'), { rev: r.rev }); r = await check(); }
for (const f of r.open.filter((x) => x.rule === 'solution-unknown')) { r = await check(); await call('POST', reg('VCDP', '/rows/solution'), { ids: f.rowIds, solution: 'Dev', rev: r.rev }); }
r = await check();
const und = [...new Set(r.open.filter((f) => f.rule === 'descoped-undecided').flatMap((f) => f.rowIds))];
if (und.length) { await call('POST', reg('VCDP', '/rows/decision'), { ids: und, action: 'exclude', rev: r.rev }); r = await check(); }
const mis = [...new Set(r.open.filter((f) => f.severity === 'error').flatMap((f) => f.rowIds))];
if (mis.length) { await call('POST', reg('VCDP', '/rows/decision'), { ids: mis, action: 'move', capability: '2.1', rev: r.rev }); r = await check(); }
if (r.gate.state === 'needs-acknowledging') { await call('POST', reg('VCDP', '/check/acknowledge'), { warningsHash: r.gate.warningsHash }); r = await check(); }
console.log('RGB gate', r.gate.state);
const f = await call('GET', reg('VCDP', '/features'));
await call('POST', reg('VCDP', '/features/confirm-all'), { keys: f.proposals.map((p) => p.key) });
const feats = (await call('GET', reg('VCDP', '/features'))).features;
const sizes = ['L', 'M', 'XL', 'S', 'M', 'L', 'XS', 'XL', 'M'];
for (const [i, x] of feats.entries()) { if (i === 2) continue; await call('PATCH', reg('VCDP', `/features/${x.id}`), { size: sizes[i % sizes.length], rev: x.rev }); }
console.log('RGB features', feats.length, 'sized', feats.length - 1);
