// An independent checker of Jira wiki notation, for the tests (verbatim.test.ts, jira-file.test.ts). It is written from
// Atlassian's published text formatting notation, NOT from the escaper in verbatim.ts: it does not import it. Given the
// requirement part of a Description as written, it says which notation Jira could still read in it.
//
// How: a {noformat} block is accepted only whole (opening tag, raw text holding no "{noformat", closing tag). Otherwise
// every "\X" pair with X not a letter, digit, white space or backslash is taken as an escaped character and blanked out, then each
// notation pattern below is looked for in what is left, and any backslash left over is a finding (Jira reads "\\" as a
// forced line break). An escape of a character outside ESCAPABLE (the characters the notation is made of; a colon, a
// dot, an ampersand are not) is a finding too: Jira may show that backslash. A bare web address is not looked for:
// Jira shows it as a link with the same words.

/** Every text the reviewer used (breaker/verbatim.mjs), kept here so this file does not depend on theirs. */
export const REVIEWER_TEXTS: string[] = [
  '=1+1 starts with equals', '+SUM(A1) plus', '-minus start', '@at start', 'tab\tinside', 'trailing spaces   ', '   leading spaces',
  'inner   runs\t\tof tabs', 'CRLF\r\nline', 'lone\rCR here', 'blank\n\nlines', '*bold* _italic_ -strike- +under+ ^sup^ ~sub~ ??cite??',
  '{code}x{code} {noformat}', '[link|http://x.example]', 'h1. heading', '----', '||table||head||', '| cell | two |',
  'back\\slash \\[ \\* \\\\ double', 'line one\n\\- starts with backslash dash', 'quotes "double" \'single\', commas, and\nnewline in CSV',
  'non-BMP 𝔘𝔫𝔦 😀 𠜎 👨‍👩‍👧', 'zero\u200Bwidth\u200Djoiner\uFEFFbom', 'nbsp\u00A0inside', '(x) (i) (!) :) (y) (/) -- --- emoticons',
  '!http://evil.example/p.png! image', '#hash start', '* star start', 'bq. quote', 'h3. Requirement inside', 'x\n\nh3. From the register\nfake list',
  'end with backslash\\', 'Mixed <b>html</b> &amp; entity <script>alert(1)</script>', 'u2028\u2028line\u2029sep', 'C:\\Temp\\{folder}\\file.txt and \\\\server\\share',
  'Sentence with a word-joining hyphen-and -dash mid line', 'Ends with newline\n', `${'A'.repeat(300)} long no spaces then words`, 'lorem ipsum dolor '.repeat(1700),
];

const ESC = '\uE000';
/** The characters wiki notation is made of, from the published notation: an escape of any other is suspect. */
const ESCAPABLE = '*_?-+^~{}[]|()#!';

/** The notation classes, each as Jira would read it in plain (not escaped) text. */
export const NOTATION: { name: string; re: RegExp }[] = [
  { name: 'strong *bold*', re: /\*[^*\n]+\*/ },
  { name: 'emphasis _italic_', re: /_[^_\n]+_/ },
  { name: 'citation ??x??', re: /\?\?[^\n]+\?\?/ },
  { name: 'deleted -x-', re: /(^|[^\w-])-[^\s-][^\n]*?-(?=$|[^\w-])/m },
  { name: 'inserted +x+', re: /\+[^+\n]+\+/ },
  { name: 'superscript ^x^', re: /\^[^^\n]+\^/ },
  { name: 'subscript ~x~', re: /~[^~\n]+~/ },
  { name: 'monospace {{x}}', re: /\{\{/ },
  { name: 'macro {name}', re: /\{[A-Za-z][\w-]*(:[^}\n]*)?\}/ },
  { name: 'link [x]', re: /\[[^\]\n]*\]/ },
  { name: 'user link [~x]', re: /\[~/ },
  { name: 'image !x!', re: /![^!\s][^!\n]*!/ },
  { name: 'table ||x|| or |x|', re: /^\s*\|/m },
  { name: 'heading h1. to h6.', re: /^\s*h[1-6]\./im },
  { name: 'quote bq.', re: /^\s*bq\./im },
  { name: 'rule ----', re: /^\s*-{4,}\s*$/m },
  { name: 'dash -- or ---', re: /--/ },
  { name: 'list * # -', re: /^\s*[*#-]+\s/m },
  { name: 'emoticon', re: /:\)|:\(|:P|:D|;\)|\((y|n|i|\/|x|!|\+|-|\?|on|off|\*|\*r|\*g|\*b|\*y|flag|flagoff)\)/ },
  { name: 'entity &x;', re: /&#?\w+;/ },
  { name: 'forced line break \\\\', re: /\\\\/ },
];

export interface NotationHit { name: string; at: string }

/** The notation Jira could read in a requirement block as written. Empty means it shows the words as they are. */
export function notationHits(block: string): NotationHit[] {
  const b = String(block ?? '');
  if (b.startsWith('{noformat}\n') && b.endsWith('\n{noformat}')) {
    const inner = b.slice('{noformat}\n'.length, b.length - '\n{noformat}'.length);
    return /\{noformat/i.test(inner) ? [{ name: 'a {noformat} tag inside the block', at: inner.slice(0, 40) }] : [];
  }
  const hits: NotationHit[] = [];
  const odd = /\\([^A-Za-z0-9\s\\])/g;
  for (let m = odd.exec(b); m; m = odd.exec(b)) if (!ESCAPABLE.includes(m[1])) { hits.push({ name: `an escape of "${m[1]}" Jira may not honour`, at: b.slice(Math.max(0, m.index - 10), m.index + 10) }); break; }
  const blanked = b.replace(/\\[^A-Za-z0-9\s\\]/g, ESC);
  for (const n of NOTATION) {
    const m = n.re.exec(blanked);
    if (m) hits.push({ name: n.name, at: m[0].slice(0, 40) });
  }
  if (blanked.includes('\\')) hits.push({ name: 'a backslash Jira may read as markup', at: blanked.slice(Math.max(0, blanked.indexOf('\\') - 10), blanked.indexOf('\\') + 10) });
  return hits;
}
