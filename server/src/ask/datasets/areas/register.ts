// Requirements register: the lane where register rows are kept word for word. Only for projects that uploaded one.
// Same reads as the Register tabs (reqregister/*). Rows hold no person's name by rule, and a cell the check flags as a
// name is masked with the rest when the project knows the name; the flagged text itself is not repeated here.
import { BASELINE_TAG_LABEL, type RegisterRow } from '../../../../../shared/reqregister.ts';
import { RULE_TITLE } from '../../../../../shared/reqregister-lint.ts';
import { buildPlan, planOptions } from '../../../../../shared/reqregister-plan.ts';
import { computeBaseline } from '../../../reqregister/baseline-store.ts';
import { featuresPage } from '../../../reqregister/features.ts';
import { flowsView } from '../../../reqregister/flow-store.ts';
import { checkRegister } from '../../../reqregister/lint-store.ts';
import { planPage } from '../../../reqregister/plan-store.ts';
import { loadCapabilities, loadRows } from '../../../reqregister/store.ts';
import { registerSummary } from '../../../routes/reqregister.ts';
import { bars, clip, plural, ring, stats, table, tally, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { area, datum, dayOr, holdsText, lines, nothing, once, rowsIn, rowsWanted, same, screen, todayOf, wantsId } from './common.ts';

const TABLES = ['reqreg_import', 'reqreg_row', 'reqreg_capability', 'reqreg_flow', 'reqreg_feature', 'reqreg_feature_row', 'reqreg_state'];
export const usesRegister = (env: AskEnv) => rowsIn(env, 'reqreg_import', "status = 'active'") > 0;
const NONE = 'This project does not use a requirements register.';
const SOLUTION: Record<string, string> = { dev: 'Development', config: 'Configuration', 'business-process': 'Business process', blank: 'Not set', unknown: 'Not recognised' };
const summaryOf = once('registerSummary', (env) => registerSummary(env.ctx, env.project));
const capOf = (r: RegisterRow) => r.capabilityOverride || r.capabilityNo || '';

export const REGISTER_DATASETS: Dataset[] = [
  area({
    id: 'register.rows', title: 'Requirements register rows',
    describe: 'The uploaded requirements register: number of rows, how they are solved (development, configuration, business process), capabilities, and the rows themselves word for word. Pick it for any question about register rows. Reads q (words, or a capability number such as 2.1), status (dev, config, business process, blank, unknown or "left out"), ids (row ids) and limit (default 12).',
    tables: TABLES, none: NONE, available: usesRegister,
    run(env, params) {
      const c = summaryOf(env); const max = rowsWanted(params, 12, 40); const where = screen(env, 'register/rows', 'Register, Rows');
      const caps = new Map(loadCapabilities(env.ctx.db, env.project.id).map((x) => [x.number, x.title]));
      const hit = loadRows(env.ctx.db, env.project.id).filter((r) => (params.status?.toLowerCase() === 'left out' ? r.excluded : same(params.status, r.solution ?? (r.solutionText ? 'unknown' : 'blank'))) && (holdsText(params.q, r.requirement, r.techItem, caps.get(capOf(r))) || (!!params.q && (capOf(r) === params.q.trim() || capOf(r).startsWith(`${params.q.trim()}.`)))) && wantsId(params.ids, r.id));
      const n = c.counts; if (!n) return nothing('Requirements register (none)', NONE, [where]);
      const by = Object.entries(n.bySolution).filter(([, v]) => v > 0);
      return {
        label: `Requirements register (${plural(n.rows, 'row')})`,
        text: [`${n.rows} rows in the register, ${n.excluded} of them left out of Jira; ${n.capabilities} capabilities, ${n.descoped} out of scope; ${n.features} features confirmed. ${n.undecided ? `${plural(n.undecided, 'row')} under an out-of-scope capability ${n.undecided === 1 ? 'needs' : 'need'} a decision.` : ''}`.trim(),
          `By solution: ${by.map(([k, v]) => `${SOLUTION[k] ?? words(k)} ${v}`).join(', ')}.`, `Rows (${hit.length}):`,
          lines(hit.map((r) => `${r.id}, capability ${capOf(r) || 'not set'}${caps.get(capOf(r)) ? ` ${clip(caps.get(capOf(r)), 60)}` : ''}, ${SOLUTION[r.solution ?? 'blank'] ?? 'Not set'}${r.excluded ? ', left out of Jira' : ''}: ${clip(r.requirement, 220)}`), max)].join('\n'),
        visuals: {
          summary: stats([{ label: 'Rows', value: n.rows }, { label: 'Capabilities', value: n.capabilities }, { label: 'Features', value: n.features }, { label: 'Rows needing a decision', value: n.undecided, tone: n.undecided ? 'amber' : 'green' }]),
          bySolution: ring('Rows by solution', by.map(([k, v]) => datum(SOLUTION[k] ?? words(k), v)), { value: String(n.rows), label: 'rows' }),
          byCapability: bars('Rows by top capability', tally(hit, (r) => { const top = capOf(r).split('.')[0]; return top ? `${top} ${caps.get(top) ?? ''}`.trim() : 'Not set'; }).slice(0, 12).map((t) => datum(t.label, t.value)), { unit: 'rows' }),
          table: table([{ key: 'cap', label: 'Capability' }, { key: 'req', label: 'Requirement' }, { key: 'sol', label: 'Solution' }], hit.map((r) => ({ cap: capOf(r) || null, req: clip(r.requirement, 220), sol: SOLUTION[r.solution ?? 'blank'] ?? null })), { title: 'Register rows', max }),
        },
        refs: [where],
      };
    },
  }),
  area({
    id: 'register.features', title: 'Register features',
    describe: 'Features built from the development rows of the register, with size, wave and sign-off, and how many development rows are in no feature yet. Reads q (words or a feature id), status (a sign-off state) and limit (default 15).',
    tables: TABLES, none: NONE, available: usesRegister,
    run(env, params) {
      const p = featuresPage(env.ctx.db, env.project.id); const max = rowsWanted(params, 15, 40); const where = screen(env, 'register/features', 'Register, Features'); const c = p.counts;
      const hit = p.features.filter((f) => holdsText(params.q, f.name, f.id, f.ownerRole) && same(params.status, f.signoff));
      return {
        label: `Register features (${hit.length})`,
        text: [`${c.features} confirmed features hold ${c.inFeature} of ${c.dev} development rows; ${c.notInFeature} are in no feature yet. ${p.proposals.length} more groupings are suggested and not counted.`, lines(hit.map((f) => `${f.id} ${clip(f.name, 100)}: size ${f.size || 'not set'}, wave ${f.wave ?? 'not set'}, sign-off ${words(f.signoff).toLowerCase()}, ${plural(f.rowIds.length, 'row')}`), max, 'more features')].join('\n'),
        visuals: { ring: ring('Development rows', [datum('In a feature', c.inFeature, { tone: 'green' }), datum('In no feature yet', c.notInFeature, { tone: 'amber' })], { value: String(c.dev), label: 'rows' }), table: table([{ key: 'id', label: 'Feature' }, { key: 'name', label: 'Name' }, { key: 'size', label: 'Size' }, { key: 'wave', label: 'Wave', align: 'right' }, { key: 'signoff', label: 'Sign-off' }, { key: 'rows', label: 'Rows', align: 'right' }], hit.map((f) => ({ id: f.id, name: clip(f.name, 100), size: f.size || null, wave: f.wave, signoff: words(f.signoff), rows: f.rowIds.length })), { title: 'Features', max }) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'register.check', title: 'Register check',
    describe: 'Problems found in the requirements register: errors that stop the Jira file, and warnings, by rule and with the rows. Reads status ("error" or "warning"), q (words in the rule or message) and limit (default 15).',
    tables: [...TABLES, 'reqreg_lint_dismissal', 'reqreg_lint_ack'], none: NONE, available: usesRegister,
    run(env, params) {
      const c = checkRegister(env.ctx.db, env.project.id); const max = rowsWanted(params, 15, 40); const where = screen(env, 'register/check', 'Register, Check');
      const hit = c.open.filter((f) => same(params.status, f.severity) && holdsText(params.q, RULE_TITLE[f.rule], f.message));
      const by = tally(hit, (f) => RULE_TITLE[f.rule]);
      const say = (f: (typeof hit)[number]) => (f.rule === 'person-name' ? RULE_TITLE[f.rule] : clip(f.message, 170));
      return {
        label: `Register check (${plural(hit.length, 'finding')})`, ...(hit.length ? {} : { empty: true }),
        text: [`${c.gate.errors} errors and ${c.gate.warnings} warnings are open; ${c.gate.dismissed} dismissed. ${c.gate.errors ? 'Errors must be fixed before the Jira file can be made.' : 'Nothing stops the Jira file.'}`, by.length ? `By rule: ${by.map((b) => `${b.label} ${b.value}`).join(', ')}.` : '', lines(hit.map((f) => `${words(f.severity)}: ${say(f)} Rows: ${f.rowIds.slice(0, 6).join(', ')}`), max, 'more findings')].filter(Boolean).join('\n'),
        visuals: { summary: stats([{ label: 'Errors', value: c.gate.errors, tone: c.gate.errors ? 'red' : 'green' }, { label: 'Warnings', value: c.gate.warnings, tone: c.gate.warnings ? 'amber' : 'green' }, { label: 'Dismissed', value: c.gate.dismissed }]), ...(by.length ? { byRule: bars('Findings by rule', by.slice(0, 12).map((b) => datum(b.label, b.value)), { unit: 'findings' }) } : {}) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'register.flows', title: 'Register flows',
    describe: 'Flow files and the callouts in them matched to register features: how many are linked, and flows with no file. Reads q (words in the flow name) and limit (default 15).',
    tables: [...TABLES, 'reqreg_flowfile', 'reqreg_callout', 'reqreg_feature_callout', 'reqreg_flow_key'], none: NONE, available: (env) => usesRegister(env) && rowsIn(env, 'reqreg_flow') > 0,
    run(env, params) {
      const v = flowsView(env.ctx.db, env.project.id); const max = rowsWanted(params, 15, 40); const where = screen(env, 'register/flows', 'Register, Flows'); const c = v.coverage.counts;
      const hit = v.flows.filter((f) => holdsText(params.q, f.label));
      return {
        label: `Register flows (${plural(hit.length, 'flow')})`,
        text: [`${c.flows} flows, ${c.flowsWithoutFile} without a file. ${c.callouts} callouts found in the flow files: ${c.linked} linked to a feature, ${c.noFeature} not linked.`, lines(hit.map((f) => `${f.label}: ${plural(f.fileIds.length, 'file')}, ${plural(f.rowIds.length, 'row')}, ${plural(f.featureIds.length, 'feature')}`), max, 'more flows')].join('\n'),
        visuals: { ...(c.callouts ? { ring: ring('Callouts in the flow files', [datum('Linked to a feature', c.linked, { tone: 'green' }), datum('Not linked', c.noFeature, { tone: 'amber' })], { value: String(c.callouts), label: 'callouts' }) } : {}), table: table([{ key: 'flow', label: 'Flow' }, { key: 'files', label: 'Files', align: 'right' }, { key: 'rows', label: 'Rows', align: 'right' }, { key: 'features', label: 'Features', align: 'right' }], hit.map((f) => ({ flow: clip(f.label, 100), files: f.fileIds.length, rows: f.rowIds.length, features: f.featureIds.length })), { title: 'Flows', max }) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'register.baseline', title: 'Register against the earlier system',
    describe: 'Register rows compared with the baseline that was uploaded: carried over, changed or new, and how many of those a person confirmed. Reads no parameters.',
    tables: [...TABLES, 'reqreg_baseline', 'reqreg_baseline_item', 'reqreg_baseline_tag', 'reqreg_baseline_feature'], none: 'No baseline has been uploaded for the register.', available: (env) => usesRegister(env) && rowsIn(env, 'reqreg_baseline') > 0,
    async run(env) {
      const { view } = await computeBaseline(env.ctx.db, env.project.id); const where = screen(env, 'register/baseline', 'Register, Baseline');
      const e = Object.entries(view.counts) as [keyof typeof BASELINE_TAG_LABEL, { total: number; confirmed: number; suggested: number }][];
      return {
        label: `Register against the baseline (${plural(view.rows.length, 'row')})`,
        text: [...e.map(([k, v]) => `${BASELINE_TAG_LABEL[k]}: ${v.total} rows (${v.confirmed} confirmed by a person, ${v.suggested} only suggested)`), `${view.stale.length} confirmed tags need a second look because the row changed.`].join('\n'),
        visuals: { stacked: { type: 'stacked', title: 'Rows against the baseline', unit: 'rows', categories: e.map(([k]) => BASELINE_TAG_LABEL[k]), series: [{ label: 'Confirmed', tone: 'green', values: e.map(([, v]) => v.confirmed) }, { label: 'Suggested', tone: 'amber', values: e.map(([, v]) => v.suggested) }] } },
        refs: [where],
      };
    },
  }),
  area({
    id: 'register.plan', title: 'Register plan',
    describe: 'Whether the register\'s features fit before the target date: points needed (low and high), capacity, sprints and the features in each wave. Reads limit (features listed, default 15).',
    tables: [...TABLES, 'reqreg_setting', 'reqreg_capability_wave'], none: 'No register feature has been confirmed, so there is nothing to plan.', available: (env) => usesRegister(env) && rowsIn(env, 'reqreg_feature') > 0,
    run(env, params) {
      const p = planPage(env.ctx.db, env.project.id, todayOf(env)); const max = rowsWanted(params, 15, 40); const where = screen(env, 'register/plan', 'Register, Plan');
      const o = planOptions(p); const r = buildPlan(p.features, p.sprints, p.sizing.value, o); // the same shared function the Plan tab runs
      const end = (n: number | null) => (n ? dayOr(p.sprints[n - 1]?.end) : 'not within the sprints planned');
      const verdict = { fits: 'The features fit before the target date on both the low and the high points.', 'fits-low': 'The features fit before the target date only on the low points.', 'does-not-fit': 'The features do not fit before the target date.', nothing: 'No feature has a size yet, so nothing can be planned.' }[r.outcome];
      return {
        label: `Register plan (${plural(p.features.length, 'feature')})`,
        text: [verdict, `Target date ${dayOr(o.targetDate)}; ${o.developers} developers at ${o.pointsPerDeveloper} points a sprint each. Needed: ${r.demand.low} to ${r.demand.high} points. Capacity to the target date: ${r.capacityToTarget} points in ${plural(r.targetSprints, 'sprint')}.`, `Finish: ${end(r.low.finish)} on the low points, ${end(r.high.finish)} on the high points.`, r.notSized.length ? `${plural(r.notSized.length, 'feature')} without a size ${r.notSized.length === 1 ? 'is' : 'are'} left out.` : '', p.capacity.defaults.length ? 'Some of these settings are starting numbers nobody has confirmed.' : '', lines(p.features.map((f) => `${f.id} ${clip(f.name, 100)}: size ${f.size || 'not set'}, wave ${f.wave ?? 'not set'}`), max, 'more features')].filter(Boolean).join('\n'),
        visuals: { summary: stats([{ label: 'Points needed', value: `${r.demand.low} to ${r.demand.high}` }, { label: 'Capacity to the target date', value: r.capacityToTarget }, { label: 'Target date', value: dayOr(o.targetDate) }]), waves: bars('Features by wave', tally(p.features, (f) => (f.wave === null ? 'No wave' : `Wave ${f.wave}`)).sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true })).map((t) => datum(t.label, t.value)), { unit: 'features', keepOrder: true }) },
        refs: [where],
      };
    },
  }),
];
