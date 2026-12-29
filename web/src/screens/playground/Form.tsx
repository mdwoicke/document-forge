// The made-up member. Every field is a real control. A slider's track is painted with what each stretch of it would
// decide, all other values as they are, so the edges can be seen before they are crossed.
import { memo, type CSSProperties } from 'react';
import { VERDICT_WORDS, num, valueWords, type Member, type PlayField, type PlayRule, type PlayValue } from '@shared/ruleplay.ts';
import { Button, Segmented } from '../../components/primitives.tsx';
import { place, ticks, zones } from './play-logic.ts';

interface FormProps { fields: PlayField[]; member: Member; rules: PlayRule[]; /** rules used to paint the tracks */ paint: PlayRule[]; faint: boolean; lit: Set<string>; onChange: (key: string, v: PlayValue) => void; onReset: () => void; onSave: () => void; saveReason?: string; saving: boolean }
const GROUPS: { title: string; types: PlayField['type'][] }[] = [{ title: 'Dates', types: ['date-offset'] }, { title: 'Status and codes', types: ['enum'] }, { title: 'Numbers', types: ['number'] }, { title: 'Checks', types: ['boolean'] }];

export function MemberForm({ fields, member, rules, paint, faint, lit, onChange, onReset, onSave, saveReason, saving }: FormProps) {
  const mine = fields.filter((f) => f.scope === 'member' && !f.hidden);
  return (
    <section className="rp-form card" aria-labelledby="rp-form-h" data-testid="rp-form">
      <div className="rp-form-head"><h2 id="rp-form-h">A made-up member</h2><Button size="sm" variant="ghost" icon="refresh" onClick={onReset}>Start again</Button></div>
      <div className="rp-form-body">
        {GROUPS.map((g) => {
          const list = mine.filter((f) => g.types.includes(f.type)); if (!list.length) return null;
          return (
            <fieldset key={g.title} className="rp-group"><legend>{g.title}</legend>
              {list.map((f) => (f.type === 'boolean' ? <Check key={f.key} f={f} on={member[f.key] === true} lit={lit.has(f.key)} onChange={onChange} />
                : f.type === 'enum' ? <Choice key={f.key} f={f} value={String(member[f.key])} lit={lit.has(f.key)} onChange={onChange} />
                  : <Slider key={f.key} f={f} member={member} rules={rules} paint={paint} faint={faint} lit={lit.has(f.key)} onChange={onChange} />))}
            </fieldset>
          );
        })}
      </div>
      <div className="rp-form-foot"><Button size="sm" icon="pin" onClick={onSave} disabled={saving} disabledReason={saveReason} data-testid="rp-save">Save this member</Button><span className="xsmall muted">Nobody real. Every value is yours to set.</span></div>
    </section>
  );
}

function Slider({ f, member, rules, paint, faint, lit, onChange }: { f: PlayField; member: Member; rules: PlayRule[]; paint: PlayRule[]; faint: boolean; lit: boolean; onChange: FormProps['onChange'] }) {
  const v = Number(member[f.key]); const zs = zones(f, member, paint); const marks = ticks(f, rules); const id = `rp-f-${f.key}`;
  const words = valueWords(f, v); const here = zs.find((z) => place(f, v) >= z.from && place(f, v) <= z.to);
  const set = (n: number) => { if (Number.isFinite(n)) onChange(f.key, Math.min(f.max!, Math.max(f.min!, n))); };
  return (
    <div className={`rp-field rp-slider ${lit ? 'lit' : ''}`}>
      <div className="rp-field-top">
        <label htmlFor={id}>{f.label}</label>
        <span className="rp-num"><input type="number" className="input sm num" aria-label={`${f.label}, ${f.type === 'date-offset' ? 'days, minus for before' : f.unit ?? 'number'}`} value={v} min={f.min} max={f.max} step={f.step} onChange={(e) => { if (e.target.value !== '' && e.target.value !== '-') set(e.target.valueAsNumber); }} /></span>
      </div>
      <div className={`rp-track ${faint ? 'faint' : ''}`}>
        <div className="rp-zones" aria-hidden="true">
          {zs.map((z, i) => <span key={i} className={`z ${z.verdict} ${z.conflict ? 'clash' : ''}`} style={{ left: `${z.from * 100}%`, width: `${(z.to - z.from) * 100}%` }} />)}
        </div>
        <input id={id} type="range" min={f.min} max={f.max} step={f.step} value={v} data-verdict={here?.verdict} data-field={f.key}
          aria-valuetext={`${words}. ${here ? VERDICT_WORDS[here.verdict] : ''}${here?.conflict ? '. Two requirements disagree' : ''}`} onChange={(e) => set(e.target.valueAsNumber)} />
        <div className="rp-ticks" aria-hidden="true">
          {marks.map((t, i) => {
            const near = i > 0 && t.at - marks[i - 1].at < 0.09;
            return <button key={t.value} type="button" tabIndex={-1} className={`rp-tick ${t.live ? 'live' : ''} ${near ? 'near' : ''}`} style={{ '--at': t.at } as CSSProperties} title={`${t.requirementIds.join(', ')}: the edge is at ${valueWords(f, t.value)}. Click to go there.`} onClick={() => set(t.value)}><i />{!near && <span>{num(t.value)}</span>}</button>;
          })}
        </div>
      </div>
      <p className="rp-words xsmall">{words}</p>
    </div>
  );
}

const Choice = memo(function Choice({ f, value, lit, onChange }: { f: PlayField; value: string; lit: boolean; onChange: FormProps['onChange'] }) {
  const o = f.options ?? []; const short = o.length <= 4 && o.reduce((n, x) => n + x.label.length, 0) <= 44;
  return (
    <div className={`rp-field ${lit ? 'lit' : ''}`}>
      <div className="rp-field-top"><label htmlFor={short ? undefined : `rp-f-${f.key}`}>{f.label}</label></div>
      {short ? <Segmented label={f.label} value={value} options={o} onChange={(v) => onChange(f.key, v)} />
        : <select id={`rp-f-${f.key}`} className="select" value={value} onChange={(e) => onChange(f.key, e.target.value)}>{o.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>}
    </div>
  );
});

const Check = memo(function Check({ f, on, lit, onChange }: { f: PlayField; on: boolean; lit: boolean; onChange: FormProps['onChange'] }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={`rp-switch ${lit ? 'lit' : ''}`} onClick={() => onChange(f.key, !on)}>
      <span className="t">{f.label}</span><span className="s" aria-hidden="true"><i /></span><span className="w xsmall" aria-hidden="true">{on ? 'Yes' : 'No'}</span>
    </button>
  );
});
