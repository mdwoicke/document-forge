// The short edition for scrum masters. Same renderers, pictures and facts as the full manual:
//   node docs/manual/build.mjs --edition scrum --jpeg --png 110
// Pages reused from content.mjs keep their notes; page numbers "in the full manual" are worked out from it.
import { PAGES as FULL, coverArt, backArt, openerThread, STAGES } from './content.mjs';
export { coverArt, backArt, openerThread, STAGES };

export const FOLIO = 'Document Forge for scrum masters';
export const CHAPTERS = [
  { n: 1, kicker: 'Your sprint', title: 'At a glance', rail: 'At a glance' },
  { n: 2, kicker: 'Daily Scrum', title: 'What waits on people', rail: 'Daily' },
  { n: 3, kicker: 'Daily Scrum', title: 'Impediments', stage: 3 },
  { n: 12, kicker: 'Refinement', title: 'What is new and changed', stage: 4 },
  { n: 4, kicker: 'Refinement', title: 'Ready stories', stage: 5 },
  { n: 5, kicker: 'Sprint planning', title: 'The plan', stage: 8 },
  { n: 6, kicker: 'Dependencies', title: 'What can move go-live', stage: 8 },
  { n: 11, kicker: 'After a meeting', title: 'When things change', rail: 'Changes' },
  { n: 7, kicker: 'Backlog in Jira', title: 'Jira', stage: 9 },
  { n: 8, kicker: 'Backlog in Jira', title: 'Requirements register', rail: 'Register' },
  { n: 9, kicker: 'Sprint review', title: 'Can we ship?', stage: 11 },
  { n: 10, kicker: 'Where to read more', title: 'More', rail: 'More' },
];
export const PARTS = [];

const full = (id) => { const i = FULL.findIndex((p) => p.id === id); if (i < 0) throw new Error(`content-scrum: no page "${id}" in the full manual`); return i + 1; };
const take = (id, over) => { full(id); return { ...FULL.find((p) => p.id === id), ...over }; };
const table = (head, rows, widths) => `<table class="t" style="table-layout:fixed;margin-top:6mm"><colgroup>${widths.map((w) => `<col${w ? ` style="width:${w}mm"` : ''}>`).join('')}</colgroup><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td>${i ? c : `<b>${c}</b>`}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const card = (k, t) => `<div class="card"><div class="eyebrow"><span class="t">${k}</span></div><p>${t}</p></div>`;

export const PAGES = [
  { type: 'cover', kind: 'Short guide', h1: 'For scrum<br>masters', date: '22 December 2026', promise: 'See what blocks the team, what sets go-live, and what to open for each Scrum event.' },
  { type: 'html', chapter: 1, id: 's-glance', title: 'What to open, and when', lede: 'Document Forge turns a requirements document into a backlog, a sprint plan and test cases. These are the screens that help you run the sprint.',
    html: ({ pageOf }) => table(['When', 'Open', 'What it tells you', 'Page'], [
      ['Daily Scrum', '<b>Home</b> and <b>Questions</b>', 'What waits on each role, how many working days, and which stories it holds up.', `${pageOf('p-home')}, ${pageOf('p-questions')}`],
      ['Refinement', '<b>4 Design</b>, Flows', 'New and changed steps in swimlanes, and what each numbered pin ties to.', `${pageOf('s-flow')}, ${pageOf('p-pins-2')}`],
      ['Refinement', '<b>5 Backlog</b>, Watch it split', 'Five lights per story: estimate, acceptance criteria, INVEST, questions and tests.', pageOf('p-split')],
      ['Sprint planning', '<b>8 Plan</b>, Sprints', 'Stories in dependency order, load against capacity, holidays taken off.', pageOf('p-plan')],
      ['Any day', '<b>8 Plan</b>, Long poles', 'Which unanswered question will move go-live, and the latest safe date for its answer.', pageOf('p-poles')],
      ['Any day', '<b>8 Plan</b>, Who waits on whom', 'What slipped since the agreed plan, and who needs to hear about it.', pageOf('p-waits')],
      ['After a meeting', '<b>Change</b>, then <b>7 Documents</b>', 'What the notes affect, new versions of those documents, and every change in them.', `${pageOf('p-bring')}, ${pageOf('p-refresh')}`],
      ['Backlog in Jira', '<b>9 Jira</b> or <b>Register</b>', 'Every change before it is pushed, or a clean file to import yourself.', `${pageOf('p-jira')}, ${pageOf('s-register')}`],
      ['Sprint review', '<b>11 Test progress</b>', 'One verdict on whether the release is ready, and why.', pageOf('p-progress')],
    ], [34, 62, 0, 18]) + `<div class="cards" style="grid-template-columns:1fr 1fr 1fr;margin-top:7mm">
      ${card('People decide', 'Drafts wait for a person to approve them. Nothing reaches Jira until someone confirms.')}
      ${card('It sends no email', 'You copy a message or download a pack, and send it yourself.')}
      ${card('Roles, not rankings', 'Waits are grouped by role. The app never scores or ranks people.')}</div>` },
  take('p-home', { chapter: 2, title: 'Start the day with what is waiting', lede: 'Home shows one role\'s work, most urgent first: open questions, assumptions to confirm and approvals. Look at it before the Daily Scrum.' }),
  take('p-questions', { chapter: 3, title: 'Questions: your impediment list', lede: 'Every answer the project still needs from the business: who is asked, how long it has waited and which stories it holds up. Send the owner the page link and they see their own list.' }),
  { type: 'screen', chapter: 12, id: 's-flow', shot: '05-flow-marks', compact: true, title: 'See what is new and what changed', lede: 'Each process is drawn as a swimlane flow, so the team can see who does what and which steps are work. This sample flow has 21 steps: 13 new, 6 changed and 2 that stay as they are.',
    tryit: ['On <b>4 Design</b>, open the <b>Flows</b> tab and pick a flow.', 'Choose <b>Full screen</b>, then <b>Hide panel</b>.', 'Click a small number on a step to see its stories.'] },
  take('p-pins-2', { chapter: 12, title: 'What each pin ties to', lede: 'A numbered pin links a flow step to the stories, components, interfaces, mappings, questions and risks that may touch it. Teal means every item has a source sentence; amber means at least one does not.',
    tryit: ['Click a pin on the flow to list its items.', 'Read <b>Why here</b>; if it is wrong, use <b>Move to</b>.', 'Click an item in a tray to jump to its pin.'] }),
  take('p-split', { chapter: 4, title: 'Is this story ready?', lede: 'One requirement sits on top, with its stories underneath. Five lights on each story show whether it is ready for a sprint. Split, merge or move stories from here.' }),
  take('p-plan', { chapter: 5, title: 'Plan sprints from the real backlog', tryit: ['Choose <b>8 Plan</b>, then <b>Sprint settings</b>.', 'Enter your team\'s velocity and sprint length.', 'Open <b>Ready and done</b>, and <b>Scrum events</b> under <b>More</b>.'] }),
  take('p-poles', { chapter: 6, title: 'Long poles: chase these answers first', lede: 'A long pole is an unanswered question, or a delivery from another party, that stories cannot finish without. The least slack comes first. The sample has {{long_poles}}.' }),
  take('p-waits', { chapter: 6 }),
  take('p-bring', { chapter: 11, title: 'Add meeting notes at any time', lede: 'Bring in notes after the documents are written, as often as you meet. The app works out what they affect and lists the steps through to new document versions. A person accepts each change first.', tryit: ['On <b>Change</b>, choose <b>Bring in another document</b>.', 'Choose the notes, check the type, then <b>Bring it in</b>.', 'Work down the steps; the last one refreshes the documents.'] }),
  take('p-refresh', { chapter: 11, title: 'See what changed in every document', lede: 'Refresh finds every document that now reads differently and saves a new version of each in one step. Then it lists the changes, document by document, with the text before and after. Earlier versions are kept.' }),
  take('p-jira', { chapter: 7, lede: 'Push through the Jira API after a dry run that lists every create, update and skip, or download a CSV for Jira\'s own importer. Nothing is written to Jira until you confirm.' }),
  { type: 'pair', chapter: 8, id: 's-register', maxH: 78, title: 'Reviewed requirements in a spreadsheet?', lede: 'Give the workbook its own project. Each row becomes one Jira story, word for word, and no model reads it. Forge checks the rows first, then makes a file you import into Jira yourself.',
    tryit: ['On <b>1 Intake</b>, tick <b>This workbook is a requirements register</b>.', 'Open <b>Register</b>, then <b>Check</b>, and fix each error.', 'Open <b>Jira file</b> and download it.'],
    cols: [{ kicker: 'Check', title: 'Stop bad rows before Jira', shot: '14-reg-check-blocked' }, { kicker: 'Plan', title: 'Does the work fit the team?', shot: '14-reg-plan' }] },
  take('p-progress', { chapter: 9, title: 'Sprint review: can we ship?' }),
  { type: 'html', chapter: 10, id: 's-more', title: 'More in the full manual', lede: 'These also help a scrum master. The page numbers are for the full manual, dated 21 December 2026.',
    html: () => table(['Need', 'Feature', 'Full manual'], [
      ['A new version of the BRD', 'Upload it: see every story and test that went stale, and regenerate only those.', `p. ${full('p-change')}`],
      ['What did the meeting settle?', 'Decisions lists the answers and wording changes found in the notes, each with the words behind it.', `p. ${full('p-decisions')}`],
      ['Another team must review', 'Review gates gives the latest date to ask compliance, security, legal or a vendor.', `p. ${full('p-gates')}`],
      ['A story might slip', 'Slip it in a what-if and see whether go-live moves. Nothing is saved.', `p. ${full('p-critical')}`],
      ['Nobody knows who owns a role', 'Stakeholders lists roles with no named person, the most work waiting first.', `p. ${full('p-stakeholders')}`],
      ['Business owners need a list', 'Share makes one pack per role with every question and decision you need from them.', `p. ${full('p-share')}`],
      ['A screen for the team room', 'The test wall shows one coloured square per test case.', `p. ${full('p-wall')}`],
      ['Why does this story exist?', 'Press <kbd>T</kbd> on a story to trace it back to the sentence that asked for it.', `p. ${full('p-trace-strip')}`],
    ], [58, 0, 30]) + `<div class="cards" style="grid-template-columns:1fr 1fr;margin-top:7mm">
      ${card('First three things to do', 'Set the team\'s velocity in Sprint settings. Save the agreed plan as the baseline, so slip alerts can start. Send each owner the link to their questions.')}
      ${card('About the pictures', 'They show synthetic sample projects. The plan is a forecast, not a commitment, until your team enters its own numbers.')}</div>` },
];
