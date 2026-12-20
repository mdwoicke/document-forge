// Jira Cloud REST v3 client over fetch. Never logs or echoes the token or the Authorization header.
import type { Ctx } from '../context.ts';
import { getSite, insecureSiteMessage } from './mapping.ts';

export type JiraErrorCode = 'jira-unreachable' | 'jira-auth' | 'jira-not-found' | 'jira-invalid' | 'jira-not-configured';

export class JiraError extends Error {
  code: JiraErrorCode;
  status?: number;
  detail?: unknown;
  constructor(code: JiraErrorCode, message: string, status?: number, detail?: unknown) {
    super(message);
    this.name = 'JiraError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export interface JiraClientOptions {
  baseUrl: string;
  email: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface IssueFields { [k: string]: unknown }
export interface JiraIssue { id: string; key: string; fields?: IssueFields; properties?: Record<string, unknown> }
export interface CreatePayload { fields: IssueFields; properties?: { key: string; value: unknown }[] }
export interface BulkResult { issues: { id: string; key: string }[]; errors: { failedElementNumber: number; status?: number; elementErrors?: { errorMessages?: string[]; errors?: Record<string, string> } }[] }
export interface IssueTypeMeta { id: string; name: string; subtask: boolean; hierarchyLevel?: number }
export interface FieldMeta { fieldId: string; key?: string; name: string; required: boolean }

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class JiraClient {
  readonly baseUrl: string;
  #auth: string;               // private: never serialised
  #fetch: typeof fetch;
  #timeoutMs: number;
  #maxRetries: number;
  #sleep: (ms: number) => Promise<void>;
  #token: string;

  constructor(o: JiraClientOptions) {
    this.baseUrl = o.baseUrl.replace(/\/+$/, '');
    this.#token = o.token;
    this.#auth = 'Basic ' + Buffer.from(`${o.email}:${o.token}`).toString('base64');
    this.#fetch = o.fetchImpl ?? fetch;
    this.#timeoutMs = o.timeoutMs ?? 15_000;
    this.#maxRetries = o.maxRetries ?? 3;
    this.#sleep = o.sleep ?? defaultSleep;
  }

  toJSON() { return { baseUrl: this.baseUrl }; }

  /** Remove the token (and its base64 form) from any text before it leaves the client. */
  scrub(s: string): string {
    let out = s;
    for (const secret of [this.#token, this.#auth, this.#auth.replace(/^Basic /, '')]) if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]');
    return out;
  }

  async request<T = unknown>(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | undefined>): Promise<{ status: number; data: T }> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    let attempt = 0;
    for (;;) {
      let res: Response;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), this.#timeoutMs);
      try {
        res = await this.#fetch(url, {
          method,
          headers: { Authorization: this.#auth, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: ac.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        const timedOut = ac.signal.aborted;
        throw new JiraError('jira-unreachable', timedOut
          ? `Jira did not answer within ${Math.round(this.#timeoutMs / 1000)} seconds (${method} ${path}). Check the site address and your network, then try again.`
          : `Jira could not be reached at ${this.baseUrl}. Check the site address and your network, then try again.`,
          undefined, { cause: this.scrub(String((e as Error)?.message ?? e)) });
      }
      clearTimeout(timer);
      if (res.status === 429 && attempt < this.#maxRetries) {
        attempt++;
        await this.#sleep(retryAfterMs(res.headers.get('retry-after'), attempt));
        continue;
      }
      const text = await res.text().catch(() => '');
      let data: unknown = undefined;
      if (text) { try { data = JSON.parse(text); } catch { data = text; } }
      if (res.ok) return { status: res.status, data: data as T };
      const msg = this.scrub(jiraMessage(data));
      if (res.status === 401) throw new JiraError('jira-auth', 'Jira rejected the email and API token. Check both in the Jira settings (the token is created at id.atlassian.com under Security, API tokens).', 401);
      if (res.status === 403) throw new JiraError('jira-auth', `Jira accepted the credentials but this account is not allowed to do that (${method} ${path}). Ask a Jira admin for the Browse, Create, Edit and Delete permissions on the project.${msg ? ' Jira said: ' + msg : ''}`, 403);
      if (res.status === 429) throw new JiraError('jira-unreachable', 'Jira is rate limiting requests and did not recover after three retries. Wait a minute and try again.', 429);
      if (res.status >= 500) throw new JiraError('jira-unreachable', `Jira is not available right now (HTTP ${res.status}). Try again in a few minutes.`, res.status);
      if (res.status === 404) throw new JiraError('jira-not-found', `Jira could not find ${path.replace('/rest/api/3', '')}.${msg ? ' Jira said: ' + msg : ''}`, 404, data);
      throw new JiraError('jira-invalid', `Jira refused the request (HTTP ${res.status}).${msg ? ' Jira said: ' + msg : ''}`, res.status, data);
    }
  }

  // ---------- endpoints ----------
  async myself(): Promise<{ accountId: string; displayName: string; emailAddress?: string }> {
    return (await this.request<{ accountId: string; displayName: string; emailAddress?: string }>('GET', '/rest/api/3/myself')).data;
  }
  async project(key: string): Promise<{ id: string; key: string; name: string }> {
    return (await this.request<{ id: string; key: string; name: string }>('GET', `/rest/api/3/project/${encodeURIComponent(key)}`)).data;
  }
  async issueTypes(projectKey: string): Promise<IssueTypeMeta[]> {
    const out: IssueTypeMeta[] = [];
    let startAt = 0;
    for (let guard = 0; guard < 50; guard++) {
      const { data } = await this.request<{ issueTypes?: IssueTypeMeta[]; createMetaIssueType?: IssueTypeMeta[]; total?: number; maxResults?: number }>('GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`, undefined, { startAt, maxResults: 50 });
      const page = data.issueTypes ?? data.createMetaIssueType ?? [];
      out.push(...page);
      startAt += page.length;
      if (!page.length || data.total === undefined || startAt >= data.total) break;
    }
    return out;
  }
  async issueTypeFields(projectKey: string, issueTypeId: string): Promise<FieldMeta[]> {
    const out: FieldMeta[] = [];
    let startAt = 0;
    for (let guard = 0; guard < 50; guard++) {
      const { data } = await this.request<{ fields?: FieldMeta[]; results?: FieldMeta[]; total?: number }>('GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${encodeURIComponent(issueTypeId)}`, undefined, { startAt, maxResults: 100 });
      const page = data.fields ?? data.results ?? [];
      out.push(...page);
      startAt += page.length;
      if (!page.length || data.total === undefined || startAt >= data.total) break;
    }
    return out;
  }
  async fields(): Promise<{ id: string; name: string; custom: boolean }[]> {
    return (await this.request<{ id: string; name: string; custom: boolean }[]>('GET', '/rest/api/3/field')).data;
  }
  async linkTypes(): Promise<{ id: string; name: string; inward: string; outward: string }[]> {
    const { data } = await this.request<{ issueLinkTypes?: { id: string; name: string; inward: string; outward: string }[] }>('GET', '/rest/api/3/issueLinkType');
    return data.issueLinkTypes ?? [];
  }
  async createIssue(p: CreatePayload): Promise<{ id: string; key: string }> {
    return (await this.request<{ id: string; key: string }>('POST', '/rest/api/3/issue', p)).data;
  }
  /** At most 50 per call (documented limit). */
  async bulkCreate(ps: CreatePayload[]): Promise<BulkResult> {
    if (ps.length > 50) throw new Error('bulkCreate takes at most 50 issues per call.');
    const { data } = await this.request<Partial<BulkResult>>('POST', '/rest/api/3/issue/bulk', { issueUpdates: ps });
    return { issues: data?.issues ?? [], errors: data?.errors ?? [] };
  }
  /** `update` carries operations such as labels add/remove, so labels people added in Jira are kept. */
  async editIssue(key: string, fields: IssueFields, update?: Record<string, unknown[]>): Promise<void> {
    await this.request('PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, update && Object.keys(update).length ? { fields, update } : { fields }, { notifyUsers: false });
  }
  async getIssue(key: string, fields: string[], properties: string[] = []): Promise<JiraIssue> {
    return (await this.request<JiraIssue>('GET', `/rest/api/3/issue/${encodeURIComponent(key)}`, undefined, { fields: fields.join(','), properties: properties.length ? properties.join(',') : undefined })).data;
  }
  async deleteIssue(key: string): Promise<void> {
    await this.request('DELETE', `/rest/api/3/issue/${encodeURIComponent(key)}`);
  }
  async setProperty(key: string, prop: string, value: unknown): Promise<void> {
    await this.request('PUT', `/rest/api/3/issue/${encodeURIComponent(key)}/properties/${encodeURIComponent(prop)}`, value);
  }
  async link(type: string, inwardKey: string, outwardKey: string): Promise<void> {
    await this.request('POST', '/rest/api/3/issueLink', { type: { name: type }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } });
  }
  /** The links on an issue, from its issuelinks field. Each names the other issue on whichever side it is. */
  async issueLinks(key: string): Promise<{ id: string; type: string; otherKey: string }[]> {
    const i = await this.getIssue(key, ['issuelinks']);
    const raw = (i.fields?.issuelinks as { id?: string; type?: { name?: string }; inwardIssue?: { key?: string }; outwardIssue?: { key?: string } }[] | undefined) ?? [];
    return raw.filter((l) => l?.id).map((l) => ({ id: String(l.id), type: String(l.type?.name ?? ''), otherKey: String(l.inwardIssue?.key ?? l.outwardIssue?.key ?? '') }));
  }
  async deleteLink(id: string): Promise<void> {
    await this.request('DELETE', `/rest/api/3/issueLink/${encodeURIComponent(id)}`);
  }
  /** Enhanced JQL search with nextPageToken paging. The JQL must be bounded. */
  async searchAll(jql: string, fields: string[], properties: string[] = [], pageSize = 100, reconcileIssues: number[] = []): Promise<JiraIssue[]> {
    const out: JiraIssue[] = [];
    let nextPageToken: string | undefined;
    for (let guard = 0; guard < 1000; guard++) {
      const { data } = await this.request<{ issues?: JiraIssue[]; nextPageToken?: string | null; isLast?: boolean }>('POST', '/rest/api/3/search/jql', {
        jql, fields, maxResults: pageSize, ...(properties.length ? { properties } : {}), ...(nextPageToken ? { nextPageToken } : {}),
        ...(reconcileIssues.length ? { reconcileIssues: reconcileIssues.slice(0, 50) } : {}),
      });
      out.push(...(data.issues ?? []));
      if (!data.nextPageToken || data.isLast === true || data.nextPageToken === nextPageToken) break;
      nextPageToken = data.nextPageToken;
    }
    return out;
  }
}

function retryAfterMs(h: string | null, attempt: number): number {
  const n = h ? Number(h) : NaN;
  if (Number.isFinite(n) && n >= 0) return Math.min(n, 60) * 1000;
  if (h) { const d = Date.parse(h); if (Number.isFinite(d)) return Math.max(0, Math.min(d - Date.now(), 60_000)); }
  return Math.min(1000 * 2 ** (attempt - 1), 30_000) * (0.7 + Math.random() * 0.6);
}

function jiraMessage(data: unknown): string {
  if (!data || typeof data !== 'object') return typeof data === 'string' ? data.slice(0, 300) : '';
  const d = data as { errorMessages?: string[]; errors?: Record<string, string> };
  const parts = [...(d.errorMessages ?? []), ...Object.entries(d.errors ?? {}).map(([k, v]) => `${k}: ${v}`)];
  return parts.join('; ').slice(0, 500);
}

export interface ClientOverrides { fetchImpl?: typeof fetch; timeoutMs?: number; sleep?: (ms: number) => Promise<void> }

/** Build a client from the stored settings and the encrypted token; throws a plain message when something is missing. */
export function clientFromCtx(ctx: Ctx, o: ClientOverrides = {}): JiraClient {
  const { site, email } = getSite(ctx);
  const token = ctx.repo.getSecret('jira_token');
  const missing = [!site && 'site address', !email && 'account email', !token && 'API token'].filter(Boolean);
  if (missing.length) throw new JiraError('jira-not-configured', `Jira is not set up yet: the ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing. An admin can add ${missing.length > 1 ? 'them' : 'it'} under Jira settings.`);
  // Never send the token over plain http to another computer (a site saved before this was refused).
  const insecure = insecureSiteMessage(site);
  if (insecure) throw new JiraError('jira-not-configured', `${insecure} Nothing was sent. An admin can change the site in Settings, Jira.`);
  return new JiraClient({ baseUrl: site, email, token: token!, ...o });
}

