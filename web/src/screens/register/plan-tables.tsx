// Register > Plan: the per-sprint table (a real table with a caption and headers; the bar beside each number is
// decoration) and the feature tables (planned in placement order, deferred, not sized), where an author or admin sets a
// feature's own wave and whether it is needed on day one. The wave is the same column the Features tab edits, saved
// with the feature's own revision, so the two tabs stay in step.
import { useState } from 'react';
import type { PlanFeature, PlanPage, PlanResult } from '../../../../shared/reqregister-plan.ts';
import { waveProblem } from '../../../../shared/reqregister-plan.ts';
import { Button } from '../../components/primitives.tsx';
import { planApi } from './plan-api.ts';
import { dateText, num, pageOf, parseNumber, plural, sprintRows, waveSourceText, waveWord } from './plan-logic.ts';
import type { PlanAct, PlanRights } from './PlanTab.tsx';

const SPRINTS_PER_PAGE = 26;
const FEATURES_PER_PAGE = 25;

function Pager({ page, pages, onPage, label }: { page: number; pages: number; onPage: (p: number) => void; label: string }) {
  if (pages <= 1) return null;
  return (
    <div className="plan-pager" role="group" aria-label={label}>
      <Button size="sm" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</Button>
      <span className="small" aria-live="polite">Page {page + 1} of {pages}</span>
      <Button size="sm" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  );
}

export function SprintTable({ page, plan }: { page: PlanPage; plan: PlanResult }) {
  const rows = sprintRows(page.sprints, plan);
  const [p, setP] = useState(0);
  const pg = pageOf(rows, p, SPRINTS_PER_PAGE);
  const max = Math.max(1, ...rows.map((r) => r.capacity));
  return (
    <section className="card plan-section" aria-labelledby="plan-sprints-h" data-testid="plan-sprints">
      <h3 id="plan-sprints-h" tabIndex={-1}>Sprint by sprint</h3>
      <p className="small">Each sprint&apos;s capacity, what the features use of it on the high numbers, and which features are worked in it. Features are placed in order: wave, then day one before not needed on day one, then feature id. A feature takes room in the earliest sprint that has some and may run over several sprints. Calendar: {page.calendar}.</p>
      <div className="table-wrap plan-sprints-wrap" tabIndex={0} role="region" aria-label="Sprint by sprint table, scrolls sideways when narrow">
        <table className="table plan-sprint-table">
          <caption className="sr-only">Sprints with dates, notes, working days and days off, capacity in points, points used on the high numbers, and the features worked. {plural(rows.length, 'sprint')} shown.</caption>
          <thead>
            <tr>
              <th scope="col">Sprint</th><th scope="col">Dates</th><th scope="col">Notes</th><th scope="col">Working days and days off</th>
              <th scope="col">Capacity</th><th scope="col">Used (high numbers)</th><th scope="col">Features worked</th>
            </tr>
          </thead>
          <tbody>
            {pg.items.map((r) => (
              <tr key={r.n} className={r.afterTarget ? 'plan-after' : undefined} data-sprint={r.n}>
                <th scope="row">{r.n}</th>
                <td className="plan-dates">{dateText(r.start).replace(/ \d{4}$/, '')} to <span className="nowrap">{dateText(r.end)}</span></td>
                <td className="plan-notes">{[r.afterTarget ? 'After the target date' : '', ...r.marks].filter(Boolean).map((m) => <span key={m} className={`plan-mark ${m.startsWith('After') ? 'after' : m.startsWith('Last') ? 'target' : 'finish'}`}>{m}</span>)}</td>
                <td className="plan-off"><span className="nowrap">{r.workingDays} of {r.fullDays}</span>{r.daysOff && <span className="small muted plan-off-list">Off: {r.daysOff}</span>}</td>
                <td className="nowrap">
                  <span className="plan-cell-num">{num(r.capacity)}</span>
                  <span className="plan-bar" aria-hidden="true"><span style={{ width: `${(r.capacity / max) * 100}%` }} /></span>
                </td>
                <td className="nowrap">
                  <span className="plan-cell-num">{num(r.used)}</span>
                  <span className="plan-bar used" aria-hidden="true"><span style={{ width: `${(r.used / max) * 100}%` }} /></span>
                </td>
                <td className="plan-feats">{r.features.length ? r.features.map((id, i) => <span key={id} className="nowrap">{id}{i < r.features.length - 1 ? ', ' : ''}</span>) : <span className="muted">None</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={pg.page} pages={pg.pages} onPage={setP} label="Pages of sprints" />
      {plan.high.finish === null && plan.order.length > 0 && <p className="small plan-warn">On the high numbers the work does not finish within the {page.sprints.length} sprints worked out ({plural(page.sprints.length - plan.targetSprints, 'sprint')} past the target date).</p>}
    </section>
  );
}

function FeatureRow({ projectKey, f, page, rights, busy, act, status }: { projectKey: string; f: PlanFeature; page: PlanPage; rights: PlanRights; busy: boolean; act: PlanAct; status: string }) {
  const [wave, setWave] = useState(f.ownWave === null ? '' : String(f.ownWave));
  const [dayOne, setDayOne] = useState<string>(f.dayOne === null ? '' : f.dayOne ? 'yes' : 'no');
  const [seen, setSeen] = useState(f.rev);
  if (seen !== f.rev) { setSeen(f.rev); setWave(f.ownWave === null ? '' : String(f.ownWave)); setDayOne(f.dayOne === null ? '' : f.dayOne ? 'yes' : 'no'); }
  const w = parseNumber(wave, { whole: true, allowBlank: true });
  const err = 'error' in w ? w.error : w.value !== null ? waveProblem(w.value) : undefined;
  const dv = dayOne === '' ? null : dayOne === 'yes';
  const changed = ('value' in w && w.value !== f.ownWave) || dv !== f.dayOne;
  const s = page.sizing.value;
  const pts = f.size ? `${num(s[f.size].low)} to ${num(s[f.size].high)}` : 'Not sized';
  return (
    <tr data-feature={f.id}>
      <th scope="row" className="plan-feat"><span className="mono">{f.id}</span> <span className="plan-feat-name">{f.name}</span></th>
      <td>{f.size || <span className="muted">None</span>}</td>
      <td className={f.size ? undefined : 'muted'}>{pts}</td>
      <td><b>{waveWord(f.wave)}</b><span className="small muted plan-src">{waveSourceText(f, page.titles)}</span></td>
      <td>
        <input className="input sm plan-num" inputMode="numeric" aria-label={`Own wave for ${f.id}. Empty takes the capability's wave.`} placeholder="None" value={wave} disabled={!rights.edit}
          aria-invalid={!!err || undefined} onChange={(e) => setWave(e.target.value)} data-testid={`plan-fwave-${f.id}`} />
        {err && <span className="err small" role="alert">{err}</span>}
      </td>
      <td>
        <select className="select sm" aria-label={`Needed on day one: ${f.id}`} value={dayOne} disabled={!rights.edit} onChange={(e) => setDayOne(e.target.value)} data-testid={`plan-dayone-${f.id}`}>
          <option value="">Not said</option>
          <option value="yes">Yes</option>
          <option value="no">No, can wait</option>
        </select>
      </td>
      <td>{status}</td>
      <td>
        <Button size="sm" disabled={busy || !changed} disabledReason={rights.editWhy ?? err} aria-label={`Save wave and day one of ${f.id}`}
          onClick={() => 'value' in w && void act(() => planApi.feature(projectKey, f.id, { wave: w.value, dayOne: dv, rev: f.rev }), { focus: `[data-feature="${f.id}"] input` })}
          data-testid={`plan-fsave-${f.id}`}>Save</Button>
      </td>
    </tr>
  );
}

export function FeatureTable({ projectKey, page, plan, ids, title, intro, testid, rights, busy, act }: {
  projectKey: string; page: PlanPage; plan: PlanResult; ids: string[]; title: string; intro: string; testid: string; rights: PlanRights; busy: boolean; act: PlanAct;
}) {
  const [p, setP] = useState(0);
  const by = new Map(page.features.map((f) => [f.id, f]));
  const list = ids.map((id) => by.get(id)!).filter(Boolean);
  const pg = pageOf(list, p, FEATURES_PER_PAGE);
  const statusOf = (f: PlanFeature) => {
    if (!f.size) return 'Not counted: no size';
    if (plan.deferred.includes(f.id)) return 'Deferred: not needed on day one';
    const n = plan.high.featureFinish[f.id];
    return n === null || n === undefined ? `Not within ${page.sprints.length} sprints` : `Sprint ${n}${n > plan.targetSprints ? ', after the target' : ''}`;
  };
  const hid = `${testid}-h`;
  return (
    <section className="card plan-section" aria-labelledby={hid} data-testid={testid}>
      <h3 id={hid} tabIndex={-1}>{title} <span className="count">{list.length}</span></h3>
      <p className="small">{intro}</p>
      {!list.length ? <p className="muted small">None.</p> : (
        <div className="table-wrap plan-sprints-wrap" tabIndex={0} role="region" aria-label={`${title} table, scrolls sideways when narrow`}>
          <table className="table plan-feat-table">
            <caption className="sr-only">{title}: size, points, the wave used and where it comes from, the feature&apos;s own wave, day one, and where it finishes on the high numbers.</caption>
            <thead>
              <tr>
                <th scope="col">Feature</th><th scope="col">Size</th><th scope="col">Points (low to high)</th><th scope="col">Wave used</th>
                <th scope="col">Own wave</th><th scope="col">Needed on day one <span className="plan-th-hint">(not said counts as yes)</span></th><th scope="col">Finishes (high numbers)</th><th scope="col"><span className="sr-only">Save</span></th>
              </tr>
            </thead>
            <tbody>
              {pg.items.map((f) => <FeatureRow key={f.id} projectKey={projectKey} f={f} page={page} rights={rights} busy={busy} act={act} status={statusOf(f)} />)}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={pg.page} pages={pg.pages} onPage={setP} label={`Pages of ${title.toLowerCase()}`} />
    </section>
  );
}

