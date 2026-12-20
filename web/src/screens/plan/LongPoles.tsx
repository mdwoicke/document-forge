// Plan > Long poles: open blocking questions (and dated deliveries from other parties) ranked by how much schedule each
// one holds. Each card has an "Answered by" slider over sprint starts; moving it shows where go-live lands, from the
// curve the server worked out with the same what-if as the Dependencies tab. Nothing here changes the plan.
import { useId, useMemo, useState } from 'react';
import type { LongPole, LongPoles as LongPolesData } from '@shared/longpole.ts';
import { MOCK } from '../../api/client.ts';
import { Button, Segmented, Tag } from '../../components/primitives.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import {
  copySummary, filterPoles, goLiveLine, headerLine, noteLine, plural, pointAt, safePct, safeText, shortDate, slackText,
  sliderAria, sliderText, sortPoles, startSprint, trackBoxes, waitLine, type PoleFilter, type PoleSort,
} from './longpole-logic.ts';
import '../../styles/longpoles.css';

export function LongPoles({ data, err, onRetry }: { data?: LongPolesData; err?: string; onRetry: () => void }) {
  const [filter, setFilter] = useState<PoleFilter>('all');
  const [sort, setSort] = useState<PoleSort>('slack');
  const shown = useMemo(() => (data ? sortPoles(filterPoles(data.poles, filter), sort) : []), [data, filter, sort]);
  if (err) return <ErrorState compact title="The long poles could not be worked out" message={err} onRetry={onRetry} />;
  if (!data) return <Loading lines={6} label="Working out what holds go-live" />;
  const questions = data.poles.filter((p) => p.kind === 'question').length;
  const deliveries = data.poles.length - questions;

  return (
    <div className="stack lp" data-testid="long-poles">
      <div className="lp-top">
        <p className="lp-header" data-testid="lp-header">{headerLine(data)}</p>
        <p className="small muted">Each card is an open blocking question, or a dated delivery from another party, that stories in a sprint wait on. Move the slider to the date it lands and see where go-live goes.</p>
      </div>
      {data.poles.length > 0 && (
        <div className="row wrap lp-controls">
          <Segmented label="Show" value={filter} onChange={setFilter} options={[
            { value: 'all', label: `All ${data.poles.length}` }, { value: 'question', label: `Questions ${questions}` }, { value: 'delivery', label: `Deliveries ${deliveries}` },
          ]} />
          <Segmented label="Sort" value={sort} onChange={setSort} options={[{ value: 'slack', label: 'Least slack' }, { value: 'points', label: 'Most points' }]} />
        </div>
      )}
      {!data.poles.length && MOCK ? (
        <Empty icon="network" title="The offline preview does not work out long poles" why="Run the app against the server to see which open questions hold go-live." />
      ) : !data.poles.length ? (
        <Empty icon="check" title="Nothing on the plan waits on an open question" why="No open or assumed blocking question, and no dated delivery from another party, sits behind a story in a sprint." />
      ) : !shown.length ? (
        <p className="small muted">{filter === 'question' ? 'No open question holds a story in a sprint.' : 'No dated delivery holds a story in a sprint.'}</p>
      ) : (
        <ol className="lp-list" aria-label="Long poles, ranked">
          {shown.map((p, i) => <li key={`${p.kind}-${p.id}-${i}`}><PoleCard pole={p} lp={data} /></li>)}
        </ol>
      )}
      {data.notOnPlan.length > 0 && (
        <details className="lp-off">
          <summary>Not on the plan ({data.notOnPlan.length})</summary>
          <p className="xsmall muted">Open blocking questions that no story in a sprint rests on, so there is nothing to move.</p>
          <ul className="list-plain lp-off-list">
            {data.notOnPlan.map((q) => (
              <li key={q.id}>
                <button type="button" className="lp-link" onClick={() => void useTrace.getState().select(q.id, { kind: 'question', title: q.text }, { open: true })}><span className="id">{q.id}</span> {q.text}</button>
                <span className="xsmall muted"> {q.reason}.</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <ul className="list-plain lp-notes xsmall muted">{data.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </div>
  );
}

function PoleCard({ pole, lp }: { pole: LongPole; lp: LongPolesData }) {
  const uid = useId();
  const [at, setAt] = useState(startSprint(pole));
  const p = pointAt(pole, at);
  const g = goLiveLine(p);
  const n = pole.curve.length;
  const copy = async () => {
    try { await navigator.clipboard.writeText(copySummary(pole)); toast('Summary copied. Paste it into a status email.', 'green'); }
    catch { toast('The browser did not allow copying. Select the text and copy it instead.', 'amber'); }
  };
  const trace = () => void useTrace.getState().select(pole.id, { kind: 'question', title: pole.text }, { open: true });

  return (
    <article className={`card lp-card${pole.slack === 0 ? ' tight' : ''}`} data-pole-id={pole.id} aria-labelledby={`${uid}-h`}>
      <div className="lp-head">
        {pole.kind === 'question'
          ? <button type="button" className="lp-idlink" onClick={trace} title={`Show ${pole.id} and what it touches`}><span className="id">{pole.id}</span></button>
          : <span className="id lp-id">{pole.id}</span>}
        {pole.kind === 'question'
          ? <Tag tone="amber">{pole.state === 'assumed' ? 'Assumed' : 'Open'}</Tag>
          : <Tag>Delivery{pole.plannedDate ? `, due ${shortDate(pole.plannedDate)}` : ''}</Tag>}
        <span className={`lp-slack${pole.slack === 0 ? ' tight' : ''}`}>{slackText(pole)}</span>
        {pole.owner && <span className="xsmall muted">{pole.kind === 'question' ? 'For' : 'From'} {pole.owner}</span>}
        <span className="spacer" />
        <Button size="sm" icon="copy" onClick={copy}>Copy summary</Button>
      </div>
      <h3 id={`${uid}-h`} className="lp-text">{pole.text}</h3>
      <p className="small lp-wait">{waitLine(pole)}</p>
      <p className="small lp-sentence">{pole.sentence}</p>

      <div className="lp-slider">
        <div className="lp-slider-head">
          <label htmlFor={`${uid}-r`} className="small">{pole.kind === 'question' ? 'Answered by' : 'Arrives by'}</label>
          <output htmlFor={`${uid}-r`} className="lp-at" data-testid="lp-at">{shortDate(p.date)} (sprint {p.bySprint})</output>
        </div>
        <div className="lp-range">
          <input id={`${uid}-r`} type="range" min={1} max={n} step={1} value={p.bySprint}
            aria-valuetext={sliderAria(pole, p)} onChange={(e) => setAt(Number(e.target.value))} />
          {pole.latestSafe.bySprint > 0 && pole.latestSafe.bySprint < n && (
            <span className="lp-safe" style={{ left: `calc(8px + (100% - 16px) * ${safePct(pole) / 100})` }} aria-hidden="true"><span className="lp-safe-tick" /></span>
          )}
        </div>
        <div className="lp-range-ends xsmall muted" aria-hidden="true">
          <span>{shortDate(pole.curve[0]?.date, true)} (sprint 1)</span>
          <span>{shortDate(pole.curve[n - 1]?.date, true)} (sprint {n})</span>
        </div>
        <p className="xsmall lp-safe-text" data-testid="lp-safe">{safeText(pole)}.</p>
      </div>

      <div className="lp-track" role="img" aria-label={`${plural(Math.max(lp.plan.lastSprint, p.lastSprint), 'sprint')} of work${p.slip ? `, ${plural(p.slip, 'sprint')} more than today` : ''}. ${sliderText(pole, p)}.`}>
        {trackBoxes(lp, p).map((b) => <span key={b.n} className={`lp-box ${b.state}${b.answer ? ' answer' : ''}`}>S{b.n}</span>)}
      </div>
      <p className={`lp-golive ${g.tone}`} data-testid="lp-golive" aria-live="polite">{g.text}{g.delta && <b className="lp-delta">{g.delta}</b>}</p>
      <p className="xsmall muted lp-note">{noteLine(p)}</p>

      <details className="lp-stories">
        <summary className="xsmall">Stories that wait on it ({pole.stories.length})</summary>
        <ul className="list-plain xsmall">
          {pole.stories.map((s) => (
            <li key={s.id}>
              <button type="button" className="lp-link" onClick={() => void useTrace.getState().select(s.id, { kind: 'backlog', title: s.title }, { open: true })}><span className="id">{s.id}</span> {s.title}</button>
              <span className="muted"> sprint {s.sprint}, {plural(s.points, 'point')}</span>
            </li>
          ))}
        </ul>
      </details>
    </article>
  );
}
