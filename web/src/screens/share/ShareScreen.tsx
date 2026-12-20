// Share: prepare a pack for the people who must answer (open questions, assumptions to confirm, decisions, wording,
// an outside party), review and edit it as it will be sent, download it or copy the email, and bring the reply back.
// Not a stage and no gate. The app never sends anything itself.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { PackAudience, PackOffer, ShareOverview, SharePack } from '@shared/share.ts';
import { api, messageOf } from '../../api/client.ts';
import { can, useRole } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { Button, Callout, PageHead, Section, Tabs, TabPanel, Tag, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { DeleteDialog } from '../../components/DeleteDialog.tsx';
import { PackEditor, download, type EditorTarget } from './PackEditor.tsx';
import { ReplyReview } from './ReplyReview.tsx';
import { ITEM_NOUN, KIND_LABEL, STATUS_LABEL, longDate, preparedAgo, sectionText } from './logic.ts';
import '../../styles/share.css';

type TabId = 'prepare' | 'packs';
const PREPARE_REASON = (r?: string) => `Your role is ${r ?? 'unknown'}. Only a reviewer, author or admin can prepare, change or record packs.`;

export default function ShareScreen() {
  const { key = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const role = useRole();
  const mayChange = can.decide(role);
  const reason = mayChange ? undefined : PREPARE_REASON(role);
  const [data, setData] = useState<ShareOverview>();
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState<TabId>(params.get('tab') === 'packs' ? 'packs' : 'prepare');
  const [editor, setEditor] = useState<EditorTarget>();
  const [importing, setImporting] = useState<SharePack>();
  const [deleting, setDeleting] = useState<SharePack>();
  const wantRole = params.get('role') ?? undefined;

  const load = useCallback(() => {
    setErr(undefined);
    api.share.overview(key).then(setData).catch((e) => setErr(messageOf(e)));
  }, [key]);
  useEffect(load, [load]);
  useOnGraphChange(() => load());

  const onSaved = (p: SharePack) => { setTab('packs'); setData((d) => d && ({ ...d, packs: [p, ...d.packs.filter((x) => x.id !== p.id)] })); load(); };

  if (err) return <ErrorState title="Share could not be loaded" message={err} onRetry={load} />;
  if (!data) return <Loading variant="page" label="Loading the packs" />;
  const offered = data.offers.filter((o) => o.audiences.length);
  const nothing = !offered.length && !data.packs.length;

  return (
    <div className="stack" style={{ gap: 20 }}>
      <PageHead eyebrow="Share" title="Packs for the people who must answer"
        lede="Prepare a short document for one role or outside party with only what they need to answer, check it as it will be sent, then download it or copy the email. When the reply comes back, bring it in here and choose what to record. The app never sends anything itself." />
      {nothing ? (
        <Empty icon="users" title="Nothing to share yet"
          why="Packs are made from the open questions, working assumptions, conflicting requirements and wording the Quality gate finds. Run the Quality gate first; once it has questions for someone, they can be prepared here." />
      ) : (
        <>
          <Tabs idBase="share" label="Share" value={tab} onChange={(t) => { setTab(t); const p = new URLSearchParams(params); p.set('tab', t); setParams(p, { replace: true }); }}
            tabs={[{ id: 'prepare', label: 'Prepare a pack' }, { id: 'packs', label: 'Packs', count: data.packs.length }]} />
          {tab === 'prepare' && <TabPanel idBase="share" id="prepare">
            <Prepare offers={data.offers} wantRole={wantRole} reason={reason} onReview={(o, a) => setEditor({ kind: o.kind, audienceKey: a.key, audienceLabel: a.label, alreadyOut: a.alreadyOut })} />
          </TabPanel>}
          {tab === 'packs' && <TabPanel idBase="share" id="packs">
            <PackList projectKey={key} packs={data.packs} reason={reason}
              onOpen={(p) => setEditor({ pack: p })} onImport={setImporting} onDelete={setDeleting} />
          </TabPanel>}
        </>
      )}
      {editor && <PackEditor key={'pack' in editor ? editor.pack.id : `${editor.kind}:${editor.audienceKey}`} projectKey={key} target={editor} canChange={mayChange} changeReason={reason}
        onSaved={onSaved} onClose={() => setEditor(undefined)} />}
      {importing && <ReplyReview projectKey={key} pack={importing} canRecord={mayChange} recordReason={reason} onChanged={load} onClose={() => { setImporting(undefined); load(); }} />}
      <DeleteDialog open={!!deleting} title={`Delete ${deleting?.id ?? ''}?`} confirmLabel="Delete the pack" onClose={() => setDeleting(undefined)}
        onConfirm={async () => { await api.share.remove(key, deleting!.id); toast(`${deleting!.id} was deleted.`, 'neutral'); setDeleting(undefined); load(); }}>
        <p>The pack record is removed from the app. Files you already downloaded or sent are not affected, and answers already recorded from its replies stay on record.</p>
      </DeleteDialog>
    </div>
  );
}

function Prepare({ offers, wantRole, reason, onReview }: { offers: PackOffer[]; wantRole?: string; reason?: string; onReview: (o: PackOffer, a: PackAudience) => void }) {
  const wanted = useRef<HTMLButtonElement>(null);
  const want = wantRole?.toLowerCase();
  useEffect(() => { if (want) requestAnimationFrame(() => { wanted.current?.scrollIntoView({ block: 'center' }); wanted.current?.focus(); }); }, [want]);
  return (
    <div className="stack" style={{ gap: 16 }}>
      {reason && <Callout icon="lock">{reason} You can still read the packs and download them.</Callout>}
      <div className="share-offers">
        {offers.map((o) => {
          const [one, many] = ITEM_NOUN[o.kind];
          return (
            <section key={o.kind} className="card share-offer" aria-labelledby={`offer-${o.kind}`}>
              <div className="card-head"><h3 id={`offer-${o.kind}`}>{o.title}</h3><Tag>{KIND_LABEL[o.kind]}</Tag></div>
              <div className="card-body stack" style={{ gap: 10 }}>
                <p className="small muted">{o.description}</p>
                {!o.audiences.length ? <p className="small muted">Nothing to send right now.</p> : (
                  <ul className="list-plain share-aud">
                    {o.audiences.map((a) => {
                      const hit = o.kind === 'combined' && !!want && a.label.toLowerCase() === want;
                      const out = a.alreadyOut?.length ?? 0;
                      const packsOut = [...new Set((a.alreadyOut ?? []).map((x) => x.packId))].join(', ');
                      return (
                        <li key={a.key} className={hit ? 'is-wanted' : ''}>
                          <div className="share-aud-main">
                            <span className="share-aud-name">{a.label}</span>
                            <span className="small muted num">{sectionText(a.sections) ?? plural(a.items, one, many)}{a.blocking ? ` · ${a.blocking} blocking` : ''}</span>
                            {out > 0 && <span className="small share-aud-out">{out === a.items ? `All already in ${packsOut}` : `${out} already in ${packsOut}, left out unless ticked again`}</span>}
                          </div>
                          <Button ref={hit ? wanted : undefined} size="sm" variant={hit ? 'primary' : 'default'} disabledReason={reason} onClick={() => onReview(o, a)}
                            aria-label={`Review the ${KIND_LABEL[o.kind].toLowerCase()} pack for ${a.label}`}>Review pack</Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function PackList({ projectKey, packs, reason, onOpen, onImport, onDelete }: {
  projectKey: string; packs: SharePack[]; reason?: string; onOpen: (p: SharePack) => void; onImport: (p: SharePack) => void; onDelete: (p: SharePack) => void;
}) {
  const sorted = useMemo(() => [...packs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [packs]);
  const email = async (p: SharePack, how: 'copy' | 'mail') => {
    try {
      const e = await api.share.email(projectKey, p.id);
      if (how === 'copy') {
        await navigator.clipboard.writeText(`Subject: ${e.subject}\n\n${e.body}`);
        toast(`The email for ${p.id} is on the clipboard. Attach ${e.attachmentName} by hand.`, 'neutral');
      } else {
        window.location.href = e.mailto;
        toast(`Your mail app opens with the email filled in. Download the pack and attach ${e.attachmentName} by hand: a mail link cannot carry a file.`, 'neutral');
      }
    } catch (err) { toast(how === 'copy' ? `The email could not be copied. ${messageOf(err)}` : messageOf(err), 'red'); }
  };
  if (!packs.length) return <Empty icon="file" title="No packs yet" why="Prepare one from the first tab. Saved packs are listed here with their downloads, the email to send and the replies." />;
  return (
    <Section title="Saved packs">
      <ul className="list-plain stack share-packs" style={{ gap: 10 }}>
        {sorted.map((p) => {
          const [one, many] = ITEM_NOUN[p.kind];
          return (
            <li key={p.id} className="card share-pack">
              <div className="share-pack-head">
                <b className="id">{p.id}</b>
                <span className="share-pack-title">{p.title}</span>
                <Tag tone={p.status === 'closed' ? 'green' : p.status === 'reply-imported' ? 'amber' : undefined}>{STATUS_LABEL[p.status]}</Tag>
              </div>
              <p className="small muted share-pack-meta">
                For {p.audienceLabel} · {KIND_LABEL[p.kind]} · {plural(p.items.length, one, many)}{p.replyBy ? ` · reply by ${longDate(p.replyBy)}` : ''} · {preparedAgo(p.createdAt)}{p.edits ? ' · wording edited' : ''}
              </p>
              <div className="row share-pack-acts">
                <Button size="sm" icon={reason ? 'doc' : 'edit'} onClick={() => onOpen(p)} aria-label={`${reason ? 'Preview' : 'Preview or edit'} ${p.id}`}>{reason ? 'Preview' : 'Preview and edit'}</Button>
                <Button size="sm" icon="file" onClick={() => download(api.share.exportUrl(projectKey, p.id, 'docx'), `${p.id} as Word`)} aria-label={`Download ${p.id} as Word`}>Word</Button>
                <Button size="sm" icon="file" onClick={() => download(api.share.exportUrl(projectKey, p.id, 'pdf'), `${p.id} as PDF`)} aria-label={`Download ${p.id} as PDF`}>PDF</Button>
                <Button size="sm" icon="file" onClick={() => download(api.share.exportUrl(projectKey, p.id, 'xlsx'), `${p.id} as Excel`)} aria-label={`Download ${p.id} as Excel`}>Excel</Button>
                <Button size="sm" icon="copy" onClick={() => void email(p, 'copy')} aria-label={`Copy the email for ${p.id}`}>Copy email</Button>
                <Button size="sm" icon="arrowRight" onClick={() => void email(p, 'mail')} aria-label={`Open the email for ${p.id} in your mail app`} title="Opens your mail app with the email filled in; attach the file by hand">Open in mail app</Button>
                <Button size="sm" icon="file" onClick={() => download(api.share.exportUrl(projectKey, p.id, 'eml'), `${p.id} as an email file`)} aria-label={`Download ${p.id} as an email file (.eml)`}>.eml</Button>
                <span className="spacer" />
                <Button size="sm" variant="primary" icon="upload" onClick={() => onImport(p)} aria-label={`Import a reply to ${p.id}`}>Import reply</Button>
                <Button size="sm" variant="ghost" icon="trash" iconOnly aria-label={`Delete ${p.id}`} disabledReason={reason} onClick={() => onDelete(p)} />
              </div>
            </li>
          );
        })}
      </ul>
      <p className="xsmall muted"><Icon name="info" size={12} /> Packs name roles and parties, never people. The email is text for you to send from your own mail; the app does not send it.</p>
    </Section>
  );
}
