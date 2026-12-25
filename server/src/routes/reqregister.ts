// Register > Set up and Rows (design 3.6): import of a requirements register with column mapping, the row list, Solution
// edits and the decisions about rows under a descoped capability. Any signed-in role reads; an author or admin changes;
// only an admin removes a register. Every change is one transaction, raises the register's revision and is audited with
// ids, counts, column letters and lengths only (never cell text, never a typed name, never the file name).
// Rules only: no model is called, nothing is sent to Jira.
import express from 'express';
import { rmSync } from 'node:fs';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { ADMIN, WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import {
  MAX_ROWS_PAGE, REGISTER_FIELDS, ROW_FILTERS, SOLUTION_FILTERS, SOLUTION_LABEL, capabilityNodes, columnLetter, descopedBy,
  effectiveCapability, inScope, isUnder, requirementStruck, solutionOf, solutionState, type RegisterCapabilityCount, type RegisterField,
  type RegisterRow, type RegisterSummary, type RowDetail, type RowFilter, type RowTotals, type RowsPage, type SolutionFilter,
  type RowWriteResult, type RegisterCapability,
} from '../../../shared/reqregister.ts';
import { runMulter, decodeName } from './intake.ts';
import {
  bumpRev, ensureRegisterTables, getImport, getRev, getRow, loadCapabilities, loadFeatures, loadFlows, loadRows, modeInfo,
  registerDir, removeRegisterData, undecided, underDescoped,
} from '../reqregister/store.ts';
import { ImportError, clearWorkbookCache, confirmImport, discardPending, previewOf, putMapping, stagePendingImport, type Tx } from '../reqregister/importer.ts';
import { WorkbookError } from '../reqregister/workbook.ts';
import { registerMode, setRegisterFlag, setSharedJira } from '../reqregister/mode.ts';

const Column = z.number().int().min(1).max(16384).nullable().optional();
const MappingBody = z.object({
  registerSheet: z.string().min(1).max(200),
  capabilitySheet: z.string().max(200).nullable(),
  flowSheet: z.string().max(200).nullable(),
  headerRow: z.number().int().min(1).max(1_048_576),
  columns: z.object(Object.fromEntries(REGISTER_FIELDS.map((f) => [f, Column])) as Record<RegisterField, typeof Column>).strict(),
  capabilityNumberColumn: Column,
  headerTexts: z.unknown().optional(),
}).strict();

const Ids = z.array(z.string().regex(/^R-\d{4,}$/)).min(1).max(20000);
const SolutionText = z.string().max(40);
const SolutionBody = z.union([
  z.object({ ids: Ids, solution: SolutionText, rev: z.number().int() }).strict(),
  z.object({ fromText: z.string().max(2000), solution: SolutionText, rev: z.number().int() }).strict(),
]);
const NormaliseBody = z.object({ rev: z.number().int() }).strict();
const DecisionBody = z.object({
  ids: Ids, action: z.enum(['exclude', 'include', 'move']),
  capability: z.string().max(40).optional(), reason: z.string().trim().max(500).optional(), rev: z.number().int(),
}).strict();

/** The message when a register import is refused because the project already has other content. */
export const REGISTER_NEEDS_OWN_PROJECT =
  'This project already has documents or generated items. A register needs a project of its own: make a new project and import it there.';

/** Source documents and graph items of a project (counted only; nothing is read from them). */
function otherContent(ctx: Ctx, projectId: string): { docs: number; nodes: number } {
  const count = (sql: string): number => { try { return (ctx.db.prepare(sql).get(projectId) as { n: number }).n; } catch { return 0; } };
  return { docs: count('select count(*) as n from source_docs where project_id = ?'), nodes: count('select count(*) as n from nodes where project_id = ?') };
}

/**
 * The one test that decides whether a register may be imported into a project: refused only when the project has no
 * register yet (no active import, not a register project) and already holds source documents or generated items. Used by
 * the upload, by the confirm and by the summary (canImport), so the screen says exactly what the import would answer.
 */
export function importBlock(ctx: Ctx, projectId: string): { docs: number; nodes: number } | null {
  if (getImport(ctx.db, projectId, 'active') || registerMode(ctx.db, projectId).register) return null;
  const other = otherContent(ctx, projectId);
  return other.docs || other.nodes ? other : null;
}

/** A row may be left out of Jira only when it sits under a descoped capability or its requirement is struck through. */
function mayLeaveOut(caps: RegisterCapability[], r: RegisterRow): boolean {
  return !!descopedBy(caps, r.capabilityNo) || !!descopedBy(caps, effectiveCapability(r)) || requirementStruck(r);
}

/** '' for blank, else the canonical label of one of the three, else undefined (refused). */
function canonicalInput(s: string): string | undefined {
  if (!s.trim()) return '';
  const v = (['dev', 'config', 'business-process'] as const).find((x) => x === s.trim()) ?? solutionOf(s);
  return v ? SOLUTION_LABEL[v] : undefined;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const idList = (ids: string[]) => (ids.length > 20 ? `${ids.slice(0, 20).join(', ')} and ${ids.length - 20} more` : ids.join(', '));

function solutionFilterOf(r: RegisterRow): SolutionFilter {
  if (solutionState(r.solutionText) === 'blank') return 'blank';
  return r.solution ?? 'unknown';
}

function rowMatches(r: RegisterRow, caps: RegisterCapability[], f: RowFilter): boolean {
  switch (f) {
    case 'descoped': return underDescoped(caps, r);
    case 'undecided': return undecided(caps, r);
    case 'trimmed': return !!r.trimmed;
    case 'excluded': return r.excluded;
    case 'no-capability': { const n = effectiveCapability(r); return !n || !caps.some((c) => c.number === n); }
  }
}

function totalsOf(rows: RegisterRow[], caps: RegisterCapability[]): RowTotals {
  const bySolution = Object.fromEntries(SOLUTION_FILTERS.map((s) => [s, 0])) as Record<SolutionFilter, number>;
  const byFilter = Object.fromEntries(ROW_FILTERS.map((s) => [s, 0])) as Record<RowFilter, number>;
  for (const r of rows) {
    bySolution[solutionFilterOf(r)]++;
    for (const f of ROW_FILTERS) if (rowMatches(r, caps, f)) byFilter[f]++;
  }
  return { all: rows.length, bySolution, byFilter };
}

/** The Set up summary of a project. Writes nothing. */
export function registerSummary(ctx: Ctx, p: Project): RegisterSummary {
  const active = getImport(ctx.db, p.id, 'active');
  const pending = getImport(ctx.db, p.id, 'pending');
  const rows = loadRows(ctx.db, p.id);
  const caps = loadCapabilities(ctx.db, p.id);
  const t = totalsOf(rows, caps);
  const blocked = importBlock(ctx, p.id);
  return {
    hasRegister: !!active,
    fileName: active?.fileName ?? null,
    uploadedAt: active?.uploadedAt ?? null,
    sheets: active?.sheets ?? [],
    mapping: active?.mapping ?? null,
    counts: {
      rows: rows.length, excluded: t.byFilter.excluded, bySolution: t.bySolution, capabilities: caps.length,
      descoped: caps.filter((c) => c.descoped).length, partlyStruck: caps.filter((c) => c.partlyStruck).length,
      flows: loadFlows(ctx.db, p.id).length, undecided: t.byFilter.undecided, features: loadFeatures(ctx.db, p.id).length,
    },
    rev: getRev(ctx.db, p.id),
    mode: modeInfo(ctx.db, p.id, p.key),
    pending: pending ? { importId: pending.id, fileName: pending.fileName, uploadedAt: pending.uploadedAt } : null,
    canImport: !blocked,
    whyNot: blocked ? REGISTER_NEEDS_OWN_PROJECT : null,
  };
}

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  const json = express.json({ limit: '4mb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const admin = ctx.requireRole(...ADMIN);
  const base = '/api/projects/:p/register';
  const tx: Tx = (fn) => ctx.repo.transaction(fn);

  const audit = (req: Request, p: Project, action: string, target: string, detail: string): void => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action, target, detail });
  };
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');
  const failImport = (res: Response, e: unknown): void => {
    if (e instanceof WorkbookError) return ctx.fail(res, 'invalid', e.message);
    if (e instanceof ImportError) return ctx.fail(res, e.code, e.message);
    throw e;
  };
  const staleRev = (res: Response, p: Project, rev: number | undefined): boolean => {
    if (rev === undefined || rev === getRev(ctx.db, p.id)) return false;
    ctx.fail(res, 'conflict', 'The register changed after you opened this page. Nothing was changed. The page has been refreshed: look again and repeat the action.');
    return true;
  };
  const answer = (res: Response, p: Project, count: number) => {
    noStore(res);
    const out: RowWriteResult = { count, rev: getRev(ctx.db, p.id), summary: registerSummary(ctx, p) };
    res.json(out);
  };

  // ------------------------------------------------------------------ reads

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    noStore(res);
    res.json(registerSummary(ctx, p));
  }));

  app.get(`${base}/import/pending`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const rec = getImport(ctx.db, p.id, 'pending');
    if (!rec) return ctx.fail(res, 'not-found', 'There is no upload waiting for its mapping.');
    try { noStore(res); res.json(await previewOf(ctx.db, p.id, rec)); } catch (e) { failImport(res, e); }
  }));

  app.get(`${base}/capabilities`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const caps = loadCapabilities(ctx.db, p.id);
    const rows = loadRows(ctx.db, p.id);
    const exact = new Map<string, number>();
    for (const r of rows) { const n = effectiveCapability(r); if (n) exact.set(n, (exact.get(n) ?? 0) + 1); }
    const out: RegisterCapabilityCount[] = caps.map((c) => ({
      ...c, rows: exact.get(c.number) ?? 0,
      rowsBelow: [...exact.entries()].reduce((a, [n, k]) => a + (isUnder(n, c.number) ? k : 0), 0),
    }));
    noStore(res);
    res.json({ capabilities: out, rev: getRev(ctx.db, p.id) });
  }));

  app.get(`${base}/rows`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const q = req.query;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const offset = Math.max(0, Number.parseInt(str(q.offset) ?? '0', 10) || 0);
    const limit = Math.min(MAX_ROWS_PAGE, Math.max(1, Number.parseInt(str(q.limit) ?? '100', 10) || 100));
    const cap = str(q.capability)?.trim();
    const sol = str(q.solution);
    const filter = str(q.filter);
    const text = str(q.q)?.trim().toLowerCase();
    if (sol && !(SOLUTION_FILTERS as readonly string[]).includes(sol)) return ctx.fail(res, 'invalid', `Solution is one of ${SOLUTION_FILTERS.join(', ')}.`);
    if (filter && !(ROW_FILTERS as readonly string[]).includes(filter)) return ctx.fail(res, 'invalid', `The filter is one of ${ROW_FILTERS.join(', ')}.`);
    const rows = loadRows(ctx.db, p.id);
    const caps = loadCapabilities(ctx.db, p.id);
    const hits = rows.filter((r) => {
      if (cap) { const n = effectiveCapability(r); if (!n || !isUnder(n, cap)) return false; }
      if (sol && solutionFilterOf(r) !== sol) return false;
      if (filter && !rowMatches(r, caps, filter as RowFilter)) return false;
      if (text && !(`${r.id}\n${r.requirement}\n${r.source}\n${r.notes}`.toLowerCase().includes(text))) return false;
      return true;
    });
    const page: RowsPage = { rows: hits.slice(offset, offset + limit), total: hits.length, offset, limit, totals: totalsOf(rows, caps), rev: getRev(ctx.db, p.id) };
    noStore(res);
    res.json(page);
  }));

  app.get(`${base}/rows/:id`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const r = getRow(ctx.db, p.id, String(req.params.id));
    if (!r || r.gone) return ctx.fail(res, 'not-found', 'There is no such row in this register.');
    const { gone: _gone, ...row } = r;
    const caps = loadCapabilities(ctx.db, p.id);
    const f = row.featureId ? loadFeatures(ctx.db, p.id).find((x) => x.id === row.featureId) : undefined;
    const out: RowDetail = {
      row, chain: capabilityNodes(caps, effectiveCapability(row)), descopedWith: descopedBy(caps, row.capabilityNo) ?? null,
      feature: f ? { id: f.id, name: f.name } : null, rev: getRev(ctx.db, p.id),
    };
    noStore(res);
    res.json(out);
  }));

  // ------------------------------------------------------------------ import

  app.post(`${base}/import`, write, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const err = await runMulter(req, res);
    if (err) return ctx.fail(res, 'invalid', err);
    const file = (req as Request & { file?: { buffer: Buffer; originalname: string; size: number } }).file;
    if (!file) return ctx.fail(res, 'invalid', 'Send the register workbook in the form field named "file".');
    const name = decodeName(file.originalname);
    if (!/\.xlsx$/i.test(name)) return ctx.fail(res, 'invalid', 'A register must be an Excel workbook (.xlsx). Other files go through Intake without the register tick box.');
    // A register project makes no model call and locks its stages, so it must not be laid over an ordinary project's work.
    const other = importBlock(ctx, p.id);
    if (other) {
      audit(req, p, 'register.import-refused', p.key, `A register upload was refused because the project already has ${plural(other.docs, 'source document')} and ${plural(other.nodes, 'generated item')}. Nothing was stored.`);
      return ctx.fail(res, 'conflict', REGISTER_NEEDS_OWN_PROJECT);
    }
    const u = ctx.user(req);
    try {
      const preview = await stagePendingImport(ctx.db, ctx.dataDir, p.id, file.buffer, name, { userId: u.id, role: u.role }, tx);
      audit(req, p, 'register.upload', preview.importId,
        `Register workbook uploaded for mapping: ${plural(file.size, 'byte')}, ${plural(preview.sheets.length, 'sheet')}, ${plural(preview.counts.rowsRead, 'row')} with the ${preview.mappingSource} mapping. No row was written.`);
      noStore(res);
      res.status(201).json(preview);
    } catch (e) { failImport(res, e); }
  }));

  app.put(`${base}/mapping`, write, json, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = MappingBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send the register sheet, the capability and flow sheets (or null), the header row and a column number per field.');
    const u = ctx.user(req);
    try {
      const { headerTexts: _h, ...m } = body.data;
      const columns = Object.fromEntries(Object.entries(m.columns).filter(([, c]) => c !== null && c !== undefined)) as Partial<Record<RegisterField, number>>;
      const { preview, restaged } = await putMapping(ctx.db, ctx.dataDir, p.id, { ...m, columns }, { userId: u.id, role: u.role }, tx);
      const cols = REGISTER_FIELDS.filter((f) => preview.mapping.columns[f]).map((f) => `${f}=${columnLetter(preview.mapping.columns[f]!)}`);
      audit(req, p, 'register.mapping', preview.importId,
        `Column mapping saved${restaged ? ' (the kept workbook was staged again for a new import)' : ''}: header row ${preview.mapping.headerRow}, ${cols.join(', ')}.`);
      noStore(res);
      res.json(preview);
    } catch (e) { failImport(res, e); }
  }));

  app.post(`${base}/import/confirm`, write, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const u = ctx.user(req);
    const pending = getImport(ctx.db, p.id, 'pending');
    // checked again here: a document or a generated item may have arrived after the upload was staged
    if (pending) {
      const other = importBlock(ctx, p.id);
      if (other) {
        audit(req, p, 'register.import-refused', pending.id, `A register import was refused at confirm because the project now has ${plural(other.docs, 'source document')} and ${plural(other.nodes, 'generated item')}. The upload waits; nothing was imported.`);
        return ctx.fail(res, 'conflict', REGISTER_NEEDS_OWN_PROJECT);
      }
    }
    try {
      const r = await confirmImport(ctx.db, p.id, { userId: u.id, role: u.role }, (fn) => ctx.repo.transaction(() => {
        const out = fn();
        const o = out as unknown as { rows: number; stay: number; added: number; gone: number; capabilities: number; flows: number; columns: string[]; first: boolean; solutionResets: number; keysRecorded?: number; keysNotRead?: number };
        const keys = o.keysRecorded !== undefined ? ` Write-back copy: ${plural(o.keysRecorded, 'Jira key')} recorded from its Jira key column, ${plural(o.keysNotRead ?? 0, 'line')} with a key not read.` : '';
        audit(req, p, o.first ? 'register.import' : 'register.replace', pending?.id ?? '',
          `${o.first ? 'Register imported' : 'Register replaced'}: ${plural(o.rows, 'row')} (${o.stay} kept, ${o.added} new, ${o.gone} gone), ${plural(o.capabilities, 'capability', 'capabilities')}, ${plural(o.flows, 'flow')}; columns ${o.columns.join(', ')}; file sha256 ${pending?.sha256.slice(0, 16) ?? ''}, ${plural(pending?.bytes ?? 0, 'byte')}.${o.solutionResets ? ` ${plural(o.solutionResets, 'Solution')} set in Forge gave way to a changed Solution cell in the sheet.` : ''}${o.first ? ' Register project and shared Jira mode switched on.' : ''}${keys}`);
        return out;
      }));
      noStore(res);
      res.json({ result: r, summary: registerSummary(ctx, p) });
    } catch (e) { failImport(res, e); }
  }));

  app.delete(`${base}/import/pending`, write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const pending = getImport(ctx.db, p.id, 'pending');
    if (!pending) return ctx.fail(res, 'not-found', 'There is no upload waiting to be dropped.');
    ctx.repo.transaction(() => {
      discardPending(ctx.db, p.id);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.upload-dropped', pending.id, 'The upload waiting for its mapping was dropped. Nothing else changed.');
    });
    noStore(res);
    res.json(registerSummary(ctx, p));
  }));

  // ------------------------------------------------------------------ rows

  const liveIds = (p: Project, ids: string[]): { rows: RegisterRow[]; missing: string[] } => {
    const all = new Map(loadRows(ctx.db, p.id).map((r) => [r.id, r]));
    const uniq = [...new Set(ids)];
    return { rows: uniq.map((id) => all.get(id)).filter((r): r is RegisterRow => !!r), missing: uniq.filter((id) => !all.has(id)) };
  };

  app.post(`${base}/rows/solution`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = SolutionBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { ids, solution, rev } or { fromText, solution, rev }. Solution is Dev, Config, Business Process or blank.');
    const value = canonicalInput(body.data.solution);
    if (value === undefined) return ctx.fail(res, 'invalid', 'Solution is Dev, Config, Business Process or blank. Nothing else is stored by Document Forge.');
    if (staleRev(res, p, body.data.rev)) return;
    let rows: RegisterRow[];
    if ('ids' in body.data) {
      const got = liveIds(p, body.data.ids);
      if (got.missing.length) return ctx.fail(res, 'not-found', `${plural(got.missing.length, 'row is', 'rows are')} not in this register: ${idList(got.missing)}.`);
      rows = got.rows;
    } else {
      const from = body.data.fromText;
      rows = loadRows(ctx.db, p.id).filter((r) => r.solutionText === from);
      if (!rows.length) return ctx.fail(res, 'conflict', 'No row has that Solution typed any more. The page has been refreshed.');
    }
    const u = ctx.user(req);
    const at = new Date().toISOString();
    ctx.repo.transaction(() => {
      const upd = ctx.db.prepare('update reqreg_row set solution_text = ?, solution_set_by_role = ?, solution_set_at = ? where project_id = ? and id = ?');
      for (const r of rows) upd.run(value, u.role, at, p.id, r.id);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.solution', rows.length === 1 ? rows[0].id : `${rows.length} rows`,
        `Solution set to ${value ? value : 'blank'} on ${plural(rows.length, 'row')}${'fromText' in body.data ? ` (every row typed with the same ${body.data.fromText.length} characters)` : ''}: ${idList(rows.map((r) => r.id))}.`);
    });
    answer(res, p, rows.length);
  }));

  app.post(`${base}/rows/normalise-solution`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = NormaliseBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { rev } with the revision you were looking at.');
    if (staleRev(res, p, body.data.rev)) return;
    const rows = loadRows(ctx.db, p.id).filter((r) => solutionState(r.solutionText) === 'spelling');
    if (!rows.length) return answer(res, p, 0);
    const u = ctx.user(req);
    const at = new Date().toISOString();
    ctx.repo.transaction(() => {
      const upd = ctx.db.prepare('update reqreg_row set solution_text = ?, solution_set_by_role = ?, solution_set_at = ? where project_id = ? and id = ?');
      for (const r of rows) upd.run(SOLUTION_LABEL[r.solution!], u.role, at, p.id, r.id);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.normalise-solution', `${rows.length} rows`, `Solution spelling normalised on ${plural(rows.length, 'row')}: ${idList(rows.map((r) => r.id))}.`);
    });
    answer(res, p, rows.length);
  }));

  app.post(`${base}/rows/decision`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = DecisionBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { ids, action, rev } with action exclude, include or move and the revision you were looking at; move needs a capability. A reason is at most 500 characters.');
    const { ids, action, capability, reason, rev } = body.data;
    if (staleRev(res, p, rev)) return;
    const got = liveIds(p, ids);
    if (got.missing.length) return ctx.fail(res, 'not-found', `${plural(got.missing.length, 'row is', 'rows are')} not in this register: ${idList(got.missing)}.`);
    const caps = loadCapabilities(ctx.db, p.id);
    if (action === 'move') {
      if (!capability) return ctx.fail(res, 'invalid', 'Say which capability the rows move to.');
      if (!caps.some((c) => c.number === capability)) return ctx.fail(res, 'invalid', `${capability} is not on the capability map.`);
      if (!inScope(caps, capability)) return ctx.fail(res, 'invalid', `${capability} is descoped. Move the rows to a capability that is in scope.`);
    }
    if (action === 'exclude') {
      // Leaving a row out of Jira skips every check on it, so only the two cases the register itself decides qualify.
      const refused = got.rows.filter((r) => !mayLeaveOut(caps, r)).map((r) => r.id);
      if (refused.length) {
        return ctx.fail(res, 'invalid', `${idList(refused)} ${refused.length === 1 ? 'is' : 'are'} not under a descoped capability and ${refused.length === 1 ? 'its requirement is' : 'their requirements are'} not struck through, so ${refused.length === 1 ? 'it' : 'they'} cannot be left out of Jira. Fix the findings instead, or strike the requirement through or descope its capability in the register and upload it again. Nothing was changed.`);
      }
    }
    ctx.repo.transaction(() => {
      const st = action === 'exclude'
        ? ctx.db.prepare('update reqreg_row set excluded = 1, excluded_reason = ?, capability_override = null where project_id = ? and id = ?')
        : action === 'include'
          ? ctx.db.prepare('update reqreg_row set excluded = 0, excluded_reason = null, capability_override = null where project_id = ? and id = ?')
          : ctx.db.prepare('update reqreg_row set excluded = 0, excluded_reason = null, capability_override = ? where project_id = ? and id = ?');
      for (const r of got.rows) {
        if (action === 'exclude') st.run(reason || null, p.id, r.id);
        else if (action === 'include') st.run(p.id, r.id);
        else st.run(capability!, p.id, r.id);
      }
      bumpRev(ctx.db, p.id);
      const what = action === 'exclude' ? `left out of Jira${reason ? ` (reason of ${reason.length} characters)` : ''}` : action === 'include' ? 'put back (decision undone)' : `moved to capability ${capability}`;
      audit(req, p, `register.decision-${action}`, got.rows.length === 1 ? got.rows[0].id : `${got.rows.length} rows`, `${plural(got.rows.length, 'row')} ${what}: ${idList(got.rows.map((r) => r.id))}.`);
    });
    answer(res, p, got.rows.length);
  }));

  // ------------------------------------------------------------------ removal

  app.delete(base, admin, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const before = registerSummary(ctx, p);
    if (!before.hasRegister && !before.pending) return ctx.fail(res, 'not-found', 'This project has no register to remove.');
    const u = ctx.user(req);
    ctx.repo.transaction(() => {
      removeRegisterData(ctx.db, p.id);
      setRegisterFlag(ctx.db, p.id, false);
      // shared Jira mode and the team label belong to the register: an ordinary project must not be left locked
      const wasShared = registerMode(ctx.db, p.id).sharedJira;
      setSharedJira(ctx.db, p.id, false, '', u.role);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.remove', p.key, `Register removed: ${plural(before.counts.rows, 'row')}, ${plural(before.counts.features, 'feature')}, ${plural(before.counts.capabilities, 'capability', 'capabilities')}. The project is no longer a register project; shared Jira mode ${wasShared ? 'switched off' : 'was already off'} and the team label cleared.`);
    });
    clearWorkbookCache();
    rmSync(registerDir(ctx.dataDir, p.id), { recursive: true, force: true });
    noStore(res);
    res.json(registerSummary(ctx, p));
  }));
};

export default register;
