// Meeting transcripts (decision trail, shared/decisions.ts). Teams and Zoom captions (.vtt), subtitles (.srt), and
// plain text or Word files made of speaker turns ("Jordan Pike: words", "JORDAN PIKE  10:02" then the words) are read
// into one paragraph per turn that carries the speaker label and the start time apart from the words. The label never
// enters the sentence text: intake captures it as a staff name before scrubbing and stores only its placeholder
// ("[Staff: <role>]" or a stable "[Speaker N]" for the project) beside each sentence, in transcript_turns.
//
// Speaker numbers are kept per project in the existing placeholder memory table (intake_scrub_memory), in the row
// "speakers:<project id>": an HMAC of the normalised label -> "[Speaker N]", never the label itself.
import { createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ParsedBlock, ParsedDoc } from './parse.ts';
import type { ScrubMemory } from '../scrub/scrub.ts';
import { isPersonName, isRole } from '../stakeholders/extract.ts';

export interface Turn { speaker?: string; at?: string; text: string }

// ---------------------------------------------------------------- small text helpers

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', ndash: '–', mdash: '—' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
  if (e[0] === '#') {
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : all;
  }
  return ENTITIES[e.toLowerCase()] ?? all;
});
const tidy = (s: string) => s.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();

/** "00:14:32.120", "14:32.120" or "00:14:32,120" -> "00:14:32". */
export function hms(t: string): string | undefined {
  const m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,]\d{1,3})?$/.exec(t.trim());
  if (!m) return undefined;
  return [m[1] ?? '0', m[2], m[3]].map((x) => x.padStart(2, '0')).join(':');
}

// ---------------------------------------------------------------- speaker labels

/** Labels that start lines in notes and are never a speaker. */
const NOT_SPEAKER = new Set(['date', 'time', 'note', 'notes', 'owner', 'action', 'actions', 'decision', 'decisions', 'agenda', 'attendees', 'present',
  'apologies', 'absent', 'subject', 're', 'title', 'meeting', 'location', 'summary', 'item', 'items', 'status', 'outcome', 'question', 'questions',
  'answer', 'q', 'a', 'topic', 'purpose', 'next', 'steps', 'recording', 'transcript', 'duration', 'started', 'ended', 'organizer', 'organiser',
  'comment', 'comments', 'update', 'risk', 'risks', 'issue', 'issues', 'priority', 'example', 'warning', 'important', 'tip', 'background', 'context',
  'scope', 'goal', 'goals', 'result', 'results', 'step', 'phase', 'requirement', 'rule', 'reason', 'why', 'what', 'how', 'when', 'where', 'who',
  'yes', 'no', 'also', 'total', 'source', 'target', 'format', 'field', 'file', 'version', 'author', 'reviewer', 'approver', 'sponsor', 'team',
  'facilitator', 'chair', 'minutes', 'follow', 'up', 'kind', 'language', 'style', 'region', 'webvtt', 'caption', 'captions', 'speaker', 'speakers',
  'host', 'guest', 'unknown', 'participant', 'participants', 'agreed', 'decided', 'open', 'closed', 'done', 'todo', 'fyi', 'ps', 'nb', 'ok', 'okay',
  'however', 'so', 'well', 'right', 'but', 'and', 'then', 'first', 'second', 'third', 'finally', 'basically', 'actually', 'honestly', 'again', 'sorry',
  'thanks', 'great', 'sure', 'correct', 'exactly', 'perfect', 'quick', 'one', 'two', 'three', 'because', 'anyway', 'fine', 'good', 'cool', 'hello', 'hi']);

/** Title Case an ALL CAPS label: "JORDAN PIKE" -> "Jordan Pike", "O'NEIL" -> "O'Neil". */
function titleCase(s: string): string {
  return s.split(' ').map((w) => (w.length > 1 && w === w.toUpperCase() && /[A-Z]/.test(w)
    ? w.toLowerCase().replace(/(^|['’-])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase())
    : w)).join(' ');
}

/**
 * What a label in front of a turn is: a person's name (returned Title Case), a recorder's generic label ("Speaker 2"),
 * or not a speaker at all ("Date", "Action", "Data Lead").
 */
export function speakerLabel(raw: string): { name?: string; generic?: string } | undefined {
  const v = tidy(decode(raw)).replace(/^[>\-–—\s]+/, '').replace(/[:\s]+$/, '');
  if (!v || v.length > 60) return undefined;
  const g = /^speaker\s*(\d{1,3})$/i.exec(v);
  if (g) return { generic: `Speaker ${g[1]}` };
  const words = v.split(' ');
  if (words.length > 4 || words.some((w) => NOT_SPEAKER.has(w.toLowerCase().replace(/[.'’]/g, '')))) return undefined;
  const name = titleCase(v);
  if (isRole(name)) return undefined;
  if (words.length === 1) return /^[A-Z][a-z'’-]{2,}$/.test(name) ? { name } : undefined;
  return isPersonName(name) ? { name } : undefined;
}

/** The text a speaker is stored and matched under (one entry per person). */
export const speakerKey = (label: string) => label.toLowerCase().replace(/[^a-z0-9' -]+/g, ' ').replace(/\s+/g, ' ').trim();
/** The label a turn is kept under before scrubbing: the name, or the recorder's generic label. */
const labelOf = (l: { name?: string; generic?: string }) => l.name ?? l.generic!;

// ---------------------------------------------------------------- .vtt and .srt

const CUE_TIME = /^\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s+-->\s+((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
const VOICE = /<v(?:\.[^\s>]*)?\s+([^>]+)>/i;
/** "Jordan Pike: words", "[00:14] Jordan Pike: words", ">> JORDAN PIKE: words", "Jordan Pike (00:14): words". */
const INLINE = /^\s*(?:>>\s*)?(?:\[?\(?(\d{1,2}:\d{2}(?::\d{2})?)\)?\]?\s+)?([A-Z][A-Za-z'’.-]*(?:\s+[A-Z][A-Za-z'’.-]*){0,3}|[Ss]peaker\s*\d{1,3})\s*(?:\(?\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\)?)?\s*:\s+(\S.*)$/;
/** "JORDAN PIKE  10:02" or "Jordan Pike   0:03:15" on a line of its own; the words follow on the next lines. */
const HEADER = /^\s*([A-Z][A-Za-z'’.-]*(?:\s+[A-Z][A-Za-z'’.-]*){0,3}|[Ss]peaker\s*\d{1,3})\s+\(?\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\)?\s*$/;
const BRACKET = /^\s*\[([^\]]{2,60})\]\s*:?\s*(\S.*)$/;

function cueBlocks(text: string): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  for (const line of text.replace(/^﻿/, '').split(/\r\n?|\n/)) {
    if (!line.trim()) { if (cur.length) out.push(cur); cur = []; continue; }
    cur.push(line);
  }
  if (cur.length) out.push(cur);
  return out;
}

/** One cue's words and speaker: "<v Name>words</v>", "Name: words" or "[Name] words". */
function cueTurn(payload: string[], at: string | undefined): Turn {
  const joined = payload.join(' ');
  let speaker: string | undefined;
  const v = VOICE.exec(joined);
  if (v) { const l = speakerLabel(v[1]); if (l) speaker = labelOf(l); }
  let words = tidy(decode(joined.replace(/<[^>]*>/g, ' ')));
  if (!v) {
    const m = INLINE.exec(words);
    const l = m ? speakerLabel(m[2]) : undefined;
    if (m && l) { speaker = labelOf(l); words = m[4]; } else {
      const b = BRACKET.exec(words);
      const lb = b ? speakerLabel(b[1]) : undefined;
      if (b && lb) { speaker = labelOf(lb); words = b[2]; }
    }
  }
  return { speaker, at, text: tidy(words) };
}

/** Consecutive cues by the same speaker become one turn, at the first cue's time. */
function mergeTurns(turns: Turn[]): Turn[] {
  const out: Turn[] = [];
  for (const t of turns) {
    if (!t.text) continue;
    const last = out[out.length - 1];
    if (last && last.speaker === t.speaker && t.speaker !== undefined) last.text = tidy(`${last.text} ${t.text}`);
    else out.push({ ...t });
  }
  return out;
}

function transcriptDoc(format: ParsedDoc['format'], preamble: string[], turns: Turn[], warnings: string[]): ParsedDoc {
  const blocks: ParsedBlock[] = [
    ...preamble.map((t): ParsedBlock => ({ type: 'paragraph', text: t })),
    ...turns.map((t): ParsedBlock => ({ type: 'paragraph', text: t.text, ...(t.speaker ? { speaker: t.speaker } : {}), ...(t.at ? { at: t.at } : {}) })),
  ];
  if (!turns.length) warnings.push('No spoken words were found in this transcript.');
  else if (!turns.some((t) => t.speaker)) warnings.push('The transcript names no speakers, so its words are kept without who said them.');
  return { format, blocks, warnings, transcript: true };
}

/** WebVTT captions (Teams, Zoom, Stream). NOTE blocks are kept as text before the first turn (they often hold the date). */
export function parseVtt(text: string): ParsedDoc {
  const warnings: string[] = [];
  const blocks = cueBlocks(text);
  if (!/^WEBVTT/.test(blocks[0]?.[0]?.replace(/^﻿/, '').trim() ?? '')) warnings.push('The file does not start with WEBVTT; it was read as captions anyway.');
  const preamble: string[] = [];
  const turns: Turn[] = [];
  for (const b of blocks) {
    const first = b[0].replace(/^﻿/, '').trim();
    if (/^WEBVTT\b/.test(first)) continue;
    if (/^(?:STYLE|REGION)\b/.test(first)) continue;
    if (/^NOTE\b/.test(first)) { const t = tidy(decode([first.replace(/^NOTE\b/, ''), ...b.slice(1)].join(' '))); if (t) preamble.push(t); continue; }
    const i = b.findIndex((l) => CUE_TIME.test(l));
    if (i < 0) continue;
    turns.push(cueTurn(b.slice(i + 1), hms(CUE_TIME.exec(b[i])![1])));
  }
  return transcriptDoc('vtt', preamble, mergeTurns(turns), warnings);
}

/** SubRip subtitles: a number, a timing line with commas, then the words. */
export function parseSrt(text: string): ParsedDoc {
  const warnings: string[] = [];
  const turns: Turn[] = [];
  const preamble: string[] = [];
  for (const b of cueBlocks(text)) {
    const i = b.findIndex((l) => CUE_TIME.test(l));
    if (i < 0) { const t = tidy(decode(b.join(' '))); if (t && !/^\d+$/.test(t) && !turns.length) preamble.push(t); continue; }
    turns.push(cueTurn(b.slice(i + 1), hms(CUE_TIME.exec(b[i])![1])));
  }
  if (!turns.length && !preamble.length) warnings.push('No subtitles were found in this file.');
  return transcriptDoc('srt', preamble, mergeTurns(turns), warnings);
}

// ---------------------------------------------------------------- turns in plain text and Word files

/**
 * Read lines as speaker turns, or undefined when they do not look like a transcript. Strict on purpose, so notes with
 * "Owner:", "Date:" or "Action:" lines are never taken for one: at least four turns by at least two speakers, two of
 * whom speak more than once, and turn openings make up at least 40% of the lines from the first turn on.
 */
export function turnsFromLines(lines: string[]): { preamble: string[]; turns: Turn[] } | undefined {
  const preamble: string[] = [];
  const turns: Turn[] = [];
  let openings = 0; let others = 0;
  for (const raw of lines) {
    const line = tidy(raw);
    if (!line) continue;
    const m = INLINE.exec(line);
    const lm = m ? speakerLabel(m[2]) : undefined;
    if (m && lm) { turns.push({ speaker: labelOf(lm), at: m[1] || m[3] ? hms(m[1] || m[3]) : undefined, text: tidy(m[4]) }); openings++; continue; }
    const h = HEADER.exec(line);
    const lh = h ? speakerLabel(h[1]) : undefined;
    if (h && lh) { turns.push({ speaker: labelOf(lh), at: hms(h[2]), text: '' }); openings++; continue; }
    if (turns.length) { const t = turns[turns.length - 1]; t.text = tidy(`${t.text} ${line}`); others++; } else preamble.push(line);
  }
  const kept = turns.filter((t) => t.text);
  const counts = new Map<string, number>();
  for (const t of kept) counts.set(t.speaker!, (counts.get(t.speaker!) ?? 0) + 1);
  const repeat = [...counts.values()].filter((n) => n >= 2).length;
  if (kept.length < 4 || counts.size < 2 || repeat < 2 || openings / Math.max(1, openings + others) < 0.4) return undefined;
  return { preamble, turns: mergeTurns(kept) };
}

/**
 * A .txt or .docx file that is a transcript, re-read as turns; undefined for anything else (it keeps its usual parse).
 * Intake calls this for scrub profile 2 only, so the pinned sample's parse never changes.
 */
export function asTranscript(parsed: ParsedDoc, rawText?: string): ParsedDoc | undefined {
  if (parsed.transcript || (parsed.format !== 'txt' && parsed.format !== 'docx')) return undefined;
  const lines = parsed.format === 'txt' && rawText !== undefined
    ? rawText.replace(/^﻿/, '').split(/\r\n?|\n/)
    : parsed.blocks.filter((b) => b.type !== 'table' && b.type !== 'shape').map((b) => (b as { text: string }).text);
  const t = turnsFromLines(lines);
  if (!t) return undefined;
  const doc = transcriptDoc(parsed.format, t.preamble, t.turns, [...parsed.warnings]);
  // tables in a Word transcript (an attendee list, an action table) are kept after the turns
  doc.blocks.push(...parsed.blocks.filter((b) => b.type === 'table'));
  return doc;
}

// ---------------------------------------------------------------- the project's speaker numbers

/** The placeholder memory row that numbers a project's speakers. */
export const speakerMemoryId = (projectId: string) => `speakers:${projectId}`;
const speakerHash = (secret: string, label: string) => createHmac('sha256', secret).update(`speaker:${speakerKey(label)}`).digest('hex');

/** The "[Speaker N]" already given to this label in the project, if any. */
export function knownSpeaker(memory: ScrubMemory | undefined, label: string): string | undefined {
  return memory ? memory.entries[speakerHash(memory.secret, label)] : undefined;
}

/** Give each label that has none yet the next "[Speaker N]" of the project, in the order given. */
export function numberSpeakers(memory: ScrubMemory | undefined, labels: string[]): ScrubMemory {
  const m: ScrubMemory = { secret: memory?.secret ?? randomBytes(16).toString('hex'), entries: { ...(memory?.entries ?? {}) } };
  let n = 0;
  for (const p of Object.values(m.entries)) { const x = /^\[Speaker (\d+)\]$/.exec(p); if (x) n = Math.max(n, Number(x[1])); }
  for (const l of labels) {
    const k = speakerHash(m.secret, l);
    if (!m.entries[k]) m.entries[k] = `[Speaker ${++n}]`;
  }
  return m;
}

// ---------------------------------------------------------------- speaker and time per sentence

const ready = new WeakSet<DatabaseSync>();
export function ensureTurnTable(db: DatabaseSync): void {
  if (ready.has(db)) return;
  // speaker is a placeholder ("[Staff: Data Lead]", "[Speaker 2]") or null, never a name
  db.exec('create table if not exists transcript_turns (doc_version_id text not null, idx integer not null, speaker text, at text, primary key (doc_version_id, idx))');
  ready.add(db);
}
export interface TurnRow { idx: number; speaker?: string; at?: string }
export function saveTurns(db: DatabaseSync, docVersionId: string, rows: TurnRow[]): void {
  ensureTurnTable(db);
  db.prepare('delete from transcript_turns where doc_version_id = ?').run(docVersionId);
  const ins = db.prepare('insert into transcript_turns (doc_version_id, idx, speaker, at) values (?, ?, ?, ?)');
  for (const r of rows) ins.run(docVersionId, r.idx, r.speaker ?? null, r.at ?? null);
}
export function loadTurns(db: DatabaseSync, docVersionId: string): Map<number, TurnRow> {
  ensureTurnTable(db);
  const rows = db.prepare('select idx, speaker, at from transcript_turns where doc_version_id = ? order by idx').all(docVersionId) as { idx: number; speaker: string | null; at: string | null }[];
  return new Map(rows.map((r) => [Number(r.idx), { idx: Number(r.idx), speaker: r.speaker ?? undefined, at: r.at ?? undefined }]));
}
/** A placeholder as it may be shown: "[Staff: ...]" or "[Speaker N]". Anything else is dropped. */
export const isSpeakerPlaceholder = (s: string | undefined): s is string => !!s && /^\[(?:Staff: [^\]]{1,80}|Speaker \d{1,4})\]$/.test(s);
