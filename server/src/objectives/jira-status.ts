// Reads the build status of the project's stories from Jira: one search, by key, for the status field (and, when a
// caller asks, a few more fields of the same issues). Nothing is ever written to Jira. Tested against a stubbed fetch and the bundled stand-in only, never against a real Jira site.
import type { Ctx } from '../context.ts';
import type { BacklogData } from '../../../shared/types.ts';
import { clientFromCtx, JiraError, type ClientOverrides, type JiraClient, type JiraIssue } from '../jira/client.ts';
import { getLinks } from '../jira/store.ts';
import { replaceStatuses, type StatusRow } from './store.ts';

const KEY = /^[A-Z][A-Z0-9_]*-\d+$/i;
const CATEGORIES = new Set(['new', 'indeterminate', 'done']);

/** The issue found for one linked story. `issue` is left out when Jira returned none for it. */
export interface IssueRow { nodeId: string; jiraKey: string; issue?: JiraIssue }
/**
 * Ask the same single search for more fields, such as ['duedate']. `onRows` gets one row per linked story and runs inside
 * the transaction that stores the statuses, so both are saved or neither is. It is not called when no story is linked
 * to Jira, or when Jira cannot be read.
 */
export interface ExtraRead { fields: string[]; onRows(rows: IssueRow[]): void }

export interface StatusRead { asked: number; withStatus: number; done: number; message: string }

/**
 * Jira can refuse a whole search because one key in it no longer exists, naming the key. Those issues are then left
 * out and the rest asked for once more, so one deleted issue does not hide the status of all the others.
 */
async function search(client: JiraClient, keys: string[], fields: string[]): Promise<JiraIssue[]> {
  const run = (list: string[]) => client.searchAll(`key in (${list.join(', ')})`, fields);
  try { return await run(keys); } catch (e) {
    if (!(e instanceof JiraError) || e.code !== 'jira-invalid' || e.status !== 400) throw e;
    const named = new Set(((JSON.stringify(e.detail ?? '') + e.message).match(/[A-Z][A-Z0-9_]*-\d+/gi) ?? []).map((k) => k.toUpperCase()));
    const left = keys.filter((k) => !named.has(k.toUpperCase()));
    if (left.length === keys.length) throw e;
    return left.length ? run(left) : [];
  }
}

/** Throws a JiraError with a plain message when Jira is not set up or cannot be read; what was read before then stays. */
export async function readBuildStatus(ctx: Ctx, projectId: string, deps: ClientOverrides = {}, now = new Date().toISOString(), extra?: ExtraRead): Promise<StatusRead> {
  const client = clientFromCtx(ctx, deps);
  const links = getLinks(ctx.db, projectId);
  const stories = ctx.repo.nodes<BacklogData>(projectId, { kind: 'backlog' })
    .filter((s) => s.status !== 'retired' && Number(s.data?.level ?? 3) === 3)
    .flatMap((s) => { const l = links.get(s.id); return l && KEY.test(l.jiraKey) ? [l] : []; });
  if (!stories.length) return { asked: 0, withStatus: 0, done: 0, message: 'No story has a Jira issue yet, so there is nothing to read. Push the backlog on the Jira screen first.' };

  const issues = await search(client, [...new Set(stories.map((l) => l.jiraKey))], [...new Set(['status', ...(extra?.fields ?? [])])]);
  const byKey = new Map(issues.map((i) => [String(i.key).toUpperCase(), i]));
  // an issue moved to another Jira project comes back under its new key, with the same id
  const byId = new Map(issues.filter((i) => i.id).map((i) => [String(i.id), i]));
  const issueOf = (l: (typeof stories)[number]) => byKey.get(l.jiraKey.toUpperCase()) ?? (l.jiraId ? byId.get(l.jiraId) : undefined);
  const rows: StatusRow[] = stories.map((l) => {
    const i = issueOf(l);
    const s = i?.fields?.status as { name?: unknown; statusCategory?: { key?: unknown } } | null | undefined;
    const category = String(s?.statusCategory?.key ?? '');
    return { nodeId: l.nodeId, jiraKey: l.jiraKey, readAt: now, ...(CATEGORIES.has(category) ? { category: category as StatusRow['category'], ...(s?.name ? { statusName: String(s.name) } : {}) } : {}) };
  });
  ctx.repo.transaction(() => {
    replaceStatuses(ctx.db, projectId, rows);
    extra?.onRows(stories.map((l) => { const issue = issueOf(l); return { nodeId: l.nodeId, jiraKey: l.jiraKey, ...(issue ? { issue } : {}) }; }));
  });
  const asked = rows.length;
  const withStatus = rows.filter((r) => r.category).length;
  const done = rows.filter((r) => r.category === 'done').length;
  const linked = `${asked} linked ${asked === 1 ? 'story' : 'stories'}`;
  const message = withStatus
    ? `Read the status of ${withStatus} of ${linked} from Jira: ${done} done.${withStatus < asked ? ` Jira gave no status for the other ${asked - withStatus}.` : ''} Nothing was changed in Jira.`
    : `Jira answered, but gave no status for any of the ${linked}, so build status stays "No data".`;
  return { asked, withStatus, done, message };
}
