// Puts the stored rules together with the requirements as they stand now, merges a new draft into the table without
// touching anything a person decided, and checks what a person sends in.
import {
  OPS_FOR, conflictSentence, defaultMember, evaluate, isLive, pairKey, ruleSentence,
  type Condition, type Member, type Outcome, type PlayCase, type PlayField, type PlayRule, type Playground, type RuleOrigin, type RuleSource,
} from '../../../shared/ruleplay.ts';
import type { DataElementData, GraphNode, Project, QuestionData, RequirementData } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { rowText } from '../pipeline/ripple.ts';
import { draftFromRules, type DraftElement, type DraftRequirement, type DraftRule, type FieldDef } from './draft-rules.ts';
import { buildFields } from './fields.ts';
import type { RuleplayStore, StoredCase, StoredRule } from './store.ts';

type Req = GraphNode<RequirementData>;
export const liveRequirements = (ctx: Ctx, projectId: string): Req[] => ctx.repo.nodes<RequirementData>(projectId, { kind: 'requirement' }).filter((r) => r.status !== 'retired' && !!r.data?.statement);
export const asDraftRequirement = (r: Req): DraftRequirement => ({ id: r.id, statement: r.data.statement, type: r.data.type, sentences: r.citations.map((c) => c.sentenceId) });
export const draftElements = (ctx: Ctx, projectId: string): DraftElement[] => ctx.repo.nodes<DataElementData>(projectId, { kind: 'data-element' }).filter((n) => n.status !== 'retired' && !!n.data?.name).map((n) => ({ name: n.data.name, allowedValues: n.data.allowedValues }));

/** The sentences a requirement cites, each wording once, without the table scaffolding around it. */
export function sourcesOf(ctx: Ctx, projectId: string, r: Req | undefined): RuleSource[] {
  const docs = new Map(ctx.repo.listDocs(projectId).map((d) => [d.id, d.name])); const out: RuleSource[] = []; const seen = new Set<string>();
  for (const c of r?.citations ?? []) {
    const s = ctx.repo.sentence(c.sentenceId); if (!s) continue;
    const text = rowText(s).text; if (seen.has(text)) continue;
    seen.add(text); out.push({ sentenceId: s.id, label: `S-${s.idx}`, doc: docs.get(s.docId), text });
  }
  return out;
}

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
/** A person confirmed, edited or dismissed it: a new draft leaves it alone. */
const isDecided = (r: StoredRule) => r.status !== 'proposed' || r.origin === 'person';

export function presentRules(ctx: Ctx, projectId: string, stored: StoredRule[]): PlayRule[] {
  const reqs = new Map(liveRequirements(ctx, projectId).map((r) => [r.id, r]));
  const questions = new Map(ctx.repo.nodes<QuestionData>(projectId, { kind: 'question' }).filter((q) => q.status !== 'retired' && !q.data.answer).map((q) => [q.id, q.data.question]));
  const edges = ctx.repo.edges(projectId, { type: ['raises', 'conflicts'] });
  return stored.flatMap((r) => {
    const req = reqs.get(r.requirementId);
    const changed = !isDecided(r) || r.status === 'dismissed' ? undefined : !req ? 'removed' as const : same(req.data.statement, r.statement) ? undefined : 'reworded' as const;
    if (!req && !isDecided(r)) return []; // an untouched proposal of a requirement that is gone says nothing
    const { fields: _fields, statement, ...rest } = r;
    return [{
      ...rest, statement: req?.data.statement ?? statement, sources: sourcesOf(ctx, projectId, req),
      ...(changed ? { changed } : {}), ...(changed === 'reworded' ? { confirmedStatement: statement } : {}),
      questions: edges.filter((e) => e.type === 'raises' && e.from === r.requirementId && questions.has(e.to)).map((e) => ({ id: e.to, question: questions.get(e.to)! })),
      knownConflicts: edges.filter((e) => e.type === 'conflicts' && (e.from === r.requirementId || e.to === r.requirementId)).map((e) => ({ requirementId: e.from === r.requirementId ? e.to : e.from, ...(e.note ? { note: e.note } : {}) })),
    }];
  });
}
export function fieldsOf(stored: StoredRule[]): PlayField[] {
  const shown = buildFields(stored.filter((r) => r.status !== 'dismissed')); const keys = new Set(shown.map((f) => f.key));
  return [...shown, ...buildFields(stored.filter((r) => r.status === 'dismissed')).filter((f) => !keys.has(f.key)).map((f) => ({ ...f, hidden: true }))];
}

export function playground(ctx: Ctx, project: Project, store: RuleplayStore): Playground {
  const stored = store.rules(); const rules = presentRules(ctx, project.id, stored); const present = new Set(rules.map((r) => r.id));
  const fields = fieldsOf(stored.filter((r) => present.has(r.id))); const meta = store.meta(); const n = liveRequirements(ctx, project.id).length;
  const at = (f: (r: PlayRule) => boolean) => rules.filter(f).length;
  return {
    projectKey: project.key, state: rules.length ? 'ready' : n ? 'not-drafted' : 'no-requirements', requirements: n, fields, rules,
    cases: store.cases().map((c) => presentCase(c, fields, rules)),
    counts: { drafted: at((r) => r.scope === 'member' && r.status !== 'dismissed'), confirmed: at((r) => isLive(r)), proposed: at((r) => r.scope === 'member' && r.status === 'proposed'), dismissed: at((r) => r.status === 'dismissed'), changed: at((r) => !!r.changed), file: at((r) => r.scope === 'file') },
    skipped: meta.skipped, ...(meta.draftedAt ? { draftedAt: meta.draftedAt } : {}), notes: meta.notes,
  };
}
function presentCase({ key, ...c }: StoredCase, fields: PlayField[], rules: PlayRule[]): PlayCase {
  const e = evaluate({ ...defaultMember(fields), ...c.member }, rules);
  return { ...c, ...(c.conflict ? { pair: key.split('|') as [string, string] } : {}), stillHolds: c.conflict ? e.conflicts.some((p) => pairKey(p.a, p.b) === key) : e.outcome === c.outcome };
}

// ---------- drafting ----------

/** Puts a new draft into the table. What a person decided stays; an untouched proposal is replaced when its requirement was read again, or is gone. */
export function mergeDraft(have: StoredRule[], drafted: DraftRule[], origin: RuleOrigin, statements: Map<string, string>): { rules: StoredRule[]; added: number; kept: number } {
  // a dismissal holds for the wording that was dismissed: a reworded requirement is read afresh
  const kept = have.filter((r) => isDecided(r) && !(r.status === 'dismissed' && statements.has(r.requirementId) && !same(statements.get(r.requirementId)!, r.statement))); const locked = new Set(kept.map((r) => r.requirementId));
  const fresh = drafted.filter((d) => statements.has(d.requirementId) && !locked.has(d.requirementId)); const covered = new Set(fresh.map((d) => d.requirementId));
  const others = have.filter((r) => !isDecided(r) && statements.has(r.requirementId) && !covered.has(r.requirementId) && r.origin !== origin);
  const used = new Set([...kept, ...others].map((r) => r.id)); const added: StoredRule[] = [];
  for (const d of fresh) {
    let i = 1; while (used.has(`${d.requirementId}-R${i}`)) i++;
    const id = `${d.requirementId}-R${i}`; used.add(id);
    added.push({ id, ...d, origin, status: 'proposed', statement: statements.get(d.requirementId)! });
  }
  const rules = [...kept, ...others, ...added].sort((a, b) => a.requirementId.localeCompare(b.requirementId, 'en', { numeric: true }) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  return { rules, added: added.length, kept: kept.length };
}
export function draftByRules(ctx: Ctx, projectId: string) {
  const reqs = liveRequirements(ctx, projectId); const d = draftFromRules(reqs.map(asDraftRequirement), draftElements(ctx, projectId));
  const type = new Map(reqs.map((r) => [r.id, r.data.type]));
  // only the requirements a reader would expect a rule from: business rules and error handling
  return { rules: d.rules, skipped: d.skipped.filter((s) => ['business-rule', 'error-handling'].includes(type.get(s.requirementId) ?? '')), read: reqs.length };
}

// ---------- what a person sends ----------

const LIMIT = 1_000_000_000;
/** Conditions for a rule, checked against the fields on the form. A string is the reason they were refused. */
export function readConditions(raw: unknown, fields: PlayField[]): Condition[] | string {
  if (!Array.isArray(raw) || !raw.length) return 'A rule needs at least one condition.';
  if (raw.length > 8) return 'A rule can have at most eight conditions.';
  const out: Condition[] = [];
  for (const x of raw as Partial<Condition>[]) {
    const f = fields.find((y) => y.key === x?.field); if (!f) return 'One condition is about something that is not on the form.';
    if (!OPS_FOR[f.type].includes(x.op as never)) return `"${f.label}" cannot be compared that way.`;
    const op = x.op!; const v = x.value;
    if (f.type === 'boolean') { if (typeof v !== 'boolean') return `Choose yes or no for "${f.label}".`; out.push({ field: f.key, op, value: v }); }
    else if (f.type === 'enum') {
      const list = op === 'in' ? v : [v]; const known = new Set(f.options?.map((o) => o.value));
      if (!Array.isArray(list) || !list.length || !list.every((y) => typeof y === 'string' && known.has(y))) return `Choose a value for "${f.label}" from its list.`;
      out.push({ field: f.key, op, value: op === 'in' ? [...new Set(list as string[])] : (v as string) });
    } else {
      if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > LIMIT) return `Type a number for "${f.label}".`;
      if (f.type === 'number' && v < 0) return `"${f.label}" cannot be below zero.`;
      out.push({ field: f.key, op, value: Math.round(v * 1e4) / 1e4 });
    }
  }
  return out;
}
export const readOutcome = (v: unknown): Outcome | undefined => (v === 'accept' || v === 'reject' || v === 'review' ? v : undefined);
/** The definitions a rule needs for these conditions, taken from the form. */
export const defsFor = (when: Condition[], fields: PlayField[], own: FieldDef[]): FieldDef[] => [...new Set(when.map((c) => c.field))].map((k) => {
  const had = own.find((f) => f.key === k); if (had) return had;
  const { default: _d, requirementIds: _r, min: _a, max: _b, step: _s, ...def } = fields.find((f) => f.key === k)!; return def;
});
/** A whole member: every field of the form, with a value it can hold. A string is the reason it was refused. */
export function readMember(raw: unknown, fields: PlayField[]): Member | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'Send the values of the member.';
  const m: Member = {}; const given = raw as Record<string, unknown>;
  for (const f of fields.filter((x) => x.scope === 'member' && !x.hidden)) {
    const v = given[f.key] ?? f.default;
    if (f.type === 'boolean' ? typeof v !== 'boolean' : f.type === 'enum' ? !f.options?.some((o) => o.value === v) : typeof v !== 'number' || !Number.isFinite(v) || v < f.min! || v > f.max!) return `"${f.label}" has a value that is not on the form.`;
    m[f.key] = v as Member[string];
  }
  return m;
}
/** What the rules say about a member, as it is written into a saved case. */
export function describe(m: Member, fields: PlayField[], rules: PlayRule[]) {
  const e = evaluate(m, rules); const by = new Map(rules.map((r) => [r.id, r]));
  const fired = (ids: string[]) => ids.map((id) => by.get(id)!).map((r) => ({ ruleId: r.id, requirementId: r.requirementId, outcome: r.outcome, sentence: ruleSentence(r, fields) }));
  return { outcome: e.outcome, fired: fired(e.fired), conflicts: e.conflicts.map((c) => ({ key: pairKey(c.a, c.b), a: by.get(c.a)!, b: by.get(c.b)!, sentence: conflictSentence(by.get(c.a)!, by.get(c.b)!, fields) })) };
}
