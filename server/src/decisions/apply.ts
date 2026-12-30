// Accept and dismiss a decision-trail proposal (shared/decisions.ts). Accepting makes the same change the app makes
// when a person does it by hand, through the same repository calls and audit actions as the routes in routes/core.ts
// (POST /questions/:id/answer -> question.answer, PATCH /nodes/:id -> node.edit, POST /nodes -> node.create), so the
// item's history, staleness and the document refresh (shared/refresh.ts) treat it exactly like a hand edit. An item a
// person changed after the proposal was made is never overwritten: the accept is refused with the reason.
// Audit entries carry ids, kinds and lengths only, never the proposed words or a dismissal reason.
import type { Ctx } from '../context.ts';
import type { GraphNode, QuestionData, RequirementData, User } from '../../../shared/types.ts';
import { questionState } from '../docs/signals.ts';
import { longDate } from '../docs/people.ts';
import { DecisionError } from './trail.ts';
import { decide, getProposal, type StoredProposal } from './store.ts';

const MAX_TEXT = 2000;

function clean(s: unknown): string {
  return typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
}

/** "(From the meeting on 9 December 2026: [Staff: Data Lead] at 00:14:32, S-41.)" Placeholders only, never names. */
export function citeNote(p: StoredProposal, lead = 'From the meeting'): string {
  const c = p.cites[p.cites.length - 1];
  const who = [c?.speaker, c?.at ? `at ${c.at}` : ''].filter(Boolean).join(' ');
  return `(${lead}${p.meetingDate ? ` on ${longDate(p.meetingDate)}` : ''}${who ? `: ${who}` : ''}${c ? `, ${c.sentenceId}` : ''}.)`;
}
/** answeredBy for an answer taken from a meeting. */
export const meetingAnswerer = (p: StoredProposal) => `Meeting ${p.meetingDate ? longDate(p.meetingDate) : '(date not stated)'}`;

/** The sentence id of the cited sentence in the document's current version, when the same words are still there. */
function citedSentenceId(ctx: Ctx, projectId: string, p: StoredProposal): { sentenceId: string; quote: string } | undefined {
  const c = p.cites[p.cites.length - 1];
  if (!c) return undefined;
  const doc = ctx.repo.getDoc(projectId, c.docId);
  const v = doc ? ctx.repo.getDocVersion(doc.id, doc.currentVersion) : undefined;
  const s = v ? ctx.repo.sentences(v.id).find((x) => x.text === c.text) : undefined;
  return s ? { sentenceId: s.id, quote: s.text.slice(0, 300) } : undefined;
}

export interface Outcome { proposal: StoredProposal; changed: string[] }

export function acceptProposal(ctx: Ctx, projectId: string, id: string, user: Pick<User, 'id' | 'displayName'>, edit?: unknown): Outcome {
  const { repo } = ctx;
  const p = getProposal(ctx.db, projectId, id);
  if (!p) throw new DecisionError('not-found', `There is no proposal ${id} in this project.`);
  if (p.status !== 'proposed') throw new DecisionError('conflict', `${id} was already ${p.status}.`);
  const edited = clean(edit);
  const text = edited || p.proposed;
  if (!text) throw new DecisionError('invalid', 'Write the text to record before accepting.');
  const now = new Date().toISOString();
  const audit = (action: string, target: string, detail: string) => repo.audit({ userId: user.id, userName: user.displayName, projectId, action, target, detail });
  const changed: string[] = [];

  if (p.kind === 'answer-question' || (p.kind === 'confirm-assumption' && p.target?.kind === 'question')) {
    const q = repo.node<QuestionData>(projectId, p.target!.id);
    if (!q || q.kind !== 'question' || q.status === 'retired') throw new DecisionError('conflict', `${p.target!.id} was removed, so there is nothing to answer. Dismiss this proposal.`);
    if (questionState(q) === 'answered') throw new DecisionError('conflict', `${q.id} was answered after this was proposed. Its answer was kept; dismiss this proposal, or change the answer on the Quality screen.`);
    const answer = p.kind === 'confirm-assumption'
      ? `Confirmed: ${text}\n\n${citeNote(p, 'Confirmed in the meeting')}`
      : `${text}\n\n${citeNote(p)}`;
    // the same change POST /questions/:id/answer makes: a real answer replaces any working assumption
    const data: QuestionData = { ...q.data, answer, answeredBy: meetingAnswerer(p), answeredAt: now };
    repo.updateNode<QuestionData>(projectId, q.id, { data, assumption: false }, user.displayName, { human: true });
    audit('question.answer', q.id, `Answer saved from decision ${id} (${answer.length} characters).`);
    changed.push(q.id);
  } else if (p.kind === 'edit-requirement' || p.kind === 'confirm-assumption') {
    const r = repo.node<RequirementData>(projectId, p.target!.id);
    if (!r || r.kind !== 'requirement' || r.status === 'retired') throw new DecisionError('conflict', `${p.target!.id} was removed, so there is nothing to change. Dismiss this proposal.`);
    if (p.kind === 'confirm-assumption') {
      const n = repo.updateNode(projectId, r.id, { assumption: false }, user.displayName, { human: true });
      audit('node.edit', r.id, `Changed assumption (rev ${n.rev}) from decision ${id}.`);
    } else {
      // a person's own edit since the proposal was made wins: refuse rather than overwrite it
      if (p.current !== undefined && r.data.statement !== p.current) throw new DecisionError('conflict', `${r.id} was changed after this was proposed, so its wording was kept. Dismiss this proposal, or change ${r.id} on the Understand screen.`);
      if (text === r.data.statement) throw new DecisionError('invalid', `${r.id} already has this wording.`);
      // the same change Accept rewrite makes on the Quality screen (PATCH /nodes/:id)
      // the title follows only when it was the statement itself; a title a person wrote is kept
      const retitle = r.title === r.data.statement;
      const n = repo.updateNode<RequirementData>(projectId, r.id, { data: { ...r.data, statement: text, previousStatement: r.data.statement }, ...(retitle ? { title: text } : {}) }, user.displayName, { human: true });
      audit('node.edit', r.id, `Changed data${retitle ? ', title' : ''} (rev ${n.rev}) from decision ${id}.`);
    }
    changed.push(r.id);
  } else {
    // new-question: the same change POST /nodes makes, addressed to the role in the proposal
    const role = (p.addressedTo ?? '').trim() || 'Business owner';
    const cited = citedSentenceId(ctx, projectId, p);
    const related = p.relatedId ? repo.node(projectId, p.relatedId) : undefined;
    let q = null as unknown as GraphNode<QuestionData>;
    repo.transaction(() => {
      q = repo.createNode<QuestionData>(projectId, {
        kind: 'question', title: text.slice(0, 200), stage: 'quality', origin: 'human', confidence: 'high', assumption: false,
        data: { question: text, addressedTo: role, why: citeNote(p, 'Left open in the meeting').replace(/^\((.*)\)$/, '$1'), blocking: false },
        citations: cited ? [cited] : [],
      }, user.displayName);
      if (related && related.status !== 'retired') repo.addEdge(projectId, related.id, q.id, 'raises');
    });
    audit('node.create', q.id, `question from decision ${id} (${text.length} characters)${related ? ', 1 link' : ''}`);
    changed.push(q.id, ...(related ? [related.id] : []));
  }

  decide(ctx.db, projectId, id, { status: 'accepted', by: user.displayName, at: now, acceptedText: edited && edited !== p.proposed ? edited : undefined });
  audit('decisions.accept', id, `Accepted ${p.kind}${p.target ? ` for ${p.target.id}` : ''}${changed.length && p.kind === 'new-question' ? ` as ${changed[0]}` : ''}${edited && edited !== p.proposed ? ', edited first' : ''}.`);
  ctx.emit('graph.changed', { projectId, ids: [...new Set(changed)], by: user.displayName });
  return { proposal: getProposal(ctx.db, projectId, id)!, changed };
}

export function dismissProposal(ctx: Ctx, projectId: string, id: string, user: Pick<User, 'id' | 'displayName'>, reason?: unknown): StoredProposal {
  const p = getProposal(ctx.db, projectId, id);
  if (!p) throw new DecisionError('not-found', `There is no proposal ${id} in this project.`);
  if (p.status !== 'proposed') throw new DecisionError('conflict', `${id} was already ${p.status}.`);
  const why = clean(reason).slice(0, 500);
  decide(ctx.db, projectId, id, { status: 'dismissed', by: user.displayName, at: new Date().toISOString(), reason: why || undefined });
  // the reason is free text and may name people: the audit log records only that one was given
  ctx.repo.audit({ userId: user.id, userName: user.displayName, projectId, action: 'decisions.dismiss', target: id, detail: `Dismissed ${p.kind}${p.target ? ` for ${p.target.id}` : ''}${why ? ` (reason given, ${why.length} characters)` : ''}.` });
  return getProposal(ctx.db, projectId, id)!;
}
