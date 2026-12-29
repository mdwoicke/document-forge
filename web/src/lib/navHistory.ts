// The in-app navigation history behind the top bar's "Back to <page>" button. Pure: no React, router or
// DOM, so tests/web can drive it. The list mirrors the browser's own history for this tab: a push adds
// an entry after the current one, a replace overwrites it, and a pop (the browser's Back or Forward, or
// our own Back button, which calls the browser's Back) moves the pointer. That keeps the label truthful
// whichever Back the person uses, and pressing our Back never adds an entry.
import { stageMeta } from './stages.ts';

export type NavKind = 'PUSH' | 'REPLACE' | 'POP';

export interface NavEntry {
  /** the router's location key ('default' for entries the router did not create) */
  key: string;
  /** pathname plus search, as in the hash: /p/HEFI/backlog?item=ST-004 */
  url: string;
  /** scrollTop of the work area when the person left this entry */
  scroll?: number;
  /** the trace diagram that was open when the person clicked one of its cards and left this entry */
  trace?: NavTrace;
}

/** Enough to reopen a trace diagram as it was: its focused item and the panel's size. */
export interface NavTrace { id: string; seed?: { kind?: string; title?: string; assumption?: boolean }; size?: { mode: string; h?: number } }

export interface NavState { entries: NavEntry[]; pos: number }

export const EMPTY_NAV: NavState = { entries: [], pos: -1 };

export const pathOf = (url: string) => url.split('?')[0] || '/';
export const isSignIn = (url: string) => pathOf(url) === '/login';

/**
 * Record one router location change. `added` says the browser's history grew with this change (its
 * length went up): a pop that adds an entry is a new address in this tab, never a step back or forward.
 */
export function record(s: NavState, kind: NavKind, key: string, url: string, added = false): NavState {
  const cur = s.entries[s.pos];
  // React StrictMode and re-renders report the same location twice.
  if (cur && cur.key === key && cur.url === url) return s;
  // The sign-in page starts a new history: nothing before it is a page to go back to.
  if (isSignIn(url)) return { entries: [{ key, url }], pos: 0 };
  if (!cur) return { entries: [{ key, url }], pos: 0 };
  if (kind === 'REPLACE') {
    const entries = s.entries.slice();
    // the same page tidying its address (an item or tab kept in the query) keeps its scroll
    entries[s.pos] = pathOf(cur.url) === pathOf(url) ? { key, url, ...(cur.scroll !== undefined ? { scroll: cur.scroll } : {}), ...(cur.trace ? { trace: cur.trace } : {}) } : { key, url };
    return { entries, pos: s.pos };
  }
  if (kind === 'POP' && !added) {
    const at = (i: number) => s.entries[i] && s.entries[i].key === key && s.entries[i].url === url;
    // the neighbours first: entries the router did not create all share the key 'default'
    if (at(s.pos - 1)) return { entries: s.entries, pos: s.pos - 1 };
    if (at(s.pos + 1)) return { entries: s.entries, pos: s.pos + 1 };
    if (key !== 'default') {
      const i = s.entries.findIndex((e) => e.key === key);
      if (i >= 0) return { entries: s.entries, pos: i };
    }
    // an address typed or pasted into this tab, or a plain #/ link: the browser added an entry
  }
  const entries = s.entries.slice(0, s.pos + 1);
  entries.push({ key, url });
  return { entries, pos: entries.length - 1 };
}

/** Remember how far the work area was scrolled on the current entry. */
export function withScroll(s: NavState, scroll: number): NavState {
  const cur = s.entries[s.pos];
  if (!cur || cur.scroll === scroll) return s;
  const entries = s.entries.slice();
  entries[s.pos] = { ...cur, scroll };
  return { entries, pos: s.pos };
}

/** Remember (or, with undefined, forget) the trace diagram open on the current entry. */
export function withTrace(s: NavState, trace: NavTrace | undefined): NavState {
  const cur = s.entries[s.pos];
  if (!cur || (!trace && !cur.trace)) return s;
  const entries = s.entries.slice();
  const { trace: _old, ...rest } = cur;
  entries[s.pos] = trace ? { ...rest, trace } : rest;
  return { entries, pos: s.pos };
}

/**
 * Where Back goes: the nearest earlier entry that is a different page. Entries of the same page that
 * differ only in the address query (an item opened in the backlog) are stepped over, so the button never
 * reads "Back to Backlog" on the Backlog. Returns the entry's index, or undefined when there is none.
 */
export function backIndex(s: NavState): number | undefined {
  const cur = s.entries[s.pos];
  if (!cur) return undefined;
  const here = pathOf(cur.url);
  for (let i = s.pos - 1; i >= 0; i--) {
    const e = s.entries[i];
    if (isSignIn(e.url)) return undefined;
    if (pathOf(e.url) !== here) return i;
  }
  return undefined;
}

export interface PageNames {
  /** document type to title, e.g. tech-spec to Technical Specification */
  docs?: Record<string, string>;
  /** settings section id to its label, e.g. users to Users and roles */
  settings?: Record<string, string>;
}

const projectOf = (url: string) => /^\/p\/([^/?]+)/.exec(pathOf(url))?.[1];
const plain = (id: string) => { const t = decodeURIComponent(id).replace(/[-_]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

/**
 * The readable name of a page, as the rail and page titles call it: "Backlog", "Documents: Technical
 * Specification", "Projects", "Settings: Users and roles". The project key is added only when the page
 * is in a different project from the one open now.
 */
export function pageName(url: string, here: string | undefined, names: PageNames = {}): string {
  const path = pathOf(url);
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'projects') return 'Projects';
  if (parts[0] === 'settings') {
    if (!parts[1]) return 'Settings';
    return `Settings: ${names.settings?.[parts[1]] ?? plain(parts[1])}`;
  }
  if (parts[0] === 'p' && parts[1]) {
    const key = parts[1];
    const screen = parts[2];
    let name: string;
    if (!screen) name = 'Project';
    else if (screen === 'change') name = 'Change';
    else if (screen === 'governance') name = 'Governance';
    else if (screen === 'share') name = 'Share';
    else if (screen === 'playground') name = 'Rule playground';
    else if (screen === 'tradedesk') name = 'Scope desk';
    else if (screen === 'quickfire') name = 'Quick-fire cards';
    else name = stageMeta(screen)?.label ?? plain(screen);
    const doc = screen === 'documents' ? (parts[3] ?? new URLSearchParams(url.split('?')[1] ?? '').get('doc') ?? undefined) : undefined;
    if (doc) name = `Documents: ${names.docs?.[doc] ?? plain(doc)}`;
    if (screen === 'progress' && parts[3] === 'wall') name = 'Test wall';
    const other = projectOf(here ?? '');
    return other && other !== key ? `${name} (${decodeURIComponent(key)})` : name;
  }
  if (parts[0] === 'login') return 'Sign in';
  return 'the previous page';
}

export interface BackTarget {
  /** the readable name shown after "Back to" */
  name: string;
  /** the item whose trace diagram reopens there, when the person left that page from its trace */
  traceId?: string;
  /** how many browser steps back, when the target is in this session's history */
  steps?: number;
  /** where to go instead when there is no earlier page */
  to?: string;
}

/** What the Back button offers on the current entry, or undefined to hide it (on Projects with no history). */
export function backTarget(s: NavState, names: PageNames = {}): BackTarget | undefined {
  const cur = s.entries[s.pos];
  if (!cur || isSignIn(cur.url)) return undefined;
  const i = backIndex(s);
  if (i !== undefined) {
    const t = s.entries[i].trace;
    return { name: pageName(s.entries[i].url, cur.url, names) + (t ? `, trace ${t.id}` : ''), steps: s.pos - i, ...(t ? { traceId: t.id } : {}) };
  }
  if (pathOf(cur.url) === '/projects') return undefined;
  return { name: 'Projects', to: '/projects' };
}
