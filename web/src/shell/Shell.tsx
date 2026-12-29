// The app frame. ProjectShell: top bar, rail, work area (scrolling content, lineage strip, gate) and
// the source panel. PlainShell: top bar and work area only (projects list, settings).
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams, useLocation } from 'react-router-dom';
import type { StageId } from '@shared/types.ts';
import { TopBar } from './TopBar.tsx';
import { Rail } from './Rail.tsx';
import { SourcePanel } from './SourcePanel.tsx';
import { LineageStrip } from './LineageStrip.tsx';
import { Palette } from './Palette.tsx';
import { AskForge } from '../ask/AskForge.tsx';
import { Presenter, PresentPill } from '../present/Presenter.tsx';
import { setShownScreen, useRailFolded, useSourceFolded } from '../present/store.ts';
import { Spotlight } from '../showme/Spotlight.tsx';
import { RunWatch } from '../runwatch/RunWatch.tsx';
import { Moves } from '../moves/Moves.tsx';
import { Lasso } from '../lasso/Lasso.tsx';
import { KeyHelp } from './KeyHelp.tsx';
import { GateSlot, NextStageBar } from './Gate.tsx';
import { FirstRunBanner } from './FirstRunBanner.tsx';
import { useGlobalKeys } from './keyboard.ts';
import { useUi } from '../store/ui.ts';
import { useProject } from '../store/project.ts';
import { useTrace } from '../store/trace.ts';
import { blockingStage } from '../store/stages.ts';
import { projectScreens, lazyScreen, OTHER_SCREENS, OTHER_SCREEN_TITLE, type ProjectScreenId } from '../screens/registry.ts';
import { Empty, ErrorState, Loading, Locked } from '../components/states.tsx';
import { Toasts } from '../components/Toasts.tsx';
import { RemoveDialogHost } from '../components/RemoveDialog.tsx';
import { STAGES, stageMeta } from '../lib/stages.ts';
import { api } from '../api/client.ts';
import { Callout } from '../components/primitives.tsx';
import { MODEL_BLOCK_MESSAGE, REGISTER_JIRA_NOTE, useRegisterMode } from '../screens/register/register-mode.ts';
import { isModelStage } from '../screens/register/register-shell-logic.ts';

function useSystem() {
  // /system leaves out provider status for a signed-out caller, so fetch again once signed in.
  useEffect(() => { const s = useUi.getState().system; if (!s || s.signedIn === false || !s.providers.length) api.system.get().then((system) => useUi.getState().set({ system })).catch(() => {}); }, []);
}

function Overlays() {
  return <><Palette /><KeyHelp /><RemoveDialogHost /><Spotlight /><RunWatch /><Moves /><Lasso /><AskForge /><Presenter /><Toasts /></>;
}

export function PlainShell({ section, children }: { section?: string; children: ReactNode }) {
  useGlobalKeys(); useSystem();
  const railCollapsed = useRailFolded();
  useEffect(() => setShownScreen(undefined), []);
  return (
    <div className={`app no-source plain ${railCollapsed ? 'rail-collapsed' : ''}`} style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
      <TopBar section={section} />
      <main className="work" id="main" style={{ gridColumn: '1 / -1' }}>
        <FirstRunBanner />
        <div className="work-scroll"><div className="work-inner" style={{ margin: '0 auto' }}>{children}</div></div>
        <PresentPill />
      </main>
      <Overlays />
    </div>
  );
}

export function ProjectShell() {
  const { key = '', screen = 'intake' } = useParams();
  const loc = useLocation();
  useGlobalKeys(); useSystem();
  const sourceWidth = useUi((s) => s.sourceWidth);
  const railCollapsed = useRailFolded(), sourceFolded = useSourceFolded();
  const { project, error, stages } = useProject();
  const tracing = useTrace((s) => !!s.focusId);
  const [gateEl, setGateEl] = useState<HTMLDivElement | null>(null);
  // a register project has no model step: say so on the model stages before anyone presses Run (the server refuses too)
  const isRegister = useRegisterMode(key).mode.register;
  const modelOff = isRegister && isModelStage(screen);

  useEffect(() => { void useProject.getState().open(key); }, [key]);
  // told after the last screen has closed, so what it puts back on closing is known for that (present/store.ts)
  useEffect(() => setShownScreen(screen), [screen]);
  // a new screen starts without a trace or a picked sentence
  useEffect(() => { useTrace.getState().clear(); useUi.getState().set({ pickedSentence: undefined }); }, [key, screen]);
  useEffect(() => { const m = stageMeta(screen); document.title = `${m ? `${m.n}. ${m.label}` : OTHER_SCREEN_TITLE[screen as keyof typeof OTHER_SCREEN_TITLE] ?? screen} · ${project?.name ?? key} · Document Forge`; }, [screen, project, key]);

  const def = projectScreens[screen as ProjectScreenId];
  const meta = stageMeta(screen);
  const st = stages.find((s) => s.stage === screen);
  // its Jira stage stays locked (no stage is approved), so the way to its Jira file is said here
  const jiraFromRegister = isRegister && screen === 'jira' && st?.state === 'locked';
  let content: ReactNode;
  if (error) content = <ErrorState title="This project could not be opened" message={error} onRetry={() => { useProject.getState().close(); void useProject.getState().open(key); }} />;
  else if (!project || !stages.length) content = <Loading variant="page" label="Opening the project" />;
  else if (!meta && !(OTHER_SCREENS as readonly string[]).includes(screen)) content = <Empty icon="info" title="There is no such screen" why={`The address ends in “${screen}”, which is not a stage or screen of Document Forge.`} />;
  else if (meta && st?.state === 'locked' && !def?.allowWhenLocked) content = <Locked stage={screen as StageId} blockedBy={blockingStage(stages, screen as StageId)?.stage} projectKey={key} />;
  else if (!def) content = <Placeholder screen={screen} />;
  else { const C = lazyScreen(def.load); content = <C key={`${key}-${screen}`} />; }

  const style = { ['--source-w' as string]: `${sourceWidth}px` };
  return (
    <div className={`app ${railCollapsed ? 'rail-collapsed' : ''} ${sourceFolded ? 'source-folded' : ''}`} style={style}>
      <a href="#main" className="sr-only" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to the work area</a>
      <TopBar />
      <Rail />
      <main className="work" id="main" tabIndex={-1} aria-label={meta ? `${meta.n}. ${meta.label}` : screen}>
        <FirstRunBanner />
        <GateSlot.Provider value={gateEl}>
          <div className="work-scroll" data-tracing={tracing ? '1' : '0'} key={loc.pathname}>
            <div className="work-inner">
              {modelOff && <div data-testid="register-model-off" style={{ marginBottom: 'var(--s4)' }}><Callout tone="amber" icon="lock">{MODEL_BLOCK_MESSAGE}</Callout></div>}
              {jiraFromRegister && <div data-testid="jira-register-notice" style={{ marginBottom: 'var(--s4)' }}><Callout icon="info">{REGISTER_JIRA_NOTE} <Link to={`/p/${encodeURIComponent(key)}/register/jira`}>Open Register, Jira file</Link></Callout></div>}
              <Suspense fallback={<Loading variant="page" label="Loading the screen" />}>{content}</Suspense>
            </div>
          </div>
          <PresentPill />
          <LineageStrip />
          <div ref={setGateEl} className="gate-slot" />
          {project && stages.length > 0 && !error && <NextStageBar stage={screen} />}
        </GateSlot.Provider>
      </main>
      <SourcePanel />
      <Overlays />
    </div>
  );
}

function Placeholder({ screen }: { screen: string }) {
  const m = STAGES.find((s) => s.id === screen);
  const title = m ? `${m.n}. ${m.label}` : screen === 'change' ? 'Change' : 'Governance';
  const what = m ? m.purpose : screen === 'change' ? 'New versions of the source document, the sentences that changed, and every item they affect.' : 'The audit log, the agent cards behind each stage, and evaluation scores.';
  return <Empty icon="info" title={`${title} is being built`} why={`${what} This screen is being built and will appear here; the rest of the app works without it.`} />;
}
