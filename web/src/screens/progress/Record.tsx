// Getting results in: upload report files, the watched folder, the POST endpoint (with a token for the
// roles allowed to see it) and a keyboard-fast grid for manual UAT results.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { GraphNode, TestData, ResultStatus } from '@shared/types.ts';
import { api, messageOf, type IngestInfo, type ManualEntry, type UploadOutcome } from '../../api/client.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { Button, Field, Kbd, Section, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { useTrace } from '../../store/trace.ts';
import { CommandBlock } from '../automation/CommandBlock.tsx';

const FORMATS = '.xml,.json';

export function UploadPanel({ projectKey, onDone }: { projectKey: string; onDone: () => void }) {
  const role = useRole();
  const [over, setOver] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<UploadOutcome[]>();
  const input = useRef<HTMLInputElement>(null);
  const allowed = can.decide(role);
  const add = (list: FileList | null) => { if (list) setFiles((f) => [...f, ...Array.from(list)].slice(0, 20)); setOut(undefined); };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); if (allowed) add(e.dataTransfer.files); };
  const send = async () => {
    setBusy(true);
    try {
      const r = await api.results.upload(projectKey, files, label.trim() || undefined);
      setOut(r.results); setFiles([]);
      const ok = r.results.filter((x) => x.ok).length;
      toast(ok ? `${plural(ok, 'file')} read. The dashboard now includes ${ok === 1 ? 'its' : 'their'} results.` : 'No file could be read. See the reasons beside each file.', ok ? 'green' : 'red');
      if (ok) onDone();
    } catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <div className={`dropzone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
        <span className="glyph"><Icon name="upload" /></span>
        <div className="grow">
          <b>Drop JUnit XML, Playwright JSON or Cucumber JSON reports</b>
          <p className="small muted">Several files at once is fine; each becomes one run. Results are matched to test cases by the TC id in the test name or tag.</p>
        </div>
        <Button onClick={() => input.current?.click()} disabledReason={allowed ? undefined : whyNot.decide(role)}>Choose files</Button>
        <input ref={input} type="file" multiple accept={FORMATS} hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      </div>
      {files.length > 0 && (
        <div className="card card-pad stack">
          <ul className="list-plain upl-files">
            {files.map((f, i) => (
              <li key={i} className="row"><Icon name="file" size={14} /><span className="ellipsis">{f.name}</span><span className="xsmall muted num">{Math.max(1, Math.round(f.size / 1024))} KB</span>
                <Button size="sm" variant="ghost" icon="close" iconOnly aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, k) => k !== i))} /></li>
            ))}
          </ul>
          <div className="row wrap">
            <Field label="Run label (optional)" htmlFor="upl-label"><input id="upl-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="For example: Nightly regression, 12 December" /></Field>
            <span className="spacer" />
            <Button variant="primary" icon="upload" onClick={() => void send()} disabled={busy}>Read {plural(files.length, 'file')}</Button>
          </div>
        </div>
      )}
      {out && (
        <ul className="list-plain upl-out" aria-label="What was read">
          {out.map((o) => (
            <li key={o.file} className={`row ${o.ok ? 'ok' : 'bad'}`}>
              <Icon name={o.ok ? 'check' : 'alert'} size={14} />
              <span className="ellipsis"><b>{o.file}</b>{' '}{o.ok && o.run ? `became run "${o.run.label}": ${o.run.passed} passed, ${o.run.failed} failed, ${o.run.unmatched} not matched to a test case.` : o.error}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function IngestPanel({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const [info, setInfo] = useState<IngestInfo>();
  const [err, setErr] = useState<string>();
  const [base, setBase] = useState<string>();
  const allowed = can.edit(role);
  useEffect(() => {
    void api.system.get().then((s) => setBase(s.lan[0] ?? s.local ?? location.origin), () => setBase(location.origin));
    if (!allowed) return;
    api.results.ingestInfo(projectKey).then(setInfo, (e) => setErr(messageOf(e)));
  }, [projectKey, allowed]);
  const [issuing, setIssuing] = useState(false);
  const issue = async () => {
    setIssuing(true);
    try { setInfo(await api.results.issueToken(projectKey)); toast('Token issued. Copy it now: it is shown only this once.', 'amber'); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setIssuing(false); }
  };
  const rotate = async () => {
    try { setInfo(await api.results.rotateToken(projectKey)); toast('A new token was issued. The old one stops working now; update any pipeline that used it.', 'amber'); }
    catch (e) { toast(messageOf(e), 'red'); }
  };
  if (!allowed) return <p className="small muted">The upload address and its token are shown to authors and admins. {whyNot.edit(role)}</p>;
  if (err) return <ErrorState compact message={err} />;
  if (!info || !base) return <Loading lines={3} />;
  const url = `${base}${info.url}`;
  // Opening this page never issues a token: a person asks for the first one with the button.
  if (!info.token && !info.tokenSet) {
    return (
      <div className="stack">
        <p className="small muted">This project has no upload token yet. Pipelines and the generated project's report:push script need one to send results to <code className="num">POST {url}</code>.</p>
        <div className="row">
          <Button icon="key" onClick={() => void issue()} disabled={issuing}>{issuing ? 'Issuing' : 'Issue upload token'}</Button>
          <span className="small muted">The token is shown only once, right after you issue it, so have your pipeline's secret store ready.</span>
        </div>
        <dl className="dl">
          <dt>Watched folder</dt><dd><code className="num">{info.inbox}</code><span className="xsmall muted"> Files saved here are read within a minute and then moved to a done folder. Issuing the token creates this folder.</span></dd>
          <dt>Formats</dt><dd>{info.formats.join(', ')}, up to {Math.round(info.maxBytes / 1048576)} MB a file</dd>
        </dl>
      </div>
    );
  }
  // the token is shown only in the answer that issued it: only a hash is kept, so later visits show a stand-in
  const token = info.token ?? '<your token>';
  return (
    <div className="stack">
      {info.token
        ? <p className="small amber-text" role="note">Copy this token now and keep it in your pipeline's secret store. It is shown only this once; Document Forge keeps only a fingerprint of it.</p>
        : <p className="small muted">A token was issued earlier and is not shown again, because only a fingerprint of it is kept. If nobody has it any more, an admin can issue a new one with Rotate token.</p>}
      <dl className="dl">
        <dt>Watched folder</dt><dd><code className="num">{info.inbox}</code><span className="xsmall muted"> Files saved here are read within a minute and then moved to a done folder.</span></dd>
        <dt>Endpoint</dt><dd><code className="num">POST {url}</code></dd>
        <dt>Header</dt><dd><code className="num">{info.header}: {token}</code></dd>
        <dt>Formats</dt><dd>{info.formats.join(', ')}, up to {Math.round(info.maxBytes / 1048576)} MB a file</dd>
      </dl>
      <CommandBlock label="Send a report from PowerShell" text={`Invoke-RestMethod -Method Post -Uri "${url}?label=Nightly%20regression" \`\n  -Headers @{ "${info.header}" = "${token}" } \`\n  -InFile results\\junit.xml -ContentType "application/xml"`} />
      <CommandBlock lang="curl" label="Send a report with curl" text={`curl -X POST "${url}?label=Nightly%20regression" \\\n  -H "${info.header}: ${token}" \\\n  -H "content-type: application/json" \\\n  --data-binary @results/playwright.json`} />
      <div className="row">
        <p className="xsmall muted">Anyone with this token can add results to {projectKey}. Rotate it if it was shared by mistake.</p>
        <span className="spacer" />
        <Button size="sm" icon="refresh" onClick={() => void rotate()} disabledReason={can.admin(role) ? undefined : 'Only an admin can issue a new token.'}>Rotate token</Button>
      </div>
    </div>
  );
}

type Mark = Exclude<ResultStatus, 'flaky' | 'skipped'>;
const KEYS: Record<string, Mark> = { p: 'passed', f: 'failed', b: 'blocked' };

/** Keyboard-fast entry of manual UAT results: P pass, F fail, B blocked (asks for a note). */
export function ManualGrid({ projectKey, onSaved }: { projectKey: string; onSaved: () => void }) {
  const role = useRole();
  const [tests, setTests] = useState<GraphNode<TestData>[]>();
  const [err, setErr] = useState<string>();
  const [marks, setMarks] = useState<Record<string, { status: Mark; note?: string }>>({});
  const [label, setLabel] = useState(() => `UAT session, ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`);
  const [noteFor, setNoteFor] = useState<string>();
  const [saving, setSaving] = useState(false);
  const rows = useRef<Map<string, HTMLElement>>(new Map());
  const allowed = can.decide(role);
  const load = useCallback(() => {
    api.graph.nodes<TestData>(projectKey, { kind: 'test' }).then((n) => setTests(n.filter((t) => t.status !== 'retired' && (t.data.uat || t.data.automation === 'manual')).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))), (e) => setErr(messageOf(e)));
  }, [projectKey]);
  useEffect(load, [load]);
  const list = useMemo(() => tests ?? [], [tests]);
  const set = (id: string, status: Mark) => {
    setMarks((m) => ({ ...m, [id]: { status, note: status === 'blocked' ? m[id]?.note : undefined } }));
    if (status === 'blocked') setNoteFor(id);
    else { setNoteFor(undefined); move(id, 1); }
  };
  const move = (id: string, d: number) => { const i = list.findIndex((t) => t.id === id); const next = list[i + d]; if (next) rows.current.get(next.id)?.focus(); };
  const onKey = (e: KeyboardEvent<HTMLElement>, id: string) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (KEYS[k] && allowed) { e.preventDefault(); e.stopPropagation(); set(id, KEYS[k]); }
    else if (k === 'backspace' || k === 'delete') { e.preventDefault(); setMarks((m) => { const n = { ...m }; delete n[id]; return n; }); }
    else if (k === 'arrowdown') { e.preventDefault(); move(id, 1); }
    else if (k === 'arrowup') { e.preventDefault(); move(id, -1); }
  };
  const entries = Object.entries(marks);
  const missingNote = entries.find(([, v]) => v.status === 'blocked' && !v.note?.trim());
  const save = async () => {
    setSaving(true);
    try {
      const results: ManualEntry[] = entries.map(([testId, v]) => ({ testId, status: v.status, note: v.note?.trim() || undefined }));
      const run = await api.results.manual(projectKey, { label: label.trim() || undefined, results });
      toast(`Saved "${run.label}": ${run.passed} passed, ${run.failed} failed, ${run.blocked} blocked.`, 'green');
      setMarks({}); onSaved();
    } catch (e) { toast(messageOf(e), 'red'); }
    finally { setSaving(false); }
  };
  if (err) return <ErrorState compact message={err} onRetry={load} />;
  if (!tests) return <Loading lines={5} />;
  if (!list.length) return <Empty icon="check" title="No manual or UAT tests" why="Test cases flagged for UAT, or marked manual, are listed here for recording results by hand." />;
  const count = (s: Mark) => entries.filter(([, v]) => v.status === s).length;
  return (
    <div className="stack">
      <div className="row wrap manual-head">
        <Field label="Run label" htmlFor="uat-label"><input id="uat-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        <p className="small muted manual-keys"><Kbd>P</Kbd> pass <Kbd>F</Kbd> fail <Kbd>B</Kbd> blocked, with a note <Kbd>↑</Kbd><Kbd>↓</Kbd> move <Kbd>Del</Kbd> clear</p>
      </div>
      {!allowed && <p className="small muted">{whyNot.decide(role)}</p>}
      <div className="manual-grid" role="grid" aria-label="Manual and UAT results" aria-rowcount={list.length}>
        {list.map((t) => {
          const m = marks[t.id];
          return (
            <div key={t.id} role="row" className={`mrow${m ? ` m-${m.status}` : ''}`}>
              <div role="gridcell" className="mcell" tabIndex={0} ref={(el) => { if (el) rows.current.set(t.id, el); }} onKeyDown={(e) => onKey(e, t.id)}
                aria-label={`${t.id} ${t.title}: ${m ? m.status : 'not recorded'}`}>
                <span className="mtitle" data-trace-id={t.id} onClick={() => void useTrace.getState().select(t.id, { kind: 'test', title: t.title }, { open: true })}><span className="id">{t.id}</span> {t.title}</span>
                <span className="mbtns" role="group" aria-label={`Result for ${t.id}`}>
                  {(['passed', 'failed', 'blocked'] as Mark[]).map((s) => (
                    <button key={s} type="button" tabIndex={-1} className={`mbtn ${s}${m?.status === s ? ' on' : ''}`} aria-pressed={m?.status === s} disabled={!allowed} onClick={() => set(t.id, s)}>{s === 'passed' ? 'Pass' : s === 'failed' ? 'Fail' : 'Blocked'}</button>
                  ))}
                </span>
              </div>
              {m?.status === 'blocked' && (
                <div role="gridcell" className="mnote">
                  <input className="input sm" aria-label={`What is blocking ${t.id}`} placeholder="What is blocking it? (required)" value={m.note ?? ''} autoFocus={noteFor === t.id}
                    onChange={(e) => setMarks((x) => ({ ...x, [t.id]: { status: 'blocked', note: e.target.value } }))}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); rows.current.get(t.id)?.focus(); if (e.key === 'Enter') move(t.id, 1); } }} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="row manual-foot">
        <span className="small">{entries.length ? `${count('passed')} pass, ${count('failed')} fail, ${count('blocked')} blocked of ${list.length}` : `${list.length} tests to record`}</span>
        <span className="spacer" />
        {missingNote && <span className="xsmall err">{missingNote[0]} is blocked without a note.</span>}
        <Button variant="primary" onClick={() => void save()} disabled={!entries.length || !!missingNote || saving} disabledReason={allowed ? undefined : whyNot.decide(role)}>Save {plural(entries.length, 'result')} as a run</Button>
      </div>
    </div>
  );
}

export function RecordTab({ projectKey, onChanged }: { projectKey: string; onChanged: () => void }) {
  return (
    <>
      <Section title="Upload reports"><UploadPanel projectKey={projectKey} onDone={onChanged} /></Section>
      <Section title="Manual and UAT results" aside={<span className="muted small">For tests a person runs. Results land as one run with the label you give.</span>}><ManualGrid projectKey={projectKey} onSaved={onChanged} /></Section>
      <Section title="Automatic delivery" aside={<span className="muted small">For pipelines and the generated project's report:push script.</span>}><IngestPanel projectKey={projectKey} /></Section>
    </>
  );
}
