// Security and privacy assessment: data classification, personal data and where it goes, interface security,
// access control, audit trail, retention, a short threat and control table, and the security requirements and
// open questions. Everything is derived from requirements, interfaces, data elements, mappings and questions; what
// the project data does not say is shown as an amber "to be confirmed" item.
import type { GraphNode, RequirementData, DataElementData, InterfaceData, MappingData, QuestionData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { plural, listText } from '../builder.ts';
import { externalParties } from '../facts.ts';
import { purpose, requirementsTable, label } from './common.ts';
import { unresolvedRequirements, questionState } from '../signals.ts';
import { securityRequirements, personalData, PERSONAL_KIND_TEXT, isPhi, dataFlowOf, mappingsOf, recordCarriers } from '../facts.ts';
export { mappingsOf };
import { trustBoundaryFlow } from './release-diagrams.ts';
import { NEXT_STEP, plainWords, questionCallouts, unsettledFor, unsettledQuestions, roleOrUnassigned, shown, questionStatus } from './plain.ts';

const SEC_ROLE = /secur|privacy|compliance|risk|protection|records management/i;
const CONTROL = /\b(m?tls|tls|https|sftp|ssh|oauth|certificates?|encrypt\w*|aes|pgp|keys?\b|key-based|vpn|signed|tokens?|roles?|service account|read-only|access|firewall|authenti\w*|credentials)\b/i;
const TRANSPORT = /\b(m?tls|https|sftp|ssh|vpn|pgp|in transit)\b/i;
const ACCESS = /\b(roles?|access|authori[sz]\w*|permission\w*|only users|service account|read-only|least privilege)\b/i;
const AUDIT = /\b(audit\w*|record every|manual action|logged|log of|user, date and time|who (?:made|changed))\b/i;
const RETENTION = /\b(retain\w*|retention|destroy\w*|destruction|purg\w*|archiv\w*)\b/i;
const AT_REST = /\b(at rest|aes-?\d*)\b/i;
const TEST_DATA = /\b(mask\w*|test region|non-production|anonymi[sz]\w*|synthetic)\b/i;

/** True when an interface's recorded security names a control and is not still to be confirmed. */
export function securityConfirmed(v?: string): boolean {
  const t = (v ?? '').trim();
  return !!t && CONTROL.test(t) && !/to be confirmed|\btbc\b|\btbd\b/i.test(t);
}

function securityRole(g: Graph): string {
  const asked = g.kind<QuestionData>('question').map((q) => q.data?.addressedTo ?? '').find((r) => /secur/i.test(r));
  return asked || 'the Information Security Officer';
}

export function render(b: DocBuilder, g: Graph): void {
  const des = g.kind<DataElementData>('data-element');
  const personal = personalData(g); // shared with the technical specification
  const pii = personal.map((x) => x.d);
  const kindOf = new Map(personal.map((x) => [x.d.id, x.kind]));
  const phi = isPhi(g);
  const ifs = g.kind<InterfaceData>('interface');
  const maps = g.kind<MappingData>('mapping');
  const inScope = g.kind<RequirementData>('requirement').filter((r) => r.data?.priority !== 'wont');
  const reqs = securityRequirements(g); // the same set the NFR document and the technical specification use
  const role = securityRole(g);
  purpose(b, `This assessment sets out how ${g.project.name} protects the data it handles: how the data is classified, which elements are personal data and where they go, how each interface is secured, who may access and change data, what is audited and how long data is kept. Items the source documents do not settle are marked to be confirmed, with the role that should confirm them.`);

  const unconfirmedIfs = ifs.filter((i) => !securityConfirmed(i.data?.security));
  const unresolved = unresolvedRequirements(g);
  const retention = reqs.filter((r) => RETENTION.test(r.data?.statement ?? ''));
  const retentionConflicts = new Map<string, { a: string; b: string; note?: string; question?: string }>();
  for (const r of retention) for (const c of unresolved.get(r.id)?.conflicts ?? []) {
    const [x, y] = [r.id, c.other].sort();
    retentionConflicts.set(`${x}|${y}`, { a: x, b: y, note: c.note, question: c.question });
  }

  b.h('summary', 1, 'Summary');
  b.table('summary', ['Area', 'Finding'], [
    { cells: ['Personal data', des.length ? `${plural(pii.length, 'data element')} of ${des.length} hold personal data${phi ? ', including health and coverage details: this is protected health information (PHI)' : ''}` : 'No data elements identified yet'] },
    { cells: ['Interfaces', ifs.length ? `${ifs.length - unconfirmedIfs.length} of ${ifs.length} have security controls recorded; ${unconfirmedIfs.length} to be confirmed by ${role}` : 'No interfaces identified yet'] },
    { cells: ['Security and privacy requirements', reqs.length ? `${plural(reqs.length, 'requirement')}: ${reqs.map((r) => r.id).join(', ')}` : `None stated in the source documents: to be confirmed by ${role}`] },
    { cells: ['Retention', retention.length ? `${plural(retention.length, 'requirement')}${retentionConflicts.size ? `; ${plural(retentionConflicts.size, 'conflict')} to settle` : ''}` : `No retention period stated: to be confirmed`] },
  ]);

  // ---- data classification
  b.h('classification', 1, 'Data Classification');
  if (des.length) {
    const records = [...new Set(des.map((d) => d.data?.record || 'Unassigned record'))];
    b.callout('classification-note', 'assumption', `The source documents assign no formal classification, so this assessment proposes one: ${phi ? 'records that identify a person together with health or coverage details are Restricted (protected health information), other ' : ''}elements that identify, locate or describe a person are Confidential (personal data), and all other elements are Internal. The classification is to be confirmed by ${role}.`);
    b.table('classification', ['Record', 'Elements', 'Personal data elements', 'Proposed classification'], records.map((rec) => {
      const inRec = des.filter((d) => (d.data?.record || 'Unassigned record') === rec);
      const p = inRec.filter((d) => kindOf.has(d.id));
      const health = p.some((d) => kindOf.get(d.id) === 'health');
      return { cells: [rec, inRec.length, p.length ? p.map((d) => d.data?.name ?? d.title).join(', ') : 'None', p.length ? (phi && health ? 'Restricted (protected health information)' : phi ? 'Restricted (protected health information)' : 'Confidential (personal data)') : 'Internal'], refs: inRec.map((d) => d.id) };
    }));
  } else b.missing('classification', 'No data elements have been identified yet, so the data cannot be classified.', NEXT_STEP.design);

  // ---- personal data
  b.h('personal-data', 1, 'Personal Data');
  if (pii.length) {
    b.p('pii-summary', `${plural(pii.length, 'data element')} of ${des.length} hold personal data and must be protected in transit, at rest and in logs. Elements are recognised from the design's personal-data flag and from what they hold (names, contact details, demographics, health and coverage details). The table shows the system each comes from and the system it is sent to.`, { refs: pii.map((d) => d.id), assumption: false });
    b.table('pii', ['ID', 'Element', 'Record', 'Kind', 'Comes from', 'Sent to'], pii.map((d) => {
      const f = dataFlowOf(g, d);
      const sys = (xs: GraphNode<InterfaceData>[], side: 'source' | 'target') => [...new Set(xs.map((i) => `${shown(i.data?.[side])} (${i.id})`))].join('; ');
      return {
        cells: [d.id, d.data?.name ?? d.title, d.data?.record ?? '', PERSONAL_KIND_TEXT[kindOf.get(d.id)!], sys(f.from, 'source') || `Not traced to an interface: to be confirmed by the data analyst`, sys(f.to, 'target') || 'Not traced to an interface: to be confirmed by the data analyst'],
        nodes: [d, ...f.maps], refs: [...f.from, ...f.to].map((i) => i.id),
      };
    }));
    if (phi) {
      const third = externalParties(g);
      b.callout('phi', 'question', `Member identifiers appear in the same records as health and coverage details (${listText(personal.filter((x) => x.kind === 'health').map((x) => x.d.data?.name ?? x.d.title))}), so this data is protected health information (PHI) and the HIPAA Privacy and Security Rules apply. The safeguards below are requirements to confirm with ${role} unless the source documents already state them.`, personal.filter((x) => x.kind === 'health').map((x) => x.d.id));
      const safeguard = (name: string, test: RegExp) => { const rs = reqs.filter((r) => test.test(r.data?.statement ?? '')); return { name, rs }; };
      const rows = [
        safeguard('Encryption in transit', TRANSPORT), safeguard('Encryption at rest', AT_REST), safeguard('Access limited to the roles that need it (minimum necessary)', ACCESS),
        safeguard('Audit record of who viewed or changed member data', AUDIT), safeguard('Retention and secure disposal', RETENTION), safeguard('No real member data in test environments', TEST_DATA),
        safeguard(`Business associate agreements with third parties that handle the data${third.length ? ` (${listText(third)})` : ''}`, /business associate|\bbaa\b/i),
        safeguard('Breach detection and notification', /\bbreach\w*/i),
      ];
      b.table('hipaa', ['HIPAA safeguard', 'Stated in the source', 'Status'], rows.map((x) => ({
        cells: [x.name, x.rs.length ? x.rs.map((r) => r.id).join(', ') : 'Not stated', x.rs.length ? 'Required by the source' : `Requirement to confirm with ${role}`],
        refs: x.rs.map((r) => r.id), assumption: x.rs.length ? undefined : true,
      })));
    }
    // interfaces that send person records without naming the fields: stated at interface level, fields to be confirmed
    const carriers = recordCarriers(g).filter((i) => !personal.some((x) => dataFlowOf(g, x.d).to.includes(i)));
    if (carriers.length) b.callout('pii-carriers', 'question', `${listText(carriers.map((i) => `${i.id} (${i.title}, to ${shown(i.data?.target, 'a party not named').replace(/\s*\(to be confirmed\)/i, '')})`))} ${carriers.length === 1 ? 'sends' : 'send'} person records, but the design does not say which fields. Which personal data ${carriers.length === 1 ? 'it carries' : 'they carry'} is to be confirmed by ${role}.`, carriers.map((i) => i.id));
    if (!phi) {
      // whether the personal data is about patients or members decides whether it is protected health information
      const subjects = new Set(personal.map((x) => `${x.d.data?.record ?? ''} ${x.d.data?.description ?? ''}`.toLowerCase()));
      const aboutPatients = [...subjects].some((t) => /\b(member|patient|subscriber|dependent|enrollee|beneficiar)/.test(t));
      const aboutProviders = [...subjects].every((t) => /\b(provider|location|practice|dentist|clinic|directory|license|licence|employee)/.test(t) || !t.trim());
      const health = personal.some((x) => x.kind === 'health');
      const records = [...new Set(personal.map((x) => (x.d.data?.record ?? '').replace(/\s*\([^)]*\)/, '')).filter(Boolean))];
      if (!aboutPatients && !health && aboutProviders) {
        b.p('phi-not', `This is not protected health information: the personal data describes providers and their practices (${listText(records)} records), not patients or members, and no element holds health or coverage details. It is still personal data and is protected as set out in this assessment.`, { refs: personal.map((x) => x.d.id), assumption: false });
      } else {
        b.callout('phi-not', 'question', `Whether this data is protected health information is to be confirmed by ${role}: ${aboutPatients ? 'the records describe members or patients' : 'the records do not clearly say whose data they hold'}${health ? ', and some elements hold health or coverage details' : ''}.`, personal.map((x) => x.d.id));
      }
    }
  } else if (des.length) b.p('pii-none', `None of the ${plural(des.length, 'identified data element')} is flagged as personal data. To be confirmed by ${role}.`, { refs: des.map((d) => d.id), assumption: true });
  else b.missing('pii', 'No data elements have been identified yet.', NEXT_STEP.design);

  // ---- interfaces
  b.h('interfaces', 1, 'Interface Security');
  const qs = [...new Map([...unsettledFor(g, reqs.map((r) => r.id)), ...unsettledQuestions(g).filter((q) => SEC_ROLE.test(q.data?.addressedTo ?? ''))].map((q) => [q.id, q])).values()];
  if (ifs.length) {
    // the data flow across the trust boundary, drawn from the same interfaces and the same test as the table below
    const flow = trustBoundaryFlow(g, (i) => securityConfirmed(i.data?.security));
    if (flow.codes.length) {
      const red = flow.unconfirmed;
      const marked = flow.health.length ? `${listIds(flow.personal.map((id) => ({ id })))} ${flow.personal.length === 1 ? 'carries' : 'carry'} personal data${flow.health.length ? ` (${listIds(flow.health.map((id) => ({ id })))} with health or coverage details)` : ''}` : flow.personal.length ? `${listIds(flow.personal.map((id) => ({ id })))} ${flow.personal.length === 1 ? 'carries' : 'carry'} personal data` : '';
      b.p('trust-flow-intro', `The diagram shows where data crosses the organisation's boundary. The blue frame holds the organisation's own systems and teams (${listText(flow.inside) || 'none'}); the grey dashed frame holds the external parties (${listText(flow.outside) || 'none'}). Each arrow is one interface, pointing the way the data flows, labelled with its ID, how it is sent and the security control recorded for it. A thick arrow carries personal data, and its label says so${marked ? `: ${marked}` : ''}. ${red.length ? `${plural(red.length, 'interface')} (${listIds(red.map((id) => ({ id })))}) ${red.length === 1 ? 'has' : 'have'} no confirmed security control and ${red.length === 1 ? 'is' : 'are'} drawn as red dashed ${red.length === 1 ? 'arrow' : 'arrows'} marked "control not confirmed"; ${qs.length ? 'the open questions at the end of this assessment' : `${role}`} ${qs.length ? 'list what is still to be settled' : 'is to confirm them'}.` : 'Every interface has a security control recorded.'}${flow.codes.length > 1 ? ' The diagram is in two parts: data coming in, then data going out.' : ''}`, { refs: ifs.map((i) => i.id) });
      flow.codes.forEach((code, i) => b.mermaid(flow.codes.length > 1 ? `trust-flow:${i + 1}` : 'trust-flow', code, { refs: ifs.map((x) => x.id) }));
    } else b.p('trust-flow-none', 'No interface names both its source and its target, so the data flow cannot be drawn yet.');
    b.table('interfaces', ['Interface', 'From', 'To', 'Protocol', 'Security recorded', 'Status'], ifs.map((i) => {
      const ok = securityConfirmed(i.data?.security);
      const transport = ok && (TRANSPORT.test(i.data?.security ?? '') || TRANSPORT.test(i.data?.protocol ?? ''));
      return { cells: [label(i), i.data?.source ?? '', shown(i.data?.target), shown(i.data?.protocol), shown(i.data?.security, 'None recorded'), transport ? 'Control recorded' : ok ? `Access control recorded; transport security to be confirmed by ${role}` : `To be confirmed by ${role}`], nodes: [i] };
    }));
    if (unconfirmedIfs.length) b.callout('unsecured', 'risk', `${listIds(unconfirmedIfs)} ${unconfirmedIfs.length === 1 ? 'has' : 'have'} no confirmed security control. Until ${role} confirms the transport, authentication and encryption for ${unconfirmedIfs.length === 1 ? 'it' : 'each'}, data on ${unconfirmedIfs.length === 1 ? 'this interface' : 'these interfaces'} may be exposed in transit.`, unconfirmedIfs.map((i) => i.id));
  } else b.missing('interfaces', 'No interfaces have been identified yet.', NEXT_STEP.design);

  // ---- requirements
  b.h('requirements', 1, 'Security and Privacy Requirements');
  if (reqs.length) requirementsTable(b, 'requirements', reqs);
  else b.callout('requirements-none', 'question', `The source documents state no security or privacy requirements. To be confirmed by ${role}: transport security, encryption at rest, access control, audit and retention.`);

  // ---- access control, audit, retention
  const area = (key: string, title: string, test: RegExp, what: string) => {
    b.h(key, 1, title);
    const rs = reqs.filter((r) => test.test(r.data?.statement ?? ''));
    const is = key === 'access' ? ifs.filter((i) => ACCESS.test(i.data?.security ?? '')) : [];
    if (rs.length) b.list(key, rs.map((r) => ({ text: `${r.id}: ${plainWords(r.data?.statement ?? r.title)}`, nodes: [r] })));
    if (is.length) b.list(`${key}-ifs`, is.map((i) => ({ text: `${label(i)}: ${shown(i.data?.security)}`, nodes: [i] })));
    if (!rs.length && !is.length) b.callout(`${key}-none`, 'question', `The source documents do not say ${what}. To be confirmed by ${role}.`);
  };
  area('access', 'Access Control', ACCESS, 'who may read, correct or resubmit data, or which accounts the solution uses');
  area('audit', 'Audit Trail', AUDIT, 'which actions are recorded, with which details, or how long the audit record is kept');

  b.h('retention', 1, 'Data Retention');
  if (retention.length) b.list('retention', retention.map((r) => ({ text: `${r.id}: ${plainWords(r.data?.statement ?? r.title)}`, nodes: [r] })));
  for (const c of retentionConflicts.values()) {
    const q = c.question ? g.get<QuestionData>(c.question) : undefined;
    const qs = q ? ` ${q.id} (to ${roleOrUnassigned(q.data?.addressedTo)}) is ${questionState(q) === 'assumed' ? `accepted only as a working assumption: ${questionStatus(q, g).text.replace(/^Assumed: /, '')}` : 'still open'}.` : '';
    b.callout(`retention-conflict:${c.a}:${c.b}`, 'question', `Retention conflict: ${c.a} and ${c.b} set different periods. ${plainWords(c.note ?? '')}${qs} The retention period and when data is destroyed must be agreed before build.`.replace(/\s+/g, ' '), [c.a, c.b, ...(q ? [q.id] : [])]);
  }
  if (!retention.length) {
    const asked = unsettledQuestions(g).filter((q) => RETENTION.test(`${q.data?.question ?? ''}`) || /records management/i.test(q.data?.addressedTo ?? ''));
    b.callout('retention-none', 'question', `The source documents set no retention period for the data this solution sends, stores or queues. To be confirmed by ${asked[0] ? roleOrUnassigned(asked[0].data?.addressedTo) : role}${asked.length ? ` (${asked.map((q) => q.id).join(', ')})` : ''}.`, asked.map((q) => q.id));
  }

  // ---- threats and controls
  b.h('threats', 1, 'Threats and Controls');
  const ctrl = (test: RegExp) => reqs.filter((r) => test.test(r.data?.statement ?? ''));
  const rows: { cells: string[]; refs?: string[]; nodes?: GraphNode[]; assumption?: boolean }[] = [];
  for (const i of ifs) {
    const ok = securityConfirmed(i.data?.security);
    const transport = ok && (TRANSPORT.test(i.data?.security ?? '') || TRANSPORT.test(i.data?.protocol ?? ''));
    rows.push({ cells: [`Data read or changed in transit on ${i.id} (${i.data?.source ?? ''} to ${shown(i.data?.target)})`, ok ? shown(i.data?.security) : 'None confirmed', transport ? 'In place' : ok ? `Access control only; transport security to be confirmed by ${role}` : `To be confirmed by ${role}`], nodes: [i] });
  }
  const generic: [string, RegExp, boolean][] = [
    ['Personal data read from storage by someone not entitled to it', AT_REST, pii.length > 0],
    ['Data corrected or resubmitted by someone not entitled to it', ACCESS, true],
    ['Changes made with no record of who made them', AUDIT, true],
    ['Data kept longer, or destroyed sooner, than allowed', RETENTION, true],
    ['Real personal data exposed in test environments', TEST_DATA, pii.length > 0],
  ];
  for (const [threat, test, applies] of generic) {
    if (!applies) continue;
    const rs = ctrl(test).concat(test === TEST_DATA ? inScope.filter((r) => TEST_DATA.test(r.data?.statement ?? '') && !reqs.includes(r)) : []);
    const conflict = test === RETENTION && retentionConflicts.size > 0;
    rows.push({ cells: [threat, rs.length ? rs.map((r) => r.id).join(', ') : 'None stated', rs.length && !conflict ? 'Required' : conflict ? 'Conflicting requirements: to be agreed' : `To be confirmed by ${role}`], refs: rs.map((r) => r.id) });
  }
  b.table('threats', ['Threat', 'Control', 'Status'], rows);

  if (qs.length) {
    b.h('questions', 1, 'Open Security and Privacy Questions');
    questionCallouts(b, 'questions', g, qs);
  }
}

function listIds(ns: { id: string }[]): string {
  return ns.length <= 1 ? ns.map((n) => n.id).join('') : `${ns.slice(0, -1).map((n) => n.id).join(', ')} and ${ns[ns.length - 1].id}`;
}

