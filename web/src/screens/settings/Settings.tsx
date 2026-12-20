// Settings: a section list on the left, the section on the right. Sections come from the registry so
// the Jira agent can replace the Jira section by editing one line.
import { Suspense, useEffect } from 'react';
import { NavLink, Navigate, useParams } from 'react-router-dom';
import { settingsSections, lazyScreen } from '../registry.ts';
import { useRole, whyNot, can } from '../../store/session.ts';
import { PageHead } from '../../components/primitives.tsx';
import { Empty, Loading } from '../../components/states.tsx';

export default function Settings() {
  const { section } = useParams();
  const role = useRole();
  const admin = can.admin(role);
  useEffect(() => { document.title = 'Settings · Document Forge'; }, []);
  if (!section) return <Navigate to={`/settings/${admin ? settingsSections[0].id : 'about'}`} replace />;
  const cur = settingsSections.find((s) => s.id === section);
  const C = cur ? lazyScreen(cur.load) : undefined;
  return (
    <>
      <PageHead eyebrow="Document Forge" title="Settings" lede={admin ? 'Model provider, users and roles, the Jira connection, and how teammates reach this computer.' : 'Only an admin can change settings. You can see how teammates reach this computer.'} />
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          {settingsSections.map((s) => (
            <NavLink key={s.id} to={`/settings/${s.id}`} className="settings-link" aria-disabled={s.adminOnly && !admin}>
              {s.label}{s.adminOnly && !admin && <span className="muted xsmall"> · admin</span>}
            </NavLink>
          ))}
        </nav>
        <div className="settings-body">
          {!cur && <Empty icon="info" title="There is no such settings section" why={`“${section}” is not a settings section.`} />}
          {cur && cur.adminOnly && !admin && <Empty icon="lock" title={`${cur.label} is for admins`} why={whyNot.admin(role)} />}
          {cur && C && (!cur.adminOnly || admin) && <Suspense fallback={<Loading label="Loading settings" />}><C /></Suspense>}
        </div>
      </div>
    </>
  );
}
