// Scope trading desk API (contract in shared/tradedesk.ts). Everyone signed in can read the desk and try a draft against
// the planner. A trade is recorded, withdrawn and applied by an author or an admin, and agreed by a reviewer too. The
// server works out the odds and the counts itself: it takes only the requirement ids, the date and the note from the browser.
import type { Express, Request, Response } from 'express';
import type { Ctx } from '../context.ts';
import { REVIEW, WRITE } from '../context.ts';
import type { Project, User } from '../../../shared/types.ts';
import { byId, count, crossing, indexDesk, longDay, MAX_NOTE, oddsModel, percentWords, positionOf, sprintsBy, tradeProblem, type Desk, type Trade, type TradeSaved } from '../../../shared/tradedesk.ts';
import { loadGraph } from '../docs/graph.ts';
import { buildPlan } from '../plan/planner.ts';
import { buildDesk, planWith } from '../tradedesk/desk.ts';
import { ensureTradeTables, tradeStore, type TradeStore } from '../tradedesk/store.ts';

const GONE = 'That trade is not in this project.';
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const idsOf = (v: unknown): string[] | undefined => (Array.isArray(v) && v.length <= 5000 && v.every((x) => typeof x === 'string') ? [...new Set(v as string[])].sort(byId) : undefined);

export function register(app: Express, ctx: Ctx): void {
  ensureTradeTables(ctx.db);
  const any = ctx.requireRole(); const write = ctx.requireRole(...WRITE); const review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/tradedesk';

  const inProject = (fn: (req: Request, res: Response, p: Project, u: User) => unknown) => ctx.h((req, res) => {
    const p = ctx.project(req, res);
    return p && fn(req, res, p, ctx.user(req));
  });
  /** A route about one trade: finds it, runs `fn` in one transaction, writes the audit line it returns and answers with the new desk. */
  const onTrade = (action: string, fn: (t: Trade, store: TradeStore, p: Project, u: User) => { refuse: string } | { did: string }) => inProject((req, res, p, u) => {
    const store = tradeStore(ctx.db, p.id);
    const id = String(req.params.id);
    const t = store.get(id, u.id);
    if (!t) return ctx.fail(res, 'not-found', GONE);
    const out = ctx.repo.transaction(() => {
      const r = fn(t, store, p, u);
      if ('did' in r) ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action, target: `Trade ${t.number}`, detail: r.did });
      return r;
    });
    if ('refuse' in out) return ctx.fail(res, 'conflict', out.refuse);
    res.json({ trade: store.get(id, u.id)!, desk: buildDesk(ctx, p.id, u.id) } satisfies TradeSaved);
  });
  /** Place every story again, as the Plan screen's own settings do, so the sprints on the stories agree with the plan. */
  const replan = (p: Project, u: User) => {
    ctx.repo.updateProject(p.id, {}); // the project changed: views kept in memory are worked out again
    buildPlan(ctx, p.id, u.id);
  };
  const changed = (p: Project) => ctx.emit('graph.changed', { projectId: p.id, source: 'tradedesk' });

  app.get(base, any, inProject((_req, res, p, u) => { res.json(buildDesk(ctx, p.id, u.id) satisfies Desk); }));

  app.post(`${base}/check`, any, inProject((req, res, p) => {
    const moved = idsOf((req.body as { moved?: unknown } | undefined)?.moved);
    if (!moved) return ctx.fail(res, 'invalid', 'Send the requirements that are after go-live.');
    const g = loadGraph(ctx, p.id);
    const ix = indexDesk(buildDesk(ctx, p.id, undefined, g));
    res.json(planWith(g, crossing(ix, new Set(moved))));
  }));

  app.post(`${base}/trades`, write, inProject((req, res, p, u) => {
    const b = (req.body ?? {}) as { moved?: unknown; date?: unknown; note?: unknown };
    const moved = idsOf(b.moved);
    if (!moved) return ctx.fail(res, 'invalid', 'Send the requirements to move after go-live.');
    if (!isDay(b.date)) return ctx.fail(res, 'invalid', 'Choose the date this trade is for.');
    if (b.note !== undefined && typeof b.note !== 'string') return ctx.fail(res, 'invalid', 'The note must be text.');
    const note = ((b.note as string | undefined) ?? '').trim();
    if (note.length > MAX_NOTE) return ctx.fail(res, 'invalid', `The note is ${note.length} characters long. Shorten it to ${MAX_NOTE} or fewer.`);
    const g = loadGraph(ctx, p.id);
    const desk = buildDesk(ctx, p.id, u.id, g);
    const ix = indexDesk(desk);
    const problem = tradeProblem(ix, moved);
    if (problem) return ctx.fail(res, 'conflict', problem);
    const day = b.date;
    const last = desk.calendar[desk.calendar.length - 1];
    if (last && day > last.goLive) return ctx.fail(res, 'invalid', `Choose a date on or before ${longDay(last.goLive)}. The desk does not look further ahead.`);
    const known = desk.dates.find((d) => d.date === day);
    const odds = oddsModel(desk.calendar, desk.basis, sprintsBy(desk.calendar, day));
    const pos = positionOf(ix, new Set(moved));
    const store = tradeStore(ctx.db, p.id);
    const id = ctx.repo.transaction(() => {
      const made = store.add({
        items: moved.map((m) => { const c = ix.cards.get(m)!; return { id: m, title: c.title, ...(c.priority ? { priority: c.priority } : {}), from: 'before', to: 'after' }; }),
        stories: [...pos.stories].sort(byId).map((s) => ({ id: s, born: g.get(s)!.createdAt })),
        date: { date: day, basis: known?.basis ?? 'chosen', label: known?.label ?? `Go-live by ${longDay(day)}` },
        oddsBefore: odds.of(ix.points), oddsAfter: odds.of(pos.left), oddsBasis: desk.basis.kind, counts: pos.counts, ...(note ? { note } : {}),
      }, u);
      const t = store.get(made)!;
      ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'tradedesk.propose', target: `Trade ${t.number}`,
        detail: `Proposed moving ${moved.join(', ')} after go-live: odds for ${longDay(day)} from ${percentWords(t.oddsBefore)} to ${percentWords(t.oddsAfter)}` });
      return made;
    });
    res.status(201).json({ trade: store.get(id, u.id)!, desk: buildDesk(ctx, p.id, u.id) } satisfies TradeSaved);
  }));

  app.post(`${base}/trades/:id/agree`, review, onTrade('tradedesk.agree', (t, store, _p, u) => {
    if (t.state !== 'proposed' && t.state !== 'agreed') return { refuse: t.state === 'withdrawn' ? 'This trade was withdrawn, so it cannot be agreed.' : 'This trade is already in the plan.' };
    if (t.agreed.some((a) => a.you)) return { refuse: 'You have already agreed to this trade.' };
    store.agree(t.id, u);
    return { did: `Agreed to moving ${count(t.items.length, 'requirement')} after go-live` };
  }));

  app.post(`${base}/trades/:id/withdraw`, write, onTrade('tradedesk.withdraw', (t, store, _p, u) => {
    if (t.state === 'withdrawn') return { refuse: 'This trade is already withdrawn.' };
    if (t.state === 'applied') return { refuse: 'This trade is in the plan. Take it out of the plan first, then withdraw it.' };
    store.withdraw(t.id, u);
    return { did: 'Withdrew the trade' };
  }));

  app.post(`${base}/trades/:id/apply`, write, onTrade('tradedesk.apply', (t, store, p, u) => {
    if (t.state !== 'agreed') return { refuse: t.state === 'applied' ? 'This trade is already in the plan.' : t.state === 'withdrawn' ? 'This trade was withdrawn, so it cannot be applied.' : 'Someone has to agree to this trade before it can go into the plan.' };
    // what was agreed must still be what would move: the same stories, still the same items, and nothing left depending on them
    const g = loadGraph(ctx, p.id);
    const ix = indexDesk(buildDesk(ctx, p.id, u.id, g));
    const stories = store.stories(t.id);
    const again = 'The backlog has changed since this trade was recorded, so it no longer moves what was agreed. Show it on the board, check it and record it again.';
    if (stories.some((s) => g.get(s.id)?.createdAt !== s.born) || t.items.some((i) => !ix.cards.has(i.id))) return { refuse: again };
    const here = t.items.map((i) => i.id).filter((id) => ix.cards.get(id)!.side === 'before');
    const now = crossing(ix, new Set(here)); const agreed = new Set(t.storyIds);
    if ([...now].some((s) => !agreed.has(s)) || t.storyIds.some((s) => !now.has(s) && ix.stories.get(s)?.side !== 'after')) return { refuse: again };
    const problem = here.length ? tradeProblem(ix, here) : undefined;
    if (problem) return { refuse: `${again} ${problem}` };
    store.apply(t.id, u);
    replan(p, u);
    changed(p);
    return { did: `Applied to the plan: ${count(stories.length, 'story', 'stories')} held after go-live (${t.storyIds.join(', ')})` };
  }));

  app.post(`${base}/trades/:id/undo`, write, onTrade('tradedesk.undo', (t, store, p, u) => {
    if (t.state !== 'applied') return { refuse: 'This trade is not in the plan.' };
    store.undo(t.id, u);
    replan(p, u);
    changed(p);
    return { did: `Taken out of the plan: ${count(t.storyIds.length, 'story', 'stories')} back to where the planner puts them` };
  }));
}
