// Core routes: auth, users, system, secrets, projects, stages, the graph (nodes, edges, trace,
// coverage, question answers) and the audit log. SPEC sections 4 and 8.
import type { Express, Request, Response } from 'express';
import type { CoreCtx } from '../app.ts';
import type {
  GraphNode, NodeKind, NodeStatus, Confidence, EdgeType, StageId, Role, QuestionData, Citation, ProjectSettings, User, BacklogData, GraphEdge,
} from '../../../shared/types.ts';
import { WRITE, REVIEW, ADMIN } from '../context.ts';
import { NODE_KINDS, EDGE_TYPES, isStageId } from '../db/defaults.ts';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ROLES, SESSION_COOKIE, FIRST_RUN_FILE } from '../auth/users.ts';
import { parseCookies } from '../app.ts';
import { coverage } from '../graph/coverage.ts';
import { networkInfo } from '../network.ts';
import { investAll } from '../pipeline/invest.ts';
import { presentAudit, presentStages, withLastStatus } from './present.ts';
import { withQualityDerived } from './quality-derived.ts';
import { assumedValue, questionState } from '../docs/signals.ts';
import { exitCriteriaChanges, exitCriteriaProblem } from '../results/exit-criteria.ts';
import { removeRegisterFolder } from '../reqregister/importer.ts';
import { clearRemovalRow, listRemoved, recordRemovalRow, RemovalError, removalImpact, removalSummary, removeItems, restoreItems, withRemoval } from '../graph/removal.ts';

export const INTERNAL_USE_NOTICE = 'Internal delivery use only. Generated content must be reviewed by a person before it is used.';
/** Secret names the UI offers. Any valid name can be stored; these are listed even when unset. */
export const KNOWN_SECRETS = ['anthropic_api_key', 'openai_api_key', 'jira_token'];
/** Fields the API derives on read; never stored even when a client sends them back. */
const DERIVED_TEST_FIELDS = ['lastStatus', 'lastRunAt'];

const STATUSES: NodeStatus[] = ['draft', 'approved', 'stale', 'retired'];
const CONFIDENCES: Confidence[] = ['high', 'medium', 'low'];
const DEFAULT_STAGE: Record<NodeKind, StageId> = {
  requirement: 'understand', question: 'quality', capability: 'design', component: 'design', interface: 'design',
  'data-element': 'design', mapping: 'design', flow: 'design', term: 'design', risk: 'design',
  backlog: 'backlog', test: 'tests', section: 'documents', defect: 'progress',
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const listParam = (v: unknown): string[] | undefined => {
  if (v === undefined) return undefined;
  const raw = Array.isArray(v) ? v.map(String) : String(v).split(',');
  const list = raw.map((s) => s.trim()).filter(Boolean);
  return list.length ? list : undefined;
};

function parseCitations(v: unknown): Citation[] | string {
  if (!Array.isArray(v)) return 'Citations must be a list of { sentenceId, quote } objects.';
  const out: Citation[] = [];
  for (const c of v) {
    if (typeof c === 'string') { out.push({ sentenceId: c }); continue; }
    if (!isObj(c) || typeof c.sentenceId !== 'string' || !c.sentenceId) return 'Each citation needs a sentenceId.';
    const cit: Citation = { sentenceId: c.sentenceId };
    if (typeof c.quote === 'string') cit.quote = c.quote;
    out.push(cit);
  }
  return out;
}

/** Admin-only audit actions: failed sign-ins and refused results uploads (usernames as typed, caller addresses). */
const ADMIN_ONLY_AUDIT = new Set(['auth.fail', 'ingest.fail']);
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;
const IPV6 = /(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}(?:[0-9a-f]{1,4}|(?:\d{1,3}\.){3}\d{1,3})?(?![\w:])/gi;
/** Replace network addresses with "(address hidden)". */
export function redactAddresses(s: string | undefined): string | undefined {
  if (!s) return s;
  return s.replace(IPV6, (m) => (/[0-9a-f]/i.test(m) && (m.includes('::') || m.split(':').length >= 6) ? '(address hidden)' : m)).replace(IPV4, '(address hidden)');
}
/**
 * What a non-admin sees of the audit log: no failed sign-ins or refused uploads, and no network address in any
 * entry's detail or target, whatever the action. Admins see everything.
 */
export function auditForNonAdmin<T extends { action: string; detail?: string; target?: string }>(entries: T[]): T[] {
  return entries.filter((e) => !ADMIN_ONLY_AUDIT.has(e.action))
    .map((e) => ({ ...e, detail: e.action === 'auth.login' ? undefined : redactAddresses(e.detail), target: redactAddresses(e.target) }));
}

export function register(app: Express, ctx: CoreCtx): void {
  const { repo, users } = ctx;
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const review = ctx.requireRole(...REVIEW);
  const admin = ctx.requireRole(...ADMIN);
  const who = (req: Request): User => ctx.user(req);
  const audit = (req: Request, action: string, e: { projectId?: string; target?: string; detail?: string } = {}) => {
    const u = who(req);
    repo.audit({ userId: u.id, userName: u.displayName, action, ...e });
  };
  const changed = (projectId: string, ids: string[], by: string) => ctx.emit('graph.changed', { projectId, ids, by });

  // ---------- auth ----------
  // No lockout: failures make later attempts for the same username, and from the same address, wait
  // longer before the password is checked, and every failure is in the audit log (see auth/users.ts).
  app.post('/api/auth/login', ctx.h(async (req, res) => {
    const body = isObj(req.body) ? req.body : {};
    const username = str(body.username)?.trim() ?? '';
    const password = str(body.password) ?? '';
    if (!username || !password) return ctx.fail(res, 'invalid', 'Enter a username and a password.');
    const client = ctx.clientAddress(req);
    if (!ctx.limiter.begin(client)) {
      res.setHeader('Retry-After', '5');
      res.status(429).json({ error: { code: 'forbidden', message: 'Too many sign-in attempts are running at once. Wait a few seconds, then try again.' } });
      return;
    }
    try {
      const wait = ctx.limiter.delayFor(username, client);
      if (wait > 0) await ctx.limiter.sleep(wait);
      if (!ctx.limiter.beginCheck()) {
        res.setHeader('Retry-After', '5');
        res.status(429).json({ error: { code: 'forbidden', message: 'Too many sign-in attempts are running at once. Wait a few seconds, then try again.' } });
        return;
      }
      let user;
      try { user = await users.verifyAsync(username, password); } finally { ctx.limiter.endCheck(); }
      if (!user) {
        const { audit: one, floodStarted } = ctx.limiter.fail(username, client);
        const shown = username.replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
        if (one) repo.audit({ userId: users.byUsername(username)?.id ?? '', userName: shown, action: 'auth.fail', target: shown, detail: `Failed sign-in from ${client}.` });
        else if (floodStarted) repo.audit({ userId: '', userName: 'system', action: 'auth.fail', detail: 'More than 100 failed sign-ins in a minute. Further failures in this flood are slowed but not logged one by one.' });
        return ctx.fail(res, 'unauthenticated', 'The username or password is not correct.');
      }
      ctx.limiter.succeed(username);
      ctx.setSessionCookie(res, users.createSession(user.id));
      repo.audit({ userId: user.id, userName: user.displayName, action: 'auth.login', detail: `From ${client}.` });
      res.json({ user });
    } finally {
      ctx.limiter.end(client);
    }
  }));

  app.post('/api/auth/logout', ctx.h((req, res) => {
    const u = ctx.currentUser(req);
    const token = (req.headers.cookie ?? '').split(';').map((s) => s.trim()).find((s) => s.startsWith('forge_sid='))?.slice('forge_sid='.length);
    users.endSession(token ? decodeURIComponent(token) : undefined);
    ctx.clearSessionCookie(res);
    if (u) repo.audit({ userId: u.id, userName: u.displayName, action: 'auth.logout' });
    res.json({ ok: true });
  }));

  app.get('/api/auth/me', any, (req, res) => { res.json({ user: who(req) }); });

  // Change your own password. Your other sessions end; this one stays. The first-run passwords file is
  // deleted when an admin changes their password, so it never outlives the first sign-in.
  app.post('/api/auth/password', any, ctx.h((req, res) => {
    const body = isObj(req.body) ? req.body : {};
    const u = who(req);
    const current = str(body.current) ?? '';
    const next = str(body.next) ?? '';
    if (!users.checkPassword(u.id, current)) return ctx.fail(res, 'invalid', 'Your current password is not correct.');
    if (next === current) return ctx.fail(res, 'invalid', 'Choose a new password that is different from the current one.');
    users.setPassword(u.id, next, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    audit(req, 'auth.password', { target: u.username, detail: u.mustChangePassword ? 'First-run password replaced.' : 'Password changed; other sessions ended.' });
    let firstRunFileDeleted = false;
    const file = join(ctx.dataDir, FIRST_RUN_FILE);
    if (u.role === 'admin' && existsSync(file)) {
      try { unlinkSync(file); firstRunFileDeleted = true; } catch { /* reported below as not deleted */ }
      if (firstRunFileDeleted) audit(req, 'auth.first-run-file', { detail: `Deleted ${FIRST_RUN_FILE} after the admin changed their password.` });
    }
    res.json({ ok: true, user: users.get(u.id), firstRunFileDeleted });
  }));

  // ---------- users (admin) ----------
  app.get('/api/users', admin, (_req, res) => { res.json(users.list()); });

  app.post('/api/users', admin, ctx.h((req, res) => {
    const body = isObj(req.body) ? req.body : {};
    const role = str(body.role) as Role;
    if (!ROLES.includes(role)) return ctx.fail(res, 'invalid', 'The role must be admin, author, reviewer or viewer.');
    const user = users.create({ username: str(body.username) ?? '', displayName: str(body.displayName), role, password: str(body.password) ?? '' });
    audit(req, 'user.create', { target: user.username, detail: `Role ${user.role}` });
    res.status(201).json(user);
  }));

  app.patch('/api/users/:id', admin, ctx.h((req, res) => {
    const body = isObj(req.body) ? req.body : {};
    const patch: { displayName?: string; role?: Role; disabled?: boolean; password?: string } = {};
    if (body.displayName !== undefined) patch.displayName = String(body.displayName);
    if (body.role !== undefined) patch.role = String(body.role) as Role;
    if (body.disabled !== undefined) patch.disabled = !!body.disabled;
    if (body.password !== undefined) patch.password = String(body.password);
    if (patch.disabled === true && String(req.params.id) === who(req).id) return ctx.fail(res, 'invalid', 'You cannot disable your own account. Ask another admin to do it.');
    const user = users.update(String(req.params.id), patch); // a password reset also ends that user's sessions
    const fields = Object.keys(patch).map((k) => (k === 'password' ? 'password (reset, sessions ended)' : k));
    audit(req, 'user.update', { target: user.username, detail: `Changed ${fields.join(', ') || 'nothing'}` });
    res.json(user);
  }));

  // First-run accounts still on their first-run password and not yet asked to change it. Folders created before the
  // forced change existed are not forced automatically; the admin sees them listed and can require a change.
  app.get('/api/users/first-run', admin, ctx.h((_req, res) => {
    const list = users.firstRunAccounts(ctx.dataDir, process.env.FORGE_DEMO_PASSWORD || undefined);
    // FORGE_HIDE_FIRST_RUN_BANNER=1 hides the standing banner only; Settings, Users and roles still lists the accounts.
    res.json({ accounts: list.map(({ user, reason }) => ({ id: user.id, username: user.username, displayName: user.displayName, role: user.role, reason })), bannerHidden: process.env.FORGE_HIDE_FIRST_RUN_BANNER === '1' });
  }));

  app.post('/api/users/:id/require-password-change', admin, ctx.h((req, res) => {
    const user = users.requirePasswordChange(String(req.params.id));
    audit(req, 'user.require-password-change', { target: user.username, detail: 'Must choose a new password at the next sign-in.' });
    res.json(user);
  }));

  // ---------- system ----------
  app.get('/api/system', ctx.h(async (req, res) => {
    const u = ctx.currentUser(req);
    // Signed out (or still on a first-run password): only what the sign-in page shows. The version,
    // port, network addresses and QR code are for signed-in people.
    if (!u || u.mustChangePassword) {
      res.json({ name: 'Document Forge', notice: INTERNAL_USE_NOTICE, lan: [], providers: [], signedIn: false });
      return;
    }
    const net = networkInfo(ctx.port);
    let providers: unknown[] = [];
    if (u && ctx.providers) {
      try { providers = await ctx.providers.statuses(); } catch { providers = []; }
    }
    const body: Record<string, unknown> = {
      name: 'Document Forge', version: ctx.version, notice: INTERNAL_USE_NOTICE,
      port: ctx.port, local: net.local, lan: net.lan, qrSvg: net.qrSvg, providers,
      signedIn: !!u,
    };
    if (u?.role === 'admin') body.areas = ctx.areas;
    res.json(body);
  }));

  // ---------- secrets (admin, write-only) ----------
  app.get('/api/secrets', admin, (_req, res) => {
    const stored = new Map(repo.secretNames().map((s) => [s.name, s.updatedAt] as const));
    const names = [...new Set([...KNOWN_SECRETS, ...stored.keys()])];
    res.json(names.map((name) => ({ name, set: stored.has(name), updatedAt: stored.get(name) ?? null })));
  });

  app.put('/api/secrets/:name', admin, ctx.h((req, res) => {
    const name = String(req.params.name);
    const body = isObj(req.body) ? req.body : {};
    const value = body.value === null ? null : str(body.value);
    if (value === undefined) return ctx.fail(res, 'invalid', 'Send the secret as { "value": "..." }, or { "value": null } to remove it.');
    repo.setSecret(name, value);
    audit(req, value ? 'secret.set' : 'secret.clear', { target: name });
    res.json({ name, set: repo.hasSecret(name) });
  }));

  app.delete('/api/secrets/:name', admin, ctx.h((req, res) => {
    const name = String(req.params.name);
    repo.setSecret(name, null);
    audit(req, 'secret.clear', { target: name });
    res.json({ name, set: false });
  }));

  // ---------- projects ----------
  app.get('/api/projects', any, (_req, res) => { res.json(repo.listProjects()); });

  app.post('/api/projects', write, ctx.h((req, res) => {
    const body = isObj(req.body) ? req.body : {};
    const p = repo.createProject({ name: str(body.name) ?? '', key: str(body.key), description: str(body.description) }, who(req).id);
    if (isObj(body.settings)) repo.updateProject(p.id, { settings: body.settings as unknown as ProjectSettings });
    audit(req, 'project.create', { projectId: p.id, target: p.key, detail: p.name });
    res.status(201).json(repo.getProject(p.id));
  }));

  app.get('/api/projects/:p', any, (req, res) => {
    const p = ctx.project(req, res);
    if (p) res.json(p);
  });

  app.patch('/api/projects/:p', write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = isObj(req.body) ? req.body : {};
    const patch: { name?: string; description?: string; settings?: ProjectSettings } = {};
    if (body.name !== undefined) patch.name = String(body.name);
    if (body.description !== undefined) patch.description = String(body.description);
    if (body.settings !== undefined) {
      if (!isObj(body.settings)) return ctx.fail(res, 'invalid', 'Project settings must be an object.');
      const bad = isObj(body.settings.exitCriteria) ? exitCriteriaProblem(body.settings.exitCriteria) : undefined;
      if (bad) return ctx.fail(res, 'invalid', bad);
      patch.settings = body.settings as unknown as ProjectSettings;
    }
    const out = repo.updateProject(p.id, patch);
    audit(req, 'project.update', { projectId: p.id, target: p.key, detail: `Changed ${Object.keys(patch).join(', ') || 'nothing'}` });
    for (const change of exitCriteriaChanges(p.settings?.exitCriteria, out.settings?.exitCriteria)) audit(req, 'project.exit-criteria', { projectId: p.id, target: p.key, detail: change });
    res.json(out);
  }));

  app.delete('/api/projects/:p', admin, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    repo.deleteProject(p.id);
    // the register lane's files (kept workbook, flow files, baseline, template) are the client's own: they go too
    const left = removeRegisterFolder(ctx.dataDir, p.id);
    audit(req, 'project.delete', { projectId: p.id, target: p.key, detail: left ? `${p.name}. ${left}` : p.name });
    res.json(left ? { ok: true, filesLeft: left } : { ok: true });
  }));

  app.get('/api/projects/:p/stages', any, (req, res) => {
    const p = ctx.project(req, res);
    if (p) res.json(presentStages(ctx.db, repo.stages(p.id), p.id));
  });

  // ---------- graph: nodes ----------
  app.get('/api/projects/:p/nodes', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const kinds = listParam(req.query.kind);
    if (kinds?.some((k) => !(NODE_KINDS as string[]).includes(k))) return ctx.fail(res, 'invalid', `Unknown kind. Use one of: ${NODE_KINDS.join(', ')}.`);
    const statuses = listParam(req.query.status);
    if (statuses?.some((s) => !(STATUSES as string[]).includes(s))) return ctx.fail(res, 'invalid', `Unknown status. Use one of: ${STATUSES.join(', ')}.`);
    const stage = str(req.query.stage);
    if (stage && !isStageId(stage)) return ctx.fail(res, 'invalid', 'Unknown stage.');
    let list = repo.nodes(p.id, {
      kind: kinds as NodeKind[] | undefined, status: statuses as NodeStatus[] | undefined,
      stage: stage as StageId | undefined, q: str(req.query.q), ids: listParam(req.query.ids),
    });
    // Retired items are hidden unless asked for by status or includeRetired=1.
    if (!statuses && !['1', 'true'].includes(String(req.query.includeRetired ?? ''))) list = list.filter((n) => n.status !== 'retired');
    res.json(withRemoval(repo, ctx.db, p.id, withQualityDerived(ctx, p.id, withLastStatus(ctx.db, p.id, list))));
  }));

  app.get('/api/projects/:p/nodes/:id', any, (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const n = repo.node(p.id, String(req.params.id));
    if (!n) return ctx.fail(res, 'not-found', `There is no item ${req.params.id} in this project.`);
    res.json(withRemoval(repo, ctx.db, p.id, withQualityDerived(ctx, p.id, withLastStatus(ctx.db, p.id, [n])))[0]);
  });

  app.post('/api/projects/:p/nodes', write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = isObj(req.body) ? req.body : {};
    const kind = str(body.kind) as NodeKind;
    if (!(NODE_KINDS as string[]).includes(kind)) return ctx.fail(res, 'invalid', `Choose what kind of item this is: ${NODE_KINDS.join(', ')}.`);
    const title = (str(body.title) ?? '').trim();
    if (!title) return ctx.fail(res, 'invalid', 'An item needs a title.');
    if (body.data !== undefined && !isObj(body.data)) return ctx.fail(res, 'invalid', 'Item data must be an object.');
    const status = (str(body.status) ?? 'draft') as NodeStatus;
    if (!STATUSES.includes(status)) return ctx.fail(res, 'invalid', `Unknown status. Use one of: ${STATUSES.join(', ')}.`);
    const confidence = (str(body.confidence) ?? 'high') as Confidence;
    if (!CONFIDENCES.includes(confidence)) return ctx.fail(res, 'invalid', 'Confidence must be high, medium or low.');
    const stage = str(body.stage) ?? DEFAULT_STAGE[kind];
    if (!isStageId(stage)) return ctx.fail(res, 'invalid', 'Unknown stage.');
    let citations: Citation[] = [];
    if (body.citations !== undefined) {
      const c = parseCitations(body.citations);
      if (typeof c === 'string') return ctx.fail(res, 'invalid', c);
      citations = c;
    }
    const id = str(body.id)?.trim();
    if (id !== undefined && !/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(id)) return ctx.fail(res, 'invalid', 'An item id is letters, digits, dots, dashes or underscores and starts with a letter.');
    // Optional links made in the same call: { from?, to?, type, note? }; a missing end is the new item.
    const NEW = '\u0000new';
    const edgeSpecs: { from: string; to: string; type: EdgeType; note?: string }[] = [];
    if (body.edges !== undefined) {
      if (!Array.isArray(body.edges)) return ctx.fail(res, 'invalid', 'edges must be a list of { from, to, type } links; leave from or to out to mean the new item.');
      for (const raw of body.edges) {
        if (!isObj(raw)) return ctx.fail(res, 'invalid', 'Each link needs a type and at least one of from and to.');
        const type = str(raw.type) as EdgeType;
        if (!(EDGE_TYPES as readonly string[]).includes(type)) return ctx.fail(res, 'invalid', `Unknown link type. Use one of: ${EDGE_TYPES.join(', ')}.`);
        const from = str(raw.from)?.trim() || NEW, to = str(raw.to)?.trim() || NEW;
        if (from === NEW && to === NEW) return ctx.fail(res, 'invalid', 'A link needs the other item: give from or to.');
        if (from === to) return ctx.fail(res, 'invalid', 'An item cannot be linked to itself.');
        const other = from === NEW ? to : from;
        if (other !== NEW && !repo.node(p.id, other)) return ctx.fail(res, 'invalid', `The link goes to ${other}, which is not an item in this project.`);
        const spec: { from: string; to: string; type: EdgeType; note?: string } = { from, to, type };
        if (str(raw.note)) spec.note = str(raw.note);
        edgeSpecs.push(spec);
      }
    }
    const u = who(req);
    let n = null as unknown as GraphNode;
    const made: GraphEdge[] = [];
    repo.transaction(() => {
      n = repo.createNode(p.id, {
        id: id || undefined, kind, title, data: (body.data ?? {}) as Record<string, unknown>, status, origin: 'human', confidence,
        assumption: body.assumption === undefined ? false : !!body.assumption, citations, stage,
      }, u.displayName);
      for (const e of edgeSpecs) made.push(repo.addEdge(p.id, e.from === NEW ? n.id : e.from, e.to === NEW ? n.id : e.to, e.type, e.note));
    });
    audit(req, 'node.create', { projectId: p.id, target: n.id, detail: `${kind}: ${title}${made.length ? ` (${made.length} link${made.length === 1 ? '' : 's'})` : ''}` });
    changed(p.id, [n.id, ...made.flatMap((e) => [e.from, e.to])], u.displayName);
    res.status(201).json(made.length ? { ...n, edges: made } : n);
  }));

  app.patch('/api/projects/:p/nodes/:id', write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    const cur = repo.node(p.id, id);
    if (!cur) return ctx.fail(res, 'not-found', `There is no item ${id} in this project.`);
    const body = isObj(req.body) ? req.body : {};
    const patch: Partial<Pick<GraphNode, 'title' | 'data' | 'status' | 'confidence' | 'assumption' | 'citations' | 'staleReason'>> = {};
    if (body.title !== undefined) {
      const t = String(body.title).trim();
      if (!t) return ctx.fail(res, 'invalid', 'An item needs a title.');
      patch.title = t;
    }
    if (body.data !== undefined) {
      if (!isObj(body.data)) return ctx.fail(res, 'invalid', 'Item data must be an object.');
      const incoming: Record<string, unknown> = { ...body.data };
      if (cur.kind === 'test') for (const k of DERIVED_TEST_FIELDS) delete incoming[k];
      if (cur.kind === 'backlog') delete incoming.invest; // recomputed below, never taken from the client
      patch.data = isObj(cur.data) ? { ...cur.data, ...incoming } : incoming; // shallow merge
    }
    if (body.status !== undefined) {
      if (!STATUSES.includes(body.status as NodeStatus)) return ctx.fail(res, 'invalid', `Unknown status. Use one of: ${STATUSES.join(', ')}.`);
      patch.status = body.status as NodeStatus;
    }
    if (body.confidence !== undefined) {
      if (!CONFIDENCES.includes(body.confidence as Confidence)) return ctx.fail(res, 'invalid', 'Confidence must be high, medium or low.');
      patch.confidence = body.confidence as Confidence;
    }
    if (body.assumption !== undefined) patch.assumption = !!body.assumption;
    if (body.citations !== undefined) {
      const c = parseCitations(body.citations);
      if (typeof c === 'string') return ctx.fail(res, 'invalid', c);
      patch.citations = c;
    }
    if (body.staleReason !== undefined) patch.staleReason = body.staleReason === null ? undefined : String(body.staleReason);
    if (!Object.keys(patch).length) return ctx.fail(res, 'invalid', 'Nothing to change. Send one or more of: title, data, status, confidence, assumption, citations, staleReason.');
    // A story's INVEST check is the server's: recompute it from the edited story so the client never has to.
    if (cur.kind === 'backlog' && (patch.data !== undefined || patch.title !== undefined)) {
      const next = { ...cur, ...patch, data: (patch.data ?? cur.data) } as GraphNode<BacklogData>;
      if (next.data?.level === 3) {
        const backlog = repo.nodes<BacklogData>(p.id, { kind: 'backlog' }).filter((x) => x.status !== 'retired').map((x) => (x.id === id ? next : x));
        const check = investAll(backlog, repo.edges(p.id, { type: 'depends-on' })).get(id);
        if (check) patch.data = { ...(next.data as object), invest: check };
      }
    }
    const u = who(req);
    const n = repo.transaction(() => {
      const out = repo.updateNode(p.id, id, patch, u.displayName, { human: true });
      // A status change into or out of 'retired' keeps the Removed items list right.
      if (patch.status === 'retired' && cur.status !== 'retired') recordRemovalRow(ctx.db, p.id, id, u.displayName, cur.status);
      if (patch.status !== undefined && patch.status !== 'retired' && cur.status === 'retired') clearRemovalRow(ctx.db, p.id, id);
      return out;
    });
    audit(req, 'node.edit', { projectId: p.id, target: id, detail: `Changed ${Object.keys(patch).join(', ')} (rev ${n.rev})` });
    changed(p.id, [id], u.displayName);
    res.json(n);
  }));

  // ---------- removing and restoring items (a soft delete, kept in the history) ----------
  const removalFail = (res: Response, err: unknown): boolean => {
    if (err instanceof RemovalError) { ctx.fail(res, err.code, err.message); return true; }
    return false;
  };
  const idList = (v: unknown): string[] | string => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return 'also must be a list of item ids.';
    return v as string[];
  };

  app.get('/api/projects/:p/nodes/:id/removal', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    try { res.json(removalImpact(repo, ctx.db, p.id, String(req.params.id))); } catch (err) { if (!removalFail(res, err)) throw err; }
  }));

  // Remove an item, and the linked items the person ticked (`also`: a subset of GET .../removal dependents).
  // Callers that send no body remove just the one item.
  app.delete('/api/projects/:p/nodes/:id', write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    const body = isObj(req.body) ? req.body : {};
    const also = idList(body.also);
    if (typeof also === 'string') return ctx.fail(res, 'invalid', also);
    if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') return ctx.fail(res, 'invalid', 'The reason must be text.');
    const u = who(req);
    let removed: GraphNode[];
    try { ({ removed } = removeItems(repo, ctx.db, p.id, id, { reason: str(body.reason), also }, u.displayName)); } catch (err) { if (removalFail(res, err)) return; throw err; }
    const reason = str(body.reason)?.replace(/\s+/g, ' ').trim();
    // Ids and the person's one-line reason only: never titles or document text.
    audit(req, 'node.remove', { projectId: p.id, target: id, detail: `Removed ${removalSummary(removed)}.${reason ? ` Reason: ${reason.slice(0, 200)}` : ''}` });
    changed(p.id, removed.map((n) => n.id), u.displayName);
    res.json({ removed: withRemoval(repo, ctx.db, p.id, removed) });
  }));

  app.post('/api/projects/:p/nodes/:id/restore', write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    const body = isObj(req.body) ? req.body : {};
    const also = idList(body.also);
    if (typeof also === 'string') return ctx.fail(res, 'invalid', also);
    const u = who(req);
    let restored: GraphNode[];
    try { restored = restoreItems(repo, ctx.db, p.id, id, { also }, u.displayName); } catch (err) { if (removalFail(res, err)) return; throw err; }
    audit(req, 'node.restore', { projectId: p.id, target: id, detail: `Restored ${restored.map((n) => `${n.id} (${n.status})`).join(', ')}.` });
    changed(p.id, restored.map((n) => n.id), u.displayName);
    res.json({ restored: withRemoval(repo, ctx.db, p.id, restored) });
  }));

  app.get('/api/projects/:p/removed', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (p) res.json(listRemoved(repo, ctx.db, p.id));
  }));

  app.get('/api/projects/:p/nodes/:id/history', any, (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    if (!repo.node(p.id, id)) return ctx.fail(res, 'not-found', `There is no item ${id} in this project.`);
    res.json(repo.nodeHistory(p.id, id));
  });

  // ---------- graph: edges ----------
  app.get('/api/projects/:p/edges', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const types = listParam(req.query.type);
    if (types?.some((t) => !(EDGE_TYPES as readonly string[]).includes(t))) return ctx.fail(res, 'invalid', `Unknown link type. Use one of: ${EDGE_TYPES.join(', ')}.`);
    res.json(repo.edges(p.id, { from: str(req.query.from), to: str(req.query.to), type: types as EdgeType[] | undefined }));
  }));

  app.post('/api/projects/:p/edges', write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = isObj(req.body) ? req.body : {};
    const from = str(body.from) ?? '', to = str(body.to) ?? '', type = str(body.type) as EdgeType;
    if (!(EDGE_TYPES as readonly string[]).includes(type)) return ctx.fail(res, 'invalid', `Unknown link type. Use one of: ${EDGE_TYPES.join(', ')}.`);
    if (!from || !repo.node(p.id, from)) return ctx.fail(res, 'invalid', `The link starts at ${from || '(blank)'}, which is not an item in this project.`);
    if (!to || !repo.node(p.id, to)) return ctx.fail(res, 'invalid', `The link ends at ${to || '(blank)'}, which is not an item in this project.`);
    if (from === to) return ctx.fail(res, 'invalid', 'An item cannot be linked to itself.');
    const e = repo.addEdge(p.id, from, to, type, str(body.note));
    const u = who(req);
    audit(req, 'edge.add', { projectId: p.id, target: `${from} ${type} ${to}` });
    changed(p.id, [from, to], u.displayName);
    res.status(201).json(e);
  }));

  const removeEdge = (req: Request, res: Response, edgeId: string | undefined) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = isObj(req.body) ? req.body : {};
    let edge = edgeId ? repo.edges(p.id).find((e) => e.id === edgeId) : undefined;
    if (!edgeId && body.from && body.to && body.type) edge = repo.edges(p.id, { from: String(body.from), to: String(body.to), type: String(body.type) as EdgeType })[0];
    if (!edge) return ctx.fail(res, 'not-found', 'That link does not exist. Identify it by id, or by from, to and type.');
    repo.removeEdge(p.id, edge.id);
    const u = who(req);
    audit(req, 'edge.remove', { projectId: p.id, target: `${edge.from} ${edge.type} ${edge.to}` });
    changed(p.id, [edge.from, edge.to], u.displayName);
    res.json({ ok: true, removed: edge });
  };
  app.delete('/api/projects/:p/edges/:edgeId', write, ctx.h((req, res) => removeEdge(req, res, String(req.params.edgeId))));
  app.delete('/api/projects/:p/edges', write, ctx.h((req, res) => {
    const body = isObj(req.body) ? req.body : {};
    return removeEdge(req, res, str(body.id) ?? str(req.query.id));
  }));

  // ---------- graph: trace, coverage, questions ----------
  app.get('/api/projects/:p/trace/:id', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    if (!repo.node(p.id, id)) return ctx.fail(res, 'not-found', `There is no item ${id} in this project.`);
    res.json(repo.trace(p.id, id));
  }));

  app.get('/api/projects/:p/coverage', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (p) res.json(coverage(repo, ctx.db, p.id));
  }));

  app.post('/api/projects/:p/questions/:id/answer', review, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    const q = repo.node<QuestionData>(p.id, id);
    if (!q || q.kind !== 'question') return ctx.fail(res, 'not-found', `There is no open question ${id} in this project.`);
    const body = isObj(req.body) ? req.body : {};
    const answer = (str(body.answer) ?? '').trim();
    if (!answer) return ctx.fail(res, 'invalid', 'Write the answer before saving it.');
    const u = who(req);
    const data: QuestionData = { ...q.data, answer, answeredBy: u.displayName, answeredAt: new Date().toISOString() };
    // a real answer replaces a working assumption: the question is no longer marked as assumed
    const n = repo.updateNode<QuestionData>(p.id, id, { data, assumption: false }, u.displayName, { human: true });
    // the answer is free text and may name people: the audit log records its length, never its words
    audit(req, 'question.answer', { projectId: p.id, target: id, detail: `Answer saved (${answer.length} characters).` });
    changed(p.id, [id], u.displayName);
    res.json(n);
  }));

  // Accept one open question as a working assumption (the quality gate then treats it as resolved).
  app.post('/api/projects/:p/questions/:id/accept', review, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    const q = repo.node<QuestionData>(p.id, id);
    if (!q || q.kind !== 'question') return ctx.fail(res, 'not-found', `There is no open question ${id} in this project.`);
    const body = isObj(req.body) ? req.body : {};
    const note = (str(body.note) ?? '').trim();
    // A question accepted with no stated assumption can be accepted again, this time saying what is assumed.
    const valueless = !!q.data.answer && questionState(q) === 'assumed' && !assumedValue(q);
    if (q.data.answer && !valueless) return ctx.fail(res, 'conflict', `${id} already has an answer, so there is nothing to accept.`);
    if (valueless && !note) return ctx.fail(res, 'invalid', `${id} is already accepted as an assumption. Say what is assumed to record it.`);
    const u = who(req);
    const answer = `Accepted as a working assumption; still to be confirmed with the ${q.data.readdressedTo || q.data.addressedTo || 'named role'}.${note ? ` ${note}` : ''}`;
    const data: QuestionData = { ...q.data, answer, answeredBy: u.displayName, answeredAt: new Date().toISOString() };
    const n = repo.updateNode<QuestionData>(p.id, id, { data, assumption: true }, u.displayName, { human: true });
    audit(req, 'question.accept', { projectId: p.id, target: id, detail: note ? `Accepted as an assumption, with a note (${note.length} characters).` : 'Accepted as an assumption.' });
    changed(p.id, [id], u.displayName);
    res.json(n);
  }));

  // Re-address a question to another role (a role, never a person's name). The role the quality gate chose stays in
  // addressedTo; the new one is kept beside it and every screen shows it.
  app.post('/api/projects/:p/questions/:id/address', review, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    const q = repo.node<QuestionData>(p.id, id);
    if (!q || q.kind !== 'question') return ctx.fail(res, 'not-found', `There is no question ${id} in this project.`);
    const body = isObj(req.body) ? req.body : {};
    const role = (str(body.role) ?? '').trim().replace(/\s+/g, ' ');
    if (!role) return ctx.fail(res, 'invalid', 'Name the role the question should go to.');
    if (role.length > 120) return ctx.fail(res, 'invalid', 'A role name is at most 120 characters.');
    const u = who(req);
    const from = q.data.readdressedTo ?? q.data.addressedTo;
    const data: QuestionData = { ...q.data, readdressedTo: role, readdressedBy: u.displayName, readdressedAt: new Date().toISOString() };
    const n = repo.updateNode<QuestionData>(p.id, id, { data }, u.displayName, { human: true });
    audit(req, 'question.readdress', { projectId: p.id, target: id, detail: `Re-addressed from ${from || 'no role'} to ${role}.` });
    changed(p.id, [id], u.displayName);
    res.json(withQualityDerived(ctx, p.id, withLastStatus(ctx.db, p.id, [n]))[0]);
  }));

  // ---------- audit ----------
  app.get('/api/audit', any, ctx.h((req, res) => {
    let projectId: string | undefined;
    const pq = str(req.query.project);
    if (pq) {
      const p = repo.getProject(pq);
      if (!p) return ctx.fail(res, 'not-found', `There is no project called ${pq}.`);
      projectId = p.id;
    }
    const limit = Number(req.query.limit ?? 200);
    let entries = repo.listAudit({ projectId, limit: Number.isFinite(limit) ? limit : 200, before: str(req.query.before), action: str(req.query.action) });
    // Failed sign-ins (mistyped usernames, sometimes a password typed in the wrong box) and sign-in
    // addresses are for admins only.
    if (who(req).role !== 'admin') entries = auditForNonAdmin(entries);
    res.json(presentAudit(ctx.db, entries, (pid, nid) => repo.node(pid, nid)));
  }));
}
