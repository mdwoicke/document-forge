// A small in-memory fake of Jira Cloud REST v3, implementing exactly the endpoints the client uses.
// Run: node server/src/jira/fake-server.ts --port 4899 [--project KEY ...]
// Auth: basic auth with any email and the token "fake-token".
// Issue links: POST /issueLink, DELETE /issueLink/{id}, and the issuelinks field when reading an issue.
// Status: an issue has the status "To Do" until POST /__status {"keys":["FRG-1"],"status":"Done"} changes it ("keys" left
// out: every issue). It is returned only when the "status" field is asked for by name.
// Due date: an issue has none until POST /__duedate {"keys":["FRG-1"],"duedate":"2027-02-05"} sets it (null clears it, "keys"
// left out: every issue). It is returned only when the "duedate" field is asked for by name.
// Admin: GET /__state, GET /__log, POST /__reset, POST /__fail {"mode":"outage"|"ratelimit"|"none","count":n}
// It is deliberately strict where real Jira is strict (ADF descriptions, bounded JQL, 50 per bulk call,
// parent one hierarchy level up, sub-tasks need a parent), so tests catch what Jira would reject.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';

export const FAKE_TOKEN = 'fake-token';

interface IssueType { id: string; name: string; subtask: boolean; hierarchyLevel: number }
interface Field { id: string; key: string; name: string; custom: boolean; schema: { type: string; custom?: string; system?: string } }
interface Issue { id: string; key: string; projectKey: string; fields: Record<string, unknown>; properties: Record<string, unknown> }
type StatusName = 'To Do' | 'In Progress' | 'Done';
const STATUS_CATEGORY: Record<StatusName, { id: number; key: string; name: string }> = {
  'To Do': { id: 2, key: 'new', name: 'To Do' }, 'In Progress': { id: 4, key: 'indeterminate', name: 'In Progress' }, Done: { id: 3, key: 'done', name: 'Done' },
};
interface LinkType { id: string; name: string; inward: string; outward: string }

export interface FakeOptions { projects?: string[]; issueTypes?: IssueType[]; linkTypes?: LinkType[] }

const DEFAULT_TYPES: IssueType[] = [
  { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
  { id: '10001', name: 'Story', subtask: false, hierarchyLevel: 0 },
  { id: '10002', name: 'Task', subtask: false, hierarchyLevel: 0 },
  { id: '10003', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
  { id: '10004', name: 'Test', subtask: false, hierarchyLevel: 0 },
  { id: '10005', name: 'Bug', subtask: false, hierarchyLevel: 0 },
];
const FIELDS: Field[] = [
  { id: 'summary', key: 'summary', name: 'Summary', custom: false, schema: { type: 'string', system: 'summary' } },
  { id: 'description', key: 'description', name: 'Description', custom: false, schema: { type: 'string', system: 'description' } },
  { id: 'labels', key: 'labels', name: 'Labels', custom: false, schema: { type: 'array', system: 'labels' } },
  { id: 'parent', key: 'parent', name: 'Parent', custom: false, schema: { type: 'issuelink', system: 'parent' } },
  { id: 'issuetype', key: 'issuetype', name: 'Issue Type', custom: false, schema: { type: 'issuetype', system: 'issuetype' } },
  { id: 'project', key: 'project', name: 'Project', custom: false, schema: { type: 'project', system: 'project' } },
  { id: 'customfield_10016', key: 'customfield_10016', name: 'Story Points', custom: true, schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' } },
  { id: 'customfield_10050', key: 'customfield_10050', name: 'Acceptance Criteria', custom: true, schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea' } },
];
/** Custom fields on each type's screen (by type name). Real sites differ per type, so the fake does too. */
const TYPE_CUSTOM_FIELDS: Record<string, string[]> = {
  Epic: ['customfield_10016'],
  Story: ['customfield_10016', 'customfield_10050'],
  Task: ['customfield_10016'],
  Bug: [],
  'Sub-task': [],
  Test: [],
};
function onScreen(t: IssueType, fieldId: string): boolean {
  const f = FIELDS.find((x) => x.id === fieldId);
  if (!f) return false;
  if (!f.custom) return fieldId !== 'parent' || t.hierarchyLevel < 1;
  return (TYPE_CUSTOM_FIELDS[t.name] ?? []).includes(fieldId);
}
const DEFAULT_LINKS: LinkType[] = [
  { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' },
  { id: '10010', name: 'Tests', inward: 'is tested by', outward: 'tests' },
];

export interface FakeJira {
  url: string;
  port: number;
  state: FakeState;
  close(): Promise<void>;
}

export class FakeState {
  projects = new Map<string, { id: string; key: string; name: string; next: number }>();
  issueTypes: IssueType[] = DEFAULT_TYPES;
  linkTypes: LinkType[] = DEFAULT_LINKS;
  issues = new Map<string, Issue>();
  links: { id: string; type: string; inward: string; outward: string }[] = [];
  /** Issue key to status name, for issues no longer in "To Do". Kept apart from the fields, so nothing else sees it. */
  statuses = new Map<string, StatusName>();
  /** Issue key to due date (yyyy-mm-dd). Kept apart from the fields for the same reason. */
  dueDates = new Map<string, string>();
  nextLinkId = 20000;
  log: { method: string; path: string; status: number }[] = [];
  failMode: 'none' | 'outage' | 'ratelimit' = 'none';
  failCount = 0;          // for ratelimit: how many 429s before recovering (0 = forever)
  nextId = 10100;
  #opts: FakeOptions;
  constructor(o: FakeOptions = {}) { this.#opts = o; this.reset(); }
  reset(o: FakeOptions = this.#opts): void {
    this.#opts = o;
    this.projects.clear(); this.issues.clear(); this.statuses.clear(); this.dueDates.clear(); this.links = []; this.nextLinkId = 20000; this.log = []; this.failMode = 'none'; this.failCount = 0; this.nextId = 10100;
    this.issueTypes = o.issueTypes ?? DEFAULT_TYPES;
    this.linkTypes = o.linkTypes ?? DEFAULT_LINKS;
    for (const [i, k] of (o.projects ?? ['FRG', 'DEMO']).entries()) this.projects.set(k.toUpperCase(), { id: String(10000 + i), key: k.toUpperCase(), name: `${k.toUpperCase()} fake project`, next: 1 });
  }
  writes(): number { return this.log.filter((l) => l.method !== 'GET' && !(l.method === 'POST' && l.path === '/rest/api/3/search/jql')).length; }
  snapshot() {
    return {
      projects: [...this.projects.values()].map(({ next: _n, ...p }) => p),
      issues: [...this.issues.values()].map((i) => ({ id: i.id, key: i.key, type: (i.fields.issuetype as IssueType).name, summary: i.fields.summary, parent: (i.fields.parent as { key?: string } | undefined)?.key ?? null, labels: i.fields.labels, properties: i.properties, fields: i.fields })),
      links: this.links, failMode: this.failMode, requests: this.log.length, writes: this.writes(),
    };
  }
}

type Res = { status: number; body?: unknown; headers?: Record<string, string> };
const err = (status: number, errors: Record<string, string> = {}, errorMessages: string[] = []): Res => ({ status, body: { errorMessages, errors } });

function typeOf(s: FakeState, v: unknown): IssueType | undefined {
  const t = v as { id?: string; name?: string } | undefined;
  if (!t) return undefined;
  return s.issueTypes.find((x) => (t.id && x.id === String(t.id)) || (t.name && x.name.toLowerCase() === String(t.name).toLowerCase()));
}
function findIssue(s: FakeState, keyOrId: string): Issue | undefined {
  return s.issues.get(keyOrId.toUpperCase()) ?? [...s.issues.values()].find((i) => i.id === keyOrId);
}

/** Validates fields for create (full) or edit (partial). Returns errors or the normalised fields. */
function checkFields(s: FakeState, f: Record<string, unknown>, existing: Issue | undefined, update?: Record<string, unknown>): { errors: Record<string, string>; out: Record<string, unknown> } {
  const errors: Record<string, string> = {};
  const out: Record<string, unknown> = existing ? { ...existing.fields } : {};
  const known = new Set(FIELDS.map((x) => x.id));
  for (const k of Object.keys(f)) if (!known.has(k)) errors[k] = `Field '${k}' cannot be set. It is not on the appropriate screen, or unknown.`;
  let projectKey = existing?.projectKey;
  if (!existing) {
    const pk = String((f.project as { key?: string } | undefined)?.key ?? '').toUpperCase();
    if (!s.projects.has(pk)) errors.project = 'Specify a valid project ID or key';
    projectKey = pk;
    out.project = { key: pk };
  }
  const type = 'issuetype' in f ? typeOf(s, f.issuetype) : (existing?.fields.issuetype as IssueType | undefined);
  if (!type) errors.issuetype = 'Specify a valid issue type';
  else if (existing && 'issuetype' in f && type.id !== (existing.fields.issuetype as IssueType).id) errors.issuetype = 'The issue type cannot be changed with this request.';
  else out.issuetype = { id: type.id, name: type.name, subtask: type.subtask, hierarchyLevel: type.hierarchyLevel };
  if (!existing || 'summary' in f) {
    const sm = f.summary;
    if (typeof sm !== 'string' || !sm.trim()) errors.summary = 'You must specify a summary of the issue.';
    else if (sm.length > 255) errors.summary = 'Summary must be less than 255 characters.';
    else out.summary = sm;
  }
  if ('description' in f) {
    const d = f.description as { type?: string; version?: number; content?: unknown } | null;
    if (d !== null && (typeof d !== 'object' || d.type !== 'doc' || d.version !== 1 || !Array.isArray(d.content))) errors.description = 'Operation value must be an Atlassian Document (see the Atlassian Document Format).';
    else out.description = d;
  }
  if ('labels' in f) {
    const l = f.labels;
    if (!Array.isArray(l) || l.some((x) => typeof x !== 'string' || /\s/.test(x) || !x)) errors.labels = 'Labels must be strings without spaces.';
    else out.labels = [...l];
  } else if (!existing) out.labels = [];
  for (const cf of FIELDS.filter((x) => x.custom)) {
    if (!(cf.id in f)) continue;
    if (type && !onScreen(type, cf.id)) { errors[cf.id] = `Field '${cf.id}' cannot be set. It is not on the appropriate screen, or unknown.`; continue; }
    const v = f[cf.id];
    if (cf.schema.type === 'number' && v !== null && typeof v !== 'number') errors[cf.id] = 'Operation value must be a number.';
    else if (cf.schema.custom?.endsWith('textarea') && v !== null && (typeof v !== 'object' || (v as { type?: string }).type !== 'doc')) errors[cf.id] = 'Operation value must be an Atlassian Document.';
    else out[cf.id] = v;
  }
  // update.labels: [{add: "x"}, {remove: "y"}] (Jira rejects the same field in both fields and update).
  const labelOps = update?.labels as { add?: string; remove?: string; set?: string[] }[] | undefined;
  if (labelOps !== undefined) {
    if ('labels' in f) errors.labels = 'Field labels cannot be set in both fields and update.';
    else if (!Array.isArray(labelOps)) errors.labels = 'The labels update must be a list of operations.';
    else {
      let cur = [...((out.labels as string[] | undefined) ?? [])];
      for (const op of labelOps) {
        if (op?.add !== undefined) { if (typeof op.add !== 'string' || !op.add || /\s/.test(op.add)) { errors.labels = 'Labels must be strings without spaces.'; break; } if (!cur.includes(op.add)) cur.push(op.add); }
        else if (op?.remove !== undefined) cur = cur.filter((l) => l !== op.remove);
        else if (Array.isArray(op?.set)) cur = [...op.set];
        else { errors.labels = 'Unknown labels operation.'; break; }
      }
      out.labels = cur;
    }
  }
  const removeParent = (update?.parent as { set?: { none?: boolean } }[] | undefined)?.some((o) => o?.set?.none);
  if (removeParent) delete out.parent;
  if ('parent' in f && f.parent !== null) {
    const pv = f.parent as { key?: string; id?: string };
    const p = findIssue(s, String(pv.key ?? pv.id ?? ''));
    if (!p) errors.parent = `Could not find issue by id or key.`;
    else if (type) {
      const pl = (p.fields.issuetype as IssueType).hierarchyLevel;
      if (pl !== type.hierarchyLevel + 1) errors.parent = 'Given parent work item does not belong to appropriate hierarchy.';
      else if (p.projectKey !== projectKey && type.subtask) errors.parent = 'A sub-task must be in the same project as its parent.';
      else if (existing && p.key === existing.key) errors.parent = 'An issue cannot be its own parent.';
      else out.parent = { id: p.id, key: p.key };
    }
  } else if ('parent' in f && f.parent === null) delete out.parent;
  if (type?.subtask && !out.parent && !errors.parent) errors.parent = 'Sub-tasks must have a parent.';
  return { errors, out };
}

function create(s: FakeState, body: { fields?: Record<string, unknown>; properties?: { key: string; value: unknown }[] }): Res {
  if (!body || typeof body.fields !== 'object') return err(400, {}, ['The request body must have a fields object.']);
  const { errors, out } = checkFields(s, body.fields, undefined);
  if (body.properties && (!Array.isArray(body.properties) || body.properties.some((p) => !p?.key || p.value === undefined))) errors.properties = 'Each property needs a key and a value.';
  if (Object.keys(errors).length) return err(400, errors);
  const proj = s.projects.get(String((out.project as { key: string }).key))!;
  const key = `${proj.key}-${proj.next++}`;
  const id = String(s.nextId++);
  const props: Record<string, unknown> = {};
  for (const p of body.properties ?? []) props[p.key] = p.value;
  s.issues.set(key, { id, key, projectKey: proj.key, fields: out, properties: props });
  return { status: 201, body: { id, key, self: `/rest/api/3/issue/${id}` } };
}

/** issuelinks as Jira shows them on one issue: the other issue on its side of the link. */
function linksOf(s: FakeState, i: Issue): unknown[] {
  return s.links.filter((l) => l.inward === i.key || l.outward === i.key).map((l) => {
    const t = s.linkTypes.find((x) => x.name === l.type)!;
    const type = { id: t.id, name: t.name, inward: t.inward, outward: t.outward };
    return l.outward === i.key ? { id: l.id, type, inwardIssue: { key: l.inward } } : { id: l.id, type, outwardIssue: { key: l.outward } };
  });
}

function pickFields(s: FakeState, i: Issue, fields: string[] | undefined): Record<string, unknown> | undefined {
  const want = fields && fields.length ? fields : ['id'];
  if (want.includes('*all') || want.includes('*navigable')) return { ...i.fields, issuelinks: linksOf(s, i) };
  const out: Record<string, unknown> = {};
  for (const f of want) if (f === 'issuelinks') out[f] = linksOf(s, i); else if (f === 'status') { const name = s.statuses.get(i.key) ?? 'To Do'; out[f] = { name, statusCategory: STATUS_CATEGORY[name] }; } else if (f === 'duedate') out[f] = s.dueDates.get(i.key) ?? null; else if (f !== 'id' && f !== 'key') out[f] = i.fields[f] ?? null;
  return Object.keys(out).length ? out : undefined;
}
function pickProps(i: Issue, props: string[] | undefined): Record<string, unknown> | undefined {
  if (!props?.length) return undefined;
  const out: Record<string, unknown> = {};
  for (const p of props) if (p in i.properties) out[p] = i.properties[p];
  return out;
}

/** Tiny JQL: AND of `project = X`, `labels = X`, `key in (A, B)`, `parent = X`; ORDER BY ignored. */
function runJql(s: FakeState, jql: string): Issue[] | string {
  const q = jql.replace(/\border\s+by\b[\s\S]*$/i, '').trim();
  if (!q) return 'Unbounded JQL queries are not allowed here. Please add a search restriction to your query.';
  const parts = q.split(/\s+AND\s+/i);
  let list = [...s.issues.values()];
  for (const raw of parts) {
    const p = raw.trim();
    let m: RegExpMatchArray | null;
    const unq = (v: string) => v.trim().replace(/^"(.*)"$/, '$1');
    if ((m = p.match(/^project\s*=\s*(.+)$/i))) { const v = unq(m[1]).toUpperCase(); list = list.filter((i) => i.projectKey === v); }
    else if ((m = p.match(/^labels\s*=\s*(.+)$/i))) { const v = unq(m[1]); list = list.filter((i) => ((i.fields.labels as string[]) ?? []).includes(v)); }
    else if ((m = p.match(/^key\s+in\s*\((.*)\)$/i))) { const ks = m[1].split(',').map((x) => unq(x).toUpperCase()); list = list.filter((i) => ks.includes(i.key)); }
    else if ((m = p.match(/^parent\s*=\s*(.+)$/i))) { const v = unq(m[1]).toUpperCase(); list = list.filter((i) => (i.fields.parent as { key?: string } | undefined)?.key === v); }
    else return `The fake Jira does not understand the JQL clause "${p}".`;
  }
  return list.sort((a, b) => Number(a.id) - Number(b.id));
}

export function handle(s: FakeState, method: string, path: string, query: URLSearchParams, body: unknown, auth: string | undefined): Res {
  // admin endpoints (no auth)
  if (path === '/__state' && method === 'GET') return { status: 200, body: s.snapshot() };
  if (path === '/__log' && method === 'GET') return { status: 200, body: s.log };
  if (path === '/__reset' && method === 'POST') { s.reset((body as FakeOptions) && Object.keys(body as object).length ? (body as FakeOptions) : undefined); return { status: 200, body: { ok: true } }; }
  if (path === '/__status' && method === 'POST') {
    const b = (body ?? {}) as { keys?: string[]; status?: StatusName };
    if (!b.status || !(b.status in STATUS_CATEGORY)) return err(400, {}, [`The status is one of ${Object.keys(STATUS_CATEGORY).join(', ')}.`]);
    const keys = (b.keys ?? [...s.issues.keys()]).map((k) => k.toUpperCase()).filter((k) => s.issues.has(k));
    for (const k of keys) s.statuses.set(k, b.status);
    return { status: 200, body: { changed: keys.length, status: b.status } };
  }
  if (path === '/__duedate' && method === 'POST') {
    const b = (body ?? {}) as { keys?: string[]; duedate?: string | null };
    if (b.duedate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.duedate))) return err(400, {}, ['The due date is a date written as yyyy-mm-dd, or null for none.']);
    const keys = (b.keys ?? [...s.issues.keys()]).map((k) => k.toUpperCase()).filter((k) => s.issues.has(k));
    for (const k of keys) if (b.duedate) s.dueDates.set(k, b.duedate); else s.dueDates.delete(k);
    return { status: 200, body: { changed: keys.length, duedate: b.duedate } };
  }
  if (path === '/__fail' && method === 'POST') {
    const b = (body ?? {}) as { mode?: FakeState['failMode']; count?: number };
    s.failMode = b.mode ?? 'outage'; s.failCount = b.count ?? 0;
    return { status: 200, body: { mode: s.failMode, count: s.failCount } };
  }
  if (!path.startsWith('/rest/api/3/')) return err(404, {}, ['Not found.']);
  if (s.failMode === 'outage') return { status: 503, body: { errorMessages: ['Service unavailable (fake outage).'] } };
  if (s.failMode === 'ratelimit') {
    // count > 0: answer 429 that many times, then recover; count 0: rate limit until reset.
    if (s.failCount > 0 && --s.failCount === 0) s.failMode = 'none';
    return { status: 429, body: { errorMessages: ['Rate limit exceeded.'] }, headers: { 'Retry-After': '0' } };
  }
  // auth
  const m = /^Basic\s+(.+)$/i.exec(auth ?? '');
  const decoded = m ? Buffer.from(m[1], 'base64').toString('utf8') : '';
  const sep = decoded.indexOf(':');
  if (sep < 1 || decoded.slice(sep + 1) !== FAKE_TOKEN) return { status: 401, body: { errorMessages: ['Client must be authenticated to access this resource.'] } };
  const email = decoded.slice(0, sep);
  const seg = path.slice('/rest/api/3/'.length).split('/').map(decodeURIComponent);

  if (method === 'GET' && path === '/rest/api/3/myself') return { status: 200, body: { accountId: 'fake-account-1', displayName: `Fake user (${email})`, emailAddress: email, active: true } };
  if (method === 'GET' && seg[0] === 'project' && seg.length === 2) {
    const p = s.projects.get(seg[1].toUpperCase());
    return p ? { status: 200, body: { id: p.id, key: p.key, name: p.name } } : err(404, {}, [`No project could be found with key '${seg[1]}'.`]);
  }
  if (method === 'GET' && seg[0] === 'issue' && seg[1] === 'createmeta') {
    if (!s.projects.has(String(seg[2]).toUpperCase())) return err(400, {}, ['The project was not found.']);
    const startAt = Number(query.get('startAt') ?? 0), max = Number(query.get('maxResults') ?? 50);
    if (seg.length === 4) {
      const page = s.issueTypes.slice(startAt, startAt + max);
      return { status: 200, body: { issueTypes: page, maxResults: max, startAt, total: s.issueTypes.length } };
    }
    const t = s.issueTypes.find((x) => x.id === seg[4]);
    if (!t) return err(400, {}, ['The issue type was not found.']);
    const fs = FIELDS.filter((f) => onScreen(t, f.id)).map((f) => ({ fieldId: f.id, key: f.key, name: f.name, required: f.id === 'summary' || f.id === 'issuetype' || f.id === 'project' || (f.id === 'parent' && t.subtask), schema: f.schema, operations: ['set'] }));
    return { status: 200, body: { fields: fs.slice(startAt, startAt + max), maxResults: max, startAt, total: fs.length } };
  }
  if (method === 'GET' && path === '/rest/api/3/field') return { status: 200, body: FIELDS };
  if (method === 'GET' && path === '/rest/api/3/issueLinkType') return { status: 200, body: { issueLinkTypes: s.linkTypes } };
  if (method === 'POST' && path === '/rest/api/3/issueLink') {
    const b = (body ?? {}) as { type?: { name?: string; id?: string }; inwardIssue?: { key?: string }; outwardIssue?: { key?: string } };
    const t = s.linkTypes.find((l) => l.name === b.type?.name || l.id === b.type?.id);
    const a = findIssue(s, String(b.inwardIssue?.key ?? '')), c = findIssue(s, String(b.outwardIssue?.key ?? ''));
    if (!t) return err(404, {}, [`No issue link type with name '${b.type?.name}' found.`]);
    if (!a || !c) return err(404, {}, ['Issue does not exist or you do not have permission to see it.']);
    // Like Jira, the response has no body; the link id is read from the issue's issuelinks field.
    s.links.push({ id: String(s.nextLinkId++), type: t.name, inward: a.key, outward: c.key });
    return { status: 201 };
  }
  if (method === 'DELETE' && seg[0] === 'issueLink' && seg.length === 2) {
    const n = s.links.findIndex((l) => l.id === seg[1]);
    if (n < 0) return err(404, {}, ['No issue link with this id exists.']);
    s.links.splice(n, 1);
    return { status: 204 };
  }
  if (method === 'POST' && path === '/rest/api/3/issue') return create(s, body as never);
  if (method === 'POST' && path === '/rest/api/3/issue/bulk') {
    const ups = (body as { issueUpdates?: unknown[] })?.issueUpdates;
    if (!Array.isArray(ups)) return err(400, {}, ['issueUpdates is required.']);
    if (ups.length > 50) return err(400, {}, ['The number of issues to create must be 50 or fewer.']);
    const issues: unknown[] = [], errors: unknown[] = [];
    ups.forEach((u, i) => {
      const r = create(s, u as never);
      if (r.status === 201) issues.push(r.body);
      else errors.push({ status: r.status, elementErrors: r.body, failedElementNumber: i });
    });
    return { status: 201, body: { issues, errors } };
  }
  if (method === 'POST' && path === '/rest/api/3/search/jql') {
    const b = (body ?? {}) as { jql?: string; fields?: string[]; maxResults?: number; nextPageToken?: string; properties?: string[] };
    const r = runJql(s, String(b.jql ?? ''));
    if (typeof r === 'string') return err(400, {}, [r]);
    const max = Math.min(Math.max(1, Number(b.maxResults ?? 50)), 5000);
    const start = b.nextPageToken ? Number(Buffer.from(b.nextPageToken, 'base64url').toString('utf8').replace('offset:', '')) : 0;
    if (!Number.isFinite(start)) return err(400, {}, ['The nextPageToken is not valid.']);
    const page = r.slice(start, start + max);
    const isLast = start + max >= r.length;
    return {
      status: 200, body: {
        issues: page.map((i) => ({ id: i.id, key: i.key, ...(pickFields(s, i, b.fields) ? { fields: pickFields(s, i, b.fields) } : {}), ...(pickProps(i, b.properties) ? { properties: pickProps(i, b.properties) } : {}) })),
        nextPageToken: isLast ? null : Buffer.from(`offset:${start + max}`).toString('base64url'), isLast,
      },
    };
  }
  if (seg[0] === 'issue' && seg.length >= 2 && seg[1] !== 'bulk' && seg[1] !== 'createmeta') {
    const issue = findIssue(s, seg[1]);
    if (!issue) return err(404, {}, ['Issue does not exist or you do not have permission to see it.']);
    if (seg[2] === 'properties' && seg[3]) {
      if (method === 'PUT') {
        if (body === undefined || body === null || JSON.stringify(body).length > 32768) return err(400, {}, ['The property value must be a non-empty JSON blob of at most 32768 characters.']);
        const existed = seg[3] in issue.properties; issue.properties[seg[3]] = body;
        return { status: existed ? 200 : 201 };
      }
      if (method === 'GET') return seg[3] in issue.properties ? { status: 200, body: { key: seg[3], value: issue.properties[seg[3]] } } : err(404, {}, ['The property was not found.']);
      if (method === 'DELETE') { delete issue.properties[seg[3]]; return { status: 204 }; }
    }
    if (seg.length === 2) {
      if (method === 'GET') {
        const fields = query.get('fields')?.split(',').filter(Boolean);
        const props = query.get('properties')?.split(',').filter(Boolean);
        return { status: 200, body: { id: issue.id, key: issue.key, fields: pickFields(s, issue, fields && fields.length ? fields : ['*all']) ?? {}, ...(props ? { properties: pickProps(issue, props) } : {}) } };
      }
      if (method === 'PUT') {
        const b = (body ?? {}) as { fields?: Record<string, unknown>; update?: Record<string, unknown> };
        const { errors, out } = checkFields(s, b.fields ?? {}, issue, b.update);
        if (Object.keys(errors).length) return err(400, errors);
        issue.fields = out;
        return { status: 204 };
      }
      if (method === 'DELETE') {
        const subs = [...s.issues.values()].filter((i) => (i.fields.parent as { key?: string } | undefined)?.key === issue.key && (i.fields.issuetype as IssueType).subtask);
        if (subs.length && query.get('deleteSubtasks') !== 'true') return err(400, {}, ['The issue has subtasks; set deleteSubtasks to delete them too.']);
        for (const sub of subs) s.issues.delete(sub.key);
        for (const i of s.issues.values()) if ((i.fields.parent as { key?: string } | undefined)?.key === issue.key) delete i.fields.parent;
        s.links = s.links.filter((l) => l.inward !== issue.key && l.outward !== issue.key);
        s.issues.delete(issue.key); s.statuses.delete(issue.key); s.dueDates.delete(issue.key);
        return { status: 204 };
      }
    }
  }
  return err(404, {}, [`The fake Jira does not implement ${method} ${path}.`]);
}

export async function startFakeJira(port = 0, opts: FakeOptions = {}): Promise<FakeJira> {
  const state = new FakeState(opts);
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      let body: unknown = undefined;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw) { try { body = JSON.parse(raw); } catch { send({ status: 400, body: { errorMessages: ['The request body is not valid JSON.'] } }); return; } }
      let out: Res;
      try { out = handle(state, req.method ?? 'GET', url.pathname, url.searchParams, body, req.headers.authorization); }
      catch (e) { out = { status: 500, body: { errorMessages: [`Fake Jira error: ${(e as Error).message}`] } }; }
      if (!url.pathname.startsWith('/__')) state.log.push({ method: req.method ?? 'GET', path: url.pathname, status: out.status });
      send(out);
      function send(o: Res) {
        const headers: Record<string, string> = { ...(o.headers ?? {}) };
        if (o.body !== undefined) headers['Content-Type'] = 'application/json';
        res.writeHead(o.status, headers);
        res.end(o.body !== undefined ? JSON.stringify(o.body) : undefined);
      }
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()); });
  const actual = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${actual}`, port: actual, state,
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

// ---- CLI ----
const isMain = (() => { try { return !!process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url; } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  let port = 4899;
  const projects: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port') port = Number(args[++i]);
    else if (args[i] === '--project') projects.push(args[++i]);
  }
  const f = await startFakeJira(port, projects.length ? { projects } : {});
  console.log(`Fake Jira Cloud listening on ${f.url}`);
  console.log(`Projects: ${[...f.state.projects.keys()].join(', ')}. Sign in with any email and the API token "${FAKE_TOKEN}".`);
  console.log('Inspect: GET /__state. Reset: POST /__reset. Simulate an outage: POST /__fail {"mode":"outage"}; recover with {"mode":"none"}.');
}
