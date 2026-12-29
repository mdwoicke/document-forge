// What Find trouble brought back, and the members kept so far. Both are lists of made-up members to drop into the form.
import { VERDICT_WORDS, memberWords, num, type Member, type PlayCase, type PlayField, type Playground, type Trouble as T } from '@shared/ruleplay.ts';
import { Icon } from '../../components/Icon.tsx';
import { Button, Callout, Tag, plural } from '../../components/primitives.tsx';
import { Empty } from '../../components/states.tsx';
import { OutcomeTag } from './Verdict.tsx';

export function Trouble({ found, old, fields, busy, onRun, onTry }: { found?: T; /** the rules moved since the search */ old: boolean; fields: PlayField[]; busy: boolean; onRun: () => void; onTry: (m: Member) => void }) {
  if (!found) return <Empty icon="target" title="Nothing searched yet" why="Find trouble tries made-up members at the boundary values of every confirmed rule. It looks for members that two requirements answer differently, and for members no rule decides." action={<Button variant="primary" icon="target" disabled={busy} onClick={onRun}>Find trouble</Button>} />;
  const none = !found.conflicts.length && !found.gaps.length;
  return (
    <div className="stack" data-testid="rp-trouble">
      <p className="small" data-testid="rp-tried">{found.message}</p>
      {old && <Callout tone="amber">The rules have changed since this search. <Button size="sm" onClick={onRun} disabled={busy}>Search again</Button></Callout>}
      {none && !!found.rules && <Callout tone="green">No two confirmed rules disagree at any value that was tried, and every member that was tried is decided by a rule.</Callout>}
      {!!found.conflicts.length && <h3>{plural(found.conflicts.length, 'contradiction')}</h3>}
      {found.conflicts.map((c) => <Found key={`${c.a}|${c.b}`} kind="clash" text={c.explanation} member={c.member} seen={c.seen} fields={fields} onTry={onTry} ids={c.requirements} />)}
      {!!found.gaps.length && <h3>{plural(found.gaps.length + found.moreGaps, 'kind')} of member no rule decides</h3>}
      {found.gaps.map((g, i) => <Found key={i} kind="gap" text={g.explanation} member={g.member} seen={g.seen} fields={fields} onTry={onTry} />)}
      {!!found.moreGaps && <p className="small muted">{num(found.moreGaps)} more are not shown. Confirm more rules, then search again.</p>}
    </div>
  );
}
function Found({ kind, text, member, seen, fields, onTry, ids }: { kind: 'clash' | 'gap'; text: string; member: Member; seen: number; fields: PlayField[]; onTry: (m: Member) => void; ids?: string[] }) {
  return (
    <button type="button" className={`rp-found ${kind}`} data-testid={`rp-found-${kind}`} onClick={() => onTry(member)}>
      <span className="rp-found-top"><Tag tone={kind === 'clash' ? 'red' : 'amber'}>{kind === 'clash' ? 'Contradiction' : 'No rule decides'}</Tag>{ids?.map((i) => <span key={i} className="id" data-trace-id={i}>{i}</span>)}<span className="grow" /><span className="go small">Put in the form <Icon name="arrowLeft" /></span></span>
      <span className="x">{text}</span>
      <span className="small muted">{memberWords(member, fields)}. {plural(seen, 'member')} like this {seen === 1 ? 'was' : 'were'} seen.</span>
    </button>
  );
}

const day = (s: string) => new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export function Saved({ play, canEdit, busy, onTry, onRemove, onAsk, onCopy }: { play: Playground; canEdit: boolean; busy: boolean; onTry: (m: Member) => void; onRemove: (c: PlayCase) => void; onAsk: (c: PlayCase) => void; onCopy: (c: PlayCase) => void }) {
  if (!play.cases.length) return <Empty icon="pin" title="No members saved yet" why="When you land on a member that two confirmed requirements answer differently, it is saved here by itself. You can also save any member by hand." />;
  return (
    <ul className="rp-cases" data-testid="rp-cases">
      {play.cases.map((c) => (
        <li key={c.id} className={`rp-case ${c.conflict ? 'clash' : ''} ${c.stillHolds ? '' : 'stale'}`} data-testid="rp-case">
          <div className="rp-found-top">{c.conflict ? <Tag tone="red">Conflict case</Tag> : <OutcomeTag outcome={c.outcome} />}{[...new Set(c.fired.map((f) => f.requirementId))].slice(0, 5).map((i) => <span key={i} className="id" data-trace-id={i}>{i}</span>)}<span className="grow" /><span className="xsmall muted">{c.auto ? 'Saved by itself' : `Saved by ${c.savedBy}`}, {day(c.savedAt)}</span></div>
          {c.explanation && <p>{c.explanation}</p>}
          <p className="small muted">{memberWords(c.member, play.fields)}. Outcome when saved: {VERDICT_WORDS[c.outcome]}.</p>
          {c.note && <p className="small">{c.note}</p>}
          {!c.stillHolds && <p className="small rp-old">The rules have changed since. {c.conflict ? 'They no longer disagree about this member.' : 'This member is decided differently now.'}</p>}
          <div className="rp-meta">
            <Button size="sm" icon="arrowLeft" onClick={() => onTry(c.member)}>Put in the form</Button>
            {c.conflict && <Button size="sm" variant="ghost" icon="copy" onClick={() => onCopy(c)}>Copy as a question</Button>}
            {c.questionId ? <span className="small">Raised as <span className="id" data-trace-id={c.questionId}>{c.questionId}</span></span> : c.conflict && c.stillHolds && canEdit && <Button size="sm" variant="ghost" icon="question" disabled={busy} onClick={() => onAsk(c)}>Raise at the quality gate</Button>}
            <span className="grow" />
            {canEdit && <Button size="sm" variant="ghost" iconOnly icon="trash" aria-label="Delete this saved member" disabled={busy} onClick={() => onRemove(c)} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
