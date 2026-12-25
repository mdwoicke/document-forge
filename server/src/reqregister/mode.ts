// The register mode of a project (design.md sections 6.4 and 7): whether it is a register project, whether shared Jira
// mode is on, and its team label. Also the two refusals other routes call: no model step for a register project, and no
// push to Jira while shared Jira mode is on.
//
// This file depends on nothing of the register lane, so the foundation and the guards can be built and tested apart.
// A read never writes: when the table does not exist yet every read answers "off".
import type { DatabaseSync } from 'node:sqlite';
import type { Request, Response } from 'express';
import type { Ctx } from '../context.ts';

export const MODEL_BLOCK_MESSAGE =
  'This is a register project. Its rows are kept word for word and no model is used in it, so this step is switched off.';

export const SHARED_JIRA_MESSAGE =
  'Shared Jira mode is on for this project: nothing is pushed to Jira from Document Forge. Download the CSV or Excel file instead.';

export interface RegisterMode { register: boolean; sharedJira: boolean; teamLabel: string }

const modeReady = new WeakSet<DatabaseSync>();

export function ensureModeTable(db: DatabaseSync): void {
  if (modeReady.has(db)) return;
  db.exec(`create table if not exists reqreg_state (
    project_id text primary key,
    rev integer not null default 0,
    register integer not null default 0,
    shared_jira integer not null default 0,
    team_label text,
    shared_set_by_role text,
    shared_set_at text
  )`);
  // Additive column (finding 11): the highest row number ever given in the project, kept when the register is removed so
  // an R- id is never given twice. Added with a guard so a database that has the table already is safe.
  const cols = db.prepare('pragma table_info(reqreg_state)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'row_seq')) db.exec('alter table reqreg_state add column row_seq integer not null default 0');
  modeReady.add(db);
}

interface StateRow { rev: number; register: number; shared_jira: number; team_label: string | null }

function readState(db: DatabaseSync, projectId: string): StateRow | undefined {
  try {
    return db.prepare('select rev, register, shared_jira, team_label from reqreg_state where project_id = ?')
      .get(projectId) as StateRow | undefined;
  } catch {
    return undefined; // no table yet: nothing is on
  }
}

export function registerMode(db: DatabaseSync, projectId: string): RegisterMode {
  const r = readState(db, projectId);
  if (!r) return { register: false, sharedJira: false, teamLabel: '' };
  return { register: r.register === 1, sharedJira: r.shared_jira === 1, teamLabel: r.team_label ?? '' };
}

function ensureRow(db: DatabaseSync, projectId: string): void {
  ensureModeTable(db);
  db.prepare('insert into reqreg_state (project_id) values (?) on conflict(project_id) do nothing').run(projectId);
}

/** Marks a project as a register project, or not. Does not change shared Jira mode. */
export function setRegisterFlag(db: DatabaseSync, projectId: string, on: boolean): void {
  ensureRow(db, projectId);
  db.prepare('update reqreg_state set register = ? where project_id = ?').run(on ? 1 : 0, projectId);
}

/** Switches shared Jira mode. A team label given replaces the stored one; undefined keeps it. */
export function setSharedJira(db: DatabaseSync, projectId: string, on: boolean, teamLabel: string | undefined, role: string): void {
  ensureRow(db, projectId);
  db.prepare(`update reqreg_state set shared_jira = ?, team_label = coalesce(?, team_label),
    shared_set_by_role = ?, shared_set_at = ? where project_id = ?`)
    .run(on ? 1 : 0, teamLabel ?? null, role, new Date().toISOString(), projectId);
}

export function getRev(db: DatabaseSync, projectId: string): number {
  return readState(db, projectId)?.rev ?? 0;
}

/** Raises the register's revision by one and returns the new value. */
export function bumpRev(db: DatabaseSync, projectId: string): number {
  ensureRow(db, projectId);
  db.prepare('update reqreg_state set rev = rev + 1 where project_id = ?').run(projectId);
  return getRev(db, projectId);
}

function auditRefusal(ctx: Ctx, req: Request, projectId: string, action: string, target: string, detail: string): void {
  const u = ctx.user(req);
  ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target, detail });
}

/**
 * For a register project: audits the refusal (ids only), answers 409 with MODEL_BLOCK_MESSAGE and returns true.
 * For any other project returns false and does nothing. Call it before any payload is built.
 */
export function refuseModel(ctx: Ctx, req: Request, res: Response, projectId: string, what: string): boolean {
  if (!registerMode(ctx.db, projectId).register) return false;
  auditRefusal(ctx, req, projectId, 'register.model-refused', what,
    `A model step (${what}) was refused because this is a register project.`);
  ctx.fail(res, 'conflict', MODEL_BLOCK_MESSAGE);
  return true;
}

/** The message when an ordinary Intake upload is sent to a register project. */
export const REGISTER_DOCS_MESSAGE =
  'This is a register project. It takes only the requirements register, which is kept word for word, so other documents are not read here. Use another project for them.';

/**
 * For a register project: audits the refusal (ids only), answers 409 with REGISTER_DOCS_MESSAGE and returns true. Nothing
 * is stored. For any other project returns false and does nothing. Call it before the upload is read.
 */
export function refuseRegisterDocs(ctx: Ctx, req: Request, res: Response, projectId: string): boolean {
  if (!registerMode(ctx.db, projectId).register) return false;
  auditRefusal(ctx, req, projectId, 'register.document-refused', 'intake upload',
    'An ordinary document upload was refused because this is a register project. Nothing was stored.');
  ctx.fail(res, 'conflict', REGISTER_DOCS_MESSAGE);
  return true;
}

/**
 * While shared Jira mode is on: audits the refusal, answers 409 with SHARED_JIRA_MESSAGE and returns true.
 * Otherwise returns false and does nothing. Call it before any call to the Jira client.
 */
export function refuseSharedJira(ctx: Ctx, req: Request, res: Response, projectId: string, action: string): boolean {
  if (!registerMode(ctx.db, projectId).sharedJira) return false;
  auditRefusal(ctx, req, projectId, 'register.jira-refused', action,
    `A Jira action (${action}) was refused because shared Jira mode is on.`);
  ctx.fail(res, 'conflict', SHARED_JIRA_MESSAGE);
  return true;
}
