// Stage 3, Quality gate: scores, rewrites, conflicts and duplicates, gaps, and open questions grouped
// by the role they are addressed to. The gate stays closed while blocking questions are open, unless
// the approver explicitly accepts them as assumptions.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { GraphNode, RequirementData, QuestionData, GraphEdge, DocModel, DocBlock, Sentence } from '@shared/types.ts';
import { api, messageOf } from '../../api/client.ts';
import { useProject, useStage } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { Button, Callout, Meter, PageHead, Section, Stat, Tabs, TabPanel, Tag, plural } from '../../components/primitives.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Diff } from '../../components/Diff.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { RunStage } from '../../components/RunPanel.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import { RemoveButton } from '../../components/RemoveDialog.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import { GateFooter } from '../../shell/Gate.tsx';
import { AssumptionChoices } from '../../components/AssumptionChoices.tsx';
import { addChoice } from '../../lib/assumption.ts';
import { DraftAllBar, DraftSuggestion } from '../../components/DraftSuggestion.tsx';
import { sentenceLabel } from '../../lib/stages.ts';

type Req = GraphNode<RequirementData>;
type Q = GraphNode<QuestionData & { acceptedAsAssumption?: boolean }>;
type TabId = 'overview' | 'scores' | 'pairs' | 'questions';

export default function QualityScreen() {
  const { key = '' } = useParams();
  const role = useRole();
  const st = useStage('quality');
  const project = useProject((s) => s.project);
  const sentences = useProject((s) => s.sentences);
  const [reqs, setReqs] = useState<Req[]>();
  const [qs, setQs] = useState<Q[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [gap, setGap] = useState<DocModel | null>();
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState<TabId>('questions');
  const [acceptAll, setAcceptAll] = useState(false);
  /** what each blocking question is accepted as, typed at the gate (required before a bulk acceptance) */
  const [assumed, setAssumed] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setErr(undefined);
      const [r, q, e] = await Promise.all([api.graph.nodes<RequirementData>(key, { kind: 'requirement' }), api.graph.nodes<QuestionData>(key, { kind: 'question' }), api.graph.edges(key)]);
      setReqs(r); setQs(q as Q[]); setEdges(e);
      api.documents.get(key, 'gap-analysis').then(setGap).catch(() => setGap(null));
    } catch (e) { setErr(messageOf(e)); }
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  useOnGraphChange(() => { void load(); });

  const byId = useMemo(() => new Map((reqs ?? []).map((r) => [r.id, r])), [reqs]);
  const sentById = useMemo(() => new Map(sentences.map((s) => [s.id, s])), [sentences]);
  const pairs = useMemo(() => edges.filter((e) => (e.type === 'conflicts' || e.type === 'duplicates') && byId.has(e.from) && byId.has(e.to)), [edges, byId]);
  const raisedBy = useMemo(() => { const m = new Map<string, string[]>(); for (const e of edges) if (e.type === 'raises') m.set(e.to, [...(m.get(e.to) ?? []), e.from]); return m; }, [edges]);
  const open = qs.filter((q) => !q.data.answer);
  const openBlocking = open.filter((q) => q.data.blocking);
  // Accepted with no stated assumption: still open as far as anyone building or testing is concerned.
  const noValue = qs.filter((q) => q.data.blocking && q.derived?.noValueStated);
  const noValueText = noValue.length ? `${plural(noValue.length, 'blocking question')} accepted without a stated assumption` : undefined;
  const scored = (reqs ?? []).filter((r) => r.data.quality);
  const weak = scored.filter((r) => (r.data.quality?.overall ?? 100) < 60);
  const capped = scored.filter((r) => r.derived?.scoreCap !== undefined && (r.data.quality?.overall ?? 0) > r.derived.scoreCap);

  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const decideReason = can.decide(role) ? undefined : whyNot.decide(role);
  const answerReason = can.decide(role) ? undefined : whyNot.answer(role);

  const acceptRewrite = async (r: Req, suggestion: string) => {
    try {
      const n = await api.graph.update<RequirementData>(key, r.id, { data: { statement: suggestion, previousStatement: r.data.statement }, title: suggestion });
      setReqs((l) => l?.map((x) => (x.id === r.id ? n : x))); useTrace.getState().invalidate();
      toast(`${r.id} now uses the suggested wording. The old wording is in its history.`, 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const answer = async (q: Q, body: { answer: string }) => {
    try {
      const n = await api.graph.answer(key, q.id, body) as Q;
      setQs((l) => l.map((x) => (x.id === q.id ? n : x)));
      void useProject.getState().refreshStages();
      toast(`Answer to ${q.id} saved.`, 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const readdress = async (q: Q, role: string) => {
    try {
      const n = await api.graph.readdressQuestion(key, q.id, role) as Q;
      setQs((l) => l.map((x) => (x.id === q.id ? n : x)));
      toast(`${q.id} now goes to the ${role}.`, 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const acceptOne = async (q: Q, note: string) => {
    try {
      const n = await api.graph.acceptQuestion(key, q.id, `Assumed: ${note.trim().replace(/^assumed:\s*/i, '')}`) as Q;
      setQs((l) => l.map((x) => (x.id === q.id ? n : x)));
      void useProject.getState().refreshStages();
      toast(`${q.id} is accepted as a working assumption. Its requirements stay amber until the ${roleOf(q)} confirms.`, 'neutral');
    } catch (e) { toast(messageOf(e), 'red'); }
  };

  const missingAssumed = openBlocking.filter((q) => !(assumed[q.id] ?? '').trim());
  // Record what each question is accepted as, one by one, before the gate is approved: the gate then has no
  // open blocking question and the stated value travels with each question.
  const acceptWithNotes = async () => {
    for (const q of openBlocking) {
      try { await api.graph.acceptQuestion(key, q.id, `Assumed: ${(assumed[q.id] ?? '').trim()}`); }
      catch (e) { toast(`${q.id}: ${messageOf(e)}`, 'red'); return false; }
    }
    void useProject.getState().refreshStages();
    return true;
  };

  if (err) return <ErrorState title="The quality results could not be loaded" message={err} onRetry={load} />;
  if (!reqs) return <><PageHead eyebrow="Stage 3 · Quality gate" title="Is this good enough to build from?" /><Loading label="Loading quality results" /></>;

  const tabs = [
    { id: 'overview' as const, label: 'Overview' },
    { id: 'scores' as const, label: 'Scores and rewrites', count: weak.length },
    { id: 'pairs' as const, label: 'Conflicts and duplicates', count: pairs.length },
    { id: 'questions' as const, label: 'Open questions', count: open.length, countTone: open.length ? 'amber' as const : undefined },
  ];

  return (
    <>
      <PageHead eyebrow="Stage 3 · Quality gate" title="Is this good enough to build from?"
        lede="Every requirement is scored for ambiguity, testability and completeness. Conflicts, duplicates and gaps become questions for the people who can answer them."
        actions={<>{scored.length > 0 && <Link className="btn" to={`/p/${key}/playground`}>Try the rules on a member</Link>}<RunStage stage="quality" noun="quality checks" onDone={load} /></>} />

      {scored.length === 0 ? (
        <Empty icon="rules" title="No quality results yet" why="Run the quality checks to score every requirement and find conflicts, duplicates and gaps." />
      ) : (
        <>
          <div className="stats" style={{ marginBottom: 20 }}>
            <Stat value={Math.round(scored.reduce((n, r) => n + shownScore(r), 0) / scored.length)} label={capped.length ? `average score (${capped.length} held at 60 for a wrong trace or open conflict)` : 'average score'} />
            <Stat value={weak.length} label="below 60, need rewording" tone={weak.length ? 'red' : undefined} />
            <Stat value={pairs.filter((p) => p.type === 'conflicts').length} label="conflicts" tone={pairs.some((p) => p.type === 'conflicts') ? 'red' : undefined} />
            <Stat value={pairs.filter((p) => p.type === 'duplicates').length} label="duplicates" />
            {noValue.length > 0 && !openBlocking.length
              ? <Stat value={noValue.length} label="blocking questions accepted without a stated assumption" tone="amber" />
              : <Stat value={openBlocking.length} label="blocking questions open" tone={openBlocking.length || noValue.length ? 'amber' : 'green'} />}
          </div>

          <Tabs idBase="q" label="Quality gate sections" tabs={tabs} value={tab} onChange={setTab} />
          {tab === 'overview' && (
            <TabPanel idBase="q" id="overview">
              <div className="two-col">
                <Section title="Score distribution" aside="overall score per requirement"><Histogram reqs={scored} /></Section>
                <Section title="Weakest requirements"><ul className="list-plain stack" style={{ gap: 6 }}>
                  {[...scored].sort((a, b) => (shownScore(a) - shownScore(b))).slice(0, 5).map((r) => (
                    <TraceTarget as="li" key={r.id} id={r.id} kind="requirement" title={r.data.statement} assumption={r.assumption} className="weak-row">
                      <span className="id">{r.id}</span><span className="ellipsis grow">{r.data.statement}</span><Meter value={shownScore(r)} label={`${r.id} overall score`} width={110} />
                    </TraceTarget>
                  ))}
                </ul></Section>
              </div>
              <Section title="Gap analysis" aside="what the source does not say">
                {gap === undefined && <Loading lines={3} label="Loading the gap analysis" />}
                {gap === null && <p className="muted small">The gap analysis document is not available yet. Gaps still appear as open questions.</p>}
                {gap && <DocBlocks blocks={gap.blocks.filter((b) => b.t !== 'h')} />}
              </Section>
            </TabPanel>
          )}
          {tab === 'scores' && (
            <TabPanel idBase="q" id="scores">
              <ScoresTable reqs={scored} onAccept={acceptRewrite} editReason={editReason} />
            </TabPanel>
          )}
          {tab === 'pairs' && (
            <TabPanel idBase="q" id="pairs">
              {pairs.length === 0 ? <Empty icon="check" title="No conflicts or duplicates" why="No two requirements contradict or repeat each other." /> : (
                <div className="stack" style={{ gap: 20 }}>
                  {pairs.map((p) => <PairCard key={p.id} edge={p} a={byId.get(p.from)!} b={byId.get(p.to)!} sent={sentById} questions={qs.filter((q) => (raisedBy.get(q.id) ?? []).some((x) => x === p.from || x === p.to))} />)}
                </div>
              )}
            </TabPanel>
          )}
          {tab === 'questions' && (
            <TabPanel idBase="q" id="questions">
              <QuestionsByRole qs={qs} raisedBy={raisedBy} reqs={byId} projectName={project ? `${project.name} (${project.key})` : key} onAnswer={answer} onAccept={acceptOne} onReaddress={readdress} decideReason={answerReason} />
            </TabPanel>
          )}
        </>
      )}

      <GateFooter stage="quality" approveLabel="Approve quality gate"
        what={openBlocking.length ? `${plural(openBlocking.length, 'blocking question')} must be answered before design starts` : 'Approve the requirement set as good enough to design and build from'}
        summary={`${plural(open.length, 'open question')} (${openBlocking.length} blocking) · ${weak.length} below 60 · ${plural(pairs.length, 'conflict or duplicate', 'conflicts or duplicates')}`}
        warning={noValueText ? `${noValueText}: say what is assumed for ${noValue.length > 6 ? `${noValue.slice(0, 5).map((q) => q.id).join(', ')} and ${noValue.length - 5} more` : noValue.map((q) => q.id).join(', ')}.` : undefined}
        blockedReason={openBlocking.length && !acceptAll ? `Answer the ${openBlocking.length} blocking questions, or accept them as assumptions.`
          : openBlocking.length && acceptAll && missingAssumed.length ? `Say what is assumed for ${missingAssumed.map((q) => q.id).join(', ')}.` : undefined}
        beforeApprove={acceptAll && openBlocking.length ? acceptWithNotes : undefined}
        onApproved={load}
        extra={openBlocking.length > 0 && st?.state === 'awaiting-approval' ? (
          <div className="stack gate-accept" style={{ gap: 6 }}>
            <label className="check">
              <input type="checkbox" checked={acceptAll} onChange={(e) => setAcceptAll(e.target.checked)} disabled={!!decideReason} />
              <span title="Their requirements are then marked amber everywhere until someone confirms them.">Accept the {openBlocking.length} blocking questions as assumptions</span>
            </label>
            {acceptAll && (
              <div className="stack" style={{ gap: 4, maxHeight: 220, overflow: 'auto' }}>
                <span className="xsmall muted">For each question, say what the team will assume, for example "5% of records, counting held records as failures".</span>
                {openBlocking.map((q) => (
                  <label key={q.id} className="row" style={{ gap: 6 }} title={q.data.question}>
                    <span className="id">{q.id}</span>
                    <input className="input" style={{ flex: 1 }} value={assumed[q.id] ?? ''} placeholder="What is assumed" aria-label={`What is assumed for ${q.id}: ${q.data.question}`}
                      onChange={(e) => setAssumed((a) => ({ ...a, [q.id]: e.target.value }))} />
                  </label>
                ))}
              </div>
            )}
          </div>
        ) : undefined} />
    </>
  );
}

/** The score a requirement is shown with: never above its read-time cap (a wrong trace or an open conflict). */
const shownScore = (r: Req) => Math.min(r.data.quality?.overall ?? 0, r.derived?.scoreCap ?? 100);
const roleOf = (q: Q) => q.derived?.addressedToNow ?? q.data.addressedTo;

// ---------- overview ----------
function Histogram({ reqs }: { reqs: Req[] }) {
  const bins = [0, 20, 40, 60, 80].map((lo) => ({ lo, hi: lo + 20, n: reqs.filter((r) => { const v = shownScore(r); return v >= lo && (lo === 80 ? v <= 100 : v < lo + 20); }).length }));
  const max = Math.max(1, ...bins.map((b) => b.n));
  return (
    <div className="histo" role="img" aria-label={`Score distribution: ${bins.map((b) => `${b.n} between ${b.lo} and ${b.hi}`).join(', ')}`}>
      {bins.map((b) => (
        <div key={b.lo} className="histo-col">
          <span className="num small">{b.n}</span>
          <span className={`histo-bar ${b.lo < 60 ? 'poor' : 'good'}`} style={{ height: `${(b.n / max) * 100}%` }} />
          <span className="num xsmall muted">{b.lo}–{b.hi === 100 ? 100 : b.hi - 1}</span>
        </div>
      ))}
    </div>
  );
}

/** Renders DocModel blocks; rows and paragraphs with refs become TraceTargets. */
export function DocBlocks({ blocks }: { blocks: DocBlock[] }) {
  return (
    <div className="doc-blocks stack">
      {blocks.map((b) => {
        switch (b.t) {
          case 'h': return b.level === 1 ? <h2 key={b.id}>{b.text}</h2> : <h3 key={b.id}>{b.text}</h3>;
          case 'p': return b.refs?.[0]
            ? <TraceTarget key={b.id} as="p" id={b.refs[0]} title={b.text} assumption={b.assumption} className={b.assumption ? 'amber-text' : undefined}>{b.text}</TraceTarget>
            : <p key={b.id} className={b.assumption ? 'amber-text' : undefined}>{b.text}</p>;
          case 'list': return <ul key={b.id}>{b.items.map((i, k) => <li key={k}>{i.text}</li>)}</ul>;
          case 'callout': return <Callout key={b.id} tone={b.tone === 'question' || b.tone === 'assumption' ? 'amber' : b.tone === 'risk' ? 'red' : undefined}>{b.text}</Callout>;
          case 'table': return (
            <div key={b.id} className="table-wrap"><table className="table"><thead><tr>{b.columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
              <tbody>{b.rows.map((r, i) => r.refs?.[0]
                ? <TraceTarget key={i} as="tr" id={r.refs[0]} title={r.cells.join(' · ')} assumption={r.assumption} className={r.assumption ? 'amber-row' : undefined}>{r.cells.map((c, k) => <td key={k} className={k === 0 ? 'tight' : undefined}>{k === 0 ? <span className="id">{c}</span> : c}</td>)}</TraceTarget>
                : <tr key={i}>{r.cells.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody></table></div>
          );
          default: return null;
        }
      })}
    </div>
  );
}

// ---------- scores ----------
function ScoresTable({ reqs, onAccept, editReason }: { reqs: Req[]; onAccept: (r: Req, s: string) => void; editReason?: string }) {
  const cols: Column<Req>[] = [
    { key: 'id', header: 'ID', tight: true, sort: (r) => r.id, render: (r) => <span className="id">{r.id}</span> },
    { key: 'st', header: 'Requirement and what to fix', render: (r) => {
      const issues = r.data.quality?.issues ?? [];
      const sug = issues.find((i) => i.suggestion && i.dimension !== 'duplicate')?.suggestion;
      return (
        <div className="req-cell">
          <p>{r.data.statement}</p>
          {r.assumption && <Tag tone="amber">Assumption: not stated in the source</Tag>}
          {r.derived?.scoreCapReason && shownScore(r) < r.data.quality!.overall && <p className="small amber-text">{r.derived.scoreCapReason}</p>}
          {issues.map((i, k) => <p key={k} className="issue small"><span className={`tag ${i.dimension === 'conflict' ? 'red' : ''}`}>{i.dimension}</span> {i.note}</p>)}
          {sug && (
            <div className="rewrite" data-no-trace>
              <span className="eyebrow">Suggested rewrite</span>
              <Diff mode="auto" before={r.data.statement} after={sug} beforeLabel="Now" afterLabel="Suggested" />
              <div className="row"><Button size="sm" variant="primary" icon="check" onClick={() => onAccept(r, sug)} disabledReason={editReason}>Accept rewrite</Button></div>
            </div>
          )}
        </div>
      );
    } },
    { key: 'amb', header: 'Ambiguity', width: 104, sort: (r) => r.data.quality!.ambiguity, render: (r) => <Meter value={r.data.quality!.ambiguity} label={`${r.id} clarity score`} /> },
    { key: 'tst', header: 'Testability', width: 104, sort: (r) => r.data.quality!.testability, render: (r) => <Meter value={r.data.quality!.testability} label={`${r.id} testability score`} /> },
    { key: 'cmp', header: 'Completeness', width: 104, sort: (r) => r.data.quality!.completeness, render: (r) => <Meter value={r.data.quality!.completeness} label={`${r.id} completeness score`} /> },
    { key: 'ov', header: 'Overall', num: true, tight: true, sort: (r) => shownScore(r), render: (r) => shownScore(r) < r.data.quality!.overall
      ? <b className="num amber-text" title={r.derived?.scoreCapReason}>{shownScore(r)}</b>
      : <b className="num">{r.data.quality!.overall}</b> },
  ];
  return (
    <>
      <p className="small muted" style={{ marginBottom: 12 }}>Higher is better on every scale; ambiguity is scored as clarity. Sorted weakest first. Accepting a rewrite marks the requirement as edited by a person.</p>
      <Table<Req> label="Requirement quality scores" rows={reqs} columns={cols} rowKey={(r) => r.id} initialSort={{ key: 'ov', dir: 'asc' }}
        rowTrace={(r) => ({ id: r.id, kind: 'requirement', title: r.data.statement, assumption: r.assumption })} rowClass={(r) => (r.assumption ? 'amber-row' : undefined)} />
    </>
  );
}

// ---------- conflicts and duplicates ----------
function PairCard({ edge, a, b, sent, questions }: { edge: GraphEdge; a: Req; b: Req; sent: Map<string, Sentence>; questions: Q[] }) {
  const conflict = edge.type === 'conflicts';
  const side = (r: Req) => (
    <TraceTarget id={r.id} kind="requirement" title={r.data.statement} assumption={r.assumption} className="pair-side">
      <div className="row"><span className="id">{r.id}</span><span className="muted xsmall">{r.data.priority} · {r.data.type.replace('-', ' ')}</span></div>
      <p>{r.data.statement}</p>
      <div className="quotes">
        {r.citations.length === 0 && <Tag tone="amber">Assumption: not stated in the source</Tag>}
        {r.citations.map((c) => { const s = sent.get(c.sentenceId); return <blockquote key={c.sentenceId}><span className="num muted">{sentenceLabel(c.sentenceId)}</span> {s?.text ?? c.quote ?? 'Sentence not loaded.'}</blockquote>; })}
      </div>
    </TraceTarget>
  );
  return (
    <article className={`card pair ${conflict ? 'red-edge' : ''}`} aria-label={`${conflict ? 'Conflict' : 'Duplicate'}: ${a.id} and ${b.id}`}>
      <div className="card-head">
        <Tag tone={conflict ? 'red' : undefined}>{conflict ? 'conflict' : 'duplicate'}</Tag>
        <h3>{a.id} and {b.id}</h3>
      </div>
      <div className="pair-grid">{side(a)}{side(b)}</div>
      <div className="card-body pair-foot">
        <p className="small">{edge.note ?? (conflict ? 'These two cannot both be true as written.' : 'These say the same thing.')}</p>
        {questions.length > 0 && <p className="small">{conflict ? 'Asked' : 'Raised'}: {questions.map((q) => <span key={q.id}><span className="id">{q.id}</span> to the {roleOf(q)}{q.data.answer ? ' (answered)' : ''}. </span>)}</p>}
        {!conflict && <p className="small muted">To merge them, select both in Understand and choose Merge.</p>}
      </div>
    </article>
  );
}

// ---------- questions ----------
function messageFor(role: string, qs: Q[], project: string) {
  const lines = [`Questions for the ${role}`, `Project: ${project}`, '', `We are turning the requirements document into a delivery plan and need your answer${qs.length > 1 ? 's' : ''} on the following.`, ''];
  qs.forEach((q, i) => { lines.push(`${i + 1}. ${q.data.blocking ? '[Blocking] ' : ''}${q.data.question}`); lines.push(`   Why we ask: ${q.data.why}`); lines.push(''); });
  lines.push('A short reply to each is enough. Thank you.');
  return lines.join('\n');
}

function QuestionsByRole({ qs, raisedBy, reqs, projectName, onAnswer, onAccept, onReaddress, decideReason }: { qs: Q[]; raisedBy: Map<string, string[]>; reqs: Map<string, Req>; projectName: string; onAnswer: (q: Q, b: { answer: string }) => Promise<void>; onAccept: (q: Q, note: string) => Promise<void>; onReaddress: (q: Q, role: string) => Promise<void>; decideReason?: string }) {
  const roles = useMemo(() => {
    const m = new Map<string, Q[]>();
    for (const q of qs) m.set(roleOf(q), [...(m.get(roleOf(q)) ?? []), q]);
    return [...m.entries()].sort((a, b) => b[1].filter((q) => !q.data.answer).length - a[1].filter((q) => !q.data.answer).length);
  }, [qs]);
  const { key: projectKey = '' } = useParams();
  if (!qs.length) return <Empty icon="check" title="No questions" why="The quality checks found nothing that needs an answer from a person." />;
  const copy = async (role: string, list: Q[]) => {
    const text = messageFor(role, list.filter((q) => !q.data.answer), projectName);
    try { await navigator.clipboard.writeText(text); toast(`The message for the ${role} is on the clipboard.`, 'neutral'); }
    catch { toast('The clipboard is not available here. Select the message text and copy it by hand.', 'neutral'); }
  };
  return (
    <div className="stack" style={{ gap: 28 }}>
      <DraftAllBar projectKey={projectKey} disabledReason={decideReason} />
      {roles.map(([role, list]) => {
        const openN = list.filter((q) => !q.data.answer).length;
        return (
          <section key={role} className="role-group" aria-labelledby={`role-${role}`}>
            <div className="section-head">
              <h2 id={`role-${role}`}>Questions for the {role}</h2>
              <span className="muted small">{openN ? `${openN} open` : 'all answered'} · {list.length} in total</span>
              <span className="spacer" />
              {openN > 0 && <Button size="sm" icon="copy" onClick={() => copy(role, list)}>Copy message</Button>}
              {openN > 0 && <Button size="sm" icon="users" onClick={() => { window.location.hash = `#/p/${encodeURIComponent(projectKey)}/share?role=${encodeURIComponent(role)}`; }} aria-label={`Prepare one pack with everything for the ${role}`}>Prepare pack</Button>}
            </div>
            <ul className="list-plain stack" style={{ gap: 10 }}>
              {list.map((q) => <QuestionCard key={q.id} q={q} related={(raisedBy.get(q.id) ?? []).map((id) => reqs.get(id)).filter(Boolean) as Req[]} onAnswer={onAnswer} onAccept={onAccept} onReaddress={onReaddress} decideReason={decideReason} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function QuestionCard({ q, related, onAnswer, onAccept, onReaddress, decideReason }: { q: Q; related: Req[]; onAnswer: (q: Q, b: { answer: string }) => Promise<void>; onAccept: (q: Q, note: string) => Promise<void>; onReaddress: (q: Q, role: string) => Promise<void>; decideReason?: string }) {
  const [text, setText] = useState('');
  const [role, setRole] = useState<string | undefined>(undefined);
  const [stated, setStated] = useState('');
  const [choices, setChoices] = useState(false);
  const { key: projectKey = '' } = useParams();
  const [busy, setBusy] = useState(false);
  const isOpen = !q.data.answer;
  const run = async (b: { answer: string }) => { setBusy(true); await onAnswer(q, b); setBusy(false); setText(''); };
  const accept = async () => { setBusy(true); await onAccept(q, text); setBusy(false); setText(''); };
  return (
    <TraceTarget as="li" id={q.id} kind="question" title={q.data.question} className={`card question ${isOpen ? 'open' : 'answered'}`}>
      <div className="q-head">
        <span className="id">{q.id}</span>
        {isOpen && q.data.blocking && <Tag tone="amber">blocking</Tag>}
        {isOpen && !q.data.blocking && <Tag>not blocking</Tag>}
        {!isOpen && (q.assumption || q.data.acceptedAsAssumption ? <Tag tone="amber">accepted as an assumption</Tag> : <Tag tone="green">answered</Tag>)}
        <span className="spacer" />
        {related.map((r) => <span key={r.id} className="id" title={r.data.statement}>{r.id}</span>)}
        {!!q.derived?.parentRemoved?.length && <span className="parent-removed" title={`Removed: ${q.derived.parentRemoved.join(', ')}`}>requirement removed</span>}
        <RemoveButton ids={q.id} />
      </div>
      <p className="q-text">{q.data.question}</p>
      <p className="small muted">{q.data.why}</p>
      {q.derived?.addressedToNow && <p className="xsmall muted" style={{ margin: 0 }}>Re-addressed to the {q.derived.addressedToNow}{q.data.readdressedBy ? ` by ${q.data.readdressedBy}` : ''}; first addressed to the {q.data.addressedTo}.</p>}
      {q.derived?.roleNotInDocuments && (
        <div className="row small amber-text" style={{ gap: 6, flexWrap: 'wrap' }} data-no-trace>
          <span>This role is not named in the documents{q.derived.closestRole ? `; closest named role: ${q.derived.closestRole}${q.derived.closestRoleName ? ` (${q.derived.closestRoleName})` : ''}` : ''}.</span>
          {role === undefined
            ? <Button size="sm" onClick={() => setRole(q.derived?.closestRole ?? '')} disabledReason={decideReason}>Re-address</Button>
            : <>
                <input className="input" style={{ minWidth: 200 }} value={role} onChange={(e) => setRole(e.target.value)} aria-label={`Role to send ${q.id} to`} placeholder="Role, for example Executive Sponsor" />
                <Button size="sm" variant="primary" disabled={busy || !role.trim()} onClick={async () => { setBusy(true); await onReaddress(q, role.trim()); setBusy(false); setRole(undefined); }}>Send to this role</Button>
                <Button size="sm" onClick={() => setRole(undefined)}>Cancel</Button>
              </>}
        </div>
      )}
      {isOpen ? (
        <div className="q-answer" data-no-trace>
          <label className="sr-only" htmlFor={`ans-${q.id}`}>Answer to {q.id}</label>
          <textarea id={`ans-${q.id}`} className="textarea" rows={2} placeholder={decideReason ? decideReason : `Answer for the ${roleOf(q)}, paste their reply, or write what the team will assume`} value={text} onChange={(e) => setText(e.target.value)} disabled={!!decideReason} />
          <DraftSuggestion projectKey={projectKey} id={q.id} disabledReason={decideReason} onApprove={(t) => onAccept(q, t)} onEdit={(t) => setText(t)} />
          <div className="row">
            <span className="spacer" />
            <Button size="sm" onClick={accept} disabled={busy || !text.trim()} disabledReason={decideReason ?? (text.trim() ? undefined : 'Write what the team will assume first, for example "5% of records".')}
              title={`Go ahead on a working assumption: the text above is recorded as what is assumed. The question stays on record for the ${roleOf(q)} to confirm.`}>Accept as assumption</Button>
            <Button size="sm" variant="primary" onClick={() => run({ answer: text })} disabled={busy || !text.trim()} disabledReason={decideReason}>Save answer</Button>
          </div>
        </div>
      ) : (
        <div className="q-answered">
          <p className="small"><b>{q.derived?.answeredByName ?? (q.data.answeredBy === 'source-documents' ? 'From the source documents' : /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(q.data.answeredBy ?? '') ? 'A team member' : q.data.answeredBy ?? 'Answered')}:</b> {q.data.answer}</p>
          {q.derived?.noValueStated && <>
            <p className="small amber-text" style={{ margin: 0 }}>Accepted as an assumption with no value stated: say what the team assumes, or answer it.</p>
            <DraftSuggestion projectKey={projectKey} id={q.id} disabledReason={decideReason} onApprove={(t) => onAccept(q, t)} onEdit={(t) => setStated(t)} />
            {!decideReason && (choices
              ? <AssumptionChoices projectKey={projectKey} id={q.id} question={q.data.question} nothingStated onUse={(c) => setStated((t) => addChoice(t, c))} />
              : <span data-no-trace><Button size="sm" variant="ghost" onClick={() => setChoices(true)} aria-label={`Show what the requirements say for ${q.id}`}>Show what the requirements say now</Button></span>)}
            <div className="row" style={{ gap: 6, alignItems: 'flex-start' }} data-no-trace>
              <textarea className="textarea" rows={stated.includes('\n') || stated.length > 110 ? 3 : 1} style={{ flex: 1 }} value={stated} onChange={(e) => setStated(e.target.value)} placeholder={decideReason ?? 'What the team assumes, for example "5% of records"'} aria-label={`What is assumed for ${q.id}`} disabled={!!decideReason} />
              <Button size="sm" disabled={busy || !stated.trim()} disabledReason={decideReason} onClick={async () => { setBusy(true); await onAccept(q, stated); setBusy(false); setStated(''); }}>Record the assumption</Button>
            </div>
          </>}
        </div>
      )}
    </TraceTarget>
  );
}
