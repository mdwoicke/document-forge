// Edit one rule. The sentence at the top is rebuilt as the person types, so what is saved is what they read.
import { useState } from 'react';
import { ruleSentence, type Condition, type Op, type Outcome, type PlayField, type PlayRule, type RulePatch } from '@shared/ruleplay.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Segmented } from '../../components/primitives.tsx';
import { DATE_WORDS, NUMBER_WORDS, firstCondition, fromDate, toDate, type DateWord } from './play-logic.ts';

export function RuleEditor({ rule, fields, busy, onClose, onSave }: { rule: PlayRule; fields: PlayField[]; busy: boolean; onClose: () => void; onSave: (p: RulePatch) => void }) {
  const [when, setWhen] = useState<Condition[]>(rule.when); const [outcome, setOutcome] = useState<Outcome>(rule.outcome); const [note, setNote] = useState(rule.note ?? '');
  const list = fields.filter((f) => f.scope === rule.scope); const set = (i: number, c: Condition) => setWhen((w) => w.map((x, k) => (k === i ? c : x)));
  const save = (confirm: boolean) => onSave({ action: 'edit', when, outcome, note, confirm });
  return (
    <Dialog open wide title={`Edit the rule from ${rule.requirementId}`} description={rule.statement} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button disabled={busy || !when.length} onClick={() => save(false)}>Save as a proposal</Button><Button variant="approve" icon="check" disabled={busy || !when.length || rule.changed === 'removed'} onClick={() => save(true)}>Save and confirm</Button></>}>
      <div className="stack rp-edit">
        <p className="rp-sentence" data-testid="rp-edit-sentence" aria-live="polite">{when.length ? ruleSentence({ when, outcome }, fields) : 'Add a condition.'}</p>
        <Segmented<Outcome> label="Outcome" value={outcome} onChange={setOutcome} options={[{ value: 'accept', label: 'Accept' }, { value: 'reject', label: 'Reject' }, { value: 'review', label: 'Manual review' }]} />
        <ul className="rp-conds">
          {when.map((c, i) => {
            const f = list.find((x) => x.key === c.field);
            return (
              <li key={i}>
                <span className="xsmall muted">{i ? 'and' : 'when'}</span>
                <select className="select" aria-label={`Condition ${i + 1}: what it tests`} value={c.field} onChange={(e) => set(i, firstCondition(list.find((x) => x.key === e.target.value)!))}>{list.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
                {f && <Value f={f} c={c} n={i + 1} onChange={(v) => set(i, { ...c, ...v })} />}
                <Button size="sm" variant="ghost" iconOnly icon="trash" aria-label={`Remove condition ${i + 1}`} disabled={when.length < 2} onClick={() => setWhen((w) => w.filter((_, k) => k !== i))} />
              </li>
            );
          })}
        </ul>
        <div><Button size="sm" icon="plus" disabled={when.length >= 8 || !list.length} onClick={() => setWhen((w) => [...w, firstCondition(list.find((f) => !w.some((c) => c.field === f.key)) ?? list[0])])}>Add a condition</Button></div>
        <div className="field"><label htmlFor="rp-note">Note</label><textarea id="rp-note" className="textarea" maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} /><span className="hint">Say why it differs from the wording, if it does. Everyone who reads the table sees this.</span></div>
      </div>
    </Dialog>
  );
}

function Value({ f, c, n, onChange }: { f: PlayField; c: Condition; n: number; onChange: (v: Pick<Condition, 'op' | 'value'>) => void }) {
  if (f.type === 'boolean') return <select className="select" aria-label={`Condition ${n}: yes or no`} value={String(c.value)} onChange={(e) => onChange({ op: '=', value: e.target.value === 'true' })}><option value="true">is true</option><option value="false">is not true</option></select>;
  if (f.type === 'enum') {
    const many = c.op === 'in';
    return <><select className="select" aria-label={`Condition ${n}: comparison`} value={c.op} onChange={(e) => { const op = e.target.value as Op; const first = Array.isArray(c.value) ? c.value[0] : String(c.value); onChange({ op, value: op === 'in' ? [first] : first }); }}><option value="=">is</option><option value="!=">is not</option><option value="in">is one of</option></select>
      {many ? <span className="rp-many" role="group" aria-label={`Condition ${n}: values`}>{f.options?.map((o) => <label key={o.value} className="check"><input type="checkbox" checked={(c.value as string[]).includes(o.value)} onChange={(e) => { const l = c.value as string[]; const next = e.target.checked ? [...l, o.value] : l.filter((x) => x !== o.value); if (next.length) onChange({ op: 'in', value: next }); }} />{o.label}</label>)}</span>
        : <select className="select" aria-label={`Condition ${n}: value`} value={String(c.value)} onChange={(e) => onChange({ op: c.op, value: e.target.value })}>{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}</>;
  }
  const typed = (s: string) => Math.max(0, Number(s) || 0);
  if (f.type === 'date-offset') return <DateValue f={f} c={c} n={n} typed={typed} onChange={onChange} />;
  return <><select className="select" aria-label={`Condition ${n}: comparison`} value={c.op} onChange={(e) => onChange({ op: e.target.value as Op, value: c.value })}>{Object.entries(NUMBER_WORDS).map(([k, w]) => <option key={k} value={k}>is {w}</option>)}</select>
    <input type="number" className="input num" min={0} step="any" aria-label={`Condition ${n}: value`} value={Number(c.value)} onChange={(e) => onChange({ op: c.op, value: typed(e.target.value) })} />{f.unit && <span className="small">{f.unit}</span>}</>;
}
function DateValue({ f, c, n, typed, onChange }: { f: PlayField; c: Condition; n: number; typed: (s: string) => number; onChange: (v: Pick<Condition, 'op' | 'value'>) => void }) {
  const [d, setD] = useState(() => toDate(c)); const put = (p: Partial<typeof d>) => { const next = { ...d, ...p }; setD(next); onChange(fromDate(next)); };
  return <><select className="select" aria-label={`Condition ${n}: comparison`} value={d.word} onChange={(e) => put({ word: e.target.value as DateWord })}>{Object.entries(DATE_WORDS).map(([k, w]) => <option key={k} value={k}>is {w}</option>)}</select>
    <input type="number" className="input num" min={0} step={1} aria-label={`Condition ${n}: days`} value={d.days} onChange={(e) => put({ days: Math.round(typed(e.target.value)) })} /><span className="small">days</span>
    <select className="select" aria-label={`Condition ${n}: before or after`} value={d.side} onChange={(e) => put({ side: e.target.value as 'after' | 'before' })}><option value="after">after</option><option value="before">before</option></select><span className="small">{f.reference}</span></>;
}
