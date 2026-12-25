// Register > Features: the panel of one feature. Rename, size, wave, owner, the sign-off state a person set on the form,
// its rows with Remove, Add rows (a searchable, paged picker), Split selected rows into a new feature, Merge into...
// and Delete behind a confirmation. Every dialog traps the focus and gives it back (components/Dialog.tsx).
import { useState } from 'react';
import { OWNER_LABEL, SIGNOFF_NOTE, type FeaturesPage } from '../../../../shared/reqregister-group.ts';
import { SIGNOFF_LABEL, SIGNOFF_STATES, SIZES, type RegisterFeature, type SignoffState, type Size } from '../../../../shared/reqregister.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Field } from '../../components/primitives.tsx';
import { featuresApi } from './features-api.ts';
import {
  PICKER_PER_PAGE, ROWS_SHOWN, candidateRows, capabilityText, commonNumber, mergeChoices, ownerProblem, pageOf, parseWave, plural,
  rowHref, rowLine, signoffSetText, sizeWord,
} from './features-logic.ts';
import { Pager } from './features-pager.tsx';
import type { Act, Rights } from './FeaturesTab.tsx';

export function FeatureDetail({ projectKey, feature: f, data, rights, busy, act, onClose }: {
  projectKey: string; feature: RegisterFeature; data: FeaturesPage; rights: Rights; busy: boolean; act: Act; onClose: () => void;
}) {
  const [name, setName] = useState(f.name);
  const [size, setSize] = useState<Size>(f.size);
  const [wave, setWave] = useState(f.wave === null ? '' : String(f.wave));
  const [owner, setOwner] = useState(f.ownerRole);
  const [signoff, setSignoffState] = useState<SignoffState>(f.signoff);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [allRows, setAllRows] = useState(false);
  const [dialog, setDialog] = useState<'add' | 'split' | 'merge' | 'delete' | null>(null);
  const [seenRev, setSeenRev] = useState(f.rev);

  // the panel follows the feature when it changes on the server (after a save, or someone else's)
  if (seenRev !== f.rev) {
    setSeenRev(f.rev);
    setName(f.name); setSize(f.size); setWave(f.wave === null ? '' : String(f.wave)); setOwner(f.ownerRole); setSignoffState(f.signoff);
    setPicked(new Set([...picked].filter((id) => f.rowIds.includes(id))));
  }

  const w = parseWave(wave);
  const waveErr = 'error' in w ? w.error : undefined;
  const ownerErr = ownerProblem(owner);
  const nameErr = name.trim() ? undefined : 'Give the feature a name.';
  const changed = name.trim() !== f.name || size !== f.size || ('value' in w && w.value !== f.wave) || owner.trim() !== f.ownerRole;
  const bad = waveErr ?? ownerErr ?? nameErr;
  const save = () => {
    if (bad || !('value' in w)) return;
    void act(() => featuresApi.patch(projectKey, f.id, { name: name.trim(), size, wave: w.value, ownerRole: owner.trim(), rev: f.rev }));
  };
  const rows = allRows ? f.rowIds : f.rowIds.slice(0, Math.max(ROWS_SHOWN * 3, 30));
  const toggle = (id: string) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const splitWhy = rights.editWhy ?? (!picked.size ? 'Tick the rows that go to the new feature first.' : picked.size === f.rowIds.length ? 'Leave at least one row in this feature.' : undefined);

  return (
    <section className="card feat-section feat-detail" id="feat-detail" aria-labelledby="feat-detail-title" data-testid="features-detail" data-feature={f.id}>
      <div className="feat-section-head">
        <h3 id="feat-detail-title" tabIndex={-1}>{f.id} <span className="feat-detail-name">{f.name}</span></h3>
        <Button size="sm" variant="ghost" icon="close" onClick={onClose}>Close</Button>
      </div>
      <p className="small muted">Anchored at {capabilityText(f.anchor, data.titles)}. The id stays the same when rows come and go, and is never given to another feature.</p>
      {rights.editWhy && <p className="small muted" data-testid="features-detail-role">{rights.editWhy} {rights.decide ? 'You can record the sign-off state below.' : 'You can read everything here.'}</p>}

      <div className="feat-form">
        <Field label="Name" htmlFor="feat-f-name" error={nameErr}>
          <input id="feat-f-name" className="input" value={name} maxLength={200} disabled={!rights.edit} onChange={(e) => setName(e.target.value)} aria-invalid={!!nameErr || undefined} />
        </Field>
        <Field label="T-shirt size" htmlFor="feat-f-size" hint="Blank means not sized yet.">
          <select id="feat-f-size" className="select" value={size} disabled={!rights.edit} onChange={(e) => setSize(e.target.value as Size)}>
            {SIZES.map((s) => <option key={s || 'none'} value={s}>{sizeWord(s)}</option>)}
          </select>
        </Field>
        <Field label="Priority wave" htmlFor="feat-f-wave" hint="A whole number, such as 1 for the first wave, or empty." error={waveErr}>
          <input id="feat-f-wave" className="input" inputMode="numeric" value={wave} disabled={!rights.edit} onChange={(e) => setWave(e.target.value)} aria-invalid={!!waveErr || undefined} />
        </Field>
        <Field label={OWNER_LABEL} htmlFor="feat-f-owner" error={ownerErr}>
          <input id="feat-f-owner" className="input" value={owner} maxLength={120} disabled={!rights.edit} onChange={(e) => setOwner(e.target.value)} aria-invalid={!!ownerErr || undefined} />
        </Field>
        <div className="feat-form-actions">
          <Button variant="primary" icon="check" disabled={busy || !changed} disabledReason={rights.editWhy ?? bad} onClick={save} data-testid="features-save">Save changes</Button>
          {!changed && rights.edit && <span className="small muted">Nothing changed yet.</span>}
        </div>
      </div>

      <div className="feat-signoff-box">
        <h4>Sign-off</h4>
        <p className="small">{SIGNOFF_NOTE}</p>
        <div className="feat-signoff-row">
          <Field label="Sign-off state" htmlFor="feat-f-signoff">
            <select id="feat-f-signoff" className="select" value={signoff} disabled={!rights.decide} onChange={(e) => setSignoffState(e.target.value as SignoffState)}>
              {SIGNOFF_STATES.map((s) => <option key={s} value={s}>{SIGNOFF_LABEL[s]}</option>)}
            </select>
          </Field>
          <Button disabled={busy || signoff === f.signoff} disabledReason={rights.decideWhy} onClick={() => void act(() => featuresApi.signoff(projectKey, f.id, { state: signoff, rev: f.rev }))} data-testid="features-signoff-save">Record state</Button>
        </div>
        <p className="small muted" data-testid="features-signoff-set">Now: <span className={`feat-signoff ${f.signoff}`}>{SIGNOFF_LABEL[f.signoff]}</span>. {signoffSetText(f)}</p>
      </div>

      <div className="feat-rows-box">
        <div className="feat-section-head">
          <h4>Rows in this feature <span className="count">{f.rowIds.length}</span></h4>
          <span className="feat-row-actions">
            <Button size="sm" icon="plus" disabled={busy} disabledReason={rights.editWhy} onClick={() => setDialog('add')}>Add rows</Button>
            <Button size="sm" icon="split" disabled={busy} disabledReason={splitWhy} onClick={() => setDialog('split')}>Split selected rows into a new feature</Button>
            <Button size="sm" icon="merge" disabled={busy} disabledReason={rights.editWhy ?? (data.features.length < 2 ? 'There is no other feature to merge with.' : undefined)} onClick={() => setDialog('merge')}>Merge into...</Button>
            <Button size="sm" variant="danger" icon="trash" disabled={busy} disabledReason={rights.editWhy} onClick={() => setDialog('delete')}>Delete</Button>
          </span>
        </div>
        <ul className="feat-rows feat-rows-edit">
          {rows.map((id) => {
            const r = data.rows[id];
            return (
              <li key={id} data-row={id}>
                <input type="checkbox" id={`feat-pick-${id}`} checked={picked.has(id)} disabled={!rights.edit} onChange={() => toggle(id)} aria-label={`Select ${id} to split`} />
                <a href={rowHref(projectKey, id)} className="feat-rowid">{id}</a>
                <span className="feat-rowtext">
                  {r ? rowLine(r) : ''}
                  {r?.problem && <span className="feat-warn small"> Check: {r.problem}</span>}
                </span>
                <Button size="sm" variant="ghost" disabled={busy} disabledReason={rights.editWhy} aria-label={`Remove ${id} from ${f.id}`}
                  onClick={() => void act(() => featuresApi.rows(projectKey, f.id, { remove: [id], rev: f.rev }), { focus: '#feat-detail-title' })}>Remove</Button>
              </li>
            );
          })}
        </ul>
        {f.rowIds.length > rows.length && <button type="button" className="feat-link small" onClick={() => setAllRows(true)}>Show all {f.rowIds.length} rows</button>}
        {!f.rowIds.length && <p className="feat-none">This feature has no rows now. Add rows, or delete it.</p>}
      </div>

      <AddRowsDialog open={dialog === 'add'} onClose={() => setDialog(null)} projectKey={projectKey} f={f} data={data} busy={busy} act={act} />
      <SplitDialog open={dialog === 'split'} onClose={() => setDialog(null)} projectKey={projectKey} f={f} data={data} picked={[...picked]} busy={busy} act={act} onDone={() => setPicked(new Set())} />
      <MergeDialog open={dialog === 'merge'} onClose={() => setDialog(null)} projectKey={projectKey} f={f} data={data} busy={busy} act={act} />
      <Dialog open={dialog === 'delete'} onClose={() => setDialog(null)} title={`Delete ${f.id}?`}
        description="The feature goes. Its rows stay in the register and are not in a feature any more."
        footer={<>
          <Button onClick={() => setDialog(null)}>Keep it</Button>
          <Button variant="danger" icon="trash" disabled={busy} data-testid="features-delete-confirm"
            onClick={async () => { setDialog(null); await act(() => featuresApi.remove(projectKey, f.id, f.rev), { counts: true, open: null, focus: '#feat-list-h' }); }}>Delete {f.id}</Button>
        </>}>
        <p>{plural(f.rowIds.length, 'row')} will be unlinked. The id {f.id} is not used again, so a new feature at {f.anchor} gets the next number.</p>
      </Dialog>
    </section>
  );
}

function AddRowsDialog({ open, onClose, projectKey, f, data, busy, act }: { open: boolean; onClose: () => void; projectKey: string; f: RegisterFeature; data: FeaturesPage; busy: boolean; act: Act }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const list = candidateRows(data.rows, f.anchor, q);
  const p = pageOf(list, page, PICKER_PER_PAGE);
  const close = () => { setChosen(new Set()); setQ(''); setPage(0); onClose(); };
  const toggle = (id: string) => { const n = new Set(chosen); if (n.has(id)) n.delete(id); else n.add(id); setChosen(n); };
  return (
    <Dialog open={open} onClose={close} wide title={`Add rows to ${f.id}`}
      description={`Dev rows in scope that are not in a feature and sit at or under ${capabilityText(f.anchor, data.titles)}.`}
      footer={<>
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" icon="plus" disabled={busy || !chosen.size} data-testid="features-add-confirm"
          onClick={async () => { const add = [...chosen]; close(); await act(() => featuresApi.rows(projectKey, f.id, { add, rev: f.rev }), { focus: '#feat-detail-title' }); }}>
          Add {plural(chosen.size, 'row')}
        </Button>
      </>}>
      <label className="feat-picker-search">
        <span className="small">Search by row id or words of the requirement</span>
        <input className="input" type="search" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
      </label>
      {!list.length ? (
        <p className="feat-none">{q.trim() ? 'No row matches the search.' : `No Dev row at or under ${f.anchor} is free. Rows already in a feature, rows that are not Dev and rows under a descoped capability are not offered.`}</p>
      ) : (
        <ul className="feat-rows feat-picker" aria-label="Rows you can add">
          {p.items.map((r) => (
            <li key={r.id}>
              <input type="checkbox" id={`feat-add-${r.id}`} checked={chosen.has(r.id)} onChange={() => toggle(r.id)} />
              <label htmlFor={`feat-add-${r.id}`}><b className="feat-rowid">{r.id}</b> <span className="muted small">{capabilityText(r.capability, data.titles)}</span> <span className="feat-rowtext">{rowLine(r)}</span></label>
            </li>
          ))}
        </ul>
      )}
      <Pager p={p} noun="row" onPage={setPage} label="Pages of rows you can add" />
      {chosen.size > 0 && <p className="small" aria-live="polite">{plural(chosen.size, 'row')} chosen.</p>}
    </Dialog>
  );
}

function SplitDialog({ open, onClose, projectKey, f, data, picked, busy, act, onDone }: { open: boolean; onClose: () => void; projectKey: string; f: RegisterFeature; data: FeaturesPage; picked: string[]; busy: boolean; act: Act; onDone: () => void }) {
  const [name, setName] = useState('');
  const anchor = commonNumber(picked.map((id) => data.rows[id]?.capability ?? null));
  const close = () => { setName(''); onClose(); };
  return (
    <Dialog open={open} onClose={close} title={`Split ${plural(picked.length, 'row')} out of ${f.id}`}
      description={`A new feature is made from ${picked.join(', ')}, anchored at the deepest capability they share${anchor ? ` (${capabilityText(anchor, data.titles)})` : ''}. The other rows stay in ${f.id}.`}
      footer={<>
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" icon="split" disabled={busy || !name.trim()} data-testid="features-split-confirm"
          onClick={async () => {
            const n = name.trim(); close();
            const r = await act(() => featuresApi.split(projectKey, f.id, { rowIds: picked, name: n, rev: f.rev }), { counts: true, focus: '#feat-detail-title' });
            if (r) onDone();
          }}>Make the new feature</Button>
      </>}>
      <Field label="Name of the new feature" htmlFor="feat-split-name">
        <input id="feat-split-name" className="input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
    </Dialog>
  );
}

function MergeDialog({ open, onClose, projectKey, f, data, busy, act }: { open: boolean; onClose: () => void; projectKey: string; f: RegisterFeature; data: FeaturesPage; busy: boolean; act: Act }) {
  const [keep, setKeep] = useState<'this' | 'other'>('this');
  const [other, setOther] = useState('');
  const choices = mergeChoices(f, data.features, data.rows, keep);
  const pick = choices.find((c) => c.feature.id === other);
  const close = () => { setOther(''); setKeep('this'); onClose(); };
  const into = keep === 'this' ? f.id : other;
  const from = keep === 'this' ? other : f.id;
  return (
    <Dialog open={open} onClose={close} wide title={`Merge ${f.id} with another feature`}
      description="The rows of both features end up in the one you keep. The other feature is deleted and its id is not used again."
      footer={<>
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" icon="merge" disabled={busy || !pick || !!pick.problem} data-testid="features-merge-confirm"
          onClick={async () => { close(); await act(() => featuresApi.merge(projectKey, { into, from: [from], rev: keep === 'this' ? f.rev : pick?.feature.rev }), { counts: true, open: into, focus: '#feat-detail-title' }); }}>
          {pick ? `Merge ${from} into ${into}` : 'Merge'}
        </Button>
      </>}>
      <fieldset className="feat-keep">
        <legend>Which id do you keep?</legend>
        <label><input type="radio" name="feat-keep" checked={keep === 'this'} onChange={() => setKeep('this')} /> Keep {f.id} ({f.name}) and move the other feature's rows into it</label>
        <label><input type="radio" name="feat-keep" checked={keep === 'other'} onChange={() => setKeep('other')} /> Keep the other feature and move the rows of {f.id} into it</label>
      </fieldset>
      <Field label="Feature to merge with" htmlFor="feat-merge-other" error={pick?.problem ? `${pick.problem} Choose the other id to keep, or another feature.` : undefined}>
        <select id="feat-merge-other" className="select" value={other} onChange={(e) => setOther(e.target.value)}>
          <option value="">Choose a feature</option>
          {choices.map((c) => (
            <option key={c.feature.id} value={c.feature.id}>{c.feature.id} {c.feature.name} ({plural(c.feature.rowIds.length, 'row')}){c.problem ? ', not possible this way' : ''}</option>
          ))}
        </select>
      </Field>
    </Dialog>
  );
}
