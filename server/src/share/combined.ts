// Combined pack: everything one role is asked for, in one document. Its open questions, the working assumptions it is
// asked to confirm and the decisions it owns, each in its own section with its own reply table, under one opening and
// one reply-by date. Built from the same candidates and rows as the single-kind packs, so a combined pack and a
// single-kind pack for the same role carry the same items in the same words; only roles are offered (the author's
// wording and decisions, and a party's interfaces, stay in their own packs).
import type { PackHeader, PackItem, PackKind } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import type { DocBuilder } from '../docs/builder.ts';
import { plural } from '../docs/builder.ts';
import { Candidates, type Candidate, type PackSpec, header, whatNext } from './common.ts';
import { questionCandidates, questionRow, questionTable } from './questions.ts';
import { assumptionCandidates, assumptionsTable } from './assumptions.ts';
import { decisionCandidates, decisionRow, decisionsTable } from './decisions.ts';

export const COMBINED_SECTIONS: { kind: PackKind; itemKind: PackItem['itemKind'] }[] = [
  { kind: 'questions', itemKind: 'question' }, { kind: 'assumptions', itemKind: 'assumption' }, { kind: 'decisions', itemKind: 'decision' },
];

export function combinedCandidates(g: Graph): Candidate[] {
  const c = new Candidates();
  for (const list of [questionCandidates(g), assumptionCandidates(g), decisionCandidates(g)]) {
    for (const cand of list) {
      if (cand.kind !== 'role') continue;
      for (const it of cand.items) c.add('role', cand.label, it, cand.blocking.includes(it.ref));
    }
  }
  return c.list();
}

/** How many items of each section a set of items holds. */
export function sectionCounts(items: PackItem[]): Partial<Record<PackKind, number>> {
  const out: Partial<Record<PackKind, number>> = {};
  for (const s of COMBINED_SECTIONS) { const n = items.filter((i) => i.itemKind === s.itemKind).length; if (n) out[s.kind] = n; }
  return out;
}

export function renderCombined(b: DocBuilder, g: Graph, spec: PackSpec, items: PackItem[]): PackHeader {
  const qs = items.filter((i) => i.itemKind === 'question');
  const as = items.filter((i) => i.itemKind === 'assumption');
  const ds = items.filter((i) => i.itemKind === 'decision');
  const qRows = qs.map((i) => questionRow(g, i));
  const dRows = ds.map((i) => decisionRow(g, i));
  const blockingQ = qRows.filter((r) => r[1] === 'Yes').length;
  const conflicts = dRows.filter((r) => r.conflict).length;
  const parts = [qs.length ? plural(qs.length, 'question') : '', as.length ? plural(as.length, 'working assumption') + ' to confirm' : '', ds.length ? plural(ds.length, 'decision') : ''].filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? 'nothing';

  b.h('intro', 1, 'What we need from you');
  b.p('intro', `Everything the project team needs from the ${spec.audienceLabel} is in this one document: ${list}. Each section explains what to do, and every row stands on its own, so the sections can be answered in any order.${blockingQ + conflicts ? ` Items marked blocking hold up work until they are settled, so please start with those.` : ''}`);
  if (qs.length) {
    b.h('questions', 1, 'Questions');
    b.p('questions', `${plural(qs.length, 'question')} waiting for an answer${blockingQ ? `, ${blockingQ === qs.length && qs.length > 1 ? `all ${blockingQ}` : blockingQ} of them blocking` : ''}. Write your answer in the last column.`);
    questionTable(b, g, 'questions', qs);
  }
  if (as.length) {
    b.h('assumptions', 1, 'Working assumptions to confirm');
    b.p('assumptions', `While waiting for answers, the team is working on ${plural(as.length, 'assumption')}. Tick Confirm if it is right, or tick Correct and write what is right.`);
    assumptionsTable(b, g, as);
  }
  if (ds.length) {
    b.h('decisions', 1, 'Decisions');
    b.p('decisions', `${plural(ds.length, 'pair')} of requirements need a ruling${conflicts ? `; ${conflicts} of them disagree and block work until settled` : ''}. Tick A or B to keep that statement as written, or Neither, and write the ruling.`);
    decisionsTable(b, dRows.map((r) => r.cells));
  }
  whatNext(b, spec, 'Each answer is recorded against its item, a confirmed assumption becomes the agreed answer, and the documents and work that depend on them are brought up to date.');
  const figures: PackHeader['figures'] = [];
  if (qs.length) figures.push({ label: 'Questions', value: String(qs.length) });
  if (as.length) figures.push({ label: 'Assumptions', value: String(as.length) });
  if (ds.length) figures.push({ label: 'Decisions', value: String(ds.length) });
  figures.push({ label: 'Blocking', value: String(blockingQ + conflicts) });
  return header(spec, `Everything we need from the ${spec.audienceLabel}`,
    `Please answer the ${list} below about ${spec.projectName}.${blockingQ + conflicts ? ` ${blockingQ + conflicts} ${blockingQ + conflicts === 1 ? 'item is' : 'items are'} blocking work.` : ''}`,
    'answer each question, tick a choice where there is one, and write your reply in the last column', figures);
}
