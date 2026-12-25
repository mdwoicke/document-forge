import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Request, Response } from 'express';
import type { Ctx } from '../context.ts';
import {
  MODEL_BLOCK_MESSAGE, SHARED_JIRA_MESSAGE, bumpRev, ensureModeTable, getRev, refuseModel, refuseSharedJira,
  registerMode, setRegisterFlag, setSharedJira,
} from './mode.ts';

function tables(db: DatabaseSync): string[] {
  return (db.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
}

function fakeCtx(db: DatabaseSync) {
  const audits: { action: string; target: string; detail: string; projectId?: string }[] = [];
  const fails: { code: string; message: string }[] = [];
  const ctx = {
    db,
    user: () => ({ id: 'u1', displayName: 'Test Person', role: 'author' }),
    repo: { audit: (e: { action: string; target: string; detail: string; projectId?: string }) => audits.push(e) },
    fail: (_res: Response, code: string, message: string) => fails.push({ code, message }),
  } as unknown as Ctx;
  return { ctx, audits, fails };
}

describe('register mode', () => {
  it('answers off and writes nothing when the table does not exist', () => {
    const db = new DatabaseSync(':memory:');
    expect(registerMode(db, 'p1')).toEqual({ register: false, sharedJira: false, teamLabel: '' });
    expect(getRev(db, 'p1')).toBe(0);
    expect(tables(db)).not.toContain('reqreg_state');
  });

  it('answers off for a project with no row', () => {
    const db = new DatabaseSync(':memory:');
    ensureModeTable(db);
    ensureModeTable(db); // safe to run twice
    expect(registerMode(db, 'p1')).toEqual({ register: false, sharedJira: false, teamLabel: '' });
    expect((db.prepare('select count(*) as n from reqreg_state').get() as { n: number }).n).toBe(0);
  });

  it('sets the register flag and shared Jira mode apart', () => {
    const db = new DatabaseSync(':memory:');
    setRegisterFlag(db, 'p1', true);
    expect(registerMode(db, 'p1')).toEqual({ register: true, sharedJira: false, teamLabel: '' });
    setSharedJira(db, 'p1', true, 'team-abc', 'author');
    expect(registerMode(db, 'p1')).toEqual({ register: true, sharedJira: true, teamLabel: 'team-abc' });
    setSharedJira(db, 'p1', false, undefined, 'admin');
    expect(registerMode(db, 'p1')).toEqual({ register: true, sharedJira: false, teamLabel: 'team-abc' });
    const row = db.prepare('select shared_set_by_role as r, shared_set_at as a from reqreg_state where project_id = ?').get('p1') as { r: string; a: string };
    expect(row.r).toBe('admin');
    expect(row.a).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    setRegisterFlag(db, 'p1', false);
    expect(registerMode(db, 'p1').register).toBe(false);
    expect(registerMode(db, 'p2')).toEqual({ register: false, sharedJira: false, teamLabel: '' });
  });

  it('raises the revision by one each time', () => {
    const db = new DatabaseSync(':memory:');
    expect(bumpRev(db, 'p1')).toBe(1);
    expect(bumpRev(db, 'p1')).toBe(2);
    expect(getRev(db, 'p1')).toBe(2);
    expect(getRev(db, 'p2')).toBe(0);
    setRegisterFlag(db, 'p1', true);
    expect(getRev(db, 'p1')).toBe(2);
  });

  it('refuses a model step only for a register project, and audits it without text', () => {
    const db = new DatabaseSync(':memory:');
    const { ctx, audits, fails } = fakeCtx(db);
    const req = {} as Request; const res = {} as Response;
    expect(refuseModel(ctx, req, res, 'p1', 'stage understand')).toBe(false);
    expect(audits).toHaveLength(0);
    setRegisterFlag(db, 'p1', true);
    expect(refuseModel(ctx, req, res, 'p1', 'stage understand')).toBe(true);
    expect(fails).toEqual([{ code: 'conflict', message: MODEL_BLOCK_MESSAGE }]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'register.model-refused', projectId: 'p1', target: 'stage understand' });
  });

  it('refuses a Jira action only while shared Jira mode is on', () => {
    const db = new DatabaseSync(':memory:');
    const { ctx, audits, fails } = fakeCtx(db);
    const req = {} as Request; const res = {} as Response;
    setRegisterFlag(db, 'p1', true);
    expect(refuseSharedJira(ctx, req, res, 'p1', 'push')).toBe(false);
    setSharedJira(db, 'p1', true, undefined, 'author');
    expect(refuseSharedJira(ctx, req, res, 'p1', 'push')).toBe(true);
    expect(fails).toEqual([{ code: 'conflict', message: SHARED_JIRA_MESSAGE }]);
    expect(audits[0]).toMatchObject({ action: 'register.jira-refused', target: 'push' });
  });

  it('messages carry no em dash', () => {
    expect(MODEL_BLOCK_MESSAGE).not.toContain('\u2014');
    expect(SHARED_JIRA_MESSAGE).not.toContain('\u2014');
  });
});
