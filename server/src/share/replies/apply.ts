// Record the rows a reviewer chose from an imported reply, through the same changes the app makes when a person types
// the answer in: a question is answered (as POST /questions/:id/answer does), an assumption is confirmed or corrected
// by answering its question, and a requirement's wording is changed as Accept rewrite on the Quality screen does
// (a node edit, author or admin only). Anything with no matching action in the app (choosing a side of a conflict or
// duplicate) is skipped with the reason. An answer recorded after the pack was made is never replaced unless the row
// says `overwrite`. Answer text is never written to the audit log.
import type { Ctx } from '../../context.ts';
import type { GraphNode, QuestionData, RequirementData, User } from '../../../../shared/types.ts';
import type { ApplyReplyBody, PackItem, SharePack } from '../../../../shared/share.ts';
import { assumedValue, questionState } from '../../docs/signals.ts';
import { clean, MAX_CELL_CHARS } from './common.ts';
import { itemNow } from './state.ts';
import { updateRows, type StoredImport } from './store.ts';
import { proposal } from '../wording.ts';

export interface ApplyOutcome { applied: string[]; skipped: { ref: string; reason: string }[]; changedIds: string[] }

const MAX_RESPONDENT = 120;

/** The respondent as typed: one line, cleaned, capped. */
export function cleanRespondent(s: unknown): string {
  return typeof s === 'string' ? clean(s).replace(/\s+/g, ' ').trim().slice(0, MAX_RESPONDENT) : '';
}

/**
 * The answer text recorded for a reply: the reviewer's text, then the pack reference. Who replied is kept on the
 * import record only, never in the answer: answer text is printed in documents and read by later model stages, and
 * a person's name must reach neither.
 */
export function answerText(text: string, _respondent: string, pack: SharePack, ref: string): string {
  let t = clean(text).trim();
  // a reply that happens to start like the app's own "accepted as an assumption" wording must not read as one
  if (/^Accepted as (?:a working |an )?assumption/i.test(t)) t = `Reply: ${t}`;
  return `${t}\n\n(From the reply to ${pack.id}, item ${ref}.)`;
}

/** The rewrite the pack proposed: the item's prompt (the wording pack prints the proposal), else the proposal now. */
const proposedRewrite = (item: PackItem, r: GraphNode<RequirementData>): string | undefined => item.prompt.trim() || proposal(r)?.text;

export function applyRows(ctx: Ctx, pack: SharePack, imp: StoredImport, body: ApplyReplyBody, user: User): ApplyOutcome {
  const { repo } = ctx;
  const respondent = cleanRespondent(body.respondent);
  const out: ApplyOutcome = { applied: [], skipped: [], changedIds: [] };
  const audit = (action: string, target: string, detail: string) => repo.audit({ userId: user.id, userName: user.displayName, projectId: pack.projectId, action, target, detail });
  const seen = new Set<string>();
  for (const req of body.rows) {
    const ref = String(req.ref ?? '');
    const skip = (reason: string) => out.skipped.push({ ref, reason });
    if (seen.has(ref)) { skip('This row was listed twice; it was recorded once.'); continue; }
    seen.add(ref);
    const item = pack.items.find((i) => i.ref === ref);
    const stored = imp.rows.find((r) => r.ref === ref);
    if (!item || !stored) { skip(`${ref} is not an item of ${pack.id}.`); continue; }
    if (stored.appliedAt) { skip(`Already recorded from this reply on ${stored.appliedAt.slice(0, 10)}.`); continue; }
    const text = clean(typeof req.text === 'string' ? req.text : '').trim().slice(0, MAX_CELL_CHARS);
    const choice = typeof req.choice === 'string' ? req.choice.trim() : undefined;
    const now = itemNow(repo, pack.projectId, item);
    if (now.state === 'removed') { skip(now.warning ?? 'The item was removed from the project.'); continue; }
    if (now.state === 'already-settled' && !req.overwrite) { skip('It was answered after the pack was made. Tick "Replace the answer on record" to record this reply instead.'); continue; }
    const now8601 = new Date().toISOString();
    const done = (ids: string[]) => {
      Object.assign(stored, { appliedAt: now8601, appliedBy: user.displayName, respondent, reply: text, ...(choice ? { choice } : {}) });
      out.applied.push(ref);
      out.changedIds.push(...ids);
    };

    if (item.itemKind === 'assumption' && repo.node(pack.projectId, item.nodeIds[0])?.kind === 'interface') {
      skip('Confirmations about an interface are shown here for you to act on; the app has no place to record them yet. Copy the reply and update the interface on the Design screen if it needs a change.');
      continue;
    }
    if (item.itemKind === 'question' || item.itemKind === 'assumption') {
      const q = repo.node<QuestionData>(pack.projectId, item.nodeIds[0])!;
      let answer: string;
      if (item.itemKind === 'question') {
        if (!text) { skip('The reply is blank. Write the answer in the row, or leave the row unticked.'); continue; }
        answer = answerText(text, respondent, pack, ref);
      } else {
        const c = (choice ?? '').toLowerCase();
        if (c === 'confirm') {
          const value = questionState(q) === 'assumed' ? assumedValue(q) : undefined;
          if (!value) { skip(`${q.id} has no stated assumption to confirm. Write what was confirmed and choose Correct instead.`); continue; }
          answer = answerText(`${value}${text ? `\nNote from the reply: ${text}` : ''}`, respondent, pack, ref).replace('(From the reply to', '(Confirmed in the reply to');
        } else if (c === 'correct') {
          if (!text) { skip('Correct was chosen but no correction was given. Write the correction in the row.'); continue; }
          answer = answerText(text, respondent, pack, ref);
        } else { skip('Choose Confirm or Correct for this assumption before recording it.'); continue; }
      }
      // the same change POST /questions/:id/answer makes: a real answer replaces any working assumption
      const data: QuestionData = { ...q.data, answer, answeredBy: user.displayName, answeredAt: now8601 };
      repo.updateNode<QuestionData>(pack.projectId, q.id, { data, assumption: false }, user.displayName, { human: true });
      audit('question.answer', q.id, `Answer saved from reply to ${pack.id} item ${ref} (${answer.length} characters).`);
      done([q.id]);
      continue;
    }

    if (item.itemKind === 'wording') {
      if (user.role !== 'admin' && user.role !== 'author') { skip(`Changing a requirement's wording needs the author or admin role; your role is ${user.role}.`); continue; }
      const r = repo.node<RequirementData>(pack.projectId, item.nodeIds[0])!;
      const c = (choice ?? '').toLowerCase();
      let statement: string | undefined;
      if (c === 'accept') {
        statement = proposedRewrite(item, r);
        if (!statement) { skip('There is no proposed wording on record to accept. Write the wording in the row and choose Correct.'); continue; }
        if (now.state === 'changed') { skip('The requirement was reworded after the pack was sent, so the proposed wording may no longer fit. Write the wording to use and choose Correct.'); continue; }
      } else if (c === 'correct') {
        if (!text) { skip('Correct was chosen but no wording was given. Write the wording in the row.'); continue; }
        statement = text.replace(/\s+/g, ' ').trim();
      } else { skip('Choose Accept or Correct for this wording before recording it.'); continue; }
      if (statement === r.data.statement) { skip('The requirement already has this wording.'); continue; }
      // the same change Accept rewrite makes on the Quality screen (PATCH /nodes/:id)
      const n = repo.updateNode<RequirementData>(pack.projectId, r.id, { data: { ...r.data, statement, previousStatement: r.data.statement }, title: statement }, user.displayName, { human: true });
      audit('node.edit', r.id, `Changed data, title (rev ${n.rev}) from reply to ${pack.id} item ${ref}.`);
      done([r.id]);
      continue;
    }

    // A decision: when both requirements raised the same question, the ruling is that question's answer (the same
    // change POST /questions/:id/answer makes). Without such a question there is nothing to record it against.
    {
      const raised = (id: string) => new Set(repo.edges(pack.projectId, { type: ['raises'] }).filter((e) => e.from === id).map((e) => e.to));
      const [ra, rb] = [raised(item.nodeIds[0]), raised(item.nodeIds[1] ?? '')];
      const q = [...ra].filter((id) => rb.has(id)).map((id) => repo.node<QuestionData>(pack.projectId, id)).find((n) => n && n.kind === 'question' && n.status !== 'retired');
      if (!q) { skip('Nothing in the project records this ruling yet, so nothing was saved. Settle it in Understand by editing or merging the two requirements.'); continue; }
      const c = (choice ?? '').trim();
      const opt = item.options?.find((o) => o.label.toLowerCase() === c.toLowerCase());
      if (!opt && !text) { skip('Choose A, B or Neither, or write the ruling in the row, before recording it.'); continue; }
      const ruling = [opt ? `Option ${opt.label}: ${opt.text}` : c ? `${c}.` : '', text].filter(Boolean).join('\n');
      const st = questionState(q);
      if ((st === 'answered') && !req.overwrite) { skip(`${q.id}, the question this raised, already has an answer. Tick "Replace the answer on record" to record this ruling instead.`); continue; }
      const answer = answerText(ruling, respondent, pack, ref);
      repo.updateNode<QuestionData>(pack.projectId, q.id, { data: { ...q.data, answer, answeredBy: user.displayName, answeredAt: now8601 }, assumption: false }, user.displayName, { human: true });
      audit('question.answer', q.id, `Answer saved from reply to ${pack.id} item ${ref} (${answer.length} characters).`);
      done([q.id]);
      continue;
    }
  }
  updateRows(ctx, imp);
  return out;
}
