// The routing table of "Bring in another document" (shared/docchange.ts): each document type takes the route its
// readers say, and the table fails this test as soon as a stage starts reading a document type it does not list.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import type { SourceDocType, StageId } from '../../../shared/types.ts';
import { REQUIREMENT_SOURCES, STAGE_INPUTS, routeFor, stagesReading } from './plan.ts';

describe('the route a document takes', () => {
  test('a new version of a requirement source goes through the ripple', () => {
    for (const t of REQUIREMENT_SOURCES) expect(routeFor(t, true, false)).toEqual({ route: ['ripple'], stages: [] });
  });
  test('a new requirements sheet is read by Understand and Design', () => {
    expect(routeFor('requirements-sheet', false, false)).toEqual({ route: ['stages'], stages: ['understand', 'design'] });
  });
  test('meeting notes go to the decision trail and the Quality gate', () => {
    expect(routeFor('meeting-notes', false, true)).toEqual({ route: ['decisions', 'stages'], stages: ['quality'] });
    expect(routeFor('meeting-notes', true, true)).toEqual({ route: ['decisions', 'stages'], stages: ['quality'] });
  });
  test('a transcript stored as another type still goes to the decision trail', () => {
    expect(routeFor('other', false, true)).toEqual({ route: ['decisions'], stages: [] });
  });
  test('a spec template re-runs the Documents stage (a new Technical Specification generation)', () => {
    expect(routeFor('spec-template', false, false)).toEqual({ route: ['stages'], stages: ['documents'] });
    expect(routeFor('spec-template', true, false)).toEqual({ route: ['stages'], stages: ['documents'] });
  });
  test('a companion guide, a file layout and a current-state flow', () => {
    expect(stagesReading('companion-guide', false)).toEqual(['quality', 'design']);
    expect(stagesReading('file-layout', true)).toEqual(['design']);
    expect(stagesReading('current-state-flow', false)).toEqual(['design']);
  });
  test('a document no stage reads only refreshes', () => {
    expect(routeFor('other', false, false)).toEqual({ route: [], stages: [] });
  });
});

describe('the table matches what the stages read', () => {
  const dir = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'pipeline', 'stages');
  const STAGE_OF_FILE: Record<string, StageId> = { 'extract.ts': 'understand', 'quality.ts': 'quality', 'design.ts': 'design', 'backlog.ts': 'backlog', 'tests.ts': 'tests', 'techspec.ts': 'documents' };
  const SOURCE_TYPES: SourceDocType[] = ['brd', 'frd', 'requirements-sheet', 'spec-template', 'file-layout', 'current-state-flow', 'companion-guide', 'meeting-notes'];
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

  test('every stage file is known to this test', () => {
    for (const f of files) expect(STAGE_OF_FILE, `a new stage file ${f}: add it here and to STAGE_INPUTS`).toHaveProperty(f);
  });

  test.each(files)('%s reads only types the table lists for its stage', (f) => {
    const src = readFileSync(join(dir, f), 'utf8');
    const stage = STAGE_OF_FILE[f];
    // any source document type named in the file, in a loadDocs list, a constant or a docType comparison
    const named = SOURCE_TYPES.filter((t) => new RegExp(`['"]${t}['"]`).test(src));
    const listed = STAGE_INPUTS.find((s) => s.stage === stage)?.types ?? [];
    for (const t of named) expect(listed, `${f} names "${t}" but the routing table does not list it for ${stage}`).toContain(t);
    // and the other way: every listed type is read there (the primary BRD reaches Understand as letter A)
    for (const t of listed) if (t !== 'brd') expect(named, `the table lists "${t}" for ${stage} but ${f} does not read it`).toContain(t);
    // a stage that reads documents goes through loadDocs or names the type it filters on
    if (listed.length && stage !== 'documents') expect(src).toMatch(/loadDocs\(/);
  });
});
