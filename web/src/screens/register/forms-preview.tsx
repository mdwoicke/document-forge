// The feature form on screen: the same model, the same headings and blocks as the Word file (both come from
// server/src/reqregister/form-model.ts). Every piece of text is rendered as text (React escapes it), and the requirement
// keeps its line breaks, tabs and spaces with white-space: pre-wrap. A feature with many rows shows them a page at a time.
import { useState } from 'react';
import { Button } from '../../components/primitives.tsx';
import { PREVIEW_ROWS_PAGE, type FeatureForm, type FormBlock, type FormSection } from './forms-logic.ts';

function Lines({ lines, className = 'forms-verbatim' }: { lines: string[]; className?: string }) {
  return <div className={className}>{lines.join('\n')}</div>;
}

function Requirements({ b, formId }: { b: Extract<FormBlock, { id: 'requirements' }>; formId: string }) {
  const [shown, setShown] = useState(PREVIEW_ROWS_PAGE);
  if (!b.rows.length) return <p className="muted">No requirements are linked to this feature yet.</p>;
  const rows = b.rows.slice(0, shown);
  return (
    <>
      <div className="forms-table-wrap">
        <table className="table forms-req-table" aria-label={`Requirements of ${formId}, word for word`}>
          <thead><tr>{b.columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-row={r.id}>
                <th scope="row" className="mono">{r.id}{r.excluded && <span className="forms-sub">Left out of Jira by a decision on Rows.</span>}{r.solutionNote && <span className="forms-sub" data-testid="forms-not-dev">{r.solutionNote}</span>}</th>
                <td>{r.where}</td>
                <td>{r.source || <span className="muted">Not stated</span>}</td>
                <td>{r.capability}</td>
                <td><Lines lines={r.paragraphs} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {b.rows.length > shown && (
        <div className="row wrap forms-more">
          <span className="muted small">Showing {shown} of {b.rows.length} requirements. The Word file holds all of them.</span>
          <Button size="sm" onClick={() => setShown((n) => n + PREVIEW_ROWS_PAGE)}>Show {Math.min(PREVIEW_ROWS_PAGE, b.rows.length - shown)} more</Button>
        </div>
      )}
    </>
  );
}

/** "Show N more" under a list that is cut at PREVIEW_ROWS_PAGE; the Word file always holds every item. */
function More({ shown, total, what, onMore }: { shown: number; total: number; what: string; onMore: () => void }) {
  if (total <= shown) return null;
  return (
    <div className="row wrap forms-more">
      <span className="muted small">Showing {shown} of {total} {what}. The Word file holds all of them.</span>
      <Button size="sm" onClick={onMore}>Show {Math.min(PREVIEW_ROWS_PAGE, total - shown)} more</Button>
    </div>
  );
}

/**
 * Wave 2 (Register > Flows): the flow files of the cited flows, named (the picture is not drawn), and the tech-dev
 * callouts a person linked to this feature, as typed in the flow file. Text only, as the Word file prints them. The
 * fields are optional: a form made before the Flows tab existed, or the offline preview, has none of them.
 */
function Callouts({ b }: { b: Extract<FormBlock, { id: 'process' }> }) {
  const [shown, setShown] = useState(PREVIEW_ROWS_PAGE);
  const files = b.flowFiles ?? [];
  const callouts = b.callouts ?? [];
  return (
    <div data-testid="forms-preview-callouts">
      {files.map((f, i) => <p key={i} className="forms-text">Flow file for {f.flowName}: {f.fileName}</p>)}
      <p><strong>Tech-dev callouts this feature covers</strong></p>
      {callouts.length ? (
        <div className="forms-table-wrap">
          <table className="table" aria-label="Tech-dev callouts this feature covers">
            <thead><tr><th scope="col">Flow</th><th scope="col">Reference</th><th scope="col">Callout text</th></tr></thead>
            <tbody>
              {callouts.slice(0, shown).map((c, i) => (
                <tr key={i} data-callout={c.ref}>
                  <td className="forms-text">{c.flowName}</td>
                  <td>{c.ref ? <span className="mono">{c.ref}</span> : <em className="muted">No reference</em>}</td>
                  <td className="forms-text">{c.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <More shown={shown} total={callouts.length} what="callouts" onMore={() => setShown((n) => n + PREVIEW_ROWS_PAGE)} />
        </div>
      ) : <p><em className="muted">{b.calloutsNote ?? 'No tech-dev callout is linked to this feature yet.'}</em></p>}
    </div>
  );
}

function Block({ b, formId }: { b: FormBlock; formId: string }) {
  // one cap per block (a block is one list); the requirements table keeps its own
  const [shown, setShown] = useState(PREVIEW_ROWS_PAGE);
  const more = () => setShown((n) => n + PREVIEW_ROWS_PAGE);
  switch (b.id) {
    case 'summary':
      return <dl className="forms-facts">{b.facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd><Lines lines={f.value.split('\n')} className="forms-text" /></dd></div>)}</dl>;
    case 'requirements':
      return <Requirements b={b} formId={formId} />;
    case 'process':
      return (
        <>
          <p className="muted">{b.note}</p>
          {b.flows.length ? (
            <div className="forms-table-wrap">
              <table className="table" aria-label="Flows the rows cite">
                <thead><tr><th scope="col">Cited in the register</th><th scope="col">Flow Inventory entry</th><th scope="col">Rows</th></tr></thead>
                <tbody>
                  {b.flows.map((f) => (
                    <tr key={f.cited} className={f.inInventory ? undefined : 'forms-missing'}>
                      <td className="forms-text">{f.cited}</td>
                      <td>{f.inInventory
                        ? <span className="forms-text">{[f.ref, f.name].filter(Boolean).join(' ')}{f.capability ? `\nCapability ${f.capability}` : ''}{f.link ? `\nFile: ${f.link}` : ''}</span>
                        : <strong>Not in the Flow Inventory: no entry has this name or reference.</strong>}</td>
                      <td className="mono small">{f.rowIds.join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p>No row of this feature cites a flow.</p>}
          {b.noFlow.length > 0 && b.flows.length > 0 && <p className="small">No flow cited: <span className="mono">{b.noFlow.join(', ')}</span>.</p>}
          <Callouts b={b} />
        </>
      );
    case 'new':
      if (!b.items.length) return <>{b.existedBefore && <p data-testid="forms-preview-existed"><strong className="forms-text">{b.existedBefore}</strong></p>}<p className="muted">No requirements are linked to this feature yet.</p></>;
      return (
        <div className="forms-table-wrap">
          {b.existedBefore && <p data-testid="forms-preview-existed"><strong className="forms-text">{b.existedBefore}</strong></p>}
          <table className="table" aria-label="What is new against the current system">
            <thead><tr><th scope="col">Register ID</th><th scope="col">New for new system, as typed in the register</th></tr></thead>
            <tbody>{b.items.slice(0, shown).map((x) => <tr key={x.id}><th scope="row" className="mono">{x.id}</th><td>{x.stated ? <Lines lines={x.text.split('\n')} className="forms-text" /> : <em className="muted">{x.text}</em>}</td></tr>)}</tbody>
          </table>
          <More shown={shown} total={b.items.length} what="rows" onMore={more} />
        </div>
      );
    case 'assumptions':
      return (
        <>
          <p className="muted">{b.note}</p>
          {b.items.length > 0 && (
            <ul className="forms-open-list">
              {b.items.slice(0, shown).map((x, i) => (
                <li key={i} className="forms-open">
                  <p className="forms-open-head"><strong className="forms-open-word">Open</strong> {x.why}. {x.rowIds.length === 1 ? 'Row' : 'Rows'} <span className="mono">{x.rowIds.join(', ')}</span>.</p>
                  <Lines lines={x.paragraphs} />
                </li>
              ))}
            </ul>
          )}
          <More shown={shown} total={b.items.length} what="open items" onMore={more} />
        </>
      );
    case 'size':
      return b.sized ? <p><strong>{b.text}</strong></p> : <p><em className="muted">{b.text}</em></p>;
    case 'jira':
      return (
        <>
          <p>Feature label: <span className="mono">{b.label}</span></p>
          <p>Feature anchor issue: {b.featureKey ? <span className="mono">{b.featureKey}</span> : <em className="muted">Not imported yet</em>}</p>
          {b.rows.length > 0 && (
            <div className="forms-table-wrap">
              <table className="table" aria-label="Jira keys of the rows">
                <thead><tr><th scope="col">Register ID</th><th scope="col">Jira key</th></tr></thead>
                <tbody>{b.rows.slice(0, shown).map((r) => <tr key={r.id}><th scope="row" className="mono">{r.id}</th><td>{r.state === 'imported' ? <span className="mono">{r.key}</span> : <em className="muted">{r.state === 'excluded' ? 'Left out of Jira' : 'Not imported yet'}</em>}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <More shown={shown} total={b.rows.length} what="Jira keys" onMore={more} />
          <p className="muted small">{b.note}</p>
        </>
      );
    case 'signoff':
      return (
        <>
          <p><strong>{b.sentence}</strong></p>
          <p>{b.recorded}</p>
          <table className="table forms-signoff" aria-label="Sign-off table, filled in on the form">
            <thead><tr>{b.columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
            <tbody>{Array.from({ length: b.emptyRows }, (_, i) => <tr key={i}>{b.columns.map((c) => <td key={c}><span className="sr-only">empty</span></td>)}</tr>)}</tbody>
          </table>
        </>
      );
  }
}

function Section({ s, formId, index }: { s: FormSection; formId: string; index: number }) {
  const H = (s.level === 1 ? 'h3' : s.level === 2 ? 'h4' : 'h5') as 'h3' | 'h4' | 'h5';
  return (
    <section className={`forms-section level-${s.level} ${s.kind}`} aria-labelledby={`forms-s-${index}`}>
      <H id={`forms-s-${index}`} className="forms-heading">{s.heading}</H>
      {s.note && <p className={s.kind === 'unmatched' ? 'forms-team' : 'muted'}>{s.note}</p>}
      {s.block && <Block b={s.block} formId={formId} />}
    </section>
  );
}

export default function FormPreview({ form }: { form: FeatureForm }) {
  return (
    <article className="forms-paper" aria-label={`Preview of the feature form ${form.featureId}`} data-testid="forms-preview-paper">
      <h2 className="forms-title">{form.title}</h2>
      <p className="muted">{form.projectName} ({form.projectKey})</p>
      {form.anchorNote && <p className="forms-note" data-testid="forms-preview-anchor"><strong>Anchor:</strong> {form.anchorNote}</p>}
      {form.assumedNote
        ? <p className="forms-note" data-testid="forms-preview-assumed"><strong>Note:</strong> {form.assumedNote}</p>
        : form.templateName && <p className="muted">Outline from the team&apos;s template {form.templateName}.</p>}
      {form.sections.map((s, i) => <Section key={i} s={s} formId={form.featureId} index={i} />)}
      <p className="muted small forms-footer">{form.footer}</p>
    </article>
  );
}
