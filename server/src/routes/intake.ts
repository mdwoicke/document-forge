// Intake HTTP endpoints (SPEC section 8): upload, list, version detail, sentences, doc patch.
// Paths carry the /api prefix, as the other areas' routes do.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import multer from 'multer';
import type { Express, Request, Response } from 'express';
import type { Ctx } from '../context.ts';
import { WRITE } from '../context.ts';
import type { Project, SourceDoc, SourceDocType, SourceDocVersion, User } from '../../../shared/types.ts';
import { formatFor, parseFile, unsupportedMessage } from '../intake/parse.ts';
import { segment } from '../intake/segment.ts';
import { detectDocType } from '../intake/detect.ts';
import type { Detection } from '../intake/detect.ts';
import { scrubSentences, CURRENT_SCRUB_PROFILE } from '../scrub/scrub.ts';
import type { ScrubProfile, StaffName } from '../scrub/scrub.ts';
import { captureNames, loadCaptured, saveCaptured } from '../stakeholders/store.ts';
import { typedStaff } from '../stakeholders/edits-store.ts';
import { keptDiagramFiles, lanePairs, readLanesAgain, saveLanes } from '../intake/lanes.ts';
import { deleteDoc, docInUse } from '../intake/delete-doc.ts';
import { refuseRegisterDocs } from '../reqregister/mode.ts';
import type { ScrubMemory } from '../scrub/scrub.ts';
import { staffPlaceholderFor, staffRoleLabel } from '../scrub/scrub.ts';
import { asTranscript, isSpeakerPlaceholder, knownSpeaker, numberSpeakers, saveTurns, speakerKey, speakerMemoryId, type TurnRow } from '../intake/transcript.ts';
import type { CapturedName } from '../stakeholders/extract.ts';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const DOC_TYPES: SourceDocType[] = ['brd', 'frd', 'requirements-sheet', 'spec-template', 'file-layout', 'current-state-flow', 'companion-guide', 'meeting-notes', 'other'];

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
const rereadFiles = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 40 } });

/** Multer hands over latin1-decoded names; recover UTF-8 when the bytes say so. */
export function decodeName(name: string): string {
  if (!/[\u0080-ÿ]/.test(name)) return name;
  const utf8 = Buffer.from(name, 'latin1').toString('utf8');
  return utf8.includes('�') ? name : utf8;
}

/** A file name that is safe on Windows: base name only, no reserved characters, bounded length. */
export function safeFileName(name: string): string {
  const base = name.replace(/^.*[\\/]/, '');
  let s = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = `_${s}`;
  if (s.length > 120) {
    const ext = /\.[^.]{1,10}$/.exec(s)?.[0] ?? '';
    s = s.slice(0, 120 - ext.length) + ext;
  }
  return s || 'upload';
}

function newId(prefix: string): string {
  return `${prefix}${randomBytes(6).toString('hex')}`;
}

/** Where the optional ripple module lives. Tests point this at a temporary module. */
export const rippleModule = { url: new URL('../pipeline/ripple.ts', import.meta.url).href };

/** Calls ../pipeline/ripple.ts if that module exists. Returns the ripple id, or nothing. */
async function tryRipple(ctx: Ctx, projectId: string, docId: string, fromVersion: number, toVersion: number): Promise<{ rippleId?: string; rippleError?: string }> {
  if (!existsSync(fileURLToPath(rippleModule.url))) return {};
  let mod: { proposeRipple?: (...a: unknown[]) => unknown };
  try {
    // the specifier is built at run time so type-checking does not require the module to exist yet
    mod = await import(rippleModule.url);
  } catch (e) {
    return { rippleError: `The new version was saved, but the change ripple module could not be loaded: ${(e as Error).message}` };
  }
  if (typeof mod.proposeRipple !== 'function') return { rippleError: 'The new version was saved, but the change ripple module has no proposeRipple function.' };
  try {
    const r = await mod.proposeRipple(ctx, projectId, docId, fromVersion, toVersion);
    if (typeof r === 'string') return { rippleId: r };
    if (r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string') return { rippleId: (r as { id: string }).id };
    return {};
  } catch (e) {
    return { rippleError: `The new version was saved, but the change ripple could not be proposed: ${(e as Error).message}` };
  }
}

function ensureDetectionTable(ctx: Ctx) {
  ctx.db.exec(`create table if not exists intake_detections (
    doc_version_id text primary key, doc_type text not null, confidence real not null, signals text not null, created_at text not null)`);
}
function ensureMemoryTable(ctx: Ctx) {
  // per-document placeholder memory: HMAC of the normalised value -> placeholder (no raw values)
  ctx.db.exec('create table if not exists intake_scrub_memory (doc_id text primary key, secret text not null, entries text not null)');
}
function loadMemory(ctx: Ctx, docId: string): ScrubMemory | undefined {
  const row = ctx.db.prepare('select secret, entries from intake_scrub_memory where doc_id = ?').get(docId) as { secret: string; entries: string } | undefined;
  return row ? { secret: row.secret, entries: JSON.parse(row.entries) as Record<string, string> } : undefined;
}
function saveMemory(ctx: Ctx, docId: string, m: ScrubMemory) {
  ctx.db.prepare('insert or replace into intake_scrub_memory (doc_id, secret, entries) values (?, ?, ?)').run(docId, m.secret, JSON.stringify(m.entries));
}
function saveDetection(ctx: Ctx, docVersionId: string, d: Detection) {
  ctx.db.prepare('insert or replace into intake_detections (doc_version_id, doc_type, confidence, signals, created_at) values (?, ?, ?, ?, ?)')
    .run(docVersionId, d.docType, d.confidence, JSON.stringify(d.signals), new Date().toISOString());
}
function loadDetection(ctx: Ctx, docVersionId: string): Detection | undefined {
  const row = ctx.db.prepare('select doc_type, confidence, signals from intake_detections where doc_version_id = ?').get(docVersionId) as { doc_type: string; confidence: number; signals: string } | undefined;
  return row ? { docType: row.doc_type as SourceDocType, confidence: row.confidence, signals: JSON.parse(row.signals) as string[] } : undefined;
}

export function runMulter(req: Request, res: Response): Promise<string | undefined> {
  return new Promise((resolve) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (!err) return resolve(undefined);
      const code = (err as { code?: string }).code;
      if (code === 'LIMIT_FILE_SIZE') return resolve('The file is larger than the 50 MB upload limit. Split it or remove embedded images and try again.');
      if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') return resolve('Upload one file at a time in the form field named "file".');
      resolve(`The upload could not be read: ${(err as Error).message}`);
    });
  });
}


export class IntakeError extends Error {
  code: 'invalid' | 'not-found';
  constructor(code: 'invalid' | 'not-found', message: string) { super(message); this.code = code; }
}

export interface IngestInput {
  buffer: Buffer; fileName: string;
  /** A SourceDocType; detected from the content when omitted. */
  docType?: string;
  /** Add a new version to this existing document. */
  docId?: string;
  /** Id for a new document (the sample loader uses stable ids); random when omitted. */
  newDocId?: string;
  /** Mark a new document primary (or not); by default the first BRD or FRD becomes primary. */
  primary?: boolean;
  /** Upload time to record (the sample loader spaces uploads so their order is stable). */
  now?: string;
  /**
   * Scrub profile (see scrub/scrub.ts). Every upload uses CURRENT_SCRUB_PROFILE, which removes staff names; only the
   * shipped sample pins profile 1, because its recorded model calls were made with profile 1 text.
   */
  scrubProfile?: ScrubProfile;
  /** Why the profile was pinned, recorded on the version so the app can say so. */
  pinnedFor?: 'sample';
}

/**
 * The upload flow shared by POST /docs and the sample loader: parse, segment, scrub, detect the type, store the
 * raw file and the version, and propose a change ripple for a new version of the primary document.
 */
export async function ingestDocument(ctx: Ctx, project: Project, input: IngestInput, user: User) {
  ensureDetectionTable(ctx);
  ensureMemoryTable(ctx);
  const fileName = input.fileName;
  const file = { buffer: input.buffer, size: input.buffer.length };
  const format = formatFor(fileName);
  if (!format) throw new IntakeError('invalid', unsupportedMessage(fileName));
  if (file.size === 0) throw new IntakeError('invalid', `The file "${fileName}" is empty.`);

  const givenType = input.docType?.trim() || undefined;
  if (givenType && !DOC_TYPES.includes(givenType as SourceDocType)) {
    throw new IntakeError('invalid', `"${givenType}" is not a document type. Use one of: ${DOC_TYPES.join(', ')}.`);
  }
  const existing = input.docId ? ctx.repo.getDoc(project.id, input.docId) : undefined;
  if (input.docId && !existing) throw new IntakeError('not-found', `There is no document "${input.docId}" in this project to add a version to.`);

  const docId = existing?.id ?? input.newDocId ?? newId('doc_');
  const version = existing ? existing.currentVersion + 1 : 1;
  const docVersionId = `${docId}_v${version}`;

  const profile: ScrubProfile = input.scrubProfile ?? CURRENT_SCRUB_PROFILE;
  let parsed;
  try {
    parsed = await parseFile(file.buffer, fileName);
    // a .txt or .docx made of "Name: words" turns is read as a transcript (profile 2 only: the pinned sample keeps its parse)
    if (profile >= 2) parsed = asTranscript(parsed, format === 'txt' ? file.buffer.toString('utf8') : undefined) ?? parsed;
  } catch (e) {
    throw new IntakeError('invalid', `Document Forge could not read "${fileName}". ${(e as Error).message}`);
  }
  const seg = segment(parsed, { docId, docVersionId });
  // Stakeholder names are read from the unscrubbed sentences here, in memory, before scrubbing. Only the names,
  // roles and sentence ids are kept (encrypted, see stakeholders/store.ts); the unscrubbed text is not.
  let captured: ReturnType<typeof captureNames> = [];
  let captureFailed = false;
  try { captured = captureNames({ id: docId, name: existing?.name ?? fileName, version, sentences: seg.sentences }); } catch { captured = []; captureFailed = true; }
  // Profile 2: every person read above, and every person already read from this project's other documents, is replaced
  // in the stored text (and so in everything sent to a model) by a role placeholder. The names stay only in the
  // encrypted stakeholder table.
  let staff: StaffName[] = [];
  let terms: string[] = [];
  // Transcripts: speaker labels are names. They are captured with the role the register knows; a speaker with no known
  // role gets the project's next "[Speaker N]" (kept in the placeholder memory, so the same person keeps the same N).
  const turns = seg.turns ?? [];
  let speakers: ScrubMemory | undefined;
  if (profile >= 2) {
    let earlier: ReturnType<typeof loadCaptured> = [];
    try { earlier = loadCaptured(ctx, project.id); } catch { earlier = []; captureFailed = true; }
    const read = earlier;
    // names people typed on Plan > Stakeholders are removed as well; they belong to no document, so they have no sentence
    try { earlier = [...earlier, ...typedStaff(ctx, project.id).map((t) => ({ docId: '', version: 0, sentenceId: '', idx: 0, name: t.name, role: t.role, source: 'Typed here' }))]; } catch { captureFailed = true; }
    if (turns.length) {
      const known = [...captured, ...earlier];
      // what is stored as read from this document takes its role from documents only, never from a name somebody typed
      const said = speakerCaptures(docId, version, seg.sentences, turns, [...captured, ...read]);
      captured = [...captured, ...said];
      const roleOf = (name: string) => known.find((c) => speakerKey(c.name) === speakerKey(name) && staffRoleLabel(c.role))?.role;
      const labels = [...new Set(turns.map((t) => t.speaker).filter((s): s is string => !!s))];
      speakers = numberSpeakers(loadMemory(ctx, speakerMemoryId(project.id)), labels.filter((l) => !roleOf(l)));
    } else {
      speakers = loadMemory(ctx, speakerMemoryId(project.id));
    }
    staff = [...captured, ...earlier].map((c) => ({ name: c.name, role: c.role, placeholder: knownSpeaker(speakers, c.name) }));
    terms = [...new Set([...captured, ...earlier].map((c) => c.organisation ?? '').filter(Boolean))];
  }
  const scrubbed = scrubSentences(seg.sentences, seg.outline, existing ? loadMemory(ctx, docId) : undefined, { profile, staff, terms });
  // who said each sentence, as a placeholder only (profile 1 keeps the time and no speaker)
  const turnRows: TurnRow[] = turns.map((t) => {
    const ph = profile >= 2 && t.speaker ? staffPlaceholderFor(scrubbed.memory, t.speaker) ?? knownSpeaker(speakers, t.speaker) : undefined;
    return { idx: t.idx, speaker: isSpeakerPlaceholder(ph) ? ph : undefined, at: t.at };
  });
  if (input.pinnedFor) scrubbed.report.pinnedFor = input.pinnedFor;
  // a failed read means names it would have found were not removed: say so on the version rather than claim removal
  if (profile >= 2 && captureFailed) scrubbed.report.staffCaptureFailed = true;
  const detection: Detection = givenType
    ? { docType: givenType as SourceDocType, confidence: 1, signals: ['The document type was chosen by the person who uploaded it.'] }
    : detectDocType(parsed, fileName);
  // signals quote headings: show them as scrubbed, like everything else the UI sees
  for (const b of parsed.blocks) {
    if (b.type !== 'heading') continue;
    const safe = scrubbed.scrubHeading(b.text);
    if (safe !== b.text) detection.signals = detection.signals.map((s) => s.split(b.text).join(safe));
  }

  const now = input.now ?? new Date().toISOString();
  // The unscrubbed original is not kept: nothing re-reads or serves it, and the sha256 and size above
  // identify it. Only the scrubbed sentences are stored.
  const rawPath = '';

  const isFirstDoc = ctx.repo.listDocs(project.id).length === 0;
  const docType: SourceDocType = existing && !givenType ? existing.docType : detection.docType;
  const primary = existing
    ? existing.primary
    : input.primary ?? ((docType === 'brd' || docType === 'frd') && !ctx.repo.primaryDoc(project.id));
  const doc: SourceDoc = {
    id: docId, projectId: project.id, name: existing?.name ?? fileName, docType,
    docTypeConfidence: existing && !givenType ? existing.docTypeConfidence : detection.confidence,
    format, currentVersion: version, createdAt: existing?.createdAt ?? now, primary,
  };
  const ver: SourceDocVersion = {
    id: docVersionId, docId, version, fileName, sha256: createHash('sha256').update(file.buffer).digest('hex'), bytes: file.size,
    uploadedBy: user.id, uploadedAt: now, outline: scrubbed.outline ?? seg.outline, sentenceCount: scrubbed.sentences.length,
    scrub: scrubbed.report, parseWarnings: parsed.warnings,
  };

  ctx.repo.transaction(() => {
    if (primary && !existing) for (const other of ctx.repo.listDocs(project.id)) if (other.primary) ctx.repo.saveDoc({ ...other, primary: false });
    ctx.repo.saveDoc(doc);
    ctx.repo.saveDocVersion(ver, scrubbed.sentences, rawPath);
    saveDetection(ctx, docVersionId, detection);
    saveMemory(ctx, docId, scrubbed.memory);
    if (speakers && turns.length) saveMemory(ctx, speakerMemoryId(project.id), speakers);
    if (turns.length) saveTurns(ctx.db, docVersionId, turnRows);
    saveCaptured(ctx, project.id, docId, version, captured, now);
    // which swimlane each diagram shape sits in, as sentence positions only (intake/lanes.ts)
    if (seg.shapes?.length) saveLanes(ctx.db, docVersionId, lanePairs(seg.shapes));
    const intake = ctx.repo.stages(project.id).find((s) => s.stage === 'intake');
    if (!intake || intake.state === 'locked' || intake.state === 'ready' || intake.state === 'error') {
      ctx.repo.setStage(project.id, 'intake', { state: 'awaiting-approval', error: undefined });
    }
  });

  const ripple = existing && doc.primary ? await tryRipple(ctx, project.id, docId, existing.currentVersion, version) : {};
  const findings = scrubbed.report.findings.length;
  ctx.repo.audit({
    userId: user.id, userName: user.displayName, projectId: project.id,
    action: existing ? 'intake.version' : 'intake.upload', target: docId,
    detail: `${fileName} (version ${version}, ${format}, ${file.size} bytes) read as ${doc.docType}: ${ver.sentenceCount} sentences, ${findings} personal data ${findings === 1 ? 'item' : 'items'} scrubbed${parsed.warnings.length ? `, ${parsed.warnings.length} warnings` : ''}${ripple.rippleId ? `, ripple ${ripple.rippleId} proposed` : ''}.`,
  });
  ctx.emit('intake.uploaded', { projectId: project.id, docId, version });
  return { doc, version: ver, detection, firstDoc: isFirstDoc, ...ripple };
}

/**
 * Speaker labels of a transcript as captured names, one row per turn (the first sentence of each), with the role the
 * register already knows for that person. Recorder labels ("Speaker 2") are not names and are not captured.
 */
function speakerCaptures(docId: string, version: number, sentences: { id: string; idx: number }[], turns: { idx: number; speaker?: string }[], known: CapturedName[]): CapturedName[] {
  const out: CapturedName[] = [];
  let last: string | undefined;
  for (const t of turns) {
    if (!t.speaker || /^Speaker \d+$/.test(t.speaker) || t.speaker === last) { last = t.speaker; continue; }
    last = t.speaker;
    const s = sentences.find((x) => x.idx === t.idx);
    if (!s) continue;
    const role = known.find((c) => speakerKey(c.name) === speakerKey(t.speaker!) && c.role)?.role;
    out.push({ docId, version, sentenceId: s.id, idx: s.idx, name: t.speaker, role, source: 'Speaker label' });
  }
  return out;
}

export function register(app: Express, ctx: Ctx): void {
  ensureDetectionTable(ctx);
  ensureMemoryTable(ctx);
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);

  // ---- upload a new document, or a new version of one (field docId)
  app.post('/api/projects/:p/docs', write, ctx.h(async (req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    // a register project takes only the register (word for word, no model): refused before anything is read or stored
    if (refuseRegisterDocs(ctx, req, res, project.id)) return;
    const multerError = await runMulter(req, res);
    if (multerError) return ctx.fail(res, 'invalid', multerError);
    const file = req.file;
    if (!file) return ctx.fail(res, 'invalid', 'Attach a file in the form field named "file".');
    const body = (req.body ?? {}) as Record<string, string | undefined>;
    try {
      const out = await ingestDocument(ctx, project, { buffer: file.buffer, fileName: decodeName(file.originalname || 'upload'), docType: body.docType, docId: body.docId }, ctx.user(req));
      res.status(201).json(out);
    } catch (e) {
      if (e instanceof IntakeError) return ctx.fail(res, e.code, e.message);
      throw e;
    }
  }));

  // ---- read swimlanes again from the original diagram files of documents uploaded before lanes were kept. Files
  // come from the form field "files"; with none attached, the diagram files kept under <data>/uploads/<project>
  // are used. Only sentence positions are written (intake/lanes.ts); nothing is sent to a model.
  app.post('/api/projects/:p/flows/reread', write, (req, res, next) => {
    rereadFiles.array('files')(req, res, (err: unknown) => (err ? ctx.fail(res, 'invalid', `The files could not be read: ${(err as Error).message}`) : next()));
  }, ctx.h(async (req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const sent = ((req as unknown as { files?: { originalname: string; buffer: Buffer }[] }).files ?? []).map((f) => ({ name: decodeName(f.originalname), buffer: f.buffer }));
    const files = sent.length ? sent : keptDiagramFiles(ctx.dataDir, project.id);
    if (!files.length) return ctx.fail(res, 'invalid', 'Choose the diagram files (.drawio or .vsdx) that were uploaded to this project.');
    const result = await readLanesAgain(ctx, project.id, files);
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: project.id, action: 'flows.reread', target: project.key,
      detail: `Read swimlanes again from ${result.read.length} of ${files.length} diagram files` });
    res.json(result);
  }));

  // ---- list documents
  app.get('/api/projects/:p/docs', any, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    res.json(ctx.repo.listDocs(project.id));
  }));

  const versionOf = (req: Request, res: Response) => {
    const project = ctx.project(req, res);
    if (!project) return undefined;
    const doc = ctx.repo.getDoc(project.id, String(req.params.d));
    if (!doc) { ctx.fail(res, 'not-found', 'This document is not in the project.'); return undefined; }
    const n = Number(req.params.v);
    const v = Number.isInteger(n) && n > 0 ? ctx.repo.getDocVersion(doc.id, n) : undefined;
    if (!v) { ctx.fail(res, 'not-found', `Version ${String(req.params.v)} of "${doc.name}" does not exist.`); return undefined; }
    return { project, doc, v };
  };

  // ---- one version: outline, scrub report, warnings, detection signals
  app.get('/api/projects/:p/docs/:d/versions/:v', any, ctx.h((req, res) => {
    const r = versionOf(req, res);
    if (!r) return;
    let uploadedByName = r.v.uploadedBy;
    try {
      const u = ctx.db.prepare('select display_name, username from users where id = ?').get(r.v.uploadedBy) as { display_name: string; username: string } | undefined;
      if (u) uploadedByName = u.display_name || u.username;
    } catch { /* no users table (unit harness): keep the id */ }
    res.json({ ...r.v, uploadedByName, doc: r.doc, detection: loadDetection(ctx, r.v.id) });
  }));

  // ---- the version's scrubbed sentences
  app.get('/api/projects/:p/docs/:d/versions/:v/sentences', any, ctx.h((req, res) => {
    const r = versionOf(req, res);
    if (!r) return;
    res.json(ctx.repo.sentences(r.v.id));
  }));

  // ---- change the document type or the primary flag
  app.patch('/api/projects/:p/docs/:d', write, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const doc = ctx.repo.getDoc(project.id, String(req.params.d));
    if (!doc) return ctx.fail(res, 'not-found', 'This document is not in the project.');
    const body = (req.body ?? {}) as { docType?: unknown; primary?: unknown };
    if (body.docType === undefined && body.primary === undefined) return ctx.fail(res, 'invalid', 'Send a docType, a primary flag, or both.');
    if (body.docType !== undefined && !DOC_TYPES.includes(body.docType as SourceDocType)) {
      return ctx.fail(res, 'invalid', `"${String(body.docType)}" is not a document type. Use one of: ${DOC_TYPES.join(', ')}.`);
    }
    if (body.primary !== undefined && typeof body.primary !== 'boolean') return ctx.fail(res, 'invalid', 'primary must be true or false.');
    const next: SourceDoc = { ...doc };
    const changes: string[] = [];
    if (body.docType !== undefined && body.docType !== doc.docType) {
      next.docType = body.docType as SourceDocType; next.docTypeConfidence = 1;
      changes.push(`type ${doc.docType} -> ${next.docType}`);
    }
    if (body.primary !== undefined && body.primary !== doc.primary) {
      next.primary = body.primary as boolean;
      changes.push(next.primary ? 'made primary' : 'no longer primary');
    }
    ctx.repo.transaction(() => {
      if (next.primary) {
        for (const other of ctx.repo.listDocs(project.id)) {
          if (other.id !== doc.id && other.primary) ctx.repo.saveDoc({ ...other, primary: false });
        }
      }
      ctx.repo.saveDoc(next);
    });
    const user = ctx.user(req);
    ctx.repo.audit({ userId: user.id, userName: user.displayName, projectId: project.id, action: 'intake.doc-update', target: doc.id, detail: changes.length ? `${doc.name}: ${changes.join(', ')}.` : `${doc.name}: no change.` });
    res.json(next);
  }));

  // ---- delete a document and all its versions (cannot be undone). Refused while a live item cites it, and for the
  // primary BRD/FRD while the project has live requirements: 409 with the item ids in error.detail.items.
  app.delete('/api/projects/:p/docs/:d', write, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const doc = ctx.repo.getDoc(project.id, String(req.params.d));
    if (!doc) return ctx.fail(res, 'not-found', 'This document is not in the project.');
    const blocked = docInUse(ctx, project.id, doc);
    if (blocked) return ctx.fail(res, 'conflict', blocked.message, { reason: blocked.reason, items: blocked.items });
    const versions = deleteDoc(ctx, project.id, doc);
    const user = ctx.user(req);
    // The document id, type and version count only: never its name or text.
    ctx.repo.audit({ userId: user.id, userName: user.displayName, projectId: project.id, action: 'intake.doc-delete', target: doc.id,
      detail: `Deleted a ${doc.docType} document${doc.primary ? ' (was primary)' : ''} with ${versions} version${versions === 1 ? '' : 's'}.` });
    ctx.emit('intake.deleted', { projectId: project.id, docId: doc.id });
    res.json({ ok: true });
  }));
}
