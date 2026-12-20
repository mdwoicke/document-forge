// Quality gate presentation, derived at read time (never stored, never sent to a model):
//  - a cap on the score a requirement is shown with when its own issues include a wrong trace or a conflict, it is
//    in an unsettled conflict, or the source id it traces to no longer exists (the stored score is unchanged);
//  - for questions, whether the role they are addressed to is named in any of the project's documents, and if not
//    the closest role the documents do name, with the person named for it.
import type { Ctx } from '../context.ts';
import type { GraphNode, NodeDerived, QuestionData, RequirementData } from '../../../shared/types.ts';
import { unsettledRequirements } from '../graph/unsettled.ts';
import { listRipples, rowText } from '../pipeline/ripple.ts';
import { traceTargets } from '../pipeline/ripple-live.ts';
import { stakeholderRegister } from '../stakeholders/load.ts';

export const SCORE_CAP = 60;

// ---------- roles ----------

const DROP = new Set(['the', 'a', 'an', 'of', 'and', 'for', 'to']);
/** Near-synonyms: words that name the same kind of role ("Business Sponsor" and "Executive Sponsor"). */
const SAME: Record<string, string> = { executive: 'sponsor-kind', business: 'sponsor-kind', manager: 'lead-kind', lead: 'lead-kind', head: 'lead-kind', owner: 'owner-kind', officer: 'lead-kind' };
const roleWords = (r: string) => r.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !DROP.has(w)).map((w) => w.replace(/s$/, ''));

/** True when two role names are the same role: equal words, or every word of one is in the other (at least two words). */
export function sameRole(a: string, b: string): boolean {
  const x = roleWords(a); const y = roleWords(b);
  if (!x.length || !y.length) return false;
  const [small, big] = x.length <= y.length ? [x, y] : [y, x];
  if (small.join(' ') === big.join(' ')) return true;
  return small.length >= 2 && small.every((w) => big.includes(w));
}

/** 0..1: shared words (near-synonyms count as half a word) over all words. */
export function roleCloseness(a: string, b: string): number {
  const x = roleWords(a); const y = roleWords(b);
  if (!x.length || !y.length) return 0;
  let shared = 0;
  const used = new Set<number>();
  for (const w of x) {
    let j = y.findIndex((v, k) => !used.has(k) && v === w);
    if (j >= 0) { used.add(j); shared += 1; continue; }
    j = y.findIndex((v, k) => !used.has(k) && SAME[v] && SAME[v] === SAME[w]);
    if (j >= 0) { used.add(j); shared += 0.75; }
  }
  return shared / (x.length + y.length - shared);
}

export interface RoleCheck { named: boolean; closest?: string; closestName?: string }

/** A checker for one project: is a role named in the documents (a stakeholder with at least one place in them)? */
export function roleChecker(ctx: Pick<Ctx, 'db' | 'repo' | 'dataDir'>, projectId: string): (role: string) => RoleCheck {
  let named: { role: string; name?: string; places: number }[] = [];
  try {
    named = stakeholderRegister(ctx, projectId).stakeholders
      .filter((s) => s.role && s.places > 0 && s.mentions.length > 0)
      .map((s) => ({ role: s.role!, ...(s.nameStatus === 'named' && s.name ? { name: s.name } : {}), places: s.places }));
  } catch { return () => ({ named: true }); }
  const memo = new Map<string, RoleCheck>();
  return (role: string) => {
    const key = role.trim();
    if (!key) return { named: true };
    if (memo.has(key)) return memo.get(key)!;
    let out: RoleCheck;
    if (!named.length || named.some((s) => sameRole(s.role, key))) out = { named: true };
    else {
      const best = named.map((s) => ({ s, score: roleCloseness(key, s.role) })).filter((x) => x.score >= 0.25)
        .sort((a, b) => b.score - a.score || b.s.places - a.s.places)[0];
      out = best ? { named: false, closest: best.s.role, ...(best.s.name ? { closestName: best.s.name } : {}) } : { named: false };
    }
    memo.set(key, out);
    return out;
  };
}

// ---------- score caps ----------

/** Requirement id -> why its score is shown as SCORE_CAP at most. */
export function scoreCaps(ctx: Pick<Ctx, 'repo' | 'db'>, projectId: string, reqs: GraphNode<RequirementData>[]): Map<string, string> {
  const out = new Map<string, string>();
  const candidates = reqs.filter((r) => (r.data?.quality?.overall ?? 0) > SCORE_CAP);
  if (!candidates.length) return out;
  const live = ctx.repo.nodes(projectId).filter((n) => n.status !== 'retired');
  const unsettled = unsettledRequirements(live, ctx.repo.edges(projectId, { type: ['raises', 'conflicts'] }));
  const liveRefs = new Set(live.filter((n) => n.kind === 'requirement').map((n) => (n.data as RequirementData).sourceRef).filter(Boolean) as string[]);
  // Source ids present in the current version of any document.
  let currentRefs: Set<string> | undefined;
  const current = () => {
    if (currentRefs) return currentRefs;
    currentRefs = new Set();
    for (const d of ctx.repo.listDocs(projectId)) {
      const v = ctx.repo.getDocVersion(d.id, d.currentVersion);
      if (v) for (const s of ctx.repo.sentences(v.id)) { const ref = rowText(s).ref; if (ref) currentRefs.add(ref); }
    }
    return currentRefs;
  };
  // Source ids an approved change ripple removed (a requirements tracker may still list them).
  let removedRefs: Set<string> | undefined;
  const removed = () => {
    if (removedRefs) return removedRefs;
    removedRefs = new Set();
    try {
      for (const rp of listRipples(ctx as Ctx, projectId)) {
        if (rp.state === 'proposed' || rp.state === 'dismissed') continue;
        for (const c of rp.requirementChanges) {
          if (c.change !== 'removed') continue;
          const s0 = c.sentenceIds[0] ? ctx.repo.sentence(c.sentenceIds[0]) : undefined;
          const ref = c.ref ?? (s0 ? rowText(s0).ref : undefined);
          if (ref) removedRefs.add(ref);
        }
      }
    } catch { /* no ripples table yet */ }
    return removedRefs;
  };
  for (const r of candidates) {
    const why: string[] = [];
    const issues = r.data.quality?.issues ?? [];
    if (issues.some((i) => /\btrac(e|es|ed|ing)\b/i.test(`${i.note} ${i.suggestion ?? ''}`))) why.push('its own issues include a wrong trace');
    if (issues.some((i) => i.dimension === 'conflict')) why.push('its own issues include a conflict');
    const u = unsettled.get(r.id);
    if (u?.conflicts.length) why.push(`it is in an open conflict with ${u.conflicts.join(', ')}`);
    const gone = [...new Set(r.citations.flatMap((c) => traceTargets(ctx.repo.sentence(c.sentenceId))))].filter((t) => !liveRefs.has(t) && (removed().has(t) || !current().has(t)));
    if (gone.length) why.push(`it traces to ${gone.join(', ')}, which ${gone.length === 1 ? 'was' : 'were'} removed from the source documents`);
    if (why.length) out.set(r.id, `Shown as ${SCORE_CAP} at most because ${why.join(' and ')}. The model scored it ${r.data.quality!.overall}.`);
  }
  return out;
}

/** Adds scoreCap and the role notes to requirement and question nodes. Other nodes pass through. */
export function withQualityDerived(ctx: Pick<Ctx, 'db' | 'repo' | 'dataDir'>, projectId: string, nodes: GraphNode[]): GraphNode[] {
  const reqs = nodes.filter((n) => n.kind === 'requirement') as GraphNode<RequirementData>[];
  const qs = nodes.filter((n) => n.kind === 'question');
  if (!reqs.length && !qs.length) return nodes;
  const caps = reqs.length ? scoreCaps(ctx, projectId, reqs) : new Map<string, string>();
  const check = qs.length ? roleChecker(ctx, projectId) : undefined;
  return nodes.map((n) => {
    const extra: NodeDerived = {};
    if (n.kind === 'requirement' && caps.has(n.id)) { extra.scoreCap = SCORE_CAP; extra.scoreCapReason = caps.get(n.id); }
    if (n.kind === 'question' && check) {
      const d = n.data as QuestionData;
      const role = (d.readdressedTo ?? d.addressedTo ?? '').trim();
      if (d.readdressedTo && d.readdressedTo !== d.addressedTo) extra.addressedToNow = d.readdressedTo;
      const c = check(role);
      if (!c.named) { extra.roleNotInDocuments = true; if (c.closest) extra.closestRole = c.closest; if (c.closestName) extra.closestRoleName = c.closestName; }
    }
    return Object.keys(extra).length ? { ...n, derived: { ...(n.derived ?? {}), ...extra } } : n;
  });
}
