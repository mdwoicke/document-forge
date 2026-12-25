// The verbatim rule of the register lane (design 6.3): one definition, used by the Jira file, the feature form and the
// tests, of every change a requirement's text goes through on its way out.
//
// THE ONE LIST OF CHANGES (nothing else ever touches the words):
//   1. At import, trimCell (shared/reqregister.ts): CRLF and lone CR become a new line (a typed literal _x000D_ is kept as typed); XML 1.0 control
//      characters other than tab and new line are removed; white space at the start and end of the cell is removed.
//   2. Jira Description (Jira wiki markup). The requirement is carried by ONE of three forms, chosen by carrierOf:
//      a. ESCAPED (the default): wikiVerbatim puts a backslash before every character of WIKI_SPECIAL:
//             * _ ? - + ^ ~ { } [ ] | ( ) # !
//         Why each one, from the published notation:
//           *  bold, bulleted list            _  italic                        ?  ??citation??, emoticon (?)
//           -  -deleted-, "- " list, -- and --- dashes, ---- rule, emoticon (-)
//           +  +inserted+, emoticon (+)       ^  ^superscript^, attachment links [page^file]
//           ~  ~subscript~, user link [~name] {  }  {{monospace}}, every {macro} ({code} {noformat} {color} {panel} {quote})
//           [  ]  links                       |  ||table heading||, |table cell|, [alias|link]
//           (  )  emoticons and symbols: (y) (n) (i) (/) (x) (!) (+) (-) (?) (on) (off) (*) (*r) (*g) (*b) (*y) (flag)
//                 (flagoff), and the closing ) of :) :( ;)       #  numbered list, [#anchor]
//           !  !image! (an external image fetched from a host named in the text)
//         The escaped form is used only when the text holds no backslash, so every backslash in it is an escape and the
//         inverse (unescapeWiki: remove the backslash before a WIKI_SPECIAL character) is exact.
//      b. NO-FORMAT BLOCK: the whole requirement goes raw inside {noformat} ... {noformat}, and Jira shows it word for
//         word in a monospaced box, when the text holds
//           - a backslash: Jira reads "\\" as a forced line break and has no reliable escape for a typed backslash;
//           - a line that starts like a heading or a quote ("h1." to "h6.", "bq."): a dot is not a character the
//             published rule says can be escaped;
//           - the emoticon :P or :D (any case): JRASERVER-27359 reports that these cannot be escaped (":\P" shows the
//             backslash), and a colon is not a character the published rule says can be escaped;
//           - an HTML entity such as &amp; or &#169;, which Jira may show as the character it names; "&" and ";" are not
//             characters the published rule says can be escaped either.
//         The inverse is the inside of the block.
//      c. FALLBACK: text that needs b but also contains "{noformat" cannot be put in the block (it would close it). It is
//         escaped as in a, its backslashes left as typed. Such a row "may not show word for word" in Jira: the Jira file
//         tab and the Hierarchy check sheet name it. A "From the register" list line is one line, so it cannot hold a
//         block: a list value with a backslash is written the same way and its row is named the same way.
//      Not changed on purpose: a bare web address (http://...) is shown by Jira as a link, with the same words.
//      Sources actually read: the Confluence wiki markup page https://confluence.atlassian.com/doc/confluence-wiki-markup-251003035.html
//      (text effects, headings, breaks, links, lists, images, tables, macros; the Jira notation is the same family),
//      the Javadoc of the Atlassian renderer's BackslashEscapeRendererComponent ("escapes certain symbols prefixed with
//      backslash", the list itself is not published there) and JRASERVER-27359 (":\P" and ":\D" cannot be escaped,
//      ":\)" and ":\(" can). Jira's own "Text Formatting Notation Help" page needs a sign-in and was not read; the
//      emoticon codes above are from memory of it. The escape set is the characters that form notation and that the
//      existing escaper of the app already escaped, plus ( ) ? + ^ ~ | ! ; the exact set the renderer honours was not
//      found published. This follows the published notation as far as it could be read; it was NOT tried in a real Jira.
//      The "From the register" list lines, the sub-task lines and the anchor, epic and initiative names use the same
//      escape (wikiInline), with line breaks made spaces.
//   3. Jira Summary (plain text, not wiki): storySummary makes every run of white space one space and cuts at the last
//      word end at or before 240 characters, adding " ..." when cut. When the summary starts with = + - @ tab or CR,
//      safeCell puts an apostrophe in front (the lint rule formula-text warns first; Jira shows that apostrophe).
//   4. Every other CSV or Excel cell the lane writes goes through safeCell, except the Description (it starts with
//      "h3."), Issue ID and Parent numbers, and the Register text sheet, which holds the requirement exactly as stored
//      in a text cell (a text cell is never run as a formula).
//   5. Word (feature form): one paragraph per line of the requirement (formParagraphs), as text runs; nothing cut.

/** The app's formula guard (the same test as server/src/gates/export.ts): a leading apostrophe when a cell could run. */
export function safeCell(x: string): string {
  const s = String(x ?? '');
  return /^[\s]*[=+\-@]|^[\t\r]/.test(s) ? `'${s}` : s;
}

/** Every character that can start or form Jira wiki notation (see the list above). */
export const WIKI_SPECIAL = '*_?-+^~{}[]|()#!';
const SPECIAL_RE = /[*_?\-+^~{}[\]|()#!]/g;
const UNESCAPE_RE = /\\([*_?\-+^~{}[\]|()#!])/g;
const HEADING_LINE_RE = /^\s*(h[1-6]|bq)\./im;
/** Emoticons the escape cannot reach (JRASERVER-27359) and HTML entities. */
const UNESCAPABLE_RE = /:[PD]|&#?[A-Za-z0-9]+;/i;
const NOFORMAT_RE = /\{noformat/i;

/** A backslash before every WIKI_SPECIAL character. Exact to undo only when the text holds no backslash. */
export function wikiVerbatim(text: string): string {
  return String(text ?? '').replace(SPECIAL_RE, '\\$&');
}

/** The inverse of wikiVerbatim: the backslash before a WIKI_SPECIAL character removed. */
export function unescapeWiki(s: string): string {
  return String(s ?? '').replace(UNESCAPE_RE, '$1');
}

export type CarrierForm = 'escaped' | 'noformat' | 'fallback';

/** Which of the three forms carries this requirement in the Description. */
export function carrierOf(text: string): CarrierForm {
  const t = String(text ?? '');
  const needsBlock = t.includes('\\') || HEADING_LINE_RE.test(t) || UNESCAPABLE_RE.test(t);
  if (!needsBlock) return 'escaped';
  return NOFORMAT_RE.test(t) ? 'fallback' : 'noformat';
}

const NOFORMAT_OPEN = '{noformat}\n';
const NOFORMAT_CLOSE = '\n{noformat}';

/** The requirement as wiki markup, in the form carrierOf chooses. */
export function wikiBlock(text: string): string {
  const t = String(text ?? '');
  return carrierOf(t) === 'noformat' ? `${NOFORMAT_OPEN}${t}${NOFORMAT_CLOSE}` : wikiVerbatim(t);
}

/** One line of cell text in wiki markup: escaped, line breaks made spaces. True `exact` when it holds no backslash. */
export function wikiInline(value: string): string {
  return wikiVerbatim(String(value ?? '')).replace(/\n/g, ' ');
}

/** True when a list value cannot be shown word for word (a backslash, :P, :D or an HTML entity). */
export const inlineMayDiffer = (value: string): boolean => { const v = String(value ?? ''); return v.includes('\\') || UNESCAPABLE_RE.test(v); };

export const SUMMARY_MAX = 240;

/** The story Summary: white space collapsed, cut at a word end at or before 240 characters with " ..." when cut. */
export function storySummary(requirement: string): string {
  const s = String(requirement ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= SUMMARY_MAX) return s;
  let cut = s.lastIndexOf(' ', SUMMARY_MAX);
  if (cut <= 0) {
    cut = SUMMARY_MAX;
    const code = s.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut--; // never split an emoji or other surrogate pair
  }
  return `${s.slice(0, cut).trimEnd()} ...`;
}

/** The first `max` characters of a summary at a word end (the sub-task summary uses 80). */
export function cutAtWord(s: string, max: number): string {
  const v = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (v.length <= max) return v;
  let cut = v.lastIndexOf(' ', max);
  if (cut <= 0) { cut = max; const code = v.charCodeAt(cut - 1); if (code >= 0xd800 && code <= 0xdbff) cut--; }
  return v.slice(0, cut).trimEnd();
}

export const REQUIREMENT_HEADING = 'h3. Requirement';
export const FROM_REGISTER_HEADING = 'h3. From the register';

/** "h3. Requirement", a new line, and the requirement in its carrier form. */
export function requirementWikiBlock(requirement: string): string {
  return `${REQUIREMENT_HEADING}\n${wikiBlock(requirement)}`;
}

/** One line of the "From the register" list: label and value escaped, line breaks made spaces. */
export function wikiListLine(label: string, value: string): string {
  return `* ${wikiInline(label)}: ${wikiInline(String(value ?? ''))}`;
}

/** The whole Description: the requirement block, a blank line, then "h3. From the register" and its list. */
export function registerDescription(requirement: string, facts: [label: string, value: string][]): string {
  const list = facts.map(([l, v]) => wikiListLine(l, v)).join('\n');
  return `${requirementWikiBlock(requirement)}\n\n${FROM_REGISTER_HEADING}${list ? `\n${list}` : ''}`;
}

/**
 * The requirement block of a Description as written (escaped text, or the whole {noformat} block), or undefined when
 * the Description does not start with the heading. Escaped text cannot hold the second heading at a line start (a
 * line starting "h3." goes in a block), and a block's text cannot hold "{noformat", so its first closing tag ends it.
 */
export function extractRequirementBlock(description: string): string | undefined {
  const d = String(description ?? '');
  const head = `${REQUIREMENT_HEADING}\n`;
  if (!d.startsWith(head)) return undefined;
  if (d.startsWith(NOFORMAT_OPEN, head.length)) {
    const close = d.indexOf(NOFORMAT_CLOSE, head.length + NOFORMAT_OPEN.length - 1);
    if (close >= 0) return d.slice(head.length, close + NOFORMAT_CLOSE.length);
  }
  const end = d.indexOf(`\n\n${FROM_REGISTER_HEADING}`, head.length - 1);
  return end < 0 ? d.slice(head.length) : d.slice(head.length, Math.max(head.length, end));
}

/** The text a requirement block carries: the inside of a {noformat} block, or the escaped text undone. */
export function textOfBlock(block: string): string {
  const b = String(block ?? '');
  if (b.startsWith(NOFORMAT_OPEN) && b.endsWith(NOFORMAT_CLOSE) && b.length >= NOFORMAT_OPEN.length + NOFORMAT_CLOSE.length - 1) {
    return b.slice(NOFORMAT_OPEN.length, b.length - NOFORMAT_CLOSE.length);
  }
  return unescapeWiki(b);
}

/** The requirement as Jira will hold it, read back from a Description. Exact for the escaped and no-format forms. */
export function requirementFromDescription(description: string): string | undefined {
  const b = extractRequirementBlock(description);
  return b === undefined ? undefined : textOfBlock(b);
}

/** The paragraphs of the requirement in a Word form: one per line, nothing cut. */
export function formParagraphs(requirement: string): string[] {
  return String(requirement ?? '').split('\n');
}
