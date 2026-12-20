// "What the requirements say now" for a question: the requirements the question is about, each with a button that
// puts it in the answer box as editable text. Nothing is saved until the person saves the box.
import { useEffect, useState } from 'react';
import type { RequirementData } from '@shared/types.ts';
import { api } from '../api/client.ts';
import { Button } from './primitives.tsx';
import { requirementIdsFor, type Choice } from '../lib/assumption.ts';

export function AssumptionChoices({ projectKey, id, question, nothingStated, disabledReason, onUse }: { projectKey: string; id: string; question: string; nothingStated?: boolean; disabledReason?: string; onUse: (c: Choice) => void }) {
  const [choices, setChoices] = useState<Choice[] | 'error'>();
  useEffect(() => {
    let live = true;
    setChoices(undefined);
    (async () => {
      const trace = await api.graph.trace(projectKey, id);
      const ids = requirementIdsFor(question, [...trace.upstream, ...trace.downstream]);
      const nodes = await Promise.all(ids.map((r) => api.graph.node<RequirementData>(projectKey, r).catch(() => undefined)));
      return nodes.filter((n): n is NonNullable<typeof n> => !!n && n.kind === 'requirement' && n.status !== 'retired' && !!n.data?.statement).map((n) => ({ id: n.id, statement: n.data.statement }));
    })().then((c) => { if (live) setChoices(c); }, () => { if (live) setChoices('error'); });
    return () => { live = false; };
  }, [projectKey, id, question]);

  if (!choices) return <p className="small muted" style={{ margin: 0 }} aria-busy="true">Loading what the requirements say…</p>;
  if (choices === 'error') return <p className="small muted" style={{ margin: 0 }}>The requirements behind this question could not be loaded. Type what the team assumes above.</p>;
  if (!choices.length) return nothingStated ? <p className="small amber-text" style={{ margin: 0 }}>Nothing was stated when this was accepted, and no requirement is linked to it. Type what the team assumes above.</p> : null;
  return (
    <div className="assume" role="group" aria-label={`What the requirements say now for ${id}`} data-no-trace>
      <p className="small" style={{ margin: 0 }}>
        <b>What the requirements say now.</b>{' '}
        {nothingStated
          ? <span className="amber-text">Nothing was stated when this was accepted, so these stand as written{choices.length > 1 ? ', even where they disagree' : ''}. Choose what the team assumes, edit it, then record it.</span>
          : <span className="muted">Choose one to start from, edit it, then save.</span>}
      </p>
      <ul className="list-plain assume-list">
        {choices.map((c) => (
          <li key={c.id}>
            <span className="id">{c.id}</span>
            <span className="assume-text">{c.statement}</span>
            <Button size="sm" onClick={() => onUse(c)} disabledReason={disabledReason} aria-label={`Use ${c.id} as the assumption`} title="Puts this in the box above so you can edit it. Nothing is saved yet.">Use this</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
