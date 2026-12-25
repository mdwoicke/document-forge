// The feature register's writes (design 5.1 and 5.3) and the one read the Features tab needs. Every write is one
// transaction that checks the rules again on what is stored now, writes, raises the register's revision and leaves one
// audit entry per change with ids, counts and lengths only: never a feature's name or the owner text.
//
// Feature ids are F-<anchor>-<nn> and never reused, also after a delete or a merge. The highest number ever given at an
// anchor is the larger of the highest live one and the highest one named by this lane's audit entries (the audit trail
// is append-only, outlives the project, and each id is audited in the same transaction that creates it), so no extra
// table is needed.
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';
import { isPersonName } from '../../../shared/person-name.ts';
import {
  SIGNOFF_LABEL, SIGNOFF_STATES, SIZES, effectiveCapability, featureId, type RegisterFeature, type RegisterRow, type SignoffState,
} from '../../../shared/reqregister.ts';
import {
  MAX_FEATURE_NAME, MAX_OWNER, MAX_WAVE, anchorProblem, capabilityTitles, deepestCommonCapability, proposeFeatures, rowProblem,
  rowText, type FeatureCounts, type FeatureRowInfo, type FeaturesPage,
} from '../../../shared/reqregister-group.ts';
import { bumpRev, hasTable, loadRegister, type LoadedRegister } from './store.ts';

export type FeatureDeps = Pick<Ctx, 'db' | 'repo'>;
/** Who acts: the user id and name go to the audit trail only; the role is what readers see. */
export interface FeatureActor { userId: string; userName?: string; role: string }

export class FeatureError extends Error {
  readonly code: 'invalid' | 'conflict' | 'not-found';
  constructor(code: 'invalid' | 'conflict' | 'not-found', message: string) {
    super(message);
    this.code = code;
  }
}

export const STALE_FEATURE = 'This feature changed after you opened it. Nothing was changed. The page has been refreshed: look again and repeat the action.';
export const AUDIT_PREFIX = 'register.feature';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const idList = (ids: readonly string[]) => (ids.length > 20 ? `${ids.slice(0, 20).join(', ')} and ${ids.length - 20} more` : ids.join(', '));
const now = () => new Date().toISOString();

// ---------------------------------------------------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------------------------------------------------

/** The next free number at an anchor: one more than the highest ever given there (live features and audited ids). */
export function nextSeq(db: DatabaseSync, projectId: string, anchor: string): number {
  const live = db.prepare('select max(seq) as n from reqreg_feature where project_id = ? and anchor = ?').get(projectId, anchor) as { n: number | null };
  let max = live.n ?? 0;
  const prefix = `F-${anchor}-`;
  const audited = db.prepare(`select target from audit where project_id = ? and action like '${AUDIT_PREFIX}%' and target like ?`)
    .all(projectId, `${prefix}%`) as { target: string }[];
  for (const a of audited) {
    const m = /^(\d+)$/.exec(a.target.slice(prefix.length));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

// ---------------------------------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------------------------------

function cleanName(name: unknown): string {
  const s = typeof name === 'string' ? name.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim() : '';
  if (!s) throw new FeatureError('invalid', 'Give the feature a name.');
  if (s.length > MAX_FEATURE_NAME) throw new FeatureError('invalid', `A feature name is at most ${MAX_FEATURE_NAME} characters.`);
  return s;
}

function cleanOwner(owner: unknown): string {
  const s = typeof owner === 'string' ? owner.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim() : '';
  if (s.length > MAX_OWNER) throw new FeatureError('invalid', `The owner is at most ${MAX_OWNER} characters.`);
  if (s && isPersonName(s)) throw new FeatureError('invalid', "The owner reads like a person's name. Put a role or a team instead, for example \"Claims product owner\".");
  return s;
}

function rowsOf(reg: LoadedRegister, ids: readonly string[]): RegisterRow[] {
  const by = new Map(reg.rows.map((r) => [r.id, r]));
  const uniq = [...new Set(ids)];
  const missing = uniq.filter((id) => !by.has(id));
  if (missing.length) throw new FeatureError('not-found', `${plural(missing.length, 'row is', 'rows are')} not in this register: ${idList(missing)}.`);
  return uniq.map((id) => by.get(id)!);
}

function linkable(reg: LoadedRegister, rows: readonly RegisterRow[], self?: string): void {
  for (const r of rows) {
    const p = rowProblem(r, reg.capabilityIndex, reg.featureByRow, self);
    if (p) throw new FeatureError(r.featureId && r.featureId !== self ? 'conflict' : 'invalid', p);
  }
}

function featureOf(reg: LoadedRegister, id: string, rev?: number): RegisterFeature {
  const f = reg.features.find((x) => x.id === id);
  if (!f) throw new FeatureError('not-found', `There is no feature ${id} in this register. It may have been deleted or merged.`);
  if (rev !== undefined && rev !== f.rev) throw new FeatureError('conflict', STALE_FEATURE);
  return f;
}

/** An anchor for these rows: the one asked for when it fits, else the deepest common capability. */
function anchorFor(reg: LoadedRegister, rows: readonly RegisterRow[], asked?: string): string {
  if (asked) {
    const p = anchorProblem(reg.capabilityIndex, asked, rows);
    if (p) throw new FeatureError('invalid', p);
    return asked;
  }
  const a = deepestCommonCapability(reg.capabilityIndex, rows.map((r) => effectiveCapability(r)));
  if (!a) throw new FeatureError('invalid', 'These rows have no capability in common at level 2 or deeper (they sit in different epics), so no feature can hold them all.');
  return a;
}

// ---------------------------------------------------------------------------------------------------------------------
// Writes (each called inside one transaction by `write`)
// ---------------------------------------------------------------------------------------------------------------------

interface Done<T> { value: T; rev: number }

/** Marks a write that turned out to change nothing: no revision is raised and nothing is audited. */
class Unchanged<T> { readonly value: T; constructor(v: T) { this.value = v; } }

function write<T>(d: FeatureDeps, projectId: string, fn: (reg: LoadedRegister) => T | Unchanged<T>): Done<T> {
  return d.repo.transaction(() => {
    const reg = loadRegister(d.db, projectId);
    const value = fn(reg);
    if (value instanceof Unchanged) return { value: value.value, rev: reg.rev };
    return { value, rev: bumpRev(d.db, projectId) };
  });
}

function audit(d: FeatureDeps, actor: FeatureActor, projectId: string, action: string, target: string, detail: string): void {
  d.repo.audit({ userId: actor.userId, userName: actor.userName, projectId, action: `${AUDIT_PREFIX}-${action}`, target, detail });
}

function insertFeature(d: FeatureDeps, projectId: string, anchor: string, name: string, rowIds: readonly string[]): string {
  const seq = nextSeq(d.db, projectId, anchor);
  const id = featureId(anchor, seq);
  const at = now();
  d.db.prepare(`insert into reqreg_feature (project_id, id, anchor, seq, name, size, wave, day_one, owner_role, signoff, created_at, updated_at, rev)
    values (?,?,?,?,?,'',null,null,'','not-sent',?,?,1)`).run(projectId, id, anchor, seq, name, at, at);
  linkRows(d, projectId, id, rowIds);
  return id;
}

function linkRows(d: FeatureDeps, projectId: string, id: string, rowIds: readonly string[]): void {
  const st = d.db.prepare('insert into reqreg_feature_row (project_id, row_id, feature_id) values (?,?,?) on conflict(project_id, row_id) do update set feature_id = excluded.feature_id');
  for (const r of rowIds) st.run(projectId, r, id);
}

function touch(d: FeatureDeps, projectId: string, id: string): void {
  d.db.prepare('update reqreg_feature set rev = rev + 1, updated_at = ? where project_id = ? and id = ?').run(now(), projectId, id);
}

function reload(d: FeatureDeps, projectId: string, id: string): RegisterFeature | null {
  return loadRegister(d.db, projectId).features.find((f) => f.id === id) ?? null;
}

export interface CreateInput { name: string; anchor?: string; rowIds: string[]; fromProposal?: string }

/** A new feature from rows (and from a proposal the person saw, when `fromProposal` is its key). */
export function createFeature(d: FeatureDeps, projectId: string, actor: FeatureActor, input: CreateInput): Done<RegisterFeature> {
  const name = cleanName(input.name);
  if (!input.rowIds.length) throw new FeatureError('invalid', 'A feature needs at least one row.');
  const done = write(d, projectId, (reg) => {
    if (input.fromProposal) {
      const still = proposalsOf(reg).find((p) => p.key === input.fromProposal);
      if (!still || still.rowIds.join() !== [...input.rowIds].join()) {
        throw new FeatureError('conflict', 'This proposed grouping changed after you saw it (a row was linked, moved or changed). Nothing was confirmed. The proposals have been worked out again.');
      }
    }
    const rows = rowsOf(reg, input.rowIds);
    linkable(reg, rows);
    const anchor = anchorFor(reg, rows, input.anchor);
    const id = insertFeature(d, projectId, anchor, name, rows.map((r) => r.id));
    audit(d, actor, projectId, 'create', id, `Feature ${id} created at anchor ${anchor} with ${plural(rows.length, 'row')} (${idList(rows.map((r) => r.id))})${input.fromProposal ? ` from proposal ${input.fromProposal}` : ''}; name of ${name.length} characters.`);
    return id;
  });
  return { value: reload(d, projectId, done.value)!, rev: done.rev };
}

/**
 * Confirms the proposals whose keys the person saw, in the order they are worked out now, and only those that still
 * exist unchanged. A proposal whose rows an earlier one in the same call took is skipped. `names` may carry a name the
 * person typed on a card.
 */
export function confirmProposals(d: FeatureDeps, projectId: string, actor: FeatureActor, keys: readonly string[], names: Readonly<Record<string, string>> = {}): Done<{ confirmed: string[]; skipped: number }> {
  if (!keys.length) throw new FeatureError('invalid', 'No proposal was sent. Nothing was confirmed.');
  const named: Record<string, string> = {};
  for (const [k, v] of Object.entries(names)) if (keys.includes(k)) named[k] = cleanName(v);
  return write(d, projectId, (reg) => {
    const want = new Set(keys);
    const current = proposalsOf(reg).filter((p) => want.has(p.key));
    const used = new Set<string>();
    const confirmed: string[] = [];
    for (const p of current) {
      if (p.rowIds.some((r) => used.has(r))) continue;
      const name = named[p.key] ?? p.suggestedName.trim().slice(0, MAX_FEATURE_NAME);
      const id = insertFeature(d, projectId, p.anchor, name || p.anchor, p.rowIds);
      for (const r of p.rowIds) used.add(r);
      confirmed.push(id);
      audit(d, actor, projectId, 'create', id, `Feature ${id} created at anchor ${p.anchor} with ${plural(p.rowIds.length, 'row')} (${idList(p.rowIds)}) by Confirm all shown, from proposal ${p.key} (rule ${p.rule}); name of ${name.length} characters.`);
    }
    const skipped = keys.length - confirmed.length;
    if (!confirmed.length) throw new FeatureError('conflict', 'None of the proposals you saw is still the same (rows were linked, moved or changed). Nothing was confirmed. The proposals have been worked out again.');
    return { confirmed, skipped };
  });
}

export interface PatchInput { name?: string; size?: string; wave?: number | null; ownerRole?: string }

export function patchFeature(d: FeatureDeps, projectId: string, actor: FeatureActor, id: string, input: PatchInput, rev: number): Done<RegisterFeature> {
  const name = input.name === undefined ? undefined : cleanName(input.name);
  if (input.size !== undefined && !(SIZES as readonly string[]).includes(input.size)) throw new FeatureError('invalid', `The size is one of ${SIZES.filter(Boolean).join(', ')}, or blank for not sized yet.`);
  if (input.wave !== undefined && input.wave !== null && (!Number.isInteger(input.wave) || input.wave < 0 || input.wave > MAX_WAVE)) throw new FeatureError('invalid', `The wave is a whole number from 0 to ${MAX_WAVE}, or empty.`);
  const owner = input.ownerRole === undefined ? undefined : cleanOwner(input.ownerRole);
  const done = write(d, projectId, (reg) => {
    const f = featureOf(reg, id, rev);
    const sets: string[] = []; const args: (string | number | null)[] = []; const said: string[] = [];
    if (name !== undefined && name !== f.name) { sets.push('name = ?'); args.push(name); said.push(`renamed (name of ${name.length} characters)`); }
    if (input.size !== undefined && input.size !== f.size) { sets.push('size = ?'); args.push(input.size); said.push(`size ${input.size || 'cleared'}`); }
    if (input.wave !== undefined && input.wave !== f.wave) { sets.push('wave = ?'); args.push(input.wave); said.push(`wave ${input.wave ?? 'cleared'}`); }
    if (owner !== undefined && owner !== f.ownerRole) { sets.push('owner_role = ?'); args.push(owner); said.push(owner ? `owner set (${owner.length} characters)` : 'owner cleared'); }
    if (!sets.length) return new Unchanged(f.id);
    d.db.prepare(`update reqreg_feature set ${sets.join(', ')}, rev = rev + 1, updated_at = ? where project_id = ? and id = ?`).run(...args, now(), projectId, id);
    audit(d, actor, projectId, 'update', id, `Feature ${id} changed: ${said.join(', ')}.`);
    return f.id;
  });
  return { value: reload(d, projectId, done.value)!, rev: done.rev };
}

export function changeRows(d: FeatureDeps, projectId: string, actor: FeatureActor, id: string, add: readonly string[], remove: readonly string[], rev?: number): Done<RegisterFeature> {
  if (!add.length && !remove.length) throw new FeatureError('invalid', 'Say which rows to add or remove.');
  const done = write(d, projectId, (reg) => {
    const f = featureOf(reg, id, rev);
    const adding = rowsOf(reg, add);
    linkable(reg, adding, id);
    const p = anchorProblem(reg.capabilityIndex, f.anchor, adding);
    if (p) throw new FeatureError('invalid', `${p} Make a new feature for it instead.`);
    const notIn = [...new Set(remove)].filter((r) => !f.rowIds.includes(r));
    if (notIn.length) throw new FeatureError('invalid', `${plural(notIn.length, 'row is', 'rows are')} not in ${id}: ${idList(notIn)}.`);
    const both = adding.filter((r) => remove.includes(r.id));
    if (both.length) throw new FeatureError('invalid', `A row cannot be added and removed at once: ${idList(both.map((r) => r.id))}.`);
    const del = d.db.prepare('delete from reqreg_feature_row where project_id = ? and row_id = ? and feature_id = ?');
    const removed = [...new Set(remove)];
    for (const r of removed) del.run(projectId, r, id);
    const newOnes = adding.filter((r) => !f.rowIds.includes(r.id)).map((r) => r.id);
    linkRows(d, projectId, id, newOnes);
    touch(d, projectId, id);
    audit(d, actor, projectId, 'rows', id, `Feature ${id}: ${plural(newOnes.length, 'row')} added${newOnes.length ? ` (${idList(newOnes)})` : ''}, ${plural(removed.length, 'row')} removed${removed.length ? ` (${idList(removed)})` : ''}; ${plural(f.rowIds.length + newOnes.length - removed.length, 'row')} now.`);
    return id;
  });
  return { value: reload(d, projectId, done.value)!, rev: done.rev };
}

// ---------------------------------------------------------------------------------------------------------------------
// Links other tabs keep to a feature (wave 2): callout links (Flows, reqreg_feature_callout) and the "existed before"
// link (Baseline, reqreg_baseline_feature). Each table may be missing on an older database.
// ---------------------------------------------------------------------------------------------------------------------

/** Removes a feature's callout and baseline links (the callouts go back to "No feature"). Returns the counts. */
function dropLinks(d: FeatureDeps, projectId: string, id: string): { callouts: number; baseline: number } {
  let callouts = 0; let baseline = 0;
  if (hasTable(d.db, 'reqreg_feature_callout')) {
    const ids = (d.db.prepare('select callout_id from reqreg_feature_callout where project_id = ? and feature_id = ?').all(projectId, id) as { callout_id: string }[]).map((r) => r.callout_id);
    callouts = Number(d.db.prepare('delete from reqreg_feature_callout where project_id = ? and feature_id = ?').run(projectId, id).changes);
    // the Flows tab's key of a link whose callout is gone (flow-store.ts) goes with the link
    if (ids.length && hasTable(d.db, 'reqreg_flow_key')) {
      const del = d.db.prepare("delete from reqreg_flow_key where project_id = ? and kind = 'link' and id = ?");
      for (const c of ids) del.run(projectId, c);
    }
  }
  if (hasTable(d.db, 'reqreg_baseline_feature')) baseline = Number(d.db.prepare('delete from reqreg_baseline_feature where project_id = ? and feature_id = ?').run(projectId, id).changes);
  return { callouts, baseline };
}

/**
 * On a merge the links of the merged features move to the feature that remains. Callout links all move (a feature may
 * have many callouts). A feature has at most one "existed before" link: the kept feature's own stays; when it has none,
 * the first merged feature's (in the order given) moves; any other is dropped and counted.
 */
function moveLinks(d: FeatureDeps, projectId: string, into: string, from: readonly string[]): { callouts: number; baselineMoved: number; baselineDropped: number } {
  let callouts = 0; let baselineMoved = 0; let baselineDropped = 0;
  if (hasTable(d.db, 'reqreg_feature_callout')) {
    const st = d.db.prepare('update reqreg_feature_callout set feature_id = ? where project_id = ? and feature_id = ?');
    for (const g of from) callouts += Number(st.run(into, projectId, g).changes);
  }
  if (hasTable(d.db, 'reqreg_baseline_feature')) {
    const has = (id: string) => !!d.db.prepare('select 1 from reqreg_baseline_feature where project_id = ? and feature_id = ?').get(projectId, id);
    for (const g of from) {
      if (!has(g)) continue;
      if (!has(into)) { d.db.prepare('update reqreg_baseline_feature set feature_id = ? where project_id = ? and feature_id = ?').run(into, projectId, g); baselineMoved++; }
      else { d.db.prepare('delete from reqreg_baseline_feature where project_id = ? and feature_id = ?').run(projectId, g); baselineDropped++; }
    }
  }
  return { callouts, baselineMoved, baselineDropped };
}

/** How many callout links and "existed before" links a feature has (a split leaves them with the original feature). */
function linkCounts(d: FeatureDeps, projectId: string, id: string): { callouts: number; baseline: number } {
  const n = (t: string) => (hasTable(d.db, t) ? (d.db.prepare(`select count(*) as n from "${t}" where project_id = ? and feature_id = ?`).get(projectId, id) as { n: number }).n : 0);
  return { callouts: n('reqreg_feature_callout'), baseline: n('reqreg_baseline_feature') };
}

/** The audit words for moved or removed links; empty when there were none (so older entries read as before). */
function linkWords(n: { callouts: number; baseline: number }, verb: string): string {
  const parts = [n.callouts ? `${plural(n.callouts, 'callout link')} ${verb}` : '', n.baseline ? `${plural(n.baseline, '"existed before" link')} ${verb}` : ''].filter(Boolean);
  return parts.length ? ` ${parts.join(', ')}.` : '';
}

/** Moves the rows of `from` into `into` and deletes `from`. The kept feature keeps its id, anchor and settings. */
export function mergeFeatures(d: FeatureDeps, projectId: string, actor: FeatureActor, into: string, from: readonly string[], rev?: number): Done<RegisterFeature> {
  const others = [...new Set(from)].filter((x) => x !== into);
  if (!others.length) throw new FeatureError('invalid', 'Choose at least one other feature to merge into this one.');
  const done = write(d, projectId, (reg) => {
    const keep = featureOf(reg, into, rev);
    const gone = others.map((x) => featureOf(reg, x));
    const moving = gone.flatMap((g) => g.rowIds);
    const rows = rowsOf(reg, moving);
    const p = anchorProblem(reg.capabilityIndex, keep.anchor, rows);
    if (p) throw new FeatureError('invalid', `${p} Keep the feature with the higher anchor instead, or move the rows first.`);
    linkRows(d, projectId, into, moving);
    const moved = moveLinks(d, projectId, into, gone.map((g) => g.id));
    for (const g of gone) {
      d.db.prepare('delete from reqreg_feature_row where project_id = ? and feature_id = ?').run(projectId, g.id);
      d.db.prepare('delete from reqreg_feature where project_id = ? and id = ?').run(projectId, g.id);
    }
    touch(d, projectId, into);
    const dropped = moved.baselineDropped ? ` ${plural(moved.baselineDropped, '"existed before" link')} dropped (${into} keeps one).` : '';
    audit(d, actor, projectId, 'merge', into, `${plural(gone.length, 'feature')} merged into ${into} (${idList(gone.map((g) => g.id))}, now deleted; their ids are not used again): ${plural(moving.length, 'row')} moved, ${plural(keep.rowIds.length + moving.length, 'row')} now.${linkWords({ callouts: moved.callouts, baseline: moved.baselineMoved }, `moved to ${into}`)}${dropped}`);
    return into;
  });
  return { value: reload(d, projectId, done.value)!, rev: done.rev };
}

/** Moves some rows of a feature into a new feature at the deepest capability common to them. */
export function splitFeature(d: FeatureDeps, projectId: string, actor: FeatureActor, id: string, rowIds: readonly string[], name: string, rev?: number): Done<RegisterFeature> {
  const clean = cleanName(name);
  const done = write(d, projectId, (reg) => {
    const f = featureOf(reg, id, rev);
    const ids = [...new Set(rowIds)];
    if (!ids.length) throw new FeatureError('invalid', 'Select the rows that go to the new feature.');
    const notIn = ids.filter((r) => !f.rowIds.includes(r));
    if (notIn.length) throw new FeatureError('invalid', `${plural(notIn.length, 'row is', 'rows are')} not in ${id}: ${idList(notIn)}.`);
    if (ids.length === f.rowIds.length) throw new FeatureError('invalid', `Leave at least one row in ${id}. To move every row, rename the feature instead.`);
    const rows = rowsOf(reg, ids);
    const anchor = anchorFor(reg, rows);
    const nid = insertFeature(d, projectId, anchor, clean, ids);
    touch(d, projectId, id);
    audit(d, actor, projectId, 'split', nid, `Feature ${nid} split from ${id} at anchor ${anchor} with ${plural(ids.length, 'row')} (${idList(ids)}); ${plural(f.rowIds.length - ids.length, 'row')} stay in ${id}; name of ${clean.length} characters.${linkWords(linkCounts(d, projectId, id), `kept by ${id}`)}`);
    return nid;
  });
  return { value: reload(d, projectId, done.value)!, rev: done.rev };
}

export function setSignoff(d: FeatureDeps, projectId: string, actor: FeatureActor, id: string, state: string, rev?: number): Done<RegisterFeature> {
  if (!(SIGNOFF_STATES as readonly string[]).includes(state)) throw new FeatureError('invalid', `The sign-off state is one of ${SIGNOFF_STATES.map((s) => SIGNOFF_LABEL[s]).join(', ')}.`);
  const done = write(d, projectId, (reg) => {
    const f = featureOf(reg, id, rev);
    d.db.prepare('update reqreg_feature set signoff = ?, signoff_set_by_role = ?, signoff_set_at = ?, rev = rev + 1, updated_at = ? where project_id = ? and id = ?')
      .run(state, actor.role, now(), now(), projectId, id);
    audit(d, actor, projectId, 'signoff', id, `Sign-off state of ${id} recorded as ${SIGNOFF_LABEL[state as SignoffState]} (was ${SIGNOFF_LABEL[f.signoff]}).`);
    return id;
  });
  return { value: reload(d, projectId, done.value)!, rev: done.rev };
}

export function deleteFeature(d: FeatureDeps, projectId: string, actor: FeatureActor, id: string, rev?: number): Done<null> {
  const done = write(d, projectId, (reg) => {
    const f = featureOf(reg, id, rev);
    d.db.prepare('delete from reqreg_feature_row where project_id = ? and feature_id = ?').run(projectId, id);
    d.db.prepare('delete from reqreg_feature where project_id = ? and id = ?').run(projectId, id);
    const links = dropLinks(d, projectId, id);
    audit(d, actor, projectId, 'delete', id, `Feature ${id} deleted; ${plural(f.rowIds.length, 'row')} unlinked (${idList(f.rowIds)}). Its id is not used again.${linkWords(links, 'removed')}`);
    return null;
  });
  return done;
}

// ---------------------------------------------------------------------------------------------------------------------
// The read (GET /register/features)
// ---------------------------------------------------------------------------------------------------------------------

function proposalsOf(reg: LoadedRegister) {
  return proposeFeatures({ rows: reg.rows, capabilities: reg.capabilityIndex, flows: reg.flows, featureByRow: reg.featureByRow });
}

/** Everything the Features tab shows, in one read. Writes nothing. */
export function featuresPage(db: DatabaseSync, projectId: string): FeaturesPage {
  const reg = loadRegister(db, projectId);
  const proposals = proposalsOf(reg);
  const anchorOf = new Map(reg.features.map((f) => [f.id, f.anchor]));
  // a linked row can drift: its own state (excluded, not Dev, descoped) or its place under the feature's anchor
  const linkedProblem = (r: RegisterRow): string | null => {
    if (!r.featureId) return null;
    const own = rowProblem(r, reg.capabilityIndex, reg.featureByRow, r.featureId);
    if (own) return own;
    const anchor = anchorOf.get(r.featureId);
    return anchor ? anchorProblem(reg.capabilityIndex, anchor, [r]) ?? null : null;
  };
  const info = (r: RegisterRow): FeatureRowInfo => {
    const t = rowText(r.requirement);
    return {
      id: r.id, sheet: r.sheet, rowNo: r.rowNo, ord: r.ord, capability: effectiveCapability(r), text: t.text, more: t.more,
      featureId: r.featureId, problem: linkedProblem(r),
    };
  };
  const rows: Record<string, FeatureRowInfo> = {};
  const counts: FeatureCounts = { dev: 0, inFeature: 0, notInFeature: 0, notGroupable: 0, features: reg.features.length, linkedWithProblem: 0 };
  const numbers = new Set<string>();
  for (const r of reg.rows) {
    const dev = !r.excluded && r.solution === 'dev';
    if (dev) {
      counts.dev++;
      if (r.featureId) counts.inFeature++;
      else if (rowProblem(r, reg.capabilityIndex, reg.featureByRow)) counts.notGroupable++;
    }
    // rows a feature holds, and every Dev row that could join one (the rows proposals are made of)
    if (r.featureId || (dev && !rowProblem(r, reg.capabilityIndex, reg.featureByRow))) {
      const i = info(r);
      rows[r.id] = i;
      if (i.problem) counts.linkedWithProblem++;
      if (i.capability) for (const n of capChain(i.capability)) numbers.add(n);
    }
  }
  counts.notInFeature = counts.dev - counts.inFeature;
  for (const f of reg.features) numbers.add(f.anchor);
  for (const p of proposals) numbers.add(p.anchor);
  return { features: reg.features, proposals, rows, titles: capabilityTitles(reg.capabilities, numbers), counts, rev: reg.rev };
}

function capChain(n: string): string[] {
  const parts = n.split('.');
  return parts.map((_, i) => parts.slice(0, i + 1).join('.'));
}

