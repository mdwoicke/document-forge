// <RunStage>: the Run / Re-run control for a model stage, with live progress from the SSE endpoint and
// the <ModelUnavailable> state when the provider cannot be reached. Reusable by every model stage.
//   <RunStage stage="understand" noun="requirements" onDone={reload} />
//   <RunStage stage="backlog" noun="stories" onlyStale />   regenerates only the items a change marked stale
import { useEffect, useRef, useState } from 'react';
import type { Run, StageId } from '@shared/types.ts';
import { api, ApiError, messageOf, subscribeRun } from '../api/client.ts';
import { useProject, useStage } from '../store/project.ts';
import { can, useRole, whyNot } from '../store/session.ts';
import { toast, useUi } from '../store/ui.ts';
import { useTrace } from '../store/trace.ts';
import { Button, Meter } from './primitives.tsx';
import { ModelUnavailable } from './states.tsx';
import { RunDrafts } from '../runwatch/RunDrafts.tsx';
import { lostLine } from '../runwatch/logic.ts';
import { useRunWatch } from '../runwatch/store.ts';

export function RunStage({ stage, noun, onDone, onlyStale, children }: { stage: StageId; noun: string; onDone?: (run: Run) => void; onlyStale?: boolean; children?: React.ReactNode }) {
  const key = useProject((s) => s.key)!;
  const st = useStage(stage);
  const role = useRole();
  const [run, setRun] = useState<Run>();
  const [down, setDown] = useState<{ provider: string; reason: string }>();
  const stop = useRef<() => void>(() => {});
  /** The run this control follows, or the last one it followed or asked about. */
  const known = useRef<string>(undefined);
  const watching = useRunWatch((s) => s.live && s.runId === run?.id && !!s.parts?.length);
  /** The run card says what the part that is out reads, so the engine's own line would say it twice. */
  const reading = useRunWatch((s) => s.live && s.runId === run?.id && !!s.parts?.length && !!s.readingLabel);
  const open = useRef(false);
  useEffect(() => { open.current = true; return () => { open.current = false; stop.current(); if (known.current) useRunWatch.getState().leave(known.current); known.current = undefined; }; }, []);

  const follow = (r: Run) => {
    stop.current();
    known.current = r.id;
    setRun(r);
    useProject.getState().setStageState(stage, { state: 'running', lastRunId: r.id });
    const watch = useRunWatch.getState();
    if (open.current) watch.begin(key, r); // the screen may have closed while the run was being started
    stop.current = subscribeRun(key, r.id, (ev) => {
      setRun(ev.run);
      if (ev.type === 'done') {
        watch.land(r.id);
        toast(`The ${noun} were drafted again. Human-edited items were kept; any new proposal for them is shown beside them.`, 'green');
        void useProject.getState().refreshStages(); useTrace.getState().invalidate(); onDone?.(ev.run); setRun(undefined);
      } else if (ev.type === 'error') {
        const lost = lostLine(watch.fail(r.id));
        toast(`The run stopped. ${ev.message ?? ev.run.error ?? ''}${lost}`, 'red'); void useProject.getState().refreshStages(); setRun(undefined);
      }
    }, { onPreview: watch.preview, onLink: watch.link });
  };
  // Opened while the stage is running (another person started it, or this one came back): follow that run too.
  const lastRunId = st?.lastRunId, running = st?.state === 'running';
  useEffect(() => {
    if (!running || !lastRunId || known.current === lastRunId) return;
    let live = true;
    api.pipeline.getRun(key, lastRunId).then((r) => {
      if (!live || known.current === lastRunId) return;
      if (r.status === 'running') { follow(r); return; }
      known.current = lastRunId; // it is over: show the stage as it is now, with its Run button
      void useProject.getState().refreshStages();
    }).catch(() => undefined);
    return () => { live = false; };
  }, [key, running, lastRunId]);
  const start = async (allowHeuristic?: boolean) => {
    setDown(undefined);
    try { follow(await api.pipeline.run(key, stage, { ...(allowHeuristic ? { allowHeuristic } : {}), ...(onlyStale ? { onlyStale } : {}) })); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'provider-unavailable') {
        const active = useUi.getState().system?.providers.find((p) => p.active);
        setDown({ provider: (e.detail as { provider?: string })?.provider === 'claude' ? 'Claude' : active?.label ?? 'The model', reason: e.message });
      } else toast(messageOf(e), 'red');
    }
  };
  const switchToReplay = async () => {
    try {
      await api.system.saveProviderSettings({ active: 'mock' });
      localStorage.removeItem('forge.mock.down');
      useUi.getState().set({ system: await api.system.get() });
      toast('Switched to replay. Running the stage again.', 'neutral');
      await start();
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const draftWithRules = () => { toast('Drafting with built-in rules. Every item is labelled as a rule draft with low confidence.', 'neutral'); void start(true); };

  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const has = st && st.state !== 'ready' && st.state !== 'locked';
  if (down) return <ModelUnavailable provider={down.provider} reason={down.reason} onReplay={can.admin(role) ? switchToReplay : undefined} onRules={can.edit(role) ? draftWithRules : undefined} canAdmin={can.admin(role)} />;
  if (run) {
    const pct = run.progress.total ? (run.progress.done / run.progress.total) * 100 : 5;
    return (
      <div className="run-card card" role="status" aria-live="polite" aria-atomic={watching ? false : undefined}>
        <div className="row"><span className="smark running" aria-hidden="true" /><b>Drafting {noun}</b><span className="spacer" /><span className="muted small num">{run.provider} · {run.mode} · {run.promptVersion}</span></div>
        <Meter value={pct} label={`Progress: ${run.progress.done} of ${run.progress.total} steps`} tone="teal" showValue={false} />
        <div className="row small"><span>{reading ? null : run.progress.note}</span><span className="spacer" /><span className="muted num">{run.progress.done}/{run.progress.total} · {run.calls} calls · {(((run.inputTokens ?? 0) + (run.outputTokens ?? 0)) / 1000).toFixed(1)}k tokens</span></div>
        <RunDrafts />
      </div>
    );
  }
  return (
    <div className="row">
      {children}
      <Button icon={has ? 'refresh' : 'play'} variant={has ? 'default' : 'primary'} onClick={() => start()} disabledReason={editReason ?? (st?.state === 'locked' ? 'An earlier stage must be approved first.' : undefined)}>
        {onlyStale ? `Regenerate stale ${noun}` : has ? `Re-run` : `Draft ${noun}`}
      </Button>
    </div>
  );
}
