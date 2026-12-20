// <Diff>: word-level difference between two texts, inline or side by side (uses the `diff` package).
import { useMemo } from 'react';
import { diffWordsWithSpace } from 'diff';

/** mode "auto": inline when most words are kept, side by side when the rewrite changes most of them. */
export function Diff({ before, after, mode = 'inline', beforeLabel = 'Before', afterLabel = 'After' }: { before: string; after: string; mode?: 'inline' | 'side' | 'auto'; beforeLabel?: string; afterLabel?: string }) {
  const parts = useMemo(() => diffWordsWithSpace(before, after), [before, after]);
  const changed = parts.filter((p) => p.added || p.removed).reduce((n, p) => n + p.value.length, 0);
  const side = mode === 'side' || (mode === 'auto' && changed > (before.length + after.length) * 0.45);
  if (side) {
    return (
      <div className="diff side" role="group" aria-label={`${beforeLabel} and ${afterLabel}`}>
        <div><span className="eyebrow">{beforeLabel}</span>{parts.filter((p) => !p.added).map((p, i) => (p.removed ? <del key={i}>{p.value}</del> : <span key={i}>{p.value}</span>))}</div>
        <div><span className="eyebrow">{afterLabel}</span>{parts.filter((p) => !p.removed).map((p, i) => (p.added ? <ins key={i}>{p.value}</ins> : <span key={i}>{p.value}</span>))}</div>
      </div>
    );
  }
  return (
    <div className="diff inline">
      {parts.map((p, i) => (p.added ? <ins key={i} aria-label={`added: ${p.value}`}>{p.value}</ins> : p.removed ? <del key={i} aria-label={`removed: ${p.value}`}>{p.value}</del> : <span key={i}>{p.value}</span>))}
    </div>
  );
}
