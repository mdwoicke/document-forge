import { Suspense, lazy, useEffect, type ReactNode } from 'react';
import { HashRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { useSession } from './store/session.ts';
import { useProject } from './store/project.ts';
import { PlainShell, ProjectShell } from './shell/Shell.tsx';
import { Loading } from './components/states.tsx';
import { Toasts } from './components/Toasts.tsx';
import { STAGES } from './lib/stages.ts';
import { NavTracker } from './shell/navigation.ts';
import { readRole } from './screens/home/home-logic.ts';

const Login = lazy(() => import('./screens/Login.tsx'));
const Projects = lazy(() => import('./screens/Projects.tsx'));
const Settings = lazy(() => import('./screens/settings/Settings.tsx'));

function RequireAuth({ children }: { children: ReactNode }) {
  const status = useSession((s) => s.status);
  const mustChange = useSession((s) => !!s.user?.mustChangePassword);
  useEffect(() => { if (status === 'unknown') void useSession.getState().check(); }, [status]);
  if (status === 'unknown') return <div style={{ padding: 40 }}><Loading variant="page" label="Checking your session" /></div>;
  if (status === 'anon') return <Navigate to="/login" replace />;
  // A first-run account chooses a new password on the sign-in page before anything else opens.
  if (mustChange) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

const NONE: never[] = [];
/** #/p/KEY opens the stage that needs attention: the first one awaiting approval, else the first ready one. */
function ProjectIndex() {
  const { key = '' } = useParams();
  const stages = useProject((s) => (s.key === key ? s.stages : NONE));
  useEffect(() => { void useProject.getState().open(key); }, [key]);
  const userId = useSession((s) => s.user?.id);
  if (!stages.length) return <div style={{ padding: 40 }}><Loading variant="page" label="Opening the project" /></div>;
  // someone who chose a role on this project before lands on their role home; no one else's landing changes
  if (readRole(typeof localStorage === 'undefined' ? undefined : localStorage, userId, key)) return <Navigate to={`/p/${key}/home`} replace />;
  const pick = stages.find((s) => s.state === 'awaiting-approval') ?? stages.find((s) => s.state === 'ready' || s.state === 'running' || s.state === 'error') ?? stages[0];
  return <Navigate to={`/p/${key}/${pick?.stage ?? STAGES[0].id}`} replace />;
}

const page = (node: ReactNode) => <Suspense fallback={<div style={{ padding: 40 }}><Loading variant="page" /></div>}>{node}</Suspense>;

export function App() {
  return (
    <HashRouter>
      <NavTracker />
      <Routes>
        <Route path="/login" element={page(<><Login /><Toasts /></>)} />
        <Route path="/projects" element={<RequireAuth><PlainShell section="Projects">{page(<Projects />)}</PlainShell></RequireAuth>} />
        <Route path="/settings" element={<RequireAuth><PlainShell section="Settings">{page(<Settings />)}</PlainShell></RequireAuth>} />
        <Route path="/settings/:section" element={<RequireAuth><PlainShell section="Settings">{page(<Settings />)}</PlainShell></RequireAuth>} />
        <Route path="/p/:key" element={<RequireAuth><ProjectIndex /></RequireAuth>} />
        <Route path="/p/:key/:screen" element={<RequireAuth><ProjectShell /></RequireAuth>} />
        <Route path="/p/:key/:screen/:sub" element={<RequireAuth><ProjectShell /></RequireAuth>} />
        <Route path="/p/:key/:screen/:sub/:item" element={<RequireAuth><ProjectShell /></RequireAuth>} />
        <Route path="*" element={<Navigate to="/projects" replace />} />
      </Routes>
    </HashRouter>
  );
}
