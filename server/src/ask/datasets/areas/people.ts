// People: the roles in the project and what waits on each.
//
// The Stakeholders screen writes an audit entry each time somebody looks at the names (routes/plan.ts), and it keeps
// roles and organisations encrypted beside them. So from that register the chat gives counts only: no name, no role, no
// organisation, no quote. The roles listed here come from the Home screen's role list, which every signed-in person sees
// without an audited view, and names typed as roles are still replaced by the guard in common.ts.
import { buildRoleHome, homeData, homeRoles } from '../../../home/home.ts';
import { stakeholderRegister } from '../../../stakeholders/load.ts';
import { bars, clip, plural, stats, table, tally } from '../../lib.ts';
import type { Dataset } from '../../types.ts';
import { area, datum, graphOf, hasTables, holdsText, lines, liveItems, nothing, once, rowsIn, rowsWanted, said, screen } from './common.ts';

const homeOf = once('home', (env) => homeData(env.ctx, env.project.id));
export const rolesOf = once('roles', (env) => { const h = homeOf(env); return homeRoles(h.g, h.candidates).sort((a, b) => b.waiting - a.waiting || a.role.localeCompare(b.role)); });
export const peopleCount = once('people', (env) => {
  const r = stakeholderRegister(env.ctx, env.project.id);
  const n = (s: string) => r.stakeholders.filter((x) => x.nameStatus === s).length;
  return { entries: r.stakeholders.length, named: n('named'), withheld: n('withheld'), none: n('none'), tied: r.stakeholders.filter((x) => x.ties.length).length };
});
export const PRIVATE = 'People\'s names, and the roles and organisations kept with them, are not shown in the chat, because each look at them is recorded. Open Plan, Stakeholders to see them.';
const FROM = { questions: 'Named in a question', agent: 'Approves or works on a stage', both: 'Named in a question, and works on a stage' } as const;
const WAIT = { question: 'Open question', assumption: 'Assumption to confirm', approval: 'Approval', conflict: 'Conflict', section: 'Section to check', test: 'Test to check', story: 'Story to check', proposal: 'Proposed change' } as const;

export const PEOPLE_DATASETS: Dataset[] = [
  area({
    id: 'people.roles', title: 'Roles and what waits on them',
    describe: 'The roles involved in the project and how many things wait on each (questions, assumptions, approvals, conflicts). With q naming one role it lists what waits on that role. Roles only, never people\'s names. Pick it for "who is involved", "what is waiting on the Product Owner". Reads q (a role) and limit (default 20).',
    none: 'No role is involved yet.', available: (env) => hasTables(env, 'jira_links') && liveItems(env, 'requirement') + liveItems(env, 'question') > 0,
    run(env, params) {
      const all = rolesOf(env); const max = rowsWanted(params, 20, 40); const where = screen(env, 'home', 'Home');
      const hit = all.filter((r) => holdsText(params.q, r.role));
      if (!hit.length) return nothing('Roles (none)', all.length ? `No role matched. The roles are: ${all.slice(0, 25).map((r) => r.role).join(', ')}.` : 'No role is involved yet.', [where]);
      if (params.q && hit.length <= 3) {
        const h = homeOf(env); const g = graphOf(env);
        const each = hit.map((r) => ({ r, home: buildRoleHome(h.g, h.x, r.role, h.candidates) }));
        const w = each.flatMap(({ r, home }) => home.waiting.map((x) => ({ r, x })));
        return {
          label: `What waits on ${hit.map((r) => r.role).join(', ')} (${plural(w.length, 'item')})`,
          text: lines(each.flatMap(({ r, home }) => [`${r.role}: ${plural(home.waiting.length, 'thing waits', 'things wait')} on this role, ${home.waiting.filter((x) => x.urgent).length} urgent.`, ...home.waiting.map((x) => `${x.urgent ? 'Urgent. ' : ''}${WAIT[x.kind]} ${x.id}: ${said(x.text, 130)} ${said(x.why, 130)}`)]), max + each.length),
          visuals: { byKind: bars('What waits, by type', tally(w, ({ x }) => WAIT[x.kind]).map((t) => datum(t.label, t.value)), { unit: 'items' }), table: table([{ key: 'id', label: 'Id', ids: true }, { key: 'what', label: 'What' }, { key: 'type', label: 'Type' }, { key: 'urgent', label: 'Urgent' }], w.map(({ x }) => ({ id: g.get(x.id) ? x.id : null, what: clip(x.text, 130), type: WAIT[x.kind], urgent: x.urgent ? 'Yes' : null })), { title: 'What waits', max }) },
          refs: [where],
        };
      }
      return {
        label: `Roles and what waits on them (${plural(hit.length, 'role')})`,
        text: [`${plural(hit.length, 'role')}. One item can wait on more than one role, so the counts do not add up to a total.`, lines(hit.map((r) => `${r.role}: ${plural(r.waiting, 'item waits', 'items wait')} on it. ${FROM[r.source]}.`), max, 'more roles'), PRIVATE].join('\n'),
        visuals: {
          waiting: bars('Items waiting on each role', hit.filter((r) => r.waiting).slice(0, 12).map((r) => datum(r.role, r.waiting)), { unit: 'items' }),
          table: table([{ key: 'role', label: 'Role' }, { key: 'waiting', label: 'Items waiting', align: 'right' }, { key: 'from', label: 'Why listed' }], hit.map((r) => ({ role: clip(r.role, 80), waiting: r.waiting, from: FROM[r.source] })), { title: 'Roles in this project', max }),
        },
        refs: [where, screen(env, 'plan?tab=update', 'Plan, Stakeholders tab')],
      };
    },
  }),
  area({
    id: 'people.stakeholders', title: 'Stakeholder counts',
    describe: 'How many people and roles the stakeholder register holds, how many have a name and how many still need one. Counts only: names, roles and organisations are never given here. Reads no parameters.',
    tables: ['stakeholder_edits', 'stakeholder_capture'], none: 'No stakeholder has been found in the documents.', available: (env) => rowsIn(env, 'stakeholder_capture') > 0 || liveItems(env, 'question') > 0,
    run(env) {
      const c = peopleCount(env); const where = screen(env, 'plan?tab=update', 'Plan, Stakeholders tab');
      if (!c.entries) return nothing('Stakeholder counts (none)', 'No stakeholder has been found in the documents.', [where]);
      return {
        label: `Stakeholder counts (${plural(c.entries, 'entry', 'entries')})`,
        text: `The stakeholder register has ${plural(c.entries, 'entry', 'entries')}: ${c.named} with a person's name, ${c.withheld} where the documents name a person but the name was hidden, and ${c.none} known only by role. ${c.tied} are tied to at least one question, risk, approval or item. ${PRIVATE}`,
        visuals: { summary: stats([{ label: 'Entries', value: c.entries }, { label: 'With a name', value: c.named }, { label: 'Name hidden', value: c.withheld }, { label: 'Role only, no name', value: c.none, tone: c.none ? 'amber' : 'green' }]) },
        refs: [where],
      };
    },
  }),
];
