// Pure helpers behind the role home (#/p/KEY/home): the remembered role (per person, per project, in localStorage),
// where opening a project lands, the chooser chips and the grouping of the waiting list.
import type { HomeRole, WaitItem } from '@shared/storyboard.ts';

export interface KeyStore { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

/** The storage key of the role a person chose on a project. */
export const roleKey = (userId: string, projectKey: string) => `forge.home.role.${userId}.${projectKey}`;

export function readRole(store: KeyStore | undefined, userId: string | undefined, projectKey: string): string | undefined {
  if (!store || !userId || !projectKey) return undefined;
  try { const v = store.getItem(roleKey(userId, projectKey)); return v && v.trim() ? v : undefined; } catch { return undefined; }
}
export function saveRole(store: KeyStore | undefined, userId: string | undefined, projectKey: string, role: string): void {
  if (!store || !userId || !projectKey) return;
  try { if (role.trim()) store.setItem(roleKey(userId, projectKey), role.trim()); else store.removeItem(roleKey(userId, projectKey)); } catch { /* storage full or blocked: the choice is simply not remembered */ }
}

export const KIND_LABEL: Record<WaitItem['kind'], string> = {
  approval: 'Approval', question: 'Question', assumption: 'Assumption to confirm', conflict: 'Conflict', section: 'Spec section',
  test: 'Test case', story: 'Story', proposal: 'Flow change',
};
export const ACT_LABEL: Record<WaitItem['kind'], string> = {
  approval: 'Review and approve', question: 'Answer', assumption: 'Confirm', conflict: 'Settle', section: 'Check the section',
  test: 'Confirm the value', story: 'Open the story', proposal: 'Decide',
};

/** "Product Owner, 2 waiting" for screen readers; the chip shows the number. */
export const chipAria = (r: HomeRole) => `${r.role}, ${r.waiting ? `${r.waiting} waiting` : 'nothing waiting'}`;

/** Roles with something waiting first (most first), then the rest by name. The chosen role is always offered. */
export function chooserRoles(roles: HomeRole[], chosen?: string): HomeRole[] {
  const list = [...roles].sort((a, b) => b.waiting - a.waiting || a.role.localeCompare(b.role));
  if (chosen && !list.some((r) => r.role.toLowerCase() === chosen.toLowerCase())) list.unshift({ role: chosen, waiting: 0, source: 'questions' });
  return list;
}

/** The waiting list in two groups: what is urgent, then the rest. Empty groups are left out. */
export function waitGroups(items: WaitItem[]): { title: string; items: WaitItem[] }[] {
  const urgent = items.filter((i) => i.urgent);
  const rest = items.filter((i) => !i.urgent);
  return [
    ...(urgent.length ? [{ title: 'Urgent: holds the schedule', items: urgent }] : []),
    ...(rest.length ? [{ title: urgent.length ? 'Also waiting on you' : '', items: rest }] : []),
  ];
}

/** How many items show before "Show all" (a long list stays readable). */
export const FIRST_SHOWN = 12;

export const whenText = (iso: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
