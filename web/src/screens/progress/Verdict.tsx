// The readiness verdict: one sentence answers "Can we ship?". Each exit criterion is a chip; pointing at a
// chip, or at a phrase of the sentence, shows its evidence in a reserved panel under the chips, so the
// sentence is never covered. Enter (or a click) pins the evidence; Esc or Enter again unpins it.
import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes } from 'react';
import type { Dashboard, ReadinessReason } from '@shared/types.ts';
import { Icon } from '../../components/Icon.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';

/** Which exit criterion a phrase of the verdict sentence comes from (server/src/results/dashboard.ts wording). */
export function reasonOfPhrase(phrase: string): string | undefined {
  const p = phrase.toLowerCase();
  // Failed tests with no defect count against the defect limits; the component picks critical or high.
  if (p.includes('no defect logged')) return 'Open critical defects';
  if (p.includes('critical defect')) return 'Open critical defects';
  if (p.includes('high-severity defect')) return 'Open high defects';
  if (p.includes('must-have requirement')) return 'Must-have coverage';
  if (p.includes('flaky')) return 'Flaky tests';
  if (/of executed tests pass$/.test(p)) return 'Pass rate';
  if (p.includes('executed') || p.includes('no test cases are planned')) return 'Tests executed';
  return undefined;
}
/** Split "Not yet: A and B." into its phrases. Capability titles may contain "and", so try every split. */
export function splitVerdict(sentence: string): { lead: string; phrases: { text: string; reason?: string }[]; tail: string } | undefined {
  const m = /^(Not yet: |Reference run: not yet ready, because )(.*)(\.)$/.exec(sentence);
  if (!m) return undefined;
  const body = m[2];
  let at = -1; let idx = body.indexOf(' and ');
  while (idx >= 0) {
    const a = reasonOfPhrase(body.slice(0, idx)); const b = reasonOfPhrase(body.slice(idx + 5));
    if (a && b && a !== b) at = idx;
    idx = body.indexOf(' and ', idx + 1);
  }
  const parts = at >= 0 ? [body.slice(0, at), body.slice(at + 5)] : [body];
  return { lead: m[1], phrases: parts.map((t) => ({ text: t, reason: reasonOfPhrase(t) })), tail: m[3] };
}

const kindOfId = (id: string) => (id.startsWith('REQ-') ? 'requirement' : id.startsWith('TC-') ? 'test' : id.startsWith('DEF-') ? 'defect' : id.startsWith('Q-') ? 'question' : undefined);
/** Met, but resting on something unconfirmed: amber with a count, never a clean tick. */
const cautionOf = (r: ReadinessReason) => (r.ok && r.caution ? r.caution : undefined);
const countOf = (caution: string) => /^\d+/.exec(caution)?.[0];

export function Verdict({ dash }: { dash: Dashboard }) {
  const { verdict } = dash;
  const none = dash.runs.length === 0 || verdict.sentence.startsWith('Nothing has been executed');
  const state = none ? 'nodata' : verdict.ready ? 'ready' : 'notready';
  const split = useMemo(() => {
    const s = state === 'notready' ? splitVerdict(verdict.sentence) : undefined;
    if (!s) return s;
    // "N failed tests have no defect logged" belongs to whichever defect limit it breaks.
    const okOf = (label: string) => verdict.reasons.find((r) => r.label === label)?.ok;
    const fix = (r?: string) => (r === 'Open critical defects' && okOf(r) && okOf('Open high defects') === false ? 'Open high defects' : r);
    return { ...s, phrases: s.phrases.map((p) => ({ ...p, reason: fix(p.reason) })) };
  }, [state, verdict.sentence, verdict.reasons]);
  const caveats = dash.caveats ?? [];
  const [hover, setHover] = useState<string>();
  const [pinned, setPinned] = useState<string>();
  const shown = pinned ?? hover;
  const reason = verdict.reasons.find((r) => r.label === shown);
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!pinned) return;
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { setPinned(undefined); e.stopPropagation(); } };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [pinned]);

  const handlers = (label: string): ButtonHTMLAttributes<HTMLButtonElement> => ({
    onMouseEnter: () => setHover(label), onMouseLeave: () => setHover((h) => (h === label ? undefined : h)),
    onFocus: () => setHover(label), onBlur: () => setHover((h) => (h === label ? undefined : h)),
    onClick: () => setPinned((p) => (p === label ? undefined : label)),
    onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPinned((p) => (p === label ? undefined : label)); } },
    'aria-expanded': shown === label, 'aria-controls': 'verdict-evidence',
  });
  const met = verdict.reasons.filter((r) => r.ok && !r.caution).length;
  const cautioned = verdict.reasons.filter((r) => cautionOf(r)).length;

  return (
    <section ref={root} className={`verdict ${state}`} aria-labelledby="verdict-sentence">
      <p className="eyebrow">Can we ship?</p>
      <h2 id="verdict-sentence" className="verdict-sentence">
        {split ? (
          <>
            {split.lead}
            {split.phrases.map((p, i) => (
              <span key={i}>
                {i > 0 && ' and '}
                {p.reason
                  // a span, not a <button>: a button is an atomic inline box, so a long phrase would not wrap with the sentence
                  ? <span role="button" tabIndex={0} className={`vphrase${shown === p.reason ? ' on' : ''}`} {...(handlers(p.reason) as unknown as HTMLAttributes<HTMLSpanElement>)}>{p.text}</span>
                  : p.text}
              </span>
            ))}
            {split.tail}
          </>
        ) : verdict.sentence}
      </h2>
      <div className="verdict-rule" aria-hidden="true" />
      {!none && (
        <>
          <div className="criteria-head">
            <span className="small muted">{met} of {verdict.reasons.length} exit criteria met{cautioned ? `, ${cautioned} more met only on unconfirmed values` : ''}</span>
          </div>
          <ul className="criteria" aria-label="Exit criteria">
            {verdict.reasons.map((r) => <Chip key={r.label} r={r} active={shown === r.label} pinned={pinned === r.label} h={handlers(r.label)} />)}
          </ul>
          {caveats.length > 0 && (
            <ul className="list-plain verdict-caveats small" aria-label="Caveats on the evidence">
              {caveats.map((c) => <li key={c.key} className={c.key === 'not-run' ? 'muted' : 'amber-text'}>{c.text}</li>)}
            </ul>
          )}
          <div id="verdict-evidence" className={`evidence${reason ? ' open' : ''}${pinned ? ' pinned' : ''}`} aria-live="polite">
            {reason ? <Evidence r={reason} pinned={!!pinned} onUnpin={() => setPinned(undefined)} /> : (
              <p className="evidence-hint">Point at a criterion{split ? ' or a phrase of the verdict' : ''} to see the evidence behind it. Press Enter to keep it open.</p>
            )}
          </div>
        </>
      )}
      {none && caveats.length > 0 && (
        <ul className="list-plain verdict-caveats small" aria-label="Caveats on the evidence">
          {caveats.map((c) => <li key={c.key} className="amber-text">{c.text}</li>)}
        </ul>
      )}
      {none && <p className="verdict-none">Load results from a test run (Record results, below) and the verdict is worked out from the exit criteria shown just below.</p>}
    </section>
  );
}

function Chip({ r, active, pinned, h }: { r: ReadinessReason; active: boolean; pinned: boolean; h: ButtonHTMLAttributes<HTMLButtonElement> }) {
  return (
    <li>
      <button type="button" className={`crit ${cautionOf(r) ? 'warn' : r.ok ? 'ok' : 'bad'}${active ? ' on' : ''}${pinned ? ' pinned' : ''}`} {...h} title={cautionOf(r)}>
        {/* a cautioned chip names what its number counts, so a count is never read as the criterion's own value (207 is not a pass rate) */}
        <Icon name={cautionOf(r) ? 'alert' : r.ok ? 'check' : 'close'} size={13} />
        <span>{r.label}{cautionOf(r) && countOf(cautionOf(r)!) && <span className="crit-unconf">: {countOf(cautionOf(r)!)} {/pass/i.test(r.label) ? 'passing on unconfirmed values' : 'unconfirmed'}</span>}</span>
        <span className="sr-only">{cautionOf(r) ? `, met with a caution: ${cautionOf(r)}` : r.ok ? ', met' : ', not met'}</span>
      </button>
    </li>
  );
}

function Evidence({ r, pinned, onUnpin }: { r: ReadinessReason; pinned: boolean; onUnpin: () => void }) {
  const ids = r.nodeIds ?? [];
  const shown = ids.slice(0, 14);
  return (
    <div className="evidence-body">
      <div className="row">
        <span className={`ev-state ${cautionOf(r) ? 'warn' : r.ok ? 'ok' : 'bad'}`}>{cautionOf(r) ? 'Met, unconfirmed' : r.ok ? 'Met' : 'Not met'}</span>
        <b>{r.label}</b>
        <span className="spacer" />
        {pinned
          ? <button type="button" className="ev-unpin" onClick={onUnpin}>Pinned. Unpin <span className="kbd-hint">Esc</span></button>
          : <span className="xsmall muted">Enter keeps this open</span>}
      </div>
      <p className="ev-text">{r.evidence}</p>
      {cautionOf(r) && <p className="ev-text amber-text">{cautionOf(r)}.</p>}
      {ids.length > 0 && (
        <div className="ev-ids" aria-label="Items behind this criterion">
          {shown.map((id) => (
            <TraceTarget key={id} id={id} as="span" kind={kindOfId(id) as never} className="ev-id">{id}</TraceTarget>
          ))}
          {ids.length > shown.length && <span className="xsmall muted">and {ids.length - shown.length} more</span>}
        </div>
      )}
    </div>
  );
}
