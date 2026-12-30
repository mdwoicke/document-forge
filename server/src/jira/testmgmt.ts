// Xray Cloud and Zephyr Scale Cloud adapters behind small interfaces (see RESEARCH.md section c).
// Both are coded against the vendors' documented cloud APIs and tested against fakes only.
import { JiraError } from './client.ts';

export interface TestStepIn { action: string; data?: string; expected: string }

export interface XrayApi {
  /** Adds the steps, in order, to an existing Xray Test issue (by Jira issue id). */
  addSteps(issueId: string, steps: TestStepIn[]): Promise<void>;
}
export interface ZephyrApi {
  createTestCase(input: { projectKey: string; name: string; objective?: string; precondition?: string; labels?: string[] }): Promise<{ id: number | string; key: string }>;
  setSteps(testCaseKey: string, steps: TestStepIn[]): Promise<void>;
  linkIssue(testCaseKey: string, issueId: number): Promise<void>;
}

interface HttpOpts { fetchImpl?: typeof fetch; timeoutMs?: number }

async function call(service: string, url: string, init: RequestInit & { secret?: string }, o: HttpOpts): Promise<unknown> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 15_000);
  let res: Response;
  try {
    res = await (o.fetchImpl ?? fetch)(url, { ...init, signal: ac.signal });
  } catch {
    throw new JiraError('jira-unreachable', `${service} could not be reached. Check the network and the ${service} address, then try again.`);
  } finally { clearTimeout(timer); }
  const text = await res.text().catch(() => '');
  let data: unknown = text;
  try { data = text ? JSON.parse(text) : undefined; } catch { /* keep text */ }
  const scrub = (s: string) => (init.secret ? s.split(init.secret).join('[redacted]') : s);
  if (res.status === 401 || res.status === 403) throw new JiraError('jira-auth', `${service} rejected the stored credentials. An admin can update them under Jira settings.`, res.status);
  if (res.status >= 500 || res.status === 429) throw new JiraError('jira-unreachable', `${service} is not available right now (HTTP ${res.status}). Try again in a few minutes.`, res.status);
  if (!res.ok) throw new JiraError('jira-invalid', `${service} refused the request (HTTP ${res.status}): ${scrub(typeof data === 'string' ? data : JSON.stringify(data)).slice(0, 300)}`, res.status);
  return data;
}

export class XrayCloud implements XrayApi {
  #baseUrl: string; #clientId: string; #clientSecret: string; #o: HttpOpts; #token: string | undefined;
  constructor(o: { baseUrl: string; clientId: string; clientSecret: string } & HttpOpts) {
    this.#baseUrl = o.baseUrl.replace(/\/+$/, ''); this.#clientId = o.clientId; this.#clientSecret = o.clientSecret; this.#o = o;
  }
  toJSON() { return { baseUrl: this.#baseUrl }; }
  async #auth(): Promise<string> {
    if (this.#token) return this.#token;
    const data = await call('Xray', `${this.#baseUrl}/api/v2/authenticate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: this.#clientId, client_secret: this.#clientSecret }), secret: this.#clientSecret,
    }, this.#o);
    // Documented: the token comes back as a JSON string.
    const tok = typeof data === 'string' ? data.replace(/^"|"$/g, '') : '';
    if (!tok) throw new JiraError('jira-invalid', 'Xray did not return an access token.');
    this.#token = tok;
    return tok;
  }
  async addSteps(issueId: string, steps: TestStepIn[]): Promise<void> {
    const tok = await this.#auth();
    for (const s of steps) {
      const query = 'mutation AddStep($issueId: String!, $step: CreateStepInput!) { addTestStep(issueId: $issueId, step: $step) { id } }';
      const data = await call('Xray', `${this.#baseUrl}/api/v2/graphql`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ query, variables: { issueId, step: { action: s.action, data: s.data ?? '', result: s.expected } } }), secret: tok,
      }, this.#o) as { errors?: { message: string }[] };
      if (data?.errors?.length) throw new JiraError('jira-invalid', `Xray refused a test step: ${data.errors.map((e) => e.message).join('; ').slice(0, 300)}`);
    }
  }
}

export class ZephyrCloud implements ZephyrApi {
  #baseUrl: string; #token: string; #o: HttpOpts;
  constructor(o: { baseUrl: string; token: string } & HttpOpts) { this.#baseUrl = o.baseUrl.replace(/\/+$/, ''); this.#token = o.token; this.#o = o; }
  toJSON() { return { baseUrl: this.#baseUrl }; }
  #h() { return { 'Content-Type': 'application/json', Authorization: `Bearer ${this.#token}` }; }
  async createTestCase(input: { projectKey: string; name: string; objective?: string; precondition?: string; labels?: string[] }) {
    const d = await call('Zephyr Scale', `${this.#baseUrl}/testcases`, { method: 'POST', headers: this.#h(), body: JSON.stringify(input), secret: this.#token }, this.#o) as { id: number; key: string };
    if (!d?.key) throw new JiraError('jira-invalid', 'Zephyr Scale did not return a test case key.');
    return d;
  }
  async setSteps(key: string, steps: TestStepIn[]) {
    // Documented: creation adds one empty step, so the first batch overwrites; at most 100 per request.
    for (let i = 0; i < Math.max(steps.length, 1); i += 100) {
      const items = steps.slice(i, i + 100).map((s) => ({ inline: { description: s.action, testData: s.data ?? '', expectedResult: s.expected } }));
      if (!items.length) break;
      await call('Zephyr Scale', `${this.#baseUrl}/testcases/${encodeURIComponent(key)}/teststeps`, { method: 'POST', headers: this.#h(), body: JSON.stringify({ mode: i === 0 ? 'OVERWRITE' : 'APPEND', items }), secret: this.#token }, this.#o);
    }
  }
  async linkIssue(key: string, issueId: number) {
    await call('Zephyr Scale', `${this.#baseUrl}/testcases/${encodeURIComponent(key)}/links/issues`, { method: 'POST', headers: this.#h(), body: JSON.stringify({ issueId }), secret: this.#token }, this.#o);
  }
}
