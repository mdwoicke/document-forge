import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, RiskData, RequirementData, QuestionData } from '../../../../shared/types.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { cap, plural } from '../builder.ts';
import { questionState, assumedValue } from '../signals.ts';
import { peopleOf, longDate, type SourceAction } from '../people.ts';
import { raidId, raidTitle, withoutPlaceholder, neededBy, raisedBy, dueFromText, ownerText, roleDisplay, todayIso, allAssumed, isExternal, actionFor, raidOwner, decisionFor, type NeededBy } from './delivery.ts';
import { readerText } from './plan-facts.ts';

type Row = { cells: string[]; refs?: string[]; assumption?: boolean; tag?: string };

/** Due cell, status cell and whether the row needs a person (amber): from the plan or a dated source sentence, never invented. */
function dueAndStatus(due: NeededBy | undefined, owner: string, open: string, today: string): { due: string; status: string; amber: boolean } {
  if (!due) return { due: `To be confirmed by ${owner || 'the project manager'}`, status: open, amber: true };
  const late = due.date < today;
  return { due: `${longDate(due.date, true)}${due.sprint ? ` (sprint ${due.sprint} starts)` : ''}`, status: late ? `${open}: past due` : open, amber: late };
}

const AGREED = /\b(?:agreed|decided|confirmed|approved|accepted|signed off|chose)\b/i;

/**
 * Who decided a recorded decision: the first register person or role named in a sentence that says it was agreed,
 * confirmed or decided ("The Business Sponsor agreed to this"), else the first one named at all. An outside party
 * can state what it wants but does not decide for the project, so it is only used when no one else is named.
 */
export function decidedBy(g: Graph, text: string): string {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const ordered = [...sentences.filter((x) => AGREED.test(x)), text];
  const reg = peopleOf(g).register.stakeholders;
  for (const pass of [false, true]) {
    for (const chunk of ordered) {
      const t = chunk.toLowerCase();
      let best: { at: number; who: string } | undefined;
      for (const s of reg) {
        if (!pass && isExternal(g, s.role ?? '', s.organisation)) continue;
        for (const cand of [s.name, s.role].filter((x): x is string => !!x && x.length > 3)) {
          const at = t.indexOf(cand.toLowerCase());
          if (at >= 0 && (!best || at < best.at)) best = { at, who: s.role ? ownerText(g, s.role) : cand };
        }
      }
      if (best) return best.who;
    }
  }
  return 'The meeting (no single owner named)';
}

/** Names the Excel sheet of the table just added, so two tables under one heading do not become "Issues (2)". */
function sheetName(b: DocBuilder, name: string): void {
  const t = b.blocks[b.blocks.length - 1];
  if (t?.t === 'table') t.sheet = name;
}

export function render(b: DocBuilder, g: Graph): void {
  const label = g.settings.raidLabel || 'RAID';
  const today = todayIso();
  const risks = g.kind<RiskData>('risk');
  const of = (t: RiskData['raidType']) => risks.filter((r) => (r.data?.raidType ?? 'risk') === t);
  const people = peopleOf(g);
  purpose(b, `This ${label} log records the risks, assumptions, issues and dependencies of ${g.project.name}, with the actions and decisions taken in meetings. Each item has an owner, the date it was raised, the date it must be reviewed or settled by, and its status. Ids carry the item type: RSK for risks, ASM for assumptions, ISS for issues and DEP for dependencies.`);
  b.p('dates', `Due dates come from the sprint plan (the start of the first sprint that builds on the item) or from a date written in the source documents. Where neither exists the date shows as to be confirmed, with the person who must set it.`);

  const summaryAt = b.blocks.length;
  const raised = (n: GraphNode) => longDate(n.createdAt.slice(0, 10), true);
  // the owner the source gives (a meeting action on the same point) wins over the role the analysis inferred
  const owner = (r: GraphNode<RiskData>) => raidOwner(g, r);
  const ownerRole = (r: GraphNode<RiskData>) => roleDisplay(g, actionFor(g, r)?.owner ?? r.data?.owner ?? '');
  const desc = (r: GraphNode<RiskData>) => readerText(`${raidTitle(r)}. ${r.data?.description ?? ''}`.trim());
  const mit = (r: GraphNode<RiskData>) => readerText(r.data?.mitigation ?? '');
  const due = (r: GraphNode<RiskData>) => neededBy(g, raisedBy(g, r.id)) ?? dueFromText(g, r);
  // the summary counts a date as to be confirmed only when the row has no date at all
  const noDate = (due: string) => due.startsWith('To be confirmed');
  const counts: { type: string; total: number; late: number; tbc: number }[] = [];
  const tally = (type: string, rows: { amber: boolean; late: boolean }[]) => counts.push({ type, total: rows.length, late: rows.filter((r) => r.late).length, tbc: rows.filter((r) => r.amber && !r.late).length });

  // ---------- risks
  b.h('risks', 1, 'Risks');
  const riskRows = of('risk').map((r) => {
    const d = dueAndStatus(due(r), ownerRole(r), 'Open', today);
    return { d, row: { cells: [raidId(r), desc(r), cap(r.data?.probability ?? ''), cap(r.data?.impact ?? ''), mit(r), owner(r), raised(r), d.due, d.status], refs: raisedBy(g, r.id), assumption: d.amber || allAssumed(g, raisedBy(g, r.id)) } as Row };
  });
  if (riskRows.length) b.table('risks', ['ID', 'Risk', 'Probability', 'Impact', 'Mitigation', 'Owner', 'Raised', 'Review by', 'Status'], riskRows.map((x) => x.row));
  else b.missing('risks', 'No risks have been recorded yet.', PRODUCED_BY.risk);
  tally('Risks', riskRows.map((x) => ({ amber: noDate(x.d.due), late: x.d.status.endsWith('past due') })));

  // ---------- assumptions
  b.h('assumptions', 1, 'Assumptions');
  const asmRows = of('assumption').map((r) => {
    const q = (r.data as RiskData & { question?: string }).question;
    const stmt = withoutPlaceholder(readerText(r.data?.description ?? raidTitle(r)), q);
    const d = dueAndStatus(due(r), ownerRole(r), 'Open: not yet confirmed', today);
    const amber = d.amber || stmt.incomplete;
    return { d, amber, row: { cells: [raidId(r), stmt.text, cap(r.data?.impact ?? ''), q ? `${owner(r)}: ${q}` : mit(r) || owner(r), raised(r), d.due, stmt.incomplete ? 'Open: value not yet stated' : d.status], refs: raisedBy(g, r.id), assumption: amber || allAssumed(g, raisedBy(g, r.id)) } as Row };
  });
  if (asmRows.length) b.table('assumptions', ['ID', 'Assumption', 'Impact if wrong', 'Confirm with', 'Raised', 'Confirm by', 'Status'], asmRows.map((x) => x.row));
  const assumedReqs = g.kind<RequirementData>('requirement').filter((r) => r.assumption);
  if (assumedReqs.length) {
    b.p('assumed-reqs', 'These requirements have no supporting sentence in the source documents and are treated as assumptions until the business owner confirms them.');
    b.table('assumed-reqs', ['ID', 'Requirement', 'Confirm with', 'Raised', 'Confirm by', 'Status'], assumedReqs.map((r) => {
      const who = r.data.actor ? `The owner of ${r.data.actor}` : 'The business owner';
      const d = dueAndStatus(neededBy(g, [r.id]), who, 'Open: not yet confirmed', today);
      return { cells: [r.id, r.data.statement, who, raised(r), d.due, d.status], nodes: [r as GraphNode], assumption: true };
    }));
    sheetName(b, 'Assumed requirements');
  }
  if (!asmRows.length && !assumedReqs.length) b.p('assumptions-none', 'No assumptions are recorded: every requirement is supported by the source documents.');
  tally('Assumptions', [...asmRows.map((x) => ({ amber: noDate(x.d.due), late: x.d.status.endsWith('past due') })), ...assumedReqs.map((r) => { const n = neededBy(g, [r.id]); return { amber: !n, late: !!n && n.date < today }; })]);

  // ---------- issues
  b.h('issues', 1, 'Issues');
  const issRows = of('issue').map((r) => {
    const d = dueAndStatus(due(r), ownerRole(r), 'Open: decision needed', today);
    return { d, row: { cells: [raidId(r), desc(r), cap(r.data?.impact ?? ''), mit(r), owner(r), raised(r), d.due, d.status], refs: raisedBy(g, r.id), assumption: d.amber || allAssumed(g, raisedBy(g, r.id)) } as Row };
  });
  if (issRows.length) b.table('issues', ['ID', 'Issue', 'Severity', 'Action to resolve', 'Owner', 'Raised', 'Due', 'Status'], issRows.map((x) => x.row));
  // blocking questions still open, or accepted only as an assumption, are issues until someone answers them
  const blocking = g.kind<QuestionData>('question').filter((q) => q.data?.blocking && questionState(q) !== 'answered');
  if (blocking.length) {
    b.p('blocking-intro', `${plural(blocking.length, 'blocking question')} ${blocking.length === 1 ? 'is' : 'are'} not answered. Each one holds up the stories built on it, so it is tracked here as an issue until it is answered.`);
    b.table('blocking', ['ID', 'Question', 'Severity', 'Owner', 'Raised', 'Answer by', 'Status'], blocking.map((q) => {
      const st = questionState(q);
      const v = assumedValue(q);
      // accepted "as an assumption" with no value recorded is still simply open: there is nothing to build on
      const assumed = st === 'assumed' && !!v;
      const decided = decisionFor(g, q.data.question);
      const d = dueAndStatus(neededBy(g, raisedBy(g, q.id)), roleDisplay(g, q.data.addressedTo), decided ? `Decided at ${/kick-?off/i.test(decided.docName) ? 'kickoff' : `the meeting in ${decided.docName}`} (decision ${decided.number}); question still open in the log: close it` : assumed ? 'Accepted only as an assumption' : st === 'assumed' ? 'Open: no working assumption recorded' : 'Open', today);
      return { cells: [q.id, `${q.data.question}${assumed ? ` Working assumption: ${v}.` : ''}`, 'High (blocking)', ownerText(g, q.data.addressedTo), raised(q), d.due, d.status], refs: [...raisedBy(g, q.id), q.id], assumption: true };
    }));
    sheetName(b, 'Blocking questions');
  }
  if (!issRows.length && !blocking.length) b.p('issues-none', 'No open issues or blocking questions are recorded.');
  tally('Issues', [...issRows.map((x) => ({ amber: noDate(x.d.due), late: x.d.status.endsWith('past due') })), ...blocking.map((q) => {
    const n = neededBy(g, raisedBy(g, q.id));
    return { amber: !n, late: !!n && n.date < today };
  })]);

  // ---------- dependencies
  b.h('dependencies', 1, 'Dependencies');
  const depRows = of('dependency').map((r) => {
    const d = dueAndStatus(due(r), ownerRole(r), 'Open', today);
    return { d, row: { cells: [raidId(r), desc(r), cap(r.data?.impact ?? ''), mit(r), owner(r), raised(r), d.due, d.status], refs: raisedBy(g, r.id), assumption: d.amber || allAssumed(g, raisedBy(g, r.id)) } as Row };
  });
  if (depRows.length) b.table('dependencies', ['ID', 'Dependency', 'Impact', 'Action', 'Owner', 'Raised', 'Needed by', 'Status'], depRows.map((x) => x.row));
  else b.p('dependencies-none', 'No external dependencies are recorded.');
  tally('Dependencies', depRows.map((x) => ({ amber: noDate(x.d.due), late: x.d.status.endsWith('past due') })));
  const compDeps = g.edges.filter((e) => e.type === 'depends-on' && g.get(e.from)?.kind === 'component');
  if (compDeps.length) b.p('internal', `There are also ${compDeps.length} dependencies between components inside the solution; the Dependency Map lists them with the critical path.`);

  // ---------- actions and decisions from meeting notes
  b.h('actions', 1, 'Actions');
  const actionRow = (a: SourceAction): Row => {
    const late = !!a.due && a.due < today;
    return {
      cells: [a.ref, a.action, ownerText(g, a.owner) || a.owner, longDate(a.raised, true), a.due ? longDate(a.due, true) : a.dueText ? `${a.dueText} (date to be confirmed)` : 'To be confirmed by the owner',
        late ? 'Open: past due, confirm with the owner' : 'Open', `${a.docName}, ${a.section}`],
      assumption: late || !a.due || undefined,
    };
  };
  if (people.actions.length) {
    b.p('actions-intro', `Actions recorded in ${people.meetingDocs.join(' and ')}. The documents do not record whether an action has been closed, so each stays open until its owner confirms it.`);
    b.table('actions', ['Ref', 'Action', 'Owner', 'Raised', 'Due', 'Status', 'Recorded in'], people.actions.map(actionRow));
  } else b.p('actions-none', 'None of the source documents holds an action table (for example kickoff or steering meeting notes), so no actions are recorded here. Add the meeting notes to the project to bring their actions in.');
  tally('Actions', people.actions.map((a) => ({ amber: !a.due, late: !!a.due && a.due < today })));

  b.h('decisions', 1, 'Decisions');
  if (people.decisions.length) {
    b.table('decisions', ['Decision', 'Decided by', 'Date', 'Recorded in'], people.decisions.map((d) => ({ cells: [d.text, decidedBy(g, d.full ?? d.text), d.date ? longDate(d.date, true) : 'Date not stated', d.docName] })));
  } else b.p('decisions-none', 'No decisions are recorded in the source documents yet.');

  // ---------- summary, shown first
  const before = b.blocks.length;
  b.h('summary', 1, 'Summary');
  if (counts.some((c) => c.total)) b.table('summary', ['Type', 'Open items', 'Past due', 'Date to be confirmed'], counts.filter((c) => c.total).map((c) => ({ cells: [c.type, String(c.total), String(c.late), String(c.tbc)] })));
  else b.p('summary-none', 'Nothing is recorded in the log yet.');
  const high = risks.filter((r) => r.data?.impact === 'high' && r.data?.raidType !== 'assumption');
  if (high.length) b.callout('high', 'risk', `High-impact items to review each week: ${high.map((r) => `${raidId(r)} ${raidTitle(r)} (owner ${owner(r)})`).join('; ')}.`, [...new Set(high.flatMap((r) => raisedBy(g, r.id)))]);
  b.blocks.splice(summaryAt, 0, ...b.blocks.splice(before));
}
