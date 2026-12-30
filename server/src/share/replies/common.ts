// Shared pieces of the reply import: size caps, cleaning, item references, the "what we sent" corpus and tick
// choices. Returned text is data: it is cleaned and matched, never interpreted, executed or sent to a model.
import { INTERNAL_LINE } from '../../export/common.ts';
import type { PackItem, PackItemKind, PackModel, SharePack, ReplyTableHint } from '../../../../shared/share.ts';
import { longDay } from '../../../../shared/long-day.ts';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_CHARS = 200 * 1024;
/** Most text kept for one answer, and for one piece of unmatched text. */
export const MAX_CELL_CHARS = 20_000;
/** Most pieces of unmatched text kept. */
export const MAX_UNMATCHED = 200;

export class ReplyParseError extends Error {
  code: 'invalid';
  constructor(message: string) { super(message); this.code = 'invalid'; }
}

/** Control characters out (tabs and line breaks kept), line ends as \n, zero-width characters out. */
export function clean(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/[​-‍⁠﻿‪-‮⁦-⁩]/g, '');
}

/** Tidy a block of reply text: cleaned, trailing spaces off, at most one blank line in a row, capped. */
export function tidy(s: string, max = MAX_CELL_CHARS): string {
  const t = clean(s).replace(/ /g, ' ').split('\n').map((l) => l.replace(/[ \t]+$/g, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

const DASHES = /[‐-―−﹘﹣－]/g;
const SPACES = /[    - ]/g;

/** "q – 02" -> "Q-02". Used on both the pack's refs and the text that came back. */
export function normRef(s: string): string {
  return s.normalize('NFKC').replace(SPACES, ' ').replace(DASHES, '-').trim()
    .replace(/[.:;,]+$/, '').replace(/^[[(]\s*/, '').replace(/\s*[\])]$/, '').replace(/[.:;,]+$/, '')
    .replace(/\s*-\s*/g, '-').replace(/\s*\/\s*/g, '/').toUpperCase();
}

/** Normal form for comparing prose with what was sent. */
export function normText(s: string): string {
  return s.normalize('NFKC').replace(SPACES, ' ').replace(DASHES, '-').replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"')
    .replace(BOX_GLYPHS, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

// ---------------------------------------------------------------- tick marks

export const TICKED_GLYPHS = '☒☑✓✔✗✘■✅⊠🗹⮽☓';
export const EMPTY_GLYPHS = '☐□▢◻⬜';
const BOX_GLYPHS = new RegExp(`[${TICKED_GLYPHS}${EMPTY_GLYPHS}]`, 'gu');

/** One run of text in a returned cell, or a tick box read from the file. */
export type Seg = { text: string; struck?: boolean; deleted?: boolean } | { box: boolean };

/** What the item asks for, and what we printed for it. */
export interface ItemLayout {
  ref: string;
  itemKind: PackItemKind;
  /** The tick choices offered ("Confirm", "Correct"; "A", "B"). Empty for a plain question. */
  choices: string[];
  /** Printed cells of the item's row (prompt, context), normalised. */
  sent: string[];
  /** Where the item's row sits in the preview's reply table, when the preview is known. */
  table?: { blockId: string; columns: string[]; hint: ReplyTableHint; cells: string[] };
}

export interface PackLayout {
  items: Map<string, ItemLayout>;
  /** normalised ref -> the pack's ref */
  refs: Map<string, string>;
  /** Everything the pack printed, normalised, for telling returned text from our own. */
  sentLines: Set<string>;
  sentCorpus: string;
  sentBigrams: Set<string>;
  /** The pack's reference, normalised: a printed line that carries it is ours. */
  packId?: string;
}

export function defaultChoices(item: PackItem): string[] {
  switch (item.itemKind) {
    case 'assumption': return ['Confirm', 'Correct'];
    case 'wording': return ['Accept', 'Correct'];
    case 'decision': return [...(item.options ?? []).map((o) => o.label), 'Neither'];
    default: return [];
  }
}

const words = (s: string) => s.split(/[^\p{L}\p{N}%$£€'-]+/u).filter(Boolean);
const bigrams = (s: string) => { const w = words(s); const out: string[] = []; for (let i = 0; i + 1 < w.length; i++) out.push(`${w[i]} ${w[i + 1]}`); return out; };

/** Text every exported pack prints whatever the exporter (labels and instructions). */
const STOCK = ['reference', 'prepared for', 'from', 'date', 'reply by', 'how to reply', 'your answer', 'answer', 'your reply', 'reply', 'question', 'questions',
  'context', 'why we ask', 'confirm', 'correct', 'correction', 'accept', 'comments', 'choice', 'your choice', 'option', 'options', 'decision', 'ref', 'item', 'blocking', 'not blocking', 'yes', 'no',
  'what we need from you', 'what happens next', 'date', 'dated', 'project', 'pack', 'page', 'of', 'to', 'sent by'];
const LABELS = [...STOCK].sort((a, b) => b.length - a.length);

/** A date as people print it: 2026-12-15, 15 December 2026, 15 Dec 2026, December 15, 2026, Monday, 15 December 2026. */
function dateForms(iso: string): string[] {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return [];
  const out = new Set<string>([iso.slice(0, 10)]);
  for (const opts of [{ day: 'numeric', month: 'long', year: 'numeric' }, { day: 'numeric', month: 'short', year: 'numeric' }, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }] as Intl.DateTimeFormatOptions[]) {
    for (const loc of ['en-GB', 'en-US']) out.add(d.toLocaleDateString(loc, { ...opts, timeZone: 'UTC' }));
  }
  // the comma after the weekday comes and goes with the Node version, so both forms count
  const day = longDay(d);
  out.add(day); out.add(day.replace(',', ''));
  return [...out];
}

/**
 * Build the layout of a pack: its items with their choices, and the corpus of text it printed. The preview model
 * (the pack as exported, edits applied) is used when it is available; without it the items' own text is used.
 */
export function packLayout(pack: SharePack, preview?: PackModel, extraSent: string[] = []): PackLayout {
  const items = new Map<string, ItemLayout>();
  const refs = new Map<string, string>();
  const lines: string[] = [...STOCK, INTERNAL_LINE, 'Amber rows need confirmation before build: they rest on an assumption that no source sentence supports, or on a position accepted only as a working assumption.'];
  for (const it of pack.items) {
    const sent = [it.prompt, ...(it.options ?? []).flatMap((o) => [o.text, `${o.label}: ${o.text}`, `${o.label}. ${o.text}`])].map(normText).filter(Boolean);
    items.set(it.ref, { ref: it.ref, itemKind: it.itemKind, choices: defaultChoices(it), sent });
    refs.set(normRef(it.ref), it.ref);
    lines.push(...sent, normText(it.ref));
  }
  lines.push(...extraSent.flatMap((t) => t.split('\n')));
  lines.push(...dateForms(pack.createdAt), ...(pack.replyBy ? dateForms(pack.replyBy) : []));
  lines.push(pack.id, pack.title, pack.audienceLabel, pack.note ?? '', pack.from ?? '', pack.replyBy ?? '');
  if (preview) {
    const h = preview.pack;
    lines.push(...dateForms(h.date), ...(h.replyBy ? dateForms(h.replyBy) : []));
    lines.push(h.title, h.ask, h.projectName, h.preparedFor, h.from ?? '', h.date, h.replyBy ?? '', h.note ?? '', h.ref, ...h.howToReply, ...(h.figures ?? []).flatMap((f) => [f.label, `${f.label} ${f.value}`]));
    lines.push(preview.title);
    for (const b of preview.blocks) {
      if (b.t === 'h' || b.t === 'p' || b.t === 'callout') lines.push(b.text);
      else if (b.t === 'list') lines.push(...b.items.map((i) => i.text));
      else if (b.t === 'table') {
        lines.push(...b.columns);
        for (const r of b.rows) {
          lines.push(...r.cells);
          const hint = b.reply;
          if (!hint) continue;
          const ref = refs.get(normRef(r.cells[hint.refColumn] ?? ''));
          const lay = ref ? items.get(ref) : undefined;
          if (!lay) continue;
          const answer = new Set([hint.refColumn, ...hint.answerColumns, ...(hint.choiceColumn !== undefined ? [hint.choiceColumn] : [])]);
          lay.sent.push(...r.cells.filter((_, i) => !answer.has(i)).map(normText).filter(Boolean));
          if (hint.choices?.length) lay.choices = [...hint.choices];
          lay.table = { blockId: b.id, columns: b.columns, hint, cells: r.cells };
        }
      }
    }
  }
  const sentLines = new Set(lines.map(normText).filter(Boolean));
  const sentCorpus = `\n${[...sentLines].join('\n')}\n`;
  const sentBigrams = new Set([...sentLines].flatMap(bigrams));
  return { items, refs, sentLines, sentCorpus, sentBigrams, packId: normText(pack.id) };
}

/** True when returned text is the pack's own printed wording (a label, an instruction, a prompt), not a reply. */
export function isSent(text: string, lay: PackLayout, extra: string[] = []): boolean {
  const n = normText(text).replace(/^[-*•>\s]+/, '').replace(/[:.]$/, '');
  if (!n) return true;
  if (lay.sentLines.has(n) || extra.includes(n)) return true;
  if (lay.packId && n.includes(lay.packId) && n.length <= 160) return true;
  // a printed label with its value ("Prepared for Operations Manager", "Reply by 15 December 2026")
  const label = LABELS.find((l) => n.startsWith(`${l} `) || n.startsWith(`${l}:`));
  if (label) { const rest = n.slice(label.length).replace(/^[:\s]+/, ''); if (rest && rest !== n && isSent(rest, lay, extra)) return true; }
  if (/^[\p{P}\p{S}\s\d]*$/u.test(n)) return true; // page numbers, rules, stray punctuation
  if (n.length >= 12 && (lay.sentCorpus.includes(n) || extra.some((e) => e.includes(n)))) return true;
  const bg = bigrams(n);
  if (bg.length >= 3) {
    const hit = bg.filter((b) => lay.sentBigrams.has(b)).length;
    if (hit / bg.length >= 0.85) return true;
  }
  return false;
}

/** Match the pack's ref a piece of returned text names, or undefined. */
export function refOf(text: string, lay: PackLayout): string | undefined {
  return lay.refs.get(normRef(text));
}

// ---------------------------------------------------------------- choices

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isLetterChoice = (c: string) => /^[A-Za-z0-9]$/.test(c);
const TICK_BEFORE = new RegExp(`(?:[${TICKED_GLYPHS}]|\\[\\s*[xX✓✔]\\s*\\]|\\(\\s*[xX✓✔]\\s*\\)|(?:^|\\s)[xX](?=\\s))\\s*$`, 'u');
const EMPTY_BEFORE = new RegExp(`(?:[${EMPTY_GLYPHS}]|\\[\\s*\\]|\\(\\s*\\))\\s*$`, 'u');
const TICK_AFTER = new RegExp(`^\\s*(?:[:\\-–]\\s*)?(?:[${TICKED_GLYPHS}]|\\[\\s*[xX✓✔]\\s*\\]|\\(\\s*[xX✓✔]\\s*\\))`, 'u');

export interface ChoiceRead { choice?: string; rest: string; warning?: string }

/**
 * Read which choice came back from a cell's runs. A choice counts as made when its box is ticked (☒, ☑, [x], "X"),
 * when the other choices were struck through or deleted, or when it is the only choice word left in the cell. Two
 * ticked choices make no choice and a warning. `rest` is the cell's other text, with the choice words and boxes out.
 */
export function readChoice(segs: Seg[], choices: string[]): ChoiceRead {
  if (!choices.length) return { rest: segsText(segs) };
  // flatten into one string with a parallel "struck or deleted" mask
  let s = '';
  const gone: boolean[] = [];
  for (const g of segs) {
    const t = 'box' in g ? (g.box ? '☒' : '☐') : g.text;
    const dead = 'box' in g ? false : !!(g.struck || g.deleted);
    s += t;
    for (let i = 0; i < t.length; i++) gone.push(dead);
  }
  const per = choices.map((c) => {
    const re = isLetterChoice(c)
      ? new RegExp(`(?<![\\p{L}\\p{N}])(?:option\\s+|choice\\s+)?${esc(c)}(?![\\p{L}\\p{N}])`, 'giu')
      : new RegExp(`(?<![\\p{L}\\p{N}])${esc(c)}(?![\\p{L}\\p{N}])`, 'giu');
    const hits: { at: number; len: number; dead: boolean; ticked: boolean; empty: boolean }[] = [];
    for (const m of s.matchAll(re)) {
      const at = m.index ?? 0;
      // a one-letter choice ("A") counts only beside a box, alone, or as "Option A"
      const before = s.slice(Math.max(0, at - 6), at);
      const after = s.slice(at + m[0].length, at + m[0].length + 6);
      const dead = gone.slice(at, at + m[0].length).every(Boolean);
      const tickedBefore = TICK_BEFORE.test(before);
      const empty = !tickedBefore && EMPTY_BEFORE.test(before);
      const ticked = tickedBefore || TICK_AFTER.test(after);
      if (isLetterChoice(c) && !/^(option|choice)/i.test(m[0]) && !ticked && !empty && s.trim().length > m[0].length + 2) {
        const aloneLine = new RegExp(`(?:^|\\n)\\s*${esc(c)}\\s*(?:[.:)\\-–—]|\\n|$)`, 'iu');
        if (!aloneLine.test(s.slice(Math.max(0, at - 2), at + m[0].length + 2))) continue;
      }
      hits.push({ at, len: m[0].length, dead, ticked, empty });
    }
    return { c, hits };
  });
  // boxes printed before the words ("☐ Confirm ☐ Correct"): a mark after a word belongs to the next word, so ignore it
  const boxesBefore = per.some((p) => p.hits.some((h) => h.empty || TICK_BEFORE.test(s.slice(Math.max(0, h.at - 6), h.at))));
  if (boxesBefore) for (const p of per) for (const h of p.hits) h.ticked = TICK_BEFORE.test(s.slice(Math.max(0, h.at - 6), h.at));
  const remove = () => {
    let out = '';
    let i = 0;
    const spans = per.flatMap((p) => p.hits).sort((a, b) => a.at - b.at);
    for (const h of spans) { if (h.at < i) continue; out += s.slice(i, h.at).split('').filter((_, k) => !gone[i + k]).join(''); i = h.at + h.len; }
    out += s.slice(i).split('').filter((_, k) => !gone[i + k]).join('');
    return out.replace(new RegExp(`[${TICKED_GLYPHS}${EMPTY_GLYPHS}]`, 'gu'), ' ').replace(/\[\s*[xX✓✔]?\s*\]|\(\s*[xX✓✔]?\s*\)/g, ' ')
      .replace(/^[\s:;,.\-–—]+/, '').replace(/[ \t]{2,}/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
  };
  const ticked = per.filter((p) => p.hits.some((h) => h.ticked && !h.dead));
  if (ticked.length === 1) return { choice: ticked[0].c, rest: remove() };
  if (ticked.length > 1) return { rest: remove(), warning: `More than one choice was ticked (${ticked.map((p) => p.c).join(' and ')}). Choose one before recording it.` };
  const alive = per.filter((p) => p.hits.some((h) => !h.dead));
  const struck = per.filter((p) => p.hits.length && p.hits.every((h) => h.dead));
  if (struck.length && alive.length === 1) return { choice: alive[0].c, rest: remove() };
  // the only choice word left in the cell, with no empty box beside it, or kept alone once the others were deleted
  if (alive.length === 1 && per.filter((p) => p.hits.length).length === 1) {
    const h = alive[0].hits.find((x) => !x.dead)!;
    if (!h.empty || choices.length > 1) return { choice: alive[0].c, rest: remove() };
  }
  return { rest: alive.length ? remove() : segsText(segs) };
}

/**
 * A choice typed at the start of an answer: "Confirm", "Correct: it is 45 days", "B - because ...". Only the choice
 * words offered for the item count, and a one-letter choice only when it stands alone or is followed by a mark.
 */
export function leadingChoice(text: string, choices: string[]): { choice?: string; rest: string } {
  const t = text.trim();
  for (const c of [...choices].sort((a, b) => b.length - a.length)) {
    const re = isLetterChoice(c)
      ? new RegExp(`^(?:option\\s+|choice\\s+)?${esc(c)}(?:\\s*$|\\s*[.:)\\-–—]\\s*|\\s*\\n)`, 'iu')
      : new RegExp(`^${esc(c)}(?![\\p{L}\\p{N}])[\\s.:;,!\\-–—]*`, 'iu');
    const m = re.exec(t);
    if (m) return { choice: c, rest: t.slice(m[0].length).trim() };
  }
  return { rest: t };
}

export function segsText(segs: Seg[]): string {
  return segs.map((g) => ('box' in g ? (g.box ? '☒' : '☐') : g.deleted ? '' : g.text)).join('');
}

/** One reply as read from a source, before it is compared with the graph. */
export interface Found { ref: string; reply: string; choice?: string; warnings: string[] }
export interface ParseResult { found: Map<string, Found>; unmatched: string[] }

/** Add a reply for a ref; a second reply for the same ref is kept beside the first, with a warning. */
export function addFound(out: Map<string, Found>, f: Found): void {
  const cur = out.get(f.ref);
  if (!cur) { out.set(f.ref, f); return; }
  const reply = f.reply && cur.reply && f.reply !== cur.reply ? `${cur.reply}\n\n${f.reply}` : cur.reply || f.reply;
  const choice = cur.choice && f.choice && cur.choice !== f.choice ? undefined : cur.choice ?? f.choice;
  const warnings = [...cur.warnings, ...f.warnings];
  if (f.reply && cur.reply && f.reply !== cur.reply) warnings.push('This item came back more than once; both answers are kept here. Check which one applies.');
  if (cur.choice && f.choice && cur.choice !== f.choice) warnings.push(`Two different choices came back (${cur.choice} and ${f.choice}). Choose one before recording it.`);
  out.set(f.ref, { ref: f.ref, reply: tidy(reply), choice, warnings: [...new Set(warnings)] });
}

/** Unmatched text, cleaned, without our own printed wording, capped. */
export function pushUnmatched(list: string[], text: string, lay: PackLayout): void {
  // line by line: our own printed lines (labels, dates, the reference) drop out, the rest is kept together
  const t = tidy(tidy(text).split('\n').filter((l) => !l.trim() || !isSent(l, lay)).join('\n'));
  if (!t || isSent(t, lay) || list.length >= MAX_UNMATCHED) return;
  if (!list.includes(t)) list.push(t);
}
