// Role home from a seeded project: roles from questions and agent cards (never people), the waiting list filtered by
// role with urgent items first, a plain headline when nothing waits, and one computation behind counts and lists.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedStoryboard } from '../storyboard/fixture.ts';
import { buildRoleHome, byUrgency, headlineFor, homeData, homeRoles, normRole, sameRole, waitingCandidates } from './home.ts';
import type { LongPoles } from '../../../shared/longpole.ts';

let dir: string; let seed: ReturnType<typeof seedStoryboard>; let data: ReturnType<typeof homeData>;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-home-'));
  seed = seedStoryboard(dir);
  data = homeData(seed.ctx, seed.project.id);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const home = (role: string) => buildRoleHome(data.g, data.x, role, data.candidates);

describe('role matching', () => {
  it('matches ignoring case, punctuation, plurals and small misspellings', () => {
    expect(sameRole('Product Owner', 'product owners')).toBe(true);
    expect(sameRole('Enrollment Operations Manager', 'Enrolment Operations Manager')).toBe(true);
    expect(sameRole('Test Lead', 'TEST LEAD.')).toBe(true);
    expect(normRole('The Product Owners')).toBe('product owner');
  });
  it('keeps different roles apart', () => {
    expect(sameRole('Claims Operations Manager', 'Enrollment Operations Manager')).toBe(false);
    expect(sameRole('Test Lead', 'Test Manager')).toBe(false);
    expect(sameRole('NVCA Identity Management Lead', 'Identity Management Lead')).toBe(false);
    expect(sameRole('Business Analyst', 'Senior Business Analyst')).toBe(false);
  });
});

describe('roles', () => {
  it('offers the roles named in questions and every card role, with waiting counts from the same list', () => {
    const roles = homeRoles(data.g, data.candidates);
    const by = (r: string) => roles.find((x) => x.role === r);
    expect(by('Enrollment Operations Manager')).toMatchObject({ source: 'questions', waiting: 2 });
    // "product owners" in a question is the card's Product Owner: one role, from both
    expect(by('Product Owner')).toMatchObject({ source: 'both' });
    expect(roles.some((r) => r.role === 'product owners')).toBe(false);
    for (const generic of ['Business Analyst', 'Scrum Master', 'Test Lead', 'Solution Architect', 'Delivery Manager', 'Test Manager']) expect(by(generic), generic).toBeTruthy();
    // the role a question was re-addressed from is still named, the one it waits on now holds it
    expect(by('Business Sponsor')?.waiting).toBe(0);
    expect(by('Claims Operations Manager')?.waiting).toBe(1);
    for (const r of roles) expect(home(r.role).waiting).toHaveLength(r.waiting);
    // never a person's name
    expect(roles.map((r) => r.role)).not.toContain('Pat Reviewer');
  });
});

describe('waiting list', () => {
  it('lists the questions addressed to a role, urgent (blocking) first', () => {
    const h = home('Enrollment Operations Manager');
    expect(h.waiting.map((w) => [w.kind, w.id, !!w.urgent])).toEqual([['question', 'Q-01', true], ['question', 'Q-02', false]]);
    // Q-01 holds the first story of the plan: the long poles give it no slack
    expect(h.waiting[0].why).toMatch(/^Addressed to you; holds go-live: no slack\. Answer by /);
    expect(h.waiting[1].why).toBe('Addressed to you');
    expect(h.waiting[0].link).toBe('#/p/ELIG/quality');
    expect(h.headline).toBe('2 things wait on you; 1 holds go-live.');
    expect(h.coworkers.map((c) => c.agent)).toEqual(['Quality gate reviewer']);
    expect(h.coworkers[0].drafted).toBe('Raised 3 questions to you; 2 still open.');
  });
  it('gives a stage waiting for approval to the role its card supports, and the agent beside it', () => {
    const h = home('Test Lead');
    const approval = h.waiting.find((w) => w.kind === 'approval');
    expect(approval).toMatchObject({ id: 'tests', urgent: true, link: '#/p/ELIG/tests' });
    expect(approval!.why).toMatch(/^Your gate: Test cases approval/);
    expect(h.waiting[0].kind).toBe('approval');
    expect(h.coworkers.map((c) => c.agent)).toEqual(['Quality gate reviewer', 'Test designer']);
    // the case still holding a value to be confirmed waits on the Test Lead too
    expect(h.waiting.some((w) => w.kind === 'test' && w.id === 'TC-0001')).toBe(true);
  });
  it('confirms assumptions with the role, and a story too large to plan waits on the product owner', () => {
    const h = home('Product Owner');
    expect(h.waiting.map((w) => [w.kind, w.id])).toEqual([['assumption', 'Q-03'], ['story', 'STO-006']]);
    expect(h.waiting[1].why).toBe('13 points: too large for one sprint, split it');
  });
  it('says plainly when nothing waits on a role', () => {
    const h = home('Delivery Manager');
    expect(h.waiting).toEqual([]);
    expect(h.headline).toBe('Nothing waits on you right now.');
    expect(h.coworkers[0].agent).toBe('Delivery planner');
  });
  it('gives the chooser only when no role is asked for', () => {
    expect(home('')).toEqual({ role: '', coworkers: [], waiting: [], headline: 'Choose your role to see what waits on you.', recent: [] });
  });
  it('marks a question on the critical path (no slack) as holding go-live', () => {
    const poles = { plan: { lastSprint: 1, goLive: '', sprintLengthDays: 10, sprints: [] }, notOnPlan: [], notes: [],
      poles: [{ kind: 'question', id: 'Q-02', text: '', stories: [], dependents: 0, points: 3, firstSprint: 1, latestSafe: { bySprint: 1, date: '2026-11-02' }, slack: 0, curve: [], sentence: 'Answer by 2 Nov or go-live moves.' }] } as unknown as LongPoles;
    const x = { ...data.x, poles };
    const h = buildRoleHome(data.g, x, 'Enrollment Operations Manager', waitingCandidates(data.g, x));
    expect(h.waiting.map((w) => [w.id, !!w.urgent])).toEqual([['Q-01', true], ['Q-02', true]]);
    expect(h.waiting[0].why).toBe('Addressed to you; blocking: work rests on the answer');
    expect(h.waiting[1].why).toMatch(/holds go-live: no slack\. Answer by 2 Nov/);
    expect(h.headline).toBe('2 things wait on you; 1 holds go-live.');
  });
  it('orders urgent first, then by kind, then by id', () => {
    const items = [
      { kind: 'test', id: 'TC-0002', text: '', why: '', link: '' }, { kind: 'question', id: 'Q-10', text: '', why: '', link: '' },
      { kind: 'question', id: 'Q-9', text: '', why: '', link: '' }, { kind: 'story', id: 'STO-1', text: '', why: '', link: '', urgent: true },
    ] as const;
    expect([...items].sort(byUrgency).map((i) => i.id)).toEqual(['STO-1', 'Q-9', 'Q-10', 'TC-0002']);
    expect(headlineFor([{ kind: 'test', id: 'x', text: '', why: '', link: '' }], 0)).toBe('1 thing waits on you.');
  });
});

describe('recently', () => {
  it('shows approvals of the role\'s stages and answers to its questions, newest first, with display names', () => {
    expect(home('Enrollment Operations Manager').recent).toEqual([{ at: '2026-11-10T09:00:00Z', text: 'Q-05 answered by Sam Lead' }]);
    expect(home('Product Owner').recent.map((r) => r.text)).toEqual(['Backlog approved by Sam Lead']);
    expect(home('Senior Business Analyst').recent.map((r) => r.text)).toEqual(['Quality gate approved by Sam Lead', 'Quality gate reopened by Sam Lead', 'Quality gate approved by Pat Reviewer']);
  });
});
