import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeRepo, fakeCtx } from '../automation/test-support/fake-repo.ts';
import { seedEligibilityGraph } from '../automation/test-support/seed-graph.ts';
import type { Project, DefectData } from '../../../shared/types.ts';
import { ingestReport, ingestToken, rotateIngestToken, verifyIngestToken, hasIngestToken, hashStoredIngestTokens, recordManualResults, pollInbox, InvalidInput } from './ingest.ts';
import { createHash } from 'node:crypto';
import { listRuns, runResults, testHistory } from './store.ts';
import { defectDraft, raiseDefect, updateDefect, listDefects, Conflict } from './defects.ts';

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

let dir: string; let repo: FakeRepo; let ctx: ReturnType<typeof fakeCtx>; let project: Project;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-results-'));
  repo = new FakeRepo();
  project = seedEligibilityGraph(repo);
  ctx = fakeCtx(repo, dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('ingestReport', () => {
  it('stores a run, matches TC ids to active test cases and counts the rest as unmatched', () => {
    const run = ingestReport(ctx, project, fx('junit-nested.xml'), { source: 'upload', fileName: 'junit.xml' });
    expect(run).toMatchObject({ source: 'upload', format: 'junit', total: 8, passed: 5, failed: 2, skipped: 1, blocked: 0, unmatched: 2, ranAt: '2026-12-01T09:15:00.000Z', label: 'JUnit report junit.xml' });
    const results = runResults(ctx.db, run.id);
    expect(results.filter((r) => r.testId).map((r) => r.testId).sort()).toEqual(['TC-0001', 'TC-0004', 'TC-0008', 'TC-0011', 'TC-0014', 'TC-0015']);
    expect(results.find((r) => r.name.startsWith('TC-9999'))!.testId).toBeUndefined(); // not in the project
    expect(listRuns(ctx.db, project.id)).toHaveLength(1);
  });
  it('counts flaky as passed in the run totals and keeps the flaky status on the result', () => {
    const run = ingestReport(ctx, project, fx('playwright-mixed.json'), { source: 'post' });
    expect(run).toMatchObject({ format: 'playwright-json', total: 6, passed: 3, failed: 1, skipped: 2, unmatched: 1 });
    expect(runResults(ctx.db, run.id).find((r) => r.testId === 'TC-0007')!.status).toBe('flaky');
  });
  it('does not match retired test cases', () => {
    repo.updateNode(project.id, 'TC-0001', { status: 'retired' }, 'tester');
    const run = ingestReport(ctx, project, fx('junit-nested.xml'), { source: 'upload' });
    expect(run.unmatched).toBe(3);
  });
  it('rejects unreadable reports with a plain message and stores nothing', () => {
    expect(() => ingestReport(ctx, project, '{"hello": "world"}', { source: 'upload', fileName: 'notes.json' }))
      .toThrow(new InvalidInput('notes.json: The JSON is not a Playwright or Cucumber report.'));
    expect(listRuns(ctx.db, project.id)).toHaveLength(0);
  });
  it('never raises a defect automatically for failures', () => {
    ingestReport(ctx, project, fx('junit-nested.xml'), { source: 'upload' });
    expect(repo.nodes(project.id, { kind: 'defect' })).toHaveLength(0);
  });
});

describe('ingest token', () => {
  it('is issued once, stored only as a hash, compared in constant time and rotatable', () => {
    expect(verifyIngestToken(ctx, project, 'anything')).toBe(false); // none created yet
    const token = ingestToken(ctx, project)!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // shown once: later reads cannot return it, because only its hash is kept
    expect(ingestToken(ctx, project)).toBeUndefined();
    expect(hasIngestToken(ctx, project)).toBe(true);
    expect(JSON.stringify([...repo.settings.entries()])).not.toContain(token);
    expect(repo.settings.get(`ingest-token-hash:${project.id}`)).toBe(createHash('sha256').update(token).digest('hex'));
    expect(verifyIngestToken(ctx, project, token)).toBe(true);
    expect(verifyIngestToken(ctx, project, token + 'x')).toBe(false);
    expect(verifyIngestToken(ctx, project, 'short')).toBe(false);
    expect(verifyIngestToken(ctx, project, undefined)).toBe(false);
    const next = rotateIngestToken(ctx, project);
    expect(next).not.toBe(token);
    expect(verifyIngestToken(ctx, project, token)).toBe(false);
    expect(verifyIngestToken(ctx, project, next)).toBe(true);
  });
  it('hashes a plain token left by an earlier build in place, and it keeps working', () => {
    repo.settings.set(`ingest-token-hash:${project.id}`, '');
    repo.settings.set(`ingest-token:${project.id}`, 'old-plain-token-from-an-earlier-build');
    expect(verifyIngestToken(ctx, project, 'old-plain-token-from-an-earlier-build')).toBe(true);
    expect(hashStoredIngestTokens(ctx)).toBe(1);
    expect(repo.settings.get(`ingest-token:${project.id}`)).toBe('');
    expect(JSON.stringify([...repo.settings.entries()])).not.toContain('old-plain-token');
    expect(verifyIngestToken(ctx, project, 'old-plain-token-from-an-earlier-build')).toBe(true);
    expect(hashStoredIngestTokens(ctx)).toBe(0);
  });
});

describe('watched inbox folder', () => {
  it('ingests reports, moves them to processed/, and moves bad files to failed/ with an error note', () => {
    const inbox = join(dir, 'inbox', 'ELIG');
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, 'playwright.json'), fx('playwright-mixed.json'));
    writeFileSync(join(inbox, 'cucumber.json'), fx('cucumber-background-outline.json'));
    writeFileSync(join(inbox, 'notes.txt'), 'these are meeting notes, not a report');
    mkdirSync(join(dir, 'inbox', 'NOPE'), { recursive: true });
    writeFileSync(join(dir, 'inbox', 'NOPE', 'junit.xml'), fx('junit-nested.xml'));

    const out = pollInbox(ctx, { minAgeMs: 0 });
    expect(out.filter((o) => o.ok).map((o) => o.file).sort()).toEqual(['cucumber.json', 'playwright.json']);
    expect(out.find((o) => o.file === 'notes.txt')).toMatchObject({ ok: false, error: 'notes.txt: The report is neither XML nor valid JSON.' });
    expect(existsSync(join(inbox, 'processed', 'playwright.json'))).toBe(true);
    expect(existsSync(join(inbox, 'playwright.json'))).toBe(false);
    expect(existsSync(join(inbox, 'failed', 'notes.txt'))).toBe(true);
    expect(readFileSync(join(inbox, 'failed', 'notes.txt.error.txt'), 'utf8')).toContain('neither XML nor valid JSON');
    expect(existsSync(join(dir, 'inbox', 'NOPE', 'junit.xml'))).toBe(true); // unknown project: left alone
    const runs = listRuns(ctx.db, project.id);
    expect(runs.map((r) => r.source)).toEqual(['watch', 'watch']);
    expect(runs.map((r) => r.label).sort()).toEqual(['Inbox cucumber.json', 'Inbox playwright.json']);
    expect(pollInbox(ctx, { minAgeMs: 0 })).toEqual([]); // nothing left to do
  });
  it('leaves a file that is still being written for the next poll', () => {
    const inbox = join(dir, 'inbox', 'ELIG');
    mkdirSync(inbox, { recursive: true });
    const path = join(inbox, 'junit.xml');
    writeFileSync(path, fx('junit-nested.xml'));
    expect(pollInbox(ctx, { minAgeMs: 60_000 })).toEqual([]);
    const old = new Date(Date.now() - 120_000);
    utimesSync(path, old, old);
    expect(pollInbox(ctx, { minAgeMs: 60_000 })).toHaveLength(1);
  });
  it('does not overwrite an earlier processed file with the same name', () => {
    const inbox = join(dir, 'inbox', 'ELIG');
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, 'junit.xml'), fx('junit-nested.xml'));
    pollInbox(ctx, { minAgeMs: 0 });
    writeFileSync(join(inbox, 'junit.xml'), fx('junit-nested.xml'));
    pollInbox(ctx, { minAgeMs: 0 });
    expect(listRuns(ctx.db, project.id)).toHaveLength(2);
    expect(existsSync(join(inbox, 'processed', 'junit.xml'))).toBe(true);
  });
});

describe('manual entry', () => {
  it('records UAT results as a manual run with notes', () => {
    const run = recordManualResults(ctx, project, 'u-rev', {
      label: 'UAT day 1', ranAt: '2026-11-20T15:00:00Z',
      results: [{ testId: 'TC-0022', status: 'passed' }, { testId: 'TC-0023', status: 'blocked', note: 'The test mailbox is not set up yet.' }, { testId: 'TC-0024', status: 'failed', note: 'Resent twice.' }],
    });
    expect(run).toMatchObject({ source: 'manual', format: 'manual', label: 'UAT day 1', ranAt: '2026-11-20T15:00:00.000Z', total: 3, passed: 1, blocked: 1, failed: 1, unmatched: 0 });
    expect(testHistory(ctx.db, project.id, 'TC-0023')[0]).toMatchObject({ status: 'blocked', message: 'The test mailbox is not set up yet.', runLabel: 'UAT day 1', source: 'manual' });
  });
  it('requires a note for blocked, a known test case and a known status, and saves nothing on error', () => {
    expect(() => recordManualResults(ctx, project, 'u', { results: [{ testId: 'TC-0022', status: 'blocked', note: '  ' }] }))
      .toThrow('Row 1: say what is blocking TC-0022 in the note.');
    expect(() => recordManualResults(ctx, project, 'u', { results: [{ testId: 'TC-0022', status: 'passed' }, { testId: 'TC-9999', status: 'passed' }] }))
      .toThrow('Row 2: "TC-9999" is not an active test case in this project.');
    expect(() => recordManualResults(ctx, project, 'u', { results: [{ testId: 'REQ-001', status: 'passed' }] })).toThrow(InvalidInput);
    expect(() => recordManualResults(ctx, project, 'u', { results: [{ testId: 'TC-0022', status: 'flaky' }] })).toThrow('the status must be passed, failed, blocked or skipped');
    expect(() => recordManualResults(ctx, project, 'u', { results: [] })).toThrow('Add at least one result before saving.');
    expect(listRuns(ctx.db, project.id)).toHaveLength(0);
  });
  it('labels an unlabelled entry with its date', () => {
    const run = recordManualResults(ctx, project, 'u', { ranAt: '2026-11-21T09:00:00Z', results: [{ testId: 'TC-0022', status: 'passed' }] });
    expect(run.label).toBe('Manual entry 2026-11-21');
  });
});

describe('defects raised from failures', () => {
  it('prefills a draft from a failed result, raises it once, and closes it', () => {
    const run = ingestReport(ctx, project, fx('junit-nested.xml'), { source: 'upload', label: 'Nightly' });
    const failed = runResults(ctx.db, run.id).find((r) => r.testId === 'TC-0004')!;
    const draft = defectDraft(ctx, project, { resultId: failed.id });
    expect(draft).toMatchObject({ testId: 'TC-0004', title: 'TC-0004 fails: Detail record without Last Name is rejected', severity: 'high', resultId: failed.id });
    expect(draft.description).toContain('failed in run "Nightly" on 2026-12-01');
    expect(draft.description).toContain("expected [] to contain 'E-REQUIRED'");

    const defect = raiseDefect(ctx, project, 'u-rev', { resultId: failed.id, openedAt: '2026-12-01T10:00:00Z' });
    expect(defect.id).toBe('DEF-01');
    expect(defect.data).toMatchObject({ severity: 'high', state: 'open', openedAt: '2026-12-01T10:00:00Z' });
    expect(repo.edges(project.id, { from: 'DEF-01', type: 'defect-of' })[0].to).toBe('TC-0004');
    expect(() => raiseDefect(ctx, project, 'u-rev', { testId: 'TC-0004' })).toThrow(Conflict);
    expect(defectDraft(ctx, project, { testId: 'TC-0004' }).openDefect).toBe('DEF-01');

    const closed = updateDefect(ctx, project, 'u-rev', 'DEF-01', { state: 'closed', at: '2026-12-03T10:00:00Z' });
    expect(closed.data).toMatchObject({ state: 'closed', closedAt: '2026-12-03T10:00:00Z' });
    expect(closed.humanEdited).toBe(true);
    expect(listDefects(ctx, project.id)[0]).toMatchObject({ id: 'DEF-01', testId: 'TC-0004' });
    // Once closed, a new failure can get a new defect.
    expect(raiseDefect(ctx, project, 'u-rev', { testId: 'TC-0004', severity: 'critical' }).id).toBe('DEF-02');
  });
  it('refuses unmatched results, bad severities and bad states with plain messages', () => {
    const run = ingestReport(ctx, project, fx('junit-nested.xml'), { source: 'upload' });
    const unmatched = runResults(ctx.db, run.id).find((r) => !r.testId)!;
    expect(() => defectDraft(ctx, project, { resultId: unmatched.id })).toThrow(/not matched to a test case/);
    expect(() => raiseDefect(ctx, project, 'u', { testId: 'TC-0004', severity: 'urgent' })).toThrow('The severity must be critical, high, medium or low.');
    const d = raiseDefect(ctx, project, 'u', { testId: 'TC-0004' });
    expect(() => updateDefect(ctx, project, 'u', d.id, { state: 'gone' })).toThrow('The state must be open, fixed or closed.');
    const reopened = updateDefect(ctx, project, 'u', d.id, { state: 'fixed' });
    expect((reopened.data as DefectData).closedAt).toBeTruthy();
    expect((updateDefect(ctx, project, 'u', d.id, { state: 'open' }).data as DefectData).closedAt).toBeUndefined();
  });
});
