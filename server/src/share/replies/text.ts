// Pasted email text. A reply to an item starts on a line that begins with the item's reference ("Q-02: ...",
// "Q-02 - ...", "> Q-02", "[Q-02]", "Re Q-02:"); a number alone ("2. ...") is not enough. Everything up to the next
// reference line belongs to that item. Text before the first reference, and the pack's own wording quoted back in the
// reply, are left out of the answers: the first goes to `unmatched`, the second is dropped.
import { normRef, MAX_TEXT_CHARS, ReplyParseError, addFound, clean, isSent, leadingChoice, normText, pushUnmatched, readChoice, tidy, type PackLayout, type ParseResult, type Found } from './common.ts';

/** A line that starts with a reference: the ref text and what follows it on the line. */
const REF_LINE = /^\s*(?:>\s*)*(?:[-*•]\s*)?(?:re:?\s+|item\s+|ref(?:erence)?:?\s+)?[[(]?\s*([A-Za-z]{1,6}\s*[-‐-―−]\s*\d[\d.]{0,8}(?:\s*\/\s*[A-Za-z]{1,6}\s*[-‐-―−]\s*\d[\d.]{0,8})?)\s*[\])]?(?=$|[\s:.,;)\]\-–—])\s*[:.,;)\]\-–—]*\s*(.*)$/iu;

export function refLine(line: string, lay: PackLayout): { ref: string; rest: string } | undefined {
  const m = REF_LINE.exec(line);
  if (!m) return undefined;
  const ref = lay.refs.get(normRef(m[1]));
  return ref ? { ref, rest: m[2] ?? '' } : undefined;
}

const isQuote = (l: string) => /^\s*>/.test(l);
const unquote = (l: string) => l.replace(/^\s*(?:>\s?)+/, '');

/** Where a reply email quotes the earlier message ("On 3 May ... wrote:", "-----Original Message-----"). */
const QUOTE_HEADER = /^\s*(?:>\s*)*(?:on .{4,160} wrote:|-{2,}\s*original message\s*-{2,}|(?:from|sent|to|cc|subject|date):\s.*|_{8,})\s*$/i;

/** A sign-off line ends the last answer: what follows is the signature. */
const SIGN_OFF = /^\s*(?:thanks|thank you|many thanks|regards|kind regards|best regards|best|cheers|sincerely)\b[\s\S]{0,60}$/i;

export function parseText(raw: string, lay: PackLayout): ParseResult {
  if (raw.length > MAX_TEXT_CHARS) throw new ReplyParseError(`The pasted text is longer than ${Math.round(MAX_TEXT_CHARS / 1024)} KB. Paste only the reply, without long quoted history.`);
  const lines = clean(raw).split('\n');
  const found = new Map<string, Found>();
  const unmatched: string[] = [];
  let cur: { ref: string; lines: string[]; quoted: boolean } | undefined;
  let loose: string[] = [];

  const flushLoose = () => {
    const paras = loose.join('\n').split(/\n\s*\n/);
    for (const p of paras) pushUnmatched(unmatched, p.split('\n').filter((l) => !isQuote(l) || !isSent(unquote(l), lay)).map(unquote).join('\n'), lay);
    loose = [];
  };
  const flushItem = () => {
    if (!cur) return;
    const item = lay.items.get(cur.ref)!;
    const extra = item.sent;
    // keep the reply's own words: our quoted wording and the printed prompt are dropped, line by line
    const kept = cur.lines.filter((l) => {
      const u = unquote(l).trim();
      if (!u) return true;
      if (isQuote(l)) return false; // quoted lines are the earlier message, never the answer
      return !isSent(u, lay, extra) || /^\s*(?:yes|no|confirm|correct|accept|agreed?)\b/i.test(u);
    });
    let text = tidy(kept.join('\n'));
    let choice: string | undefined;
    const warnings: string[] = [];
    if (item.choices.length && text) {
      const lead = leadingChoice(text, item.choices);
      if (lead.choice) { choice = lead.choice; text = lead.rest; }
      else {
        const read = readChoice([{ text }], item.choices);
        if (read.choice) { choice = read.choice; text = read.rest; }
        if (read.warning) warnings.push(read.warning);
      }
    }
    // a reference line with nothing but quoted wording under it is the earlier message quoted back, not an answer
    if (!text && !choice && cur.quoted) { cur = undefined; return; }
    addFound(found, { ref: cur.ref, reply: tidy(text), choice, warnings });
    cur = undefined;
  };

  for (const line of lines) {
    if (QUOTE_HEADER.test(line)) { flushItem(); flushLoose(); continue; }
    const hit = refLine(line, lay);
    if (hit) {
      flushItem(); flushLoose();
      const quoted = isQuote(line);
      cur = { ref: hit.ref, lines: [], quoted };
      // what follows the ref on the same line: a quoted prompt is dropped, typed text is the start of the answer
      if (hit.rest.trim()) {
        const isPrompt = !leadingChoice(hit.rest, lay.items.get(hit.ref)!.choices).choice && isSent(hit.rest, lay, lay.items.get(hit.ref)!.sent) || normText(hit.rest).startsWith(normText(lay.items.get(hit.ref)!.sent[0] ?? '\u0000'));
        if (!isPrompt) cur.lines.push(quoted ? `> ${hit.rest}` : hit.rest);
      }
      continue;
    }
    if (cur && SIGN_OFF.test(line)) { flushItem(); loose.push(line); continue; }
    if (cur) {
      if (isQuote(line)) { cur.lines.push(line); continue; }
      if (!line.trim()) { cur.lines.push(line); continue; }
      cur.quoted = false;
      cur.lines.push(line);
    } else loose.push(line);
  }
  flushItem(); flushLoose();
  return { found, unmatched };
}
