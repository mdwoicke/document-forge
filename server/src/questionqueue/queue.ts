// The open-question queue (contract and wording in shared/questionqueue.ts). A pure read, no model. Which stories a
// question holds, its state and its role come from holds/holds.ts; source sentences from the trace links; packs from
// share/store.ts. Only the age is worked out here (clock.ts).
import type { Ctx } from '../context.ts';
import type { QuestionData, Sentence } from '../../../shared/types.ts';
import type { Clock, ClockDate, PackPast, QuestionQueue, QueueGroup, QueueItem, QueuePack, QueueSource } from '../../../shared/questionqueue.ts';
import { NO_ROLE_KEY, NO_ROLE_LABEL, NO_SECTION_KEY, NO_SECTION_LABEL, queueDate } from '../../../shared/questionqueue.ts';
import type { SharePack } from '../../../shared/share.ts';
import { localToday } from '../gates/dates.ts';
import { byNodeId, loadGraph, stories } from '../docs/graph.ts';
import { buildHolds } from '../holds/holds.ts';
import { homeRoles, normRole, sameRole } from '../home/home.ts';
import { HOLIDAY_CALENDAR } from '../plan/holidays.ts';
import { computePlan } from '../plan/planner.ts';
import { listPacks } from '../share/store.ts';
import { isRole as readsAsRole } from '../stakeholders/extract.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { maskDeep, nameGuard, type NameGuard } from '../waitmap/parties.ts';
import { dayOf, questionClock } from './clock.ts';
import { packExports, packReplies, qualityRuns, questionHistory, readFollowUp } from './store.ts';

export const AGE_NOTE = `Working days: Monday to Friday, less ${HOLIDAY_CALENDAR} (the plan's calendar). The first day is not counted, so a question raised today has been open less than 1 working day (0 in the CSV). Days are calendar days where the server runs.`;

const SOMEONE = 'a named person';
/** A role as it may be shown. A person's name becomes the role the name guard gives; '' when it gives none. */
export function roleShown(raw: string, guard: NameGuard): string {
  if (!guard.has(raw)) return raw;
  const masked = guard.mask(raw);
  const given = [...masked.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]).find((r) => r !== SOMEONE);
  const rest = masked.replace(/\[[^\]]+\]/g, ' ').replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '').replace(/\s+/g, ' ');
  return readsAsRole(rest) && !/\]['\u2019]s\b/.test(masked) ? rest : given ?? '';
}

/** Times become the calendar day where the server runs, so every reader sees the same date. */
const onDay = (d: ClockDate): ClockDate => (d.at === undefined ? d : { ...d, at: dayOf(d.at) });
const clockDays = (c: Clock): Clock => ({
  ...c, ...(c.raisedAt ? { raisedAt: dayOf(c.raisedAt) } : {}), openSince: onDay(c.openSince), withRoleSince: onDay(c.withRoleSince),
  ...(c.assumedSince ? { assumedSince: onDay(c.assumedSince) } : {}), ...(c.wordingChangedAt ? { wordingChangedAt: dayOf(c.wordingChangedAt) } : {}),
});

/** Groups role names that mean the same role, with the spelling Role home shows. */
function roleGroups(names: string[]): { of(role: string): { key: string; label: string }; spellings(key: string): string[] } {
  const label = new Map(names.map((n) => [normRole(n), n]));
  return {
    of(role) {
      if (!role) return { key: NO_ROLE_KEY, label: NO_ROLE_LABEL };
      const exact = label.get(normRole(role));
      const hit = exact ?? names.find((n) => sameRole(n, role)) ?? role;
      return { key: normRole(hit) || hit, label: hit };
    },
    spellings: (key) => names.filter((n) => normRole(n) === key),
  };
}

/** Every open or assumed question, with its age, whether anyone was asked, and what waits. Days are counted to `now`. */
export function buildQueue(ctx: Ctx, projectId: string, now: Date = new Date()): QuestionQueue {
  const g = loadGraph(ctx, projectId);
  const pid = g.project.id;
  const plan = computePlan(g);
  const links = buildLinks(ctx, pid, g);
  const holds = buildHolds(ctx, pid, g, plan, links);
  const today = localToday(now);
  const guard = nameGuard(g, ctx.db);
  const shown = (role: string) => roleShown(role, guard);
  const followUp = readFollowUp(ctx.db, pid);
  const history = questionHistory(ctx.db, pid);

  // ---------- packs: which ones name each question ----------
  const exported = packExports(ctx.db, pid);
  const replies = packReplies(ctx.db, pid);
  const packsOf = new Map<string, SharePack[]>();
  for (const p of listPacks(ctx, pid)) {
    const ids = new Set(p.items.filter((i) => i.itemKind === 'question' || i.itemKind === 'assumption').flatMap((i) => i.nodeIds));
    for (const id of ids) (packsOf.get(id) ?? packsOf.set(id, []).get(id)!).push(p);
  }

  // ---------- source sentences ----------
  const docs = ctx.repo.listDocs(pid);
  const docRank = new Map([...docs].sort((a, b) => Number(!!b.primary) - Number(!!a.primary)).map((d, i) => [d.id, i]));
  const docOf = new Map(docs.map((d) => [d.id, { doc: d, versions: new Map(ctx.repo.listDocVersions(d.id).map((v) => [v.id, v.version])) }]));
  type Source = QueueSource & { docId: string };
  const own = (s: Sentence | undefined): Source[] => {
    const d = s && docOf.get(s.docId);
    if (!s || !d) return [];
    return [{ docId: s.docId, docName: d.doc.name, version: d.versions.get(s.docVersionId) ?? d.doc.currentVersion, section: s.sectionPath.join(' > '), sentenceId: s.id, idx: s.idx, via: 'question' }];
  };
  const reqSources = new Map(links.requirements.map((r) => [r.id, r.sources.map((s): Source => ({ docId: s.docId, docName: s.docName, version: s.version, section: s.section, sentenceId: s.sentenceId, idx: s.idx, via: 'requirement' }))]));

  // ---------- groups ----------
  const roles = roleGroups(homeRoles(g, []).map((r) => r.role).filter((r) => !guard.has(r)));
  const roleRows = new Map<string, QueueGroup>();
  const sectionRows = new Map<string, QueueGroup & { rank: [number, number] }>();
  const blank = (key: string, label: string): QueueGroup => ({ key, label, open: 0, assumed: 0, blocking: 0, holding: 0, notInAPack: 0, undated: 0 });
  const add = (row: QueueGroup, x: QueueItem) => {
    row[x.state]++;
    if (x.blocking) row.blocking++;
    if (x.holds.length) row.holding++;
    if (x.asked === 'not-in-a-pack') row.notInAPack++;
    const days = x.clock.openSince.workingDays;
    if (days === undefined) row.undated++; else row.oldestWorkingDays = Math.max(row.oldestWorkingDays ?? 0, days);
  };

  const items: QueueItem[] = [];
  for (const h of holds.questions) {
    if (h.state === 'answered') continue;
    const q = g.get<QuestionData>(h.id)!;
    const clock = questionClock(q, history.get(h.id) ?? [], now, shown);
    const roleName = shown(h.role); const firstRole = shown(h.firstRole);
    const role = roles.of(roleName);

    const packs = (packsOf.get(h.id) ?? []).flatMap((p): QueuePack[] => {
      // an id can be used again after a regeneration: a pack from before this question existed asked something else
      if (clock.raisedAt && p.createdAt < clock.raisedAt) return [];
      const past: PackPast | undefined = p.status === 'closed' ? 'closed'
        : p.kind === 'partner' || !p.audienceKey.startsWith('role:') || !sameRole(shown(p.audienceLabel), roleName) ? 'other-audience'
          : clock.openSince.basis === 'reopened' && p.createdAt < clock.openSince.at! ? 'before-reopened' : undefined;
      const exportedAt = exported.get(p.id); const replyImportedAt = replies.get(p.id);
      const passed = !past && p.status === 'prepared' && !!p.replyBy && dayOf(p.replyBy) < today;
      return [{
        id: p.id, kind: p.kind, status: p.status, audience: shown(p.audienceLabel) || SOMEONE, preparedAt: dayOf(p.createdAt), ...(exportedAt ? { exportedAt: dayOf(exportedAt) } : {}),
        ...(p.replyBy ? { replyBy: dayOf(p.replyBy) } : {}), ...(passed ? { replyByPassed: true } : {}), ...(replyImportedAt ? { replyImportedAt: dayOf(replyImportedAt) } : {}), ...(past ? { past } : {}),
      }];
    });
    const asking = packs.filter((p) => !p.past);

    const seen = new Set<string>();
    const sources = [...q.citations.flatMap((c) => own(ctx.repo.sentence(c.sentenceId))), ...h.requirements.flatMap((r) => reqSources.get(r.id) ?? [])]
      .filter((s) => !seen.has(s.sentenceId) && !!seen.add(s.sentenceId));
    const at = sources[0];
    const sectionKey = at ? `${at.docId}|${guard.mask(at.section)}` : NO_SECTION_KEY;

    const waited = clock.withRoleSince.workingDays;
    const item: QueueItem = {
      id: h.id, question: h.question, why: h.why, state: h.state, ...(h.assumedNoValue ? { assumedNoValue: true } : {}), blocking: h.blocking,
      role: roleName, ...(firstRole && firstRole !== roleName ? { firstRole } : {}), roleKey: role.key, sectionKey,
      clock: clockDays(clock), asked: asking.some((p) => p.status === 'reply-imported') ? 'reply-imported' : asking.some((p) => p.exportedAt) ? 'exported' : asking.length ? 'in-a-pack' : 'not-in-a-pack', packs,
      section: at?.section ?? '', sources: sources.map(({ docId: _docId, ...s }) => s), requirements: h.requirements,
      holds: h.holds, holdsPlanned: h.holdsPlanned.length, related: h.related.length,
      ...(h.pole ? { pole: h.pole } : {}), ...(h.notOnPlan ? { notOnPlan: h.notOnPlan } : {}),
      ...(waited === undefined ? {} : { pastFollowUp: waited > followUp.days }),
    };
    items.push(item);

    const r = roleRows.get(role.key) ?? roleRows.set(role.key, { ...blank(role.key, role.label), names: roles.spellings(role.key) }).get(role.key)!;
    if (roleName && !r.names!.includes(roleName)) r.names!.push(roleName);
    add(r, item);
    const rank: [number, number] = at ? [docRank.get(at.docId) ?? docs.length, at.idx] : [Infinity, 0];
    const s = sectionRows.get(sectionKey) ?? sectionRows.set(sectionKey, {
      ...blank(sectionKey, at ? at.section || 'Text before the first heading' : NO_SECTION_LABEL), ...(at ? { docName: at.docName } : {}), rank,
    }).get(sectionKey)!;
    s.rank[1] = Math.min(s.rank[1], rank[1]);
    add(s, item);
  }
  const started = (x: QueueItem) => x.clock.openSince.at ?? '9999';
  items.sort((a, b) => started(a).localeCompare(started(b)) || byNodeId(a, b));

  const n = (pred: (x: QueueItem) => boolean) => items.filter(pred).length;
  const runs = qualityRuns(ctx, pid);
  const notes = [
    ...(runs.count > 1 ? [`The quality gate ran again on ${queueDate(runs.lastAt)}. A question it wrote again under a new id starts from that day.`] : []),
    'A question answered from the source documents when it was written was never open, so it is not listed here.',
  ];
  return {
    projectKey: g.project.key, generatedAt: now.toISOString(), today, ageNote: AGE_NOTE, followUp,
    // read from the plan itself, not the stage, so it never disagrees with Role home and Long poles
    work: !stories(g).length ? 'no-backlog' : !plan.sprints.some((s) => s.stories.length) ? 'no-plan' : 'planned',
    ...maskDeep({
    items,
    roles: [...roleRows.values()].sort((a, b) => Number(a.key === NO_ROLE_KEY) - Number(b.key === NO_ROLE_KEY) || a.label.localeCompare(b.label, 'en')),
    sections: [...sectionRows.values()].sort((a, b) => (a.rank[0] === b.rank[0] ? 0 : a.rank[0] - b.rank[0]) || a.rank[1] - b.rank[1]).map(({ rank: _rank, ...s }) => s),
    }, guard),
    totals: {
      open: n((x) => x.state === 'open'), assumed: n((x) => x.state === 'assumed'), blocking: n((x) => x.blocking),
      holding: n((x) => x.holds.length > 0), storiesHeld: new Set(items.flatMap((x) => x.holds.map((s) => s.id))).size,
      notInAPack: n((x) => x.asked === 'not-in-a-pack'), pastFollowUp: n((x) => !!x.pastFollowUp), replyByPassed: n((x) => x.packs.some((p) => p.replyByPassed)),
      undated: n((x) => x.clock.openSince.at === undefined), answered: holds.totals.answered,
    },
    qualityRuns: runs, notes,
  };
}

/** Whether a role asked for in an address or an export is the role of an item. */
export const isRole = (x: QueueItem, q: QuestionQueue, role: string) =>
  x.roleKey === role || (x.roleKey !== NO_ROLE_KEY && (sameRole(x.role, role) || sameRole(q.roles.find((r) => r.key === x.roleKey)?.label ?? '', role)));
