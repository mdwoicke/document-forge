// The rule playground (#/p/KEY/playground): move a made-up member and watch the confirmed rules decide. Every slider
// move is worked out here in the browser by the same functions the server uses (shared/ruleplay.ts).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { HONESTY, conflictQuestion, evaluate, pairKey, type Member, type ModelOffer, type PlayCase, type PlayRule, type PlayValue, type Playground, type RulePatch, type Trouble as TroubleT } from '@shared/ruleplay.ts';
import { messageOf } from '../../api/client.ts';
import { Icon } from '../../components/Icon.tsx';
import { Button, PageHead, TabPanel, Tabs } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { copyText } from '../../lib/clipboard.ts';
import { useProject } from '../../store/project.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { useTrace } from '../../store/trace.ts';
import { toast } from '../../store/ui.ts';
import { MemberForm } from './Form.tsx';
import { RuleEditor } from './RuleEditor.tsx';
import { Rules, rulesLine, type RuleAct } from './Rules.tsx';
import { Saved, Trouble } from './Trouble.tsx';
import { Verdict } from './Verdict.tsx';
import { asIfConfirmed, between, caseFor, fitMember } from './play-logic.ts';
import { ruleplayApi } from './ruleplay-api.ts';
import '../../styles/ruleplay.css';

const LEDE = 'Change anything about a made-up member and see which requirement decides, and where two of them disagree.';
const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const SETTLE_MS = 700, SLIDE_MS = 520;

export default function PlaygroundScreen() {
  const key = useParams().key ?? ''; const role = useRole();
  const [play, setPlay] = useState<Playground>(); const [err, setErr] = useState<string>(); const [offer, setOffer] = useState<ModelOffer>(); const [drafting, setDrafting] = useState<'rules' | 'model'>();
  const load = useCallback(() => { ruleplayApi.get(key).then((p) => { setPlay(p); setErr(undefined); }, (e) => setErr(messageOf(e))); }, [key]);
  useEffect(() => { setPlay(undefined); load(); ruleplayApi.model(key).then(setOffer, () => setOffer(undefined)); }, [key, load]);
  useOnGraphChange(load);
  const draft = async (by: 'rules' | 'model') => {
    setDrafting(by);
    try { const r = await ruleplayApi.draft(key, by); setPlay(r.playground); toast(r.message, 'green'); } catch (e) { toast(messageOf(e), 'red'); } finally { setDrafting(undefined); }
  };
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const buttons = (first: boolean) => <>
    <Button variant={first ? 'primary' : 'default'} icon="rules" disabled={!!drafting} disabledReason={editReason} onClick={() => void draft('rules')} data-testid="rp-draft">{drafting === 'rules' ? 'Drafting' : first ? 'Draft the rules' : 'Draft again'}</Button>
    {offer?.available && <Button icon="sparkle" disabled={!!drafting} disabledReason={editReason} title={offer.notice} onClick={() => void draft('model')}>{drafting === 'model' ? 'The model is drafting' : 'Draft with the model'}</Button>}
  </>;
  const honest = <p className="rp-honest small" data-testid="rp-honesty"><Icon name="info" /> <span>{HONESTY}</span></p>;
  if (!play || play.projectKey !== key) return <div className="stack rp"><PageHead title="Rule playground" lede={LEDE} />{err ? <ErrorState message={err} onRetry={load} /> : <Loading variant="page" label="Loading the rules" />}</div>;
  if (play.state !== 'ready') return (
    <div className="stack rp" data-testid="playground"><PageHead title="Rule playground" lede={LEDE} />{honest}
      {play.state === 'no-requirements' ? <Empty icon="lock" title="This project has no requirements yet" why="The playground is built from the requirements. Upload the source documents and run Understand, then come back." action={<Link className="btn primary" to={`/p/${key}/understand`}>Go to Understand</Link>} />
        : <Empty icon="rules" title="No rules drafted yet" why={`${play.draftedAt ? 'The last draft found no requirement that says when to accept, reject or review something. ' : ''}${play.requirements} requirements are ready to read. Drafting turns the ones that say when to accept, reject or review something into rules. Each rule then waits for a person to confirm it.`} action={buttons(true)} secondary={editReason ? <span className="small muted">{editReason}</span> : undefined} />}
    </div>
  );
  return <Board key={key} projectKey={key} play={play} setPlay={setPlay} reload={load} actions={buttons(false)} honest={honest} editReason={editReason} canConfirm={can.decide(role)} />;
}

type TabId = 'rules' | 'trouble' | 'saved';
interface BoardProps { projectKey: string; play: Playground; setPlay: (p: Playground) => void; reload: () => void; actions: React.ReactNode; honest: React.ReactNode; editReason?: string; canConfirm: boolean }
function Board({ projectKey, play, setPlay, reload, actions, honest, editReason, canConfirm }: BoardProps) {
  const { rules, fields, cases } = play; const canEdit = !editReason;
  const [raw, setRaw] = useState<Member>(() => fitMember(undefined, fields)); const member = useMemo(() => fitMember(raw, fields), [raw, fields]);
  const [tab, setTab] = useState<TabId>('rules'); const [editing, setEditing] = useState<PlayRule>(); const [busy, setBusy] = useState<string>();
  const [found, setFound] = useState<{ t: TroubleT; stamp: string }>(); const [sliding, setSliding] = useState(false);

  const now = useMemo(() => evaluate(member, rules), [member, rules]); const none = play.counts.confirmed === 0;
  const paint = useMemo(() => (none ? asIfConfirmed(rules) : rules), [none, rules]); const preview = useMemo(() => (none ? evaluate(member, paint) : undefined), [none, member, paint]);
  const sets = useMemo(() => ({ fired: new Set(now.fired), would: new Set(now.wouldFire), clash: new Set(now.conflicts.flatMap((c) => [c.a, c.b])) }), [now]);
  const lit = useMemo(() => { const on = new Set(now.conflicts.length ? [now.conflicts[0].a, now.conflicts[0].b] : now.deciding.slice(0, 1)); return new Set(rules.filter((r) => on.has(r.id)).flatMap((r) => r.when.map((c) => c.field))); }, [now, rules]);
  const stamp = useMemo(() => rules.filter((r) => r.status === 'confirmed' && !r.changed).map((r) => `${r.id}${r.outcome}${JSON.stringify(r.when)}`).join(';'), [rules]);

  // ---- moving ----
  const raf = useRef(0); const at = useRef(member); at.current = member;
  const stop = useCallback(() => { cancelAnimationFrame(raf.current); setSliding(false); }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const change = useCallback((k: string, v: PlayValue) => { stop(); setRaw((m) => ({ ...m, [k]: v })); }, [stop]);
  /** Drops a member into the form: the sliders travel to its values. */
  const go = useCallback((to: Member) => {
    stop(); const a = at.current, b = fitMember(to, fields);
    if (still()) { setRaw(b); return; }
    setSliding(true); const t0 = performance.now();
    const step = (t: number) => { const p = Math.min(1, Math.max(0, (t - t0) / SLIDE_MS)); setRaw(between(a, b, fields, 1 - (1 - p) ** 3)); if (p < 1) raf.current = requestAnimationFrame(step); else setSliding(false); };
    raf.current = requestAnimationFrame(step);
  }, [fields, stop]);

  // ---- writing ----
  const run = async <R,>(id: string, fn: () => Promise<R>): Promise<R | undefined> => { setBusy(id); try { return await fn(); } catch (e) { toast(messageOf(e), 'red'); reload(); return undefined; } finally { setBusy(undefined); } };
  const actRef = useRef<(r: PlayRule, a: RuleAct) => void>(() => {}); const root = useRef<HTMLDivElement>(null);
  actRef.current = (r, a) => {
    const order = [...(root.current?.querySelectorAll<HTMLElement>('[data-rule]') ?? [])].map((el) => el.dataset.rule!); const next = order[order.indexOf(r.id) + 1];
    void run(r.id, () => ruleplayApi.patch(projectKey, r.id, a === 'confirm' ? { action: a, statement: r.statement } : { action: a })).then((p) => {
      if (!p) return; setPlay(p);
      // the row moves to another group: the keyboard goes on to the next one waiting
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-rule="${CSS.escape(next ?? '')}"] .btn, [data-status="proposed"] .btn`)?.focus({ preventScroll: true }));
    });
  };
  const act = useCallback((r: PlayRule, a: RuleAct) => actRef.current(r, a), []);
  const saveEdit = (r: PlayRule, body: RulePatch) => void run(r.id, () => ruleplayApi.patch(projectKey, r.id, body)).then((p) => { if (p) { setPlay(p); setEditing(undefined); } });
  const saveHand = () => void run('save', () => ruleplayApi.save(projectKey, { member })).then((r) => { if (r) { setPlay(r.playground); toast(r.added ? 'Saved. It is under Saved members.' : 'This member is already saved.', r.added ? 'green' : 'neutral'); } });
  const search = () => { setTab('trouble'); void run('trouble', () => ruleplayApi.trouble(projectKey)).then((t) => { if (!t) return; setFound({ t, stamp }); requestAnimationFrame(showList); }); };
  /** Brings the list up to just under the outcome, which stays in view above it. */
  const showList = () => { const v = root.current?.querySelector('.rp-verdict'), l = root.current?.querySelector('[role=tablist]'), s = root.current?.closest('.work-scroll'); if (v && l && s) s.scrollBy({ top: l.getBoundingClientRect().top - s.getBoundingClientRect().top - v.getBoundingClientRect().height - 28, behavior: still() ? 'auto' : 'smooth' }); };

  // ---- a conflict saves itself, once the member rests; one that a person deletes is left alone until they come back to it ----
  const pairs = now.conflicts.map((c) => pairKey(c.a, c.b)).join(';'); const left = useRef(new Set<string>());
  const missing = now.conflicts.some((c) => !caseFor(cases, c.a, c.b));
  useEffect(() => { const here = new Set(pairs.split(';')); for (const p of left.current) if (!here.has(p)) left.current.delete(p); }, [pairs]);
  useEffect(() => {
    if (!missing || !canEdit || sliding || pairs.split(';').every((p) => left.current.has(p))) return;
    const t = setTimeout(() => {
      ruleplayApi.save(projectKey, { member, auto: true }).then((r) => setPlay(r.playground), (e) => { for (const p of pairs.split(';')) left.current.add(p); toast(messageOf(e), 'red'); });
    }, SETTLE_MS);
    return () => clearTimeout(t);
  }, [missing, pairs, member, canEdit, sliding, projectKey, setPlay]);
  const saved = !now.conflicts.length ? undefined : !missing ? 'This member is saved as a conflict case.' : canEdit ? (pairs.split(';').every((p) => left.current.has(p)) ? 'This conflict is not saved.' : 'Saving it as a conflict case.') : 'It is not saved: only an author or an admin can save members.';

  const removeCase = (c: PlayCase) => void run(c.id, () => ruleplayApi.remove(projectKey, c.id)).then((p) => { if (p) { if (c.pair) left.current.add(pairKey(...c.pair)); setPlay(p); } });
  const ask = (c: PlayCase) => void run(c.id, () => ruleplayApi.ask(projectKey, c.id)).then((r) => { if (r) { setPlay(r.playground); useTrace.getState().invalidate(); void useProject.getState().refreshStages(); toast(`Raised as ${r.questionId}. It is on the Quality gate now.`, 'green'); } });
  const copy = (c: PlayCase) => {
    const [a, b] = (c.pair ?? []).map((id) => rules.find((r) => r.id === id)); const text = a && b && c.stillHolds ? conflictQuestion(a, b, fields) : `${c.explanation} Which one applies?`;
    void copyText(text).then((ok) => toast(ok ? 'Copied. Paste it into a message to whoever can decide.' : 'The browser did not allow copying.', ok ? 'green' : 'red'));
  };
  const jump = useCallback((id: string) => { setTab('rules'); requestAnimationFrame(() => { const el = root.current?.querySelector<HTMLElement>(`[data-rule="${CSS.escape(id)}"]`); el?.scrollIntoView({ block: 'center', behavior: still() ? 'auto' : 'smooth' }); el?.focus({ preventScroll: true }); }); }, []);

  return (
    <div className="stack rp" data-testid="playground" ref={root}>
      <PageHead title="Rule playground" lede={LEDE} actions={<>{actions}<Button variant="primary" icon="target" onClick={search} disabled={busy === 'trouble'} disabledReason={none ? 'Confirm at least one rule first. The search only uses confirmed rules.' : undefined} data-testid="rp-find">{busy === 'trouble' ? 'Searching' : 'Find trouble'}</Button></>} />
      <div className="rp-strip">{honest}<p className="small" data-testid="rp-count"><b>{rulesLine(play)}</b></p></div>
      <div className="rp-board">
        <MemberForm fields={fields} member={member} rules={rules} paint={paint} faint={none} lit={lit} onChange={change} onReset={() => go(fitMember(undefined, fields))} onSave={saveHand} saveReason={editReason} saving={!!busy} />
        <div className="rp-right">
          <Verdict now={now} preview={preview} rules={rules} fields={fields} confirmed={play.counts.confirmed} saved={saved} onJump={jump} />
          <Tabs<TabId> idBase="rp" label="Rules, trouble and saved members" value={tab} onChange={setTab} tabs={[{ id: 'rules', label: 'Rules', count: play.counts.drafted }, { id: 'trouble', label: 'Trouble', count: found ? found.t.conflicts.length + found.t.gaps.length + found.t.moreGaps : undefined }, { id: 'saved', label: 'Saved members', count: cases.length }]} />
          <TabPanel idBase="rp" id={tab}>
            {tab === 'rules' ? <>{play.notes.map((n) => <p key={n} className="xsmall muted">{n}</p>)}<Rules play={play} {...sets} decider={now.deciding[0]} canEdit={canEdit} canConfirm={canConfirm} busy={busy} onAct={act} onEdit={setEditing} /></>
              : tab === 'trouble' ? <Trouble found={found?.t} old={!!found && found.stamp !== stamp} fields={fields} busy={busy === 'trouble' || none} onRun={search} onTry={go} />
                : <Saved play={play} canEdit={canEdit} busy={!!busy} onTry={go} onRemove={removeCase} onAsk={ask} onCopy={copy} />}
          </TabPanel>
        </div>
      </div>
      {editing && <RuleEditor rule={editing} fields={fields} busy={busy === editing.id} onClose={() => setEditing(undefined)} onSave={(b) => saveEdit(editing, b)} />}
    </div>
  );
}
