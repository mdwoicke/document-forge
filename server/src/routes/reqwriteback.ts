// Register > Set up, write-back (design 13.3): the register workbook with Forge's changes, and recording Jira keys from
// the write-back workbook or a Jira export. Any signed-in role reads and downloads; an author or admin previews and
// records keys. A GET never writes, with one exception: the download (GET /writeback.xlsx) adds one audit entry with
// counts only, as the other register downloads do; GET /writeback (the counts) writes nothing at all. The key preview
// writes nothing; the confirm takes the same file again with the revision and the preview's planHash and is refused when
// either no longer matches. The uploaded file is read in memory and never kept; nothing here calls a model or Jira.
// Audit entries hold counts only.
import multer from 'multer';
import { existsSync, readFileSync } from 'node:fs';
import type { Request, Response } from 'express';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import { ensureRegisterTables, getImport, getRev, bumpRev, loadFeatures, loadRowRecords, loadRows, modeInfo } from '../reqregister/store.ts';
import { workbookOf } from '../reqregister/importer.ts';
import {
  FILL_WORDS, LOST, NOT_VERIFIED, SURVIVES, WritebackError, changesSheetNameOfRaw, planWriteback, riskyParts, viewOfRaw, writebackBytes, type WritebackPlan,
} from '../reqregister/writeback.ts';
import {
  JOIN_LABEL, KeyFileError, MAX_KEY_FILE_BYTES, SOURCE_LABEL, fileSha256, planForScreen, planKeys, readKeyFile, targetRef,
  type KeyPlan, type PlanItem, type RegisterView,
} from '../reqregister/keyload.ts';

/** What the panel says about a Jira export's layout. */
export const JIRA_EXPORT_ASSUMED = 'The layout of a Jira export differs from site to site. Document Forge looks for a column headed "Issue key" (or "Key") and joins each line by a Register ID column, else the Register ID line the Jira file writes in each Description, else an exact Summary. A line joined by an ID must also agree with this register by its Summary, its Description or (in shared Jira mode) its team label, because every register numbers its rows from R-0001. This layout is ASSUMED from Jira\'s usual CSV export until your own site\'s export is tried.';
export const JOIN_ORDER = [
  'The write-back workbook: by its Register ID column (or "Forge Register ID" when Document Forge added that one), checked against the sheet, the row number and the Final Requirement text.',
  'A Jira export, first: a column headed "Register ID" (also "Custom field (Register ID)").',
  'Then: the line "Register ID: R-0007" in the Description (or "Feature ID: F-2.1.1-01" for a feature anchor issue).',
  'A line joined by either of those two must also agree with this register, because every register numbers its rows from R-0001 and a shared Jira site holds other teams\' issues. Every check the file allows must pass, and at least one must be possible: the Summary must be the one the Jira file gives that story or feature anchor; in shared Jira mode the Labels must hold this project\'s team label; the Description\'s requirement block must give back the row\'s text (for a feature anchor, its name). A blank Summary or Description cell is not a check. A line nothing can check is refused.',
  'Then: a Summary exactly equal to the one the Jira file gives that story or feature anchor, when only one has it.',
  'Sub-tasks, epics, parent epics and the initiative are counted apart and never joined.',
];

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_KEY_FILE_BYTES, files: 1, fields: 10, fieldSize: 2 * 1024 * 1024 } });
function readUpload(req: Request, res: Response): Promise<string | undefined> {
  return new Promise((resolve) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (!err) return resolve(undefined);
      const code = (err as { code?: string }).code;
      if (code === 'LIMIT_FILE_SIZE') return resolve('The file is larger than 20 MB. Export only this project\'s issues and try again.');
      if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') return resolve('Upload one file at a time in the form field named "file".');
      resolve('The upload could not be read. Choose the file again.');
    });
  });
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

export interface WritebackInfo {
  hasRegister: boolean;
  /** False when there is no kept workbook to write back into; `why` says so. */
  available: boolean;
  why: string | null;
  fileName: string | null;
  downloadName: string | null;
  sheet: string | null;
  headerRow: number | null;
  rev: number;
  plan: Pick<WritebackPlan, 'counts' | 'columns' | 'rows' | 'missingRows'> | null;
  /** The name the changes sheet gets in the download ("Forge changes", or "Forge changes (2)" when that name is taken). */
  changesSheet: string | null;
  /** The one word for the fill of every cell Forge wrote. */
  fillWords: string;
  skipped: WritebackPlan['skipped'];
  rowsWithKeys: number;
  featuresWithKeys: number;
  features: number;
  survives: string[];
  lost: string[];
  notVerified: string[];
  /** What the kept workbook holds that may not come through, found in its file list. */
  inYourFile: string[];
  jiraExportAssumed: string;
  joinOrder: string[];
  keyFileLimitMb: number;
}

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/register/writeback';
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');

  /** The active import with its kept file and the plan, or a plain refusal sent. */
  const prepared = async (res: Response, p: Project, send = true): Promise<{ plan: WritebackPlan; kept: Buffer; fileName: string; changesSheet: string } | { why: string } | undefined> => {
    const rec = getImport(ctx.db, p.id, 'active');
    if (!rec || !rec.mapping) { if (send) ctx.fail(res, 'not-found', 'This project has no register yet. Import one on Register > Set up first.'); return send ? undefined : { why: 'This project has no register yet.' }; }
    if (!existsSync(rec.rawPath)) {
      const why = 'The kept copy of the register workbook is missing, so nothing can be written back. Upload the register again on Set up (as a newer copy).';
      if (send) ctx.fail(res, 'conflict', why);
      return send ? undefined : { why };
    }
    try {
      const raw = await workbookOf(rec);
      // every row with where it was last read (gone rows too): a column holding only their ids or keys on their own
      // sheet rows is Forge's own
      const all = loadRowRecords(ctx.db, p.id).map((r) => ({ id: r.id, sheet: r.sheet, rowNo: r.row_no, jiraKey: r.jira_key }));
      const plan = planWriteback(viewOfRaw(raw, rec.mapping.registerSheet), rec.mapping, loadRows(ctx.db, p.id), loadFeatures(ctx.db, p.id), { rows: all });
      return { plan, kept: readFileSync(rec.rawPath), fileName: rec.fileName, changesSheet: changesSheetNameOfRaw(raw, plan) };
    } catch (e) {
      if (!(e instanceof WritebackError)) throw e;
      if (send) ctx.fail(res, 'conflict', e.message);
      return send ? undefined : { why: e.message };
    }
  };
  const downloadName = (p: Project, fileName: string) => {
    const stem = fileName.replace(/\.xlsx$/i, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'register';
    return `${p.key.replace(/[^\w-]/g, '')}-${stem}-with-forge-changes.xlsx`;
  };

  app.get(base, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const got = await prepared(res, p, false);
    const rows = loadRows(ctx.db, p.id);
    const features = loadFeatures(ctx.db, p.id);
    const rec = getImport(ctx.db, p.id, 'active');
    const ok = got && 'plan' in got ? got : undefined;
    const out: WritebackInfo = {
      hasRegister: !!rec, available: !!ok, why: got && 'why' in got ? got.why : null, fileName: rec?.fileName ?? null,
      downloadName: ok ? downloadName(p, ok.fileName) : null, sheet: ok?.plan.sheet ?? null, headerRow: ok?.plan.headerRow ?? null, rev: getRev(ctx.db, p.id),
      plan: ok ? { counts: ok.plan.counts, columns: ok.plan.columns, rows: ok.plan.rows, missingRows: ok.plan.missingRows.slice(0, 50) } : null,
      changesSheet: ok?.changesSheet ?? null, fillWords: FILL_WORDS,
      skipped: ok ? ok.plan.skipped.slice(0, 100) : [],
      rowsWithKeys: rows.filter((r) => r.jiraKey).length, featuresWithKeys: features.filter((f) => f.jiraKey).length, features: features.length,
      survives: SURVIVES, lost: LOST, notVerified: NOT_VERIFIED, inYourFile: ok ? await riskyParts(ok.kept) : [],
      jiraExportAssumed: JIRA_EXPORT_ASSUMED, joinOrder: JOIN_ORDER, keyFileLimitMb: MAX_KEY_FILE_BYTES / 1024 / 1024,
    };
    noStore(res);
    res.json(out);
  }));

  app.get(`${base}.xlsx`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const got = await prepared(res, p);
    if (!got || !('plan' in got)) return;
    const bytes = await writebackBytes(got.kept, got.plan, { projectKey: p.key, madeAt: new Date(), risky: await riskyParts(got.kept) });
    // a download is the one GET that adds an audit entry (counts only), as the other register downloads do
    const u = ctx.user(req);
    const c = got.plan.counts;
    ctx.repo.audit({
      userId: u.id, userName: u.displayName, projectId: p.id, action: 'register.writeback-export', target: p.key,
      detail: `Register downloaded with Document Forge's changes: ${plural(c.solution, 'Solution cell')}, ${plural(c.feature, 'Feature cell')}, ${plural(c.jiraKey, 'Jira key')}, ${plural(c.registerId, 'Register ID')}, ${plural(c.headers, 'column heading')} written; ${plural(c.skipped, 'cell')} not written; ${plural(bytes.length, 'byte')}.`,
    });
    noStore(res);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName(p, got.fileName)}"`);
    res.send(bytes);
  }));

  // ------------------------------------------------------------------ recording Jira keys

  const viewOf = (p: Project): RegisterView | undefined => {
    const rec = getImport(ctx.db, p.id, 'active');
    if (!rec?.mapping) return undefined;
    const mode = modeInfo(ctx.db, p.id, p.key);
    return {
      mapping: rec.mapping,
      // the team label is checked only in shared Jira mode (keyload.ts agreeWith)
      teamLabel: mode.sharedJira ? mode.teamLabel : null,
      rows: loadRowRecords(ctx.db, p.id).map((r) => ({ id: r.id, sheet: r.sheet, rowNo: r.row_no, requirement: r.requirement, textHash: r.text_hash, jiraKey: r.jira_key, excluded: !!r.excluded, gone: !!r.gone })),
      features: loadFeatures(ctx.db, p.id).map((f) => ({ id: f.id, name: f.name, jiraKey: f.jiraKey })),
      rev: getRev(ctx.db, p.id),
    };
  };

  /** Reads the uploaded file and plans it, or sends the refusal. */
  const planUpload = async (req: Request, res: Response, p: Project): Promise<{ plan: KeyPlan; bytes: number; sha: string } | undefined> => {
    const err = await readUpload(req, res);
    if (err) { ctx.fail(res, 'invalid', err); return undefined; }
    const file = (req as Request & { file?: { buffer: Buffer; size: number } }).file;
    if (!file) { ctx.fail(res, 'invalid', 'Send the write-back workbook or a Jira export in the form field named "file".'); return undefined; }
    const reg = viewOf(p);
    if (!reg) { ctx.fail(res, 'not-found', 'This project has no register yet. Import one on Register > Set up first.'); return undefined; }
    try {
      const kf = await readKeyFile(file.buffer);
      const sha = fileSha256(file.buffer);
      return { plan: planKeys(kf, reg, sha), bytes: file.size, sha };
    } catch (e) {
      if (e instanceof KeyFileError) { ctx.fail(res, 'invalid', e.message); return undefined; }
      throw e;
    }
  };

  app.post(`${base}/keys/preview`, write, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const got = await planUpload(req, res, p);
    if (!got) return;
    noStore(res);
    res.json({ plan: planForScreen(got.plan), rev: getRev(ctx.db, p.id), sourceLabel: SOURCE_LABEL[got.plan.source], joinLabels: JOIN_LABEL });
  }));

  app.post(`${base}/keys/confirm`, write, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const got = await planUpload(req, res, p);
    if (!got) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rev = Number(body.rev);
    const planHash = typeof body.planHash === 'string' ? body.planHash : '';
    if (!Number.isInteger(rev) || !/^[0-9a-f]{64}$/.test(planHash)) return ctx.fail(res, 'invalid', 'Send the same file again with rev and planHash from the preview.');
    if (rev !== getRev(ctx.db, p.id)) return ctx.fail(res, 'conflict', 'The register changed after the preview. Nothing was recorded. Preview the file again.');
    if (planHash !== got.plan.planHash) return ctx.fail(res, 'conflict', 'This is not what the preview showed: the file or the register is different now. Nothing was recorded. Preview the file again.');
    const replaceAll = body.replaceAll === '1' || body.replaceAll === 'true';
    let chosen: string[] = [];
    if (typeof body.replace === 'string' && body.replace) {
      try { const v = JSON.parse(body.replace) as unknown; if (Array.isArray(v) && v.every((x) => typeof x === 'string')) chosen = v as string[]; else throw new Error('x'); } catch {
        return ctx.fail(res, 'invalid', 'replace is a list of the rows and features whose key may be replaced, as the preview gave them.');
      }
    }
    const replaceable = new Set(got.plan.replaces.map(targetRef));
    const strange = chosen.filter((c) => !replaceable.has(c));
    if (strange.length) return ctx.fail(res, 'invalid', `${plural(strange.length, 'item')} ticked for replacing ${strange.length === 1 ? 'is' : 'are'} not a key the preview would replace. Preview the file again.`);
    const tick = new Set(replaceAll ? [...replaceable] : chosen);
    const items: PlanItem[] = [...got.plan.writes, ...got.plan.replaces.filter((r) => tick.has(targetRef(r)))];
    if (!items.length) return ctx.fail(res, 'invalid', 'Nothing would be recorded: the file gives no new key, and no key to replace is ticked. Nothing was changed.');
    const u = ctx.user(req);
    const at = new Date().toISOString();
    let stale = false;
    ctx.repo.transaction(() => {
      if (getRev(ctx.db, p.id) !== rev) { stale = true; return; }
      const upRow = ctx.db.prepare('update reqreg_row set jira_key = ? where project_id = ? and id = ? and gone = 0');
      const upFeat = ctx.db.prepare('update reqreg_feature set jira_key = ?, updated_at = ? where project_id = ? and id = ?');
      for (const it of items) {
        if (it.kind === 'row') upRow.run(it.key, p.id, it.id); else upFeat.run(it.key, at, p.id, it.id);
      }
      if (items.length) bumpRev(ctx.db, p.id);
      const rows = items.filter((x) => x.kind === 'row').length;
      ctx.repo.audit({
        userId: u.id, userName: u.displayName, projectId: p.id, action: 'register.keys-recorded', target: `${items.length} keys`,
        detail: `Jira keys recorded from ${SOURCE_LABEL[got.plan.source]}: ${plural(rows, 'row')} and ${plural(items.length - rows, 'feature')} got a key (${plural(items.filter((x) => x.from).length, 'key')} replaced after a tick, ${plural(got.plan.replaces.length - items.filter((x) => x.from).length, 'replacement')} not ticked and left as they were); ${plural(got.plan.unchanged, 'key')} already recorded; ${plural(got.plan.refused.length, 'line')} refused; ${plural(got.plan.blank, 'line')} with no key; file sha256 ${got.sha.slice(0, 16)}, ${plural(got.bytes, 'byte')}. The file was not kept.`,
      });
    });
    if (stale) return ctx.fail(res, 'conflict', 'The register changed after the preview. Nothing was recorded. Preview the file again.');
    noStore(res);
    res.json({
      recorded: { rows: items.filter((x) => x.kind === 'row').length, features: items.filter((x) => x.kind === 'feature').length, replaced: items.filter((x) => x.from).length },
      notReplaced: got.plan.replaces.length - items.filter((x) => x.from).length, refused: got.plan.refused.length, unchanged: got.plan.unchanged, rev: getRev(ctx.db, p.id),
    });
  }));
};
