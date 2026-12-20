// The in-app history behind the top bar's "Back to <page>" button.
import { describe, expect, it } from 'vitest';
import { EMPTY_NAV, backIndex, backTarget, pageName, record, withScroll, type NavKind, type NavState } from '../../web/src/lib/navHistory.ts';

const names = { docs: { 'tech-spec': 'Technical Specification' }, settings: { users: 'Users and roles' } };
let n = 0;
/** Apply a list of [kind, url] steps; each push or replace gets a fresh router key. */
function walk(steps: [NavKind, string, string?][], from: NavState = EMPTY_NAV): NavState {
  return steps.reduce((s, [kind, url, key]) => record(s, kind, key ?? `k${++n}`, url), from);
}
const label = (s: NavState) => { const t = backTarget(s, names); return t ? `Back to ${t.name}` : undefined; };
/** What the router reports after navigate(-steps): a pop to that entry's own key and address. */
const popBack = (s: NavState) => { const t = backTarget(s, names)!; const e = s.entries[s.pos - t.steps!]; return record(s, 'POP', e.key, e.url); };

describe('pageName', () => {
  it('uses the names of the rail and the page titles', () => {
    expect(pageName('/p/HEFI/backlog', '/p/HEFI/tests')).toBe('Backlog');
    expect(pageName('/p/HEFI/quality', '/p/HEFI/tests')).toBe('Quality gate');
    expect(pageName('/p/HEFI/documents/tech-spec', '/p/HEFI/tests', names)).toBe('Documents: Technical Specification');
    expect(pageName('/p/HEFI/documents?doc=tech-spec', '/p/HEFI/tests', names)).toBe('Documents: Technical Specification');
    expect(pageName('/p/HEFI/documents', '/p/HEFI/tests')).toBe('Documents');
    expect(pageName('/p/HEFI/change', '/p/HEFI/tests')).toBe('Change');
    expect(pageName('/p/HEFI/governance', '/p/HEFI/tests')).toBe('Governance');
    expect(pageName('/projects', '/p/HEFI/tests')).toBe('Projects');
    expect(pageName('/settings/users', '/projects', names)).toBe('Settings: Users and roles');
    expect(pageName('/settings', '/projects')).toBe('Settings');
  });
  it('falls back to a readable form of an unknown document type', () => {
    expect(pageName('/p/HEFI/documents/raid-log', '/p/HEFI/plan')).toBe('Documents: Raid log');
  });
  it('adds the project key only when the page is in a different project', () => {
    expect(pageName('/p/ABC/backlog', '/p/HEFI/backlog')).toBe('Backlog (ABC)');
    expect(pageName('/p/HEFI/backlog', '/p/HEFI/tests')).toBe('Backlog');
    expect(pageName('/p/HEFI/backlog', '/settings/users')).toBe('Backlog');
  });
});

describe('record and backTarget', () => {
  it('offers the page the person came from, not the previous numbered stage', () => {
    const s = walk([['POP', '/projects'], ['PUSH', '/p/HEFI/backlog'], ['PUSH', '/p/HEFI/documents/tech-spec'], ['PUSH', '/p/HEFI/quality']]);
    expect(label(s)).toBe('Back to Documents: Technical Specification');
  });
  it('walks back step by step and adds nothing while doing so', () => {
    let s = walk([['POP', '/projects'], ['PUSH', '/p/HEFI/backlog'], ['PUSH', '/p/HEFI/documents/tech-spec'], ['PUSH', '/settings/users']]);
    const len = s.entries.length;
    expect(label(s)).toBe('Back to Documents: Technical Specification');
    s = popBack(s); expect(s.entries.length).toBe(len); expect(label(s)).toBe('Back to Backlog');
    s = popBack(s); expect(label(s)).toBe('Back to Projects'); expect(backTarget(s)?.steps).toBe(1);
    s = popBack(s); expect(s.pos).toBe(0); expect(label(s)).toBeUndefined();
    expect(s.entries.length).toBe(len);
  });
  it('follows the browser Forward button too', () => {
    let s = walk([['POP', '/projects'], ['PUSH', '/p/HEFI/backlog'], ['PUSH', '/p/HEFI/tests']]);
    s = popBack(s);
    expect(label(s)).toBe('Back to Projects');
    const fwd = s.entries[s.pos + 1];
    s = record(s, 'POP', fwd.key, fwd.url);
    expect(s.pos).toBe(2);
    expect(label(s)).toBe('Back to Backlog');
  });
  it('a new step after going back drops the forward entries, as the browser does', () => {
    let s = walk([['POP', '/projects'], ['PUSH', '/p/HEFI/backlog'], ['PUSH', '/p/HEFI/tests']]);
    s = popBack(s);
    s = walk([['PUSH', '/p/HEFI/design']], s);
    expect(s.entries.map((e) => e.url)).toEqual(['/projects', '/p/HEFI/backlog', '/p/HEFI/design']);
    expect(label(s)).toBe('Back to Backlog');
  });
  it('a replace (a redirect, or a tab kept in the address) overwrites the current entry', () => {
    const s = walk([['POP', '/projects'], ['PUSH', '/p/HEFI'], ['REPLACE', '/p/HEFI/quality'], ['PUSH', '/p/HEFI/backlog?item=ST-1'], ['REPLACE', '/p/HEFI/backlog']]);
    expect(s.entries.map((e) => e.url)).toEqual(['/projects', '/p/HEFI/quality', '/p/HEFI/backlog']);
    expect(label(s)).toBe('Back to Quality gate');
  });
  it('steps over entries of the same page, so it never says "Back to Backlog" on the Backlog', () => {
    const s = walk([['POP', '/p/HEFI/tests?item=TC-1'], ['PUSH', '/p/HEFI/backlog?item=ST-1'], ['PUSH', '/p/HEFI/backlog?item=ST-2']]);
    expect(backIndex(s)).toBe(0);
    expect(backTarget(s, names)).toEqual({ name: 'Test cases', steps: 2 });
    // and the target keeps its own address, tab or item included
    expect(s.entries[0].url).toBe('/p/HEFI/tests?item=TC-1');
  });
  it('ignores the same location reported twice', () => {
    const s = walk([['POP', '/projects', 'a'], ['PUSH', '/p/HEFI/backlog', 'b']]);
    expect(record(s, 'PUSH', 'b', '/p/HEFI/backlog')).toBe(s);
  });
  it('treats an unknown address in this tab (a pasted link, a plain #/ link) as a new step', () => {
    const s = walk([['POP', '/projects'], ['PUSH', '/p/HEFI/backlog'], ['POP', '/p/HEFI/change', 'default']]);
    expect(s.entries.length).toBe(3);
    expect(label(s)).toBe('Back to Backlog');
  });
  it('a new address that matches the previous one is still a new step when the browser history grew', () => {
    let s = walk([['POP', '/p/HEFI/backlog', 'default'], ['POP', '/p/HEFI/tests', 'default']]);
    // without the hint it reads as the browser's Back
    expect(record(s, 'POP', 'default', '/p/HEFI/backlog').pos).toBe(0);
    s = record(s, 'POP', 'default', '/p/HEFI/backlog', true);
    expect(s.entries.map((e) => e.url)).toEqual(['/p/HEFI/backlog', '/p/HEFI/tests', '/p/HEFI/backlog']);
    expect(label(s)).toBe('Back to Test cases');
    expect(backTarget(s)?.steps).toBe(1);
  });
});

describe('when there is no earlier page', () => {
  it('a project page offers Projects, and the Projects page shows no button', () => {
    expect(label(walk([['POP', '/p/HEFI/documents/tech-spec']]))).toBe('Back to Projects');
    expect(backTarget(walk([['POP', '/p/HEFI/backlog']]))).toEqual({ name: 'Projects', to: '/projects' });
    expect(label(walk([['POP', '/settings/users']]))).toBe('Back to Projects');
    expect(label(walk([['POP', '/projects']]))).toBeUndefined();
  });
  it('never points back to the sign-in page, or to pages from before signing in', () => {
    // signed out from the backlog, signed in again, sent back to where they were
    let s = walk([['POP', '/projects'], ['PUSH', '/p/HEFI/backlog'], ['POP', '/login', 'default']]);
    expect(s.entries).toHaveLength(1);
    expect(label(s)).toBeUndefined();
    s = walk([['REPLACE', '/p/HEFI/backlog']], s);
    expect(label(s)).toBe('Back to Projects');
    expect(backTarget(s)?.to).toBe('/projects');
    // a pasted link while signed out: replaced by the sign-in page, then by the page itself
    s = walk([['POP', '/p/HEFI/tests'], ['REPLACE', '/login'], ['REPLACE', '/p/HEFI/tests']]);
    expect(label(s)).toBe('Back to Projects');
    s = walk([['POP', '/login'], ['REPLACE', '/projects']]);
    expect(label(s)).toBeUndefined();
  });
});

describe('withScroll', () => {
  it('keeps the scroll on the entry it belongs to, so a step back can restore it', () => {
    let s = walk([['POP', '/p/HEFI/backlog']]);
    s = withScroll(s, 640);
    s = walk([['PUSH', '/p/HEFI/tests']], s);
    s = popBack(s);
    expect(s.entries[s.pos]).toMatchObject({ url: '/p/HEFI/backlog', scroll: 640 });
    expect(withScroll(s, 640)).toBe(s);
  });
});

describe('Back returns to the trace diagram the person left from', () => {
  it('remembers the trace on the entry being left, names it on the Back button, and forgets it on request', async () => {
    const { withTrace } = await import('../../web/src/lib/navHistory.ts');
    let s = record(EMPTY_NAV, 'PUSH', 'a', '/p/VEEF/jira');
    s = withTrace(s, { id: 'EPI-08', seed: { kind: 'backlog', title: 'Deliver the feed' }, size: { mode: 'tall', h: 600 } });
    s = record(s, 'PUSH', 'b', '/p/VEEF/backlog');
    expect(s.entries[0].trace?.id).toBe('EPI-08');
    const t = backTarget(s);
    expect(t?.name).toBe('Jira, trace EPI-08');
    expect(t?.traceId).toBe('EPI-08');
    const back = record(s, 'POP', 'a', '/p/VEEF/jira');
    expect(back.pos).toBe(0);
    expect(back.entries[0].trace?.size).toEqual({ mode: 'tall', h: 600 });
    expect(withTrace(back, undefined).entries[0].trace).toBeUndefined();
  });
  it('keeps the remembered trace when the same page tidies its address', async () => {
    const { withTrace } = await import('../../web/src/lib/navHistory.ts');
    let s = record(EMPTY_NAV, 'PUSH', 'a', '/p/VEEF/backlog');
    s = withTrace(s, { id: 'STO-001' });
    s = record(s, 'REPLACE', 'a2', '/p/VEEF/backlog?item=STO-001');
    expect(s.entries[0].trace?.id).toBe('STO-001');
  });
});
