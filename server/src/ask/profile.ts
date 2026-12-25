// What the chat knows about a project before it reads any dataset: the profile sent to the model, and the
// project list shown in the picker.
import type { Ctx } from '../context.ts';
import type { AskProject } from '../../../shared/ask.ts';
import type { StageStatus } from '../../../shared/types.ts';
import { UNGATED_STAGES } from '../routes/present.ts';
import type { AskEnv } from './types.ts';
import { clip, plural, words } from './lib.ts';
import { today } from './prompts.ts';

const STATE_WORDS: Record<StageStatus['state'], string> = {
  locked: 'not started, waiting on an earlier stage', ready: 'ready to start', running: 'running now', 'awaiting-approval': 'waiting for approval',
  approved: 'approved', stale: 'out of date', error: 'stopped with an error',
};

/** "6 of 7 stages approved, now at Documents". Counted like the Projects screen: Plan, Jira, Automation and Test progress have no approval step. */
export function standing(stages: StageStatus[], docs: number): string {
  if (!docs) return 'No source documents yet';
  const gated = stages.filter((s) => !UNGATED_STAGES.includes(s.stage)).sort((a, b) => a.n - b.n);
  const at = gated.find((s) => s.state !== 'approved');
  if (!at) return `All ${gated.length} approval stages approved`;
  return `${gated.filter((s) => s.state === 'approved').length} of ${gated.length} stages approved, now at ${at.label}`;
}

export function listAskProjects(ctx: Ctx): AskProject[] {
  const items = ctx.db.prepare("select count(*) as n, max(updated_at) as at from nodes where project_id = ? and status <> 'retired'");
  const runs = ctx.db.prepare('select max(started_at) as at from runs where project_id = ?');
  return ctx.repo.listProjects().map((p) => {
    const docs = ctx.repo.listDocs(p.id);
    const n = items.get(p.id) as { n: number; at: string | null };
    const r = runs.get(p.id) as { at: string | null };
    const updatedAt = [p.updatedAt, n.at, r.at, ...docs.map((d) => d.createdAt)].filter((x): x is string => !!x).sort().at(-1) ?? p.updatedAt;
    return { key: p.key, name: p.name, description: p.description, sample: !!p.sample, docs: docs.length, items: Number(n.n), updatedAt, standing: standing(ctx.repo.stages(p.id), docs.length) };
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Plain text: name, counts by kind and status, documents, stage states and today's date. */
export function projectProfile(env: AskEnv): string {
  const { ctx, project } = env;
  const rows = ctx.db.prepare('select kind, status, count(*) as n from nodes where project_id = ? group by kind, status').all(project.id) as { kind: string; status: string; n: number }[];
  const kinds = new Map<string, { total: number; by: string[] }>();
  let removed = 0;
  for (const r of rows) {
    if (r.status === 'retired') { removed += Number(r.n); continue; }
    const k = kinds.get(r.kind) ?? { total: 0, by: [] };
    k.total += Number(r.n); k.by.push(`${r.n} ${r.status}`);
    kinds.set(r.kind, k);
  }
  const docs = ctx.repo.listDocs(project.id);
  return [
    `Project: ${project.name} (${project.key})`,
    ...(project.description ? [`Description: ${clip(project.description, 600)}`] : []),
    `Today: ${today(env.now)}`,
    kinds.size ? 'Live items by kind (backlog holds epics, features and stories):' : 'The project has no items yet.',
    ...[...kinds.entries()].sort((a, b) => b[1].total - a[1].total).map(([k, v]) => `- ${words(k)}: ${v.total} (${v.by.join(', ')})`),
    ...(removed ? [`Removed items, not counted above: ${removed}`] : []),
    docs.length ? `${plural(docs.length, 'source document')}:` : 'No source documents have been added yet.',
    ...docs.slice(0, 40).map((d) => `- ${d.name} (${d.docType}, version ${d.currentVersion})`),
    `Stages (${standing(ctx.repo.stages(project.id), docs.length)}):`,
    ...ctx.repo.stages(project.id).map((s) => `- ${s.n}. ${s.label}: ${UNGATED_STAGES.includes(s.stage) && s.state === 'ready' ? 'open to use, has no approval step' : STATE_WORDS[s.state] ?? s.state}${s.staleCount ? `, ${plural(s.staleCount, 'item')} out of date` : ''}`),
  ].join('\n');
}
