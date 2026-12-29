// Left rail: the eleven numbered stages, then Questions, Share, Change, Governance and the other screens, and Settings. Collapses to numbers
// with `[` or on narrow screens. Each item shows a state mark (shape and colour) and one count.
import { NavLink, useParams } from 'react-router-dom';
import type { StageId, StageState, StageStatus } from '@shared/types.ts';
import { STAGES, STATE_WORD } from '../lib/stages.ts';
import { useProject } from '../store/project.ts';
import { useUi } from '../store/ui.ts';
import { Icon } from '../components/Icon.tsx';
import { Button } from '../components/primitives.tsx';
import { SlipBadge } from '../screens/plan/waitmap/SlipBadge.tsx';
import { useOpenSlipCount } from '../screens/plan/waitmap/waitmap-api.ts';
import { badgeLabel } from '../screens/plan/waitmap/waitmap-logic.ts';
import { useRailFolded } from '../present/store.ts';
import { useRegisterMode } from '../screens/register/register-mode.ts';

/** Stages with no approval gate: once unlocked they are simply open. */
export const UNGATED = new Set<StageId>(['plan', 'jira', 'automation', 'progress']);

/** The state a person should read: an ungated stage that is ready is "open", not waiting for anything. */
export function shownState(id: StageId, state: StageState): StageState | 'open' {
  return UNGATED.has(id) && (state === 'ready' || state === 'approved') ? 'open' : state;
}

export const MARK_MEANING: Record<StageState | 'open', string> = {
  locked: 'Locked: an earlier stage must be approved first',
  ready: 'Ready to run, not approved yet',
  running: 'Running now',
  'awaiting-approval': 'Not approved yet: waiting for a person to approve',
  approved: 'Approved',
  stale: 'Stale: the source changed after approval',
  error: 'The last run failed',
  open: 'Open: no approval needed',
};

/** The headline number of each stage's screen, with its unit. */
type Headline = { n: number; unit: string; amber: boolean };
const HEADLINES: Record<StageId, (c: Record<string, number>) => Headline | undefined> = {
  intake: (c) => ({ n: c.documents ?? 0, unit: (c.documents ?? 0) === 1 ? 'source document' : 'source documents', amber: false }),
  understand: (c) => ({ n: c.requirements ?? 0, unit: (c.requirements ?? 0) === 1 ? 'requirement' : 'requirements', amber: false }),
  quality: (c) => (c.questionsOpen
    ? { n: c.questionsOpen, unit: c.questionsOpen === 1 ? 'open question' : 'open questions', amber: true }
    : c.questionsAssumed ? { n: c.questionsAssumed, unit: c.questionsAssumed === 1 ? 'question accepted as an assumption, to confirm' : 'questions accepted as assumptions, to confirm', amber: true }
      : { n: c.questions ?? 0, unit: (c.questions ?? 0) === 1 ? 'question, all answered' : 'questions, all answered', amber: false }),
  design: (c) => ({ n: c.capabilities ?? 0, unit: (c.capabilities ?? 0) === 1 ? 'capability' : 'capabilities', amber: false }),
  backlog: (c) => ({ n: c.stories ?? 0, unit: (c.stories ?? 0) === 1 ? 'story' : 'stories', amber: false }),
  tests: (c) => ({ n: c.tests ?? 0, unit: (c.tests ?? 0) === 1 ? 'test case' : 'test cases', amber: false }),
  documents: (c) => (c.documents ? { n: c.documents, unit: 'documents', amber: false } : undefined),
  plan: (c) => ({ n: c.planned ?? 0, unit: (c.planned ?? 0) === 1 ? 'story in sprints' : 'stories in sprints', amber: false }),
  jira: (c) => ({ n: c.linked ?? 0, unit: (c.linked ?? 0) === 1 ? 'item linked to Jira' : 'items linked to Jira', amber: false }),
  automation: (c) => ({ n: c.automated ?? 0, unit: (c.automated ?? 0) === 1 ? 'automated test' : 'automated tests', amber: false }),
  progress: (c) => (c.defectsOpen ? { n: c.defectsOpen, unit: c.defectsOpen === 1 ? 'open defect' : 'open defects', amber: true } : { n: c.runs ?? 0, unit: (c.runs ?? 0) === 1 ? 'test run' : 'test runs', amber: false }),
};

function countOf(st?: StageStatus): Headline | undefined {
  if (!st || st.state === 'locked') return undefined;
  const h = HEADLINES[st.stage]?.(st.counts ?? {});
  return h && h.n > 0 ? h : undefined;
}

export function Rail() {
  const { key } = useParams();
  const stages = useProject((s) => s.stages);
  const collapsed = useRailFolded();
  const toggle = useUi((s) => s.toggleRail);
  // the open slip alerts, said in the Plan link's own label (the link's aria-label hides the badge's text)
  const slips = useOpenSlipCount(key ?? '');
  // the Register entry is shown only for a project that has a requirements register
  const reg = useRegisterMode(key ?? '');
  const register = reg.mode.register || reg.summary.exists;
  return (
    <nav className="rail" aria-label="Pipeline stages">
      <NavLink to={`/p/${key}/home`} className="rail-item rail-home" aria-label="Home: what waits on you, by role" title="Home: what waits on you, by role"><Icon className="ic" name="users" /><span className="lbl">Home</span><span /></NavLink>
      <span className="eyebrow rail-label">Pipeline</span>
      {STAGES.map((m) => {
        const st = stages.find((s) => s.stage === m.id);
        const state = shownState(m.id, st?.state ?? 'locked');
        const c = countOf(st);
        const word = state === 'open' ? 'Open' : STATE_WORD[state];
        const count = c ? `${c.n} ${c.unit}` : '';
        const aria = `${m.n}. ${m.label}. ${word}${count ? `, ${count}` : ''}.${m.id === 'plan' && slips ? ` ${badgeLabel(slips)}.` : ''} Shortcut ${m.key}.`;
        return (
          <NavLink key={m.id} to={`/p/${key}/${m.id}`} className={`rail-item ${state}`} aria-label={aria} title={`${m.n}. ${m.label}. ${m.purpose} ${MARK_MEANING[state]}${count ? `. ${count}` : ''}. Shortcut ${m.key}.`}>
            <span className="n">{m.n}</span>
            <span className="lbl">{m.label}</span>
            <span className="st">
              {m.id === 'plan' && <SlipBadge />}
              {c && <span className="cnt" style={c.amber ? { color: 'var(--amber)' } : undefined}>{c.n}</span>}
              <span className={`smark ${state}`} aria-hidden="true" title={MARK_MEANING[state]} />
            </span>
          </NavLink>
        );
      })}
      <details className="rail-legend xsmall muted">
        <summary>What the marks mean</summary>
        <ul className="list-plain">
          <li><span className="smark approved" aria-hidden="true" /> Filled: approved</li>
          <li><span className="smark awaiting-approval" aria-hidden="true" /> Amber: not approved yet, a person must approve</li>
          <li><span className="smark ready" aria-hidden="true" /> Hollow: ready to run, not approved yet</li>
          <li><span className="smark open" aria-hidden="true" /> Hollow, dotted: open, no approval needed</li>
          <li><span className="smark locked" aria-hidden="true" /> Square: locked until an earlier stage is approved</li>
        </ul>
        <p>The number is the main count of that screen; hover a stage for its unit.</p>
      </details>
      <div className="rail-sep" />
      <span className="eyebrow rail-label">Across the project</span>
      {register && <NavLink to={`/p/${key}/register`} className="rail-item" aria-label="Register: the requirements register, kept word for word, to the Jira file and feature forms" title="Register: the requirements register, kept word for word, to the Jira file and feature forms"><Icon className="ic" name="rules" /><span className="lbl">Register</span><span /></NavLink>}
      <NavLink to={`/p/${key}/questions`} className="rail-item" aria-label="Questions: what the project is waiting on, by role, and for how long" title="Questions: what the project is waiting on, by role, and for how long"><Icon className="ic" name="question" /><span className="lbl">Questions</span><span /></NavLink>
      <NavLink to={`/p/${key}/share`} className="rail-item" aria-label="Share: packs for the people who must answer, and their replies" title="Share: packs for the people who must answer, and their replies"><Icon className="ic" name="users" /><span className="lbl">Share</span><span /></NavLink>
      <NavLink to={`/p/${key}/change`} className="rail-item" aria-label="Change: new versions of the source and what they affect" title="Change: new versions of the source and what they affect"><Icon className="ic" name="change" /><span className="lbl">Change</span><span /></NavLink>
      <NavLink to={`/p/${key}/decisions`} className="rail-item" aria-label="Decisions: what meetings settled, to accept or dismiss" title="Decisions: what meetings settled, to accept or dismiss"><Icon className="ic" name="thread" /><span className="lbl">Decisions</span><span /></NavLink>
      <NavLink to={`/p/${key}/traceability`} className="rail-item" aria-label="Traceability: every requirement, its stories and tests, and what is missing" title="Traceability: every requirement, its stories and tests, and what is missing"><Icon className="ic" name="network" /><span className="lbl">Traceability</span><span /></NavLink>
      <NavLink to={`/p/${key}/objectives`} className="rail-item" aria-label="Objectives: how far each business objective has got" title="Objectives: how far each business objective has got"><Icon className="ic" name="growUp" /><span className="lbl">Objectives</span><span /></NavLink>
      <NavLink to={`/p/${key}/quickfire`} className="rail-item" aria-label="Quick-fire cards: settle vague requirements by picking between two worked examples" title="Quick-fire cards: settle vague requirements by picking between two worked examples"><Icon className="ic" name="sparkle" /><span className="lbl">Quick-fire</span><span /></NavLink>
      <NavLink to={`/p/${key}/playground`} className="rail-item" aria-label="Rule playground: move a made-up member and watch the rules decide" title="Rule playground: move a made-up member and watch the rules decide"><Icon className="ic" name="target" /><span className="lbl">Rule playground</span><span /></NavLink>
      <NavLink to={`/p/${key}/tradedesk`} className="rail-item" aria-label="Scope trading desk: move requirements across the go-live line and watch the odds of the date" title="Scope trading desk: move requirements across the go-live line and watch the odds of the date"><Icon className="ic" name="split" /><span className="lbl">Scope desk</span><span /></NavLink>
      <NavLink to={`/p/${key}/rewind`} className="rail-item" aria-label="Rewind: the project as it stood at an earlier moment" title="Rewind: the project as it stood at an earlier moment, and played forward from Intake to now"><Icon className="ic" name="rewind" /><span className="lbl">Rewind</span><span /></NavLink>
      <NavLink to={`/p/${key}/governance`} className="rail-item" aria-label="Governance: audit log, agent cards and evaluations" title="Governance: audit log, agent cards and evaluations"><Icon className="ic" name="governance" /><span className="lbl">Governance</span><span /></NavLink>
      <NavLink to="/settings" className="rail-item" aria-label="Settings" title="Settings: the model provider, users and roles, the Jira connection and how teammates reach this computer"><Icon className="ic" name="gear" /><span className="lbl">Settings</span><span /></NavLink>
      <div className="rail-foot">
        <Button variant="ghost" size="sm" icon={collapsed ? 'chevronRight' : 'chevronLeft'} iconOnly={collapsed} onClick={() => toggle()} aria-label={collapsed ? 'Expand the stage list' : 'Collapse the stage list'} kbd="[">
          Collapse
        </Button>
      </div>
    </nav>
  );
}
