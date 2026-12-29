// Role home (#/p/KEY/home): pick your role (remembered for you on this project) and see, first, what waits on you,
// urgent items first; then the agent coworker beside you and what it drafted; then what was done recently. Roles are
// the ones named in the project (GET /home/roles), never people. Opening the project lands here only once a role has
// been chosen. Contract in shared/storyboard.ts.
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { HomeRole, RoleHome as Home, WaitItem } from '@shared/storyboard.ts';
import { api, messageOf } from '../../api/client.ts';
import { useSession } from '../../store/session.ts';
import { Button, PageHead } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ACT_LABEL, FIRST_SHOWN, KIND_LABEL, chipAria, chooserRoles, readRole, saveRole, waitGroups, whenText } from './home-logic.ts';
import { QuestionAgeNotice } from '../questions/QuestionAgeNotice.tsx';
import { SlipNotice } from '../plan/waitmap/SlipNotice.tsx';
import { HomeTiles } from './tiles/HomeTiles.tsx';
import '../../styles/home.css';

const store = () => (typeof localStorage === 'undefined' ? undefined : localStorage);
const route = (link: string) => link.replace(/^#/, '');

export default function RoleHome() {
  const { key = '' } = useParams();
  const userId = useSession((s) => s.user?.id);
  const [role, setRole] = useState<string | undefined>(() => readRole(store(), userId, key));
  const [roles, setRoles] = useState<HomeRole[]>();
  const [home, setHome] = useState<Home>();
  const [err, setErr] = useState<string>();
  const [all, setAll] = useState(false);
  const [picking, setPicking] = useState(false);

  const loadRoles = useCallback(() => { setErr(undefined); api.home.roles(key).then(setRoles).catch((e) => setErr(messageOf(e))); }, [key]);
  useEffect(() => { loadRoles(); }, [loadRoles]);
  useEffect(() => { setRole(readRole(store(), userId, key)); }, [userId, key]);
  useEffect(() => {
    setHome(undefined); setAll(false);
    if (!role) return;
    api.home.get(key, role).then(setHome).catch((e) => setErr(messageOf(e)));
  }, [key, role]);
  useEffect(() => { document.title = `Home${role ? `: ${role}` : ''} · ${key} · Document Forge`; }, [role, key]);

  const choose = (r: string) => { saveRole(store(), userId, key, r); setRole(r); setPicking(false); };
  const forget = () => { saveRole(store(), userId, key, ''); setRole(undefined); setPicking(false); };

  if (err && !roles) return <ErrorState title="Your home page could not be loaded" message={err} onRetry={loadRoles} />;
  const list = roles ? chooserRoles(roles, role) : [];
  return (
    <div className="role-home">
      <PageHead eyebrow="Home" title={role ? role : 'What is your role on this project?'}
        lede={role ? 'What waits on you comes first. Below it, the agent that works beside you and what it drafted.' : 'Pick the role you play. Your home page then lists what waits on you, starting with what holds the schedule. You can change it at any time.'}
        actions={<Link className="btn" to={`/p/${key}/storyboard`}><Icon name="play" />Play the storyboard</Link>} />

      <HomeTiles projectKey={key} />

      {/* with a role chosen, the chooser folds to one line so the page leads with what waits on you */}
      {role && !picking ? (
        <p className="rh-current small">
          <span className="muted">Showing what waits on the <b>{role}</b>.</span>
          <Button size="sm" variant="ghost" onClick={() => setPicking(true)}>Change role</Button>
        </p>
      ) : (
        <section className="rh-chooser" aria-labelledby="rh-roles">
          <h2 id="rh-roles" className="eyebrow">Roles named in this project</h2>
          {list.some((r) => r.waiting > 0) && <p className="small muted" style={{ marginBottom: 'var(--s2)' }}>The number beside a role is how many items wait on it.</p>}
          {!roles ? <Loading lines={2} label="Loading the roles" /> : (
            <div className="rh-chips" role="group" aria-label="Choose your role">
              {list.map((r) => (
                <button key={r.role} type="button" className={`rh-chip ${role === r.role ? 'on' : ''}`} aria-pressed={role === r.role} aria-label={chipAria(r)} onClick={() => choose(r.role)}>
                  <span>{r.role}</span>{r.waiting > 0 && <span className="rh-count" aria-hidden="true">{r.waiting}</span>}
                </button>
              ))}
              {role && <Button size="sm" variant="ghost" onClick={forget}>Forget my role</Button>}
            </div>
          )}
        </section>
      )}

      {role && (err && !home ? <ErrorState compact title="What waits on you could not be loaded" message={err} onRetry={() => { setErr(undefined); api.home.get(key, role).then(setHome).catch((e) => setErr(messageOf(e))); }} />
        : !home ? <Loading label="Finding what waits on you" /> : (
        <>
          <p className={`rh-headline ${home.waiting.some((w) => w.urgent) ? 'amber' : home.waiting.length ? '' : 'calm'}`} role="status">{home.headline}</p>
          <QuestionAgeNotice role={role} />
          <SlipNotice />

          <section className="rh-section" aria-labelledby="rh-waiting">
            <h2 id="rh-waiting">Waiting on you</h2>
            {home.waiting.length === 0 ? <p className="muted">Nothing is waiting for your answer or approval. The agents beside you are listed below.</p> : (
              <>
                {waitGroups(all ? home.waiting : home.waiting.slice(0, FIRST_SHOWN)).map((g) => (
                  <div key={g.title || 'all'} className="rh-group">
                    {g.title && <h3 className="eyebrow">{g.title}</h3>}
                    <ul className="rh-wait">{g.items.map((w) => <WaitRow key={`${w.kind}-${w.id}`} w={w} />)}</ul>
                  </div>
                ))}
                {home.waiting.length > FIRST_SHOWN && (
                  <Button size="sm" variant="ghost" onClick={() => setAll((a) => !a)}>{all ? 'Show the first ' + FIRST_SHOWN : `Show all ${home.waiting.length}`}</Button>
                )}
              </>
            )}
          </section>

          <section className="rh-section" aria-labelledby="rh-cowork">
            <h2 id="rh-cowork">Your agent coworker</h2>
            {home.coworkers.length === 0 ? <p className="muted">No agent works on this role's stages.</p> : (
              <div className="rh-cards">
                {home.coworkers.map((c) => (
                  <article key={c.stage} className="card rh-card">
                    <header><Icon name="sparkle" /><h3>{c.agent}</h3></header>
                    <p className="rh-drafted">{c.drafted}</p>
                    <p className="small muted">{c.purpose}</p>
                    <Link className="small" to={`/p/${key}/${c.stage}`}>Open its stage<Icon name="arrowRight" size={12} /></Link>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="rh-section" aria-labelledby="rh-recent">
            <h2 id="rh-recent">Recently</h2>
            {home.recent.length === 0 ? <p className="muted small">Nothing done by or for this role yet.</p> : (
              <ul className="rh-recent">{home.recent.map((r, i) => <li key={i}><span className="muted small">{whenText(r.at)}</span><span>{r.text}</span></li>)}</ul>
            )}
          </section>
        </>
      ))}
    </div>
  );
}

function WaitRow({ w }: { w: WaitItem }) {
  return (
    <li className={`rh-item ${w.urgent ? 'urgent' : ''}`}>
      <div className="rh-item-head">
        {w.urgent && <span className="rh-urgent">Urgent</span>}
        <span className="rh-kind">{KIND_LABEL[w.kind]}</span>
        <span className="rh-id">{w.id}</span>
      </div>
      <p className="rh-text">{w.text}</p>
      <p className="rh-why small">{w.why}</p>
      <Link className="btn sm" to={route(w.link)} aria-label={`${ACT_LABEL[w.kind]}: ${w.id}`}>{ACT_LABEL[w.kind]}<Icon name="arrowRight" /></Link>
    </li>
  );
}
