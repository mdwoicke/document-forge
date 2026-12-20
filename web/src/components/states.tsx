// The five screen states. Every screen uses these instead of ad-hoc spinners or blank areas.
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon, type IconName } from './Icon.tsx';
import { Button } from './primitives.tsx';
import { STAGES } from '../lib/stages.ts';
import type { StageId } from '@shared/types.ts';

/** Skeleton lines shaped like the content that is coming. Not a spinner. */
export function Loading({ lines = 6, label = 'Loading', variant = 'rows' }: { lines?: number; label?: string; variant?: 'rows' | 'page' | 'cards' }) {
  return (
    <div className="skeleton" role="status" aria-live="polite" aria-label={label}>
      <span className="sr-only">{label}</span>
      {variant === 'page' && <><div className="sk h" /><div className="sk" style={{ width: '62%' }} /><div style={{ height: 12 }} /></>}
      {variant === 'cards'
        ? Array.from({ length: lines }, (_, i) => <div key={i} className="sk block" />)
        : Array.from({ length: lines }, (_, i) => (
          <div key={i} className="sk-row"><div className="sk" /><div className="sk" style={{ width: `${88 - ((i * 17) % 40)}%` }} /><div className="sk" /><div className="sk" /></div>
        ))}
    </div>
  );
}

/** What this is, why it is empty, the one next action. */
export function Empty({ icon = 'file', title, why, action, secondary, center }: { icon?: IconName; title: string; why: ReactNode; action?: ReactNode; secondary?: ReactNode; center?: boolean }) {
  return (
    <div className={`state ${center ? 'center' : ''}`}>
      <span className="glyph"><Icon name={icon} /></span>
      <h2>{title}</h2>
      <p>{why}</p>
      {(action || secondary) && <div className="actions">{action}{secondary}</div>}
    </div>
  );
}

/** What failed, in plain words, and a retry. */
export function ErrorState({ title = 'This could not be loaded', message, detail, onRetry, compact }: { title?: string; message: string; detail?: string; onRetry?: () => void; compact?: boolean }) {
  return (
    <div className={`state error ${compact ? '' : ''}`} role="alert" style={compact ? { padding: 16 } : undefined}>
      <span className="glyph"><Icon name="alert" /></span>
      <h2>{title}</h2>
      <p>{message}</p>
      {detail && <div className="detail">{detail}</div>}
      {onRetry && <div className="actions"><Button icon="refresh" onClick={onRetry}>Try again</Button></div>}
    </div>
  );
}

/** A model provider could not be reached. Offers the three ways forward. */
export function ModelUnavailable({ provider, reason, onReplay, onRules, canAdmin }: { provider: string; reason: string; onReplay?: () => void; onRules?: () => void; canAdmin?: boolean }) {
  return (
    <div className="state model" role="alert">
      <span className="glyph"><Icon name="sparkOff" /></span>
      <h2>{provider} is not available right now</h2>
      <p>{reason} Nothing was changed. Choose how to continue:</p>
      <div className="options">
        {onReplay && (
          <button type="button" className="option" onClick={onReplay}>
            <Icon name="refresh" /><span className="grow"><b>Switch to replay</b><span>Use recorded outputs for this document. Items that were never recorded are drafted with built-in rules.</span></span><Icon name="chevronRight" />
          </button>
        )}
        {onRules && (
          <button type="button" className="option" onClick={onRules}>
            <Icon name="rules" /><span className="grow"><b>Draft with built-in rules</b><span>A rule-based first draft. Every item is labelled as a rule draft with low confidence, for a person to check.</span></span><Icon name="chevronRight" />
          </button>
        )}
        <Link className="option" to="/settings" style={{ color: 'inherit', textDecoration: 'none' }} aria-disabled={!canAdmin}>
          <Icon name="gear" /><span className="grow"><b>Open settings</b><span>{canAdmin ? 'Check the provider, its key and its model.' : 'An admin can check the provider, its key and its model.'}</span></span><Icon name="chevronRight" />
        </Link>
      </div>
    </div>
  );
}

/** A stage that cannot be used until an earlier gate is approved. */
export function Locked({ stage, blockedBy, projectKey }: { stage: StageId; blockedBy?: StageId; projectKey: string }) {
  const me = STAGES.find((s) => s.id === stage)!;
  const prev = STAGES.find((s) => s.id === blockedBy);
  return (
    <div className="state">
      <span className="glyph"><Icon name="lock" /></span>
      <h2>{me.label} is locked</h2>
      <p>
        {prev
          ? <>Stage {prev.n}, {prev.label}, must be approved first. Every stage waits for a person to approve the one before it, so nothing is generated from work nobody has checked.</>
          : <>An earlier stage must be approved first.</>}
      </p>
      {prev && <div className="actions"><Link className="btn primary" to={`/p/${projectKey}/${prev.id}`}>Go to {prev.n}. {prev.label}</Link></div>}
    </div>
  );
}
