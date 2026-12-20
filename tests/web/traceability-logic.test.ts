// Traceability: the tiles, the filters, the status look, finding a linked item, and the sentences. Invented data only.
import { describe, expect, it } from 'vitest';
import type { Hole, HoleKind, LinkRequirement, LinkStory, TraceLinks } from '../../shared/tracelinks.ts';
import { HOLE_KINDS, countsOf, realHoles, type PackageDelta, type PackageRecord } from '../../shared/tracematrix.ts';
import {
  NO_FILTERS, capabilities, changeLine, countedRequirements, deltaLine, fileNameOf, filterHoles, filterRequirements, filterStories, filtersFor, holeTiles, idList, isFiltered,
  leftOut, locate, shownLine, statusCounts, statusDetail, statusLook, tabForHole,
} from '../../web/src/screens/traceability/trace-logic.ts';

const READY = { requirements: true, backlog: true, tests: true };
const MEANINGS: Record<string, [string, string]> = { passing: ['Passing', 'a'], 'not-run': ['Not run', 'b'], 'not-covered': ['Not covered', 'c'], 'out-of-scope': ['Out of scope', 'd'] };
const req = (id: string, o: Partial<LinkRequirement> = {}): LinkRequirement => ({
  id, title: `Title ${id}`, statement: `The kiosk shall do ${id}.`, outOfScope: false, sources: [], stories: [], tests: [], uatTests: [], trace: { key: 'not-covered', label: 'Not covered' },
  tested: 'no-data', accepted: 'no-uat-test', status: 'approved', ...o,
});
const story = (id: string, o: Partial<LinkStory> = {}): LinkStory => ({ id, title: `Story ${id}`, level: 3, requirements: [], tests: [], coveredViaRequirement: false, status: 'approved', ...o });
const hole = (kind: HoleKind, id: string, o: Partial<Hole> = {}): Hole => ({ kind, id, title: `Title ${id}`, why: 'A reason.', ...o });
const PICKUP = { id: 'CAP-001', number: '10', title: 'Pick up' };
const REPORTS = { id: 'CAP-002', number: '2', title: 'Reports' };

const links: TraceLinks = {
  projectKey: 'KIOSK', generatedAt: '2027-01-05T09:00:00.000Z', evidence: 'none', referenceSetAside: 0,
  requirements: [
    req('REQ-001', { capability: PICKUP, stories: ['STO-001'], tests: ['TC-0001'], trace: { key: 'not-run', label: 'Not run' }, sources: [{ sentenceId: 'S-1', docId: 'd', docName: 'Kiosk brief.docx', version: 1, idx: 3, section: '4 Collection', text: 'Residents scan a ticket.', primary: true }] }),
    req('REQ-002', { capability: REPORTS, stories: ['STO-002'] }),
    req('REQ-003', { capability: REPORTS }),
    req('REQ-004', { outOfScope: true, priority: 'wont', trace: { key: 'out-of-scope', label: 'Out of scope' } }),
  ],
  stories: [story('STO-001', { requirements: ['REQ-001'], coveredViaRequirement: true, jiraKey: 'KIO-7' }), story('STO-002', { requirements: ['REQ-002'] }), story('STO-003')],
  tests: [{ id: 'TC-0001', title: 'Scan', uat: false, stories: [], requirements: ['REQ-001'] }, { id: 'TC-0002', title: 'Stray', uat: false, stories: [], requirements: [] }],
  holes: [
    hole('requirement-no-story', 'REQ-003'), hole('requirement-no-test', 'REQ-002'), hole('requirement-no-test', 'REQ-003'),
    hole('story-no-test', 'STO-001', { coveredViaRequirement: true }), hole('story-no-test', 'STO-002'), hole('story-no-test', 'STO-003'), hole('story-no-requirement', 'STO-003'), hole('test-no-requirement', 'TC-0002'),
  ],
  totals: { requirements: 3, outOfScope: 1, separate: 0, withStories: 2, withTests: 1, tested: 0, accepted: 0, stories: 3, storiesWithTests: 0, tests: 2 },
};
const holes = realHoles(links, READY);
const counted = countedRequirements(links);
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('the tiles', () => {
  it('are five, with the counts of the holes and a note on stories covered another way', () => {
    const t = holeTiles(countsOf(links, READY));
    expect(t.map((x) => [x.kind, x.count])).toEqual([['requirement-no-story', 1], ['requirement-no-test', 2], ['story-no-test', 3], ['story-no-requirement', 1], ['test-no-requirement', 1]]);
    expect(t[2].note).toBe('1 has no test of its own, but a test case covers its requirement');
    expect(t.every((x) => !x.pending)).toBe(true);
  });
  it('gain a sixth only when a requirement has no source sentence', () => {
    const more = { ...links, holes: [...links.holes, hole('requirement-no-source', 'REQ-001')] };
    expect(holeTiles(countsOf(more, READY)).map((x) => x.kind)).toContain('requirement-no-source');
    expect(holeTiles(countsOf(links, READY))).toHaveLength(5);
  });
  it('say a stage has not run instead of giving a count', () => {
    const t = holeTiles(countsOf({ ...links, stories: [], tests: [] }, { requirements: true, backlog: false, tests: false }));
    expect(t[0]).toMatchObject({ count: 0, pending: 'The backlog has not been generated yet' });
    expect(t[1].pending).toBe('The test cases have not been generated yet');
  });
  it('lead to the tab that shows those items', () => {
    expect(HOLE_KINDS.map(tabForHole).filter((t) => t === 'packages')).toEqual([]);
    expect([tabForHole('requirement-no-test'), tabForHole('story-no-requirement'), tabForHole('test-no-requirement')]).toEqual(['matrix', 'stories', 'holes']);
  });
});

describe('the filters', () => {
  it('show every counted requirement when nothing is chosen, and keep the rest apart', () => {
    expect(ids(filterRequirements(counted, holes, NO_FILTERS))).toEqual(['REQ-001', 'REQ-002', 'REQ-003']);
    expect(ids(leftOut(links))).toEqual(['REQ-004']);
    expect(counted).toHaveLength(links.totals.requirements);
    expect(isFiltered(NO_FILTERS)).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, text: '  ' })).toBe(false);
  });
  it('find words in the statement, the source and the linked ids, in any order and case', () => {
    const find = (text: string) => ids(filterRequirements(counted, holes, { ...NO_FILTERS, text }));
    expect(find('ticket RESIDENTS')).toEqual(['REQ-001']);
    expect(find('sto-002')).toEqual(['REQ-002']);
    expect(find('collection')).toEqual(['REQ-001']);
    expect(find('nothing like this')).toEqual([]);
  });
  it('narrow by capability, status and holes, together', () => {
    expect(ids(filterRequirements(counted, holes, { ...NO_FILTERS, capability: 'CAP-002' }))).toEqual(['REQ-002', 'REQ-003']);
    expect(ids(filterRequirements(counted, holes, { ...NO_FILTERS, status: 'not-run' }))).toEqual(['REQ-001']);
    expect(ids(filterRequirements(counted, holes, { ...NO_FILTERS, holesOnly: true }))).toEqual(['REQ-002', 'REQ-003']);
    expect(ids(filterRequirements(counted, holes, { ...NO_FILTERS, hole: 'requirement-no-story', capability: 'CAP-002' }))).toEqual(['REQ-003']);
  });
  it('give as many rows as the tile says, for every kind', () => {
    for (const t of holeTiles(countsOf(links, READY))) {
      const f = { ...NO_FILTERS, hole: t.kind };
      const rows = tabForHole(t.kind) === 'matrix' ? filterRequirements(counted, holes, f) : tabForHole(t.kind) === 'stories' ? filterStories(links, holes, f) : filterHoles(holes, f);
      expect(rows, t.kind).toHaveLength(t.count);
    }
  });
  it('narrow stories by the capability of their requirements and by Jira key', () => {
    expect(ids(filterStories(links, holes, { ...NO_FILTERS, capability: 'CAP-002' }))).toEqual(['STO-002']);
    expect(ids(filterStories(links, holes, { ...NO_FILTERS, text: 'kio-7' }))).toEqual(['STO-001']);
  });
  it('never hide rows through a filter that the tab does not show', () => {
    const f = { text: 'x', capability: 'CAP-001', status: 'passing', holesOnly: true, hole: 'story-no-test' as const };
    expect(filtersFor('matrix', f)).toEqual(f);
    expect(filtersFor('stories', f)).toEqual({ ...f, status: '' });
    expect(filtersFor('holes', f)).toEqual({ ...NO_FILTERS, text: 'x', hole: 'story-no-test' });
  });
  it('offer only what is in use, capabilities in number order', () => {
    expect(capabilities(links).map((c) => c.label)).toEqual(['2 Reports', '10 Pick up']);
    expect(statusCounts(links, MEANINGS)).toEqual([{ key: 'not-run', name: 'Not run', n: 1 }, { key: 'not-covered', name: 'Not covered', n: 2 }]);
  });
});

describe('the status', () => {
  it('never shows green for anything but passing', () => {
    for (const k of ['failing', 'flaky', 'not-run', 'unconfirmed', 'not-testable', 'not-covered', 'out-of-scope', 'something-new']) expect(statusLook(k).tone).not.toBe('green');
    expect(statusLook('passing')).toEqual({ tone: 'green', icon: 'check' });
  });
  it('keeps what the label adds to the name', () => {
    expect(statusDetail('Not run; no story', 'Not run')).toBe('no story');
    expect(statusDetail('Not run', 'Not run')).toBe('');
    expect(statusDetail('Something else', 'Not run')).toBe('Something else');
  });
});

describe('a link that names an item', () => {
  it('finds requirements, left-out ones, stories and tests', () => {
    expect(locate(links, 'req-001', READY)).toEqual({ tab: 'matrix', rowId: 'REQ-001' });
    expect(locate(links, 'REQ-004', READY)).toEqual({ tab: 'matrix', rowId: 'REQ-004', leftOut: true });
    expect(locate(links, 'STO-002', READY)).toEqual({ tab: 'stories', rowId: 'STO-002' });
    expect(locate(links, 'TC-0001', READY)).toMatchObject({ tab: 'matrix', rowId: 'REQ-001', note: 'TC-0001 is a test case of REQ-001.' });
    expect(locate(links, 'TC-0002', READY)).toEqual({ tab: 'holes', rowId: 'TC-0002' });
    expect(locate(links, 'REQ-999', READY)).toBeUndefined();
  });
});

describe('the sentences', () => {
  it('read as plain counts', () => {
    expect(shownLine(3, 3, 'story', 'stories')).toBe('Showing all 3 stories.');
    expect(shownLine(1, 3, 'story', 'stories')).toBe('Showing 1 of 3 stories.');
    expect(idList(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D, E');
    expect(idList(['A', 'B', 'C', 'D', 'E', 'F'])).toBe('A, B, C, D and 2 more');
    expect(idList([])).toBe('None');
  });
  it('say what changed since a package', () => {
    const c = countsOf(links, READY);
    const d: PackageDelta = { since: { id: 'TP-002', builtAt: 'x' }, opened: [], closed: [], before: c, after: c, notes: [] };
    expect(deltaLine(d)).toBe('No hole has opened or closed since TP-002.');
    expect(deltaLine({ ...d, opened: [{ kind: 'story-no-test', id: 'STO-001' }] })).toBe('Since TP-002: 1 hole opened and 0 closed.');
    const p = { id: 'TP-001' } as PackageRecord;
    expect(changeLine(p)).toBe('The first package');
    expect(changeLine({ ...p, change: { since: 'TP-001', opened: 2, closed: 1 } })).toBe('2 opened, 1 closed since TP-001');
  });
  it('take the file name from the server', () => {
    expect(fileNameOf('attachment; filename="KIOSK-traceability-review-TP-001-2027-01-05.zip"')).toBe('KIOSK-traceability-review-TP-001-2027-01-05.zip');
    expect(fileNameOf(null)).toBe('traceability-review.zip');
  });
});
