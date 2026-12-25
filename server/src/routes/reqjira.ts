// Register > Jira file (design 6.4 to 6.6): the hierarchy profile, shared Jira mode and its team label, a paged preview
// of the file and the download as CSV or Excel. Any signed-in role reads and downloads; an author or admin saves the
// profile and switches shared Jira mode on; only an admin switches it off. Every change is one transaction, raises the
// register's revision and is audited with counts, lengths and modes only (never a typed name, label or cell text).
//
// The download is refused with 409 while the check's gate is closed, while the hierarchy check (validateRows) finds an
// error, or while the file would create issues of a synced type and the person has not said they know. Nothing is
// sent to Jira and no model is called.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { ADMIN, WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import { defaultTeamLabel, type Gate, type RegisterJiraProfile } from '../../../shared/reqregister.ts';
import { bumpRev, ensureRegisterTables, getImport, getRev, loadRegister, modeInfo } from '../reqregister/store.ts';
import { setSharedJira } from '../reqregister/mode.ts';
import { checkRegister } from '../reqregister/lint-store.ts';
import { LABEL_RE, changedFields, loadProfile, parseProfile, resetProfile, saveProfile } from '../reqregister/profile.ts';
import { jiraTable, planJiraFile, tooLongIssues, validatePlan, type LongIssue, type RegisterJiraPlan } from '../reqregister/jira-file.ts';
import { XLSX_MAX_ISSUES, registerCsv, registerXlsx } from '../reqregister/jira-xlsx.ts';
import type { ValidationResult } from '../jira/export.ts';

export const MAX_PREVIEW_PAGE = 200;

/** Why the download is refused now. The web shows the same words beside the disabled buttons. */
export type RefusalCode = 'no-register' | 'gate-blocked' | 'gate-unacknowledged' | 'left-out' | 'too-long' | 'validation' | 'nothing' | 'excel-too-big' | 'synced';
/** `ids`: up to 50 register ids (left-out) or issue ids (too-long) the message is about. */
export interface Refusal { code: RefusalCode; message: string; ids?: string[] }

/** What a refusal is for: the tab state lists every one; a download format drops the other format's; the preview drops
 *  the synced confirmation and the Excel cap (it creates nothing and is not an Excel file). */
export type RefusalUse = 'state' | 'csv' | 'xlsx' | 'preview';

const idWords = (ids: string[]) => (ids.length > 10 ? `${ids.slice(0, 10).join(', ')} and ${(ids.length - 10).toLocaleString('en-GB')} more` : ids.join(', '));

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Live rows that are not left out by a person but cannot be placed in the file (every left-out reason but excluded). */
export function unplacedRows(plan: Pick<RegisterJiraPlan, 'leftOut'>): string[] {
  return Object.entries(plan.leftOut).filter(([k]) => k !== 'excluded').flatMap(([, ids]) => ids);
}

export function refusalsOf(input: {
  hasRegister: boolean; gate: Gate; validation: ValidationResult; plan: RegisterJiraPlan; syncedOk: boolean;
  tooLong?: LongIssue[]; use?: RefusalUse;
}): Refusal[] {
  const out: Refusal[] = [];
  const use = input.use ?? 'state';
  if (!input.hasRegister) return [{ code: 'no-register', message: 'This project has no register yet. Import one on Register > Set up first.' }];
  const g = input.gate;
  if (g.state === 'blocked') {
    out.push({ code: 'gate-blocked', message: `The check finds ${plural(g.errors, 'error')}, so the Jira file cannot be made yet. Fix ${g.errors === 1 ? 'it' : 'them'} on Register > Check, then download again.` });
  } else if (g.state === 'needs-acknowledging') {
    out.push({ code: 'gate-unacknowledged', message: `The check passes with ${plural(g.warnings, 'warning')} that nobody has acknowledged yet. A reviewer, author or admin acknowledges them on Register > Check, then the file can be downloaded.` });
  }
  const unplaced = unplacedRows(input.plan);
  if (unplaced.length) {
    out.push({ code: 'left-out', ids: unplaced.slice(0, 50), message: `${plural(unplaced.length, 'row')} of the register would be left out of the file without anyone deciding so (${idWords(unplaced)}): no epic to sit under, a capability that cannot be placed, or a blank requirement. Register > Check lists each one: move a row to a capability in scope on Rows, leave it out of Jira there when it sits under a descoped capability, and fill in a blank requirement in the workbook and import it again. Then download again.` });
  }
  const long = input.tooLong ?? [];
  if (long.length) {
    const ids = long.map((l) => (l.rowId ? `issue ${l.issueId} (${l.rowId})` : `issue ${l.issueId}`));
    out.push({ code: 'too-long', ids: long.slice(0, 50).map((l) => l.rowId || l.issueId), message: `${plural(long.length, 'Description')} would be longer than 32,767 characters, the most one Excel cell or Jira field holds: ${idWords(ids)}. Document Forge does not cut a requirement. Shorten or split ${long.length === 1 ? 'that requirement' : 'those requirements'} in the register, then download again.` });
  }
  if (!input.validation.ok) {
    const first = input.validation.errors[0]?.message ?? '';
    out.push({ code: 'validation', message: `The file would not import cleanly: the hierarchy check finds ${plural(input.validation.errors.length, 'problem')} (first: ${first}). Change the profile on this tab, then download again.` });
  }
  if (!input.plan.nodes.some((n) => n.kind === 'story') && out.length === 0) {
    out.push({ code: 'nothing', message: 'There is no story to export: no row of the register can be placed in the tree.' });
  }
  const issues = input.plan.nodes.length;
  if (issues > XLSX_MAX_ISSUES && (use === 'state' || use === 'xlsx')) {
    out.push({ code: 'excel-too-big', message: `This register makes ${issues.toLocaleString('en-GB')} issues. The Excel file is made for up to ${XLSX_MAX_ISSUES.toLocaleString('en-GB')}; download the CSV instead.` });
  }
  const hits = input.plan.syncedHits;
  if (hits.length && !input.syncedOk && use !== 'preview') {
    const n = hits.reduce((a, h) => a + h.count, 0);
    out.push({ code: 'synced', message: `This file would create ${plural(n, 'issue')} of a type marked as synced to the roadmap tool (${hits.map((h) => `${h.type}: ${h.count}`).join(', ')}). Confirm "I know these ${n} issues will sync" and download again.` });
  }
  return out;
}

const SharedBody = z.object({ on: z.boolean(), teamLabel: z.string().max(255).optional(), rev: z.number().int().optional() }).strict();
const ProfileBody = z.object({ profile: z.unknown(), rev: z.number().int().optional() }).strict();

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  const json = express.json({ limit: '256kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/register/jira';
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');
  const audit = (req: Request, p: Project, action: string, target: string, detail: string): void => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action, target, detail });
  };
  const staleRev = (res: Response, p: Project, rev: number | undefined): boolean => {
    if (rev === undefined || rev === getRev(ctx.db, p.id)) return false;
    ctx.fail(res, 'conflict', 'The register changed after you opened this page. Nothing was saved. The page has been refreshed: look again and save once more.');
    return true;
  };

  /** Everything the tab needs except the file's cells. Writes nothing. */
  const build = (p: Project) => {
    const loaded = loadProfile(ctx.db, p.id, p.key, p.name);
    const mode = modeInfo(ctx.db, p.id, p.key);
    const reg = loadRegister(ctx.db, p.id);
    const plan = planJiraFile(reg, loaded.profile, { teamLabel: mode.teamLabel });
    const validation = validatePlan(plan);
    const hasRegister = !!getImport(ctx.db, p.id, 'active');
    const gate = checkRegister(ctx.db, p.id).gate;
    const tooLong = tooLongIssues(plan);
    return { loaded, mode, plan, validation, hasRegister, gate, tooLong, rev: reg.rev };
  };

  const stateOf = (p: Project) => {
    const b = build(p);
    const { plan } = b;
    return {
      hasRegister: b.hasRegister,
      rev: b.rev,
      profile: b.loaded.profile,
      profileSaved: b.loaded.saved,
      profileUpdatedAt: b.loaded.updatedAt,
      profileUpdatedByRole: b.loaded.updatedByRole,
      profileStoredProblem: b.loaded.storedProblem,
      mode: b.mode,
      defaultTeamLabel: defaultTeamLabel(p.key),
      gate: b.gate,
      counts: plan.counts,
      bySolution: plan.bySolution,
      labelCounts: plan.labelCounts,
      leftOut: Object.fromEntries(Object.entries(plan.leftOut).map(([k, ids]) => [k, { count: ids.length, ids: ids.slice(0, 50) }])),
      featuresLeftOut: plan.featuresLeftOut,
      verbatim: {
        noformat: { count: plan.verbatim.noformat.length, ids: plan.verbatim.noformat.slice(0, 50) },
        mayDiffer: { count: plan.verbatim.mayDiffer.length, ids: plan.verbatim.mayDiffer.slice(0, 50) },
        otherMayDiffer: plan.verbatim.otherMayDiffer,
      },
      tooLong: b.tooLong.slice(0, 50),
      excelMax: XLSX_MAX_ISSUES,
      syncedHits: plan.syncedHits,
      jql: plan.jql,
      validation: { ok: b.validation.ok, errorCount: b.validation.errors.length, errors: b.validation.errors.slice(0, 20), warnings: b.validation.warnings },
      refusals: refusalsOf({ hasRegister: b.hasRegister, gate: b.gate, validation: b.validation, plan, syncedOk: false, tooLong: b.tooLong }),
      issues: plan.nodes.length,
    };
  };

  // ------------------------------------------------------------------ reads

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    noStore(res);
    res.json(stateOf(p));
  }));

  app.get(`${base}/rows`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const offset = Math.max(0, Number.parseInt(str(req.query.offset) ?? '0', 10) || 0);
    const limit = Math.min(MAX_PREVIEW_PAGE, Math.max(1, Number.parseInt(str(req.query.limit) ?? '50', 10) || 50));
    const b = build(p);
    const refusals = refusalsOf({ hasRegister: b.hasRegister, gate: b.gate, validation: b.validation, plan: b.plan, syncedOk: false, tooLong: b.tooLong, use: 'preview' });
    noStore(res);
    // the preview is a read: refused like the export (same reasons, same words), but not audited
    if (refusals.length) return ctx.fail(res, 'conflict', `The preview appears when the check passes. ${refusals[0].message}`, { refusals });
    const plan = b.plan;
    const reg = { rev: b.rev };
    const table = jiraTable(plan, { offset, limit });
    noStore(res);
    res.json({
      headers: table.headers, rows: table.rows,
      kinds: plan.nodes.slice(offset, offset + limit).map((n) => n.kind),
      total: plan.nodes.length, offset, limit, rev: reg.rev,
    });
  }));

  app.get(`${base}/export`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const format = req.query.format === 'xlsx' ? 'xlsx' : req.query.format === 'csv' || req.query.format === undefined ? 'csv' : null;
    if (!format) return ctx.fail(res, 'invalid', 'The format is csv or xlsx.');
    const syncedOk = req.query.syncedOk === '1' || req.query.syncedOk === 'true';
    const b = build(p);
    const refusals = refusalsOf({ hasRegister: b.hasRegister, gate: b.gate, validation: b.validation, plan: b.plan, syncedOk, tooLong: b.tooLong, use: format });
    if (refusals.length) {
      audit(req, p, 'register.jira-export-refused', p.key, `Register Jira file (${format}) refused: ${refusals.map((r) => r.code).join(', ')}. Nothing was written.`);
      return ctx.fail(res, 'conflict', refusals[0].message, { refusals });
    }
    const t0 = performance.now();
    const out = format === 'xlsx'
      ? await registerXlsx(b.plan, { projectName: p.name, sharedJira: b.mode.sharedJira })
      : registerCsv(b.plan);
    const ms = Math.round(performance.now() - t0);
    const c = b.plan.counts;
    const synced = b.plan.syncedHits.reduce((a, h) => a + h.count, 0);
    audit(req, p, 'register.jira-export', p.key,
      `Register Jira file downloaded as ${format === 'xlsx' ? 'Excel' : 'CSV'}: ${plural(out.table.rows.length, 'issue')} (${plural(c.initiatives, 'initiative')}, ${plural(c.parentEpics, 'parent epic')}, ${plural(c.epics, 'epic')}, ${plural(c.featureAnchors, 'feature anchor')}, ${plural(c.stories, 'story', 'stories')}, ${plural(c.subtasks, 'sub-task')}); ${synced ? `${plural(synced, 'issue')} of a synced type, confirmed` : 'no synced type'}; gate ${b.gate.state}; ${out.body.length} bytes in ${ms} ms.`);
    const fileName = `${p.key.toLowerCase()}-register-jira.${format}`;
    noStore(res);
    res.setHeader('Content-Type', format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Forge-Issues', String(out.table.rows.length));
    res.send(out.body);
  }));

  // ------------------------------------------------------------------ writes

  app.put(`${base}/profile`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = ProfileBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { profile, rev } with the whole profile.');
    const parsed = parseProfile(body.data.profile);
    if (!parsed.ok) return ctx.fail(res, 'invalid', `The profile was not saved: ${parsed.problems.join(' ')}`, { problems: parsed.problems });
    if (staleRev(res, p, body.data.rev)) return;
    const before = loadProfile(ctx.db, p.id, p.key, p.name);
    const prof: RegisterJiraProfile = parsed.profile;
    const changed = changedFields(before.profile, prof);
    const u = ctx.user(req);
    ctx.repo.transaction(() => {
      saveProfile(ctx.db, p.id, prof, u.role);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.jira-profile', p.key,
        `Jira hierarchy profile saved${before.saved ? '' : ' for the first time'}: ${changed.length ? `changed ${changed.join(', ')}` : 'nothing changed'}. Initiative as ${prof.initiative.mode === 'issue' ? 'an issue' : 'a label'}, parent epic as ${prof.parentEpic.mode === 'issue' ? 'an issue' : 'a label'}, Solution as ${prof.solution.as}, empty epics ${prof.emptyEpics ? 'on' : 'off'}, capability labels ${prof.capabilityLabel ? 'on' : 'off'}, sub-tasks ${prof.subtasks.dev.length}/${prof.subtasks.config.length}/${prof.subtasks['business-process'].length}, ${plural(prof.syncedTypes.length, 'synced type')}, ${plural(prof.extraLabels.length, 'extra label')}.`);
    });
    noStore(res);
    res.json(stateOf(p));
  }));

  app.delete(`${base}/profile`, write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const before = loadProfile(ctx.db, p.id, p.key, p.name);
    if (!before.saved && !before.storedProblem) return ctx.fail(res, 'not-found', 'There is no saved profile: the default is in use already.');
    ctx.repo.transaction(() => {
      resetProfile(ctx.db, p.id);
      bumpRev(ctx.db, p.id);
      audit(req, p, 'register.jira-profile-reset', p.key, 'Jira hierarchy profile removed: the default is used again.');
    });
    noStore(res);
    res.json(stateOf(p));
  }));

  app.put(`${base}/shared`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = SharedBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { on } with true or false, and a team label if it changes.');
    const { on, rev } = body.data;
    const label = body.data.teamLabel === undefined ? undefined : body.data.teamLabel.trim();
    const u = ctx.user(req);
    const now = modeInfo(ctx.db, p.id, p.key);
    if (now.sharedJira && !on && !ADMIN.includes(u.role)) {
      return ctx.fail(res, 'forbidden', `Your role is ${u.role}. Only an admin can switch shared Jira mode off, because it allows a direct push to the shared Jira site again.`);
    }
    if (label !== undefined && !LABEL_RE.test(label)) {
      return ctx.fail(res, 'invalid', 'The team label is a Jira label: no spaces, only letters, digits, dots, colons, underscores and hyphens, starting with a letter or digit, at most 255 characters.');
    }
    if (staleRev(res, p, rev)) return;
    const labelChanged = label !== undefined && label !== now.teamLabel;
    if (on === now.sharedJira && !labelChanged) { noStore(res); return res.json(stateOf(p)); }
    ctx.repo.transaction(() => {
      setSharedJira(ctx.db, p.id, on, labelChanged ? label : undefined, u.role);
      bumpRev(ctx.db, p.id);
      const parts: string[] = [];
      if (on !== now.sharedJira) parts.push(on ? 'Shared Jira mode switched on: push and rollback to Jira are refused for this project' : 'Shared Jira mode switched off by an admin: push and rollback to Jira are allowed again');
      if (labelChanged) parts.push(`team label changed (${label!.length} characters${label === defaultTeamLabel(p.key) ? ', the default' : ''})`);
      audit(req, p, on !== now.sharedJira ? (on ? 'register.shared-on' : 'register.shared-off') : 'register.team-label', p.key, `${parts.join('; ')}.`);
    });
    noStore(res);
    res.json(stateOf(p));
  }));
};

export default register;
