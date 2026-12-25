// Jira endpoints (SPEC section 8). Nothing is written to Jira except by push and rollback, and each
// needs the confirmation token from a dry run or rollback preview that a person has looked at.
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import { ADMIN, REVIEW, WRITE } from '../context.ts';
import { JiraError } from '../jira/client.ts';
import { buildJiraRows, exportBuffer, validateProject, validationHeader, validationOf } from '../jira/export.ts';
import { type FullMapping, getMapping, getSite, insecureSiteMessage, normaliseSite } from '../jira/mapping.ts';
import { dryRun, ForgeJiraError, type JiraDeps, listPushResults, push, rollback, rollbackPreview, testConnection } from '../jira/push.ts';
import { publicBaseUrl } from '../jira/plan.ts';
import { ensureTables, setParentChoice } from '../jira/store.ts';
import type { Role } from '../../../shared/types.ts';
import type { PlanNotice } from '../jira/plan.ts';
import { displayNames, nameOf } from './present.ts';
import { refuseSharedJira } from '../reqregister/mode.ts';

const IssueTypesSchema = z.object({ l0: z.string(), l1: z.string(), l2: z.string(), l3: z.string(), l4: z.string(), test: z.string() }).partial();
const FieldId = z.string().regex(/^(customfield_\d+)?$/, 'Custom field ids look like customfield_10016.').optional();
const MappingPut = z.object({
  projectKey: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,19}$/, 'A Jira project key is letters and digits, starting with a letter.').optional(),
  issueTypes: IssueTypesSchema.optional(),
  fields: z.object({ storyPoints: FieldId, acceptanceCriteria: FieldId, forgeId: FieldId }).optional(),
  testTarget: z.enum(['issue-type', 'xray', 'zephyr']).optional(),
  labels: z.array(z.string().regex(/^\S+$/, 'Jira labels cannot contain spaces.')).max(20).optional(),
  flattenParentEpic: z.boolean().optional(),
  includeTests: z.boolean().optional(),
  testLinkType: z.string().min(1).max(60).optional(),
  xrayBaseUrl: z.string().url().optional(),
  zephyrBaseUrl: z.string().url().optional(),
  // site-wide, admin only
  site: z.string().max(200).optional(),
  email: z.string().max(200).optional(),
  token: z.string().max(500).optional(),
});

const SitePut = z.object({
  site: z.string().max(200).refine((v) => !v.trim() || /^(https?:\/\/)?([A-Za-z0-9.-]+|\[::1\])(:\d+)?(\/.*)?$/.test(v.trim()), 'The site is a host name such as acme.atlassian.net, or a full http(s) URL.').optional(),
  email: z.string().max(200).refine((v) => !v.trim() || /^[^\s@]+@[^\s@]+$/.test(v.trim()), 'The email does not look like an email address.').optional(),
  token: z.string().max(500).optional(),
  /** The address people open Document Forge at, used for trace links in Jira descriptions. Empty clears it. */
  publicUrl: z.string().max(300).refine((v) => !v.trim() || /^https?:\/\/[^\s]+$/i.test(v.trim()), 'The Document Forge address must start with http:// or https://, for example https://forge.example.com.').optional(),
}).strict();

/** Test hook: lets tests inject fake fetch, Xray and Zephyr without touching the request path. */
export const jiraDeps: JiraDeps = {};

function sendError(ctx: Ctx, res: Response, e: unknown): void {
  if (e instanceof JiraError) {
    const code = e.code === 'jira-unreachable' ? 'jira-unreachable' : e.code === 'jira-not-found' ? 'not-found' : 'invalid';
    ctx.fail(res, code, e.message);
    return;
  }
  if (e instanceof ForgeJiraError) { ctx.fail(res, e.code, e.message); return; }
  const code = (e as { code?: string })?.code;
  if (code === 'not-found') { ctx.fail(res, 'not-found', (e as Error).message); return; }
  ctx.fail(res, 'internal', 'The Jira request failed unexpectedly. The details are in the server log.');
  console.error('[jira]', (e as Error)?.stack ?? String(e));
}

const ParentChoicePut = z.object({
  childId: z.string().min(1).max(80),
  /** Empty or missing clears the choice. */
  parentId: z.string().max(80).nullable().optional().transform((v) => v || undefined),
}).strict();

/**
 * What changed in the site settings, for the audit log: the old and new site address, and only the word
 * "changed" for the email and the token (their values are never written to the log).
 */
function siteChangeText(oldSite: string, newSite: string | undefined, emailChanged: boolean, token: string | undefined): string {
  const out: string[] = [];
  if (newSite !== undefined) out.push(`Jira site: ${oldSite || '(none)'} to ${normaliseSite(newSite) || '(none)'}.`);
  if (emailChanged) out.push('Account email changed.');
  if (token !== undefined) out.push(token ? 'API token changed.' : 'API token removed.');
  return out.join(' ');
}

/** The message of an error as the person sees it; Jira errors are already scrubbed of credentials. */
function errorText(e: unknown): string {
  if (e instanceof JiraError || e instanceof ForgeJiraError) return e.message;
  return 'The Jira request failed unexpectedly.';
}

function mappingView(ctx: Ctx, m: FullMapping) {
  const s = getSite(ctx);
  return { ...m, site: s.site, email: s.email, hasToken: ctx.repo.hasSecret('jira_token'), hasXray: ctx.repo.hasSecret('xray_client_id') && ctx.repo.hasSecret('xray_client_secret'), hasZephyr: ctx.repo.hasSecret('zephyr_token') };
}

export function register(app: Express, ctx: Ctx): void {
  ensureTables(ctx.db);
  const any = ctx.requireRole();
  // Who chose a Jira parent, as a display name (never a raw user id).
  const withNames = <T extends { notices?: PlanNotice[] }>(v: T): T => {
    if (!v.notices?.some((n) => n.choice?.chosenBy)) return v;
    const names = displayNames(ctx.db);
    return { ...v, notices: v.notices.map((n) => (n.choice?.chosenBy ? { ...n, choice: { ...n.choice, chosenBy: names.get(n.choice.chosenBy) ?? 'a person no longer listed' } } : n)) };
  };
  const audit = (req: Request, projectId: string, action: string, target?: string, detail?: string) => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target, detail });
  };

  app.get('/api/projects/:p/jira/mapping', any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    res.json(mappingView(ctx, getMapping(p)));
  }));

  app.put('/api/projects/:p/jira/mapping', ctx.requireRole(...WRITE), ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const parsed = MappingPut.safeParse(req.body ?? {});
    if (!parsed.success) { ctx.fail(res, 'invalid', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join(' '), parsed.error.issues); return; }
    const b = parsed.data;
    const user = ctx.user(req);
    // The web sends back what GET returned, so only a real change to site, email or token needs admin.
    const curSite = getSite(ctx);
    if (b.site !== undefined && normaliseSite(b.site) === curSite.site) delete b.site;
    if (b.email !== undefined && b.email.trim() === curSite.email) delete b.email;
    const siteChange = b.site !== undefined || b.email !== undefined || b.token !== undefined;
    if (siteChange && !ADMIN.includes(user.role)) { ctx.fail(res, 'forbidden', 'Only an admin can change the Jira site, email or API token.'); return; }
    const insecure = b.site !== undefined ? insecureSiteMessage(b.site) : undefined;
    if (insecure) { ctx.fail(res, 'invalid', insecure); return; }
    const cur = getMapping(p);
    const { site, email, token, ...rest } = b;
    const next: FullMapping = {
      ...cur, ...rest,
      projectKey: (rest.projectKey ?? cur.projectKey).toUpperCase(),
      issueTypes: { ...cur.issueTypes, ...(rest.issueTypes ?? {}) },
      fields: { ...cur.fields, ...(rest.fields ?? {}) },
    };
    for (const k of Object.keys(next.fields) as (keyof FullMapping['fields'])[]) if (!next.fields[k]) delete next.fields[k];
    if (!next.issueTypes.l1 || !next.issueTypes.l3 || !next.issueTypes.l4) { ctx.fail(res, 'invalid', 'The epic, story and sub-task work types cannot be empty.'); return; }
    ctx.repo.updateProject(p.id, { settings: { ...p.settings, jira: next } });
    if (site !== undefined) ctx.repo.setSetting('jira.site', normaliseSite(site));
    if (email !== undefined) ctx.repo.setSetting('jira.email', email.trim());
    if (token !== undefined) ctx.repo.setSecret('jira_token', token ? token : null);
    audit(req, p.id, 'jira.mapping', next.projectKey, siteChange ? `Mapping and Jira site settings saved. ${siteChangeText(curSite.site, site, email !== undefined, token)}` : 'Mapping saved.');
    res.json(mappingView(ctx, next));
  }));

  // The role check for the connection test and the dry run is made here, not by requireRole, so a refusal
  // is recorded in the audit log too. Audit details never hold the token: only names, counts and messages.
  const refuseRole = (req: Request, res: Response, projectId: string, action: string, what: string): boolean => {
    const role = ctx.user(req).role as Role;
    if (REVIEW.includes(role)) return false;
    const msg = `Your role is ${role}. Only a reviewer, an author or an admin can ${what}.`;
    audit(req, projectId, action, undefined, `Refused: ${msg}`);
    ctx.fail(res, 'forbidden', msg);
    return true;
  };

  app.post('/api/projects/:p/jira/test-connection', any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    if (refuseRole(req, res, p.id, 'jira.test-connection', 'test the Jira connection')) return;
    if (refuseSharedJira(ctx, req, res, p.id, 'test-connection')) return;
    try {
      const out = await testConnection(ctx, p.id, jiraDeps);
      audit(req, p.id, 'jira.test-connection', out.project?.key ?? getMapping(p).projectKey, out.ok ? `Connected to ${out.site} as ${out.user ?? 'an unnamed user'}.` : `Signed in to ${out.site}, with problems: ${out.message}`);
      res.json(out);
    } catch (e) {
      audit(req, p.id, 'jira.test-connection', getMapping(p).projectKey, `Failed: ${errorText(e)}`);
      sendError(ctx, res, e);
    }
  }));

  app.get('/api/projects/:p/jira/validate', any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const includeTests = req.query.tests === undefined ? undefined : req.query.tests !== '0' && req.query.tests !== 'false';
    try { res.json(withNames(validateProject(ctx, p.id, { includeTests }))); } catch (e) { sendError(ctx, res, e); }
  }));

  // An item with more than one parent: which one Jira gets. Stored beside the export, never in the backlog.
  app.put('/api/projects/:p/jira/parent-choice', ctx.requireRole(...WRITE), ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const parsed = ParentChoicePut.safeParse(req.body ?? {});
    if (!parsed.success) { ctx.fail(res, 'invalid', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join(' ')); return; }
    const { childId, parentId } = parsed.data;
    const parents = ctx.repo.edges(p.id, { type: 'parent', to: childId }).map((e) => e.from);
    if (parents.length < 2) { ctx.fail(res, 'invalid', `${childId} does not have more than one parent, so there is nothing to choose.`); return; }
    if (parentId && !parents.includes(parentId)) { ctx.fail(res, 'invalid', `${parentId} is not a parent of ${childId}. Choose one of ${parents.join(', ')}.`); return; }
    const u = ctx.user(req);
    setParentChoice(ctx.db, p.id, childId, parentId ?? null, u.id, new Date().toISOString());
    audit(req, p.id, 'jira.parent-choice', childId, parentId ? `Jira parent of ${childId} set to ${parentId}.` : `Jira parent choice for ${childId} cleared; the parent linked first is used.`);
    res.json(withNames(validateProject(ctx, p.id)));
  }));

  // The exact rows the CSV and Excel exports hold, as JSON, for the preview table. ?tests=0 leaves test cases out.
  app.get('/api/projects/:p/jira/rows', any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const includeTests = req.query.tests === undefined ? undefined : req.query.tests !== '0' && req.query.tests !== 'false';
    try {
      const t = buildJiraRows(ctx, p.id, { includeTests });
      const counts: Record<string, number> = {};
      for (const m of t.meta) counts[m.issueType] = (counts[m.issueType] ?? 0) + 1;
      // The same validation as GET /validate: the hierarchy errors plus the plan's warnings and notices.
      res.json({ headers: t.headers, rows: t.rows, meta: t.meta, counts, validation: withNames(validationOf(t)), traceIncluded: t.traceIncluded });
    } catch (e) { sendError(ctx, res, e); }
  }));

  // The Jira site, email and API token are site-wide (one Jira for the whole installation): admin only, never echoed back.
  const siteView = () => { const s = getSite(ctx); return { site: s.site, email: s.email, hasToken: ctx.repo.hasSecret('jira_token'), publicUrl: publicBaseUrl(ctx) }; };
  app.get('/api/jira/site', any, ctx.h((_req, res) => {
    res.json(siteView());
  }));
  app.put('/api/jira/site', ctx.requireRole(...ADMIN), ctx.h((req, res) => {
    const parsed = SitePut.safeParse(req.body ?? {});
    if (!parsed.success) { ctx.fail(res, 'invalid', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join(' ')); return; }
    const b = parsed.data;
    const insecure = b.site !== undefined ? insecureSiteMessage(b.site) : undefined;
    if (insecure) { ctx.fail(res, 'invalid', insecure); return; }
    const before = getSite(ctx);
    const publicBefore = publicBaseUrl(ctx);
    if (b.site !== undefined) ctx.repo.setSetting('jira.site', normaliseSite(b.site));
    if (b.email !== undefined) ctx.repo.setSetting('jira.email', b.email.trim());
    if (b.token !== undefined) ctx.repo.setSecret('jira_token', b.token ? b.token : null);
    if (b.publicUrl !== undefined) ctx.repo.setSetting('server.publicUrl', b.publicUrl.trim().replace(/\/+$/, ''));
    const u = ctx.user(req);
    const parts = [siteChangeText(before.site, b.site, b.email !== undefined, b.token)];
    if (b.publicUrl !== undefined) parts.push(`Document Forge address: ${publicBefore || '(none)'} to ${publicBaseUrl(ctx) || '(none)'}.`);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, action: 'jira.site', detail: parts.filter(Boolean).join(' ') || 'Nothing changed.' });
    res.json(siteView());
  }));

  app.get('/api/projects/:p/jira/export', any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const format = String(req.query.format ?? 'csv');
    if (format !== 'csv' && format !== 'xlsx') { ctx.fail(res, 'invalid', 'The format must be csv or xlsx.'); return; }
    const includeTests = req.query.tests === undefined ? undefined : req.query.tests !== '0' && req.query.tests !== 'false';
    try {
      const out = await exportBuffer(ctx, p.id, format, { includeTests });
      res.setHeader('Content-Type', out.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${out.fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
      res.setHeader('X-Forge-Validation', validationHeader(out.validation));
      res.setHeader('Access-Control-Expose-Headers', 'X-Forge-Validation');
      audit(req, p.id, 'jira.export', format, `${out.validation.rows} rows, ${out.validation.errors.length} validation errors, ${out.validation.warnings.length} warnings.`);
      res.send(out.body);
    } catch (e) { sendError(ctx, res, e); }
  }));

  app.post('/api/projects/:p/jira/dry-run', any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    if (refuseRole(req, res, p.id, 'jira.dry-run-refused', 'run a Jira dry run')) return;
    if (refuseSharedJira(ctx, req, res, p.id, 'dry-run')) return;
    try {
      const u = ctx.user(req);
      const out = await dryRun(ctx, p.id, u.id, jiraDeps);
      audit(req, p.id, 'jira.dry-run', out.id, `create ${out.totals.create}, update ${out.totals.update}, skip ${out.totals.skip}`);
      res.json(out);
    } catch (e) {
      audit(req, p.id, 'jira.dry-run-refused', undefined, `Refused: ${errorText(e)}`);
      sendError(ctx, res, e);
    }
  }));

  app.post('/api/projects/:p/jira/push', ctx.requireRole(...WRITE), ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    if (refuseSharedJira(ctx, req, res, p.id, 'push')) return;
    try {
      const u = ctx.user(req);
      const out = await push(ctx, p.id, { dryRunId: req.body?.dryRunId, confirmToken: req.body?.confirmToken }, u.id, jiraDeps);
      audit(req, p.id, 'jira.push', out.id, `created ${out.created}, updated ${out.updated}, failed ${out.failed.length}`);
      ctx.emit('jira', { projectId: p.id, type: 'push', id: out.id });
      res.json(out);
    } catch (e) {
      if (e instanceof ForgeJiraError) audit(req, p.id, 'jira.push-refused', req.body?.dryRunId, e.message);
      sendError(ctx, res, e);
    }
  }));

  // Rollback, step 1: what would be deleted and restored, read from Jira now. Writes nothing.
  app.post('/api/projects/:p/jira/rollback/preview', ctx.requireRole(...REVIEW), ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    if (refuseSharedJira(ctx, req, res, p.id, 'rollback-preview')) return;
    try {
      const u = ctx.user(req);
      const pushId = typeof req.body?.pushId === 'string' && req.body.pushId ? req.body.pushId : undefined;
      const out = await rollbackPreview(ctx, p.id, u.id, jiraDeps, pushId);
      audit(req, p.id, 'jira.rollback-preview', out.pushId, `delete ${out.totals.delete}, restore ${out.totals.restore}, remove ${out.totals.unlink} test links, changed since the push ${out.totals.changed}`);
      res.json({ ...out, pushedBy: nameOf(displayNames(ctx.db), out.pushedBy) ?? out.pushedBy });
    } catch (e) { sendError(ctx, res, e); }
  }));

  // Rollback, step 2: needs the preview's token. A reviewer or an admin confirms it, not the author who pushed.
  app.post('/api/projects/:p/jira/rollback', ctx.requireRole('admin', 'reviewer'), ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    if (refuseSharedJira(ctx, req, res, p.id, 'rollback')) return;
    try {
      const u = ctx.user(req);
      const out = await rollback(ctx, p.id, { rollbackId: req.body?.rollbackId, confirmToken: req.body?.confirmToken, force: req.body?.force === true }, u.id, jiraDeps);
      const r = out.rollback;
      audit(req, p.id, 'jira.rollback', out.id, `deleted ${r.deleted.length}, restored ${r.restored.length}, links removed ${r.unlinked?.length ?? 0}, skipped as changed ${r.skippedChanged.length}, failed ${r.failed.length}, not removable ${r.notRemovable.length}${r.forced ? ', forced' : ''}`);
      ctx.emit('jira', { projectId: p.id, type: 'rollback', id: out.id });
      res.json(out);
    } catch (e) {
      if (e instanceof ForgeJiraError) audit(req, p.id, 'jira.rollback-refused', req.body?.rollbackId, e.message);
      sendError(ctx, res, e);
    }
  }));

  app.get('/api/projects/:p/jira/pushes', any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const names = displayNames(ctx.db);
    res.json(listPushResults(ctx, p.id).map((r) => ({ ...r, pushedBy: nameOf(names, r.pushedBy) ?? r.pushedBy, ...(r.rollback && typeof (r.rollback as { by?: unknown }).by === 'string' ? { rollback: { ...(r.rollback as object), by: nameOf(names, (r.rollback as { by: string }).by) } } : {}) })));
  }));
}

export default register;
