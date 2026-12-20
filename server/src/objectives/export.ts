// The objective delivery report as a document (Word, PDF, Excel). A DocModel outside the 31 documents, built on demand
// and never stored. It says exactly what the screen says: the same figures in the same words, "No data" included.
import type { DocModel, ExportFormat, Project } from '../../../shared/types.ts';
import type { Objective, ObjectiveRequirement, ObjectivesReport, OpenGroup } from '../../../shared/objectives.ts';
import { ACCEPTED_WORD, BUILT_WORD, decidedBy, GROUP_WORD, reasonText, removedStatedLines, staleLine, TESTED_WORD } from '../../../shared/objectives.ts';
import type { Graph } from '../docs/graph.ts';
import { DocBuilder } from '../docs/builder.ts';
import { hintLastTable } from '../docs/renderers/testing-common.ts';
import { exportDoc, type ExportResult } from '../export/index.ts';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const moment = (iso: string) => `${day(iso)} at ${iso.slice(11, 16)} UTC`;

/** "No data. Build status has not been read from Jira." */
const figureWords = (f: { text: string; reason?: string }) => `${f.text}.${f.reason ? ` ${f.reason}` : ''}`;
const name = (o: Objective) => o.sourceRef ?? o.key;
const jiraLine = (r: ObjectivesReport) => (r.jira.at ? `Build status was last read from Jira on ${moment(r.jira.at)}. ${r.jira.text}` : `${r.jira.text} "Built" is No data throughout.`);
const openText = (g: OpenGroup) => `${g.label}: ${g.items.map((i) => i.id).join(', ')}.`;
const sourceText = (o: Objective) => (o.source ? `${o.source.docName}, version ${o.source.version}, section ${o.source.section}.` : o.origin === 'person' ? 'Added by a person, not found in the documents.' : 'No longer found in the current documents.');

export function objectiveReportModel(r: ObjectivesReport, g: Graph): DocModel {
  const b = new DocBuilder('objective-report', g);
  const confirmed = r.objectives.filter((o) => o.state === 'confirmed');
  const waiting = r.objectives.filter((o) => o.state === 'suggested');
  const dismissed = r.objectives.filter((o) => o.state === 'dismissed');
  const reqs = new Map(r.requirements.map((q) => [q.id, q]));
  const nameOf = (key: string) => { const o = r.objectives.find((x) => x.key === key); return o ? name(o) : key; };
  const t = r.totals;

  b.h('summary', 1, 'Summary');
  b.p('what', `How far each business objective of ${g.project.name} has got, worked out from the project on ${day(r.generatedAt)}.`);
  b.list('totals', [
    { text: `${count(t.confirmed, 'confirmed objective')}${t.waiting ? `, and ${t.waiting} found in the documents but not confirmed by a person. Those have no figures here` : ''}.` },
    { text: `${t.tied} of ${count(t.requirements, 'in-scope requirement')} tied to a confirmed objective; ${t.untied} tied to none.` },
    { text: `${count(t.suggestedLinks, 'suggested link')} not confirmed by a person. ${t.suggestedLinks === 1 ? 'It is' : 'They are'} not counted in any figure.` },
    ...(dismissed.length ? [{ text: `${count(dismissed.length, 'objective')} marked as not an objective by a person, listed with the reason below.` }] : []),
    { text: r.evidenceText }, { text: jiraLine(r) },
  ]);
  if (confirmed.length) {
    const fig = (o: Objective, k: string) => { const f = o.figures?.find((x) => x.key === k); return f ? f.text : 'No requirements tied'; };
    b.table('objectives', ['Objective', 'Words', 'Measure', 'In the backlog', 'Built', 'Tested', 'Accepted'],
      confirmed.map((o) => ({ cells: [name(o), o.text, o.measure ?? 'None stated', fig(o, 'backlog'), fig(o, 'built'), fig(o, 'tested'), fig(o, 'accepted')] })));
    // the workbook holds tables only, so what the other formats say in sentences under each objective goes in a Note column
    const note = (o: Objective) => [...removedStatedLines(o, day), o.stale.length ? `${staleLine(o.stale.length)}: ${o.stale.join(', ')}.` : ''].filter(Boolean).join(' ');
    hintLastTable(b, { wide: true, sheet: 'Objectives' });
    const last = b.blocks[b.blocks.length - 1];
    if (last.t === 'table') last.xlsxExtra = { columns: ['Note'], byId: Object.fromEntries(confirmed.map((o) => [name(o), [note(o)]])) };
  } else b.callout('none', 'info', 'No objective has been confirmed yet, so there are no figures.');

  b.h('definitions', 1, 'How these are counted');
  b.table('definitions', ['Term', 'Meaning'], r.definitions.map((d) => ({ cells: [d.term, d.meaning] })));
  hintLastTable(b, { sheet: 'Definitions' });

  if (confirmed.length) b.h('each', 1, 'Objective by objective');
  for (const o of confirmed) {
    b.h(`o:${o.key}`, 2, o.sourceRef ? `${o.sourceRef}: ${o.text}` : o.text);
    b.p(`measure:${o.key}`, `Measure: ${o.measure ?? 'none stated'}`);
    b.p(`source:${o.key}`, `Source: ${sourceText(o)}`);
    if (o.changed) b.callout(`changed:${o.key}`, 'question', `The wording changed in version ${o.changed.version ?? 'unknown'} after a person confirmed it. It was: ${o.changed.text}${o.changed.measure ? ` Measure: ${o.changed.measure}` : ''}`);
    removedStatedLines(o, day).forEach((text, i) => b.callout(`removed:${o.key}:${i}`, 'question', text));
    if (!o.figures) { b.p(`none:${o.key}`, 'No requirements are tied to this objective yet, so there are no figures.'); continue; }
    b.list(`figures:${o.key}`, o.figures.map((f) => ({ text: `${f.label}: ${figureWords(f)}` })));
    if (o.stale.length) b.p(`stale:${o.key}`, `${staleLine(o.stale.length)}: ${o.stale.join(', ')}.`);
    if (o.open.length) {
      b.p(`open-h:${o.key}`, 'Still open:');
      b.list(`open:${o.key}`, o.open.map((x) => ({ text: openText(x) })));
    }
  }

  const tiedRows = confirmed.flatMap((o) => o.links.filter((l) => l.counts).flatMap((l) => { const q = reqs.get(l.reqId); return q ? [{ o, l, q }] : []; }));
  if (tiedRows.length) {
    b.h('tied', 1, 'Requirements behind the figures');
    const stories = (q: ObjectiveRequirement) => q.stories.map((s) => `${s.id}${s.jiraKey ? ` (${s.jiraKey}${s.jiraStatus ? `, ${s.jiraStatus}` : ''})` : ''}`).join(', ') || 'None';
    b.table('tied', ['Objective', 'Requirement', 'Statement', 'Tied by', 'Stories', 'Tests', 'Built', 'Tested', 'Accepted', 'Test status', 'Note'], tiedRows.map(({ o, l, q }) => ({
      cells: [name(o), q.id, `${q.statement}${q.group ? ` (${GROUP_WORD[q.group]})` : ''}`, l.state === 'stated' ? 'The source' : 'A person', stories(q), q.tests.map((x) => x.id).join(', ') || 'None',
        BUILT_WORD[q.built], TESTED_WORD[q.tested], ACCEPTED_WORD[q.accepted], q.trace.label, q.stale ? `Out of date: ${q.stale}` : ''],
    })));
    hintLastTable(b, { wide: true, sheet: 'Requirements' });
  }

  b.h('untied', 1, 'Requirements tied to no objective');
  if (r.untied.length) {
    b.p('untied', `${t.untied} of ${count(t.requirements, 'in-scope requirement')} ${t.untied === 1 ? 'is' : 'are'} tied to no confirmed objective. ${t.untied === 1 ? 'It appears' : 'They appear'} in no figure above.`);
    b.table('untied', ['Requirement', 'Title', 'Note'], r.untied.map((u) => ({ cells: [u.id, u.title, [u.group ? `A ${GROUP_WORD[u.group]}.` : '', u.waitingOn.length ? `Tied to ${u.waitingOn.join(', ')}, not confirmed yet.` : '',
      ...u.removedFrom.map((x) => `The source ties it to ${nameOf(x.key)}; that link was removed ${decidedBy(x.decided, day)}.${reasonText(x.decided)}`), u.stale ? `Out of date: ${u.stale}` : ''].filter(Boolean).join(' ')] })));
    hintLastTable(b, { sheet: 'Tied to none' });
  } else b.p('untied', 'Every in-scope requirement is tied to a confirmed objective.');

  if (dismissed.length) {
    b.h('dismissed', 1, 'Objectives found in the documents and marked as not an objective');
    b.p('dismissed', 'A person decided that these are not business objectives, so they have no figures. They can be reopened.');
    b.table('dismissed', ['Objective', 'Words', 'Measure', 'Source', 'Decided', 'Reason'], dismissed.map((o) => ({ cells: [name(o), o.text, o.measure ?? 'None stated', sourceText(o), `Dismissed ${decidedBy(o.decided, day)}`, o.decided?.reason ?? 'None given'] })));
    hintLastTable(b, { wide: true, sheet: 'Not an objective' });
  }

  if (waiting.length) {
    b.h('waiting', 1, 'Found but not confirmed');
    b.p('waiting', 'These were found in the documents. Nobody has confirmed that they are business objectives, so they have no figures.');
    b.table('waiting', ['Objective', 'Words', 'Measure', 'Source'], waiting.map((o) => ({ cells: [name(o), o.text, o.measure ?? 'None stated', sourceText(o)] })));
    hintLastTable(b, { sheet: 'Not confirmed' });
  }
  return {
    type: 'objective-report', title: 'Objective delivery report', projectId: g.project.id, version: 1, generatedAt: r.generatedAt, blocks: b.blocks,
    stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 }, compact: true,
  };
}

export async function exportObjectives(r: ObjectivesReport, g: Graph, project: Project, format: Extract<ExportFormat, 'docx' | 'pdf' | 'xlsx'>): Promise<ExportResult> {
  const out = await exportDoc(objectiveReportModel(r, g), format, { projectName: project.name, projectKey: project.key });
  return { ...out, fileName: `${project.key}-Objective-delivery-report-${r.generatedAt.slice(0, 10)}.${format}` };
}
