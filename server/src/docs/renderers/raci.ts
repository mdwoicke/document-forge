import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { ComponentData, QuestionData, CapabilityData, RequirementData, RiskData } from '../../../../shared/types.ts';
import { capabilityOf } from '../graph.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { listText } from '../builder.ts';
import { peopleLanes } from './training-change.ts';
import { keyOf } from '../../stakeholders/extract.ts';
import { peopleOf } from '../people.ts';
import { roleDirectory, holderOf, roleDisplay, roleGroup, isExternal, GROUP_LABEL, GROUP_SHORT, GROUP_ORDER, allAssumed, type RoleGroup } from './delivery.ts';

/** The kinds of activity the matrix covers. */
export type ActivityType = 'requirements' | 'backlog' | 'capability' | 'design' | 'security' | 'build' | 'sit' | 'uat' | 'cutover' | 'go-no-go' | 'hypercare';

interface Rule { label: string; A: RoleGroup; R: RoleGroup[]; C: RoleGroup[]; I: RoleGroup[] }

/**
 * Who is accountable (A) and responsible (R) for each kind of activity: one fixed rule per activity type. A is the group
 * that owns the outcome; R the groups that do the work, the first of which must exist. External parties are only ever
 * consulted or informed.
 */
export const RACI_RULES: Record<ActivityType, Rule> = {
  requirements: { label: 'Requirements sign-off', A: 'sponsor', R: ['analyst'], C: ['product-owner', 'operations', 'security', 'architect', 'external'], I: ['delivery', 'build', 'test'] },
  backlog: { label: 'Backlog content and priority', A: 'product-owner', R: ['analyst'], C: ['sponsor', 'operations', 'delivery', 'architect'], I: ['build', 'test'] },
  capability: { label: 'Capability delivery', A: 'product-owner', R: ['build'], C: ['analyst', 'architect', 'operations'], I: ['sponsor'] },
  design: { label: 'Solution design', A: 'architect', R: ['build'], C: ['analyst', 'security', 'operations', 'external'], I: ['product-owner', 'delivery'] },
  security: { label: 'Security and privacy review', A: 'security', R: ['architect', 'build'], C: ['operations'], I: ['sponsor', 'product-owner', 'delivery'] },
  build: { label: 'Build and configuration', A: 'build', R: ['build'], C: ['architect', 'analyst', 'operations'], I: ['product-owner', 'delivery', 'test'] },
  sit: { label: 'System integration testing (SIT)', A: 'test', R: ['test', 'build'], C: ['architect', 'external'], I: ['product-owner', 'delivery', 'operations'] },
  uat: { label: 'User acceptance testing (UAT)', A: 'sponsor', R: ['operations', 'test'], C: ['product-owner', 'analyst', 'external'], I: ['delivery', 'build'] },
  cutover: { label: 'Cutover', A: 'delivery', R: ['build', 'operations', 'support'], C: ['test', 'architect', 'external'], I: ['sponsor', 'product-owner'] },
  'go-no-go': { label: 'Go/no-go decision', A: 'sponsor', R: ['delivery'], C: ['product-owner', 'test', 'operations', 'security', 'support'], I: ['external', 'build', 'analyst'] },
  hypercare: { label: 'Hypercare and handover to support', A: 'support', R: ['support', 'build'], C: ['operations', 'delivery'], I: ['sponsor', 'product-owner', 'external'] },
};
const DELIVERY_ORDER: ActivityType[] = ['requirements', 'backlog', 'design', 'security', 'build', 'sit', 'uat', 'cutover', 'go-no-go', 'hypercare'];

interface Member { role: string; people: string; where: string; group: RoleGroup }

/** Every role the project names, one entry per role (spellings merged), with its group and who holds it. */
export function projectRoles(g: Graph): Member[] {
  const out = new Map<string, Member>();
  const dir = roleDirectory(g);
  const add = (role: string | undefined, where: string, organisation?: string, forceExternal = false) => {
    const r = role?.replace(/^(?:the|a|an)\s+/i, '').trim();
    if (!r || r.length < 3 || /^(?:system|the system|solution|directory)$/i.test(r)) return;
    const h = holderOf(g, r);
    const display = h?.role ?? roleDisplay(g, r);
    const k = keyOf(display);
    const prev = out.get(k);
    if (prev) { if (where && !prev.where.includes(where)) prev.where = prev.where ? `${prev.where}; ${where}` : where; return; }
    const group: RoleGroup = forceExternal || isExternal(g, display, organisation ?? h?.organisation) ? 'external' : roleGroup(g, display, organisation ?? h?.organisation);
    const people = h?.names.length ? h.names.join(', ') : h?.withheld ? 'Named in the source, name withheld' : 'To be named';
    out.set(k, { role: display, people, where, group });
  };
  for (const h of dir.values()) add(h.role, h.where.slice(0, 2).join('; '), h.organisation);
  for (const q of g.kind<QuestionData>('question')) add(q.data?.addressedTo, 'Questions are addressed to it');
  for (const r of g.kind<RiskData>('risk')) add(r.data?.owner, 'Owns a RAID item');
  for (const c of g.kind<ComponentData>('component')) add(c.data?.owner, 'Owns a component');
  for (const l of peopleLanes(g)) add(l.lane, 'A people lane in the process flows', undefined, false);
  return [...out.values()].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.role.localeCompare(b.role));
}

export function render(b: DocBuilder, g: Graph): void {
  const roles = projectRoles(g);
  const caps = g.kind<CapabilityData>('capability').slice().sort((x, y) => x.data.number.localeCompare(y.data.number, 'en', { numeric: true }));
  purpose(b, `This RACI matrix shows who is responsible (R), accountable (A), consulted (C) and informed (I) for each delivery activity and capability of ${g.project.name}. People and roles come from the stakeholder tables, sign-off tables and attendee lists of the source documents, and from the roles questions and RAID items are addressed to. Roles are grouped into a few columns so the matrix stays readable; the roles table lists who is in each group.`);

  if (!roles.length && !caps.length) {
    b.h('roles', 1, 'Roles');
    b.missing('roles', 'No roles are named yet: the source documents have no stakeholder or sign-off table and no question or RAID item names a role.', `${PRODUCED_BY.question} ${PRODUCED_BY.risk}`);
    return;
  }

  const present = new Set(roles.map((r) => r.group));
  const activities: { key: string; label: string; type: ActivityType; refs: string[]; extraC?: RoleGroup[] }[] = DELIVERY_ORDER.map((t) => ({ key: t, label: RACI_RULES[t].label, type: t, refs: [] }));
  for (const c of caps) {
    const reqs = g.in<RequirementData>(c.id, 'derives').filter((r) => r.kind === 'requirement');
    const all = reqs.length ? reqs : g.kind<RequirementData>('requirement').filter((r) => capabilityOf(g, r)?.id === c.id);
    const qs = g.kind<QuestionData>('question').filter((q) => g.in(q.id, 'raises').some((r) => all.some((x) => x.id === r.id)));
    const askGroups = [...new Set(qs.map((q) => roles.find((m) => keyOf(m.role) === keyOf(holderOf(g, q.data.addressedTo)?.role ?? roleDisplay(g, q.data.addressedTo)))?.group).filter((x): x is RoleGroup => !!x))];
    activities.push({ key: `cap:${c.id}`, label: `Capability ${c.data.number}: ${c.title}`, type: 'capability', refs: [c.id, ...qs.map((q) => q.id)], extraC: askGroups });
  }

  // the columns: every group with a member, plus any group a rule needs as accountable or as first responsible
  const needed = new Set<RoleGroup>();
  for (const a of activities) { needed.add(RACI_RULES[a.type].A); needed.add(RACI_RULES[a.type].R.find((x) => present.has(x)) ?? RACI_RULES[a.type].R[0]); }
  const cols = GROUP_ORDER.filter((x) => present.has(x) || needed.has(x));
  const missing = cols.filter((x) => !present.has(x));

  b.h('roles', 1, 'Roles and people');
  b.table('roles', ['Group', 'Role', 'Person', 'Where named'], [
    ...roles.map((r) => ({ cells: [GROUP_LABEL[r.group], r.role, r.people, r.where], assumption: r.people === 'To be named' && r.group !== 'external' && r.group !== 'operations' ? true : undefined })),
    ...missing.map((x) => ({ cells: [GROUP_LABEL[x], `${GROUP_LABEL[x]} (no such role is named in the source documents)`, `To be named by the sponsor`, 'Needed by the RACI rules below'], assumption: true })),
  ]);
  const withheld = roles.filter((r) => r.people.startsWith('Named in the source'));
  if (withheld.length) b.p('withheld', `The source documents name a person for ${listText(withheld.map((r) => r.role))}, but the names were replaced when the documents were read to protect personal data and could not be restored. Fill them in from the original documents.`);

  b.h('matrix', 1, 'RACI matrix');
  const rows = activities.map((a) => {
    const rule = RACI_RULES[a.type];
    const cell = new Map<RoleGroup, string[]>();
    const put = (gr: RoleGroup, l: string) => { if (!cols.includes(gr)) return; const v = cell.get(gr) ?? []; if (!v.includes(l)) v.push(l); cell.set(gr, v); };
    put(rule.A, 'A');
    const rFirst = rule.R.find((x) => present.has(x)) ?? rule.R[0];
    // every column follows the rules table, including a group still to be named (its rows are amber)
    for (const x of rule.R) if (x !== 'external') put(x, 'R');
    for (const x of [...rule.C, ...(a.extraC ?? [])]) if (!cell.has(x)) put(x, 'C');
    for (const x of rule.I) if (!cell.has(x)) put(x, 'I');
    const gap = !present.has(rule.A) || !present.has(rFirst) || rule.R.some((x) => x !== 'external' && cols.includes(x) && !present.has(x));
    return { cells: [a.label, ...cols.map((c) => (cell.get(c) ?? []).join('/'))], refs: a.refs.length ? a.refs : undefined, assumption: gap || allAssumed(g, a.refs) };
  });
  b.table('matrix', ['Activity', ...cols.map((c) => `${GROUP_SHORT[c]}${present.has(c) ? '' : ' (to be named)'}`)], rows);
  const matrix = b.blocks[b.blocks.length - 1];
  if (matrix.t === 'table') matrix.wide = true; // landscape page in Word and PDF
  if (missing.length) b.callout('to-be-named', 'assumption', `No role in the source documents covers ${listText(missing.map((x) => GROUP_LABEL[x].toLowerCase()))}. The highlighted rows need that person named before the activity starts.`);
  b.p('legend', 'R: does the work. A: owns the outcome and signs off; exactly one per activity. C: gives input before decisions. I: is told of the outcome. External parties are consulted or informed, never responsible or accountable.');

  b.h('rules', 1, 'How the assignments are made');
  b.p('rules-intro', 'The source documents do not state a RACI, so every row follows the fixed rule for its kind of activity below. Change a rule with the project manager if the project works differently.');
  b.table('rules', ['Activity', 'Accountable', 'Responsible', 'Consulted', 'Informed'], (['requirements', 'backlog', 'capability', 'design', 'security', 'build', 'sit', 'uat', 'cutover', 'go-no-go', 'hypercare'] as ActivityType[]).map((t) => {
    const r = RACI_RULES[t];
    const names = (xs: RoleGroup[]) => xs.map((x) => GROUP_LABEL[x]).join(', ');
    return { cells: [t === 'capability' ? 'Each capability' : r.label, GROUP_LABEL[r.A], names(r.R.filter((x) => x !== 'external')), names(r.C), names(r.I)] };
  }));
  if (!peopleOf(g).register.stakeholders.length) b.callout('no-register', 'info', 'No stakeholder, sign-off or attendee table was found in the source documents, so the roles come only from the questions and RAID items. Add the BRD stakeholder table to name the people.');
}
