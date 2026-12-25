// The gate banner of the register (design 4.2), on Register > Check and Register > Jira file. Red: blocked by errors.
// Amber: passes with warnings (with the Acknowledge button while they are not acknowledged). Green: passes. Each state
// also has its own words and icon, so colour is never the only signal.
import type { Gate } from '../../../../shared/reqregister.ts';
import { Button } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { bannerText, countWords } from './check-logic.ts';
import { registerHref } from './register-shell-logic.ts';
import '../../styles/register-check.css';

export interface GateBannerProps {
  gate: Gate;
  projectKey: string;
  /** Shown as "Acknowledge N warnings" while the gate needs acknowledging. Leave out to show no button. */
  onAcknowledge?: () => void;
  busy?: boolean;
  /** Adds a link to Register > Check (for the Jira file tab). */
  linkToCheck?: boolean;
  /** When set, the acknowledge button is disabled with this reason (roles that cannot acknowledge). */
  acknowledgeDisabledReason?: string;
}

export function GateBanner({ gate, projectKey, onAcknowledge, busy, linkToCheck, acknowledgeDisabledReason }: GateBannerProps) {
  const t = bannerText(gate);
  const icon = t.shape === 'blocked' ? 'lock' : t.shape === 'warning' ? 'alert' : 'check';
  return (
    <div className={`reg-gate ${t.tone}`} data-testid="register-gate" data-state={gate.state} role="status">
      <span className="reg-gate-icon" aria-hidden="true"><Icon name={icon} size={20} /></span>
      <div className="reg-gate-body">
        <p className="reg-gate-title"><strong>{t.title}</strong></p>
        <p className="reg-gate-detail">{t.detail}</p>
      </div>
      <div className="reg-gate-actions">
        {gate.state === 'needs-acknowledging' && onAcknowledge && (
          <Button variant="primary" onClick={onAcknowledge} disabled={busy} disabledReason={acknowledgeDisabledReason} data-testid="register-acknowledge">
            {busy ? 'Acknowledging...' : `Acknowledge ${countWords(gate.warnings, 'warning')}`}
          </Button>
        )}
        {linkToCheck && <a className="reg-gate-link" href={registerHref(projectKey, 'check')}>Open the check</a>}
      </div>
    </div>
  );
}

export default GateBanner;
