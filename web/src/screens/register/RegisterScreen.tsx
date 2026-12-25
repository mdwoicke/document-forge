// Register (#/p/KEY/register/<tab>): the requirements register lane, from the register sheet to the Jira file and the
// feature forms. Nine tabs in the order of the work; each tab lives in its own file and loads on its own, so one tab
// that fails does not take the others with it. Rows are kept word for word and no model is used here.
import { Component, lazy, Suspense, useEffect, useRef, type ComponentType, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { PageHead } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { tabIntro } from '../../lib/pageGuide.ts';
import { useRegisterMode } from './register-mode.ts';
import {
  REGISTER_LEDE, REGISTER_TABS, emptyRegisterState, registerPath, tabAfterKey, tabCount, tabFromRoute, type RegisterTabId,
} from './register-shell-logic.ts';
import '../../styles/register.css';
import '../../styles/register-tabs.css';

type TabProps = { projectKey: string };
const TAB_COMPONENTS: Record<RegisterTabId, ComponentType<TabProps>> = {
  setup: lazy(() => import('./SetupTab.tsx')),
  rows: lazy(() => import('./RowsTab.tsx')),
  check: lazy(() => import('./CheckTab.tsx')),
  features: lazy(() => import('./FeaturesTab.tsx')),
  flows: lazy(() => import('./FlowsTab.tsx')),
  plan: lazy(() => import('./PlanTab.tsx')),
  jira: lazy(() => import('./JiraFileTab.tsx')),
  forms: lazy(() => import('./FormsTab.tsx')),
  baseline: lazy(() => import('./BaselineTab.tsx')),
};

// The screen is mounted again on every change of address, so a tab chosen by keyboard is focused on the next mount.
let focusOnMount: RegisterTabId | undefined;

class TabBoundary extends Component<{ label: string; children: ReactNode }, { error?: string }> {
  state: { error?: string } = {};
  static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e.message : String(e) }; }
  render() {
    if (this.state.error) {
      return <ErrorState title={`The ${this.props.label} tab could not be shown`} message="Something went wrong in this tab. The other tabs still work. Reload the page to try again." detail={this.state.error} compact />;
    }
    return this.props.children;
  }
}

export default function RegisterScreen() {
  const { key = '', sub } = useParams();
  const nav = useNavigate();
  const { summary, loading, error, refresh } = useRegisterMode(key);
  const tabsRef = useRef<HTMLDivElement>(null);
  const has = summary.exists || summary.pendingImport;
  const tab = tabFromRoute(sub, summary);
  const def = REGISTER_TABS.find((t) => t.id === tab)!;

  useEffect(() => { document.title = `Register · ${def.label} · ${key} · Document Forge`; }, [def.label, key]);
  useEffect(() => {
    if (!focusOnMount) return;
    const id = focusOnMount; focusOnMount = undefined;
    tabsRef.current?.querySelector<HTMLElement>(`#register-tab-${id}`)?.focus();
  });

  const onKey = (e: KeyboardEvent<HTMLAnchorElement>) => {
    const next = tabAfterKey(tab, e.key);
    if (!next) return;
    e.preventDefault();
    if (next === tab) return;
    focusOnMount = next;
    nav(registerPath(key, next));
  };

  if (loading) {
    return <div className="register-screen"><PageHead title="Register" lede={REGISTER_LEDE} /><Loading lines={6} label="Reading the register" /></div>;
  }
  if (error) {
    return <div className="register-screen"><PageHead title="Register" lede={REGISTER_LEDE} /><ErrorState title="The register could not be loaded" message={error} onRetry={() => void refresh()} /></div>;
  }
  const empty = emptyRegisterState(summary);
  if (!has && empty.kind === 'own-project') {
    return (
      <div className="register-screen">
        <PageHead title="Register" lede={REGISTER_LEDE} />
        <div data-testid="register-own-project">
          <Empty icon="file" title="A register needs a project of its own"
            why={`${empty.why} A register project keeps its rows word for word and switches off every step that asks a model, so it cannot share a project with documents or generated items.`}
            action={<Link className="btn primary" to="/projects">Back to Projects</Link>} />
        </div>
      </div>
    );
  }
  if (!has) {
    return (
      <div className="register-screen">
        <PageHead title="Register" lede={REGISTER_LEDE} />
        <Empty icon="file" title="This project has no requirements register"
          why="A requirements register is a reviewed spreadsheet where each row is one requirement that must reach Jira word for word. To start, go to Intake, tick &quot;This workbook is a requirements register&quot; and choose the workbook (.xlsx). Each row is kept as it is typed; nothing is rewritten and no model reads it."
          action={<Link className="btn primary" to={`/p/${encodeURIComponent(key)}/intake`}>Go to Intake</Link>} />
      </div>
    );
  }

  const C = TAB_COMPONENTS[tab];
  const intro = tabIntro('register', tab);
  return (
    <div className="register-screen">
      <PageHead title="Register" lede={REGISTER_LEDE} />
      <div className="tabs-host register-tabs" ref={tabsRef}>
        <div className="tabs" role="tablist" aria-label="Register steps">
          {REGISTER_TABS.map((t) => {
            const n = tabCount(t, summary.counts);
            const on = t.id === tab;
            return (
              <Link key={t.id} id={`register-tab-${t.id}`} role="tab" to={registerPath(key, t.id)}
                aria-selected={on} aria-controls={`register-panel-${t.id}`} tabIndex={on ? 0 : -1} onKeyDown={onKey}>
                {t.label}{n !== undefined && <span className="count">{n}</span>}
              </Link>
            );
          })}
        </div>
      </div>
      <div className="tabpanel register-panel" role="tabpanel" id={`register-panel-${tab}`} aria-labelledby={`register-tab-${tab}`} tabIndex={-1}>
        {intro && <p className="tab-intro" data-testid="tab-intro">{intro}</p>}
        <TabBoundary key={tab} label={def.label}>
          <Suspense fallback={<Loading lines={5} label={`Loading ${def.label}`} />}>
            <C projectKey={key} />
          </Suspense>
        </TabBoundary>
      </div>
    </div>
  );
}
