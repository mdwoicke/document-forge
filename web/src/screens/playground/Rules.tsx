// The decision table: every drafted rule as a sentence, with the requirement and source sentence it came from. Only a
// confirmed rule decides. Rules about a whole file are listed and never played.
import { memo, type ReactNode } from 'react';
import { ruleSentence, type PlayField, type PlayRule, type Playground } from '@shared/ruleplay.ts';
import { Button, Tag, plural } from '../../components/primitives.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';

export type RuleAct = 'confirm' | 'dismiss' | 'reopen';
interface Handlers { onAct: (r: PlayRule, a: RuleAct) => void; onEdit: (r: PlayRule) => void }
export interface RulesProps extends Handlers { play: Playground; fired: Set<string>; would: Set<string>; clash: Set<string>; decider?: string; canEdit: boolean; canConfirm: boolean; busy?: string }

export function Rules({ play, fired, would, clash, decider, ...h }: RulesProps) {
  const of = (f: (r: PlayRule) => boolean) => play.rules.filter(f); const member = (r: PlayRule) => r.scope === 'member' && r.status !== 'dismissed';
  const changed = of((r) => !!r.changed); const open = of((r) => member(r) && !r.changed && r.status === 'proposed'); const live = of((r) => member(r) && !r.changed && r.status === 'confirmed');
  const file = of((r) => r.scope === 'file' && r.status !== 'dismissed' && !r.changed); const gone = of((r) => r.status === 'dismissed');
  const rows = (l: PlayRule[]) => <ul className="rp-rules">{l.map((r) => <Row key={r.id} r={r} fields={play.fields} state={clash.has(r.id) ? 'clash' : fired.has(r.id) ? 'on' : would.has(r.id) ? 'would' : ''} decides={decider === r.id} canEdit={h.canEdit} canConfirm={h.canConfirm} busy={h.busy === r.id} onAct={h.onAct} onEdit={h.onEdit} />)}</ul>;
  return (
    <div className="rp-table" data-testid="rp-rules">
      {!!changed.length && <Group title="Requirement changed since it was confirmed" n={changed.length} hint="These rules do not decide until a person confirms them against the new wording. To have one drafted afresh, reopen it and draft again.">{rows(changed)}</Group>}
      {!!open.length && <Group title="Waiting for a person to confirm" n={open.length} hint="Read each rule against its requirement. Until it is confirmed it decides nothing.">{rows(open)}</Group>}
      {!!live.length && <Group title="Confirmed" n={live.length} hint="These decide the outcome.">{rows(live)}</Group>}
      {!!file.length && <Fold title={`About a whole file, listed but not played (${file.length})`}>{rows(file)}</Fold>}
      {!!gone.length && <Fold title={`Dismissed (${gone.length})`}>{rows(gone)}</Fold>}
      {!!play.skipped.length && (
        <Fold title={`Read, but no rule could be drafted (${play.skipped.length})`}>
          <ul className="rp-skipped">{play.skipped.map((s) => <TraceTarget key={s.requirementId} as="li" id={s.requirementId} kind="requirement" title={s.statement}><span className="id">{s.requirementId}</span> {s.statement} <span className="muted">{s.reason}</span></TraceTarget>)}</ul>
        </Fold>
      )}
    </div>
  );
}
const Group = ({ title, n, hint, children }: { title: string; n: number; hint: string; children: ReactNode }) => <section aria-label={title}><div className="rp-group-h"><h3>{title} <span className="muted num">{n}</span></h3><p className="xsmall muted">{hint}</p></div>{children}</section>;
const Fold = ({ title, children }: { title: string; children: ReactNode }) => <details className="rp-fold"><summary>{title}</summary>{children}</details>;

const Row = memo(function Row({ r, fields, state, decides, canEdit, canConfirm, busy, onAct, onEdit }: { r: PlayRule; fields: PlayField[]; state: '' | 'on' | 'would' | 'clash'; decides: boolean; canEdit: boolean; canConfirm: boolean; busy: boolean } & Handlers) {
  const s = r.sources[0]; const said = s && s.text !== r.statement;
  return (
    <TraceTarget as="li" id={r.requirementId} kind="requirement" title={r.statement} className={`rp-rule ${r.outcome} ${r.status} ${state}`} data-testid="rp-rule" data-rule={r.id} data-state={state || 'off'} data-status={r.status}>
      <p className="rp-sentence">{ruleSentence(r, fields)}</p>
      <p className="rp-from small"><span className="id">{r.requirementId}</span> {r.statement}</p>
      {said && <blockquote className="small"><span className="num muted">{s.label}</span> {s.text}</blockquote>}
      {r.confirmedStatement && <p className="small rp-old">Confirmed against: <del>{r.confirmedStatement}</del></p>}
      {r.changed === 'removed' && <p className="small rp-old">This requirement was removed from the project.</p>}
      {r.note && <p className="xsmall muted">{r.note}</p>}
      {r.knownConflicts.map((c) => <p key={c.requirementId} className="xsmall rp-known"><Tag tone="red">Known conflict</Tag> The quality gate already found that this disagrees with {c.requirementId}. {c.note}</p>)}
      <div className="rp-meta">
        {decides && <Tag tone={r.outcome === 'accept' ? 'green' : r.outcome === 'reject' ? 'red' : 'amber'}>Decides</Tag>}
        {state === 'would' && <Tag tone="amber">Would fire</Tag>}
        {r.origin !== 'rules' && <Tag>{r.origin === 'model' ? 'Drafted by the model' : 'Edited by a person'}</Tag>}
        {r.questions.slice(0, 2).map((q) => <Tag key={q.id} tone="amber" title={q.question}>{q.id} is open</Tag>)}
        {r.confirmedBy && <span className="xsmall muted">Confirmed by {r.confirmedBy}</span>}
        <span className="grow" />
        {canConfirm && r.changed !== 'removed' && (r.status === 'proposed' || r.changed) && <Button size="sm" variant="approve" icon="check" disabled={busy} onClick={() => onAct(r, 'confirm')} aria-label={`Confirm the rule from ${r.requirementId}`}>{r.changed ? 'Confirm again' : 'Confirm'}</Button>}
        {canEdit && r.status !== 'dismissed' && <Button size="sm" icon="edit" disabled={busy} onClick={() => onEdit(r)} aria-label={`Edit the rule from ${r.requirementId}`}>Edit</Button>}
        {canEdit && (r.status !== 'proposed') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAct(r, 'reopen')} aria-label={`Reopen the rule from ${r.requirementId}`}>Reopen</Button>}
        {canEdit && (r.status === 'proposed' || r.changed) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAct(r, 'dismiss')} aria-label={`Dismiss the rule from ${r.requirementId}`}>Dismiss</Button>}
      </div>
    </TraceTarget>
  );
});
export const rulesLine = (p: Playground) => `${p.counts.confirmed} of ${plural(p.counts.drafted, 'drafted rule')} about a member confirmed. Only confirmed rules decide.`;
