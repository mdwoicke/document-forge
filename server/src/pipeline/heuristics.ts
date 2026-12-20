// Rule-based fallback for every model task. Used when no model is reachable (or the mock has no
// recording) and the caller allowed it. Everything it makes is stored with origin "heuristic" and
// confidence low. It is deliberately simple: modal verbs, keywords, numbers and templates.
import type { ExtractInput, ExtractOutput } from './stages/extract.ts';
import type { QualityInput, QualityOutput } from './stages/quality.ts';
import type { DesignInput, DesignOutput } from './stages/design.ts';
import type { BacklogInput, BacklogOutput } from './stages/backlog.ts';
import type { TestsInput, TestsOutput } from './stages/tests.ts';
import type { TechspecInput, TechspecOutput } from './stages/techspec.ts';
import type { RequirementType, Moscow } from '../../../shared/types.ts';
import { similarity } from './common.ts';

// ---------- extraction ----------
const MODAL = /\b(shall not|must not|will not|shall|must|will|should|may|is required to|are required to)\b/i;

export function priorityFromModal(text: string): Moscow {
  const t = text.toLowerCase();
  if (/\b(out of scope|not required|will not be (delivered|built|supported))\b/.test(t)) return 'wont';
  if (/\b(shall|must|is required to|are required to|will)\b/.test(t)) return 'must';
  if (/\bshould\b/.test(t)) return 'should';
  if (/\b(may|can|optionally)\b/.test(t)) return 'could';
  return 'should';
}

export function typeFromKeywords(text: string): RequirementType {
  const t = text.toLowerCase();
  if (/\bassum(e|ed|ption)\b/.test(t)) return 'assumption';
  if (/\b(error|reject|exception|fail(s|ed|ure)?|invalid|retry)\b/.test(t)) return 'error-handling';
  if (/\b(within|hours?|minutes?|seconds?|business days?|availability|available|uptime|performance|throughput|encrypt\w*|secur\w*|retain|retention|purge|volume|concurrent|audit log)\b/.test(t)) return 'non-functional';
  if (/\b(field|format|length|digits?|characters?|ccyymmdd|yyyymmdd|numeric|alphanumeric|allowed values?|valid values?|code set)\b/.test(t)) return 'data-element';
  if (/\b(file|feed|interface|transmit|sftp|api|send|receive|acknowledg\w*|extract)\b/.test(t)) return 'interface';
  if (/\b(only if|if the|when the|eligible|eligibility rule|calculate|must be (greater|less)|unless)\b/.test(t)) return 'business-rule';
  if (/\b(must use|limited to|no later than|regulat\w*|comply|compliance)\b/.test(t)) return 'constraint';
  return 'functional';
}

function capabilityFromPath(path: string[]): string | null {
  for (let i = path.length - 1; i >= 0; i--) {
    const m = /^\s*(\d+(?:\.\d+)*)\.?\s/.exec(path[i] + ' ');
    if (m) return m[1];
  }
  return null;
}

const SOURCE_REF = /\b([A-Z]{2,5}[- ]?\d{1,4}(?:\.\d+)*)\b/;

function splitCompound(actor: string, modal: string, rest: string): string[] {
  // "process X and shall send Y" -> two obligations; "validate and load the file" -> two obligations.
  const explicit = rest.split(/\s*,?\s+and\s+(?:shall|must|will|should)\s+/i);
  if (explicit.length > 1) return explicit.map((p) => `${actor} ${modal} ${p.trim()}`);
  const m = /^(\w+)\s+and\s+(\w+)\s+(.*)$/i.exec(rest.trim());
  if (m && /^(validate|load|receive|send|store|transform|reject|log|report|create|update|delete|archive|notify|apply|process)$/i.test(m[1])
    && /^(validate|load|receive|send|store|transform|reject|log|report|create|update|delete|archive|notify|apply|process)$/i.test(m[2])) {
    return [`${actor} ${modal} ${m[1]} ${m[3]}`, `${actor} ${modal} ${m[2]} ${m[3]}`];
  }
  return [`${actor} ${modal} ${rest.trim()}`];
}

function finishSentence(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return /[.!?]$/.test(t) ? t : t + '.';
}

export function heuristicExtract(input: ExtractInput): ExtractOutput {
  const out: ExtractOutput['requirements'] = [];
  for (const { label, sentence } of input.lines) {
    if (sentence.kind === 'heading') continue;
    const capFromPath = capabilityFromPath(sentence.sectionPath);
    if (sentence.table && sentence.table.headers.length) {
      const h = sentence.table.headers.map((x) => x.toLowerCase());
      const col = (re: RegExp) => { const i = h.findIndex((x) => re.test(x)); return i >= 0 ? (sentence.table!.cells[i] ?? '').trim() : ''; };
      const reqText = col(/requirement|description|rule|statement/);
      if (!reqText) continue;
      const pr = col(/priority|moscow/).toLowerCase();
      const priority: Moscow = /must|high|m\b/.test(pr) ? 'must' : /should|medium|s\b/.test(pr) ? 'should' : /could|low|c\b/.test(pr) ? 'could' : /won|w\b/.test(pr) ? 'wont' : priorityFromModal(reqText);
      out.push({
        statement: finishSentence(reqText), type: typeFromKeywords(reqText), priority,
        capabilityRef: col(/capab/) || capFromPath, sourceRef: col(/^(id|ref|req|#|req id|requirement id)$/) || null,
        actor: null, cites: [label], confidence: 'low',
      });
      continue;
    }
    const text = sentence.text.trim();
    const m = MODAL.exec(text);
    if (!m) continue;
    let actor = text.slice(0, m.index).trim().replace(/^[-*\d.)\s]+/, '');
    const ref = SOURCE_REF.exec(actor);
    let sourceRef: string | null = null;
    if (ref && actor.startsWith(ref[1])) { sourceRef = ref[1].replace(' ', '-'); actor = actor.slice(ref[1].length).replace(/^[\s:.-]+/, ''); }
    const rest = text.slice(m.index + m[0].length).replace(/[.;]\s*$/, '');
    if (!rest || rest.split(' ').length < 2) continue;
    const modal = m[1].toLowerCase();
    const parts = splitCompound(actor || 'The system', modal, rest);
    for (const p of parts) {
      out.push({
        statement: finishSentence(p.charAt(0).toUpperCase() + p.slice(1)), type: typeFromKeywords(p), priority: priorityFromModal(modal + ' ' + p),
        capabilityRef: capFromPath, sourceRef, actor: actor || null, cites: [label], confidence: 'low',
      });
    }
  }
  return { requirements: out };
}

// ---------- quality ----------
export const VAGUE_WORDS = [
  'appropriate', 'appropriately', 'timely', 'in a timely manner', 'user-friendly', 'user friendly', 'as needed', 'as required', 'promptly',
  'robust', 'adequate', 'minimal', 'fast', 'quickly', 'efficient', 'efficiently', 'periodically', 'regularly', 'etc', 'and/or', 'reasonable',
  'sufficient', 'flexible', 'easy', 'simple', 'seamless', 'as soon as possible', 'normally', 'typically', 'where possible', 'if possible',
];
export function vagueWordsIn(text: string): string[] {
  const t = ` ${text.toLowerCase()} `;
  return VAGUE_WORDS.filter((w) => t.includes(` ${w} `) || t.includes(` ${w}.`) || t.includes(` ${w},`));
}
const MEASURABLE = /(\d|\bwithin\b|\bpercent\b|%|\bexactly\b|\bonly\b|\bone of\b|\bccyymmdd\b|\bdigits?\b|\bcharacters?\b|\breject\b|\bnot exceed\b)/i;

const GAP_CHECKS: { topic: QualityOutput['gaps'][number]['topic']; present: RegExp; question: string; role: string; why: string; blocking: boolean }[] = [
  { topic: 'volumes', present: /\b(volume|records per|file size|\d[\d,]* (records|members|rows)|peak)\b/i, question: 'How many records does a typical file contain, and what is the largest file expected?', role: 'Integration Analyst', why: 'Volumes drive the load design and the performance tests.', blocking: false },
  { topic: 'sla', present: /\b(within|business days?|hours?|sla|service level|deadline)\b/i, question: 'How long may processing take from receipt of a file to completion?', role: 'Operations Lead', why: 'Without a processing deadline the schedule, alerting and performance tests are guesswork.', blocking: true },
  { topic: 'retention', present: /\b(retain|retention|purge|archive|keep .* for)\b/i, question: 'How long must received files, rejects and logs be kept, and when are they purged?', role: 'Records Manager', why: 'Retention affects storage design and compliance.', blocking: false },
  { topic: 'security', present: /\b(encrypt\w*|secure|security|access control|pii|phi|mask\w*|privacy)\b/i, question: 'What encryption, access control and masking rules apply to the files and the data in them?', role: 'Information Security Officer', why: 'The files carry personal data; security controls must be designed in, not added later.', blocking: true },
  { topic: 'error-thresholds', present: /\b(threshold|percent|%|error rate|reject the (whole|entire) file)\b/i, question: 'Above what share of rejected records should a whole file be rejected?', role: 'Operations Lead', why: 'A corrupt file could otherwise overwrite many valid records.', blocking: false },
  { topic: 'file-naming', present: /\b(naming convention|file name|filename|named)\b/i, question: 'What naming convention must inbound and outbound files follow?', role: 'Integration Analyst', why: 'The intake job and the acknowledgement depend on recognising files by name.', blocking: false },
  { topic: 'schedule', present: /\b(daily|weekly|monthly|schedule|cut-?off|nightly|each (day|week|month))\b/i, question: 'When are files sent, and what is the daily cut-off time?', role: 'Operations Lead', why: 'The job schedule and the late-file alerts depend on it.', blocking: false },
  { topic: 'reconciliation', present: /\b(reconcil\w*|control total|record count|trailer|balanc\w*)\b/i, question: 'How are record counts or control totals reconciled between sender and receiver?', role: 'Operations Lead', why: 'Without reconciliation, lost or duplicated records go unnoticed.', blocking: false },
];

export function heuristicQuality(input: QualityInput): QualityOutput {
  const reqs = input.requirements;
  const scores: QualityOutput['scores'] = [];
  const questions: QualityOutput['questions'] = [];
  for (const r of reqs) {
    const vague = vagueWordsIn(r.statement);
    const measurable = MEASURABLE.test(r.statement);
    const words = r.statement.split(/\s+/).length;
    const issues: QualityOutput['scores'][number]['issues'] = [];
    let ambiguity = 95 - vague.length * 25;
    if (/\band\/or\b/i.test(r.statement)) ambiguity -= 10;
    let testability = measurable ? 85 : 45;
    if (vague.length) testability -= 15;
    let completeness = 95;
    const noActor = !r.actor || /^the system$/i.test(r.actor.trim());
    if (noActor) completeness -= 30;
    if (words < 7) completeness -= 20;
    if (vague.length) issues.push({ dimension: 'ambiguity', note: `Vague wording: ${vague.map((v) => `"${v}"`).join(', ')}.`, suggestion: r.statement.replace(new RegExp(vague[0].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'i'), '[measurable criterion]') });
    if (!measurable) issues.push({ dimension: 'testability', note: 'No measurable outcome, threshold or observable result is stated.', suggestion: null });
    if (noActor) issues.push({ dimension: 'completeness', note: 'The requirement does not name who or what performs it.', suggestion: null });
    if (words < 7) issues.push({ dimension: 'completeness', note: 'The statement is very short and may be missing its trigger or outcome.', suggestion: null });
    const clamp = (n: number) => Math.max(5, Math.min(100, n));
    scores.push({ id: r.id, ambiguity: clamp(ambiguity), testability: clamp(testability), completeness: clamp(completeness), issues });
    if (vague.length) {
      questions.push({
        question: `What exactly does "${vague[0]}" mean in ${r.id}: "${r.statement}"? Please give a measurable criterion.`,
        addressedTo: 'Product Owner', why: 'A vague requirement cannot be designed or tested to a pass/fail result.',
        blocking: r.priority === 'must' && !measurable, relatedIds: [r.id], cites: [], answeredInSources: null,
      });
    }
  }
  const duplicates: QualityOutput['duplicates'] = [];
  const conflicts: QualityOutput['conflicts'] = [];
  const nums = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).join(',');
  for (let i = 0; i < reqs.length; i++) for (let j = i + 1; j < reqs.length; j++) {
    const a = reqs[i]; const b = reqs[j];
    const sim = similarity(a.statement, b.statement);
    if (sim >= 0.85 && nums(a.statement) === nums(b.statement)) duplicates.push({ a: a.id, b: b.id, note: 'The two statements say almost the same thing.' });
    else if (sim >= 0.6 && nums(a.statement) && nums(b.statement) && nums(a.statement) !== nums(b.statement)) conflicts.push({ a: a.id, b: b.id, note: `The statements match apart from their figures (${nums(a.statement)} versus ${nums(b.statement)}).` });
  }
  const all = reqs.map((r) => r.statement).join(' ');
  const gaps: QualityOutput['gaps'] = [];
  if (/\b(file|feed|interface|record)s?\b/i.test(all)) {
    const related = reqs.filter((r) => /\b(file|feed|interface|record)s?\b/i.test(r.statement)).slice(0, 5).map((r) => r.id);
    for (const g of GAP_CHECKS) {
      if (g.present.test(all)) continue;
      gaps.push({ topic: g.topic, description: `The requirements do not state anything about ${g.topic.replace('-', ' ')}.`, relatedIds: related, question: g.question, addressedTo: g.role, why: g.why, blocking: g.blocking, proposedAssumption: null, cites: [], answeredInSources: null });
    }
  }
  return { scores, conflicts, duplicates, gaps, questions };
}

// ---------- design ----------
function shortTitle(statement: string, words = 7): string {
  const s = statement.replace(/^the\s+[\w\s-]*?\b(shall|must|will|should|may)\s+(not\s+)?/i, '').replace(/[.]$/, '');
  const w = s.split(/\s+/).slice(0, words).join(' ');
  return w.charAt(0).toUpperCase() + w.slice(1);
}

const COMPONENT_RULES: { test: (r: DesignInput['requirements'][number]) => boolean; title: string; type: DesignOutput['components'][number]['type'] }[] = [
  { test: (r) => r.type === 'interface' || /\b(receive|sftp|transmit|send|feed)\b/i.test(r.statement), title: 'File exchange and transfer', type: 'interface' },
  { test: (r) => r.type === 'business-rule' || r.type === 'data-element' || /\bvalidat/i.test(r.statement), title: 'Record validation rules', type: 'code' },
  { test: (r) => r.type === 'error-handling', title: 'Reject and error reporting', type: 'code' },
  { test: (r) => r.type === 'non-functional', title: 'Operational monitoring and alerting', type: 'configuration' },
  { test: (r) => r.type === 'functional' || r.type === 'constraint', title: 'Core processing changes', type: 'code' },
];

/** "Field: Member ID | Start: 1" or "Field Name: Member ID; Type (AN/N/DT): AN" -> lower-case keys without their notes. */
function parsePairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const sep = text.includes('|') ? '|' : /;\s+(?=[A-Z][\w ()/.-]{0,40}:)/;
  for (const part of text.split(sep)) {
    const m = /^\s*([^:]+):\s*(.*)$/.exec(part);
    if (m) out[m[1].replace(/\([^)]*\)/g, '').trim().toLowerCase()] = m[2].trim();
  }
  return out;
}
const LAYOUT_TYPES: Record<string, string> = { an: 'alphanumeric', a: 'alphabetic', n: 'numeric', dt: 'date', d: 'date', tm: 'time' };

export function heuristicDesign(input: DesignInput): DesignOutput {
  const out: DesignOutput = { capabilities: [], components: [], interfaces: [], dataElements: [], mappings: [], flows: [], risks: [], terms: [] };
  const reqs = input.requirements;
  if (input.part !== 'data') {
    const withRef = reqs.filter((r) => r.capabilityRef);
    if (withRef.length) {
      const numbers = new Set<string>();
      for (const r of withRef) {
        const parts = r.capabilityRef!.split('.');
        for (let i = 1; i <= parts.length; i++) numbers.add(parts.slice(0, i).join('.'));
      }
      for (const n of [...numbers].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
        const direct = withRef.filter((r) => r.capabilityRef === n);
        const level = n.split('.').length;
        out.capabilities.push({
          number: n, level: Math.min(level, 4), parent: level > 1 ? n.slice(0, n.lastIndexOf('.')) : null,
          title: direct.length ? shortTitle(direct[0].statement, 5) : `Capability ${n}`,
          description: direct.length ? `Covers ${direct.length} requirement(s), starting with: ${direct[0].statement}` : `Groups the sub-capabilities numbered ${n}.x.`,
          requirementIds: direct.map((r) => r.id), cites: [],
        });
      }
      const rest = reqs.filter((r) => !r.capabilityRef);
      if (rest.length) out.capabilities.push({ number: String(Math.max(0, ...[...numbers].map((n) => Number(n.split('.')[0]) || 0)) + 1), level: 1, parent: null, title: 'Other requirements', description: 'Requirements the source did not place under a numbered capability.', requirementIds: rest.map((r) => r.id), cites: [] });
    } else {
      const types = [...new Set(reqs.map((r) => r.type))];
      types.forEach((t, i) => {
        const these = reqs.filter((r) => r.type === t);
        out.capabilities.push({ number: String(i + 1), level: 1, parent: null, title: `${t.charAt(0).toUpperCase() + t.slice(1).replace('-', ' ')} requirements`, description: `Groups the ${these.length} ${t} requirement(s); the source gives no capability numbering.`, requirementIds: these.map((r) => r.id), cites: [] });
      });
    }
    let c = 0;
    const assigned = new Set<string>();
    for (const rule of COMPONENT_RULES) {
      const these = reqs.filter((r) => !assigned.has(r.id) && rule.test(r));
      if (!these.length) continue;
      these.forEach((r) => assigned.add(r.id));
      c++;
      out.components.push({ ref: `c${c}`, title: rule.title, type: rule.type, system: 'System under delivery', changeType: 'new', description: `Built from ${these.length} requirement(s) by keyword rules; review the scope and owning system.`, effortDays: null, requirementIds: these.map((r) => r.id), dependsOn: c > 1 ? ['c1'] : [], cites: [] });
    }
    for (const r of reqs.filter((x) => x.type === 'interface')) {
      const inbound = /\b(receive|from|inbound|accept|ingest)\b/i.test(r.statement);
      out.interfaces.push({
        title: shortTitle(r.statement), direction: inbound ? 'inbound' : 'outbound', source: inbound ? 'Sending system' : 'System under delivery', target: inbound ? 'System under delivery' : 'Receiving system',
        protocol: /sftp/i.test(r.statement) ? 'SFTP' : /api/i.test(r.statement) ? 'API' : '[to be confirmed]', format: /\bxml\b/i.test(r.statement) ? 'XML' : /csv/i.test(r.statement) ? 'CSV' : '[to be confirmed]',
        frequency: /daily/i.test(r.statement) ? 'Daily' : /weekly/i.test(r.statement) ? 'Weekly' : /monthly/i.test(r.statement) ? 'Monthly' : '[to be confirmed]',
        volume: null, errorHandling: '[to be confirmed]', security: '[to be confirmed]', fileNamePattern: null, requirementIds: [r.id], cites: [],
      });
    }
    const intakeReqs = reqs.filter((r) => /\b(file|record|receive|load|validat)/i.test(r.statement)).map((r) => r.id);
    const errorReqs = reqs.filter((r) => r.type === 'error-handling').map((r) => r.id);
    out.flows.push({
      title: 'File intake (future state, drafted by rules)', description: 'From file arrival to load and acknowledgement. Drafted from keywords; confirm each step.', requirementIds: intakeReqs, cites: [],
      steps: [
        { id: 's1', lane: 'Sender', laneType: 'people', label: 'Send file', kind: 'start', change: 'unchanged', next: [{ to: 's2', label: null }] },
        { id: 's2', lane: 'System', laneType: 'system', label: 'Receive and log file', kind: 'step', change: 'changed', next: [{ to: 's3', label: null }] },
        { id: 's3', lane: 'System', laneType: 'system', label: 'Validate records', kind: 'decision', change: 'new', next: [{ to: 's4', label: 'Valid' }, { to: 's6', label: 'Invalid' }] },
        { id: 's4', lane: 'System', laneType: 'system', label: 'Transform and load', kind: 'step', change: 'changed', next: [{ to: 's5', label: null }] },
        { id: 's5', lane: 'System', laneType: 'system', label: 'Send acknowledgement', kind: 'end', change: 'new', next: [] },
        { id: 's6', lane: 'System', laneType: 'system', label: 'Write reject with reason', kind: 'error', change: 'new', next: [{ to: 's5', label: null }] },
      ],
    });
    out.flows.push({
      title: 'Error and reject handling (future state, drafted by rules)', description: 'How rejected records and failed files are reported and corrected.', requirementIds: errorReqs, cites: [],
      steps: [
        { id: 'e1', lane: 'System', laneType: 'system', label: 'Detect reject or failure', kind: 'start', change: 'new', next: [{ to: 'e2', label: null }] },
        { id: 'e2', lane: 'System', laneType: 'system', label: 'Write error report', kind: 'step', change: 'new', next: [{ to: 'e3', label: null }] },
        { id: 'e3', lane: 'Operations', laneType: 'people', label: 'Review and notify sender', kind: 'step', change: 'new', next: [{ to: 'e4', label: null }] },
        { id: 'e4', lane: 'Sender', laneType: 'people', label: 'Correct and resend', kind: 'end', change: 'unchanged', next: [] },
      ],
    });
    for (const r of reqs.filter((x) => x.type === 'interface').slice(0, 3)) {
      out.risks.push({ title: `Sender readiness for: ${shortTitle(r.statement, 6)}`, raidType: 'risk', description: 'The sending side may not be ready to meet this interface on time.', probability: 'medium', impact: 'high', mitigation: 'Agree a connectivity and sample-file test with each sender before system testing.', owner: 'Integration Analyst', requirementIds: [r.id], cites: [] });
    }
    const acronyms = new Set<string>();
    for (const r of reqs) for (const m of r.statement.matchAll(/\b([A-Z]{2,6})\b/g)) if (!['ID', 'OK', 'AND', 'OR', 'THE', 'IF'].includes(m[1])) acronyms.add(m[1]);
    for (const a of [...acronyms].sort()) out.terms.push({ term: a, definition: 'An abbreviation used in the source documents; its definition is to be confirmed.', aliases: [], cites: [] });
  }
  if (input.part !== 'structure') {
    for (const l of input.supportLines.filter((x) => x.docType === 'file-layout')) {
      const p = parsePairs(l.text);
      const name = p['field'] ?? p['field name'] ?? p['element'] ?? p['name'];
      if (!name) continue;
      const start = Number(p['start'] ?? p['from'] ?? NaN); const end = Number(p['end'] ?? p['to'] ?? NaN);
      const length = Number(p['length'] ?? p['len'] ?? (Number.isFinite(start) && Number.isFinite(end) ? end - start + 1 : NaN));
      const required = /^(y|yes|r|required|mandatory)$/i.test(p['required'] ?? p['req'] ?? p['usage'] ?? '');
      out.dataElements.push({
        name, description: p['description'] ?? `Field "${name}" from the file layout.`,
        dataType: ((t) => LAYOUT_TYPES[t] ?? t)((p['type'] ?? p['data type'] ?? 'text').toLowerCase()),
        length: Number.isFinite(length) ? length : null, required, format: p['format'] ?? null, allowedValues: (p['values'] ?? p['allowed values'] ?? '').split(/[,;]/).map((x) => x.trim()).filter(Boolean),
        start: Number.isFinite(start) ? start : null, end: Number.isFinite(end) ? end : null, record: p['record'] ?? l.sectionPath.at(-1) ?? null,
        pii: /\b(name|birth|dob|ssn|member id|subscriber|address|phone|email)\b/i.test(name), rule: null, requirementIds: [], cites: [l.label],
      });
      out.mappings.push({
        sourceSystem: 'Inbound file', sourceField: name, targetSystem: 'Target store', targetField: name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
        transformation: 'Copy the value as received (to be confirmed).', defaultValue: null, rule: null, changeFromCurrent: input.hasCurrentState ? 'unchanged' : null, requirementIds: [], cites: [l.label],
      });
    }
  }
  return out;
}

// ---------- backlog ----------
type WorkType = BacklogOutput['stories'][number]['workType'];
const WORK_RULES: { type: WorkType; re: RegExp; verb: string; role: string; points: number }[] = [
  { type: 'receive', re: /\b(receiv\w*|accept\w*|pick up|ingest\w*|arriv\w*)\b/i, verb: 'Receive and log', role: 'operations analyst', points: 3 },
  { type: 'validate', re: /\b(validat\w*|check\w*|verif\w*|format|digits?|required field|must be valid)\b/i, verb: 'Validate', role: 'operations analyst', points: 2 },
  { type: 'transform', re: /\b(transform\w*|map\w*|convert\w*|translat\w*)\b/i, verb: 'Transform', role: 'operations analyst', points: 3 },
  { type: 'load', re: /\b(load\w*|apply|store\w*|insert\w*|update\w*|process\w*)\b/i, verb: 'Load', role: 'operations analyst', points: 5 },
  { type: 'acknowledge', re: /\b(acknowledg\w*|confirm\w*|notif\w*|respond\w*)\b/i, verb: 'Acknowledge', role: 'sending partner', points: 2 },
  { type: 'error-handling', re: /\b(error\w*|reject\w*|exception\w*|fail\w*|invalid)\b/i, verb: 'Handle errors for', role: 'operations analyst', points: 3 },
  { type: 'reporting', re: /\b(report\w*|monitor\w*|dashboard|alert\w*|within|business days?|sla)\b/i, verb: 'Monitor and report on', role: 'operations lead', points: 3 },
  { type: 'config', re: /\b(configur\w*|setting|parameter\w*)\b/i, verb: 'Configure', role: 'system administrator', points: 2 },
  { type: 'training', re: /\b(train\w*)\b/i, verb: 'Train staff on', role: 'operations lead', points: 2 },
  { type: 'access', re: /\b(access|permission\w*|role-based|authori[sz]\w*)\b/i, verb: 'Grant access for', role: 'security administrator', points: 2 },
];
const DURATION = /\bwithin\b[^.]*\b(days?|hours?|minutes?)\b|\bbusiness days?\b/i;

export function heuristicBacklog(input: BacklogInput): BacklogOutput {
  const features: BacklogOutput['features'] = [];
  const featureOf = new Map<string, string>();
  if (input.featureMeaning === 'sub-capability' && input.subCapabilities.length) {
    input.subCapabilities.forEach((c, i) => {
      const reqIds = input.requirements.filter((r) => r.capabilityRef === c.number || r.capabilityRef?.startsWith(c.number + '.')).map((r) => r.id);
      features.push({ ref: `f${i + 1}`, title: c.title, description: `Delivers sub-capability ${c.number}.`, capabilityNumber: c.number, requirementIds: reqIds });
      reqIds.forEach((id) => featureOf.set(id, `f${i + 1}`));
    });
  }
  if (!features.length || input.requirements.some((r) => !featureOf.has(r.id))) {
    const ref = `f${features.length + 1}`;
    const rest = input.requirements.filter((r) => !featureOf.has(r.id)).map((r) => r.id);
    features.push({ ref, title: input.capability.title, description: `Delivers capability ${input.capability.number}.`, capabilityNumber: input.capability.number === 'none' ? null : input.capability.number, requirementIds: rest });
    rest.forEach((id) => featureOf.set(id, ref));
  }
  const stories: BacklogOutput['stories'] = [];
  let n = 0;
  for (const r of input.requirements) {
    let types = WORK_RULES.filter((w) => w.re.test(r.statement));
    if (DURATION.test(r.statement)) {
      for (const t of ['receive', 'validate', 'load', 'acknowledge', 'reporting'] as WorkType[]) if (!types.some((x) => x.type === t)) types.push(WORK_RULES.find((w) => w.type === t)!);
      types = WORK_RULES.filter((w) => types.includes(w));
    }
    if (!types.length) types = [{ type: 'process', re: /./, verb: 'Deliver', role: 'business owner', points: 3 }];
    const subject = shortTitle(r.statement, 8).replace(/^./, (c) => c.toLowerCase());
    const comp = input.components[0]?.id ?? null;
    let prev: string | undefined;
    for (const w of types) {
      n++;
      const ref = `s${n}`;
      stories.push({
        ref, featureRef: featureOf.get(r.id) ?? null, title: `${w.verb}: ${subject}`.slice(0, 120),
        asA: w.role, iWant: `the ${w.type.replace('-', ' ')} step for "${subject}" to work as the requirement states`, soThat: `${r.id} is met and can be shown to be met`,
        acceptance: [
          { given: `a valid input for ${r.id}`, when: `the ${w.type.replace('-', ' ')} step runs`, then: `the outcome required by ${r.id} is produced and recorded` },
          { given: `an invalid or missing input for ${r.id}`, when: `the ${w.type.replace('-', ' ')} step runs`, then: 'the input is rejected or flagged with a clear reason and nothing is lost' },
        ],
        points: w.points, estimateReasoning: 'Default size for this kind of work, set by built-in rules; the team should re-estimate.',
        workType: w.type, dependsOn: prev ? [prev] : [], componentRef: comp, requirementIds: [r.id], cites: [],
        subtasks: [{ title: 'Build the change', description: 'Make and unit-test the change.' }, { title: 'Prove it', description: 'Run the related test cases and record the evidence.' }],
      });
      prev = ref;
    }
  }
  return { epic: { title: input.capability.title, description: `Everything needed to deliver ${input.capability.number === 'none' ? 'the remaining requirements' : 'capability ' + input.capability.number}.` }, features, stories };
}

// ---------- tests ----------
function layerFor(statement: string): TestsOutput['tests'][number]['layer'] {
  const t = statement.toLowerCase();
  if (/\b(file|record|field|layout|format|digits?|ccyymmdd)\b/.test(t)) return 'file';
  if (/\b(load|store|database|table|member store)\b/.test(t)) return 'data';
  if (/\b(api|endpoint|service call)\b/.test(t)) return 'api';
  if (/\b(screen|page|user interface|display|dashboard)\b/.test(t)) return 'ui';
  return 'manual';
}

export function heuristicTests(input: TestsInput): TestsOutput {
  const tests: TestsOutput['tests'] = [];
  for (const r of input.requirements) {
    const layer = layerFor(r.statement);
    const story = input.stories.find((s) => s.requirementIds.includes(r.id))?.id ?? null;
    const main = r.priority === 'must' ? 'critical' : r.priority === 'should' ? 'medium' : 'low';
    const other = r.priority === 'must' ? 'high' : r.priority === 'should' ? 'medium' : 'low';
    const base = { layer, requirementIds: [r.id], storyRef: story, uat: layer === 'manual' || /\b(report|acknowledg\w*|notif\w*)\b/i.test(r.statement) };
    tests.push({ ...base, title: `${r.id} works as stated`, type: 'positive', preconditions: ['The test environment holds only synthetic data.'], steps: [{ action: `Provide valid synthetic input for: ${r.statement}`, expected: 'The input is accepted.' }, { action: 'Check the outcome', expected: 'The outcome matches the requirement.' }], testData: 'Synthetic member 99900000001, name Testy Mcfakerson, date of birth 20300101.', expected: `The behaviour in ${r.id} is observed.`, priority: main });
    tests.push({ ...base, title: `${r.id} handles invalid input`, type: 'negative', preconditions: ['The test environment holds only synthetic data.'], steps: [{ action: 'Provide invalid or missing synthetic input', expected: 'The input is rejected or flagged.' }, { action: 'Check the error output', expected: 'A clear reason is recorded [to be confirmed].' }], testData: 'Synthetic member 9990000000X (malformed id), date of birth 20301399 (invalid date).', expected: 'Invalid input is rejected with a reason and valid data is not affected.', priority: main });
    const num = /(\d+(?:\.\d+)?)/.exec(r.statement);
    if (num) {
      const v = Number(num[1]);
      const step = Number.isInteger(v) ? 1 : 0.1;
      for (const [label, value] of [['just inside', v - step], ['exactly at', v], ['just outside', v + step]] as [string, number][]) {
        tests.push({ ...base, title: `${r.id} boundary ${label} ${num[1]} (${Number(value.toFixed(2))})`, type: 'boundary', preconditions: ['The test environment holds only synthetic data.'], steps: [{ action: `Use the value ${Number(value.toFixed(2))} where the requirement states ${num[1]}`, expected: label === 'just outside' ? 'The limit is enforced [to be confirmed].' : 'The value is within the limit.' }], testData: `Boundary value ${Number(value.toFixed(2))} with synthetic member 99900000002.`, expected: label === 'just outside' ? 'The system treats the value as outside the limit.' : 'The system treats the value as within the limit.', priority: other });
      }
    }
    if (r.type === 'non-functional') {
      tests.push({ ...base, layer: 'manual', uat: false, title: `${r.id} non-functional check`, type: 'non-functional', preconditions: ['A production-like test environment is available.'], steps: [{ action: `Run the scenario that exercises: ${r.statement}`, expected: 'Measurements are captured.' }, { action: 'Compare the measurements with the requirement', expected: 'They meet it.' }], testData: 'A synthetic file of 1,000 members 99900000001 to 99900001000.', expected: `The measured result meets ${r.id}.`, priority: other });
    }
  }
  return { tests };
}

// ---------- tech spec ----------
export function heuristicTechspec(input: TechspecInput): TechspecOutput {
  const blocks: TechspecOutput['blocks'] = [];
  const empty = { level: null, text: null, ordered: null, items: null, columns: null, rows: null, tone: null } as const;
  const reqs = input.slice.filter((n) => n.kind === 'requirement');
  const des = input.slice.filter((n) => n.kind === 'data-element');
  const others = input.slice.filter((n) => n.kind !== 'requirement' && n.kind !== 'data-element');
  blocks.push({ ...empty, kind: 'callout', tone: 'assumption', text: 'This section was drafted by built-in rules from the project graph, not by a model. Review and rewrite it before sign-off.', refs: [], assumption: true });
  if (reqs.length) blocks.push({ ...empty, kind: 'list', ordered: false, items: reqs.map((r) => ({ text: r.title, refs: [r.id], assumption: false })), refs: reqs.map((r) => r.id), assumption: false });
  if (des.length) {
    blocks.push({ ...empty, kind: 'table', columns: ['Field', 'Details'], rows: des.map((d) => ({ cells: [d.title, d.detail], refs: [d.id], assumption: false })), refs: des.map((d) => d.id), assumption: false });
  }
  if (others.length) blocks.push({ ...empty, kind: 'list', ordered: false, items: others.map((o) => ({ text: `${o.title}${o.detail ? ': ' + o.detail : ''}`.slice(0, 400), refs: [o.id], assumption: false })), refs: others.map((o) => o.id), assumption: false });
  if (!input.slice.length) blocks.push({ ...empty, kind: 'callout', tone: 'question', text: `Nothing in the project graph covers "${input.heading}" yet. Confirm what this section must say.`, refs: [], assumption: true });
  const ours = [...reqs, ...des, ...others].map((x) => x.title).join(' ');
  const prior = input.templateText.join(' ');
  const carried: TechspecOutput['carried'] = !prior ? 'new' : similarity(prior, ours) >= 0.5 ? 'carried' : 'changed';
  return { heading: input.heading, blocks, carried, changeNote: carried === 'new' ? 'The template had no text for this section.' : carried === 'carried' ? 'Content broadly matches the prior generation.' : 'Content differs from the prior generation; compare before sign-off.' };
}
