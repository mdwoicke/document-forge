// One source of truth for facts several documents state, so the technical specification, the NFR document and the
// security and privacy assessment can never disagree: which requirements are security or privacy requirements,
// which data elements hold personal or health data, which systems the solution builds, where a data element comes
// from and goes to, and the working position of a question.
import type {
  GraphNode, RequirementData, DataElementData, MappingData, InterfaceData, ComponentData, QuestionData, SectionData,
} from '../../../shared/types.ts';
import type { Graph } from './graph.ts';
import { questionState, assumedValue } from './signals.ts';

// ---------- security and privacy requirements ----------

const SECURITY = /\b(m?tls|oauth|certificates?|encrypt\w*|aes-?\d*|sftp|pgp|ssh keys?|key-based|authenti\w*|authori[sz]\w*|access control|access to|only users|role to|roles? (?:may|can)|audit\w*|manual action|passwords?|credentials\b|firewall|security|securely|privacy|personal data|member data|health information|phi\b|hipaa|pii|mask\w*|data cent(?:re|er)|tenancy)\b/i;
const RETENTION = /\b(retain\w*|retention|destroy\w*|destruction|purg\w*|archiv\w*)\b/i;

/** 'security', 'retention' or undefined: the one test every document uses. Won't-have and assumption statements never count. */
export function securityKind(r: GraphNode<RequirementData>): 'security' | 'retention' | undefined {
  if (r.data?.priority === 'wont' || r.data?.type === 'assumption') return undefined;
  const s = `${r.data?.statement ?? ''} ${r.title ?? ''}`;
  if (RETENTION.test(s)) return 'retention';
  if (SECURITY.test(s)) return 'security';
  return undefined;
}

/** Every security or privacy requirement of the project, retention included. */
export function securityRequirements(g: Graph): GraphNode<RequirementData>[] {
  return g.kind<RequirementData>('requirement').filter((r) => !!securityKind(r));
}

// ---------- personal and health data ----------

export type PersonalKind = 'identifier' | 'contact' | 'demographic' | 'health';
const HEALTH = /\b(disab\w*|pcp|primary care|government (?:health|coverage|program\w*)|government coverage|medicaid|medicare|cob\b|coordination of benefits|other coverage|diagnos\w*|clinical|medical|health condition|coverage level|plan code|coverage (?:effective|termination|start|end) date|procedure code|tooth (?:number|code)|date of service|service date|treatment|denial reason)\b/i;
const DEMOGRAPHIC = /\b(gender|sex|date of birth|birth ?date|dob|language|ethnic\w*|race|marital|relationship|hire date|employment status)\b/i;
// "state" counts only on its own or after an address word, not as the issuing state of a licence or permit
const CONTACT = /\b(address|city|(?<!\b(?:license|licence|permit|issuing|registration)\s)state(?: code)?|zip(?: code)?|postal|phone|e-?mail)\b/i;
const IDENTIFIER = /\b(name|ssn|social security|subscriber (?:id|identifier)|member (?:id|identifier|suffix)|suffix|license number|licence number|npi)\b/i;
/** Records about people: a contact or demographic element in one of them is about a person. */
const PERSON_RECORD = /\b(member|subscriber|dependent|patient|provider|employee|person|detail|claim|encounter|service line)\b/i;

function textOf(d: GraphNode<DataElementData>): string {
  return `${d.data?.name ?? ''} ${d.title ?? ''} ${d.data?.description ?? ''}`;
}

/** Whether, and how, a data element is personal data; undefined when it is not. */
export function personalKind(d: GraphNode<DataElementData>): PersonalKind | undefined {
  const t = textOf(d);
  const name = `${d.data?.name ?? ''} ${d.title ?? ''}`.replace(/([a-z])([A-Z0-9])/g, '$1 $2');
  if (/\bfiller\b|record type/i.test(name)) return undefined;
  const aboutPerson = d.data?.pii || PERSON_RECORD.test(d.data?.record ?? '') || PERSON_RECORD.test(t);
  if (HEALTH.test(name) && aboutPerson) return 'health';
  if (DEMOGRAPHIC.test(name) && aboutPerson) return 'demographic';
  if (d.data?.pii) return CONTACT.test(name) ? 'contact' : 'identifier';
  if (CONTACT.test(name) && aboutPerson) return 'contact';
  if (IDENTIFIER.test(name) && aboutPerson) return 'identifier';
  return undefined;
}

export const PERSONAL_KIND_TEXT: Record<PersonalKind, string> = {
  identifier: 'Identifier', contact: 'Contact details', demographic: 'Demographic', health: 'Health or coverage',
};

/** Data elements holding personal data (flagged at design, or recognised by what they hold). */
export function personalData(g: Graph): { d: GraphNode<DataElementData>; kind: PersonalKind }[] {
  return g.kind<DataElementData>('data-element').map((d) => ({ d, kind: personalKind(d) })).filter((x): x is { d: GraphNode<DataElementData>; kind: PersonalKind } => !!x.kind);
}

/**
 * True when the data is protected health information: people are identified and the same records carry health or
 * health-plan coverage details (a member eligibility file, for example).
 */
export function isPhi(g: Graph): boolean {
  const p = personalData(g);
  return p.some((x) => x.kind === 'health') && p.some((x) => x.kind === 'identifier');
}

// ---------- systems and data flow ----------

/** The systems this solution builds: those with new code or configuration. External parties and existing systems are not. */
export function ownSystems(g: Graph): Set<string> {
  // a system is the solution's own when new code or configuration is built in it, or when it is wholly new
  // infrastructure or access set up for the solution (nothing in it is reused or existing)
  const comps = g.kind<ComponentData>('component').filter((c) => c.data?.system && c.data?.changeType !== 'retired');
  const bySystem = new Map<string, ComponentData[]>();
  for (const c of comps) (bySystem.get(c.data.system!) ?? bySystem.set(c.data.system!, []).get(c.data.system!)!).push(c.data);
  const own = new Set<string>();
  for (const [sys, cs] of bySystem) {
    const built = cs.some((c) => (c.type === 'code' || c.type === 'configuration') && c.changeType === 'new');
    const whollyNewPlatform = cs.every((c) => c.changeType === 'new') && cs.some((c) => c.type === 'infrastructure' || c.type === 'access')
      && cs.every((c) => c.type === 'infrastructure' || c.type === 'access');
    if (built || whollyNewPlatform) own.add(sys);
  }
  return own;
}

/** True when an interface end is the solution's own: an own system, or a named part of one ("ENB balancing control"). */
export function isOwnParty(own: Set<string>, party: string): boolean {
  const p = party.replace(/\s*\([^)]*\)\s*$/, '').trim();
  return own.has(p) || [...own].some((o) => new RegExp(`^${o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(p) && !/\bvia\b/i.test(party));
}

/** Parties outside the organisation: interface ends that are not the solution and have nothing built or changed in them. */
export function externalParties(g: Graph): string[] {
  const own = ownSystems(g);
  const comps = g.kind<ComponentData>('component');
  const internalWords = new Set(comps.filter((c) => c.data?.type !== 'interface').flatMap((c) => [...words(c.data?.system)]));
  const parties = [...new Set(g.kind<InterfaceData>('interface').flatMap((i) => [i.data?.source, i.data?.target]).filter(Boolean))] as string[];
  return parties.filter((p) => !own.has(p) && ![...words(p)].some((w) => internalWords.has(w))).map((p) => p.replace(/\s*\(\[?to be confirmed\]?\)/i, ''));
}

const GENERIC = new Set(['layout', 'file', 'feed', 'legacy', 'next', 'generation', 'byte', 'the', 'and', 'of', 'to', 'record', 'records', 'new', 'data', 'format', 'system']);
const words = (s?: string) => new Set((s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2 && !GENERIC.has(w)));
const overlaps = (a?: string, b?: string) => { const wb = words(b); return [...words(a)].some((w) => wb.has(w)); };

/** Mappings that carry a data element, matched on the target field (with its record) or the source field. */
export function mappingsOf(maps: GraphNode<MappingData>[], d: GraphNode<DataElementData>): GraphNode<MappingData>[] {
  const norm = (s?: string) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const name = norm(d.data?.name ?? d.title);
  if (!name) return [];
  const rec = d.data?.record ?? '';
  const aliases = [norm(rec), ...[...rec.matchAll(/\(([^)]+)\)/g)].map((m) => norm(m[1])), norm(rec.replace(/\([^)]*\)/g, ''))].filter(Boolean);
  const fieldMatch = (f?: string) => { const n = norm(f); return n === name || aliases.some((a) => n === a + name); };
  return maps.filter((m) => fieldMatch(m.data?.targetField) || (norm(m.data?.sourceField) === name && !!m.data?.sourceField));
}

/**
 * The real systems a data element comes from and goes to, through the solution's interfaces: the inbound interface
 * that carries its record (or whose source the mapping names), and the outbound interface the mapping's target names
 * (or the one that loads or feeds another system).
 */
/**
 * Outbound interfaces whose own text (or the requirements behind them) says they send person records without naming
 * the fields, such as a report of closed records to an employer: which personal fields they carry is to be confirmed.
 */
export function recordCarriers(g: Graph): GraphNode<InterfaceData>[] {
  const own = ownSystems(g);
  return g.kind<InterfaceData>('interface').filter((i) => own.has(i.data?.source ?? '') && !own.has(i.data?.target ?? '') && !AGGREGATE.test(`${i.title} ${i.data?.format ?? ''}`)
    && /\b(report|send|notify|list|e-?mail)\w*\s+(?:the\s+)?(?:member\s+|subscriber\s+)?records?\b|\b(member|subscriber|patient)s?\b[^.]{0,30}\b(names?|details?|records?|list)\b/i
      .test(`${i.title} ${i.data?.format ?? ''} ${g.in(i.id, 'derives').filter((x) => x.kind === 'requirement').map((x) => (x.data as RequirementData)?.statement ?? '').join(' ')}`));
}

const AGGREGATE = /\b(aggregate\w*|one row per (?!member|provider|person)\w+|counts? (?:per|by)|totals?\b|adequacy extract|no provider-level|no member-level)/i;
/** Lower case, British and American spellings folded (licence, license). */
const norm = (s: string) => s.toLowerCase().replace(/licence/g, 'license');
const splitName = (s: string) => norm(s.replace(/([a-z])([A-Z0-9])/g, '$1 $2')).replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(Boolean);

export function dataFlowOf(g: Graph, d: GraphNode<DataElementData>): { from: GraphNode<InterfaceData>[]; to: GraphNode<InterfaceData>[]; maps: GraphNode<MappingData>[] } {
  const own = ownSystems(g);
  const ifs = g.kind<InterfaceData>('interface');
  const maps = mappingsOf(g.kind<MappingData>('mapping'), d);
  const rec = d.data?.record ?? '';
  const codes = [...rec.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]);
  const recName = rec.replace(/\([^)]*\)/g, '').trim();
  const mentions = (i: GraphNode<InterfaceData>) => {
    const t = `${i.title} ${i.data?.format ?? ''}`;
    return codes.some((c) => new RegExp(`\\b${c}\\b`).test(t)) || (!!recName && new RegExp(`\\b${recName}\\b`, 'i').test(t));
  };
  const inbound = ifs.filter((i) => own.has(i.data?.target) && !own.has(i.data?.source) && !/lookup|enquiry|inquiry/i.test(i.title));
  const outbound = ifs.filter((i) => own.has(i.data?.source) && !own.has(i.data?.target));
  let from = inbound.filter(mentions);
  if (!from.length) from = inbound.filter((i) => maps.some((m) => overlaps(m.data?.sourceSystem, `${i.data?.source} ${i.title}`)));
  if (!from.length && inbound.length === 1) from = inbound;
  // an aggregate extract (counts per county, totals) carries no record-level personal data
  const aggregate = (i: GraphNode<InterfaceData>) => AGGREGATE.test(`${i.title} ${i.data?.format ?? ''}`);
  let to = outbound.filter((i) => !aggregate(i) && maps.some((m) => overlaps(m.data?.targetSystem, `${i.data?.target} ${i.title}`)));
  if (!to.length) to = outbound.filter((i) => !aggregate(i) && /\b(load|feed|api|extract|snapshot)\b/i.test(i.title));
  // interfaces whose own text (or the requirements behind them) says they carry this kind of data
  const kind = personalKind(d);
  const nameWords = splitName(d.data?.name ?? d.title).filter((w) => w.length > 3 && !/^(code|date|number|indicator|line|flag|type)$/.test(w));
  const carries = (i: GraphNode<InterfaceData>) => {
    if (aggregate(i)) return false;
    // the interface's own title and format only: a requirement behind it may mention a field for another reason
    const t = norm(`${i.title} ${i.data?.format ?? ''}`).replace(/e-?mail address(?:es)?/g, 'email');
    if (nameWords.length && nameWords.every((w) => new RegExp(`\\b${w}`).test(t))) return true;
    if (kind === 'contact' && /(?<!e-?mail )\baddress/.test(t) && /address|city|state|zip|postal/i.test(d.data?.name ?? d.title)) return true;
    return false; // record-level data an interface sends without naming its fields: see recordCarriers
  };
  for (const i of outbound) if (!to.includes(i) && carries(i)) to.push(i);
  for (const i of inbound) if (!from.includes(i) && carries(i)) from.push(i);
  return { from, to, maps };
}

// ---------- questions ----------

/** The working position the project data records for a question that is only assumed, and where it is recorded. */
export function questionPosition(g: Graph, q: GraphNode<QuestionData>): { text: string; where: string } | undefined {
  if (questionState(q) !== 'assumed') return undefined;
  const v = assumedValue(q);
  if (v) return { text: v.replace(/\.$/, ''), where: 'recorded when it was accepted' };
  for (const s of g.kind<SectionData>('section')) {
    for (const b of s.data?.body ?? []) {
      if (b.t !== 'table') continue;
      const col = b.columns.findIndex((c) => /position|adopted|assum|decision/i.test(c));
      if (col < 1) continue;
      const row = b.rows.find((r) => (r.cells[0] ?? '').trim() === q.id);
      const cell = row?.cells[col]?.trim();
      if (cell && !/does not (?:state|record|give)|no position|not (?:yet )?(?:stated|recorded|known)|to be confirmed/i.test(cell)) return { text: firstSentences(cell).replace(/\.$/, ''), where: docName(s.data.docType) };
    }
  }
  return undefined;
}

function firstSentences(s: string, max = 220): string {
  const parts = s.split(/(?<=[.!?])\s+/);
  let out = '';
  for (const p of parts) { if (out && (out + ' ' + p).length > max) break; out = out ? `${out} ${p}` : p; }
  return out.length > max ? `${out.slice(0, max - 3).replace(/\s+\S*$/, '')}...` : out;
}

function docName(t: string): string {
  return ({ 'tech-spec': 'the technical specification', hld: 'the high-level design', lld: 'the low-level design' } as Record<string, string>)[t] ?? 'the design documents';
}

/**
 * The one definition of a blocking question, used by every document: it is not answered, and it was raised as
 * blocking, or a must-have requirement raises it, or both sides of a conflict raise it (so answering it settles the conflict).
 */
export function isBlockingQuestion(g: Graph, q: GraphNode<QuestionData>): boolean {
  if (questionState(q) === 'answered') return false;
  if (q.data?.blocking) return true;
  const raisers = g.in<RequirementData>(q.id, 'raises').filter((n) => n.kind === 'requirement');
  if (raisers.some((r) => r.data?.priority === 'must')) return true;
  const ids = new Set(raisers.map((r) => r.id));
  return g.edges.some((e) => e.type === 'conflicts' && ids.has(e.from) && ids.has(e.to));
}

