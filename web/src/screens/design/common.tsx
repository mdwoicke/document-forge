// Helpers shared by the Design, Backlog and Test case screens (stages 4 to 6).
import { useEffect } from 'react';
import type { GraphNode, LevelNames, ProjectSettings } from '@shared/types.ts';
import { Tag } from '../../components/primitives.tsx';
import { SHORTCUTS } from '../../shell/keyboard.ts';
import '../../styles/screens-design.css';

/** The flags every item can carry, in one consistent order: stale, assumption, edited, rule draft. */
export function NodeFlags({ n, compact }: { n: GraphNode; compact?: boolean }) {
  return (
    <>
      {n.status === 'stale' && <StaleTag reason={n.staleReason} compact={compact} />}
      {n.assumption && <Tag tone="amber" title="No sentence in the source supports this">{compact ? 'assumption' : 'Assumption: not stated in the source'}</Tag>}
      {n.humanEdited && <Tag title={`Edited by a person (revision ${n.rev})`}>edited</Tag>}
      {n.origin === 'heuristic' && <Tag title="Drafted by built-in rules, not a model. Check it before relying on it.">rule draft</Tag>}
    </>
  );
}

/** "stale: source changed" with the reason; the reason is printed, not only a tooltip, unless compact. */
export function StaleTag({ reason, compact }: { reason?: string; compact?: boolean }) {
  return (
    <span className="stale-flag">
      <Tag tone="amber" title={reason ?? 'The source changed after this was drafted.'}>stale: source changed</Tag>
      {!compact && reason && <span className="xsmall muted stale-why">{reason}</span>}
    </span>
  );
}

/** Adds a group to the shortcut list the help overlay (?) shows, while the screen is mounted. */
export function useShortcutGroup(group: string, items: { keys: string[]; does: string }[]) {
  useEffect(() => {
    const entry = { group, items };
    SHORTCUTS.push(entry);
    return () => { const i = SHORTCUTS.indexOf(entry); if (i >= 0) SHORTCUTS.splice(i, 1); };
  }, [group]); // eslint-disable-line react-hooks/exhaustive-deps
}

export const DEFAULT_LEVELS: LevelNames = { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' };
export const levelName = (s: ProjectSettings | undefined, level: number) => {
  const names = s?.levelNames ?? DEFAULT_LEVELS;
  return [names.l0, names.l1, names.l2, names.l3, names.l4][level] ?? `Level ${level}`;
};

/** Natural order for capability numbers and display ids: 1.2 before 1.10, STO-9 before STO-10. */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
}

export const words = (s: string) => s.replace(/-/g, ' ');
export const cap1 = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** English plural of a level name the project chose: Story → Stories, Epic → Epics, Sub-task → Sub-tasks. */
export const nounPlural = (w: string) => (/[^aeiou]y$/i.test(w) ? `${w.slice(0, -1)}ies` : /(s|x|ch|sh)$/i.test(w) ? `${w}es` : `${w}s`);
export const countOf = (n: number, w: string) => `${n} ${n === 1 ? w : nounPlural(w)}`;
