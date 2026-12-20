// Open questions log: one table of every question with who it is addressed to, when it was raised, when it is
// needed, its status, whether it blocks and what it holds up. A question accepted only as a working assumption is
// still open ("Assumed: ..."), never "Answered".
import type { QuestionData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { plural } from '../builder.ts';
import { purpose } from './common.ts';
import { NEXT_STEP, plainWords, questionStatus, questionImpact, roleOrUnassigned } from './plain.ts';

function idList(ids: string[], max = 8): string {
  return ids.length > max ? `${ids.slice(0, max).join(', ')} and ${ids.length - max} more` : ids.join(', ');
}

export function render(b: DocBuilder, g: Graph): void {
  const all = g.kind<QuestionData>('question');
  purpose(b, `This log lists every question about ${g.project.name}: who it is addressed to, when it was raised and is needed, its status and what it holds up. A question accepted only as a working assumption is still open until the named role confirms the position. Blocking questions must be settled before the requirements they hold up are built.`);

  b.h('summary', 1, 'Summary');
  if (!all.length) {
    b.missing('questions', 'No questions have been raised yet.', NEXT_STEP.question);
    return;
  }
  const info = all.map((q) => ({ q, st: questionStatus(q, g), imp: questionImpact(g, q) }));
  const open = info.filter((x) => x.st.state === 'open');
  const assumed = info.filter((x) => x.st.state === 'assumed');
  const noPosition = assumed.filter((x) => /no position recorded/.test(x.st.text));
  const answered = info.filter((x) => x.st.state === 'answered');
  const blocking = info.filter((x) => x.imp.blocking);
  b.p('summary', `There are ${plural(all.length, 'question')}: ${open.length} open, ${assumed.length} accepted only as working assumptions${assumed.length ? ` (${noPosition.length} of them with no position recorded)` : ''} and ${answered.length} answered. ${blocking.length} of the ${open.length + assumed.length} unsettled ${open.length + assumed.length === 1 ? 'question is' : 'questions are'} blocking because ${blocking.length === 1 ? 'it holds' : 'they hold'} up a must-have requirement or an open conflict, or ${blocking.length === 1 ? 'was' : 'were'} raised as blocking.`, { refs: all.map((q) => q.id), assumption: false });

  const roles = new Map<string, typeof info>();
  for (const x of [...open, ...assumed]) {
    const r = roleOrUnassigned(x.q.data?.addressedTo);
    (roles.get(r) ?? roles.set(r, []).get(r)!).push(x);
  }
  if (roles.size) {
    b.list('by-role', [...roles.entries()].sort((a, c) => a[0].localeCompare(c[0])).map(([role, xs0]) => { const xs = xs0.slice().sort((a, c) => a.q.id.localeCompare(c.q.id, 'en', { numeric: true })); return {
      text: `${role}: ${plural(xs.length, 'unsettled question')} (${xs.map((x) => x.q.id).join(', ')})${xs.some((x) => x.imp.blocking) ? `, ${xs.filter((x) => x.imp.blocking).length} blocking` : ''}.`,
      refs: xs.map((x) => x.q.id), assumption: false,
    }; }));
  }

  b.h('log', 1, 'Question Log');
  const order = (x: (typeof info)[number]) => (x.st.state === 'answered' ? 2 : x.imp.blocking ? 0 : 1);
  const sorted = info.slice().sort((a, c) => order(a) - order(c) || (a.imp.neededBy ?? '9999').localeCompare(c.imp.neededBy ?? '9999') || a.q.id.localeCompare(c.q.id, 'en', { numeric: true }));
  b.table('log', ['ID', 'Question', 'Addressed to', 'Raised', 'Needed by', 'Status', 'Blocking', 'Blocks'], sorted.map(({ q, st, imp }) => {
    const settled = st.state === 'answered';
    const neededBy = settled ? (q.data?.answeredAt ? `Answered ${q.data.answeredAt.slice(0, 10)}` : 'Answered')
      : imp.neededBy ?? (imp.blocking ? 'Before the requirements it holds up are built: date to be set by the Project Manager' : 'To be set by the Project Manager');
    const blocks = [
      imp.requirements.length ? `${plural(imp.requirements.length, 'requirement')} (listed under Sources)` : 'No requirement linked',
      imp.stories.length ? `Stories: ${idList(imp.stories.map((s) => s.id))}` : '',
    ].filter(Boolean).join('. ');
    return {
      cells: [q.id, `${plainWords(q.data?.question ?? q.title)}${q.data?.why ? ` Why it matters: ${plainWords(q.data.why)}` : ''}`, roleOrUnassigned(q.data?.addressedTo),
        (q.createdAt ?? '').slice(0, 10) || 'Not recorded', neededBy, st.text, imp.blocking ? `Yes: ${imp.reason}` : 'No', blocks],
      // Sources: the requirements that raised the question, then those it holds up
      refs: [q.id, ...new Set([...g.in(q.id, 'raises').map((x) => x.id), ...imp.requirements.map((r) => r.id)])],
      // amber marks a position taken only as a working assumption; an open question says Open in its status column
      assumption: st.state === 'assumed' ? true : undefined,
      tag: imp.blocking ? 'BLOCKING' : undefined,
    };
  }));
}

