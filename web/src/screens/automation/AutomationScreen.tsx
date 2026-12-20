// Stage 10, Automation: the generated test project, honestly labelled. A header says how much runs today
// and what is missing; a file tree marks each file's completeness; a read-only viewer shows the code with
// what a person must supply and the test cases it covers; "Run it" gives the commands, and results come
// back into Test progress.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { MOCK, api, messageOf, type AutomationFileBody, type AutomationManifest, type AutomationManifestFile, type AutomationMark, type IngestInfo } from '../../api/client.ts';
import { can, useRole } from '../../store/session.ts';
import { toast, useUi } from '../../store/ui.ts';
import { useScreenAction, SHORTCUTS } from '../../shell/keyboard.ts';
import { Button, PageHead, Section, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import { CommandBlock, addShortcutGroup } from './CommandBlock.tsx';
import { TREE_DEFAULT, clampTreeWidth, splitMiddle } from './layout.ts';
import '../../styles/screens-automation.css';

addShortcutGroup(SHORTCUTS, 'Automation', [
  { keys: ['↑', '↓'], does: 'In the file tree: move between files' },
  { keys: ['Enter'], does: 'In the file tree: open the file' },
  { keys: ['←', '→'], does: 'Resize the file list, when its edge has focus' },
]);

const TREE_KEY = 'forge.autoTreeWidth';
const readTreeW = () => { try { const v = Number(localStorage.getItem(TREE_KEY)); return Number.isFinite(v) && v > 0 ? v : TREE_DEFAULT; } catch { return TREE_DEFAULT; } };

/** A name cut in the middle when it does not fit; the start and the extension stay readable. */
function MidName({ text, tail }: { text: string; tail?: number }) {
  const p = splitMiddle(text, tail);
  return <span className="midname"><span className="mh">{p.head}</span>{p.tail && <span className="mt">{p.tail}</span>}</span>;
}

type Filter = 'all' | AutomationMark;
const MARK_WORD: Record<AutomationMark, string> = { complete: 'Complete', 'needs-endpoint': 'Needs an endpoint', 'needs-selector': 'Needs a selector', 'needs-sample-file': 'Needs a sample file', 'needs-confirmed-value': 'Needs a confirmed value', support: 'Support file' };

export default function AutomationScreen() {
  const { key = '' } = useParams();
  const [man, setMan] = useState<AutomationManifest>();
  const [err, setErr] = useState<string>();
  const [path, setPath] = useState<string>();
  const [filter, setFilter] = useState<Filter>('all');

  useEffect(() => {
    const ui = useUi.getState(); const wasFolded = ui.sourceFolded;
    if (!wasFolded) ui.toggleSource(false);
    return () => { if (!wasFolded) useUi.getState().toggleSource(true); };
  }, []);

  const load = useCallback(async () => {
    try { setErr(undefined); const m = await api.automation.manifest(key); setMan(m); setPath((p) => p ?? m.files.find((f) => f.path.startsWith('tests/') && f.completeness !== 'complete')?.path ?? m.files[0]?.path); }
    catch (e) { setErr(messageOf(e)); }
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  const download = useCallback(() => {
    if (MOCK) { toast('The mock server cannot build a zip. With the real server this downloads the whole project.', 'amber'); return; }
    const a = document.createElement('a'); a.href = api.automation.downloadUrl(key); a.download = ''; document.body.appendChild(a); a.click(); a.remove();
  }, [key]);
  useScreenAction('automation.download', 'Download the automation project (.zip)', download);

  if (err) return <ErrorState message={err} onRetry={() => void load()} />;
  if (!man) return <Loading variant="page" label="Loading the generated project" />;
  if (!man.files.length) return <Empty icon="file" title="No project generated yet" why="Approve the test cases stage and the automation project is generated from them." />;

  const c = man.counts;
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  return (
    <div className="automation-screen">
      <PageHead eyebrow="Stage 10 · Automation" title="Automation"
        lede={<>A Playwright and Cucumber project generated from the approved test cases, in <code className="num">{man.folder}</code>. Runnable tests run as they are; the rest say exactly what a person has to supply.</>}
        actions={<Button variant="primary" icon="file" onClick={download}>Download project (.zip)</Button>} />
      <Honest counts={c} total={total} filter={filter} onFilter={setFilter} />
      <Split>
        <FileTree files={man.files} current={path} onOpen={setPath} filter={filter} />
        <Viewer projectKey={key} path={path} man={man} />
      </Split>
      <RunIt projectKey={key} folder={man.folder} />
    </div>
  );
}

/** The file list and the code side by side, with a divider that can be dragged or moved with the arrow keys. */
function Split({ children }: { children: [ReactNode, ReactNode] }) {
  const host = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(readTreeW);
  const set = (v: number) => { const c = clampTreeWidth(v, host.current?.clientWidth ?? 1200); setW(c); try { localStorage.setItem(TREE_KEY, String(c)); } catch { /* private mode */ } };
  const startDrag = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX; const w0 = (host.current?.firstElementChild as HTMLElement | null)?.offsetWidth ?? w;
    const app = document.querySelector('.app'); app?.classList.add('resizing');
    const move = (ev: PointerEvent) => set(w0 + ev.clientX - x0);
    const up = () => { app?.classList.remove('resizing'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const shown = () => (host.current?.firstElementChild as HTMLElement | null)?.offsetWidth ?? w;
  const onKey = (e: RKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 96 : 32;
    if (e.key === 'ArrowLeft') { e.preventDefault(); set(shown() - step); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); set(shown() + step); }
    else if (e.key === 'Home') { e.preventDefault(); set(0); }
    else if (e.key === 'End') { e.preventDefault(); set(10000); }
  };
  return (
    <div className="auto-split" ref={host} style={{ ['--tree-w' as string]: `${w}px` }}>
      {children[0]}
      <div className="auto-divider" role="separator" aria-orientation="vertical" tabIndex={0} aria-label="Resize the file list"
        aria-valuenow={w} aria-valuemin={200} aria-valuemax={host.current ? Math.max(200, host.current.clientWidth - 480) : 720}
        title="Drag, or use the Left and Right arrows, to resize the file list. Double-click for the default width."
        onPointerDown={startDrag} onKeyDown={onKey} onDoubleClick={() => set(TREE_DEFAULT)}><span aria-hidden="true" /></div>
      {children[1]}
    </div>
  );
}

function Honest({ counts, total, filter, onFilter }: { counts: Record<string, number>; total: number; filter: Filter; onFilter: (f: Filter) => void }) {
  const parts: { k: Filter; n: number; text: string; cls: string }[] = [
    { k: 'complete', n: counts.complete ?? 0, text: 'complete and runnable', cls: 'm-complete' },
    { k: 'needs-endpoint', n: counts['needs-endpoint'] ?? 0, text: (counts['needs-endpoint'] ?? 0) === 1 ? 'needs an endpoint' : 'need an endpoint', cls: 'm-needs' },
    { k: 'needs-selector', n: counts['needs-selector'] ?? 0, text: (counts['needs-selector'] ?? 0) === 1 ? 'needs a selector' : 'need a selector', cls: 'm-needs' },
    { k: 'needs-sample-file', n: counts['needs-sample-file'] ?? 0, text: (counts['needs-sample-file'] ?? 0) === 1 ? 'needs a sample file' : 'need a sample file', cls: 'm-needs' },
    { k: 'needs-confirmed-value', n: counts['needs-confirmed-value'] ?? 0, text: (counts['needs-confirmed-value'] ?? 0) === 1 ? 'needs a confirmed value' : 'need a confirmed value', cls: 'm-needs' },
    { k: 'all', n: counts.manual ?? 0, text: 'manual', cls: 'm-manual' },
  ];
  const shown = parts.filter((p) => p.n > 0);
  return (
    <section className="honest" aria-label="How much of the automation runs today">
      <p className="honest-line">
        {shown.map((p, i) => (
          <span key={p.text}>
            {i > 0 && (i === shown.length - 1 ? ' and ' : ', ')}
            {p.cls === 'm-manual'
              ? <span className={`hn ${p.cls}`}><b className="num">{p.n}</b> {p.text}</span>
              : <button type="button" className={`hn ${p.cls}${filter === p.k ? ' on' : ''}`} aria-pressed={filter === p.k} onClick={() => onFilter(filter === p.k ? 'all' : p.k)}><b className="num">{p.n}</b> {p.text}</button>}
          </span>
        ))}.
      </p>
      <div className="honest-bar" aria-hidden="true">
        {parts.filter((p) => p.n).map((p) => <span key={p.text} className={p.cls} style={{ flexGrow: p.n / Math.max(1, total) }} />)}
      </div>
      <p className="small muted">Counted per test case, {total} in all. A test counts as complete only when it checks the rule its title names and asserts the outcome its expected result states; the others are skipped with the reason written in the test. Manual tests are run by a person and recorded in Test progress. Select a count to show only those files.</p>
    </section>
  );
}

interface Node { name: string; path: string; file?: AutomationManifestFile; kids: Node[] }
function buildTree(files: AutomationManifestFile[]): Node {
  const root: Node = { name: '', path: '', kids: [] };
  for (const f of files) {
    const parts = f.path.split('/'); let cur = root;
    parts.forEach((p, i) => {
      const at = parts.slice(0, i + 1).join('/');
      let n = cur.kids.find((k) => k.name === p);
      if (!n) { n = { name: p, path: at, kids: [], file: i === parts.length - 1 ? f : undefined }; cur.kids.push(n); }
      cur = n;
    });
  }
  const sort = (n: Node) => { n.kids.sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name, 'en', { numeric: true })); n.kids.forEach(sort); };
  sort(root);
  return root;
}
const markCls = (m: AutomationMark) => (m === 'complete' ? 'complete' : m === 'support' ? 'support' : 'needs');

function FileTree({ files, current, onOpen, filter }: { files: AutomationManifestFile[]; current?: string; onOpen: (p: string) => void; filter: Filter }) {
  const shown = filter === 'all' ? files : files.filter((f) => f.completeness === filter);
  const tree = useMemo(() => buildTree(shown), [shown]);
  const order = useMemo(() => shown.map((f) => f.path), [shown]);
  const onKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const btns = [...(e.currentTarget.querySelectorAll('button[data-file]') as NodeListOf<HTMLButtonElement>)];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    btns[Math.max(0, Math.min(btns.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };
  const render = (n: Node, depth: number): ReactNode => n.file ? (
    <li key={n.path}>
      <button type="button" data-file className={`tf${current === n.path ? ' on' : ''}`} style={{ paddingLeft: 10 + depth * 14 }} onClick={() => onOpen(n.path)} aria-current={current === n.path ? 'true' : undefined} title={`${n.path}: ${MARK_WORD[n.file.completeness]}`}>
        <span className={`fmark ${markCls(n.file.completeness)}`} aria-hidden="true" />
        <MidName text={n.name} />
        <span className="sr-only">, {MARK_WORD[n.file.completeness]}</span>
      </button>
    </li>
  ) : (
    <li key={n.path || 'root'}>
      {n.path && <div className="tdir" style={{ paddingLeft: 10 + depth * 14 }} title={n.path}><Icon name="chevronDown" size={12} /><MidName text={n.name} /></div>}
      <ul className="list-plain">{n.kids.map((k) => render(k, n.path ? depth + 1 : depth))}</ul>
    </li>
  );
  return (
    <nav className="ftree card" aria-label="Generated files" onKeyDown={onKey}>
      <div className="ftree-head"><span className="eyebrow">{plural(order.length, 'file')}</span></div>
      <ul className="list-plain ftree-body">{render(tree, 0)}</ul>
      <div className="ftree-legend xsmall muted"><span><i className="fmark complete" />complete</span><span><i className="fmark needs" />needs something</span><span><i className="fmark support" />support</span></div>
    </nav>
  );
}

// ---------- the code viewer with light, home-made tinting ----------
const KW = new Set(['import', 'from', 'export', 'const', 'let', 'var', 'function', 'return', 'async', 'await', 'new', 'class', 'readonly', 'private', 'if', 'else', 'for', 'of', 'in', 'throw', 'type', 'interface', 'extends', 'true', 'false', 'null', 'undefined', 'Feature', 'Scenario', 'Background', 'Given', 'When', 'Then', 'And', 'But', 'name', 'on', 'jobs', 'steps', 'run', 'uses', 'with', 'env']);
type Tok = { t: string; c?: string };
function tokenize(line: string, lang: string): Tok[] {
  if (lang === 'md') return [{ t: line, c: /^#/.test(line) ? 'tk-kw' : undefined }];
  const out: Tok[] = [];
  const commentAt = lang === 'feature' || lang === 'yml' ? line.search(/(^|\s)#/) : line.search(/\/\//);
  const re = /('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|@[\w-]+|\b\d+(?:\.\d+)?\b|[A-Za-z_$][\w$]*|\s+|.)/g;
  const code = commentAt >= 0 ? line.slice(0, commentAt) : line;
  for (const m of code.matchAll(re)) {
    const t = m[0];
    if (/^['"`]/.test(t)) out.push({ t, c: 'tk-str' });
    else if (/^@/.test(t)) out.push({ t, c: 'tk-tag' });
    else if (/^\d/.test(t)) out.push({ t, c: 'tk-num' });
    else if (KW.has(t)) out.push({ t, c: 'tk-kw' });
    else out.push({ t });
  }
  if (commentAt >= 0) out.push({ t: line.slice(commentAt), c: 'tk-com' });
  return out;
}
const langOf = (p: string) => (p.endsWith('.feature') ? 'feature' : p.endsWith('.yml') || p.endsWith('.yaml') ? 'yml' : p.endsWith('.md') ? 'md' : p.endsWith('.json') ? 'json' : 'ts');

function Viewer({ projectKey, path, man }: { projectKey: string; path?: string; man: AutomationManifest }) {
  const [file, setFile] = useState<AutomationFileBody>();
  const [err, setErr] = useState<string>();
  useEffect(() => {
    if (!path) return;
    setFile(undefined); setErr(undefined);
    api.automation.file(projectKey, path).then(setFile, (e) => setErr(messageOf(e)));
  }, [projectKey, path]);
  const meta = man.files.find((f) => f.path === path);
  const tests = (file?.testIds ?? meta?.testIds ?? []).map((id) => man.tests.find((t) => t.testId === id)).filter(Boolean) as AutomationManifest['tests'];
  const lines = useMemo(() => (file?.content ?? '').replace(/\n$/, '').split('\n'), [file]);
  const lang = langOf(path ?? '');
  if (!path) return <div className="viewer card"><Empty icon="file" title="Pick a file" why="Choose a file in the tree to read it here." /></div>;
  return (
    <section className="viewer card" aria-label={`File ${path}`}>
      <header className="viewer-head">
        <span className={`fmark ${meta ? markCls(meta.completeness) : 'support'}`} aria-hidden="true" />
        <code className="viewer-path" title={path}><MidName text={path} tail={Math.min(28, Math.max(12, (path.split('/').pop() ?? '').length))} /></code>
        {meta && <span className={`mword ${markCls(meta.completeness)}`}>{MARK_WORD[meta.completeness]}</span>}
        <span className="spacer" />
        {meta && <span className="xsmall muted num">{meta.bytes.toLocaleString('en-US')} bytes</span>}
      </header>
      {meta && (
        <div className={`supply ${markCls(meta.completeness)}`}>
          <b>{meta.completeness === 'complete' ? 'Runs as generated.' : meta.completeness === 'support' ? 'Support file.' : 'A person must supply:'}</b> {meta.completeness === 'complete' ? meta.note.replace(/^Runs as generated\.?\s*/, '') : meta.note}
        </div>
      )}
      {tests.length > 0 && (
        <div className="viewer-tests">
          <span className="eyebrow">Covers</span>
          {tests.slice(0, 12).map((t) => (
            <TraceTarget key={t.testId} id={t.testId} kind="test" title={t.title} as="span" className="vt">
              <span className="id">{t.testId}</span> <span className="ellipsis">{t.title}</span>
            </TraceTarget>
          ))}
          {tests.length > 12 && <span className="xsmall muted">and {tests.length - 12} more</span>}
        </div>
      )}
      {err && <ErrorState compact message={err} />}
      {!file && !err && <Loading lines={10} />}
      {file && (
        <div className="code" role="region" aria-label="File contents, read only" tabIndex={0}>
          <table><tbody>
            {lines.map((l, i) => (
              <tr key={i}><td className="ln" aria-hidden="true">{i + 1}</td><td className="lc">{tokenize(l, lang).map((t, k) => t.c ? <span key={k} className={t.c}>{t.t}</span> : t.t)}{l === '' && ' '}</td></tr>
            ))}
          </tbody></table>
        </div>
      )}
    </section>
  );
}

function RunIt({ projectKey, folder }: { projectKey: string; folder: string }) {
  const role = useRole();
  const nav = useNavigate();
  const [info, setInfo] = useState<IngestInfo>();
  const [base, setBase] = useState<string>();
  const allowed = can.edit(role);
  useEffect(() => {
    void api.system.get().then((s) => setBase(s.lan[0] ?? s.local ?? location.origin), () => setBase(location.origin));
    if (allowed) api.results.ingestInfo(projectKey).then(setInfo, () => setInfo(undefined));
  }, [projectKey, allowed]);
  const url = base ?? 'http://<forge-host>:4850';
  const token = allowed ? info?.token ?? '<token>' : '<token from an author or admin>';
  return (
    <Section title="Run it" aside={<span className="muted small">Windows PowerShell, from the folder you downloaded the zip to.</span>}>
      <div className="runit">
        <ol className="run-steps">
          <li><CommandBlock label="1. Unpack the project and install its packages" text={`Expand-Archive .\\${folder}.zip -DestinationPath .\\${folder}\ncd .\\${folder}\nnpm install\nnpx playwright install chromium`} /></li>
          <li><CommandBlock label="2. Run the tests that are complete" text={`npx playwright test\nnpx cucumber-js`} /></li>
          <li>
            <CommandBlock label="3. Send the results back to Document Forge" text={`$env:FORGE_URL = '${url}'\n$env:FORGE_TOKEN = '${token}'\nnpm run report:push`} />
            {!allowed && <p className="xsmall muted">The token is shown to authors and admins. Ask one of them for it, or let them run step 3.</p>}
          </li>
        </ol>
        <div className="next card card-pad">
          <h3>What happens next</h3>
          <p className="small">Each report lands in <b>Test progress</b> as a run. Results are matched to test cases by their TC id, the readiness verdict is worked out again, and failures can be raised as defects from there.</p>
          <p className="small muted">Scenarios tagged <code>@pending</code> are skipped by default. Once you have supplied what they need, run them with <code>npx cucumber-js -p pending</code>.</p>
          <Button size="sm" icon="arrowRight" onClick={() => nav(`/p/${projectKey}/progress`)}>Open Test progress</Button>
        </div>
      </div>
    </Section>
  );
}
