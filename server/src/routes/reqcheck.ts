// Register > Check (design 4.2 and 4.3): the Jira debt check over the imported rows, the gate, dismissals, the
// acknowledgement of warnings and the check as an Excel workbook. Rules only: no model is called, nothing goes to Jira.
//
// Roles: any signed-in role reads and downloads; reviewer, author or admin acknowledges; author or admin dismisses and
// puts back. Fixes are not here: the Check screen calls the row routes of routes/reqregister.ts, so there is one way to
// fix a row. Every change is one transaction, raises the register's revision and is audited with the rule, row ids,
// counts and lengths only: never cell text, never a reason's words, never a suspected person's name.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { REVIEW, WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import { compareCapability, effectiveCapability, inScope } from '../../../shared/reqregister.ts';
import type { CheckReport, CheckRowRef, CheckWriteResult } from '../../../shared/reqregister-lint.ts';
import { bumpRev, ensureRegisterTables, getImport, loadCapabilities, loadRows } from '../reqregister/store.ts';
import { checkRegister, deleteDismissal, saveAck, saveDismissal, type CheckResult } from '../reqregister/lint-store.ts';
import { checkWorkbook } from '../reqregister/lint-export.ts';

const KEY = z.string().min(3).max(200);
const DismissBody = z.object({ key: KEY, reason: z.string().max(2000) }).strict();
const RestoreBody = z.object({ key: KEY, reason: z.string().max(2000).optional() }).strict();
const AckBody = z.object({ warningsHash: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const MAX_REASON = 500;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const idList = (ids: string[]) => (ids.length > 20 ? `${ids.slice(0, 20).join(', ')} and ${ids.length - 20} more` : ids.join(', '));

/** The report of GET /register/check. Writes nothing. */
export function checkReport(ctx: Ctx, p: Project, check: CheckResult = checkRegister(ctx.db, p.id)): CheckReport {
  const named = new Set<string>();
  for (const f of check.open) for (const id of f.rowIds) named.add(id);
  for (const f of check.dismissed) for (const id of f.rowIds) named.add(id);
  const rows: Record<string, CheckRowRef> = {};
  const caps = loadCapabilities(ctx.db, p.id);
  if (named.size) {
    for (const r of loadRows(ctx.db, p.id)) {
      if (!named.has(r.id)) continue;
      const t = r.requirement.replace(/\s+/g, ' ').trim();
      rows[r.id] = { sheet: r.sheet, rowNo: r.rowNo, capability: effectiveCapability(r), text: t.length > 160 ? `${t.slice(0, 160).replace(/\s+\S*$/, '')} ...` : t };
    }
  }
  const moveTargets = caps.filter((c) => c.level >= 2 && inScope(caps, c.number)).sort((a, b) => compareCapability(a.number, b.number)).map((c) => ({ number: c.number, title: c.title }));
  return {
    projectKey: p.key,
    hasRegister: !!getImport(ctx.db, p.id, 'active'),
    rev: check.rev,
    gate: check.gate,
    open: check.open,
    dismissed: check.dismissed,
    counts: { checked: check.checked, excluded: check.excluded, errors: check.gate.errors, warnings: check.gate.warnings, dismissed: check.gate.dismissed },
    rows,
    moveTargets,
  };
}

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  const json = express.json({ limit: '64kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/register/check';

  const audit = (req: Request, p: Project, action: string, target: string, detail: string): void => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action, target, detail });
  };
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');
  const answer = (res: Response, p: Project, count: number) => {
    noStore(res);
    const out: CheckWriteResult = { count, report: checkReport(ctx, p) };
    res.json(out);
  };
  const needRegister = (res: Response, p: Project): boolean => {
    if (getImport(ctx.db, p.id, 'active')) return true;
    ctx.fail(res, 'not-found', 'This project has no register yet. Import one on Register > Set up first.');
    return false;
  };

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    noStore(res);
    res.json(checkReport(ctx, p));
  }));

  app.post(`${base}/dismiss`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p || !needRegister(res, p)) return;
    const body = DismissBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { key, reason }: the finding and why it does not need fixing.');
    const reason = body.data.reason.trim();
    if (!reason) return ctx.fail(res, 'invalid', 'Say why this finding does not need fixing.');
    if (reason.length > MAX_REASON) return ctx.fail(res, 'invalid', `The reason is ${reason.length} characters; at most ${MAX_REASON}.`);
    const check = checkRegister(ctx.db, p.id);
    const f = check.findings.find((x) => x.key === body.data.key);
    if (!f) return ctx.fail(res, 'conflict', 'That finding is no longer found: the register changed. The page has been refreshed.');
    if (!f.dismissible) return ctx.fail(res, 'invalid', 'This kind of finding cannot be dismissed. Fix it instead.');
    if (check.dismissed.some((x) => x.key === f.key)) return answer(res, p, 0);
    const u = ctx.user(req);
    ctx.repo.transaction(() => {
      saveDismissal(ctx.db, p.id, f.key, reason, u.role, u.id, new Date().toISOString());
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.check-dismiss', f.rule, `Finding ${f.rule} on ${plural(f.rowIds.length, 'row')} dismissed with a reason of ${reason.length} characters: ${idList(f.rowIds)}.`);
    });
    answer(res, p, 1);
  }));

  app.post(`${base}/restore`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p || !needRegister(res, p)) return;
    const body = RestoreBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { key }: the dismissed finding to put back.');
    const check = checkRegister(ctx.db, p.id);
    const f = check.dismissed.find((x) => x.key === body.data.key);
    let removed = false;
    ctx.repo.transaction(() => {
      removed = deleteDismissal(ctx.db, p.id, body.data.key);
      if (!removed) return;
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.check-restore', f?.rule ?? 'finding', f
        ? `Dismissed finding ${f.rule} on ${plural(f.rowIds.length, 'row')} put back: ${idList(f.rowIds)}.`
        : 'A dismissal of a finding that is no longer found was removed.');
    });
    if (!removed) return ctx.fail(res, 'not-found', 'That finding is not dismissed. The page has been refreshed.');
    answer(res, p, 1);
  }));

  app.post(`${base}/acknowledge`, review, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p || !needRegister(res, p)) return;
    const body = AckBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { warningsHash } of the warnings you looked at.');
    const check = checkRegister(ctx.db, p.id);
    const g = check.gate;
    if (g.warningsHash !== body.data.warningsHash) {
      return ctx.fail(res, 'conflict', 'The warnings changed after you opened this page, so nothing was acknowledged. The page has been refreshed: look at the warnings again.');
    }
    if (g.errors > 0) return ctx.fail(res, 'conflict', `Fix the ${plural(g.errors, 'error')} first. Warnings are acknowledged once nothing blocks the Jira file.`);
    if (g.warnings === 0) return ctx.fail(res, 'conflict', 'There are no open warnings to acknowledge.');
    if (g.state === 'passes-with-warnings') return answer(res, p, 0);
    const u = ctx.user(req);
    ctx.repo.transaction(() => {
      saveAck(ctx.db, p.id, g.warningsHash!, g.warnings, u.role, u.id, new Date().toISOString());
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.check-acknowledge', `${g.warnings} warnings`, `${plural(g.warnings, 'open warning')} acknowledged (warnings hash ${g.warningsHash!.slice(0, 16)}). ${plural(g.dismissed, 'finding')} dismissed.`);
    });
    answer(res, p, g.warnings);
  }));

  app.get(`${base}/export.xlsx`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p || !needRegister(res, p)) return;
    const check = checkRegister(ctx.db, p.id);
    const rows = loadRows(ctx.db, p.id);
    const caps = loadCapabilities(ctx.db, p.id);
    const now = new Date();
    const buf = await checkWorkbook(check, rows, caps, { projectKey: p.key, projectName: p.name, now });
    audit(req, p, 'register.check-export', p.key, `Check downloaded as Excel: ${plural(check.open.length, 'open finding')}, ${plural(check.dismissed.length, 'dismissed finding')}, ${plural(buf.length, 'byte')}.`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${p.key.replace(/[^\w-]/g, '')}-register-check-${now.toISOString().slice(0, 10)}.xlsx"`);
    noStore(res);
    res.send(buf);
  }));
};

export default register;
