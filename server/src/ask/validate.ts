// Checks everything a model wrote before a person sees it: ids and visual keys must exist, charts may only use
// numbers that were in the data, HTML is removed and sizes are capped.
import type { AskAbout, AskBlock, AskColumn, AskDatum, AskRef } from '../../../shared/ask.ts';
import { ASK_MAX_ABOUT_IDS, ASK_MAX_LASSO_IDS, ASK_MAX_ABOUT_TEXT, ASK_MAX_QUESTION } from '../../../shared/ask.ts';
import type { AskEnv, DatasetResult } from './types.ts';
import type { AskDraft } from './prompts.ts';
import { asRef, clip, ring } from './lib.ts';

export const LIMITS = { blocks: 12, rows: 40, cols: 8, bars: 20, ring: 6, text: 6000, mermaid: 6000, refs: 40, followUps: 3, followUp: 120 };
const ID = /\b[A-Z]{1,6}-\d+(?:\.\d+)*\b/g;
const DIAGRAM = /^(?:flowchart|graph|sequenceDiagram|gantt|stateDiagram(?:-v2)?|classDiagram|erDiagram|pie|timeline|mindmap|journey)\b/;

const ABOUT_ID = /^[A-Za-z][\w.-]{0,63}$/;
/** What a request says the question is about, cut to size. Undefined when there is nothing in it, null when it is not in a shape this app sends. */
export function cleanAbout(raw: unknown): AskAbout | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { ids, text, screen, lasso } = raw as Record<string, unknown>;
  if (ids !== undefined && !(Array.isArray(ids) && ids.every((x) => typeof x === 'string'))) return null;
  if ((text !== undefined && typeof text !== 'string') || (screen !== undefined && typeof screen !== 'string')) return null;
  const list = [...new Set(((ids ?? []) as string[]).map((x) => x.trim()).filter((x) => ABOUT_ID.test(x)))].slice(0, lasso === true ? ASK_MAX_LASSO_IDS : ASK_MAX_ABOUT_IDS);
  const said = (text ?? '').replace(/\s+/g, ' ').trim();
  const words = said.length > ASK_MAX_ABOUT_TEXT ? `${said.slice(0, ASK_MAX_ABOUT_TEXT - 3).trimEnd()}...` : said;
  if (!list.length && !words) return undefined;
  return { ...(list.length ? { ids: list } : {}), ...(words ? { text: words } : {}), ...(screen && /^[a-z][a-z0-9-]{0,39}$/.test(screen) ? { screen } : {}), ...(lasso === true ? { lasso: true as const } : {}) };
}

/** Remove anything that looks like an HTML tag. "a < b" and "<5" stay. */
export const stripTags = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?[a-zA-Z][^<>]*>/g, '');
/** Model prose: no HTML, no em-dashes, cut to size on a line or word end. */
export function cleanText(s: string, max = LIMITS.text): string {
  const t = stripTags(s).replace(/\s*\u2014\s*/g, ', ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 3);
  const at = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf(' '));
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).trimEnd()}...`;
}
const cleanLine = (s: string, max: number) => clip(cleanText(s, 2000), max);

/** Mermaid code that can be drawn, or undefined. */
export function cleanMermaid(code: string): string | undefined {
  const t = code.trim().replace(/^```(?:mermaid)?\s*/i, '').replace(/```$/, '')
    .split('\n').filter((l) => !/^\s*(?:%%|click\s)/.test(l)).join('\n')
    .replace(/<(?!br\s*\/?>)\/?[a-zA-Z][^<>]*>/g, '').trim();
  return t && t.length <= LIMITS.mermaid && DIAGRAM.test(t) ? t : undefined;
}

export const idsIn = (s: string): string[] => [...new Set(s.match(ID) ?? [])];
/** Every number written in the text, item ids left out so REQ-012 does not count as 12. */
export function numbersIn(s: string): Set<number> {
  const out = new Set<number>();
  for (const m of s.replace(ID, ' ').matchAll(/\d[\d,]*(?:\.\d+)?/g)) { const n = Number(m[0].replace(/,/g, '')); if (Number.isFinite(n)) out.add(n); }
  return out;
}

/** Follow-up questions: short, different from each other and from the question just asked. */
export function cleanFollowUps(list: string[] | undefined, asked: string): string[] {
  const seen = new Set([normalise(asked)]);
  const out: string[] = [];
  for (const f of list ?? []) {
    const t = cleanText(f, ASK_MAX_QUESTION).replace(/\s+/g, ' ');
    if (!t || t.length >= LIMITS.followUp || seen.has(normalise(t))) continue;
    seen.add(normalise(t)); out.push(t);
    if (out.length === LIMITS.followUps) break;
  }
  return out;
}
/** Case and punctuation do not matter when two questions are compared. */
export const normalise = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Links for an answer: checked item ids first, then what the datasets point at. */
export function buildRefs(env: AskEnv, ids: string[], extra: AskRef[] = []): AskRef[] {
  const out = new Map<string, AskRef>();
  const known = new Map(extra.map((r) => [r.id, r]));
  for (const id of ids) {
    if (out.size >= LIMITS.refs) break;
    if (out.has(id)) continue;
    const n = env.ctx.repo.node(env.project.id, id);
    if (n) out.set(id, known.get(id) ?? asRef(n));
  }
  for (const r of extra) { if (out.size >= LIMITS.refs) break; if (!out.has(r.id)) out.set(r.id, r); }
  return [...out.values()];
}

export interface CheckedAnswer { blocks: AskBlock[]; refs: AskRef[]; followUps: string[] }

export function checkDraft(env: AskEnv, draft: AskDraft, read: DatasetResult[], profile: string, asked: string): CheckedAnswer {
  const known = new Map<string, boolean>();
  const exists = (id: string) => { let k = known.get(id); if (k === undefined) { k = !!env.ctx.repo.node(env.project.id, id); known.set(id, k); } return k; };
  let numbers: Set<number> | undefined;
  const inData = (n: number) => (numbers ??= numbersIn([profile, ...read.flatMap((d) => [d.label, d.text, JSON.stringify(d.visuals ?? {})])].join('\n'))).has(Math.abs(n));
  const placed = new Set<string>();
  const placedRefs: AskRef[] = [];
  const blocks: AskBlock[] = [];
  const data = (rows: { label: string; value: number }[]): AskDatum[] | undefined => {
    const out = rows.filter((d) => Number.isFinite(d.value)).map((d) => {
      const ref = idsIn(d.label).find(exists);
      return { label: cleanLine(d.label, 80), value: d.value, ...(ref ? { ref } : {}) };
    });
    return out.length && out.every((d) => inData(d.value)) ? out : undefined;
  };

  for (const b of draft.blocks) {
    if (blocks.length >= LIMITS.blocks) break;
    if (b.type === 'text') { const md = cleanText(b.md); if (md) blocks.push({ type: 'text', md }); }
    else if (b.type === 'callout') { const md = cleanText(b.md, 1000); if (md) blocks.push({ type: 'callout', tone: b.tone, md }); }
    else if (b.type === 'visual') {
      const d = read[b.dataset - 1]; // numbered from 1 in the prompt
      const v = d?.visuals && Object.hasOwn(d.visuals, b.key) ? d.visuals[b.key] : undefined;
      if (!v || placed.has(`${b.dataset}:${b.key}`)) continue;
      placed.add(`${b.dataset}:${b.key}`);
      placedRefs.push(...(d.refs ?? []));
      blocks.push(capVisual(v));
    } else if (b.type === 'table') {
      const cols = b.columns.slice(0, LIMITS.cols);
      const all = b.rows.filter((r) => r.some((c) => c !== null && String(c).trim() !== ''));
      if (!cols.length || !all.length) continue;
      const rows = all.slice(0, LIMITS.rows).map((r) => Object.fromEntries(cols.map((_, i) => [`c${i}`, r[i] === null || r[i] === undefined ? null : typeof r[i] === 'number' ? r[i] : cleanLine(String(r[i]), 400)])));
      const columns = cols.map((label, i): AskColumn => {
        const cells = rows.map((r) => r[`c${i}`]).filter((c) => c !== null && c !== '').map(String);
        const ids = cells.length > 0 && cells.every((c) => { const found = idsIn(c); return found.length === 1 && found[0] === c && exists(c); });
        const right = cells.length > 0 && cells.every((c) => /^-?[\d,.]+%?$/.test(c));
        return { key: `c${i}`, label: cleanLine(label, 60), ...(ids ? { ids: true } : {}), ...(right ? { align: 'right' as const } : {}) };
      });
      blocks.push({ type: 'table', ...(b.title ? { title: cleanLine(b.title, 140) } : {}), columns, rows, ...(all.length > rows.length ? { total: all.length } : {}) });
    } else if (b.type === 'bars') {
      const d = data(b.data);
      if (d) blocks.push({ type: 'bars', title: cleanLine(b.title, 140), ...(b.unit ? { unit: cleanLine(b.unit, 30) } : {}), data: d.slice(0, LIMITS.bars) });
    } else if (b.type === 'ring') {
      const d = data(b.data)?.filter((x) => x.value > 0);
      if (d?.length) blocks.push(ring(cleanLine(b.title, 140), d));
    } else if (b.type === 'mermaid') {
      const code = cleanMermaid(b.code);
      if (code) blocks.push({ type: 'mermaid', ...(b.title ? { title: cleanLine(b.title, 140) } : {}), code });
    }
  }
  if (!blocks.some((b) => b.type === 'text')) {
    if (blocks.length >= LIMITS.blocks) blocks.pop();
    blocks.unshift({ type: 'text', md: blocks.length ? 'Here is what the project shows.' : 'I could not put together an answer to that. Try asking it another way, or press one of the ready-made questions.' });
  }

  const written = blocks.map((b) => JSON.stringify(b)).join('\n');
  const mentioned = new Set(idsIn(written));
  const fromData = read.flatMap((d) => d.refs ?? []).filter((r) => mentioned.has(r.id));
  return { blocks, refs: buildRefs(env, [...idsIn(blocks.map((b) => (b.type === 'text' || b.type === 'callout' ? b.md : '')).join('\n')), ...draft.ids.map((i) => i.trim()), ...mentioned], [...fromData, ...placedRefs]), followUps: cleanFollowUps(draft.followUps, asked) };
}

/** Long lists inside a ready-made visual are cut with the full count kept. */
export function capVisual(b: AskBlock): AskBlock {
  if (b.type === 'table' && b.rows.length > LIMITS.rows) return { ...b, rows: b.rows.slice(0, LIMITS.rows), total: b.total ?? b.rows.length };
  if (b.type === 'items' && b.items.length > LIMITS.rows) return { ...b, items: b.items.slice(0, LIMITS.rows), total: b.total ?? b.items.length };
  return b;
}
