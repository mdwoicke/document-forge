// The "Show me" button under an Ask Forge answer (ask/Thread.tsx): only when the answer points at items of the project.
import { useMemo } from 'react';
import type { AskAnswer } from '@shared/ask.ts';
import { Button } from '../components/primitives.tsx';
import { useShowMe } from './go.ts';
import { itemsOf } from './logic.ts';
import { useSpotlight } from './store.ts';

export function ShowMeButton({ answer, projectKey }: { answer: AskAnswer; projectKey: string }) {
  const n = useMemo(() => itemsOf(answer).length, [answer]);
  const on = useSpotlight((s) => s.active && s.answerId === answer.id);
  const show = useShowMe(projectKey);
  if (!n) return null;
  return (
    <Button size="sm" variant="ghost" icon="target" className={`spot-btn ${on ? 'on' : ''}`} data-testid="show-me" onClick={() => show(answer)}
      aria-label={`Show me ${n === 1 ? 'the item' : `the ${n} items`} on the page`} title="Go to the screen that holds these items and light them up">Show me <span className="num">{n}</span></Button>
  );
}
