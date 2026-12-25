// Who a waiting story can wait on besides other stories: an organisation, a system or a role. Names come from the party model the documents use (docs/renderers/parties.ts). People's names never leave through
// this area: nameGuard() replaces every name the project knows with the person's role.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { MapItem } from '../../../shared/waitmap.ts';
import { removedFromUploads } from '../../../shared/stakeholder-edit.ts';
import type { GraphNode, RequirementData, RiskData } from '../../../shared/types.ts';
import type { Graph } from '../docs/graph.ts';
import { isPlaceholder, partyIndex, partyName } from '../docs/renderers/parties.ts';
import { isPersonName, isRole } from '../stakeholders/extract.ts';

export const OWNER_NOT_NAMED = 'Owner not named';
export const shortHash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
export const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export interface Party { id: string; name: string; kind: NonNullable<MapItem['partyKind']> }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PEOPLE = /\b(?:teams?|operations|analysts?|managers?|management|staff|desk|support|clerks?|security|compliance|legal|finance|procurement)$/i;

/** The party a raw name stands for. `own` is set when it is one of the solution's own systems, which a person may still name. */
export function partyOf(g: Graph, raw: string | undefined): Party & { own?: boolean } {
  const text = partyName(raw).name.replace(/^the\s+/i, '');
  if (isPlaceholder(text) || plain(text) === plain(OWNER_NOT_NAMED)) return { id: 'party:not-named', name: OWNER_NOT_NAMED, kind: 'not-named' };
  const info = partyIndex(g).canonical(text).info;
  const name = info?.name ?? text;
  const kind: Party['kind'] = info?.own ? 'system' : info ? (info.kind === 'people' ? 'role' : info.kind === 'organisation' ? 'organisation' : 'system')
    : isRole(name) || PEOPLE.test(name) ? 'role' : 'organisation';
  // a hash, not the words: link ids go into the audit log, and a person can type a party's name
  return { id: `party:${shortHash(plain(name) || name)}`, name, kind, ...(info?.own ? { own: true } : {}) };
}

/** Two capitalised words can be a company or a person ("Locker Maker"): what the project says about it settles it. */
function isKnown(g: Graph, raw: string): boolean {
  const the = new RegExp(`\\bthe ${esc(raw)}\\b`, 'i');
  return !!partyIndex(g).canonical(raw).info || g.kind<RequirementData>('requirement').some((q) => plain(q.data?.actor ?? '') === plain(raw) || the.test(q.data?.statement ?? ''))
    || g.kind<RiskData>('risk').some((x) => the.test(`${x.data?.description ?? ''} ${x.data?.mitigation ?? ''}`));
}

/** What cannot be seen is taken out, and every run of spaces is one space. */
export const visible = (s: string) => s.normalize('NFC').replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
export const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(visible(s));

const TITLE = /^(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof|Professor|Sir|Dame)\b\.?\s+(?=[A-Z])/;
const ORGANISATION = /\b(?:council|partners?|partnership|ltd|limited|inc|llc|llp|plc|gmbh|corp|corporation|company|co|bank|university|college|school|hospital|clinic|trust|authority|ministry|board|bureau|commission|committee|association|society|union|foundation|institute|vendors?|suppliers?|stores?|shop|labs?|laboratories|technolog(?:y|ies)|solutions?|software|logistics|energy|water|electric|insurance|telecom|media|holdings|consulting|industries|gateway|cloud|api|app|database|server|warehouse|registry|engine|courier|carrier|airlines?|airport)\b/i;

/**
 * A name a person typed for a party that reads like somebody's own name. Written with "the" in front it is an
 * organisation, unless the project knows the person.
 */
export function looksLikePerson(g: Graph, guard: NameGuard, raw: string): boolean {
  const text = visible(raw);
  if (guard.has(text)) return true;
  if (/^the\s/i.test(text) || isKnown(g, partyName(text).name)) return false;
  // "Jordan Blakely, Sponsor" and "Jordan Blakely (Harbour Hub)" start with the person
  const head = text.split(/[,(;/]|\s[-\u2013\u2014]\s/)[0].trim();
  const name = head.replace(TITLE, '');
  if (name !== head) return true;
  return isPersonName(name) && !isRole(name) && !PEOPLE.test(name) && !ORGANISATION.test(name);
}

/** The owner of a RAID item as a role. The item's own field is read, never raidOwner(), which adds the name of the holder. */
export function raidParty(g: Graph, r: GraphNode<RiskData> | undefined): Party {
  const raw = (r?.data?.owner ?? '').trim();
  const p = partyOf(g, raw);
  // a role is kept as written: "Integration Lead, Harbour Hub" is a role, not the hub
  const asRole = p.own ? { id: `party:${shortHash(plain(raw))}`, name: raw, kind: 'role' as const } : { id: p.id, name: p.name, kind: p.kind };
  return isPersonName(partyName(raw).name) && !isRole(raw) && !isKnown(g, raw) ? partyOf(g, '') : asRole;
}

/** The party a third-party obligation names: the requirement's actor, else the name its sentence starts with. */
export function obligationParty(g: Graph, r: GraphNode<RequirementData>): Party & { own?: boolean } {
  const actor = (r.data?.actor ?? '').trim() || (/^\s*(?:the\s+)?([A-Z][\w-]*(?:\s+[A-Z0-9][\w-]*){0,4})\s+(?:must|shall|will)\b/.exec(r.data?.statement ?? '')?.[1] ?? '');
  return partyOf(g, actor);
}

// ---------------------------------------------------------------- names

export interface NameGuard {
  /** The text with every known person's name replaced by the role in brackets. */
  mask(text: string): string;
  /** True when the text holds a known person's name. */
  has(text: string): boolean;
}

/**
 * Names the project knows: the stakeholder register (people named in the documents or typed there) and the accounts of this app.
 * A first name or surname alone counts too, unless the project uses the same word as an ordinary word or in a party's name.
 */
export function nameGuard(g: Graph, db: DatabaseSync): NameGuard {
  const people: { name: string; role?: string }[] = [];
  try {
    const register = g.stakeholders?.();
    for (const s of register?.stakeholders ?? []) {
      // a value somebody typed is hidden only when it reads as a person's name: "Core Systems" typed as a name is not one
      const typed = !!s.nameSource || !!s.edit?.correction?.nameWas;
      if (s.name && (!typed || removedFromUploads(s.name))) people.push({ name: s.name.trim(), role: s.role });
    }
    // the documents still hold the name a person corrected, and the name of somebody left out of the register
    for (const s of register?.stakeholders ?? []) if (s.edit?.correction?.nameWas) people.push({ name: s.edit.correction.nameWas.trim(), role: s.role });
    for (const x of register?.hidden ?? []) if (x.kind !== 'role') people.push({ name: x.label.trim() });
  } catch { /* no register */ }
  const accounts = (db.prepare('select display_name from users').all() as { display_name: string }[]).map((u) => u.display_name.trim()).filter((n) => /\s/.test(n));
  const usual = new Set<string>();
  const learn = (t: string, lowerOnly: boolean) => { for (const w of t.match(/[A-Za-z][a-z]+/g) ?? []) if (!lowerOnly || w === w.toLowerCase()) usual.add(w.toLowerCase()); };
  for (const n of g.nodes) { learn(n.title, true); learn((n.data as { statement?: string })?.statement ?? '', true); }
  for (const p of partyIndex(g).all()) learn(p.name, false);
  const to = new Map<string, string>();
  const add = (form: string, say: string) => { if (form.length > 2 && !to.has(form.toLowerCase())) to.set(form.toLowerCase(), say); };
  const singles = new Map<string, string>();
  /** One word alone: only with its capital, and never one the project also uses as an ordinary word ("Will", "Mark"). */
  const single = (x: string, say: string) => { if (/^[A-Z][a-z'\u2019-]{2,}/.test(x) && !usual.has(x.toLowerCase())) singles.set(x, singles.has(x) && singles.get(x) !== say ? '[a named person]' : say); };
  const enter = (name: string, role?: string, parts = true) => {
    const say = role ? `[${role}]` : '[a named person]';
    const w = name.split(/\s+/);
    if (w.length < 2) { single(name, say); return; }
    add(name, say);
    if (!parts) return;
    const first = w[0]; const last = w[w.length - 1];
    for (const f of [`${first} ${last}`, `${first[0]}. ${last}`, `${first[0]} ${last}`, `${last}, ${first}`]) add(f, say);
    single(first, say); single(last, say);
  };
  for (const p of people) enter(p.name, p.role);
  // a demo account can be called after a role ("Project Author"): only its whole name is hidden then
  for (const n of accounts) enter(n, undefined, isPersonName(n) && !isRole(n));
  const full = [...to.keys()].sort((a, b) => b.length - a.length).map(esc);
  const one = [...singles.keys()].sort((a, b) => b.length - a.length).map(esc);
  const reFull = full.length ? new RegExp(`(?<![A-Za-z])(?:${full.join('|')})(?![A-Za-z])`, 'gi') : undefined;
  const reOne = one.length ? new RegExp(`(?<![A-Za-z])(?:${one.join('|')})(?![A-Za-z])`, 'g') : undefined;
  const mask = (t: string): string => {
    let out = t;
    if (reFull) out = out.replace(reFull, (m) => to.get(m.toLowerCase()) ?? '[a named person]');
    if (reOne) out = out.replace(reOne, (m) => singles.get(m) ?? '[a named person]');
    return out;
  };
  return { mask, has: (t) => mask(t) !== t };
}

/** Fields that hold an id, never words: they must come out exactly as they went in. */
const IDS = new Set(['id', 'key', 'fingerprint', 'itemId', 'waiting', 'on', 'ref', 'sentenceId', 'epic', 'system', 'jiraKey']);

/** Mask every text in a value that is about to be sent. The marked phrase of a quote keeps its place. */
export function maskDeep<T>(value: T, guard: NameGuard): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return guard.mask(v);
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) out[k] = typeof x === 'string' && IDS.has(k) ? x : walk(x);
    if (Array.isArray(o.mark) && typeof o.text === 'string') {
      const [a, b] = o.mark as [number, number];
      const pre = guard.mask(o.text.slice(0, a)); const mid = guard.mask(o.text.slice(a, b));
      out.text = pre + mid + guard.mask(o.text.slice(b));
      out.mark = [pre.length, pre.length + mid.length];
    }
    return out;
  };
  return walk(value) as T;
}
