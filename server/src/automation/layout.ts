// Builds spec/layout.json for the generated automation project from data-element and interface nodes.
import type { Repo } from '../context.ts';
import type { DataElementData, InterfaceData, GraphNode } from '../../../shared/types.ts';

export interface LayoutField {
  id: string; name: string; dataType: string; required: boolean;
  start?: number; end?: number; length?: number;
  format?: string; allowedValues?: string[]; rule?: string;
  identifier?: boolean; key?: boolean; count?: boolean;
}
export type RecordRole = 'header' | 'detail' | 'trailer' | 'other';
export interface LayoutRecord { name: string; role: RecordRole; identifier?: { field: string; value: string }; fields: LayoutField[] }
export interface Layout {
  projectKey: string;
  kind: 'fixed-width' | 'delimited';
  delimiter?: string;
  recordLength?: number;
  interface?: { id: string; title: string; direction: string; source: string; target: string; protocol: string; format: string; frequency: string; volume?: string };
  fileNamePattern?: string;
  fileNameRegex?: string;
  frequency?: string;
  records: LayoutRecord[];
  keyField?: { record: string; field: string };
  countField?: { record: string; field: string };
  otherInterfaces: { id: string; title: string; protocol: string; format: string; frequency: string }[];
  notes: string[];
}

const KEY_RE = /\b(member|subscriber|person|employee|patient|account|customer)\s*(id|identifier|number|no)\b|\bkey\b/i;
const COUNT_RE = /\b(record|detail|row)\s*count\b|\btotal\s+(records|rows|details)\b|\bcount\b/i;

export function roleOf(record: string): RecordRole {
  const r = record.toLowerCase();
  if (/header|^hdr$|^h$/.test(r)) return 'header';
  if (/trailer|footer|^trl$|^t$/.test(r)) return 'trailer';
  if (/detail|body|member|^dtl$|^d$|record$/.test(r)) return 'detail';
  return 'other';
}

/** Turn a file name pattern such as ELIG_CCYYMMDD.txt or ACK_*.csv into an anchored regular expression. */
export function patternToRegex(pattern: string): string {
  const tokens: [RegExp, string][] = [
    [/^CCYYMMDD/, '\\d{8}'], [/^YYYYMMDD/, '\\d{8}'], [/^HHMMSS/, '\\d{6}'], [/^YYMMDD/, '\\d{6}'],
    [/^MMDDYYYY/, '\\d{8}'], [/^HHMM/, '\\d{4}'], [/^YYYY/, '\\d{4}'], [/^NNN+/, '\\d+'], [/^#+/, '\\d+'],
  ];
  let out = ''; let rest = pattern;
  outer: while (rest.length) {
    for (const [re, rx] of tokens) {
      const m = re.exec(rest);
      if (m) { out += rx; rest = rest.slice(m[0].length); continue outer; }
    }
    const ch = rest[0]; rest = rest.slice(1);
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else if (ch === '{' || ch === '<') { // {date} or <date> placeholders
      const close = ch === '{' ? '}' : '>';
      const endIdx = rest.indexOf(close);
      if (endIdx >= 0) { out += '[A-Za-z0-9]+'; rest = rest.slice(endIdx + 1); } else out += '\\' + ch;
    } else out += ch.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return `^${out}$`;
}

function delimiterOf(format: string): string | undefined {
  const f = format.toLowerCase();
  if (/pipe|\|/.test(f)) return '|';
  if (/tab/.test(f)) return '\t';
  if (/csv|comma/.test(f)) return ',';
  if (/semicolon/.test(f)) return ';';
  return undefined;
}

export function buildLayout(repo: Repo, projectId: string, projectKey: string): Layout {
  const active = (n: GraphNode) => n.status !== 'retired';
  const elements = repo.nodes<DataElementData>(projectId, { kind: 'data-element' }).filter(active)
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const interfaces = repo.nodes<InterfaceData>(projectId, { kind: 'interface' }).filter(active)
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const notes: string[] = [];

  const isFile = (i: GraphNode<InterfaceData>) => !!i.data.fileNamePattern || /fixed|delimit|csv|file|flat|text|pipe/i.test(`${i.data.format} ${i.data.protocol}`);
  const primary = interfaces.find((i) => i.data.direction === 'inbound' && isFile(i)) ?? interfaces.find(isFile);
  const positioned = elements.filter((e) => e.data.position && e.data.position.end >= e.data.position.start);
  const kind: Layout['kind'] = positioned.length > 0 && positioned.length >= elements.length / 2 ? 'fixed-width' : 'delimited';
  const delimiter = kind === 'delimited' ? (primary ? delimiterOf(primary.data.format) : undefined) ?? '|' : undefined;
  if (kind === 'delimited' && !(primary && delimiterOf(primary.data.format))) notes.push('No delimiter is stated on the interface, so a pipe (|) is assumed.');
  const zeroBased = positioned.some((e) => e.data.position!.start === 0);
  if (zeroBased) notes.push('Positions start at 0 in the data dictionary, so they were shifted to 1-based.');

  const byRecord = new Map<string, LayoutField[]>();
  for (const e of elements) {
    const record = (e.data.record ?? 'detail').trim() || 'detail';
    const pos = e.data.position;
    const start = pos ? pos.start + (zeroBased ? 1 : 0) : undefined;
    const end = pos ? pos.end + (zeroBased ? 1 : 0) : undefined;
    const length = e.data.length ?? (start !== undefined && end !== undefined ? end - start + 1 : undefined);
    const dataType = normaliseType(e.data.dataType, e.data.format);
    const field: LayoutField = {
      id: e.id, name: e.data.name || e.title, dataType, required: !!e.data.required,
      start: kind === 'fixed-width' ? start : undefined, end: kind === 'fixed-width' ? end : undefined, length,
      format: dataType === 'date' ? dateFormat(e.data.format) : e.data.format, allowedValues: literalValues(e.data.allowedValues, length), rule: e.data.rule,
    };
    if (!byRecord.has(record)) byRecord.set(record, []);
    byRecord.get(record)!.push(field);
  }
  if (kind === 'fixed-width') {
    for (const [rec, fields] of byRecord) {
      const missing = fields.filter((f) => f.start === undefined);
      if (missing.length) notes.push(`${missing.map((f) => f.id).join(', ')} on the ${rec} record have no position and are not checked.`);
      byRecord.set(rec, fields.filter((f) => f.start !== undefined).sort((a, b) => a.start! - b.start!));
    }
  }

  const records: LayoutRecord[] = [];
  for (const [name, fields] of byRecord) {
    const rec: LayoutRecord = { name, role: roleOf(name), fields };
    const idField = fields.find((f) => /record\s*(type|id|code)|rec\s*type/i.test(f.name) && f.allowedValues?.length === 1);
    if (idField) { idField.identifier = true; rec.identifier = { field: idField.name, value: idField.allowedValues![0] }; }
    records.push(rec);
  }
  const order: Record<RecordRole, number> = { header: 0, detail: 1, other: 2, trailer: 3 };
  records.sort((a, b) => order[a.role] - order[b.role]);
  if (records.length && !records.some((r) => r.role === 'detail')) {
    const firstOther = records.find((r) => r.role === 'other');
    if (firstOther) firstOther.role = 'detail';
  }
  if (records.filter((r) => r.role !== 'other').length > 1 && records.some((r) => !r.identifier)) {
    notes.push('Some record types have no single-valued record type field, so header and trailer are recognised by position (first and last line).');
  }

  const detail = records.find((r) => r.role === 'detail');
  const keyField = detail?.fields.find((f) => KEY_RE.test(f.name) && f.required && !f.identifier)
    ?? detail?.fields.find((f) => /unique/i.test(f.rule ?? ''));
  if (keyField) keyField.key = true;
  const trailer = records.find((r) => r.role === 'trailer');
  // The count the validator compares with the detail records: a detail count first, since a total count
  // usually includes the header and trailer as well.
  const countField = trailer?.fields.find((f) => /\bdetail\s*(?:record\s*)?count\b/i.test(f.name) && !f.identifier)
    ?? trailer?.fields.find((f) => COUNT_RE.test(f.name) && !f.identifier);
  if (countField) countField.count = true;

  const recordLength = kind === 'fixed-width' && positioned.length
    ? Math.max(...records.flatMap((r) => r.fields.map((f) => f.end ?? 0)))
    : undefined;

  // Keep only the pattern: "HHP_ELIG_<group>_<date>.dat, e.g. HHP_ELIG_0000041872_20270412_037.dat" ends at the example.
  // A placeholder such as "[to be confirmed]" is not a pattern: leave it out so no test checks names against it.
  const stated = primary?.data.fileNamePattern?.replace(/[,;]?\s*\(?(?:e\.g\.|for example)[\s\S]*$/i, '').trim();
  const pattern = stated && !/to be confirmed|\btbc\b|\btbd\b|not (?:yet )?(?:stated|agreed|known)/i.test(stated) ? stated : undefined;
  return {
    projectKey, kind, delimiter, recordLength,
    interface: primary ? { id: primary.id, title: primary.title, direction: primary.data.direction, source: primary.data.source, target: primary.data.target, protocol: primary.data.protocol, format: primary.data.format, frequency: primary.data.frequency, volume: primary.data.volume } : undefined,
    fileNamePattern: pattern, fileNameRegex: pattern ? patternToRegex(pattern) : undefined, frequency: primary?.data.frequency,
    records,
    keyField: keyField && detail ? { record: detail.name, field: keyField.name } : undefined,
    countField: countField && trailer ? { record: trailer.name, field: countField.name } : undefined,
    otherInterfaces: interfaces.filter((i) => i !== primary).map((i) => ({ id: i.id, title: i.title, protocol: i.data.protocol, format: i.data.format, frequency: i.data.frequency })),
    notes,
  };
}

/**
 * The codes a field can hold, from a data dictionary's valid values: "F = full file" gives "F". A list that describes
 * values instead of naming them ("Valid calendar date", "000000 to 235959", "Must equal the header group number")
 * is not a list of codes, so the field is checked by its type, length and rule only.
 */
export function literalValues(values: string[] | undefined, length?: number): string[] | undefined {
  if (!values?.length) return undefined;
  const codes: string[] = [];
  for (const v of values) {
    const t = v.trim();
    if (/^(spaces?|blanks?|zeros?|zeroes|none|n\/a|any)$/i.test(t)) return undefined;
    const coded = /^([A-Za-z0-9]+)\s*(?:=|:|\s[-–]\s|\()\s*\S.*$/.exec(t);
    const code = coded ? coded[1] : /^[A-Za-z0-9]+$/.test(t) ? t : undefined;
    if (!code || (length !== undefined && code.length > length)) return undefined;
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** The date pattern in a format such as "CCYYMMDD or spaces" or "MM/DD/CCYY (blank if unknown)". */
export function dateFormat(format?: string): string | undefined {
  if (!format) return format;
  const m = /(?:CCYY|YYYY|MM|DD)(?:[/.-]?(?:CCYY|YYYY|MM|DD)){2}/i.exec(format);
  return m ? m[0] : format;
}

function normaliseType(dataType: string, format?: string): string {
  const t = (dataType || '').toLowerCase();
  if (/date/.test(t) || (format && /YYYY|CCYY|MM.?DD/i.test(format) && !/time/.test(t))) return 'date';
  if (/alpha.*num|alnum|^an$/.test(t)) return 'alphanumeric';
  if (/int|numeric|number|digit|decimal|amount|count/.test(t)) return /decimal|amount/.test(t) ? 'decimal' : 'numeric';
  if (/char|code|\bid\b/.test(t)) return 'alphanumeric';
  if (/^alpha$|^a$|letters/.test(t)) return 'alpha';
  return 'string';
}
