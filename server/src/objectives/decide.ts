// What a person can do to an objective or a link. Every change is checked against the report as it is now, stored with
// the role and the date, and audited with ids, counts and the person's own reason, never the words of the documents.
import type { Ctx } from '../context.ts';
import type { User } from '../../../shared/types.ts';
import type { AddObjectiveBody, DecideBody, LinkBody, Objective } from '../../../shared/objectives.ts';
import { isRef, keyFromRef, keyFromText, normalise, wordingHash } from './find.ts';
import { buildReport } from './report.ts';
import { deciderOf, forgetLink, forgetObjective, linkRows, saveLink, saveObjective } from './store.ts';

export class ObjectiveError extends Error {
  code: 'not-found' | 'invalid' | 'conflict';
  constructor(code: ObjectiveError['code'], message: string) { super(message); this.name = 'ObjectiveError'; this.code = code; }
}

const flat = (s?: string) => (s ?? '').trim().replace(/\s+/g, ' ');
/** The person's reason in the audit detail, cut as for a removal (routes/core.ts). */
const because = (reason?: string) => (flat(reason) ? ` Reason: ${flat(reason).slice(0, 200)}` : '');
const why = (reason?: string) => (flat(reason) ? { reason: flat(reason) } : {});

function audit(ctx: Ctx, projectId: string, u: User, action: string, target: string, detail: string): void {
  ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target, detail });
}
function objectiveOf(ctx: Ctx, projectId: string, key: string): Objective {
  const o = buildReport(ctx, projectId).objectives.find((x) => x.key === key);
  if (!o) throw new ObjectiveError('not-found', `There is no objective ${key} in this project.`);
  return o;
}

export function addObjective(ctx: Ctx, projectId: string, u: User, body: AddObjectiveBody): string {
  const text = flat(body.text), measure = flat(body.measure), ref = flat(body.sourceRef);
  if (text.split(' ').length < 2) throw new ObjectiveError('invalid', 'Write the objective in a few words.');
  if (ref && !isRef(ref)) throw new ObjectiveError('invalid', 'An id is letters and a number, such as OBJ-6. Leave it empty if the objective has none.');
  const key = ref ? keyFromRef(ref) : keyFromText(text);
  const known = buildReport(ctx, projectId).objectives;
  const twin = known.find((o) => normalise(o.text) === normalise(text));
  if (twin) throw new ObjectiveError('conflict', `This is already in the list as ${twin.sourceRef ?? `"${twin.text}"`}${twin.state === 'dismissed' ? ', which was dismissed. Reopen it instead' : ''}.`);
  if (known.some((o) => o.key === key)) throw new ObjectiveError('conflict', ref ? `${ref} is already in the list. Use another id, or leave it empty.` : 'This objective is already in the list.');
  saveObjective(ctx.db, projectId, {
    key, ...(ref ? { sourceRef: ref } : {}), text, ...(measure ? { measure } : {}), state: 'confirmed', origin: 'person', textHash: wordingHash(text, measure || undefined),
  }, deciderOf(u), new Date().toISOString());
  audit(ctx, projectId, u, 'objectives.add', key, 'Added an objective by hand.');
  return key;
}

const DONE = { confirm: 'Confirmed as a business objective.', dismiss: 'Dismissed: not a business objective.', reopen: 'Reopened: waiting for a decision again.' } as const;

export function decideObjective(ctx: Ctx, projectId: string, u: User, key: string, body: DecideBody): void {
  const o = objectiveOf(ctx, projectId, key);
  const reworded = !!o.changed;
  if (body.action === 'reopen' && o.state === 'suggested') throw new ObjectiveError('conflict', `${key} is already waiting for a decision.`);
  if (body.action === 'confirm' && o.state === 'confirmed' && !reworded) throw new ObjectiveError('conflict', `${key} is already confirmed.`);
  if (body.action === 'dismiss' && o.state === 'dismissed') throw new ObjectiveError('conflict', `${key} is already dismissed.`);
  if (body.action === 'dismiss' && o.origin === 'document' && !flat(body.reason)) throw new ObjectiveError('invalid', `${key} was found in the documents. Say why it is not a business objective.`);
  if (body.action === 'reopen' && o.origin === 'document' && !o.notFound) {
    // found again on every read, so nothing needs to be kept
    forgetObjective(ctx.db, projectId, key);
  } else {
    saveObjective(ctx.db, projectId, {
      key, ...(o.sourceRef ? { sourceRef: o.sourceRef } : {}), text: o.text, ...(o.measure ? { measure: o.measure } : {}), ...(o.source ? { sentenceId: o.source.sentenceId } : {}),
      state: body.action === 'confirm' ? 'confirmed' : body.action === 'dismiss' ? 'dismissed' : 'suggested', origin: o.origin, textHash: wordingHash(o.text, o.measure), ...why(body.reason),
    }, deciderOf(u), new Date().toISOString());
  }
  audit(ctx, projectId, u, `objectives.${body.action}`, key, body.action === 'confirm' && reworded && o.state === 'confirmed' ? 'Confirmed again with its new wording.' : `${DONE[body.action]}${body.action === 'dismiss' ? because(body.reason) : ''}`);
}

/** Links are decided on a confirmed objective only: until then nobody has said it is one. */
function linkable(ctx: Ctx, projectId: string, key: string): Objective {
  const o = objectiveOf(ctx, projectId, key);
  if (o.state !== 'confirmed') throw new ObjectiveError('conflict', `${key} is not a confirmed objective, so requirements cannot be tied to it yet. An author or an admin can confirm it.`);
  return o;
}

export function decideLink(ctx: Ctx, projectId: string, u: User, key: string, body: LinkBody): void {
  const o = linkable(ctx, projectId, key);
  const reqId = body.reqId.trim().toUpperCase();
  const now = o.links.find((l) => l.reqId === reqId);
  const at = new Date().toISOString();
  const target = `${key}:${reqId}`;
  const by = deciderOf(u);
  switch (body.action) {
    case 'confirm':
      if (now?.state !== 'suggested' && now?.state !== 'dismissed') throw new ObjectiveError('conflict', now ? `${reqId} is already tied to ${key}, or was removed from it.` : `${reqId} is not suggested for ${key}. Add it by its id instead.`);
      saveLink(ctx.db, projectId, { key, reqId, state: 'confirmed', origin: 'suggested', ...why(body.reason) }, by, at);
      return audit(ctx, projectId, u, 'objectives.link-confirm', target, `Confirmed that ${reqId} serves ${key}.`);
    case 'dismiss':
      if (now?.state !== 'suggested') throw new ObjectiveError('conflict', `${reqId} is not waiting as a suggestion for ${key}.`);
      saveLink(ctx.db, projectId, { key, reqId, state: 'dismissed', origin: 'suggested', ...why(body.reason) }, by, at);
      return audit(ctx, projectId, u, 'objectives.link-dismiss', target, `Dismissed the suggestion that ${reqId} serves ${key}.`);
    case 'remove': {
      if (now?.state !== 'stated' && now?.state !== 'confirmed') throw new ObjectiveError('conflict', `${reqId} is not tied to ${key}.`);
      if (now.state === 'stated' && !flat(body.reason)) throw new ObjectiveError('invalid', 'The source states this link. Say why it should not count.');
      const before = linkRows(ctx.db, projectId).find((l) => l.key === key && l.reqId === reqId);
      saveLink(ctx.db, projectId, { key, reqId, state: 'removed', origin: now.state === 'stated' ? 'stated' : before?.origin ?? 'person', ...why(body.reason) }, by, at);
      return audit(ctx, projectId, u, 'objectives.link-remove', target, `Removed the link between ${reqId} and ${key}${now.state === 'stated' ? ', which the source states' : ''}.${because(body.reason)}`);
    }
    case 'add': {
      if (now?.state === 'stated' || now?.state === 'confirmed') throw new ObjectiveError('conflict', `${reqId} is already tied to ${key}.`);
      const r = ctx.repo.node<{ priority?: string }>(projectId, reqId);
      if (!r || r.kind !== 'requirement' || r.status === 'retired') throw new ObjectiveError('not-found', `There is no requirement ${reqId} in this project.`);
      if (r.data?.priority === 'wont') throw new ObjectiveError('invalid', `${reqId} is a Won't have for this release, so it is not counted towards an objective.`);
      const before = linkRows(ctx.db, projectId).find((l) => l.key === key && l.reqId === reqId);
      // putting back a link the source states needs no decision: the source holds it again
      if (before?.state === 'removed' && before.origin === 'stated') forgetLink(ctx.db, projectId, key, reqId);
      else saveLink(ctx.db, projectId, { key, reqId, state: 'confirmed', origin: 'person', ...why(body.reason) }, by, at);
      return audit(ctx, projectId, u, 'objectives.link-add', target, `Tied ${reqId} to ${key} by hand.`);
    }
  }
}

/** Confirms the strong suggestions; with `reqIds`, only those the person was looking at. A weak one is confirmed by itself. Returns how many. */
export function bulkConfirm(ctx: Ctx, projectId: string, u: User, key: string, reqIds?: string[]): number {
  const o = linkable(ctx, projectId, key);
  const want = reqIds && new Set(reqIds.map((r) => r.toUpperCase()));
  const list = o.links.filter((l) => l.state === 'suggested' && l.strength === 'strong' && (!want || want.has(l.reqId)));
  if (!list.length) throw new ObjectiveError('conflict', `No strong match is waiting for ${key}. Confirm weak ones one by one.`);
  const at = new Date().toISOString();
  ctx.repo.transaction(() => { for (const l of list) saveLink(ctx.db, projectId, { key, reqId: l.reqId, state: 'confirmed', origin: 'suggested' }, deciderOf(u), at); });
  audit(ctx, projectId, u, 'objectives.bulk-confirm', key, `Confirmed ${list.length} suggested ${list.length === 1 ? 'link' : 'links'}: ${list.map((l) => l.reqId).join(', ')}.`);
  return list.length;
}
