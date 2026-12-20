// The small count beside Plan in the rail when something other work waits on has moved. It sits inside the item's
// right-hand mark group (.st), so it is plain text, not a control. Nothing shows at zero or before a baseline is saved.
import { useParams } from 'react-router-dom';
import { useOpenSlipCount } from './waitmap-api.ts';
import { badgeLabel } from './waitmap-logic.ts';
import '../../../styles/waitmap.css';

export function SlipBadge() {
  const { key = '' } = useParams();
  const n = useOpenSlipCount(key);
  if (!n) return null;
  return <span className="wm-badge" data-testid="slip-badge" role="img" aria-label={badgeLabel(n)} title={badgeLabel(n)}><span aria-hidden="true">» {n}</span></span>;
}
