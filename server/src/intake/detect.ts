// Document type detection from the file name, headings, table columns and vocabulary.
// Every point scored is backed by a human-readable signal that the intake screen shows.
import type { SourceDocType } from '../../../shared/types.ts';
import type { ParsedDoc } from './parse.ts';

export interface Detection { docType: SourceDocType; confidence: number; signals: string[] }

type Scored = Exclude<SourceDocType, 'other'>;
const TYPES: Scored[] = ['brd', 'frd', 'requirements-sheet', 'spec-template', 'file-layout', 'current-state-flow', 'companion-guide', 'meeting-notes'];

const LABEL: Record<SourceDocType, string> = {
  brd: 'business requirements document', frd: 'functional requirements document', 'requirements-sheet': 'requirements spreadsheet',
  'spec-template': 'technical specification template', 'file-layout': 'file layout', 'current-state-flow': 'current-state flow',
  'companion-guide': 'companion guide', 'meeting-notes': 'meeting notes', other: 'other document',
};
export function docTypeLabel(t: SourceDocType): string { return LABEL[t]; }

interface Vocab { phrase: RegExp; label: string; weight: number }
const v = (phrase: RegExp, label: string, weight = 1): Vocab => ({ phrase, label, weight });

const VOCAB: Record<Scored, Vocab[]> = {
  brd: [
    v(/business requirements?( document)?/i, 'business requirements', 1.5), v(/business objectives?/i, 'business objectives', 1.5),
    v(/stakeholders?/i, 'stakeholders'), v(/\bscope\b/i, 'scope'), v(/business (need|problem|case|drivers?)/i, 'business need'),
    v(/success (criteria|measures|metrics)/i, 'success criteria'), v(/\bbackground\b/i, 'background', 0.5), v(/\bbusiness rules?\b/i, 'business rules', 0.5),
  ],
  frd: [
    v(/functional requirements?( document| specification)?/i, 'functional requirements', 1.5), v(/use cases?/i, 'use cases', 1.5),
    v(/\bactors?\b/i, 'actors'), v(/pre-?conditions?/i, 'preconditions'), v(/post-?conditions?/i, 'postconditions'),
    v(/non-?functional requirements?/i, 'non-functional requirements'), v(/system (shall|must)/i, '"the system shall"', 1.5),
  ],
  'requirements-sheet': [v(/requirements? (traceability|matrix|catalog|list|register)/i, 'requirements list wording')],
  'spec-template': [
    v(/technical (design |detailed )?specification/i, 'technical specification', 2), v(/\b(technical|detailed|system) design\b/i, 'design'),
    v(/\binterfaces?\b/i, 'interfaces'), v(/processing logic/i, 'processing logic', 1.5), v(/error handling/i, 'error handling'),
    v(/(prior|previous|current)[- ](version|generation|release)/i, 'prior version', 1.5), v(/revision history|document history|change log/i, 'revision history'),
    v(/\btemplate\b/i, 'template', 1.5), v(/design (considerations|overview|approach)/i, 'design approach'),
  ],
  'file-layout': [
    v(/(file|record) layout/i, 'file or record layout', 2), v(/\bheader record\b|\btrailer record\b|\bdetail record\b/i, 'header, detail or trailer records', 1.5),
    v(/fixed[- ](width|length)/i, 'fixed-width format', 1.5), v(/\bdelimit(ed|er)\b/i, 'delimiter'),
  ],
  'current-state-flow': [
    v(/current[- ]state/i, 'current state', 2), v(/\bas-is\b/i, 'as-is', 2), v(/process (flow|map)/i, 'process flow'), v(/swim ?lanes?/i, 'swimlanes'),
  ],
  'companion-guide': [
    v(/companion guide/i, 'companion guide', 3), v(/transaction set/i, 'transaction set', 1.5), v(/trading partners?/i, 'trading partner', 1.5),
    v(/\b(ISA|GS|ST|BGN|INS|REF|NM1)\s+segment/i, 'X12 segments', 1.5), v(/\b(834|270|271|837)\b/, 'X12 transaction numbers'), v(/\bloop\s+\d{4}[A-Z]?\b/i, 'X12 loops'),
  ],
  'meeting-notes': [
    v(/\battendees?\b|\bparticipants\b|\bpresent\b:/i, 'attendees', 2), v(/action items?/i, 'action items', 2), v(/\bagenda\b/i, 'agenda', 1.5),
    v(/\bminutes\b/i, 'minutes', 1.5), v(/decisions?( made| log)?:?$/i, 'decisions'), v(/next steps/i, 'next steps'), v(/\bmeeting\b/i, 'meeting'),
  ],
};

const FILE_NAME_HINTS: { type: Scored; re: RegExp; label: string; weight: number }[] = [
  { type: 'brd', re: /(^|[^a-z])brd([^a-z]|$)|business[ _-]?req/i, label: 'BRD', weight: 3 },
  { type: 'frd', re: /(^|[^a-z])(frd|fsd)([^a-z]|$)|functional[ _-]?(req|spec)/i, label: 'FRD', weight: 3 },
  { type: 'spec-template', re: /(^|[^a-z])(tds|tsd|spec|specification|template|design)([^a-z]|$)/i, label: 'spec or template', weight: 2 },
  { type: 'file-layout', re: /layout|file[ _-]?format|record[ _-]?format/i, label: 'layout', weight: 3 },
  { type: 'current-state-flow', re: /current[ _-]?state|as[ _-]?is|(^|[^a-z])flow([^a-z]|$)|process[ _-]?map/i, label: 'current state or flow', weight: 3 },
  { type: 'companion-guide', re: /companion/i, label: 'companion guide', weight: 4 },
  { type: 'meeting-notes', re: /minutes|meeting|notes|mom([^a-z]|$)/i, label: 'meeting or notes', weight: 3 },
  { type: 'requirements-sheet', re: /req(uirement)?s?([^a-z]|$)|rtm|traceability/i, label: 'requirements', weight: 1 },
];

export function detectDocType(parsed: ParsedDoc, fileName: string): Detection {
  // a transcript (captions, subtitles, or text made of speaker turns) is the record of a meeting
  if (parsed.transcript) {
    const turns = parsed.blocks.filter((b) => b.type === 'paragraph' && (b.speaker !== undefined || b.at !== undefined)).length;
    return { docType: 'meeting-notes', confidence: 0.95, signals: [`It is a meeting transcript: ${turns} ${turns === 1 ? 'turn' : 'turns'} of speech${parsed.format === 'vtt' || parsed.format === 'srt' ? ` in a .${parsed.format} file` : ''}.`] };
  }
  const score = Object.fromEntries(TYPES.map((t) => [t, 0])) as Record<Scored, number>;
  const signals = Object.fromEntries(TYPES.map((t) => [t, [] as string[]])) as Record<Scored, string[]>;
  const add = (t: Scored, w: number, s: string) => { score[t] += w; signals[t].push(s); };

  const base = fileName.replace(/^.*[\\/]/, '');
  for (const h of FILE_NAME_HINTS) {
    if (h.re.test(base)) add(h.type, h.weight, `The file name "${base}" suggests ${h.label}.`);
  }

  const headings = parsed.blocks.filter((b) => b.type === 'heading').map((b) => (b as { text: string }).text);
  const bodyText = parsed.blocks.map((b) => (b.type === 'table' ? [b.headers.join(' '), ...b.rows.map((r) => r.join(' '))].join('\n') : b.type === 'shape' ? b.text : (b as { text: string }).text)).join('\n');
  const tables = parsed.blocks.filter((b) => b.type === 'table') as Extract<ParsedDoc['blocks'][number], { type: 'table' }>[];
  const tabular = parsed.format === 'xlsx' || parsed.format === 'csv';

  // headings first (stronger), then body vocabulary (weaker); each phrase counts once per type
  for (const t of TYPES) {
    for (const voc of VOCAB[t]) {
      const inHeading = headings.find((h) => voc.phrase.test(h));
      if (inHeading) { add(t, voc.weight * 1.5, `Heading "${inHeading}" mentions ${voc.label}.`); continue; }
      if (voc.phrase.test(bodyText)) add(t, voc.weight * 0.6, `The text mentions ${voc.label}.`);
    }
  }

  // shall statements
  const shallCount = (bodyText.match(/\b(shall|must)\b/gi) ?? []).length;
  if (shallCount >= 3) {
    add('frd', Math.min(3, shallCount / 4), `${shallCount} "shall" or "must" statements were found.`);
    add('brd', Math.min(2, shallCount / 6), `${shallCount} "shall" or "must" statements were found.`);
  }
  if (score['spec-template'] > 0) {
    if (shallCount < 3) add('spec-template', 1.5, `Only ${shallCount} "shall" statements, which fits a specification more than a requirements document.`);
    else score['spec-template'] -= 1;
  }

  // table columns
  for (const tb of tables) {
    const hs = tb.headers.map((h) => h.toLowerCase());
    const has = (re: RegExp) => hs.some((h) => re.test(h));
    const where = tb.sheet ? `sheet "${tb.sheet}"` : 'a table';
    const reqCol = has(/requirement|req\.? ?(id|#|no)|\bdescription\b|user story/);
    const idIdx = hs.findIndex((h) => /^(#|no\.?|id|req(uirement)? ?(id|#|no\.?)|capability|cap(ability)? ?(no|#|id)|number|ref)$/.test(h.trim()) || /\b(id|number|no|#)\b/.test(h));
    // capability numbering is looked for in the id-like column (or the first column), not anywhere
    const numCol = idIdx >= 0 ? idIdx : 0;
    const numbered = tb.rows.filter((r) => /^\d{1,2}(\.\d{1,2}){0,3}$/.test((r[numCol] ?? '').trim())).length;
    const reqIds = tb.rows.filter((r) => r.some((c) => /^[A-Z]{2,5}-\d{2,5}$/.test(c.trim()))).length;
    if (tabular && reqCol) add('requirements-sheet', 3, `The ${where} has a requirement or description column.`);
    if (tabular && tb.rows.length >= 2 && numbered >= Math.max(2, tb.rows.length * 0.5)) add('requirements-sheet', 2, `Rows in the ${where} carry capability numbering such as 2.0 and 2.1.`);
    else if (tabular && idIdx >= 0 && reqIds >= 2) add('requirements-sheet', 2, `Rows in the ${where} carry requirement ids.`);

    const fieldCol = has(/field ?name|element ?name|data element|^field$|column name/);
    const posCol = has(/position|^start|^end|^from$|^to$|offset|begin/);
    const lenCol = has(/length|^len$|size|width/);
    const typeCol = has(/type|format|picture|datatype/);
    const layoutHits = [fieldCol, posCol, lenCol, typeCol].filter(Boolean).length;
    if (layoutHits >= 2) add('file-layout', layoutHits * 1.5, `The ${where} has layout columns (${[fieldCol && 'field name', posCol && 'position', lenCol && 'length', typeCol && 'type'].filter(Boolean).join(', ')}).`);
  }

  if (parsed.format === 'drawio' || parsed.format === 'vsdx') add('current-state-flow', 4, `It is a ${parsed.format === 'drawio' ? 'draw.io' : 'Visio'} diagram.`);
  if (tabular && tables.length === 0) signals['requirements-sheet'].push('The spreadsheet has no rows.');

  const ranked = [...TYPES].sort((a, b) => score[b] - score[a]);
  const [top, second] = ranked;
  const best = score[top];
  if (best < 2) {
    return { docType: 'other', confidence: 0.3, signals: best > 0 ? [...signals[top], 'The evidence is too weak to choose a type, so it is marked as other.'] : ['No heading, column or wording matched a known document type.'] };
  }
  const margin = best - Math.max(0, score[second]);
  const confidence = Math.round(Math.min(0.97, Math.max(0.35, 0.45 + margin / (best + 4) + Math.min(0.2, best / 40))) * 100) / 100;
  const sig = [...signals[top]];
  if (margin < 1.5 && score[second] > 0) sig.push(`It also looks somewhat like a ${LABEL[second]}.`);
  return { docType: top, confidence, signals: sig };
}
