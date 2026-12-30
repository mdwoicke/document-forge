// The rule playground (shared/ruleplay.ts). Any signed-in person plays and searches. An author or admin drafts, edits,
// dismisses and saves members; a reviewer may confirm rules as well. The server works out every outcome itself.
import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { Project } from '../../../shared/types.ts';
import { conflictQuestion, findTrouble, ruleSentence, type DraftResult, type ModelOffer } from '../../../shared/ruleplay.ts';
import type { QuestionData } from '../../../shared/types.ts';
import { AskAborted, makeModelAccess, type ProviderFactories } from '../ask/model.ts';
import type { Ctx } from '../context.ts';
import { REVIEW, WRITE } from '../context.ts';
import { MODEL_PROMPT_VERSION, checkModelDraft, modelCall, worthSending } from '../ruleplay/draft-model.ts';
import { asDraftRequirement, defsFor, describe, draftByRules, fieldsOf, liveRequirements, mergeDraft, playground, readConditions, readMember, readOutcome, sourcesOf } from '../ruleplay/play.ts';
import { ensureRuleplayTables, memberKey, ruleplayStore, type RuleplayStore, type StoredCase } from '../ruleplay/store.ts';

/** Tests replace the providers. */
export type RuleplayCtx = Ctx & { ruleplayProviders?: ProviderFactories };
const NO_RULE = 'That rule is no longer in the table. Reload the page to see the rules as they are now.';
const roleWord = (role: string) => (role === 'admin' || role === 'author' ? `an ${role}` : `a ${role}`);
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function register(app: Express, ctx: RuleplayCtx): void {
  ensureRuleplayTables(ctx.db);
  const any = ctx.requireRole(), write = ctx.requireRole(...WRITE), review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/ruleplay'; const access = makeModelAccess(ctx, ctx.ruleplayProviders); const drafting = new Set<string>();
  const on = (fn: (req: Request, res: Response, store: RuleplayStore, project: Project) => unknown) => ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    return fn(req, res, ruleplayStore(ctx.db, project.id), project);
  });
  const audit = (req: Request, projectId: string, action: string, target: string, detail: string) => { const u = ctx.user(req); ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target, detail }); };

  app.get(base, any, on((_req, res, store, p) => { res.json(playground(ctx, p, store)); }));

  // asked apart from the page, because checking the model starts a process
  app.get(`${base}/model`, any, on(async (_req, res) => {
    const c = await access.choose();
    res.json({ available: !!c.provider, ...(c.label ? { label: c.label } : {}), notice: c.provider ? 'The model proposes rows. Each one still needs a person to confirm it.' : 'No model is connected. The built-in patterns draft the rules, and everything else works the same.' } satisfies ModelOffer);
  }));

  app.post(`${base}/draft`, write, on(async (req, res, store, p) => {
    const by = (req.body as { by?: unknown } | undefined)?.by ?? 'rules';
    if (by !== 'rules' && by !== 'model') return ctx.fail(res, 'invalid', 'Choose whether to draft with the built-in patterns or with the model.');
    const reqs = liveRequirements(ctx, p.id); if (!reqs.length) return ctx.fail(res, 'conflict', 'This project has no requirements yet. Run Understand first, then draft the rules.');
    const read = draftByRules(ctx, p.id); let drafted = read.rules, dropped = 0, label = '';
    if (by === 'model') {
      const c = await access.choose(); if (!c.provider) return ctx.fail(res, 'provider-unavailable', 'No model is connected. Draft with the built-in patterns instead.');
      if (drafting.has(p.id)) return ctx.fail(res, 'conflict', 'The model is already drafting rules for this project. Wait for it to finish.');
      const nodes = new Map(reqs.map((r) => [r.id, r])); const send = worthSending(reqs.map(asDraftRequirement)).map((r) => ({ r, source: sourcesOf(ctx, p.id, nodes.get(r.id)).map((s) => s.text) }));
      if (!send.length) return ctx.fail(res, 'conflict', 'No requirement here talks about accepting, rejecting or checking something, so there is nothing to send to the model.');
      const stop = new AbortController(); const onClose = () => { if (!res.writableEnded) stop.abort(); }; res.on('close', onClose); drafting.add(p.id);
      try {
        const out = await access.call(c.provider, modelCall(send, stop.signal)); const ok = checkModelDraft(out.output, send);
        drafted = ok.rules; dropped = ok.dropped; label = c.label ?? out.model;
      } catch (e) {
        if (e instanceof AskAborted) return;
        return ctx.fail(res, 'provider-unavailable', `The model could not draft the rules, and nothing was changed. ${e instanceof Error ? e.message : ''}`.trim());
      } finally { drafting.delete(p.id); res.off('close', onClose); }
    }
    // read again after the wait: someone may have confirmed a rule in the meantime
    const statements = new Map(liveRequirements(ctx, p.id).map((r) => [r.id, r.data.statement])); let m = null as unknown as ReturnType<typeof mergeDraft>;
    ctx.repo.transaction(() => {
      m = mergeDraft(store.rules(), drafted, by, statements);
      const notes = [
        by === 'rules' ? `Drafted from the wording by built-in patterns, with no model. ${plural(statements.size, 'requirement')} read, ${plural(m.added, 'rule')} proposed.` : `Drafted by the model (${label}). ${plural(m.added, 'rule')} proposed.`,
        ...(m.kept ? [`${plural(m.kept, 'rule')} that a person had confirmed, edited or dismissed ${m.kept === 1 ? 'was' : 'were'} left as ${m.kept === 1 ? 'it was' : 'they were'}.`] : []),
        ...(dropped ? [`${plural(dropped, 'row')} from the model ${dropped === 1 ? 'was' : 'were'} thrown away because a value in ${dropped === 1 ? 'it is' : 'them is'} not written in the documents.`] : []),
      ];
      store.replaceRules(m.rules); store.setMeta({ draftedAt: new Date().toISOString(), notes, skipped: read.skipped });
    });
    audit(req, p.id, 'ruleplay.draft', by, `${by === 'rules' ? 'Drafted rules from the wording' : `Drafted rules with the model (${MODEL_PROMPT_VERSION})`}: ${m.added} proposed, ${m.kept} kept as decided${dropped ? `, ${dropped} thrown away` : ''}.`);
    res.json({ playground: playground(ctx, p, store), added: m.added, kept: m.kept, dropped, message: `${plural(m.added, 'rule')} proposed. Confirm each one before it decides anything.` } satisfies DraftResult);
  }));

  app.patch(`${base}/rules/:id`, review, on((req, res, store, p) => {
    const b = (req.body ?? {}) as Record<string, unknown>; const u = ctx.user(req); const stored = store.rules(); const r = stored.find((x) => x.id === req.params.id);
    if (!r) return ctx.fail(res, 'not-found', NO_RULE);
    if (b.action !== 'confirm' && !WRITE.includes(u.role)) return ctx.fail(res, 'forbidden', 'A reviewer can confirm rules. Only an author or an admin can edit, dismiss or reopen them.');
    const now = ctx.repo.node<{ statement?: string }>(p.id, r.requirementId); const statement = now && now.status !== 'retired' ? now.data.statement : undefined;
    const confirm = () => { r.status = 'confirmed'; r.confirmedBy = roleWord(u.role); r.confirmedAt = new Date().toISOString(); r.statement = statement!; };
    const unconfirm = () => { delete r.confirmedBy; delete r.confirmedAt; };
    const GONE = `${r.requirementId} is no longer in the project, so its rule cannot be confirmed. Dismiss it.`; let detail = '';
    if (b.action === 'confirm') {
      if (!statement) return ctx.fail(res, 'conflict', GONE);
      // the screen sends the wording the person was looking at, so nobody confirms a sentence they never saw
      if (typeof b.statement === 'string' && b.statement !== statement) return ctx.fail(res, 'conflict', `${r.requirementId} was reworded while you were looking at it. Read the new wording, then confirm.`);
      confirm(); detail = 'Confirmed';
    } else if (b.action === 'dismiss') { r.status = 'dismissed'; unconfirm(); detail = 'Dismissed'; }
    else if (b.action === 'reopen') { r.status = 'proposed'; unconfirm(); detail = 'Reopened'; }
    else if (b.action === 'edit') {
      const fields = fieldsOf(stored); const when = readConditions(b.when, fields); if (typeof when === 'string') return ctx.fail(res, 'invalid', when);
      const outcome = readOutcome(b.outcome); if (!outcome) return ctx.fail(res, 'invalid', 'Choose accept, reject or manual review.');
      if (b.note !== undefined && typeof b.note !== 'string') return ctx.fail(res, 'invalid', 'Type the note as text.');
      if (when.some((c) => fields.find((f) => f.key === c.field)!.scope !== r.scope)) return ctx.fail(res, 'invalid', r.scope === 'file' ? 'This rule is about a whole file, so it cannot test a value of one member.' : 'This rule is about one member, so it cannot test a value of the whole file.');
      if (b.confirm === true && !statement) return ctx.fail(res, 'conflict', GONE);
      r.fields = defsFor(when, fields, r.fields); r.when = when; r.outcome = outcome; r.origin = 'person'; r.status = 'proposed'; unconfirm(); if (statement) r.statement = statement;
      const note = typeof b.note === 'string' ? b.note.replace(/\s+/g, ' ').trim().slice(0, 400) : r.note; if (note) r.note = note; else delete r.note;
      if (b.confirm === true) confirm();
      detail = b.confirm === true ? 'Edited and confirmed' : 'Edited';
    } else return ctx.fail(res, 'invalid', 'Choose what to do with the rule: confirm, dismiss, reopen or edit.');
    store.saveRule(r);
    audit(req, p.id, `ruleplay.${b.action as string}`, r.id, `${detail}: ${ruleSentence(r, fieldsOf([{ ...r, status: 'proposed' }]))}`);
    res.json(playground(ctx, p, store));
  }));

  app.post(`${base}/cases`, write, on((req, res, store, p) => {
    const b = (req.body ?? {}) as { member?: unknown; note?: unknown; auto?: unknown }; const view = playground(ctx, p, store);
    if (view.state !== 'ready') return ctx.fail(res, 'conflict', 'Draft the rules first, then save a member.');
    const member = readMember(b.member, view.fields); if (typeof member === 'string') return ctx.fail(res, 'invalid', member);
    if (b.note !== undefined && typeof b.note !== 'string') return ctx.fail(res, 'invalid', 'Type the note as text.');
    const note = typeof b.note === 'string' ? b.note.replace(/\s+/g, ' ').trim().slice(0, 400) : ''; const auto = b.auto === true; const d = describe(member, view.fields, view.rules);
    if (auto && !d.conflicts.length) return ctx.fail(res, 'conflict', 'The confirmed rules do not disagree about this member, so nothing was saved.');
    const make = (key: string, conflict: boolean, explanation?: string): StoredCase => ({ id: randomUUID(), key, member, outcome: d.outcome, conflict, fired: d.fired, ...(explanation ? { explanation } : {}), savedBy: roleWord(ctx.user(req).role), savedAt: new Date().toISOString(), auto, ...(note ? { note } : {}) });
    const list = d.conflicts.length ? d.conflicts.map((c) => make(c.key, true, c.sentence)) : [make(memberKey(member), false)]; let added = 0;
    ctx.repo.transaction(() => { for (const c of list) {
      const r = store.addCase(c); const stale = !r.added && c.conflict && !view.cases.find((x) => x.id === r.saved.id)?.stillHolds;
      // the same two rules disagree again after an edit: the saved member moves to where they disagree now
      if (stale) store.updateCase({ ...c, id: r.saved.id, ...(r.saved.questionId ? { questionId: r.saved.questionId } : {}) });
      if (r.added || stale) { added++; audit(req, p.id, 'ruleplay.case-save', c.id, c.conflict ? `Saved a conflict case: ${c.explanation}` : `Saved a made-up member: ${d.outcome}.`); }
    } });
    res.status(added ? 201 : 200).json({ added, playground: playground(ctx, p, store) });
  }));

  app.delete(`${base}/cases/:id`, write, on((req, res, store, p) => {
    const id = String(req.params.id); if (!store.removeCase(id)) return ctx.fail(res, 'not-found', 'That saved member is already gone.');
    audit(req, p.id, 'ruleplay.case-delete', id, 'Deleted a saved member.');
    res.json(playground(ctx, p, store));
  }));

  /** A conflict case becomes an open question at the quality gate, raised by both requirements. */
  app.post(`${base}/cases/:id/question`, write, on((req, res, store, p) => {
    const c = store.cases().find((x) => x.id === req.params.id); if (!c) return ctx.fail(res, 'not-found', 'That saved member is already gone.');
    if (!c.conflict) return ctx.fail(res, 'invalid', 'Only a conflict can be raised as a question.');
    const old = c.questionId && ctx.repo.node(p.id, c.questionId); if (old && old.status !== 'retired') return ctx.fail(res, 'conflict', `This conflict is already raised as ${c.questionId}.`);
    const view = playground(ctx, p, store); const [a, b] = c.key.split('|').map((id) => view.rules.find((r) => r.id === id));
    if (!a || !b || !view.cases.find((x) => x.id === c.id)?.stillHolds) return ctx.fail(res, 'conflict', 'The rules have changed and no longer disagree about this member, so there is nothing to ask.');
    // addressed to whoever the quality gate already asks about these requirements
    const raised = ctx.repo.edges(p.id, { type: 'raises' }).filter((e) => e.from === a.requirementId || e.from === b.requirementId).map((e) => ctx.repo.node<QuestionData>(p.id, e.to)).find((q) => q?.kind === 'question' && q.status !== 'retired' && q.data.addressedTo);
    const question = conflictQuestion(a, b, view.fields).slice(0, 1500); const u = ctx.user(req); let id = '';
    ctx.repo.transaction(() => {
      const data: QuestionData = { question, addressedTo: raised?.data.readdressedTo ?? raised?.data.addressedTo ?? 'Business owner', why: 'Found in the rule playground: one made-up member gets two different answers.', blocking: false };
      const q = ctx.repo.createNode<QuestionData>(p.id, { kind: 'question', title: question.slice(0, 200), stage: 'quality', origin: 'human', confidence: 'high', assumption: false, data, citations: [a, b].flatMap((r) => r.sources.slice(0, 1).map((s) => ({ sentenceId: s.sentenceId }))) }, u.displayName);
      ctx.repo.updateNode<QuestionData>(p.id, q.id, { data }, u.displayName, { human: true }); // a person's question: running the quality gate again keeps it
      id = q.id; for (const r of [a.requirementId, b.requirementId]) ctx.repo.addEdge(p.id, r, id, 'raises');
      store.updateCase({ ...c, questionId: id });
    });
    audit(req, p.id, 'node.create', id, `question from the rule playground (${a.requirementId} and ${b.requirementId}), 2 links`);
    ctx.emit('graph.changed', { projectId: p.id, ids: [id, a.requirementId, b.requirementId], by: u.displayName });
    res.status(201).json({ questionId: id, playground: playground(ctx, p, store) });
  }));

  app.post(`${base}/find-trouble`, any, on((_req, res, store, p) => { const v = playground(ctx, p, store); res.json(findTrouble(v.fields, v.rules)); }));
}
