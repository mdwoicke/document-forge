// Test support for document refresh: the documents fixture's eligibility graph copied into a real SQLite database
// (openDb + createRepo in a forge-refresh-* temp folder), so audit entries, node history, stages and snapshots behave
// exactly as in the app. The drafted sections take the built-in outline's keys, and every other outline section gets
// a short drafted body, so a stale-only Documents run matches each section by its key.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Ctx } from '../context.ts';
import type { GraphNode, Project, Role, SectionData, User } from '../../../shared/types.ts';
import { openDb } from '../db/open.ts';
import { createRepo, type CoreRepo } from '../db/repo.ts';
import { FakeRepo, PROJECT_ID, seedEligibilityProject } from './fixture.ts';
import { BUILT_IN_OUTLINE } from '../pipeline/stages/techspec.ts';

const KEY_OF: Record<string, string> = { purpose: '1', validation: '5', errors: '8' };
export const USERS: Record<Role, User> = {
  admin: { id: 'u-admin', username: 'admin', displayName: 'Ada Admin', role: 'admin', createdAt: '2026-01-01T00:00:00Z' },
  author: { id: 'u-author', username: 'author', displayName: 'Arlo Author', role: 'author', createdAt: '2026-01-01T00:00:00Z' },
  reviewer: { id: 'u-reviewer', username: 'reviewer', displayName: 'Rae Reviewer', role: 'reviewer', createdAt: '2026-01-01T00:00:00Z' },
  viewer: { id: 'u-viewer', username: 'viewer', displayName: 'Vic Viewer', role: 'viewer', createdAt: '2026-01-01T00:00:00Z' },
};

export interface RefreshFixture { ctx: Ctx & { repo: CoreRepo }; project: Project; dir: string; close(): void }

/** A pause long enough for the next timestamp to sort after the last one. */
export const tick = () => new Promise<void>((r) => setTimeout(r, 4));

export function refreshFixture(): RefreshFixture {
  const dir = mkdtempSync(join(tmpdir(), 'forge-refresh-'));
  const db = openDb(dir);
  const repo = createRepo(db, { secretKey: randomBytes(32) });
  for (const u of Object.values(USERS)) db.prepare('insert into users (id, username, display_name, role, password_hash, created_at) values (?,?,?,?,?,?)').run(u.id, u.username, u.displayName, u.role, 'x', u.createdAt);

  const src = new FakeRepo();
  const seeded = seedEligibilityProject(src);
  const created = repo.createProject({ name: seeded.name, key: seeded.key, description: seeded.description }, 'u-admin');
  const project = repo.updateProject(created.id, { settings: seeded.settings });
  const pid = project.id;
  const nodes = src.nodes(PROJECT_ID);
  const used = new Set<string>();
  for (const n of nodes) {
    let data = n.data;
    if (n.kind === 'section') {
      const d = n.data as SectionData;
      const key = KEY_OF[d.sectionKey] ?? d.sectionKey;
      used.add(key);
      data = { ...d, sectionKey: key, order: Number(key) } as SectionData;
    }
    // the documents fixture keeps one stale test for its own tests; a refresh starts from a settled project
    repo.createNode(pid, { id: n.id, kind: n.kind, title: n.title, data, status: n.status === 'stale' ? 'approved' : n.status, origin: n.origin, confidence: n.confidence, assumption: n.assumption, citations: n.citations, stage: n.stage }, n.updatedBy);
  }
  BUILT_IN_OUTLINE.forEach((heading, i) => {
    const key = String(i + 1);
    if (used.has(key)) return;
    const data: SectionData = { docType: 'tech-spec', sectionKey: key, heading, order: i + 1, carried: 'new', body: [{ id: 'b1', t: 'p', text: `Placeholder text for ${heading.toLowerCase()}.`, assumption: true }] };
    repo.createNode(pid, { id: `SEC-tech-spec-${String(i + 1).padStart(2, '0')}x`, kind: 'section', title: heading, data, status: 'approved', stage: 'documents', assumption: true }, 'u-author');
  });
  for (const e of src.edges(PROJECT_ID)) repo.addEdge(pid, e.from, e.to, e.type, e.note);
  const past = new Date(Date.now() - 3600_000).toISOString();
  for (const s of src.stages(PROJECT_ID)) {
    // documents approved too, so a stale-only run of it is possible and a refresh is not held by a waiting stage
    const state = s.stage === 'documents' ? 'approved' : s.state;
    repo.setStage(pid, s.stage, { state, ...(state === 'approved' ? { approvedBy: 'u-admin', approvedAt: past } : {}) });
  }

  const userOf = (req: Request): User => USERS[(req.header('x-test-role') ?? 'admin') as Role] ?? USERS.admin;
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const ctx = {
    db, repo, dataDir: dir, rootDir: join(import.meta.dirname, '..', '..', '..'), port: 0,
    requireRole: (...roles: Role[]): RequestHandler => (req, res, next) => {
      if (!req.header('x-test-role')) { ctx.fail(res, 'unauthenticated', 'Sign in first.'); return; }
      if (roles.length && !roles.includes(userOf(req).role)) { ctx.fail(res, 'forbidden', 'Your role cannot do this.'); return; }
      next();
    },
    user: userOf,
    fail: (res: Response, code: string, message: string, detail?: unknown) => {
      const status = ({ unauthenticated: 401, forbidden: 403, 'not-found': 404, invalid: 400, conflict: 409, 'provider-unavailable': 503, 'jira-unreachable': 502, internal: 500 } as Record<string, number>)[code];
      res.status(status).json({ error: { code, message, detail } });
    },
    project: (req: Request, res: Response) => {
      const p = repo.getProject(String(req.params.p));
      if (!p) ctx.fail(res, 'not-found', 'That project does not exist.');
      return p;
    },
    h: (fn: (req: Request, res: Response, next: NextFunction) => unknown) => (req: Request, res: Response, next: NextFunction) => {
      Promise.resolve().then(() => fn(req, res, next)).catch((err: unknown) => { if (!res.headersSent) ctx.fail(res, 'internal', err instanceof Error ? err.message : String(err)); });
    },
    emit: (topic: string, payload: unknown) => { for (const fn of listeners.get(topic) ?? []) fn(payload); },
    on: (topic: string, fn: (p: unknown) => void) => { const s = listeners.get(topic) ?? listeners.set(topic, new Set()).get(topic)!; s.add(fn); return () => s.delete(fn); },
  } as unknown as Ctx & { repo: CoreRepo };
  return { ctx, project, dir, close: () => { try { db.close(); } catch { /* closed */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}

/** Edit an item the way PATCH /nodes/:id does: a human edit, plus its audit entry. */
export function editItem<D>(f: RefreshFixture, id: string, patch: Partial<Pick<GraphNode<D>, 'title' | 'data'>>, who = USERS.author): GraphNode<D> {
  const n = f.ctx.repo.updateNode<D>(f.project.id, id, patch, who.displayName, { human: true });
  f.ctx.repo.audit({ userId: who.id, userName: who.displayName, projectId: f.project.id, action: 'node.edit', target: id, detail: `Changed ${Object.keys(patch).join(', ')} (rev ${n.rev})` });
  return n;
}
