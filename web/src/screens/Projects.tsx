import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { StageStatus } from '@shared/types.ts';
import { api, messageOf } from '../api/client.ts';
import { useProject } from '../store/project.ts';
import { can, useRole, whyNot } from '../store/session.ts';
import { toast } from '../store/ui.ts';
import { Button, Field, PageHead, Pill } from '../components/primitives.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../components/states.tsx';
import { STAGES, STATE_WORD } from '../lib/stages.ts';
import { UNGATED, shownState, MARK_MEANING } from '../shell/Rail.tsx';

export function StageMarks({ stages }: { stages?: StageStatus[] }) {
  const done = stages?.filter((s) => s.state === 'approved' && !UNGATED.has(s.stage)).length ?? 0;
  return (
    <span className="marks" role="img" aria-label={`${done} of ${STAGES.length - UNGATED.size} approval stages approved; ${UNGATED.size} stages need no approval`}>
      {STAGES.map((m) => {
        const raw = stages?.find((s) => s.stage === m.id)?.state ?? 'locked';
        const st = shownState(m.id, raw);
        return <span key={m.id} className={`mark ${st}`} title={`${m.n}. ${m.label}: ${st === 'open' ? MARK_MEANING.open : STATE_WORD[raw]}`} />;
      })}
    </span>
  );
}

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const HOW: { title: string; text: string }[] = [
  { title: 'Upload the source', text: 'Start a project and drop in the BRD or FRD, plus any file layouts, flows or meeting notes. Personal details are masked as the files are read.' },
  { title: 'Review each stage', text: 'Document Forge works through eleven stages in order, from requirements and quality checks through design, backlog, test cases and documents to the plan, Jira and testing. A person checks and approves the drafts, so nothing is built on work nobody has approved.' },
  { title: 'Trace everything', text: 'Every requirement, story and test links back to the sentence it came from, and anything not in the source is marked as an assumption. Anyone can check an item and see what a change to the source touches.' },
];

/** What the app does, in three steps: this is the first page after sign-in. */
function HowItWorks() {
  return (
    <section className="how-strip" aria-label="How Document Forge works" data-testid="how-it-works">
      <ol className="how-steps list-plain">
        {HOW.map((s, i) => <li key={s.title}><span className="how-n" aria-hidden="true">{i + 1}</span><h2>{s.title}</h2><p className="muted small">{s.text}</p></li>)}
      </ol>
    </section>
  );
}

const SAMPLE_TITLE = 'Adds a fictional project with its source files loaded, so you can try every stage.';

export default function Projects() {
  const nav = useNavigate();
  const role = useRole();
  const { list, listError } = useProject();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(''); const [key, setKey] = useState(''); const [desc, setDesc] = useState('');
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => { document.title = 'Projects · Document Forge'; void useProject.getState().loadList(); }, []);

  const sample = async () => {
    setBusy(true);
    try { const p = await api.projects.loadSample(); toast(`The sample project ${p.name} is ready.`, 'green'); nav(`/p/${p.key}`); }
    catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  const create = async () => {
    if (!name.trim()) { setErr('Give the project a name.'); return; }
    if (key && !/^[A-Z][A-Z0-9]{1,9}$/.test(key)) { setErr('The key is 2 to 10 capital letters or digits and starts with a letter, for example HEFI.'); return; }
    setBusy(true); setErr(undefined);
    try { const p = await api.projects.create({ name: name.trim(), key: key || undefined, description: desc.trim() }); setCreating(false); nav(`/p/${p.key}/intake`); }
    catch (e) { setErr(messageOf(e)); } finally { setBusy(false); }
  };

  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const header = (
    <PageHead eyebrow="Document Forge" title="Projects" lede="Each project turns one business or functional requirements document (a BRD or FRD) into a full delivery package: requirements, design, backlog, test cases, documents and a plan. Pick up where the team left off, or start a new one."
      actions={<>
        <Button onClick={sample} title={editReason ? undefined : SAMPLE_TITLE} disabledReason={editReason} disabled={busy}>Load the sample project</Button>
        <Button variant="primary" icon="plus" onClick={() => setCreating(true)} disabledReason={editReason}>New project</Button>
      </>} />
  );

  let body;
  if (listError) body = <ErrorState title="The project list could not be loaded" message={listError} onRetry={() => void useProject.getState().loadList()} />;
  else if (!list) body = <Loading variant="cards" lines={3} label="Loading projects" />;
  else if (!list.length) body = (
    <Empty icon="doc" center title="No projects yet"
      why="A project holds one source document and everything made from it: requirements, design, backlog, tests and documents. The sample project shows a finished intake and a quality gate waiting for answers, so you can see how the stages fit together."
      action={<Button variant="primary" onClick={sample} title={editReason ? undefined : SAMPLE_TITLE} disabledReason={editReason} disabled={busy}>{busy ? 'Loading…' : 'Load the sample project'}</Button>}
      secondary={<Button onClick={() => setCreating(true)} disabledReason={editReason}>Start an empty project</Button>} />
  );
  else body = (
    <ul className="project-list list-plain" aria-label="Projects">
      {list.map((p) => {
        const awaiting = p.stages?.filter((s) => s.state === 'awaiting-approval') ?? [];
        // stages with no gate (Plan, Jira, Automation, Test progress) are open once unlocked, never "next"
        const next = awaiting[0] ?? p.stages?.find((s) => s.state === 'ready' && !UNGATED.has(s.stage));
        const gatedDone = !!p.stages?.length && p.stages.filter((s) => !UNGATED.has(s.stage)).every((s) => s.state === 'approved');
        return (
          <li key={p.id}>
            <Link to={`/p/${p.key}`} className="project-row card" data-nav="">
              <div className="pr-main">
                <div className="row" style={{ gap: 10 }}><span className="id">{p.key}</span><h2>{p.name}</h2>{p.sample && <span className="tag">sample</span>}</div>
                <p className="muted small">{p.description}</p>
              </div>
              <div className="pr-side">
                <StageMarks stages={p.stages} />
                <div className="row small" style={{ justifyContent: 'flex-end' }}>
                  {awaiting.length ? <Pill tone="amber">Stage {awaiting[0].n} awaiting approval</Pill> : next ? <span className="muted">Next: {next.n}. {next.label}</span> : gatedDone ? <span className="muted" title="Plan, Jira, Automation and Test progress need no approval.">All approvals done; planning and testing are open</span> : null}
                </div>
                <span className="muted xsmall">Updated {when(p.updatedAt)}</span>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      {header}
      <HowItWorks />
      {body}
      <Dialog open={creating} onClose={() => setCreating(false)} title="New project" description="You will upload the BRD or FRD next, in Intake."
        footer={<><Button onClick={() => setCreating(false)}>Cancel</Button><Button variant="primary" onClick={create} disabled={busy}>{busy ? 'Creating…' : 'Create project'}</Button></>}>
        {err && <div className="callout red" role="alert">{err}</div>}
        <Field label="Name" htmlFor="np-name"><input id="np-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="For example: Claims status feed" /></Field>
        <Field label="Key" htmlFor="np-key" hint="Short code used in ids and Jira labels. Leave empty to make one from the name.">
          <input id="np-key" className="input" value={key} onChange={(e) => setKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} maxLength={10} style={{ fontFamily: 'var(--font-mono)', maxWidth: 180 }} />
        </Field>
        <Field label="Description" htmlFor="np-desc" hint="One sentence on what is being delivered and for whom."><textarea id="np-desc" className="textarea" value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
      </Dialog>
    </>
  );
}
