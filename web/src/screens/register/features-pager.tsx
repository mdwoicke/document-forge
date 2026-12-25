// Previous and next for the paged lists of Register > Features (proposals, features, the row picker).
import { Button } from '../../components/primitives.tsx';
import { pageText, type Paged } from './features-logic.ts';

export function Pager({ p, noun, many, onPage, label }: { p: Paged<unknown>; noun: string; many?: string; onPage: (page: number) => void; label: string }) {
  return (
    <nav className="feat-pager" aria-label={label}>
      <span className="small muted">{pageText(p, noun, many)}</span>
      {p.pages > 1 && (
        <span className="feat-pager-btns">
          <Button size="sm" icon="chevronLeft" disabled={p.page === 0} onClick={() => onPage(p.page - 1)}>Previous</Button>
          <Button size="sm" disabled={p.page >= p.pages - 1} onClick={() => onPage(p.page + 1)}>Next</Button>
        </span>
      )}
    </nav>
  );
}
