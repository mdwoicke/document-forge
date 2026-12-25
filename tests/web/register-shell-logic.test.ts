// The Register screen's frame: which tab an address opens, the default tab, keys between tabs, tab counts, the files
// the Intake tick box accepts, and the words the web shares with the server.
import { describe, expect, it } from 'vitest';
import {
  OWN_PROJECT_FALLBACK, REGISTER_SOURCE_LINE, REGISTER_TABS, defaultRegisterTab, emptyRegisterState, isModelStage, isRegisterTab, registerHref,
  registerPath, registerSourceLines, tabAfterKey, tabCount, tabFromRoute,
} from '../../web/src/screens/register/register-shell-logic.ts';
import { MODEL_BLOCK_MESSAGE, NO_REGISTER, SHARED_JIRA_MESSAGE, normaliseSummary, registerFilesProblem } from '../../web/src/screens/register/register-mode.ts';
import * as server from '../../server/src/reqregister/mode.ts';

describe('register tabs', () => {
  it('has the nine tabs in the order of the work, with their test ids (wave 2 adds Flows, Plan and Baseline)', () => {
    expect(REGISTER_TABS.map((t) => t.id)).toEqual(['setup', 'rows', 'check', 'features', 'flows', 'plan', 'jira', 'forms', 'baseline']);
    expect(REGISTER_TABS.map((t) => t.label)).toEqual(['Set up', 'Rows', 'Check', 'Features', 'Flows', 'Plan', 'Jira file', 'Feature forms', 'Baseline']);
    expect(REGISTER_TABS.map((t) => t.testId)).toEqual(['register-setup', 'register-rows', 'register-check', 'register-features', 'register-flows', 'register-plan', 'register-jira', 'register-forms', 'register-baseline']);
    for (const id of ['flows', 'plan', 'baseline']) expect(REGISTER_TABS.find((t) => t.id === id)!.countKey).toBeUndefined();
  });

  it('opens Set up while an import waits or there are no rows, else Rows', () => {
    expect(defaultRegisterTab(undefined)).toBe('setup');
    expect(defaultRegisterTab({ pendingImport: false, counts: {} })).toBe('setup');
    expect(defaultRegisterTab({ pendingImport: false, counts: { rows: 0 } })).toBe('setup');
    expect(defaultRegisterTab({ pendingImport: true, counts: { rows: 60 } })).toBe('setup');
    expect(defaultRegisterTab({ pendingImport: false, counts: { rows: 60 } })).toBe('rows');
  });

  it('takes the tab from the address, and the default for a missing or unknown tab', () => {
    const live = { pendingImport: false, counts: { rows: 5 } };
    expect(tabFromRoute('check', live)).toBe('check');
    expect(tabFromRoute('forms', { pendingImport: true })).toBe('forms');
    expect(tabFromRoute(undefined, live)).toBe('rows');
    expect(tabFromRoute('nonsense', live)).toBe('rows');
    expect(tabFromRoute('constructor', live)).toBe('rows');
    expect(isRegisterTab('jira')).toBe(true);
    expect(isRegisterTab('Jira')).toBe(false);
  });

  it('moves between tabs with the arrow keys, Home and End, wrapping round', () => {
    expect(tabAfterKey('setup', 'ArrowRight')).toBe('rows');
    expect(tabAfterKey('setup', 'ArrowLeft')).toBe('baseline');
    expect(tabAfterKey('baseline', 'ArrowRight')).toBe('setup');
    expect(tabAfterKey('features', 'ArrowRight')).toBe('flows');
    expect(tabAfterKey('plan', 'ArrowRight')).toBe('jira');
    expect(tabAfterKey('forms', 'ArrowRight')).toBe('baseline');
    expect(tabAfterKey('check', 'Home')).toBe('setup');
    expect(tabAfterKey('check', 'End')).toBe('baseline');
    expect(tabAfterKey('check', 'Enter')).toBeUndefined();
    expect(tabAfterKey('check', 'ArrowDown')).toBeUndefined();
  });

  it('shows a count only when the summary has it', () => {
    const rows = REGISTER_TABS.find((t) => t.id === 'rows')!;
    const setup = REGISTER_TABS.find((t) => t.id === 'setup')!;
    expect(tabCount(rows, { rows: 60 })).toBe(60);
    expect(tabCount(rows, { rows: 0 })).toBe(0);
    expect(tabCount(rows, {})).toBeUndefined();
    expect(tabCount(rows, undefined)).toBeUndefined();
    expect(tabCount(setup, { rows: 60 })).toBeUndefined();
  });

  it('builds the addresses', () => {
    expect(registerHref('HEFI', 'jira')).toBe('#/p/HEFI/register/jira');
    expect(registerPath('HEFI', 'setup')).toBe('/p/HEFI/register/setup');
  });

  it('knows the model stages', () => {
    for (const s of ['understand', 'quality', 'design', 'backlog', 'tests', 'documents']) expect(isModelStage(s)).toBe(true);
    for (const s of ['intake', 'plan', 'jira', 'automation', 'progress', 'register', undefined]) expect(isModelStage(s)).toBe(false);
  });
});

describe('a project with no register (13.0 item 7b)', () => {
  it('sends to Intake unless the server says a register cannot be imported here', () => {
    expect(emptyRegisterState(undefined)).toEqual({ kind: 'intake' });
    expect(emptyRegisterState(NO_REGISTER)).toEqual({ kind: 'intake' });
    expect(emptyRegisterState({ canImport: true, whyNot: null })).toEqual({ kind: 'intake' });
    expect(emptyRegisterState(normaliseSummary({ hasRegister: false, canImport: false, whyNot: 'Server words.' }))).toEqual({ kind: 'own-project', why: 'Server words.' });
    expect(emptyRegisterState({ canImport: false })).toEqual({ kind: 'own-project', why: OWN_PROJECT_FALLBACK });
    expect(OWN_PROJECT_FALLBACK).not.toContain('\u2014');
  });
});

describe('the source pane on a register project', () => {
  it('names the register workbook and where rows are cited; other projects keep the usual words', () => {
    expect(registerSourceLines(undefined)).toBeUndefined();
    expect(registerSourceLines(NO_REGISTER)).toBeUndefined();
    expect(registerSourceLines(normaliseSummary({ hasRegister: true, fileName: 'vcdp.xlsx', counts: {}, mode: { register: true } }))).toEqual({ title: 'vcdp.xlsx', line: REGISTER_SOURCE_LINE });
    expect(registerSourceLines({ exists: false, mode: { register: true } })).toEqual({ title: 'Requirements register', line: REGISTER_SOURCE_LINE });
  });
});

describe('reading the summary', () => {
  it('reads the server shape (hasRegister, pending, counts with nested objects)', () => {
    const s = normaliseSummary({
      hasRegister: true, fileName: 'r.xlsx', pending: null, rev: 4,
      counts: { rows: 60, excluded: 2, bySolution: { dev: 20 }, features: 3 },
      mode: { register: true, sharedJira: true, teamLabel: 'team-abc', teamLabelIsDefault: true },
    });
    expect(s.exists).toBe(true);
    expect(s.pendingImport).toBe(false);
    expect(s.counts).toEqual({ rows: 60, excluded: 2, features: 3 });
    expect(s.mode).toEqual({ register: true, sharedJira: true, teamLabel: 'team-abc' });
    expect(s.fileName).toBe('r.xlsx');
    expect(defaultRegisterTab(s)).toBe('rows');
  });
  it('treats a waiting upload as pending, and anything odd as no register', () => {
    const s = normaliseSummary({ hasRegister: false, pending: { importId: 'i1', fileName: 'r.xlsx', uploadedAt: '2026-12-21' }, counts: { rows: 0 }, mode: { register: false, sharedJira: false, teamLabel: '' } });
    expect(s.pendingImport).toBe(true);
    expect(defaultRegisterTab(s)).toBe('setup');
    expect(normaliseSummary(undefined)).toEqual(NO_REGISTER);
    expect(normaliseSummary('nope')).toEqual(NO_REGISTER);
    expect(normaliseSummary({}).mode).toEqual({ register: false, sharedJira: false, teamLabel: '' });
  });
});

describe('the Intake tick box', () => {
  it('accepts exactly one .xlsx workbook', () => {
    expect(registerFilesProblem([])).toBeUndefined();
    expect(registerFilesProblem(['register.xlsx'])).toBeUndefined();
    expect(registerFilesProblem(['Register.XLSX'])).toBeUndefined();
  });
  it('refuses other files and more than one at once, saying nothing was sent', () => {
    for (const names of [['brd.docx'], ['old.xls'], ['register.xlsx.pdf'], ['notes.csv']]) {
      expect(registerFilesProblem(names)).toMatch(/\.xlsx.*Nothing was sent/);
    }
    expect(registerFilesProblem(['a.xlsx', 'b.xlsx'])).toMatch(/one workbook at a time.*Nothing was sent/);
  });
});

describe('words shared with the server', () => {
  it('match the server word for word and carry no em dash', () => {
    expect(MODEL_BLOCK_MESSAGE).toBe(server.MODEL_BLOCK_MESSAGE);
    expect(SHARED_JIRA_MESSAGE).toBe(server.SHARED_JIRA_MESSAGE);
    for (const t of [MODEL_BLOCK_MESSAGE, SHARED_JIRA_MESSAGE, registerFilesProblem(['x.doc'])!, registerFilesProblem(['a.xlsx', 'b.xlsx'])!]) {
      expect(t).not.toContain('\u2014');
    }
  });
});
