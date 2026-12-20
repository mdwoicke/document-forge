// Replies to share packs: bring a returned Word or Excel file, or the pasted email text, back in; review it; record
// only the rows the reviewer ticks, through the app's own answer and edit actions (server/src/share/replies). The
// returned text is data: it is never sent to a model, run or followed. The audit log never holds answer text.
import multer from 'multer';
import type { Request, Response } from 'express';
import type { Ctx, Register } from '../context.ts';
import { REVIEW } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import type { ApplyReplyBody, SharePack } from '../../../shared/share.ts';
import { getPack, setPackStatus } from '../share/store.ts';
import { itemNow } from '../share/replies/state.ts';
import {
  MAX_FILE_BYTES, MAX_TEXT_CHARS, ReplyParseError, applyRows, cleanRespondent, deleteImport, ensureReplyTable, getImport, layoutFor,
  listImports, otherPack, packRefsIn, parseReply, present, rowsFrom, saveImport, sourceOf,
} from '../share/replies/index.ts';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 5 } });

/** Multer hands over latin1-decoded names; recover UTF-8 when the bytes say so. */
function decodeName(name: string): string {
  const safe = name.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f<>:"|?*]/g, '_').slice(0, 160);
  if (!/[\u0080-ÿ]/.test(safe)) return safe;
  const utf8 = Buffer.from(safe, 'latin1').toString('utf8');
  return utf8.includes('�') ? safe : utf8;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export const register: Register = (app, ctx: Ctx) => {
  ensureReplyTable(ctx);
  const any = ctx.requireRole();
  const review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/share/packs/:id/replies';

  const audit = (req: Request, projectId: string, action: string, target: string, detail: string) => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target, detail });
  };
  const packOf = (req: Request, res: Response): { p: Project; pack: SharePack } | undefined => {
    const p = ctx.project(req, res);
    if (!p) return undefined;
    const pack = getPack(ctx, p.id, String(req.params.id));
    if (!pack) { ctx.fail(res, 'not-found', `There is no pack ${String(req.params.id)} in this project.`); return undefined; }
    return { p, pack };
  };
  const runUpload = (req: Request, res: Response) => new Promise<string | undefined>((resolve) => {
    if (!req.is('multipart/form-data')) return resolve(undefined);
    upload.single('file')(req, res, (err: unknown) => {
      if (!err) return resolve(undefined);
      const code = (err as { code?: string }).code;
      if (code === 'LIMIT_FILE_SIZE') return resolve('The file is larger than 10 MB. Send back only the filled-in pack.');
      if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') return resolve('Upload one file, in the form field named "file".');
      resolve(`The upload could not be read: ${(err as Error).message}`);
    });
  });

  // ---- bring a reply in: a .docx or .xlsx file, or the pasted email text
  app.post(base, review, ctx.h(async (req, res) => {
    const multerError = await runUpload(req, res);
    if (multerError) return ctx.fail(res, 'invalid', multerError);
    const found = packOf(req, res);
    if (!found) return;
    const { p, pack } = found;
    const file = req.file;
    const body = isObj(req.body) ? req.body : {};
    let source: 'docx' | 'xlsx' | 'pdf' | 'text';
    let input: Buffer | string;
    let fileName: string | undefined;
    if (file) {
      fileName = decodeName(file.originalname || 'reply');
      const kind = sourceOf(fileName, file.buffer);
      if (!kind) return ctx.fail(res, 'invalid', 'Upload the pack as it came back: a Word (.docx), Excel (.xlsx) or filled-in PDF file. For an emailed reply, paste the text instead.');
      source = kind; input = file.buffer;
    } else if (typeof body.text === 'string') {
      if (body.text.length > MAX_TEXT_CHARS) return ctx.fail(res, 'invalid', `The pasted text is longer than ${Math.round(MAX_TEXT_CHARS / 1024)} KB. Paste only the reply, without long quoted history.`);
      if (!body.text.trim()) return ctx.fail(res, 'invalid', 'Paste the reply text first.');
      source = 'text'; input = body.text;
    } else return ctx.fail(res, 'invalid', 'Attach the returned file in the form field "file", or send the pasted reply as { "text": "..." }.');

    let parsed;
    const wrong = otherPack(await packRefsIn(source, input), pack);
    if (wrong) return ctx.fail(res, 'conflict', wrong);
    try { parsed = await parseReply(source, input, layoutFor(ctx, p, pack)); }
    catch (e) { if (e instanceof ReplyParseError) return ctx.fail(res, 'invalid', e.message); throw e; }
    const u = ctx.user(req);
    const stored = saveImport(ctx, {
      projectId: p.id, packId: pack.id, source, ...(fileName ? { fileName } : {}), importedAt: new Date().toISOString(), importedBy: u.displayName,
      rows: rowsFrom(pack, parsed), unmatched: parsed.unmatched,
    });
    if (pack.status === 'prepared') setPackStatus(ctx, p.id, pack.id, 'reply-imported');
    const filled = stored.rows.filter((r) => r.reply || r.choice).length;
    // counts only: never the reply text, never the file name (it may carry a person's name)
    audit(req, p.id, 'share.reply-import', pack.id, `Imported a reply (${source}): ${filled} of ${pack.items.length} items filled in, ${stored.unmatched.length} pieces of unmatched text. Nothing recorded yet.`);
    res.status(201).json(present(ctx, pack, stored));
  }));

  app.get(base, any, ctx.h((req, res) => {
    const found = packOf(req, res);
    if (!found) return;
    res.json(listImports(ctx, found.p.id, found.pack.id).map((imp) => present(ctx, found.pack, imp)));
  }));

  // ---- record the ticked rows
  app.post(`${base}/:replyId/apply`, review, ctx.h((req, res) => {
    const found = packOf(req, res);
    if (!found) return;
    const { p, pack } = found;
    const imp = getImport(ctx, p.id, pack.id, String(req.params.replyId));
    if (!imp) return ctx.fail(res, 'not-found', `There is no imported reply ${String(req.params.replyId)} for ${pack.id}.`);
    const body = isObj(req.body) ? req.body : {};
    const respondent = cleanRespondent(body.respondent);
    if (!respondent) return ctx.fail(res, 'invalid', 'Say who replied (a role or a name) before recording answers.');
    if (!Array.isArray(body.rows) || !body.rows.length) return ctx.fail(res, 'invalid', 'Tick at least one row to record.');
    if (body.rows.length > 1000) return ctx.fail(res, 'invalid', 'Too many rows in one request.');
    const rows: ApplyReplyBody['rows'] = [];
    for (const r of body.rows) {
      if (!isObj(r) || typeof r.ref !== 'string') return ctx.fail(res, 'invalid', 'Each row needs a ref and the text to record.');
      if (r.text !== undefined && typeof r.text !== 'string') return ctx.fail(res, 'invalid', `The text for ${r.ref} must be text.`);
      if (typeof r.text === 'string' && r.text.length > 50_000) return ctx.fail(res, 'invalid', `The text for ${r.ref} is too long.`);
      rows.push({ ref: r.ref, text: typeof r.text === 'string' ? r.text : '', ...(typeof r.choice === 'string' ? { choice: r.choice } : {}), ...(r.overwrite === true ? { overwrite: true } : {}) });
    }
    const u = ctx.user(req);
    const out = applyRows(ctx, pack, imp, { respondent, rows }, u);
    if (out.changedIds.length) ctx.emit('graph.changed', { projectId: p.id, ids: [...new Set(out.changedIds)], by: u.displayName });
    // every item settled or gone: the pack is closed
    const stillOpen = pack.items.some((it) => { const s = itemNow(ctx.repo, p.id, it).state; return s === 'open' || s === 'changed'; });
    if (!stillOpen && pack.status !== 'closed') setPackStatus(ctx, p.id, pack.id, 'closed');
    audit(req, p.id, 'share.reply-apply', pack.id, `Recorded ${out.applied.length} answers from an imported reply${out.applied.length ? ` (${out.applied.join(', ')})` : ''}; skipped ${out.skipped.length}.`);
    res.json({ applied: out.applied, skipped: out.skipped, import: present(ctx, pack, imp) });
  }));

  app.delete(`${base}/:replyId`, review, ctx.h((req, res) => {
    const found = packOf(req, res);
    if (!found) return;
    if (!deleteImport(ctx, found.p.id, found.pack.id, String(req.params.replyId))) return ctx.fail(res, 'not-found', 'There is no such imported reply.');
    audit(req, found.p.id, 'share.reply-delete', found.pack.id, 'Deleted an imported reply. Answers already recorded from it stay.');
    res.json({ ok: true });
  }));
};

export default register;
