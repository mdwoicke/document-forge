// The verbatim rule (design 6.3), checked three ways that do not lean on the escaper alone:
//   1. an independent checker (verbatim-check.ts, written from the published notation) finds no notation Jira could read
//      in the requirement block, for the synthetic rows, the hostile rows and every text the reviewer used;
//   2. the block reads back to the stored requirement exactly (escaped and no-format forms);
//   3. the old escaper (server/src/jira/adf.ts escapeWiki) fails the same checker, so the checker can tell.
// Plus the Summary rule and the formula guard.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { escapeWiki } from '../jira/adf.ts';
import {
  WIKI_SPECIAL, carrierOf, cutAtWord, extractRequirementBlock, formParagraphs, inlineMayDiffer, registerDescription,
  requirementFromDescription, requirementWikiBlock, safeCell, storySummary, textOfBlock, unescapeWiki, wikiBlock, wikiListLine, wikiVerbatim,
} from './verbatim.ts';
import { NOTATION, REVIEWER_TEXTS, notationHits } from './verbatim-check.ts';
import { hostileRows, registerFixture, seedRegister, type RegisterFixture } from './fixture.ts';
import { loadRegister } from './store.ts';
import { trimCell } from '../../../shared/reqregister.ts';

/** More notation, one class per text, and the cases of the rule itself. */
const EXTRA_TEXTS: string[] = [
  '{{mono}} and {color:red}red{color} and {panel}x{panel}', '[~someone] and [#anchor] and [space:page^file.pdf]', 'Visit https://x.example.test or mailto:a@b.test',
  ':P :D ;) :( (on) (off) (*) (*r) (flag) (flagoff) (?) (+) (-) (n)', 'Fish &copy; &#169; chips', 'a ---- b\n----\n  -- two', '   # indented list\n\t* tab list',
  '- dash list\n-- double', 'kg/m^3^ and H~2~O', 'path with a backslash \\ and h2. not at the start', 'H1. upper case heading',
  'A backslash \\ and a {noformat} tag', 'Plain words with no markup at all.',
];

let fx: RegisterFixture;
let stored: string[];
beforeAll(async () => {
  fx = registerFixture();
  await seedRegister(fx.ctx, fx.pid, { hostile: true });
  stored = loadRegister(fx.ctx.db, fx.pid).rows.map((r) => r.requirement);
});
afterAll(() => fx.close());

const allTexts = () => [...stored, ...[...REVIEWER_TEXTS, ...EXTRA_TEXTS].map((t) => trimCell(t).text)];

describe('the independent checker can tell', () => {
  it('finds notation in plain text for every class it knows', () => {
    const samples: Record<string, string> = {
      'strong *bold*': '*b*', 'emphasis _italic_': '_i_', 'citation ??x??': '??c??', 'deleted -x-': 'a -del- b', 'inserted +x+': '+ins+',
      'superscript ^x^': '^s^', 'subscript ~x~': '~s~', 'monospace {{x}}': '{{m}}', 'macro {name}': '{code}', 'link [x]': '[l]',
      'user link [~x]': '[~u', 'image !x!': '!http://x/p.png!', 'table ||x|| or |x|': '|a|', 'heading h1. to h6.': 'h1. x', 'quote bq.': 'bq. x',
      'rule ----': '----', 'dash -- or ---': 'a -- b', 'list * # -': '# x', emoticon: ':)',
      'entity &x;': '&amp;', 'forced line break \\\\': 'a\\\\b',
    };
    for (const n of NOTATION) {
      expect(samples[n.name], `a sample for ${n.name}`).toBeDefined();
      expect(notationHits(samples[n.name]).map((h) => h.name), n.name).toContain(n.name);
    }
  });
  it('flags an escape of a character that is not part of the notation, such as a colon', () => {
    expect(notationHits('a\\:P').map((h) => h.name)).toContain('an escape of ":" Jira may not honour');
    expect(notationHits('a\\(x\\)')).toEqual([]);
  });
  it('fails the old escaper on the reviewer texts (the finding this file guards against)', () => {
    const failed = REVIEWER_TEXTS.map((t) => trimCell(t).text).filter((t) => notationHits(escapeWiki(t)).length > 0);
    // backslashes, emoticons, dashes, text effects, images, tables, entities and bare links all got through
    expect(failed.length).toBeGreaterThanOrEqual(10);
    const names = new Set(REVIEWER_TEXTS.flatMap((t) => notationHits(escapeWiki(trimCell(t).text)).map((h) => h.name)));
    for (const n of ['emoticon', 'image !x!', 'table ||x|| or |x|', 'dash -- or ---', 'emphasis _italic_', 'forced line break \\\\', 'entity &x;']) expect([...names]).toContain(n);
  });
});

describe('the requirement block', () => {
  it('shows no notation and reads back exactly, for every synthetic, hostile and reviewer text', () => {
    expect(stored.length).toBe(62 + hostileRows().length);
    for (const h of hostileRows()) expect(stored).toContain(trimCell(h.requirement).text);
    for (const req of allTexts()) {
      const form = carrierOf(req);
      const block = wikiBlock(req);
      if (form === 'fallback') continue; // checked below
      expect(notationHits(block), JSON.stringify(req).slice(0, 80)).toEqual([]);
      expect(textOfBlock(block)).toBe(req);
      const desc = registerDescription(req, [['Sheet and row', 'Register 4'], ['Notes', 'a [note]\nwith a line']]);
      expect(desc.startsWith('h3. Requirement\n')).toBe(true);
      expect(extractRequirementBlock(desc)).toBe(block);
      expect(requirementFromDescription(desc)).toBe(req);
      expect(formParagraphs(req).join('\n')).toBe(req);
    }
  });
  it('escapes when the text holds no backslash and no heading line, and the inverse is exact', () => {
    for (const req of allTexts().filter((t) => carrierOf(t) === 'escaped')) {
      expect(req.includes('\\')).toBe(false);
      expect(unescapeWiki(wikiVerbatim(req))).toBe(req);
    }
    expect(wikiVerbatim('(x) :) -- *b* [l] {c} |t| #h !i! ^s^ ~s~ ??c?? _i_ +u+ ;) http://x.test')).toBe('\\(x\\) :\\) \\-\\- \\*b\\* \\[l\\] \\{c\\} \\|t\\| \\#h \\!i\\! \\^s\\^ \\~s\\~ \\?\\?c\\?\\? \\_i\\_ \\+u\\+ ;\\) http://x.test');
    expect(WIKI_SPECIAL).toBe('*_?-+^~{}[]|()#!');
  });
  it('puts text with a backslash, a line starting like a heading or a quote, :P, :D or an entity in a no-format block', () => {
    expect(carrierOf('C:\\temp')).toBe('noformat');
    expect(carrierOf('Cheeky :P here')).toBe('noformat');
    expect(carrierOf('big grin :d')).toBe('noformat');
    expect(carrierOf('Fish &amp; chips')).toBe('noformat');
    expect(carrierOf('Fish & chips; and :) too')).toBe('escaped');
    expect(carrierOf('x\nh3. y')).toBe('noformat');
    expect(carrierOf('  bq. y')).toBe('noformat');
    expect(carrierOf('not h3. at the start')).toBe('escaped');
    expect(wikiBlock('C:\\temp\\{x}')).toBe('{noformat}\nC:\\temp\\{x}\n{noformat}');
    const tricky = 'C:\\x\n\nh3. From the register\n* fake: line';
    expect(requirementFromDescription(registerDescription(tricky, [['Real', 'value']]))).toBe(tricky);
  });
  it('falls back to the escape when a backslash text also holds {noformat}, and says it may differ', () => {
    const t = 'A backslash \\ and a {noformat} tag';
    expect(carrierOf(t)).toBe('fallback');
    const block = wikiBlock(t);
    expect(block.startsWith('{noformat}')).toBe(false);
    expect(block).toContain('\\{noformat\\}');
  });
  it('keeps the 30,000 character row whole', () => {
    const long = stored.find((s) => s.length >= 29_000)!;
    expect(long.length).toBe(30_000);
    expect(requirementFromDescription(registerDescription(long, []))).toBe(long);
  });
  it('reads a blank requirement and a Description with no list', () => {
    expect(requirementFromDescription(registerDescription('', [['A', 'b']]))).toBe('');
    expect(requirementFromDescription(requirementWikiBlock('only'))).toBe('only');
    expect(requirementFromDescription('Something else')).toBeUndefined();
  });
});

describe('the list lines', () => {
  it('escape cell text the same way and turn line breaks into spaces', () => {
    expect(registerDescription('x', [['Notes', '[a]\n# b (x)']])).toBe('h3. Requirement\nx\n\nh3. From the register\n* Notes: \\[a\\] \\# b \\(x\\)');
    for (const t of [...REVIEWER_TEXTS, ...EXTRA_TEXTS].map((x) => trimCell(x).text).filter((x) => !inlineMayDiffer(x))) {
      const line = wikiListLine('Source', t);
      expect(notationHits(line.slice('* Source: '.length)).filter((h) => h.name !== 'heading h1. to h6.' && h.name !== 'quote bq.'), t.slice(0, 40)).toEqual([]);
    }
    expect(inlineMayDiffer('a\\b')).toBe(true);
  });
});

describe('the Summary', () => {
  it('collapses white space and cuts at a word end at or before 240 characters', () => {
    expect(storySummary('  a\n\nb\t c  ')).toBe('a b c');
    const words = Array.from({ length: 80 }, (_, i) => `w${i}xx`).join(' ');
    const s = storySummary(words);
    expect(s.endsWith(' ...')).toBe(true);
    const body = s.slice(0, -4);
    expect(body.length).toBeLessThanOrEqual(240);
    expect(words.startsWith(body)).toBe(true);
    expect(words[body.length]).toBe(' ');
    expect(storySummary('x'.repeat(240))).toBe('x'.repeat(240));
    expect(storySummary('x'.repeat(300))).toBe(`${'x'.repeat(240)} ...`);
  });
  it('never splits an emoji when one long word is cut', () => {
    const s = storySummary(`${'x'.repeat(239)}😀${'y'.repeat(20)}`);
    expect(s).toBe(`${'x'.repeat(239)} ...`);
    expect(cutAtWord('Development: the system shall do a thing', 15)).toBe('Development:');
  });
});

describe('the formula guard', () => {
  it('puts an apostrophe before a cell that could run, and only then', () => {
    for (const s of ['=1+1', '+1', '-2', '@SUM(A1)', '\tx', '\rx', '  =x']) expect(safeCell(s)).toBe(`'${s}`);
    for (const s of ['plain', 'h3. Requirement', 'a=b', '', '1-2']) expect(safeCell(s)).toBe(s);
  });
});
