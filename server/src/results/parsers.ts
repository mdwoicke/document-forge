// Test report parsers: JUnit XML, Playwright JSON and Cucumber JSON, with format auto-detection.
import { XMLParser } from 'fast-xml-parser';
import type { ResultStatus } from '../../../shared/types.ts';

export type ReportFormat = 'junit' | 'playwright-json' | 'cucumber-json';
export interface ParsedResult { name: string; status: ResultStatus; durationMs: number; message?: string; tcId?: string; tags?: string[]; file?: string }
export interface ParsedReport { format: ReportFormat; ranAt?: string; results: ParsedResult[] }

export class ReportError extends Error {}

const TC_RE = /\bTC-\d{3,5}\b/;
/** The first TC id found in the title, then the tags, the classname and the file name. */
export function findTcId(...sources: (string | string[] | undefined)[]): string | undefined {
  for (const s of sources) {
    for (const text of ([] as (string | undefined)[]).concat(s)) {
      const m = text ? TC_RE.exec(text) : null;
      if (m) return m[0];
    }
  }
  return undefined;
}

const MAX_MESSAGE = 2000;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;
function clip(s: unknown): string | undefined {
  if (s === undefined || s === null) return undefined;
  const text = String(s).replace(ANSI, '').trim();
  if (!text) return undefined;
  return text.length > MAX_MESSAGE ? text.slice(0, MAX_MESSAGE) + '…' : text;
}

function asArray<T>(v: T | T[] | undefined | null): T[] { return v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]; }

// ---------- detection ----------
export function detectFormat(content: string): ReportFormat {
  const text = content.replace(/^﻿/, '').trimStart();
  if (!text) throw new ReportError('The report is empty.');
  if (text.startsWith('<')) {
    if (/<testsuites?\b|<testcase\b/.test(text)) return 'junit';
    throw new ReportError('The XML is not a JUnit report: it has no testsuite or testcase elements.');
  }
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new ReportError('The report is neither XML nor valid JSON.'); }
  if (Array.isArray(data)) {
    if (data.length === 0 || data.every((f) => f && typeof f === 'object' && ('elements' in f || 'keyword' in f || 'uri' in f))) return 'cucumber-json';
    throw new ReportError('The JSON array is not a Cucumber report: its items have no elements.');
  }
  if (data && typeof data === 'object' && Array.isArray((data as { suites?: unknown }).suites)) return 'playwright-json';
  throw new ReportError('The JSON is not a Playwright or Cucumber report.');
}

export function parseReport(content: string, format: ReportFormat = detectFormat(content)): ParsedReport {
  const text = content.replace(/^﻿/, '');
  if (format === 'junit') return parseJUnit(text);
  if (format === 'playwright-json') return parsePlaywrightJson(text);
  return parseCucumberJson(text);
}

// ---------- JUnit ----------
interface XmlNode { [k: string]: unknown }

export function parseJUnit(xml: string): ParsedReport {
  const parser = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', parseAttributeValue: false, parseTagValue: false,
    isArray: (name) => ['testsuite', 'testcase', 'failure', 'error', 'property'].includes(name),
  });
  let doc: XmlNode;
  try { doc = parser.parse(xml) as XmlNode; } catch (err) { throw new ReportError(`The JUnit XML could not be read: ${(err as Error).message}`); }
  const results: ParsedResult[] = [];
  let ranAt: string | undefined;
  const text = (n: unknown): string | undefined => {
    if (n === undefined || n === null) return undefined;
    if (typeof n === 'string') return n;
    const o = n as XmlNode;
    return [o['@_message'], o['@_type'], o['#text']].filter((x) => typeof x === 'string' && x.trim()).join('\n') || undefined;
  };
  const visitSuite = (suite: XmlNode, file?: string) => {
    ranAt ??= typeof suite['@_timestamp'] === 'string' ? toIso(suite['@_timestamp'] as string) : undefined;
    const suiteFile = (suite['@_file'] as string | undefined) ?? file;
    for (const tc of asArray(suite.testcase as XmlNode[])) {
      const name = String(tc['@_name'] ?? '').trim() || '(unnamed test)';
      const classname = tc['@_classname'] as string | undefined;
      const tcFile = (tc['@_file'] as string | undefined) ?? suiteFile;
      const failures = [...asArray(tc.failure), ...asArray(tc.error)];
      const skipped = tc.skipped !== undefined;
      const status: ResultStatus = failures.length ? 'failed' : skipped ? 'skipped' : 'passed';
      const message = failures.length ? failures.map(text).filter(Boolean).join('\n') : skipped ? text(tc.skipped) : undefined;
      const props = asArray((tc.properties as XmlNode | undefined)?.property as XmlNode[]);
      const tags = props.filter((p) => /tag/i.test(String(p['@_name'] ?? ''))).map((p) => String(p['@_value'] ?? ''));
      results.push({
        name, status, durationMs: Math.round(Number(tc['@_time'] ?? 0) * 1000) || 0, message: clip(message),
        tcId: findTcId(name, tags, classname, tcFile), tags: tags.length ? tags : undefined, file: tcFile,
      });
    }
    for (const child of asArray(suite.testsuite as XmlNode[])) visitSuite(child, suiteFile);
  };
  const root = (doc.testsuites as XmlNode | undefined);
  if (root) {
    ranAt = typeof root['@_timestamp'] === 'string' ? toIso(root['@_timestamp'] as string) : undefined;
    for (const s of asArray(root.testsuite as XmlNode[])) visitSuite(s);
  } else if (doc.testsuite) {
    for (const s of asArray(doc.testsuite as XmlNode[])) visitSuite(s);
  } else {
    throw new ReportError('The JUnit XML has no testsuites or testsuite element.');
  }
  return { format: 'junit', ranAt, results };
}

function toIso(s: string): string | undefined {
  const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z');
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

// ---------- Playwright JSON ----------
interface PwResult { status?: string; duration?: number; error?: { message?: string }; errors?: { message?: string }[]; startTime?: string }
interface PwTest { projectName?: string; expectedStatus?: string; status?: string; annotations?: { type: string; description?: string }[]; results?: PwResult[] }
interface PwSpec { title: string; file?: string; tags?: string[]; tests?: PwTest[] }
interface PwSuite { title: string; file?: string; specs?: PwSpec[]; suites?: PwSuite[] }

export function parsePlaywrightJson(json: string): ParsedReport {
  let data: { suites?: PwSuite[]; stats?: { startTime?: string } };
  try { data = JSON.parse(json); } catch { throw new ReportError('The Playwright report is not valid JSON.'); }
  if (!Array.isArray(data.suites)) throw new ReportError('The Playwright report has no suites.');
  const results: ParsedResult[] = [];
  const visit = (suite: PwSuite, titles: string[], file?: string) => {
    const suiteFile = suite.file ?? file;
    for (const spec of suite.specs ?? []) {
      const specFile = spec.file ?? suiteFile;
      for (const test of spec.tests ?? []) {
        const runs = test.results ?? [];
        const annotations = test.annotations ?? [];
        const fixme = annotations.find((a) => a.type === 'fixme' || a.type === 'skip');
        const failedRuns = runs.filter((r) => r.status && !['passed', 'skipped'].includes(r.status));
        const passedRuns = runs.filter((r) => r.status === 'passed');
        let status: ResultStatus;
        if (test.expectedStatus === 'skipped' || fixme || test.status === 'skipped' || (runs.length > 0 && runs.every((r) => r.status === 'skipped'))) status = 'skipped';
        else if (test.status === 'flaky' || (failedRuns.length > 0 && passedRuns.length > 0)) status = 'flaky';
        else if (test.status === 'expected') status = 'passed';
        else if (test.status === 'unexpected') status = 'failed';
        else status = runs.length && runs[runs.length - 1].status === 'passed' ? 'passed' : 'failed';
        const errorMessage = failedRuns.map((r) => r.error?.message ?? r.errors?.[0]?.message).find(Boolean);
        const message = status === 'skipped' ? (fixme?.description ?? (fixme ? `Marked ${fixme.type}.` : undefined)) : errorMessage;
        const title = [...titles, spec.title].filter(Boolean).join(' › ');
        const name = test.projectName ? `[${test.projectName}] ${title}` : title;
        results.push({
          name, status, durationMs: Math.round(runs.reduce((n, r) => n + (r.duration ?? 0), 0)), message: clip(message),
          tcId: findTcId(title, spec.tags, undefined, specFile), tags: spec.tags?.length ? spec.tags : undefined, file: specFile,
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child, [...titles, child.title], suiteFile);
  };
  // Top-level suites are files: their title is the file path, which is not part of the test name.
  for (const s of data.suites) visit(s, [], s.file ?? s.title);
  return { format: 'playwright-json', ranAt: data.stats?.startTime ? toIso(data.stats.startTime) : undefined, results };
}

// ---------- Cucumber JSON ----------
interface CuStep { keyword?: string; name?: string; hidden?: boolean; result?: { status?: string; duration?: number; error_message?: string } }
interface CuElement { type?: string; keyword?: string; name?: string; id?: string; tags?: { name: string }[]; steps?: CuStep[]; before?: CuStep[]; after?: CuStep[] }
interface CuFeature { name?: string; uri?: string; tags?: { name: string }[]; elements?: CuElement[] }

export function parseCucumberJson(json: string): ParsedReport {
  let data: CuFeature[];
  try { data = JSON.parse(json); } catch { throw new ReportError('The Cucumber report is not valid JSON.'); }
  if (!Array.isArray(data)) throw new ReportError('The Cucumber report must be a JSON array of features.');
  const results: ParsedResult[] = [];
  for (const feature of data) {
    let background: CuStep[] = [];
    const seen = new Map<string, number>();
    for (const el of feature.elements ?? []) {
      if (el.type === 'background') { background = el.steps ?? []; continue; }
      const steps = [...(el.before ?? []), ...background, ...(el.steps ?? []), ...(el.after ?? [])];
      background = [];
      const statuses = steps.map((s) => s.result?.status ?? 'undefined');
      let status: ResultStatus;
      let message: string | undefined;
      const failing = steps.find((s) => ['failed', 'ambiguous'].includes(s.result?.status ?? ''));
      const missing = steps.find((s) => ['undefined', 'pending'].includes(s.result?.status ?? 'undefined'));
      if (failing) { status = 'failed'; message = failing.result?.error_message ?? `Step "${(failing.keyword ?? '').trim()} ${failing.name ?? ''}" failed.`; }
      else if (missing) { status = 'skipped'; message = `Step "${(missing.keyword ?? '').trim()} ${missing.name ?? ''}" is ${missing.result?.status ?? 'undefined'}.`; }
      else if (statuses.length === 0 || statuses.every((s) => s === 'skipped')) status = 'skipped';
      else status = 'passed';
      const base = `${feature.name ?? 'Feature'} › ${el.name ?? 'Scenario'}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      const outline = /outline|template/i.test(el.keyword ?? '');
      const name = outline || count > 1 ? `${base} (example ${count})` : base;
      const tags = [...(feature.tags ?? []), ...(el.tags ?? [])].map((t) => t.name);
      results.push({
        name, status, message: clip(message),
        durationMs: Math.round(steps.reduce((n, s) => n + (s.result?.duration ?? 0), 0) / 1e6),
        tcId: findTcId(el.name, tags, undefined, feature.uri), tags: tags.length ? [...new Set(tags)] : undefined, file: feature.uri,
      });
    }
  }
  return { format: 'cucumber-json', results };
}
