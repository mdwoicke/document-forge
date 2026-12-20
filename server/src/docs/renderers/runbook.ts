// Operations runbook: what runs and when, how to check, start, stop, restart and re-run it, what to monitor and
// alert on, which queues operators work, the errors they meet, who to call, maintenance and retention.
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, ComponentData, InterfaceData, RequirementData, QuestionData } from '../../../../shared/types.ts';
import { questionState } from '../signals.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { cap, listText } from '../builder.ts';
import {
  endSentence, lowerFirst, isTbc, known, longDate, releaseDates, people, findPerson, ownerOfSystem, personText, ROLE,
  measure, requirementIssue, questionText, interfaceKind, KIND_TEXT, partnerOf, hubSystem, sourceSentences, schedulePhrase,
  jobSchedule, roleText, flowsOf, type InterfaceKind, type Person,
} from './release-common.ts';

type Row = { cells: string[]; nodes?: GraphNode[]; refs?: string[]; assumption?: boolean };

// ---------- derivations (exported for the tests and the other release documents) ----------

/** Service hours from an availability requirement ("between 05:00 and 22:00 Eastern Time on business days"). */
export function serviceHours(g: Graph): { text: string; req?: GraphNode<RequirementData> } | undefined {
  for (const r of g.kind<RequirementData>('requirement')) {
    const s = r.data?.statement ?? '';
    if (!/availab/i.test(s)) continue;
    const m = /between\s+\d{1,2}:\d{2}\s+and\s+\d{1,2}:\d{2}[^,.;]*/i.exec(s);
    if (m) return { text: m[0].replace(/,?\s*measured.*$/i, '').trim(), req: r };
  }
  return undefined;
}

export interface Queue { name: string; lands: GraphNode<RequirementData>[]; workedBy?: string; workedByRef?: string; ownerQuestions?: string[]; refs: string[] }

/** Queues and work lists operators work: process lanes and components named as a queue, with what lands there and who works it. */
function workedByText(q: Queue): string {
  const who = q.workedBy ? `${cap(q.workedBy)}${q.workedByRef ? ` (${q.workedByRef})` : ''}` : '';
  if (q.ownerQuestions?.length) return `${who ? `Proposed: ${who}; ` : ''}to be confirmed (${q.ownerQuestions.join(', ')})`;
  return who || 'To be confirmed';
}

export function workQueues(g: Graph): Queue[] {
  const out = new Map<string, Queue>();
  const key = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  const add = (name: string, ref: string) => {
    const k = key(name);
    const q = out.get(k) ?? out.set(k, { name, lands: [], refs: [] }).get(k)!;
    if (!q.refs.includes(ref)) q.refs.push(ref);
    return q;
  };
  for (const f of flowsOf(g)) {
    const steps = f.data?.steps ?? [];
    for (const s of steps) {
      if (!/queue/i.test(s.lane) || s.laneType === 'system') continue;
      const q = add(s.lane, f.id);
      for (const n of s.next ?? []) {
        const to = steps.find((x) => x.id === n.to);
        if (to?.laneType === 'people' && !q.workedBy) q.workedBy = to.lane;
      }
      if (!q.workedBy) {
        const prev = steps.find((x) => x.laneType === 'people' && (x.next ?? []).some((n) => n.to === s.id));
        if (prev) q.workedBy = prev.lane;
      }
    }
  }
  for (const c of g.kind<ComponentData>('component')) if (/\bqueue\b/i.test(c.title) && !/procedure|training/i.test(c.title)) add(c.title.replace(/\s+and\s+.*$/i, ''), c.id);
  // what lands in each queue: requirements naming its last two words ("data queue", "suspense queue", "work queue")
  const reqs = g.kind<RequirementData>('requirement');
  for (const q of out.values()) {
    const words = key(q.name).split(' ');
    const tail = words.slice(-2).join(' ');
    const alt = /work queue/.test(tail) ? /work (?:queue|item)/i : new RegExp(tail.replace(/\s+/g, '\\s+'), 'i');
    q.lands = reqs.filter((r) => alt.test(r.data?.statement ?? ''));
    if (!q.workedBy) {
      const actor = q.lands.map((r) => /(?:for|to|by)\s+(?:the\s+)?([A-Z][A-Za-z ]+?)(?:\s+(?:for|to|that|which|review)|[.,]|$)/.exec(r.data.statement)?.[1]).find((x) => x && !/system|queue/i.test(x));
      if (actor) q.workedBy = actor;
    }
  }
  // who works it: a requirement whose actor is a team and that works the queue's items ("Enrollment Operations
  // analysts shall be able to correct a record held in suspense") wins over the flows
  const GENERIC = new Set(['data', 'work', 'error', 'event', 'failed', 'the']);
  const qs = g.kind<QuestionData>('question').filter((x) => questionState(x) !== 'answered');
  for (const q of out.values()) {
    const words = key(q.name).replace(/\s*queue$/, '').split(' ');
    const last = words.slice(-1)[0];
    const kw = last && !GENERIC.has(last) ? last : undefined;
    const re = kw ? new RegExp(`\\b${kw}`, 'i') : new RegExp(key(q.name).replace(/\s+/g, '\\s+'), 'i');
    const byReq = kw && reqs.find((r) => re.test(r.data?.statement ?? '') && r.data?.actor && !/system|^[A-Z]{3,}$/.test(r.data.actor.replace(/^the\s+/i, '')) && /analyst|team|operations|staff|support|management|desk/i.test(r.data.actor));
    if (byReq) { q.workedBy = (byReq.data?.actor ?? '').replace(/^the\s+/i, ''); q.workedByRef = byReq.id; if (!q.refs.includes(byReq.id)) q.refs.push(byReq.id); }
    const nameRe = new RegExp(key(q.name).replace(/\s+/g, '\\s+'), 'i');
    q.ownerQuestions = qs.filter((x) => /\bwho (?:owns|works|monitors|handles|clears|is responsible)|\bowner\b/i.test(x.data?.question ?? '') && (nameRe.test(x.data?.question ?? '') || (kw && re.test(x.data?.question ?? '')))).map((x) => x.id);
  }
  // drop a component-named queue that duplicates a lane-named one ("Failed event queue and support alerting")
  const list = [...out.values()];
  return list.filter((q) => !list.some((o) => o !== q && key(o.name).includes(key(q.name)) && o.refs.length > q.refs.length));
}

/** Condition and response of an error rule: "When PDS returns error E409, DPUB shall resend ..." */
export function errorRule(statement: string): { situation: string; response: string; code?: string } {
  // commas inside brackets do not end the condition: "(business rule failure, for example ...)"
  const s = statement.trim().replace(/\.$/, '').replace(/\([^)]*\)/g, (m) => m.replace(/,/g, '\u0001'));
  const back = (x: string) => x.replace(/\u0001/g, ',').trim();
  const code = /\b(E\d{3}|HTTP\s*\d(?:xx|\d\d)|\dxx)\b/i.exec(s)?.[1];
  const respond = (x: string) => cap(back(x).replace(/^not\s+/i, 'do not '));
  const cond = /^(?:when|if|where|after|once|on)\s+(.+?),\s+(?:.+?)\s+(?:shall|should|must|will|could|may)\s+(.+)$/i.exec(s);
  if (cond) return { situation: cap(back(cond[1])), response: respond(cond[2]), code };
  const plain = /^(?:.+?)\s+(?:shall|should|must|will|could|may)\s+(.+)$/i.exec(s);
  const action = plain ? plain[1].trim() : s;
  const late = /^(.+?)\s+(?:when|if|once)\s+(.+)$/i.exec(action);
  if (late) return { situation: cap(back(late[2])), response: respond(late[1]), code };
  const obj = /\b(?:any|each|every|a|an)\s+((?:[a-z-]+\s+){0,2}?(?:records?|files?|events?|items?|locations?|entries|members?)\b.+?)(?=\s+(?:to|into|without|on|from)\s|$)/i.exec(action)
    ?? /\b((?:records?|files?|events?|items?|locations?|entries)\s+(?:that|which|whose|held|older|not|failing|closed|in)\b.+?)(?=\s+(?:to|into|without|from|on)\s|$)/i.exec(action);
  return { situation: obj ? cap(back(obj[1])) : 'Every run', response: respond(action), code };
}

/** The queue an error goes to, if any. */
function queueFor(text: string, queues: Queue[]): Queue | undefined {
  return queues.find((x) => new RegExp(x.name.toLowerCase().split(' ').slice(-2).join('\\s+'), 'i').test(text) || (/work (?:queue|item)/i.test(text) && /work queue/i.test(x.name)))
    ?? (/\broute|for review|approval\b/i.test(text) ? queues.find((x) => /work queue/i.test(x.name)) : undefined);
}

function operatorAction(text: string, queues: Queue[]): string {
  const q = queues.find((x) => new RegExp(x.name.toLowerCase().split(' ').slice(-2).join('\\s+'), 'i').test(text) || (/work (?:queue|item)/i.test(text) && /work queue/i.test(x.name)))
    ?? (/\broute|for review|approval\b/i.test(text) ? queues.find((x) => /work queue/i.test(x.name)) : undefined);
  // same owner wording as the queue table: proposed and to be confirmed while the owner question is open
  if (q) return `Work the item in the ${q.name}. Worked by: ${workedByText(q)}.`;
  if (/\balert/i.test(text)) return 'Investigate the alert and record the cause.';
  if (/retry|resend|restart|re-?try/i.test(text)) return 'None while the system retries or resends; act only if an alert follows.';
  if (/notif|acknowledg/i.test(text)) return 'Check that the other party received the notice; resend if not.';
  if (/quarantin|unrecognised|\bhold/i.test(text)) return 'Review the held item with the sender before releasing or deleting it.';
  if (/\breject/i.test(text)) return 'Tell the sender why it was rejected if they have not been told automatically.';
  if (/\bclose|report/i.test(text)) return 'Check the closures in the daily run record.';
  return 'None for a single case; investigate if it repeats.';
}

const START: Record<InterfaceKind, (i: GraphNode<InterfaceData>) => [string, string, string]> = {
  file: (i) => i.data.direction === 'inbound'
    ? [`Enable the pickup for ${i.title}.`, 'Disable the pickup after the file in progress finishes; files that arrive meanwhile wait in the pickup folder.', `Re-run from the original file: put the same file back in the pickup folder under its original name, or ask ${partnerOf(i)} to resend it. Check first that the earlier attempt did not load it.`]
    : [`Enable the send step for ${i.title}.`, 'Disable the send step; files are held until it is enabled again.', `Regenerate the file for the same run and send it again to ${partnerOf(i)}. Tell ${partnerOf(i)} it is a replacement so it is not processed twice.`],
  event: (i) => [`Enable the event sender for ${i.title}.`, 'Pause the sender; new events queue in order and are sent when it resumes.', `Do not send single events by hand. Release the failed events from the failed event queue in their original order once ${partnerOf(i)} is available.`],
  poll: (i) => [`Enable the scheduled read for ${i.title}.`, 'Disable the schedule after the read in progress completes.', 'Start the read again; it continues from the last saved position, so missed changes are picked up and nothing is read twice.'],
  service: (i) => [`Confirm ${partnerOf(i)} is reachable before the first run.`, `Not stopped on its own; it stops with the jobs that call ${partnerOf(i)}.`, `Re-process the records that were held while ${partnerOf(i)} was unavailable.`],
  load: (i) => [`Enable the load to ${partnerOf(i)}.`, 'Hold new loads; let a load in progress finish or stop it at a checkpoint.', 'Restart the load; it resumes from the last checkpoint and does not create duplicates.'],
  report: (i) => [`Enable the schedule for ${i.title}.`, 'Disable the schedule.', `Run the report again for the missed date and republish it to ${partnerOf(i)}.`],
  alert: () => ['Enabled with monitoring.', 'Do not stop alerts in production; silence a single alert only with the on-call analyst agreeing.', 'Send a test alert to confirm the channel works.'],
  'work-item': (i) => [`Enabled with the jobs that raise ${i.title.toLowerCase()}s.`, 'Not stopped on its own.', 'Raise the missing work items again from the run record of the failed run.'],
  notice: (i) => [`Enabled with the job that sends ${i.title}.`, 'Disable the job that sends it.', `Send the notice again to ${partnerOf(i)} once the cause is fixed.`],
  other: (i) => [`Enable ${i.title}.`, `Disable ${i.title}.`, 'Re-run procedure to be confirmed.'],
};

// ---------- the document ----------

export function render(b: DocBuilder, g: Graph): void {
  const comps = g.kind<ComponentData>('component');
  const ifs = g.kind<InterfaceData>('interface');
  const reqs = g.kind<RequirementData>('requirement');
  const ps = people(g);
  const tech: Person | undefined = findPerson(ps, ...ROLE.technical);
  const techRole = tech ? personText(tech) : 'the technical lead';
  const hub = hubSystem(g);
  const dates = releaseDates(g);
  const hours = serviceHours(g);
  purpose(b, `This runbook tells the operations team how to run ${g.project.name} day to day: what runs and when, what a normal run looks like, how to start, stop, restart and re-run each job, what to monitor, which queues to work, who to call and the routine maintenance.`);

  // ----- service summary
  b.h('summary', 1, 'Service summary');
  if (!ifs.length && !comps.length) {
    b.missing('summary', 'No interfaces or components have been identified yet, so there is nothing to operate.', PRODUCED_BY.interface);
    return;
  }
  const inb = ifs.filter((i) => i.data?.direction === 'inbound');
  const outb = ifs.filter((i) => i.data?.direction === 'outbound');
  b.p('summary', `${hub ? `The service runs on ${hub}. ` : ''}It receives ${inb.length} ${inb.length === 1 ? 'input' : 'inputs'}${inb.length ? ` (${listText(inb.map((i) => i.title))})` : ''} and produces ${outb.length} ${outb.length === 1 ? 'output' : 'outputs'}.${dates.goLive ? ` Go-live is planned for ${longDate(dates.goLive)} (release plan).` : ''}`, { nodes: ifs as GraphNode[] });
  if (hours) b.p('hours', `Supported hours: ${hours.text} (${hours.req!.id}).`, { nodes: [hours.req as GraphNode] });
  else b.callout('hours', 'question', `Supported hours are not stated in the source documents. To be confirmed by ${personText(findPerson(ps, ...ROLE.business)) || 'the business owner'}.`);

  // ----- what runs and when
  b.h('runs', 1, 'What runs and when');
  if (ifs.length) {
    b.h('interfaces', 2, 'Interfaces and services');
    b.table('interfaces', ['Job or service', 'Kind', 'When it runs', 'Takes in', 'Produces', 'Volume'], ifs.map((i) => {
      const d = i.data;
      const kind = interfaceKind(i);
      const input = d.direction === 'inbound' ? `${known(d.format, 'Format not stated')} from ${d.source}` : `Processed data from ${d.source}`;
      const output = d.direction === 'outbound' ? `${known(d.format, 'Format not stated')} to ${d.target}` : `Data passed into ${d.target}`;
      return { cells: [`${i.id} ${i.title}`, KIND_TEXT[kind], known(d.frequency), input, output, known(d.volume, 'Not stated')], nodes: [i as GraphNode], assumption: !!i.assumption || isTbc(d.format) || isTbc(d.protocol) || isTbc(d.frequency) } as Row;
    }));
    if (ifs.some((i) => isTbc(i.data.format) || isTbc(i.data.protocol))) b.callout('interfaces-tbc', 'question', `Highlighted rows have a protocol or format still to be confirmed. To be confirmed by ${techRole}.`);
  }
  // a screen is not a job; when a screen component also carries a timed job ("A daily job closes records ..."), that job is listed
  const isScreen = (c: GraphNode<ComponentData>) => /\bscreen\b|^an?\s+(?:page|form|user interface)\b/i.test(`${c.title} ${(c.data?.description ?? '').split(/(?<=\.)\s/)[0]}`);
  const jobRows: Row[] = [];
  for (const c of comps.filter((x) => x.data?.changeType !== 'retired' && !['training', 'business-process', 'access', 'infrastructure'].includes(x.data?.type))) {
    const d = c.data.description ?? '';
    if (isScreen(c)) {
      const sent = d.split(/(?<=\.)\s/).find((x) => /\b(?:daily|nightly|weekly|monthly|scheduled)\s+(?:job|run|task)\b/i.test(x));
      if (sent) jobRows.push({ cells: [`${c.id} ${c.title}: the ${(/\b(daily|nightly|weekly|monthly|scheduled)\s+(job|run|task)\b/i.exec(sent)?.[0] ?? 'job').toLowerCase()} only`, cap(jobSchedule(sent, sent) ?? 'Schedule not stated'), endSentence(sent)], nodes: [c as GraphNode] });
      continue;
    }
    if (!(jobSchedule(c.title, d) || /\bjob\b|scheduler/i.test(c.title))) continue;
    jobRows.push({ cells: [`${c.id} ${c.title}`, cap(jobSchedule(c.title, d) ?? 'Schedule not stated'), endSentence(d.split(/(?<=\.)\s/)[0])], nodes: [c as GraphNode] });
  }
  if (jobRows.length) {
    b.h('jobs', 2, 'Scheduled jobs');
    b.table('jobs', ['Job', 'When it runs', 'What it does'], jobRows);
  }
  const blackouts = reqs.filter((r) => /\b(?:never|not|outside|no)\b[^.]*\bbetween\s+\d{1,2}:\d{2}\s+and\s+\d{1,2}:\d{2}/i.test(r.data?.statement ?? '') || /\boutside\b[^.]*\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2}/i.test(r.data?.statement ?? ''));
  if (blackouts.length) {
    b.h('blackouts', 2, 'When jobs must not run');
    b.table('blackouts', ['Rule', 'Status'], blackouts.map((r) => {
      const issue = requirementIssue(g, r);
      return { cells: [endSentence(r.data.statement), issue ? `To be confirmed by ${issue.askRole ?? 'the business owner'} (${questionText(issue.questions)})` : 'Confirmed'], nodes: [r as GraphNode], assumption: !!issue };
    }));
  }

  // ----- normal run checks
  b.h('checks', 1, 'Normal run checks');
  const where = comps.filter((c) => /register|dashboard|monitor/i.test(c.title)).map((c) => `${c.title} (${c.id})`);
  const lookIn = where.length ? listText(where) : `the run log (location to be confirmed by ${techRole})`;
  const checkFor = (i: GraphNode<InterfaceData>): string => {
    const k = interfaceKind(i);
    const p = partnerOf(i);
    switch (k) {
      case 'file': return i.data.direction === 'inbound' ? `Each expected file was picked up and is no longer waiting; the received, accepted and rejected counts add up to the records in the file.` : `The file was delivered to ${p} with the expected name and its record count matches the run.`;
      case 'event': return `No events are waiting longer than the target (${known(i.data.frequency)}); the failed event queue holds no new items.`;
      case 'poll': return `The last read ran on schedule (${lowerFirst(known(i.data.frequency))}) and its saved position moved forward.`;
      case 'service': return `Calls to ${p} succeed; no records are held waiting for it.`;
      case 'load': return `Every accepted input was loaded into ${p}; loaded counts match accepted counts.`;
      case 'report': return `The report was published to ${p} ${lowerFirst(known(i.data.frequency, 'on schedule'))}.`;
      case 'alert': return 'No alert is open without an owner.';
      case 'work-item': return 'Every rejection, hold or review case raised a work item.';
      case 'notice': return `Notices due were sent to ${p}.`;
      default: return 'Check to be confirmed.';
    }
  };
  if (ifs.length) b.table('checks', ['Job or service', 'Check after each run', 'Where to look'], ifs.map((i) => ({ cells: [`${i.id} ${i.title}`, checkFor(i), lookIn], nodes: [i as GraphNode] })));
  else b.missing('checks', 'No interfaces have been identified yet.', PRODUCED_BY.interface);

  // ----- start, stop, restart and re-run
  b.h('procedures', 1, 'Start, stop, restart and re-run');
  const guards = reqs.filter((r) => /duplicate|restart|resend|re-?run|checkpoint|high-water|last acknowledged sequence/i.test(r.data?.statement ?? ''));
  if (guards.length) b.p('guards', `These requirements protect a re-run from loading data twice: ${guards.map((r) => r.id).join(', ')}.`, { nodes: guards as GraphNode[] });
  if (ifs.length) b.table('procedures', ['Job or service', 'Kind', 'Start', 'Stop', 'Restart or re-run'], ifs.map((i) => {
    const k = interfaceKind(i);
    const [start, stop, rerun] = START[k](i as GraphNode<InterfaceData>);
    return { cells: [`${i.id} ${i.title}`, KIND_TEXT[k], start, stop, rerun], nodes: [i as GraphNode], assumption: !!i.assumption || k === 'other' };
  }));
  b.callout('commands', 'question', `Server names, job names and the exact commands are not in the source documents. To be confirmed by ${techRole} and added here before go-live.`);

  // ----- monitoring and alerts
  b.h('monitoring', 1, 'Monitoring and alerts');
  // business benefit targets ("reduce analyst hours by 50%") are measured by the business, not watched by operations
  const candidates = reqs.filter((r) => ['non-functional', 'error-handling', 'interface', 'constraint'].includes(r.data?.type) && !/retain|retention|destroy|encrypt|\brole\b|access|authori|\breduce\b|\bincrease\b|\bimprove\b|annual .*review/i.test(r.data.statement));
  const watch: Row[] = [];
  const tbc: Row[] = [];
  for (const r of candidates) {
    const issue = requirementIssue(g, r);
    const m = measure(r.data.statement);
    if (issue && (m || r.data.type === 'non-functional')) {
      tbc.push({ cells: [r.id, r.data.statement, issue.why.charAt(0).toUpperCase() + issue.why.slice(1), questionText(issue.questions), issue.askRole ?? 'Business owner'], nodes: [r as GraphNode], assumption: true });
      continue;
    }
    if (m && r.data.type !== 'error-handling') watch.push({ cells: [endSentence(r.data.statement), m, r.id], nodes: [r as GraphNode] });
    else if (!m && r.data.type === 'non-functional' && r.data.quality && r.data.quality.overall < 50) {
      tbc.push({ cells: [r.id, r.data.statement, 'has no measurable target as written', 'No question raised yet', personText(findPerson(ps, ...ROLE.business)) || 'the business owner'], nodes: [r as GraphNode], assumption: true });
    }
  }
  b.h('thresholds', 2, 'Thresholds to watch');
  if (watch.length) b.table('thresholds', ['What to watch', 'Threshold', 'Requirement'], watch);
  else b.p('thresholds-none', 'No requirement sets a measurable threshold that is confirmed. See the thresholds to be confirmed below.');
  const alertReqs = reqs.filter((r) => /\balert|\bpages?\b/i.test(r.data?.statement ?? '') && !requirementIssue(g, r)?.why.startsWith('has no'));
  const alertTo = (s: string) => /\b(?:alert|page)s?\s+(?:the\s+)?(.+?)(?:\s+(?:when|if|after|of|that|within)\b|[.,]|$)/i.exec(s)?.[1];
  const alertIfs = ifs.filter((i) => interfaceKind(i) === 'alert' && !alertReqs.some((r) => (alertTo(r.data.statement) ?? '').toLowerCase() === (i.data?.target ?? '').toLowerCase()));
  b.h('alerts', 2, 'Alerts');
  const alertRows: Row[] = [
    ...alertReqs.map((r) => ({ cells: [endSentence(r.data.statement), cap(alertTo(r.data.statement) ?? 'Not stated'), r.id], nodes: [r as GraphNode] })),
    ...alertIfs.map((i) => ({ cells: [`${i.title}: ${lowerFirst(known(i.data.frequency, 'trigger not stated'))}`, i.data.target, i.id], nodes: [i as GraphNode] })),
  ];
  if (alertRows.length) b.table('alerts', ['Alert raised when', 'Sent to', 'Source'], alertRows);
  else b.callout('alerts-none', 'question', `No alerts are stated in the source documents. To be confirmed by ${techRole}.`);
  if (tbc.length) {
    b.h('thresholds-tbc', 2, 'Thresholds to be confirmed');
    b.callout('thresholds-tbc', 'question', 'These targets are not monitored yet because they conflict with another requirement, rest on an unconfirmed answer or cannot be measured as written. Each needs an answer from the role shown before an alert can be set.', tbc.flatMap((r) => r.nodes!.map((n) => n.id)));
    b.table('thresholds-tbc', ['Requirement', 'As written', 'Why it is not monitored yet', 'Question', 'To be confirmed by'], tbc);
  }

  // ----- error handling and queues
  b.h('errors', 1, 'Error handling and work queues');
  const queues = workQueues(g);
  b.h('queues', 2, 'Queues and reports operators work');
  const reports = comps.filter((c) => c.data?.type === 'report' && c.data.changeType !== 'retired');
  const qRows: Row[] = [
    ...queues.map((q) => ({ cells: [q.name, q.lands.length ? q.lands.map((r) => `${r.id}: ${endSentence(r.data.statement)}`).join(' ') : 'Not stated in the requirements', workedByText(q)], refs: [...q.refs, ...q.lands.map((r) => r.id)], assumption: !q.workedBy || !!q.ownerQuestions?.length })),
    ...reports.flatMap((c) => {
      const words = new Set(c.title.toLowerCase().split(/\W+/).filter((w) => w.length > 2));
      const match = ifs.find((i) => i.title.toLowerCase().split(/\W+/).filter((w) => words.has(w)).length >= Math.min(3, words.size));
      if (match && !['report', 'notice'].includes(interfaceKind(match))) return [];
      const to = match ? match.data.target.replace(/\s+reporting area$/i, '') : undefined;
      return [{ cells: [c.title, endSentence((c.data.description ?? '').split(/(?<=\.)\s+/)[0]), to ?? roleText(ownerOfSystem(ps, c.data.system)) ?? 'To be confirmed'], nodes: [c as GraphNode, ...(match ? [match as GraphNode] : [])] }];
    }),
  ];
  if (qRows.length) b.table('queues', ['Queue or report', 'What lands there', 'Worked by'], qRows);
  else b.callout('queues-none', 'question', `No work queue or operational report is named in the design. To be confirmed by ${techRole}.`);

  b.h('codes', 2, 'Known errors and what to do');
  const errReqs = reqs.filter((r) => r.data?.type === 'error-handling' && !requirementIssue(g, r)?.why.startsWith('has no'));
  const errRows: Row[] = errReqs.map((r) => {
    const e = errorRule(r.data.statement);
    return { cells: [e.code ? `${e.code}: ${e.situation}` : e.situation, endSentence(e.response), operatorAction(r.data.statement, queues), r.id], nodes: [r as GraphNode], assumption: !!requirementIssue(g, r) || !!queueFor(r.data.statement, queues)?.ownerQuestions?.length };
  }).sort((a, c) => (/^E\d|^HTTP|^\dxx/i.test(c.cells[0]) ? 1 : 0) - (/^E\d|^HTTP|^\dxx/i.test(a.cells[0]) ? 1 : 0));
  for (const i of ifs) if (i.data?.errorHandling && !isTbc(i.data.errorHandling) && !/^not applicable/i.test(i.data.errorHandling)) {
    errRows.push({ cells: [`${i.title} fails`, endSentence(i.data.errorHandling), operatorAction(i.data.errorHandling, queues), i.id], nodes: [i as GraphNode], assumption: !!queueFor(i.data.errorHandling, queues)?.ownerQuestions?.length || undefined });
  }
  if (errRows.length) {
    b.table('codes', ['Error or situation', 'What the system does', 'What the operator does', 'Source'], errRows);
    if (errRows.some((r) => r.assumption)) b.p('codes-note', 'Highlighted rows rest on an unconfirmed answer; see the open questions named in the requirement.');
  } else b.missing('codes', 'No error handling has been designed yet.', PRODUCED_BY.requirement);

  // ----- contacts
  b.h('contacts', 1, 'Contacts and escalation');
  const contactRows: Row[] = [];
  const hoursText = hours?.text ? cap(hours.text) : 'Not stated';
  const lanePeople = [...new Set(queues.map((q) => q.workedBy).filter((x): x is string => !!x))];
  const alertTargets = [...new Set(alertReqs.map((r) => alertTo(r.data.statement)).filter((x): x is string => !!x))];
  const first = [...new Map([...alertTargets, ...lanePeople].map((x) => [x.toLowerCase(), x] as const)).values()];
  // name someone only in the role they hold: an on-call analyst or support desk, never the team's manager
  const firstPerson = ps.find((p) => /on-?call|analyst|first[- ]line|support desk|service desk|operations desk/i.test(p.role) && !/manager|lead\b|\bdirector\b|business analyst/i.test(p.role) && first.some((f) => new RegExp(f.split(/\s+/)[0], 'i').test(`${p.role} ${p.organisation ?? ''}`)));
  if (first.length) contactRows.push({ cells: ['1. First line', listText(first.map(cap)), firstPerson?.name ?? 'Not named in the source documents', 'Alerts, failed runs and items in the work queues', hoursText] });
  else contactRows.push({ cells: ['1. First line', 'To be confirmed', '', 'Alerts and failed runs', hoursText], assumption: true });
  if (tech) contactRows.push({ cells: ['2. Technical support', roleText(tech), tech.name ?? 'Not named in the source documents', 'A job fails again after a restart, or data looks wrong', hoursText] });
  else contactRows.push({ cells: ['2. Technical support', 'To be confirmed by the project manager', '', 'A job fails again after a restart', hoursText], assumption: true });
  const opsOwner = lanePeople.map((l) => ownerOfSystem(ps, l)).find((p) => p && /manager|lead\b|\bdirector\b|owner/i.test(p.role)) ?? findPerson(ps, /operations manager|network management lead/i);
  const biz = findPerson(ps, ...ROLE.business);
  for (const [lvl, p, why] of [['3. Business escalation', opsOwner, 'Work cannot be cleared the same day, or members, customers or partners are affected'], ['4. Sponsor', biz, 'A service failure lasts beyond the agreed recovery time or needs a business decision']] as const) {
    if (p) contactRows.push({ cells: [lvl, roleText(p), p.name ?? 'Not named in the source documents', why, 'Business hours'] });
  }
  const sec = findPerson(ps, ...ROLE.security);
  if (sec) contactRows.push({ cells: ['Security incidents', sec.role, sec.name ?? 'Not named in the source documents', 'Suspected data exposure, a key or certificate problem', 'At once'] });
  const firstKeys = new Set(first.map((f) => f.toLowerCase()));
  const partners = [...new Set(ifs.filter((i) => !['alert', 'work-item'].includes(interfaceKind(i))).map(partnerOf).filter((p) => p && p !== hub && !firstKeys.has(p.toLowerCase())))];
  for (const p of partners) {
    const who = ownerOfSystem(ps, p);
    if (who && who !== opsOwner) contactRows.push({ cells: [`Other party: ${p}`, roleText(who), who.name ?? 'Not named in the source documents', `Problems sending to or receiving from ${p}`, 'Their support hours'] });
  }
  b.table('contacts', ['Level', 'Role', 'Name', 'Call when', 'Hours'], contactRows);
  if (contactRows.some((r) => r.cells[2] === 'Not named in the source documents')) b.callout('contacts-names', 'question', `Names and phone numbers for the roles above are not in the uploaded documents. To be added by ${personText(findPerson(ps, ...ROLE.delivery)) || 'the project manager'} before go-live.`);
  const support = sourceSentences(g, /operations desk|service desk|help ?desk|production support|on-call|on call|pages? the|escalat/i, 12).filter((x) => !/req(?:uirement)? id:|fr id:|requirement:/i.test(x.text)).slice(0, 5);
  if (support.length) {
    b.h('contacts-source', 2, 'Support arrangements stated in the source documents');
    b.list('contacts-source', support.map((s) => ({ text: `${endSentence(s.text)} (${s.where})` })));
  }

  // ----- maintenance
  b.h('maintenance', 1, 'Maintenance tasks');
  const maint: Row[] = [];
  for (const c of comps.filter((x) => x.data?.changeType !== 'retired')) {
    const d = c.data;
    const maintainer = /(?:that|which)\s+([A-Z][A-Za-z0-9 ]+?)\s+(?:can\s+)?maintains?/.exec(d.description ?? '')?.[1];
    if (d.type === 'configuration' && !/encrypt|residency|scheduler/i.test(c.title)) maint.push({ cells: [`Keep up to date: ${c.title}`, 'When values change', maintainer ?? (roleText(ownerOfSystem(ps, d.system)) || 'To be confirmed'), c.id], nodes: [c as GraphNode], assumption: !maintainer && !ownerOfSystem(ps, d.system) });
    else if (d.type === 'access' && /key|certificate|credential|password|secret/i.test(`${c.title} ${d.description}`)) maint.push({ cells: [`Renew before expiry: ${c.title}`, 'Before expiry (dates to be confirmed)', roleText(sec) || 'To be confirmed', c.id], nodes: [c as GraphNode] });
    else if (d.type === 'access') maint.push({ cells: [`Review who has access: ${c.title}`, 'Quarterly (proposed)', roleText(sec ?? opsOwner) || 'To be confirmed', c.id], nodes: [c as GraphNode] });
    else if (/retention|destruction|purge|archive/i.test(c.title)) maint.push({ cells: [`Check the run and what it removed: ${c.title}`, cap(jobSchedule(c.title, d.description ?? '') ?? 'Monthly (proposed)'), roleText(opsOwner) || 'To be confirmed', c.id], nodes: [c as GraphNode] });
    else if (d.type === 'code' && /set-?up screen|configuration table/i.test(c.title)) maint.push({ cells: [`Keep up to date as parties join, change or leave: ${c.title}`, 'When a party changes', roleText(opsOwner) || 'To be confirmed', c.id], nodes: [c as GraphNode] });
  }
  if (maint.length) b.table('maintenance', ['Task', 'How often', 'Done by', 'Source'], maint);
  else b.callout('maintenance-none', 'question', `No routine maintenance is named in the design. To be confirmed by ${techRole}.`);

  // ----- retention
  b.h('retention', 1, 'Retention');
  const ret = reqs.filter((r) => /retain|retention|destroy|purge|archiv|kept for|keep .* for \d/i.test(r.data?.statement ?? ''));
  if (ret.length) {
    b.table('retention', ['Requirement', 'Rule', 'Status'], ret.map((r) => {
      const issue = requirementIssue(g, r);
      return { cells: [r.id, endSentence(r.data.statement), issue ? `To be confirmed by ${issue.askRole ?? 'the business owner'}: ${issue.why} (${questionText(issue.questions)})` : 'Confirmed'], nodes: [r as GraphNode], assumption: !!issue };
    }));
  } else b.callout('retention-none', 'question', `No retention period is stated in the source documents. To be confirmed by ${personText(findPerson(ps, /compliance|records management/i, ...ROLE.business)) || 'the business owner'}.`);
}

