// Register > Jira file: the hierarchy profile form (design 6.2 and 6.6). Issue types, Initiative and Parent Epic as an
// issue or a label, Solution as a label, a field or both, the three sub-task templates (add, remove and reorder by
// keyboard), synced types, extra labels and empty epics. Viewers and reviewers see it read only with the reason.
// Nothing is saved until the person presses Save; the server checks the profile again.
import { useRef, useState, type ReactNode } from 'react';
import { SOLUTION_LABEL, SOLUTION_VALUES, type LevelMode, type RegisterJiraProfile, type SolutionAs, type SolutionValue } from '../../../../shared/reqregister.ts';
import { Button } from '../../components/primitives.tsx';
import { addItem, moveItem, removeItem, splitList, subtaskSentence } from './jirafile-logic.ts';

type Set = (fn: (p: RegisterJiraProfile) => RegisterJiraProfile) => void;

function Radios<T extends string>({ name, legend, value, options, onChange, testId }: { name: string; legend: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; testId?: string }) {
  return (
    <fieldset className="rj-radios" data-testid={testId}>
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="rj-radio">
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

function Text({ id, label, value, onChange, hint, testId, maxLength = 60 }: { id: string; label: string; value: string; onChange: (v: string) => void; hint?: ReactNode; testId?: string; maxLength?: number }) {
  return (
    <div className="field rj-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="input sm" value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} data-testid={testId} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}

/** One editable sub-task list with add, remove, move up and move down; focus stays on the item that moved. */
function SubtaskList({ solution, list, onChange, say, disabled }: { solution: SolutionValue; list: string[]; onChange: (l: string[]) => void; say: (t: string) => void; disabled: boolean }) {
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string>();
  const host = useRef<HTMLDivElement>(null);
  const label = SOLUTION_LABEL[solution];
  const focusLater = (sel: string) => requestAnimationFrame(() => host.current?.querySelector<HTMLElement>(sel)?.focus());
  const move = (i: number, d: -1 | 1) => {
    const to = i + d;
    if (to < 0 || to >= list.length) return;
    onChange(moveItem(list, i, to));
    say(`${list[i]} moved to position ${to + 1} of ${list.length} in the ${label} list.`);
    focusLater(`[data-move="${d < 0 ? 'up' : 'down'}"][data-at="${to}"]`);
    // when the moved item reaches the end, its button in that direction is disabled: focus the other one
    if ((d < 0 && to === 0) || (d > 0 && to === list.length - 1)) focusLater(`[data-move="${d < 0 ? 'down' : 'up'}"][data-at="${to}"]`);
  };
  const remove = (i: number) => {
    onChange(removeItem(list, i));
    say(`${list[i]} removed from the ${label} list. ${list.length - 1 === 0 ? `${label} stories now get no sub-tasks.` : ''}`);
    focusLater(list.length - 1 > 0 ? `[data-name-at="${Math.min(i, list.length - 2)}"]` : `#rj-add-${solution}`);
  };
  const add = () => {
    const r = addItem(list, draft);
    if (r.problem) { setProblem(r.problem); say(r.problem); return; }
    onChange(r.list); setDraft(''); setProblem(undefined);
    say(`${draft.trim()} added to the ${label} list at position ${r.list.length}.`);
  };
  return (
    <div className="rj-subtasks" ref={host} data-testid={`rj-subtasks-${solution}`}>
      <h4 id={`rj-sub-h-${solution}`}>{label}</h4>
      <p className="hint">{subtaskSentence(solution, list)}</p>
      {list.length > 0 && (
        <ol className="rj-sub-list" aria-labelledby={`rj-sub-h-${solution}`}>
          {list.map((name, i) => (
            <li key={`${i}-${list.length}`} className="rj-sub-item">
              <span className="rj-sub-pos" aria-hidden="true">{i + 1}</span>
              <input className="input sm" value={name} maxLength={60} aria-label={`${label} sub-task ${i + 1} of ${list.length}`} data-name-at={i}
                onChange={(e) => onChange(list.map((x, k) => (k === i ? e.target.value : x)))} />
              <Button size="sm" variant="ghost" aria-label={`Move ${name || 'this sub-task'} up`} data-move="up" data-at={i} disabled={disabled || i === 0} onClick={() => move(i, -1)}>Up</Button>
              <Button size="sm" variant="ghost" aria-label={`Move ${name || 'this sub-task'} down`} data-move="down" data-at={i} disabled={disabled || i === list.length - 1} onClick={() => move(i, 1)}>Down</Button>
              <Button size="sm" variant="ghost" aria-label={`Remove ${name || 'this sub-task'}`} disabled={disabled} onClick={() => remove(i)}>Remove</Button>
            </li>
          ))}
        </ol>
      )}
      <div className="rj-sub-add">
        <label className="sr-only" htmlFor={`rj-add-${solution}`}>New {label} sub-task name</label>
        <input id={`rj-add-${solution}`} className="input sm" value={draft} maxLength={60} placeholder={`Add a ${label} sub-task`}
          onChange={(e) => { setDraft(e.target.value); setProblem(undefined); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
          aria-invalid={!!problem} aria-describedby={problem ? `rj-add-err-${solution}` : undefined} data-testid={`rj-add-${solution}`} />
        <Button size="sm" onClick={add} disabled={disabled} data-testid={`rj-add-btn-${solution}`}>Add</Button>
      </div>
      {problem && <span className="err" id={`rj-add-err-${solution}`}>{problem}</span>}
    </div>
  );
}

export interface ProfileFormProps {
  profile: RegisterJiraProfile;
  set: Set;
  editReason?: string;
  say: (t: string) => void;
}

export function ProfileForm({ profile: p, set, editReason, say }: ProfileFormProps) {
  const off = !!editReason;
  const [synced, setSynced] = useState(p.syncedTypes.join(', '));
  const [extra, setExtra] = useState(p.extraLabels.join(', '));
  const [seen, setSeen] = useState(p);
  if (seen !== p && (seen.syncedTypes.join(',') !== p.syncedTypes.join(',') || seen.extraLabels.join(',') !== p.extraLabels.join(','))) {
    // the profile was replaced (saved, discarded or reset): show its lists again
    setSeen(p); setSynced(p.syncedTypes.join(', ')); setExtra(p.extraLabels.join(', '));
  } else if (seen !== p) setSeen(p);
  const modes: { value: LevelMode; label: string }[] = [{ value: 'issue', label: 'As an issue' }, { value: 'label', label: 'As a label' }];
  return (
    <fieldset className="rj-form" disabled={off} data-testid="rj-profile-form">
      <legend className="sr-only">Jira hierarchy profile</legend>
      <div className="rj-form-grid">
        <section className="rj-group" aria-labelledby="rj-g-proj">
          <h4 id="rj-g-proj">Jira project and top levels</h4>
          <Text id="rj-key" label="Jira project key" value={p.projectKey} maxLength={10} testId="rj-project-key" onChange={(v) => set((x) => ({ ...x, projectKey: v.toUpperCase() }))}
            hint="Filled into the ready JQL and the import guide." />
          <Text id="rj-init-name" label="Initiative name" value={p.initiative.name} maxLength={200} onChange={(v) => set((x) => ({ ...x, initiative: { ...x.initiative, name: v } }))} />
          <Radios name="rj-init-mode" legend="Initiative" value={p.initiative.mode} options={modes} testId="rj-initiative-mode" onChange={(v) => set((x) => ({ ...x, initiative: { ...x.initiative, mode: v } }))} />
          {p.initiative.mode === 'issue' && <Text id="rj-init-type" label="Initiative issue type" value={p.initiative.type} onChange={(v) => set((x) => ({ ...x, initiative: { ...x.initiative, type: v } }))} />}
          <Radios name="rj-pe-mode" legend="Parent Epic" value={p.parentEpic.mode} options={modes} testId="rj-parent-epic-mode" onChange={(v) => set((x) => ({ ...x, parentEpic: { ...x.parentEpic, mode: v } }))} />
          {p.parentEpic.mode === 'issue' && <Text id="rj-pe-type" label="Parent Epic issue type" value={p.parentEpic.type} onChange={(v) => set((x) => ({ ...x, parentEpic: { ...x.parentEpic, type: v } }))} />}
          <p className="hint">Levels above Epic need Jira Premium or a hierarchy your Jira admin has set up. Choose "As a label" when your site does not have them: the level becomes a label on every epic and story.</p>
        </section>

        <section className="rj-group" aria-labelledby="rj-g-types">
          <h4 id="rj-g-types">Issue types</h4>
          <Text id="rj-epic-type" label="Epic" value={p.epicType} onChange={(v) => set((x) => ({ ...x, epicType: v }))} />
          <Text id="rj-story-type" label="Story" value={p.storyType} onChange={(v) => set((x) => ({ ...x, storyType: v }))} />
          <Text id="rj-sub-type" label="Sub-task" value={p.subtaskType} onChange={(v) => set((x) => ({ ...x, subtaskType: v }))} />
          <Text id="rj-anchor-type" label="Feature anchor" value={p.featureAnchorType} onChange={(v) => set((x) => ({ ...x, featureAnchorType: v }))}
            hint="A standard type such as Story or Task. Jira gets no Feature issue type: a feature is linked to stories by a label." />
          <label className="rj-check">
            <input type="checkbox" checked={p.emptyEpics} onChange={(e) => set((x) => ({ ...x, emptyEpics: e.target.checked }))} data-testid="rj-empty-epics" />
            <span>Write an epic for every capability in scope, also when no row sits under it yet</span>
          </label>
          <label className="rj-check">
            <input type="checkbox" checked={p.capabilityLabel} onChange={(e) => set((x) => ({ ...x, capabilityLabel: e.target.checked }))} />
            <span>Capability label on every story (for example cap-2.1.1), so the JQL can find work by capability</span>
          </label>
        </section>

        <section className="rj-group" aria-labelledby="rj-g-sol">
          <h4 id="rj-g-sol">Solution</h4>
          <Radios<SolutionAs> name="rj-sol-as" legend="Write Solution to Jira" value={p.solution.as} testId="rj-solution-as"
            options={[{ value: 'label', label: 'As a label (no Jira admin needed)' }, { value: 'field', label: 'As a field column' }, { value: 'both', label: 'Both' }]}
            onChange={(v) => set((x) => ({ ...x, solution: { ...x.solution, as: v } }))} />
          {p.solution.as !== 'label' && (
            <Text id="rj-sol-field" label="Name of the Solution field in Jira" value={p.solution.fieldName} onChange={(v) => set((x) => ({ ...x, solution: { ...x.solution, fieldName: v } }))}
              hint="The file gets a column with this name. A Jira admin creates the field first, with the values Dev, Config and Business Process." />
          )}
          <p className="hint">Labels are solution-dev, solution-config and solution-business-process. A blank Solution stays blank: no label and no sub-tasks.</p>
        </section>

        <section className="rj-group" aria-labelledby="rj-g-sync">
          <h4 id="rj-g-sync">Roadmap sync and extra labels</h4>
          <div className="field rj-field">
            <label htmlFor="rj-synced">Issue types synced to the roadmap tool</label>
            <input id="rj-synced" className="input sm" value={synced} placeholder="for example Epic, Initiative" data-testid="rj-synced-types" aria-describedby="rj-synced-hint"
              onChange={(e) => { setSynced(e.target.value); const v = splitList(e.target.value); set((x) => ({ ...x, syncedTypes: v })); }} />
            <span className="hint" id="rj-synced-hint">Separate types with commas. The tab warns when the file would create issues of these types.</span>
          </div>
          <div className="field rj-field">
            <label htmlFor="rj-extra">Extra labels on every story and epic</label>
            <input id="rj-extra" className="input sm" value={extra} placeholder="for example release-1" aria-describedby="rj-extra-hint"
              onChange={(e) => { setExtra(e.target.value); const v = splitList(e.target.value); set((x) => ({ ...x, extraLabels: v })); }} />
            <span className="hint" id="rj-extra-hint">Separate labels with commas. A label has no spaces.</span>
          </div>
        </section>
      </div>

      <section className="rj-group rj-sub-group" aria-labelledby="rj-g-subs">
        <h4 id="rj-g-subs">Sub-tasks per Solution</h4>
        <p className="hint">Each story gets the sub-tasks of its Solution, in this order. Use Move up and Move down to reorder; at most 8 per list.</p>
        <div className="rj-sub-grid">
          {SOLUTION_VALUES.map((v) => (
            <SubtaskList key={v} solution={v} list={p.subtasks[v]} disabled={off} say={say}
              onChange={(l) => set((x) => ({ ...x, subtasks: { ...x.subtasks, [v]: l } }))} />
          ))}
        </div>
      </section>
    </fieldset>
  );
}
