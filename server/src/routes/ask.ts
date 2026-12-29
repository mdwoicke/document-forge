// Ask Forge: the floating project chat. Four routes for any signed-in person: the project list, the ready-made
// questions, this person's conversation, and the question itself, which answers as a stream of JSON lines.
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import type { Ctx } from '../context.ts';
import type { Project, User } from '../../../shared/types.ts';
import { ASK_MAX_QUESTION } from '../../../shared/ask.ts';
import type { AskAnswer, AskEvent, AskRequest, AskSuggestions, AskThread, AskTurn } from '../../../shared/ask.ts';
import { clip, plural } from '../ask/lib.ts';
import { DATASETS } from '../ask/datasets/index.ts';
import { RECIPES } from '../ask/recipes/index.ts';
import { answer, AskProblem, makeEnv, recipeFor, suggestions, type Registries } from '../ask/engine.ts';
import { cleanAbout } from '../ask/validate.ts';
import { AskAborted, BUSY_PERSON, BUSY_SERVER, makeLimiter, makeModelAccess, type ModelAccess } from '../ask/model.ts';
import { listAskProjects } from '../ask/profile.ts';
import { clearTurns, ensureThreadTables, loadTurns, saveTurns } from '../ask/threads.ts';

export const PING_MS = 10_000;
/** What a test may replace, read from `ctx.askDeps` on every request. The app itself never sets it. */
export interface AskDeps extends Registries { model: ModelAccess; pingMs: number }
export type AskCtx = Ctx & { askDeps?: Partial<AskDeps> };

export function register(app: Express, ctx: AskCtx): void {
  ensureThreadTables(ctx.db);
  const real: AskDeps = { datasets: DATASETS, recipes: RECIPES, model: makeModelAccess(ctx), pingMs: PING_MS };
  const deps = (): AskDeps => ({ ...real, ...ctx.askDeps });
  const limiter = makeLimiter();
  const any = ctx.requireRole();

  app.get('/api/ask/projects', any, ctx.h((_req, res) => { res.json(listAskProjects(ctx)); }));

  app.get('/api/projects/:p/ask/suggestions', any, ctx.h(async (req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const d = deps();
    const list = suggestions(makeEnv(ctx, project, ctx.user(req), d.datasets), d.recipes);
    const m = await d.model.choose();
    res.json({
      projectKey: project.key, ...list,
      model: { available: !!m.provider, ...(m.label ? { label: m.label } : {}), ...(m.notice ? { notice: m.notice } : {}) },
    } satisfies AskSuggestions);
  }));

  app.get('/api/projects/:p/ask/thread', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    res.json({ projectKey: project.key, turns: loadTurns(ctx.db, project.id, ctx.user(req).id) } satisfies AskThread);
  }));

  app.delete('/api/projects/:p/ask/thread', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    clearTurns(ctx.db, project.id, ctx.user(req).id);
    res.json({ projectKey: project.key, turns: [] } satisfies AskThread);
  }));

  app.post('/api/projects/:p/ask', any, ctx.h(async (req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const user = ctx.user(req);
    const body = (req.body ?? {}) as { question?: unknown; suggestionId?: unknown; about?: unknown };
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question) return ctx.fail(res, 'invalid', 'Type a question first.');
    if (question.length > ASK_MAX_QUESTION) return ctx.fail(res, 'invalid', `That question is ${question.length} characters long. Shorten it to ${ASK_MAX_QUESTION} or fewer.`);
    if (body.suggestionId !== undefined && typeof body.suggestionId !== 'string') return ctx.fail(res, 'invalid', 'The ready-made question was not recognised. Type the question instead.');
    const about = cleanAbout(body.about);
    if (about === null) return ctx.fail(res, 'invalid', 'What the question is about was not recognised. Remove it and ask again.');
    const request: AskRequest = { question, ...(body.suggestionId ? { suggestionId: body.suggestionId } : {}), ...(about ? { about } : {}) };

    const d = deps();
    const env = makeEnv(ctx, project, user, d.datasets);
    const donePerson = limiter.person(user.id);
    if (!donePerson) return ctx.fail(res, 'conflict', BUSY_PERSON);
    let doneModel: (() => void) | undefined;
    const modelSlot = () => !!(doneModel ??= limiter.model());
    let ping: ReturnType<typeof setInterval> | undefined;
    const stop = new AbortController();
    // The response, not the request: a request whose body has been read closes on its own.
    const onClose = () => { if (!res.writableFinished) stop.abort(); };
    try {
      // Ready-made questions need no model, so they are answered even when the model is busy.
      if (!recipeFor(env, request, d.recipes) && !modelSlot()) return ctx.fail(res, 'conflict', BUSY_SERVER);

      const askedAt = new Date().toISOString();
      res.on('close', onClose);
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
      res.flushHeaders();
      const send = (e: AskEvent) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
      ping = setInterval(() => send({ type: 'ping' }), d.pingMs);
      try {
        const a = await answer(env, request, loadTurns(ctx.db, project.id, user.id), {
          signal: stop.signal, modelSlot, status: (step, text) => send({ type: 'status', step, text }),
        }, d);
        if (stop.signal.aborted) return;
        const userTurn: AskTurn = { id: randomUUID(), role: 'user', text: question, ...(about ? { about } : {}), at: askedAt };
        const assistantTurn: AskTurn = { id: a.id, role: 'assistant', answer: a, at: a.at };
        if (!ctx.repo.getProject(project.id)) throw new AskProblem('This project was deleted while the question was being answered. Choose another project.');
        keep(project, user, [userTurn, assistantTurn], a);
        send({ type: 'answer', answer: a, userTurn, assistantTurn });
      } catch (e) {
        if (e instanceof AskAborted || stop.signal.aborted) return;
        if (!(e instanceof AskProblem)) console.error(`[ask] ${project.key}: ${(e as Error)?.message ?? String(e)}`);
        send({ type: 'error', message: e instanceof AskProblem ? e.message : 'Something went wrong while answering. Ask again, and tell an admin if it keeps happening.' });
      }
    } finally {
      if (ping) clearInterval(ping);
      res.off('close', onClose);
      donePerson();
      doneModel?.();
      if (res.headersSent && !res.writableEnded) res.end();
    }
  }));

  /** Save both turns and the audit entry together. A failure to save is logged; the person still gets the answer. */
  function keep(project: Project, user: User, turns: AskTurn[], a: AskAnswer): void {
    try {
      ctx.repo.transaction(() => {
        saveTurns(ctx.db, project.id, user.id, turns);
        ctx.repo.audit({
          userId: user.id, userName: user.displayName, projectId: project.id, action: 'ask.question', target: project.key,
          // the question, and what it was about, stay out of the log: every signed-in person can read it
          detail: `Asked a question in Ask Forge. Answered ${HOW[a.mode]}${a.model ? ` (${a.model})` : ''} from ${plural(a.sources.length, 'source')}.`,
          ...(a.model ? { model: a.model } : {}),
        });
      });
    } catch (e) {
      console.error(`[ask] ${project.key}: the conversation could not be saved: ${(e as Error)?.message ?? String(e)}`);
    }
  }
}

const HOW: Record<AskAnswer['mode'], string> = { instant: 'at once as a ready-made question', model: 'by a model', fallback: 'with a search, no model reached' };
