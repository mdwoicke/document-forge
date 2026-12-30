// Content of the Document Forge manual. build.mjs turns this into manual.html and the PDF.
// Strings are trusted HTML. {{key}} is replaced by the value of that key in shots/FACTS.md (the build fails if one is missing).
// Notes on screen pages come from the callouts in shots/shots.json unless a page overrides them here.

/** The eleven stages, as the app names them (web/src/lib/stages.ts). */
export const STAGES = [
  { n: 1, label: 'Intake', purpose: 'Read the source documents, detect their type and remove personal data.', model: false, gate: 'You confirm "This is what I read"' },
  { n: 2, label: 'Understand', purpose: 'Turn the source into atomic, cited requirements.', model: true, gate: 'Requirement set approved' },
  { n: 3, label: 'Quality gate', purpose: 'Score requirements, find conflicts and gaps, and ask the right people.', model: true, gate: 'Blocking questions answered or accepted' },
  { n: 4, label: 'Design', purpose: 'Capability map, components, interfaces, data and flows.', model: true, gate: 'Design approved' },
  { n: 5, label: 'Backlog', purpose: 'Epics, features, stories and sub-tasks with acceptance criteria.', model: true, gate: 'Backlog approved' },
  { n: 6, label: 'Test cases', purpose: 'Positive, negative, boundary and non-functional cases.', model: true, gate: 'Test set approved' },
  { n: 7, label: 'Documents', purpose: 'Every delivery document, rendered from the graph.', model: true, gate: 'Each document can be marked reviewed' },
  { n: 8, label: 'Plan', purpose: 'Sprints, release plan, RAID and RACI.', model: false, gate: 'No approval step' },
  { n: 9, label: 'Jira', purpose: 'Export, dry-run, push and roll back.', model: false, gate: 'You confirm after a dry run' },
  { n: 10, label: 'Automation', purpose: 'A runnable test project generated from the graph.', model: false, gate: 'No approval step' },
  { n: 11, label: 'Test progress', purpose: 'Results, readiness and the release verdict.', model: false, gate: 'No approval step' },
];

/** Chapters as the design brief numbers them. stage = the app's stage number lit on the thread rail. */
export const CHAPTERS = [
  { n: 0, title: 'Welcome', rail: 'Welcome' },
  { n: 1, title: 'Getting in', rail: 'Getting in' },
  { n: 2, title: 'Intake', stage: 1 },
  { n: 3, title: 'Understand', stage: 2 },
  { n: 4, title: 'Quality gate', stage: 3 },
  { n: 5, title: 'Design', stage: 4 },
  { n: 6, title: 'Backlog', stage: 5 },
  { n: 7, title: 'Test cases', stage: 6 },
  { n: 8, title: 'Documents', stage: 7 },
  { n: 9, title: 'Plan', stage: 8 },
  { n: 10, title: 'Jira', stage: 9 },
  { n: 11, title: 'Automation', stage: 10 },
  { n: 12, title: 'Test progress', stage: 11 },
  { n: 13, title: 'The thread', allStages: true, rail: 'The thread' },
  { n: 14, title: 'Requirements register', rail: 'Register' },
  { n: 15, title: 'When things change', rail: 'Change' },
  { n: 16, title: 'Governance and settings', rail: 'Governance' },
  { n: 17, title: 'Reference', rail: 'Reference' },
];

export const PARTS = [
  { k: 'Part 1', title: 'Start here', chapters: [0, 1] },
  { k: 'Part 2', title: 'Read and question', chapters: [2, 3, 4] },
  { k: 'Part 3', title: 'Shape the work', chapters: [5, 6, 7, 8] },
  { k: 'Part 4', title: 'Deliver and measure', chapters: [9, 10, 11, 12] },
  { k: 'Part 5', title: 'Follow the thread', chapters: [13] },
  { k: 'Part 6', title: 'Bring a register', chapters: [14] },
  { k: 'Part 7', title: 'Change and control', chapters: [15, 16, 17] },
];

// ---------------------------------------------------------------- art (inline SVG)

const C = { paper: '#0C121B', surface: '#131E2E', chrome: '#111828', ink: '#EEF2F7', muted: '#9CABBE', line: '#243247', teal: '#56C8C1', tealTint: '#1A313E', amber: '#E7B552', green: '#73CF95', lineStrong: '#4C5C70' };
const MONO = `font-family="IBM Plex Mono"`;
const SERIF = `font-family="IBM Plex Serif"`;

/** The cover: a source page on the left, the thread through requirement, story and test, into a stack of delivery documents. */
export function coverArt() {
  const docLines = [];
  for (let i = 0; i < 13; i++) {
    const y = 96 + i * 14.5, hl = i === 6;
    const w = [118, 126, 104, 122, 96, 128, 120, 112, 126, 90, 118, 124, 70][i];
    docLines.push(hl
      ? `<rect x="104" y="${y - 6}" width="${w + 6}" height="11" rx="2" fill="${C.teal}" fill-opacity=".16"/><line x1="107" y1="${y}" x2="${104 + w}" y2="${y}" stroke="${C.teal}" stroke-width="3" stroke-linecap="round"/>`
      : `<line x1="107" y1="${y}" x2="${104 + w}" y2="${y}" stroke="${C.lineStrong}" stroke-width="2.4" stroke-linecap="round" stroke-opacity=".75"/>`);
  }
  const doc = `<g transform="rotate(-4 170 200)">
    <rect x="88" y="52" width="164" height="232" rx="6" fill="${C.surface}" stroke="${C.line}" stroke-width="1.2"/>
    <text x="104" y="76" ${MONO} font-size="8.5" letter-spacing="1.2" fill="${C.muted}">BRD · VERSION 1</text>
    ${docLines.join('')}
  </g>`;
  // the thread: from the highlighted sentence (about x 236, y 188 after rotation) to the stack
  const thread = `M238,186 C300,186 318,138 380,140 C432,142 446,206 506,204 C566,202 584,140 640,142 C690,144 712,196 770,190`;
  const node = (x, y, k, id) => `<g><rect x="${x - 44}" y="${y - 17}" width="88" height="34" rx="6" fill="${C.surface}" stroke="${C.teal}" stroke-opacity=".55"/>
    <text x="${x}" y="${y - 3}" text-anchor="middle" ${MONO} font-size="7.5" letter-spacing="1" fill="${C.muted}">${k}</text>
    <text x="${x}" y="${y + 9}" text-anchor="middle" ${MONO} font-size="9" font-weight="600" fill="${C.teal}">${id}</text></g>`;
  const docs = ['Requirements Traceability Matrix', 'Test Plan and Test Cases', 'Sprint Plan', 'RAID Log', 'Technical Specification'];
  const stack = docs.map((t, i) => {
    const x = 770 + (docs.length - 1 - i) * 16, y = 92 + i * 0 - (docs.length - 1 - i) * 14;
    const lines = [0, 1, 2, 3, 4, 5].map((j) => `<line x1="${x + 14}" y1="${y + 60 + j * 13}" x2="${x + 14 + [120, 96, 128, 110, 82, 118][j]}" y2="${y + 60 + j * 13}" stroke="${C.lineStrong}" stroke-width="2" stroke-linecap="round" stroke-opacity=".55"/>`).join('');
    return `<g><rect x="${x}" y="${y}" width="168" height="196" rx="6" fill="${C.surface}" stroke="${i === docs.length - 1 ? C.teal : C.line}" stroke-opacity="${i === docs.length - 1 ? 0.7 : 1}" stroke-width="1.2"/>
      <text x="${x + 14}" y="${y + 24}" ${MONO} font-size="7" letter-spacing="1" fill="${C.muted}">DELIVERY DOCUMENT</text>
      <text x="${x + 14}" y="${y + 42}" ${SERIF} font-size="11" font-weight="600" fill="${C.ink}">${t.length > 24 ? t.slice(0, 22) + '...' : t}</text>${lines}</g>`;
  }).join('');
  return `<svg viewBox="0 0 1000 337" preserveAspectRatio="xMidYMax meet" xmlns="http://www.w3.org/2000/svg">
    <defs><filter id="cglow" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="5"/></filter>
    <linearGradient id="cfade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${C.paper}" stop-opacity="0"/><stop offset="1" stop-color="${C.paper}" stop-opacity=".9"/></linearGradient></defs>
    ${doc}
    ${stack}
    <path d="${thread}" fill="none" stroke="${C.teal}" stroke-width="6" stroke-opacity=".25" filter="url(#cglow)"/>
    <path d="${thread}" fill="none" stroke="${C.teal}" stroke-width="2"/>
    <circle cx="238" cy="186" r="4.5" fill="${C.teal}"/>
    ${node(380, 140, 'REQUIREMENT', 'REQ')}${node(506, 204, 'STORY', 'STO')}${node(640, 142, 'TEST', 'TC')}
    <circle cx="770" cy="190" r="5" fill="${C.teal}"/><circle cx="770" cy="190" r="10" fill="none" stroke="${C.teal}" stroke-opacity=".4"/>
    <rect x="0" y="300" width="1000" height="37" fill="url(#cfade)"/>
  </svg>`;
}

/** Back cover: the thread closes into a check mark. */
export function backArt() {
  const d = 'M0,96 C40,96 52,52 92,54 C132,56 146,104 182,100 C200,98 204,74 216,72';
  return `<svg viewBox="0 0 300 140" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
    <defs><filter id="bglow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3"/></filter></defs>
    <circle cx="240" cy="70" r="40" fill="${C.tealTint}" stroke="${C.teal}" stroke-width="1.2"/>
    <path d="${d} L232,88 L262,52" fill="none" stroke="${C.teal}" stroke-width="6" stroke-opacity=".28" filter="url(#bglow)"/>
    <path d="${d}" fill="none" stroke="${C.teal}" stroke-width="1.6"/>
    <path d="M216,72 L232,88 L262,52" fill="none" stroke="${C.teal}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="0" cy="96" r="2.4" fill="${C.teal}"/>
  </svg>`;
}

/** The thread across an opener: Source sentence > Requirement > Story > Test > Result; `lit` holds the indexes to highlight. */
export function openerThread(lit = [], note = '') {
  const chips = [
    { k: 'Source sentence', t: 'The sentence in the BRD', st: 'Stage 1 · Intake' },
    { k: 'Requirement', t: 'One atomic, cited rule', st: 'Stages 2 and 3' },
    { k: 'Story', t: 'A unit of work to build', st: 'Stages 4 and 5' },
    { k: 'Test', t: 'A case that proves it', st: 'Stages 6 and 10' },
    { k: 'Result', t: 'Passed, failed or not run', st: 'Stage 11' },
  ];
  const W = 1000, cw = 160, ch = 70, xs = [92, 296, 500, 704, 908], ys = [96, 136, 96, 136, 96];
  const all = lit === 'all';
  const isLit = (i) => all || lit.includes(i);
  let d = `M-60,${ys[0] + 24} C-10,${ys[0] + 24} ${xs[0] - cw / 2 - 30},${ys[0]} ${xs[0] - cw / 2},${ys[0]}`;
  for (let i = 0; i < 4; i++) {
    const a = xs[i] + cw / 2, b = xs[i + 1] - cw / 2;
    d += ` L${a},${ys[i]} C${a + 22},${ys[i]} ${b - 22},${ys[i + 1]} ${b},${ys[i + 1]}`;
  }
  d += ` L${xs[4] + cw / 2},${ys[4]} C${xs[4] + cw / 2 + 30},${ys[4]} ${W + 10},${ys[4] + 24} ${W + 60},${ys[4] + 24}`;
  const chipsSvg = chips.map((c, i) => {
    const x = xs[i] - cw / 2, y = ys[i] - ch / 2, on = isLit(i);
    return `<g>
      ${on ? `<rect x="${x - 4}" y="${y - 4}" width="${cw + 8}" height="${ch + 8}" rx="12" fill="${C.teal}" fill-opacity=".22" filter="url(#oglow)"/>` : ''}
      <rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="8" fill="${on ? C.tealTint : C.surface}" stroke="${on ? C.teal : C.line}" stroke-width="${on ? 1.6 : 1.1}"/>
      <text x="${x + 14}" y="${y + 24}" ${MONO} font-size="10" letter-spacing="1.4" font-weight="600" fill="${on ? C.teal : C.muted}">${c.k.toUpperCase()}</text>
      <text x="${x + 14}" y="${y + 47}" font-family="IBM Plex Sans" font-size="13" fill="${on ? C.ink : C.muted}">${c.t}</text>
      <text x="${xs[i]}" y="${ys[i] + ch / 2 + 22}" text-anchor="middle" ${MONO} font-size="9.5" letter-spacing="1.2" fill="${on ? C.teal : C.lineStrong}">${c.st.toUpperCase()}</text>
    </g>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} 200" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">
    <defs><filter id="oglow" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="7"/></filter>
    <filter id="tglow" x="-5%" y="-50%" width="110%" height="200%"><feGaussianBlur stdDeviation="3"/></filter></defs>
    <path d="${d}" fill="none" stroke="${C.teal}" stroke-width="6" stroke-opacity=".22" filter="url(#tglow)"/>
    <path d="${d}" fill="none" stroke="${C.teal}" stroke-width="1.8"/>
    ${chipsSvg}
    ${note ? `<text x="${W / 2}" y="196" text-anchor="middle" ${MONO} font-size="9" letter-spacing="1.2" fill="${C.muted}">${note}</text>` : ''}
  </svg>`;
}

// ---------------------------------------------------------------- pages

const marks = [
  ['<span class="smark approved"></span>', 'Approved', 'A green filled mark with a tick. A person approved this stage.'],
  ['<span class="smark awaiting"></span>', 'Waiting for a person', 'Amber. Not approved yet, or a question needs an answer.'],
  ['<span class="smark ready"></span>', 'Ready', 'Hollow. Ready to run, not approved yet.'],
  ['<span class="smark open"></span>', 'Open', 'Hollow and dotted. Open, with no approval step.'],
  ['<span class="smark locked"></span>', 'Locked', 'A small square. An earlier stage must be approved first.'],
  ['<span class="smark stale"></span>', 'Stale', 'Red and dashed. The source changed after approval.'],
  ['<span class="tag amber" style="white-space:normal;height:auto;line-height:1.35">Assumption: not stated in the source</span>', '', 'No sentence supports this item. It stays amber until a person confirms it.'],
];

export const PAGES = [
  { type: 'cover', date: 'Updated 21 December 2026', promise: 'Drop in a requirements document. Get the whole delivery package, traceable to the sentence.' },
  { type: 'contents', railChapter: 0, chapter: undefined, id: 'contents', split: 3 },

  { type: 'html', chapter: 0, id: 'whats-new', title: 'What is new in this edition', lede: 'The first edition was dated 14 December 2026. Since then the app has gained the features below. The screenshots of the app were taken again on 21 December. The number beside each feature is its page.',
    html: ({ pageOf }) => {
      const groups = [
        ['Added 21 December', [
          ['p-reg-tabs', 'Requirements register', 'A workbook, word for word, to a Jira file.'],
          ['p-flows', 'Flow viewer', 'Full screen, Whole and Fit.'],
          ['p-flow-download', 'Flow pictures', 'SVG or PNG, with the marking.'],
          ['p-trace-popped', 'Pop out the chart', 'The chain behind a question.'],
          ['p-stakeholders', 'Name the stakeholders', 'Roles with no named person.'],
        ]],
        ['Added 19 December', [
          ['p-questions', 'Questions', 'Each open question, its age and what waits.'],
          ['p-waits', 'Slip alerts and dependencies', 'What waits on what, and what moved.'],
          ['p-gates', 'Review gates', 'Outside reviews the work needs, and when to ask.'],
          ['p-matrix', 'Traceability', 'Each requirement, source to status, and what is missing.'],
          ['p-package', 'Review package', 'A dated zip of that evidence for an auditor.'],
          ['p-objectives', 'Objectives', 'How much of each objective is built, tested and accepted.'],
        ]],
        ['See the impact', [
          ['p-pins', 'Impact pins on the flows', 'Numbered pins show the work, questions and risks that touch each step.'],
          ['p-poles', 'Long poles', 'The unanswered questions that hold up go-live, ranked, with a slider to test a later answer.'],
          ['p-split', 'Watch it split', 'One requirement and the stories behind it, with five readiness lights.'],
          ['p-wall', 'Test wall', 'Every test as one square, for a team-room screen.'],
        ]],
        ['Work with people', [
          ['p-home', 'A home page for each role', 'What waits on you, most urgent first.'],
          ['p-share', 'Packs to send, replies to bring back', 'One document per role with everything you need from them.'],
          ['p-storyboard', 'Storyboard', 'What each agent does, stage by stage, as slides.'],
        ]],
        ['Keep up with change', [
          ['p-bring', 'Bring in another document', 'Meeting notes, an FRD or a layout, walked through to new versions.'],
          ['p-decisions', 'Decision trail', 'Decisions found in meeting notes, for you to accept or dismiss.'],
          ['p-refresh', 'Refresh documents', 'New versions of every affected document, with the changes listed by document.'],
          ['p-generations', 'Compare generations', 'The current specification beside the next one.'],
          ['p-flowtalk', 'Change a flow by typing', 'Say the change; see it drawn before you accept it.'],
        ]],
      ];
      return `<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:5mm;margin-top:6mm">${groups.map(([g, items]) => `<div><div class="eyebrow" style="margin-bottom:2.5mm"><span class="t">${g}</span></div><table class="t" style="table-layout:fixed"><colgroup><col><col style="width:11mm"></colgroup><tbody>${items.map(([id, t, d]) => `<tr><td><b>${t}</b><br>${d}</td><td class="c teal" style="font-family:var(--mono)">${pageOf(id)}</td></tr>`).join('')}</tbody></table></div>`).join('')}</div>
      `;
    } },

  // ---------------- 0 Welcome
  { type: 'html', chapter: 0, id: 'welcome', title: 'Welcome to Document Forge', lede: 'Document Forge reads a business or functional requirements document and builds the delivery package from it. Every item points back to the sentence that justifies it, and a person approves each stage before the next one starts.',
    html: `<div style="display:grid;grid-template-columns:1.25fr 1fr;gap:10mm;margin-top:7mm;flex:1;min-height:0">
      <div class="cards" style="grid-template-columns:1fr 1fr;align-content:start">
        <div class="card"><div class="eyebrow"><span class="t">Delivery leads</span></div><h3>One package, one source</h3><p>The plan, the RAID log and the status report come from the same project graph as the backlog, so they agree with each other.</p></div>
        <div class="card"><div class="eyebrow"><span class="t">Business analysts</span></div><h3>Requirements you can defend</h3><p>Each requirement cites its sentence. Gaps become questions addressed to the role that can answer them.</p></div>
        <div class="card"><div class="eyebrow"><span class="t">Testers</span></div><h3>Cases, scripts and results</h3><p>Test cases, a runnable automation project and a dashboard that answers "Can we ship?" with its evidence.</p></div>
        <div class="card"><div class="eyebrow"><span class="t">Sponsors</span></div><h3>See why, not just what</h3><p>From any result, story or document line, follow the thread back to the sentence someone wrote.</p></div>
        <div class="card" style="grid-column:1 / -1;border-left:3px solid var(--amber)"><div class="eyebrow amber" style="color:var(--amber)">Internal delivery use only</div><p>Use synthetic or scrubbed documents. Personal details are masked at intake, but that is a safety net, not permission. The pictures show the synthetic sample project <b>Harborview Eligibility File Intake</b> (key <code>HEFI</code>); chapter 14 shows the synthetic VCDP register.</p></div>
      </div>
      <div>
        <div class="eyebrow" style="margin-bottom:3mm"><span class="t">How to read the marks</span></div>
        <table class="t" style="table-layout:fixed"><colgroup><col style="width:46%"><col></colgroup><tbody>${marks.map(([m, k, v]) => `<tr><td style="white-space:${k ? 'nowrap' : 'normal'}">${m}${k ? ` <b style="margin-left:1.6mm">${k}</b>` : ''}</td><td>${v}</td></tr>`).join('')}</tbody></table>
        <p style="font-size:8.6pt;margin-top:4mm" class="muted">Colour always means the same thing: <span class="teal">teal</span> is where you are and the thread, <span class="amber">amber</span> needs a person, <span style="color:var(--red)">red</span> is a failure or conflict, <span style="color:var(--green)">green</span> is passed or approved.</p>
      </div>
    </div>` },
  { type: 'html', chapter: 0, id: 'idea', title: 'The idea in one page', lede: 'Eleven stages, in order. A stage stays locked until a person approves the one before it, so nothing reaches your backlog, your documents or Jira without a human check.',
    html: () => `<div class="pipe"><div class="line"></div>${STAGES.map((s) => `<div class="st${s.model ? ' model' : ''}"><div class="node">${s.n}</div><div class="nm">${s.label}</div><div class="pp">${s.purpose}</div><div class="gate ${/No approval/.test(s.gate) ? 'muted' : 'teal'}">${s.gate}</div></div>`).join('')}</div>
      <p style="font-size:8.2pt;margin-top:4mm" class="muted"><span style="display:inline-block;width:3mm;height:3mm;border-radius:50%;background:var(--teal);vertical-align:-.5mm"></span> &nbsp;A filled node means the stage drafts with a model (or replays a recorded one). The others are computed from what you approved.</p>
      <div class="figs" style="margin-top:auto">
        <div class="fig"><div class="v">{{requirements}}</div><div class="l">Requirements in the sample</div><p>Each one drawn from a sentence in the Harborview BRD and its companion files.</p></div>
        <div class="fig"><div class="v">{{test_cases}}</div><div class="l">Test cases</div><p>Positive, negative, boundary and non-functional, each linked to the requirement it checks.</p></div>
        <div class="fig"><div class="v">{{documents}}</div><div class="l">Delivery documents</div><p>Specification, design, planning, testing, release and scrum documents, rendered from one graph.</p></div>
      </div>` },

  // ---------------- 1 Getting in
  { type: 'screen', chapter: 1, id: 'p-projects', shot: '01-projects', compact: true, title: 'Sign in and pick a project', lede: 'Sign in with the account your admin gave you; at the first sign-in you choose a new password. The Projects page lists every project and loads the synthetic sample in one click.',
    tryit: ['Open <b>http://&lt;this computer&gt;:4850</b> and sign in.', 'Choose <b>Load the sample project</b>.', 'Open <b>Harborview Eligibility File Intake</b>.'],
    inset: { shot: '01-login', title: 'Sign in', caption: 'each person has their own account', maxH: 40 } },
  { type: 'screen', chapter: 1, id: 'p-shell', shot: '01-shell-palette', compact: true, title: 'Find your way around', lede: 'Every stage sits in the same frame: the eleven stages on the left, the source document on the right, and the top bar with what waits for you. Home sits above the stages; Share, Change, Decisions, Traceability, Objectives, Governance and Settings sit below them.',
    tryit: ['Press <kbd>Ctrl</kbd> <kbd>K</kbd> and type a stage name or an id such as <code>REQ-014</code>.', 'Press <kbd>?</kbd> to see every shortcut.', 'Choose the amber badge in the top bar to see what waits for a person.'] },

  { type: 'screen', chapter: 1, id: 'p-home', shot: '01-home', compact: true, title: 'Start from what waits on you', lede: 'Home shows one role\'s work: its open questions, the assumptions it must confirm and the approvals it owns, most urgent first. Below that, it shows the agent that works beside the role and what it drafted.',
    tryit: ['Open <b>Home</b> at the top of the stage list.', 'Choose your role; the browser remembers it.', 'Choose <b>Answer</b>, <b>Confirm</b> or the link on an item to act on it.'] },
  { type: 'screen', chapter: 1, id: 'p-storyboard', shot: '01-storyboard', compact: true, title: 'Show someone what the agents do', lede: 'The storyboard walks through the project stage by stage: who owns it, the agent beside them, what went in, what came out and the human gate. Use it to explain the process to people who have not seen the app.',
    tryit: ['On <b>Home</b>, choose <b>Play the storyboard</b>.', 'Choose <b>Play</b>, or step with the arrow keys.', 'Choose <b>Download slides (PowerPoint)</b> to take it to a meeting.'] },

  // ---------------- Part 2
  { type: 'opener', part: 'Part 2', big: '02', lit: [0, 1], why: 'The rest of the package is only as good as what was read. Here Document Forge reads your documents, turns sentences into requirements, and questions them before anyone designs or builds anything.' },
  { type: 'screen', chapter: 2, id: 'p-intake', shot: '02-intake', compact: true, title: 'Drop in your documents', lede: 'Intake reads each file, detects its type, splits it into numbered sentences and masks personal data. A person confirms what was read before anything is drafted.',
    tryit: ['Choose <b>1 Intake</b> in the stage list.', 'Drop a BRD or FRD on the drop zone, or choose a file.', 'Check each detected type, then choose <b>Confirm what I read</b>.'],
    inset: { shot: '02-intake-read', title: 'What was read', caption: 'detected type, sentences and outline', maxH: 26 } },
  { type: 'screen', chapter: 3, id: 'p-understand', shot: '03-understand', title: 'Requirements drawn from sentences', lede: 'Understand turns the source into atomic requirements, each with a type, a priority, a capability and the sentences it cites. The sample has {{requirements}} of them.',
    tryit: ['Choose <b>2 Understand</b>.', 'Type an id, a word or a type in the filter box.', 'Select a requirement to see its sentence on the right.'] },
  { type: 'screen', chapter: 3, id: 'p-understand-src', shot: '03-understand-source', title: 'Click a requirement, see its sentence', lede: 'Select a requirement and the sentence it came from is underlined in the source panel, while the trace strip opens beneath. Anything no sentence supports is marked as an assumption in amber.',
    tryit: ['Select a requirement and press <kbd>Enter</kbd>.', 'Read the underlined sentence on the right.', 'Press <kbd>E</kbd> to edit the wording.'] },
  { type: 'screen', chapter: 4, id: 'p-quality', shot: '04-quality-scores', title: 'Scores and rewrites', lede: 'The quality gate scores every requirement for clarity, testability and completeness. {{below_60}} of the sample\'s requirements score below 60 and come with a suggested rewrite.',
    tryit: ['Choose <b>3 Quality gate</b>.', 'Open <b>Scores and rewrites</b>; the lowest come first.', 'Open <b>Conflicts and duplicates</b> to see both sides of each.'] },
  { type: 'pair', chapter: 4, id: 'p-quality-2', maxH: 72, title: 'Ask the right people', lede: 'Gaps become questions addressed to a named role. Answer one, or accept it as an assumption and say what value you assume; the gate opens when the blocking ones are settled.',
    tryit: ['Open the <b>Open questions</b> tab and pick one.', 'Type an answer and choose <span class="btn primary">Save answer</span>, or <span class="btn">Accept as assumption</span>.', 'Approve the stage in the bar at the bottom.'],
    cols: [{ kicker: 'Open questions', title: 'Who has to answer', shot: '04-quality-questions' }, { kicker: 'Overview', title: 'The gate and who approved it', shot: '04-quality-gate' }] },

  { type: 'pair', chapter: 4, id: 'p-share', maxH: 76, title: 'Send a pack, bring the reply back', lede: 'Share prepares one document per role with every question, assumption and decision you need from them. The app never sends email: you download the pack or copy the email, then import the reply and choose what to record.',
    tryit: ['Open <b>Share</b> and choose <span class="btn">Review pack</span> beside a role.', 'Edit the wording, then <b>Save and download Word</b>.', 'When the reply arrives, open <b>Packs</b>, import it and check each answer.'],
    cols: [{ kicker: 'Share', title: 'One pack per role or party', shot: '04-share' }, { kicker: 'Review', title: 'The pack as it will be sent', shot: '04-share-review' }] },

  { type: 'screen', chapter: 4, id: 'p-questions', shot: '04-questions-queue', compact: true, title: 'Questions: who owes an answer', lede: 'Questions lists everything the project still needs to hear from the business: who is asked, for how long, and which stories wait for the answer. Pick a role, then send its owner the page link: they sign in and see their own list.',
    tryit: ['Choose <b>Questions</b> in the left menu.', 'Pick a role under <b>Whose questions?</b>', 'Choose <b>Holding up stories</b> to see the urgent ones.'] },
  { type: 'spot', chapter: 4, id: 'p-questions-2', shot: '04-question-age', wide: true, tight: true, maxH: 70, title: 'How long has it waited?', lede: 'Each question shows its age in working days, when it was asked and what waits for it. Answer it here, or prepare a pack for the role that can.',
    tryit: ['Read <b>Waiting</b> for the latest date that keeps go-live.', 'Choose <b>Confirm or answer</b>, or <b>Prepare a pack for this role</b>.', 'Open <b>Follow-up time</b> and save the number your team agrees.'],
    after: `<div class="cards" style="grid-template-columns:1fr 1fr 1fr;margin-top:5mm">
      <div class="card"><div class="eyebrow"><span class="t">When the clock runs</span></div><p>It starts the day the question was raised in this project. An assumption nobody confirmed keeps it running. An answer stops it. If the question moves to another role, a second figure counts from that day.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">Follow-up time</span></div><p>Questions are marked for follow-up after 5 working days with the same role. That number is a placeholder until an author or admin saves one.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">What age does not say</span></div><p>An old question can mean a full desk, or that nobody asked. The page groups by role and never ranks people.</p></div>
    </div>` },
  // ---------------- Part 3
  { type: 'opener', part: 'Part 3', big: '03', lit: [1, 2, 3], why: 'With approved requirements in hand, Document Forge drafts the design, the backlog, the test cases and the delivery documents. Each item is linked to the requirement it serves, so a change upstream can be followed all the way down.' },
  { type: 'screen', chapter: 5, id: 'p-design', shot: '05-design-components', compact: true, title: 'The design, item by item', lede: 'Design drafts the capability map, components, interfaces, data dictionary, source-to-target mappings, flows, risks and glossary. Every item lists the requirements it serves.',
    tryit: ['Choose <b>4 Design</b>.', 'Open the <b>Components</b> tab and select one.', 'Press <kbd>T</kbd> to see what depends on it.'],
    inset: { shot: '05-design-interfaces', title: 'Interfaces', caption: 'every exchange of data with another party', maxH: 40 } },
  { type: 'screen', chapter: 5, id: 'p-flows', shot: '05-design-flow', compact: true, title: 'Future-state flows', lede: 'Each process the requirements change is drawn as a swimlane flow in the diagram viewer, one flow at a time. Pick a flow from the list. The address keeps the tab and the flow, so a link such as <code>#/p/HEFI/design?tab=flows&amp;flow=FLW-01</code> opens the same flow.',
    tryit: ['On <b>4 Design</b>, open the <b>Flows</b> tab.', 'Choose a flow in the list.', 'Drag to move; hold <kbd>Ctrl</kbd> and scroll to zoom.'] },
  { type: 'screen', chapter: 5, id: 'p-flow-full', shot: '05-flow-full', compact: true, title: 'Full screen, Whole and Fit', lede: 'Choose <b>Full screen</b>, or press <kbd>F</kbd>, and the flow fills the window. <b>Whole</b> fits all of it on the screen; <b>Fit</b> goes back to the opening view. The side panel holds the box to change the flow and the trays of items. <kbd>Esc</kbd> leaves.',
    tryit: ['Choose <b>Full screen</b> above the flow.', 'Choose <b>Whole</b>, then zoom in on a step.', 'Press <kbd>Esc</kbd> to go back.'] },
  { type: 'stack', chapter: 5, id: 'p-flow-download', title: 'Take a picture of a flow', lede: 'Download one flow as an SVG or PNG picture, with the pin numbers or without. The marking footer sits under the drawing. Every download is recorded in the audit log.',
    tryit: ['Choose <b>Download</b> above the flow.', 'Tick <b>Include pins in the picture</b> if you want them.', 'Choose <b>SVG picture</b> or <b>PNG picture</b>.'],
    items: [
      { kicker: 'Download menu', title: 'This flow as a picture, or every flow as draw.io', shot: '05-flow-download', maxH: 25 },
      { kicker: 'The PNG', title: 'The foot of the picture, shown here in navy (the file itself is on white)', shot: '05-flow-png', maxH: 34 },
      { kicker: 'Governance', title: 'The download in the audit log', shot: '15-audit-download', maxH: 15 },
    ] },
  { type: 'screen', chapter: 5, id: 'p-pins', shot: '05-pins', title: 'Impact pins: what touches each step', lede: 'Each future-state flow carries numbered pins. A pin marks a step, and opens the stories, components, interfaces, mappings, questions and risks that may touch it. Teal means every item has a source sentence; amber means at least one does not.',
    tryit: ['On <b>4 Design</b>, open the <b>Flows</b> tab.', 'Click a numbered pin on the flow.', 'Click an item in the trays below to jump to its pin.'] },
  { type: 'pair', chapter: 5, id: 'p-pins-2', title: 'Read a pin, then follow it back', lede: 'The app suggests where each item belongs from shared words, the lane and the kind of work. If no step clearly wins, the item stays on pin 0, the whole flow. A suggestion stays a suggestion until a person places it.',
    tryit: ['Open a pin and read <b>Why here</b> on an item.', 'If it is wrong, choose another step in <b>Move to</b>.', 'Hide the trays you do not need with the buttons above them.'],
    cols: [{ kicker: 'The pin panel', title: 'What may touch this step', shot: '05-pins-panel', maxH: 92 }, { kicker: 'The trays', title: 'Every item under the flow', shot: '05-pins-trays' }] },
  { type: 'spot', chapter: 5, id: 'p-flowtalk', shot: '05-flow-talk', width: 150, title: 'Change a flow by typing', lede: 'Choose <b>Change this flow</b> and type the change in plain words. It comes back as a drawing with every edit marked, and the documents it would alter. The saved flow does not change until you accept.',
    tryit: ['Choose <b>Change this flow</b> above the drawing.', 'Type a change such as "Rename X to Y", then choose <b>Propose</b>.', 'Untick anything you do not want, then <b>Accept</b>.'] },
  { type: 'screen', chapter: 6, id: 'p-backlog', shot: '06-backlog-detail', title: 'A backlog you can trace', lede: 'Backlog splits each requirement into the real units of work behind it: epics, features, stories and sub-tasks with acceptance criteria and points. Every story is checked against INVEST.',
    tryit: ['Choose <b>5 Backlog</b>.', 'Expand an epic, then a feature.', 'Select a story; press <kbd>J</kbd> and <kbd>K</kbd> to move through them.'],
    inset: { shot: '06-backlog', title: 'The tree', caption: 'epics, features, stories and sub-tasks', maxH: 40 } },
  { type: 'screen', chapter: 6, id: 'p-split', shot: '06-split', title: 'Watch one requirement split', lede: 'See a single requirement on top and the stories it became underneath. Five lights on each story say whether it is ready to build, and you can split, merge or move stories from here.',
    tryit: ['On <b>5 Backlog</b>, choose <b>Watch it split</b>.', 'Find another requirement by id or words.', 'Read the amber lights first: they say what is missing.'] },
  { type: 'screen', chapter: 7, id: 'p-tests', shot: '07-tests', compact: true, title: 'Test cases for every requirement', lede: 'Test cases are drafted per requirement: positive, negative, boundary and non-functional. The sample has {{test_cases}}, grouped under the requirements they verify.',
    tryit: ['Choose <b>6 Test cases</b>.', 'Pick a type, or search by id, title or requirement.', 'Choose <b>Open</b> on a test to read its steps.'] },
  { type: 'pair', chapter: 7, id: 'p-tests-2', title: 'Steps, data and coverage', lede: 'Each test lists its steps, its data and the outcome it expects. The coverage tab shows, for every requirement, which stories and tests cover it, so gaps stand out before anyone writes code.',
    tryit: ['Open a test case and read its steps.', 'Open the <b>Coverage</b> tab.', 'Click a red must-have cell to see the fixes.'],
    cols: [{ kicker: 'One test', title: 'What it checks and how', shot: '07-test-detail' }, { kicker: 'Coverage', title: 'Gaps at a glance', shot: '07-coverage-map' }] },
  { type: 'screen', chapter: 8, id: 'p-docs', shot: '08-documents-library', compact: true, shotWidth: 180, title: '{{documents}} documents from one graph', lede: 'Documents renders every delivery document from the project graph, so an edit to an item shows up in every document that uses it. Open one to read, edit, version or export it.',
    tryit: ['Choose <b>7 Documents</b>.', 'Open the Technical Specification.', 'Choose <b>Download the whole package (.zip)</b> for everything at once.'],
    inset: { shot: '08-export-menu', title: 'Export', caption: 'Word, PDF or Markdown for every document', maxH: 44 } },
  { type: 'pair', chapter: 8, id: 'p-doc-open', title: 'Read, edit and keep versions', lede: 'A document reads like the finished file, with real ids you can click. Edit any block: your edit is kept with your name on it, and a later regeneration never overwrites it.',
    tryit: ['Open a document and select a block.', 'Press <kbd>E</kbd>, edit it, and press <kbd>Ctrl</kbd> <kbd>Enter</kbd> to save.', 'Choose <b>Versions</b> to save one before you share it.'],
    cols: [{ kicker: 'Read', title: 'A document, block by block', shot: '08-document-open' }, { kicker: 'Edit', title: 'Change one block in place', shot: '08-document-edit' }] },
  { type: 'pair', chapter: 8, id: 'p-refresh', title: 'Refresh every affected document', lede: 'When an answer, an edit or a new source changes the project, Refresh finds every document that now reads differently, saves a new version of each in one step, and lists the changes document by document. Earlier versions are kept.',
    tryit: ['On <b>7 Documents</b>, choose <b>Refresh documents</b>.', 'Check which documents changed, and why.', 'Choose <b>Create new versions</b>, then read or export the changes.'],
    cols: [{ kicker: 'Before', title: 'What changed, and the cause', shot: '08-refresh' }, { kicker: 'After', title: 'Every change, by document', shot: '08-refresh-deltas' }] },
  { type: 'screen', chapter: 8, id: 'p-generations', shot: '08-generations', compact: true, title: 'Compare two generations of a specification', lede: 'Put the current specification, uploaded as a template, beside the next generation drafted from the new requirements. Each section says whether it was carried over, changed, new or dropped.',
    tryit: ['Open the <b>Technical Specification</b>.', 'Choose <b>Compare generations</b>.', 'Read down the two columns, or switch to <b>Slider</b>.'] },
  { type: 'gallery', chapter: 8, id: 'p-diagrams', title: 'Diagrams drawn for you', lede: 'Documents carry diagrams built from the same graph, drawn in the app and in the Word and PDF exports.', cols: 3, rows: 2, dark: true,
    items: [
      { shot: '08-diagram-context', kicker: 'High-Level Design', title: 'Solution context' },
      { shot: '08-diagram-component', kicker: 'High-Level Design', title: 'Component view' },
      { shot: '08-diagram-flow', kicker: 'Process Flows', title: 'A whole flow in stages' },
      { shot: '08-diagram-cutover', kicker: 'Cutover and Rollback Plan', title: 'Cutover timeline' },
      { shot: '08-diagram-rollback', kicker: 'Cutover and Rollback Plan', title: 'Rollback decision tree' },
      { shot: '08-diagram-critical-path', kicker: 'Sprint Plan', title: 'Critical path, sprint by sprint' },
    ] },
  { type: 'gallery', chapter: 8, id: 'p-gallery', title: 'What the package looks like', lede: 'Eight of the {{documents}} generated documents, each built from the same project graph and naming items by their real ids.', cols: 4, rows: 2,
    items: [
      { shot: '08-thumb-hld', kicker: 'Design', title: 'High-Level Design', caption: 'The component view, then the capabilities.' },
      { shot: '08-thumb-process-flows', kicker: 'Design', title: 'Process Flows', caption: 'Each flow split into stages that fit on a page.' },
      { shot: '08-thumb-dependency-map', kicker: 'Design', title: 'Dependency Map', caption: 'An overview of all systems and how they connect.' },
      { shot: '08-thumb-sprint-plan', kicker: 'Planning', title: 'Sprint Plan', caption: 'Sprints drawn in groups, with their stories and points.' },
      { shot: '08-thumb-release-plan', kicker: 'Planning', title: 'Release Plan', caption: 'Milestones from build to hypercare.' },
      { shot: '08-thumb-raci', kicker: 'Planning', title: 'RACI Matrix', caption: 'Who is responsible, accountable, consulted, informed.' },
      { shot: '08-thumb-rtm', kicker: 'Testing', title: 'Requirements Traceability Matrix', caption: 'Each requirement with its stories and tests.' },
      { shot: '08-thumb-data-dictionary', kicker: 'Design', title: 'Data Dictionary', caption: 'Every field with type, length and position.' },
    ] },

  // ---------------- Part 4
  { type: 'opener', part: 'Part 4', big: '04', lit: [2, 3, 4], why: 'Now the package goes to work. The plan sequences the stories, Jira receives them, the automation project runs the tests, and the dashboard tells you whether you can ship, with the evidence beside each answer.' },
  { type: 'screen', chapter: 9, id: 'p-plan', shot: '09-plan-sprints', compact: true, title: 'A plan that follows the backlog', lede: 'Plan places the approved stories in sprints, in dependency order, ready work first, with holidays taken off capacity. The sample needs {{sprints}} sprints at {{sprint_velocity}} story points each. It is a forecast, not a commitment.',
    tryit: ['Choose <b>8 Plan</b>.', 'Choose <b>Sprint settings</b> and change the velocity.', 'Open <b>More</b>, then <b>RAID</b>.'],
    inset: { shot: '09-plan-raid', title: 'RAID', caption: 'risks, assumptions, issues, dependencies', maxH: 40 } },
  { type: 'screen', chapter: 9, id: 'p-critical', shot: '09-plan-critical-path', title: 'What sets go-live', lede: 'The Dependencies tab draws the chain of stories that sets the go-live date and shows each story\'s slack. Slip a story in a what-if and see what moves; a what-if is never saved.',
    tryit: ['On <b>8 Plan</b>, open the <b>Dependencies</b> tab.', 'Choose <b>Play the path</b>.', 'Slip a story and watch go-live.'] },
  { type: 'screen', chapter: 9, id: 'p-poles', shot: '09-long-poles', compact: true, title: 'Long poles: what go-live waits for', lede: 'A long pole is an unanswered question, or a delivery from another party, that stories cannot finish without. The app ranks them by slack: how long the answer can wait before go-live moves. The sample has {{long_poles}}.',
    tryit: ['On <b>8 Plan</b>, open the <b>Long poles</b> tab.', 'Start with the first card; it has the least slack.', 'Choose <b>Copy summary</b> and send it to whoever owes the answer.'] },
  { type: 'pair', chapter: 9, id: 'p-poles-2', title: 'What the slider tells you', lede: 'The slider asks one question: if the answer arrives on this date, when do we go live? Drag it past the amber tick and the plan grows. It is a what-if: nothing is saved and the plan does not change.',
    tryit: ['Drag <b>Answered by</b> to the date you expect.', 'Watch the go-live line change from green to red.', 'Use the latest safe date as the deadline you ask for.'],
    cols: [{ kicker: 'Q-04 answered by 14 June', title: 'In time: go-live holds', shot: '09-long-pole-safe' }, { kicker: 'Q-04 answered by 26 July', title: 'Three sprints late: so is go-live', shot: '09-long-pole-late' }],
    after: `<div class="cards" style="grid-template-columns:1fr 1fr 1fr;margin-top:6mm">
      <div class="card"><div class="eyebrow"><span class="t">Why "long pole"</span></div><p>The longest pole in a tent sets how high the tent stands. The longest wait in a plan sets when you go live. Shorten a lesser wait and the date stays the same.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">The sample</span></div><p>Q-04 asks the Business Sponsor which files must be acknowledged. Four stories wait for the answer. By 14 June, go-live stays at 21 September 2027. Each sprint later costs one sprint.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">What to do with it</span></div><p>Chase the cards with the least slack first, and give each person the latest safe date. Record the answer in the Quality gate and the card leaves the list.</p></div>
    </div>` },
  { type: 'screen', chapter: 9, id: 'p-gates', shot: '09-gates', compact: true, title: 'Review gates: ask in time', lede: 'Compliance, privacy, security, legal, database and vendor teams review work on their own calendars. The app suggests which reviews the work needs, quotes the words that say so, and gives the latest date to send each request.',
    tryit: ['On <b>8 Plan</b>, open the <b>Review gates</b> tab.', 'Read the quoted words, then <b>Confirm</b> or <b>Dismiss</b>.', 'Choose <b>Copy summary</b> for the team you are asking.'] },
  { type: 'spot', chapter: 9, id: 'p-gates-2', shot: '09-gates-leads', wide: true, maxH: 56,
    tryit: ['Open <b>Lead times</b> on the Review gates tab.', 'Type the number a team gives you.', 'Choose <b>Save</b>, even if it is still 10.'], title: 'Set the lead times first', lede: 'Your documents do not say how long a review takes, so every type starts at 10 working days, marked as a placeholder. Ask each team, save its number, and its dates stop being provisional.',
    after: `<div class="cards" style="grid-template-columns:1fr 1fr 1fr;margin-top:5mm">
      <div class="card"><div class="eyebrow"><span class="t">How the date is found</span></div><p>Start at the first day of the sprint that builds the story. Count back the lead time in working days, skipping weekends, US federal holidays and the year-end break.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">Where suggestions come from</span></div><p>Built-in word lists, no model. A suggestion is never a request until a person confirms it. If a story's text changes later, its review asks to be checked again.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">What it does not do</span></div><p>It sends no email, writes nothing to Jira and does not know whether you sent the request. Use <b>Add a review</b> for one the word lists missed.</p></div>
    </div>` },
  { type: 'screen', chapter: 9, id: 'p-waits', shot: '09-waits-alerts', compact: true, title: 'Slip alerts: who needs to know', lede: 'Save the plan your team agreed as the baseline. From then on, <b>Who waits on whom</b> shows each story or delivery that moved later, who waits on it and whether go-live changes. Plan shows the number of alerts in the left menu.',
    tryit: ['On <b>8 Plan</b>, open <b>Who waits on whom</b>.', 'Choose <b>Save the plan as the baseline</b>.', 'When an alert appears, choose <b>Copy message</b> and tell the people who wait.'] },
  { type: 'pair', chapter: 9, id: 'p-waits-2', title: 'What waits on what', lede: 'Below the alerts, two lists show every wait in the project. The first says what holds up the most work. The second takes one epic or system at a time and says what it is waiting for.',
    cols: [{ kicker: 'First list', title: 'What holds up the most work', shot: '09-waits-holds', maxH: 72 }, { kicker: 'Second list', title: 'What each epic is waiting for', shot: '09-waits-work', maxH: 72 }],
    after: `<div class="cards" style="grid-template-columns:1fr 1fr 1fr;margin-top:5mm">
      <div class="card"><div class="eyebrow"><span class="t">Where links come from</span></div><p>Your document, the backlog, open questions, or a person. Open any line to read the sentence behind it.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">Add what is missing</span></div><p>Choose <b>Add a link</b> for a wait the document does not mention, such as a file due from another party.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">What the plan reads</span></div><p>Sprints and go-live follow the backlog only. <b>Add to the backlog</b> makes a link between two stories count in the plan.</p></div>
    </div>`,
    tryit: ['Read <b>In short</b> at the top of the page first.', 'Switch between <b>By epic</b> and <b>By system</b>.', 'Choose <b>List</b> for a table, or <b>Export CSV</b>.'] },
  { type: 'pair', chapter: 9, id: 'p-stakeholders', maxH: 78, title: 'Name the people behind each role', lede: 'The Stakeholders tab lists everyone the documents name. Roles with no named person come first, the one with the most work waiting at the top. Type the names you know and save once; change or clear a typed name later.',
    tryit: ['On <b>8 Plan</b>, open the <b>Stakeholders</b> tab.', 'Type a name, or tick <b>Asked, no name yet</b>.', 'Choose <b>Save</b>; choose <b>Change</b> on a row to edit it.'],
    cols: [{ kicker: 'Roles with no named person', title: 'Fill in the gaps', shot: '09-stakeholders' }, { kicker: 'After saving', title: 'Typed here, and the Change dialog', shot: '09-stakeholders-edit' }] },
  { type: 'pair', chapter: 10, id: 'p-jira', title: 'Send the backlog to Jira', lede: 'Push through the Jira API after a dry run that lists every create, update and skip, or download a CSV for Jira\'s own importer. Nothing is written to Jira until you confirm. A register project never pushes: it makes a file (chapter 14).',
    tryit: ['Choose <b>9 Jira</b>, then <b>Test the connection</b>.', 'Choose <b>Run a dry run</b> and read the list.', 'Push and confirm, or choose <b>Download CSV</b>.'],
    cols: [{ kicker: 'Push to Jira', title: 'See every change first', shot: '10-jira-dry-run' }, { kicker: 'Export file', title: 'Or import a CSV yourself', shot: '10-jira-csv' }] },
  { type: 'screen', chapter: 11, id: 'p-auto', shot: '11-automation', title: 'A test project you can run', lede: 'Automation generates a Playwright and Cucumber project from the test cases. A test counts as complete only when it really checks the rule its title names; in the sample {{automated_complete}} run as they are.',
    tryit: ['Choose <b>10 Automation</b>.', 'Click a count to see only those files.', 'Choose <b>Download project (.zip)</b>.'],
    inset: { shot: '11-automation-file', title: 'A generated file', caption: 'read it before you download', maxH: 40 } },
  { type: 'screen', chapter: 12, id: 'p-progress', shot: '12-progress-dashboard', title: 'Can we ship?', lede: 'Test progress turns results into one verdict, with each exit criterion and its evidence beside it. The sample ships a reference run, which is never counted as proof.',
    tryit: ['Choose <b>11 Test progress</b>.', 'On the sample, choose <b>Load the next run</b>, or <b>Load all</b>.', 'Point at an exit criterion to see its evidence.'],
    inset: { shot: '12-progress-runs', title: 'Runs', caption: 'every run, newest first', maxH: 40 } },
  { type: 'pair', chapter: 12, id: 'p-progress-2', title: 'Record results, raise defects', lede: 'Upload JUnit, Playwright or Cucumber reports, or enter manual and UAT results by hand. A failed test with no defect counts as an open defect until one is raised.',
    tryit: ['Open the <b>Record results</b> tab.', 'Upload a report, or enter a manual result.', 'On <b>Failures and defects</b>, choose <b>Raise defect</b>.'],
    cols: [{ kicker: 'Record results', title: 'Upload reports or enter them by hand', shot: '12-progress-record', text: 'Drop JUnit XML, Playwright JSON or Cucumber JSON reports; each file becomes one run, matched to test cases by the TC id in the test name or tag. For tests a person runs, give the run a label and mark each test with <kbd>P</kbd> pass, <kbd>F</kbd> fail or <kbd>B</kbd> blocked, with a note.' }, { kicker: 'Failures and defects', title: 'From failure to defect', shot: '12-progress-defects' }] },

  { type: 'screen', chapter: 12, id: 'p-wall', shot: '12-wall', title: 'The test wall', lede: 'One square for every test case, grouped by capability and coloured by its latest result, under the same verdict as the dashboard. Put it on a team-room screen and anyone can see where testing stands.',
    tryit: ['On <b>11 Test progress</b>, choose <b>Test wall</b>.', 'Choose a square to see its last run.', 'Choose <b>Full screen</b>, and <b>Cycle</b> to move through the groups.'] },

  // ---------------- Part 5
  { type: 'opener', part: 'Part 5', big: '05', lit: 'all', why: 'This is the promise of the app. Select anything, press T, and the thread appears: from the sentence someone wrote, through the requirement, story, component and test, to the Jira issue and the latest result.' },
  { type: 'stack', chapter: 13, id: 'p-trace-strip', title: 'Press T on anything', lede: 'The trace strip opens under your work and draws one teal thread through every linked item; each card links to its own screen. Full screen, read it from the failed test on the right back to the sentence it was meant to prove.',
    tryit: ['Select any requirement, story or test.', 'Press <kbd>T</kbd>, or <kbd>Enter</kbd>.', 'Press <kbd>Shift</kbd> <kbd>X</kbd> for full screen, <kbd>Esc</kbd> to clear it.'],
    items: [
      { shot: '13-trace-strip', kicker: 'Trace strip', title: 'Under the screen you are on', maxH: 44, noteCols: 4 },
      { shot: '13-trace-full', kicker: 'Full screen', title: 'From a failed test back to the sentence', maxH: 42 },
    ] },
  { type: 'screen', chapter: 13, id: 'p-trace-tall', shot: '13-trace-expanded', compact: true, title: 'Make it taller to read every card', lede: 'Press X and the trace grows to show every linked card in full: all the sentences the chain rests on, every story and every test. The source panel underlines where the chain starts.',
    tryit: ['With a trace open, press <kbd>X</kbd>.', 'Drag the top edge of the trace to resize it.', 'Press <kbd>Shift</kbd> <kbd>X</kbd> for full screen.'] },
  { type: 'spot', chapter: 13, id: 'p-trace-answer', shot: '13-trace-answer', width: 160, title: 'Answer a question where you find it', lede: 'When the thread runs through an open question, answer it right there in the trace. The answer is saved to the quality gate, and the items that depend on it update.',
    tryit: ['Open the trace of an item that rests on a question.', 'Choose the question card.', 'Type the answer and choose <span class="btn primary">Save answer</span>.'] },

  { type: 'screen', chapter: 13, id: 'p-trace-popped', shot: '13-trace-popped', compact: true, title: 'Pop the chart out', lede: 'While you answer a question in the trace, choose <b>Pop out flow chart</b>. The chain of cards behind the question fills the window, so you can read every sentence and requirement. <b>Back to the question</b>, or <kbd>Esc</kbd>, returns you, and the answer you typed is still there.',
    tryit: ['Open a question in the trace and start your answer.', 'Choose <b>Pop out flow chart</b>.', 'Press <kbd>Esc</kbd> to go back to the question.'] },
  { type: 'screen', chapter: 13, id: 'p-matrix', shot: '13-matrix', compact: true, title: 'Traceability: the whole thread at once', lede: 'The trace shows one item. Traceability shows every requirement together: where it came from, what builds it, what proves it, and what is missing. It is worked out from the project each time you open it, so nobody keeps it up by hand.',
    tryit: ['Open <b>Traceability</b> in the left menu.', 'Choose a tile under <b>What is missing</b>.', 'Select a row and press <kbd>T</kbd> for its full thread.'] },
  { type: 'pair', chapter: 13, id: 'p-package', maxH: 76, title: 'Evidence an auditor can file', lede: 'The matrix has one row per requirement. <b>Build review package</b> freezes it: a dated zip with the figures, the holes, the approvals and a fingerprint of every file, so a later change can be spotted.',
    tryit: ['Scroll to the <b>Matrix</b> and read one row across.', 'As an author or admin, choose <b>Build review package</b>.', 'Open <b>Review packages</b> to see what changed since the last.'],
    cols: [{ kicker: 'Matrix', title: 'One row, source to status', shot: '13-matrix-rows' }, { kicker: 'Review packages', title: 'What was built, and what moved', shot: '13-packages' }],
    after: `<div class="cards" style="grid-template-columns:1fr 1fr 1fr;margin-top:5mm">
      <div class="card"><div class="eyebrow"><span class="t">In the zip</span></div><p>The matrix in Excel, a review in Word and PDF, the audit log, and a list of the files with their fingerprints.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">No data is not zero</span></div><p>"No data" means none of that requirement's tests has a real result yet. The sample's reference results never count.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">Not the coverage map</span></div><p>The map on Test cases is by capability and shows the sample's reference run. Traceability counts real runs only.</p></div>
    </div>` },
  { type: 'screen', chapter: 13, id: 'p-objectives', shot: '13-objectives', compact: true, title: 'Objectives: what was asked for', lede: 'Sponsors think in objectives, not stories. This page finds the objectives the BRD states, keeps their wording, and ties requirements to them. The sample states five.',
    tryit: ['Open <b>Objectives</b> in the left menu.', 'Choose <b>Confirm</b> on an objective you agree with.', 'Open its suggested requirements and confirm those that serve it.'] },
  { type: 'screen', chapter: 13, id: 'p-objectives-2', shot: '13-objective-card', compact: true, maxH: 96, shotWidth: 156, title: 'How far has each objective got?', lede: 'A confirmed objective shows four figures, each a count and never a percentage. Choose one to see the requirements behind it. This copy of the sample has some Jira stories marked Done and two manual test runs.',
    tryit: ['Choose <b>Read build status from Jira</b>.', 'Choose a figure to list its requirements.', 'Work down <b>Still open</b>.'],
    after: `<div class="cards" style="grid-template-columns:1fr 1fr 1fr;margin-top:5mm">
      <div class="card"><div class="eyebrow"><span class="t">Why accepted but not tested?</span></div><p>Accepted needs only the acceptance tests to pass. Tested also needs every expected value to be agreed, and here open question Q-05 rests on a working assumption that nobody has confirmed.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">Strong and weak matches</span></div><p>Suggestions come from shared words. Strong ones can be confirmed together, weak ones one at a time. None counts until a person confirms it.</p></div>
      <div class="card"><div class="eyebrow"><span class="t">No objectives found?</span></div><p>The app looks for a section headed Objectives, Goals or similar. If your BRD has none, an author or admin can add them by hand.</p></div>
    </div>` },
  // ---------------- Part 6: the requirements register
  { type: 'opener', part: 'Part 6', big: '06', lit: [1, 2], why: 'Some teams already keep their requirements in a workbook, one row each. A register project takes that workbook as it is. No model reads a row, nothing is rewritten, and each row reaches Jira word for word. People decide; rules only suggest.' },
  { type: 'html', chapter: 14, id: 'p-reg-tabs', title: 'A register project, tab by tab', lede: 'A register needs its own project. Create one, tick <b>This workbook is a requirements register</b> on Intake, and upload the workbook. The project then works through nine tabs under <b>Register</b> in the left menu.',
    html: ({ pageOf }) => {
      const tabs = [
        ['Set up', 'Check the sheets and the column of each field, then import. Later: replace the register, and write Forge\'s changes back into a copy of the workbook.', 'p-reg'],
        ['Rows', 'Every row word for word, by capability. Set Solution on rows; decide rows under a descoped capability.', 'p-reg-rows'],
        ['Check', 'Rules find what would leave debt in Jira. Errors block the Jira file; warnings need one acknowledgement.', 'p-reg-check'],
        ['Features', 'Groupings proposed by rules, confirmed by a person. Name, size, wave and owner.', 'p-reg-features'],
        ['Flows', 'Upload draw.io or Visio files; link each tech-dev callout to a feature.', 'p-reg-flows'],
        ['Plan', 'Demand in points against Dev capacity, waves and day one, with what-ifs.', 'p-reg-plan'],
        ['Jira file', 'A CSV or Excel file that people import into Jira themselves. Forge never pushes.', 'p-reg-jira'],
        ['Feature forms', 'One Word form per feature for sign-off and the developer handshake.', 'p-reg-forms'],
        ['Baseline', 'Compare the rows with the current system: Carried, Changed or New, confirmed by a person.', 'p-reg-baseline'],
      ];
      return `<div style="display:grid;grid-template-columns:1.6fr 1fr;gap:9mm;margin-top:6mm">
        <table class="t" style="table-layout:fixed"><colgroup><col style="width:30mm"><col><col style="width:12mm"></colgroup><thead><tr><th>Tab</th><th>What you do there</th><th class="c">Page</th></tr></thead><tbody>${tabs.map(([t, d, id]) => `<tr><td><b>${t}</b></td><td>${d}</td><td class="c teal" style="font-family:var(--mono)">${pageOf(id)}</td></tr>`).join('')}</tbody></table>
        <div class="cards" style="grid-template-columns:1fr;align-content:start">
          <div class="card"><div class="eyebrow"><span class="t">Word for word</span></div><p>No model reads a row. Each row is kept as typed and becomes one story with the same words.</p></div>
          <div class="card"><div class="eyebrow"><span class="t">People decide</span></div><p>A person chooses each Solution: Dev, Config or Business Process. Rules propose features; a person confirms them.</p></div>
          <div class="card"><div class="eyebrow"><span class="t">Not scrubbed</span></div><p>The workbook is kept as uploaded, so use synthetic or scrubbed registers only. These pages show the synthetic VCDP register from the test pack.</p></div>
        </div></div>`;
    } },
  { type: 'screen', chapter: 14, id: 'p-reg', shot: '14-reg-setup', compact: true, title: 'Set up: check, then import', lede: 'After the upload, Set up shows what Forge found: the register sheet, the capability map, the flow inventory and the column of each field. Each field is found by its header name. Nothing is imported until you choose <b>Import</b>.',
    tryit: ['On <b>1 Intake</b>, tick <b>This workbook is a requirements register</b> and upload.', 'Open <b>Register</b>, then <b>Set up</b>.', 'Check the sheets and columns, then choose <b>Import</b>.'] },
  { type: 'screen', chapter: 14, id: 'p-reg-rows', shot: '14-reg-rows', compact: true, title: 'Rows, word for word', lede: 'The test pack imports as 62 rows under 30 capabilities. Solution is counted as typed: 42 Dev, 9 Config, 7 Business Process, 1 blank and 3 that are none of the three. Rows under a struck-through capability wait for a decision.',
    tryit: ['Pick a capability on the left.', 'Tick rows and set their Solution together.', 'For a descoped row, choose <b>Leave out of Jira</b> or <b>Move</b>.'] },
  { type: 'pair', chapter: 14, id: 'p-reg-check', title: 'The check: errors block, warnings are acknowledged', lede: 'The check reads every row that goes to Jira, by rules only. An error, such as a blank requirement, blocks the Jira file until it is fixed. Warnings need a look, then one acknowledgement by a reviewer, author or admin; a change to the warnings asks again.',
    tryit: ['Open <b>Check</b> and fix each error.', 'Read the warnings; dismiss one with a reason if it is wrong.', 'Choose <b>Acknowledge</b>.'],
    cols: [{ kicker: 'First import', title: 'Blocked: 9 errors, 61 warnings', shot: '14-reg-check-blocked' }, { kicker: 'Errors fixed', title: '16 warnings wait for one acknowledgement', shot: '14-reg-check' }] },
  { type: 'screen', chapter: 14, id: 'p-reg-features', shot: '14-reg-features', compact: true, maxH: 116, title: 'Features: proposed by rules, confirmed by a person', lede: 'A feature groups Dev rows for sign-off and the developer handshake. Rules propose groupings from the register\'s own columns; none counts until a person confirms it.',
    tryit: ['Open <b>Features</b>.', 'Read each proposal and its rows.', 'Choose <b>Confirm</b>, or <b>Confirm all shown</b>.'] },
  { type: 'spot', chapter: 14, id: 'p-reg-flows', shot: '14-reg-flows', width: 118, title: 'Flows: link callouts to features', lede: 'Upload the team\'s draw.io or Visio files. Forge reads the tech-dev callouts in them and matches each file to the Flow Inventory by its name. The four test files hold 11 callouts. A person links each callout to a feature.',
    tryit: ['Open <b>Flows</b> and choose <b>Upload flow files</b>.', 'Choose the flow for a file that is not matched.', 'Pick a feature for a callout and choose <b>Link</b>.'],
    after: `<p class="muted" style="font-size:8.2pt;margin-top:3mm">The callout rule is assumed until the team's real files arrive: a shape whose text holds the marker, tech-dev by default.</p>` },
  { type: 'screen', chapter: 14, id: 'p-reg-plan', shot: '14-reg-plan', compact: true, title: 'Plan: demand against capacity', lede: 'Plan adds up the story points of the sized features and sets them against what the Dev team can take on before the target date. Here 86 to 140 points of demand fit in 264. A what-if saves nothing until <b>Confirm</b>.',
    tryit: ['Open <b>Plan</b> and save the team\'s capacity numbers.', 'Set a wave per capability and day one per feature.', 'Try <b>Add a developer</b>, then <b>Cancel</b> or <b>Confirm</b>.'] },
  { type: 'screen', chapter: 14, id: 'p-reg-jira', shot: '14-reg-jira', compact: true, maxH: 118, title: 'The Jira file', lede: 'Once the check passes, Forge makes the Jira file: an Initiative, parent epics and epics, one story per row word for word, and sub-tasks per Solution. Here, 257 issues. People import the file into Jira themselves.',
    tryit: ['Open <b>Jira file</b>.', 'Check the profile and the preview.', 'Choose <b>Download CSV</b> or <b>Download Excel</b>.'],
    after: `<p class="muted" style="font-size:8.2pt;margin-top:3mm"><b>Shared Jira mode</b> is on by default: nothing is pushed, and each row carries the team label. Only an admin can switch it off.</p>` },
  { type: 'screen', chapter: 14, id: 'p-reg-forms', shot: '14-reg-forms', compact: true, title: 'Feature forms in Word', lede: 'Each feature gets a Word form for business sign-off and the developer handshake: its requirements word for word, flow, callouts, size and Jira keys. Until a template is uploaded, a built-in outline is used and each form says so.',
    tryit: ['Open <b>Feature forms</b>.', 'Choose <b>Preview</b> on a feature.', 'Choose <b>Download all</b> for every form in a zip.'] },
  { type: 'pair', chapter: 14, id: 'p-reg-writeback', title: 'Write back, and record Jira keys', lede: 'At the end of Set up, download the team\'s workbook with Forge\'s changes. Only four fields are written: Solution, Feature, Jira key and Forge Register ID. Each changed cell is yellow, and a sheet called "Forge changes" lists them. After the Jira import, upload a Jira export to record the keys.',
    tryit: ['On <b>Set up</b>, choose <b>Download the workbook</b>.', 'Upload a Jira export under <b>Record Jira keys</b>.', 'Read the preview, then confirm.'],
    cols: [{ kicker: 'Write-back', title: 'What a write-back writes', shot: '14-reg-writeback' }, { kicker: 'Jira keys', title: 'Preview first: 4 keys, 1 refused', shot: '14-reg-keys' }] },
  { type: 'spot', chapter: 14, id: 'p-reg-baseline', shot: '14-reg-baseline', width: 112, title: 'Baseline: what is new?', lede: 'Upload the current system\'s Jira mapping document. Each row gets a tag by its words: Carried, Changed or New. In the test pack that is 15 Carried, 11 Changed and 36 New. A tag is a suggestion until a person confirms it.',
    tryit: ['Open <b>Baseline</b> and upload the document.', 'Check the Key, Description and Feature columns.', 'Confirm the tags, or change one.'],
    after: `<p class="muted" style="font-size:8.2pt;margin-top:3mm">Changed means at least 50% alike by its words. The document is kept with the register only; it is never a source document.</p>` },

  // ---------------- Part 7
  { type: 'opener', part: 'Part 7', big: '07', lit: [0], why: 'Documents change. Upload the next version and Document Forge shows the ripple: what changed, what goes stale, and why. You approve before anything moves, and a person\'s edits are never overwritten.' },
  { type: 'screen', chapter: 15, id: 'p-change', shot: '14-change-ripples', title: 'Upload version 2, see the ripple', lede: 'The new version is compared sentence by sentence. The ripple lists every requirement added, changed or removed, and every item downstream that goes stale, with the path that made it stale.',
    tryit: ['Open <b>Change</b> in the stage list.', 'On the sample, choose <b>Use the sample\'s version 2</b>.', 'Read the ripple, then choose <b>Approve the ripple</b>.'],
    inset: { shot: '14-change-upload', title: 'Upload', caption: 'a new version of the primary document', maxH: 40 } },
  { type: 'screen', chapter: 15, id: 'p-stale', shot: '14-change-stale', title: 'Regenerate only what is stale', lede: 'Stale items keep their text and say why they are stale. <b>Regenerate only what is stale</b> re-runs the affected stages for those items alone, one approved stage at a time.',
    tryit: ['After approving the ripple, choose <b>Regenerate only what is stale</b>.', 'Approve each stage as it finishes.', 'If the ripple shows a <b>Check by hand</b> list, confirm each item.'] },
  { type: 'pair', chapter: 15, id: 'p-bring', title: 'Bring in meeting notes or another document', lede: 'The BRD is not the only thing that changes a project. Bring in meeting notes, an FRD, a companion guide, a file layout, a flow or a template, and the app works out what it affects and lists the steps through to new document versions.',
    tryit: ['On <b>Change</b>, choose <b>Bring in another document</b>.', 'Choose the file, check the type, then <b>Bring it in</b>.', 'Work down the steps; the last one refreshes the documents.'],
    cols: [{ kicker: 'Bring it in', title: 'The app suggests what it is', shot: '14-bring-in' }, { kicker: 'The change', title: 'What to do, in order', shot: '14-doc-change' }] },
  { type: 'screen', chapter: 15, id: 'p-decisions', shot: '14-decisions', title: 'The decision trail', lede: 'Decisions gathers what your meetings settled: answers to open questions, changes of wording and new questions. Each cites the words, the speaker\'s role or number and the time. Nothing changes until you accept it.',
    tryit: ['Open <b>Decisions</b> in the stage list.', 'Compare the proposed answer with the words quoted under it.', 'Choose <b>Accept the answer</b> or <b>Dismiss</b>.'] },
  { type: 'pair', chapter: 15, id: 'p-remove', title: 'Remove, undo, restore', lede: 'Remove is soft: before anything goes, you see the items linked below it and choose what goes with it. Removed items keep their ids and come back with Restore.',
    tryit: ['Select a requirement and choose <b>Remove</b>.', 'Untick anything you want to keep, then confirm.', 'Choose <b>Undo</b>, or later <b>Restore</b> it from Removed items.'],
    cols: [{ kicker: 'Remove', title: 'See what else goes', shot: '14-remove-dialog' }, { kicker: 'Governance', title: 'Removed items', shot: '14-removed-items' }] },
  { type: 'screen', chapter: 16, id: 'p-gov', shot: '15-governance-audit', title: 'Governance', lede: 'The audit log records every action by a person or an agent. Agent cards show what each model step reads and produces, and which person approves its work.',
    tryit: ['Open <b>Governance</b> in the stage list.', 'Filter the audit log by person, action or stage.', 'Open the <b>Agent cards</b> tab.'],
    inset: { shot: '15-governance-agents', title: 'Agent cards', caption: 'inputs, outputs, human gate', maxH: 40 } },
  { type: 'pair', chapter: 16, id: 'p-settings', title: 'Settings for admins', lede: 'Admins manage accounts and roles, and choose which model drafts the stages. Keys are write-only: the browser can see that one is stored, never its value.',
    tryit: ['Open <b>Settings</b> in the stage list.', 'Choose <b>Users and roles</b> to add a person.', 'Choose <b>Model provider</b> to switch between replay and a live model.'],
    cols: [{ kicker: 'Users and roles', title: 'People and what they can do', shot: '15-settings-users' }, { kicker: 'Model provider', title: 'Which model drafts', shot: '15-settings-provider' }] },

  // ---------------- 17 Reference
  { type: 'html', chapter: 17, id: 'ref-roles', title: 'Roles and what each can do', lede: 'Four roles. Everyone can read everything; what you can change depends on your role.',
    html: () => {
      const rows = [
        ['Read every project, item, document, trace and dashboard', 1, 1, 1, 1],
        ['Create projects, load the sample, upload, run stages, edit, remove and restore items, edit documents, approve a change ripple', 1, 1, 0, 0],
        ['Accept a typed flow change or a decision, bring in another document, create new document versions, split, merge and move stories', 1, 1, 0, 0],
        ['Move impact pins, save packs, import replies', 1, 1, 1, 0],
        ['Name stakeholders; import a register, set Solution, confirm features', 1, 1, 0, 0],
        ['Confirm or dismiss a review gate or dependency link, acknowledge a slip alert or register warnings, tie requirements to an objective, read Jira status', 1, 1, 1, 0],
        ['Set review lead times and the question follow-up time, save a plan baseline, confirm an objective, build a review package', 1, 1, 0, 0],
        ['Approve or send back a stage, answer questions, test the Jira connection and dry run, upload or enter results, raise defects', 1, 1, 1, 0],
        ['Push to Jira, save the Jira field mapping', 1, 1, 0, 0],
        ['Confirm a Jira rollback', 1, 0, 1, 0],
        ['See the results upload token', 1, 1, 0, 0],
        ['Rotate the upload token, delete a project, switch shared Jira mode off, remove a register', 1, 0, 0, 0],
        ['Users, model provider and keys, Jira site and token, run the evaluation set', 1, 0, 0, 0],
      ];
      const yn = (v) => v ? '<td class="c yes">yes</td>' : '<td class="c no">no</td>';
      return `<div style="margin-top:6mm"><table class="t"><thead><tr><th>Action</th><th class="c" style="width:22mm">admin</th><th class="c" style="width:22mm">author</th><th class="c" style="width:22mm">reviewer</th><th class="c" style="width:22mm">viewer</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${r[0]}</td>${r.slice(1).map(yn).join('')}</tr>`).join('')}</tbody></table>
      <p class="muted" style="font-size:8.4pt;margin-top:3.6mm">A rollback needs a reviewer or an admin, so the author who pushed is not the only one deciding. The last admin cannot be demoted. Accounts are disabled, never deleted.</p></div>`;
    } },
  { type: 'html', chapter: 17, id: 'ref-keys', title: 'Keyboard shortcuts and words', lede: 'Everything you can do with the mouse you can do from the keyboard. Single-key shortcuts do nothing while you type in a field.',
    html: () => {
      const k = (...ks) => ks.map((x) => `<kbd>${x}</kbd>`).join(' ');
      const groups = [
        ['Anywhere', [[k('Ctrl', 'K'), 'Command palette: go anywhere, find any item, run an action'], [k('?'), 'List every shortcut'], [k('Esc'), 'Close the overlay, or clear the trace'], [k('Alt', '←'), 'Back to the page you came from'], [k('['), 'Collapse or expand the stage list'], [k(']'), 'Fold or open the source panel']]],
        ['Stages', [[k('Alt', '1 … 9'), 'Go to stages 1 to 9'], [k('Alt', '0'), 'Stage 10, Automation'], [k('Alt', '-'), 'Stage 11, Test progress'], [k('Alt', 'N'), 'Next stage, once this one is approved'], [k('A'), 'Approve the current stage']]],
        ['Lists and the trace', [[k('J') + ' ' + k('K'), 'Next and previous item'], [k('Enter'), 'Select the item and open its trace'], [k('T'), 'Open the trace of the focused item'], [k('X'), 'Taller trace, or back to a strip'], [k('Shift', 'X'), 'Trace full screen, or back'], [k('E'), 'Edit the focused item']]],
      ];
      const words = [
        ['Ripple', 'What a new version changes, followed down every link, before anything moves.'],
        ['Stale', 'Built from a requirement that has since changed. Kept as it was until regenerated or confirmed.'],
        ['Assumption', 'Not supported by a source sentence. Amber until a person confirms it.'],
        ['Replay', 'A model step served from a recorded output: no model called, nothing leaves the computer.'],
        ['Reference run', 'The sample\'s shipped results. Shown, never counted as verified, replaced by the first real run.'],
        ['Critical path', 'The chain of stories with zero slack that sets go-live.'],
        ['Long pole', 'An unanswered question or outside delivery that stories wait for. The one with least slack comes first.'],
        ['Slack', 'How many sprints something can slip before go-live moves.'],
        ['Impact pin', 'A numbered mark on a flow step, listing the items that may touch it. Pin 0 is the whole flow.'],
        ['Baseline', 'The plan as it stood when someone saved it. Slip alerts compare with it.'],
        ['Scrum events', 'Sprint planning, Daily Scrum, sprint review and retrospective.'],
        ['Review gate', 'A review by another team that work needs before its sprint starts.'],
        ['Lead time', 'Working days a review team needs. A placeholder until someone sets it.'],
        ['Review package', 'A dated zip of the traceability evidence, for an auditor.'],
        ['No data', 'Nothing real has been recorded yet. Never shown as zero.'],
        ['Pack', 'One document for one role or party with only what you need from them.'],
        ['Shared Jira mode', 'A register makes a Jira file and never pushes.'],
        ['INVEST', 'The check on every story: independent, negotiable, valuable, estimable, small, testable.'],
      ];
      return `<div class="twocol" style="display:grid;grid-template-columns:1fr 1.25fr;gap:9mm;margin-top:5mm">
        <div class="ref">${groups.map(([g, items]) => `<div class="grp"><div class="eyebrow">${g}</div><dl class="k">${items.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl></div>`).join('')}</div>
        <div class="ref"><div class="grp"><div class="eyebrow">Words the app uses</div><dl class="k" style="grid-template-columns:25mm 1fr;gap:1.5mm 3mm">${words.map(([a, b]) => `<dt><b>${a}</b></dt><dd>${b}</dd>`).join('')}</dl></div></div>
      </div>`;
    } },
  { type: 'html', chapter: 17, id: 'ref-run', title: 'Start, find your data, fix problems', lede: 'Document Forge runs on one Windows computer and serves everyone on the same network. No database server and no Docker are needed.',
    html: () => `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8mm;margin-top:6mm;flex:1;min-height:0">
      <div class="ref"><div class="grp"><div class="eyebrow">Start it</div>
        <p style="font-size:8.6pt;margin-bottom:2mm">Needs Node.js 22.6 or later. In PowerShell, in the project folder:</p>
        <div class="cmd"><span class="pr">&gt;</span> .\\start.cmd</div>
        <p style="font-size:8.6pt;margin:2mm 0">The first run installs and builds; later runs start at once. Teammates open the <b>On your network</b> address the server prints, for example <code>http://192.168.1.50:4850</code>. Stop it with <kbd>Ctrl</kbd> <kbd>C</kbd>.</p>
        <div class="cmd"><span class="pr">&gt;</span> .\\start.cmd -Port 4860</div>
        <p style="font-size:8.6pt;margin-top:2mm" class="muted">starts it on another port. To reach it from outside the network, publish it through your own Cloudflare tunnel; sign-in is still required everywhere.</p></div>
      </div>
      <div class="ref"><div class="grp"><div class="eyebrow">Where things are</div>
        <table class="t"><tbody>
          <tr><td><code>data\\forge.db</code></td><td>The database: projects, the graph, documents, results, audit log</td></tr>
          <tr><td><code>data\\secret.key</code></td><td>Encrypts stored keys and names. Keep it with the database.</td></tr>
          <tr><td><code>data\\inbox\\HEFI\\</code></td><td>Drop test reports here; checked every 5 seconds</td></tr>
          <tr><td><code>data\\register\\</code></td><td>Register workbooks, flow files and baselines, kept as uploaded (not scrubbed)</td></tr>
          <tr><td><code>samples\\</code></td><td>The Harborview sample project</td></tr>
        </tbody></table>
        <p style="font-size:8.6pt;margin-top:2.4mm"><b>Backup:</b> stop the server, copy the whole <code>data</code> folder.</p></div>
      </div>
      <div class="ref"><div class="grp"><div class="eyebrow">If something is wrong</div><div class="qa">
        <div><b>"Port 4850 is already in use."</b><p>Another program holds the port. Stop it, or start on another port.</p></div>
        <div><b>A teammate cannot connect.</b><p>Open the address on the server computer first. Then check the same network, the Wi-Fi or Ethernet address, the firewall rule and a Private network profile. Type <code>http://</code>, not https.</p></div>
        <div><b>Claude is not available.</b><p>Run <code>claude --version</code>; if it says you are not signed in, run <code>claude login</code> as the same Windows user. Replay works with no model at all.</p></div>
        <div><b>Jira is unreachable.</b><p>Use <b>Test the connection</b> on the Jira stage; it says which step failed.</p></div>
      </div></div></div>
    </div>` },
  { type: 'back', line: 'Every item traces back to the sentence that justifies it.', address: 'http://&lt;this computer&gt;:4850', foot: 'Internal delivery use only · Synthetic sample data throughout' },
];
