// The ready-made questions: the starters on an empty chat, and every question by topic with a filter.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AskProject, AskAbout, AskSuggestion, AskSuggestions } from '@shared/ask.ts';
import { Icon } from '../components/Icon.tsx';
import { Button } from '../components/primitives.tsx';

export type AskFn = (question: string, suggestionId?: string, about?: AskAbout) => void;

export function Welcome({ project, suggest, error, off, onAsk, onAll, onRetry, onIntake }: {
  project?: AskProject; suggest?: AskSuggestions; error?: string; off: boolean; onAsk: AskFn; onAll: () => void; onRetry: () => void; onIntake: () => void;
}) {
  const total = suggest?.groups.reduce((n, g) => n + g.items.length, 0) ?? 0;
  const bare = project?.docs === 0;
  return (
    <div className="ask-welcome">
      <h3>{project ? `Ask anything about ${project.name}.` : 'Choose a project to ask about.'}</h3>
      {bare ? (
        <>
          <p className="muted">It has no source documents yet, so there is little to answer from. Add them at Intake and the questions will appear here.</p>
          <Button size="sm" icon="upload" onClick={onIntake}>Open Intake</Button>
        </>
      ) : project && <p className="muted">Type a question in your own words, or start with one of these.</p>}
      {project && !suggest && !error && <div className="ask-chips" role="status" aria-label="Loading the ready-made questions">{[150, 190, 130, 210, 160].map((w) => <i key={w} className="sk ask-sk-chip" style={{ width: w }} />)}</div>}
      {error && !suggest && <div className="ask-strip-note red"><span>The ready-made questions could not be loaded. {error}</span><Button size="sm" onClick={onRetry}>Try again</Button></div>}
      {!!suggest?.starters.length && (
        <ul className="ask-chips" aria-label="Questions to start with">
          {suggest.starters.map((s) => <li key={s.id}><button type="button" className="ask-chip" disabled={off} title={s.question} onClick={() => onAsk(s.question, s.id)}>{s.label}</button></li>)}
        </ul>
      )}
      {total > 0 && <button type="button" className="ask-link all" onClick={onAll}>All questions ({total})<Icon name="arrowRight" size={13} /></button>}
    </div>
  );
}

const hit = (s: AskSuggestion, q: string) => q.split(/\s+/).every((w) => `${s.label} ${s.question}`.toLowerCase().includes(w));

export function AllQuestions({ suggest, off, onAsk, onBack }: { suggest: AskSuggestions; off: boolean; onAsk: AskFn; onBack: () => void }) {
  const [q, setQ] = useState('');
  const [shut, setShut] = useState<Record<string, boolean>>(() => Object.fromEntries(suggest.groups.slice(2).map((g) => [g.category, true])));
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  const words = q.trim().toLowerCase();
  const groups = useMemo(() => suggest.groups.map((g) => ({ ...g, items: words ? g.items.filter((s) => hit(s, words) || g.title.toLowerCase().includes(words)) : g.items })).filter((g) => g.items.length), [suggest, words]);
  const found = groups.reduce((n, g) => n + g.items.length, 0);
  return (
    <div className="ask-all" data-testid="ask-all">
      <div className="ask-all-head">
        <Button size="sm" variant="ghost" icon="arrowLeft" onClick={onBack}>Back</Button>
        <h3>All questions</h3>
        <label className="ask-filter"><Icon name="search" size={14} /><span className="sr-only">Filter the questions</span>
          <input ref={box} type="search" value={q} placeholder="Filter, for example risks" onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      <p className="sr-only" role="status">{words ? `${found} question${found === 1 ? '' : 's'} match` : ''}</p>
      {!groups.length && <p className="ask-none">No ready-made question matches “{q.trim()}”. You can still type it as your own question below.</p>}
      {groups.map((g) => {
        const open = !!words || !shut[g.category];
        return (
          <section key={g.category} className="ask-group">
            <h4><button type="button" aria-expanded={open} onClick={() => setShut({ ...shut, [g.category]: open })} disabled={!!words}><Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} /><span>{g.title}</span><span className="num muted">{g.items.length}</span></button></h4>
            {open && <ul>{g.items.map((s) => <li key={s.id}><button type="button" disabled={off} onClick={() => onAsk(s.question, s.id)}>{s.question}</button></li>)}</ul>}
          </section>
        );
      })}
    </div>
  );
}
