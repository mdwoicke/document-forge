// Register > Plan: the numbers the plan uses. Capacity settings, the point range per T-shirt size and the wave per
// capability. Each shows plainly which numbers are still starting numbers ("not saved yet") and saves only when a
// person presses Save. The plan above follows what is saved (or the starting numbers); a typed change takes effect on
// Save, because the sprints and their days off are worked out by the server's calendar.
import { useState } from 'react';
import {
  CAPACITY_FIELDS, capacityFieldProblem, capacityProblems, sizeRangeProblem, waveProblem, type CapacityField, type PlanPage,
} from '../../../../shared/reqregister-plan.ts';
import { SIZED_SIZES, type RegisterCapacity, type RegisterSizing, type SizedSize } from '../../../../shared/reqregister.ts';
import { Button } from '../../components/primitives.tsx';
import { planApi } from './plan-api.ts';
import { dateText, parseNumber, plural } from './plan-logic.ts';
import type { PlanAct, PlanRights } from './PlanTab.tsx';

export const NOT_SAVED_NOTE = "Not saved yet: these are starting numbers, not the team's.";

function SavedBadge({ saved }: { saved: boolean }) {
  return saved ? <span className="plan-badge saved">Saved</span> : <span className="plan-badge default">Not saved yet</span>;
}

const FIELD_TEXT: Record<CapacityField, { label: string; hint: string; type: 'date' | 'number' }> = {
  firstSprintStart: { label: 'First sprint starts', hint: 'The day sprint 1 starts.', type: 'date' },
  sprintWeeks: { label: 'Sprint length in weeks', hint: 'A whole number from 1 to 6.', type: 'number' },
  targetDate: { label: 'Target date', hint: 'Sprints that end on or before this day count.', type: 'date' },
  developers: { label: 'Developers', hint: 'People doing the Dev work, as a whole number.', type: 'number' },
  pointsPerDeveloper: { label: 'Points per developer per sprint', hint: 'What one developer usually finishes in a full sprint (velocity), not the most they could take.', type: 'number' },
};

export function CapacityForm({ projectKey, page, rights, busy, act }: { projectKey: string; page: PlanPage; rights: PlanRights; busy: boolean; act: PlanAct }) {
  const v = page.capacity.value;
  const initial = () => Object.fromEntries(CAPACITY_FIELDS.map((f) => [f, String(v[f])])) as Record<CapacityField, string>;
  const [draft, setDraft] = useState<Record<CapacityField, string>>(initial);
  const [seen, setSeen] = useState(page.rev);
  if (seen !== page.rev) { setSeen(page.rev); setDraft(initial()); }

  const errors: Partial<Record<CapacityField, string>> = {};
  const value: Record<string, unknown> = {};
  for (const f of CAPACITY_FIELDS) {
    if (FIELD_TEXT[f].type === 'date') { value[f] = draft[f]; }
    else { const n = parseNumber(draft[f], { whole: f !== 'pointsPerDeveloper' }); if ('error' in n) { errors[f] = n.error; continue; } value[f] = n.value; }
    const p = capacityFieldProblem(f, value[f]);
    if (p) errors[f] = p;
  }
  const whole = Object.keys(errors).length ? [] : capacityProblems(value as unknown as RegisterCapacity);
  const bad = Object.values(errors)[0] ?? whole[0];
  const allSaved = !page.capacity.defaults.length;
  const changed = CAPACITY_FIELDS.some((f) => draft[f] !== String(v[f]));
  const save = () => {
    if (bad) return;
    void act(() => planApi.settings(projectKey, { ...(value as Partial<RegisterCapacity>), rev: page.rev }), { focus: '#plan-cap-h' });
  };
  return (
    <section className="card plan-section" aria-labelledby="plan-cap-h" data-testid="plan-settings">
      <h3 id="plan-cap-h" tabIndex={-1}>Dev capacity</h3>
      <p className="small">Capacity is how many story points the Dev team can take on in the sprints up to the target date. Each sprint gives developers x points per developer x (working days / weekdays in the sprint); federal holidays and the year-end break are taken off.</p>
      {!allSaved && <p className="plan-note" data-testid="plan-settings-defaults">{NOT_SAVED_NOTE} {plural(page.capacity.defaults.length, 'number')} below {page.capacity.defaults.length === 1 ? 'is' : 'are'} not saved.</p>}
      <div className="plan-form">
        {CAPACITY_FIELDS.map((f) => {
          const t = FIELD_TEXT[f]; const id = `plan-cap-${f}`;
          return (
            <div className="field" key={f}>
              <label htmlFor={id}>{t.label} <SavedBadge saved={!page.capacity.defaults.includes(f)} /></label>
              <input id={id} className="input" type={t.type === 'date' ? 'date' : 'text'} inputMode={t.type === 'number' ? 'decimal' : undefined} value={draft[f]} disabled={!rights.edit}
                aria-invalid={!!errors[f] || undefined} aria-describedby={`${id}-hint`} onChange={(e) => setDraft({ ...draft, [f]: e.target.value })} data-testid={id} />
              <span className={errors[f] ? 'err' : 'hint'} id={`${id}-hint`} role={errors[f] ? 'alert' : undefined}>{errors[f] ?? t.hint}</span>
            </div>
          );
        })}
      </div>
      {!errors.targetDate && whole.length > 0 && <p className="err small" role="alert">{whole[0]}</p>}
      <div className="plan-actions">
        <Button variant="primary" icon="check" disabled={busy || (!changed && allSaved)} disabledReason={rights.editWhy ?? bad} onClick={save} data-testid="plan-settings-save">
          {allSaved ? 'Save capacity' : "Save these as the team's numbers"}
        </Button>
        <span className="small muted">{changed ? 'The plan changes when you save.' : page.capacity.updatedAt ? `Last saved by the ${page.capacity.updatedByRole} role on ${dateText(page.capacity.updatedAt.slice(0, 10))}.` : 'Nothing saved yet.'}</span>
      </div>
    </section>
  );
}

export function SizingForm({ projectKey, page, rights, busy, act }: { projectKey: string; page: PlanPage; rights: PlanRights; busy: boolean; act: PlanAct }) {
  const initial = () => Object.fromEntries(SIZED_SIZES.map((s) => [s, { low: String(page.sizing.value[s].low), high: String(page.sizing.value[s].high) }])) as Record<SizedSize, { low: string; high: string }>;
  const [draft, setDraft] = useState(initial);
  const [seen, setSeen] = useState(page.rev);
  if (seen !== page.rev) { setSeen(page.rev); setDraft(initial()); }
  const errors: Partial<Record<SizedSize, string>> = {};
  const value: Partial<RegisterSizing> = {};
  for (const s of SIZED_SIZES) {
    const lo = parseNumber(draft[s].low); const hi = parseNumber(draft[s].high);
    if ('error' in lo || 'error' in hi) { errors[s] = `For ${s}: ${'error' in lo ? lo.error : (hi as { error: string }).error}`; continue; }
    const r = { low: lo.value!, high: hi.value! };
    const p = sizeRangeProblem(s, r);
    if (p) errors[s] = p; else value[s] = r;
  }
  const bad = Object.values(errors)[0];
  const allSaved = !page.sizing.defaults.length;
  const changed = SIZED_SIZES.some((s) => draft[s].low !== String(page.sizing.value[s].low) || draft[s].high !== String(page.sizing.value[s].high));
  return (
    <section className="card plan-section" aria-labelledby="plan-size-h" data-testid="plan-sizing">
      <h3 id="plan-size-h" tabIndex={-1}>Points per T-shirt size</h3>
      <p className="small">Demand is the Dev work the features need, in story points. Each feature&apos;s T-shirt size becomes a range: the low number if it turns out small for its size, the high number if it turns out big. The plan is worked out once on each.</p>
      {!allSaved && <p className="plan-note" data-testid="plan-sizing-defaults">{NOT_SAVED_NOTE} Not saved: {page.sizing.defaults.join(', ')}.</p>}
      <table className="table plan-size-table">
        <caption className="sr-only">Low and high story points for each T-shirt size</caption>
        <thead><tr><th scope="col">Size</th><th scope="col">Low points</th><th scope="col">High points</th><th scope="col">State</th></tr></thead>
        <tbody>
          {SIZED_SIZES.map((s) => (
            <tr key={s}>
              <th scope="row">{s}</th>
              {(['low', 'high'] as const).map((k) => (
                <td key={k}>
                  <input className="input sm plan-num" inputMode="decimal" aria-label={`${s} ${k} points`} value={draft[s][k]} disabled={!rights.edit}
                    aria-invalid={!!errors[s] || undefined} onChange={(e) => setDraft({ ...draft, [s]: { ...draft[s], [k]: e.target.value } })} data-testid={`plan-size-${s}-${k}`} />
                </td>
              ))}
              <td><SavedBadge saved={!page.sizing.defaults.includes(s)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {bad && <p className="err small" role="alert">{bad}</p>}
      <div className="plan-actions">
        <Button variant="primary" icon="check" disabled={busy || (!changed && allSaved)} disabledReason={rights.editWhy ?? bad}
          onClick={() => !bad && void act(() => planApi.sizing(projectKey, value, page.rev), { focus: '#plan-size-h' })} data-testid="plan-sizing-save">
          {allSaved ? 'Save point ranges' : "Save these as the team's point ranges"}
        </Button>
        <span className="small muted">A feature with no size is never counted; size features on the Features tab.</span>
      </div>
    </section>
  );
}

export function WavesTable({ projectKey, page, rights, busy, act }: { projectKey: string; page: PlanPage; rights: PlanRights; busy: boolean; act: PlanAct }) {
  const initial = () => Object.fromEntries(page.waves.map((w) => [w.number, w.saved === null ? '' : String(w.saved)])) as Record<string, string>;
  const [draft, setDraft] = useState(initial);
  const [seen, setSeen] = useState(page.rev);
  if (seen !== page.rev) { setSeen(page.rev); setDraft(initial()); }
  const errors: Record<string, string> = {};
  const changes: { number: string; wave: number | null }[] = [];
  for (const w of page.waves) {
    const n = parseNumber(draft[w.number] ?? '', { whole: true, allowBlank: true });
    if ('error' in n) { errors[w.number] = n.error; continue; }
    if (n.value !== null) { const p = waveProblem(n.value); if (p) { errors[w.number] = p; continue; } }
    if (n.value !== w.saved) changes.push({ number: w.number, wave: n.value });
  }
  const bad = Object.entries(errors).map(([k, e]) => `${k}: ${e}`)[0];
  const unsaved = page.waves.filter((w) => w.saved === null);
  return (
    <section className="card plan-section" aria-labelledby="plan-waves-h" data-testid="plan-waves">
      <h3 id="plan-waves-h" tabIndex={-1}>Priority waves per capability</h3>
      <p className="small">The team decides the order. Wave 1 is placed first. The starting waves come from a rule on the title words (enrollment, eligibility, provider, referral and member: wave 1; claim and payment: wave 2; reporting, correspondence, letter and portal: wave 3; anything else: wave 2; when a title names words of two waves, the later wave). A deeper capability takes the wave of the level 2 or level 1 capability above it, and a wave the team saved beats a starting wave. A feature&apos;s own wave, when set, beats both. Descoped capabilities are not planned and are not listed.</p>
      {unsaved.length > 0 && <p className="plan-note" data-testid="plan-waves-defaults">{plural(unsaved.length, 'capability shows its starting wave', 'capabilities show their starting wave')}: default, not saved. Leave a box empty to keep the starting wave.</p>}
      <div className="table-wrap plan-waves-wrap">
        <table className="table">
          <caption className="sr-only">Wave per level 1 and level 2 capability. An empty box keeps the starting wave.</caption>
          <thead><tr><th scope="col">Capability</th><th scope="col">Starting wave</th><th scope="col">Wave set by the team</th><th scope="col">Wave used</th></tr></thead>
          <tbody>
            {page.waves.map((w) => (
              <tr key={w.number} className={w.level === 1 ? 'plan-l1' : undefined}>
                <th scope="row" className="plan-cap">{w.level === 2 && <span aria-hidden="true" className="plan-indent" />}<span className="mono">{w.number}</span> {w.title}</th>
                <td>{w.default}</td>
                <td>
                  <input className="input sm plan-num" inputMode="numeric" aria-label={`Wave for ${w.number} ${w.title}`} placeholder={`${w.default}`} value={draft[w.number] ?? ''} disabled={!rights.edit}
                    aria-invalid={!!errors[w.number] || undefined} onChange={(e) => setDraft({ ...draft, [w.number]: e.target.value })} data-testid={`plan-wave-${w.number}`} />
                </td>
                <td>Wave {w.wave} {w.saved === null ? <span className="plan-badge default">default, not saved</span> : <span className="plan-badge saved">Saved</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {bad && <p className="err small" role="alert">{bad}</p>}
      <div className="plan-actions">
        <Button variant="primary" icon="check" disabled={busy || !changes.length} disabledReason={rights.editWhy ?? bad}
          onClick={() => void act(() => planApi.waves(projectKey, changes, page.rev), { focus: '#plan-waves-h' })} data-testid="plan-waves-save">
          Save {changes.length ? plural(changes.length, 'changed wave') : 'waves'}
        </Button>
        <Button disabled={busy || !unsaved.length} disabledReason={rights.editWhy ?? (!unsaved.length ? 'Every wave is saved already.' : changes.length ? 'Save the waves you typed first.' : undefined)}
          onClick={() => void act(() => planApi.waves(projectKey, unsaved.map((w) => ({ number: w.number, wave: w.default })), page.rev), { focus: '#plan-waves-h' })} data-testid="plan-waves-keep">
          Save the starting waves as the team&apos;s
        </Button>
      </div>
    </section>
  );
}
