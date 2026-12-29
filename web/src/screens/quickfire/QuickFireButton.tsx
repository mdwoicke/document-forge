// The way into the deck from the Questions screen, with the number of cards that can be picked now. When the count cannot
// be read, the button is still a plain link.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon.tsx';
import { quickfireApi } from './quickfire-api.ts';

export function QuickFireButton({ projectKey, stamp }: { projectKey: string; /** read again when this changes */ stamp?: string }) {
  const [ready, setReady] = useState(0);
  useEffect(() => {
    let on = true;
    quickfireApi.count(projectKey).then((c) => { if (on) setReady(c.ready); }, () => { if (on) setReady(0); });
    return () => { on = false; };
  }, [projectKey, stamp]);
  return (
    <Link className="btn" to={`/p/${projectKey}/quickfire`} data-testid="qf-open" title="Settle questions by picking between two worked examples">
      <Icon name="sparkle" />Quick-fire{ready > 0 && <span className="tag">{ready} {ready === 1 ? 'card' : 'cards'} ready</span>}
    </Link>
  );
}
