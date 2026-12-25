// Register > Features: the confirmed features as a paged table with a search. Choosing a feature opens its panel.
import { useState } from 'react';
import type { FeaturesPage } from '../../../../shared/reqregister-group.ts';
import { FEATURES_PER_PAGE, capabilityText, filterFeatures, ownerWord, pageOf, signoffWord, sizeWord, waveWord } from './features-logic.ts';
import { Pager } from './features-pager.tsx';

export function FeatureTable({ data, openId, onOpen }: { projectKey: string; data: FeaturesPage; openId: string | null; onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const list = filterFeatures(data.features, q);
  const p = pageOf(list, page, FEATURES_PER_PAGE);
  return (
    <section className="card feat-section" aria-labelledby="feat-list-h" data-testid="features-table">
      <div className="feat-section-head">
        <h3 id="feat-list-h" tabIndex={-1}>Features <span className="count">{data.features.length}</span></h3>
        {data.features.length > 0 && (
          <label className="feat-search">
            <span className="sr-only">Search features by id, name, anchor or owner</span>
            <input className="input sm" type="search" placeholder="Search features" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          </label>
        )}
      </div>
      {!data.features.length ? (
        <p className="feat-none">No feature yet. Confirm a proposed grouping above to make the first one. Each feature gets an id such as F-2.1.1-01 from the capability it is anchored at.</p>
      ) : (
        <div className="table-wrap feat-table-wrap">
          <table className="table feat-table">
            <caption className="sr-only">Confirmed features. Choose a feature id to open its details.</caption>
            <thead>
              <tr><th scope="col">Id</th><th scope="col">Name</th><th scope="col">Anchor</th><th scope="col">Rows</th><th scope="col">Size</th><th scope="col">Wave</th><th scope="col">Owner</th><th scope="col">Sign-off</th></tr>
            </thead>
            <tbody>
              {p.items.map((f) => {
                const problems = f.rowIds.filter((id) => data.rows[id]?.problem).length;
                return (
                  <tr key={f.id} className={f.id === openId ? 'on' : undefined} aria-current={f.id === openId ? 'true' : undefined}>
                    <td><button type="button" className="feat-open" data-feature-open={f.id} aria-expanded={f.id === openId} aria-controls="feat-detail" onClick={() => onOpen(f.id)}>{f.id}</button></td>
                    <td className="feat-cell-name">{f.name}</td>
                    <td>{capabilityText(f.anchor, data.titles)}</td>
                    <td>{f.rowIds.length}{problems ? <span className="feat-warn"> ({problems} to check)</span> : null}</td>
                    <td className={f.size ? undefined : 'muted'}>{sizeWord(f.size)}</td>
                    <td className={f.wave === null ? 'muted' : undefined}>{waveWord(f.wave)}</td>
                    <td className={f.ownerRole ? undefined : 'muted'}>{ownerWord(f.ownerRole)}</td>
                    <td><span className={`feat-signoff ${f.signoff}`}>{signoffWord(f.signoff)}</span></td>
                  </tr>
                );
              })}
              {!p.items.length && <tr><td colSpan={8} className="muted">No feature matches the search.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {data.features.length > 0 && <Pager p={p} noun="feature" onPage={setPage} label="Pages of features" />}
    </section>
  );
}
