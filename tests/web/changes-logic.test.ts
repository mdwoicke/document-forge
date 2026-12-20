// Pure helpers behind "Bring in another document" on Change (web/src/screens/change/changes-logic.ts).
import { describe, expect, it } from 'vitest';
import type { ChangeStep, DocChangeSummary } from '../../shared/docchange.ts';
import {
  autoTypeLabel, currentStep, effectiveType, guessType, historyOf, iconOf, likelyVersionOf, nameLikeness, stepTone, stepsDone, typeToSend,
  versionCandidates, type DocLike,
} from '../../web/src/screens/change/changes-logic.ts';

const step = (state: ChangeStep['state'], kind: ChangeStep['kind'] = 'rerun-stage'): ChangeStep => ({ kind, title: kind, detail: '', state });
const summary = (id: string, at: string, over: Partial<DocChangeSummary> = {}): DocChangeSummary => ({
  id, createdAt: at, createdBy: 'Test Author', doc: { id: 'doc_a', name: 'Sheet.xlsx', type: 'requirements-sheet', version: 2, isNewVersion: true },
  route: ['ripple'], status: 'open', summary: 'Requirements sheet, version 2: ripple of 3 items; then refresh.', ...over,
});

describe('guessType', () => {
  it('reads a transcript and meeting notes from the name', () => {
    expect(guessType('Weekly sync.vtt')).toBe('meeting-notes');
    expect(guessType('call.srt')).toBe('meeting-notes');
    expect(guessType('Steering_meeting_minutes.docx')).toBe('meeting-notes');
  });
  it('reads the other intake types', () => {
    expect(guessType('Tech spec template.docx')).toBe('spec-template');
    expect(guessType('Eligibility companion guide v3.pdf')).toBe('companion-guide');
    expect(guessType('834 file layout.xlsx')).toBe('file-layout');
    expect(guessType('Current state.drawio')).toBe('current-state-flow');
    expect(guessType('Requirements sheet.xlsx')).toBe('requirements-sheet');
    expect(guessType('requirements.csv')).toBe('requirements-sheet');
    expect(guessType('Intake FRD v2.docx')).toBe('frd');
    expect(guessType('Business requirements.docx')).toBe('brd');
  });
  it('says nothing when the name says nothing', () => {
    expect(guessType('Document1.docx')).toBeUndefined();
  });
});

describe('which document a file updates', () => {
  const docs: DocLike[] = [
    { id: 'd1', name: 'Eligibility requirements sheet.xlsx', docType: 'requirements-sheet', currentVersion: 1 },
    { id: 'd2', name: 'Claims requirements sheet.xlsx', docType: 'requirements-sheet', currentVersion: 3 },
    { id: 'd3', name: 'Kickoff notes.docx', docType: 'meeting-notes', currentVersion: 1 },
  ];
  it('ignores version words when comparing names', () => {
    expect(nameLikeness('Eligibility requirements sheet.xlsx', 'Eligibility requirements sheet v2 FINAL.xlsx')).toBe(1);
    expect(nameLikeness('a.docx', 'Totally different.pdf')).toBe(0);
  });
  it('offers documents of that type, best name first', () => {
    expect(versionCandidates(docs, 'requirements-sheet', 'Claims requirements sheet v4.xlsx').map((d) => d.id)).toEqual(['d2', 'd1']);
    expect(versionCandidates(docs, undefined, 'x.docx')).toHaveLength(3);
  });
  it('picks the likely one only when the name is close enough', () => {
    expect(likelyVersionOf(docs, 'requirements-sheet', 'Eligibility requirements sheet v2.xlsx')).toBe('d1');
    expect(likelyVersionOf(docs, 'meeting-notes', 'Weekly sync 2026-12-09.vtt')).toBeUndefined();
    expect(likelyVersionOf(docs, undefined, 'Eligibility requirements sheet v2.xlsx')).toBeUndefined();
  });
});

describe('the type sent', () => {
  it('lets the server decide unless the person chose', () => {
    expect(typeToSend('auto')).toBeUndefined();
    expect(typeToSend('companion-guide')).toBe('companion-guide');
    expect(effectiveType('meeting-notes', 'auto')).toBe('meeting-notes');
    expect(effectiveType('meeting-notes', 'frd')).toBe('frd');
    expect(autoTypeLabel('meeting-notes')).toBe('Let the app decide (looks like meeting notes)');
    expect(autoTypeLabel('frd')).toBe('Let the app decide (looks like FRD)');
    expect(autoTypeLabel(undefined)).toBe('Let the app decide from what it reads');
  });
});

describe('steps', () => {
  it('finds the step to act on and counts what is finished', () => {
    const steps = [step('done', 'accept-decisions'), step('skipped'), step('ready'), step('waiting', 'refresh-documents')];
    expect(currentStep(steps)).toBe(2);
    expect(stepsDone(steps)).toBe('2 of 4 steps done');
    expect(currentStep([step('done')])).toBe(-1);
    expect(stepsDone([step('done')])).toBe('1 of 1 step done');
  });
  it('gives each state its tone', () => {
    expect(stepTone('ready')).toBe('amber');
    expect(stepTone('in-progress')).toBe('teal');
    expect(stepTone('done')).toBe('green');
    expect(stepTone('waiting')).toBe('neutral');
    expect(stepTone('skipped')).toBe('quiet');
  });
});

describe('history', () => {
  it('lists ripples and changes newest first, a ripple a change shows only once', () => {
    const ripples = [
      { id: 'rp_old', createdAt: '2026-12-01T10:00:00Z', docId: 'doc_brd', toVersion: 2 },
      { id: 'rp_sheet', createdAt: '2026-12-05T10:00:00Z', docId: 'doc_a', toVersion: 2 },
    ];
    const changes = [summary('chg_1', '2026-12-05T10:00:01Z'), summary('chg_2', '2026-12-03T10:00:00Z', { route: ['decisions'], doc: { id: 'doc_m', name: 'Sync.vtt', type: 'meeting-notes', version: 1, isNewVersion: false } })];
    const h = historyOf(ripples, changes);
    expect(h.map((e) => (e.kind === 'ripple' ? e.ripple.id : e.change.id))).toEqual(['chg_1', 'chg_2', 'rp_old']);
  });
  it('picks an icon by type', () => {
    expect(iconOf('meeting-notes', ['decisions', 'stages'])).toBe('thread');
    expect(iconOf('requirements-sheet', ['ripple'])).toBe('change');
    expect(iconOf('spec-template', ['stages'])).toBe('outline');
    expect(iconOf('companion-guide', ['stages'])).toBe('doc');
  });
});
