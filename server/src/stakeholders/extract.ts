// Stakeholder extraction: a deterministic read of the stored (scrubbed) sentences of every uploaded document
// version, plus the roles questions and risks are routed to. No model call; nothing leaves the computer.
//
// Names the scrubber replaced with placeholders ("[NAME-3]") are restored for display only when the same name
// appears unscrubbed somewhere else in the project: each candidate is hashed with the document's own placeholder
// secret and looked up in its placeholder memory, exactly as the scrubber keyed it. The memory holds no raw values,
// so a name that never appears in clear stays withheld.
import { createHmac } from 'node:crypto';
import type { Sentence, Stakeholder, StakeholderMention, StakeholderRegister, StakeholderTie } from '../../../shared/types.ts';
import { normaliseValue, type ScrubMemory } from '../scrub/scrub.ts';

export interface ExtractDoc { id: string; name: string; versions: { version: number; sentences: Sentence[] }[] }
/** A name read from a document before it was scrubbed (see capture.ts), as stored in the local capture table. */
export interface CapturedName { docId: string; version: number; sentenceId: string; idx: number; name: string; role?: string; organisation?: string; source: string }
export interface ExtractInput {
  docs: ExtractDoc[];
  /** Names captured at intake from the unscrubbed text. They restore placeholders and add people the scrubbed text hides. */
  captured?: CapturedName[];
  /** Documents whose names were read before scrubbing, including those where no names were found. */
  readDocs?: string[];
  /** Placeholder memory per document id, as saved at intake. */
  memory: Record<string, ScrubMemory | undefined>;
  questions?: { id: string; addressedTo: string; question: string }[];
  risks?: { id: string; owner: string; title: string }[];
  actors?: { id: string; actor: string; title: string }[];
}

// ---------------------------------------------------------------- words

const ROLE_WORDS = /\b(?:manager|lead|leader|director|officer|owner|sponsor|analyst|architect|developer|engineer|administrator|admin|coordinator|specialist|controller|president|vp|head|chief|representative|consultant|tester|auditor|steward|supervisor|clerk|advisor|adviser|counsel|executive|accountant|scientist|designer|facilitator|secretary|chair|champion|liaison|planner|programmer|dba|reviewer|approver|author|scrum master|product owner|business analyst)\b/i;
/** Title Case words that are never part of a person's name in these documents. */
const NOT_NAME = new Set(['business', 'operations', 'operation', 'enrollment', 'enrolment', 'data', 'systems', 'system', 'services', 'service', 'member', 'program', 'programme', 'project', 'platform', 'information', 'security', 'quality', 'assurance', 'integration', 'claims', 'finance', 'core', 'network', 'provider', 'support', 'identity', 'management', 'government', 'programs', 'technical', 'senior', 'junior', 'executive', 'vice', 'president', 'director', 'manager', 'lead', 'officer', 'owner', 'analyst', 'architect', 'sponsor', 'team', 'group', 'department', 'office', 'health', 'plan', 'file', 'files', 'feed', 'version', 'document', 'control', 'revision', 'history', 'approvals', 'approval', 'approved', 'pending', 'reviewed', 'summary', 'changes', 'date', 'role', 'name', 'decision', 'interest', 'responsibility', 'stakeholders', 'attendees', 'apologies', 'purpose', 'discussion', 'actions', 'action', 'items', 'due', 'eastern', 'time', 'conference', 'room', 'video', 'call', 'notes', 'meeting', 'kickoff', 'delivery', 'requirements', 'requirement', 'functional', 'specification', 'the', 'and', 'of', 'for', 'to', 'in', 'on', 'with', 'by', 'at', 'is', 'not', 'no', 'yes', 'test', 'testing', 'user', 'acceptance', 'release', 'design', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'first', 'draft', 'baseline', 'issued', 'added', 'internal', 'classification', 'confidential', 'appendix', 'section', 'table', 'figure', 'open', 'questions', 'question', 'risk', 'risks', 'assumptions', 'scope', 'background', 'glossary', 'error', 'code', 'codes', 'layout', 'field', 'fields', 'record', 'records', 'portal', 'report', 'reports', 'daily', 'weekly', 'monthly', 'nightly', 'federal', 'agency', 'county', 'state', 'national', 'veterans', 'care', 'dental', 'community', 'administrators', 'directory', 'relations', 'credentialing', 'encounter', 'extract', 'outbound', 'inbound', 'modernization', 'modernisation', 'intake', 'eligibility', 'exchange', 'hub', 'account', 'accounts', 'controller', 'compliance', 'privacy', 'legal', 'human', 'resources', 'it', 'qa', 'uat', 'sit']);
const PERSON_LABELS = /^(?:facilitator|chair|chaired by|note ?taker|notes? taken by|minutes by|prepared by|written by|author|authors|reviewed by|reviewer|approved by|approver|signed(?: off)? by|owner|business owner|product owner|sponsor|executive sponsor|apologies|absent|attendees|present|participants|distribution|cc|contact|requested by|raised by|assigned to|accountable|responsible)\b/i;
const PERSON_LABEL_ANY = /(?<![A-Za-z])((?:Facilitator|Chair|Chaired by|Note ?taker|Notes? taken by|Minutes by|Prepared by|Written by|Authors?|Reviewed by|Reviewer|Approved by|Approver|Signed(?: off)? by|(?:Business |Product |Executive )?(?:Owner|Sponsor)|Apologies|Absent|Attendees|Present|Participants|Distribution|Requested by|Raised by|Assigned to)(?:,\s*[A-Z][A-Za-z&' -]{0,40}?)?):\s/g;
const LABEL_SOURCE: [RegExp, string][] = [
  [/^(?:attendees|present|participants)/i, 'Attendees'], [/^(?:apologies|absent)/i, 'Apologies'], [/^(?:distribution|cc)/i, 'Distribution list'],
  [/^(?:prepared|written|author)/i, 'Prepared by'], [/^(?:approved|approver|signed)/i, 'Approved by'], [/^(?:reviewed|reviewer)/i, 'Reviewed by'],
  [/sponsor/i, 'Sponsor'], [/owner/i, 'Owner'], [/^(?:facilitator|chair)/i, 'Facilitator'], [/^(?:note|minutes)/i, 'Note taker'],
];

const NAME_HEADER = /^(?:(?:full |person(?:'s)? |contact |team member |stakeholder )?name|names|person|people|member|author|authors|prepared by|written by|reviewer|reviewed by|approver|approved by|signed by|signatory|owner|action owner|assigned to|attendee|attendees|contact|responsible person|accountable person|sponsor)$/i;
const ROLE_HEADER = /^(?:role|roles|title|job title|position|designation|function|responsibility|responsibilities|stakeholder role|role in project|project role)$/i;
const ORG_HEADER = /^(?:organi[sz]ation|org|team|department|dept|business unit|company|agency|group|area|unit)$/i;
const DECISION_HEADER = /^(?:decision|sign-?off|approval|approved|signature|outcome)$/i;
const ID_HEADER = /^(?:id|ref|reference|no\.?|number|req id|requirement id|br id|fr id)$/i;
const WORK_HEADER = /^(?:requirement|requirements|field|nextgen field|legacy field|deliverable|component|item|area|activity|work)$/i;
const DATE_HEADER = /^(?:date|signed|date signed|approved on)$/i;
const ACTION_HEADER = /^(?:action|actions|action item|task|item|description)$/i;
const NOTE_HEADER = /^(?:interest|interests|interest and responsibility|responsibility|responsibilities|summary of changes|notes?|comments?|involvement|raci)$/i;

const NAME_WORD = String.raw`[A-Z][a-z]+(?:['’-][A-Z]?[a-z]+)?`;
const NAME_RE = new RegExp(String.raw`^(?:${NAME_WORD}|[A-Z]\.)(?:\s+[A-Z]\.)?(?:\s+${NAME_WORD}){1,2}$`);

export function isPersonName(s: string): boolean {
  const v = s.trim();
  if (!NAME_RE.test(v)) return false;
  const words = v.split(/\s+/);
  return !words.some((w) => NOT_NAME.has(w.toLowerCase().replace(/[.'’]/g, '')));
}
export function isRole(s: string): boolean { return ROLE_WORDS.test(s) && s.split(/\s+/).length <= 9; }

const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, '').trim();
/** Lower case, no punctuation, no leading "the": the merge key for names and roles. */
export const keyOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(?:the|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();

/** Split "Program Director, VCDP Operations" into a role and an organisation. */
function splitRole(s: string): { role?: string; organisation?: string } {
  const v = clean(s.replace(/\((?:by video|by phone|remote|dial-?in|part|first \d+ minutes only|[^)]*\bonly)\)/gi, ''));
  if (!v) return {};
  const paren = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(v);
  const base = paren ? paren[1] : v;
  const i = base.indexOf(',');
  if (i < 0) return { role: clean(base), organisation: paren && /^[A-Z]/.test(paren[2]) ? clean(paren[2]) : undefined };
  const role = clean(base.slice(0, i)); const rest = clean(base.slice(i + 1));
  return { role, organisation: /^[A-Z]/.test(rest) ? rest : undefined };
}

/** Split on commas that are not inside parentheses. */
function topLevelSplit(s: string, sep = /[,;]/): string[] {
  const out: string[] = []; let depth = 0; let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && sep.test(ch)) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map(clean).filter(Boolean);
}

/** "Header: value; Header: value" as stored for table rows (and for PDF tables read as prose). */
function rowCells(s: Sentence): { headers: string[]; cells: string[] } | undefined {
  if (s.table) return { headers: s.table.headers.map((h) => h.trim()), cells: s.table.cells };
  const parts = s.text.split(/;\s+(?=[A-Z][A-Za-z ./'-]{0,40}:\s)/);
  if (parts.length < 2) return undefined;
  const headers: string[] = []; const cells: string[] = [];
  for (const p of parts) {
    const m = /^([A-Z][A-Za-z ./'-]{0,40}):\s*(.*)$/.exec(p.trim());
    if (!m) return undefined;
    headers.push(m[1].trim()); cells.push(m[2].trim());
  }
  return { headers, cells };
}

// ---------------------------------------------------------------- raw findings

interface Finding {
  name?: string; withheld?: { docId: string; placeholder: string };
  role?: string; organisation?: string;
  mention: Omit<StakeholderMention, 'sentence'> & { sentence: Sentence };
  ties: StakeholderTie[];
}

/** Read "Name, Role" or "Name (Role, Organisation)" or a bare role. */
function person(value: string, fallbackOrg?: string): { name?: string; role?: string; organisation?: string; placeholder?: string } | undefined {
  const v = clean(value);
  if (!v || /^(?:n\/?a|none|tbd|tbc|to be confirmed|-|—)$/i.test(v)) return undefined;
  // "[NAME-3]" (profile 1) or "[Staff: Enrollment Operations Manager]" (profile 2, see scrub/scrub.ts)
  const ph = /^(\[(?:NAME-\d+|Staff: [^\]]{1,80})\])(?:\s*[,(]\s*(.*?)\)?)?$/.exec(v);
  if (ph) { const r = ph[2] ? splitRole(ph[2]) : {}; return { placeholder: ph[1], ...r, organisation: r.organisation ?? fallbackOrg }; }
  const paren = /^(.+?)\s*\((.+)\)$/.exec(v);
  if (paren && isPersonName(paren[1])) { const r = splitRole(paren[2]); return { name: clean(paren[1]), role: r.role, organisation: r.organisation ?? fallbackOrg }; }
  const comma = v.indexOf(',');
  if (comma > 0 && isPersonName(v.slice(0, comma))) { const r = splitRole(v.slice(comma + 1)); return { name: clean(v.slice(0, comma)), ...r, organisation: r.organisation ?? fallbackOrg }; }
  if (isPersonName(v)) return { name: v, organisation: fallbackOrg };
  if (isRole(v)) { const r = splitRole(v); return { ...r, organisation: r.organisation ?? fallbackOrg }; }
  return undefined;
}

function tableSource(s: Sentence, headers: string[]): string {
  const sec = s.sectionPath.join(' / ').toLowerCase();
  const h = headers.map((x) => x.toLowerCase());
  if (h.some((x) => DECISION_HEADER.test(x)) || (/approv|sign-?off/.test(sec) && h.some((x) => /^(?:status|date)$/.test(x)))) return 'Sign-off table';
  if (h.includes('version') || /revision|document control|change history/.test(sec)) return 'Revision history';
  if (/distribution/.test(sec)) return 'Distribution list';
  if (/raci/.test(sec) || h.some((x) => /^(?:r|a|c|i|responsible|accountable|consulted|informed)$/.test(x))) return 'RACI table';
  if (h.some((x) => ACTION_HEADER.test(x)) || /action/.test(sec)) return 'Action items';
  if (/stakeholder/.test(sec)) return 'Stakeholder table';
  if (h.some((x) => /^owner$|owner$/.test(x))) return 'Owner column';
  return 'Table';
}

function fromTable(s: Sentence, doc: ExtractDoc, version: number): Finding[] {
  const row = rowCells(s);
  if (!row) return [];
  const { headers, cells } = row;
  const idx = (re: RegExp) => headers.findIndex((h) => re.test(h));
  const nameCols = headers.map((h, i) => (NAME_HEADER.test(h) ? i : -1)).filter((i) => i >= 0);
  const roleCol = idx(ROLE_HEADER); const orgCol = idx(ORG_HEADER);
  if (!nameCols.length && roleCol < 0) return [];
  const source = tableSource(s, headers);
  const decision = idx(DECISION_HEADER); const date = idx(DATE_HEADER); const action = idx(ACTION_HEADER);
  const ties: StakeholderTie[] = [];
  if (decision >= 0 && cells[decision]?.trim()) ties.push({ kind: 'approval', text: `${clean(cells[decision])}: ${doc.name}${date >= 0 && cells[date]?.trim() ? `, ${clean(cells[date])}` : ''}` });
  if (action >= 0 && cells[action]?.trim() && source === 'Action items') ties.push({ kind: 'action', text: clean(cells[action]) });
  const idCol = idx(ID_HEADER); const work = idx(WORK_HEADER);
  if (source === 'Owner column' && work >= 0 && cells[work]?.trim()) ties.push({ kind: 'requirement', id: idCol >= 0 ? clean(cells[idCol]) || undefined : undefined, text: `Owner: ${clean(cells[work])}` });
  const roleCell = roleCol >= 0 ? splitRole(cells[roleCol] ?? '') : {};
  const org = orgCol >= 0 ? clean(cells[orgCol] ?? '') || undefined : undefined;
  const mention = { docId: doc.id, docName: doc.name, version, sentenceId: s.id, idx: s.idx, source, sentence: s };
  const out: Finding[] = [];
  for (const c of nameCols.length ? nameCols : [-1]) {
    const p = c >= 0 ? person(cells[c] ?? '', org) : undefined;
    const role = p?.role ?? roleCell.role;
    const organisation = p?.organisation ?? roleCell.organisation ?? org;
    if (!p && !role) continue;
    if (p?.placeholder) out.push({ withheld: { docId: doc.id, placeholder: p.placeholder }, role, organisation, mention, ties });
    else if (p?.name) out.push({ name: p.name, role, organisation, mention, ties });
    else if (role && isRole(role)) out.push({ role, organisation, mention, ties });
  }
  return out;
}

/** "Facilitator: Jordan Pike, Senior Business Analyst Note taker: Marisol Venn, QA Lead" and similar lines. */
function fromLabels(s: Sentence, doc: ExtractDoc, version: number): Finding[] {
  if (s.table) return [];
  const text = s.text;
  type Label = { index: number; length: number; label: string };
  const generic: Label[] = [...text.matchAll(/(?:^|(?<=[\s.)]))([A-Z][a-z]+(?:[ ,]+[A-Za-z][a-z]*){0,3}):\s/g)].map((m) => ({ index: m.index!, length: m[0].length, label: m[1] }));
  // person labels found anywhere, so one that follows a role ("..., Senior Business Analyst Note taker: ...") or names
  // an organisation in capitals ("Attendees, NVCA:") is not swallowed by the generic label pattern
  const specific: Label[] = [...text.matchAll(PERSON_LABEL_ANY)].map((m) => ({ index: m.index!, length: m[0].length, label: m[1] }));
  const labels = [...specific, ...generic.filter((g) => !specific.some((p) => g.index < p.index + p.length && p.index < g.index + g.length))]
    .sort((a, b) => a.index - b.index);
  const out: Finding[] = [];
  labels.forEach((m, k) => {
    const label = m.label;
    if (!PERSON_LABELS.test(label)) return;
    const start = m.index + m.length;
    const end = k + 1 < labels.length ? labels[k + 1].index : text.length;
    const value = text.slice(start, end);
    const org = /^(?:attendees|present|participants|apologies),\s*(.+)$/i.exec(label)?.[1];
    const source = LABEL_SOURCE.find(([re]) => re.test(label))?.[1] ?? 'Named in the text';
    const mention = { docId: doc.id, docName: doc.name, version, sentenceId: s.id, idx: s.idx, source, sentence: s };
    const list = /^(?:attendees|present|participants|apologies|absent|distribution|cc)/i.test(label) ? topLevelSplit(value) : [value];
    for (const item of list) {
      const p = person(item, org ? clean(org) : undefined);
      if (!p) continue;
      if (p.placeholder) out.push({ withheld: { docId: doc.id, placeholder: p.placeholder }, role: p.role, organisation: p.organisation, mention, ties: [] });
      else if (p.name) out.push({ name: p.name, role: p.role, organisation: p.organisation, mention, ties: [] });
      else if (p.role) out.push({ role: p.role, organisation: p.organisation, mention, ties: [] });
    }
  });
  return out;
}

/** List items under an "Attendees", "Distribution" or "Stakeholders" heading. */
function fromList(s: Sentence, doc: ExtractDoc, version: number): Finding[] {
  if (s.kind !== 'list-item') return [];
  const heading = s.sectionPath[s.sectionPath.length - 1] ?? '';
  const m = /^(attendees|present|participants|apologies|distribution(?: list)?|stakeholders|sign-?off|approvers|reviewers)\b/i.exec(heading.trim());
  if (!m) return [];
  const source = LABEL_SOURCE.find(([re]) => re.test(m[1]))?.[1] ?? (/stakeholder/i.test(m[1]) ? 'Stakeholder list' : 'Sign-off list');
  const p = person(s.text);
  if (!p) return [];
  const mention = { docId: doc.id, docName: doc.name, version, sentenceId: s.id, idx: s.idx, source, sentence: s };
  if (p.placeholder) return [{ withheld: { docId: doc.id, placeholder: p.placeholder }, role: p.role, organisation: p.organisation, mention, ties: [] }];
  return [{ name: p.name, role: p.role, organisation: p.organisation, mention, ties: [] }];
}

// ---------------------------------------------------------------- restoring names

function candidates(docs: ExtractDoc[]): Set<string> {
  const out = new Set<string>();
  const re = new RegExp(String.raw`(?:${NAME_WORD}|[A-Z]\.)(?:\s+[A-Z]\.)?(?:\s+${NAME_WORD}){1,2}`, 'g');
  for (const d of docs) for (const v of d.versions) for (const s of v.sentences) {
    const texts = s.table ? s.table.cells : [s.text];
    for (const t of texts) for (const m of t.matchAll(re)) {
      const words = m[0].split(/\s+/);
      for (let i = 0; i < words.length; i++) for (let j = i + 2; j <= words.length; j++) {
        const c = words.slice(i, j).join(' ');
        if (isPersonName(c)) out.add(c);
      }
    }
  }
  return out;
}

function restorer(docs: ExtractDoc[], memory: ExtractInput['memory'], extra: string[] = []): (docId: string, placeholder: string) => string | undefined {
  const names = [...new Set([...extra, ...candidates(docs)])];
  const cache = new Map<string, Map<string, string>>();
  return (docId, placeholder) => {
    const mem = memory[docId];
    if (!mem) return undefined;
    let map = cache.get(docId);
    if (!map) {
      map = new Map();
      const want = new Map(Object.entries(mem.entries).filter(([, p]) => p.startsWith('[NAME-')));
      for (const n of names) {
        const key = createHmac('sha256', mem.secret).update(`name:${normaliseValue('name', n)}`).digest('hex');
        const p = want.get(key);
        if (p && !map.has(p)) map.set(p, n);
      }
      cache.set(docId, map);
    }
    return map.get(placeholder);
  };
}

// ---------------------------------------------------------------- merging

interface Entry { name?: string; status: Stakeholder['nameStatus']; roles: Map<string, string>; orgs: Map<string, string>; mentions: Finding['mention'][]; ties: StakeholderTie[] }

const surname = (n: string) => keyOf(n).split(' ').pop()!;
const initial = (n: string) => keyOf(n)[0];
const isInitialForm = (n: string) => /^[A-Z]\.\s/.test(n.trim());

export function extractStakeholders(input: ExtractInput): StakeholderRegister {
  const captured = input.captured ?? [];
  const restore = restorer(input.docs, input.memory, captured.map((c) => c.name));
  const findings: Finding[] = [];
  for (const d of input.docs) for (const v of d.versions) for (const s of v.sentences) {
    if (s.kind === 'heading') continue;
    const row = s.table || /^[A-Z][A-Za-z ./'-]{0,40}:\s[^;]*;\s+[A-Z][A-Za-z ./'-]{0,40}:\s/.test(s.text);
    findings.push(...(row ? fromTable(s, d, v.version) : []), ...(row ? [] : fromLabels(s, d, v.version)), ...fromList(s, d, v.version));
  }
  let restored = 0;
  const restoredKeys = new Set<string>();
  for (const f of findings) {
    if (!f.withheld) continue;
    const n = restore(f.withheld.docId, f.withheld.placeholder);
    if (n) { f.name = n; const k = `${f.withheld.docId}:${f.withheld.placeholder}`; if (!restoredKeys.has(k)) { restoredKeys.add(k); restored++; } f.withheld = undefined; }
  }
  // names captured before scrubbing: a withheld finding on the same sentence and role takes the name; a captured name
  // the scrubbed text gives no finding for is added on its own, pointing at the stored (scrubbed) sentence
  if (captured.length) {
    const sentenceById = new Map<string, { s: Sentence; d: ExtractDoc; version: number }>();
    for (const d of input.docs) for (const v of d.versions) for (const s of v.sentences) sentenceById.set(s.id, { s, d, version: v.version });
    const roleMatch = (a?: string, b?: string) => !a || !b || keyOf(a) === keyOf(b) || keyOf(a).includes(keyOf(b)) || keyOf(b).includes(keyOf(a));
    const used = new Set<CapturedName>();
    for (const f of findings) {
      if (!f.withheld) continue;
      const here = captured.filter((c) => c.sentenceId === f.mention.sentenceId && !used.has(c));
      const c = here.length === 1 ? here[0] : here.find((x) => x.role && f.role && roleMatch(x.role, f.role));
      if (!c) continue;
      used.add(c); f.name = c.name; f.role ??= c.role; f.organisation ??= c.organisation; f.withheld = undefined;
    }
    for (const c of captured) {
      if (used.has(c)) continue;
      if (findings.some((f) => f.name && keyOf(f.name) === keyOf(c.name) && f.mention.sentenceId === c.sentenceId)) continue;
      const at = sentenceById.get(c.sentenceId);
      if (!at) continue;
      findings.push({ name: c.name, role: c.role, organisation: c.organisation, ties: [],
        mention: { docId: at.d.id, docName: at.d.name, version: at.version, sentenceId: c.sentenceId, idx: c.idx, source: c.source, sentence: at.s } });
    }
  }

  const entries: Entry[] = [];
  const byName = new Map<string, Entry>();
  const add = (e: Entry, f: Finding) => {
    if (f.role) e.roles.set(keyOf(f.role), e.roles.get(keyOf(f.role)) ?? f.role);
    if (f.organisation) e.orgs.set(keyOf(f.organisation), e.orgs.get(keyOf(f.organisation)) ?? f.organisation);
    e.mentions.push(f.mention);
    e.ties.push(...f.ties);
  };
  const fresh = (status: Entry['status'], name?: string): Entry => { const e: Entry = { name, status, roles: new Map(), orgs: new Map(), mentions: [], ties: [] }; entries.push(e); return e; };

  // 1. named people, full names first so "D. Whitfield" can join "Dana Whitfield"
  const named = findings.filter((f) => f.name).sort((a, b) => Number(isInitialForm(a.name!)) - Number(isInitialForm(b.name!)));
  for (const f of named) {
    const k = keyOf(f.name!);
    let e = byName.get(k);
    if (!e && isInitialForm(f.name!)) {
      e = entries.find((x) => x.status === 'named' && x.name && !isInitialForm(x.name) && surname(x.name) === surname(f.name!) && initial(x.name) === initial(f.name!)
        && (!f.role || x.roles.has(keyOf(f.role))) && (!f.organisation || !x.orgs.size || x.orgs.has(keyOf(f.organisation))));
    }
    if (!e) { e = fresh('named', f.name); byName.set(k, e); }
    add(e, f);
  }
  const personWithRole = (role: string, org?: string) => entries.find((x) => x.status === 'named' && x.roles.has(keyOf(role)) && (!org || !x.orgs.size || x.orgs.has(keyOf(org))));

  // 2. people whose name stayed withheld: one entry per role, or the named person who holds that role
  const withheldByRole = new Map<string, Entry>();
  for (const f of findings.filter((x) => x.withheld)) {
    const rk = f.role ? keyOf(f.role) : `${f.withheld!.docId}:${f.withheld!.placeholder}`;
    const e = (f.role && personWithRole(f.role, f.organisation)) || withheldByRole.get(rk) || withheldByRole.set(rk, fresh('withheld')).get(rk)!;
    add(e, f);
  }

  // 3. roles named without a person
  const roleOnly = new Map<string, Entry>();
  const roleEntry = (role: string, organisation?: string): Entry => {
    const rk = keyOf(role);
    const holder = personWithRole(role, organisation) ?? [...withheldByRole.values()].find((x) => x.roles.has(rk));
    if (holder) return holder;
    const fuzzy = entries.find((x) => x.status !== 'none' && [...x.roles.keys()].some((r) => r.split(' ').length >= 2 && rk.split(' ').length >= 2 && (r.includes(rk) || rk.includes(r))));
    if (fuzzy) return fuzzy;
    return roleOnly.get(rk) ?? roleOnly.set(rk, fresh('none')).get(rk)!;
  };
  for (const f of findings.filter((x) => !x.name && !x.withheld && x.role)) add(roleEntry(f.role!, f.organisation), f);

  // 4. what the project ties to each role: questions routed to it, risks it owns, requirements it acts in
  const tie = (role: string, t: StakeholderTie) => {
    const r = splitRole(clean(role.replace(/^(?:the|a|an)\s+/i, ''))).role ?? '';
    if (!r || !isRole(r)) return;
    const e = roleEntry(r);
    if (e.status === 'none' && !e.roles.size) e.roles.set(keyOf(r), r);
    if (!e.ties.some((x) => x.kind === t.kind && x.id === t.id)) e.ties.push(t);
  };
  for (const q of input.questions ?? []) if (q.addressedTo) tie(q.addressedTo, { kind: 'question', id: q.id, text: q.question });
  for (const r of input.risks ?? []) if (r.owner) tie(r.owner, { kind: 'risk', id: r.id, text: r.title });
  for (const a of input.actors ?? []) if (a.actor) tie(a.actor, { kind: 'requirement', id: a.id, text: a.title });

  const stakeholders: Stakeholder[] = entries.filter((e) => e.mentions.length || e.ties.length).map((e, i) => {
    // a sentence repeated in a later version of the same document counts once; keep the latest version's copy
    const latest = new Map<string, Finding['mention']>();
    for (const m of e.mentions) {
      const k = `${m.docId}:${keyOf(m.sentence.text)}`;
      const prev = latest.get(k);
      if (!prev || m.version > prev.version) latest.set(k, m);
    }
    const mentions = [...latest.values()].sort((a, b) => a.docName.localeCompare(b.docName) || a.idx - b.idx);
    const ties: StakeholderTie[] = [];
    for (const t of e.ties) if (!ties.some((x) => x.kind === t.kind && x.text === t.text && x.id === t.id)) ties.push(t);
    const roles = [...e.roles.values()];
    return {
      key: `SH-${i + 1}`, name: e.name, nameStatus: e.status,
      role: roles.sort((a, b) => b.length - a.length)[0], organisation: [...e.orgs.values()][0],
      mentions, places: mentions.length, documents: [...new Set(mentions.map((m) => m.docName))], ties,
    };
  });
  const rank = { named: 0, withheld: 1, none: 2 };
  stakeholders.sort((a, b) => rank[a.nameStatus] - rank[b.nameStatus] || b.places - a.places || (a.name ?? a.role ?? '').localeCompare(b.name ?? b.role ?? ''));
  stakeholders.forEach((s, i) => { s.key = `SH-${i + 1}`; });
  const readDocs = [...new Set([...(input.readDocs ?? []), ...captured.map((c) => c.docId)])];
  return { stakeholders, documents: input.docs.map((d) => ({ id: d.id, name: d.name })), restored, readDocs };
}

