// Captures the manual's screenshots from a private Document Forge server (never the live one on 4850).
// Usage: node docs/manual/capture.mjs <port> <admin password> [--only id,id] [--jira <fake jira port>] [--batch A,B,J,C,V] [--probe dir]
// Writes PNGs and shots.json into docs/manual/shots/. Dark theme, 1440x900 viewport, device scale 2.
// Batch A is read-only, B opens dialogs without saving, J needs the bundled fake Jira (npm run fake-jira -- --port N --project HEFI),
// C changes data (remove then restore, save a document version), V loads the sample's version 2 (run it last; it switches the provider to mock).
// Run it only against a copy of the data folder.
import { chromium, request } from 'playwright';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'shots');
const args = process.argv.slice(2);
const port = Number(args[0]);
const password = args[1];
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const only = flag('--only')?.split(',');
const batch = flag('--batch');
const jiraPort = flag('--jira');
const PROBE = flag('--probe'); // folder for a picture of any shot that failed, to help fix its setup
if (!port || !password) { console.error('Usage: node capture.mjs <port> <password> [--only ids] [--batch A|B|C] [--jira port]'); process.exit(2); }
const KEY = 'HEFI';
const VW = 1440, VH = 900;

// ---------------------------------------------------------------- shots.json
const manifestPath = join(OUT, 'shots.json');
function record(entry) {
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [];
  const i = manifest.findIndex((m) => m.id === entry.id);
  if (i >= 0) manifest[i] = { ...manifest[i], ...entry }; else manifest.push(entry);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
}
function pngSize(file) {
  const b = readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

// ---------------------------------------------------------------- browser
const base = `http://localhost:${port}`;
const api = await request.newContext({ baseURL: base });
const login = await api.post('/api/auth/login', { data: { username: 'admin', password } });
if (!login.ok()) { console.error('Sign-in failed:', login.status()); process.exit(1); }
const state = await api.storageState();
const browser = await chromium.launch();
const ctx = await browser.newContext({ baseURL: base, storageState: state, viewport: { width: VW, height: VH }, deviceScaleFactor: 2, colorScheme: 'dark' });
let page = await ctx.newPage();
const HIDE_TOASTS = '.toasts, .toast { display: none !important; }';
const NO_CARET = '* { caret-color: transparent !important; } ::-webkit-scrollbar { width: 0 !important; height: 0 !important; }';

async function settle(p = page, ms = 700) {
  await p.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
  await p.evaluate(() => document.fonts.ready);
  for (let i = 0; i < 24; i++) {
    const busy = await p.locator('.sk:visible, .skeleton:visible, .spinner:visible').count();
    if (!busy) break;
    await p.waitForTimeout(250);
  }
  await p.waitForTimeout(ms);
}
async function go(route, ms) {
  await page.goto('/#/' + route);
  await page.locator('main h1, .work h1, h1').first().waitFor({ timeout: 20000 }).catch(() => {});
  await settle(page, ms);
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  if (theme !== 'dark') throw new Error(`theme is ${theme} on ${route}`);
}
async function css(text) { await page.addStyleTag({ content: text }); }
const api2 = { get: async (p) => (await api.get(p)).json(), post: async (p, data) => api.post(p, { data }), put: async (p, data) => api.put(p, { data }) };

// ---------------------------------------------------------------- capture
const pct = (v) => Math.round(v * 10) / 10;
async function capture(def) {
  const file = join(OUT, `${def.id}.png`);
  let clip;
  if (def.clip) {
    const c = await def.clip(page);
    const pad = c.pad ?? 16;
    const x = Math.max(0, Math.floor(c.x - pad)), y = Math.max(0, Math.floor(c.y - pad));
    const vh = page.viewportSize().height;
    clip = { x, y, width: Math.min(VW - x, Math.ceil(c.width + pad * 2)), height: Math.min(vh - y, Math.ceil(c.height + pad * 2)) };
  }
  const frame = clip ?? { x: 0, y: 0, width: VW, height: VH };
  const callouts = [];
  let n = 0;
  for (const c of def.callouts ?? []) {
    const loc = typeof c.at === 'function' ? c.at(page) : page.locator(c.at).first();
    const box = await loc.boundingBox({ timeout: 4000 }).catch(() => null);
    if (!box) throw new Error(`${def.id}: callout "${c.label}" is not visible`);
    const cx = box.x + box.width * (c.fx ?? 0.5), cy = box.y + box.height * (c.fy ?? 0.5);
    const x = pct(((cx - frame.x) / frame.width) * 100), y = pct(((cy - frame.y) / frame.height) * 100);
    if (x < 1 || x > 99 || y < 1 || y > 99) throw new Error(`${def.id}: callout "${c.label}" is outside the picture (${x}, ${y})`);
    callouts.push({ n: ++n, x, y, label: c.label, note: c.note });
  }
  await page.mouse.move(VW - 2, VH - 2).catch(() => {});
  await page.screenshot({ path: file, clip, animations: 'disabled' });
  const { w, h } = pngSize(file);
  record({ id: def.id, file: `${def.id}.png`, chapter: def.chapter, title: def.title, what: def.what, w, h, kind: def.kind, callouts });
  console.log('captured', def.id, w, h, callouts.length);
}
const boxOf = async (loc, pad) => ({ ...(await loc.first().boundingBox()), pad });

// ---------------------------------------------------------------- helpers for the shots
const role = (r, name) => (p) => p.getByRole(r, { name }).first();
const loc = (s) => (p) => p.locator(s).first();
const txt = (t) => (p) => p.getByText(t, { exact: false }).first();
const SHOTS = [];
const S = (def) => SHOTS.push(def);

/** Open or fold the source panel on the right. */
async function source(open) {
  const folded = await page.locator('aside.source.folded').count();
  if (open && folded) await page.getByRole('button', { name: 'Open the source panel (])' }).click();
  if (!open && !folded && (await page.locator('aside.source').count())) await page.getByRole('button', { name: 'Fold the source panel (])' }).click();
  await page.waitForTimeout(400);
}
/** Scroll the nearest scrolling container so the element's top sits `gap` css px below the container's top. */
async function top(locator, gap = 20) {
  await locator.first().evaluate((el, gap) => {
    let p = el.parentElement;
    while (p && !(p.scrollHeight > p.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
    const sc = p ?? document.scrollingElement;
    const ref = p ? p.getBoundingClientRect().top : 0;
    sc.scrollTop += el.getBoundingClientRect().top - ref - gap;
  }, gap);
  await page.waitForTimeout(400);
}
async function tab(name) { await page.getByRole('tab', { name }).first().click(); await settle(page, 800); }
const trace = (p) => p.getByRole('region', { name: 'Lineage of the focused item' });

// ======== Chapter 1: getting in
S({ id: '01-login', batch: 'A', chapter: 1, kind: 'screen', title: 'Sign in', what: 'The sign-in page with the username and password fields.',
  async setup() {
    const anon = await browser.newContext({ baseURL: base, viewport: { width: VW, height: VH }, deviceScaleFactor: 2, colorScheme: 'dark' });
    page = await anon.newPage();
    await page.goto('/#/login'); await settle(page, 800);
    await page.getByLabel(/user ?name/i).fill('author');
  },
  async teardown() { await page.context().close(); page = await ctx.newPage(); },
  callouts: [
    { at: (p) => p.getByLabel(/user ?name/i), label: 'Username', note: 'Type the username your admin gave you; each person has their own account and role.' },
    { at: (p) => p.getByLabel(/password/i).first(), label: 'Password', note: 'Type your password; if your admin asked for a new one, you choose it right after signing in.' },
    { at: (p) => p.getByRole('button', { name: /sign in/i }), label: 'Sign in', note: 'Opens the Projects page.' },
  ] });

S({ id: '01-projects', provider: 'claude', batch: 'A', chapter: 1, kind: 'screen', title: 'The Projects page', what: 'Every project with its pipeline progress, plus the buttons to load the sample or start a new project.',
  async setup() { await go('projects'); },
  callouts: [
    { at: (p) => p.locator('h2', { hasText: 'Harborview Eligibility File Intake' }), label: 'A project', note: 'Click a project to open it at the stage the team reached.' },
    { at: loc('.marks'), label: 'Stage marks', note: 'One mark per stage: green is approved, amber waits for a person to approve, hollow is not done yet.' },
    { at: role('button', 'Load the sample project'), label: 'Load the sample', note: 'Loads Harborview Eligibility File Intake, a synthetic project with every stage filled in, to explore safely.' },
    { at: role('button', 'New project'), label: 'New project', note: 'Starts an empty project for your own BRD or FRD.' },
    { at: loc('.model-link'), label: 'Model in use', note: 'Shows which model drafts the stages and whether it is reachable; click it to open the provider settings.' },
  ] });

S({ id: '01-shell-palette', batch: 'B', chapter: 1, kind: 'screen', title: 'The shell and the command palette', what: 'The project shell with the command palette open over the Intake screen.',
  async setup() { await go(`p/${KEY}/intake`); await page.keyboard.press('Control+k'); await settle(page, 500); },
  callouts: [
    { at: (p) => p.getByRole('dialog', { name: 'Command palette' }).locator('input'), label: 'Command palette', note: 'Press Ctrl+K anywhere and type a stage, an item id such as REQ-014, or an action.' },
    { at: (p) => p.getByRole('dialog', { name: 'Command palette' }).getByRole('option').first(), label: 'Actions first', note: 'The most useful action for this screen is listed first; press Enter to run it.' },
    { at: loc('nav.rail'), label: 'Pipeline rail', note: 'The eleven stages in order, each with its main count and a mark for its state.', fx: 0.5, fy: 0.25 },
    { at: loc('.needs-person'), label: 'Answers needed', note: 'How many questions and approvals wait for a person; click it to see them and jump to each one.' },
    { at: loc('aside.source'), label: 'Source panel', note: 'The primary source document, sentence by sentence, beside every stage.', fx: 0.5, fy: 0.2 },
  ] });

S({ id: '01-new-project', batch: 'B', chapter: 1, kind: 'screen', title: 'Create a project', what: 'The New project form: a name, a short key and a one-sentence description.',
  async setup() {
    await go('projects'); await page.getByRole('button', { name: 'New project' }).click(); await settle(page, 500);
    await page.locator('#np-name').fill('Claims status feed');
    await page.locator('#np-desc').fill('Daily claims status file from the clearinghouse to the member portal.');
    await page.waitForTimeout(300);
  },
  callouts: [
    { at: loc('#np-name'), label: 'Name', note: 'The name everyone sees on the Projects page.' },
    { at: loc('#np-key'), label: 'Key', note: 'A short code in capitals used in ids and Jira labels; leave it empty to make one from the name.' },
    { at: loc('#np-desc'), label: 'Description', note: 'One sentence on what is being delivered and for whom.' },
    { at: (p) => p.getByRole('dialog').getByRole('button').last(), label: 'Create', note: 'Creates the project and opens its Intake stage.' },
  ] });

// ======== Chapter 2: intake
S({ id: '02-intake', batch: 'A', chapter: 2, kind: 'screen', title: 'Intake', what: 'The Intake screen with the drop zone, the reading summary and the first of the eight HEFI source documents.',
  async setup() { await go(`p/${KEY}/intake`); },
  callouts: [
    { at: role('button', 'Choose files'), label: 'Add documents', note: 'Drop files on this box or choose them: Word, PDF, Excel, Markdown, text, CSV, draw.io and Visio are read.' },
    { at: txt('personal details masked'), label: 'Reading summary', note: 'How many documents and sentences were read, how many personal details were masked, and any reading warnings.' },
    { at: (p) => p.locator('main').getByText('BRD-Eligibility-File-Intake-v1.docx').first(), label: 'A source document', note: 'Each file shows its format, its version and whether it is the primary document the requirements come from.' },
    { at: (p) => p.getByText('This workbook is a requirements register').first(), label: 'A register?', note: 'Tick for a workbook of requirements, one per row (chapter 14).', fx: 0.95 },
    { at: (p) => p.locator('main button', { hasText: 'New version' }).first(), label: 'New version', note: 'Upload a changed copy of the same document; the Change screen then shows what it affects.' },
    { at: loc('.gate'), label: 'Stage gate', note: 'A person approves what was read before anything is generated; Reopen sends the stage back.', fx: 0.15 },
  ] });

S({ id: '02-intake-read', batch: 'A', chapter: 2, kind: 'screen', title: 'What was read', what: 'The primary document as it was read: its detected type, notes on the reading, the outline and the scrub report.',
  async setup() {
    await go(`p/${KEY}/intake`); await source(false);
    const card = page.locator('article.doc-card').first();
    await card.locator('button.disclosure').first().click(); await page.waitForTimeout(300);
    await top(card.locator('.doc-type'), 24);
  },
  callouts: [
    { at: (p) => p.locator('article.doc-card').first().locator('select'), label: 'Detected type', note: 'What kind of document this was read as, with a confidence score; change it if it is wrong.' },
    { at: (p) => p.locator('article.doc-card').first().locator('.signals').first(), label: 'Why this type', note: 'Says how the type was decided: from what the reader found in the file, or by the person who uploaded it.', fx: 0.2 },
    { at: (p) => p.locator('article.doc-card .callout').first(), label: 'How it was read', note: 'Anything worth knowing about how a file was read, such as which sheets of a workbook were used.', fx: 0.15 },
    { at: (p) => p.locator('article.doc-card').first().locator('button.disclosure').first(), label: 'Outline', note: 'Open it to see the headings rebuilt from the file, each with its range of sentences.' },
    { at: (p) => p.locator('.scrub').first().locator('.eyebrow'), label: 'Scrub report', note: 'Which personal details were replaced with placeholders before any model saw the text.' },
  ] });

// ======== Chapter 3: understand
S({ id: '03-understand', batch: 'A', chapter: 3, kind: 'screen', title: 'Requirements and capabilities', what: 'The Understand screen: 122 requirements grouped by capability, each cited to source sentences.',
  async setup() { await go(`p/${KEY}/understand`); await source(true); },
  callouts: [
    { at: txt('assumptions to confirm'), label: 'Counts', note: 'How many requirements were drawn, how many rest on assumptions and how many a person has edited.' },
    { at: role('radio', 'By capability'), label: 'Group by', note: 'Group the requirements by capability or by the source section they came from.' },
    { at: (p) => p.getByPlaceholder(/Filter/), label: 'Filter', note: 'Type an id, a word or a type to narrow the list.' },
    { at: (p) => p.locator('tr[data-trace-id="REQ-001"] td').nth(2), label: 'A requirement', note: 'One obligation per row with its type, priority, confidence and the number of sentences it cites.' },
    { at: loc('aside.source'), label: 'Source panel', note: 'The primary document; the sentences behind a requirement light up when you pick it.', fx: 0.5, fy: 0.3 },
  ] });

S({ id: '03-understand-source', batch: 'A', chapter: 3, kind: 'screen', title: 'A requirement and its source sentence', what: 'REQ-002 selected: its source sentence is highlighted in the source panel and its trace strip is open.',
  async setup() {
    await go(`p/${KEY}/understand`); await source(true);
    await page.locator('tr', { hasText: 'REQ-002' }).locator('td').nth(2).click();
    await settle(page, 900);
    await top(page.locator('tr', { hasText: 'REQ-002' }), 120);
    await css(HIDE_TOASTS);
  },
  callouts: [
    { at: (p) => p.locator('tr', { hasText: 'REQ-002' }).locator('td').nth(2), label: 'Selected requirement', note: 'Click a row, or press Enter on it, to focus that requirement.' },
    { at: loc('.sent.cited'), label: 'Cited sentence', note: 'The sentence the requirement was drawn from is underlined and scrolled into view.' },
    { at: (p) => trace(p).locator('.lineage-head'), label: 'Trace strip', note: 'The thread from the source sentence through stories, components and tests for the focused item.' },
    { at: (p) => p.getByRole('button', { name: 'Edit REQ-002 (E)' }), label: 'Edit', note: 'Change the wording; the edit is marked as made by a person and is kept when the stage runs again.' },
  ] });

// ======== Chapter 4: quality gate
S({ id: '04-quality-scores', batch: 'A', chapter: 4, kind: 'screen', title: 'Quality scores', what: 'Requirements scored for ambiguity, testability and completeness, weakest first, with a suggested rewrite.',
  async setup() { await go(`p/${KEY}/quality`); await source(false); await tab(/Scores and rewrites/); await top(page.getByRole('tablist').first(), 16); },
  callouts: [
    { at: (p) => p.getByRole('tab', { name: /Scores and rewrites/ }), label: 'Scores tab', note: 'The 19 requirements scoring below 60, which need rewording before they are built.' },
    { at: (p) => p.locator('tr', { hasText: 'REQ-071' }).locator('td').nth(2), label: 'Three scores', note: 'Ambiguity (scored as clarity), testability and completeness, each out of 100.' },
    { at: txt('There is no criterion'), label: 'What to fix', note: 'Each low score says in one line what is missing.' },
    { at: txt('Suggested rewrite'), label: 'Suggested rewrite', note: 'A clearer wording; accepting it changes the requirement and marks it as edited by a person.' },
  ] });

S({ id: '04-quality-questions', provider: 'claude', batch: 'A', chapter: 4, kind: 'screen', title: 'Questions by role', what: 'Open questions grouped by the role who can answer them, with answer and accept-as-assumption controls.',
  async setup() {
    await go(`p/${KEY}/quality`); await source(false); await tab(/Open questions/);
    await page.locator('section.role-group').first().evaluate(() => {
      const secs = [...document.querySelectorAll('section.role-group')];
      const best = secs.map((sec) => { const qs = [...sec.querySelectorAll('li.question')]; const i = qs.findIndex((q) => [...q.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Save answer')); return { sec, i }; }).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i)[0];
      best.sec.setAttribute('data-shot-sec', '1');
    });
    await top(page.locator('[data-shot-sec] h2'), 20);
  },
  callouts: [
    { at: (p) => p.locator('[data-shot-sec] h2'), label: 'Grouped by role', note: 'Questions are addressed to the role that can answer them, not to a named person.' },
    { at: (p) => p.locator('[data-shot-sec]').getByRole('button', { name: 'Copy message' }), label: 'Copy message', note: 'Copies all open questions for that role as one message you can paste into an email or chat.' },
    { at: (p) => p.locator('[data-shot-sec] li.question').filter({ has: p.getByRole('button', { name: 'Save answer' }) }).first().locator('.q-text'), label: 'An open question', note: 'Says what is unclear and which requirements it blocks.' },
    { at: (p) => p.locator('[data-shot-sec]').getByRole('button', { name: 'Save answer' }).first(), label: 'Save answer', note: 'Type the answer from the business and save it; the requirements that depend on it are updated.' },
    { at: (p) => p.locator('[data-shot-sec]').getByRole('button', { name: 'Accept as assumption' }).first(), label: 'Accept as assumption', note: 'Proceed without an answer; the assumption is recorded and shown in amber everywhere it is used.' },
  ] });

S({ id: '04-quality-gate', batch: 'A', chapter: 4, kind: 'screen', title: 'The quality gate', what: 'The quality gate overview with its counts and the approval footer.',
  async setup() { await go(`p/${KEY}/quality`); await source(false); await tab(/Overview/); },
  callouts: [
    { at: txt('average score'), label: 'Average score', note: 'The average of all requirement scores; low scores, conflicts and duplicates are counted beside it.' },
    { at: txt('blocking questions accepted without'), label: 'Amber warnings', note: 'Amber marks what was accepted without a stated assumption, so it is not forgotten.' },
    { at: loc('.gate'), label: 'Who approved', note: 'The footer shows who approved the stage, when, and what was outstanding at the time.', fx: 0.2 },
    { at: (p) => p.locator('.gate').getByRole('button', { name: 'Reopen' }), label: 'Reopen', note: 'Sends the stage back for changes; later stages are marked until it is approved again.' },
    { at: (p) => p.locator('.gate').getByRole('button', { name: /Next/ }), label: 'Next stage', note: 'Goes on to Design; Alt+N does the same.' },
  ] });

// ======== Chapter 5: design
async function design(name) { await go(`p/${KEY}/design`); await source(false); await tab(name); await top(page.getByRole('tablist').first(), 16); }
S({ id: '05-design-components', batch: 'A', chapter: 5, kind: 'screen', title: 'Components', what: 'The components to build, change or reuse, grouped by system, each linked to its requirements.',
  async setup() { await design(/^Components/); },
  callouts: [
    { at: (p) => p.getByRole('tab', { name: /^Components/ }), label: 'Components tab', note: '36 components that deliver the capabilities, grouped by the system they live in.' },
    { at: txt('26 components'), label: 'Systems', note: 'Each system with its number of components, the effort in days and how many are new.' },
    { at: (p) => p.locator('main').getByText('CMP-05', { exact: true }).first(), label: 'Component id', note: 'Every component has an id that follows it into the backlog, documents and Jira.' },
    { at: (p) => p.locator('main').getByText('New', { exact: true }).first(), label: 'Change', note: 'Whether the component is new, changed, reused or retired, with its effort in days.' },
    { at: (p) => p.locator('main').getByText('REQ-002', { exact: true }).first(), label: 'Requirements', note: 'The requirements this component serves; click one to follow the thread.' },
  ] });
S({ id: '05-design-interfaces', batch: 'A', chapter: 5, kind: 'screen', title: 'Interfaces', what: 'The eight interfaces with direction, parties, protocol, format and schedule.',
  async setup() { await design(/^Interfaces/); },
  callouts: [
    { at: (p) => p.getByRole('tab', { name: /^Interfaces/ }), label: 'Interfaces tab', note: 'Every exchange of data with another party.' },
    { at: (p) => p.locator('main').getByText('IF-01').filter({ visible: true }).first(), label: 'An interface', note: 'Each interface has an id, a direction and the parties at both ends.' },
    { at: (p) => p.locator('main').getByText(/SFTP/).filter({ visible: true }).first(), label: 'How it travels', note: 'Protocol, format and schedule, as stated in the sources or marked as an assumption.' },
  ] });
// Design > Flows: one flow at a time in the diagram viewer (batch F, reads only; a picture download adds an audit row).
const FLOW_URL = `p/${KEY}/design?tab=flows&flow=FLW-01`;
const dv = () => page.locator('section.flow-card > .dv');
async function openFlow() {
  await go(FLOW_URL, 1000); await source(false); await css('.gate-slot{display:none !important}');
  await dv().locator('.lane-box').first().waitFor({ timeout: 20000 }); await settle(page, 900);
}
const tb = (name, exact = true) => (p) => p.locator('section.flow-card .dv-toolbar').getByRole('button', { name, exact }).first();
S({ id: '05-design-flow', batch: 'F', chapter: 5, kind: 'screen', title: 'Flows', what: 'Design, Flows: the list of flows, the legend and one flow in the diagram viewer, drawn in lanes.',
  async setup() { await openFlow(); await top(page.locator('nav.flow-list'), 14); },
  callouts: [
    { at: (p) => p.locator('nav.flow-list .flow-pick[aria-current]'), label: 'Pick a flow', note: 'One flow at a time. The address keeps the tab and the flow, so a link opens this flow.', fx: 0.9 },
    { at: (p) => p.locator('.flow-legend .flow-key').first(), label: 'Read the diagram', note: 'NEW steps have a thick border, CHANGED a dashed one. Each column is one party and time runs down.', fx: 0.5 },
    { at: tb('Whole'), label: 'Zoom, Fit, Whole', note: 'Drag to move, scroll to zoom. Fit goes back to the opening view; Whole shows all of it.' },
    { at: (p) => p.locator('section.flow-card .dv-toolbar').getByRole('radio', { name: 'Lanes' }), label: 'Lanes', note: 'The lanes drawing. Earlier drawing shows the first style of chart.' },
    { at: tb('Full screen'), label: 'Full screen', note: 'The flow fills the window. Esc leaves.' },
  ] });
S({ id: '05-flow-full', batch: 'F', chapter: 5, kind: 'screen', title: 'A flow full screen', what: 'FLW-01 full screen, the whole flow shown, with the side panel for changes and pins.',
  async setup() { await openFlow(); await tb('Full screen')(page).click(); await page.waitForTimeout(900); await tb('Whole')(page).click(); await page.waitForTimeout(900); await page.evaluate(() => document.activeElement?.blur()); },
  callouts: [
    { at: (p) => p.locator('.dv-title'), label: 'The flow', note: 'Its id and title, and pin 0 for the whole flow.', fx: 0.3 },
    { at: (p) => p.locator('.dv-full .dv-toolbar').getByRole('button', { name: 'Whole', exact: true }), label: 'Whole', note: 'The whole flow on one screen. Zoom in to read a step.' },
    { at: (p) => p.locator('.dv-full .dv-toolbar').getByRole('button', { name: /Hide panel/ }), label: 'Side panel', note: 'The box to change the flow, and the trays of items with their pins.' },
    { at: (p) => p.locator('.dv-full .dv-toolbar').getByRole('button', { name: 'Exit full screen' }), label: 'Leave', note: 'Or press Esc. A first Esc closes an open pin or menu.' },
  ] });
// For the scrum master guide: close enough to read NEW, CHANGED, a decision and an error side by side in their lanes.
S({ id: '05-flow-marks', batch: 'F', chapter: 5, kind: 'screen', title: 'New and changed steps', what: 'FLW-01 full screen in swimlanes, zoomed so the NEW and CHANGED marks can be read.',
  async setup() {
    await openFlow(); await tb('Full screen')(page).click(); await page.waitForTimeout(900);
    const bar = page.locator('.dv-full .dv-toolbar'); await bar.getByRole('button', { name: /Hide panel/ }).click(); await page.waitForTimeout(500);
    await bar.getByRole('button', { name: 'Fit', exact: true }).click(); await page.waitForTimeout(700);
    await bar.getByRole('button', { name: /zoom out/i }).click(); await page.waitForTimeout(700);
    await page.evaluate(() => document.activeElement?.blur());
  },
  callouts: [
    { at: (p) => p.locator('.dv-full').locator('.dv-stage svg text').filter({ hasText: 'Meridian Enrollment Hub' }).first(), label: 'A lane', note: 'One column per person, team or system. Time runs down.', fx: 1 },
    { at: (p) => p.locator('.dv-full .dv-stage svg text, .dv-full .dv-stage svg tspan').filter({ hasText: 'Convert to 300-byte' }).first(), label: 'Changed', note: 'Dashed border: the step exists today and will work differently.', fx: -0.32 },
    { at: (p) => p.locator('.dv-full .dv-stage svg text, .dv-full .dv-stage svg tspan').filter({ hasText: 'Register file with' }).first(), label: 'New', note: 'Thick border: the step does not exist today.', fx: -0.14 },
    { at: (p) => p.locator('.dv-full .dv-stage svg text, .dv-full .dv-stage svg tspan').filter({ hasText: 'Upload extract to' }).first(), label: 'Unchanged', note: 'Thin border and no label: the step stays as it is.', fx: -0.2 },
    { at: (p) => p.locator('.dv-full .dv-stage svg text, .dv-full .dv-stage svg tspan').filter({ hasText: 'unrecognised-files' }).first(), label: 'Error path', note: 'Dotted border: what happens when a check fails.', fx: 1.1 },
  ] });
S({ id: '05-flow-download', batch: 'F', chapter: 5, kind: 'spotlight', title: 'Download a flow', what: 'The Download menu of a flow: SVG or PNG of this flow, pins or not, and draw.io files of all flows.',
  async setup() { await openFlow(); await top(page.locator('section.flow-card .dv-toolbar'), 60); await tb('Download', false)(page).click(); await page.waitForTimeout(500); },
  clip: async (p) => { const t = await p.locator('section.flow-card .dv-toolbar').boundingBox(); const m = await p.getByRole('menu', { name: 'Download' }).boundingBox(); return { x: t.x, y: t.y, width: t.width, height: m.y + m.height - t.y, pad: 8 }; },
  callouts: [
    { at: (p) => p.getByRole('menu', { name: 'Download' }).getByRole('menuitem').first(), label: 'A picture of this flow', note: 'SVG stays sharp at any size; PNG opens anywhere. Both carry the marking footer.', fx: 0.95 },
    { at: (p) => p.getByRole('menu', { name: 'Download' }).getByRole('menuitemcheckbox'), label: 'Pins in the picture', note: 'Pin numbers only, never what is on them.', fx: 0.95 },
    { at: (p) => p.getByRole('menu', { name: 'Download' }).getByRole('menuitem').nth(2), label: 'draw.io', note: 'Every flow as an editable diagram, with or without the pins.', fx: 0.95 },
  ] });
S({ id: '05-flow-png', batch: 'F', chapter: 5, kind: 'spotlight', title: 'The PNG picture', what: 'The foot of a downloaded PNG of FLW-01, with the marking footer under the drawing.',
  async setup() {
    await openFlow(); await tb('Download', false)(page).click(); await page.waitForTimeout(400);
    const dl = page.waitForEvent('download', { timeout: 30000 });
    await page.getByRole('menu', { name: 'Download' }).getByRole('menuitem', { name: /SVG picture/ }).click();
    // The app always draws this file on white paper. The manual shows the same file in the app's navy, colour for colour.
    const NAVY = { '#FFFFFF': '#141F2E', '#F3F6F7': '#0B1119', '#E9EFF2': '#0F1622', '#D4DEE3': '#22314A', '#C3D0D7': '#2B3B50', '#4D6170': '#A3B1BF', '#102230': '#EEF2F5', '#0B7472': '#56C5BD', '#8F5404': '#E8AD4E', '#A8322A': '#F28B82' };
    const svg = readFileSync(await (await dl).path(), 'utf8').replace(/#[0-9a-f]{6}\b/gi, (c) => NAVY[c.toUpperCase()] ?? c);
    const b64 = Buffer.from(svg, 'utf8').toString('base64');
    const size = await page.evaluate(async (b64) => { const i = new Image(); i.src = 'data:image/svg+xml;base64,' + b64; await i.decode(); return { w: i.naturalWidth, h: i.naturalHeight }; }, b64);
    const w = 1200, h = Math.round(size.h * w / size.w);
    await page.setViewportSize({ width: VW, height: Math.min(h + 40, 6000) });
    await page.setContent(`<body style="margin:0;background:#888"><div style="position:relative;margin:20px;width:${w}px"><img id="png" style="display:block;width:${w}px;height:${h}px" src="data:image/svg+xml;base64,${b64}"><div id="foot" style="position:absolute;left:0;bottom:4px;width:${Math.round(w * 0.4)}px;height:52px"></div><div id="pin0" style="position:absolute;left:0;bottom:62px;width:${Math.round(w * 0.18)}px;height:22px"></div></div></body>`);
    await page.waitForTimeout(500); this.h = h;
  },
  clip: async (p) => { const b = await p.locator('#png').boundingBox(); const hh = Math.min(520, b.height); return { x: b.x, y: b.y + b.height - hh, width: b.width, height: hh, pad: 0 }; },
  callouts: [
    { at: (p) => p.locator('#pin0'), label: 'Pins, if ticked', note: 'Pin 0 and the numbers on the steps. What is on a pin never goes in the picture.', fx: 1.05 },
    { at: (p) => p.locator('#foot'), label: 'The marking footer', note: 'Project, flow, state and date, the marking, and what pins mean.', fx: 1.05 },
  ] });
S({ id: '15-audit-download', batch: 'F', chapter: 15, kind: 'spotlight', title: 'Downloads in the audit log', what: 'The audit log filtered to flow picture downloads.',
  async setup() { await go(`p/${KEY}/governance`); await source(false); const sel = page.getByLabel('Action', { exact: true }); const opts = await sel.locator('option').allTextContents(); const o = opts.find((t) => /flow/i.test(t) && /(picture|download|export)/i.test(t)); if (o) await sel.selectOption({ label: o }); await settle(page, 600); },
  clip: async (p) => { const t = await p.locator('table').first().boundingBox(); const f = await p.getByLabel('Action', { exact: true }).boundingBox(); const r = await p.locator('table tbody tr').nth(1).boundingBox().catch(() => null) ?? await p.locator('table tbody tr').first().boundingBox(); return { x: t.x, y: f.y, width: t.width, height: r.y + r.height - f.y, pad: 10 }; },
  callouts: [
    { at: (p) => p.locator('table tbody tr').first().getByText('Exported a document'), label: 'Recorded', note: 'Who downloaded which flow, when, and whether pins were in it.', fx: 1.05 },
  ] });

// ======== Chapter 6: backlog
S({ id: '06-backlog', batch: 'A', chapter: 6, kind: 'screen', title: 'The backlog tree', what: 'Epics, features, stories and sub-tasks in one tree beside the selected story, with filters for problems.',
  async setup() { await go(`p/${KEY}/backlog`); await source(false); await top(page.getByRole('group', { name: 'Show only' }), 70); },
  callouts: [
    { at: role('radio', 'Split view'), label: 'View', note: 'Switch between the backlog with its detail and a split view.' },
    { at: (p) => p.getByRole('group', { name: 'Show only' }).getByRole('button').nth(3), label: 'Problem filters', note: 'Show only stories that fail INVEST, have no component, are unestimated, rest on an open question or may be duplicates.' },
    { at: (p) => p.locator('[data-tree-id="EPI-02"]').first(), label: 'The hierarchy', note: 'Parent epic, epic, feature, story and sub-task, with the points rolled up at each level.' },
    { at: (p) => p.locator('.bl-detail').first(), label: 'Story detail', note: 'The selected story with its acceptance criteria, estimate and dependencies.', fy: 0.2 },
  ] });
S({ id: '06-backlog-detail', batch: 'A', chapter: 6, kind: 'screen', title: 'A story in detail', what: 'Story STO-004 selected: acceptance criteria, estimate with its reasoning, and the INVEST check.',
  async setup() {
    await go(`p/${KEY}/backlog`); await source(false);
    await page.locator('[data-tree-id="STO-004"]').first().click(); await settle(page, 700); await css(HIDE_TOASTS);
    await top(page.locator('.bl-detail'), 12);
  },
  callouts: [
    { at: (p) => p.locator('[data-tree-id="STO-004"]').first(), label: 'Selected story', note: 'Pick any item in the tree to see it here; J and K move to the next and previous item.' },
    { at: (p) => p.locator('.bl-detail h2, .bl-detail h3').first(), label: 'Story', note: 'The story title, written from the requirement it delivers.' },
    { at: (p) => p.locator('.bl-detail').getByText(/Acceptance criteria/i).first(), label: 'Acceptance criteria', note: 'Given, when, then criteria the tests are written from.' },
    { at: (p) => p.locator('.bl-detail').getByRole('button', { name: /Edit/ }).first(), label: 'Edit', note: 'Change the story; a person\'s edit is kept when the stage runs again.' },
  ] });

// ======== Chapter 7: test cases
S({ id: '07-tests', batch: 'A', chapter: 7, kind: 'screen', title: 'Test cases', what: 'The 245 test cases grouped under their requirements, with type, priority, automation and last result.',
  async setup() { await go(`p/${KEY}/tests`); await source(false); await top(page.locator('tr', { hasText: 'TC-0013' }).first(), 200); },
  callouts: [
    { at: (p) => p.locator('tr', { hasText: 'REQ-008' }).first(), label: 'Grouped by requirement', note: 'Each requirement is followed by the tests that verify it.', fx: 0.2 },
    { at: (p) => p.locator('tr', { hasText: 'TC-0014' }).getByText('Boundary').first(), label: 'Type', note: 'Positive, negative, boundary or non-functional, and the layer it runs at.' },
    { at: (p) => p.locator('tr', { hasText: 'TC-0016' }).getByText('Failed last run').first(), label: 'Last result', note: 'The automation status and the latest recorded result; red means it failed.' },
    { at: (p) => p.locator('tr', { hasText: 'TC-0013' }).getByText('unconfirmed value').first(), label: 'Unconfirmed value', note: 'The test uses a value still marked "to be confirmed", so a pass proves less than it looks.' },
    { at: role('button', 'Open TC-0016'), label: 'Open', note: 'Opens the test with its steps, data and expected outcome.' },
  ] });
S({ id: '07-coverage-map', batch: 'A', chapter: 7, kind: 'screen', title: 'The coverage map', what: 'For each capability: how many requirements have stories, tests, executed tests and passing tests.',
  async setup() { await go(`p/${KEY}/tests`); await source(false); await tab('Coverage'); await top(page.getByRole('tablist').first(), 16); },
  callouts: [
    { at: (p) => p.locator('.cov-legend .cov-swatch').nth(1), label: 'Legend', note: 'The fill shows how much of each capability has stories, tests, executed tests and passing tests.' },
    { at: (p) => p.locator('.cov-row', { hasText: 'Secure Transfer and Pickup' }).locator('.cov-cap'), label: 'A capability', note: 'Capabilities and their sub-capabilities, with the number of requirements in each.', fx: 0.6 },
    { at: (p) => p.locator('.cov-grid .cov-fail').first(), label: 'Must-have failing', note: 'A must-have requirement whose latest result failed; click the cell for the fixes.' },
    { at: (p) => p.locator('.cov-grid .amber-text').first(), label: 'Passing, but unconfirmed', note: 'Its tests pass but an open question or conflict sits behind it, so it does not count as passing.' },
  ] });
S({ id: '07-test-detail', batch: 'A', chapter: 7, kind: 'screen', title: 'A test and its steps', what: 'TC-0016 opened: what it verifies, its last result, steps, test data and expected outcome.',
  async setup() { await go(`p/${KEY}/tests`); await page.getByRole('button', { name: 'Open TC-0016' }).click(); await settle(page, 700); },
  callouts: [
    { at: (p) => p.getByRole('dialog').getByText('Failed', { exact: true }), label: 'Last run', note: 'The latest recorded result for this test.' },
    { at: (p) => p.getByRole('dialog').getByText('REQ-008').first(), label: 'Verifies', note: 'The requirement and story this test proves; click to follow the thread.' },
    { at: (p) => p.getByRole('dialog').getByText('Steps', { exact: true }), label: 'Steps', note: 'Each step with its expected result.' },
    { at: (p) => p.getByRole('dialog').getByText('Test data', { exact: true }), label: 'Test data', note: 'The exact data the tester or the automated script needs.' },
    { at: (p) => p.getByRole('dialog').getByRole('button', { name: /Edit/ }), label: 'Edit', note: 'Change the test; press E.' },
  ] });

// ======== Chapter 8: documents
const DOCSEL = (block) => `[data-block-id="${block}"]`;
/** Diagrams in documents open in the diagram viewer, part shown: press Whole in each viewer inside `scope` so the whole drawing is in the picture. */
async function whole(scope) {
  const bs = scope.locator('.dv-toolbar').getByRole('button', { name: 'Whole', exact: true });
  for (let i = 0; i < await bs.count(); i++) await bs.nth(i).click().catch(() => {});
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(700);
}
async function openDoc(type) { await go(`p/${KEY}/documents/${type}`, 1200); await source(false); }
S({ id: '08-documents-library', batch: 'A', chapter: 8, kind: 'screen', title: 'The document library', what: 'The 31 generated documents in six groups, led by the technical specification.',
  async setup() { await go(`p/${KEY}/documents`); await source(false); },
  callouts: [
    { at: (p) => p.locator('.doc-group h2').first(), label: 'Groups', note: 'Specification, Design, Planning, Testing, Release and Scrum documents.' },
    { at: (p) => p.locator('.lib-card').first().locator('.lib-card-title'), label: 'A document', note: 'Click a card to open the document; each says what it contains.' },
    { at: (p) => p.locator('.lib-card').first().locator('.lib-card-meta'), label: 'Version and marks', note: 'Version, how many blocks are cited to sources and how many rest on assumptions.' },
    { at: role('button', 'Download the whole package (.zip)'), label: 'Whole package', note: 'Downloads every document in one zip file.' },
  ] });
S({ id: '08-document-open', batch: 'A', chapter: 8, kind: 'screen', title: 'An open document', what: 'The Interface Control Document open in the reader, with its contents, versions and export controls.',
  async setup() { await openDoc('icd'); await whole(page.locator('.paper')); await page.evaluate(() => document.activeElement?.blur()); },
  callouts: [
    { at: loc('nav.contents'), label: 'Contents', note: 'Click a heading to jump to it; the current section is highlighted.', fy: 0.15 },
    { at: (p) => p.locator('.paper-meta'), label: 'Version and marks', note: 'Version, date, cited blocks and assumptions for this document.' },
    { at: role('button', /^Versions/), label: 'Versions', note: 'Save a version before sharing so later edits can be compared with it.' },
    { at: role('button', 'Mark as reviewed'), label: 'Mark as reviewed', note: 'Saves a version with a note naming you as reviewer.' },
    { at: (p) => p.getByRole('button', { name: /^Export/ }), label: 'Export', note: 'Download as Word, PDF or Markdown, and some documents as Excel or draw.io.' },
  ] });
S({ id: '08-document-edit', batch: 'B', chapter: 8, kind: 'screen', title: 'Editing a block', what: 'A paragraph of the High-Level Design open for editing in place.',
  async setup() {
    await openDoc('hld');
    const b = page.locator(DOCSEL('hld:p:purpose'));
    await b.dblclick(); await settle(page, 500);
    await top(page.locator('.blk-editor'), 160);
  },
  callouts: [
    { at: loc('.blk-editor textarea'), label: 'Edit in place', note: 'Double-click a paragraph, list or table, or select it and press E.' },
    { at: (p) => p.locator('.blk-editor').getByText('Ctrl+Enter saves'), label: 'Your text is kept', note: 'Ctrl+Enter saves and Esc cancels; your text survives when the document is generated again.' },
    { at: (p) => p.locator('.blk-editor').getByRole('button', { name: /Save/ }), label: 'Save', note: 'Saves the block; it is then marked as edited by a person.' },
  ] });
S({ id: '08-document-versions', batch: 'C', chapter: 8, kind: 'screen', title: 'Document versions', what: 'The versions drawer of the High-Level Design with one saved version.',
  async setup() {
    const snaps = await (await api.get(`/api/projects/${KEY}/documents/hld/snapshots`)).json();
    if (!snaps.length) await api.post(`/api/projects/${KEY}/documents/hld/snapshots`, { data: { note: 'Sent to the Enrollment Operations Manager for comment' } });
    await openDoc('hld'); await page.getByRole('button', { name: /^Versions/ }).click(); await settle(page, 600);
  },
  callouts: [
    { at: (p) => p.locator('.versions .version.current'), label: 'Current', note: 'The live document with every edit so far.' },
    { at: (p) => p.locator('.versions .version').nth(1), label: 'A saved version', note: 'Who saved it, when, and the note they wrote.' },
    { at: (p) => p.getByRole('button', { name: 'Compare with current' }).first(), label: 'Compare', note: 'Shows every block reworded, added or removed since that version.' },
    { at: (p) => p.getByRole('button', { name: 'Save a version' }), label: 'Save a version', note: 'Keeps a copy of the document as it is now, with a note.' },
  ] });
S({ id: '08-export-menu', batch: 'B', chapter: 8, kind: 'spotlight', title: 'The export menu', what: 'The export menu of a document: Word, PDF and Markdown.',
  async setup() { await openDoc('hld'); await page.getByRole('button', { name: /^Export/ }).click(); await settle(page, 400); },
  clip: async (p) => { const v = await p.getByRole('button', { name: /^Versions/ }).boundingBox(); const a0 = await p.getByRole('button', { name: /^Export/ }).boundingBox(); const a = { ...a0, x: v.x, width: a0.x + a0.width - v.x }; const m = await p.getByRole('menu', { name: 'Export formats' }).boundingBox(); const x = Math.min(a.x, m.x), y = Math.min(a.y, m.y); return { x, y, width: Math.max(a.x + a.width, m.x + m.width) - x, height: Math.max(a.y + a.height, m.y + m.height) - y, pad: 14 }; } });

const DIAGRAMS = {
  '08-diagram-context': ['hld', 'hld:mermaid:context', 'Context diagram', 'The solution at the centre with every party it exchanges data with (High-Level Design).'],
  '08-diagram-component': ['hld', 'hld:mermaid:component-view', 'Component view', 'Components grouped by system, with their dependencies (High-Level Design).'],
  '08-diagram-flow': ['hld', 'hld:mermaid:FLW-01:overview', 'Flow overview', 'The main future-state flow at a glance, stage by stage (High-Level Design).'],
  '08-diagram-cutover': ['cutover-rollback', 'cutover-rollback:mermaid:cutover-timeline:1', 'Cutover timeline', 'The first part of the cutover sequence (Cutover and Rollback Plan).'],
  '08-diagram-rollback': ['cutover-rollback', 'cutover-rollback:mermaid:rollback-tree', 'Rollback decision tree', 'The questions that decide whether to roll back (Cutover and Rollback Plan).'],
  '08-diagram-critical-path': ['dependency-map', 'dependency-map:mermaid:critical:1', 'Critical path', 'The chain of stories that sets the earliest finish (Dependency Map).'],
};
for (const [id, [type, block, title, what]] of Object.entries(DIAGRAMS)) {
  S({ id, batch: 'A', vh: 2000, chapter: 8, kind: 'spotlight', title, what,
    async setup() { await openDoc(type); await css('.gate-slot{display:none !important}'); await page.locator(`${DOCSEL(block)} svg`).first().waitFor(); await top(page.locator(DOCSEL(block)), 10); await whole(page.locator(DOCSEL(block))); await settle(page, 400); },
    clip: async (p) => boxOf(p.locator(DOCSEL(block)), 6) });
}
const THUMBS = {
  'hld': ['hld:mermaid:component-view', 'High-Level Design'],
  'process-flows': ['process-flows:mermaid:FLW-01:stage1', 'Process Flows'],
  'dependency-map': ['dependency-map:mermaid:components:overview', 'Dependency Map'],
  'sprint-plan': ['sprint-plan:mermaid:timeline:1', 'Sprint Plan'],
  'release-plan': ['release-plan:mermaid:timeline', 'Release Plan'],
  'raci': [null, 'RACI Matrix'],
  'rtm': [null, 'Requirements Traceability Matrix'],
  'data-dictionary': [null, 'Data Dictionary'],
};
for (const [type, [block, title]] of Object.entries(THUMBS)) {
  S({ id: `08-thumb-${type}`, batch: 'A', vh: 1400, chapter: 8, kind: 'thumb', title, what: `A page of the generated ${title}.`,
    async setup() {
      await openDoc(type);
      if (!block) await page.locator('.paper table').first().evaluate(() => { const ts = [...document.querySelectorAll('.paper table')]; ts.sort((a, b) => b.querySelectorAll('th').length - a.querySelectorAll('th').length); const t = ts[0].closest('[data-block-id]') ?? ts[0]; t.setAttribute('data-thumb-pick', '1'); });
      const target = block ? page.locator(DOCSEL(block)) : page.locator('[data-thumb-pick]');
      if (block) await page.locator(`${DOCSEL(block)} svg`).first().waitFor();
      await target.evaluate((el) => el.setAttribute('data-thumb-top', '1'));
      await top(page.locator('[data-thumb-top]'), 40); if (block) await whole(page.locator(DOCSEL(block))); await settle(page, 400);
    },
    clip: async (p) => { const t = await p.locator('[data-thumb-top]').boundingBox(); const x = t.x - 24, w = t.width + 48; const y = t.y - 6; return { x, y, width: w, height: Math.min(p.viewportSize().height - y, Math.round(w * 0.71)), pad: 0 }; } });
}

// ======== Chapter 9: plan
S({ id: '09-plan-sprints', batch: 'A', chapter: 9, kind: 'screen', title: 'Sprints', what: 'The backlog packed into 18 sprints of 10 working days, with points per sprint.',
  async setup() { await go(`p/${KEY}/plan`); await source(false); },
  callouts: [
    { at: txt('of 176 stories in'), label: 'Plan at a glance', note: 'Stories placed, story points planned, number of sprints, the go-live date and the critical path.' },
    { at: role('button', 'Sprint settings'), label: 'Sprint settings', note: 'Change sprint length, capacity, velocity or start date and the plan is redrawn.' },
    { at: (p) => p.getByRole('tab', { name: 'Sprints' }), label: 'Plan tabs', note: 'Sprints, release, dependencies, who waits on whom, long poles, review gates and more.' },
    { at: txt('Sprint 1'), label: 'A sprint', note: 'Its dates, its load against capacity and the stories in dependency order.' },
    { at: txt('2 of its 10 working days are holidays'), label: 'Holidays counted', note: 'Holidays lower that sprint\'s capacity, and the reason is written out.' },
  ] });
S({ id: '09-plan-critical-path', batch: 'A', chapter: 9, kind: 'screen', title: 'Critical path', what: 'The Dependencies tab: the sentence that names what sets go-live, and the critical path across sprints.',
  async setup() { await go(`p/${KEY}/plan`); await source(false); await tab('Dependencies'); await top(page.getByRole('tablist').first(), 16); },
  callouts: [
    { at: txt('is set by STO-130'), label: 'What sets go-live', note: 'One sentence names the story that sets the go-live date and the chain it ends.' },
    { at: (p) => p.getByPlaceholder(/Find a story/), label: 'Find a story', note: 'Find any story to see its own chain of dependencies.' },
    { at: role('button', 'Play the path'), label: 'Play the path', note: 'Steps through the chain one story at a time; the arrows choose another chain.' },
    { at: (p) => p.getByText('The critical path', { exact: true }), label: 'The critical path', note: 'The stories with no slack, sprint by sprint; each waits for the one on its left.' },
    { at: (p) => p.getByRole('button', { name: /^Slip STO-/ }).first(), label: 'Try a slip', note: 'Slip one sprint or Pull in one tries the change on screen, without saving it, and shows whether go-live moves.' },
  ] });
S({ id: '09-plan-raid', batch: 'A', chapter: 9, kind: 'screen', title: 'RAID log', what: 'Risks, assumptions, issues and dependencies with probability, impact, mitigation and owner.',
  async setup() { await go(`p/${KEY}/plan`); await source(false); await tab(/^RAID/); await top(page.getByRole('tablist').first(), 16); },
  callouts: [
    { at: (p) => p.getByRole('tab', { name: /^RAID/ }), label: 'RAID', note: 'Risks, assumptions, issues and dependencies raised by the quality gate and design stages.' },
    { at: (p) => p.getByRole('radio', { name: /^Risks/ }), label: 'Show', note: 'Show every entry, or only risks, assumptions, issues or dependencies.' },
    { at: (p) => p.locator('main th', { hasText: 'Probability' }), label: 'Probability and impact', note: 'Each entry is rated for probability and impact; the list starts with the highest impact.' },
    { at: (p) => p.getByRole('button', { name: /^Edit / }).first(), label: 'Edit', note: 'Select the pencil, or a row and press E, to change probability, impact, owner and mitigation.' },
  ] });

// ======== Chapter 10: jira (needs --jira <port> with the bundled fake Jira)
async function jiraSite() {
  if (!jiraPort) throw new Error('start the fake Jira and pass --jira <port>');
  const r = await api.put('/api/jira/site', { data: { site: `http://127.0.0.1:${jiraPort}`, email: 'delivery.lead@example.test', token: 'fake-token' } });
  if (!r.ok()) throw new Error('could not set the Jira site');
}
S({ id: '10-jira-connection', batch: 'J', chapter: 10, kind: 'screen', title: 'Jira connection', what: 'Settings, Jira connection: the site address, account and token (shown only as saved).',
  async setup() { await jiraSite(); await go('settings/jira'); await top(page.getByRole('heading', { name: 'Site and account' }), 8); },
  callouts: [
    { at: (p) => p.getByRole('heading', { name: 'Site and account' }), label: 'Site and account', note: 'The Jira site address and the account Document Forge signs in as.' },
    { at: (p) => p.getByRole('heading', { name: 'Jira API token' }), label: 'API token', note: 'Saved encrypted on this computer and never shown again.' },
    { at: role('button', 'Test the connection'), label: 'Test the connection', note: 'Signs in to Jira and reports who it signed in as.' },
  ] });
S({ id: '10-jira-dry-run', batch: 'J', chapter: 10, kind: 'screen', title: 'Jira dry run', what: 'A dry run against a test Jira: what would be created and updated, before anything is pushed.',
  async setup() {
    await jiraSite(); await go(`p/${KEY}/jira`); await source(false); await tab('Push to Jira');
    await page.getByRole('button', { name: 'Test the connection' }).click(); await page.getByText('Signed in as').first().waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: 'Run a dry run' }).click(); await page.locator('.dry-stats').first().waitFor({ timeout: 60000 }); await settle(page, 800);
    await css(HIDE_TOASTS); await top(page.getByRole('heading', { name: 'Dry run' }), 20);
  },
  callouts: [
    { at: role('heading', 'Dry run'), label: 'Dry run', note: 'Reads Jira and works out every change; nothing is written.' },
    { at: (p) => p.locator('.dry-stats').first(), label: 'Dry run counts', note: 'How many issues would be created, updated or left alone, and when this dry run expires.' },
    { at: txt('Nothing has been written to Jira'), label: 'Where and when', note: 'The site the dry run read and the time it ran.' },
    { at: (p) => p.getByRole('button', { name: /^Push \d+ changes? to Jira/ }), label: 'Push', note: 'Pushes the changes after a confirmation; only authors and admins can push.' },
  ] });
S({ id: '10-jira-csv', batch: 'A', chapter: 10, kind: 'screen', title: 'CSV export', what: 'The Export file tab: the check, then a CSV or Excel file for Jira\'s own importer.',
  async setup() { await go(`p/${KEY}/jira`); await source(false); await top(page.getByRole('heading', { name: '1. Check' }), 16); },
  callouts: [
    { at: (p) => p.getByRole('heading', { name: '1. Check' }), label: 'Check', note: 'Lists every warning before you download, grouped, with the item ids as links.' },
    { at: txt('Passes with'), label: 'Result of the check', note: 'Amber when there are warnings; each one says what it changes in Jira.' },
    { at: (p) => p.getByText('Document Forge address', { exact: true }), label: 'Trace links', note: 'Give the address people open Document Forge at, so each issue links back to its trace; leave it empty for no link.' },
  ] });

// ======== Chapter 11: automation
S({ id: '11-automation', batch: 'A', chapter: 11, kind: 'screen', title: 'Generated test project', what: 'The Playwright and Cucumber project generated from the test cases: counts by state and the file list.',
  async setup() { await go(`p/${KEY}/automation`); await source(false); },
  callouts: [
    { at: txt('complete and runnable'), label: 'Counts by state', note: 'How many tests run as they are and what the rest still need; click a count to show only those files.' },
    { at: role('button', 'Download project (.zip)'), label: 'Download', note: 'Downloads the whole project as a zip, ready to unpack and run.' },
    { at: txt('233 files'), label: 'File list', note: 'Every generated file; the dot shows whether it is complete or what it needs.' },
    { at: txt('A person must supply'), label: 'What is missing', note: 'Says exactly what a person has to supply before this test can run.' },
  ] });
S({ id: '11-automation-file', batch: 'A', chapter: 11, kind: 'screen', title: 'A generated file', what: 'A complete, runnable test file with the test case it covers.',
  async setup() {
    await go(`p/${KEY}/automation`); await source(false);
    await page.getByRole('button', { name: /complete and runnable/ }).first().click(); await settle(page, 600);
    await page.locator('button', { hasText: /\.spec\.ts|\.feature/ }).filter({ visible: true }).first().click(); await settle(page, 600);
  },
  callouts: [
    { at: (p) => p.locator('.viewer-path'), label: 'The file', note: 'Its path in the generated project.' },
    { at: (p) => p.locator('.viewer-head .mword'), label: 'State', note: 'Complete, or what the file still needs before it can run.' },
    { at: (p) => p.locator('.viewer .supply'), label: 'What it needs', note: 'Says whether the file runs as generated or what a person must supply.', fx: 0.2 },
    { at: (p) => p.locator('.viewer-tests .eyebrow'), label: 'Covers', note: 'The test case this file was generated from.' },
  ] });

// ======== Chapter 12: test progress
S({ id: '12-progress-dashboard', batch: 'A', chapter: 12, kind: 'screen', title: 'Test progress dashboard', what: 'The test progress dashboard: the readiness verdict for the reference run and its exit criteria.',
  async setup() { await go(`p/${KEY}/progress`); await source(false); },
  callouts: [
    { at: txt('shipped reference run'), label: 'Reference run', note: 'The sample ships recorded results; your own project shows your runs.' },
    { at: loc('#verdict-sentence'), label: 'Can we ship?', note: 'One sentence answers whether the release is ready, and why not.' },
    { at: (p) => p.getByRole('button', { name: /^Tests executed/ }), label: 'Exit criteria', note: 'Each criterion with a tick, a cross or an amber caution; point at one to see its evidence.' },
    { at: role('button', 'Record results'), label: 'Record results', note: 'Upload report files or enter manual and UAT results.' },
  ] });
S({ id: '12-progress-verdict', batch: 'A', chapter: 12, kind: 'spotlight', title: 'Verdict and exit criteria', what: 'The readiness verdict with each exit criterion and the cautions behind it.',
  async setup() { await go(`p/${KEY}/progress`); await source(false); await top(page.getByText('Can we ship?').first(), 16); },
  clip: async (p) => { const a = await p.getByText('Can we ship?').first().boundingBox(); const b = await p.getByText('tests have not run').first().boundingBox(); const v = await p.locator('#verdict-sentence').locator('..').boundingBox(); return { x: a.x, y: a.y, width: Math.max(v.x + v.width - a.x, b.x + b.width - a.x), height: b.y + b.height - a.y, pad: 16 }; } });
S({ id: '12-progress-runs', batch: 'A', chapter: 12, kind: 'screen', title: 'Test runs', what: 'The twelve recorded runs with pass and fail counts per run.',
  async setup() { await go(`p/${KEY}/progress`); await source(false); await tab(/^Runs/); await top(page.locator('h3.chart-title', { hasText: 'Test burn-up' }), 20); },
  callouts: [
    { at: (p) => p.locator('h3.chart-title', { hasText: 'Test burn-up' }), label: 'Test burn-up', note: 'Tests planned, executed and passed over time.' },
    { at: (p) => p.getByRole('tab', { name: /^Runs/ }), label: 'Runs', note: 'Every uploaded or recorded run, newest first.' },
    { at: (p) => p.locator('main button.linkish').first(), label: 'A run', note: 'Click a run to see each of its results, failures first.' },
    { at: (p) => p.locator('main .red-text').first(), label: 'Failed', note: 'Passed, failed, blocked and unmatched counts for the run; unmatched results carried no test case id.' },
  ] });
S({ id: '12-progress-record', batch: 'B', chapter: 12, kind: 'spotlight', title: 'Record a result', what: 'The Record results tab: upload report files, or mark manual and UAT tests as passed, failed or blocked.',
  async setup() {
    await go(`p/${KEY}/progress`); await source(false); await tab('Record results');
    await top(page.getByRole('heading', { name: 'Upload reports' }), 16);
    const g = page.getByRole('grid', { name: 'Manual and UAT results' });
    await g.getByRole('button', { name: 'Pass' }).nth(0).click();
    await g.getByRole('button', { name: 'Pass' }).nth(1).click();
    await g.getByRole('button', { name: 'Fail' }).nth(2).click();
    await settle(page, 400);
  },
  clip: async (p) => { const a = await p.getByRole('heading', { name: 'Upload reports' }).boundingBox(); const g = await p.getByRole('grid', { name: 'Manual and UAT results' }).boundingBox(); return { x: g.x, y: a.y, width: g.width, height: Math.min(VH - 40, g.y + 230) - a.y, pad: 14 }; } });
S({ id: '12-progress-defects', batch: 'A', chapter: 12, kind: 'screen', title: 'Failures and defects', what: 'Failed tests from recent runs with their error, each with a button to raise a defect.',
  async setup() { await go(`p/${KEY}/progress`); await source(false); await tab(/Failures and defects/); await top(page.getByRole('tablist').first(), 16); },
  callouts: [
    { at: (p) => p.getByRole('tab', { name: /Failures and defects/ }), label: 'Failures', note: 'Failed tests and open defects together.' },
    { at: txt('TC-0016'), label: 'A failed test', note: 'Select it to see its requirement and the source sentence behind it.' },
    { at: (p) => p.getByRole('button', { name: /Raise defect/ }).first(), label: 'Raise defect', note: 'Drafts a defect from the failure; until one is raised the failure counts as an open defect.' },
  ] });

// ======== Chapter 13: the thread
async function traceOnFailedTest() {
  await go(`p/${KEY}/tests`); await source(true);
  await page.locator('tr[data-trace-id="TC-0016"]').locator('td').nth(1).click(); await settle(page, 900);
  await css(HIDE_TOASTS);
}
S({ id: '13-trace-strip', batch: 'A', chapter: 13, kind: 'spotlight', title: 'The trace strip', what: 'The trace of failed test TC-0016 as a strip: source sentence, requirement, story, component, test and Jira.',
  async setup() { await traceOnFailedTest(); await source(false); await settle(page, 500); },
  clip: async (p) => boxOf(trace(p), 0),
  callouts: [
    { at: (p) => trace(p).getByRole('list', { name: 'Source sentence' }).locator('.chip').first(), label: 'Source sentence', note: 'Where it all starts: the sentence in the BRD.' },
    { at: (p) => trace(p).getByRole('list', { name: 'Requirement' }).locator('.chip').first(), label: 'Requirement', note: 'The obligation drawn from that sentence.' },
    { at: (p) => trace(p).getByRole('list', { name: 'Test' }).locator('.chip').first(), label: 'Test', note: 'The focused test, with its latest result.' },
    { at: (p) => trace(p).getByRole('button', { name: /Expand the trace/ }), label: 'Expand', note: 'Shows every card; press X.' },
  ] });
S({ id: '13-trace-expanded', batch: 'A', chapter: 13, kind: 'screen', title: 'The trace expanded', what: 'The trace of TC-0016 made taller, showing every linked card in each column.',
  async setup() { await traceOnFailedTest(); await trace(page).getByRole('button', { name: /Expand the trace/ }).click(); await settle(page, 800); },
  callouts: [
    { at: (p) => trace(p).locator('.lineage-head'), label: 'Focused item', note: 'The item the trace is drawn for; Esc closes it.', fx: 0.1 },
    { at: (p) => trace(p).getByRole('list', { name: 'Source sentence' }), label: 'Sources', note: 'Every sentence the chain rests on.', fy: 0.2 },
    { at: (p) => trace(p).getByRole('list', { name: 'Story' }), label: 'Stories', note: 'The stories that deliver the requirement.', fy: 0.2 },
    { at: (p) => trace(p).getByRole('button', { name: 'Full screen trace' }), label: 'Full screen', note: 'Gives the trace the whole screen; press Shift+X.' },
    { at: loc('.sent.cited'), label: 'Cited in the source', note: 'The source panel underlines the sentence the chain starts from.' },
  ] });
S({ id: '13-trace-full', batch: 'A', chapter: 13, kind: 'spotlight', title: 'The trace full screen', what: 'The trace of TC-0016 full screen: from the failed test back to the sentence in the BRD.',
  async setup() { await traceOnFailedTest(); await trace(page).getByRole('button', { name: 'Full screen trace' }).click(); await settle(page, 900); },
  clip: async (p) => { const r = await trace(p).boundingBox(); const bottom = await trace(p).locator('.chip').evaluateAll((els) => Math.max(...els.map((e) => e.getBoundingClientRect().bottom))); return { x: r.x, y: r.y, width: r.width, height: bottom + 40 - r.y, pad: 0 }; },
  callouts: [
    { at: (p) => trace(p).getByRole('list', { name: 'Source sentence' }).locator('.chip').first(), label: 'Source sentence', note: 'Click a sentence to show it in the source panel.' },
    { at: (p) => trace(p).getByRole('list', { name: 'Requirement' }).locator('.chip').first(), label: 'Requirement', note: 'Click any card to open it in its own stage.' },
    { at: (p) => trace(p).getByRole('list', { name: 'Test' }).locator('.chip').first(), label: 'The failed test', note: 'The test that started the trace.' },
    { at: (p) => trace(p).getByRole('button', { name: /Remove TC-0016/ }), label: 'Remove', note: 'Removes the focused item after a preview of what depends on it.' },
    { at: (p) => trace(p).getByRole('button', { name: 'Exit full screen' }), label: 'Exit full screen', note: 'Back to the screen you were on; Esc does the same.' },
  ] });
async function openQuestionId() {
  const qs = await (await api.get(`/api/projects/${KEY}/nodes?kind=question`)).json();
  return qs.filter((q) => !q.data.answer && !q.assumption).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))[0]?.id
    ?? qs.filter((q) => !q.data.answer).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))[0]?.id;
}
S({ id: '13-trace-answer', provider: 'claude', vh: 1120, batch: 'B', chapter: 13, kind: 'spotlight', title: 'Answering a question in the trace', what: 'An open question focused in the trace, with its answer typed into the form inside the trace (not saved).',
  async setup() {
    const id = await openQuestionId(); if (!id) throw new Error('no open question');
    this.qid = id;
    await go(`p/${KEY}/quality`); await source(true); await tab(/Open questions/);
    await page.locator('li.question').filter({ has: page.locator('.q-head > .id', { hasText: new RegExp(`^${id}$`) }) }).locator('.q-text').click(); await settle(page, 800);
    await trace(page).getByRole('button', { name: /Expand the trace/ }).click(); await settle(page, 600);
    await trace(page).getByLabel(`Answer to ${id}`).fill('The Enrollment Operations Manager approves them within 5 business days; declined additions go back to the employer group.');
    await css(HIDE_TOASTS);
  },
  clip: async (p) => boxOf(trace(p), 0),
  callouts: [
    { at: (p) => trace(p).locator('.lineage-answer .la-q'), label: 'The question', note: 'The open question, the role it is addressed to and why it matters.' },
    { at: (p) => trace(p).locator('.lineage-answer textarea'), label: 'Answer here', note: 'Type the answer without leaving the trace.' },
    { at: (p) => trace(p).getByRole('button', { name: 'Save answer' }), label: 'Save answer', note: 'Saves it; the requirements and items that depend on it update.' },
    { at: (p) => trace(p).getByRole('list', { name: 'Requirement' }), label: 'What it affects', note: 'The requirements this question blocks.', fy: 0.06 },
  ] });
S({ id: '13-trace-popped', provider: 'claude', batch: 'F', chapter: 13, kind: 'screen', title: 'The chart popped out', what: 'The trace chart of an open question popped out over the whole window, with the typed answer kept behind it.',
  async setup() {
    const id = await openQuestionId(); if (!id) throw new Error('no open question');
    await go(`p/${KEY}/quality`); await source(true); await tab(/Open questions/);
    await page.locator('li.question').filter({ has: page.locator('.q-head > .id', { hasText: new RegExp(`^${id}$`) }) }).locator('.q-text').click(); await settle(page, 800);
    await trace(page).getByRole('button', { name: /Expand the trace/ }).click(); await settle(page, 600);
    await trace(page).getByLabel(`Answer to ${id}`).fill('The Enrollment Operations Manager approves them within 5 business days.');
    await trace(page).getByRole('button', { name: 'Pop out flow chart' }).click(); await settle(page, 900); await css(HIDE_TOASTS);
  },
  callouts: [
    { at: (p) => trace(p).getByRole('button', { name: 'Back to the question' }), label: 'Back to the question', note: 'Or press Esc. The answer you typed is still there.' },
    { at: (p) => trace(p).getByRole('list', { name: 'Requirement' }), label: 'The whole chain', note: 'Every card the question touches, with room to read them.', fy: 0.1 },
    { at: (p) => trace(p).locator('.lineage-col').first(), label: 'Where it starts', note: 'The source sentences behind the requirements.', fy: 0.1 },
  ] });

// ======== Chapter 14: change, remove, restore
async function removableReq() {
  const reqs = (await (await api.get(`/api/projects/${KEY}/nodes?kind=requirement`)).json()).map((r) => r.id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const id of reqs) {
    const imp = await (await api.get(`/api/projects/${KEY}/nodes/${id}/removal`)).json();
    if (imp.dependents?.some((d) => d.kind === 'backlog' && d.soleSupport) && imp.dependents.length >= 4) return id;
  }
  throw new Error('no requirement with linked items');
}
async function openRemove() {
  const id = await removableReq();
  await go(`p/${KEY}/understand`); await source(false);
  await page.getByLabel('Filter requirements').fill(id); await settle(page, 400);
  await page.getByRole('button', { name: `Remove ${id}` }).click(); await settle(page, 700);
  return id;
}
S({ id: '14-remove-dialog', batch: 'B', chapter: 14, kind: 'spotlight', title: 'The Remove dialog', what: 'Removing a requirement: a preview of every linked item, with the ones drawn only from it ticked.',
  async setup() { this.rid = await openRemove(); },
  async teardown() { await page.keyboard.press('Escape').catch(() => {}); },
  clip: async (p) => boxOf(p.getByRole('dialog').first(), 12),
  callouts: [
    { at: (p) => p.getByRole('dialog').getByRole('checkbox').first(), label: 'Linked items', note: 'Items drawn only from this requirement are ticked to go with it; untick any you want to keep.' },
    { at: (p) => p.getByRole('dialog').getByRole('button', { name: /^Remove 1 requirement/ }), label: 'Confirm', note: 'The button says exactly how many items will be removed.' },
    { at: (p) => p.getByRole('dialog').getByRole('button', { name: 'Cancel' }), label: 'Cancel', note: 'Nothing is removed until you confirm, and removed items can be restored later.' },
  ] });
S({ id: '14-removed-items', batch: 'C', chapter: 14, kind: 'screen', title: 'Removed items', what: 'Governance, Removed items: what was removed, by whom and when, with Restore.',
  async setup() {
    const id = await openRemove();
    await page.getByRole('dialog').getByRole('button', { name: /^Remove 1 requirement/ }).click(); await settle(page, 1200);
    await go(`p/${KEY}/governance?tab=removed`); await source(false); await css(HIDE_TOASTS);
    this.rid = id;
  },
  async teardown() {
    // put it back so later shots see the whole sample
    await page.getByRole('button', { name: `Restore ${this.rid}` }).click();
    await page.getByRole('dialog', { name: `Restore ${this.rid}` }).getByRole('button', { name: new RegExp(`^Restore ${this.rid}`) }).click();
    await settle(page, 1000);
  },
  callouts: [
    { at: (p) => p.getByRole('tab', { name: /Removed items/ }), label: 'Removed items', note: 'Everything removed in this project, newest first.' },
    { at: (p) => p.getByPlaceholder('Filter by id, title or reason'), label: 'Filter', note: 'Narrow the list by kind, id, title or the reason given.' },
    { at: (p) => p.locator('main th', { hasText: 'Removed by' }), label: 'Who and when', note: 'Who removed each item, when, and the reason they gave.' },
    { at: (p) => p.locator('main th', { hasText: 'Removed with' }), label: 'Removed with', note: 'The linked items that went with it in the same removal.' },
    { at: (p) => p.getByRole('button', { name: /^Restore REQ-/ }).first(), label: 'Restore', note: 'Brings the item back with the linked items removed with it, after a preview.' },
  ] });

S({ id: '14-change-upload', batch: 'V', chapter: 14, kind: 'screen', title: 'Uploading a new version', what: 'The Change screen before a new version: drop the changed BRD, or use the sample\'s version 2.',
  async setup() { await go(`p/${KEY}/change`); await source(false); },
  callouts: [
    { at: role('button', 'Choose a file'), label: 'New version', note: 'Drop the changed BRD; it is compared sentence by sentence with the current version.' },
    { at: role('button', "Use the sample's version 2"), label: "Sample's version 2", note: 'The sample ships a second version of its BRD so you can see a change ripple.' },
    { at: txt('nothing downstream changes until someone approves'), label: 'Nothing changes yet', note: 'Downstream items change only after a person approves the ripple.' },
  ] });
S({ id: '14-change-ripples', batch: 'V', chapter: 14, kind: 'screen', title: 'Ripples of a change', what: 'Version 2 of the BRD compared with version 1, waiting for approval: what changed in the document, which requirements change, and what goes stale downstream.',
  async setup() {
    await api.put('/api/settings/provider', { data: { active: 'mock' } });
    await go(`p/${KEY}/change`); await source(false);
    if (await page.getByRole('button', { name: "Use the sample's version 2" }).count()) { await page.getByRole('button', { name: "Use the sample's version 2" }).click(); }
    await page.getByRole('button', { name: 'Approve the ripple' }).waitFor({ timeout: 60000 }); await settle(page, 800); await css(HIDE_TOASTS);
    await top(page.locator('#rp-doc'), 12);
  },
  callouts: [
    { at: loc('#rp-doc'), label: 'In the document', note: 'Sentences changed, added and removed, with the old and new wording marked.' },
    { at: loc('#rp-req'), label: 'Requirement changes', note: 'Each requirement the change rewords, adds or removes, and what is linked to it now.' },
    { at: loc('#rp-stale'), label: 'Goes stale downstream', note: 'Every item that rests on a changed requirement, with the reason it went stale.' },
    { at: role('button', 'Approve the ripple'), label: 'Approve the ripple', note: 'Marks the affected items stale; nothing is regenerated yet.' },
  ] });
S({ id: '14-change-stale', batch: 'V', chapter: 14, kind: 'screen', title: 'Regenerate only what is stale', what: 'After the ripple is approved: each stage holds its stale items and re-drafts only those, one stage at a time.',
  async setup() {
    await go(`p/${KEY}/change`); await source(false);
    if (await page.getByRole('button', { name: 'Approve the ripple' }).count()) { await page.getByRole('button', { name: 'Approve the ripple' }).click(); }
    await go(`p/${KEY}/documents`); await go(`p/${KEY}/change`);
    await page.getByRole('button', { name: 'Regenerate only what is stale' }).waitFor({ timeout: 60000 }); await page.getByText('Check by hand', { exact: true }).first().waitFor({ timeout: 30000 }); await settle(page, 800); await css(HIDE_TOASTS);
    await top(page.getByRole('heading', { name: 'Regenerate only what is stale' }), 24);
  },
  callouts: [
    { at: txt('11 stale items, 3 new'), label: 'Stale items', note: 'How many items in that stage went stale and how many are new.' },
    { at: (p) => p.locator('main').getByText('Stale, waiting').first(), label: 'Waiting', note: 'Nothing is re-drafted until you start it; edits made by a person are kept and new text waits beside them as a proposal.' },
    { at: role('button', 'Regenerate only what is stale'), label: 'Start', note: 'Runs the first stage with stale items; you approve it before the next one runs.' },
    { at: (p) => p.getByText('Check by hand', { exact: true }).first(), label: 'Check by hand', note: 'Items the regeneration did not change but that may still state an old value; open each and confirm it.', fx: 1.3 },
    { at: loc('nav.rail'), label: 'Stale marks', note: 'The rail marks the stages that now hold stale items.', fx: 0.85, fy: 0.3 },
  ] });

// ======== Chapter 15: governance and settings
S({ id: '15-governance-audit', batch: 'A', chapter: 15, kind: 'screen', title: 'Audit log', what: 'Every action by a person or an agent, filterable by person, action and stage.',
  async setup() { await go(`p/${KEY}/governance`); await source(false); },
  callouts: [
    { at: (p) => p.getByRole('tab', { name: 'Audit log' }), label: 'Governance tabs', note: 'Audit log, removed items, agent cards, evaluation set, regeneration proposals and the scrub report.' },
    { at: (p) => p.getByRole('combobox').first(), label: 'Filters', note: 'Narrow the log by person, action or stage.' },
    { at: txt('generated by a model'), label: 'Entry count', note: 'How many entries match and how many were generated by a model.' },
    { at: (p) => p.locator('tbody tr').first(), label: 'An entry', note: 'When, who, what happened and in which stage.', fx: 0.3 },
  ] });
S({ id: '15-governance-agents', batch: 'A', chapter: 15, kind: 'screen', title: 'Agent cards', what: 'One card per stage agent: what it reads and produces, the prompt version and the human gate.',
  async setup() { await go(`p/${KEY}/governance`); await source(false); await tab('Agent cards'); },
  callouts: [
    { at: txt('Intake reader'), label: 'An agent', note: 'What the agent does and which role it supports.' },
    { at: (p) => p.getByText('Reads', { exact: true }).first(), label: 'Reads and produces', note: 'Its inputs and outputs, so you know what it can and cannot see.' },
    { at: (p) => p.getByText('Human gate.').first(), label: 'Human gate', note: 'The approval a person must give before the next stage starts.' },
    { at: role('button', 'Export all as JSON'), label: 'Export', note: 'Downloads every card to reuse on another project.' },
  ] });
S({ id: '15-governance-evals', batch: 'A', chapter: 15, kind: 'screen', title: 'Evaluation set', what: 'The fixed evaluation set the prompts are scored against.',
  async setup() { await go(`p/${KEY}/governance`); await source(false); await tab('Evaluation set'); },
  callouts: [
    { at: (p) => p.getByRole('tab', { name: 'Evaluation set' }), label: 'Evaluation set', note: 'A fixed set of cases the current results are scored against.' },
    { at: role('button', 'Run the evaluation set'), label: 'Run it', note: 'Scores the current project against the fixed cases without calling the model; only an admin can run it.' },
    { at: (p) => p.locator('.eval-case b').first(), label: 'A case', note: 'What the case checks, the stage it belongs to, its score and notes.' },
    { at: (p) => p.locator('main th', { hasText: 'Score' }), label: 'Score', note: 'Each case shows its latest score and the change from the run before.' },
  ] });
S({ id: '15-settings-users', batch: 'A', chapter: 15, kind: 'screen', title: 'Users and roles', what: 'The four accounts with their roles, and the table of what each role can do.',
  async setup() { await go('settings/users'); await css('.callout.amber{display:none !important}'); }, // never show which accounts keep a first-run password
  callouts: [
    { at: role('button', 'Add user'), label: 'Add user', note: 'Creates an account with a role; the person chooses their own password at first sign-in.' },
    { at: (p) => p.getByRole('button', { name: 'Disable' }).first(), label: 'Disable', note: 'Stops an account signing in; the last active admin cannot be disabled.' },
    { at: (p) => p.getByRole('heading', { name: 'What each role can do' }), label: 'Roles', note: 'Admin, author, reviewer and viewer, and what each may do.' },
  ] });
S({ id: '15-settings-provider', provider: 'claude', batch: 'A', chapter: 15, kind: 'screen', title: 'Provider settings', what: 'Settings, Model provider: which model drafts the stages, and how it is reached.',
  async setup() { await go('settings/provider'); },
  callouts: [
    { at: txt('Users and roles'), label: 'Settings sections', note: 'Model provider, users and roles, the Jira connection, and about and network.' },
    { at: txt('Claude (local CLI)'), label: 'Claude', note: 'Uses the Claude command already signed in on this computer, so no key is stored here.' },
    { at: txt('OpenAI-compatible endpoint'), label: 'Other endpoint', note: 'An OpenAI-compatible or Azure OpenAI endpoint for an enterprise model.' },
    { at: txt('Recorded replay (offline)'), label: 'Recorded replay', note: 'Replays recorded outputs; no model is called and nothing leaves the computer.' },
  ] });

// ======== Added 18 Dec 2026: the features that arrived after the first edition.
// Batch N reads or opens only; batch M changes data (bring in a transcript, refresh documents). Run M after C and before V.
const gateOff = () => css('.gate-slot{display:none !important}');
const flowCard = () => page.locator('section.flow-card').first();
async function flows() { await design(/^Flows/); await gateOff(); await page.locator('.pin-layer .pin').first().waitFor(); }

S({ id: '01-home', batch: 'N', chapter: 1, kind: 'screen', title: 'Your home page', what: 'The home page of one role: what waits on it, most urgent first, with the reason and a link to act.',
  async setup() { await go(`p/${KEY}/home`); await source(false); await page.locator('.rh-chip', { hasText: /^Enrollment Operations Manager/ }).click(); await settle(page, 900); },
  callouts: [
    { at: loc('.rh-headline'), label: 'Where you stand', note: 'One line on how much waits for your role.', fx: 0.1 },
    { at: (p) => p.locator('.rh-item').first(), label: 'Waiting on you', note: 'Questions, approvals and checks for your role, urgent ones first, each with why it is yours and a link to act.', fx: 0.4 },
    { at: (p) => p.getByRole('button', { name: /Change role/ }).first(), label: 'Change role', note: 'Roles come from the project, never from names. The browser remembers yours.' },
  ] });
S({ id: '01-storyboard', batch: 'N', chapter: 1, kind: 'screen', title: 'The storyboard', what: 'The storyboard at the Design frame: owner, agent, what went in, what came out and the human gate.',
  async setup() { await go(`p/${KEY}/storyboard`); await source(false); await page.locator('.sb-strip').focus(); for (let i = 0; i < 4; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(350); } await page.waitForTimeout(700); await css('.sb-strip{outline:none !important;box-shadow:none !important}'); },
  callouts: [
    { at: role('button', 'Play'), label: 'Play', note: 'Moves on every 6 seconds; arrow keys step and Space pauses.' },
    { at: (p) => p.locator('.sb-frame.current .sb-examples'), label: 'Real examples', note: 'Every count and example comes from this project.', fx: 0.9, fy: 0.12 },
    { at: (p) => p.locator('.sb-frame.current .sb-gate'), label: 'Human gate', note: 'Who must approve the stage, and who did.', fx: 0.6 },
    { at: txt('Download slides (PowerPoint)'), label: 'Download', note: 'The same frames as a 12-slide deck or a PDF.' },
  ] });

S({ id: '04-share', batch: 'N', chapter: 4, kind: 'screen', title: 'Share', what: 'Share, Prepare a pack: one card per kind of pack, with a row for each role or party.',
  async setup() { await go(`p/${KEY}/share`); await source(false); },
  callouts: [
    { at: (p) => p.locator('.share-offer').first().locator('.card-head'), label: 'Everything for one person', note: 'One document per role with all its questions, assumptions and decisions. Usually the one to send.', fx: 0.6 },
    { at: (p) => p.locator('.share-offer button', { hasText: 'Review pack' }).first(), label: 'Review pack', note: 'Opens it exactly as it will be sent; edit any wording before you save.' },
    { at: (p) => p.getByRole('tab', { name: /^Packs/ }), label: 'Packs', note: 'Saved packs: download, copy the email, import the reply.' },
  ] });
S({ id: '04-share-review', batch: 'N', chapter: 4, kind: 'screen', title: 'Reviewing a pack', what: 'The combined pack for one role, laid out as it will be sent.',
  async setup() { await go(`p/${KEY}/share`); await source(false); await page.locator('.share-offer button', { hasText: 'Review pack' }).first().click(); await settle(page, 1200); },
  callouts: [
    { at: loc('.dv-toc'), label: 'Sections', note: 'Jump to a part of the pack.', fy: 0.2 },
    { at: (p) => p.locator('.pe-text.editable').first(), label: 'Edit in place', note: 'Click any wording to change it. Item ids and answer spaces stay locked so a reply can be matched.', fx: 0.85 },
    { at: (p) => p.getByRole('button', { name: /Save and download Word|Save pack/ }).first(), label: 'Save and download', note: 'Nothing is saved or sent until you choose to. The app never sends email.' },
  ] });

S({ id: '05-pins', batch: 'F', chapter: 5, kind: 'screen', title: 'Impact pins on a flow', what: 'A future-state flow with numbered pins on its steps, teal where every item has a source sentence and amber where one does not.',
  async setup() { await openFlow(); await page.locator('.pin-layer .pin[data-pin-n="1"]').first().waitFor(); await top(page.locator('section.flow-card .pin-head'), 14); },
  callouts: [
    { at: (p) => p.locator('section.flow-card').getByText(/^Pin 0/).first(), label: 'Pin 0', note: 'The whole flow: items that concern it but no single step.', fx: 0.95 },
    { at: (p) => p.locator('section.flow-card .pin-layer .pin[data-pin-n="2"]'), label: 'A pin', note: 'The small number on the corner of a step. Click it to list what touches the step.', fx: 1.1 },
    { at: (p) => p.locator('.pin-layer .pin.amber').first(), label: 'An amber pin', note: 'At least one item on it has no source sentence behind it yet.', fx: 1.1 },
    { at: (p) => p.locator('section.flow-card .dv-stage').getByText('Upload extract to clearinghouse portal').first(), label: 'A step with no pin', note: 'No item clearly belongs to this step, so none is claimed.', fx: 0.5, fy: 1.6 },
  ] });
S({ id: '05-pins-panel', batch: 'F', chapter: 5, kind: 'spotlight', title: 'What is on a pin', what: 'The panel of pin 2: the components, interfaces and stories that may touch the step, each with why it sits there.',
  async setup() { await openFlow(); await page.locator('section.flow-card .pin-layer .pin[data-pin-n="2"]').click(); await settle(page, 700); },
  clip: async (p) => { const b = await p.getByRole('dialog').first().boundingBox(); const c = await p.getByRole('dialog').locator('.pin-card').first().boundingBox(); return { x: b.x, y: b.y, width: b.width, height: c.y + c.height + 10 - b.y }; },
  callouts: [
    { at: (p) => p.getByRole('dialog').locator('.pin-tag').first(), label: 'Suggested', note: 'The app placed it. It reads "Placed by" once a person has.', fx: 1.25 },
    { at: (p) => p.getByRole('dialog').locator('.pin-why-label').first(), label: 'Why here', note: 'Shared words, the same lane or the same kind of work.', fx: -0.1 },
    { at: (p) => p.getByRole('dialog').locator('.pin-select').first(), label: 'Move to', note: 'Put it on another step or the whole flow, or set it aside. You can go back to the suggestion.', fx: 0.85 },
  ] });
S({ id: '05-pins-trays', batch: 'F', chapter: 5, kind: 'spotlight', title: 'The four trays', what: 'Under the flow, every item in four trays: Business, Technical, Config and IRAD, each with its pin number.',
  async setup() { await openFlow(); await top(page.locator('.pin-trays-wrap').first(), 30); },
  clip: async (p) => boxOf(p.locator('.pin-trays-wrap').first(), 10),
  callouts: [
    { at: (p) => p.locator('.pin-chip').nth(1), label: 'Show or hide a tray', note: 'Business, Technical, Config, and IRAD (risks, assumptions and open questions).', fx: 0.95 },
    { at: (p) => p.locator('.pin-tray').first().locator('.pin-item').nth(5), label: 'Click an item', note: 'Works like a bookmark: the view moves to its pin on the flow, and the pin pulses.', fx: 0.95 },
    { at: (p) => p.locator('.pin-tray').nth(1).locator('.pin-dot').first(), label: 'Pin 0', note: 'The whole flow: the item concerns it, but no single step is a clear match.', fx: -0.2 },
  ] });
S({ id: '05-flow-talk', vh: 2200, batch: 'F', chapter: 5, kind: 'screen', title: 'Change a flow by typing', what: 'A typed change shown as a proposal: the request, one line per edit and the flow redrawn.',
  async setup() {
    await openFlow(); const card = page.locator('section.flow-card');
    await tb('Change this flow')(page).click(); await page.waitForTimeout(500);
    await card.getByLabel('The change, in plain words').fill('Rename "Pick up completed files every 15 minutes" to "Pick up completed files every 10 minutes"');
    await card.getByRole('button', { name: 'Propose', exact: true }).click(); await card.getByTestId('ft-proposal').waitFor({ timeout: 30000 }); await settle(page, 1500); await css(HIDE_TOASTS);
    await top(card.getByTestId('ft-proposal'), 16);
  },
  clip: async (p) => boxOf(p.getByTestId('ft-proposal'), 12),
  callouts: [
    { at: (p) => p.locator('.ft-quote').first(), label: 'Said in plain words', note: 'Choose Change this flow and type: add, move, rename, remove or re-route a step.', fx: 0.8 },
    { at: (p) => p.locator('.ft-edit').first(), label: 'One line per change', note: 'Untick any line you do not want.', fx: 0.6 },
    { at: (p) => p.locator('.ft-legend').first(), label: 'Drawn first', note: 'Added steps are green, removed red, changed amber.', fx: 0.3 },
    { at: (p) => p.getByTestId('ft-proposal').getByRole('button', { name: 'Accept', exact: true }), label: 'Accept', note: 'Only now is the flow saved, as an edit by a person. Documents and pins follow.' },
  ] });

S({ id: '06-split', batch: 'N', chapter: 6, kind: 'screen', title: 'Watch it split', what: 'One requirement on top and the stories behind it as cards, each with five readiness lights.',
  async setup() {
    const v = []; for (let i = 1; i <= 60; i++) { const r = await api.get(`/api/projects/${KEY}/split/REQ-${String(i).padStart(3, '0')}`); if (r.ok()) v.push(await r.json()); }
    const best = v.filter((x) => x.stories.length >= 3 && x.stories.length <= 4)[0] ?? v[0];
    await go(`p/${KEY}/backlog/split/${best.requirement.id}`); await source(false); await page.locator('.ws-jira summary').first().click().catch(() => {}); await page.waitForTimeout(300); await top(page.locator('.ws-bar, .ws-naming').first(), 40);
  },
  callouts: [
    { at: loc('.ws-naming'), label: 'Whose words', note: 'Standard names, Epic as feature, or this project\'s own names.', fx: 0.5, fy: -0.3 },
    { at: loc('.ws-req'), label: 'The requirement', note: 'With the sentence it came from, and a line on how it splits.', fx: 0.95, fy: 0.2 },
    { at: (p) => p.locator('.ws-card').first().locator('.ws-lights'), label: 'Five lights', note: 'Estimate, acceptance criteria, INVEST, questions and tests, in words as well as colour.', fx: 0.9, fy: 0.3 },
    { at: (p) => p.locator('.ws-card').first().getByRole('button', { name: 'Split', exact: true }), label: 'Split, merge, move', note: 'Regroup the work; each change can be undone or is in the audit log.' },
  ] });

S({ id: '08-generations', batch: 'N', chapter: 8, kind: 'screen', title: 'Compare generations', what: 'The technical specification side by side: the current generation from the template, the next generation as drafted.',
  async setup() { await go(`p/${KEY}/documents/tech-spec`); await source(false); await page.getByRole('button', { name: 'Compare generations' }).click(); await settle(page, 900); },
  callouts: [
    { at: role('radio', 'Slider'), label: 'Side by side or slider', note: 'Side by side opens first; the slider wipes one over the other.', fx: 1.1 },
    { at: (p) => p.locator('.gen-chip').first(), label: 'What happened', note: 'Carried, changed, new or dropped, with a note on why.', fx: 1.2 },
    { at: role('button', 'Copy all changes'), label: 'Copy all changes', note: 'Plain text, ready to paste into Word.' },
  ] });

const openPoles = async () => { await go(`p/${KEY}/plan`); await source(false); await gateOff(); const t = page.getByRole('tab', { name: /^Long poles/ }); if (await t.isVisible()) await t.click(); else { await page.locator('.tabs-more-btn').first().click(); await page.getByRole('menuitem', { name: /^Long poles/ }).click(); } await settle(page, 900); };
const slide = async (n) => { const s = page.locator('.lp-card').first().getByRole('slider'); await s.focus(); for (let i = 1; i < n; i++) await page.keyboard.press('ArrowRight'); await s.blur(); await page.waitForTimeout(400); };
S({ id: '09-long-poles', batch: 'N', chapter: 9, kind: 'screen', title: 'Long poles', what: 'The long poles: open blocking questions ranked by how much schedule each one holds.',
  async setup() { await openPoles(); await top(page.getByTestId('lp-header'), 20); },
  callouts: [
    { at: (p) => p.getByTestId('lp-header'), label: 'Where the plan stands', note: 'Go-live as planned today, if nothing slips.', fx: 0.55, fy: 0.15 },
    { at: (p) => p.locator('.lp-card').first().locator('.lp-slack'), label: 'Slack', note: 'How long the answer can wait. "No slack" means go-live already depends on it.', fx: 1.2 },
    { at: (p) => p.locator('.lp-card').first().locator('.lp-wait'), label: 'What waits on it', note: 'The stories and points that cannot finish without this answer.', fx: 0.36 },
    { at: (p) => p.locator('.lp-card').first().getByRole('slider'), label: 'Answered by', note: 'Drag it to the date you expect the answer.', fx: 0.2 },
    { at: (p) => p.locator('.lp-card').first().locator('.lp-safe-tick'), label: 'Latest safe date', note: 'The amber tick. Up to here go-live holds.', fx: 5 },
    { at: (p) => p.locator('.lp-card').first().getByRole('button', { name: 'Copy summary' }), label: 'Copy summary', note: 'One sentence for a status email.' },
  ] });
const poleClip = async (p) => { const a = await p.locator('.lp-card').first().locator('.lp-slider').boundingBox(); const b = await p.locator('.lp-card').first().locator('.lp-note').boundingBox(); const c = await p.locator('.lp-card').first().boundingBox(); return { x: c.x, y: a.y, width: Math.min(c.width, 780), height: b.y + b.height - a.y, pad: 10 }; };
for (const [id, n, title] of [['09-long-pole-safe', 14, 'Answered in time'], ['09-long-pole-late', 17, 'Answered late']])
  S({ id, batch: 'N', chapter: 9, kind: 'spotlight', title, what: `The slider of a long pole at sprint ${n}, with the sprint track and the go-live line.`,
    async setup() { await openPoles(); await slide(n); await top(page.locator('.lp-card').first(), 10); },
    clip: poleClip,
    callouts: [
      { at: (p) => p.locator('.lp-card').first().getByTestId('lp-at'), label: 'The answer date', note: n === 14 ? 'Set to the latest safe sprint.' : 'Moved three sprints past the safe date.', fx: 1.12 },
      { at: (p) => p.locator('.lp-card').first().locator('.lp-track'), label: 'The sprint track', note: n === 14 ? 'One box per sprint. No sprint is added.' : 'The added sprints appear at the end, in red.', fx: 0.63, fy: 0.5 },
      { at: (p) => p.locator('.lp-card').first().getByTestId('lp-golive'), label: 'The go-live line', note: n === 14 ? 'Green: go-live does not move.' : 'Red, with the number of sprints go-live slips.', fx: 0.6 },
    ] });

S({ id: '12-wall', batch: 'N', chapter: 12, kind: 'screen', title: 'The test wall', what: 'Every test case as one square, grouped by capability and coloured by its latest result.',
  async setup() { await go(`p/${KEY}/progress/wall`); await source(false); },
  callouts: [
    { at: loc('[data-testid="wall-verdict"]'), label: 'The verdict', note: 'The same sentence as the dashboard, large enough to read across a room.', fx: 0.97, fy: 0.15 },
    { at: loc('[data-testid="wall-change"]'), label: 'What moved', note: 'The change since the results day before; a ring marks each square that changed.', fx: 0.7 },
    { at: (p) => p.locator('.wall-tile.s-failed').first(), label: 'One test case', note: 'Choose a square for its last run and message. Hatched means a reference result only.', fx: 2 },
    { at: role('button', 'Full screen'), label: 'Full screen', note: 'For a team-room screen; with Cycle on it moves through the groups.' },
  ] });

// ---- batch M: these change the private copy
const vtt = ['WEBVTT', '', 'NOTE HEFI weekly working session, 16 December 2026', '',
  ['00:00:05.000', '00:00:11.000', 'Dana Whitcombe', 'Morning all. First item, which characters can PlanCore 6 store in member names?'],
  ['00:00:13.000', '00:00:24.000', 'Theo Marsh', 'On Q-23 we agreed the answer is letters A to Z, spaces, hyphens and apostrophes only; everything else is removed from member names.'],
  ['00:00:26.000', '00:00:33.000', 'Dana Whitcombe', 'Next, who triggers the restart of a failed load, and to what point does the restart resume?'],
  ['00:00:35.000', '00:00:47.000', 'Priya Okonkwo', 'For Q-30, confirmed: the on-call operator triggers the restart, and it resumes from the last completed checkpoint.'],
  ['00:00:49.000', '00:00:55.000', 'Theo Marsh', 'Thanks, nothing else from me. Speak next week.'],
].map((x) => Array.isArray(x) ? `${x[0]} --> ${x[1]}\n<v ${x[2]}>${x[3]}</v>\n` : x).join('\n');
S({ id: '14-bring-in', batch: 'M', chapter: 14, kind: 'screen', title: 'Bring in another document', what: 'A meeting transcript chosen on Change: the app says what it looks like before it is brought in.',
  async setup() {
    await go(`p/${KEY}/change`); await source(false); await page.getByRole('button', { name: 'Bring in another document' }).click();
    await page.locator('.chg-bring input[type=file]').setInputFiles({ name: 'Weekly-session-16-Dec.vtt', mimeType: 'text/vtt', buffer: Buffer.from(vtt) }); await settle(page, 900);
  },
  callouts: [
    { at: role('button', 'Bring in another document'), label: 'Any intake document', note: 'Meeting notes, an FRD, a companion guide, a file layout, a flow or a spec template.' },
    { at: (p) => p.locator('.chg-bring').getByRole('combobox').first(), label: 'What it looks like', note: 'The app suggests the type; change it if it is wrong.', fx: 0.8 },
    { at: (p) => p.getByRole('button', { name: 'Bring it in' }), label: 'Bring it in', note: 'Names of people are removed before anything is stored.' },
  ] });
S({ id: '14-doc-change', batch: 'M', chapter: 14, kind: 'screen', title: 'The steps of a change', what: 'A change from a meeting: what the meeting settled, the stage to run again, then the documents to refresh.',
  async setup() {
    const list = async () => (await (await api.get(`/api/projects/${KEY}/changes`)).json());
    let l = await list(); l = Array.isArray(l) ? l : l.changes ?? [];
    if (!l.length) {
      await go(`p/${KEY}/change`); await page.getByRole('button', { name: 'Bring in another document' }).click();
      await page.locator('.chg-bring input[type=file]').setInputFiles({ name: 'Weekly-session-16-Dec.vtt', mimeType: 'text/vtt', buffer: Buffer.from(vtt) });
      await page.getByRole('button', { name: 'Bring it in' }).click(); await page.waitForURL(/change\/doc\//, { timeout: 60000 });
    } else await go(`p/${KEY}/change/doc/${l[0].id}`);
    const here = page.url().split('#/')[1]; await go(`p/${KEY}/documents`); await page.evaluate((h) => { location.hash = '#/' + h; }, here);
    await source(false); await page.locator('.dt-card').first().waitFor({ timeout: 60000 }); await settle(page, 900); await css(HIDE_TOASTS);
  },
  callouts: [
    { at: (p) => p.locator('.chg-step-title').first(), label: 'Steps in order', note: 'Decide on the proposals, run the stage that reads the notes, then refresh the documents.', fx: 1.05 },
    { at: (p) => p.locator('.dt-card').first(), label: 'A proposal', note: 'What the meeting settled, with the words that settled it.', fx: 0.6, fy: 0.1 },
  ] });
S({ id: '14-decisions', batch: 'M', chapter: 14, kind: 'screen', title: 'The decision trail', what: 'Decisions proposed from a meeting, each citing a speaker placeholder and a time, never a name.',
  async setup() { await go(`p/${KEY}/decisions`); await source(false); await page.locator('.dt-card').first().waitFor({ timeout: 30000 }); await top(page.locator('.dt-meetings').first(), 60); },
  callouts: [
    { at: (p) => p.locator('.dt-meeting', { hasText: 'Weekly-session' }), label: 'A meeting', note: 'Names removed before it is read. One uploaded before that rule is listed but not read.', fx: 0.5 },
    { at: (p) => p.locator('.dt-card').first().locator('.dt-who').last(), label: 'Who and when', note: 'A role or a numbered speaker, and the time in the recording.', fx: 0.25 },
    { at: (p) => p.locator('.dt-card').first().getByRole('button', { name: /^Accept/ }), label: 'Accept', note: 'Nothing changes until you do; edit the text first if you need to.' },
    { at: (p) => p.locator('.dt-card').first().getByRole('button', { name: 'Dismiss' }), label: 'Dismiss', note: 'A dismissed proposal never comes back.' },
  ] });
const REQ_EDIT = 'REQ-007';
S({ id: '08-refresh', batch: 'M', chapter: 8, kind: 'screen', title: 'Refresh documents', what: 'After one requirement was edited: the documents that changed, with counts and reasons.',
  async setup() {
    const post = (d) => api.post(`/api/projects/${KEY}/refresh`, { data: d, timeout: 120000 });
    const plan = await (await api.get(`/api/projects/${KEY}/refresh`, { timeout: 120000 })).json();
    if (plan.docs.some((d) => d.status === 'new')) await post({ skipRedraft: true, note: 'Starting version' });
    const r = (await (await api.get(`/api/projects/${KEY}/nodes?kind=requirement`)).json()).find((x) => x.id === REQ_EDIT);
    if (!/250 MB/.test(r.data.statement)) await api.patch(`/api/projects/${KEY}/nodes/${REQ_EDIT}`, { data: { data: { ...r.data, statement: r.data.statement.replace('200 MB', '250 MB') } } });
    await go(`p/${KEY}/documents/refresh`); await source(false); await page.locator('.rf-docs').waitFor({ timeout: 60000 }); await settle(page, 900);
    await top(page.locator('.rf-docs'), 110);
  },
  callouts: [
    { at: (p) => p.locator('.rf-doc.changed .rf-doc-title').first(), label: 'A changed document', note: 'Compared with its last saved version.', fx: 0.5, fy: -0.1 },
    { at: (p) => p.locator('.rf-doc.changed .rf-counts').first(), label: 'How much', note: 'What was added, changed and removed.', fx: 1.15 },
    { at: (p) => p.locator('.rf-doc.changed .rf-chip').first(), label: 'Why', note: 'The item that caused it. Choose it to open the item.', fx: 1.1 },
  ] });
S({ id: '08-refresh-deltas', batch: 'M', chapter: 8, kind: 'screen', title: 'Changes by document', what: 'After the new versions are saved: for each document, the old and new version and every change.',
  async setup() {
    await api.post(`/api/projects/${KEY}/refresh`, { data: { skipRedraft: true, note: 'File size limit raised to 250 MB' }, timeout: 120000 });
    await go(`p/${KEY}/documents/refresh`); await source(false); const v = page.locator('.rf-batch-view'); await v.waitFor({ timeout: 60000 }); await settle(page, 900);
    const e = v.getByRole('button', { name: 'Expand all' }); if (await e.count()) await e.click(); await page.waitForTimeout(600);
    await top(v.locator('.rf-batch-head'), 16);
  },
  callouts: [
    { at: (p) => p.locator('.rf-dd .rf-ver').first(), label: 'Old and new version', note: 'Each document moves on by one version.', fx: 1.2 },
    { at: (p) => p.locator('.rf-dd .rf-delta').first(), label: 'A change', note: 'The section, then the text before and after.', fx: 0.6, fy: 0.5 },
    { at: (p) => p.locator('.rf-batch-view').getByRole('button', { name: /Export/ }), label: 'Export', note: 'The change report as Word, PDF or Markdown.' },
  ] });

// ---- batch T: Traceability, Review gates and Objectives. T1 is read-only. T2 runs on its own copy of the data:
// it needs the state that docs/manual/stage-t2.mjs makes (a push to the fake Jira, two manual runs, confirmed items).
S({ id: '13-matrix', batch: 'T1', chapter: 13, kind: 'screen', title: 'Traceability', what: 'The Traceability page: the totals, what is missing and the matrix tabs.',
  async setup() { await go(`p/${KEY}/traceability`); await source(false); await page.getByTestId('tm-totals').waitFor(); await settle(page, 900); },
  callouts: [
    { at: (p) => p.getByTestId('tm-totals').getByText('With a story'), label: 'Coverage', note: 'How many counted requirements have a story, and how many have a test.', fx: 0.85 },
    { at: (p) => p.getByTestId('tm-totals').getByText('Tested in a real run'), label: 'Proof', note: 'Only real runs count. The sample\'s reference results are set aside, so it says No data.', fx: 0.85 },
    { at: (p) => p.getByText('Stories with no test').first(), label: 'What is missing', note: 'Five kinds of hole. Choose a tile to list only those items.', fx: 0.5, fy: -1.2 },
    { at: (p) => p.getByRole('button', { name: 'See which, and why' }).or(p.getByRole('link', { name: 'See which, and why' })), label: 'Left out, and why', note: 'Won\'t-haves, assumptions and other parties\' work are listed apart.', fx: 1.12 },
    { at: role('button', 'Build review package'), label: 'Build review package', note: 'A dated zip for an auditor. The next page shows what is in it.' },
  ] });
S({ id: '13-matrix-rows', batch: 'T1', chapter: 13, kind: 'screen', title: 'The matrix', what: 'One row per requirement with its source sentence, stories, tests and status.',
  async setup() { await go(`p/${KEY}/traceability`); await source(false); await page.getByTestId('tm-totals').waitFor(); await settle(page, 900); await top(page.getByRole('tab', { name: /^Matrix/ }), 14); },
  callouts: [
    { at: (p) => p.locator('tr[data-trace-id] td').nth(1), label: 'Source sentence', note: 'The words the requirement rests on, with the document and section.', fx: 0.97, fy: 0.98 },
    { at: (p) => p.locator('tr[data-trace-id] td').nth(2), label: 'Stories and tests', note: 'What builds it and what proves it.', fx: 0.5, fy: 0.95 },
  ] });
S({ id: '13-packages', batch: 'T2', chapter: 13, kind: 'screen', title: 'Review packages', what: 'The list of review packages built, with what changed since the one before.',
  async setup() { await go(`p/${KEY}/traceability`); await source(false); await page.getByTestId('tm-totals').waitFor(); await page.getByRole('tab', { name: /^Review packages/ }).click(); await settle(page, 900); await top(page.getByRole('tab', { name: /^Matrix/ }), 14); },
  callouts: [
    { at: (p) => p.getByTestId('tm-delta'), label: 'Since the last one', note: 'Which holes opened or closed since the last package.', fx: 0.5 },
    { at: (p) => p.getByRole('table', { name: 'Review packages built' }).locator('tbody tr').first().locator('td').first(), label: 'Each package', note: 'Its number, date, counts and fingerprint are kept. The zip is yours to file.', fx: 0.9, fy: 0.95 },
  ] });
const openGates = async () => { await go(`p/${KEY}/plan`); await source(false); await tab(/Review gates/); await page.getByTestId('gates-header').waitFor({ timeout: 20000 }); await settle(page, 700); };
S({ id: '09-gates', batch: 'T2', chapter: 9, kind: 'screen', title: 'Review gates', what: 'Reviews the work will need from other teams, with the words that caused each one and the latest request date.',
  async setup() {
    await openGates(); await page.getByLabel('Review', { exact: true }).selectOption('privacy'); await settle(page, 400);
    const line = page.locator('[data-type="privacy"] .gates-line').first(); const b = line.locator('.gates-line-btn'); if (await b.getAttribute('aria-expanded') === 'false') await b.click();
    const two = page.locator('[data-type="privacy"] .gates-line').nth(1).locator('.gates-line-btn'); if (await two.getAttribute('aria-expanded') === 'false') await two.click();
    await settle(page, 500); await css(HIDE_TOASTS); await top(page.getByTestId('gates-header'), 24);
  },
  callouts: [
    { at: (p) => p.getByTestId('gates-header'), label: 'What to ask for', note: 'Only confirmed reviews count as requests. Suggestions wait for a person.', fx: 0.75, fy: 1 },
    { at: (p) => p.locator('[data-type="privacy"] .gates-lead-note'), label: 'Lead time', note: 'How long this team needs. Marked "placeholder" until someone sets it.', fx: -0.08 },
    { at: (p) => p.locator('[data-type="privacy"] mark').first(), label: 'Why it is here', note: 'The sentence, with the words that triggered it underlined.', fx: 6.1 },
    { at: (p) => p.locator('[data-type="privacy"] .gates-line-btn').first(), label: 'Request by', note: 'Send the request by this date, or the sprint starts without the review.', fx: 0.63, fy: 0.5 },
    { at: (p) => p.locator('[data-type="privacy"]').getByRole('button', { name: /^Confirm the/ }).first(), label: 'Confirm or dismiss', note: 'Dismissing asks for a reason, which is kept.' },
    { at: role('button', 'Export CSV'), label: 'Take it elsewhere', note: 'Copy a summary or export a CSV. The app sends nothing itself.' },
  ] });
S({ id: '09-gates-leads', batch: 'T2', chapter: 9, kind: 'spotlight', title: 'Lead times', what: 'The lead time of each review type: one set by a person, the others still placeholders.',
  async setup() { await openGates(); await page.getByRole('button', { name: /^Lead times/ }).click(); await settle(page, 500); await top(page.locator('.gates-leads'), 24); },
  clip: async (p) => boxOf(p.locator('.gates-leads'), 10),
  callouts: [
    { at: (p) => p.locator('[data-lead="privacy"]').getByTestId('gates-lead-status'), label: 'Set by a person', note: 'Privacy now uses 15 working days, with who set it and when.', fx: 1.06 },
    { at: (p) => p.locator('[data-lead="security"] input').first(), label: 'A placeholder', note: 'Type the number the team gives you and save it, even if it is 10.', fx: 2.3 },
  ] });
S({ id: '13-objectives', batch: 'T1', chapter: 13, kind: 'screen', title: 'Objectives', what: 'The Objectives page before anyone has confirmed: what was found in the BRD.',
  async setup() { await go(`p/${KEY}/objectives`); await source(false); await page.locator('[data-objective]').first().waitFor(); const d = page.locator('details.obj-defs'); if (await d.getAttribute('open') !== null) await d.locator('summary').click(); await settle(page, 700); },
  callouts: [
    { at: (p) => p.locator('[data-objective]').first().locator('.obj-words'), label: 'An objective', note: 'In the BRD\'s own words, with its measure and the section it came from.', fx: 0.9, fy: 0.75 },
    { at: (p) => p.locator('[data-objective]').first().getByRole('button', { name: /^Confirm/ }).first(), label: 'Confirm it', note: 'Nothing is counted until a person says this is an objective.' },
    { at: (p) => p.locator('.obj-stats').getByText('tied to none'), label: 'Tied to none', note: 'Work that serves no stated objective is shown, never hidden.', fx: 0.7 },
    { at: role('button', 'Read build status from Jira'), label: 'Read build status', note: 'Looks up the status of the issues this project pushed. It changes nothing in Jira.' },
    { at: (p) => p.locator('.obj-exports'), label: 'Export', note: 'The report as Word, PDF or Excel, with the definitions inside.' },
  ] });
S({ id: '13-objective-card', batch: 'T2', chapter: 13, kind: 'screen', title: 'One objective, measured', what: 'A confirmed objective with its backlog, built, tested and accepted figures and what is still open.',
  async setup() { await go(`p/${KEY}/objectives`); await source(false); const c = page.locator('[data-objective="OBJ-3"]'); await c.waitFor(); const d = page.locator('details.obj-defs'); if (await d.getAttribute('open') !== null) await d.locator('summary').click(); await settle(page, 500); await c.getByTestId('objective-tied').locator('summary').click(); await page.waitForTimeout(300); await top(c, 14); },
  callouts: [
    { at: (p) => p.locator('[data-objective="OBJ-3"] [data-figure="built"]'), label: 'Built', note: 'Every story of the requirement is Done in Jira.', fx: 0.75, fy: 0.85 },
    { at: (p) => p.locator('[data-objective="OBJ-3"] [data-figure="tested"]'), label: 'Tested', note: 'Every test passed in a real run and its expected value is agreed.', fx: 0.93, fy: 0.95 },
    { at: (p) => p.locator('[data-objective="OBJ-3"] [data-testid="objective-open"]'), label: 'Still open', note: 'What stands between this objective and done. Choose an id to trace it.', fx: 0.6, fy: 0.6 },
    { at: (p) => p.locator('[data-objective="OBJ-3"] [data-testid="objective-tied"] summary'), label: 'Why these requirements', note: 'Each one is stated in the source or was confirmed by a person.', fx: 0.6 },
  ] });

// ---- batch T3: Questions and Who waits on whom. Needs its own copy of the data: stage-t3.mjs, then age-questions.mjs with the server stopped.
const openWaits = async () => { await go(`p/${KEY}/plan?tab=waits`); await source(false); await page.getByTestId('wait-worked-out').waitFor({ timeout: 20000 }); await settle(page, 900); };
S({ id: '04-questions-queue', batch: 'T3', chapter: 4, kind: 'screen', title: 'Questions', what: 'The Questions page: counts by state and the questions grouped by the role that can answer.',
  async setup() { await go(`p/${KEY}/questions`); await source(false); await page.getByTestId('questions-screen').waitFor(); await settle(page, 900); },
  callouts: [
    { at: (p) => p.getByTestId('qq-role').first(), label: 'Pick a role', note: 'Pick one role to see only what that role is asked.', fx: 1.06 },
    { at: (p) => p.getByTestId('qq-tile-holding'), label: 'Holding up stories', note: 'Questions that stories wait for. Choose a tile to list only those.', fx: 0.85, fy: 0.2 },
    { at: (p) => p.getByTestId('qq-tile-not-in-a-pack'), label: 'Not in a pack yet', note: 'Nobody has prepared these for their owner, so the owner may not know.', fx: 0.85, fy: 0.2 },
    { at: (p) => p.getByTestId('qq-tile-follow-up'), label: 'Follow up', note: 'With the same role for longer than the follow-up time you set.', fx: 0.85, fy: 0.2 },
    { at: role('button', 'Copy summary'), label: 'Take it with you', note: 'Copy a summary or export a CSV. The app sends nothing itself.', fx: 0.5, fy: -0.35 },
  ] });
S({ id: '04-question-age', batch: 'T3', chapter: 4, vh: 1100, kind: 'spotlight', title: 'One question', what: 'One question with its age, when it was asked and the stories that wait for it.',
  async setup() { await go(`p/${KEY}/questions?role=Business%20Sponsor`); await source(false); await page.locator('[data-item="Q-01"]').waitFor(); await settle(page, 900); await top(page.locator('[data-item="Q-01"]'), 30); },
  clip: async (p) => boxOf(p.locator('[data-item="Q-01"]'), 10),
  callouts: [
    { at: (p) => p.locator('[data-item="Q-01"]').getByTestId('qq-age-text'), label: 'Age', note: 'Working days since the question was raised in the project, with the date beside it.', fx: 0.75 },
    { at: (p) => p.locator('[data-item="Q-01"] .qq-facts').getByText(/^In pack/).first(), label: 'Asked', note: 'The pack it went into and the reply date. "Exported" does not mean sent.', fx: 1.03 },
    { at: (p) => p.locator('[data-item="Q-01"]').getByTestId('qq-holds').first(), label: 'What waits', note: 'The stories it holds up and the latest date that keeps go-live, the same as Long poles.', fx: 0.9, fy: 0.3 },
  ] });
S({ id: '09-waits-alerts', batch: 'T3', chapter: 9, kind: 'screen', title: 'Slip alerts', what: 'What has moved since the saved plan, who waits on it and whether go-live changes.',
  async setup() { await openWaits(); await top(page.getByTestId('wait-baseline'), 20); },
  callouts: [
    { at: (p) => p.getByTestId('wait-baseline'), label: 'The saved plan', note: 'Alerts compare today with this baseline. Save a new one when the team agrees a new plan.', fx: 0.6, fy: 0.5 },
    { at: (p) => p.getByTestId('wait-alert').first().locator('.wm-facts'), label: 'What moved', note: 'From and to, and what to do next.', fx: 0.6, fy: 0.12 },
    { at: (p) => p.getByTestId('wait-alert').first().getByTestId('wait-golive'), label: 'Go-live', note: 'Whether the go-live date changes with it.', fx: 0.9 },
    { at: (p) => p.getByTestId('wait-alert').first().getByTestId('wait-waiters'), label: 'Who waits on it', note: 'Each waiting story, with its sprint then and now.', fx: 0.8, fy: 0.6 },
    { at: (p) => p.getByTestId('wait-alert').first().getByRole('button', { name: /Acknowledge/ }), label: 'Acknowledge', note: 'Copy the message, tell the people, then acknowledge. It returns if the item moves again.', fx: 0.5, fy: -0.2 },
  ] });
S({ id: '09-waits-holds', batch: 'T3', chapter: 9, kind: 'spotlight', vh: 1500, title: 'What holds up the most work', what: 'One row for each thing work waits on, the longest wait list first.',
  async setup() { await openWaits(); await top(page.getByTestId('wait-holds'), 20); },
  clip: async (p) => { const b = await boxOf(p.getByTestId('wait-holds'), 10); const r = await p.getByTestId('wait-holds').locator('[data-item]').nth(3).boundingBox(); return { ...b, height: r.y + r.height - b.y + 4 }; },
  callouts: [
    { at: (p) => p.getByTestId('wait-holds').locator('[data-item]').first(), label: 'What is waited on', note: 'A question, a role, a delivery or a story. The most waited on comes first.', fx: 0.4, fy: 0.75 },
    { at: (p) => p.getByTestId('wait-holds').locator('[data-item]').first(), label: 'How many wait', note: 'The stories that wait on it directly. Open lists them.', fx: 0.8, fy: 0.5 },
  ] });
S({ id: '09-waits-work', batch: 'T3', chapter: 9, kind: 'spotlight', vh: 1500, title: 'What each epic is waiting for', what: 'One card for each epic, with a line for each thing its stories wait on.',
  async setup() { await openWaits(); await top(page.getByTestId('wait-work'), 20); },
  clip: async (p) => { const b = await boxOf(p.getByTestId('wait-work'), 10); const c = await p.locator('[data-work]').first().boundingBox(); return { ...b, height: c.y + c.height - b.y + 8 }; },
  callouts: [
    { at: (p) => p.locator('[data-work]').first().locator('[data-line]').first(), label: 'One line, one wait', note: 'The bar is the share of the epic\'s stories that wait on it.', fx: 0.6, fy: 0.5 },
    { at: (p) => p.locator('[data-work]').first().getByText(/suggestions?, not counted/).first(), label: 'Suggestions', note: 'Links the app found but is not sure of. They never count until a person confirms them.', fx: 0.6, fy: 0.5 },
  ] });

// ---- batch S: Plan > Stakeholders. Run it on its own copy of the data: the second shot saves an invented name.
const STK_NAME = 'Perrin Vosslake', STK_ORG = 'Lockerline Couriers';
async function openStake() { await go(`p/${KEY}/plan?tab=update`); await source(false); await page.getByTestId('sh-register').waitFor({ timeout: 20000 }); await settle(page, 800); }
S({ id: '09-stakeholders', batch: 'S', chapter: 9, kind: 'spotlight', vh: 1800, title: 'Roles with no named person', what: 'Plan, Stakeholders: the roles nobody is named for, with an invented name typed in and one role marked as asked (not saved yet).',
  async setup() {
    await openStake(); const rows = page.getByTestId('sh-gap-row');
    await rows.nth(0).getByLabel(/^Name for /).fill(STK_NAME); await rows.nth(0).getByLabel(/^Organisation or team/).fill(STK_ORG);
    await rows.nth(1).getByLabel(/^Asked, no name yet/).check(); await page.waitForTimeout(400);
    await top(page.getByTestId('sh-gaps'), 20);
  },
  clip: async (p) => boxOf(p.getByTestId('sh-gaps'), 10),
  callouts: [
    { at: (p) => p.getByTestId('sh-gap-row').nth(0).locator('td').nth(1), label: 'What waits on the role', note: 'Questions, risks and actions routed to it. The role with the most comes first.', fx: 0.5 },
    { at: (p) => p.getByTestId('sh-gap-row').nth(0).getByLabel(/^Name for /), label: 'Fill in a name', note: 'Type the person who holds the role, and their team if you like. An email address is refused.', fx: 0.9 },
    { at: (p) => p.getByTestId('sh-gap-row').nth(1).getByLabel(/^Asked, no name yet/), label: 'Asked, no name yet', note: 'Marks that you asked; the date is kept.' },
    { at: (p) => p.getByTestId('sh-save'), label: 'Save once', note: 'Every change on the page is saved together. Until then nothing is stored.' },
    { at: (p) => p.getByTestId('sh-copy-request'), label: 'Ask for the names', note: 'Copies the roles and how much waits on each. It holds no names.' },
  ] });
S({ id: '09-stakeholders-edit', batch: 'S', chapter: 9, kind: 'screen', vh: 1000, title: 'Change a stakeholder', what: 'After saving: the invented name in the register marked Typed here, and the Change dialog open on it.',
  async setup() {
    await openStake(); const rows = page.getByTestId('sh-gap-row');
    await rows.nth(0).getByLabel(/^Name for /).fill(STK_NAME); await rows.nth(0).getByLabel(/^Organisation or team/).fill(STK_ORG);
    await page.getByTestId('sh-save').click(); await page.getByTestId('sh-said').filter({ hasText: /^Saved/ }).waitFor(); await settle(page, 600); await css(HIDE_TOASTS);
    await top(page.getByTestId('sh-register'), 20);
    await page.getByRole('button', { name: `Change ${STK_NAME}` }).click(); await page.waitForTimeout(600);
  },
  callouts: [
    { at: (p) => p.getByRole('dialog').getByLabel('Name', { exact: true }), label: 'Edit or correct', note: 'Change the name or team. Enter saves, Esc closes.', fx: 0.9 },
    { at: (p) => p.getByRole('dialog').getByTestId('sh-do-clear'), label: 'Clear the name', note: 'The typed name is deleted and the role goes back to what the documents say.' },
    { at: (p) => p.getByRole('dialog').getByRole('button').last(), label: 'Save', note: 'Only an author or an admin can change names. The audit log records that a change was made, never the name.' },
  ] });

// ---- batch R: the requirements register. Run `node docs/manual/stage-r.mjs <port>` first, on a private copy of the data.
// VCDPA waits on Set up; VCDP has its gate open and its features confirmed. The shots run in order and change both.
const RA = 'VCDPA', RB = 'VCDP';
const PACK = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-docs', '04-requirements-register');
/** A clip from the top of `a` to the bottom of `b`, as wide as the wider of the two, at most `maxH` tall. */
async function span(a, b, maxH = 5000, pad = 10) {
  const x = await a.boundingBox(), y = await b.boundingBox();
  const left = Math.min(x.x, y.x), right = Math.max(x.x + x.width, y.x + y.width);
  return { x: left, y: x.y, width: right - left, height: Math.min(maxH, y.y + y.height - x.y), pad };
}
async function reg(key, t, ms = 900) { await go(`p/${key}/register/${t}`, ms); await source(false); await css(HIDE_TOASTS); }
/** A write through the page, so the session cookie and origin are the browser's. */
async function pfetch(method, path, body) {
  const r = await api.fetch(path, { method, data: body, headers: { origin: base } }); return { status: r.status(), json: await r.json().catch(() => null) };
}
S({ id: '14-reg-setup', batch: 'R', chapter: 14, kind: 'spotlight', vh: 1700, title: 'Set up: the upload waiting', what: 'Register, Set up: the synthetic register uploaded, the sheets and the column of each field found by name, nothing imported yet.',
  async setup() { await reg(RA, 'setup'); await top(page.getByTestId('setup-pending'), 20); },
  clip: async (p) => span(p.getByTestId('setup-pending'), p.locator('table').first()),
  callouts: [
    { at: (p) => p.getByTestId('setup-pending').locator('h2, h3').first(), label: 'Nothing imported yet', note: 'Forge shows what it found. Rows are written only when you import.', fx: 0.9 },
    { at: (p) => p.getByTestId('setup-register-sheet'), label: 'The sheets', note: 'The register sheet, the capability map and the flow inventory.' },
    { at: (p) => p.getByTestId('setup-header-row'), label: 'Header row', note: 'Row 3 here. Change it and press Read this row.' },
    { at: (p) => p.getByText('Found by Forge').first(), label: 'Found by its name', note: 'Never guessed from the data. Final Requirement must have a column.' },
  ] });
S({ id: '14-reg-check-blocked', batch: 'R', chapter: 14, kind: 'spotlight', title: 'The check, blocked', what: 'Register, Check after the first import: errors block the Jira file until they are fixed.',
  async setup() {
    await reg(RA, 'setup'); if (await page.getByTestId('setup-import').count()) { await page.getByTestId('setup-import').click(); await page.getByTestId('setup-active').waitFor({ timeout: 30000 }); }
    await reg(RA, 'check'); await page.getByTestId('register-gate').waitFor();
  },
  clip: async (p) => { const g = await p.getByTestId('register-gate').boundingBox(); const f = await p.getByTestId('register-finding').first().boundingBox(); return { x: g.x, y: g.y, width: g.width, height: f.y + f.height - g.y, pad: 10 }; },
  callouts: [
    { at: (p) => p.getByTestId('register-gate').locator('strong, h3, b').first(), label: 'Blocked', note: 'While an error is open, the Jira file cannot be made.', fx: 0.95 },
    { at: (p) => p.getByTestId('register-finding').first(), label: 'One rule, its rows', note: 'Each finding says what is wrong, what to do and which rows. Rules only; no model reads a row.', fx: 0.7 },
  ] });
S({ id: '14-reg-rows', batch: 'R', chapter: 14, kind: 'spotlight', vh: 1700, title: 'Rows', what: 'Register, Rows: the capability map, Solution as typed across the register, and the rows word for word.',
  async setup() { await reg(RA, 'rows'); await page.getByTestId('register-rows').waitFor(); await top(page.getByText('Capabilities', { exact: true }).first(), 20); },
  clip: async (p) => span(p.getByText('Capabilities', { exact: true }).first().locator('xpath=..'), p.getByTestId('register-rows').locator('tbody tr').nth(2)),
  callouts: [
    { at: (p) => p.getByText('Member portal', { exact: true }).first(), label: 'Descoped', note: 'Struck through in the sheet, so its rows wait for a decision.', fx: 1.4 },
    { at: (p) => p.getByText('Not one of the three').first(), label: 'Solution as typed', note: 'Dev, Config or Business Process. Anything else is counted here for a person to set.', fx: 0.9 },
    { at: (p) => p.getByTestId('register-rows').locator('tbody tr').first(), label: 'Word for word', note: 'Each row is one requirement, kept as typed, with its sheet and row.', fx: 0.6 },
    { at: (p) => p.getByText('Rows under a descoped capability').first(), label: 'A decision per row', note: 'Leave it out of Jira, or move it to a capability in scope.', fx: 1.0 },
  ] });
S({ id: '14-reg-features', batch: 'R', chapter: 14, kind: 'spotlight', vh: 1300, title: 'Features: proposed groupings', what: 'Register, Features: groupings proposed by rules from the register\'s own columns, waiting for a person.',
  async setup() { await reg(RA, 'features'); await top(page.getByTestId('features-counts'), 20); },
  clip: async (p) => span(p.getByTestId('features-counts'), p.getByTestId('features-proposals'), 1000),
  callouts: [
    { at: (p) => p.getByTestId('features-proposals').locator('h2, h3').first(), label: 'Proposed by rules', note: 'Same Feature text, inventory item, flow, then capability. Not a feature until confirmed.', fx: 0.9 },
    { at: (p) => p.getByTestId('features-confirm-all'), label: 'A person confirms', note: 'One at a time, or all shown. Then name, size, wave and owner.' },
  ] });
S({ id: '14-reg-check', batch: 'R', chapter: 14, kind: 'spotlight', title: 'Warnings to acknowledge', what: 'Register, Check with every error fixed: the open warnings wait for one acknowledgement.',
  async setup() { await reg(RB, 'check'); await page.getByTestId('register-gate').waitFor(); },
  clip: async (p) => { const g = await p.getByTestId('register-gate').boundingBox(); const f = await p.getByTestId('register-finding').first().boundingBox(); return { x: g.x, y: g.y - 60, width: g.width, height: f.y + f.height - g.y + 60, pad: 10 }; },
  callouts: [
    { at: (p) => p.getByTestId('register-gate').getByRole('button', { name: /Acknowledge/ }), label: 'Acknowledge once', note: 'A reviewer, author or admin. A change to the warnings asks again.' },
    { at: (p) => p.getByTestId('register-check-download'), label: 'The check as Excel', note: 'Every finding and its rows, to share.' },
  ] });
S({ id: '14-reg-flows', batch: 'R', chapter: 14, kind: 'spotlight', vh: 2600, title: 'Flows', what: 'Register, Flows: the four flow files of the test pack read, their tech-dev callouts listed, one linked to a feature.',
  async setup() {
    await reg(RB, 'flows');
    await page.getByTestId('flows-upload-input').setInputFiles(['FL-01-enrollment-intake.drawio', 'FL-04-credentialing.drawio', 'FL-06-referral.drawio', 'whiteboard-sketch.drawio'].map((n) => join(PACK, 'flows', n)));
    await page.locator('tr[data-callout]').first().waitFor({ timeout: 30000 }); await settle(page, 800);
    for (const ref of ['TD-020', 'TD-001']) {
      const r = page.locator(`tr[data-ref="${ref}"]`).first(); if (!await r.count() || await r.getAttribute('data-state') === 'linked') continue;
      const sel = r.getByLabel(`Feature for ${ref}`); const v = await sel.locator('option').nth(1).getAttribute('value');
      await sel.selectOption(v); await r.getByRole('button', { name: 'Link', exact: true }).click(); await settle(page, 700);
    }
    await top(page.getByTestId('flows-counts'), 20);
  },
  clip: async (p) => { const a = await p.getByTestId('flows-counts').boundingBox(); const b = await p.locator('tr[data-ref="TD-020"]').first().boundingBox(); return { x: a.x, y: a.y, width: a.width, height: b.y + b.height - a.y, pad: 12 }; },
  callouts: [
    { at: (p) => p.getByTestId('flows-counts'), label: 'Coverage', note: 'Callouts, how many are linked, and flows with no file yet.', fx: 0.9 },
    { at: (p) => p.getByTestId('flows-sentence'), label: 'In one sentence', note: 'What the files hold, read by rules. No model reads them.', fx: 0.9 },
    { at: (p) => p.locator('tr[data-ref="TD-020"]').first().getByText('Linked', { exact: true }), label: 'Linked by a person', note: 'Link a callout to a feature, or make a feature from its rows. Nothing is linked on its own.', fx: 1.2 },
    { at: (p) => p.locator('tr[data-file="FF-004"]').getByText('Not matched', { exact: true }), label: 'Not matched', note: 'No Flow Inventory entry has this name. Choose the flow it belongs to.', fx: 1.2 },
  ] });
S({ id: '14-reg-plan', batch: 'R', chapter: 14, kind: 'spotlight', vh: 1500, title: 'Plan and a what-if', what: 'Register, Plan: demand in points against Dev capacity, with a what-if tried and not saved.',
  async setup() { await reg(RB, 'plan'); await page.getByTestId('plan-whatif-developers').click(); await page.getByTestId('plan-whatif-panel').waitFor(); await settle(page, 600); await top(page.getByTestId('plan-outcome'), 60); },
  clip: async (p) => span(p.getByTestId('plan-gap').locator('xpath=..'), p.getByTestId('plan-whatif-panel').locator('xpath=..')),
  callouts: [
    { at: (p) => p.getByTestId('plan-outcome'), label: 'Fits or not', note: 'Demand from the sized features against capacity by the target date.' },
    { at: (p) => p.getByTestId('plan-whatif-panel'), label: 'A what-if', note: 'Add a developer, move the date or defer what can wait. Nothing is saved until Confirm.', fx: 0.9 },
    { at: (p) => p.getByTestId('plan-compare'), label: 'Before and after', note: 'Side by side, so the team sees what the change buys.', fx: 0.9 },
  ] });
S({ id: '14-reg-jira', batch: 'R', chapter: 14, kind: 'spotlight', vh: 1400, title: 'The Jira file', what: 'Register, Jira file after the warnings were acknowledged: shared Jira mode on, what the file holds and the download.',
  async setup() {
    await pfetch('POST', `/api/projects/${RB}/register/plan/whatif/cancel`).catch(() => {});
    const c = await api2.get(`/api/projects/${RB}/register/check`);
    if (c.gate.state === 'needs-acknowledging') await pfetch('POST', `/api/projects/${RB}/register/check/acknowledge`, { warningsHash: c.gate.warningsHash });
    await reg(RB, 'jira'); await top(page.getByTestId('register-gate'), 20);
  },
  clip: async (p) => span(p.getByTestId('register-gate'), p.getByTestId('rj-tree')),
  callouts: [
    { at: (p) => p.getByTestId('rj-shared-state'), label: 'Shared Jira mode', note: 'On by default. Nothing is pushed. Only an admin can switch it off.' },
    { at: (p) => p.getByTestId('rj-tree'), label: 'What the file holds', note: 'Initiative, parent epics, epics, a story per row word for word, and sub-tasks per Solution.', fx: 0.9 },
    { at: (p) => p.getByTestId('rj-download-csv'), label: 'Download and import', note: 'CSV or Excel. People import it into Jira themselves.' },
  ] });
S({ id: '14-reg-forms', batch: 'R', chapter: 14, kind: 'spotlight', vh: 1300, title: 'Feature forms', what: 'Register, Feature forms: the built-in outline used until the team uploads its template.',
  async setup() { await reg(RB, 'forms'); await top(page.getByTestId('forms-outline'), 20); },
  clip: async (p) => span(p.getByTestId('forms-outline'), p.getByTestId('forms-outline'), 900),
  callouts: [
    { at: (p) => p.getByTestId('forms-assumed-note'), label: 'Built-in outline', note: 'Until a template arrives, every form says so under its title.', fx: 0.9 },
    { at: (p) => p.getByTestId('forms-template-upload'), label: 'The team\'s template', note: 'A Word file. Each heading gets the part of the form its words name.' },
  ] });
S({ id: '14-reg-writeback', batch: 'R', chapter: 14, kind: 'spotlight', title: 'Write back to the register', what: 'Register, Set up: what a write-back writes into a copy of the team\'s workbook.',
  async setup() { await reg(RB, 'setup'); await top(page.getByTestId('register-writeback'), 20); },
  clip: async (p) => boxOf(p.getByTestId('register-writeback'), 10),
  callouts: [
    { at: (p) => p.getByTestId('wb-writes'), label: 'Four fields only', note: 'Solution, Feature, Jira key and Forge Register ID. Requirements are never touched.', fx: 0.9 },
    { at: (p) => p.getByTestId('wb-download-part'), label: 'Changed cells in yellow', note: 'And a sheet called "Forge changes" lists each one.', fx: 0.9 },
    { at: (p) => p.getByTestId('wb-file-input').locator('xpath=..'), label: 'Record Jira keys', note: 'Upload the workbook or a Jira export with the keys. Preview first.', fx: 0.9 },
  ] });
S({ id: '14-reg-keys', batch: 'R', chapter: 14, kind: 'spotlight', title: 'Jira keys: the preview', what: 'The preview of a key file: the keys that would be recorded and the line refused, before anything is written.',
  async setup() {
    const ExcelJS = (await import('exceljs')).default;
    const buf = await (await api.get(`/api/projects/${RB}/register/writeback.xlsx`)).body();
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); const ws = wb.getWorksheet('Register');
    let head = 0, jira = 0, rid = 0;
    ws.eachRow((row, n) => { row.eachCell((c, i) => { if (c.text === 'Jira key') { head = n; jira = i; } if (c.text === 'Register ID') rid = i; }); });
    const keys = { 'R-0001': 'VCDP-101', 'R-0002': 'VCDP-102', 'R-0003': 'vcdp 103', 'R-0004': 'VCDP-104', 'R-0005': 'VCDP-105' };
    ws.eachRow((row, n) => { if (n > head && keys[row.getCell(rid).text]) row.getCell(jira).value = keys[row.getCell(rid).text]; });
    const file = join((await import('node:os')).tmpdir(), 'forge-manual-register-with-keys.xlsx'); writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));
    await reg(RB, 'setup'); await page.getByTestId('wb-file-input').setInputFiles(file); await page.getByTestId('wb-preview').waitFor({ timeout: 20000 }); await settle(page, 700);
    await top(page.getByTestId('wb-preview'), 20);
  },
  clip: async (p) => boxOf(p.getByTestId('wb-preview'), 10),
  callouts: [
    { at: (p) => p.getByTestId('wb-writes-list'), label: 'Would be recorded', note: 'Each key joined to its row by the Register ID.', fx: 0.9 },
    { at: (p) => p.getByTestId('wb-refusal-key-pattern'), label: 'Refused', note: 'Not a Jira key. Nothing is recorded for this line.', fx: 0.9 },
    { at: (p) => p.getByTestId('wb-confirm'), label: 'Confirm', note: 'Only now are the keys recorded. The file is not kept.' },
  ] });
S({ id: '14-reg-baseline', batch: 'R', chapter: 14, kind: 'spotlight', vh: 1500, title: 'Baseline', what: 'Register, Baseline: the current-system document read, each row tagged Carried, Changed or New, some confirmed by a person.',
  async setup() {
    await reg(RB, 'baseline');
    if (!await page.getByTestId('baseline-counts').count()) {
      await page.getByTestId('baseline-file-input').setInputFiles(join(PACK, 'current-system-baseline.xlsx'));
      await page.getByTestId('baseline-mapping').waitFor({ timeout: 20000 }); await page.getByTestId('baseline-map-confirm').click();
    }
    await page.getByTestId('baseline-counts').waitFor({ timeout: 20000 }); await settle(page, 600);
    for (const id of ['R-0001', 'R-0002', 'R-0023']) {
      const r = page.locator(`tr[data-row="${id}"]`); const b = r.getByRole('button', { name: /^Confirm/ }).first();
      if (await b.count()) { await b.click(); await settle(page, 500); }
    }
    await top(page.getByTestId('baseline-counts'), 20);
  },
  clip: async (p) => span(p.getByTestId('baseline-counts'), p.locator('tr[data-row]').nth(4)),
  callouts: [
    { at: (p) => p.getByTestId('baseline-count-carried'), label: 'Carried', note: 'The same as a current-system item.' },
    { at: (p) => p.getByTestId('baseline-count-changed'), label: 'Changed', note: 'Not the same, but at least 50% alike by its words.' },
    { at: (p) => p.getByTestId('baseline-count-new'), label: 'New', note: 'Nothing in the current system is close.' },
    { at: (p) => p.locator('tr[data-row]').first(), label: 'A suggestion until confirmed', note: 'The matched text is beside the row. A person confirms or changes the tag.', fx: 0.6 },
  ] });

// ---------------------------------------------------------------- run
// Default run: read-only (A), open-but-unsaved (B) and, with --jira, the Jira shots (J). C (remove, save a version) and V (version 2) change the data and run only when named with --batch or --only.
const want = SHOTS.filter((s) => only ? only.includes(s.id) : batch ? batch.split(',').includes(s.batch) : (s.batch === 'A' || s.batch === 'B' || s.batch === 'N' || (s.batch === 'J' && jiraPort)));
const failed = [];
for (const def of want) {
  try {
    if (!def.keepPage) { await page.close().catch(() => {}); page = await ctx.newPage(); page.setDefaultTimeout(6000); }
    if (def.vh) await page.setViewportSize({ width: VW, height: def.vh });
    if (def.provider) await api.put('/api/settings/provider', { data: { active: def.provider } });
    await def.setup();
    await css(NO_CARET);
    if (def.auto) console.log(def.id, 'auto', def.auto);
    await capture(def);
  } catch (e) {
    console.error('FAILED', def.id, e.message.split('\n')[0]);
    if (PROBE) await page.screenshot({ path: join(PROBE, `${def.id}.png`), scale: 'css' }).catch(() => {});
    failed.push(def.id);
  } finally {
    if (def.teardown) await def.teardown().catch(() => {});
    if (def.provider) await api.put('/api/settings/provider', { data: { active: 'mock' } });
  }
}
await browser.close();
await api.dispose();
if (failed.length) { console.error('Failed:', failed.join(', ')); process.exitCode = 1; }
