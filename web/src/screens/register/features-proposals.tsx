// Register > Features: the proposed groupings, as cards. Each says why in words, the anchor, its rows (id and the first
// 160 characters), and takes an editable name. Confirm makes a feature; Not a feature hides it for this visit only;
// Confirm all shown confirms the cards on the page, and only those still the same on the server.
import { useState } from 'react';
import { RULE_LABEL, type FeaturesPage } from '../../../../shared/reqregister-group.ts';
import type { FeatureProposal } from '../../../../shared/reqregister.ts';
import { Button, Tag } from '../../components/primitives.tsx';
import { featuresApi } from './features-api.ts';
import { PROPOSALS_PER_PAGE, ROWS_SHOWN, capabilityText, pageOf, plural, rowHref, rowLine, visibleProposals } from './features-logic.ts';
import { Pager } from './features-pager.tsx';
import type { Act, Rights } from './FeaturesTab.tsx';

/** Names typed on cards, kept while the tab is open, by proposal key. */
type Names = Record<string, string>;

export function Proposals({ projectKey, data, hidden, onHide, onUnhideAll, rights, busy, act }: {
  projectKey: string; data: FeaturesPage; hidden: ReadonlySet<string>; onHide: (p: FeatureProposal) => void; onUnhideAll: () => void;
  rights: Rights; busy: boolean; act: Act;
}) {
  const [page, setPage] = useState(0);
  const [names, setNames] = useState<Names>({});
  const shown = visibleProposals(data.proposals, hidden);
  const p = pageOf(shown, page, PROPOSALS_PER_PAGE);
  const hiddenHere = data.proposals.filter((x) => hidden.has(x.key)).length;
  const nameOf = (x: FeatureProposal) => names[x.key] ?? x.suggestedName;

  const confirm = (x: FeatureProposal) => {
    const name = nameOf(x).trim();
    const i = p.items.indexOf(x);
    void act(() => featuresApi.create(projectKey, { name, rowIds: x.rowIds, fromProposal: x.key }),
      { counts: true, focus: i >= 0 && p.items[i + 1] ? `[data-proposal="${p.items[i + 1].key}"]` : '#feat-proposals-h' });
  };
  const confirmShown = () => {
    const typed: Names = {};
    for (const x of p.items) if (names[x.key] !== undefined && names[x.key].trim()) typed[x.key] = names[x.key].trim();
    void act(() => featuresApi.confirmAll(projectKey, p.items.map((x) => x.key), typed), { counts: true, focus: '#feat-proposals-h' });
  };
  const overlap = p.items.some((x, i) => p.items.some((y, j) => j !== i && y.rowIds.some((r) => x.rowIds.includes(r))));

  return (
    <section className="card feat-section" aria-labelledby="feat-proposals-h" data-testid="features-proposals">
      <div className="feat-section-head">
        <h3 id="feat-proposals-h" tabIndex={-1}>Proposed groupings <span className="count">{shown.length}</span></h3>
        <Button variant="primary" size="sm" icon="check" disabledReason={rights.editWhy ?? (p.items.length ? undefined : 'There is no proposal on this page.')}
          disabled={busy} onClick={confirmShown} data-testid="features-confirm-all">
          Confirm all shown ({p.items.length})
        </Button>
      </div>
      <p className="small muted feat-explain">
        Suggestions worked out by rules from the register's own columns, in this order: the same Feature column text, the same
        technical inventory item, the same flow (each inside one epic), then the same capability. A suggestion is not a feature and
        is not counted anywhere until someone confirms it.{overlap ? ' Some groupings on this page share rows (smaller groupings with similar wording sit inside a capability grouping): confirming one leaves the others out.' : ''}
      </p>
      {hiddenHere > 0 && (
        <p className="small">{plural(hiddenHere, 'grouping is', 'groupings are')} hidden for this visit. <button type="button" className="feat-link" onClick={onUnhideAll}>Show {hiddenHere === 1 ? 'it' : 'them'} again</button></p>
      )}
      {!shown.length ? (
        <p className="feat-none" data-testid="features-no-proposals">
          {data.proposals.length ? 'Every proposed grouping is hidden for this visit.' : 'No grouping to propose: every Dev row in scope is in a feature, or no Dev row can be grouped yet.'}
        </p>
      ) : (
        <ol className="feat-cards">
          {p.items.map((x) => (
            <ProposalCard key={x.key} projectKey={projectKey} x={x} data={data} name={nameOf(x)} rights={rights} busy={busy}
              onName={(v) => setNames({ ...names, [x.key]: v })} onConfirm={() => confirm(x)} onHide={() => onHide(x)} />
          ))}
        </ol>
      )}
      <Pager p={p} noun="grouping" onPage={setPage} label="Pages of proposed groupings" />
    </section>
  );
}

function ProposalCard({ projectKey, x, data, name, rights, busy, onName, onConfirm, onHide }: {
  projectKey: string; x: FeatureProposal; data: FeaturesPage; name: string; rights: Rights; busy: boolean;
  onName: (v: string) => void; onConfirm: () => void; onHide: () => void;
}) {
  const [all, setAll] = useState(false);
  const rows = all ? x.rowIds : x.rowIds.slice(0, ROWS_SHOWN);
  const nameId = `feat-name-${x.key}`;
  const empty = !name.trim();
  return (
    <li className={`feat-card ${x.rule === 'similar-wording' ? 'sub' : ''}`} data-proposal={x.key} data-rule={x.rule} tabIndex={-1} aria-labelledby={`${nameId}-h`}>
      <div className="feat-card-head">
        <Tag tone={x.rule === 'similar-wording' ? undefined : 'teal'}>{RULE_LABEL[x.rule]}</Tag>
        <h4 id={`${nameId}-h`}>{plural(x.rowIds.length, 'row')} at {capabilityText(x.anchor, data.titles)}</h4>
      </div>
      <p className="small feat-reason">{x.reason}</p>
      <ul className="feat-rows">
        {rows.map((id) => {
          const r = data.rows[id];
          return (
            <li key={id}>
              <a href={rowHref(projectKey, id)} className="feat-rowid">{id}</a>
              <span className="feat-rowtext">{r ? rowLine(r) : ''}</span>
            </li>
          );
        })}
      </ul>
      {x.rowIds.length > ROWS_SHOWN && (
        <button type="button" className="feat-link small" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer rows' : `Show all ${x.rowIds.length} rows`}
        </button>
      )}
      <div className="feat-card-foot">
        <label className="feat-name" htmlFor={nameId}>
          <span className="small">Feature name</span>
          <input id={nameId} className="input sm" value={name} maxLength={200} disabled={!rights.edit}
            onChange={(e) => onName(e.target.value)} aria-invalid={empty || undefined} />
        </label>
        <Button size="sm" variant="primary" icon="check" disabled={busy || empty} disabledReason={rights.editWhy ?? (empty ? 'Give the feature a name first.' : undefined)} onClick={onConfirm}>Confirm</Button>
        <Button size="sm" variant="ghost" onClick={onHide} title="Hides this grouping until you leave or reload the page. Nothing is stored.">Not a feature</Button>
      </div>
    </li>
  );
}
