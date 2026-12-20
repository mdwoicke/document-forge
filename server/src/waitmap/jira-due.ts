// Reads due dates and build status from Jira when a person presses the button: one search, through the read Objectives
// already has. The status stays in the table Objectives uses; only the due dates are kept here. Nothing is written to
// Jira, and nothing reads it in the background.
import type { Ctx } from '../context.ts';
import type { ClientOverrides } from '../jira/client.ts';
import { readBuildStatus } from '../objectives/jira-status.ts';
import { replaceDue } from './store.ts';
import { isRealDate } from './seed.ts';

export interface DueRead { asked: number; withStatus: number; done: number; withDue: number; message: string }

/** Throws a JiraError with a plain message when Jira is not set up or cannot be read; nothing stored changes then. */
export async function readJiraDates(ctx: Ctx, projectId: string, deps: ClientOverrides = {}, now = new Date().toISOString()): Promise<DueRead> {
  let withDue = 0;
  const r = await readBuildStatus(ctx, projectId, deps, now, {
    fields: ['duedate'],
    onRows(list) {
      const dueOf = (v: unknown) => { const d = String(v ?? '').slice(0, 10); return isRealDate(d) ? d : undefined; };
      const due = list.map((x) => { const d = dueOf(x.issue?.fields?.duedate); return { nodeId: x.nodeId, jiraKey: x.jiraKey, ...(d ? { due: d } : {}), readAt: now }; });
      withDue = due.filter((x) => x.due).length;
      replaceDue(ctx.db, projectId, due);
    },
  });
  if (!r.asked) return { ...r, withDue: 0, message: r.message };
  return { ...r, withDue, message: `${r.message.replace(/ Nothing was changed in Jira\.$/, '')} ${withDue ? `${withDue} ${withDue === 1 ? 'has' : 'have'} a due date.` : 'None has a due date.'} Nothing was changed in Jira.` };
}
