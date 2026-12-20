// <GateFooter>: the approval gate for a stage. A screen renders it anywhere in its tree; it portals into
// the gate strip at the bottom of the work area. It knows who may approve (SPEC section 4), disables
// the buttons with a plain reason for anyone else, registers the `a` shortcut and the palette's
// "Approve this stage" action, and handles Send back (reopen) after a confirmation.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { StageId } from '@shared/types.ts';
import { Button } from '../components/primitives.tsx';
import { Icon } from '../components/Icon.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { useNavigate, useParams } from 'react-router-dom';
import { useProject, useStage } from '../store/project.ts';
import { can, useRole, whyNot } from '../store/session.ts';
import { toast, useUi } from '../store/ui.ts';
import { nextStage, stageMeta, UNGATED_STAGES } from '../lib/stages.ts';
import type { ApproveBody } from '../api/contract.ts';

export const GateSlot = createContext<HTMLElement | null>(null);

const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

export interface GateFooterProps {
  stage: StageId;
  /** one line: what approving this stage approves */
  what: ReactNode;
  /** short facts under it, e.g. "26 requirements · 2 assumptions · 4 low confidence" */
  summary?: ReactNode;
  approveLabel?: string;
  /** when set, Approve is disabled and this explains why (e.g. blocking questions open) */
  blockedReason?: string;
  /** extra controls before the buttons (e.g. "accept open questions as assumptions") */
  extra?: ReactNode;
  body?: ApproveBody;
  /** runs before the approval; returning false stops it (e.g. recording what each accepted question assumes) */
  beforeApprove?: () => Promise<boolean>;
  onApproved?: () => void;
  /** amber line shown before and after approval, e.g. "16 blocking questions accepted without a stated assumption"; never a clean tick */
  warning?: string;
}

export function GateFooter({ stage, what, summary, approveLabel = 'Approve', blockedReason, extra, body, beforeApprove, onApproved, warning }: GateFooterProps) {
  const slot = useContext(GateSlot);
  const st = useStage(stage);
  const role = useRole();
  const [busy, setBusy] = useState(false);
  const [sendBack, setSendBack] = useState(false);
  const [reason, setReason] = useState('');
  const meta = stageMeta(stage)!;
  const state = st?.state ?? 'locked';
  const awaiting = state === 'awaiting-approval';
  const approved = state === 'approved';
  const roleReason = can.decide(role) ? undefined : whyNot.decide(role);
  const stateReason = state === 'running' ? 'The stage is still running.' : state === 'locked' ? 'An earlier stage must be approved first.' : state === 'ready' ? 'Nothing has been produced for this stage yet.' : undefined;
  const disabledReason = roleReason ?? stateReason ?? blockedReason;

  // the Approve button disappears on approval; if it had focus, focus moves to the Next button that replaces it
  const focusNext = useRef(false);
  useEffect(() => {
    if (!approved || !focusNext.current) return;
    focusNext.current = false;
    slot?.querySelector<HTMLButtonElement>('.gate .next-step')?.focus();
  }, [approved, slot]);

  const approve = async () => {
    if (disabledReason || busy) return;
    focusNext.current = !!slot?.contains(document.activeElement) || document.activeElement === document.body;
    setBusy(true);
    if (beforeApprove && !(await beforeApprove())) { setBusy(false); return; }
    const ok = await useProject.getState().approve(stage, body);
    setBusy(false);
    if (ok) { toast(`Stage ${meta.n}, ${meta.label}, is approved. The next stage is unlocked.`, 'green'); onApproved?.(); }
  };
  const doSendBack = async () => {
    setBusy(true);
    const ok = await useProject.getState().sendBack(stage, reason.trim() || undefined);
    setBusy(false);
    if (ok) { setSendBack(false); setReason(''); toast(`Stage ${meta.n} was sent back. Later stages are locked again until it is approved.`, 'neutral'); }
  };

  const approveRef = useRef(approve);
  approveRef.current = approve;
  useEffect(() => {
    if (approved) return;
    return useUi.getState().registerAction({ id: 'approve', label: `Approve stage ${meta.n}, ${meta.label}`, hint: 'A', run: () => void approveRef.current(), disabledReason });
  }, [approved, disabledReason, meta.n, meta.label]);

  if (!slot) return null;
  return createPortal(
    <div className={`gate ${awaiting ? 'awaiting' : approved ? 'approved' : ''}`} role="region" aria-label={`Approval gate for ${meta.label}`}>
      <div className="what">
        <b>{approved ? `Approved${st?.approvedBy ? ` by ${st.approvedBy}` : ''}${st?.approvedAt ? `, ${fmt(st.approvedAt)}` : ''}` : what}</b>
        <span>{approved ? (summary ? <>Approved: {summary}</> : 'Later stages build on this approved version.') : summary}</span>
        {warning && <span className="why amber-text"><Icon name="alert" />{warning}</span>}
        {!approved && disabledReason && <span className="why" id={`gate-reason-${stage}`}><Icon name="lock" />{disabledReason}</span>}
      </div>
      {!approved && extra}
      <div className="acts">
        {(awaiting || approved) && (
          <Button onClick={() => setSendBack(true)} disabledReason={roleReason}>{approved ? 'Reopen' : 'Send back'}</Button>
        )}
        {approved && <NextStepButton stage={stage} primary />}
        {!approved && (
          <Button variant="approve" icon="check" kbd="A" onClick={approve} disabled={busy || !!disabledReason} aria-describedby={disabledReason ? `gate-reason-${stage}` : undefined}>
            {busy ? 'Approving…' : approveLabel}
          </Button>
        )}
      </div>
      <Dialog open={sendBack} onClose={() => setSendBack(false)} title={approved ? `Reopen ${meta.label}` : `Send ${meta.label} back`}
        description="The stage goes back to draft so it can be changed and approved again. The audit log records who reopened it."
        footer={<><Button onClick={() => setSendBack(false)}>Cancel</Button><Button variant="danger" onClick={doSendBack} disabled={busy}>{approved ? 'Reopen stage' : 'Send back'}</Button></>}>
        <p className="small">Every later stage that builds on it is locked again until it is approved. Tell the author what needs to change before they edit it.</p>
        <label className="field" htmlFor={`sendback-${stage}`}>
          <span className="label">What needs to change</span>
          <textarea id={`sendback-${stage}`} className="textarea" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000}
            placeholder="For example: REQ-014 and REQ-015 contradict each other; resolve with Enrollment Operations first." />
          <span className="hint">Optional. Saved with the audit entry for this change.</span>
        </label>
      </Dialog>
    </div>,
    slot,
  );
}

/**
 * "Next: 4. Design": walks to the next stage in the rail order. Teal (primary) right after an approval,
 * which is the active moment; a plain button on stages without a gate. Registers the palette action and
 * the Alt+N shortcut while it is shown.
 */
export function NextStepButton({ stage, primary }: { stage: StageId; primary?: boolean }) {
  const nav = useNavigate();
  const { key } = useParams();
  const next = nextStage(stage);
  const go = useRef(() => {});
  go.current = () => { if (next && key) nav(`/p/${key}/${next.id}`); };
  useEffect(() => {
    if (!next || !key) return;
    return useUi.getState().registerAction({ id: 'next-stage', label: `Go to the next stage: ${next.n}. ${next.label}`, hint: 'Alt N', run: () => go.current() });
  }, [next, key]);
  if (!next || !key) return null;
  return (
    <Button variant={primary ? 'primary' : 'default'} className="next-step" icon="arrowRight" kbd="Alt N" onClick={() => go.current()}>
      Next: {next.n}. {next.label}
    </Button>
  );
}

/** The bottom bar on a stage without an approval gate, so a person can always walk forward. Not on the last stage. */
export function NextStageBar({ stage }: { stage: string }) {
  const meta = stageMeta(stage);
  const next = nextStage(stage);
  const nextState = useStage((next?.id ?? 'intake') as StageId)?.state;
  if (!meta || !next || !UNGATED_STAGES.includes(meta.id)) return null;
  return (
    <div className="gate next-only" role="region" aria-label={`Next step after ${meta.label}`}>
      <div className="what">
        <b>{meta.label} has no approval step.</b>
        <span>{nextState === 'locked' ? `Stage ${next.n}, ${next.label}, opens once the stages before it are approved.` : `Carry on to ${next.label}: ${next.purpose.charAt(0).toLowerCase()}${next.purpose.slice(1)}`}</span>
      </div>
      <div className="acts"><NextStepButton stage={meta.id} /></div>
    </div>
  );
}
