// What the app has produced: the documents it writes, the story of the project stage by stage, what sits on each flow,
// and the test automation plan. Same calls as the Documents, Storyboard, Design (pins) and Automation screens.
// Who passed a gate, edited a document or moved a pin is left out; the date stays.
import { PIN_TRAY_LABEL, type PinTray } from '../../../../../shared/pins.ts';
import type { DocModel } from '../../../../../shared/types.ts';
import { planProject } from '../../../automation/plan-all.ts';
import { DOC_TYPES } from '../../../docs/registry.ts';
import { getDoc, listSnapshots } from '../../../docs/store.ts';
import { listMoves } from '../../../flows/moves.ts';
import { allPins } from '../../../flows/pins.ts';
import { storyboard } from '../../../storyboard/build.ts';
import { bars, clip, items, plural, ring, stats, table, tally, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { area, datum, dayOr, graphOf, holdsText, lines, liveItems, nothing, once, rowsWanted, said, same, screen, wantsId } from './common.ts';
import { itemOf } from './plan.ts';

const DOC_TABLES = ['doc_edits', 'doc_snapshots', 'doc_refresh_batches', 'ripples', 'question_drafts', 'jira_links'];
const anything = (env: AskEnv) => !!env.ctx.db.prepare("select 1 from nodes where project_id = ? and status <> 'retired' limit 1").get(env.project.id);
/** Every document type as GET /documents lists it. */
export const documentsOf = once('documents', (env) => DOC_TYPES.map((m) => {
  const doc: DocModel = getDoc(env.ctx, env.project.id, m.type, graphOf(env));
  const saved = listSnapshots(env.ctx, env.project.id, m.type);
  return { m, doc, saved, conflicts: doc.blocks.filter((b) => (b as { conflict?: boolean }).conflict).length };
}));
export const boardOf = once('storyboard', (env) => storyboard(env.ctx, env.project.id));
export const automationOf = once('automation', (env) => planProject(env.ctx.repo, env.project.id, env.project.key));

const READY: Record<string, string> = { complete: 'Ready to run', 'needs-selector': 'Needs a screen element named', 'needs-endpoint': 'Needs a service address', 'needs-sample-file': 'Needs a sample file', 'needs-confirmed-value': 'Needs a value confirmed', manual: 'Done by hand', support: 'Support file' };
const LAYER: Record<string, string> = { file: 'File', api: 'Service (API)', ui: 'Screen', manual: 'By hand' };
const STATE: Record<string, string> = { locked: 'locked', ready: 'ready to start', running: 'running', 'awaiting-approval': 'waiting for approval', approved: 'approved', stale: 'out of date' };

export const DOCUMENT_DATASETS: Dataset[] = [
  area({
    id: 'documents.list', title: 'Documents the app writes',
    describe: 'Every document the project can produce (technical specification, test plan, traceability matrix and the rest), with its latest saved version, whether anything it draws on is out of date, and the formats it can be exported in. These are outputs, not source documents. Pick it for "what documents do we have", "which documents are ready". Reads q (a document name), status ("out of date", "saved" or "never saved") and limit (default 30).',
    tables: DOC_TABLES, none: 'There is nothing to write documents from yet.', available: anything,
    run(env, params) {
      const all = documentsOf(env); const max = rowsWanted(params, 30, 40); const where = screen(env, 'documents', 'Documents');
      const hit = all.filter((d) => holdsText(params.q ?? params.doc, d.m.title, d.m.type, d.m.group) && same(params.status, d.doc.stale ? 'out of date' : undefined, d.saved.length ? 'saved' : 'never saved'));
      if (!hit.length) return nothing('Documents the app writes (none)', 'No document matched.', [where]);
      const old = hit.filter((d) => d.doc.stale); const saved = hit.filter((d) => d.saved.length);
      return {
        label: `Documents the app writes (${hit.length})`,
        text: [`${plural(hit.length, 'document')} can be opened and exported now. ${old.length} draw on items that are out of date. ${saved.length} have a saved version.`,
          lines(hit.map((d) => `${d.m.title} (${words(d.m.group)}): ${d.saved.length ? `version ${d.saved[0].version} saved ${dayOr(d.saved[0].createdAt)}` : 'no saved version'}${d.doc.stale ? `, out of date (${plural(d.doc.staleRefs.length, 'item')}: ${d.doc.staleRefs.slice(0, 6).join(', ')})` : ''}${d.conflicts ? `, ${plural(d.conflicts, 'edit')} that clash with newer text` : ''}. ${said(d.m.description, 120)} Formats: ${d.m.formats.join(', ')}`), max, 'more documents')].join('\n'),
        visuals: {
          summary: stats([{ label: 'Documents', value: hit.length }, { label: 'Out of date', value: old.length, tone: old.length ? 'amber' : 'green' }, { label: 'With a saved version', value: saved.length }]),
          table: table([{ key: 'doc', label: 'Document' }, { key: 'group', label: 'Group' }, { key: 'version', label: 'Saved version' }, { key: 'state', label: 'State' }], hit.map((d) => ({ doc: d.m.title, group: words(d.m.group), version: d.saved.length ? `Version ${d.saved[0].version}, ${dayOr(d.saved[0].createdAt)}` : 'None', state: d.doc.stale ? 'Out of date' : 'Up to date' })), { title: 'Documents', max }),
        },
        refs: [where, ...hit.slice(0, 4).map((d) => screen(env, `documents/${d.m.type}`, d.m.title))],
      };
    },
  }),
  area({
    id: 'project.storyboard', title: 'The project, stage by stage',
    describe: 'What went into and came out of each of the 11 stages, with counts, examples, the check a person makes and when it was passed. Pick it for "how did we get here", "what did the Design stage produce". Reads q (a stage name) and limit (stages listed, default 11).',
    none: 'The project has not started yet.', available: (env) => env.ctx.repo.listDocs(env.project.id).length > 0,
    run(env, params) {
      const b = boardOf(env); const max = rowsWanted(params, 11, 11); const where = screen(env, 'storyboard', 'Storyboard');
      const hit = b.frames.filter((f) => holdsText(params.q, f.title, f.stage));
      if (!hit.length) return nothing('Stage by stage (none matched)', `No stage matched. The stages are ${b.frames.map((f) => f.title).join(', ')}.`, [where]);
      return {
        label: `The project, stage by stage (${plural(hit.length, 'stage')})`,
        text: [b.summary, lines(hit.map((f) => `${f.number}. ${f.title} (${STATE[f.state] ?? f.state}${f.passedAt ? `, passed ${dayOr(f.passedAt)}` : ''}). Owner role: ${f.owner}. In: ${f.inputs.join('; ') || 'nothing yet'}. Out: ${f.outputs.join('; ') || 'nothing yet'}.${f.note ? ` ${f.note}` : ''}${hit.length <= 2 ? ` Check by a person: ${f.gate} Examples: ${f.examples.map((e) => `${e.id} ${clip(e.text, 100)}`).join('; ')}` : ''}`), max)].join('\n'),
        visuals: { table: table([{ key: 'stage', label: 'Stage' }, { key: 'state', label: 'State' }, { key: 'out', label: 'What came out' }, { key: 'passed', label: 'Passed' }], hit.map((f) => ({ stage: `${f.number}. ${f.title}`, state: words(STATE[f.state] ?? f.state), out: clip(f.outputs.join('; '), 140) || null, passed: f.passedAt ? dayOr(f.passedAt) : null })), { title: 'Stage by stage', max }) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'flows.pins', title: 'What sits on each flow',
    describe: 'For each process flow, the stories, questions, risks and components tied to it and the step each sits on. Pick it for "what is linked to the enrolment flow", "which flow has the most open questions". Reads ids (flow ids such as FLW-01), q (words in the flow title) and limit (items listed for one flow, default 25).',
    none: 'There is no process flow yet.', available: (env) => liveItems(env, 'flow') > 0,
    run(env, params) {
      const g = graphOf(env); const max = rowsWanted(params, 25, 60); const where = screen(env, 'design', 'Design');
      const all = allPins(g, listMoves(env.ctx.db, env.project.id)).flows;
      const hit = all.filter((f) => wantsId(params.ids, f.flowId) && holdsText(params.q, f.flowTitle, f.flowId));
      if (!hit.length) return nothing('What sits on each flow (none)', all.length ? `No flow matched. The flows are ${all.slice(0, 20).map((f) => `${f.flowId} ${f.flowTitle}`).join('; ')}.` : 'Nothing is tied to a flow yet.', [where]);
      const total = (f: (typeof all)[number]) => f.pins.reduce((n, p) => n + p.items.length, 0);
      if (hit.length === 1) {
        const f = hit[0]; const list = f.pins.flatMap((p) => p.items.map((i) => ({ p, i })));
        return {
          label: `What sits on ${f.flowId} (${plural(list.length, 'item')})`,
          text: [`${f.flowId} ${f.flowTitle}: ${plural(list.length, 'item')}, ${f.placed} on a step and ${f.unplaced} on the whole flow.`, lines(list.map(({ p, i }) => `${p.stepLabel}: ${i.id} (${i.kind}) ${clip(i.title, 100)}${i.open ? ', still open' : ''}`), max)].join('\n'),
          visuals: { byStep: bars('Items on each step', f.pins.map((p) => datum(p.stepLabel, p.items.length)).slice(0, 20), { unit: 'items', keepOrder: true }), list: items(list.flatMap(({ p, i }) => itemOf(g, i.id, p.stepLabel)), { title: 'Items on this flow', max }) },
          refs: [where, { id: f.flowId, kind: 'flow', title: f.flowTitle }],
        };
      }
      return {
        label: `What sits on each flow (${plural(hit.length, 'flow')})`,
        text: lines(hit.map((f) => `${f.flowId} ${clip(f.flowTitle, 100)}: ${plural(total(f), 'item')} (${Object.entries(f.counts).filter(([, v]) => v).map(([k, v]) => `${v} ${PIN_TRAY_LABEL[k as PinTray]}`).join(', ') || 'none'})`), max, 'more flows'),
        visuals: { bars: bars('Items tied to each flow', hit.slice(0, 15).map((f) => datum(`${f.flowId} ${f.flowTitle}`, total(f), { ref: f.flowId })), { unit: 'items' }) },
        refs: [where, ...hit.slice(0, 10).map((f) => ({ id: f.flowId, kind: 'flow' as const, title: f.flowTitle }))],
      };
    },
  }),
  area({
    id: 'automation.plan', title: 'Test automation plan',
    describe: 'How many test cases can run automatically now, by type of test, and what is missing for the rest. Pick it for "how many tests are automated", "what do we need before the tests can run". Reads kind (file, api, ui or manual), status (complete, needs-selector, needs-endpoint, needs-sample-file, needs-confirmed-value or manual), ids (test ids) and limit (default 15).',
    none: 'There are no test cases yet.', available: (env) => liveItems(env, 'test') > 0,
    run(env, params) {
      const g = graphOf(env); const all = [...automationOf(env).plans.values()]; const max = rowsWanted(params, 15, 40); const where = screen(env, 'automation', 'Automation');
      const hit = all.filter((t) => same(params.kind, t.layer) && same(params.status, t.completeness, READY[t.completeness]) && wantsId(params.ids, t.testId));
      if (!hit.length) return nothing('Test automation plan (none)', 'No test matched.', [where]);
      const by = tally(hit, (t) => READY[t.completeness] ?? words(t.completeness)); const ready = hit.filter((t) => t.completeness === 'complete').length;
      const layers = tally(hit, (t) => LAYER[t.layer] ?? words(t.layer)); const waiting = hit.filter((t) => t.missing);
      return {
        label: `Test automation plan (${plural(hit.length, 'test')})`,
        text: [`${ready} of ${hit.length} tests are ready to run automatically.`, `By what is missing: ${by.map((b) => `${b.label} ${b.value}`).join(', ')}.`, `By type: ${layers.map((l) => `${l.label} ${l.value}`).join(', ')}.`, waiting.length ? 'What is missing:' : '', lines(waiting.map((t) => `${t.testId} ${clip(t.title, 90)}: ${said(t.missing, 170)}`), max, 'more tests')].filter(Boolean).join('\n'),
        visuals: { ring: ring('Can the tests run automatically?', by.map((b) => datum(b.label, b.value, b.label === 'Ready to run' ? { tone: 'green' } : {})), { value: String(hit.length), label: 'tests' }), byLayer: bars('Tests by type', layers.map((l) => datum(l.label, l.value)), { unit: 'tests' }), list: items((waiting.length ? waiting : hit).flatMap((t) => itemOf(g, t.testId, t.missing ? clip(t.missing, 120) : READY[t.completeness])), { title: waiting.length ? 'Tests that need something first' : 'Tests', max }) },
        refs: [where],
      };
    },
  }),
];
