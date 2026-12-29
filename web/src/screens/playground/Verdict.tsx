// The outcome, large, and the requirement that decided it, lit up with its source sentence. When two requirements
// disagree, both stand here side by side in red.
import { useEffect, useState } from 'react';
import { VERDICT_WORDS, conflictSentence, type Evaluation, type PlayField, type PlayRule, type Verdict as V } from '@shared/ruleplay.ts';
import { Icon } from '../../components/Icon.tsx';
import { Tag } from '../../components/primitives.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';

const GLYPH: Record<V, string> = { accept: 'check', reject: 'close', review: 'users', none: 'question' };
const TONE = { accept: 'green', reject: 'red', review: 'amber' } as const;
export const OutcomeTag = ({ outcome }: { outcome: V }) => <Tag tone={outcome === 'none' ? undefined : TONE[outcome]}>{outcome === 'none' ? 'No rule' : outcome === 'review' ? 'Manual review' : VERDICT_WORDS[outcome]}</Tag>;

export function Verdict({ now, preview, rules, fields, confirmed, saved, onJump }: { now: Evaluation; /** what the drafts would say, while nothing is confirmed */ preview?: Evaluation; rules: PlayRule[]; fields: PlayField[]; confirmed: number; saved?: string; onJump: (id: string) => void }) {
  const by = new Map(rules.map((r) => [r.id, r])); const clash = now.conflicts[0]; const decider = by.get(now.deciding[0] ?? '');
  const words = VERDICT_WORDS[now.outcome];
  // read out once the slider rests, not on every step of a drag
  const say = `${words}. ${clash ? conflictSentence(by.get(clash.a)!, by.get(clash.b)!, fields) : decider ? `Decided by ${decider.requirementId}.` : ''}`;
  const [spoken, setSpoken] = useState(say); useEffect(() => { const t = setTimeout(() => setSpoken(say), 500); return () => clearTimeout(t); }, [say]);
  const pair = clash ? [by.get(clash.a)!, by.get(clash.b)!] : [];
  return (
    <section className={`rp-verdict ${now.outcome} ${clash ? 'clash' : ''}`} aria-label="Outcome" data-testid="rp-verdict" data-outcome={now.outcome}>
      <p className="sr-only" role="status">{spoken}</p>
      <div className="rp-out" key={now.outcome} aria-hidden="true"><span className="g"><Icon name={GLYPH[now.outcome]} size={26} /></span><strong data-testid="rp-outcome">{words}</strong></div>
      {clash ? (
        <>
          <div className="rp-clash" data-testid="rp-clash">
            <p><strong>Two requirements disagree.</strong> {conflictSentence(pair[0], pair[1], fields)}{now.conflicts.length > 1 ? ` ${now.conflicts.length - 1} more ${now.conflicts.length === 2 ? 'pair disagrees' : 'pairs disagree'} here too.` : ''} The stricter answer is the one shown.</p>
            {saved && <p className="xsmall" data-testid="rp-clash-saved">{saved}</p>}
          </div>
          <div className="rp-pair">{pair.map((r) => <Decider key={r.id} r={r} clash />)}</div>
        </>
      ) : decider ? <><Decider key={decider.id} r={decider} />{now.deciding.length > 1 && <p className="rp-also xsmall">Also decided by {now.deciding.slice(1).map((id) => by.get(id)!.requirementId).join(', ')}.</p>}</>
        : <p className="rp-none">{!confirmed ? 'No rule is confirmed yet, so nothing decides. Confirm a rule below and it starts to work here at once.' : `None of the ${confirmed} confirmed ${confirmed === 1 ? 'rule' : 'rules'} matches this member. The documents, as confirmed so far, do not say what happens to it.`}</p>}
      {preview && preview.outcome !== 'none' && <p className="rp-preview small" data-testid="rp-preview"><Tag tone="amber">Not confirmed</Tag> If every proposed rule were confirmed, this would be <b>{VERDICT_WORDS[preview.outcome]}</b>, by {preview.deciding.map((id) => by.get(id)!.requirementId).join(', ')}.{preview.conflicts.length ? ' Two of them would disagree.' : ''}</p>}
      <Lamps rules={rules} now={now} onJump={onJump} />
    </section>
  );
}

function Decider({ r, clash }: { r: PlayRule; clash?: boolean }) {
  const s = r.sources[0];
  return (
    <TraceTarget id={r.requirementId} kind="requirement" title={r.statement} as="article" className={`rp-decider ${r.outcome} ${clash ? 'clash' : ''}`} data-testid="rp-decider">
      <header><span className="id">{r.requirementId}</span>{clash ? <OutcomeTag outcome={r.outcome} /> : <span className="xsmall muted">decided it</span>}</header>
      <p>{r.statement}</p>
      {s && s.text !== r.statement ? <blockquote><span className="num muted">{s.label}</span> {s.text}</blockquote> : s ? <p className="xsmall muted">Word for word from {s.label}{s.doc ? ` of ${s.doc}` : ''}.</p> : <Tag tone="amber">No source sentence</Tag>}
    </TraceTarget>
  );
}

/** One lamp for each rule about a member: lit when it fires, dashed while it is only proposed. */
function Lamps({ rules, now, onJump }: { rules: PlayRule[]; now: Evaluation; onJump: (id: string) => void }) {
  const list = rules.filter((r) => r.scope === 'member' && r.status !== 'dismissed'); const fired = new Set(now.fired), would = new Set(now.wouldFire), red = new Set(now.conflicts.flatMap((c) => [c.a, c.b]));
  return (
    <div className="rp-lamps" role="group" aria-label="Every rule about a member">
      {list.map((r) => {
        const live = r.status === 'confirmed' && !r.changed; const on = fired.has(r.id);
        return <button key={r.id} type="button" className={`rp-lamp ${r.outcome} ${on ? 'on' : ''} ${live ? '' : 'draft'} ${would.has(r.id) ? 'would' : ''} ${red.has(r.id) ? 'clash' : ''}`} onClick={() => onJump(r.id)}
          aria-label={`${r.requirementId}: ${on ? 'fires' : would.has(r.id) ? 'would fire, not confirmed' : live ? 'does not fire' : 'not confirmed'}. Go to the rule.`}>{r.requirementId.replace(/^REQ-/, '')}</button>;
      })}
    </div>
  );
}
