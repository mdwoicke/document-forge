// One card: what is being decided, the requirement in its own words, a made-up case, and the two readings as two large
// choices. Picking is refused until the card has been on screen for a moment, so a fast hand cannot answer an unread card.
import { forwardRef, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { consequenceText, holdsLine, MAX_NOTE, MODEL_CHECK, NO_EXAMPLE, NO_EXAMPLE_MODEL, RULES_NOTE, type QuickCard, type ReadingKey } from '@shared/quickfire.ts';
import { Icon } from '../../components/Icon.tsx';
import { Button, Kbd, Tag } from '../../components/primitives.tsx';
import { useTrace } from '../../store/trace.ts';

export type Leaving = 'A' | 'B' | 'aside';
export interface CardProps {
  card: QuickCard; projectKey: string; place: string; armed: boolean; busy: boolean; leaving?: Leaving; modelOn: boolean;
  /** why this person cannot act, when they cannot */
  no?: string; flagging: boolean;
  onPick(r: ReadingKey): void; onFlag(note: string): void; onFlagging(open: boolean): void; onSkip(): void;
}

export const Card = forwardRef<HTMLElement, CardProps>(function Card(p, ref) {
  const { card: c, projectKey, armed, busy, leaving, no } = p; const id = useId();
  const off = !!no || busy;
  return (
    <article ref={ref} tabIndex={-1} className={`qf-card ${leaving ? `out-${leaving}` : ''}`} aria-labelledby={`${id}-p`} aria-describedby={`${id}-c`} data-testid="qf-card" data-card-id={c.id} data-armed={armed && !busy ? '1' : '0'} {...(c.questionId ? { 'data-trace-id': c.questionId } : {})}>
      <header className="qf-meta">
        {c.questionId ? <Link className="id" to={`/p/${projectKey}/questions?item=${c.questionId}`} title={`Open ${c.questionId} on the Questions screen`}>{c.questionId}</Link> : <Tag>No question yet</Tag>}
        {c.blocking && <Tag tone="amber">Blocking</Tag>}
        {c.assumed && <Tag tone="amber">Assumed for now</Tag>}
        {c.role && <span className="muted">Asked of the {c.role}</span>}
        <span className="qf-place muted">{p.place}</span>
      </header>
      <h2 id={`${id}-p`} className="qf-prompt" data-testid="qf-prompt">{c.prompt}</h2>
      <Words card={c} />
      {c.example ? <div className="qf-case" data-testid="qf-case"><span className="qf-label">The case</span><p>{c.example}</p>{c.exampleNote && <p className="xsmall muted">{c.exampleNote}</p>}</div>
        : <p className="qf-none muted" data-testid="qf-no-example"><Icon name="info" />{p.modelOn ? NO_EXAMPLE_MODEL : NO_EXAMPLE} You can still pick a reading.</p>}
      <div className="qf-choices" role="group" aria-label="Two readings. Pick one.">
        {(['A', 'B'] as const).map((k) => {
          const r = c.readings[k];
          return (
            <button key={k} type="button" className="qf-choice" data-testid={`qf-pick-${k}`} data-reading={k} disabled={off} aria-disabled={!armed || undefined} aria-describedby={`${id}-c`} onClick={() => p.onPick(k)}>
              <span className="qf-choice-top"><span className="qf-key" aria-hidden="true">{k === 'A' ? 1 : 2}</span><span className="qf-reading">{r.label}</span></span>
              {r.example && <span className="qf-works">{r.example}</span>}
              {r.result && <span className="qf-result"><span className="qf-label">Result</span><strong data-testid={`qf-result-${k}`}>{r.result}</strong></span>}
            </button>
          );
        })}
      </div>
      <div className="qf-foot">
        <div className="qf-says" id={`${id}-c`}>
          <p data-testid="qf-consequence">{no ?? consequenceText(c)}</p>
          <p className="muted" data-testid="qf-holds">{holdsLine(c)}{c.alsoAsked.length > 0 && ` ${c.alsoAsked.join(', ')} also ${c.alsoAsked.length === 1 ? 'asks' : 'ask'} about ${c.requirements.length === 1 ? 'this requirement' : 'these requirements'} and ${c.alsoAsked.length === 1 ? 'stays' : 'stay'} open.`}</p>
          {c.holds.length > 0 && <details data-testid="qf-held"><summary className="muted">Show {c.holds.length === 1 ? 'the story' : `the ${c.holds.length} stories`}</summary><ul>{c.holds.map((s) => <li key={s.id} data-trace-id={s.id}><span className="id">{s.id}</span> {s.title}, {s.points} {s.points === 1 ? 'point' : 'points'}</li>)}</ul></details>}
          {c.example && <p className={c.origin === 'model' ? 'qf-check' : 'muted'} data-testid="qf-origin">{c.origin === 'model' ? MODEL_CHECK : RULES_NOTE}</p>}
        </div>
        {!p.flagging && <div className="qf-acts">
          <Button icon="users" kbd="F" disabledReason={no} disabled={busy} onClick={() => p.onFlagging(true)} data-testid="qf-flag">Flag for discussion</Button>
          <Button variant="ghost" icon="arrowRight" kbd="S" disabledReason={no} disabled={busy} onClick={p.onSkip} data-testid="qf-skip">Skip for now</Button>
        </div>}
      </div>
      {p.flagging && <FlagForm busy={busy} onSave={p.onFlag} onClose={() => p.onFlagging(false)} />}
    </article>
  );
});

function FlagForm({ busy, onSave, onClose }: { busy: boolean; onSave(note: string): void; onClose(): void }) {
  const [note, setNote] = useState(''); const input = useRef<HTMLInputElement>(null); const id = useId();
  useEffect(() => { input.current?.focus(); }, []);
  return (
    <form className="qf-flag" data-testid="qf-flag-form" onSubmit={(e) => { e.preventDefault(); if (!busy) onSave(note); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <label htmlFor={id}>What should be discussed? You can leave this empty.</label>
      <div className="qf-flag-row">
        <input id={id} ref={input} className="input" value={note} maxLength={MAX_NOTE} onChange={(e) => setNote(e.target.value)} data-testid="qf-note" />
        <Button type="submit" variant="primary" disabled={busy} kbd="Enter" data-testid="qf-flag-save">Flag it</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
      <p className="xsmall muted">The question is not changed. The card moves to "For discussion".</p>
    </form>
  );
}

/** The requirement in its own words, with the sentences it came from one press away. */
function Words({ card: c }: { card: QuickCard }) {
  const [first, ...more] = c.requirements;
  const line = (r: QuickCard['requirements'][number]) => (
    <p key={r.id} data-trace-id={r.id}><button type="button" className="qf-id id" aria-label={`Trace ${r.id}`} title={`Show where ${r.id} comes from`} onClick={() => void useTrace.getState().select(r.id, { kind: 'requirement', title: r.statement }, { open: true })}>{r.id}</button>{r.statement}</p>
  );
  return (
    <div className="qf-words">
      {c.questionId && c.question !== c.prompt && <p className="qf-asks">{c.question}</p>}
      {first && line(first)}
      {(more.length > 0 || c.sources.length > 0) && <details data-testid="qf-source">
        <summary>{[more.length > 0 && `${more.length} more ${more.length === 1 ? 'requirement' : 'requirements'}`, c.sources.length > 0 && (c.sources.length === 1 ? 'the source sentence' : 'the source sentences')].filter(Boolean).join(' and ').replace(/^t/, 'T')}</summary>
        {more.map(line)}
        {c.sources.map((s) => <blockquote key={s.sentenceId}>{s.text}<cite>{[s.doc, s.section].filter(Boolean).join(', ')}</cite></blockquote>)}
      </details>}
    </div>
  );
}
export const KeyHints = () => (
  <p className="qf-hints muted" aria-label="Keyboard: 1 or left arrow picks the first reading, 2 or right arrow the second, F flags, S skips, U undoes the last one">
    <span><Kbd>1</Kbd> <Kbd>←</Kbd> first</span><span><Kbd>2</Kbd> <Kbd>→</Kbd> second</span><span><Kbd>F</Kbd> flag</span><span><Kbd>S</Kbd> skip</span><span><Kbd>U</Kbd> undo</span>
  </p>
);
