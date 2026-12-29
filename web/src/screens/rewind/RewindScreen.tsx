// Project rewind (#/p/KEY/rewind): the project as it stood at an earlier moment. Drag the timeline or play it from the
// first upload to now. The address holds the moment (?at=), so a view can be shared and Back returns to the last one.
// Nothing on this screen changes anything.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { MOMENT_KIND_WORD, kindCount, type RewindMoment, type RewindStage, type RewindState, type RewindTimeline } from '@shared/rewind.ts';
import type { NodeKind, StageState } from '@shared/types.ts';
import { messageOf } from '../../api/client.ts';
import { Icon } from '../../components/Icon.tsx';
import { Button, PageHead, Segmented, Tag } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { STATE_WORD } from '../../lib/stages.ts';
import { MARK_MEANING, shownState } from '../../shell/Rail.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import { DOC_TYPE_LABEL } from '../intake/IntakeScreen.tsx';
import { Glyph } from './Glyph.tsx';
import { Items } from './Items.tsx';
import { Scrubber } from './Scrubber.tsx';
import { useCount, useStill } from './motion.ts';
import { rewindApi } from './rewind-api.ts';
import { SPEEDS, clock, indexOf, longDate, num, plainDate, restMs, sinceWords, stamp, tookWords, type Speed } from './rewind-logic.ts';
import '../../styles/rewind.css';

export default function RewindScreen() {
  const key = useParams().key ?? '';
  const [params, setParams] = useSearchParams();
  const [line, setLine] = useState<RewindTimeline>(); const [err, setErr] = useState<string>(); const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useOnGraphChange(reload);
  useEffect(() => {
    let on = true;
    rewindApi.timeline(key).then((t) => { if (on) { setLine(t); setErr(undefined); } }, (e) => { if (on) setErr(messageOf(e)); });
    return () => { on = false; };
  }, [key, version]);
  const head = <PageHead title="Rewind" lede="See the project as it stood at any moment, or play it from the first upload to now." />;
  if (err && !line) return <div className="stack rw">{head}<ErrorState message={err} onRetry={reload} /></div>;
  if (!line || line.projectKey !== key) return <div className="stack rw">{head}<Loading variant="page" label="Loading the timeline" /></div>;
  return <div className="stack rw" data-testid="rewind">{head}<Board projectKey={key} line={line} version={version} at={params.get('at')} go={(at, push) => setParams((p) => { if (at) p.set('at', at); else p.delete('at'); return p; }, { replace: !push })} /></div>;
}

function Board({ projectKey, line, version, at, go }: { projectKey: string; line: RewindTimeline; version: number; at: string | null; go: (at: string | undefined, push: boolean) => void }) {
  const { moments } = line; const end = moments.length - 1;
  const index = indexOf(moments, at); const m = moments[index]; const isNow = index === end; const when = isNow ? undefined : m.at;
  const [playing, setPlaying] = useState(false); const [speed, setSpeed] = useState<Speed>('1');
  const still = useStill();
  const countMs = still ? 0 : Math.min(500, restMs(speed) * 0.7);
  const move = (i: number, push: boolean) => go(i === end ? undefined : moments[i].at, push);

  // ---- play: one stop at a time; the address is written over, not piled up, while it runs ----
  // `due` is the stop the play-through is at; an address that says otherwise (Back, a pasted link) ends it
  const step = useRef(move); step.current = move; const due = useRef(-1);
  useEffect(() => {
    if (!playing) return;
    if (index >= end || index !== due.current) { setPlaying(false); return; }
    const t = setTimeout(() => { due.current = index + 1; step.current(index + 1, false); }, restMs(speed));
    return () => clearTimeout(t);
  }, [playing, index, end, speed]);
  const toggle = () => { if (playing) { setPlaying(false); return; } due.current = isNow ? 0 : index; if (isNow) move(0, true); setPlaying(true); };

  // ---- the state at the stop: kept once read, the newest question wins, the one before stays on show until then ----
  const kept = useRef(new Map<string, RewindState>()); const [state, setState] = useState<RewindState>(); const [err, setErr] = useState<string>(); const [again, setAgain] = useState(0);
  useEffect(() => { kept.current.clear(); }, [projectKey, version]);
  useEffect(() => {
    const id = when ?? 'now'; const have = kept.current.get(id);
    if (have) { setState(have); setErr(undefined); return; }
    let on = true;
    const t = setTimeout(() => {
      rewindApi.state(projectKey, when).then((s) => { kept.current.set(id, s); if (on) { setState(s); setErr(undefined); } }, (e) => { if (on) setErr(messageOf(e)); });
    }, 25);
    return () => { on = false; clearTimeout(t); };
  }, [projectKey, when, version, again]);
  useEffect(() => {
    if (!playing || index + 1 >= end) return;
    const next = moments[index + 1].at;
    if (!kept.current.has(next)) rewindApi.state(projectKey, next).then((s) => { kept.current.set(next, s); }, () => { /* asked again when it is reached */ });
  }, [playing, index, end, moments, projectKey]);

  const fresh = !!state && (isNow ? state.isNow : state.at === m.at);
  return (
    <>
      <section className={`rw-stage ${isNow ? 'now' : 'past'}`} aria-label="Timeline">
        <div className="rw-asof">
          <div className="rw-when">
            <span className="eyebrow">{isNow ? 'The project today' : 'The project as of'}</span>
            <p className="rw-date" data-testid="rw-asof"><span>{longDate(m.at)}</span> <span className="rw-clock tnum">{clock(m.at)}</span></p>
            <p className="rw-title" data-testid="rw-title"><Glyph kind={m.kind} size={18} /> {isNow ? 'You are at the present. Drag back, or press Play to watch the project grow.' : m.title}</p>
          </div>
          <div className="rw-play">
            <Button variant="primary" icon={playing ? 'pause' : 'play'} onClick={toggle} data-testid="rw-play">{playing ? 'Pause' : isNow ? 'Play from the start' : 'Play to now'}</Button>
            <Segmented<Speed> value={speed} label="Speed" onChange={setSpeed} options={SPEEDS.map((s) => ({ value: s, label: `${s}x` }))} />
          </div>
        </div>
        {!isNow && (
          <div className="rw-ribbon" role="note" data-testid="rw-ribbon"><Icon name="rewind" /><span><strong>You are looking at the past.</strong> Nothing here can be changed.</span><Button size="sm" onClick={() => { setPlaying(false); move(end, true); }}>Back to now</Button></div>
        )}
        <Scrubber moments={moments} index={index} playing={playing} countMs={countMs} onToggle={toggle} onGo={(i, first) => { setPlaying(false); move(i, first); }} />
      </section>

      {err && !fresh ? <ErrorState compact message={err} onRetry={() => setAgain((x) => x + 1)} /> : !state ? <Loading lines={5} label="Loading the project at that moment" /> : (
        <div className={`stack rw-body ${fresh ? '' : 'catching'}`} aria-busy={!fresh}>
          <p className="rw-headline" data-testid="rw-headline">{state.headline}</p>
          <Strip stages={state.stages} here={isNow ? undefined : m.stage} />
          <div className="rw-counts" data-testid="rw-counts">
            {state.kinds.map((k) => <Count key={k.kind} label={k.label} then={k.then} now={k.now} ms={countMs} past={!state.isNow} fresh={m.addedKinds[k.kind] ?? 0} />)}
            <Count label="Links" then={state.links.then} now={state.links.now} ms={countMs} past={!state.isNow} fresh={0} />
          </div>
          <div className="rw-cards">
            <MomentCard m={m} />
            <SinceCard state={state} />
            <Docs state={state} />
          </div>
          {(!!state.caveats.length || !state.isNow) && (
            <aside className="rw-caveats" data-testid="rw-caveats">
              <h3><Icon name="info" /> {state.caveats.length ? 'What this view cannot show' : 'This view is complete'}</h3>
              <ul>
                {state.caveats.map((c) => <li key={c}>{c}</li>)}
                <li>{state.links.complete ? `Removed items and links have been recorded since ${stamp(line.recordingSince)}, so they are shown here.` : `Removed items and links have been recorded since ${stamp(line.recordingSince)}. They cannot be shown before that date. After it they can.`}</li>
              </ul>
            </aside>
          )}
        </div>
      )}
      <Items projectKey={projectKey} at={when} when={isNow ? 'now' : stamp(m.at)} playing={playing} version={version} />
    </>
  );
}

/** The eleven stages as they stood, with the same marks as the rail. */
function Strip({ stages, here }: { stages: RewindStage[]; here?: string }) {
  return (
    <ol className="rw-stages" aria-label="The stages at that moment" data-testid="rw-stages">
      {stages.map((s) => {
        const shown = s.state === 'unknown' ? 'unknown' : shownState(s.stage, s.state);
        const word = shown === 'unknown' ? 'Not known' : shown === 'open' ? 'Open' : STATE_WORD[shown as StageState];
        const why = shown === 'unknown' ? 'The records do not say where this stage stood' : MARK_MEANING[shown];
        return (
          <li key={s.stage} className={`${shown} ${here === s.stage ? 'here' : ''}`} data-state={s.state} title={`${s.label}. ${why}${s.approvedBy ? `, by ${s.approvedBy}` : ''}.`}>
            <span className="top"><span className="n">{s.n}</span><span className={`smark ${shown}`} aria-hidden="true" /></span>
            <span className="lbl">{s.label}</span><span className="w">{word}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Count({ label, then, now, ms, past, fresh }: { label: string; then: number; now: number; ms: number; past: boolean; fresh: number }) {
  const n = useCount(then, ms);
  return (
    <div className={`rw-count ${then ? '' : 'zero'} ${then === now ? 'same' : ''} ${fresh ? 'fresh' : ''}`}>
      <span className="v tnum" aria-hidden="true">{num(n)}</span><span className="sr-only">{num(then)}</span>
      <span className="l">{label}</span>
      <span className="d">{past ? sinceWords(then, now) : ' '}</span>
      <span className="bar" aria-hidden="true"><span style={{ width: `${Math.min(100, now || then ? (then / Math.max(then, now)) * 100 : 0)}%` }} /></span>
    </div>
  );
}

function MomentCard({ m }: { m: RewindMoment }) {
  const kinds = Object.entries(m.addedKinds) as [NodeKind, number][];
  const other = [m.changed ? `${num(m.changed)} changed` : '', m.removed ? `${num(m.removed)} removed` : ''].filter(Boolean).join(', ');
  return (
    <section className="rw-card" aria-labelledby="rw-moment-h" data-testid="rw-moment">
      <h3 id="rw-moment-h">What happened at this moment</h3>
      {m.kind === 'now' ? <p className="muted">Nothing new. This is the project as it stands today.</p> : (
        <>
          <p className="rw-what"><Glyph kind={m.kind} size={18} /><span><strong>{m.title}</strong><br /><span className="muted small">{MOMENT_KIND_WORD[m.kind]}{m.who ? ` by ${m.who}` : ''}. {tookWords(m.from, m.at) ?? ''}</span></span></p>
          {!!m.lines.length && <ul className="rw-lines small">{m.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
          {(!!kinds.length || other) && <p className="rw-delta">{kinds.map(([k, n]) => <Tag key={k} tone="green">+{kindCount(k, n)}</Tag>)}{other && <Tag>{other}</Tag>}</p>}
        </>
      )}
    </section>
  );
}

function SinceCard({ state }: { state: RewindState }) {
  const s = state.since; const line = (n: number, one: string, many: string) => ({ n, text: n === 1 ? one : many });
  const rows = [
    line(s.added, 'item was added', 'items were added'), line(s.changed, 'item was changed', 'items were changed'), line(s.removed, 'item was removed', 'items were removed'),
    line(s.runs, 'stage run finished', 'stage runs finished'), line(s.approvals, 'approval was given', 'approvals were given'),
  ].filter((r) => r.n);
  return (
    <section className="rw-card" aria-labelledby="rw-since-h" data-testid="rw-since">
      <h3 id="rw-since-h">What has happened since</h3>
      {rows.length ? <ul className="rw-since">{rows.map((r) => <li key={r.text}><b className="tnum">{num(r.n)}</b> {r.text}</li>)}</ul> : <p className="muted">{state.isNow ? 'This is the present, so nothing has happened since.' : 'Nothing has changed since then.'}</p>}
      {!!s.statusOnly && <p className="xsmall muted">For {num(s.statusOnly)} of the changed items only the approval status moved.</p>}
      <p className="small rw-res"><Icon name="target" /> {state.results.runs ? `${num(state.results.runs)} of ${num(state.results.runsNow)} test runs were in the project${state.results.latest ? `. The latest, ${state.results.latest.label}, had ${num(state.results.latest.passed)} passed and ${num(state.results.latest.failed)} failed.` : '.'}` : state.results.runsNow ? `No test results yet. ${num(state.results.runsNow)} test runs were brought in later.` : 'No test results.'}</p>
    </section>
  );
}

function Docs({ state }: { state: RewindState }) {
  return (
    <section className="rw-card" aria-labelledby="rw-docs-h" data-testid="rw-docs">
      <h3 id="rw-docs-h">Source documents</h3>
      {state.docs.length ? (
        <ul className="rw-docs">
          {state.docs.map((d) => (
            <li key={d.id}><Icon name="file" /><span className="nm" title={d.name}><span className="ellipsis">{d.name ?? 'A document that has been deleted since'}</span><span className="xsmall muted">{d.docType ? `${DOC_TYPE_LABEL[d.docType]}, ` : ''}uploaded {plainDate(d.uploadedAt)}</span></span>
              <span className="vs">{d.versionNow > d.version ? <Tag tone="amber" title={`Version ${d.versionNow} is in use today`}>Version {d.version}, now {d.versionNow}</Tag> : <Tag>Version {d.version}</Tag>}</span></li>
          ))}
        </ul>
      ) : <p className="muted">No source document had been uploaded yet.</p>}
    </section>
  );
}
