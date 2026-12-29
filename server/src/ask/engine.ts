// Answers one question. A ready-made question runs its recipe (no model). Anything else goes plan, read, write:
// a model picks datasets, the server reads them, a model words the answer and the server checks it. With no model,
// or when a model call fails, the closest data is shown and the notice says so.
import { randomUUID } from 'node:crypto';
import type { Ctx } from '../context.ts';
import type { Project, User } from '../../../shared/types.ts';
import { ASK_CATEGORY_TITLE } from '../../../shared/ask.ts';
import type { AskAnswer, AskBlock, AskCategory, AskEvent, AskRequest, AskSuggestion, AskSuggestions, AskTurn } from '../../../shared/ask.ts';
import type { AskEnv, AskParams, Dataset, DatasetResult, Recipe } from './types.ts';
import { asItem, clip, items, text } from './lib.ts';
import { AskAborted, BUSY_SERVER, NO_MODEL_NOTICE, type ModelAccess } from './model.ts';
import { aboutText, answerUser, ANSWER_SYSTEM, ASK_ANSWER_VERSION, ASK_PLAN_VERSION, HISTORY_PAIRS, MAX_PICKS, PLAN_SYSTEM, planSchema, planUser, writeSchema, type AskPlan } from './prompts.ts';
import { projectProfile } from './profile.ts';
import { capVisual, checkDraft, cleanFollowUps, cleanText, normalise } from './validate.ts';

export const SEARCH_ID = 'search.everything';
/** Read for every item a question is about, whatever the model picks: the items in full, and what they link to. */
export const ABOUT_IDS = ['items.detail', 'trace.item'];
export const MAX_DATASET_CHARS = 16_000;
export const MAX_TOTAL_CHARS = 110_000;
const STARTERS = 6;

export interface Registries { datasets: Dataset[]; recipes: Recipe[] }
export interface Hooks {
  signal: AbortSignal;
  status(step: Extract<AskEvent, { type: 'status' }>['step'], text: string): void;
  /** Called before the first model call. False means the server is already answering as many as it can. */
  modelSlot?(): boolean;
}
/** A problem with a plain sentence that can be shown to the person as it is. */
export class AskProblem extends Error {}

export function makeEnv(ctx: Ctx, project: Project, user: User, datasets: Dataset[], now = new Date()): AskEnv {
  const env: AskEnv = {
    ctx, project, user, now,
    async data(id, params = {}) {
      const d = datasets.find((x) => x.id === id);
      if (!d) throw new Error(`There is no dataset called ${id}.`);
      return d.run(env, params);
    },
  };
  return env;
}

const usable = (x: { id: string; available?(env: AskEnv): boolean }, env: AskEnv): boolean => {
  try { return x.available ? x.available(env) !== false : true; } catch (e) { warn(x.id, e); return false; }
};
const warn = (what: string, e: unknown) => console.warn(`[ask] ${what}: ${(e as Error)?.message ?? String(e)}`);

// ---------- ready-made questions ----------

const asSuggestion = (r: Recipe): AskSuggestion => ({ id: r.id, category: r.category, label: r.label, question: r.question });

export function suggestions(env: AskEnv, recipes: Recipe[]): Pick<AskSuggestions, 'starters' | 'groups'> {
  const ok = recipes.filter((r) => usable(r, env));
  return {
    starters: ok.filter((r) => r.starter !== undefined).sort((a, b) => a.starter! - b.starter!).slice(0, STARTERS).map(asSuggestion),
    groups: (Object.keys(ASK_CATEGORY_TITLE) as AskCategory[])
      .map((category) => ({ category, title: ASK_CATEGORY_TITLE[category], items: ok.filter((r) => r.category === category).map(asSuggestion) }))
      .filter((g) => g.items.length > 0),
  };
}

/** The ready-made question this request names, or types out word for word. A question about something in particular is never one. */
export function recipeFor(env: AskEnv, request: AskRequest, recipes: Recipe[]): Recipe | undefined {
  if (request.about) return undefined;
  const asked = normalise(request.question);
  const r = (request.suggestionId ? recipes.find((x) => x.id === request.suggestionId) : undefined) ?? recipes.find((x) => normalise(x.question) === asked);
  return r && usable(r, env) ? r : undefined;
}

// ---------- the answer ----------

export async function answer(env: AskEnv, request: AskRequest, history: AskTurn[], hooks: Hooks, deps: Registries & { model: ModelAccess }): Promise<AskAnswer> {
  const t0 = performance.now();
  const { question, about } = request;
  const finish = (a: Pick<AskAnswer, 'blocks' | 'mode'> & Partial<AskAnswer>): AskAnswer => ({
    id: randomUUID(), question, refs: [], followUps: [], sources: [], ...a, durationMs: Math.round(performance.now() - t0), at: new Date().toISOString(),
  });
  const stopIfClosed = () => { if (hooks.signal.aborted) throw new AskAborted(); };
  const askNext = () => cleanFollowUps(suggestions(env, deps.recipes).starters.map((s) => s.question), question);

  /** Without a model: the ready-made questions that share the most words with what was typed, then the starters. */
  const nearest = () => {
    const said = new Set(normalise(question).split(' ').filter((w) => w.length > 3 && !COMMON.has(w)));
    const close = deps.recipes.filter((r) => usable(r, env))
      .map((r) => ({ q: r.question, n: new Set(normalise(`${r.label} ${r.question}`).split(' ').filter((w) => said.has(w))).size }))
      .filter((r) => r.n > 0).sort((a, b) => b.n - a.n).map((r) => r.q);
    return cleanFollowUps([...close, ...suggestions(env, deps.recipes).starters.map((s) => s.question)], question);
  };

  const recipe = recipeFor(env, request, deps.recipes);
  if (recipe) {
    hooks.status('read', `Reading ${lower(recipe.label)}`);
    try {
      const out = await recipe.run(env);
      stopIfClosed();
      const blocks = out.blocks.filter(Boolean);
      if (blocks.length) {
        return finish({ mode: 'instant', blocks, refs: uniqueRefs(out.refs ?? []), followUps: cleanFollowUps(out.followUps, question), sources: [...new Set(out.sources)] });
      }
    } catch (e) {
      if (e instanceof AskAborted) throw e;
      warn(`ready-made question ${recipe.id} failed, so it is answered like a typed one`, e);
    }
  }

  const datasets = deps.datasets.filter((d) => usable(d, env));
  const aboutPicks: CleanPick[] = about?.ids?.length ? ABOUT_IDS.flatMap((id) => { const dataset = datasets.find((d) => d.id === id); return dataset ? [{ dataset, params: { ids: about.ids } }] : []; }) : [];
  const searchWords = about?.text ? clip(about.text, 300) : question;
  /** No model: show the item asked about, or what a search finds, or say plainly that nothing can be shown. */
  const fallback = async (notice: string, already: DatasetResult[] = []): Promise<AskAnswer> => {
    const small = about ? undefined : smallTalk(question);
    if (small) return finish({ mode: 'fallback', blocks: [text(small)], followUps: askNext(), notice });
    let read = already.filter((d) => !d.empty && Object.keys(d.visuals ?? {}).length > 0);
    let searched = false;
    if (aboutPicks.length) {
      if (!read.length) read = (await readPicks(env, aboutPicks, stopIfClosed)).read.map((r) => r.result);
      const known = about!.ids!.filter((id) => { const n = env.ctx.repo.node(env.project.id, id); return n && n.status !== 'retired'; });
      const shown = read.filter((d) => !d.empty);
      const blocks = shown.flatMap((d, i) => Object.values(d.visuals ?? {}).slice(0, i ? 2 : 4)).slice(0, 6).map(capVisual);
      const lead = known.length && blocks.length ? `Here is ${sentenceList(known)} and what ${known.length === 1 ? 'it links' : 'they link'} to.` : `I could not find ${sentenceList(about!.ids!)} in this project. It may have been removed.`;
      return finish({ mode: 'fallback', blocks: [text(lead), ...(known.length ? blocks : [])], refs: uniqueRefs(shown.flatMap((d) => d.refs ?? [])), followUps: nearest(), sources: [...new Set(shown.map((d) => d.label))], notice });
    }
    if (!read.length) {
      searched = true;
      const search = datasets.find((d) => d.id === SEARCH_ID);
      try { if (search) read = [solid(await search.run(env, { q: searchWords }))]; } catch (e) { warn(SEARCH_ID, e); }
      stopIfClosed();
    }
    const found = read.filter((d) => !d.empty);
    const visuals = found.flatMap((d) => Object.values(d.visuals ?? {}).slice(0, searched ? 6 : 2)).slice(0, 6).map(capVisual);
    let blocks: AskBlock[] = visuals;
    if (!blocks.length) {
      const nodes = found.flatMap((d) => d.refs ?? []).map((r) => env.ctx.repo.node(env.project.id, r.id)).filter((n) => !!n);
      if (nodes.length) blocks = [items(nodes.map((n) => asItem(n)))];
    }
    const lead = !blocks.length ? about?.text ? 'I could not find anything in this project that matches the words you selected. Try selecting fewer words, or type a question.' : 'I could not find anything in this project that matches your question. Try a shorter question with the words you expect to see, or press one of the ready-made questions.'
      : searched ? `Here is what I found in the project that matches ${about?.text ? 'the words you selected' : 'your words'}.` : 'Here is the information I had read for your question.';
    return finish({ mode: 'fallback', blocks: [text(lead), ...blocks], refs: uniqueRefs(found.flatMap((d) => d.refs ?? [])), followUps: nearest(), sources: read.map((d) => d.label), notice });
  };

  const { provider, notice } = await deps.model.choose();
  stopIfClosed();
  if (!provider) return fallback(notice ?? NO_MODEL_NOTICE);
  if (hooks.modelSlot && !hooks.modelSlot()) throw new AskProblem(BUSY_SERVER);

  const profile = projectProfile(env);
  const past = history.slice(-HISTORY_PAIRS * 2);
  const aboutLines = aboutText(about, (id) => { const n = env.ctx.repo.node(env.project.id, id); return n && n.status !== 'retired' ? n.title : undefined; });
  let read: ReadItem[] = [];
  try {
    hooks.status('plan', 'Working out what to look at');
    const plan = (await deps.model.call(provider, {
      task: 'ask-plan', promptVersion: ASK_PLAN_VERSION, system: PLAN_SYSTEM, schema: planSchema, maxTokens: 4000, signal: hooks.signal,
      user: planUser({ profile, datasets, history: past, question, about: aboutLines }),
    }));
    if (plan.output.intent !== 'data' && !about) {
      const reply = cleanText(plan.output.reply ?? '', 1200) || (plan.output.intent === 'chat' ? WHAT_I_DO : NOT_THIS_PROJECT);
      return finish({ mode: 'model', model: plan.model, blocks: [text(reply)], followUps: askNext() });
    }

    const picks = [...aboutPicks, ...cleanPicks(plan.output.picks, datasets).filter((p) => !aboutPicks.some((a) => sameAbout(a, p)))].slice(0, MAX_PICKS);
    if (!picks.length) { const s = datasets.find((d) => d.id === SEARCH_ID); if (s) picks.push({ dataset: s, params: { q: searchWords } }); }
    if (picks.length) hooks.status('read', `Reading ${sentenceList([...new Set(picks.map((p) => (p.dataset.id === SEARCH_ID ? about?.text ? 'everything that matches the words you selected' : 'everything that matches your words' : lower(p.dataset.title))))])}`);
    const got = await readPicks(env, picks, stopIfClosed);
    read = got.read;

    hooks.status('write', 'Writing the answer');
    const written = await deps.model.call(provider, {
      task: 'ask-answer', promptVersion: ASK_ANSWER_VERSION, system: ANSWER_SYSTEM, schema: writeSchema, maxTokens: 8000, signal: hooks.signal,
      user: answerUser({ profile, read: read.map((r) => ({ label: r.result.label, text: r.sent, visuals: r.result.visuals ?? {} })), notes: got.notes, history: past, question, about: aboutLines }),
    });
    const checked = checkDraft(env, written.output, read.map((r) => r.result), profile, question);
    return finish({
      mode: 'model', model: written.model, ...checked, sources: read.length ? [...new Set(read.map((r) => r.result.label))] : ['Item counts, source documents and stages of the project'],
      ...(got.cut ? { notice: 'There was more to read than fits in one answer, so this may not cover every item. Ask about a smaller part for the full picture.' } : {}),
    });
  } catch (e) {
    if (e instanceof AskAborted || hooks.signal.aborted) throw new AskAborted();
    warn('the model could not answer', e);
    const have = read.map((r) => r.result);
    const shown = have.some((d) => !d.empty && Object.keys(d.visuals ?? {}).length > 0) ? 'the information it was about to read' : 'the closest matches from a search';
    return fallback(`The model could not be reached for this question, so this shows ${shown} instead of a written answer. Try again in a minute, or use a ready-made question.`, have);
  }
}

// ---------- plan and read ----------

export interface CleanPick { dataset: Dataset; params: AskParams }
/** Known datasets only, each distinct pick once, at most MAX_PICKS. */
export function cleanPicks(picks: AskPlan['picks'], datasets: Dataset[]): CleanPick[] {
  const seen = new Set<string>();
  const out: CleanPick[] = [];
  for (const p of picks) {
    const dataset = datasets.find((d) => d.id === p.id.trim());
    if (!dataset) continue;
    const params: AskParams = {};
    for (const k of ['q', 'kind', 'status', 'groupBy', 'doc', 'since'] as const) { const v = p[k]?.trim(); if (v) params[k] = v.slice(0, 300); }
    const ids = [...new Set((p.ids ?? []).map((i) => i.trim()).filter(Boolean))].slice(0, 50);
    if (ids.length) params.ids = ids;
    if (p.limit !== null && Number.isFinite(p.limit) && p.limit >= 1) params.limit = Math.min(500, Math.floor(p.limit));
    const key = `${dataset.id} ${JSON.stringify(params)}`;
    if (seen.has(key)) continue;
    seen.add(key); out.push({ dataset, params });
    if (out.length === MAX_PICKS) break;
  }
  return out;
}

/** The model picked a dataset for the very items the question is about: those are read already. */
const sameAbout = (a: CleanPick, p: CleanPick) => a.dataset === p.dataset && (p.params.ids ?? []).every((id) => a.params.ids!.some((x) => x.toUpperCase() === id.toUpperCase()));

/** A dataset may leave a visual undefined when it has nothing to draw; those keys are taken out. */
const solid = (r: DatasetResult): DatasetResult => ({ ...r, visuals: Object.fromEntries(Object.entries(r.visuals ?? {}).filter(([, v]) => !!v)) });

interface ReadItem { result: DatasetResult; /** The text as sent to the model, cut to size. */ sent: string }
async function readPicks(env: AskEnv, picks: CleanPick[], stopIfClosed: () => void): Promise<{ read: ReadItem[]; notes: string[]; cut: boolean }> {
  const read: ReadItem[] = [];
  const notes: string[] = [];
  let room = MAX_TOTAL_CHARS;
  let cut = false;
  for (const { dataset, params } of picks) {
    stopIfClosed();
    try {
      const result = solid(await dataset.run(env, params));
      const max = Math.min(MAX_DATASET_CHARS, room);
      let sent = result.text;
      if (sent.length > max) { cut = true; sent = `${sent.slice(0, max)}\n[Cut here: this is the first ${max} of ${result.text.length} characters, so the list above is not complete.]`; }
      room = Math.max(0, room - Math.min(result.text.length, max));
      read.push({ result, sent });
    } catch (e) {
      warn(dataset.id, e);
      notes.push(`"${dataset.title}" could not be read just now, so nothing is known from it. Say so if it matters to the question.`);
    }
    await new Promise<void>((r) => setImmediate(r)); // let pings, other requests and a disconnect through between reads
  }
  stopIfClosed();
  return { read, notes, cut };
}

// ---------- small things ----------

const COMMON = new Set(['what', 'which', 'when', 'where', 'does', 'have', 'this', 'that', 'there', 'their', 'with', 'from', 'about', 'many', 'most', 'project', 'show', 'tell', 'give', 'list']);
const WHAT_I_DO = 'I can answer questions about this project: its source documents, requirements, test coverage, open questions, risks, design, backlog, tests, plan, changes and the people involved. Ask in your own words, or press one of the ready-made questions.';
const NOT_THIS_PROJECT = 'I can only help with this project. Ask me about its documents, requirements, tests, plan or open questions.';
/** Greetings, thanks and "what can I ask" get an answer even with no model. */
export function smallTalk(question: string): string | undefined {
  const q = normalise(question);
  if (/^(thanks|thank you|thx|cheers|great thanks|ok thanks)( so much| very much| a lot)?$/.test(q)) return 'You are welcome. Ask me anything else about this project.';
  if (/^(hi|hello|hey|good (morning|afternoon|evening))( there)?$/.test(q)) return `Hello. ${WHAT_I_DO}`;
  if (/^(help|what can (i ask|you do|you answer|i do here)( you)?|how does this work)$/.test(q)) return WHAT_I_DO;
  return undefined;
}
/** "Tests by type" -> "tests by type", while "RAID log" and "Jira" style names are only touched when plain. */
const lower = (s: string) => (/^[A-Z][a-z]/.test(s) && !/^Jira\b/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
const sentenceList = (l: string[]) => clip(l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`, 200);
const uniqueRefs = <T extends { id: string }>(refs: T[]): T[] => [...new Map(refs.map((r) => [r.id, r])).values()].slice(0, 60);
