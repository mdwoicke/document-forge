// Register > Baseline (design 13.4): the current-system Jira mapping document, its column mapping, a tag per register row
// (Carried, Changed or New: suggestions computed on every read, stored only when a person confirms), and the features
// that existed before. Any signed-in role reads and downloads; an author or admin changes. Every write takes the
// register's `rev` (409 when it moved on), is one transaction, raises the revision and is audited with ids, counts and
// lengths only (never a cell's text, a group name or the file name). Rules only: no model reads either file, and the
// register's own cells (New for new system among them) are never written here.
import express from 'express';
import multer from 'multer';
import { readFileSync } from 'node:fs';
import type { Request, Response } from 'express';
import { z } from 'zod';
import ExcelJS from 'exceljs';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import { BASELINE_TAG_LABEL, BASELINE_TAGS, type BaselineMapping, type RegisterBaselineItem } from '../../../shared/reqregister.ts';
import {
  BASELINE_ASSUMED_NOTE, BASELINE_PAGE, CHANGED_THRESHOLD, MAX_BASELINE_BYTES, MAX_BASELINE_CANDIDATES, MAX_BASELINE_MB, MAX_BASELINE_PAGE, MEASURE_TEXT,
  ROW_STATE_FILTERS, ROW_TAG_FILTERS, STATE_LABEL, TAG_MEANING, shownText, type BaselineItemRef, type BaselineRowLine, type BaselineRowsPage, type BaselineSummary,
  type BaselineWriteResult, type RowStateFilter, type RowTagFilter,
} from '../../../shared/reqregister-baseline.ts';
import { decodeName } from './intake.ts';
import { bumpRev, ensureRegisterTables, getImport, getRev, loadBaseline, loadFeatures } from '../reqregister/store.ts';
import { BaselineError, guessMapping, itemsOf, kindOf, mappingProblem, previewSheets, readBaseline, type BaselineSheet } from '../reqregister/baseline-read.ts';
import {
  clearOrphanTags, clearTags, computeBaseline, confirmMapping, ensureBaselineColumns, keepFile, loadPreview, removeBaseline, removeFiles, savePending,
  setFeatureLink, storeTags, type TagWrite,
} from '../reqregister/baseline-store.ts';
import { safeCell } from '../reqregister/verbatim.ts';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BASELINE_BYTES, files: 1, fields: 5 } });
function runUpload(req: Request, res: Response): Promise<string | undefined> {
  return new Promise((resolve) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (!err) return resolve(undefined);
      const code = (err as { code?: string }).code;
      if (code === 'LIMIT_FILE_SIZE') return resolve(`The file is larger than the ${MAX_BASELINE_MB} MB limit. Nothing was kept.`);
      if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') return resolve('Upload one file at a time in the form field named "file".');
      resolve('The upload could not be read. Nothing was kept.');
    });
  });
}

const Rev = z.number().int().min(0);
const Column = z.number().int().min(1).max(16384).optional();
const MappingBody = z.object({
  sheet: z.string().min(1).max(200),
  headerRow: z.number().int().min(1).max(1_048_576),
  columns: z.object({ key: Column, summary: Column, description: Column, group: Column }).strict(),
  rev: Rev,
}).strict();
const RowId = z.string().regex(/^R-\d{4,}$/);
const TagsBody = z.object({
  rowIds: z.array(RowId).min(1).max(20000),
  tag: z.enum(BASELINE_TAGS).optional(),
  itemId: z.string().trim().min(1).max(200).optional(),
  confirmed: z.boolean(),
  rev: Rev,
}).strict();
const FeatureBody = z.object({ group: z.string().max(2000).nullable(), rev: Rev }).strict();
const DeleteBody = z.object({ rev: Rev }).strict();
const FEATURE_ID = /^F-\d+(\.\d+)*-\d{2,}$/;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const CELL_MAX = 32767;
const CUT_NOTE = ' ... (cut here: Excel holds at most 32,767 characters in a cell)';
const xcell = (s: string | number | null | undefined): string => {
  const v = safeCell(String(s ?? ''));
  return v.length <= CELL_MAX ? v : v.slice(0, CELL_MAX - CUT_NOTE.length - 1) + CUT_NOTE;
};

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  ensureBaselineColumns(ctx.db);
  const json = express.json({ limit: '2mb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/register/baseline';
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');
  const audit = (req: Request, p: Project, action: string, target: string, detail: string): void => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action, target, detail });
  };
  const hasRegister = (p: Project) => !!getImport(ctx.db, p.id, 'active');
  const needRegister = (res: Response, p: Project): boolean => {
    if (hasRegister(p)) return true;
    ctx.fail(res, 'not-found', 'This project has no register yet. Import the register on Register > Set up first.');
    return false;
  };
  const staleRev = (res: Response, p: Project, rev: number): boolean => {
    if (rev === getRev(ctx.db, p.id)) return false;
    ctx.fail(res, 'conflict', 'The register changed after you opened this page. Nothing was changed. Refresh, look again and repeat the action.');
    return true;
  };
  const parse = <T>(res: Response, schema: z.ZodType<T>, body: unknown, help: string): T | undefined => {
    const r = schema.safeParse(body ?? {});
    if (!r.success) { ctx.fail(res, 'invalid', help); return undefined; }
    return r.data;
  };
  const answer = (res: Response, p: Project, message: string, count: number) => {
    const out: BaselineWriteResult = { message, count, rev: getRev(ctx.db, p.id) };
    noStore(res);
    res.json(out);
  };
  /** The sheets of the kept file (read only). */
  const keptSheets = async (rawPath: string, fileName: string): Promise<BaselineSheet[]> => readBaseline(readFileSync(rawPath), kindOf(fileName) ?? 'xlsx');

  /** An item as served: bidirectional and control characters removed from what is shown (the stored text, which the
   *  compare reads, is left as typed). */
  const itemRef = (i: RegisterBaselineItem | undefined): BaselineItemRef | null =>
    (i ? { id: i.id, key: shownText(i.key), group: shownText(i.group), text: shownText(i.text), sheet: i.sheet, rowNo: i.rowNo } : null);
  /** The revision moved on while the compare ran: checked again inside a write's transaction. */
  class Moved extends Error {}

  // ------------------------------------------------------------------ reads

  app.get(base, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const c = await computeBaseline(ctx.db, p.id);
    const f = c.base.file;
    let pending: BaselineSummary['pending'] = null;
    if (f && !f.confirmed) {
      // the preview stored at upload: a read never opens the kept file again
      const sheets = loadPreview(ctx.db, p.id);
      const guess = f.mapping ?? { sheet: '', headerRow: 1, columns: {} };
      pending = sheets ? { sheets, guess } : { sheets: [], guess, missing: true };
    }
    const out: BaselineSummary = {
      projectKey: p.key, hasRegister: hasRegister(p), rev: getRev(ctx.db, p.id),
      file: f ? { fileName: f.fileName, bytes: f.bytes, uploadedAt: f.uploadedAt, uploadedByRole: f.uploadedByRole, confirmed: f.confirmed, mapping: f.mapping } : null,
      pending,
      items: f?.confirmed ? c.base.items.length : 0,
      groups: c.view.groups,
      counts: c.view.counts,
      rowsTotal: c.view.rows.length,
      stale: c.view.stale,
      orphaned: c.view.orphaned,
      capped: c.view.capped,
      candidateCap: MAX_BASELINE_CANDIDATES,
      disagreements: c.view.disagreements,
      features: c.view.features,
      unfeatured: c.view.unfeatured,
      threshold: CHANGED_THRESHOLD,
      hasDecisions: c.base.tags.length > 0 || c.base.features.length > 0,
    };
    noStore(res);
    res.json(out);
  }));

  app.get(`${base}/rows`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const tag = (str(req.query.tag) ?? 'all') as RowTagFilter;
    const state = (str(req.query.state) ?? 'all') as RowStateFilter;
    if (!(ROW_TAG_FILTERS as readonly string[]).includes(tag)) return ctx.fail(res, 'invalid', `The tag filter is one of ${ROW_TAG_FILTERS.join(', ')}.`);
    if (!(ROW_STATE_FILTERS as readonly string[]).includes(state)) return ctx.fail(res, 'invalid', `The state filter is one of ${ROW_STATE_FILTERS.join(', ')}.`);
    const offset = Math.max(0, Number.parseInt(str(req.query.offset) ?? '0', 10) || 0);
    const limit = Math.min(MAX_BASELINE_PAGE, Math.max(1, Number.parseInt(str(req.query.limit) ?? String(BASELINE_PAGE), 10) || BASELINE_PAGE));
    const q = str(req.query.q)?.trim().toLowerCase().slice(0, 200);
    const c = await computeBaseline(ctx.db, p.id);
    const rowById = new Map(c.reg.rows.map((r) => [r.id, r]));
    const itemById = new Map(c.base.items.map((i) => [i.id, i]));
    const hits = c.view.rows.filter((v) => {
      if (tag !== 'all' && v.tag !== tag) return false;
      if (state !== 'all' && v.state !== state) return false;
      if (q) { const r = rowById.get(v.rowId)!; if (!`${r.id}\n${r.requirement}`.toLowerCase().includes(q)) return false; }
      return true;
    });
    const lines: BaselineRowLine[] = hits.slice(offset, offset + limit).map((v) => {
      const r = rowById.get(v.rowId)!;
      return {
        rowId: r.id, sheet: r.sheet, rowNo: r.rowNo, requirement: r.requirement, excluded: r.excluded, newForNew: r.newForNew,
        featureId: c.reg.featureByRow.get(r.id) ?? null, tag: v.tag, state: v.state, score: v.score, item: itemRef(v.itemId ? itemById.get(v.itemId) : undefined),
        suggestion: { tag: v.suggestion.tag, score: v.suggestion.score, item: itemRef(v.suggestion.itemId ? itemById.get(v.suggestion.itemId) : undefined), capped: v.suggestion.capped },
        stored: v.stored ? { tag: v.stored.tag, item: itemRef(v.stored.itemId ? itemById.get(v.stored.itemId) : undefined), byRole: v.stored.byRole, at: v.stored.at } : null,
      };
    });
    const page: BaselineRowsPage = {
      rows: lines, total: hits.length, offset, limit, rev: getRev(ctx.db, p.id),
      suggestedIds: hits.filter((v) => v.state !== 'confirmed').map((v) => v.rowId),
    };
    noStore(res);
    res.json(page);
  }));

  // ------------------------------------------------------------------ the document

  app.post(`${base}/upload`, write, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const err = await runUpload(req, res);
    if (err) return ctx.fail(res, 'invalid', err);
    const file = (req as Request & { file?: { buffer: Buffer; originalname: string; size: number } }).file;
    const revText = (req.body as Record<string, unknown> | undefined)?.rev;
    if (!file) return ctx.fail(res, 'invalid', 'Send the current-system document in the form field named "file", with the field "rev".');
    const rev = typeof revText === 'string' && /^\d{1,12}$/.test(revText) ? Number(revText) : undefined;
    if (rev === undefined) return ctx.fail(res, 'invalid', 'Send the register revision you saw in the form field named "rev".');
    if (!needRegister(res, p) || staleRev(res, p, rev)) return;
    const name = decodeName(file.originalname).replace(/^.*[\\/]/, '').slice(0, 200);
    const kind = kindOf(name);
    if (!kind) return ctx.fail(res, 'invalid', 'The current-system document must be an Excel workbook (.xlsx) or a CSV file (.csv). Nothing was kept.');
    const existing = loadBaseline(ctx.db, p.id).file;
    if (existing?.confirmed) return ctx.fail(res, 'conflict', 'A current-system document is already in use. Delete it first (its confirmed tags and feature links go with it), then upload the new one.');
    let sheets: BaselineSheet[];
    try { sheets = await readBaseline(file.buffer, kind); } catch (e) {
      if (e instanceof BaselineError) return ctx.fail(res, 'invalid', e.message);
      throw e;
    }
    if (!sheets.some((s) => s.rows.length)) return ctx.fail(res, 'invalid', 'The document has no rows with text. Nothing was kept.');
    const guess = guessMapping(sheets);
    const preview = previewSheets(sheets);
    const u = ctx.user(req);
    ctx.repo.transaction(() => {
      const rawPath = keepFile(ctx.dataDir, p.id, file.buffer, kind);
      savePending(ctx.db, p.id, { fileName: name, bytes: file.buffer, rawPath, guess, preview, role: u.role, at: new Date().toISOString() });
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.baseline-upload', p.key,
        `Current-system document uploaded for mapping: ${plural(file.size, 'byte')}, ${plural(sheets.length, 'sheet')}, ${kind}; Forge guessed header row ${guess.headerRow} and ${plural(Object.keys(guess.columns).length, 'column')}. No item was written.`);
    });
    noStore(res);
    res.status(201).json({ rev: getRev(ctx.db, p.id), sheets: preview, guess, message: `Read ${plural(sheets.length, 'sheet')}. Check the columns below and confirm them.` });
  }));

  app.post(`${base}/confirm`, write, json, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const b = parse(res, MappingBody, req.body, 'Send { sheet, headerRow, columns: { key, summary, description, group }, rev } with 1-based column numbers.');
    if (!b) return;
    if (!needRegister(res, p) || staleRev(res, p, b.rev)) return;
    const base0 = loadBaseline(ctx.db, p.id);
    const f = base0.file;
    if (!f) return ctx.fail(res, 'not-found', 'There is no current-system document to map. Upload it first.');
    if (f.confirmed && (base0.tags.length || base0.features.length)) {
      return ctx.fail(res, 'conflict', 'The columns cannot change now that tags or feature links are confirmed against these items. Delete the document and upload it again to map it afresh.');
    }
    let sheets: BaselineSheet[];
    try { sheets = await keptSheets(f.rawPath, f.fileName); } catch (e) {
      if (e instanceof BaselineError) return ctx.fail(res, 'invalid', e.message);
      throw e;
    }
    const sheet = sheets.find((s) => s.name === b.sheet);
    const headerTexts: NonNullable<BaselineMapping['headerTexts']> = {};
    const columns: BaselineMapping['columns'] = {};
    for (const k of ['key', 'summary', 'description', 'group'] as const) {
      const col = b.columns[k];
      if (col === undefined) continue;
      columns[k] = col;
      const h = sheet?.rows.find((r) => r.rowNo === b.headerRow)?.cells[col - 1] ?? '';
      headerTexts[k] = h.slice(0, 200);
    }
    const m: BaselineMapping = { sheet: b.sheet, headerRow: b.headerRow, columns, headerTexts };
    const problem = mappingProblem(sheets, m);
    if (problem) return ctx.fail(res, 'invalid', `${problem} Nothing was changed.`);
    let parsed: ReturnType<typeof itemsOf>;
    try { parsed = itemsOf(sheets, m); } catch (e) {
      if (e instanceof BaselineError) return ctx.fail(res, 'invalid', e.message);
      throw e;
    }
    if (!parsed.items.length) return ctx.fail(res, 'invalid', 'No item has a key or a text below that header row with these columns. Nothing was changed.');
    const items = ctx.repo.transaction(() => {
      const out = confirmMapping(ctx.db, p.id, m, parsed.items);
      bumpRev(ctx.db, p.id);
      const groups = new Set(out.map((i) => i.group).filter(Boolean)).size;
      audit(req, p, 'register.baseline-mapping', p.key,
        `Current-system columns confirmed: header row ${m.headerRow}, columns ${Object.entries(columns).map(([k, v]) => `${k}=${v}`).join(', ')}; ${plural(out.length, 'item')} read, ${plural(groups, 'old feature or epic name', 'old feature or epic names')}${parsed.cut ? `, ${plural(parsed.cut, 'item text')} cut at the length limit` : ''}.`);
      return out;
    });
    answer(res, p, `${plural(items.length, 'item')} read from the current-system document. Every register row now has a suggested tag.${parsed.cut ? ` ${plural(parsed.cut, 'item text was', 'item texts were')} longer than 30,000 characters and cut.` : ''}`, items.length);
  }));

  app.delete(base, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const b = parse(res, DeleteBody, req.body, 'Send { rev }.');
    if (!b) return;
    if (staleRev(res, p, b.rev)) return;
    if (!loadBaseline(ctx.db, p.id).file) return ctx.fail(res, 'not-found', 'There is no current-system document to delete.');
    const gone = ctx.repo.transaction(() => {
      const r = removeBaseline(ctx.db, p.id);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.baseline-removed', p.key, `Current-system document deleted with ${plural(r.items, 'item')}, ${plural(r.tags, 'confirmed tag')} and ${plural(r.features, 'feature link')}. The register itself is unchanged.`);
      return r;
    });
    removeFiles(ctx.dataDir, p.id);
    answer(res, p, `The current-system document is deleted, with ${plural(gone.items, 'item')}, ${plural(gone.tags, 'confirmed tag')} and ${plural(gone.features, 'feature link')}. The register is unchanged.`, gone.items);
  }));

  // ------------------------------------------------------------------ tags and features

  app.put(`${base}/tags`, write, json, ctx.h(async (req, res) => {
    try { await putTags(req, res); } catch (e) {
      if (e instanceof Moved) return ctx.fail(res, 'conflict', 'The register changed after you opened this page. Nothing was changed. Refresh, look again and repeat the action.');
      throw e;
    }
  }));
  const putTags = async (req: Request, res: Response): Promise<void> => {
    const p = ctx.project(req, res);
    if (!p) return;
    const b = parse(res, TagsBody, req.body, 'Send { rowIds, confirmed, rev } and, to change a tag, tag (carried, changed or new) and itemId (an item id or key).');
    if (!b) return;
    if (!needRegister(res, p) || staleRev(res, p, b.rev)) return;
    const c = await computeBaseline(ctx.db, p.id);
    if (staleRev(res, p, b.rev)) return;
    if (!c.base.file?.confirmed) return ctx.fail(res, 'conflict', 'Confirm the columns of the current-system document first: there are no items to tag against yet.');
    const viewById = new Map(c.view.rows.map((v) => [v.rowId, v]));
    const rowById = new Map(c.reg.rows.map((r) => [r.id, r]));
    const ids = [...new Set(b.rowIds)];
    const missing = ids.filter((id) => !viewById.has(id));
    if (missing.length) return ctx.fail(res, 'invalid', `${plural(missing.length, 'row is', 'rows are')} not in this register: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ' and more' : ''}. Nothing was changed.`);
    const u = ctx.user(req);
    const at = new Date().toISOString();

    if (!b.confirmed) {
      if (b.tag || b.itemId) return ctx.fail(res, 'invalid', 'To clear a tag send only { rowIds, confirmed: false, rev }.');
      const n = ctx.repo.transaction(() => {
        if (getRev(ctx.db, p.id) !== b.rev) throw new Moved();
        const k = clearTags(ctx.db, p.id, ids);
        bumpRev(ctx.db, p.id);
        audit(req, p, 'register.baseline-tags-cleared', p.key, `Baseline tags cleared on ${plural(k, 'row')} of ${ids.length} sent; they are suggestions again.`);
        return k;
      });
      return answer(res, p, n ? `${plural(n, 'tag')} cleared. ${n === 1 ? 'That row shows its' : 'Those rows show their'} suggestion again.` : 'Nothing was confirmed on those rows, so nothing changed.', n);
    }

    let item: RegisterBaselineItem | undefined;
    if (b.itemId) {
      if (b.tag === 'new') return ctx.fail(res, 'invalid', 'A row tagged New matches no current-system item. Leave the item out.');
      item = c.base.items.find((i) => i.id === b.itemId);
      if (!item) {
        const byKey = c.base.items.filter((i) => i.key.trim() && i.key.trim().toLowerCase() === b.itemId!.toLowerCase());
        if (byKey.length > 1) return ctx.fail(res, 'invalid', `${byKey.length} items have that key. Use the item id (B-0001 and up) instead. Nothing was changed.`);
        item = byKey[0];
      }
      if (!item) return ctx.fail(res, 'invalid', 'There is no current-system item with that id or key. Nothing was changed.');
    }
    const writes: TagWrite[] = [];
    const refused: string[] = [];
    let kept = 0;
    for (const id of ids) {
      const v = viewById.get(id)!;
      const r = rowById.get(id)!;
      if (!b.tag) {
        // confirm the suggestion as shown (a row already confirmed keeps its tag)
        if (v.state === 'confirmed') { kept++; continue; }
        writes.push({ rowId: id, tag: v.suggestion.tag, itemId: v.suggestion.itemId, rowTextHash: r.textHash });
        continue;
      }
      if (b.tag === 'new') { writes.push({ rowId: id, tag: 'new', itemId: null, rowTextHash: r.textHash }); continue; }
      const itemId = item?.id ?? (v.tag !== 'new' && v.itemId ? v.itemId : v.suggestion.itemId);
      if (!itemId) { refused.push(id); continue; }
      writes.push({ rowId: id, tag: b.tag, itemId, rowTextHash: r.textHash });
    }
    if (refused.length) return ctx.fail(res, 'invalid', `Choose the current-system item ${refused.length === 1 ? `${refused[0]} matches` : `these rows match (${refused.slice(0, 10).join(', ')})`}: no item is suggested for ${refused.length === 1 ? 'it' : 'them'}. Nothing was changed.`);
    if (writes.length) {
      ctx.repo.transaction(() => {
        if (getRev(ctx.db, p.id) !== b.rev) throw new Moved();
        storeTags(ctx.db, p.id, writes, u.role, at);
        bumpRev(ctx.db, p.id);
        const by = BASELINE_TAGS.map((t) => `${t} ${writes.filter((w) => w.tag === t).length}`).join(', ');
        audit(req, p, b.tag ? 'register.baseline-tags-set' : 'register.baseline-tags-confirmed', p.key,
          `Baseline tags ${b.tag ? `set to ${b.tag}` : 'confirmed as suggested'} on ${plural(writes.length, 'row')} (${by})${item ? `, matched to ${item.id}` : ''}${kept ? `; ${kept} already confirmed left as they were` : ''}.`);
      });
    }
    const label = b.tag ? BASELINE_TAG_LABEL[b.tag] : null;
    answer(res, p, writes.length
      ? `${plural(writes.length, 'row')} ${label ? `confirmed as ${label}${item ? ` against ${item.key || item.id}` : ''}` : 'confirmed as suggested'}.${kept ? ` ${plural(kept, 'row was', 'rows were')} already confirmed and left as ${kept === 1 ? 'it was' : 'they were'}.` : ''}`
      : 'Every row sent was already confirmed. Nothing changed.', writes.length);
  };

  // Confirmed tags whose row is no longer in the register (a replacement that edits a requirement gives the row a new id,
  // rows being matched by their text). They are listed on the tab and cleared only by a person, here.
  app.delete(`${base}/orphans`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const b = parse(res, DeleteBody, req.body, 'Send { rev }.');
    if (!b) return;
    if (!needRegister(res, p) || staleRev(res, p, b.rev)) return;
    const n = ctx.repo.transaction(() => {
      const k = clearOrphanTags(ctx.db, p.id);
      if (!k) return 0;
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.baseline-orphans-cleared', p.key, `${plural(k, 'confirmed tag')} for rows no longer in the register cleared.`);
      return k;
    });
    answer(res, p, n ? `${plural(n, 'confirmed tag')} for rows no longer in the register ${n === 1 ? 'was' : 'were'} cleared.` : 'Every confirmed tag is for a row still in the register. Nothing changed.', n);
  }));

  app.put(`${base}/features/:id`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    if (!FEATURE_ID.test(id) || id.length > 80) return ctx.fail(res, 'invalid', 'That is not a feature id (F-2.1.1-01 and the like).');
    const b = parse(res, FeatureBody, req.body, 'Send { group, rev } with the old feature or epic name, or group null to clear it.');
    if (!b) return;
    if (!needRegister(res, p) || staleRev(res, p, b.rev)) return;
    if (!loadFeatures(ctx.db, p.id).some((f) => f.id === id)) return ctx.fail(res, 'not-found', `There is no feature ${id} in this register.`);
    const base0 = loadBaseline(ctx.db, p.id);
    if (b.group !== null) {
      if (!base0.file?.confirmed) return ctx.fail(res, 'conflict', 'Confirm the columns of the current-system document first.');
      if (!base0.items.some((i) => i.group === b.group)) return ctx.fail(res, 'invalid', 'No current-system item has that old feature or epic name. Nothing was changed.');
    } else if (!base0.features.some((l) => l.featureId === id)) {
      return answer(res, p, `${id} had no "existed before" link, so nothing changed.`, 0);
    }
    const u = ctx.user(req);
    const groupNo = b.group === null ? 0 : [...new Set(base0.items.map((i) => i.group).filter(Boolean))].sort().indexOf(b.group) + 1;
    ctx.repo.transaction(() => {
      setFeatureLink(ctx.db, p.id, id, b.group, u.role, new Date().toISOString());
      bumpRev(ctx.db, p.id);
      audit(req, p, b.group === null ? 'register.baseline-feature-cleared' : 'register.baseline-feature-set', id,
        b.group === null ? `"Existed before" link of ${id} cleared.` : `${id} confirmed as existing before: old feature number ${groupNo} of the document (${plural(b.group.length, 'character')}).`);
    });
    answer(res, p, b.group === null ? `${id} no longer says it existed before.` : `${id} is recorded as existing before as "${b.group}". Its feature form says so.`, 1);
  }));

  // ------------------------------------------------------------------ the sheet

  app.get('/api/projects/:p/register/baseline.xlsx', any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const c = await computeBaseline(ctx.db, p.id);
    if (!c.base.file?.confirmed) return ctx.fail(res, 'not-found', 'There is no confirmed current-system document yet, so there are no tags to download.');
    const now = new Date();
    const rowById = new Map(c.reg.rows.map((r) => [r.id, r]));
    const itemById = new Map(c.base.items.map((i) => [i.id, i]));
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Document Forge';
    wb.created = now;
    const ws = wb.addWorksheet('Baseline tags', { views: [{ state: 'frozen', ySplit: 1 }] });
    const header = ['Row id', 'Sheet', 'Row', 'Requirement', 'Tag', 'State', 'Alike', 'Current-system key', 'Item id', 'Old feature or epic', 'Current-system text', 'New for new system (as typed)'];
    const widths = [10, 14, 7, 70, 10, 34, 8, 16, 10, 28, 70, 18];
    ws.columns = header.map((h, i) => ({ header: h, key: `c${i}`, width: widths[i] }));
    ws.getRow(1).font = { bold: true };
    for (const v of c.view.rows) {
      const r = rowById.get(v.rowId)!;
      const it = v.itemId ? itemById.get(v.itemId) : undefined;
      const state = v.state === 'confirmed' && v.stored ? `Confirmed by the ${v.stored.byRole} role on ${v.stored.at.slice(0, 10)}` : STATE_LABEL[v.state];
      const row = ws.addRow([
        xcell(r.id), xcell(r.sheet), xcell(String(r.rowNo)), xcell(r.requirement), xcell(BASELINE_TAG_LABEL[v.tag]), xcell(state),
        xcell(v.score === null ? '' : `${Math.round(v.score * 100)}%`), xcell(it?.key ?? ''), xcell(it?.id ?? ''), xcell(it?.group ?? ''), xcell(it?.text ?? ''), xcell(r.newForNew),
      ]);
      row.alignment = { vertical: 'top', wrapText: true };
      row.eachCell((cell) => { cell.numFmt = '@'; });
    }
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, c.view.rows.length + 1), column: header.length } };
    const how = wb.addWorksheet('How to read this');
    how.columns = [{ header: 'How to read this', key: 'a', width: 120 }];
    how.getRow(1).font = { bold: true };
    const counts = BASELINE_TAGS.map((t) => `${BASELINE_TAG_LABEL[t]} ${c.view.counts[t].total} (${c.view.counts[t].confirmed} confirmed)`).join(', ');
    for (const t of [
      `Project: ${p.key} ${p.name}. Made on ${now.toISOString().slice(0, 10)} at register revision ${getRev(ctx.db, p.id)}.`,
      `Rows: ${c.view.rows.length}. ${counts}. Changed since confirmed: ${c.view.stale.length}.`,
      `Carried: ${TAG_MEANING.carried}`, `Changed: ${TAG_MEANING.changed}`, `New: ${TAG_MEANING.new}`, MEASURE_TEXT,
      'State: a Suggestion is what the rules found; Confirmed is what a person decided; "Changed since it was confirmed" means the requirement text changed after a person confirmed it, so the suggestion stands again until someone looks.',
      "The register's own New for new system column is shown as typed and is never changed by this compare.",
      BASELINE_ASSUMED_NOTE,
      'Text is exactly as stored, apart from a leading apostrophe on text that starts with =, +, -, @, a tab or a carriage return, so a spreadsheet does not run it as a formula.',
      'Rules only. No model read the register or the current-system document.',
    ]) how.addRow([xcell(t)]).alignment = { wrapText: true, vertical: 'top' };
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    audit(req, p, 'register.baseline-export', p.key, `Baseline tags downloaded as Excel: ${plural(c.view.rows.length, 'row')}, ${plural(buf.length, 'byte')}.`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${p.key.replace(/[^\w-]/g, '')}-register-baseline-${now.toISOString().slice(0, 10)}.xlsx"`);
    noStore(res);
    res.send(buf);
  }));
};

export default register;
