// Register > Feature forms (design 8): the outline (the team's template or the built-in one), the form of a feature as
// blocks for the preview, as a Word file, and every form in one zip. Any signed-in role reads and downloads; an author
// or admin uploads or removes the template. Sign-off state is set through the Features route
// (PUT /register/features/:id/signoff); this file only shows it.
//
// A GET never writes to the register's tables. Downloads (.docx and .zip) are audited, so they add one audit entry and
// nothing else. Audit entries hold ids, counts, sizes and a hash prefix only: never a heading's words, a cell's text or
// the template's file name. Rules only: no model is called, nothing is sent to Jira.
import multer from 'multer';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Request, Response } from 'express';
import JSZip from 'jszip';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import { OUTLINE_ASSUMED_NOTE, SIGNOFF_LABEL, type FormHeading, type RegisterRow } from '../../../shared/reqregister.ts';
import { decodeName } from './intake.ts';
import { bumpRev, ensureRegisterTables, getImport, loadRegister, registerDir, sha256, type LoadedRegister } from '../reqregister/store.ts';
import { MAX_TEMPLATE_BYTES, TEMPLATE_FILE, TemplateError, fillOutline, getTemplate, outlineOf, readTemplateHeadings } from '../reqregister/form-outline.ts';
import { buildFormModel, formFileName, openItemCount, type FormFinding } from '../reqregister/form-model.ts';
import { formDocx } from '../reqregister/form-docx.ts';
import { formExtras } from '../reqregister/form-extras.ts';
import { checkRegister } from '../reqregister/lint-store.ts';
import type { FeatureForm, FormsList } from '../reqregister/form-types.ts';

/** At most this many forms in one zip. Above it the zip is refused with a plain message (forms one by one still work). */
export const ZIP_LIMIT = 200;
const FEATURE_ID = /^F-\d+(\.\d+)*-\d{2,}$/;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_TEMPLATE_BYTES, files: 1 } });
function runUpload(req: Request, res: Response): Promise<string | undefined> {
  return new Promise((resolve) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (!err) return resolve(undefined);
      const code = (err as { code?: string }).code;
      if (code === 'LIMIT_FILE_SIZE') return resolve('The template is larger than the 20 MB limit. A feature form template is a short document of headings: remove large pictures and upload it again.');
      if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') return resolve('Upload one template at a time in the form field named "file".');
      resolve(`The upload could not be read: ${(err as Error).message}`);
    });
  });
}

// Open findings of the check (lint-store.ts, the Check builder's). Should the check fail, the form says the check could
// not be read instead of listing nothing.
// ---------------------------------------------------------------------------------------------------------------------

/** The open findings, or null when the check cannot be read. */
function openFindings(ctx: Ctx, projectId: string): FormFinding[] | null {
  try { return checkRegister(ctx.db, projectId).open; } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function contentDisposition(name: string): string {
  return `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}"`;
}

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/register/forms';
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');
  const audit = (req: Request, p: Project, action: string, target: string, detail: string): void => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action, target, detail });
  };

  const rowMap = (reg: LoadedRegister) => new Map<string, RegisterRow>(reg.rows.map((r) => [r.id, r]));

  const modelOf = (p: Project, reg: LoadedRegister, rows: Map<string, RegisterRow>, featureId: string, findings: FormFinding[] | null, now: Date): FeatureForm | undefined => {
    const feature = reg.features.find((f) => f.id === featureId);
    if (!feature) return undefined;
    return buildFormModel({
      project: { key: p.key, name: p.name }, feature, rows, capabilities: reg.capabilities, flows: reg.flows,
      outline: outlineOf(ctx.db, p.id), findings, now, extras: formExtras(ctx.db, p.id, feature),
    });
  };

  // ------------------------------------------------------------------ the list and the outline

  app.get(base, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const reg = loadRegister(ctx.db, p.id);
    const rows = rowMap(reg);
    const findings = openFindings(ctx, p.id);
    const outline = outlineOf(ctx.db, p.id);
    const out: FormsList = {
      outline: { source: outline.source, fileName: outline.fileName, headings: outline.headings, assumed: outline.assumed, uploadedAt: outline.uploadedAt, uploadedByRole: outline.uploadedByRole },
      slots: fillOutline(outline.headings),
      assumedNote: outline.assumed ? OUTLINE_ASSUMED_NOTE : null,
      features: reg.features.map((f) => ({
        id: f.id, name: f.name, anchor: f.anchor, rows: f.rowIds.length, size: f.size, signoff: f.signoff,
        signoffLabel: SIGNOFF_LABEL[f.signoff] ?? f.signoff, signoffSetByRole: f.signoffSetByRole, signoffSetAt: f.signoffSetAt, rev: f.rev,
        openItems: findings === null ? null : openItemCount({ feature: f, rows, findings }),
        fileName: formFileName(p.key, f.id),
      })),
      zipLimit: ZIP_LIMIT,
      checkAvailable: findings !== null,
      hasRegister: !!getImport(ctx.db, p.id, 'active'),
      rev: reg.rev,
    };
    noStore(res);
    res.json(out);
  }));

  // ------------------------------------------------------------------ the template

  app.post(`${base}/template`, write, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const err = await runUpload(req, res);
    if (err) return ctx.fail(res, 'invalid', err);
    const file = (req as Request & { file?: { buffer: Buffer; originalname: string; size: number } }).file;
    if (!file) return ctx.fail(res, 'invalid', 'Send the template in the form field named "file".');
    const name = decodeName(file.originalname).replace(/^.*[\\/]/, '').slice(0, 200);
    if (!/\.docx$/i.test(name)) return ctx.fail(res, 'invalid', 'A feature form template must be a Word document (.docx).');
    let headings: FormHeading[];
    try { headings = await readTemplateHeadings(file.buffer); } catch (e) {
      if (e instanceof TemplateError) return ctx.fail(res, 'invalid', e.message);
      throw e;
    }
    const dir = registerDir(ctx.dataDir, p.id);
    mkdirSync(dir, { recursive: true });
    const rawPath = join(dir, TEMPLATE_FILE);
    writeFileSync(rawPath, file.buffer);
    const u = ctx.user(req);
    const hash = sha256(file.buffer);
    const at = new Date().toISOString();
    const slots = fillOutline(headings);
    const matched = slots.filter((s) => s.kind === 'block' && headings.some((h) => h.text === s.heading)).length;
    const unmatched = slots.filter((s) => s.kind === 'unmatched').length;
    const added = slots.filter((s) => s.kind === 'block').length - matched;
    ctx.repo.transaction(() => {
      ctx.db.prepare(`insert into reqreg_template (project_id, file_name, sha256, raw_path, headings, uploaded_at, uploaded_by_role) values (?,?,?,?,?,?,?)
        on conflict(project_id) do update set file_name = excluded.file_name, sha256 = excluded.sha256, raw_path = excluded.raw_path,
        headings = excluded.headings, uploaded_at = excluded.uploaded_at, uploaded_by_role = excluded.uploaded_by_role`)
        .run(p.id, name, hash, rawPath, JSON.stringify(headings), at, u.role);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.form-template', p.key,
        `Feature form template uploaded: ${plural(file.size, 'byte')}, sha256 ${hash.slice(0, 16)}, ${plural(headings.length, 'heading')} (${matched} matched to a block, ${unmatched} to be completed by the team, ${added} ${added === 1 ? 'block' : 'blocks'} added by Document Forge).`);
    });
    const outline = outlineOf(ctx.db, p.id);
    noStore(res);
    res.status(201).json({ outline, slots: fillOutline(outline.headings) });
  }));

  app.delete(`${base}/template`, write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const t = getTemplate(ctx.db, p.id);
    if (!t) return ctx.fail(res, 'not-found', 'There is no template to remove. The forms already use the built-in outline.');
    ctx.repo.transaction(() => {
      ctx.db.prepare('delete from reqreg_template where project_id = ?').run(p.id);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.form-template-removed', p.key, `Feature form template removed (${plural(t.headings.length, 'heading')}). The forms use the built-in outline again.`);
    });
    rmSync(join(registerDir(ctx.dataDir, p.id), TEMPLATE_FILE), { force: true });
    const outline = outlineOf(ctx.db, p.id);
    noStore(res);
    res.json({ outline, slots: fillOutline(outline.headings) });
  }));

  // ------------------------------------------------------------------ one form, all forms

  // all.zip, <feature id>.docx and <feature id> share one path segment, because feature ids hold dots (F-2.1.1-01).
  app.get(`${base}/:file`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const file = String(req.params.file);
    const now = new Date();

    if (file === 'all.zip') {
      const reg = loadRegister(ctx.db, p.id);
      if (!reg.features.length) return ctx.fail(res, 'not-found', 'There are no features yet, so there are no forms. Group Dev requirements into features on Register > Features first.');
      if (reg.features.length > ZIP_LIMIT) {
        return ctx.fail(res, 'conflict', `This register has ${reg.features.length} features. One zip holds at most ${ZIP_LIMIT} forms, so nothing was made. Download the forms one by one from the list.`);
      }
      const rows = rowMap(reg);
      const findings = openFindings(ctx, p.id);
      const zip = new JSZip();
      const folder = `${p.key.replace(/[^A-Za-z0-9_-]/g, '_')}-feature-forms`;
      let rowCount = 0;
      for (const f of reg.features) {
        const m = modelOf(p, reg, rows, f.id, findings, now)!;
        rowCount += m.rowCount;
        zip.file(`${folder}/${m.fileName}`, await formDocx(m), { date: now });
      }
      const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
      audit(req, p, 'register.forms-download-all', p.key, `All feature forms downloaded as one zip: ${plural(reg.features.length, 'form')}, ${plural(rowCount, 'requirement')}, ${plural(buf.length, 'byte')}.`);
      noStore(res);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', contentDisposition(`${folder}.zip`));
      return res.send(buf);
    }

    const asWord = /\.docx$/i.test(file);
    const id = asWord ? file.slice(0, -5) : file;
    if (!FEATURE_ID.test(id)) return ctx.fail(res, 'not-found', 'There is no such feature in this register.');
    const reg = loadRegister(ctx.db, p.id);
    if (!reg.features.some((f) => f.id === id)) return ctx.fail(res, 'not-found', `There is no feature ${id} in this register.`);
    const findings = openFindings(ctx, p.id);
    const m = modelOf(p, reg, rowMap(reg), id, findings, now)!;
    noStore(res);
    if (!asWord) return res.json(m);
    const buf = await formDocx(m);
    audit(req, p, 'register.form-download', id, `Feature form downloaded as Word: feature ${id}, ${plural(m.rowCount, 'requirement')}, ${plural(buf.length, 'byte')}.`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', contentDisposition(m.fileName));
    res.send(buf);
  }));

};

export default register;
