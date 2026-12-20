// Pure helpers behind the role home: the remembered role (per person, per project), the chooser order, the grouping
// of the waiting list (urgent first) and the wording.
import { describe, expect, it } from 'vitest';
import type { HomeRole, WaitItem } from '../../shared/storyboard.ts';
import { ACT_LABEL, FIRST_SHOWN, KIND_LABEL, chipAria, chooserRoles, readRole, roleKey, saveRole, waitGroups, whenText, type KeyStore } from '../../web/src/screens/home/home-logic.ts';

const memory = (): KeyStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
};
const item = (id: string, over: Partial<WaitItem> = {}): WaitItem => ({ kind: 'question', id, text: id, why: 'Addressed to you', link: '#/p/X/quality', ...over });

describe('remembered role', () => {
  it('is kept per person and per project', () => {
    const s = memory();
    expect(readRole(s, 'u1', 'VEEF')).toBeUndefined();
    saveRole(s, 'u1', 'VEEF', 'Product Owner');
    expect(readRole(s, 'u1', 'VEEF')).toBe('Product Owner');
    expect(readRole(s, 'u2', 'VEEF')).toBeUndefined();
    expect(readRole(s, 'u1', 'HEFI')).toBeUndefined();
    expect([...s.data.keys()]).toEqual([roleKey('u1', 'VEEF')]);
  });
  it('is forgotten when cleared, and never stored without a person or a project', () => {
    const s = memory();
    saveRole(s, 'u1', 'VEEF', 'Test Lead');
    saveRole(s, 'u1', 'VEEF', '');
    expect(readRole(s, 'u1', 'VEEF')).toBeUndefined();
    saveRole(s, undefined, 'VEEF', 'Test Lead');
    saveRole(s, 'u1', '', 'Test Lead');
    expect(s.data.size).toBe(0);
    expect(readRole(undefined, 'u1', 'VEEF')).toBeUndefined();
  });
  it('survives a storage that refuses', () => {
    const broken: KeyStore = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); }, removeItem: () => {} };
    expect(() => saveRole(broken, 'u1', 'VEEF', 'x')).not.toThrow();
    expect(readRole(broken, 'u1', 'VEEF')).toBeUndefined();
  });
});

describe('chooser', () => {
  const roles: HomeRole[] = [
    { role: 'Business Analyst', waiting: 0, source: 'agent' }, { role: 'Test Lead', waiting: 20, source: 'agent' },
    { role: 'Enrollment Operations Manager', waiting: 12, source: 'questions' }, { role: 'Delivery Manager', waiting: 0, source: 'agent' },
  ];
  it('lists roles with the most waiting first, then by name', () => {
    expect(chooserRoles(roles).map((r) => r.role)).toEqual(['Test Lead', 'Enrollment Operations Manager', 'Business Analyst', 'Delivery Manager']);
  });
  it('keeps a remembered role the project no longer names', () => {
    expect(chooserRoles(roles, 'Claims Lead')[0]).toEqual({ role: 'Claims Lead', waiting: 0, source: 'questions' });
    expect(chooserRoles(roles, 'test lead')).toHaveLength(4);
  });
  it('reads a chip out with its count', () => {
    expect(chipAria(roles[1])).toBe('Test Lead, 20 waiting');
    expect(chipAria(roles[0])).toBe('Business Analyst, nothing waiting');
  });
});

describe('waiting list', () => {
  it('shows urgent items first, in their own group', () => {
    const g = waitGroups([item('Q-1', { urgent: true }), item('Q-2'), item('Q-3')]);
    expect(g.map((x) => [x.title, x.items.map((i) => i.id)])).toEqual([['Urgent: holds the schedule', ['Q-1']], ['Also waiting on you', ['Q-2', 'Q-3']]]);
  });
  it('leaves out an empty group', () => {
    expect(waitGroups([item('Q-2')]).map((x) => x.title)).toEqual(['']); // no second heading under "Waiting on you" when nothing is urgent
    expect(waitGroups([])).toEqual([]);
  });
  it('has a plain label and action for every kind', () => {
    for (const k of ['question', 'assumption', 'approval', 'conflict', 'section', 'test', 'story', 'proposal'] as const) {
      expect(KIND_LABEL[k]).toMatch(/^[A-Z][a-z]/);
      expect(ACT_LABEL[k]).toBeTruthy();
      expect(`${KIND_LABEL[k]} ${ACT_LABEL[k]}`).not.toMatch(/\b(node|graph)\b/i);
    }
    expect(FIRST_SHOWN).toBeGreaterThan(5);
    expect(whenText('2026-11-10T09:00:00Z')).toBe('10 Nov 2026');
  });
});
