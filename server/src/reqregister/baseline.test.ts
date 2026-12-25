// The rules of Register > Baseline (shared/reqregister-baseline.ts) and the document reader (baseline-read.ts): each tag
// in both directions at its edge, the index equal to comparing every pair, the half-of-rows rule at its edge, the New
// for new system reading, the header guess and item reading of the synthetic document and of CSV, and 5,000 rows against
// 5,000 items in the time budget.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jaccard, lintTokens } from '../../../shared/reqregister-lint.ts';
import {
  CHANGED_THRESHOLD, MAX_BASELINE_CANDIDATES, MAX_BASELINE_COLUMNS, MAX_BASELINE_SHEET_ROWS, buildIndex, baselineView, itemTextOf, newForNewValue,
  normaliseForCarried, shownText, suggestFor, type BaselineRowInput, type MatchItem,
} from '../../../shared/reqregister-baseline.ts';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { parseCsvRows } from '../intake/parse.ts';
import { bumpRev } from './store.ts';
import type { RegisterBaselineItem, RegisterBaselineTag } from '../../../shared/reqregister.ts';
import { BASELINE_FILE, BASELINE_ITEMS, REGISTER_ROWS, hostileRows, largeLines, registerFixture, seedLargeRegister } from './fixture.ts';
import { BaselineError, checkUnpacked, guessMapping, itemsOf, previewSheets, readBaseline, readCsv } from './baseline-read.ts';
import { computeBaseline, confirmMapping } from './baseline-store.ts';
import { sha256 } from './store.ts';

const PACK = join(import.meta.dirname, '..', '..', '..', 'test-docs', '04-requirements-register');
const items = (texts: string[]): MatchItem[] => texts.map((text, i) => ({ id: `B-${i + 1}`, text, ord: i + 1 }));

/** Every pair compared: the reference the index must equal. */
function brute(list: MatchItem[], text: string) {
  const n = normaliseForCarried(text);
  if (!n) return { tag: 'new', itemId: null };
  const sorted = [...list].sort((a, b) => a.ord - b.ord);
  const ex = sorted.find((i) => normaliseForCarried(i.text) === n);
  if (ex) return { tag: 'carried', itemId: ex.id };
  const a = new Set(lintTokens(text));
  if (!a.size) return { tag: 'new', itemId: null };
  let best: MatchItem | undefined; let s = -1;
  for (const i of sorted) {
    const b = new Set(lintTokens(i.text));
    if (!b.size) continue;
    const v = jaccard(a, b);
    if (v > s) { s = v; best = i; }
  }
  return best && s >= CHANGED_THRESHOLD ? { tag: 'changed', itemId: best.id } : { tag: 'new', itemId: null };
}

describe('each tag in both directions', () => {
  it('Carried: equal once case, white space and punctuation at the ends are ignored; not when a word inside differs', () => {
    const idx = buildIndex(items(['The system shall send the card file nightly.']));
    expect(suggestFor(idx, '  the SYSTEM shall   send the card file nightly ')).toMatchObject({ tag: 'carried', itemId: 'B-1', score: 1 });
    expect(suggestFor(idx, '"The system shall send the card file nightly"!')).toMatchObject({ tag: 'carried' });
    expect(suggestFor(idx, 'The system shall send the card file weekly.').tag).not.toBe('carried');
    // a comma inside is not punctuation at the ends: Changed, at 100% by its words
    expect(suggestFor(idx, 'The system shall send the card file, nightly.')).toMatchObject({ tag: 'changed', score: 1 });
  });
  it(`Changed at exactly ${CHANGED_THRESHOLD * 100}% alike; New just under it`, () => {
    const idx = buildIndex(items(['alpha beta gamma delta epsilon zeta']));
    expect(suggestFor(idx, 'alpha beta gamma')).toMatchObject({ tag: 'changed', itemId: 'B-1', score: 0.5 });
    const idx2 = buildIndex(items(['alpha beta gamma delta epsilon zeta eta']));
    expect(suggestFor(idx2, 'alpha beta gamma')).toMatchObject({ tag: 'new', itemId: null, score: null });
  });
  it('New: a blank requirement, one with no words and an unrelated one match nothing; the same text is no longer New once an equal item exists', () => {
    const idx = buildIndex(items(['', '...', 'Provider payments are printed as cheques.']));
    expect(suggestFor(idx, '').tag).toBe('new');
    expect(suggestFor(idx, '   ').tag).toBe('new');
    expect(suggestFor(idx, '...').tag).toBe('new');
    expect(suggestFor(idx, 'Members choose a dentist online.').tag).toBe('new');
    expect(suggestFor(buildIndex(items(['Members choose a dentist online'])), 'Members choose a dentist online.').tag).toBe('carried');
  });
  it('the best match wins, ties go to the earlier item, and an exact item beats a closer-scoring near one', () => {
    const idx = buildIndex(items(['red green blue', 'red green blue', 'red green blue cyan']));
    expect(suggestFor(idx, 'red green blue magenta').itemId).toBe('B-1');
    expect(suggestFor(buildIndex(items(['red green blue cyan', 'red green blue'])), 'red green blue').itemId).toBe('B-2');
  });
});

describe('the index gives the same answer as comparing every pair', () => {
  it('on the synthetic register, the hostile rows and the 40 items of the synthetic document', () => {
    const list = items(BASELINE_ITEMS.map((b) => b.description));
    const idx = buildIndex(list);
    const texts = [...REGISTER_ROWS.map((r) => r[3]), ...hostileRows().map((h) => h.requirement)];
    for (const t of texts) expect({ t, ...((({ tag, itemId }) => ({ tag, itemId }))(suggestFor(idx, t))) }).toEqual({ t, ...brute(list, t) });
  });
  it('on generated rows with a shared vocabulary', () => {
    const lines = largeLines(400);
    const list = items(lines.map((l, i) => (i % 2 ? l.requirement.replace('The system shall', 'Staff must') : `Old ${l.requirement}`)));
    const idx = buildIndex(list);
    for (const l of largeLines(300)) {
      const s = suggestFor(idx, l.requirement);
      expect({ tag: s.tag, itemId: s.itemId }).toEqual(brute(list, l.requirement));
    }
  });
});

const row = (id: string, o: Partial<BaselineRowInput> = {}): BaselineRowInput => ({ id, requirement: '', textHash: 'h', solution: 'dev', featureId: null, newForNew: 'Yes', excluded: false, ...o });
const item = (id: string, text: string, group: string, ord: number): RegisterBaselineItem => ({ id, key: `K-${id}`, text, textHash: sha256(text), group, sheet: 'S', rowNo: ord + 1, ord });
const tag = (rowId: string, t: RegisterBaselineTag['tag'], itemId: string | null, rowTextHash = 'h'): RegisterBaselineTag => ({ rowId, tag: t, itemId, rowTextHash, confirmed: true, byRole: 'author', at: '2026-12-20T10:00:00.000Z' });

describe('the view', () => {
  const its = [item('B-1', 'apples are red', 'Fruit', 1), item('B-2', 'pears are green', 'Fruit', 2), item('B-3', 'carrots are orange', 'Roots', 3), item('B-4', 'beets are purple', '', 4)];
  it('half of the rows is enough (2 of 4), under half is not (1 of 3); a blank group never counts; ties go by name', () => {
    const rows = [
      row('R-1', { requirement: 'apples are red' }), row('R-2', { requirement: 'pears are green' }), row('R-3', { requirement: 'kiwis' }), row('R-4', { requirement: 'plums' }),
      row('R-5', { requirement: 'carrots are orange' }), row('R-6', { requirement: 'beets are purple' }), row('R-7', { requirement: 'leeks' }),
      row('R-8', { requirement: 'apples are red' }), row('R-9', { requirement: 'carrots are orange' }),
    ];
    const v = baselineView({
      rows, items: its, tags: [], links: [],
      features: [{ id: 'F-1', name: 'half', rowIds: ['R-1', 'R-2', 'R-3', 'R-4'] }, { id: 'F-2', name: 'third', rowIds: ['R-5', 'R-6', 'R-7'] }, { id: 'F-3', name: 'tie', rowIds: ['R-8', 'R-9'] }],
    });
    const f = Object.fromEntries(v.features.map((x) => [x.featureId, x]));
    expect(f['F-1'].suggestion).toEqual({ group: 'Fruit', matched: 2 });
    expect(f['F-2'].suggestion).toBeNull();
    expect(f['F-2'].matchedBy).toEqual([{ group: 'Roots', matched: 1 }]);
    expect(f['F-3'].suggestion).toEqual({ group: 'Fruit', matched: 1 });
  });
  it('a confirmed tag stands; a stale one counts as a suggestion and is listed; disagreements only on confirmed tags', () => {
    const rows = [row('R-1', { requirement: 'apples are red', newForNew: 'Yes' }), row('R-2', { requirement: 'kiwis', newForNew: 'No', textHash: 'new-hash' }), row('R-3', { requirement: 'plums', newForNew: 'no' })];
    const v = baselineView({ rows, items: its, tags: [tag('R-1', 'carried', 'B-1'), tag('R-2', 'new', null), tag('R-3', 'new', null)], links: [], features: [] });
    expect(v.rows.map((r) => [r.rowId, r.state, r.tag])).toEqual([['R-1', 'confirmed', 'carried'], ['R-2', 'stale', 'new'], ['R-3', 'confirmed', 'new']]);
    expect(v.stale).toEqual(['R-2']);
    expect(v.disagreements).toEqual([{ rowId: 'R-1', cell: 'Yes', tag: 'carried' }, { rowId: 'R-3', cell: 'no', tag: 'new' }]);
    expect(v.counts.new).toEqual({ total: 2, confirmed: 1, suggested: 1 });
  });
  it('Dev rows in no feature sharing a group are listed (two or more); others are not', () => {
    const rows = [row('R-1', { requirement: 'apples are red' }), row('R-2', { requirement: 'pears are green' }), row('R-3', { requirement: 'carrots are orange' }),
      row('R-4', { requirement: 'apples are red', solution: 'config' }), row('R-5', { requirement: 'pears are green', featureId: 'F-1' })];
    expect(baselineView({ rows, items: its, tags: [], links: [], features: [] }).unfeatured).toEqual([{ group: 'Fruit', rowIds: ['R-1', 'R-2'] }]);
  });
  it('New for new system: yes, no or not judged', () => {
    expect(['Yes', ' y ', 'TRUE', 'new'].map(newForNewValue)).toEqual(['yes', 'yes', 'yes', 'yes']);
    expect(['No', 'n', 'false'].map(newForNewValue)).toEqual(['no', 'no', 'no']);
    expect(['', 'Dev', 'Maybe'].map(newForNewValue)).toEqual([null, null, null]);
  });
});

describe('reading the document', () => {
  it('guesses header row 3 of the synthetic document and reads 40 items with the Description as the text', async () => {
    const sheets = await readBaseline(readFileSync(join(PACK, BASELINE_FILE)), 'xlsx');
    const m = guessMapping(sheets);
    expect(m).toMatchObject({ sheet: 'Current system', headerRow: 3, columns: { key: 1, summary: 2, description: 3, group: 4 } });
    const { items: got } = itemsOf(sheets, m);
    expect(got).toHaveLength(40);
    expect(got.map((g) => g.text)).toEqual(BASELINE_ITEMS.map((b) => b.description));
    expect(got.map((g) => g.key)).toEqual(BASELINE_ITEMS.map((b) => b.key));
  });
  it('reads CSV, falls back to the Summary where the Description is blank, and skips rows with neither key nor text', async () => {
    const csv = 'Issue key,Title,Story text,Epic\r\nOLD-1,Short one,,Billing\r\nOLD-2,Second,"Long text, with a comma\nand a line",Billing\r\n,,,\r\n=2+2,x,,\r\n';
    const sheets = await readBaseline(Buffer.from(csv), 'csv');
    const m = guessMapping(sheets);
    expect(m).toMatchObject({ sheet: 'CSV', headerRow: 1, columns: { key: 1, summary: 2, description: 3, group: 4 } });
    const { items: got } = itemsOf(sheets, m);
    expect(got.map((g) => [g.key, g.text, g.group])).toEqual([['OLD-1', 'Short one', 'Billing'], ['OLD-2', 'Long text, with a comma\nand a line', 'Billing'], ['=2+2', 'x', '']]);
    expect(itemTextOf('summary', 'desc', { columns: { summary: 2 } })).toBe('summary');
  });
});

/** The text of baseline item i in the scale tests: a third equal, a third near, a third unrelated. */
const scaleText = (l: { requirement: string }, i: number) =>
  i % 3 === 0 ? l.requirement : i % 3 === 1 ? l.requirement.replace('The system shall', 'The old system must') : `Retired: ${l.requirement.split(' ').reverse().join(' ')}`;

describe('scale', () => {
  // Budgets (integration fix): the whole read was measured at about 1.2 s alone and took 7.9 s once while the whole
  // suite ran in parallel, so the time limit is 20 s (a ceiling for a loaded machine, not the proof of growth). Growth
  // is proven by the next test: comparing every row with every item (25 million pairs) costs about 4 s of Jaccard alone,
  // too close to any wall-clock limit to be caught by one, so the next test compares 1,000 against 5,000 instead.
  it('5,000 register rows against 5,000 items with a shared vocabulary within a loaded-machine ceiling of 20 s (measured about 1.2 s alone)', async () => {
    const f = registerFixture();
    try {
      await seedLargeRegister(f.ctx, f.pid, 5000);
      const lines = largeLines(5000);
      const parsed = lines.map((l, i) => ({
        key: `OLD-${i + 1}`, group: `Group ${i % 40}`, sheet: 'Current system', rowNo: i + 2,
        text: scaleText(l, i),
      }));
      f.ctx.db.prepare(`insert into reqreg_baseline (project_id, file_name, sha256, bytes, raw_path, uploaded_at, uploaded_by_role) values (?, 'b.xlsx', 'x', 1, 'x', 'now', 'author')`).run(f.pid);
      confirmMapping(f.ctx.db, f.pid, { sheet: 'Current system', headerRow: 1, columns: { key: 1, description: 2, group: 3 } }, parsed);
      const t0 = performance.now();
      const c = await computeBaseline(f.ctx.db, f.pid);
      const ms = performance.now() - t0;
      expect(c.view.rows).toHaveLength(5000);
      expect(c.view.counts.carried.total + c.view.counts.changed.total + c.view.counts.new.total).toBe(5000);
      expect(c.view.counts.carried.total).toBeGreaterThan(1500);
      expect(ms).toBeLessThan(20_000);
      // a second read (a second page) comes from memory: ms 0 is the proof; the wall clock only reloads the register
      const t1 = performance.now();
      expect((await computeBaseline(f.ctx.db, f.pid)).ms).toBe(0);
      expect(performance.now() - t1).toBeLessThan(5000);
    } finally { f.close(); }
  }, 90_000);

  it('stays well under the cost of comparing every row with every item (measured against that cost on the same machine)', () => {
    // The pure matching (index and view) of 5,000 rows against 5,000 items, set against the Jaccard of every pair
    // (25 million, estimated from 500 rows against all 5,000 items, times 10), each the best of two runs taken in turn
    // so a busy machine slows both alike: the share does not depend on the machine's speed or load. An all-pairs
    // matcher costs at least the whole reference (share 1 or more); measured share about 0.3 (see the console line).
    // The shared vocabulary of this data makes rows share words with many items, which the candidate cap
    // (MAX_BASELINE_CANDIDATES) bounds.
    const lines = largeLines(5000);
    const items: RegisterBaselineItem[] = lines.map((l, i) => {
      const text = scaleText(l, i);
      return { id: `B-${i + 1}`, key: `OLD-${i + 1}`, text, textHash: sha256(text), group: `Group ${i % 40}`, sheet: 'Current system', rowNo: i + 2, ord: i };
    });
    const rows = lines.map((l, i) => ({ id: `R-${String(i + 1).padStart(4, '0')}`, requirement: l.requirement, textHash: sha256(l.requirement), solution: 'dev' as const, featureId: null, newForNew: '', excluded: false }));
    const rowSets = rows.map((r) => new Set(lintTokens(r.requirement)));
    const itemSets = items.map((x) => new Set(lintTokens(x.text)));
    const matching = () => { const t = performance.now(); baselineView({ rows, items, tags: [], features: [], links: [], index: buildIndex(items) }); return performance.now() - t; };
    const allPairs = () => {
      const t = performance.now(); let sum = 0;
      for (let i = 0; i < 500; i++) for (const s of itemSets) sum += jaccard(rowSets[i], s);
      expect(sum).toBeGreaterThan(0);
      return (performance.now() - t) * 10;
    };
    let a = Infinity; let b = Infinity;
    for (let k = 0; k < 2; k++) { a = Math.min(a, matching()); b = Math.min(b, allPairs()); }
    console.log(`baseline matching of 5,000 against 5,000: ${a.toFixed(0)} ms; every pair (estimated) ${b.toFixed(0)} ms; share ${(a / b).toFixed(2)}`);
    expect(a / b).toBeLessThan(0.8);
  }, 90_000);
});

// ---------------------------------------------------------------------------------------------------------------------
// Wave 2 review, findings 2, 3 and 6
// ---------------------------------------------------------------------------------------------------------------------

/** A seeded generator, so the hard case is the same on every run. */
function seeded(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; }; }
/** The reviewer's hard case: every text 60 words drawn from the same 40, so every row shares its words with every item. */
function adversarial(n: number, seed = 7) {
  const r = seeded(seed);
  const words = Array.from({ length: 40 }, (_, i) => `word${i}`);
  const text = () => `The system shall ${Array.from({ length: 60 }, () => words[Math.floor(r() * 40)]).join(' ')} member claim provider record`;
  const items: RegisterBaselineItem[] = Array.from({ length: n }, (_, i) => { const t = text(); return { id: `B-${i + 1}`, key: `K-${i}`, text: t, textHash: sha256(t), group: `G${i % 30}`, sheet: 'S', rowNo: i + 2, ord: i + 1 }; });
  const rows: BaselineRowInput[] = Array.from({ length: n }, (_, i) => { const t = text(); return { id: `R-${String(i + 1).padStart(4, '0')}`, requirement: t, textHash: sha256(t), solution: 'dev', featureId: null, newForNew: '', excluded: false }; });
  return { items, rows };
}

describe('the compare on a hard case (finding 3)', () => {
  it('5,000 rows against 5,000 items that all share their words: within 4 s on the pure match, and the cap is reported', () => {
    const { items: its, rows: rs } = adversarial(5000);
    const t0 = performance.now();
    const v = baselineView({ rows: rs, items: its, tags: [], features: [], links: [], index: buildIndex(its) });
    const ms = performance.now() - t0;
    console.log(`[baseline] hard case 5,000 x 5,000: ${Math.round(ms)} ms, ${v.capped} rows capped`);
    expect(v.rows).toHaveLength(5000);
    expect(v.capped).toBeGreaterThan(0);
    expect(ms).toBeLessThan(4000);
  }, 60_000);
});

describe('the compare is kept by what it depends on, and lets other work run (finding 3)', () => {
  const seed = async (n: number) => {
    const f = registerFixture();
    await seedLargeRegister(f.ctx, f.pid, n);
    const parsed = largeLines(n).map((l, i) => ({ key: `OLD-${i + 1}`, group: `Group ${i % 40}`, sheet: 'Current system', rowNo: i + 2, text: scaleText(l, i) }));
    f.ctx.db.prepare(`insert into reqreg_baseline (project_id, file_name, sha256, bytes, raw_path, uploaded_at, uploaded_by_role) values (?, 'b.xlsx', 'x', 1, 'x', 'now', 'author')`).run(f.pid);
    confirmMapping(f.ctx.db, f.pid, { sheet: 'Current system', headerRow: 1, columns: { key: 1, description: 2, group: 3 } }, parsed);
    return f;
  };
  it('a write elsewhere in the register (a new revision, same rows and items) does not match again', async () => {
    const f = await seed(2000);
    try {
      const first = await computeBaseline(f.ctx.db, f.pid);
      expect(first.ms).toBeGreaterThan(0);
      bumpRev(f.ctx.db, f.pid);
      const again = await computeBaseline(f.ctx.db, f.pid);
      expect(again.ms).toBe(0);
      expect(again.view.counts).toEqual(first.view.counts);
      // a changed requirement is matched (and only it): the result follows the text
      f.ctx.db.prepare("update reqreg_row set requirement = 'Nothing like any item at all', text_hash = 'other' where project_id = ? and id = 'R-0001'").run(f.pid);
      const after = await computeBaseline(f.ctx.db, f.pid);
      expect(after.view.rows.find((r) => r.rowId === 'R-0001')!.tag).toBe('new');
    } finally { f.close(); }
  }, 60_000);
  it('a large first match yields to the event loop: a timer set before it fires before it ends', async () => {
    const f = await seed(5000);
    try {
      let firedAt = Infinity;
      setTimeout(() => { firedAt = performance.now(); }, 0);
      await computeBaseline(f.ctx.db, f.pid);
      const endedAt = performance.now();
      expect(firedAt).toBeLessThan(endedAt);
    } finally { f.close(); }
  }, 60_000);
  it(`each row is compared with at most ${MAX_BASELINE_CANDIDATES} items`, () => {
    expect(MAX_BASELINE_CANDIDATES).toBe(500);
  });
});

describe('a wide or long document is refused before memory is spent (finding 2)', () => {
  const MB = 1024 * 1024;
  const timed = async (fn: () => Promise<unknown>) => {
    const t0 = Date.now(); const m0 = process.memoryUsage().rss;
    const err = await fn().then(() => null, (e: unknown) => e);
    return { err, ms: Date.now() - t0, mb: (process.memoryUsage().rss - m0) / MB };
  };
  it('the reviewer\'s CSV: a header of 100,000 commas over 2,000 rows', async () => {
    const csv = 'Key,Summary' + ','.repeat(100000) + '\n' + Array.from({ length: 2000 }, (_, i) => `K${i},s${i}`).join('\n');
    const r = await timed(() => readBaseline(Buffer.from(csv), 'csv'));
    expect(r.err).toBeInstanceOf(BaselineError);
    expect((r.err as Error).message).toMatch(/has text in column 257; Document Forge reads sheets of up to 256 columns/);
    expect(r.ms).toBeLessThan(1000);
    expect(r.mb).toBeLessThan(200);
  });
  it(`${MAX_BASELINE_COLUMNS} columns are read; one more is refused`, async () => {
    const ok = 'Key,Summary' + ',x'.repeat(MAX_BASELINE_COLUMNS - 2) + '\nK1,s1\n';
    expect((await readBaseline(Buffer.from(ok), 'csv'))[0].columns).toBe(MAX_BASELINE_COLUMNS);
    await expect(readBaseline(Buffer.from('Key,Summary' + ',x'.repeat(MAX_BASELINE_COLUMNS - 1) + '\nK1,s1\n'), 'csv')).rejects.toThrow(/up to 256 columns/);
  });
  it('rows are never padded to the widest row', async () => {
    const csv = 'Key,Summary' + ',x'.repeat(200) + '\n' + Array.from({ length: 5000 }, (_, i) => `K${i},s${i}`).join('\n');
    const [sh] = await readBaseline(Buffer.from(csv), 'csv');
    expect(sh.columns).toBe(202);
    expect(sh.rows[0].cells).toHaveLength(202);
    expect(sh.rows[1].cells).toHaveLength(2);
    const { items: got } = itemsOf([sh], { sheet: 'CSV', headerRow: 1, columns: { key: 1, summary: 2 } });
    expect(got).toHaveLength(5000);
  });
  it(`a sheet with more than ${MAX_BASELINE_SHEET_ROWS} rows of text is refused`, async () => {
    const csv = 'Key,Summary\n' + Array.from({ length: MAX_BASELINE_SHEET_ROWS }, (_, i) => `K${i},s`).join('\n');
    await expect(readBaseline(Buffer.from(csv), 'csv')).rejects.toThrow(/more than 20,100 rows with text; Document Forge reads at most 20,000 items/);
  });
  it('an .xlsx with a value in column XFD is refused, fast', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Map');
    ws.addRow(['Key', 'Summary']);
    for (let i = 0; i < 3000; i++) ws.addRow([`K${i}`, `s${i}`]);
    ws.getCell('XFD1').value = 'far';
    const r = await timed(async () => readBaseline(Buffer.from(await wb.xlsx.writeBuffer()), 'xlsx'));
    expect(r.err).toBeInstanceOf(BaselineError);
    expect((r.err as Error).message).toMatch(/The sheet "Map" has text in column 16,384/);
    expect(r.ms).toBeLessThan(5000);
  });
  it('an .xlsx whose zip says its parts are small but they unpack past the limit is refused', async () => {
    const zip = new JSZip();
    zip.file('xl/worksheets/sheet1.xml', Buffer.alloc(3 * MB, 32));
    const b = Buffer.from(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } }));
    b.writeUInt32LE(100, 22);
    b.writeUInt32LE(100, b.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
    expect(() => checkUnpacked(b, 2 * MB)).toThrow(/would unpack to more than 2 MB/);
    expect(() => checkUnpacked(b, 4 * MB)).not.toThrow();
  });
  it('the CSV reader reads ordinary files exactly as the intake reader does', () => {
    const samples = [
      'Issue key,Title,Story text,Epic\r\nOLD-1,Short one,,Billing\r\nOLD-2,Second,"Long text, with a comma\nand a line",Billing\r\n,,,\r\n=2+2,x,,\r\n',
      '\uFEFFa;b;c\n1;"x;y";3\n\n4;5\n',
      'a\tb\n1\t2\r3\t4',
      'k,s\n"q ""quoted"" text",end',
      'only one line',
    ];
    for (const t of samples) {
      const mine = readCsv(t).rows;
      const theirs = parseCsvRows(t).map((cells, i) => ({ rowNo: i + 1, cells })).filter((r) => r.cells.some((c) => c !== ''));
      expect(mine, JSON.stringify(t)).toEqual(theirs);
    }
  });
});

describe('bidirectional and control characters in what the Baseline tab shows (finding 6)', () => {
  it('are removed from keys, groups and preview cells; the item text the compare reads stays as typed', async () => {
    const csv = 'Key,Summary,Epic\nK\u202E-1,pay\u202Ement\u0007 text,Bill\u2066ing\u2069\n';
    const sheets = await readBaseline(Buffer.from(csv), 'csv');
    const prev = previewSheets(sheets);
    expect(prev[0].rows[1].cells).toEqual(['K-1', 'payment text', 'Billing']);
    const { items: got } = itemsOf(sheets, { sheet: 'CSV', headerRow: 1, columns: { key: 1, summary: 2, group: 3 } });
    expect(got[0]).toMatchObject({ key: 'K-1', group: 'Billing', text: 'pay\u202Ement\u0007 text' });
    expect(shownText(got[0].text)).toBe('payment text');
  });
});
