// Small pieces shared by the map, the list, the suggestions and the alerts of Plan > Who waits on whom.
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { LinkEvidence, MapItem, MapLink, SlipKind } from '@shared/waitmap.ts';
import { Icon } from '../../../components/Icon.tsx';
import { Button } from '../../../components/primitives.tsx';
import { useTrace } from '../../../store/trace.ts';
import { alsoText, BASIS, basisWord, decidedText, evidenceParts, evidenceWhere, linkActions, plannedProblem, plural, SLIP, STATE_WORD, type MapIndex } from './waitmap-logic.ts';

/** What the screen can do, handed down so the map, the list and the suggestions act the same way. */
export interface Act {
  may: { decide: boolean; edit: boolean };
  busy: boolean;
  confirm(l: MapLink): void; dismiss(l: MapLink): void;
  /** `also` is the id of a second fact about the same pair (MapLink.also), when that is the one to change. */
  reopen(l: MapLink, also?: string): void; remove(l: MapLink, also?: string): void;
  changeDate(l: MapLink): void; addToBacklog(l: MapLink): void;
}

export function BasisMark({ l }: { l: Pick<MapLink, 'basis' | 'state'> }) {
  return <span className={`wm-mark basis-${l.basis}${l.state === 'suggested' ? ' dashed' : ''}`} title={BASIS[l.basis].meaning}><span aria-hidden="true">{BASIS[l.basis].shape}</span> {basisWord(l)}</span>;
}
export function StateMark({ state }: { state: MapLink['state'] }) {
  return <span className={`wm-state ${state}`}><span aria-hidden="true">{state === 'counted' ? '●' : state === 'suggested' ? '◌' : '×'}</span> {STATE_WORD[state]}</span>;
}
export function SlipMark({ kind }: { kind: SlipKind }) {
  return <span className="wm-mark slip" title={SLIP[kind]?.meaning}><span aria-hidden="true">{SLIP[kind]?.shape ?? '»'}</span> {SLIP[kind]?.word ?? kind}</span>;
}
/** How the sprint forecast orders the two ends, shown only when it puts them the wrong way round. */
export function PlannedMark({ l }: { l: MapLink }) {
  const word = plannedProblem(l);
  return word ? <span className="wm-mark slip"><span aria-hidden="true">!</span> {word}</span> : null;
}
export function Moved({ i }: { i?: MapItem }) {
  if (!i?.moved) return null;
  return <span className={`wm-moved${i.moved.later ? ' later' : ''}`}><span aria-hidden="true">{i.moved.later ? '»' : '«'}</span> {i.moved.later ? 'Moved later' : 'Moved'}: {i.moved.from} to {i.moved.to}</span>;
}

/** Opens the trace of a story or a question. Parties and deliveries are not items of the graph, so they have none. */
export function ItemName({ i, id, label }: { i?: MapItem; id: string; label?: string }) {
  if (!i) return <span><span className="id">{id}</span> <span className="muted">no longer in the project</span></span>;
  if (i.kind !== 'story' && i.kind !== 'question') return <span>{i.title}</span>;
  const kind = i.kind === 'story' ? 'backlog' as const : 'question' as const;
  return (
    <button type="button" className={`wm-link${label ? ' underline' : ''}`} title={`Show ${i.id} and what it touches`} onClick={() => void useTrace.getState().select(i.id, { kind, title: i.title }, { open: true })}>
      {label ?? <><span className="id">{i.id}</span> {i.title}</>}
    </button>
  );
}

/** The sentence or item behind a link, with the words the rule read in bold. The first one shows; the rest open. */
export function Evidence({ list, reason }: { list: LinkEvidence[]; reason?: string }) {
  const [all, setAll] = useState(false);
  if (!list.length) return <span className="small muted">{reason ? `Reason given: ${reason}` : 'Nothing recorded'}</span>;
  return (
    <div className="wm-evidence">
      {(all ? list : list.slice(0, 1)).map((e, i) => {
        const text = evidenceParts(e).map((p, j) => (p.strong ? <mark key={j}>{p.text}</mark> : <span key={j}>{p.text}</span>));
        const where = [e.ref, evidenceWhere(e)].filter(Boolean).join(' · ');
        return <p key={i} className="small">{e.kind === 'sentence' || e.kind === 'requirement' ? <q>{text}</q> : text}{where && <span className="xsmall muted"> {where}</span>}</p>;
      })}
      {list.length > 1 && <button type="button" className="wm-link xsmall underline" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : `Show ${plural(list.length - 1, 'more source')}`}</button>}
    </div>
  );
}

/** The buttons for one link. A viewer gets none; a link the plan already reads says where it is changed. */
export function LinkButtons({ l, ix, act }: { l: MapLink; ix: MapIndex; act: Act }) {
  const { key = '' } = useParams();
  const on = ix.item.get(l.on);
  const a = linkActions(l, on, act.may);
  const what = `${l.waiting} waiting on ${on && on.kind !== 'story' && on.kind !== 'question' ? on.title : l.on}`;
  const b = (label: string, run: (l: MapLink) => void, extra: { strong?: boolean; icon?: string } = {}): ReactNode => (
    <Button size="sm" variant={extra.strong ? 'default' : 'ghost'} icon={extra.icon} disabled={act.busy} aria-label={`${label}: ${what}`} onClick={() => run(l)}>{label}</Button>
  );
  return (
    <span className="wm-actions">
      {a.confirm && b('Confirm', act.confirm, { strong: true, icon: 'check' })}
      {a.dismiss && b('Dismiss', act.dismiss)}
      {a.reopen && b('Reopen', act.reopen)}
      {a.addToBacklog && b('Add to the backlog', act.addToBacklog, { strong: true, icon: 'plus' })}
      {a.changeDate && b('Change date', act.changeDate)}
      {a.remove && b('Remove', act.remove)}
      {a.elsewhere && act.may.decide && <Link className="xsmall" to={`/p/${key}/${a.elsewhere.to}`} aria-label={`${a.elsewhere.text}: ${what}`}>{a.elsewhere.text}</Link>}
    </span>
  );
}

/** What else says the same about this pair. The pair counts once; each of these can be taken back on its own. */
export function AlsoLines({ l, act }: { l: MapLink; act: Act }) {
  return (l.also ?? []).map((a) => {
    const person = a.rule === 'person';
    const label = person ? 'Remove' : 'Reopen';
    return (
      <span key={a.id} className="wm-also xsmall muted" data-also={a.id}>
        {alsoText(a)}
        {act.may.decide && <Button size="sm" variant="ghost" disabled={act.busy} aria-label={`${label} what ${person ? 'a person added' : 'was suggested'}: ${l.waiting} waiting on ${l.on}`} onClick={() => (person ? act.remove : act.reopen)(l, a.id)}>{label}</Button>}
      </span>
    );
  });
}

/** One link written out: who waits on what, where it comes from, and what a person can do about it. */
export function LinkLine({ l, ix, act }: { l: MapLink; ix: MapIndex; act: Act }) {
  const decided = decidedText(l);
  return (
    <li className={`wm-line ${l.state}`} data-link={l.id} tabIndex={-1}>
      <p className="small"><ItemName i={ix.item.get(l.waiting)} id={l.waiting} /> <b>waits on</b> <ItemName i={ix.item.get(l.on)} id={l.on} /></p>
      <p className="wm-line-marks"><BasisMark l={l} /><PlannedMark l={l} />{decided && <span className="xsmall muted">{decided}</span>}</p>
      <Evidence list={l.evidence} reason={l.reason} />
      {l.recheck && <p className="small wm-note"><Icon name="info" /> {l.recheck}</p>}
      <AlsoLines l={l} act={act} />
      <LinkButtons l={l} ix={ix} act={act} />
    </li>
  );
}

/** A section that opens and closes with Enter or Space. */
export function Fold({ title, count, children, testid }: { title: string; count?: number; children: ReactNode; testid?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="wm-fold" data-testid={testid}>
      <h3><button type="button" className="wm-fold-btn" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={open ? 'chevronDown' : 'chevronRight'} />{title}{count !== undefined && <span className="muted">({count})</span>}</button></h3>
      {open && <div className="wm-fold-body">{children}</div>}
    </section>
  );
}
