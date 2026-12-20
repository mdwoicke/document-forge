// One line on Role home when something other work waits on has moved since the saved plan. Nothing shows at zero or
// before a baseline is saved.
import { Link, useParams } from 'react-router-dom';
import { Icon } from '../../../components/Icon.tsx';
import { useSlipSummary } from './waitmap-api.ts';
import { noticeText } from './waitmap-logic.ts';
import '../../../styles/waitmap.css';

export function SlipNotice() {
  const { key = '' } = useParams();
  const text = noticeText(useSlipSummary(key));
  if (!text) return null;
  return <p className="wm-notice small" data-testid="slip-notice"><Icon name="alert" /><span>{text} <Link to={`/p/${key}/plan?tab=waits`}>See who waits</Link></span></p>;
}
