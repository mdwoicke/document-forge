// Plan > Who waits on whom (shared/waitmap.ts). Any signed-in role reads it and exports it; a reviewer, author or admin
// decides about links, acknowledges alerts and reads dates from Jira; an author or admin saves the baseline. Every change
// is audited with ids, dates and counts only: reasons, notes and the names of parties and deliveries are words a person
// typed, and stay out of the audit log. No model is called, nothing is written to Jira and nothing is sent.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { REVIEW, WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import type { JiraReadAnswer, LinkRule, MapLink, WaitMap } from '../../../shared/waitmap.ts';
import { loadGraph } from '../docs/graph.ts';
import { JiraError, type ClientOverrides } from '../jira/client.ts';
import { listBaselines, saveBaseline } from '../waitmap/baseline.ts';
import { waitMapCsv } from '../waitmap/export.ts';
import { readJiraDates } from '../waitmap/jira-due.ts';
import { currentAlerts, currentWaitMap, forgetWaitMap, keepWaitMap } from '../waitmap/cache.ts';
import { buildState, buildWaitMap, type State } from '../waitmap/model.ts';
import { hasWord, looksLikePerson, maskDeep, nameGuard, partyOf, plain, shortHash, visible } from '../waitmap/parties.ts';
import { isRealDate, listed, reach } from '../waitmap/seed.ts';
import { ensureWaitMapTables, forgetLink, linkRows, saveAck, saveDeliveryDate, saveLink } from '../waitmap/store.ts';

const SUGGESTING: LinkRule[] = ['component-order', 'interface-party', 'requirement-reference'];
const id = z.string().trim().min(1).max(200);
const why = z.string().trim().min(1).max(500);
const date = z.string().refine((d) => isRealDate(d) && d >= '2000-01-01' && d <= '2100-12-31');
/** A name as it can be seen: at least one letter or digit, nothing invisible kept. */
const name = (max: number) => z.string().refine(hasWord).transform(visible).pipe(z.string().min(2).max(max));
const note = z.string().trim().max(500).optional();
const BaselineBody = z.object({ note }).strict();
const LinkBody = z.object({ action: z.enum(['confirm', 'dismiss', 'reopen', 'remove']), linkId: id, reason: z.string().trim().max(500).optional() }).strict();
const AddBody = z.object({
  waiting: id, reason: why,
  on: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('story'), id }).strict(),
    z.object({ kind: z.literal('party'), name: name(80) }).strict(),
    z.object({ kind: z.literal('delivery'), label: name(160), party: z.union([z.string().regex(/^\s*$/).transform(() => undefined), name(80)]).optional(), date }).strict(),
  ]),
}).strict();
const DateBody = z.object({ date, reason: why }).strict();
const BulkBody = z.object({ rule: z.enum(SUGGESTING as [LinkRule, ...LinkRule[]]), on: id }).strict();
const AckBody = z.object({ key: id, fingerprint: z.string().min(1).max(64), note }).strict();

const NO_LINK = 'That link is not on the map any more. Reload the page.';
const NOT_A_PERSON = 'Name an organisation, a system or a role, never a person. If this is an organisation, write "the" in front of its name.';

/** Test hook: lets tests answer for Jira without touching the request path. */
export const waitMapJira: ClientOverrides = {};

/** Where a link that is not a suggestion is changed. */
const where = (l: MapLink): string => (l.rule === 'depends-on' ? 'It is a dependency in the backlog: change it on the Backlog screen.'
  : l.rule === 'question-hold' ? 'It goes when the question is answered.'
    : l.rule === 'obligation' ? 'It comes from a requirement: change the requirement.' : 'It comes from the RAID log or a source document: change it there.');

export const register: Register = (app, ctx: Ctx) => {
  ensureWaitMapTables(ctx.db);
  const json = express.json({ limit: '64kb' });
  const any = ctx.requireRole();
  const decide = ctx.requireRole(...REVIEW);
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/wait-map';

  const audit = (req: Request, p: Project, action: string, target: string, detail: string): void => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: `waitmap.${action}`, target, detail });
  };
  const changed = (p: Project) => { forgetWaitMap(ctx.db, p.id); ctx.emit('graph.changed', { projectId: p.id, source: 'waitmap' }); };
  /** A decision here never changes the graph or the plan, so what was loaded to check it also gives the answer. */
  const answer = (res: Response, p: Project, st: State, wrote = true, more: Pick<WaitMap, 'bulk'> = {}): void => {
    if (!wrote) { res.json(currentWaitMap(ctx, p.id, new Date())); return; }
    changed(p);
    const now = new Date();
    const map = buildWaitMap(ctx, p.id, now, buildState(ctx, p.id, st.loaded));
    keepWaitMap(ctx, p.id, map, now);
    res.json({ ...map, ...more });
  };
  const saveDecision = (p: Project, st: State, l: MapLink, state: 'confirmed' | 'dismissed', req: Request, reason?: string): void => {
    const kind = st.items.find((i) => i.id === l.on)!.kind;
    saveLink(ctx.db, p.id, { linkId: l.id, state, origin: 'rules', waiting: l.waiting, onKind: kind, onId: l.on, evidenceHash: st.hashes.get(l.id)!, ...(reason ? { reason } : {}) }, ctx.user(req));
  };

  // ---------- reads ----------
  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(currentWaitMap(ctx, p.id, new Date()));
  }));

  app.get(`${base}/alerts`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(currentAlerts(ctx, p.id, new Date()));
  }));

  app.get(`${base}/baselines`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const list = listBaselines(ctx.db, p.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json(list.some((b) => b.note) ? maskDeep(list, nameGuard(loadGraph(ctx, p.id), ctx.db)) : list);
  }));

  app.get(`${base}/export.csv`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const m = currentWaitMap(ctx, p.id, new Date());
    audit(req, p, 'export', p.key, `${m.links.length} links exported.`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${p.key.replace(/[^\w-]/g, '')}-who-waits-on-whom-${m.today}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(waitMapCsv(m));
  }));

  // ---------- the baseline ----------
  app.post(`${base}/baselines`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    // a body of another type is not read, so its note would be lost without a word
    if (req.body === undefined && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0)) return ctx.fail(res, 'invalid', 'Send the note as JSON, such as { "note": "..." }, with the content type application/json. Nothing was saved.');
    const body = BaselineBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'A note is optional and at most 500 characters.');
    const st = buildState(ctx, p.id);
    const s = st.snapshot;
    if (!s.plan.sprints.length) return ctx.fail(res, 'conflict', 'There is no sprint forecast yet, so there is nothing to save. Generate and estimate the backlog first.');
    const words = body.data.note || undefined;
    ctx.repo.transaction(() => {
      const b = saveBaseline(ctx.db, p.id, s, ctx.user(req), words);
      audit(req, p, 'baseline-save', b.id, `Plan saved as the baseline: ${Object.keys(s.stories).length} stories, ${s.plan.sprints.length} sprints, ${Object.keys(s.deliveries).length} dated deliveries, ${s.links.length} links, go-live ${s.plan.goLive}.${words ? ` Note of ${words.length} characters.` : ''}`);
    });
    answer(res, p, st);
  }));

  // ---------- decisions on links ----------
  app.post(`${base}/links`, decide, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = LinkBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "action": "confirm" | "dismiss" | "reopen" | "remove", "linkId": "..." }. A reason is at most 500 characters.');
    const { action, linkId, reason } = body.data;
    const st = buildState(ctx, p.id);
    // a link told on another link of the same two stories can still be taken back
    const l = [...st.links, ...st.folded].find((x) => x.id === linkId);
    if (!l) return ctx.fail(res, 'not-found', NO_LINK);
    if (action === 'remove') {
      if (l.rule !== 'person') return ctx.fail(res, 'conflict', `Only a link a person added can be removed here. ${l.basis === 'suggested' ? 'Dismiss this suggestion instead.' : where(l)}`);
      ctx.repo.transaction(() => { forgetLink(ctx.db, p.id, l.id); audit(req, p, 'link-remove', l.id, 'A link a person added was removed.'); });
      return answer(res, p, st);
    }
    if (l.basis !== 'suggested') return ctx.fail(res, 'conflict', l.rule === 'person' ? 'A person added this link, so there is nothing to decide. Remove it if it is wrong.' : `This link is not a suggestion. ${where(l)}`);
    if (action === 'reopen') {
      if (!l.decided) return ctx.fail(res, 'conflict', 'This suggestion is already waiting for a decision.');
      const was = l.decided.action === 'confirm' ? 'confirmed' : 'dismissed';
      ctx.repo.transaction(() => { forgetLink(ctx.db, p.id, l.id); audit(req, p, 'link-reopen', l.id, `Put back to suggested (it was ${was}).`); });
      return answer(res, p, st);
    }
    if (action === 'dismiss' && !reason) return ctx.fail(res, 'invalid', 'Give a short reason for dismissing it.');
    // asked for what it already is: who decided and when stay as they were, and nothing is audited
    if (l.state === (action === 'confirm' ? 'counted' : 'dismissed')) return answer(res, p, st, false);
    if (action === 'confirm' && reach(st.links.filter((x) => x.state === 'counted'))(l.on, l.waiting)) return ctx.fail(res, 'conflict', `${l.on} already waits on ${l.waiting}, directly or through other stories, so confirming this would make a circle.`);
    ctx.repo.transaction(() => {
      saveDecision(p, st, l, action === 'confirm' ? 'confirmed' : 'dismissed', req, reason);
      audit(req, p, `link-${action}`, l.id, `${action === 'confirm' ? 'Suggestion confirmed' : 'Suggestion dismissed'}${reason ? `, with a reason of ${reason.length} characters` : ''}.`);
    });
    answer(res, p, st);
  }));

  app.post(`${base}/links/bulk-confirm`, decide, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = BulkBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "rule": "interface-party", "on": "..." }: one rule and the one item the stories wait on.');
    const st = buildState(ctx, p.id);
    // a suggestion whose text changed after a decision is read one by one, never swept up
    const asked = st.links.filter((l) => l.rule === body.data.rule && l.on === body.data.on && l.state === 'suggested' && !l.recheck);
    if (!asked.length) return ctx.fail(res, 'conflict', 'There is nothing to confirm in one go there. Reload the page.');
    // one after the other, as if each was confirmed alone: a link confirmed here can close a circle for the next
    const links = st.links.filter((l) => l.state === 'counted');
    const todo: MapLink[] = []; const circle: MapLink[] = [];
    for (const l of asked) if (reach(links)(l.on, l.waiting)) circle.push(l); else { todo.push(l); links.push(l); }
    if (!todo.length) return ctx.fail(res, 'conflict', `Nothing was confirmed: ${circle.length === 1 ? 'the suggestion' : `each of the ${circle.length} suggestions`} there would make a circle, because ${body.data.on} already waits on ${listed(circle.map((l) => l.waiting))}, directly or through other stories.`);
    ctx.repo.transaction(() => {
      for (const l of todo) saveDecision(p, st, l, 'confirmed', req);
      audit(req, p, 'bulk-confirm', `${body.data.rule}>${body.data.on}`, `${todo.length} ${todo.length === 1 ? 'suggestion' : 'suggestions'} confirmed in one go.${circle.length ? ` ${circle.length} left out, because ${circle.length === 1 ? 'it' : 'they'} would make a circle.` : ''}`);
    });
    answer(res, p, st, true, { bulk: {
      confirmed: todo.length, skipped: circle.length,
      message: `${todo.length} ${todo.length === 1 ? 'suggestion' : 'suggestions'} confirmed.${circle.length ? ` ${circle.length} left as ${circle.length === 1 ? 'a suggestion' : 'suggestions'}, because confirming ${circle.length === 1 ? 'it' : 'them'} would make a circle: ${listed(circle.map((l) => l.waiting))}.` : ''}`,
    } });
  }));

  app.post(`${base}/links/add`, decide, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = AddBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Say which story waits, what it waits on (a story, a party with a name of 2 to 80 characters, or a delivery with a label and a real date from 2000 to 2100) and why, in at most 500 characters. A name needs at least one letter or digit.');
    const { waiting, on, reason } = body.data;
    const st = buildState(ctx, p.id);
    const g = st.loaded.g;
    const story = (x: string) => st.items.some((i) => i.id === x && i.kind === 'story');
    if (!story(waiting)) return ctx.fail(res, 'not-found', `${waiting} is not a story in this backlog.`);
    let target: { onKind: 'story' | 'party' | 'delivery'; onId: string; onLabel?: string; onParty?: string; onDate?: string };
    if (on.kind === 'story') {
      if (!story(on.id)) return ctx.fail(res, 'not-found', `${on.id} is not a story in this backlog.`);
      if (on.id === waiting) return ctx.fail(res, 'invalid', 'A story cannot wait on itself.');
      if (reach(st.links.filter((l) => l.state === 'counted'))(on.id, waiting)) return ctx.fail(res, 'conflict', `${on.id} already waits on ${waiting}, directly or through other stories, so this link would make a circle.`);
      target = { onKind: 'story', onId: on.id };
    } else if (on.kind === 'party') {
      const q = partyOf(g, on.name);
      if (looksLikePerson(g, st.guard, on.name) || q.kind === 'not-named') return ctx.fail(res, 'invalid', NOT_A_PERSON);
      target = { onKind: 'party', onId: q.id, onLabel: q.name };
    } else {
      if (on.party && looksLikePerson(g, st.guard, on.party)) return ctx.fail(res, 'invalid', NOT_A_PERSON);
      const q = on.party ? partyOf(g, on.party) : undefined;
      const named = q && q.kind !== 'not-named' ? q.name : undefined;
      // the id holds no words: it goes into the audit log
      const onId = `delivery:p-${shortHash(`${plain(on.label) || on.label}|${named ? plain(named) : ''}`)}`;
      const had = linkRows(ctx.db, p.id).find((r) => r.origin === 'person' && r.onId === onId);
      if (had && had.onDate !== on.date) return ctx.fail(res, 'conflict', `That delivery is already on the map with the date ${had.onDate}. Add the link with that date, then change the date of the delivery.`);
      target = { onKind: 'delivery', onId, onLabel: had?.onLabel ?? on.label, ...(named ? { onParty: named } : {}), onDate: on.date };
    }
    const there = st.links.find((l) => l.waiting === waiting && l.on === target.onId && l.state !== 'dismissed');
    if (there) return ctx.fail(res, 'conflict', there.state === 'suggested' ? `This link is already suggested for ${waiting}. Confirm the suggestion instead.` : `${waiting} already waits on it on this map.`);
    const linkId = `person:${waiting}>${target.onId}`;
    ctx.repo.transaction(() => {
      saveLink(ctx.db, p.id, { linkId, waiting, reason, state: 'confirmed', origin: 'person', ...target }, ctx.user(req));
      audit(req, p, 'link-add', linkId, `Link added: ${waiting} waits on a ${target.onKind}${target.onKind === 'story' ? ` (${target.onId})` : ''}${target.onDate ? ` dated ${target.onDate}` : ''}. Reason of ${reason.length} characters.`);
    });
    answer(res, p, st);
  }));

  app.put(`${base}/links/:id/date`, decide, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = DateBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send a real date from 2000 to 2100 (such as 2027-02-05) and a short reason for the change.');
    const st = buildState(ctx, p.id);
    const l = st.links.find((x) => x.id === String(req.params.id));
    if (!l) return ctx.fail(res, 'not-found', NO_LINK);
    const d = st.items.find((i) => i.id === l.on)!;
    if (l.rule !== 'person' || d.kind !== 'delivery') return ctx.fail(res, 'conflict', `Only the date of a delivery a person added can be changed here.${l.rule === 'person' ? '' : ` ${where(l)}`}`);
    const was = d.date!;
    if (was === body.data.date) return ctx.fail(res, 'conflict', `The date is already ${was}.`);
    ctx.repo.transaction(() => {
      saveDeliveryDate(ctx.db, p.id, d.id, body.data.date, was, body.data.reason, ctx.user(req));
      audit(req, p, 'delivery-date', d.id, `Date changed from ${was} to ${body.data.date}. Reason of ${body.data.reason.length} characters.`);
    });
    answer(res, p, st);
  }));

  // ---------- alerts ----------
  app.post(`${base}/alerts/ack`, decide, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = AckBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send the "key" and the "fingerprint" of the alert. A note is optional and at most 500 characters.');
    const { key, fingerprint } = body.data;
    const st = buildState(ctx, p.id);
    const a = buildWaitMap(ctx, p.id, new Date(), st).alerts.find((x) => x.key === key);
    if (!a) return ctx.fail(res, 'not-found', 'That alert is not there any more. Reload the page.');
    if (a.fingerprint !== fingerprint) return ctx.fail(res, 'conflict', 'It moved again after you opened this page. Reload the page and read the new alert first.');
    if (a.ack) return answer(res, p, st, false);
    const words = body.data.note || undefined;
    ctx.repo.transaction(() => {
      saveAck(ctx.db, p.id, { key, fingerprint, ...(words ? { note: words } : {}) }, ctx.user(req));
      audit(req, p, 'alert-ack', key, `Alert acknowledged${words ? `, with a note of ${words.length} characters` : ''}.`);
    });
    answer(res, p, st);
  }));

  // ---------- Jira ----------
  app.post(`${base}/jira/read`, decide, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    try {
      const r = await readJiraDates(ctx, p.id, waitMapJira);
      audit(req, p, 'jira-read', p.key, `Read dates and status: ${r.asked} linked stories, ${r.withStatus} with a status, ${r.done} done, ${r.withDue} with a due date.`);
      changed(p);
      const out: JiraReadAnswer = { message: r.message, map: currentWaitMap(ctx, p.id, new Date()) };
      res.json(out);
    } catch (e) {
      if (!(e instanceof JiraError)) throw e;
      audit(req, p, 'jira-read', p.key, `Failed (${e.code}). Nothing was changed.`);
      ctx.fail(res, e.code === 'jira-unreachable' ? 'jira-unreachable' : 'invalid', `${e.message} Nothing was changed here.`);
    }
  }));
};

export default register;
