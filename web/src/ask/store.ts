// Everything the chat remembers, outside React: the widget is mounted by each shell, so it goes away and comes back
// when the person moves between the projects list and a project, and an answer on its way must survive that.
import { create } from 'zustand';
import type { AskAbout, AskProject, AskSuggestion, AskSuggestions, AskTurn } from '@shared/ask.ts';
import { ApiError } from '../api/client.ts';
import { useSession } from '../store/session.ts';
import { ask as askServer, askApi } from './api.ts';
import { StreamError } from './ndjson.ts';

const SAVED = 'forge.ask';
interface Saved { open?: boolean; wide?: boolean; picked?: string }
const load = (): Saved => { try { return (JSON.parse(localStorage.getItem(SAVED) ?? '{}') as Saved) ?? {}; } catch { return {}; } };
const save = () => { const { open, wide, picked } = useAsk.getState(); try { localStorage.setItem(SAVED, JSON.stringify({ open, wide, picked })); } catch { /* private mode */ } };

export interface Talk {
  turns?: AskTurn[]; loading?: boolean; error?: string;
  suggest?: AskSuggestions; suggestError?: string;
  /** what the person has typed and not sent */
  draft?: string;
  /** what the next question is about, and the item's title for the chip */
  about?: AskAbout; aboutTitle?: string;
}
export interface Running { key: string; question: string; suggestionId?: string; about?: AskAbout; startedAt: number; step?: string }
export interface Failed { question: string; suggestionId?: string; about?: AskAbout; message: string; stopped?: boolean }

interface AskState {
  open: boolean; wide: boolean;
  /** set by the person's own press, so only that is animated and only that moves the focus */
  motion?: 'in' | 'out';
  picked?: string;
  /** the project the app was last seen at, to notice a move to another one */
  appKey?: string;
  hintOff?: string;
  projects?: AskProject[]; projectsError?: string;
  talks: Record<string, Talk>;
  running?: Running;
  failed: Record<string, Failed | undefined>;
  /** an answer that arrived while the chat was closed */
  unread: boolean;
  /** goes up when something on the page asks for the question box while the chat may already be open */
  nudge: number;
}

export const useAsk = create<AskState>(() => {
  const s = load();
  return { open: !!s.open, wide: !!s.wide, picked: typeof s.picked === 'string' ? s.picked : undefined, talks: {}, failed: {}, unread: false, nudge: 0 };
});
const get = useAsk.getState;
const set = useAsk.setState;
const talk = (key: string, patch: Partial<Talk>) => set({ talks: { ...get().talks, [key]: { ...get().talks[key], ...patch } } });
const said = (e: unknown) => (e instanceof ApiError || e instanceof StreamError ? e.message : 'Something went wrong on the way. Please try again.');

let stop: AbortController | undefined;
let outTimer = 0;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function openAsk() {
  clearTimeout(outTimer);
  set({ open: true, motion: 'in', unread: false }); save();
}
export function closeAsk() {
  if (!get().open || get().motion === 'out') return;
  set({ motion: 'out' });
  outTimer = window.setTimeout(() => { set({ open: false }); save(); }, still() ? 0 : 140);
}
export function setWide(wide: boolean) { set({ wide, motion: undefined }); save(); }

/** The app moved (or the widget was mounted): a closed chat follows the project, an open one stays where it is. */
export function followApp(appKey: string | undefined) {
  if (get().appKey === appKey && get().picked) return;
  const { open, picked } = get();
  set({ appKey, hintOff: undefined, ...(appKey && (!open || !picked) ? { picked: appKey } : {}) });
  save();
}
export function pick(key: string) {
  if (key === get().picked) return;
  set({ picked: key }); save();
}

export async function loadProjects() {
  try {
    const projects = await askApi.projects();
    const { picked, appKey } = get();
    const has = (k?: string) => !!k && projects.some((p) => p.key === k);
    // the picked project may have been deleted since
    const next = has(picked) ? picked : has(appKey) ? appKey : (projects.find((p) => p.docs > 0) ?? projects[0])?.key;
    set({ projects, projectsError: undefined, picked: next }); save();
  } catch (e) { set({ projectsError: said(e) }); }
}

/** The conversation and the ready-made questions. What is already shown stays while it is read again. */
export async function loadTalk(key: string) {
  if (get().talks[key]?.loading) return;
  const before = get().talks[key]?.turns;
  talk(key, { loading: true, error: undefined, suggestError: undefined });
  await Promise.all([
    askApi.thread(key).then((t) => {
      const now = get().talks[key]?.turns;
      // an answer that landed while this was on its way is newer than what was read
      talk(key, { loading: false, turns: now !== before && now ? now : t.turns });
    }, (e) => talk(key, { loading: false, error: said(e) })),
    askApi.suggestions(key).then((suggest) => talk(key, { suggest }), (e) => talk(key, { suggestError: said(e) })),
  ]);
}

export const setDraft = (key: string, draft: string) => talk(key, { draft });

/** Opens the chat on a project with a chip that says what the next question is about. */
export function askAboutThis(key: string, about: AskAbout, title?: string) {
  pick(key);
  talk(key, { about, aboutTitle: title });
  if (!get().open || get().motion === 'out') openAsk();
  set({ nudge: get().nudge + 1 });
}
/** The title arrived after the chip did. */
export function titleAbout(key: string, id: string, title: string) { if (get().talks[key]?.about?.ids?.[0] === id) talk(key, { aboutTitle: title }); }
export const dropAbout = (key: string) => talk(key, { about: undefined, aboutTitle: undefined });

const same = (a: string, b: string) => a.trim().toLowerCase().replace(/[?.!\s]+$/, '') === b.trim().toLowerCase().replace(/[?.!\s]+$/, '');
/** Words that match a ready-made question are sent as that question, which is answered at once. */
function readyMade(key: string, question: string): AskSuggestion | undefined {
  const s = get().talks[key]?.suggest;
  return s && [...s.starters, ...s.groups.flatMap((g) => g.items)].find((x) => same(x.question, question) || same(x.label, question));
}

export async function sendQuestion(key: string, text: string, suggestionId?: string, about?: AskAbout): Promise<void> {
  const question = text.trim();
  if (!question || get().running) return;
  // a question about something in particular is never a ready-made one, even in the same words
  const id = about ? undefined : suggestionId ?? readyMade(key, question)?.id;
  const me = new AbortController();
  stop = me;
  set({ running: { key, question, suggestionId: id, about, startedAt: Date.now() }, failed: { ...get().failed, [key]: undefined } });
  const mine = () => stop === me;
  try {
    const e = await askServer(key, { question, ...(id ? { suggestionId: id } : {}), ...(about ? { about } : {}) }, me.signal, (step) => { const r = get().running; if (r && mine()) set({ running: { ...r, step } }); });
    if (!mine()) return;
    talk(key, { turns: [...(get().talks[key]?.turns ?? []), e.userTurn, e.assistantTurn] });
    set({ running: undefined, unread: !get().open });
  } catch (e) {
    if (!mine()) return;
    const stopped = me.signal.aborted;
    set({ running: undefined, failed: { ...get().failed, [key]: { question, suggestionId: id, about, stopped, message: stopped ? 'You stopped this question before it was answered.' : said(e) } } });
  } finally { if (mine()) stop = undefined; }
}
export const stopAnswer = () => stop?.abort();
export function tryAgain(key: string) { const f = get().failed[key]; if (f) void sendQuestion(key, f.question, f.suggestionId, f.about); }

/** Clears the conversation about one project, on the server too. The words come back when that fails. */
export async function newChat(key: string): Promise<string | undefined> {
  if (get().running?.key === key) stopAnswer();
  try { await askApi.clear(key); } catch (e) { return said(e); }
  talk(key, { turns: [], error: undefined });
  set({ failed: { ...get().failed, [key]: undefined } });
  return undefined;
}

// Another person signing in on the same page must not see this one's conversations.
useSession.subscribe((s, p) => {
  if (s.user?.id === p.user?.id || !p.user) return;
  const live = stop; stop = undefined; live?.abort();
  set({ talks: {}, failed: {}, projects: undefined, running: undefined, unread: false });
});
